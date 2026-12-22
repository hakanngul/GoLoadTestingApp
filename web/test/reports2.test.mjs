// Tests for the Reports 2 calculations (KPIs, series, errors, endpoints,
// SLOs, reference run, anomalies, recommendations, resources).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ERROR_GROUP_OTHER } from '../src/api/types.ts';
import {
  baselineDiff,
  classifyError,
  computeKpis,
  detectAnomalies,
  endpointName,
  endpointRows,
  errorBreakdown,
  loadGeneratorResources,
  mostErrorEndpoints,
  pickReference,
  referenceCaution,
  recommendations,
  runDurationSec,
  slowestEndpoints,
  sloRows,
  toSeries,
} from '../src/lib/reports2.ts';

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
  test_name: 'T',
  status: 'passed',
  yaml: '',
  workers: 1,
  started_at: '2024-05-01T12:00:00Z',
  finished_at: '2024-05-01T12:01:00Z',
  thresholds: null,
  peak_cpu: 0.4,
  warnings: null,
  label: '',
  notes: '',
  ...o,
});

const T0 = Date.parse('2024-05-01T12:00:00Z');
const pt = (elapsed, o = {}) => ({
  t: new Date(T0 + elapsed * 1000).toISOString(),
  elapsed,
  target: 10,
  active: 10,
  requests: 100,
  errors: 0,
  dropped: 0,
  rps: 100,
  error_rate: 0,
  mean_ms: 50,
  p50_ms: 40,
  p90_ms: 80,
  p95_ms: 100,
  p99_ms: 200,
  max_ms: 300,
  cpu: 0.3,
  workers: 1,
  ...o,
});

const grp = (status, message, count, step = 's') => ({ step, status, message, count, first: '', last: '' });

const localClock = (iso) => {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

// ---------- KPIs ----------

test('computeKpis: duration from timestamps, peaks from points (peak RPS: mean of the seconds when fewer than 5)', () => {
  const k = computeKpis(run(), sum(), [pt(1, { rps: 90, active: 8 }), pt(2, { rps: 130, active: 12 })]);
  assert.equal(k.durationSec, 60);
  assert.equal(k.totalRequests, 1000);
  assert.equal(k.successes, 980);
  assert.equal(k.errors, 20);
  assert.equal(k.errorRate, 0.02);
  assert.equal(k.successRate, 0.98);
  assert.equal(k.avgRps, 100);
  assert.equal(k.peakRps, 110); // (90 + 130) / 2
  assert.equal(k.peakVus, 12);
  assert.equal(k.p90Ms, 80);
  assert.equal(k.maxMs, 500);
});

test('computeKpis: one burst second does not set the peak RPS', () => {
  const rates = [10, 10, 10, 100, 10, 10, 10, 10];
  const k = computeKpis(run(), sum(), rates.map((rps, i) => pt(i + 1, { rps, active: 5 })));
  assert.equal(k.peakRps, 28); // best 5 s average, not the 100 of the burst
});

test('computeKpis: unfinished run uses last elapsed; no points / no requests', () => {
  const r = run({ finished_at: undefined });
  assert.equal(computeKpis(r, sum(), [pt(5), pt(42), pt(7)]).durationSec, 42);
  assert.equal(runDurationSec(r, []), 0);
  const k = computeKpis(r, sum({ requests: 0, errors: 0, error_rate: 0, rps: 0 }), []);
  assert.equal(k.durationSec, 0);
  assert.equal(k.successRate, 0);
  assert.equal(k.errorRate, 0);
  assert.equal(k.successes, 0);
  assert.equal(k.peakRps, 0);
  assert.equal(k.peakVus, 0);
});

// ---------- series ----------

test('toSeries: ordered, null latencies without requests, null p90 for old points', () => {
  const old = pt(2);
  delete old.p90_ms;
  const rows = toSeries([pt(3, { requests: 0 }), old, pt(1, { errors: 2, error_rate: 0.02, cpu: 0.5 })]);
  assert.deepEqual(rows.map((r) => r.t), [1, 2, 3]);
  assert.equal(rows[0].p90, 80);
  assert.equal(rows[0].errors, 2);
  assert.equal(rows[0].errorRate, 0.02);
  assert.equal(rows[0].cpu, 0.5);
  assert.equal(rows[0].vus, 10);
  assert.equal(rows[0].time, pt(1).t);
  assert.equal(rows[1].p90, null);
  assert.equal(rows[1].p95, 100);
  assert.deepEqual([rows[2].p50, rows[2].p90, rows[2].p95, rows[2].p99], [null, null, null, null]);
  assert.deepEqual(toSeries([]), []);
});

// ---------- errors ----------

test('classifyError covers statuses and transport messages', () => {
  assert.equal(classifyError({ status: 503, message: 'x' }), 'http5xx');
  assert.equal(classifyError({ status: 404, message: 'x' }), 'http4xx');
  assert.equal(classifyError({ status: 302, message: 'x' }), 'http3xx');
  assert.equal(classifyError({ status: 300, message: 'x' }), 'http3xx');
  assert.equal(classifyError({ status: 399, message: 'x' }), 'http3xx');
  assert.equal(classifyError({ status: 200, message: 'x' }), 'other');
  assert.equal(classifyError({ status: 600, message: 'x' }), 'other');
  assert.equal(classifyError({ status: 0, message: 'context deadline exceeded' }), 'timeout');
  assert.equal(classifyError({ status: 0, message: 'read tcp {v}: i/o timeout' }), 'timeout');
  assert.equal(classifyError({ status: 0, message: 'request timed out' }), 'timeout');
  assert.equal(classifyError({ status: 0, message: 'dial tcp {v}: connect: connection refused' }), 'connection');
  assert.equal(classifyError({ status: 0, message: 'read: connection reset by peer' }), 'connection');
  assert.equal(classifyError({ status: 0, message: 'unexpected EOF' }), 'connection');
  assert.equal(classifyError({ status: 0, message: 'lookup api.example: no such host' }), 'connection');
  assert.equal(classifyError({ status: 0, message: 'tls: handshake failure' }), 'connection');
  assert.equal(classifyError({ status: 0, message: 'assertion failed: body_contains' }), 'other');
  assert.equal(classifyError({ status: 0, message: ERROR_GROUP_OTHER }), 'other');
  assert.equal(classifyError({ status: 500, message: ERROR_GROUP_OTHER }), 'http5xx');
});

test('errorBreakdown groups by status/category, largest first, shares sum to 1', () => {
  const { slices, total } = errorBreakdown([
    grp(500, 'a', 10, 'x'),
    grp(500, 'b', 30, 'y'),
    grp(0, 'i/o timeout', 20),
    grp(0, 'connection refused', 5),
    grp(0, ERROR_GROUP_OTHER, 3),
  ]);
  assert.equal(total, 68);
  assert.deepEqual(slices.map((s) => s.label), ['HTTP 500', 'Timeout', 'Connection error', 'Other']);
  assert.equal(slices[0].count, 40);
  assert.equal(slices[0].status, 500);
  assert.equal(slices[0].category, 'http5xx');
  assert.deepEqual(slices[0].groups.map((g) => g.message), ['b', 'a']);
  assert.equal(slices[1].status, 0);
  const share = slices.reduce((n, s) => n + s.share, 0);
  assert.ok(Math.abs(share - 1) < 1e-9);
});

test('errorBreakdown: 3xx statuses form their own slices labelled "HTTP <status>"', () => {
  const { slices, total } = errorBreakdown([grp(302, 'redirect', 7), grp(301, 'moved', 3), grp(404, 'nf', 1)]);
  assert.equal(total, 11);
  assert.deepEqual(slices.map((s) => [s.label, s.category, s.status]), [
    ['HTTP 302', 'http3xx', 302],
    ['HTTP 301', 'http3xx', 301],
    ['HTTP 404', 'http4xx', 404],
  ]);
});

test('errorBreakdown merges the smallest slices into Other (at most top)', () => {
  const groups = [
    grp(500, 'a', 50),
    grp(502, 'a', 40),
    grp(503, 'a', 30),
    grp(404, 'a', 20),
    grp(0, 'timeout', 10),
    grp(0, 'weird', 5),
    grp(401, 'a', 2),
  ];
  const { slices, total } = errorBreakdown(groups, 4);
  assert.equal(total, 157);
  assert.equal(slices.length, 4);
  assert.deepEqual(slices.map((s) => s.key), ['http:500', 'http:502', 'http:503', 'other']);
  const other = slices[3];
  assert.equal(other.count, 37);
  assert.equal(other.category, 'other');
  assert.equal(other.groups.length, 4);
  assert.deepEqual(other.groups.map((g) => g.count), [20, 10, 5, 2]);
  assert.ok(Math.abs(slices.reduce((n, s) => n + s.share, 0) - 1) < 1e-9);
  // exactly `top` slices: nothing merged
  assert.equal(errorBreakdown(groups.slice(0, 4), 4).slices.length, 4);
});

test('errorBreakdown with no errors', () => {
  assert.deepEqual(errorBreakdown([]), { slices: [], total: 0 });
  assert.deepEqual(errorBreakdown([grp(500, 'a', 0)]), { slices: [], total: 0 });
});

// ---------- endpoints ----------

const YAML = `
name: shop
target:
  base_url: https://api.example.com
auth:
  type: login
  login:
    method: post
    path: /auth/login
steps:
  - name: list
    path: /api/products
  - name: order
    method: post
    path: /api/orders
  - name: chat
    type: ws
    path: /ws
`;

const bySum = () =>
  sum({
    by_step: {
      list: sum({ requests: 600, errors: 0, error_rate: 0, p95_ms: 120, p99_ms: 300 }),
      order: sum({ requests: 300, errors: 15, error_rate: 0.05, p95_ms: 1920, p99_ms: 2500 }),
      chat: sum({ requests: 50, errors: 5, error_rate: 0.1, p95_ms: 120, p99_ms: 400 }),
      'auth:login': sum({ requests: 40, errors: 0, error_rate: 0, p95_ms: 90 }),
      ghost: sum({ requests: 10, errors: 0, error_rate: 0, p95_ms: 10 }),
    },
  });

test('endpointRows: method/path from YAML, WS, unknown steps, sorted by requests', () => {
  const rows = endpointRows(bySum(), YAML, 60);
  assert.deepEqual(rows.map((r) => r.step), ['list', 'order', 'chat', 'auth:login', 'ghost']);
  const [list, order, chat, login, ghost] = rows;
  assert.deepEqual([list.method, list.path], ['GET', '/api/products']);
  assert.deepEqual([order.method, order.path], ['POST', '/api/orders']);
  assert.deepEqual([chat.method, chat.path], ['WS', '/ws']);
  assert.deepEqual([login.method, login.path], ['POST', '/auth/login']);
  assert.deepEqual([ghost.method, ghost.path], ['', '']);
  assert.equal(list.rps, 10);
  assert.equal(order.errorRate, 0.05);
  assert.equal(order.successRate, 0.95);
  assert.equal(order.p95Ms, 1920);
  assert.equal(endpointName(order), 'POST /api/orders');
  assert.equal(endpointName(ghost), '"ghost"');
});

test('endpointRows: no by_step, bad YAML, zero duration', () => {
  assert.deepEqual(endpointRows(sum(), YAML, 60), []);
  const rows = endpointRows(bySum(), ': : not yaml [', 0);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.method === '' && r.path === '' && r.rps === 0));
  const zero = endpointRows(sum({ by_step: { a: sum({ requests: 0, errors: 0, error_rate: 0 }) } }), '', 10)[0];
  assert.equal(zero.successRate, 0);
  assert.equal(zero.errorRate, 0);
});

test('slowestEndpoints and mostErrorEndpoints', () => {
  const rows = endpointRows(bySum(), YAML, 60);
  assert.deepEqual(slowestEndpoints(rows, 3).map((r) => r.step), ['order', 'chat', 'list']); // chat/list tie on P95, P99 decides
  assert.equal(slowestEndpoints(rows).length, 5);
  assert.deepEqual(mostErrorEndpoints(rows).map((r) => r.step), ['order', 'chat']);
  assert.deepEqual(mostErrorEndpoints(rows, 1).map((r) => r.step), ['order']);
  assert.deepEqual(slowestEndpoints([]), []);
  assert.deepEqual(mostErrorEndpoints(rows.filter((r) => r.errors === 0)), []);
});

// ---------- SLO ----------

test('sloRows: labels, used, regression rows', () => {
  const rows = sloRows([
    { metric: 'latency.p95', op: 'lt', value: 2000, actual: 1500, passed: true },
    { metric: 'latency.p99', op: 'lte', value: 800, actual: 1000, passed: false },
    { metric: 'error_rate', op: 'lt', value: 0.01, actual: 0.002, passed: true },
    { metric: 'rps', op: 'gte', value: 100, actual: 200, passed: true },
    { metric: 'rps', op: 'gt', value: 100, actual: 0, passed: false },
    { metric: 'p95_ms vs baseline', op: 'lte', value: 2200, actual: 2000, passed: true, baseline: 2000 },
    { metric: 'latency.mean', op: 'lt', value: 1234, actual: 0, passed: true },
  ]);
  assert.deepEqual(rows.map((r) => r.label), [
    'P95 < 2 s',
    'P99 <= 800 ms',
    'Error rate < 1%',
    'RPS >= 100',
    'RPS > 100',
    'P95 vs baseline <= 2.2 s',
    'Mean < 1.23 s',
  ]);
  assert.equal(rows[0].used, 0.75);
  assert.equal(rows[1].used, 1); // capped
  assert.ok(Math.abs(rows[2].used - 0.2) < 1e-9);
  assert.equal(rows[3].used, 0.5);
  assert.equal(rows[4].used, 1);
  assert.equal(rows[6].used, 0);
  assert.deepEqual(rows.map((r) => r.regression), [false, false, false, false, false, true, false]);
  assert.equal(rows[1].passed, false);
  assert.equal(rows[0].target, 2000);
  assert.equal(rows[0].actual, 1500);
  assert.equal(rows[0].op, 'lt');
});

test('sloRows: none defined', () => {
  assert.deepEqual(sloRows(null), []);
  assert.deepEqual(sloRows(undefined), []);
  assert.deepEqual(sloRows([]), []);
});

// ---------- reference ----------

test('pickReference: baseline first, else newest earlier passed run of the same test', () => {
  const cur = run({ id: 'c', started_at: '2024-05-03T00:00:00Z' });
  const recent = [
    run({ id: 'a', started_at: '2024-05-01T00:00:00Z' }),
    run({ id: 'b', started_at: '2024-05-02T00:00:00Z' }),
    run({ id: 'f', started_at: '2024-05-02T12:00:00Z', status: 'failed' }),
    run({ id: 'o', started_at: '2024-05-02T13:00:00Z', test_id: 'other' }),
    run({ id: 'later', started_at: '2024-05-04T00:00:00Z' }),
    cur,
  ];
  assert.deepEqual(pickReference(cur, 'a', recent), { runId: 'a', source: 'baseline' });
  assert.deepEqual(pickReference(cur, 'c', recent), { runId: 'b', source: 'previous' });
  assert.deepEqual(pickReference(cur, undefined, recent), { runId: 'b', source: 'previous' });
  assert.deepEqual(pickReference(cur, '', recent), { runId: 'b', source: 'previous' });
  assert.equal(pickReference(cur, undefined, []), null);
  assert.equal(pickReference(cur, 'c', [cur]), null);
});

test('baselineDiff: relative and percentage-point changes', () => {
  const d = baselineDiff(sum({ rps: 90, p95_ms: 120, error_rate: 0.03 }), sum({ rps: 100, p95_ms: 100, error_rate: 0.01 }));
  assert.ok(Math.abs(d.rps - -0.1) < 1e-9);
  assert.ok(Math.abs(d.p95 - 0.2) < 1e-9);
  assert.ok(Math.abs(d.errorRatePP - 0.02) < 1e-9);
  assert.ok(Math.abs(d.successRatePP - -0.02) < 1e-9);
  const z = baselineDiff(sum(), sum({ rps: 0, p95_ms: 0, error_rate: 0.02 }));
  assert.equal(z.rps, null);
  assert.equal(z.p95, null);
  assert.equal(z.errorRatePP, 0);
  assert.equal(z.successRatePP, 0);
});

// ---------- anomalies ----------

test('detectAnomalies: latency spike >= 3 s, merged ranges, message', () => {
  const pts = [];
  for (let i = 0; i < 30; i++) pts.push(pt(i, { p99_ms: 1200 }));
  for (const i of [10, 11, 12, 13]) pts[i] = pt(i, { p99_ms: 3850 });
  pts[15] = pt(15, { p99_ms: 4000 }); // 15..17 after a one-second gap: merged
  pts[16] = pt(16, { p99_ms: 3000 });
  pts[17] = pt(17, { p99_ms: 3000 });
  pts[25] = pt(25, { p99_ms: 9000 }); // 2 seconds only: ignored
  pts[26] = pt(26, { p99_ms: 9000 });
  const a = detectAnomalies(pts);
  assert.equal(a.length, 1);
  assert.equal(a[0].kind, 'latency_spike');
  assert.equal(a[0].startSec, 10);
  assert.equal(a[0].endSec, 17);
  assert.equal(a[0].peak, 4000);
  assert.equal(a[0].normal, 1200);
  assert.equal(a[0].message, `P99 rose to 4.00 s (normal 1.20 s) at ${localClock(pts[10].t)} for 8 s`);
});

test('detectAnomalies: real run timestamps (elapsed with sub-second jitter) give whole seconds', () => {
  const pts = [];
  for (let i = 0; i < 30; i++) pts.push(pt(i + 0.000001916 * i, { p99_ms: 1200 }));
  for (const i of [15, 16, 17, 18]) pts[i] = pt(i + 0.000001916 * i, { p99_ms: 3850 });
  const a = detectAnomalies(pts);
  assert.equal(a.length, 1);
  assert.match(a[0].message, / for 4 s$/);
  assert.doesNotMatch(a[0].message, /\d\.\d{3,}/);
});

test('detectAnomalies: error burst, low-request seconds skipped, ordering', () => {
  const pts = [];
  for (let i = 0; i < 20; i++) pts.push(pt(i, { errors: 1 }));
  pts[3] = pt(3, { errors: 40 });
  pts[4] = pt(4, { errors: 42 });
  pts[8] = pt(8, { errors: 50 }); // one second: ignored
  pts[0] = pt(0, { requests: 3, p99_ms: 99999, errors: 3 }); // ramp-up: skipped
  pts[1] = pt(1, { requests: 2, p99_ms: 99999 });
  pts[2] = pt(2, { requests: 4, p99_ms: 99999 });
  const a = detectAnomalies(pts);
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].kind, a[0].startSec, a[0].endSec, a[0].peak, a[0].normal], ['error_burst', 3, 4, 42, 1]);
  assert.equal(a[0].message, `Errors rose to 42/s (normal 1/s) at ${localClock(pts[3].t)} for 2 s`);
});

test('detectAnomalies: nothing for empty, quiet or idle runs; below min errors', () => {
  assert.deepEqual(detectAnomalies([]), []);
  assert.deepEqual(detectAnomalies([pt(0, { requests: 0 }), pt(1, { requests: 4 })]), []);
  const flat = Array.from({ length: 20 }, (_, i) => pt(i));
  assert.deepEqual(detectAnomalies(flat), []);
  // 0 errors normally, 4/s for 3 s: below the 5 errors/s floor
  const small = flat.map((p, i) => (i >= 5 && i < 8 ? { ...p, errors: 4 } : p));
  assert.deepEqual(detectAnomalies(small), []);
});

// ---------- recommendations ----------

const kpis = (o = {}) => ({ ...computeKpis(run(), sum({ errors: 0, error_rate: 0 }), [pt(1)]), ...o });
const base = (o = {}) => ({
  kpis: kpis(),
  endpoints: [],
  errors: { slices: [], total: 0 },
  slo: [],
  anomalies: [],
  diff: null,
  loadGeneratorCpuPeak: 0.3,
  ...o,
});

test('recommendations: all good suggests +20% load', () => {
  const slo = sloRows([{ metric: 'latency.p95', op: 'lt', value: 2000, actual: 100, passed: true }]);
  const r = recommendations(base({ slo }));
  assert.equal(r.length, 1);
  assert.equal(r[0].tone, 'good');
  assert.match(r[0].text, /All 1 SLOs passed/);
  assert.match(r[0].text, /~20% \(about 120 RPS\)/);
  const none = recommendations(base());
  assert.equal(none[0].tone, 'good');
  assert.match(none[0].text, /No SLOs are defined/);
});

test('recommendations: no requests gives one hint', () => {
  const r = recommendations(base({ kpis: kpis({ totalRequests: 0 }) }));
  assert.equal(r.length, 1);
  assert.equal(r[0].tone, 'warn');
});

test('recommendations: problems ordered, specific, at most 5', () => {
  const endpoints = endpointRows(bySum(), YAML, 60);
  const errors = errorBreakdown([grp(503, 'busy', 15, 'order'), grp(0, 'i/o timeout', 5, 'chat')]);
  const slo = sloRows([
    { metric: 'latency.p95', op: 'lt', value: 1000, actual: 1920, passed: false },
    { metric: 'p95_ms vs baseline', op: 'lte', value: 1100, actual: 1920, passed: false, baseline: 1000 },
  ]);
  const anomalies = [{ kind: 'latency_spike', startSec: 1, endSec: 4, peak: 4000, normal: 1000, message: 'P99 rose to 4.00 s (normal 1.00 s) at 12:00:01 for 4 s' }];
  const r = recommendations(
    base({
      kpis: kpis({ errorRate: 0.02, errors: 20 }),
      endpoints,
      errors,
      slo,
      anomalies,
      diff: { rps: -0.2, p95: 0.9, errorRatePP: 0.01, successRatePP: -0.01 },
      loadGeneratorCpuPeak: 0.92,
    }),
  );
  assert.equal(r.length, 5);
  assert.equal(r[0].tone, 'bad');
  assert.match(r[0].text, /SLO P95 < 1 s \(actual 1\.92 s\) failed/);
  assert.match(r[1].text, /Regression vs the baseline: P95 vs baseline <= 1\.1 s/);
  assert.match(r[2].text, /^HTTP 503 makes up 75% of errors \(15, mostly on POST \/api\/orders\)/);
  assert.equal(r[2].tone, 'bad');
  assert.equal(r[3].text, 'POST /api/orders has the highest P95 (1.92 s vs a typical 105 ms); check its queries and connection pool.');
  assert.match(r[4].text, /^P99 rose to 4\.00 s/);
  assert.ok(r.every((x) => x.tone !== 'good'));
});

test('recommendations: diff regression, saturated generator', () => {
  const r = recommendations(base({ diff: { rps: -0.25, p95: 0.3, errorRatePP: 0, successRatePP: 0 }, loadGeneratorCpuPeak: 0.9 }));
  assert.equal(r.length, 2);
  assert.equal(r[0].text, 'Compared to the reference run P95 is 30% higher, RPS is 25% lower; check what changed since then.');
  assert.match(r[1].text, /Load generator CPU peaked at 90%/);
  // small changes are not a regression
  const ok = recommendations(base({ diff: { rps: 0.05, p95: 0.05, errorRatePP: 0.001, successRatePP: -0.001 } }));
  assert.equal(ok[0].tone, 'good');
});

// ---------- resources ----------

test('loadGeneratorResources: avg/peak/workers from points, fallback to run', () => {
  const r = loadGeneratorResources(run(), [pt(0, { cpu: 0.2, workers: 1 }), pt(1, { cpu: 0.6, workers: 3 })]);
  assert.ok(Math.abs(r.cpuAvg - 0.4) < 1e-9);
  assert.equal(r.cpuPeak, 0.6);
  assert.equal(r.workers, 3);
  assert.deepEqual(loadGeneratorResources(run({ peak_cpu: 0.7, workers: 2 }), []), { cpuAvg: 0, cpuPeak: 0.7, workers: 2 });
});

// ---------- reference caution ----------

test('referenceCaution: only a reference that did not pass is flagged', () => {
  assert.equal(referenceCaution({ status: 'passed', summary: undefined }), null);
  const failed = referenceCaution({ status: 'failed', summary: { requests: 100, errors: 100 } });
  assert.match(failed, /failed \(100\.0% errors\)/);
  assert.match(referenceCaution({ status: 'stopped', summary: undefined }), /stopped, so/);
  assert.match(referenceCaution({ status: 'error', summary: undefined }), /errored/);
});
