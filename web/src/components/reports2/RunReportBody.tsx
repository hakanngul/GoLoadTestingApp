// The tabbed report of one finished (or still running) run: Overview /
// Performance / Diagnostics. It loads the per-second metrics, the error
// groups and the comparison run, builds the model and lays out the tabs.
// The page around it owns the run, the report and the test, because the
// page header needs them too.
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { isFinished, type Run, type RunReport, type Summary, type Test } from '../../api/types';
import { ErrorAlert, Loading } from '../ui';
import { useAsync, useNow, type AsyncState } from '../../lib/hooks';
import { trimPartialTail } from '../../lib/metrics';
import { windowParams, type WindowSel } from '../../lib/report';
import {
  baselineDiff,
  computeKpis,
  detectAnomalies,
  endpointRows,
  errorBreakdown,
  loadGeneratorResources,
  pickReference,
  recommendations,
  sloRows,
  toSeries,
} from '../../lib/reports2';
import { summarizeYaml, unitFor } from '../../lib/scenario';
import { DiagnosticsTab, SLICE_PARAM } from './DiagnosticsTab';
import { OverviewTab } from './OverviewTab';
import { PerformanceTab } from './PerformanceTab';
import { toChartRows } from './R2Charts';
import type { R2Model, R2Reference } from './R2Common';

const TABS = ['overview', 'performance', 'diagnostics'] as const;
type TabId = (typeof TABS)[number];

/** Poll interval while the run is still queued / running. */
export const LIVE_POLL_MS = 5000;

const EMPTY_SUMMARY: Summary = {
  requests: 0,
  errors: 0,
  dropped: 0,
  error_rate: 0,
  rps: 0,
  mean_ms: 0,
  p50_ms: 0,
  p90_ms: 0,
  p95_ms: 0,
  p99_ms: 0,
  max_ms: 0,
};

export function byNewest(a: Run, b: Run): number {
  return Date.parse(b.started_at) - Date.parse(a.started_at);
}

export function RunReportBody({
  run,
  report,
  win,
  test,
  live,
}: {
  run: Run;
  /** The report of the window the page shows (the page loads it). */
  report: AsyncState<RunReport>;
  /** The window of that report; the run to compare with is read over the same one. */
  win: WindowSel;
  /** The test of the run; its baseline picks the run to compare with. */
  test: Pick<AsyncState<Test | undefined>, 'data' | 'error'>;
  /** The run has not finished: keep reloading. */
  live: boolean;
}) {
  const { t } = useTranslation('reports');
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: TabId = TABS.some((x) => x === tabParam) ? (tabParam as TabId) : 'overview';
  const now = useNow(30000);
  const poll = live ? LIVE_POLL_MS : undefined;
  const id = run.id;
  const winKey = windowParams(win).toString();
  const status = run.status;

  const metrics = useAsync(() => api.runMetrics(id), [id, status], poll);
  const groups = useAsync(() => api.runErrorGroups(id), [id, status], poll);
  const testId = run.test_id;
  const testRuns = useAsync(() => (testId ? api.listRuns({ testId, limit: 50 }) : Promise.resolve([] as Run[])), [testId, status]);

  // The run to compare with: baseline, else the previous passed run.
  const testSettled = !!testId && (test.data !== undefined || !!test.error) && (testRuns.data !== undefined || !!testRuns.error);
  const ref = useMemo(
    () => (testSettled ? pickReference(run, test.data?.baseline_run_id, testRuns.data ?? []) : null),
    [run, testSettled, test.data, testRuns.data],
  );
  const refId = ref?.runId ?? '';
  const refReport = useAsync(() => (refId ? api.runReport(refId, win) : Promise.resolve(null)), [refId, winKey]);

  const rep = report.data && report.data.run.id === id ? report.data : undefined;
  const scenario = useMemo(() => summarizeYaml(run.yaml), [run.yaml]);

  const model: R2Model = useMemo(() => {
    const points = metrics.data ?? [];
    const summary = rep?.summary ?? run.summary ?? EMPTY_SUMMARY;
    const rows = toChartRows(toSeries(isFinished(run.status) ? trimPartialTail(points) : points));
    const kpis = computeKpis(run, summary, points);
    const endpoints = endpointRows(summary, run.yaml, kpis.durationSec);
    const errors = errorBreakdown(groups.data ?? []);
    const slo = sloRows(rep ? rep.thresholds : run.thresholds);
    const anomalies = detectAnomalies(points);
    const resources = loadGeneratorResources(run, points);

    let reference: R2Reference;
    if (!testSettled) reference = { state: 'loading' };
    else if (!ref) reference = { state: 'none' };
    else if (refReport.error) reference = { state: 'error', error: refReport.error };
    else if (!refReport.data || refReport.data.run.id !== ref.runId) reference = { state: 'loading' };
    else
      reference = {
        state: 'ready',
        source: ref.source,
        run: refReport.data.run,
        summary: refReport.data.summary,
        diff: baselineDiff(summary, refReport.data.summary),
      };

    const recs = recommendations({
      kpis,
      endpoints,
      errors,
      slo,
      anomalies,
      diff: reference.state === 'ready' ? reference.diff : null,
      loadGeneratorCpuPeak: resources.cpuPeak,
    });
    const sameTest = (testRuns.data ?? []).filter((x) => isFinished(x.status) || x.id === run.id).sort(byNewest);
    return {
      run,
      report: rep,
      summary,
      points,
      rows,
      hasP90: rows.some((x) => x.p90 !== null),
      kpis,
      endpoints,
      errors,
      groups: groups.data ?? [],
      groupsLoading: groups.loading,
      slo,
      anomalies,
      resources,
      reference,
      recommendations: recs,
      sameTest,
      targetUnit: scenario ? unitFor(scenario.model) : 'it/s',
    };
  }, [run, rep, metrics.data, groups.data, groups.loading, testSettled, ref, refReport.data, refReport.error, testRuns.data, scenario]);

  // Wait for the first report + metrics response of a finished run.
  const settling = !live && ((!report.data && !report.error) || (!metrics.data && !metrics.error));
  if (settling) return <Loading />;

  const setTab = (id: TabId) => {
    const next = new URLSearchParams(params);
    next.delete(SLICE_PARAM);
    if (id === 'overview') next.delete('tab');
    else next.set('tab', id);
    setParams(next, { replace: true });
  };

  return (
    <div className="r2">
      {report.error && !rep ? (
        <div className="r2-alert">
          <ErrorAlert error={report.error} title={t('r2.body.reportFailed')} />
        </div>
      ) : null}
      {metrics.error ? (
        <div className="r2-alert">
          <ErrorAlert error={metrics.error} title={t('r2.body.metricsFailed')} />
        </div>
      ) : metrics.data && metrics.data.length === 0 ? (
        <div className="alert warn r2-alert">{t('r2.body.noMetrics')}</div>
      ) : null}
      {groups.error ? (
        <div className="r2-alert">
          <ErrorAlert error={groups.error} title={t('r2.body.groupsFailed')} />
        </div>
      ) : null}

      <div className="tabs r2-tabs no-print" role="tablist" aria-label={t('r2.body.sections')}>
        {TABS.map((id) => (
          <button
            key={id}
            role="tab"
            id={`r2-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="r2-panel"
            className={tab === id ? 'on' : ''}
            onClick={() => setTab(id)}
          >
            {t(`r2.tabs.${id}`)}
          </button>
        ))}
      </div>
      <div id="r2-panel" role="tabpanel" aria-labelledby={`r2-tab-${tab}`} className="r2-panel">
        {tab === 'overview' && <OverviewTab m={model} now={now} />}
        {tab === 'performance' && <PerformanceTab m={model} />}
        {tab === 'diagnostics' && <DiagnosticsTab m={model} />}
      </div>
    </div>
  );
}
