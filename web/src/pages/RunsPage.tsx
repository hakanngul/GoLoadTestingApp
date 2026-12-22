import { useMemo } from 'react';
import { Trans } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { EnvBadge, useDefaultEnvironment } from '../components/EnvBadge';
import { RunLabel } from '../components/report';
import { EmptyState, ErrorAlert, Icon, Loading, ScheduledBadge, StatusBadge } from '../components/ui';
import { fmtDateTime, fmtInt, fmtMs, fmtPct, fmtRps, fmtSeconds, runDurationS, shortId, timeAgo } from '../lib/format';
import { t } from '../i18n/index.ts';
import { useAsync, useNow } from '../lib/hooks';
import { formatStartedBy } from '../lib/tokens';
import { CardPage } from '../components/cards/CardPage';
import { pageCatalog, pinnedCard } from '../lib/sharedCards';

export function RunsPage() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const catalog = useMemo(() => pageCatalog([pinnedCard('runs-table', t('runs:list.title'), t('runs:list.cardDescription'))]), []);
  const testId = params.get('test') ?? '';
  const labelQ = params.get('label') ?? '';
  const tests = useAsync(() => api.listTests(), []);
  const runs = useAsync(() => api.listRuns({ testId: testId || undefined, limit: 200 }), [testId], 5000);
  const health = useAsync(() => api.health(), []);
  const defaultEnv = useDefaultEnvironment();
  const retentionS = health.data?.retention_seconds ?? 0;
  const now = useNow(5000);
  const all = runs.data ?? [];
  const list = useMemo(() => {
    const q = labelQ.trim().toLowerCase();
    return q ? all.filter((r) => (r.label ?? '').toLowerCase().includes(q)) : all;
  }, [all, labelQ]);
  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: k === 'label' });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('runs:list.title')}</h1>
          <div className="page-sub">{t('runs:list.subtitle')}</div>
        </div>
        <span className="spacer" />
        <div className="search-input">
          <Icon name="search" size={14} />
          <input
            className="input"
            placeholder={t('runs:list.filterPlaceholder')}
            aria-label={t('runs:list.filterAria')}
            value={labelQ}
            onChange={(e) => setParam('label', e.target.value)}
          />
        </div>
        <label className="label" htmlFor="test-filter" style={{ margin: 0 }}>
          {t('runs:list.testFilter')}
        </label>
        <select id="test-filter" className="input" style={{ width: 220 }} value={testId} onChange={(e) => setParam('test', e.target.value)}>
          <option value="">{t('runs:list.allTests')}</option>
          {(tests.data ?? []).map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </div>

      {runs.error && !runs.data ? <ErrorAlert error={runs.error} title={t('runs:list.loadFailed')} /> : null}

      <CardPage
        pageId="runs"
        catalog={catalog}
        own={{
          'runs-table': () => (
            <div className="card">
              {runs.loading && !runs.data ? (
                <Loading />
              ) : list.length === 0 && all.length > 0 ? (
                <EmptyState title={t('runs:list.noMatchTitle')}>
                  {t('runs:list.noMatch', { label: labelQ })}{' '}
                  <button className="linklike" onClick={() => setParam('label', '')}>
                    {t('runs:list.clearFilter')}
                  </button>
                </EmptyState>
              ) : list.length === 0 ? (
                <EmptyState title={t('runs:list.emptyTitle')}>
                  <Trans t={t} i18nKey="runs:list.empty" components={{ a: <Link to="/tests" /> }} />
                </EmptyState>
              ) : (
                <div className="table-wrap">
                  <table className="t">
                    <thead>
                      <tr>
                        <th>{t('runs:list.cols.run')}</th>
                        <th>{t('runs:list.cols.test')}</th>
                        <th>{t('runs:list.cols.label')}</th>
                        <th>{t('runs:list.cols.status')}</th>
                        <th>{t('runs:list.cols.started')}</th>
                        <th className="num">{t('runs:list.cols.duration')}</th>
                        <th className="num">{t('runs:list.cols.requests')}</th>
                        <th className="num">{t('runs:list.cols.rps')}</th>
                        <th className="num">{t('runs:list.cols.p95')}</th>
                        <th className="num">{t('runs:list.cols.p99')}</th>
                        <th className="num">{t('runs:list.cols.errors')}</th>
                        <th className="num">{t('runs:list.cols.workers')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((r) => {
                        const s = r.summary;
                        return (
                          <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => nav(`/runs/${r.id}`)}>
                            <td>
                              <Link to={`/runs/${r.id}`} className="mono" onClick={(e) => e.stopPropagation()}>
                                {shortId(r.id)}
                              </Link>
                            </td>
                            <td style={{ fontWeight: 600 }}>
                              {r.test_name}
                              {r.started_by && <div className="started-by">{t('runs:list.startedBy', { name: formatStartedBy(r.started_by) })}</div>}
                            </td>
                            <td title={r.notes || undefined}>
                              <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                                {r.label ? <RunLabel label={r.label} /> : !r.schedule_id && !r.environment && <span className="muted">—</span>}
                                <ScheduledBadge scheduleId={r.schedule_id} />
                                <EnvBadge name={r.environment} defaultName={defaultEnv} />
                                {r.pinned && (
                                  <span className="muted" title={t('runs:list.pinnedTitle')} style={{ display: 'inline-flex' }}>
                                    <Icon name="pin" size={13} />
                                  </span>
                                )}
                              </span>
                            </td>
                            <td>
                              <StatusBadge status={r.status} />
                            </td>
                            <td title={fmtDateTime(r.started_at)} className="text-2">
                              {timeAgo(r.started_at, now)}
                            </td>
                            <td className="num">{fmtSeconds(runDurationS(r.started_at, r.finished_at))}</td>
                            <td className="num">{fmtInt(s?.requests)}</td>
                            <td className="num">{fmtRps(s?.rps)}</td>
                            <td className="num">{fmtMs(s?.p95_ms)}</td>
                            <td className="num">{fmtMs(s?.p99_ms)}</td>
                            <td className={`num ${s && s.error_rate > 0.01 ? 'bad' : ''}`}>{fmtPct(s?.error_rate)}</td>
                            <td className="num">{r.workers || 1}</td>
                            <td className="actions">
                              {s && (
                                <Link className="btn sm ghost" to={`/compare?runs=${r.id}`} onClick={(e) => e.stopPropagation()}>
                                  {t('runs:list.compare')}
                                </Link>
                              )}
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
      {retentionS > 0 && (
        <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>
          {t('runs:list.retention', { age: fmtRetention(retentionS) })}
        </div>
      )}
    </>
  );
}

function fmtRetention(seconds: number): string {
  const days = seconds / 86400;
  if (Number.isInteger(days)) return t('runs:list.retentionDays', { count: days });
  return t('runs:list.retentionHours', { count: Math.round(seconds / 3600) });
}
