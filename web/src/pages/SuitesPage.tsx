import { useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import type { Suite } from '../api/types';
import { SuiteDialog } from '../components/SuiteDialog';
import { EmptyState, ErrorAlert, Icon, Loading, StatusBadge } from '../components/ui';
import { timeAgo } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { describeMode, isActive, progress } from '../lib/suite';
import { CardPage } from '../components/cards/CardPage';
import { pageCatalog, pinnedCard } from '../lib/sharedCards';

export function SuitesPage() {
  const { t } = useTranslation(['suites', 'common']);
  const nav = useNavigate();
  const catalog = useMemo(
    () => pageCatalog([pinnedCard('suites-table', t('suites.list.cardTitle'), t('suites.list.cardDesc'))]),
    [t],
  );
  const suites = useAsync(() => api.listSuites(), [], 5000);
  const tests = useAsync(() => api.listTests(), []);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [actionErr, setActionErr] = useState<unknown>(null);

  const list = suites.data ?? [];
  const noTests = tests.data !== undefined && tests.data.length === 0;

  const run = async (s: Suite) => {
    setBusyId(s.id);
    setActionErr(null);
    try {
      const r = await api.startSuite(s.id);
      nav(`/suite-runs/${r.id}`);
    } catch (e) {
      setActionErr(e);
      setBusyId('');
      suites.reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('suites.list.title')}</h1>
          <div className="page-sub">{t('suites.list.sub')}</div>
        </div>
        <span className="spacer" />
        <button className="btn primary" onClick={() => setCreating(true)} disabled={noTests || !tests.data}>
          <Icon name="plus" size={14} /> {t('suites.list.newSuite')}
        </button>
      </div>

      {suites.error && !suites.data ? <ErrorAlert error={suites.error} title={t('suites.list.loadFailed')} /> : null}
      <ErrorAlert error={actionErr} title={t('suites.list.startFailed')} />

      <CardPage
        pageId="suites"
        catalog={catalog}
        own={{
          'suites-table': () => (
            <div className="card">
              {suites.loading && !suites.data ? (
                <Loading />
              ) : list.length === 0 ? (
                <EmptyState title={t('suites.list.emptyTitle')}>
                  {noTests ? (
                    <Trans t={t} i18nKey="suites.list.emptyNoTests" components={{ a: <Link to="/tests" /> }} />
                  ) : (
                    <Trans
                      t={t}
                      i18nKey="suites.list.emptyCreate"
                      components={{ button: <button className="linklike" onClick={() => setCreating(true)} /> }}
                    />
                  )}
                </EmptyState>
              ) : (
                <div className="table-wrap">
                  <table className="t">
                    <thead>
                      <tr>
                        <th>{t('suites.list.colSuite')}</th>
                        <th>{t('suites.list.colCases')}</th>
                        <th>{t('suites.list.colMode')}</th>
                        <th>{t('suites.list.colLastRun')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((s) => {
                        const last = s.last_run;
                        const active = isActive(last);
                        const p = last ? progress(last) : undefined;
                        return (
                          <tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => nav(`/suites/${s.id}`)}>
                            <td className="name-cell">
                              <Link to={`/suites/${s.id}`} onClick={(e) => e.stopPropagation()}>
                                {s.name}
                              </Link>
                              {s.description && <div className="sub muted">{s.description}</div>}
                            </td>
                            <td className="text-2">
                              {s.items.length}
                              <div className="sub muted suite-names">
                                {s.items
                                  .slice(0, 4)
                                  .map((it) => it.test_name || t('suites.deletedTest'))
                                  .join(' → ')}
                                {s.items.length > 4 ? ' …' : ''}
                              </div>
                            </td>
                            <td className="text-2">{describeMode(s)}</td>
                            <td>
                              {last && p ? (
                                <Link to={`/suite-runs/${last.id}`} onClick={(e) => e.stopPropagation()} className="row" style={{ gap: 6 }}>
                                  <StatusBadge status={last.status} />
                                  <span className="text-2 small-text">
                                    {active ? `${p.done}/${p.total}` : t('suites.list.passedOf', { passed: p.passed, total: p.total })}
                                    {' · '}
                                    {timeAgo(last.started_at)}
                                  </span>
                                </Link>
                              ) : (
                                <span className="muted">{t('common:status.neverRun')}</span>
                              )}
                            </td>
                            <td className="actions" onClick={(e) => e.stopPropagation()}>
                              {active ? (
                                <Link className="btn sm" to={`/suite-runs/${last!.id}`}>
                                  {t('suites.list.viewLive')}
                                </Link>
                              ) : (
                                <button
                                  className="btn sm"
                                  onClick={() => run(s)}
                                  disabled={busyId === s.id}
                                  title={t('suites.list.runTitle')}
                                >
                                  <Icon name="play" size={11} /> {t('common:actions.run')}
                                </button>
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

      {creating && (
        <SuiteDialog
          tests={tests.data ?? []}
          onClose={() => setCreating(false)}
          onSaved={(s) => {
            setCreating(false);
            nav(`/suites/${s.id}`);
          }}
        />
      )}
    </>
  );
}
