import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import type { TestHealth } from '../api/types';
import { ChartCard, StackedBarChart, usePalette, type Series } from '../components/charts';
import { BaselineBadge, OverallBadge, PassRateBar, RunLabel } from '../components/report';
import { EmptyState, ErrorAlert, Kpi, Loading, StatusBadge } from '../components/ui';
import { fmtCompact, fmtDateTime, fmtInt, fmtMs, fmtPct, timeAgo } from '../lib/format';
import { useAsync, useNow } from '../lib/hooks';
import { regressionSummary } from '../lib/dashboard';
import { fmtShortDate } from '../lib/report';
import { CardPage } from '../components/cards/CardPage';
import { ownCard, SHARED_CARDS } from '../lib/sharedCards';
import type { CardMeta } from '../lib/pageLayout';

const PERIODS = [7, 30, 90] as const;

/**
 * The card catalog. Built when the page renders (not at module load) so the
 * titles and descriptions follow the language.
 */
function buildCatalog(t: TFunction<'reports'>): CardMeta[] {
  // Copied here, not at module load: the titles are getters that follow the language.
  const sharedOff = SHARED_CARDS.map((c): CardMeta => ({ ...c, defaultVisible: false }));
  const KPIS = ownCard('reports-kpis', t('hub.cards.kpis.title'), t('hub.cards.kpis.desc'), [12], 12);
  const PER_DAY = ownCard('reports-runs-per-day', t('hub.cards.perDay.title'), t('hub.cards.perDay.desc'), [6, 8, 12], 8);
  const RECENT = ownCard('reports-recent-runs', t('hub.cards.recent.title'), t('hub.cards.recent.desc'), [4, 6, 8, 12], 4);
  const HEALTH = ownCard('reports-test-health', t('hub.cards.health.title'), t('hub.cards.health.desc'), [8, 12], 12);
  /** Regressions and failed runs sit next to the run overview. */
  return [
    KPIS,
    PER_DAY,
    RECENT,
    ...sharedOff
      .filter((c) => c.id === 'regression' || c.id === 'failed-runs')
      .map((c): CardMeta => ({ ...c, defaultVisible: true, defaultSpan: 6 })),
    HEALTH,
    ...sharedOff.filter((c) => c.id !== 'regression' && c.id !== 'failed-runs'),
  ];
}

export function ReportsPage() {
  const { t } = useTranslation('reports');
  const catalog = useMemo(() => buildCatalog(t), [t]);
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const daysParam = Number(params.get('days'));
  const days = (PERIODS as readonly number[]).includes(daysParam) ? daysParam : 30;
  const ov = useAsync(() => api.overview(days), [days], 30000);
  // TestHealth has no baseline id; the test list tells which run it is.
  const testList = useAsync(() => api.listTests(), []);
  // Statuses of the runs, to tell a baseline that did not pass.
  const runList = useAsync(() => api.listRuns({ limit: 200 }), []);
  const baselineOf = useMemo(
    () => new Map((testList.data ?? []).map((x) => [x.id, x.baseline_run_id ?? ''])),
    [testList.data],
  );
  const now = useNow(30000);
  const pal = usePalette();
  const d = ov.data;

  const finished = d ? d.passed + d.failed + d.errored : 0;
  const passRate = finished ? (d?.passed ?? 0) / finished : NaN;
  const tests = d?.tests ?? [];
  const regression = useMemo(() => regressionSummary(tests, runList.data ?? []), [tests, runList.data]);
  const regressed = regression.regressed.length;
  const badBaseline = useMemo(() => new Set(regression.badBaseline.map((r) => r.testId)), [regression]);

  const daySeries: Series[] = useMemo(
    () => [
      { key: 'passed', label: t('hub.series.passed'), color: pal['--series-green'] },
      { key: 'failed', label: t('hub.series.failed'), color: pal['--series-red'] },
      { key: 'other', label: t('hub.series.other'), color: pal['--series-muted'] },
    ],
    [pal, t],
  );
  const dayRows = useMemo(
    () => (d?.runs_per_day ?? []).map((x) => ({ day: x.day, passed: x.passed, failed: x.failed, other: x.other })),
    [d],
  );
  const dayFmt = (v: string) => fmtShortDate(`${v}T12:00:00Z`);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('hub.title')}</h1>
          <div className="page-sub">
            {d ? t('hub.subtitleSince', { date: fmtDateTime(d.since).replace(/,? \d\d:\d\d:\d\d$/, '') }) : t('hub.subtitle')}
          </div>
        </div>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label={t('hub.period')}>
          {PERIODS.map((p) => (
            <button key={p} className={p === days ? 'on' : ''} onClick={() => setParams(p === 30 ? {} : { days: String(p) })}>
              {t('hub.days', { n: p })}
            </button>
          ))}
        </div>
      </div>

      {ov.error && !d ? <ErrorAlert error={ov.error} title={t('hub.loadFailed')} /> : null}
      {!d ? (
        ov.loading ? <Loading /> : null
      ) : (
        <CardPage
          pageId="reports.hub"
          days={days}
          catalog={catalog}
          own={{
            'reports-kpis': () => (
              <div className="kpis">
                <Kpi label={t('hub.kpi.runs')} value={fmtInt(d.runs)} sub={t('hub.kpi.runsSub', { count: tests.length, days })} />
                <Kpi
                  label={t('hub.kpi.passRate')}
                  value={Number.isFinite(passRate) ? Math.round(passRate * 100) : '—'}
                  unit={Number.isFinite(passRate) ? '%' : undefined}
                  tone={passRate < 0.6 ? 'bad' : passRate < 0.9 ? 'warn' : undefined}
                  sub={t('hub.kpi.passRateSub', { passed: fmtInt(d.passed), finished: fmtInt(finished) })}
                />
                <Kpi
                  label={t('hub.kpi.failed')}
                  value={fmtInt(d.failed)}
                  tone={d.failed > 0 ? 'bad' : undefined}
                  sub={t('hub.kpi.failedSub', { n: fmtInt(d.errored) })}
                />
                <Kpi
                  label={t('hub.kpi.regressions')}
                  value={fmtInt(regressed)}
                  tone={regressed > 0 ? 'bad' : undefined}
                  sub={t('hub.kpi.regressionsSub')}
                />
                <Kpi label={t('hub.kpi.totalRequests')} value={fmtCompact(d.requests)} sub={t('hub.kpi.totalRequestsSub', { n: fmtInt(d.requests) })} />
              </div>
            ),
            'reports-runs-per-day': () => (
              <ChartCard title={t('hub.cards.perDay.title')} series={daySeries}>
                <StackedBarChart data={dayRows} series={daySeries} xKey="day" xFmt={dayFmt} height={236} />
              </ChartCard>
            ),
            'reports-recent-runs': () => (
              <div className="card" style={{ minWidth: 0 }}>
                <div className="card-head">
                  <h2>{t('hub.cards.recent.title')}</h2>
                  <span className="spacer" />
                  <Link to="/runs" className="text-2" style={{ fontSize: 12 }}>
                    {t('hub.recent.all')}
                  </Link>
                </div>
                {(d.recent_runs ?? []).length === 0 ? (
                  <div className="empty">{t('hub.recent.empty')}</div>
                ) : (
                  <div className="recent-list">
                    {(d.recent_runs ?? []).slice(0, 8).map((r) => (
                      <Link key={r.id} to={`/runs/${r.id}`} className="recent-item">
                        <StatusBadge status={r.status} />
                        <span className="recent-name">
                          <span className="recent-test">{r.test_name}</span>
                          <RunLabel label={r.label} />
                        </span>
                        <span className="num text-2 recent-p95">{r.summary ? `p95 ${fmtMs(r.summary.p95_ms)}` : ''}</span>
                        <span className="muted recent-when" title={fmtDateTime(r.started_at)}>
                          {timeAgo(r.started_at, now)}
                        </span>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ),
            'reports-test-health': () => (
              <div className="card">
                <div className="card-head">
                  <h2>{t('hub.cards.health.title')}</h2>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {t('hub.health.sub')}
                  </span>
                </div>
                {tests.length === 0 ? (
                  <EmptyState title={t('hub.health.emptyTitle')}>
                    {t('hub.health.emptyBody')}
                  </EmptyState>
                ) : (
                  <div className="table-wrap">
                    <table className="t health">
                      <thead>
                        <tr>
                          <th>{t('hub.health.cols.test')}</th>
                          <th>{t('hub.health.cols.latest')}</th>
                          <th className="num">p95</th>
                          <th className="num">{t('hub.health.cols.errorRate')}</th>
                          <th>{t('hub.health.cols.vsBaseline')}</th>
                          <th style={{ width: 150 }}>{t('hub.health.cols.passRate')}</th>
                          <th className="num">{t('hub.health.cols.runs')}</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {tests.map((h) => (
                          <HealthRow
                            key={h.test_id}
                            health={h}
                            now={now}
                            baselineId={baselineOf.get(h.test_id)}
                            badBaseline={badBaseline.has(h.test_id)}
                            onOpen={() => nav(`/reports/tests/${h.test_id}`)} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ),
          }}
        />
      )}
    </>
  );
}

function HealthRow({
  health: h,
  now,
  baselineId,
  badBaseline,
  onOpen,
}: {
  health: TestHealth;
  now: number;
  /** undefined = unknown (test list not loaded), '' = none. */
  baselineId: string | undefined;
  /** The test's baseline run did not pass, so its verdict is not shown. */
  badBaseline: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation('reports');
  const r = h.latest_run;
  const s = r?.summary;
  return (
    <tr style={{ cursor: 'pointer' }} onClick={onOpen}>
      <td className="name-cell">
        <Link to={`/reports/tests/${h.test_id}`} onClick={(e) => e.stopPropagation()}>
          {h.test_name}
        </Link>
      </td>
      <td>
        {r ? (
          <div className="row" style={{ gap: 6 }}>
            <StatusBadge status={r.status} />
            <RunLabel label={r.label} />
            <Link
              to={`/runs/${r.id}`}
              className="muted"
              style={{ fontSize: 12 }}
              title={fmtDateTime(r.started_at)}
              onClick={(e) => e.stopPropagation()}
            >
              {timeAgo(r.started_at, now)}
            </Link>
          </div>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="num">{fmtMs(s?.p95_ms)}</td>
      <td className={`num ${s && s.error_rate > 0.01 ? 'bad' : ''}`}>{fmtPct(s?.error_rate)}</td>
      <td>
        {r && baselineId === r.id ? (
          <BaselineBadge title={t('hub.health.row.isBaseline')} />
        ) : badBaseline ? (
          <span className="badge warn" title={t('hub.health.row.badBaselineTitle')}>
            {t('hub.health.row.badBaseline')}
          </span>
        ) : (
          <OverallBadge c={h.baseline} empty={<span className="muted">{baselineId === undefined ? '—' : t('hub.health.row.noBaseline')}</span>} />
        )}
      </td>
      <td>
        <PassRateBar rate={h.pass_rate} runs={h.run_count} />
      </td>
      <td className="num">{fmtInt(h.run_count)}</td>
      <td className="actions">
        <Link className="btn sm ghost" to={`/reports/tests/${h.test_id}`} onClick={(e) => e.stopPropagation()}>
          {t('hub.health.row.report')}
        </Link>
      </td>
    </tr>
  );
}
