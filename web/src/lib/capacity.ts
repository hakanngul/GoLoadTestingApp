// Capacity page helpers (pages/CapacityPage.tsx): filtering the runs of
// GET /api/reports/capacity by domain, test and status, and the numbers the
// cards show. Pure functions, no React; unit tested in test/capacity.test.mjs.
//
// "Max concurrency" is the highest peak concurrency (peak_vus) among the
// runs that meet the page's criterion (p95 and error rate under the
// limits). It is the highest level that was tested and held, not a proven
// limit of the system.
import type { CapacityRun, Summary } from '../api/types.ts';

export type CapacityStatus = 'finished' | 'passed' | 'failed';

export interface CapacityFilters {
  /** Selected domains (after www merging); empty = all. */
  domains: string[];
  /** Treat www.example.com and example.com as one domain. */
  mergeWww: boolean;
  /** Test id; '' = all tests. */
  testId: string;
  /** finished = every finished run except stopped and error ones. */
  status: CapacityStatus;
  /** Criterion: p95 at most this (ms). */
  p95LimitMs: number;
  /** Criterion: error rate at most this (fraction 0..1). */
  errorLimit: number;
}

export const DEFAULT_P95_LIMIT_MS = 1000;
export const DEFAULT_ERROR_LIMIT = 0.01;

export function defaultCapacityFilters(): CapacityFilters {
  return { domains: [], mergeWww: true, testId: '', status: 'finished', p95LimitMs: DEFAULT_P95_LIMIT_MS, errorLimit: DEFAULT_ERROR_LIMIT };
}

/** The domain a run counts under. */
export function domainOf(host: string, mergeWww: boolean): string {
  const h = (host || '').toLowerCase();
  return mergeWww && h.startsWith('www.') ? h.slice(4) : h;
}

/** Domains with their run counts, most runs first. Runs without a host are left out. */
export function domainOptions(runs: CapacityRun[], mergeWww: boolean): { domain: string; runs: number }[] {
  const m = new Map<string, number>();
  for (const r of runs) {
    const d = domainOf(r.host, mergeWww);
    if (d) m.set(d, (m.get(d) ?? 0) + 1);
  }
  return [...m.entries()].map(([domain, n]) => ({ domain, runs: n })).sort((a, b) => b.runs - a.runs || a.domain.localeCompare(b.domain));
}

/** Tests that appear in runs, by name. */
export function testOptions(runs: CapacityRun[]): { id: string; name: string }[] {
  const m = new Map<string, string>();
  for (const r of runs) if (!m.has(r.test_id)) m.set(r.test_id, r.test_name);
  return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export function filterRuns(runs: CapacityRun[], f: CapacityFilters): CapacityRun[] {
  const want = new Set(f.domains);
  return runs.filter((r) => {
    if (want.size > 0 && !want.has(domainOf(r.host, f.mergeWww))) return false;
    if (f.testId && r.test_id !== f.testId) return false;
    if (f.status === 'passed') return r.status === 'passed';
    if (f.status === 'failed') return r.status === 'failed';
    return r.status === 'passed' || r.status === 'failed';
  });
}

/** Whether run meets the criterion (needs a summary with requests). */
export function meetsCriterion(run: CapacityRun, f: Pick<CapacityFilters, 'p95LimitMs' | 'errorLimit'>): boolean {
  const s = run.summary;
  if (!s || s.requests <= 0) return false;
  return s.p95_ms <= f.p95LimitMs && s.error_rate <= f.errorLimit;
}

function median(xs: number[]): number | null {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function hasData(r: CapacityRun): r is CapacityRun & { summary: Summary } {
  return !!r.summary && r.summary.requests > 0;
}

/** Request-weighted error rate (fraction) of runs; null without requests. */
export function weightedErrorRate(runs: CapacityRun[]): number | null {
  let req = 0;
  let err = 0;
  for (const r of runs) {
    if (!hasData(r)) continue;
    req += r.summary.requests;
    err += r.summary.errors;
  }
  return req > 0 ? err / req : null;
}

export interface CapacitySummary {
  runs: number;
  tests: number;
  /** Run with the highest peak concurrency that met the criterion. */
  safeMax: CapacityRun | null;
  /** Lowest-concurrency run above safeMax that did not meet it (where it started to break). */
  firstBreach: CapacityRun | null;
  maxRps: CapacityRun | null;
  bestP95: CapacityRun | null;
  medianP95Ms: number | null;
  errorRate: number | null;
}

export function capacitySummary(runs: CapacityRun[], f: CapacityFilters): CapacitySummary {
  const data = runs.filter(hasData);
  let safeMax: CapacityRun | null = null;
  for (const r of data) {
    if (meetsCriterion(r, f) && (!safeMax || r.peak_vus > safeMax.peak_vus)) safeMax = r;
  }
  const floor = safeMax ? safeMax.peak_vus : 0;
  let firstBreach: CapacityRun | null = null;
  for (const r of data) {
    if (meetsCriterion(r, f) || r.peak_vus <= floor) continue;
    if (!firstBreach || r.peak_vus < firstBreach.peak_vus) firstBreach = r;
  }
  let maxRps: CapacityRun | null = null;
  let bestP95: CapacityRun | null = null;
  for (const r of data) {
    if (!maxRps || r.peak_rps > maxRps.peak_rps) maxRps = r;
    if (!bestP95 || r.summary.p95_ms < bestP95.summary!.p95_ms) bestP95 = r;
  }
  return {
    runs: runs.length,
    tests: new Set(runs.map((r) => r.test_id)).size,
    safeMax,
    firstBreach,
    maxRps,
    bestP95,
    medianP95Ms: median(data.map((r) => r.summary.p95_ms)),
    errorRate: weightedErrorRate(data),
  };
}

export interface DomainRow {
  domain: string;
  runs: number;
  /** Highest peak concurrency that met the criterion; null if none did. */
  safeMaxVUs: number | null;
  /** Highest peak concurrency tested. */
  maxVUs: number;
  maxRps: number;
  medianP95Ms: number | null;
  errorRate: number | null;
}

export function domainRows(runs: CapacityRun[], f: CapacityFilters): DomainRow[] {
  const groups = new Map<string, CapacityRun[]>();
  for (const r of runs) {
    const d = domainOf(r.host, f.mergeWww) || '—';
    const g = groups.get(d);
    if (g) g.push(r);
    else groups.set(d, [r]);
  }
  return [...groups.entries()]
    .map(([domain, rs]) => {
      const s = capacitySummary(rs, f);
      return {
        domain,
        runs: rs.length,
        safeMaxVUs: s.safeMax ? s.safeMax.peak_vus : null,
        maxVUs: Math.max(0, ...rs.map((r) => r.peak_vus)),
        maxRps: Math.max(0, ...rs.map((r) => r.peak_rps)),
        medianP95Ms: s.medianP95Ms,
        errorRate: s.errorRate,
      };
    })
    .sort((a, b) => b.runs - a.runs || a.domain.localeCompare(b.domain));
}

export interface ScatterPoint {
  id: string;
  test: string;
  vus: number;
  p95: number;
  rps: number;
  ok: boolean;
  started: string;
}

/** One point per run with data: x = peak concurrency, y = p95. */
export function scatterPoints(runs: CapacityRun[], f: CapacityFilters): ScatterPoint[] {
  return runs.filter(hasData).map((r) => ({
    id: r.id,
    test: r.test_name,
    vus: r.peak_vus,
    p95: r.summary.p95_ms,
    rps: r.peak_rps,
    ok: meetsCriterion(r, f),
    started: r.started_at,
  }));
}

export interface TrendDay {
  /** YYYY-MM-DD (UTC). */
  day: string;
  runs: number;
  medianP95Ms: number | null;
  maxRps: number;
  errorRate: number | null;
}

/** Per day of the runs (oldest first; days without runs are left out). */
export function trendByDay(runs: CapacityRun[]): TrendDay[] {
  const days = new Map<string, CapacityRun[]>();
  for (const r of runs) {
    const d = r.started_at.slice(0, 10);
    const g = days.get(d);
    if (g) g.push(r);
    else days.set(d, [r]);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, rs]) => {
      const data = rs.filter(hasData);
      return {
        day,
        runs: rs.length,
        medianP95Ms: median(data.map((r) => r.summary.p95_ms)),
        maxRps: Math.max(0, ...rs.map((r) => r.peak_rps)),
        errorRate: weightedErrorRate(data),
      };
    });
}

export interface EndpointRow {
  step: string;
  domain: string;
  runs: number;
  requests: number;
  /** Median over the runs' per-step p95 / p99. */
  p95Ms: number | null;
  p99Ms: number | null;
  errorRate: number | null;
}

/** Per step and domain over the runs, slowest (p95) first. */
export function endpointRows(runs: CapacityRun[], mergeWww: boolean): EndpointRow[] {
  const m = new Map<string, { step: string; domain: string; runs: number; req: number; err: number; p95: number[]; p99: number[] }>();
  for (const r of runs) {
    const steps = r.summary?.by_step;
    if (!steps) continue;
    const domain = domainOf(r.host, mergeWww) || '—';
    for (const [step, s] of Object.entries(steps)) {
      if (!s || s.requests <= 0) continue;
      const key = `${domain}\u0000${step}`;
      let g = m.get(key);
      if (!g) {
        g = { step, domain, runs: 0, req: 0, err: 0, p95: [], p99: [] };
        m.set(key, g);
      }
      g.runs++;
      g.req += s.requests;
      g.err += s.errors;
      g.p95.push(s.p95_ms);
      g.p99.push(s.p99_ms);
    }
  }
  return [...m.values()]
    .map((g) => ({
      step: g.step,
      domain: g.domain,
      runs: g.runs,
      requests: g.req,
      p95Ms: median(g.p95),
      p99Ms: median(g.p99),
      errorRate: g.req > 0 ? g.err / g.req : null,
    }))
    .sort((a, b) => (b.p95Ms ?? -1) - (a.p95Ms ?? -1) || a.step.localeCompare(b.step));
}

export type RunSortKey = 'date' | 'vus' | 'p95';

/**
 * Runs sorted for the run table. Ties fall back to the newest start, then the
 * id; a run without a summary has no p95 and always sorts last.
 */
export function sortRuns(runs: CapacityRun[], key: RunSortKey, dir: 'asc' | 'desc'): CapacityRun[] {
  const sign = dir === 'asc' ? 1 : -1;
  const value = (r: CapacityRun): number | null =>
    key === 'date' ? Date.parse(r.started_at) : key === 'vus' ? r.peak_vus : r.summary && r.summary.requests > 0 ? r.summary.p95_ms : null;
  return [...runs].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return sign * (x - y) || b.started_at.localeCompare(a.started_at) || a.id.localeCompare(b.id);
  });
}

function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The run table as CSV (English headers, raw numbers; for spreadsheets). */
export function capacityCsv(runs: CapacityRun[], f: CapacityFilters): string {
  const head = [
    'started_at', 'test', 'domain', 'status', 'label', 'load_model', 'peak_vus', 'peak_rps', 'requests',
    'p50_ms', 'p95_ms', 'p99_ms', 'max_ms', 'error_rate', 'meets_criterion', 'duration_s', 'run_id',
  ];
  const lines = [head.join(',')];
  for (const r of runs) {
    const s = r.summary;
    lines.push(
      [
        r.started_at, r.test_name, domainOf(r.host, f.mergeWww), r.status, r.label ?? '', r.load_model, r.peak_vus,
        +r.peak_rps.toFixed(2), s?.requests ?? '', s ? +s.p50_ms.toFixed(1) : '', s ? +s.p95_ms.toFixed(1) : '',
        s ? +s.p99_ms.toFixed(1) : '', s ? +s.max_ms.toFixed(1) : '', s ? +s.error_rate.toFixed(5) : '',
        meetsCriterion(r, f) ? 'yes' : 'no', Math.round(r.duration_s), r.id,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\n') + '\n';
}

// ---------- URL state ----------

export type CapacityPeriod = '7' | '30' | '90' | 'custom';

export interface CapacityQuery extends CapacityFilters {
  period: CapacityPeriod;
  /** YYYY-MM-DD, used when period is custom. */
  from: string;
  to: string;
}

/** Reads the page state from the URL query (unknown or bad values fall back to defaults). */
export function parseCapacityQuery(q: URLSearchParams): CapacityQuery {
  const d = defaultCapacityFilters();
  const period = (['7', '30', '90', 'custom'] as const).find((p) => p === q.get('period')) ?? '30';
  const num = (k: string, def: number, min: number, max: number) => {
    const v = Number(q.get(k));
    return q.has(k) && Number.isFinite(v) && v >= min && v <= max ? v : def;
  };
  const date = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(q.get(k) ?? '') ? (q.get(k) as string) : '');
  const status = (['finished', 'passed', 'failed'] as const).find((s) => s === q.get('status')) ?? d.status;
  return {
    period,
    from: date('from'),
    to: date('to'),
    domains: (q.get('domain') ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    mergeWww: q.get('www') !== 'separate',
    testId: q.get('test') ?? '',
    status,
    p95LimitMs: num('p95', d.p95LimitMs, 1, 600_000),
    errorLimit: num('err', d.errorLimit * 100, 0, 100) / 100,
  };
}

/** The URL query for state (defaults are left out so links stay short). */
export function capacityQueryString(s: CapacityQuery): string {
  const d = defaultCapacityFilters();
  const q = new URLSearchParams();
  if (s.period !== '30') q.set('period', s.period);
  if (s.period === 'custom') {
    if (s.from) q.set('from', s.from);
    if (s.to) q.set('to', s.to);
  }
  if (s.domains.length) q.set('domain', s.domains.join(','));
  if (!s.mergeWww) q.set('www', 'separate');
  if (s.testId) q.set('test', s.testId);
  if (s.status !== d.status) q.set('status', s.status);
  if (s.p95LimitMs !== d.p95LimitMs) q.set('p95', String(s.p95LimitMs));
  if (Math.abs(s.errorLimit - d.errorLimit) > 1e-9) q.set('err', String(+(s.errorLimit * 100).toFixed(4)));
  return q.toString();
}

/** The API range for the state: from/to as YYYY-MM-DD (UTC), to inclusive. */
export function capacityRange(s: Pick<CapacityQuery, 'period' | 'from' | 'to'>, now = new Date()): { from: string; to: string } {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  if (s.period === 'custom' && s.from && s.to && s.from <= s.to) return { from: s.from, to: s.to };
  const days = s.period === 'custom' ? 30 : Number(s.period);
  const from = new Date(now.getTime() - (days - 1) * 86_400_000);
  return { from: iso(from), to: iso(now) };
}
