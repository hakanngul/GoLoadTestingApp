import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import type { Run, TrendPoint } from '../api/types';
import { ChartCard, TrendChart, usePalette, yMs, yPct, type Series, type TrendRow } from '../components/charts';
import { BaselineBadge, OverallBadge, RunLabel, WindowControl } from '../components/report';
import { EmptyState, ErrorAlert, Icon, Loading, StatusBadge } from '../components/ui';
import { getLang } from '../i18n/lang.ts';
import { fmtDateTime, fmtMs, fmtPct, fmtRps, fmtSeconds, runDurationS } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { CardPage } from '../components/cards/CardPage';
import type { CardMeta } from '../lib/pageLayout';
import { ownCard, SHARED_CARDS } from '../lib/sharedCards';
import { Kpi } from '../components/ui';
import {
  compareSummaries,
  fmtShortDate,
  isDefaultWindow,
  MAX_COMPARE,
  parseWindow,
  windowLabel,
  windowParams,
  type WindowSel,
} from '../lib/report';

/**
 * The card catalog: a result row on top, then the baseline and the trend
 * charts. Built when the page renders (not at module load) so the titles and
 * descriptions follow the language.
 */
function buildCatalog(t: TFunction<['reports', 'common']>): CardMeta[] {
  // Copied here, not at module load: the titles are getters that follow the language.
  const sharedOff = SHARED_CARDS.map((c): CardMeta => ({ ...c, defaultVisible: false }));
  const BASELINE = ownCard('tr-baseline', t('testReport.cards.baseline.title'), t('testReport.cards.baseline.desc'), [8, 12], 12);
  const LATENCY = ownCard('tr-latency', t('testReport.cards.latency.title'), t('testReport.cards.latency.desc'), [8, 12], 12);
  const THROUGHPUT = ownCard('tr-throughput', t('testReport.cards.throughput.title'), t('testReport.cards.throughput.desc'), [6, 8, 12], 6);
  const ERROR_RATE = ownCard('tr-error-rate', t('testReport.cards.errorRate.title'), t('testReport.cards.errorRate.desc'), [6, 8, 12], 6);
  const RUNS = ownCard('tr-runs', t('testReport.cards.runs.title'), t('testReport.cards.runs.desc'), [8, 12], 12);
  const LATEST = ownCard('tr-latest', t('testReport.cards.latest.title'), t('testReport.cards.latest.desc'), [3, 4, 6], 4);
  const PASS_RATE = ownCard('tr-pass-rate', t('testReport.cards.passRate.title'), t('testReport.cards.passRate.desc'), [3, 4, 6], 4);
  const BEST_WORST = ownCard('tr-best-worst', t('testReport.cards.bestWorst.title'), t('testReport.cards.bestWorst.desc'), [3, 4, 6], 4);
  return [LATEST, PASS_RATE, BEST_WORST, BASELINE, LATENCY, THROUGHPUT, ERROR_RATE, RUNS, ...sharedOff];
}

function LatestCard({ points }: { points: TrendPoint[] }) {
  const { t } = useTranslation(['reports', 'common']);
  const last = points[points.length - 1];
  if (!last) return <Kpi label={t('testReport.latest.label')} value="—" sub={t('testReport.noFinishedRun')} />;
  return (
    <Kpi
      label={t('testReport.latest.label')}
      value={fmtMs(last.summary.p95_ms)}
      unit="p95"
      tone={last.status === 'passed' ? undefined : 'bad'}
      sub={t('testReport.latest.sub', {
        status: t(`common:status.${last.status}`),
        errors: fmtPct(last.summary.error_rate),
        date: fmtShortDate(last.started_at, true),
      })}
    />
  );
}

function PassRateCard({ runs }: { runs: Run[] }) {
  const { t } = useTranslation('reports');
  const done = runs.filter((r) => r.status === 'passed' || r.status === 'failed' || r.status === 'error' || r.status === 'stopped');
  const passed = done.filter((r) => r.status === 'passed').length;
  const rate = done.length ? passed / done.length : NaN;
  return (
    <Kpi
      label={t('testReport.passRate.label')}
      value={Number.isFinite(rate) ? Math.round(rate * 100) : '—'}
      unit={Number.isFinite(rate) ? '%' : undefined}
      tone={rate < 0.6 ? 'bad' : rate < 0.9 ? 'warn' : undefined}
      sub={t('testReport.passRate.sub', { passed, total: done.length })}
    />
  );
}

function BestWorstCard({ points }: { points: TrendPoint[] }) {
  const { t } = useTranslation('reports');
  if (points.length === 0) return <Kpi label={t('testReport.bestWorst.label')} value="—" sub={t('testReport.noFinishedRun')} />;
  const sorted = [...points].sort((a, b) => a.summary.p95_ms - b.summary.p95_ms);
  const best = sorted[0];
  const worst = sorted[sorted.length - 1];
  return (
    <Kpi
      label={t('testReport.bestWorst.label')}
      value={fmtMs(best.summary.p95_ms)}
      sub={t('testReport.bestWorst.sub', { p95: fmtMs(worst.summary.p95_ms), date: fmtShortDate(worst.started_at, true) })}
    />
  );
}

export function TestReportPage() {
  const { t } = useTranslation(['reports', 'common']);
  const catalog = useMemo(() => buildCatalog(t), [t]);
  const { id = '' } = useParams<{ id: string }>();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const win = parseWindow(params);
  const winKey = win.kind;
  const test = useAsync(() => api.getTest(id), [id]);
  const trend = useAsync(() => api.trend(id, { limit: 30, window: win }), [id, winKey]);
  const runs = useAsync(() => api.listRuns({ testId: id, limit: 200 }), [id]);
  const pal = usePalette();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [actionErr, setActionErr] = useState<unknown>(null);

  const points = trend.data ?? [];
  const baselineId = test.data ? test.data.baseline_run_id ?? '' : points.find((p) => p.is_baseline)?.run_id ?? '';
  const baseline = points.find((p) => p.run_id === baselineId);
  const runById = useMemo(() => new Map((runs.data ?? []).map((r) => [r.id, r])), [runs.data]);

  const rows: TrendRow[] = useMemo(
    () =>
      points.map((p, i) => ({
        idx: i,
        name: p.label || fmtShortDate(p.started_at),
        title: `${p.label ? `${p.label} · ` : ''}${fmtShortDate(p.started_at, true)}`,
        baseline: p.run_id === baselineId,
        p95_ms: p.summary.p95_ms,
        p99_ms: p.summary.p99_ms,
        rps: p.summary.rps,
        error_rate: p.summary.error_rate,
      })),
    [points, baselineId],
  );
  const baseIdx = rows.find((r) => r.baseline)?.idx;
  const latSeries: Series[] = [
    { key: 'p95_ms', label: 'p95', color: pal['--series-1'] },
    { key: 'p99_ms', label: 'p99', color: pal['--series-gray-1'] },
  ];
  const rpsSeries: Series[] = [{ key: 'rps', label: 'RPS', color: pal['--series-1'] }];
  const errSeries: Series[] = [{ key: 'error_rate', label: t('metric.errorRate'), color: pal['--series-red'] }];

  const setWindow = (w: WindowSel) => {
    const next = new URLSearchParams(params);
    for (const k of ['window', 'from', 'to']) next.delete(k);
    if (!isDefaultWindow(w)) windowParams(w).forEach((v, k) => next.set(k, v));
    setParams(next, { replace: true });
  };

  const setBaseline = async (runId: string) => {
    setBusy(runId || 'clear');
    setActionErr(null);
    try {
      const updated = await api.setBaseline(id, runId);
      test.setData(updated);
      trend.reload();
    } catch (e) {
      setActionErr(e);
    } finally {
      setBusy('');
    }
  };

  const toggle = (rid: string) =>
    setSelected((s) => (s.includes(rid) ? s.filter((x) => x !== rid) : s.length >= MAX_COMPARE ? s : [...s, rid]));

  const compareSelected = () => {
    // Reference = the baseline when selected, else the oldest selected run.
    const chrono = points.filter((p) => selected.includes(p.run_id)).map((p) => p.run_id);
    const ordered = chrono.includes(baselineId) ? [baselineId, ...chrono.filter((x) => x !== baselineId)] : chrono;
    const q = new URLSearchParams({ runs: ordered.join(',') });
    if (!isDefaultWindow(win)) q.set('window', win.kind);
    nav(`/compare?${q.toString()}`);
  };

  const latest = points[points.length - 1];
  const latestCmp =
    latest && baseline && latest.run_id !== baseline.run_id
      ? compareSummaries(baseline.summary, latest.summary, 0.1, { ref: baseline.run_id, cand: latest.run_id })
      : undefined;

  if (test.error) return <ErrorAlert error={test.error} title={t('testReport.loadFailed')} />;

  return (
    <>
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="breadcrumb">
            <Link to="/reports">{t('testReport.crumbReports')}</Link> / {t('testReport.crumb')}
          </div>
          <h1>{test.data?.name ?? '…'}</h1>
          <div className="page-sub">
            {t('testReport.subtitle', { count: points.length, window: windowLabel(win) })}
          </div>
        </div>
        <span className="spacer" />
        <WindowControl value={win} onChange={setWindow} allowCustom={false} />
        <Link className="btn" to={`/runs?test=${id}`}>
          {t('testReport.allRuns')}
        </Link>
        <Link className="btn" to={`/tests/${id}`}>
          <Icon name="edit" size={14} /> {t('testReport.editTest')}
        </Link>
      </div>

      <ErrorAlert error={actionErr} title={t('testReport.baselineError')} />
      {trend.error && !trend.data ? <ErrorAlert error={trend.error} title={t('testReport.trendFailed')} /> : null}

      {trend.loading && !trend.data ? (
        <Loading />
      ) : (
        <CardPage
          pageId="reports.test"
          catalog={catalog}
          own={{
            'tr-baseline': () => (
              <div className="baseline-strip card">
                {baseline ? (
                  <>
                    <BaselineBadge />
                    {baseline.status !== 'passed' && (
                      <span className="badge warn" title={t('testReport.baselineCard.badTitle')}>
                        {t('testReport.baselineCard.thisRun', {
                          status: baseline.status === 'error' ? t('testReport.baselineCard.errored') : t(`common:status.${baseline.status}`),
                        })}
                      </span>
                    )}
                    <span className="bs-name">
                      <RunLabel label={baseline.label} /> <span className="text-2">{fmtDateTime(baseline.started_at)}</span>
                    </span>
                    <span className="bs-metrics num text-2">
                      <Trans
                        t={t}
                        i18nKey="testReport.baselineCard.metrics"
                        values={{
                          p95: fmtMs(baseline.summary.p95_ms),
                          p99: fmtMs(baseline.summary.p99_ms),
                          rps: fmtRps(baseline.summary.rps),
                          errors: fmtPct(baseline.summary.error_rate),
                        }}
                        components={{ b: <b /> }}
                      />
                    </span>
                    <span className="spacer" />
                    {latestCmp && baseline.status === 'passed' && (
                      <span className="row" style={{ gap: 6 }}>
                        <span className="muted">
                          {t('testReport.baselineCard.latestVs', { name: latest.label || t('testReport.baselineCard.runWord') })}
                        </span>
                        <OverallBadge c={latestCmp} />
                      </span>
                    )}
                    <button className="btn sm ghost" onClick={() => setBaseline('')} disabled={busy !== ''}>
                      {t('testReport.clearBaseline')}
                    </button>
                  </>
                ) : baselineId ? (
                  <span className="muted">{t('testReport.baselineCard.older')}</span>
                ) : (
                  <>
                    <span className="muted">
                      <Trans t={t} i18nKey="testReport.baselineCard.none" components={{ b: <b /> }} />
                    </span>
                  </>
                )}
              </div>
            ),
            'tr-latency': () => (
              <ChartCard title={t('testReport.charts.latency')} series={latSeries}>
                <TrendChart data={rows} series={latSeries} fmt={fmtMs} yFmt={yMs} height={220} baselineIdx={baseIdx} />
              </ChartCard>
            ),
            'tr-throughput': () => (
              <ChartCard title={t('testReport.charts.throughput')} series={rpsSeries}>
                <TrendChart data={rows} series={rpsSeries} fmt={fmtRps} height={170} baselineIdx={baseIdx} />
              </ChartCard>
            ),
            'tr-error-rate': () => (
              <ChartCard title={t('testReport.charts.errorRate')} series={errSeries}>
                <TrendChart data={rows} series={errSeries} fmt={(v) => fmtPct(v)} yFmt={yPct} height={170} baselineIdx={baseIdx} />
              </ChartCard>
            ),
            'tr-runs': () => (
              <div className="card">
                <div className="card-head">
                  <h2>{t('testReport.cards.runs.title')}</h2>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {t('testReport.runs.sub', { window: windowLabel(win).toLocaleLowerCase(getLang()) })}
                  </span>
                  <span className="spacer" />
                  {selected.length > 0 && (
                    <button className="btn sm ghost" onClick={() => setSelected([])}>
                      {t('testReport.runs.clearSelection')}
                    </button>
                  )}
                  <button
                    className="btn sm primary"
                    disabled={selected.length < 2}
                    onClick={compareSelected}
                    title={selected.length < 2 ? t('testReport.runs.selectHint') : undefined}
                  >
                    <Icon name="compare" size={13} /> {t('testReport.runs.compareSelected')}
                    {selected.length ? ` (${selected.length})` : ''}
                  </button>
                </div>
                {points.length === 0 ? (
                  <EmptyState title={t('testReport.runs.emptyTitle')}>
                    <Trans t={t} i18nKey="testReport.runs.emptyBody" components={{ a: <Link to="/tests" /> }} />
                  </EmptyState>
                ) : (
                  <div className="table-wrap">
                    <table className="t">
                      <thead>
                        <tr>
                          <th style={{ width: 28 }} />
                          <th>{t('testReport.cols.run')}</th>
                          <th>{t('testReport.cols.status')}</th>
                          <th className="num">{t('testReport.cols.duration')}</th>
                          <th className="num">{t('testReport.cols.workers')}</th>
                          <th className="num">p95</th>
                          <th className="num">{t('testReport.cols.errorPct')}</th>
                          <th className="num">RPS</th>
                          <th>{t('testReport.cols.vsBaseline')}</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {[...points].reverse().map((p) => (
                          <TrendRunRow
                            key={p.run_id}
                            p={p}
                            run={runById.get(p.run_id)}
                            baseline={baseline}
                            isBaseline={p.run_id === baselineId}
                            checked={selected.includes(p.run_id)}
                            canCheck={selected.includes(p.run_id) || selected.length < MAX_COMPARE}
                            busy={busy === p.run_id}
                            onToggle={() => toggle(p.run_id)}
                            onSetBaseline={() => setBaseline(p.run_id)}
                            onClearBaseline={() => setBaseline('')}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ),
            'tr-latest': () => <LatestCard points={points} />,
            'tr-pass-rate': () => <PassRateCard runs={runs.data ?? []} />,
            'tr-best-worst': () => <BestWorstCard points={points} />,
          }}
        />
      )}
    </>
  );
}

function TrendRunRow({
  p,
  run,
  baseline,
  isBaseline,
  checked,
  canCheck,
  busy,
  onToggle,
  onSetBaseline,
  onClearBaseline,
}: {
  p: TrendPoint;
  run: Run | undefined;
  baseline: TrendPoint | undefined;
  isBaseline: boolean;
  checked: boolean;
  canCheck: boolean;
  busy: boolean;
  onToggle: () => void;
  onSetBaseline: () => void;
  onClearBaseline: () => void;
}) {
  const { t } = useTranslation('reports');
  const s = p.summary;
  const cmp =
    baseline && !isBaseline
      ? compareSummaries(baseline.summary, s, 0.1, { ref: baseline.run_id, cand: p.run_id })
      : undefined;
  return (
    <tr className={checked ? 'row-selected' : ''}>
      <td>
        <input
          type="checkbox"
          checked={checked}
          disabled={!canCheck}
          onChange={onToggle}
          aria-label={t('testReport.row.select', { name: p.label || p.run_id })}
          title={canCheck ? undefined : t('testReport.row.upTo', { max: MAX_COMPARE })}
        />
      </td>
      <td>
        <div className="row" style={{ gap: 6 }}>
          {p.label ? <RunLabel label={p.label} /> : null}
          <Link to={`/runs/${p.run_id}`} className={p.label ? 'muted' : ''} style={{ fontSize: 12 }}>
            {fmtShortDate(p.started_at, true)}
          </Link>
          {run?.notes ? (
            <span className="notes-dot" title={run.notes}>
              {t('testReport.row.notes')}
            </span>
          ) : null}
        </div>
      </td>
      <td>
        <StatusBadge status={p.status} />
      </td>
      <td className="num">{run ? fmtSeconds(runDurationS(run.started_at, run.finished_at)) : '—'}</td>
      <td className="num">{p.workers || 1}</td>
      <td className="num">{fmtMs(s.p95_ms)}</td>
      <td className={`num ${s.error_rate > 0.01 ? 'bad' : ''}`}>{fmtPct(s.error_rate)}</td>
      <td className="num">{fmtRps(s.rps)}</td>
      <td>{isBaseline ? <BaselineBadge /> : <OverallBadge c={cmp} empty={<span className="muted">—</span>} />}</td>
      <td className="actions">
        {isBaseline ? (
          <button className="btn sm ghost" onClick={onClearBaseline} disabled={busy}>
            {t('testReport.clearBaseline')}
          </button>
        ) : (
          <button
            className="btn sm ghost"
            onClick={onSetBaseline}
            disabled={busy || p.status !== 'passed'}
            title={p.status === 'passed' ? t('testReport.row.setBaselineTitle') : t('testReport.row.onlyPassed')}
          >
            <Icon name="flag" size={12} /> {t('testReport.row.setBaseline')}
          </button>
        )}
        <Link className="btn sm" to={`/runs/${p.run_id}`}>
          {t('testReport.row.open')}
        </Link>
      </td>
    </tr>
  );
}
