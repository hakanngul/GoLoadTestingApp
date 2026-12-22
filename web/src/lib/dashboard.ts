// Dashboard: pure calculations behind the operational dashboard
// (src/pages/DashboardPage.tsx). Inputs are what the API already returns
// (runs, tests, overview, workers, per-second metrics, run report, error
// groups); nothing is fetched here and nothing is invented: a value the
// backend does not provide is null (shown as N/A), never 0.
//
// Scope rules:
// - "Live" values come only from active (queued/running) runs. Without an
//   active run they are null and the card says "No active test".
// - Period values (requests, recent runs, trend) follow the date filter.

import { isFinished } from '../api/types.ts';
import type {
  ErrorGroup,
  MetricPoint,
  Overview,
  Run,
  RunReport,
  Schedule,
  ScheduleStatus,
  Summary,
  Test,
  TestHealth as OverviewTestHealth,
  Worker,
} from '../api/types.ts';
import { t } from '../i18n/index.ts';
import { getLang } from '../i18n/lang.ts';
import { trServer } from '../i18n/server.ts';
import { dash, fmtInt, fmtPct, timeAgo } from './format.ts';
import { overallVerdict, regressionText } from './report.ts';
import { detectAnomalies, fmtSloActual, slowestEndpoints, sloRows } from './reports2.ts';
import type { EndpointRow, ErrorSlice, SloRow } from './reports2.ts';
import { summarizeYaml } from './scenario.ts';
import { isMasterWorker, remoteWorkers } from './workers.ts';

// ---------- internal helpers ----------

const DAY_MS = 86_400_000;

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function num(v: number | undefined | null): number {
  return finite(v) ? v : 0;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** Epoch ms of an RFC 3339 time; NaN when missing or invalid. */
function ms(iso: string | undefined | null): number {
  return iso ? Date.parse(iso) : NaN;
}

/** The point with the highest elapsed second; null for no points. */
function latestPoint(points: MetricPoint[]): MetricPoint | null {
  let best: MetricPoint | null = null;
  for (const p of points ?? []) if (!best || num(p.elapsed) >= num(best.elapsed)) best = p;
  return best;
}

/** Load model and peak target of a run's frozen scenario; null when the YAML is missing or unparsable. */
function scenarioInfo(yaml: string): { model: 'closed' | 'open'; peak: number | null } | null {
  if (!yaml || !yaml.trim()) return null;
  const s = summarizeYaml(yaml);
  if (!s) return null;
  return { model: s.model, peak: s.peak > 0 ? s.peak : null };
}

/** Finished runs that produce comparable results (error runs have no reliable summary). */
function isResultRun(r: Pick<Run, 'status'>): boolean {
  return r.status === 'passed' || r.status === 'failed' || r.status === 'stopped';
}

/** Cumulative totals over per-second points; null without requests. */
function pointTotals(points: MetricPoint[]): { requests: number; errors: number; p95Ms: number } | null {
  let requests = 0;
  let errors = 0;
  let p95Weighted = 0;
  for (const p of points ?? []) {
    const r = num(p.requests);
    requests += r;
    errors += num(p.errors);
    p95Weighted += r * num(p.p95_ms);
  }
  if (requests <= 0) return null;
  return { requests, errors, p95Ms: p95Weighted / requests };
}

/**
 * Cumulative P95 / errors / error rate of the focus run: the report summary
 * when it has requests, else derived from the per-second points (P95 is then
 * the request-weighted mean of the per-second P95 values, an approximation).
 * null when the run has no requests yet.
 */
function focusTotals(focus: FocusRunData): { p95Ms: number; errors: number; requests: number; errorRate: number } | null {
  const s: Summary | undefined = focus.report?.summary;
  if (s && num(s.requests) > 0) {
    const errorRate = finite(s.error_rate) ? s.error_rate : num(s.errors) / s.requests;
    return { p95Ms: num(s.p95_ms), errors: num(s.errors), requests: s.requests, errorRate };
  }
  const t = pointTotals(focus.points);
  if (!t) return null;
  return { p95Ms: t.p95Ms, errors: t.errors, requests: t.requests, errorRate: t.errors / t.requests };
}

// ---------- raw data (filled by src/lib/dashboardData.ts) ----------

/** One active (queued/running) run with its per-second points so far. */
export interface LiveRunData {
  run: Run;
  points: MetricPoint[];
}

/**
 * The run the detail widgets (charts, SLO, errors, endpoints, health) show:
 * the first active run when there is one (live = true), else the newest
 * finished run in the period (live = false).
 */
export interface FocusRunData {
  run: Run;
  live: boolean;
  points: MetricPoint[];
  /** Full-window report (summary with by_step, thresholds); null when unavailable. */
  report: RunReport | null;
  errorGroups: ErrorGroup[];
  /** The focus run's error groups could not be loaded (errorGroups is then empty, not "no errors"). */
  errorGroupsFailed: boolean;
}

/** Error groups of one finished run of the period. */
export interface RunErrorGroups {
  run: Run;
  groups: ErrorGroup[];
}

export interface DashboardRaw {
  /** Epoch ms of the last successful refresh. */
  fetchedAt: number;
  /** Date filter in days (7 | 30 | 90). */
  days: number;
  tests: Test[];
  /** Newest first, every status (GET /api/runs?limit=200). */
  runs: Run[];
  /** GET /api/reports/overview?days=days */
  overview: Overview | null;
  /** GET /api/reports/overview?days=2*days (previous period = this minus overview). */
  overviewPrev: Overview | null;
  workers: Worker[];
  /** GET /api/schedules; null when the list could not be loaded. */
  schedules: Schedule[] | null;
  /** The extra data this refresh fetched (cards that need more show a skeleton until it arrives). */
  loadedNeeds: { focusRun: boolean; errorGroups: boolean };
  active: LiveRunData[];
  focus: FocusRunData | null;
  /** Finished runs of the period with summary.errors > 0 and their error groups (at most 30, newest first). */
  periodErrors: RunErrorGroups[];
  /** How many of those runs' error groups could not be loaded. */
  periodErrorsFailed: number;
}

/** queued or running. */
export function isActiveRun(r: Pick<Run, 'status'>): boolean {
  return r.status === 'queued' || r.status === 'running';
}

/**
 * The run the "focus" cards follow: the first active run, else (with
 * `includeFinished`) the newest finished run started inside the period.
 * `runs` is newest first, as the API returns it.
 */
export function pickFocusRun(runs: Run[], days: number, now: number, includeFinished: boolean): Run | undefined {
  const active = (runs ?? []).find(isActiveRun);
  if (active || !includeFinished) return active;
  const since = now - days * DAY_MS;
  return (runs ?? []).find((r) => isFinished(r.status) && ms(r.started_at) >= since);
}

// ---------- errors over the period ----------

function groupKeyOf(g: Pick<ErrorGroup, 'status' | 'message'>): string {
  return `${num(g.status)}\u0000${g.message}`;
}

/** The earlier / later of two RFC 3339 strings; an unparsable one loses to a parsable one. */
function pickTime(a: string, b: string, which: 'min' | 'max'): string {
  const ta = ms(a);
  const tb = ms(b);
  if (!Number.isFinite(ta)) return Number.isFinite(tb) ? b : a;
  if (!Number.isFinite(tb)) return a;
  return which === 'min' ? (tb < ta ? b : a) : tb > ta ? b : a;
}

/**
 * Merges the error groups of many runs: the same (status, normalized
 * message) becomes one group with the counts summed, first = earliest,
 * last = latest and step = the step with the most errors (ties: step name
 * order). Largest group first.
 */
export function mergeErrorGroups(list: RunErrorGroups[]): ErrorGroup[] {
  const merged = new Map<string, { group: ErrorGroup; steps: Map<string, number> }>();
  for (const { groups } of list ?? []) {
    for (const g of groups ?? []) {
      const count = num(g.count);
      if (count <= 0) continue;
      const key = groupKeyOf(g);
      const cur = merged.get(key);
      if (!cur) {
        const copy: ErrorGroup = { step: g.step, status: g.status, message: g.message, count, first: g.first, last: g.last };
        if (g.sample) copy.sample = g.sample;
        merged.set(key, { group: copy, steps: new Map([[g.step, count]]) });
        continue;
      }
      const m = cur.group;
      if (!m.sample && g.sample) m.sample = g.sample;
      m.count += count;
      m.first = pickTime(m.first, g.first, 'min');
      m.last = pickTime(m.last, g.last, 'max');
      cur.steps.set(g.step, (cur.steps.get(g.step) ?? 0) + count);
    }
  }
  const out: ErrorGroup[] = [];
  for (const { group, steps } of merged.values()) {
    let bestStep = group.step;
    let bestCount = -1;
    for (const [step, count] of steps) {
      if (count > bestCount || (count === bestCount && step.localeCompare(bestStep) < 0)) {
        bestStep = step;
        bestCount = count;
      }
    }
    group.step = bestStep;
    out.push(group);
  }
  return out.sort(
    (a, b) =>
      b.count - a.count || a.step.localeCompare(b.step) || a.message.localeCompare(b.message) || num(a.status) - num(b.status),
  );
}

/**
 * The runs that contributed errors to a slice, most errors first (then
 * newest first), for the "open the run" drill-down. A run contributes the
 * counts of its groups whose (status, message) is in the slice.
 */
export function runsForSlice(
  list: RunErrorGroups[],
  slice: ErrorSlice,
): { runId: string; testName: string; startedAt: string; count: number }[] {
  const keys = new Set((slice.groups ?? []).map(groupKeyOf));
  const out: { runId: string; testName: string; startedAt: string; count: number }[] = [];
  for (const { run, groups } of list ?? []) {
    let count = 0;
    for (const g of groups ?? []) if (keys.has(groupKeyOf(g))) count += num(g.count);
    if (count > 0) out.push({ runId: run.id, testName: run.test_name, startedAt: run.started_at, count });
  }
  return out.sort(
    (a, b) => b.count - a.count || ms(b.startedAt) - ms(a.startedAt) || a.runId.localeCompare(b.runId),
  );
}

// ---------- KPIs ----------

export interface DashboardKpis {
  activeTests: { count: number; totalTests: number };
  /** Requests in the period; change vs the previous period of the same length (relative, null when prev is 0 / unknown). */
  totalRequests: { value: number | null; previous: number | null; change: number | null };
  /** Sum over active runs of the latest second's RPS; peak = highest per-second sum seen. null without active runs. */
  liveRps: { value: number | null; peak: number | null };
  /** Sum over active runs of the latest second's concurrent VUs; target = sum of the profile targets (closed model only, else null). */
  activeVus: { value: number | null; target: number | null };
  /**
   * P95 of the focus run when it is live (cumulative, from its report
   * summary), with the previous finished run of the same test for context.
   * scope = test name shown on the card. null without an active run.
   */
  p95: { value: number | null; previous: number | null; scope: string | null };
  /**
   * Error rate (fraction) and error count of the same live focus run (same scope). null without an active run.
   * period: over the runs started in the period (any status) that have a summary,
   * sum(errors) / sum(requests); all null without such runs, value null without requests.
   */
  errorRate: {
    value: number | null;
    errors: number | null;
    scope: string | null;
    period: { value: number | null; errors: number | null; requests: number | null };
  };
  /** Newest finished run, for "Last run: ..." on live cards when nothing is active. */
  lastRun: Run | null;
}

export function computeDashboardKpis(raw: DashboardRaw): DashboardKpis {
  const { runs, tests, overview, overviewPrev, active, focus } = raw;

  // Active runs: the ones with live data plus any active run only the run list knows.
  const activeRuns = new Map<string, Run>();
  for (const r of runs ?? []) if (isActiveRun(r)) activeRuns.set(r.id, r);
  for (const a of active ?? []) activeRuns.set(a.run.id, a.run);
  const activeTestIds = new Set([...activeRuns.values()].map((r) => r.test_id));

  const requests = overview && finite(overview.requests) ? overview.requests : null;
  let previous: number | null = null;
  if (requests !== null && overviewPrev && finite(overviewPrev.requests)) {
    const diff = overviewPrev.requests - requests;
    previous = diff >= 0 ? diff : null;
  }
  const change = requests !== null && previous !== null && previous > 0 ? (requests - previous) / previous : null;

  // Live values come from the latest second of each active run that has points.
  let liveRps: DashboardKpis['liveRps'] = { value: null, peak: null };
  let activeVus: DashboardKpis['activeVus'] = { value: null, target: null };
  const withPoints = (active ?? []).filter((a) => a.points.length > 0);
  if (withPoints.length > 0) {
    let rpsNow = 0;
    let vusNow = 0;
    let targetNow = 0;
    let allClosed = true;
    // Peak: highest per-second sum of the runs' RPS, aligned by elapsed second
    // (runs started at different moments are lined up by their own elapsed
    // time, not wall-clock time, so this approximates the combined peak).
    const bySecond = new Map<number, number>();
    for (const a of withPoints) {
      const last = latestPoint(a.points);
      if (last) {
        rpsNow += num(last.rps);
        vusNow += num(last.active);
        targetNow += num(last.target);
      }
      if (scenarioInfo(a.run.yaml)?.model !== 'closed') allClosed = false;
      for (const p of a.points) {
        const sec = Math.floor(num(p.elapsed));
        bySecond.set(sec, (bySecond.get(sec) ?? 0) + num(p.rps));
      }
    }
    let peak = 0;
    for (const v of bySecond.values()) peak = Math.max(peak, v);
    liveRps = { value: rpsNow, peak: Math.max(peak, rpsNow) };
    // The target is only meaningful when every active run is a closed (VU) model
    // and every one of them has reported a point.
    const allReported = (active ?? []).every((a) => a.points.length > 0);
    activeVus = { value: vusNow, target: allClosed && allReported ? targetNow : null };
  }

  let p95: DashboardKpis['p95'] = { value: null, previous: null, scope: null };
  let errorRate: DashboardKpis['errorRate'] = {
    value: null,
    errors: null,
    scope: null,
    period: periodErrorRate(runs ?? [], raw.fetchedAt, raw.days),
  };
  if (focus && focus.live) {
    const scope = focus.run.test_name;
    const t = focusTotals(focus);
    p95 = { value: t ? t.p95Ms : null, previous: previousP95(runs ?? [], focus.run), scope };
    errorRate = { ...errorRate, value: t ? t.errorRate : null, errors: t ? t.errors : null, scope };
  }

  let lastRun: Run | null = null;
  for (const r of runs ?? []) {
    if (!isFinished(r.status)) continue;
    if (!lastRun || ms(r.started_at) > ms(lastRun.started_at)) lastRun = r;
  }

  return {
    activeTests: { count: activeTestIds.size, totalTests: (tests ?? []).length },
    totalRequests: { value: requests, previous, change },
    liveRps,
    activeVus,
    p95,
    errorRate,
    lastRun,
  };
}

/** sum(errors) / sum(requests) over the runs started in the period that have a summary. */
function periodErrorRate(runs: Run[], now: number, days: number): DashboardKpis['errorRate']['period'] {
  const since = now - days * DAY_MS;
  let requests = 0;
  let errors = 0;
  let any = false;
  for (const r of runs) {
    if (!r.summary || !(ms(r.started_at) >= since)) continue;
    any = true;
    requests += num(r.summary.requests);
    errors += num(r.summary.errors);
  }
  if (!any) return { value: null, errors: null, requests: null };
  return { value: requests > 0 ? errors / requests : null, errors, requests };
}

/** P95 of the newest finished run of the same test with a summary that started before `focus`. */
function previousP95(runs: Run[], focus: Run): number | null {
  const focusStart = ms(focus.started_at);
  let best: Run | null = null;
  for (const r of runs) {
    if (r.id === focus.id || r.test_id !== focus.test_id || !isResultRun(r) || !r.summary) continue;
    const start = ms(r.started_at);
    if (!Number.isFinite(start) || (Number.isFinite(focusStart) && start >= focusStart)) continue;
    if (!best || start > ms(best.started_at)) best = r;
  }
  return best?.summary ? num(best.summary.p95_ms) : null;
}

// ---------- active tests ----------

export interface ActiveRow {
  runId: string;
  testId: string;
  testName: string;
  /** Run label or "" */
  label: string;
  status: Run['status'];
  /** Latest second; null before the first point. */
  vus: number | null;
  /** Profile target at the latest second (closed model only, else null). */
  targetVus: number | null;
  /** vus / targetVus, 0..1, null when either is null or target is 0. */
  progress: number | null;
  rps: number | null;
  /** Latest second's P95 (ms). */
  p95Ms: number | null;
  /** Cumulative error rate over the points so far (sum errors / sum requests). */
  errorRate: number | null;
  /** Seconds since started_at (uses `now`). */
  elapsedSec: number;
  /** Environment guessed from the target host (STAGE, DEV, ...); null when the host says nothing. */
  env: string | null;
  /** Planned duration of the scenario in seconds; null when unknown. */
  totalSec: number | null;
  /** elapsedSec / totalSec, 0..1; null without a planned duration. */
  runProgress: number | null;
}

const ENV_WORDS: [string, string[]][] = [
  ['PREPROD', ['preprod', 'pre-prod']],
  ['STAGE', ['stage', 'staging', 'stg']],
  ['DEV', ['dev', 'develop', 'development']],
  ['UAT', ['uat']],
  ['QA', ['qa', 'test', 'testing']],
  ['PROD', ['prod', 'production']],
];

/**
 * The environment a target host names (https://www.stage.example.com is
 * STAGE). Only what the host spells out; null for anything else.
 */
export function envLabel(baseUrl: string | undefined | null): string | null {
  const raw = (baseUrl ?? '').trim();
  if (!raw) return null;
  let host = '';
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  const labels = host.split(/[^a-z0-9]+/).filter(Boolean);
  if (host === 'localhost' || host === '[::1]' || /^127\./.test(host)) return 'LOCAL';
  for (const [name, words] of ENV_WORDS) {
    if (labels.some((l) => words.includes(l))) return name;
  }
  return null;
}

export function activeRows(active: LiveRunData[], now: number): ActiveRow[] {
  return (active ?? []).map(({ run, points }): ActiveRow => {
    const last = latestPoint(points);
    const closed = scenarioInfo(run.yaml)?.model === 'closed';
    const vus = last ? num(last.active) : null;
    const targetVus = last && closed ? num(last.target) : null;
    const progress = vus !== null && targetVus !== null && targetVus > 0 ? clamp01(vus / targetVus) : null;
    const totals = pointTotals(points);
    const started = ms(run.started_at);
    const plan = summarizeYaml(run.yaml);
    const elapsedSec = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 1000)) : 0;
    const totalSec = plan && plan.total > 0 ? plan.total : null;
    return {
      runId: run.id,
      testId: run.test_id,
      testName: run.test_name,
      label: run.label ?? '',
      status: run.status,
      vus,
      targetVus,
      progress,
      rps: last ? num(last.rps) : null,
      p95Ms: last ? num(last.p95_ms) : null,
      errorRate: totals ? totals.errors / totals.requests : null,
      elapsedSec,
      env: envLabel(plan?.baseUrl),
      totalSec,
      runProgress: totalSec === null ? null : clamp01(elapsedSec / totalSec),
    };
  });
}

// ---------- recent runs ----------

export interface RecentRunRow {
  runId: string;
  testId: string;
  testName: string;
  status: Run['status'];
  /** Seconds; running runs count up to `now`. */
  durationSec: number;
  /** Average RPS of the run (summary.rps); the API stores no per-run peak RPS. */
  avgRps: number | null;
  p95Ms: number | null;
  errorRate: number | null;
  startedAt: string;
}

/** Runs started inside the period, newest first, at most `limit`. */
export function recentRunRows(runs: Run[], days: number, now: number, limit = 8): RecentRunRow[] {
  const since = now - days * DAY_MS;
  return (runs ?? [])
    .filter((r) => ms(r.started_at) >= since)
    .sort((a, b) => ms(b.started_at) - ms(a.started_at) || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit))
    .map((r): RecentRunRow => {
      const start = ms(r.started_at);
      const end = r.finished_at ? ms(r.finished_at) : isActiveRun(r) ? now : NaN;
      return {
        runId: r.id,
        testId: r.test_id,
        testName: r.test_name,
        status: r.status,
        durationSec: Number.isFinite(end) && end >= start ? Math.floor((end - start) / 1000) : 0,
        avgRps: r.summary ? num(r.summary.rps) : null,
        p95Ms: r.summary ? num(r.summary.p95_ms) : null,
        errorRate: r.summary ? num(r.summary.error_rate) : null,
        startedAt: r.started_at,
      };
    });
}

// ---------- regression status ----------

export interface RegressionRow {
  testId: string;
  testName: string;
  /** The latest finished run that was compared with the baseline. */
  runId: string;
  startedAt: string;
  /** The worst metric, e.g. "P95 +23%". */
  reason: string;
}

export interface RegressionSummary {
  /** Latest run is worse than the baseline beyond the tolerance, newest first. */
  regressed: RegressionRow[];
  /**
   * Tests whose baseline run did not pass (failed, stopped or errored). Every
   * difference against it is meaningless, so they are neither regressed nor
   * improved; the baseline needs to be replaced.
   */
  badBaseline: RegressionRow[];
  improved: number;
  unchanged: number;
  /** Tests without a baseline (or without a finished run to compare). */
  noComparison: number;
  tests: number;
}

/** Each test's latest run against its baseline (overview.tests), counted by verdict. */
export function regressionSummary(tests: OverviewTestHealth[] | null | undefined, runs: Run[] = []): RegressionSummary {
  const out: RegressionSummary = { regressed: [], badBaseline: [], improved: 0, unchanged: 0, noComparison: 0, tests: 0 };
  const byId = new Map((runs ?? []).map((r) => [r.id, r]));
  for (const th of tests ?? []) {
    out.tests++;
    const v = overallVerdict(th.baseline);
    // The reference run is only known when it is among the runs we were given.
    const ref = th.baseline ? byId.get(th.baseline.reference_run_id) : undefined;
    if (v !== 'none' && ref && ref.status !== 'passed') {
      out.badBaseline.push({
        testId: th.test_id,
        testName: th.test_name,
        runId: ref.id,
        startedAt: th.latest_run?.started_at ?? '',
        reason:
          ref.status === 'error'
            ? t('dashboard:lib.baselineErrored')
            : t('dashboard:lib.baselineStatus', { status: t(`common:status.${ref.status}`) }),
      });
    } else if (v === 'regressed') {
      out.regressed.push({
        testId: th.test_id,
        testName: th.test_name,
        runId: th.baseline?.candidate_run_id ?? th.latest_run?.id ?? '',
        startedAt: th.latest_run?.started_at ?? '',
        reason: regressionText(th.baseline),
      });
    } else if (v === 'improved') out.improved++;
    else if (v === 'unchanged') out.unchanged++;
    else out.noComparison++;
  }
  const newest = (a: RegressionRow, b: RegressionRow) => ms(b.startedAt) - ms(a.startedAt) || a.testName.localeCompare(b.testName);
  out.regressed.sort(newest);
  out.badBaseline.sort(newest);
  return out;
}

// ---------- scheduled runs ----------

export interface ScheduleRow {
  id: string;
  /** Test name, or suite name for a suite schedule. */
  name: string;
  isSuite: boolean;
  nextRunAt: string | null;
  lastStatus: ScheduleStatus | null;
  lastRunAt: string | null;
  lastMessage: string;
}

export interface ScheduleSummary {
  /** Enabled schedules whose last attempt was missed or failed, newest first. */
  attention: ScheduleRow[];
  /** Enabled schedules by next run time, soonest first. */
  upcoming: ScheduleRow[];
  enabled: number;
  total: number;
}

function scheduleRow(s: Schedule): ScheduleRow {
  const isSuite = !s.test_name && !!s.suite_name;
  return {
    id: s.id,
    name: (isSuite ? s.suite_name : s.test_name) || t('dashboard:schedules.unnamed'),
    isSuite,
    nextRunAt: s.next_run_at ?? null,
    lastStatus: s.last_status ?? null,
    lastRunAt: s.last_run_at ?? null,
    lastMessage: s.last_message ?? '',
  };
}

export function scheduleSummary(list: Schedule[] | null | undefined, upcomingLimit = 5, attentionLimit = 3): ScheduleSummary {
  const all = list ?? [];
  const enabled = all.filter((s) => s.enabled);
  const attention = enabled
    .filter((s) => s.last_status === 'missed' || s.last_status === 'error')
    .sort((a, b) => ms(b.last_run_at) - ms(a.last_run_at) || a.id.localeCompare(b.id))
    .slice(0, attentionLimit)
    .map(scheduleRow);
  const upcoming = enabled
    .filter((s) => Number.isFinite(ms(s.next_run_at)))
    .sort((a, b) => ms(a.next_run_at) - ms(b.next_run_at) || a.id.localeCompare(b.id))
    .slice(0, upcomingLimit)
    .map(scheduleRow);
  return { attention, upcoming, enabled: enabled.length, total: all.length };
}

// ---------- failed runs ----------

export interface FailedRunRow {
  runId: string;
  testName: string;
  status: Run['status'];
  startedAt: string;
  /** Failed thresholds, else the first line of the run error, else "". */
  reason: string;
}

export interface FailedRuns {
  rows: FailedRunRow[];
  /** Failed or errored runs started in the period. */
  failed: number;
  /** Finished runs started in the period. */
  finished: number;
}

const REASON_MAX = 120;

function failReason(r: Run): string {
  const failedSlo = sloRows(r.thresholds)
    .filter((s) => !s.passed)
    .map((s) => s.label);
  if (failedSlo.length > 0) return failedSlo.join(', ');
  const line = trServer((r.error ?? '').split('\n')[0].trim());
  return line.length > REASON_MAX ? `${line.slice(0, REASON_MAX - 1)}…` : line;
}

/** Failed and errored runs of the period, newest first, at most `limit`. */
export function failedRuns(runs: Run[], days: number, now: number, limit = 6): FailedRuns {
  const since = now - days * DAY_MS;
  const inPeriod = (runs ?? []).filter((r) => ms(r.started_at) >= since && isFinished(r.status));
  const bad = inPeriod
    .filter((r) => r.status === 'failed' || r.status === 'error')
    .sort((a, b) => ms(b.started_at) - ms(a.started_at) || a.id.localeCompare(b.id));
  return {
    rows: bad.slice(0, Math.max(0, limit)).map((r) => ({
      runId: r.id,
      testName: r.test_name,
      status: r.status,
      startedAt: r.started_at,
      reason: failReason(r),
    })),
    failed: bad.length,
    finished: inPeriod.length,
  };
}

// ---------- slowest endpoints ----------

/**
 * Endpoint rows (from reports2.endpointRows) with at least `minRequests`
 * requests (default: max(20, 1% of the busiest endpoint)), by P95
 * descending, at most n.
 */
export function slowestEndpointsMin(rows: EndpointRow[], n = 5, minRequests?: number): EndpointRow[] {
  const busiest = rows.reduce((m, r) => Math.max(m, num(r.requests)), 0);
  const min = minRequests ?? Math.max(20, busiest * 0.01);
  return slowestEndpoints(
    rows.filter((r) => num(r.requests) >= min),
    n,
  );
}

// ---------- performance trend ----------

export interface TrendRow {
  runId: string;
  testName: string;
  startedAt: string;
  /** summary.rps (average; no per-run peak is stored). */
  avgRps: number;
  p95Ms: number;
  errorRate: number;
  /** Peak target of the scenario (VUs or it/s) from the run's frozen YAML; null if unknown. */
  peakTarget: number | null;
  /** "closed" | "open" | null */
  model: 'closed' | 'open' | null;
}

/** The last n finished runs (passed/failed/stopped) with a summary, oldest first (chart order); only runs of `testId` when given. */
export function trendRows(runs: Run[], n = 7, testId?: string): TrendRow[] {
  return (runs ?? [])
    .filter((r) => isResultRun(r) && r.summary && Number.isFinite(ms(r.started_at)) && (testId === undefined || r.test_id === testId))
    .sort((a, b) => ms(b.started_at) - ms(a.started_at) || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, n))
    .reverse()
    .map((r): TrendRow => {
      const s = r.summary as Summary;
      const info = scenarioInfo(r.yaml);
      return {
        runId: r.id,
        testName: r.test_name,
        startedAt: r.started_at,
        avgRps: num(s.rps),
        p95Ms: num(s.p95_ms),
        errorRate: num(s.error_rate),
        peakTarget: info ? info.peak : null,
        model: info ? info.model : null,
      };
    });
}

/** True when the rows mix tests or load models, so the chart must say they are not directly comparable. */
export function trendIsMixed(rows: TrendRow[]): boolean {
  if (rows.length < 2) return false;
  const names = new Set(rows.map((r) => r.testName));
  const models = new Set(rows.map((r) => r.model).filter((m) => m !== null));
  return names.size > 1 || models.size > 1;
}

// ---------- test health ----------

export type HealthLevel = 'healthy' | 'warning' | 'critical';

export interface HealthPart {
  key: 'slo' | 'workers' | 'errors' | 'latency' | 'runs';
  label: string;
  /** Nominal weight 0..1 (0.30, 0.15, 0.20, 0.15, 0.20). */
  weight: number;
  /** 0..1, or null when the dimension has no data (its weight is then spread over the others). */
  score: number | null;
  /** One line explaining the score, e.g. "2 of 2 SLOs met". */
  detail: string;
}

export interface TestHealth {
  /** 0..100 rounded; null when no dimension has data. */
  score: number | null;
  level: HealthLevel | null;
  parts: HealthPart[];
  /** Checklist lines for the widget. */
  checks: { label: string; state: 'ok' | 'warn' | 'bad' | 'na' }[];
  /** The focus run the SLO / error / latency parts describe; null without a focus run. */
  scope: { testName: string; startedAt: string; live: boolean } | null;
}

/** Error rate at or below which the errors dimension scores 1, and at or above which it scores 0. */
const HEALTH_ERROR_OK = 0.01;
const HEALTH_ERROR_BAD = 0.05;
/** Recent runs score below which the health level is capped at warning. */
const HEALTH_RUNS_CAP = 0.5;
/** A live run counts as unstable when an anomaly ended within this many seconds of its latest point. */
const HEALTH_RECENT_SEC = 60;

/** Latency threshold metric: P50/P90/P95/P99/mean/max (e.g. "latency.p95", "p95_ms") or any "*_ms". */
function isLatencyMetric(metric: string): boolean {
  const m = metric.toLowerCase();
  return /p50|p90|p95|p99|mean|max/.test(m) || m.endsWith('_ms');
}

/**
 * Deterministic score, documented in the widget: SLO 30% (met / defined
 * thresholds of the focus run), workers 15% (connected / known; the
 * in-process generator counts as healthy), errors 20% (1 at <= 1% error
 * rate, linear down to 0 at 5%), latency 15% (latency thresholds met /
 * defined), recent runs 20% (passed / finished runs started in the period).
 * Missing dimensions are left out and the weights re-normalized.
 * Levels: >= 80 healthy, >= 50 warning, else critical. The level is capped
 * at warning when the recent runs part scores below HEALTH_RUNS_CAP (fewer
 * than half of the period's finished runs passed); critical stays critical
 * and the numeric score is not changed.
 */
export function testHealth(focus: FocusRunData | null, slo: SloRow[], workers: Worker[], periodRuns: Run[]): TestHealth {
  const sloDefined = slo.length;
  const sloMet = slo.filter((r) => r.passed).length;
  const latency = slo.filter((r) => isLatencyMetric(r.metric));
  const latencyMet = latency.filter((r) => r.passed).length;
  const totals = focus ? focusTotals(focus) : null;

  // Workers: remote workers connected / known. The in-process generator
  // cannot disconnect, so a run without remote workers counts as healthy.
  const remote = remoteWorkers(workers);
  const connected = remote.filter((w) => w.state !== 'lost').length;
  let workersScore: number | null = null;
  let workersDetail: string = t('dashboard:lib.workersNoData');
  if (remote.length > 0) {
    workersScore = connected / remote.length;
    workersDetail = t('dashboard:lib.workersConnected', { connected, total: remote.length });
  } else if (focus && focus.run.workers <= 1) {
    workersScore = 1;
    workersDetail = t('dashboard:lib.workersInProcess');
  } else if (focus && focus.live) {
    workersScore = 0;
    workersDetail = t('dashboard:lib.workersNone');
  }

  const errorScore = totals ? clamp01((HEALTH_ERROR_BAD - totals.errorRate) / (HEALTH_ERROR_BAD - HEALTH_ERROR_OK)) : null;

  // Recent runs: passed / finished (passed, failed, stopped, error) runs of the period.
  const finishedRuns = (periodRuns ?? []).filter((r) => isFinished(r.status));
  const passedRuns = finishedRuns.filter((r) => r.status === 'passed').length;
  const runsScore = finishedRuns.length > 0 ? passedRuns / finishedRuns.length : null;

  const parts: HealthPart[] = [
    {
      key: 'slo',
      label: t('dashboard:lib.partSlo'),
      weight: 0.3,
      score: sloDefined > 0 ? sloMet / sloDefined : null,
      detail: sloDefined > 0 ? t('dashboard:lib.slosMet', { met: sloMet, total: sloDefined }) : t('dashboard:lib.noSlos'),
    },
    { key: 'workers', label: t('dashboard:lib.partWorkers'), weight: 0.15, score: workersScore, detail: workersDetail },
    {
      key: 'errors',
      label: t('dashboard:lib.partErrors'),
      weight: 0.2,
      score: errorScore,
      detail: totals ? t('dashboard:lib.errorRate', { rate: fmtPct(totals.errorRate) }) : t('dashboard:lib.noRequests'),
    },
    {
      key: 'latency',
      label: t('dashboard:lib.partLatency'),
      weight: 0.15,
      score: latency.length > 0 ? latencyMet / latency.length : null,
      detail:
        latency.length > 0
          ? t('dashboard:lib.latencySlosMet', { met: latencyMet, total: latency.length })
          : t('dashboard:lib.noLatencySlos'),
    },
    {
      key: 'runs',
      label: t('dashboard:lib.partRuns'),
      weight: 0.2,
      score: runsScore,
      detail:
        finishedRuns.length > 0
          ? t('dashboard:lib.runsPassed', { passed: passedRuns, total: finishedRuns.length })
          : t('dashboard:lib.noFinishedRuns'),
    },
  ];

  let weightSum = 0;
  let weighted = 0;
  for (const p of parts) {
    if (p.score === null) continue;
    weightSum += p.weight;
    weighted += p.weight * p.score;
  }
  const score = weightSum > 0 ? Math.round((weighted / weightSum) * 100) : null;
  let level: HealthLevel | null = score === null ? null : score >= 80 ? 'healthy' : score >= 50 ? 'warning' : 'critical';
  if (level === 'healthy' && runsScore !== null && runsScore < HEALTH_RUNS_CAP) level = 'warning';

  // Checklist.
  type CheckState = TestHealth['checks'][number]['state'];
  const fraction = (v: number | null): CheckState => (v === null ? 'na' : v >= 1 ? 'ok' : v > 0 ? 'warn' : 'bad');
  const errRule = slo.find((r) => r.metric === 'error_rate' && !r.regression);
  let errState: CheckState = 'na';
  if (totals) {
    if (errRule) errState = errRule.passed ? 'ok' : 'bad';
    else errState = totals.errorRate <= HEALTH_ERROR_OK ? 'ok' : totals.errorRate <= HEALTH_ERROR_BAD ? 'warn' : 'bad';
  }
  const p95Rule = slo.find((r) => !r.regression && /p95/i.test(r.metric)) ?? slo.find((r) => /p95/i.test(r.metric));
  let stable: CheckState = 'na';
  if (focus && focus.points.length > 0) {
    const lastSec = num(latestPoint(focus.points)?.elapsed);
    const recent = detectAnomalies(focus.points).filter((a) => !focus.live || a.endSec >= lastSec - HEALTH_RECENT_SEC);
    stable = recent.length === 0 ? 'ok' : 'warn';
  }
  const checks: TestHealth['checks'] = [
    { label: t('dashboard:lib.checkSlo'), state: sloDefined === 0 ? 'na' : sloMet === sloDefined ? 'ok' : 'bad' },
    { label: t('dashboard:lib.checkWorkers'), state: fraction(workersScore) },
    { label: t('dashboard:lib.checkErrorRate'), state: errState },
    p95Rule
      ? { label: t('dashboard:lib.checkP95'), state: p95Rule.passed ? 'ok' : 'bad' }
      : { label: t('dashboard:lib.checkNoP95'), state: 'na' },
    { label: t('dashboard:lib.checkStable'), state: stable },
    {
      label: t('dashboard:lib.checkRecentRuns'),
      state: runsScore === null ? 'na' : runsScore >= 0.9 ? 'ok' : runsScore >= 0.5 ? 'warn' : 'bad',
    },
  ];

  const scope: TestHealth['scope'] = focus
    ? { testName: focus.run.test_name, startedAt: focus.run.started_at, live: focus.live }
    : null;
  return { score, level, parts, checks, scope };
}

// ---------- workers ----------

export interface WorkerRow {
  id: string;
  addr: string;
  state: 'active' | 'busy' | 'disconnected';
  /** 0..1 */
  cpu: number;
  /** Not reported per worker yet: always null (shown as N/A). */
  users: null;
  rps: null;
  lastSeen: string;
  /** Seconds since lastSeen. */
  heartbeatAgeSec: number;
  runId?: string;
}

/** idle -> active, busy -> busy, lost -> disconnected; disconnected first, then by id. */
export function workerRows(workers: Worker[], now: number): WorkerRow[] {
  return (workers ?? [])
    .map((w): WorkerRow => {
      const seen = ms(w.last_seen);
      const row: WorkerRow = {
        id: w.id,
        addr: w.addr,
        state: w.state === 'idle' ? 'active' : w.state === 'busy' ? 'busy' : 'disconnected',
        cpu: clamp01(num(w.cpu)),
        users: null,
        rps: null,
        lastSeen: w.last_seen,
        heartbeatAgeSec: Number.isFinite(seen) ? Math.max(0, Math.floor((now - seen) / 1000)) : 0,
      };
      if (w.run_id) row.runId = w.run_id;
      return row;
    })
    .sort((a, b) => Number(b.state === 'disconnected') - Number(a.state === 'disconnected') || a.id.localeCompare(b.id));
}

// ---------- alerts / events ----------

export type AlertSeverity = 'critical' | 'warning' | 'info';

export interface DashAlert {
  id: string;
  severity: AlertSeverity;
  title: string;
  description: string;
  /** RFC 3339 */
  at: string;
  /** App route to open, e.g. /runs/<id> or /workers. */
  to?: string;
}

/** A rate as a whole percent: "100%" (Turkish: "%100"). */
export function wholePct(fraction: number): string {
  const n = Math.round(fraction * 100);
  return getLang() === 'tr' ? `%${n}` : `${n}%`;
}

/** A finished (passed / stopped) run with at least this error rate raises a warning. */
const RUN_ERROR_RATE_WARN = 0.05;

/**
 * Derived from data the dashboard already has (there is no event store);
 * only runs started inside the period (raw.days) count, active runs always do:
 * - critical: an SLO of the live focus run not met; a run that failed / errored
 * - warning: a passed or stopped run with an error rate >= 5%; a worker disconnected;
 *   live error rate above 80% of its threshold (or above 1% without one)
 * - info: a run started (active) or passed
 * Ordered by severity (critical, warning, info), then newest first; cut to
 * `limit` after ordering.
 */
export function deriveAlerts(raw: DashboardRaw, slo: SloRow[], now: number, limit = 20): DashAlert[] {
  const out: DashAlert[] = [];
  const nowIso = new Date(now).toISOString();
  const since = now - raw.days * DAY_MS;
  const focus = raw.focus;

  if (focus && focus.live) {
    const id = focus.run.id;
    const to = `/runs/${id}`;
    for (const r of slo) {
      if (r.passed) continue;
      out.push({
        id: `slo:${id}:${r.metric}:${r.op}`,
        severity: 'critical',
        title: t('dashboard:lib.alertSloNotMet', { label: r.label }),
        description: t('dashboard:lib.alertMeasured', { test: focus.run.test_name, actual: fmtSloActual(r) }),
        at: nowIso,
        to,
      });
    }
    const totals = focusTotals(focus);
    if (totals) {
      const rule = slo.find((r) => r.metric === 'error_rate' && !r.regression && (r.op === 'lt' || r.op === 'lte'));
      const limit = rule ? rule.target * 0.8 : 0.01;
      // A failed error-rate SLO is already reported as critical.
      if (totals.errorRate > limit && (!rule || rule.passed)) {
        out.push({
          id: `errors:${id}`,
          severity: 'warning',
          title: t('dashboard:lib.alertErrorRate', { rate: fmtPct(totals.errorRate), test: focus.run.test_name }),
          description: rule
            ? t('dashboard:lib.alertAboveTarget', { target: fmtPct(rule.target) })
            : t('dashboard:lib.alertAboveOnePct'),
          at: nowIso,
          to,
        });
      }
    }
  }

  for (const w of raw.workers ?? []) {
    if (isMasterWorker(w) || w.state !== 'lost') continue;
    out.push({
      id: `worker:${w.id}`,
      severity: 'warning',
      title: t('dashboard:lib.alertWorkerDisconnected', { id: w.id }),
      description: t('dashboard:lib.alertLastSeen', { addr: w.addr, ago: timeAgo(w.last_seen, now) }),
      at: w.last_seen,
      to: '/settings?tab=workers',
    });
  }

  const runs = new Map<string, Run>();
  for (const r of raw.runs ?? []) runs.set(r.id, r);
  for (const a of raw.active ?? []) runs.set(a.run.id, a.run);
  for (const r of runs.values()) {
    const to = `/runs/${r.id}`;
    const id = `run:${r.id}:${r.status}`;
    if (isActiveRun(r)) {
      out.push({
        id,
        severity: 'info',
        title: t(r.status === 'queued' ? 'dashboard:lib.alertRunQueued' : 'dashboard:lib.alertRunStarted', { test: r.test_name }),
        description: r.label ? t('dashboard:lib.alertLabel', { label: r.label }) : t('dashboard:lib.alertWorkers', { count: r.workers }),
        at: r.started_at,
        to,
      });
      continue;
    }
    if (!(ms(r.started_at) >= since)) continue;
    const at = r.finished_at ?? r.started_at;
    if (r.status === 'failed' || r.status === 'error') {
      const failed = sloRows(r.thresholds)
        .filter((s) => !s.passed)
        .map((s) => s.label);
      out.push({
        id,
        severity: 'critical',
        title: t(r.status === 'error' ? 'dashboard:lib.alertRunErrored' : 'dashboard:lib.alertRunFailed', { test: r.test_name }),
        description: r.error
          ? trServer(r.error)
          : failed.length > 0
            ? t('dashboard:lib.alertSloNotMet', { label: failed.join(', ') })
            : t('dashboard:lib.alertDidNotPass'),
        at,
        to,
      });
    } else if (r.status === 'passed' || r.status === 'stopped') {
      const s = r.summary;
      const rate = s && num(s.requests) > 0 ? (finite(s.error_rate) ? s.error_rate : num(s.errors) / s.requests) : null;
      if (s && rate !== null && rate >= RUN_ERROR_RATE_WARN) {
        out.push({
          id: `runerrors:${r.id}:${r.status}`,
          severity: 'warning',
          title: t('dashboard:lib.alertHighErrorRate', {
            test: r.test_name,
            rate: rate >= 0.1 ? wholePct(rate) : fmtPct(rate),
            errors: fmtInt(s.errors),
          }),
          description: r.label
            ? t('dashboard:lib.alertRunLabelRequestsFailed', {
                status: t(`common:status.${r.status}`),
                label: r.label,
                errors: fmtInt(s.errors),
                requests: fmtInt(s.requests),
              })
            : t('dashboard:lib.alertRunRequestsFailed', {
                status: t(`common:status.${r.status}`),
                errors: fmtInt(s.errors),
                requests: fmtInt(s.requests),
              }),
          at,
          to,
        });
      }
      if (r.status === 'passed') {
        out.push({
          id,
          severity: 'info',
          title: t('dashboard:lib.alertRunPassed', { test: r.test_name }),
          description: r.label ? t('dashboard:lib.alertLabel', { label: r.label }) : t('dashboard:lib.alertAllThresholds'),
          at,
          to,
        });
      }
    }
  }

  // Rank before cutting, so many info events cannot push out a critical failure.
  const rank: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };
  return out
    .sort((a, b) => rank[a.severity] - rank[b.severity] || ms(b.at) - ms(a.at) || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit));
}

// ---------- formatting helpers ----------

/** "+32%" / "-4.1%" / "0%"; "—" for null. */
export function fmtChange(v: number | null): string {
  if (!finite(v)) return dash;
  const pct = v * 100;
  const oneDecimal = Number(pct.toFixed(1));
  const shown = Math.abs(oneDecimal) >= 10 ? Math.round(pct) : oneDecimal;
  if (shown === 0) return '0%';
  const text = Math.abs(oneDecimal) >= 10 ? String(Math.abs(shown)) : Math.abs(shown).toFixed(1);
  return `${shown > 0 ? '+' : '-'}${text}%`;
}

/** "00:46:18" */
export function fmtHms(sec: number): string {
  const total = finite(sec) ? Math.max(0, Math.floor(sec)) : 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}
