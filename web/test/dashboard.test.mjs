// Tests for the Dashboard calculations (KPIs, active rows, recent runs,
// slowest endpoints, trend, health, workers, alerts, formatting).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activeRows,
  computeDashboardKpis,
  envLabel,
  deriveAlerts,
  fmtChange,
  failedRuns,
  fmtHms,
  isActiveRun,
  pickFocusRun,
  mergeErrorGroups,
  recentRunRows,
  regressionSummary,
  scheduleSummary,
  runsForSlice,
  slowestEndpointsMin,
  testHealth,
  trendIsMixed,
  trendRows,
  workerRows,
} from '../src/lib/dashboard.ts';
import { errorBreakdown, sloRows } from '../src/lib/reports2.ts';

const NOW = Date.parse('2024-05-10T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

const CLOSED = `name: c
load:
  model: closed
  stages:
    - duration: 10s
      target: 20
    - duration: 50s
      target: 50
steps:
  - name: a
    path: /a
`;
const OPEN = `name: o
load:
  model: open
  stages:
    - duration: 60s
      target: 5
steps:
  - name: a
    path: /a
`;

const sum = (o = {}) => ({
  requests: 1000,
  errors: 20,
  dropped: 0,
  error_rate: 0.02,
  rps: 100,
  mean_ms: 50,
  p50_ms: 40,
  p90_ms: 80,
  p95_ms: 100,
  p99_ms: 200,
  max_ms: 500,
  ...o,
});

const run = (o = {}) => ({
  id: 'r1',
  test_id: 't1',
  test_name: 'Checkout',
  status: 'passed',
  yaml: CLOSED,
  workers: 1,
  started_at: '2024-05-09T12:00:00Z',
  finished_at: '2024-05-09T12:01:00Z',
  thresholds: null,
  peak_cpu: 0.4,
  warnings: null,
  label: '',
  notes: '',
  ...o,
});

const pt = (elapsed, o = {}) => ({
  t: iso(NOW + elapsed * 1000),
  elapsed,
  target: 50,
  active: 40,
  requests: 100,
  errors: 1,
  dropped: 0,
  rps: 100,
  error_rate: 0.01,
  mean_ms: 50,
  p50_ms: 40,
  p95_ms: 100,
  p99_ms: 150,
  max_ms: 300,
  cpu: 0.3,
  workers: 1,
  ...o,
});

const live = (r, points) => ({ run: r, points });
const activeRun = (o = {}) => run({ id: 'a1', status: 'running', finished_at: undefined, started_at: iso(NOW - 90_000), ...o });

const raw = (o = {}) => ({
  fetchedAt: NOW,
  days: 7,
  tests: [],
  runs: [],
  overview: null,
  overviewPrev: null,
  workers: [],
  active: [],
  focus: null,
  periodErrors: [],
  periodErrorsFailed: 0,
  ...o,
});

const overview = (requests) => ({ since: '', runs: 0, passed: 0, failed: 0, errored: 0, requests, tests: null, recent_runs: null, runs_per_day: null });

const worker = (o = {}) => ({
  id: 'w1',
  addr: '10.0.0.1:9000',
  state: 'idle',
  cpu: 0.2,
  last_seen: iso(NOW - 5000),
  version: '1',
  ...o,
});

// ---------- isActiveRun ----------

test('isActiveRun: queued and running only', () => {
  assert.equal(isActiveRun({ status: 'queued' }), true);
  assert.equal(isActiveRun({ status: 'running' }), true);
  for (const s of ['passed', 'failed', 'stopped', 'error']) assert.equal(isActiveRun({ status: s }), false);
});

// ---------- KPIs ----------

test('kpis: empty data gives nulls, not zeros', () => {
  const k = computeDashboardKpis(raw());
  assert.deepEqual(k.activeTests, { count: 0, totalTests: 0 });
  assert.deepEqual(k.totalRequests, { value: null, previous: null, change: null });
  assert.deepEqual(k.liveRps, { value: null, peak: null });
  assert.deepEqual(k.activeVus, { value: null, target: null });
  assert.deepEqual(k.p95, { value: null, previous: null, scope: null });
  assert.deepEqual(k.errorRate, { value: null, errors: null, scope: null, period: { value: null, errors: null, requests: null } });
  assert.equal(k.lastRun, null);
});

test('kpis: total requests and change vs previous period', () => {
  const k = computeDashboardKpis(raw({ overview: overview(1320), overviewPrev: overview(2320) }));
  assert.equal(k.totalRequests.value, 1320);
  assert.equal(k.totalRequests.previous, 1000);
  assert.ok(Math.abs(k.totalRequests.change - 0.32) < 1e-9);
});

test('kpis: previous period unknown, negative or zero', () => {
  assert.deepEqual(computeDashboardKpis(raw({ overview: overview(500) })).totalRequests, { value: 500, previous: null, change: null });
  assert.deepEqual(computeDashboardKpis(raw({ overviewPrev: overview(500) })).totalRequests, { value: null, previous: null, change: null });
  // 2x window smaller than the period: inconsistent, previous unknown.
  assert.deepEqual(computeDashboardKpis(raw({ overview: overview(500), overviewPrev: overview(400) })).totalRequests, {
    value: 500,
    previous: null,
    change: null,
  });
  // Previous period had no requests: previous is 0 (a real value), change is undefined.
  assert.deepEqual(computeDashboardKpis(raw({ overview: overview(500), overviewPrev: overview(500) })).totalRequests, {
    value: 500,
    previous: 0,
    change: null,
  });
  // Zero requests in this period is 0, not null.
  assert.equal(computeDashboardKpis(raw({ overview: overview(0), overviewPrev: overview(100) })).totalRequests.value, 0);
});

test('kpis: active tests counts distinct tests of active runs; totalTests from tests', () => {
  const a1 = activeRun({ id: 'a1', test_id: 't1' });
  const a2 = activeRun({ id: 'a2', test_id: 't1' });
  const a3 = activeRun({ id: 'a3', test_id: 't2', status: 'queued' });
  const k = computeDashboardKpis(
    raw({
      tests: [{ id: 't1' }, { id: 't2' }, { id: 't3' }],
      runs: [a1, a2, a3, run({ id: 'old', test_id: 't3' })],
      active: [live(a1, []), live(a2, [])],
    }),
  );
  assert.deepEqual(k.activeTests, { count: 2, totalTests: 3 });
});

test('kpis: active run without points yet gives null live values', () => {
  const a = activeRun();
  const k = computeDashboardKpis(raw({ runs: [a], active: [live(a, [])] }));
  assert.deepEqual(k.liveRps, { value: null, peak: null });
  assert.deepEqual(k.activeVus, { value: null, target: null });
  assert.equal(k.activeTests.count, 1);
});

test('kpis: live rps sums the latest second of each run, peak aligns by elapsed second', () => {
  const a = activeRun({ id: 'a' });
  const b = activeRun({ id: 'b', test_id: 't2' });
  const pa = [pt(0, { rps: 10 }), pt(1, { rps: 50 }), pt(2, { rps: 20 })];
  const pb = [pt(0, { rps: 30 }), pt(1, { rps: 5 }), pt(2, { rps: 15 })];
  const k = computeDashboardKpis(raw({ active: [live(a, pa), live(b, pb)] }));
  assert.equal(k.liveRps.value, 35);
  // seconds: 0 -> 40, 1 -> 55, 2 -> 35
  assert.equal(k.liveRps.peak, 55);
});

test('kpis: latest point is by elapsed, not array order', () => {
  const a = activeRun();
  const k = computeDashboardKpis(raw({ active: [live(a, [pt(5, { rps: 70 }), pt(1, { rps: 10 })])] }));
  assert.equal(k.liveRps.value, 70);
  assert.equal(k.liveRps.peak, 70);
});

test('kpis: active VUs target only when every active run is closed', () => {
  const a = activeRun({ id: 'a', yaml: CLOSED });
  const b = activeRun({ id: 'b', yaml: CLOSED, test_id: 't2' });
  const o = activeRun({ id: 'o', yaml: OPEN, test_id: 't3' });
  const pa = [pt(3, { active: 10, target: 20 })];
  const pb = [pt(3, { active: 5, target: 30 })];
  const closedOnly = computeDashboardKpis(raw({ active: [live(a, pa), live(b, pb)] }));
  assert.deepEqual(closedOnly.activeVus, { value: 15, target: 50 });
  const mixed = computeDashboardKpis(raw({ active: [live(a, pa), live(o, [pt(3, { active: 2, target: 5 })])] }));
  assert.deepEqual(mixed.activeVus, { value: 12, target: null });
  const openOnly = computeDashboardKpis(raw({ active: [live(o, [pt(3, { active: 2, target: 5 })])] }));
  assert.equal(openOnly.activeVus.target, null);
  // A closed run that has not reported yet makes the sum incomplete.
  const waiting = computeDashboardKpis(raw({ active: [live(a, pa), live(b, [])] }));
  assert.deepEqual(waiting.activeVus, { value: 10, target: null });
  // Unparsable YAML is not known to be closed.
  const bad = activeRun({ yaml: ': : not yaml [' });
  assert.equal(computeDashboardKpis(raw({ active: [live(bad, pa)] })).activeVus.target, null);
});

test('kpis: p95 and error rate come from the live focus report summary', () => {
  const a = activeRun({ id: 'a', test_id: 't1', test_name: 'Checkout', started_at: iso(NOW - 60_000) });
  const prevOld = run({ id: 'p0', started_at: '2024-05-01T10:00:00Z', summary: sum({ p95_ms: 900 }) });
  const prevNew = run({ id: 'p1', started_at: '2024-05-08T10:00:00Z', summary: sum({ p95_ms: 120 }) });
  const otherTest = run({ id: 'p2', test_id: 't9', started_at: '2024-05-09T10:00:00Z', summary: sum({ p95_ms: 5 }) });
  const noSummary = run({ id: 'p3', started_at: '2024-05-09T11:00:00Z' });
  const newer = run({ id: 'p4', started_at: iso(NOW - 10_000), summary: sum({ p95_ms: 7 }) }); // started after focus
  const errored = run({ id: 'p5', status: 'error', started_at: '2024-05-09T11:30:00Z', summary: sum({ p95_ms: 3 }) });
  const k = computeDashboardKpis(
    raw({
      runs: [a, newer, errored, noSummary, otherTest, prevNew, prevOld],
      active: [live(a, [pt(0)])],
      focus: {
        run: a,
        live: true,
        points: [pt(0)],
        report: { run: a, window: { kind: 'full', from: 0, to: 60 }, summary: sum({ p95_ms: 250, errors: 30, error_rate: 0.03 }), thresholds: null },
        errorGroups: [],
        errorGroupsFailed: false,
      },
    }),
  );
  assert.deepEqual(k.p95, { value: 250, previous: 120, scope: 'Checkout' });
  // Period: newer, errored, otherTest and prevNew started inside 7 days and have a summary; prevOld is outside.
  assert.deepEqual(k.errorRate, {
    value: 0.03,
    errors: 30,
    scope: 'Checkout',
    period: { value: 80 / 4000, errors: 80, requests: 4000 },
  });
});

test('kpis: focus without report falls back to the points; no previous run -> null', () => {
  const a = activeRun();
  const points = [pt(0, { requests: 100, errors: 0, p95_ms: 100 }), pt(1, { requests: 300, errors: 30, p95_ms: 200 })];
  const k = computeDashboardKpis(raw({ runs: [a], active: [live(a, points)], focus: { run: a, live: true, points, report: null, errorGroups: [], errorGroupsFailed: false } }));
  assert.equal(k.p95.value, 175); // request-weighted: (100*100 + 300*200) / 400
  assert.equal(k.p95.previous, null);
  assert.equal(k.errorRate.value, 30 / 400);
  assert.equal(k.errorRate.errors, 30);
});

test('kpis: live focus without any request yet -> null value but scope set', () => {
  const a = activeRun();
  const k = computeDashboardKpis(raw({ active: [live(a, [])], focus: { run: a, live: true, points: [], report: null, errorGroups: [], errorGroupsFailed: false } }));
  assert.deepEqual(k.p95, { value: null, previous: null, scope: 'Checkout' });
  assert.deepEqual(k.errorRate, { value: null, errors: null, scope: 'Checkout', period: { value: null, errors: null, requests: null } });
});

test('kpis: a finished focus run does not fill the live cards; lastRun is the newest finished run', () => {
  const old = run({ id: 'old', started_at: '2024-05-01T10:00:00Z' });
  const recent = run({ id: 'recent', started_at: '2024-05-09T10:00:00Z', status: 'failed' });
  const a = activeRun();
  const k = computeDashboardKpis(
    raw({
      runs: [old, a, recent],
      focus: { run: recent, live: false, points: [], report: { run: recent, window: { kind: 'full', from: 0, to: 1 }, summary: sum(), thresholds: null }, errorGroups: [], errorGroupsFailed: false },
    }),
  );
  assert.deepEqual(k.p95, { value: null, previous: null, scope: null });
  assert.deepEqual(k.errorRate, { value: null, errors: null, scope: null, period: { value: null, errors: null, requests: null } });
  assert.equal(k.lastRun.id, 'recent');
});

test('kpis: period error rate sums errors / requests over runs of the period, any status, without an active run', () => {
  const runs = [
    run({ id: 'a', status: 'failed', started_at: '2024-05-09T10:00:00Z', summary: sum({ requests: 1000, errors: 400 }) }),
    run({ id: 'b', status: 'stopped', started_at: '2024-05-08T10:00:00Z', summary: sum({ requests: 3000, errors: 3000 }) }),
    run({ id: 'c', status: 'passed', started_at: '2024-05-07T10:00:00Z', summary: sum({ requests: 1000, errors: 0 }) }),
    run({ id: 'nosum', status: 'error', started_at: '2024-05-07T11:00:00Z' }),
    run({ id: 'old', status: 'failed', started_at: '2024-04-01T10:00:00Z', summary: sum({ requests: 99999, errors: 99999 }) }),
  ];
  const k = computeDashboardKpis(raw({ runs }));
  // No active run: the live card values stay null, the period values are filled.
  assert.deepEqual(k.errorRate, {
    value: null,
    errors: null,
    scope: null,
    period: { value: 3400 / 5000, errors: 3400, requests: 5000 },
  });
  // A longer period includes the old run.
  const wide = computeDashboardKpis(raw({ runs, days: 90 }));
  assert.equal(wide.errorRate.period.requests, 104999);
});

test('kpis: period error rate is null without requests, 0 with requests and no errors', () => {
  const zeroReq = run({ id: 'z', started_at: '2024-05-09T10:00:00Z', summary: sum({ requests: 0, errors: 0 }) });
  assert.deepEqual(computeDashboardKpis(raw({ runs: [zeroReq] })).errorRate.period, { value: null, errors: 0, requests: 0 });
  const clean = run({ id: 'c', started_at: '2024-05-09T10:00:00Z', summary: sum({ requests: 500, errors: 0 }) });
  assert.deepEqual(computeDashboardKpis(raw({ runs: [clean] })).errorRate.period, { value: 0, errors: 0, requests: 500 });
});

test('kpis: a summary error rate of 0 is a value, not null', () => {
  const a = activeRun();
  const k = computeDashboardKpis(
    raw({
      active: [live(a, [pt(0)])],
      focus: {
        run: a,
        live: true,
        points: [pt(0)],
        report: { run: a, window: { kind: 'full', from: 0, to: 1 }, summary: sum({ errors: 0, error_rate: 0 }), thresholds: null },
        errorGroups: [],
        errorGroupsFailed: false,
      },
    }),
  );
  assert.equal(k.errorRate.value, 0);
  assert.equal(k.errorRate.errors, 0);
});

// ---------- active rows ----------

test('activeRows: no active runs', () => {
  assert.deepEqual(activeRows([], NOW), []);
});

test('activeRows: closed model with progress, cumulative error rate, elapsed', () => {
  const a = activeRun({ label: 'v2' });
  const points = [pt(0, { active: 10, target: 20, requests: 100, errors: 0 }), pt(1, { active: 25, target: 50, requests: 300, errors: 20, rps: 77, p95_ms: 123 })];
  const [row] = activeRows([live(a, points)], NOW);
  assert.equal(row.runId, 'a1');
  assert.equal(row.testId, 't1');
  assert.equal(row.testName, 'Checkout');
  assert.equal(row.label, 'v2');
  assert.equal(row.status, 'running');
  assert.equal(row.vus, 25);
  assert.equal(row.targetVus, 50);
  assert.equal(row.progress, 0.5);
  assert.equal(row.rps, 77);
  assert.equal(row.p95Ms, 123);
  assert.equal(row.errorRate, 20 / 400);
  assert.equal(row.elapsedSec, 90);
  assert.equal(row.totalSec, 60);
  assert.equal(row.runProgress, 1); // 90 s elapsed of a 60 s plan, capped
  assert.equal(row.env, null); // the fixture YAML names no target host
});

test('activeRows: before the first point everything live is null', () => {
  const [row] = activeRows([live(activeRun({ status: 'queued' }), [])], NOW);
  assert.equal(row.vus, null);
  assert.equal(row.targetVus, null);
  assert.equal(row.progress, null);
  assert.equal(row.rps, null);
  assert.equal(row.p95Ms, null);
  assert.equal(row.errorRate, null);
  assert.equal(row.label, '');
});

test('activeRows: open model has no VU target; zero target has no progress; progress is capped', () => {
  const o = activeRun({ yaml: OPEN });
  const [open] = activeRows([live(o, [pt(0, { active: 3, target: 5 })])], NOW);
  assert.equal(open.vus, 3);
  assert.equal(open.targetVus, null);
  assert.equal(open.progress, null);
  const [zero] = activeRows([live(activeRun(), [pt(0, { active: 3, target: 0 })])], NOW);
  assert.equal(zero.targetVus, 0);
  assert.equal(zero.progress, null);
  const [over] = activeRows([live(activeRun(), [pt(0, { active: 60, target: 50 })])], NOW);
  assert.equal(over.progress, 1);
});

test('activeRows: points without requests give a null error rate; future start gives 0 elapsed', () => {
  const [row] = activeRows([live(activeRun({ started_at: iso(NOW + 5000) }), [pt(0, { requests: 0, errors: 0 })])], NOW);
  assert.equal(row.errorRate, null);
  assert.equal(row.elapsedSec, 0);
});

// ---------- recent runs ----------

test('recentRunRows: filters by period, newest first, respects limit', () => {
  const runs = [
    run({ id: 'a', started_at: '2024-05-09T12:00:00Z', finished_at: '2024-05-09T12:01:30Z', summary: sum() }),
    run({ id: 'b', started_at: '2024-05-08T12:00:00Z', finished_at: '2024-05-08T12:00:30Z', summary: sum({ rps: 5, p95_ms: 9, error_rate: 0 }) }),
    run({ id: 'old', started_at: '2024-04-01T12:00:00Z' }),
    run({ id: 'c', started_at: '2024-05-07T12:00:00Z', finished_at: '2024-05-07T12:10:00Z' }),
  ];
  const rows = recentRunRows([runs[2], runs[1], runs[3], runs[0]], 7, NOW, 3);
  assert.deepEqual(rows.map((r) => r.runId), ['a', 'b', 'c']);
  assert.equal(rows[0].durationSec, 90);
  assert.equal(rows[0].avgRps, 100);
  assert.equal(rows[0].p95Ms, 100);
  assert.equal(rows[0].errorRate, 0.02);
  assert.equal(rows[0].testName, 'Checkout');
  assert.equal(rows[0].startedAt, '2024-05-09T12:00:00Z');
  assert.equal(rows[1].errorRate, 0); // 0 is a value
  // Without a summary: null, not 0.
  assert.equal(rows[2].avgRps, null);
  assert.equal(rows[2].p95Ms, null);
  assert.equal(rows[2].errorRate, null);
  assert.equal(recentRunRows(runs, 7, NOW, 1).length, 1);
  assert.equal(recentRunRows(runs, 90, NOW).length, 4);
});

test('recentRunRows: running run counts up to now; no runs', () => {
  const a = activeRun({ started_at: iso(NOW - 125_000) });
  const [row] = recentRunRows([a], 7, NOW);
  assert.equal(row.durationSec, 125);
  assert.equal(row.status, 'running');
  assert.deepEqual(recentRunRows([], 7, NOW), []);
});

// ---------- slowest endpoints ----------

const ep = (step, requests, p95Ms, p99Ms = p95Ms) => ({
  step,
  method: 'GET',
  path: `/${step}`,
  requests,
  rps: 0,
  errors: 0,
  errorRate: 0,
  successRate: 1,
  p50Ms: 0,
  p90Ms: 0,
  p95Ms,
  p99Ms,
  maxMs: 0,
});

test('slowestEndpointsMin: default minimum is max(20, 1% of the busiest)', () => {
  const rows = [ep('busy', 10000, 100), ep('rare', 50, 9000), ep('mid', 150, 500), ep('slow', 2000, 800)];
  // min = max(20, 100) = 100 -> 'rare' (50) dropped
  assert.deepEqual(slowestEndpointsMin(rows).map((r) => r.step), ['slow', 'mid', 'busy']);
  assert.deepEqual(slowestEndpointsMin(rows, 2).map((r) => r.step), ['slow', 'mid']);
});

test('slowestEndpointsMin: floor of 20 requests, explicit minimum, empty input', () => {
  const rows = [ep('a', 19, 900), ep('b', 20, 100), ep('c', 100, 300)];
  assert.deepEqual(slowestEndpointsMin(rows).map((r) => r.step), ['c', 'b']);
  assert.deepEqual(slowestEndpointsMin(rows, 5, 0).map((r) => r.step), ['a', 'c', 'b']);
  assert.deepEqual(slowestEndpointsMin(rows, 5, 100).map((r) => r.step), ['c']);
  assert.deepEqual(slowestEndpointsMin([]), []);
});

test('slowestEndpointsMin: ties on P95 break by P99 then step; input is not mutated', () => {
  const rows = [ep('b', 100, 200, 300), ep('a', 100, 200, 400), ep('c', 100, 200, 300)];
  const copy = rows.map((r) => r.step);
  assert.deepEqual(slowestEndpointsMin(rows).map((r) => r.step), ['a', 'b', 'c']);
  assert.deepEqual(rows.map((r) => r.step), copy);
});

// ---------- trend ----------

test('trendRows: last n finished runs with a summary, oldest first', () => {
  const runs = [];
  for (let i = 1; i <= 9; i++) {
    runs.push(run({ id: `r${i}`, started_at: `2024-05-0${i}T10:00:00Z`, summary: sum({ p95_ms: i * 10, rps: i, error_rate: i / 100 }) }));
  }
  const newestFirst = [...runs].reverse();
  const rows = trendRows(newestFirst, 7);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows.map((r) => r.runId), ['r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9']);
  assert.equal(rows[6].p95Ms, 90);
  assert.equal(rows[6].avgRps, 9);
  assert.equal(rows[6].errorRate, 0.09);
  assert.equal(rows[6].testName, 'Checkout');
  assert.equal(rows[6].startedAt, '2024-05-09T10:00:00Z');
  assert.equal(trendRows(newestFirst, 2).length, 2);
  assert.equal(trendRows(newestFirst, 0).length, 0);
});

test('trendRows: skips active, error and summary-less runs', () => {
  const runs = [
    activeRun({ summary: sum() }),
    run({ id: 'e', status: 'error', summary: sum() }),
    run({ id: 'ns' }),
    run({ id: 'ok1', status: 'failed', started_at: '2024-05-05T10:00:00Z', summary: sum() }),
    run({ id: 'ok2', status: 'stopped', started_at: '2024-05-06T10:00:00Z', summary: sum() }),
  ];
  assert.deepEqual(trendRows(runs).map((r) => r.runId), ['ok1', 'ok2']);
  assert.deepEqual(trendRows([]), []);
});

test('trendRows: peak target and model from the frozen YAML, null when unknown', () => {
  const rows = trendRows([
    run({ id: 'c', started_at: '2024-05-03T10:00:00Z', yaml: CLOSED, summary: sum() }),
    run({ id: 'o', started_at: '2024-05-02T10:00:00Z', yaml: OPEN, summary: sum() }),
    run({ id: 'x', started_at: '2024-05-01T10:00:00Z', yaml: '', summary: sum() }),
    run({ id: 'bad', started_at: '2024-04-30T10:00:00Z', yaml: ': : not yaml [', summary: sum() }),
  ]);
  const by = Object.fromEntries(rows.map((r) => [r.runId, r]));
  assert.equal(by.c.model, 'closed');
  assert.equal(by.c.peakTarget, 50);
  assert.equal(by.o.model, 'open');
  assert.equal(by.o.peakTarget, 5);
  assert.equal(by.x.model, null);
  assert.equal(by.x.peakTarget, null);
  assert.equal(by.bad.model, null);
  assert.equal(by.bad.peakTarget, null);
  assert.deepEqual(rows.map((r) => r.runId), ['bad', 'x', 'o', 'c']);
});

test('trendRows: testId keeps only runs of that test', () => {
  const runs = [
    run({ id: 'a1', test_id: 'A', started_at: '2024-05-05T10:00:00Z', summary: sum() }),
    run({ id: 'b1', test_id: 'B', started_at: '2024-05-06T10:00:00Z', summary: sum() }),
    run({ id: 'a2', test_id: 'A', started_at: '2024-05-07T10:00:00Z', summary: sum() }),
    run({ id: 'b2', test_id: 'B', started_at: '2024-05-08T10:00:00Z', summary: sum() }),
  ];
  assert.deepEqual(trendRows(runs, 7, 'A').map((r) => r.runId), ['a1', 'a2']);
  assert.deepEqual(trendRows(runs, 1, 'B').map((r) => r.runId), ['b2']);
  assert.deepEqual(trendRows(runs, 7, 'missing'), []);
  assert.deepEqual(trendRows(runs).map((r) => r.runId), ['a1', 'b1', 'a2', 'b2']);
});

test('trendIsMixed: different tests or models', () => {
  const row = (o) => ({ runId: 'r', testName: 'A', startedAt: '', avgRps: 1, p95Ms: 1, errorRate: 0, peakTarget: 1, model: 'closed', ...o });
  assert.equal(trendIsMixed([]), false);
  assert.equal(trendIsMixed([row({})]), false);
  assert.equal(trendIsMixed([row({}), row({})]), false);
  assert.equal(trendIsMixed([row({}), row({ testName: 'B' })]), true);
  assert.equal(trendIsMixed([row({}), row({ model: 'open' })]), true);
  // Unknown model is not a different model.
  assert.equal(trendIsMixed([row({}), row({ model: null })]), false);
});

// ---------- test health ----------

const thr = (metric, op, value, actual, passed, extra = {}) => ({ metric, op, value, actual, passed, ...extra });
const focusOf = (o = {}) => {
  const r = o.run ?? activeRun();
  return {
    run: r,
    live: true,
    points: [],
    report: { run: r, window: { kind: 'full', from: 0, to: 60 }, summary: sum({ errors: 5, error_rate: 0.005 }), thresholds: null },
    errorGroups: [],
    errorGroupsFailed: false,
    ...o,
  };
};
const part = (h, key) => h.parts.find((p) => p.key === key);
const check = (h, label) => h.checks.find((c) => c.label === label);

test('testHealth: no focus, no slo, no workers -> no data', () => {
  const h = testHealth(null, [], [], []);
  assert.equal(h.score, null);
  assert.equal(h.level, null);
  assert.equal(h.scope, null);
  assert.deepEqual(h.parts.map((p) => [p.key, p.weight, p.score]), [
    ['slo', 0.3, null],
    ['workers', 0.15, null],
    ['errors', 0.2, null],
    ['latency', 0.15, null],
    ['runs', 0.2, null],
  ]);
  assert.deepEqual(h.checks.map((c) => c.state), ['na', 'na', 'na', 'na', 'na', 'na']);
  assert.equal(check(h, 'Recent runs passing').state, 'na');
  assert.equal(check(h, 'No P95 target').state, 'na');
});

test('testHealth: everything fine scores 100 and is healthy', () => {
  const slo = sloRows([thr('latency.p95', 'lt', 300, 120, true), thr('error_rate', 'lt', 0.01, 0.005, true)]);
  const h = testHealth(focusOf(), slo, [worker({ id: 'w1' }), worker({ id: 'w2', state: 'busy' })], []);
  assert.equal(h.score, 100);
  assert.equal(h.level, 'healthy');
  assert.equal(part(h, 'slo').score, 1);
  assert.equal(part(h, 'slo').detail, '2 of 2 SLOs met');
  assert.equal(part(h, 'workers').score, 1);
  assert.equal(part(h, 'errors').score, 1);
  assert.equal(part(h, 'latency').score, 1);
  assert.equal(check(h, 'SLOs met').state, 'ok');
  assert.equal(check(h, 'Workers connected').state, 'ok');
  assert.equal(check(h, 'Error rate within target').state, 'ok');
  assert.equal(check(h, 'P95 within target').state, 'ok');
});

test('testHealth: weights and normalization', () => {
  // slo 1 of 2 (0.5), latency 0 of 1 (0), workers 1 of 2 (0.5), errors 3% -> 0.5
  const slo = sloRows([thr('latency.p95', 'lt', 100, 500, false), thr('error_rate', 'lt', 0.05, 0.03, true)]);
  const f = focusOf({ report: { run: activeRun(), window: { kind: 'full', from: 0, to: 1 }, summary: sum({ errors: 30, error_rate: 0.03 }), thresholds: null } });
  const h = testHealth(f, slo, [worker({ id: 'w1' }), worker({ id: 'w2', state: 'lost' })], []);
  assert.equal(part(h, 'slo').score, 0.5);
  assert.equal(part(h, 'latency').score, 0);
  assert.equal(part(h, 'workers').score, 0.5);
  assert.equal(part(h, 'workers').detail, '1 of 2 workers connected');
  assert.ok(Math.abs(part(h, 'errors').score - 0.5) < 1e-9);
  // No finished runs -> the runs part is left out: (0.30*0.5 + 0.15*0.5 + 0.2*0.5 + 0.15*0) / 0.8 = 0.40625
  assert.equal(part(h, 'runs').score, null);
  assert.equal(h.score, 41);
  assert.equal(h.level, 'critical');
  assert.equal(check(h, 'SLOs met').state, 'bad');
  assert.equal(check(h, 'Workers connected').state, 'warn');
  assert.equal(check(h, 'P95 within target').state, 'bad');
  assert.equal(check(h, 'Error rate within target').state, 'ok'); // error_rate SLO passed
});

test('testHealth: missing dimensions are dropped and weights re-normalized', () => {
  // Only slo (0 of 1) has data besides in-process workers (1).
  const f = focusOf({ report: null, points: [] });
  const slo = sloRows([thr('rps', 'gte', 100, 10, false)]);
  const h = testHealth(f, slo, [], []);
  assert.equal(part(h, 'errors').score, null);
  assert.equal(part(h, 'latency').score, null);
  assert.equal(part(h, 'workers').score, 1);
  assert.equal(part(h, 'workers').detail, 'In-process generator');
  // (0.30*0 + 0.15*1) / (0.30 + 0.15) = 0.3333
  assert.equal(h.score, 33);
});

test('testHealth: level boundaries', () => {
  const mk = (fail) => {
    // Only the slo dimension (+ workers via in-process) -> score = 100*(0.30*s + 0.15)/0.45
    const rows = sloRows(
      Array.from({ length: 10 }, (_, i) => thr('rps', 'gte', 1, i < fail ? 0 : 5, i >= fail)),
    );
    return testHealth(focusOf({ report: null }), rows, [], []);
  };
  assert.equal(mk(0).level, 'healthy'); // 100
  assert.equal(mk(2).level, 'healthy'); // s=0.8 -> (0.24+0.15)/0.45 = 87
  assert.equal(mk(5).level, 'warning'); // s=0.5 -> (0.15+0.15)/0.45 = 67
  assert.equal(mk(10).level, 'critical'); // s=0 -> 0.15/0.45 = 33
});

test('testHealth: level is capped at warning when fewer than half of the runs passed', () => {
  const slo = sloRows([thr('latency.p95', 'lt', 300, 120, true), thr('error_rate', 'lt', 0.01, 0.005, true)]);
  const runsOf = (passed, total) =>
    Array.from({ length: total }, (_, i) => run({ id: `r${i}`, status: i < passed ? 'passed' : 'failed' }));
  const at = (periodRuns) => testHealth(focusOf(), slo, [], periodRuns);

  // 11 of 25 passed (0.44): score 89 would be healthy, the cap makes it warning.
  const capped = at(runsOf(11, 25));
  assert.equal(part(capped, 'runs').score, 0.44);
  assert.equal(capped.score, 89);
  assert.equal(capped.level, 'warning');

  // Exactly half passed: not capped.
  const half = at(runsOf(1, 2));
  assert.equal(part(half, 'runs').score, 0.5);
  assert.equal(half.score, 90);
  assert.equal(half.level, 'healthy');

  // No finished runs: the runs part is null and does not cap.
  const none = at([activeRun({ id: 'x' })]);
  assert.equal(part(none, 'runs').score, null);
  assert.equal(none.score, 100);
  assert.equal(none.level, 'healthy');
});

test('testHealth: a critical score stays critical with a low runs part', () => {
  const slo = sloRows([thr('latency.p95', 'lt', 100, 500, false)]);
  const f = focusOf({ report: { run: activeRun(), window: { kind: 'full', from: 0, to: 1 }, summary: sum({ errors: 100, error_rate: 0.1 }), thresholds: null } });
  const h = testHealth(f, slo, [worker({ state: 'lost' })], [run({ id: '1', status: 'failed' })]);
  assert.equal(part(h, 'runs').score, 0);
  assert.equal(h.score, 0);
  assert.equal(h.level, 'critical');
});

test('testHealth: score 0 when everything fails', () => {
  const slo = sloRows([thr('latency.p95', 'lt', 100, 500, false)]);
  const f = focusOf({ report: { run: activeRun(), window: { kind: 'full', from: 0, to: 1 }, summary: sum({ errors: 100, error_rate: 0.1 }), thresholds: null } });
  const h = testHealth(f, slo, [worker({ state: 'lost' })], []);
  assert.equal(h.score, 0);
  assert.equal(h.level, 'critical');
  assert.equal(part(h, 'errors').score, 0);
  assert.equal(check(h, 'Workers connected').state, 'bad');
  assert.equal(check(h, 'Error rate within target').state, 'bad');
});

test('testHealth: error score is 1 up to 1% and 0 from 5%', () => {
  const at = (rate) =>
    part(
      testHealth(focusOf({ report: { run: activeRun(), window: { kind: 'full', from: 0, to: 1 }, summary: sum({ error_rate: rate }), thresholds: null } }), [], [], []),
      'errors',
    ).score;
  assert.equal(at(0), 1);
  assert.equal(at(0.01), 1);
  assert.ok(Math.abs(at(0.03) - 0.5) < 1e-9);
  assert.equal(at(0.05), 0);
  assert.equal(at(0.2), 0);
});

test('testHealth: error check without an error SLO uses 1% / 5%', () => {
  const at = (rate) =>
    check(
      testHealth(focusOf({ report: { run: activeRun(), window: { kind: 'full', from: 0, to: 1 }, summary: sum({ error_rate: rate }), thresholds: null } }), [], [], []),
      'Error rate within target',
    ).state;
  assert.equal(at(0.005), 'ok');
  assert.equal(at(0.03), 'warn');
  assert.equal(at(0.08), 'bad');
});

test('testHealth: latency SLO recognition and the P95 check', () => {
  const slo = sloRows([
    thr('latency.p99', 'lt', 500, 400, true),
    thr('mean_ms', 'lt', 100, 90, true),
    thr('custom_ms', 'lt', 10, 20, false),
    thr('error_rate', 'lt', 0.01, 0.2, false),
    thr('rps', 'gte', 10, 50, true),
  ]);
  const h = testHealth(focusOf(), slo, [], []);
  assert.equal(part(h, 'latency').detail, '2 of 3 latency SLOs met');
  assert.equal(part(h, 'slo').detail, '3 of 5 SLOs met');
  assert.equal(check(h, 'No P95 target').state, 'na');
  assert.equal(check(h, 'P95 within target'), undefined);
  assert.equal(check(h, 'Error rate within target').state, 'bad');
});

test('testHealth: no latency SLOs, no thresholds at all', () => {
  const h = testHealth(focusOf(), [], [], []);
  assert.equal(part(h, 'slo').score, null);
  assert.equal(part(h, 'slo').detail, 'No SLOs defined');
  assert.equal(part(h, 'latency').score, null);
  assert.equal(check(h, 'SLOs met').state, 'na');
  // errors (0.5% -> 1) and in-process workers (1)
  assert.equal(h.score, 100);
});

test('testHealth: remote workers ignore the in-process pseudo-worker', () => {
  const local = worker({ id: 'local', addr: 'in-process' });
  const h = testHealth(focusOf(), [], [local, worker({ id: 'w1' }), worker({ id: 'w2', state: 'lost' }), worker({ id: 'w3', state: 'lost' })], []);
  assert.equal(part(h, 'workers').score, 1 / 3);
  assert.equal(part(h, 'workers').detail, '1 of 3 workers connected');
  // Only the pseudo-worker: in-process generator, healthy.
  const only = testHealth(focusOf(), [], [local], []);
  assert.equal(part(only, 'workers').score, 1);
});

test('testHealth: distributed live run without any remote worker is critical on workers', () => {
  const h = testHealth(focusOf({ run: activeRun({ workers: 3 }) }), [], [], []);
  assert.equal(part(h, 'workers').score, 0);
  // A finished distributed run says nothing about today's workers.
  const finished = run({ workers: 3 });
  const h2 = testHealth(focusOf({ run: finished, live: false }), [], [], []);
  assert.equal(part(h2, 'workers').score, null);
});

test('testHealth: falls back to points when there is no report', () => {
  const points = [pt(0, { requests: 100, errors: 10 }), pt(1, { requests: 100, errors: 10 })];
  const h = testHealth(focusOf({ report: null, points }), [], [], []);
  assert.equal(part(h, 'errors').score, 0); // 10% error rate
});

test('testHealth: run stable check uses anomaly detection', () => {
  const calm = Array.from({ length: 30 }, (_, i) => pt(i, { p99_ms: 100, errors: 0 }));
  assert.equal(check(testHealth(focusOf({ points: calm }), [], [], []), 'Run stable').state, 'ok');
  // Spike at seconds 5..9, long before the latest point of a live run.
  const spiky = calm.map((p) => (p.elapsed >= 5 && p.elapsed <= 9 ? { ...p, p99_ms: 2000 } : p));
  const longLive = [...spiky, ...Array.from({ length: 100 }, (_, i) => pt(30 + i, { p99_ms: 100, errors: 0 }))];
  assert.equal(check(testHealth(focusOf({ points: longLive }), [], [], []), 'Run stable').state, 'ok');
  // Finished run: any anomaly counts.
  assert.equal(check(testHealth(focusOf({ points: longLive, live: false }), [], [], []), 'Run stable').state, 'warn');
  // Recent spike on a live run.
  assert.equal(check(testHealth(focusOf({ points: spiky }), [], [], []), 'Run stable').state, 'warn');
  // No points: unknown.
  assert.equal(check(testHealth(focusOf({ points: [] }), [], [], []), 'Run stable').state, 'na');
});

// ---------- workers ----------

test('testHealth: recent runs part counts passed of finished runs of the period', () => {
  const rs = [
    run({ id: '1', status: 'passed' }),
    run({ id: '2', status: 'passed' }),
    run({ id: '3', status: 'failed' }),
    run({ id: '4', status: 'stopped' }),
    run({ id: '5', status: 'error' }),
    activeRun({ id: '6' }),
    activeRun({ id: '7', status: 'queued' }),
  ];
  const h = testHealth(null, [], [], rs);
  const p = part(h, 'runs');
  assert.equal(p.label, 'Recent runs');
  assert.equal(p.weight, 0.2);
  assert.equal(p.score, 2 / 5);
  assert.equal(p.detail, '2 of 5 runs passed');
  // Only this part has data: it decides the score.
  assert.equal(h.score, 40);
  assert.equal(h.level, 'critical');
  assert.equal(check(h, 'Recent runs passing').state, 'bad');
});

test('testHealth: only active runs in the period -> runs part has no data', () => {
  const h = testHealth(null, [], [], [activeRun()]);
  assert.equal(part(h, 'runs').score, null);
  assert.equal(check(h, 'Recent runs passing').state, 'na');
  assert.equal(h.score, null);
});

test('testHealth: recent runs check thresholds (>= 90% ok, >= 50% warn, else bad)', () => {
  const mk = (passed, total) =>
    check(
      testHealth(null, [], [], Array.from({ length: total }, (_, i) => run({ id: `r${i}`, status: i < passed ? 'passed' : 'failed' }))),
      'Recent runs passing',
    ).state;
  assert.equal(mk(10, 10), 'ok');
  assert.equal(mk(9, 10), 'ok');
  assert.equal(mk(8, 10), 'warn');
  assert.equal(mk(5, 10), 'warn');
  assert.equal(mk(4, 10), 'bad');
  assert.equal(mk(0, 3), 'bad');
});

test('testHealth: a passing last run does not hide a failing period (regression)', () => {
  // 14 of 32 runs passed, the focus run itself is perfect.
  const rs = Array.from({ length: 32 }, (_, i) => run({ id: `r${i}`, status: i < 14 ? 'passed' : 'failed' }));
  const slo = sloRows([thr('latency.p95', 'lt', 300, 120, true)]);
  const f = focusOf({ run: run({ id: 'last' }), live: false, report: { run: run(), window: { kind: 'full', from: 0, to: 1 }, summary: sum({ errors: 0, error_rate: 0 }), thresholds: null } });
  const h = testHealth(f, slo, [], rs);
  assert.equal(part(h, 'runs').detail, '14 of 32 runs passed');
  // slo 1 (0.30), workers 1 (0.15, in-process), errors 1 (0.20), latency 1 (0.15), runs 0.4375 (0.20)
  assert.equal(h.score, Math.round((0.3 + 0.15 + 0.2 + 0.15 + 0.2 * (14 / 32)) * 100));
  assert.ok(h.score < 100);
  assert.equal(check(h, 'Recent runs passing').state, 'bad');
});

test('testHealth: scope describes the focus run', () => {
  const live = activeRun({ test_name: 'Search', started_at: '2024-05-10T11:59:00Z' });
  assert.deepEqual(testHealth(focusOf({ run: live }), [], [], []).scope, { testName: 'Search', startedAt: '2024-05-10T11:59:00Z', live: true });
  const done = run({ test_name: 'Checkout' });
  assert.deepEqual(testHealth(focusOf({ run: done, live: false }), [], [], []).scope, {
    testName: 'Checkout',
    startedAt: '2024-05-09T12:00:00Z',
    live: false,
  });
  assert.equal(testHealth(null, [], [], []).scope, null);
});

test('testHealth: omitted period runs behave like no runs', () => {
  assert.equal(part(testHealth(focusOf(), [], []), 'runs').score, null);
});

// ---------- merged error groups ----------

const eg = (step, status, message, count, first = '2024-05-09T10:00:00Z', last = '2024-05-09T10:05:00Z', extra = {}) => ({
  step,
  status,
  message,
  count,
  first,
  last,
  ...extra,
});

test('mergeErrorGroups: same status and message across runs sum their counts', () => {
  const r1 = run({ id: 'r1' });
  const r2 = run({ id: 'r2' });
  const merged = mergeErrorGroups([
    { run: r1, groups: [eg('login', 500, 'boom {n}', 10, '2024-05-09T10:00:00Z', '2024-05-09T10:05:00Z'), eg('home', 404, 'nf', 2)] },
    { run: r2, groups: [eg('login', 500, 'boom {n}', 5, '2024-05-08T10:00:00Z', '2024-05-08T10:09:00Z'), eg('home', 0, 'i/o timeout', 1)] },
  ]);
  assert.equal(merged.length, 3);
  const boom = merged[0];
  assert.equal(boom.status, 500);
  assert.equal(boom.message, 'boom {n}');
  assert.equal(boom.count, 15);
  assert.equal(boom.first, '2024-05-08T10:00:00Z'); // min
  assert.equal(boom.last, '2024-05-09T10:05:00Z'); // max
  assert.deepEqual(merged.map((g) => g.count), [15, 2, 1]);
  // Different status with the same message stays separate.
  assert.equal(merged.filter((g) => g.message === 'nf').length, 1);
});

test('mergeErrorGroups: the step with the most errors wins; sample is kept; inputs are not mutated', () => {
  const g1 = eg('a', 500, 'x', 3, undefined, undefined, { sample: 'raw x 1' });
  const g2 = eg('b', 500, 'x', 10);
  const g3 = eg('a', 500, 'x', 4);
  const merged = mergeErrorGroups([
    { run: run({ id: 'r1' }), groups: [g1] },
    { run: run({ id: 'r2' }), groups: [g2] },
    { run: run({ id: 'r3' }), groups: [g3] },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].count, 17);
  assert.equal(merged[0].step, 'b'); // b: 10, a: 3 + 4 = 7
  assert.equal(merged[0].sample, 'raw x 1');
  assert.equal(g1.count, 3);
  assert.equal(g1.step, 'a');
});

test('mergeErrorGroups: empty input, empty groups and zero counts', () => {
  assert.deepEqual(mergeErrorGroups([]), []);
  assert.deepEqual(mergeErrorGroups([{ run: run(), groups: [] }]), []);
  assert.deepEqual(mergeErrorGroups([{ run: run(), groups: [eg('a', 500, 'x', 0)] }]), []);
});

test('mergeErrorGroups: feeds errorBreakdown with 3xx and 5xx slices summed over runs', () => {
  const merged = mergeErrorGroups([
    { run: run({ id: 'r1' }), groups: [eg('a', 500, 'x', 10), eg('a', 302, 'redirect', 4)] },
    { run: run({ id: 'r2' }), groups: [eg('b', 500, 'x', 20)] },
  ]);
  const { slices, total } = errorBreakdown(merged);
  assert.equal(total, 34);
  assert.deepEqual(slices.map((s) => [s.label, s.count, s.category]), [
    ['HTTP 500', 30, 'http5xx'],
    ['HTTP 302', 4, 'http3xx'],
  ]);
});

test('runsForSlice: runs that contributed to the slice, most errors first', () => {
  const r1 = run({ id: 'r1', test_name: 'A', started_at: '2024-05-08T10:00:00Z' });
  const r2 = run({ id: 'r2', test_name: 'B', started_at: '2024-05-09T10:00:00Z' });
  const r3 = run({ id: 'r3', test_name: 'C', started_at: '2024-05-07T10:00:00Z' });
  const r4 = run({ id: 'r4', test_name: 'D', started_at: '2024-05-06T10:00:00Z' });
  const list = [
    { run: r1, groups: [eg('s', 500, 'x', 10), eg('s2', 500, 'y', 5), eg('s', 404, 'nf', 100)] },
    { run: r2, groups: [eg('s', 500, 'x', 20)] },
    { run: r3, groups: [eg('s', 404, 'nf', 7)] },
    { run: r4, groups: [eg('s', 500, 'x', 15)] },
  ];
  const { slices } = errorBreakdown(mergeErrorGroups(list));
  const s500 = slices.find((s) => s.key === 'http:500');
  assert.deepEqual(runsForSlice(list, s500), [
    { runId: 'r2', testName: 'B', startedAt: '2024-05-09T10:00:00Z', count: 20 },
    // r1 (10 + 5) and r4 (15) tie: newest first.
    { runId: 'r1', testName: 'A', startedAt: '2024-05-08T10:00:00Z', count: 15 },
    { runId: 'r4', testName: 'D', startedAt: '2024-05-06T10:00:00Z', count: 15 },
  ]);
  const s404 = slices.find((s) => s.key === 'http:404');
  assert.deepEqual(runsForSlice(list, s404).map((r) => [r.runId, r.count]), [['r1', 100], ['r3', 7]]);
  assert.deepEqual(runsForSlice([], s404), []);
});

test('runsForSlice: a timeout slice covers all of its messages', () => {
  const list = [
    { run: run({ id: 'r1' }), groups: [eg('s', 0, 'i/o timeout', 2), eg('s', 0, 'context deadline exceeded', 3), eg('s', 0, 'refused', 9)] },
    { run: run({ id: 'r2' }), groups: [eg('s', 0, 'context deadline exceeded', 1)] },
  ];
  const { slices } = errorBreakdown(mergeErrorGroups(list));
  const timeout = slices.find((s) => s.key === 'timeout');
  assert.deepEqual(runsForSlice(list, timeout).map((r) => [r.runId, r.count]), [['r1', 5], ['r2', 1]]);
});

// ---------- workers ----------

test('workerRows: state mapping, ordering, heartbeat age, null telemetry', () => {
  const rows = workerRows(
    [
      worker({ id: 'b', state: 'busy', run_id: 'r9', cpu: 0.5, last_seen: iso(NOW - 12_900) }),
      worker({ id: 'z', state: 'lost', last_seen: iso(NOW - 120_000) }),
      worker({ id: 'a', state: 'idle' }),
      worker({ id: 'c', state: 'lost', cpu: 7 }),
    ],
    NOW,
  );
  assert.deepEqual(rows.map((r) => r.id), ['c', 'z', 'a', 'b']);
  assert.deepEqual(rows.map((r) => r.state), ['disconnected', 'disconnected', 'active', 'busy']);
  const b = rows.find((r) => r.id === 'b');
  assert.equal(b.cpu, 0.5);
  assert.equal(b.runId, 'r9');
  assert.equal(b.heartbeatAgeSec, 12);
  assert.ok(!('memoryBytes' in b));
  assert.equal(b.users, null);
  assert.equal(b.rps, null);
  assert.equal(b.addr, '10.0.0.1:9000');
  assert.equal(b.lastSeen, iso(NOW - 12_900));
  assert.equal(rows.find((r) => r.id === 'z').heartbeatAgeSec, 120);
  assert.equal(rows.find((r) => r.id === 'c').cpu, 1); // clamped
  assert.ok(!('runId' in rows.find((r) => r.id === 'a')));
});

test('workerRows: no workers; in-process generator is a normal row', () => {
  assert.deepEqual(workerRows([], NOW), []);
  const [r] = workerRows([worker({ id: 'local', addr: 'in-process', state: 'busy', last_seen: iso(NOW + 5000) })], NOW);
  assert.equal(r.state, 'busy');
  assert.equal(r.heartbeatAgeSec, 0);
});

// ---------- alerts ----------

test('deriveAlerts: nothing to report', () => {
  assert.deepEqual(deriveAlerts(raw(), [], NOW), []);
});

test('deriveAlerts: failed SLO of the live focus run is critical with a stable id', () => {
  const a = activeRun({ id: 'live1' });
  const slo = sloRows([thr('latency.p95', 'lt', 300, 450, false), thr('error_rate', 'lt', 0.05, 0.001, true)]);
  const focus = focusOf({ run: a, report: null, points: [] });
  const r = raw({ runs: [a], active: [live(a, [])], focus });
  const alerts = deriveAlerts(r, slo, NOW);
  const crit = alerts.filter((x) => x.severity === 'critical');
  assert.equal(crit.length, 1);
  assert.equal(crit[0].id, 'slo:live1:latency.p95:lt');
  assert.equal(crit[0].to, '/runs/live1');
  assert.match(crit[0].title, /P95/);
  assert.equal(crit[0].at, iso(NOW));
  // Same ids on the next refresh.
  const again = deriveAlerts(r, slo, NOW + 5000);
  assert.deepEqual(again.map((x) => x.id).sort(), alerts.map((x) => x.id).sort());
  // Not for a finished focus run.
  const done = deriveAlerts(raw({ focus: { ...focus, live: false } }), slo, NOW);
  assert.equal(done.filter((x) => x.id.startsWith('slo:')).length, 0);
});

test('deriveAlerts: failed and errored runs in the period are critical, passed are info', () => {
  const runs = [
    run({ id: 'f', status: 'failed', finished_at: '2024-05-09T10:00:00Z', started_at: '2024-05-09T09:59:00Z', thresholds: [thr('latency.p95', 'lt', 300, 900, false)] }),
    run({ id: 'e', status: 'error', error: 'connection refused', finished_at: '2024-05-08T10:00:00Z', started_at: '2024-05-08T09:59:00Z' }),
    run({ id: 'p', status: 'passed', finished_at: '2024-05-07T10:00:00Z', started_at: '2024-05-07T09:59:00Z' }),
    run({ id: 's', status: 'stopped', finished_at: '2024-05-06T10:00:00Z', started_at: '2024-05-06T09:59:00Z' }),
    run({ id: 'old', status: 'failed', finished_at: '2024-04-01T10:00:00Z', started_at: '2024-04-01T09:59:00Z' }),
  ];
  const alerts = deriveAlerts(raw({ runs }), [], NOW);
  assert.deepEqual(alerts.map((a) => a.id), ['run:f:failed', 'run:e:error', 'run:p:passed']);
  assert.deepEqual(alerts.map((a) => a.severity), ['critical', 'critical', 'info']);
  assert.match(alerts[0].description, /P95/);
  assert.equal(alerts[1].description, 'connection refused');
  assert.equal(alerts[0].to, '/runs/f');
  assert.equal(alerts[0].at, '2024-05-09T10:00:00Z');
});

test('deriveAlerts: active run is an info event', () => {
  const a = activeRun({ id: 'act', label: 'v3' });
  const alerts = deriveAlerts(raw({ runs: [a], active: [live(a, [])] }), [], NOW);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].id, 'run:act:running');
  assert.equal(alerts[0].severity, 'info');
  assert.equal(alerts[0].at, a.started_at);
});

test('deriveAlerts: disconnected worker is a warning; healthy and in-process workers are not', () => {
  const alerts = deriveAlerts(
    raw({
      workers: [
        worker({ id: 'w-lost', state: 'lost', last_seen: iso(NOW - 120_000) }),
        worker({ id: 'w-ok' }),
        worker({ id: 'local', addr: 'in-process', state: 'busy' }),
      ],
    }),
    [],
    NOW,
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].id, 'worker:w-lost');
  assert.equal(alerts[0].severity, 'warning');
  assert.equal(alerts[0].to, '/settings?tab=workers');
  assert.equal(alerts[0].at, iso(NOW - 120_000));
});

test('deriveAlerts: live error rate above 80% of the threshold warns; above 1% without a threshold', () => {
  const a = activeRun({ id: 'live1' });
  const withRate = (rate) =>
    focusOf({
      run: a,
      report: { run: a, window: { kind: 'full', from: 0, to: 1 }, summary: sum({ error_rate: rate }), thresholds: null },
    });
  const slo = sloRows([thr('error_rate', 'lt', 0.05, 0.0, true)]);
  const warnIds = (rate, rows) => deriveAlerts(raw({ focus: withRate(rate) }), rows, NOW).filter((x) => x.severity === 'warning').map((x) => x.id);
  assert.deepEqual(warnIds(0.03, slo), []); // 60% of the limit
  assert.deepEqual(warnIds(0.042, slo), ['errors:live1']); // 84%
  assert.deepEqual(warnIds(0.005, []), []);
  assert.deepEqual(warnIds(0.02, []), ['errors:live1']);
  // When the error-rate SLO already failed, only the critical alert is raised.
  const failed = sloRows([thr('error_rate', 'lt', 0.05, 0.09, false)]);
  const alerts = deriveAlerts(raw({ focus: withRate(0.09) }), failed, NOW);
  assert.deepEqual(alerts.map((x) => x.severity), ['critical']);
});

test('deriveAlerts: newest first and limited', () => {
  const runs = [];
  for (let i = 1; i <= 6; i++) {
    runs.push(run({ id: `p${i}`, started_at: `2024-05-0${i}T09:00:00Z`, finished_at: `2024-05-0${i}T10:00:00Z` }));
  }
  const all = deriveAlerts(raw({ runs, days: 30 }), [], NOW);
  assert.deepEqual(all.map((a) => a.id), ['p6', 'p5', 'p4', 'p3', 'p2', 'p1'].map((id) => `run:${id}:passed`));
  assert.equal(deriveAlerts(raw({ runs, days: 30 }), [], NOW, 2).length, 2);
  assert.equal(deriveAlerts(raw({ runs, days: 30 }), [], NOW, 0).length, 0);
});

test('deriveAlerts: info events cannot push a critical failure out of the list (regression)', () => {
  const runs = [run({ id: 'bad', status: 'failed', started_at: '2024-05-04T09:00:00Z', finished_at: '2024-05-04T09:30:00Z' })];
  for (let i = 0; i < 25; i++) {
    const hour = String(i % 10).padStart(2, '0');
    runs.push(run({ id: `ok${i}`, started_at: `2024-05-09T${hour}:00:00Z`, finished_at: `2024-05-09T${hour}:30:00Z` }));
  }
  const alerts = deriveAlerts(raw({ runs }), [], NOW);
  assert.equal(alerts.length, 20);
  assert.equal(alerts[0].id, 'run:bad:failed');
  assert.equal(alerts[0].severity, 'critical');
  assert.ok(alerts.slice(1).every((a) => a.severity === 'info'));
});

test('deriveAlerts: severity first, then newest first, cut after ordering', () => {
  const runs = [
    run({ id: 'p-new', started_at: '2024-05-09T11:00:00Z', finished_at: '2024-05-09T11:30:00Z' }),
    run({ id: 'f-old', status: 'failed', started_at: '2024-05-04T11:00:00Z', finished_at: '2024-05-04T11:30:00Z' }),
    run({ id: 'f-new', status: 'failed', started_at: '2024-05-08T11:00:00Z', finished_at: '2024-05-08T11:30:00Z' }),
    run({ id: 's-hi', status: 'stopped', started_at: '2024-05-06T11:00:00Z', finished_at: '2024-05-06T11:30:00Z', summary: sum({ requests: 100, errors: 50, error_rate: 0.5 }) }),
  ];
  const w = worker({ id: 'w-lost', state: 'lost', last_seen: iso(NOW - 60_000) });
  const alerts = deriveAlerts(raw({ runs, workers: [w] }), [], NOW);
  assert.deepEqual(alerts.map((a) => [a.severity, a.id]), [
    ['critical', 'run:f-new:failed'],
    ['critical', 'run:f-old:failed'],
    ['warning', 'worker:w-lost'], // newer than the high-error-rate run
    ['warning', 'runerrors:s-hi:stopped'],
    ['info', 'run:p-new:passed'],
  ]);
  assert.deepEqual(deriveAlerts(raw({ runs, workers: [w] }), [], NOW, 3).map((a) => a.id), ['run:f-new:failed', 'run:f-old:failed', 'worker:w-lost']);
});

test('deriveAlerts: a stopped run with 415/415 errors is a warning', () => {
  const stopped = run({
    id: 'st',
    status: 'stopped',
    test_name: 'Checkout',
    started_at: '2024-05-09T10:00:00Z',
    finished_at: '2024-05-09T10:02:00Z',
    summary: sum({ requests: 415, errors: 415, error_rate: 1 }),
  });
  const alerts = deriveAlerts(raw({ runs: [stopped] }), [], NOW);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].severity, 'warning');
  assert.equal(alerts[0].id, 'runerrors:st:stopped');
  assert.equal(alerts[0].title, 'High error rate: Checkout 100% (415 errors)');
  assert.equal(alerts[0].to, '/runs/st');
  assert.equal(alerts[0].at, '2024-05-09T10:02:00Z');
  assert.match(alerts[0].description, /415 of 415/);
});

test('deriveAlerts: high error rate threshold is 5%; passed runs also give their info event', () => {
  const mk = (id, status, errors, extra = {}) =>
    run({
      id,
      status,
      started_at: '2024-05-09T10:00:00Z',
      finished_at: '2024-05-09T10:02:00Z',
      summary: sum({ requests: 1000, errors, error_rate: errors / 1000 }),
      ...extra,
    });
  const ids = (r) => deriveAlerts(raw({ runs: [r] }), [], NOW).map((a) => a.id);
  assert.deepEqual(ids(mk('a', 'passed', 49)), ['run:a:passed']);
  assert.deepEqual(ids(mk('b', 'passed', 50)), ['runerrors:b:passed', 'run:b:passed']);
  assert.deepEqual(ids(mk('c', 'stopped', 49)), []);
  assert.deepEqual(ids(mk('d', 'stopped', 50)), ['runerrors:d:stopped']);
  // 6.5% shows one decimal.
  assert.equal(deriveAlerts(raw({ runs: [mk('e', 'passed', 65)] }), [], NOW)[0].title, 'High error rate: Checkout 6.50% (65 errors)');
  // Failed runs are already critical: no second alert.
  assert.deepEqual(ids(mk('f', 'failed', 900)), ['run:f:failed']);
  // No summary, or a summary without requests: nothing to judge.
  assert.deepEqual(ids(run({ id: 'g', status: 'stopped', started_at: '2024-05-09T10:00:00Z' })), []);
  assert.deepEqual(ids(mk('h', 'stopped', 0, { summary: sum({ requests: 0, errors: 0, error_rate: 0 }) })), []);
});

test('deriveAlerts: runs started outside the period give no alert', () => {
  const old = (id, status, extra = {}) =>
    run({ id, status, started_at: '2024-04-20T10:00:00Z', finished_at: '2024-04-20T10:30:00Z', summary: sum({ requests: 100, errors: 100, error_rate: 1 }), ...extra });
  const runs = [old('f', 'failed'), old('e', 'error'), old('p', 'passed'), old('s', 'stopped')];
  assert.deepEqual(deriveAlerts(raw({ runs, days: 7 }), [], NOW), []);
  assert.deepEqual(deriveAlerts(raw({ runs, days: 30 }), [], NOW).map((a) => a.id).sort(), [
    'run:e:error',
    'run:f:failed',
    'run:p:passed',
    'runerrors:p:passed',
    'runerrors:s:stopped',
  ]);
});

test('deriveAlerts: stable ids across refreshes for the new rules', () => {
  const runs = [
    run({ id: 'st', status: 'stopped', started_at: '2024-05-09T10:00:00Z', finished_at: '2024-05-09T10:02:00Z', summary: sum({ requests: 10, errors: 10, error_rate: 1 }) }),
  ];
  const a = deriveAlerts(raw({ runs }), [], NOW).map((x) => x.id);
  const b = deriveAlerts(raw({ runs }), [], NOW + 60_000).map((x) => x.id);
  assert.deepEqual(a, b);
});

// ---------- formatting ----------

test('fmtChange', () => {
  assert.equal(fmtChange(null), '—');
  assert.equal(fmtChange(Number.NaN), '—');
  assert.equal(fmtChange(0.32), '+32%');
  assert.equal(fmtChange(0.041), '+4.1%');
  assert.equal(fmtChange(-0.003), '-0.3%');
  assert.equal(fmtChange(0), '0%');
  assert.equal(fmtChange(0.0001), '0%');
  assert.equal(fmtChange(-0.0001), '0%');
  assert.equal(fmtChange(-0.32), '-32%');
  assert.equal(fmtChange(0.0996), '+10%');
  assert.equal(fmtChange(0.05), '+5.0%');
  assert.equal(fmtChange(1.5), '+150%');
});

test('fmtHms', () => {
  assert.equal(fmtHms(0), '00:00:00');
  assert.equal(fmtHms(2778), '00:46:18');
  assert.equal(fmtHms(3661.9), '01:01:01');
  assert.equal(fmtHms(100 * 3600), '100:00:00');
  assert.equal(fmtHms(-5), '00:00:00');
  assert.equal(fmtHms(Number.NaN), '00:00:00');
});

// ---------- regression status ----------

const cmp = (o = {}) => ({ reference_run_id: 'ref', candidate_run_id: 'cand', tolerance: 0.1, metrics: [], regression: false, ...o });
const health = (id, baseline, started = NOW) => ({
  test_id: id,
  test_name: `test-${id}`,
  latest_run: run({ id: `run-${id}`, started_at: iso(started) }),
  baseline,
  pass_rate: 1,
  run_count: 3,
});

test('regressionSummary: counts verdicts and lists regressed tests newest first', () => {
  const worse = { metric: 'p95_ms', reference: 100, candidate: 150, delta: 0.5, verdict: 'worse' };
  const better = { metric: 'rps', reference: 100, candidate: 130, delta: 0.3, verdict: 'better' };
  const r = regressionSummary([
    health('a', cmp({ regression: true, metrics: [worse] }), NOW - 3_600_000),
    health('b', cmp({ metrics: [better] })),
    health('c', cmp()),
    health('d', undefined),
    health('e', cmp({ regression: true, metrics: [worse] }), NOW),
  ]);
  assert.equal(r.tests, 5);
  assert.equal(r.improved, 1);
  assert.equal(r.unchanged, 1);
  assert.equal(r.noComparison, 1);
  assert.deepEqual(r.regressed.map((x) => x.testName), ['test-e', 'test-a']);
  assert.match(r.regressed[0].reason, /P95/i);
});

test('regressionSummary: no data', () => {
  for (const v of [null, undefined, []]) {
    assert.deepEqual(regressionSummary(v), { regressed: [], badBaseline: [], improved: 0, unchanged: 0, noComparison: 0, tests: 0 });
  }
});

// ---------- scheduled runs ----------

const sch = (o = {}) => ({
  id: 's1',
  test_name: 'checkout',
  enabled: true,
  created_at: iso(NOW),
  updated_at: iso(NOW),
  ...o,
});

test('scheduleSummary: upcoming by next run, disabled and unscheduled ones left out, limit applied', () => {
  const r = scheduleSummary(
    [
      sch({ id: 'late', next_run_at: iso(NOW + 7_200_000) }),
      sch({ id: 'soon', next_run_at: iso(NOW + 60_000) }),
      sch({ id: 'off', enabled: false, next_run_at: iso(NOW + 1000) }),
      sch({ id: 'done' }),
    ],
    1,
  );
  assert.deepEqual(r.upcoming.map((x) => x.id), ['soon']);
  assert.equal(r.enabled, 3);
  assert.equal(r.total, 4);
});

test('scheduleSummary: missed and failed schedules need attention, newest first; suite name is used', () => {
  const r = scheduleSummary([
    sch({ id: 'a', last_status: 'missed', last_run_at: iso(NOW - 7_200_000) }),
    sch({ id: 'b', test_name: '', suite_name: 'nightly', last_status: 'error', last_run_at: iso(NOW - 3_600_000), last_message: 'boom' }),
    sch({ id: 'c', last_status: 'started', last_run_at: iso(NOW) }),
    sch({ id: 'd', enabled: false, last_status: 'error', last_run_at: iso(NOW) }),
  ]);
  assert.deepEqual(r.attention.map((x) => x.id), ['b', 'a']);
  assert.equal(r.attention[0].name, 'nightly');
  assert.equal(r.attention[0].isSuite, true);
  assert.equal(r.attention[0].lastMessage, 'boom');
});

test('scheduleSummary: no list', () => {
  assert.deepEqual(scheduleSummary(null), { attention: [], upcoming: [], enabled: 0, total: 0 });
});

// ---------- failed runs ----------

test('failedRuns: failed and errored runs of the period, newest first, with a reason', () => {
  const r = failedRuns(
    [
      run({ id: 'ok', status: 'passed', started_at: iso(NOW - 1000) }),
      run({
        id: 'f1',
        status: 'failed',
        started_at: iso(NOW - 2000),
        thresholds: [{ metric: 'latency.p95', op: 'lt', value: 500, actual: 900, passed: false }],
      }),
      run({ id: 'e1', status: 'error', started_at: iso(NOW - 1500), error: 'dial tcp: connection refused\nstack' }),
      run({ id: 'old', status: 'failed', started_at: iso(NOW - 40 * 86_400_000) }),
      run({ id: 'live', status: 'running', started_at: iso(NOW - 500) }),
    ],
    30,
    NOW,
  );
  assert.deepEqual(r.rows.map((x) => x.runId), ['e1', 'f1']);
  assert.equal(r.failed, 2);
  assert.equal(r.finished, 3);
  assert.equal(r.rows[0].reason, 'dial tcp: connection refused');
  assert.notEqual(r.rows[1].reason, '');
});

test('failedRuns: limit and empty input', () => {
  const many = Array.from({ length: 9 }, (_, i) => run({ id: `r${i}`, status: 'failed', started_at: iso(NOW - i * 1000) }));
  const r = failedRuns(many, 7, NOW, 3);
  assert.equal(r.rows.length, 3);
  assert.equal(r.failed, 9);
  assert.deepEqual(failedRuns([], 7, NOW), { rows: [], failed: 0, finished: 0 });
});

// ---------- focus run ----------

test('pickFocusRun: active run first, else the newest finished run of the period when asked', () => {
  const active = activeRun({ id: 'live' });
  const fin = run({ id: 'fin', status: 'passed', started_at: iso(NOW - 1000) });
  const old = run({ id: 'old', status: 'passed', started_at: iso(NOW - 40 * 86_400_000) });
  assert.equal(pickFocusRun([fin, active], 30, NOW, false)?.id, 'live');
  assert.equal(pickFocusRun([fin, active], 30, NOW, true)?.id, 'live');
  assert.equal(pickFocusRun([fin], 30, NOW, false), undefined);
  assert.equal(pickFocusRun([fin, old], 30, NOW, true)?.id, 'fin');
  assert.equal(pickFocusRun([old], 30, NOW, true), undefined);
  assert.equal(pickFocusRun([], 30, NOW, true), undefined);
});

// ---------- environment label ----------

test('envLabel: the environment a host spells out, else null', () => {
  assert.equal(envLabel('https://www.stage.example.com'), 'STAGE');
  assert.equal(envLabel('https://api-staging.example.com/v1'), 'STAGE');
  assert.equal(envLabel('https://dev.example.com'), 'DEV');
  assert.equal(envLabel('https://shop-uat.example.com'), 'UAT');
  assert.equal(envLabel('https://qa.example.com'), 'QA');
  assert.equal(envLabel('https://preprod.example.com'), 'PREPROD');
  assert.equal(envLabel('https://prod.example.com'), 'PROD');
  assert.equal(envLabel('http://localhost:8080'), 'LOCAL');
  assert.equal(envLabel('http://127.0.0.1:9000'), 'LOCAL');
  assert.equal(envLabel('www.stage.example.com'), 'STAGE'); // no scheme
  assert.equal(envLabel('https://www.example.com'), null);
  assert.equal(envLabel('https://developer.example.com'), null); // whole labels only
  for (const v of ['', '   ', undefined, null, 'not a url ::']) assert.equal(envLabel(v), null);
});

test('regressionSummary: a baseline that did not pass is flagged, not counted as a regression', () => {
  const worse = { metric: 'p95_ms', reference: 100, candidate: 150, delta: 0.5, verdict: 'worse' };
  const bad = cmp({ reference_run_id: 'bad-ref', regression: true, metrics: [worse] });
  const good = cmp({ reference_run_id: 'good-ref', regression: true, metrics: [worse] });
  const runs = [
    run({ id: 'bad-ref', status: 'failed' }),
    run({ id: 'good-ref', status: 'passed' }),
  ];
  const r = regressionSummary([health('a', bad), health('b', good), health('c', cmp({ reference_run_id: 'unknown-ref' }))], runs);
  assert.deepEqual(r.badBaseline.map((x) => x.testName), ['test-a']);
  assert.equal(r.badBaseline[0].runId, 'bad-ref');
  assert.match(r.badBaseline[0].reason, /failed/);
  assert.deepEqual(r.regressed.map((x) => x.testName), ['test-b']); // a real regression stays
  assert.equal(r.unchanged, 1); // a reference we cannot look up is trusted
  assert.equal(r.noComparison, 0); // a bad baseline is counted on its own, not as "no baseline"
  assert.equal(r.regressed.length + r.badBaseline.length + r.improved + r.unchanged + r.noComparison, r.tests);
  // Without the runs the status is unknown: the old behaviour.
  assert.deepEqual(regressionSummary([health('a', bad)]).regressed.map((x) => x.testName), ['test-a']);
  // A stopped or errored baseline is just as unusable.
  for (const status of ['stopped', 'error']) {
    const one = regressionSummary([health('a', bad)], [run({ id: 'bad-ref', status })]);
    assert.equal(one.badBaseline.length, 1, status);
  }
});
