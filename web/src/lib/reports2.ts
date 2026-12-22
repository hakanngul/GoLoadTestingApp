// Reports 2: pure calculations behind the run report dashboard
// (the run report, src/components/reports2/). Everything here works on data the API
// already returns (run, report summary with by_step, per-second metrics,
// error groups, thresholds); nothing is fetched here.
//
// Resource utilization keeps two sources apart: the load generator (CPU
// recorded per second by the master/workers) and the system under test
// (SUT), for which no telemetry source exists yet (always null for now).

import { peakOfMean } from './smooth.ts';
import {
  ERROR_GROUP_OTHER,
  type ErrorGroup,
  type MetricPoint,
  type Run,
  type Summary,
  type ThresholdResult,
} from '../api/types.ts';
import { t } from '../i18n/index.ts';
import { localDecimal } from '../i18n/lang.ts';
import { fmtInt, fmtMs, fmtPct, fmtRps } from './format.ts';
import { yamlToForm } from './scenario.ts';

// ---------- internal helpers ----------

function num(v: number | undefined | null): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function byElapsed(points: MetricPoint[]): MetricPoint[] {
  return [...points].sort((a, b) => num(a.elapsed) - num(b.elapsed));
}

/** Number with at most `digits` decimals and no trailing zeros ("2", "2.2"; "2,2" in Turkish). */
function trimNum(v: number, digits: number): string {
  return localDecimal(String(Number(v.toFixed(digits))));
}

/** A percentage value written for the current language ("12%", "%12"). */
function pctOf(value: string): string {
  return t('reports:fmt.pct', { value });
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

// ---------- KPIs ----------

export interface Kpis {
  /** Whole run, seconds (finished_at - started_at, else last point's elapsed). */
  durationSec: number;
  totalRequests: number;
  successes: number;
  errors: number;
  /** Fractions 0..1; successRate = 1 - errorRate (0 when no requests). */
  successRate: number;
  errorRate: number;
  avgRps: number;
  /** Highest per-second RPS. */
  peakRps: number;
  /** Highest concurrent virtual users (per-second `active`). */
  peakVus: number;
  meanMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  /** Slowest request (max). */
  maxMs: number;
}

/** Run duration in seconds: finished_at - started_at, else the last point's elapsed, else 0. */
export function runDurationSec(run: Run, points: MetricPoint[]): number {
  const a = Date.parse(run.started_at);
  const b = run.finished_at ? Date.parse(run.finished_at) : NaN;
  if (Number.isFinite(a) && Number.isFinite(b) && b >= a) return (b - a) / 1000;
  let last = 0;
  for (const p of points) last = Math.max(last, num(p.elapsed));
  return last;
}

/** Error rate of a summary as a fraction (0 without requests). */
function summaryErrorRate(s: Summary): number {
  if (num(s.requests) <= 0) return 0;
  if (typeof s.error_rate === 'number' && Number.isFinite(s.error_rate)) return s.error_rate;
  return num(s.errors) / s.requests;
}

/** KPI cards. `summary` is the report summary of the whole run. */
export function computeKpis(run: Run, summary: Summary, points: MetricPoint[]): Kpis {
  const requests = num(summary.requests);
  const errors = num(summary.errors);
  const errorRate = summaryErrorRate(summary);
  let peakVus = 0;
  for (const p of points) peakVus = Math.max(peakVus, num(p.active));
  const peakRps = peakOfMean(points.map((p) => num(p.rps)));
  return {
    durationSec: runDurationSec(run, points),
    totalRequests: requests,
    successes: Math.max(0, requests - errors),
    errors,
    successRate: requests > 0 ? 1 - errorRate : 0,
    errorRate,
    avgRps: num(summary.rps),
    peakRps,
    peakVus,
    meanMs: num(summary.mean_ms),
    p50Ms: num(summary.p50_ms),
    p90Ms: num(summary.p90_ms),
    p95Ms: num(summary.p95_ms),
    p99Ms: num(summary.p99_ms),
    maxMs: num(summary.max_ms),
  };
}

// ---------- time series ----------

/** One second of the charts. Latency values in ms; null = no data that second. */
export interface SeriesRow {
  /** Seconds since run start (x axis). */
  t: number;
  /** RFC 3339 wall-clock time of the point. */
  time: string;
  rps: number;
  /** Concurrent virtual users (in-flight iterations). */
  vus: number;
  /** Target of the load profile (VUs or it/s). */
  target: number;
  p50: number | null;
  /** null for runs recorded before per-second P90 existed. */
  p90: number | null;
  p95: number | null;
  p99: number | null;
  errors: number;
  /** Fraction 0..1. */
  errorRate: number;
  /** Load-generator CPU 0..1 (max across workers). */
  cpu: number;
}

/** Chart rows, ordered by t. Seconds without requests get null latencies. */
export function toSeries(points: MetricPoint[]): SeriesRow[] {
  return byElapsed(points).map((p) => {
    const has = num(p.requests) > 0;
    return {
      t: num(p.elapsed),
      time: p.t,
      rps: num(p.rps),
      vus: num(p.active),
      target: num(p.target),
      p50: has ? num(p.p50_ms) : null,
      p90: has && typeof p.p90_ms === 'number' ? p.p90_ms : null,
      p95: has ? num(p.p95_ms) : null,
      p99: has ? num(p.p99_ms) : null,
      errors: num(p.errors),
      errorRate: num(p.error_rate),
      cpu: num(p.cpu),
    };
  });
}

// ---------- errors ----------

export type ErrorCategory = 'http5xx' | 'http4xx' | 'http3xx' | 'timeout' | 'connection' | 'other';

const TIMEOUT_RE = /time(d)?[ -]?out|deadline exceeded|time limit exceeded/i;
const CONNECTION_RE =
  /refused|reset by peer|connection reset|\beof\b|broken pipe|no such host|\bdns\b|lookup |tls|x509|certificate|handshake|network is unreachable|no route to host|connection closed|use of closed network connection|dial /i;

/**
 * Status 5xx -> http5xx, 4xx -> http4xx, 3xx -> http3xx; status 0 (transport)
 * -> timeout when the message says so (timeout, deadline exceeded, ...),
 * connection for refused/reset/EOF/DNS/TLS errors, else other.
 */
export function classifyError(g: Pick<ErrorGroup, 'status' | 'message'>): ErrorCategory {
  const status = num(g.status);
  if (status >= 500 && status <= 599) return 'http5xx';
  if (status >= 400 && status <= 499) return 'http4xx';
  if (status >= 300 && status <= 399) return 'http3xx';
  if (status !== 0) return 'other';
  const msg = g.message ?? '';
  if (msg === ERROR_GROUP_OTHER) return 'other';
  if (TIMEOUT_RE.test(msg)) return 'timeout';
  if (CONNECTION_RE.test(msg)) return 'connection';
  return 'other';
}

/** One slice of the error donut: "HTTP 500", "HTTP 503", "Timeout", "Connection", "Other". */
export interface ErrorSlice {
  key: string;
  label: string;
  category: ErrorCategory;
  /** HTTP status of the slice; 0 for timeout / connection / other. */
  status: number;
  count: number;
  /** Fraction of all errors 0..1. */
  share: number;
  /** The groups in this slice (for drill-down), largest first. */
  groups: ErrorGroup[];
}

function byCountDesc(a: ErrorGroup, b: ErrorGroup): number {
  return (
    num(b.count) - num(a.count) ||
    a.step.localeCompare(b.step) ||
    a.message.localeCompare(b.message) ||
    num(a.status) - num(b.status)
  );
}

/**
 * Errors grouped by HTTP status (and timeout / connection for transport
 * errors), largest first. With more than `top` slices the smallest are
 * merged into one "Other" slice so at most `top` are returned.
 * (The "Other" slice, when present, is always the last one.)
 */
export function errorBreakdown(groups: ErrorGroup[], top = 5): { slices: ErrorSlice[]; total: number } {
  const map = new Map<string, ErrorSlice>();
  let total = 0;
  for (const g of groups ?? []) {
    const count = num(g.count);
    if (count <= 0) continue;
    total += count;
    const status = num(g.status);
    const category = classifyError(g);
    let key: string;
    let label: string;
    let sliceStatus = 0;
    if (status !== 0) {
      key = `http:${status}`;
      label = `HTTP ${status}`;
      sliceStatus = status;
    } else if (category === 'timeout') {
      key = 'timeout';
      label = t('reports:errorKind.timeout');
    } else if (category === 'connection') {
      key = 'connection';
      label = t('reports:errorKind.connection');
    } else {
      key = 'other';
      label = t('reports:errorKind.other');
    }
    let s = map.get(key);
    if (!s) {
      s = { key, label, category, status: sliceStatus, count: 0, share: 0, groups: [] };
      map.set(key, s);
    }
    s.count += count;
    s.groups.push(g);
  }
  const bySize = (a: ErrorSlice, b: ErrorSlice) => b.count - a.count || a.key.localeCompare(b.key);
  const all = [...map.values()];
  for (const s of all) s.groups.sort(byCountDesc);
  const limit = Math.max(1, Math.floor(num(top)) || 1);
  let slices: ErrorSlice[];
  if (all.length <= limit) {
    slices = all.sort(bySize);
  } else {
    const named = all.filter((s) => s.key !== 'other').sort(bySize);
    const kept = named.slice(0, limit - 1);
    const rest = all.filter((s) => !kept.includes(s));
    const other: ErrorSlice = {
      key: 'other',
      label: t('reports:errorKind.other'),
      category: 'other',
      status: 0,
      count: rest.reduce((n, s) => n + s.count, 0),
      share: 0,
      groups: rest.flatMap((s) => s.groups).sort(byCountDesc),
    };
    slices = [...kept, other];
  }
  for (const s of slices) s.share = total > 0 ? s.count / total : 0;
  return { slices, total };
}

// ---------- endpoints ----------

export interface EndpointRow {
  /** Scenario step name (the key of summary.by_step). */
  step: string;
  /** From the scenario YAML ("GET"; "WS" for WebSocket steps; "" if unknown). */
  method: string;
  /** From the scenario YAML ("/api/products"; "" if unknown). */
  path: string;
  requests: number;
  /** requests / durationSec. */
  rps: number;
  errors: number;
  errorRate: number;
  successRate: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

/** Step name -> method/path from the scenario YAML (incl. "auth:login"). */
function stepIndex(yaml: string): Map<string, { method: string; path: string }> {
  const out = new Map<string, { method: string; path: string }>();
  if (!yaml) return out;
  const { form } = yamlToForm(yaml);
  if (!form) return out;
  for (const s of form.steps) {
    if (out.has(s.name)) continue;
    out.set(s.name, {
      method: s.type === 'ws' ? 'WS' : (s.method || 'GET').toUpperCase(),
      path: s.path,
    });
  }
  if (form.auth.type === 'login' && !out.has('auth:login')) {
    out.set('auth:login', { method: (form.auth.login.method || 'POST').toUpperCase(), path: form.auth.login.path });
  }
  return out;
}

/** One row per step of summary.by_step, most requests first. */
export function endpointRows(summary: Summary, yaml: string, durationSec: number): EndpointRow[] {
  const steps = stepIndex(yaml);
  const dur = num(durationSec);
  return Object.entries(summary.by_step ?? {})
    .map(([step, s]): EndpointRow => {
      const info = steps.get(step);
      const requests = num(s.requests);
      const errorRate = summaryErrorRate(s);
      return {
        step,
        method: info?.method ?? '',
        path: info?.path ?? '',
        requests,
        rps: dur > 0 ? requests / dur : 0,
        errors: num(s.errors),
        errorRate,
        successRate: requests > 0 ? 1 - errorRate : 0,
        p50Ms: num(s.p50_ms),
        p90Ms: num(s.p90_ms),
        p95Ms: num(s.p95_ms),
        p99Ms: num(s.p99_ms),
        maxMs: num(s.max_ms),
      };
    })
    .sort((a, b) => b.requests - a.requests || a.step.localeCompare(b.step));
}

/** The n slowest endpoints by P95 (ties: P99), slowest first. */
export function slowestEndpoints(rows: EndpointRow[], n = 5): EndpointRow[] {
  return [...rows]
    .sort((a, b) => b.p95Ms - a.p95Ms || b.p99Ms - a.p99Ms || a.step.localeCompare(b.step))
    .slice(0, Math.max(0, n));
}

/** The n endpoints with the most errors (only rows with errors > 0), most first. */
export function mostErrorEndpoints(rows: EndpointRow[], n = 5): EndpointRow[] {
  return rows
    .filter((r) => r.errors > 0)
    .sort((a, b) => b.errors - a.errors || b.errorRate - a.errorRate || a.step.localeCompare(b.step))
    .slice(0, Math.max(0, n));
}

/** "POST /api/orders" when the path is known, else the quoted step name. */
export function endpointName(r: Pick<EndpointRow, 'step' | 'method' | 'path'>): string {
  if (r.path) return r.method ? `${r.method} ${r.path}` : r.path;
  return `"${r.step}"`;
}

// ---------- SLO ----------

export interface SloRow {
  /** Human label, e.g. "P95 < 2s", "Error rate < 1%", "P95 vs baseline <= +10%". */
  label: string;
  metric: string;
  op: string;
  target: number;
  actual: number;
  passed: boolean;
  /**
   * 0..1 for the bar: how much of the budget is used (actual / target for
   * "less than" rules, target / actual for "greater than" rules), capped at 1.
   */
  used: number;
  /** Regression rule against the baseline run (threshold has `baseline`). */
  regression: boolean;
}

const REGRESSION_SUFFIX = ' vs baseline';

type MetricUnit = 'ms' | 'rate' | 'rps' | 'raw';

/** Display name and unit of a threshold metric ("latency.p95" / "p95_ms" -> P95, ms). */
function metricInfo(metric: string): { name: string; unit: MetricUnit } {
  const m = metric.endsWith(REGRESSION_SUFFIX) ? metric.slice(0, -REGRESSION_SUFFIX.length) : metric;
  const lat = /^(?:latency\.(p\d+|mean|max)|(p\d+|mean|max)_ms)$/.exec(m);
  if (lat) {
    const k = lat[1] ?? lat[2];
    const name = k === 'mean' ? t('reports:metric.mean') : k === 'max' ? t('reports:metric.max') : k.toUpperCase();
    return { name, unit: 'ms' };
  }
  if (m === 'error_rate') return { name: t('reports:metric.errorRate'), unit: 'rate' };
  if (m === 'rps') return { name: 'RPS', unit: 'rps' };
  return { name: m, unit: 'raw' };
}

/** Compact limit value: "500 ms", "2 s", "2.2 s", "1%", "100". */
function fmtLimit(unit: MetricUnit, v: number): string {
  switch (unit) {
    case 'ms':
      return Math.abs(v) < 1000 ? `${trimNum(v, 1)} ms` : `${trimNum(v / 1000, 2)} s`;
    case 'rate':
      return pctOf(trimNum(v * 100, 2));
    case 'rps':
      return trimNum(v, 1);
    default:
      return trimNum(v, 3);
  }
}

/** Measured value for texts: "1.92 s", "0.31%", "120". */
function fmtActual(unit: MetricUnit, v: number): string {
  switch (unit) {
    case 'ms':
      return fmtMs(v);
    case 'rate':
      return fmtPct(v);
    case 'rps':
      return fmtRps(v);
    default:
      return trimNum(v, 3);
  }
}

const OP_TEXT: Record<string, string> = { lt: '<', lte: '<=', gt: '>', gte: '>=', eq: '=', ne: '!=' };

/** Budget used 0..1 for one rule. */
function budgetUsed(op: string, target: number, actual: number): number {
  if (op === 'gt' || op === 'gte') {
    if (actual <= 0) return target > 0 ? 1 : 0;
    return clamp01(target / actual);
  }
  if (op === 'lt' || op === 'lte') {
    if (target <= 0) return actual > 0 ? 1 : 0;
    return clamp01(actual / target);
  }
  return 0;
}

/** The run's evaluated thresholds as SLO rows ([] when none are defined). */
export function sloRows(thresholds: ThresholdResult[] | null | undefined): SloRow[] {
  return (thresholds ?? []).map((th) => {
    const { name, unit } = metricInfo(th.metric);
    const regression = th.baseline !== undefined && th.baseline !== null;
    const target = num(th.value);
    const actual = num(th.actual);
    const op = OP_TEXT[th.op] ?? th.op;
    return {
      label: `${name}${regression ? ` ${t('reports:slo.vsBaseline')}` : ''} ${op} ${fmtLimit(unit, target)}`,
      metric: th.metric,
      op: th.op,
      target,
      actual,
      passed: th.passed,
      used: budgetUsed(th.op, target, actual),
      regression,
    };
  });
}

/** The measured value of an SLO row formatted in its unit ("2.45 s", "3.20%"). */
export function fmtSloActual(row: Pick<SloRow, 'metric' | 'actual'>): string {
  return fmtActual(metricInfo(row.metric).unit, row.actual);
}

// ---------- baseline comparison ----------

export type ReferenceSource = 'baseline' | 'previous';

/**
 * The run to compare against: the test's baseline run when it is set and
 * is not `run` itself, else the newest *passed* run of the same test that
 * started before `run`. null when there is none. `recent` is any list of
 * runs (any test, any order).
 */
export function pickReference(
  run: Run,
  testBaselineRunId: string | undefined,
  recent: Run[],
): { runId: string; source: ReferenceSource } | null {
  if (testBaselineRunId && testBaselineRunId !== run.id) return { runId: testBaselineRunId, source: 'baseline' };
  const start = Date.parse(run.started_at);
  if (!Number.isFinite(start)) return null;
  let best: Run | null = null;
  let bestT = -Infinity;
  for (const r of recent ?? []) {
    if (r.id === run.id || r.test_id !== run.test_id || r.status !== 'passed') continue;
    const t = Date.parse(r.started_at);
    if (!Number.isFinite(t) || t >= start) continue;
    if (t > bestT || (t === bestT && best !== null && r.id > best.id)) {
      best = r;
      bestT = t;
    }
  }
  return best ? { runId: best.id, source: 'previous' } : null;
}

/**
 * A warning when the run a comparison is made against did not pass: a failed
 * or stopped reference (a baseline set by mistake) makes every difference
 * look better or worse than it is. null for a passed reference.
 */
export function referenceCaution(ref: Pick<Run, 'status' | 'summary'>): string | null {
  if (ref.status === 'passed') return null;
  const s = ref.summary;
  const rate = s && s.requests > 0 ? t('reports:caution.rate', { pct: fmtPct(s.errors / s.requests) }) : '';
  const status = ref.status === 'error' ? t('reports:caution.statusError') : t(`common:status.${ref.status}`);
  return t('reports:caution.reference', { status, rate });
}

export interface BaselineDiff {
  /** Relative change (cand - ref) / ref; null when ref is 0. */
  rps: number | null;
  p95: number | null;
  /** Absolute change in percentage points as a fraction (0.0031 = +0.31 p.p.). */
  errorRatePP: number;
  successRatePP: number;
}

function relChange(cand: number, ref: number): number | null {
  if (ref === 0) return null;
  return (cand - ref) / ref;
}

/** Candidate (this run) vs reference summaries. */
export function baselineDiff(candidate: Summary, reference: Summary): BaselineDiff {
  const errorRatePP = summaryErrorRate(candidate) - summaryErrorRate(reference);
  return {
    rps: relChange(num(candidate.rps), num(reference.rps)),
    p95: relChange(num(candidate.p95_ms), num(reference.p95_ms)),
    errorRatePP,
    successRatePP: errorRatePP === 0 ? 0 : -errorRatePP,
  };
}

// ---------- anomalies ----------

export interface Anomaly {
  kind: 'latency_spike' | 'error_burst';
  /** Seconds since run start, inclusive range of the anomaly. */
  startSec: number;
  endSec: number;
  /** Highest value inside the range (p99 ms, or errors per second). */
  peak: number;
  /** The normal level it is compared to (median of the run). */
  normal: number;
  /** Short English description, e.g. "P99 rose to 3.85 s (normal 1.20 s) at 12:45:10 for 8 s". */
  message: string;
}

/** Seconds with fewer requests are ignored (ramp edges, idle seconds). */
export const ANOMALY_MIN_REQUESTS = 5;
/** A latency spike lasts at least this many consecutive seconds. */
export const SPIKE_MIN_SECONDS = 3;
/** An error burst lasts at least this many consecutive seconds. */
export const BURST_MIN_SECONDS = 2;
/** An error burst exceeds at least this many errors per second. */
export const BURST_MIN_ERRORS = 5;

/** Local wall-clock "HH:MM:SS" of an RFC 3339 time; null when invalid. */
function localClock(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

interface RawRange {
  start: number;
  end: number;
  peak: number;
  startTime: string;
}

/** Maximal runs of consecutive hot points (any other point breaks a run). */
function hotRanges(points: MetricPoint[], hot: (p: MetricPoint) => number | null, minLen: number): RawRange[] {
  const out: RawRange[] = [];
  let cur: (RawRange & { n: number }) | null = null;
  const flush = () => {
    if (cur && cur.n >= minLen) out.push({ start: cur.start, end: cur.end, peak: cur.peak, startTime: cur.startTime });
    cur = null;
  };
  for (const p of points) {
    const v = hot(p);
    if (v === null) {
      flush();
      continue;
    }
    const e = num(p.elapsed);
    if (cur) {
      cur.end = e;
      cur.peak = Math.max(cur.peak, v);
      cur.n++;
    } else {
      cur = { start: e, end: e, peak: v, startTime: p.t, n: 1 };
    }
  }
  flush();
  // Merge ranges separated by at most one second.
  const merged: RawRange[] = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end <= 2) {
      last.end = r.end;
      last.peak = Math.max(last.peak, r.peak);
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

function fmtRate(v: number): string {
  return trimNum(v, 1);
}

/**
 * Sudden latency increases (per-second P99 well above the run's median for
 * at least a few seconds) and error bursts (errors per second well above
 * normal). Deterministic; ignores the first and last seconds of ramping
 * when they have very few requests. Ordered by startSec.
 *
 * Rules: seconds with < 5 requests are skipped. Latency spike: P99 >
 * max(2 x median, median + 3 x 1.4826 x MAD) for >= 3 consecutive seconds.
 * Error burst: errors/s > max(5, 3 x median) for >= 2 consecutive seconds.
 * Ranges of the same kind at most one second apart are merged.
 */
export function detectAnomalies(points: MetricPoint[]): Anomaly[] {
  const sorted = byElapsed(points ?? []);
  const valid = sorted.filter((p) => num(p.requests) >= ANOMALY_MIN_REQUESTS);
  if (valid.length === 0) return [];
  const isValid = (p: MetricPoint) => num(p.requests) >= ANOMALY_MIN_REQUESTS;
  const out: Anomaly[] = [];
  const at = (r: RawRange) => {
    const clock = localClock(r.startTime);
    return clock ? t('reports:anomaly.at', { clock }) : t('reports:anomaly.atOffset', { sec: Math.round(r.start) });
  };
  // Elapsed seconds carry sub-second jitter (4.000001916); whole seconds read better.
  const dur = (r: RawRange) => t('reports:anomaly.for', { sec: Math.round(r.end - r.start) + 1 });

  const p99s = valid.map((p) => num(p.p99_ms));
  const m = median(p99s);
  if (m > 0) {
    const mad = median(p99s.map((v) => Math.abs(v - m)));
    const limit = Math.max(2 * m, m + 3 * 1.4826 * mad);
    const ranges = hotRanges(
      sorted,
      (p) => (isValid(p) && num(p.p99_ms) > limit ? num(p.p99_ms) : null),
      SPIKE_MIN_SECONDS,
    );
    for (const r of ranges) {
      out.push({
        kind: 'latency_spike',
        startSec: r.start,
        endSec: r.end,
        peak: r.peak,
        normal: m,
        message: t('reports:anomaly.spike', { peak: fmtMs(r.peak), normal: fmtMs(m), at: at(r), for: dur(r) }),
      });
    }
  }

  const me = median(valid.map((p) => num(p.errors)));
  const errLimit = Math.max(BURST_MIN_ERRORS, 3 * me);
  const bursts = hotRanges(
    sorted,
    (p) => (isValid(p) && num(p.errors) > errLimit ? num(p.errors) : null),
    BURST_MIN_SECONDS,
  );
  for (const r of bursts) {
    out.push({
      kind: 'error_burst',
      startSec: r.start,
      endSec: r.end,
      peak: r.peak,
      normal: me,
      message: t('reports:anomaly.burst', { peak: fmtRate(r.peak), normal: fmtRate(me), at: at(r), for: dur(r) }),
    });
  }

  return out.sort((a, b) => a.startSec - b.startSec || a.kind.localeCompare(b.kind));
}

// ---------- recommendations ----------

export interface Recommendation {
  tone: 'good' | 'warn' | 'bad';
  text: string;
}

export interface RecommendationInput {
  kpis: Kpis;
  endpoints: EndpointRow[];
  errors: { slices: ErrorSlice[]; total: number };
  slo: SloRow[];
  anomalies: Anomaly[];
  diff: BaselineDiff | null;
  /** Load-generator CPU peak 0..1 (a saturated generator skews results). */
  loadGeneratorCpuPeak: number;
}

/** Above this load-generator CPU the generator itself may limit the load. */
export const GENERATOR_CPU_LIMIT = 0.85;
/** Error rate from which the dominant error type is reported (0.1%). */
const ERROR_NOTE_RATE = 0.001;
/** Error rate from which errors are "bad" rather than "warn" (1%). */
const ERROR_BAD_RATE = 0.01;
/** Relative change vs the reference counted as a regression (10%). */
const REGRESSION_REL = 0.1;
/** Error-rate increase vs the reference counted as a regression (0.5 p.p.). */
const REGRESSION_PP = 0.005;
/** P95 from which the slowest endpoint is always reported. */
const SLOW_P95_MS = 1000;

function errorAdvice(category: ErrorCategory): string {
  return t(`reports:advice.${category}`);
}

function sloList(rows: SloRow[]): string {
  const shown = rows.slice(0, 3).map((r) => t('reports:rec.sloItem', { label: r.label, actual: fmtSloActual(r) }));
  const more = rows.length > 3 ? t('reports:rec.sloMore', { n: rows.length - 3 }) : '';
  return shown.join(', ') + more;
}

function pctText(rel: number): string {
  return pctOf(trimNum(Math.abs(rel) * 100, 0));
}

/**
 * Rule-based, English, at most 5, most important first: slowest endpoint
 * P95, dominant error type, failed SLOs, regressions vs the reference,
 * anomalies, a saturated load generator (> 85% CPU), and when everything
 * passed a suggestion to raise the load by ~20% to find the limit.
 *
 * Order used: failed SLOs, regressions, dominant error type (error rate >=
 * 0.1%), slowest endpoint (P95 >= 1 s or > 2x the median endpoint P95),
 * anomalies, saturated generator; the "all good" note only when none of
 * those apply. Without requests a single hint about the empty run.
 */
export function recommendations(input: RecommendationInput): Recommendation[] {
  const { kpis, endpoints, errors, slo, anomalies, diff } = input;
  if (kpis.totalRequests <= 0) {
    return [{ tone: 'warn', text: t('reports:rec.noRequests') }];
  }
  const out: Recommendation[] = [];

  // Failed SLOs.
  const failed = slo.filter((r) => !r.passed && !r.regression);
  if (failed.length === 1) {
    out.push({ tone: 'bad', text: t('reports:rec.sloFailedOne', { list: sloList(failed) }) });
  } else if (failed.length > 1) {
    out.push({ tone: 'bad', text: t('reports:rec.sloFailedMany', { n: failed.length, list: sloList(failed) }) });
  }

  // Regressions vs the reference.
  const regRows = slo.filter((r) => !r.passed && r.regression);
  if (regRows.length > 0) {
    out.push({ tone: 'bad', text: t('reports:rec.regression', { list: sloList(regRows) }) });
  } else if (diff) {
    const parts: string[] = [];
    if (diff.p95 !== null && diff.p95 > REGRESSION_REL) parts.push(t('reports:rec.p95Higher', { pct: pctText(diff.p95) }));
    if (diff.rps !== null && diff.rps < -REGRESSION_REL) parts.push(t('reports:rec.rpsLower', { pct: pctText(diff.rps) }));
    if (diff.errorRatePP > REGRESSION_PP) parts.push(t('reports:rec.errorRateHigher', { pp: trimNum(diff.errorRatePP * 100, 2) }));
    if (parts.length > 0) {
      out.push({ tone: 'warn', text: t('reports:rec.vsReference', { parts: parts.join(', ') }) });
    }
  }

  // Dominant error type.
  const topSlice = errors.slices[0];
  if (errors.total > 0 && topSlice && kpis.errorRate >= ERROR_NOTE_RATE) {
    const stepCounts = new Map<string, number>();
    for (const g of topSlice.groups) stepCounts.set(g.step, (stepCounts.get(g.step) ?? 0) + num(g.count));
    let topStep = '';
    let topCount = 0;
    for (const [step, n] of [...stepCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (n > topCount) {
        topStep = step;
        topCount = n;
      }
    }
    const row = endpoints.find((r) => r.step === topStep);
    const where = topStep ? t('reports:rec.mostlyOn', { name: row ? endpointName(row) : `"${topStep}"` }) : '';
    out.push({
      tone: kpis.errorRate >= ERROR_BAD_RATE ? 'bad' : 'warn',
      text: t('reports:rec.dominantError', {
        label: topSlice.label,
        share: pctOf(trimNum(topSlice.share * 100, 0)),
        errors: fmtInt(topSlice.count),
        where,
        advice: errorAdvice(topSlice.category),
      }),
    });
  }

  // Slowest endpoint.
  const withData = endpoints.filter((r) => r.requests > 0);
  const slowest = slowestEndpoints(withData, 1)[0];
  if (slowest) {
    const others = withData.filter((r) => r !== slowest).map((r) => r.p95Ms);
    const typical = median(others);
    const outlier = others.length > 0 && typical > 0 && slowest.p95Ms > 2 * typical;
    if (slowest.p95Ms >= SLOW_P95_MS || outlier) {
      const vs = outlier ? t('reports:rec.vsTypical', { typical: fmtMs(typical) }) : '';
      out.push({
        tone: 'warn',
        text: t('reports:rec.slowest', { name: endpointName(slowest), p95: fmtMs(slowest.p95Ms), vs }),
      });
    }
  }

  // Anomalies.
  if (anomalies.length > 0) {
    const first = anomalies[0];
    const more = anomalies.length > 1 ? t('reports:rec.anomalyMore', { n: anomalies.length - 1 }) : '';
    out.push({ tone: 'warn', text: t('reports:rec.anomaly', { message: first.message, more }) });
  }

  // Saturated load generator.
  const cpu = num(input.loadGeneratorCpuPeak);
  if (cpu > GENERATOR_CPU_LIMIT) {
    out.push({
      tone: 'warn',
      text: t('reports:rec.generatorCpu', { cpu: pctOf(trimNum(cpu * 100, 0)) }),
    });
  }

  if (out.length === 0) {
    const nextRps = Math.round(kpis.avgRps * 1.2);
    const raise = nextRps > 0 ? t('reports:rec.raiseAbout', { rps: fmtInt(nextRps) }) : t('reports:rec.raise');
    const stats = t('reports:rec.stats', { p95: fmtMs(kpis.p95Ms), errors: fmtPct(kpis.errorRate) });
    const head = slo.length > 0 ? t('reports:rec.allPassed', { n: slo.length, stats }) : t('reports:rec.noSlos', { stats });
    out.push({ tone: 'good', text: t('reports:rec.healthy', { head, raise }) });
  }

  return out.slice(0, 5);
}

// ---------- resources ----------

export interface LoadGeneratorResources {
  /** 0..1 averages and peaks over the run (per-second max across workers). */
  cpuAvg: number;
  cpuPeak: number;
  /** Highest number of workers seen in a second (0 or 1 = in-process). */
  workers: number;
}

/**
 * Load-generator side only. The SUT has no telemetry source yet.
 * Without points: cpuAvg 0, cpuPeak = run.peak_cpu, workers = run.workers.
 */
export function loadGeneratorResources(run: Run, points: MetricPoint[]): LoadGeneratorResources {
  if (!points || points.length === 0) {
    return { cpuAvg: 0, cpuPeak: clamp01(num(run.peak_cpu)), workers: num(run.workers) };
  }
  let sum = 0;
  let peak = 0;
  let workers = 0;
  for (const p of points) {
    const c = num(p.cpu);
    sum += c;
    peak = Math.max(peak, c);
    workers = Math.max(workers, num(p.workers));
  }
  return { cpuAvg: sum / points.length, cpuPeak: peak, workers };
}
