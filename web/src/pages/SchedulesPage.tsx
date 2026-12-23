import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import type { Schedule, ScheduleRequest } from '../api/types';
import { ConfirmDialog, EmptyState, ErrorAlert, Icon, Loading } from '../components/ui';
import { trServer } from '../i18n/server.ts';
import { useAsync, useNow } from '../lib/hooks';
import { describeScheduleLoad, describeWhen, fmtInZone, fmtRelative, lastRunLink, runNowPath, statusTone } from '../lib/schedule';
import { CardPage } from '../components/cards/CardPage';
import { pageCatalog, pinnedCard } from '../lib/sharedCards';

// The dialog renders a recharts preview; load it on demand.
const ScheduleDialog = lazy(() => import('../components/ScheduleDialog').then((m) => ({ default: m.ScheduleDialog })));

function toRequest(s: Schedule, enabled: boolean): ScheduleRequest {
  return {
    test_id: s.test_id,
    suite_id: s.suite_id,
    name: s.name,
    kind: s.kind,
    at: s.at,
    cron: s.cron,
    timezone: s.timezone,
    load: s.load,
    workers: s.workers,
    label: s.label,
    notes: s.notes,
    overlap: s.overlap,
    queue_timeout_ms: s.queue_timeout_ms,
    enabled,
  };
}

export function SchedulesPage() {
  const { t } = useTranslation(['suites', 'common']);
  const catalog = useMemo(
    () => pageCatalog([pinnedCard('schedules-table', t('schedules.page.cardTitle'), t('schedules.page.cardDesc'))]),
    [t],
  );
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const focus = params.get('focus') ?? '';
  const schedules = useAsync(() => api.listSchedules(), [], 15000);
  const tests = useAsync(() => api.listTests(), []);
  const now = useNow(15000);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Schedule | null>(null);
  const [busyId, setBusyId] = useState('');
  const [actionErr, setActionErr] = useState<unknown>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState<unknown>(null);

  // Scroll a focused schedule (from a run's "scheduled" badge) into view.
  useEffect(() => {
    if (!focus || !schedules.data) return;
    document.getElementById(`sched-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus, schedules.data]);

  const list = schedules.data ?? [];

  const toggle = async (s: Schedule) => {
    setBusyId(s.id);
    setActionErr(null);
    try {
      const up = await api.updateSchedule(s.id, toRequest(s, !s.enabled));
      schedules.setData(list.map((x) => (x.id === s.id ? up : x)));
    } catch (e) {
      setActionErr(e);
    } finally {
      setBusyId('');
    }
  };

  const runNow = async (s: Schedule) => {
    setBusyId(s.id);
    setActionErr(null);
    try {
      nav(runNowPath(await api.runScheduleNow(s.id)));
    } catch (e) {
      setActionErr(e);
      setBusyId('');
      schedules.reload();
    }
  };

  const doDelete = async () => {
    if (!deleting) return;
    setDelBusy(true);
    setDelErr(null);
    try {
      await api.deleteSchedule(deleting.id);
      setDeleting(null);
      schedules.reload();
    } catch (e) {
      setDelErr(e);
    } finally {
      setDelBusy(false);
    }
  };

  const noTests = tests.data !== undefined && tests.data.length === 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('schedules.page.title')}</h1>
          <div className="page-sub">{t('schedules.page.sub')}</div>
        </div>
        <span className="spacer" />
        <button className="btn primary" onClick={() => setEditing('new')} disabled={noTests || !tests.data}>
          <Icon name="plus" size={14} /> {t('schedules.page.newSchedule')}
        </button>
      </div>

      {schedules.error && !schedules.data ? <ErrorAlert error={schedules.error} title={t('schedules.page.loadFailed')} /> : null}
      <ErrorAlert error={actionErr} title={t('schedules.page.actionFailed')} />

      <CardPage
        pageId="schedules"
        catalog={catalog}
        own={{
          'schedules-table': () => (
            <div className="card">
              {schedules.loading && !schedules.data ? (
                <Loading />
              ) : list.length === 0 ? (
                <EmptyState title={t('schedules.page.emptyTitle')}>
                  {noTests ? (
                    <Trans t={t} i18nKey="schedules.page.emptyNoTests" components={{ a: <Link to="/tests" /> }} />
                  ) : (
                    <Trans
                      t={t}
                      i18nKey="schedules.page.emptyPlan"
                      components={{ button: <button className="linklike" onClick={() => setEditing('new')} /> }}
                    />
                  )}
                </EmptyState>
              ) : (
                <div className="table-wrap">
                  <table className="t sched-table">
                    <thead>
                      <tr>
                        <th>{t('schedules.page.colName')}</th>
                        <th>{t('schedules.page.colWhen')}</th>
                        <th>{t('schedules.page.colNextRun')}</th>
                        <th>{t('schedules.page.colLastResult')}</th>
                        <th>{t('schedules.page.colLoad')}</th>
                        <th>{t('schedules.page.colEnabled')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((s) => {
                        const link = lastRunLink(s);
                        return (
                          <tr key={s.id} id={`sched-${s.id}`} className={s.id === focus ? 'focus-row' : ''}>
                            <td className="name-cell">
                              <button className="linklike" onClick={() => setEditing(s)}>
                                {s.name}
                              </button>
                              <div className="sub">
                                {s.suite_id ? (
                                  <Trans
                                    t={t}
                                    i18nKey="schedules.page.suiteOf"
                                    values={{ name: s.suite_name || s.suite_id }}
                                    components={{ a: <Link to={`/suites/${s.suite_id}`} /> }}
                                  />
                                ) : (
                                  <Link to={`/tests/${s.test_id}`}>{s.test_name}</Link>
                                )}
                                {s.workers > 1 ? t('schedules.page.workers', { n: s.workers }) : ''}
                              </div>
                            </td>
                            <td>
                              <div className="when-cell">{describeWhen(s)}</div>
                              <div className="sub muted">
                                {s.overlap === 'queue' ? t('schedules.page.overlapQueue') : t('schedules.page.overlapSkip')}
                              </div>
                            </td>
                            <td>
                              {s.enabled && s.next_run_at ? (
                                <>
                                  <div className="num-left">{fmtInZone(s.next_run_at, s.timezone)}</div>
                                  <div className="sub accent-text">{fmtRelative(s.next_run_at, now)}</div>
                                </>
                              ) : (
                                <span className="muted">
                                  {s.enabled
                                    ? '—'
                                    : s.kind === 'once' && s.last_status
                                      ? t('schedules.page.done')
                                      : t('schedules.page.paused')}
                                </span>
                              )}
                            </td>
                            <td>
                              {s.last_status ? (
                                <div title={s.last_message ? trServer(s.last_message) : undefined}>
                                  <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                                    <span className={`badge ${statusTone(s.last_status)}`}>
                                      {t(`schedules.lastStatus.${s.last_status}`)}
                                    </span>
                                    {link && (
                                      <Link to={link.to} className="small-link">
                                        {link.label}
                                      </Link>
                                    )}
                                  </span>
                                  <div className="sub muted">
                                    {fmtRelative(s.last_run_at, now)}
                                    {s.last_message ? ` · ${trServer(s.last_message)}` : ''}
                                  </div>
                                </div>
                              ) : (
                                <span className="muted">{t('schedules.page.notRunYet')}</span>
                              )}
                            </td>
                            <td className="text-2 load-cell">{describeScheduleLoad(s)}</td>
                            <td>
                              <button
                                className={`switch ${s.enabled ? 'on' : ''}`}
                                role="switch"
                                aria-checked={s.enabled}
                                aria-label={t(s.enabled ? 'schedules.page.disable' : 'schedules.page.enable', { name: s.name })}
                                disabled={busyId === s.id || (!s.enabled && s.kind === 'once')}
                                title={!s.enabled && s.kind === 'once' ? t('schedules.page.enableOnceTitle') : undefined}
                                onClick={() => toggle(s)}
                              >
                                <span className="switch-knob" />
                              </button>
                            </td>
                            <td className="actions">
                              <button
                                className="btn sm"
                                onClick={() => runNow(s)}
                                disabled={busyId === s.id}
                                title={t('schedules.page.runNowTitle')}
                              >
                                <Icon name="play" size={11} /> {t('common:actions.run')}
                              </button>
                              <button
                                className="btn sm ghost icon"
                                onClick={() => setEditing(s)}
                                title={t('common:actions.edit')}
                                aria-label={t('schedules.page.editAria', { name: s.name })}
                              >
                                <Icon name="edit" size={14} />
                              </button>
                              <button
                                className="btn sm ghost icon danger"
                                onClick={() => {
                                  setDelErr(null);
                                  setDeleting(s);
                                }}
                                title={t('common:actions.delete')}
                                aria-label={t('schedules.page.deleteAria', { name: s.name })}
                              >
                                <Icon name="trash" size={14} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ),
        }}
      />
      <p className="hint" style={{ marginTop: 10 }}>
        <Trans t={t} i18nKey="schedules.page.footnote" components={{ b: <b /> }} />
      </p>

      {editing && (
        <Suspense fallback={null}>
          <ScheduleDialog
            tests={tests.data ?? []}
            schedule={editing === 'new' ? undefined : editing}
            onClose={() => setEditing(null)}
            onSaved={(s) => {
              setEditing(null);
              schedules.reload();
              if (focus !== s.id) setParams({ focus: s.id }, { replace: true });
            }}
          />
        </Suspense>
      )}
      {deleting && (
        <ConfirmDialog
          title={t('schedules.page.deleteTitle')}
          message={<Trans t={t} i18nKey="schedules.page.deleteMessage" values={{ name: deleting.name }} components={{ b: <strong /> }} />}
          busy={delBusy}
          error={delErr}
          onConfirm={doDelete}
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  );
}
