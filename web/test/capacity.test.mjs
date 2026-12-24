// Tests for the capacity page helpers (src/lib/capacity.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  capacityCsv,
  capacityQueryString,
  capacityRange,
  capacitySummary,
  defaultCapacityFilters,
  domainOf,
  domainOptions,
  domainRows,
  endpointRows,
  filterRuns,
  meetsCriterion,
  parseCapacityQuery,
  scatterPoints,
  sortRuns,
  testOptions,
  trendByDay,
} from '../src/lib/capacity.ts';

const sum = (p95, err = 0, requests = 1000, steps) => ({
  requests,
  errors: Math.round(requests * err),
  dropped: 0,
  error_rate: err,
  rps: 10,
  mean_ms: p95 / 2,
  p50_ms: p95 / 2,
  p90_ms: p95 * 0.9,
  p95_ms: p95,
  p99_ms: p95 * 1.5,
  max_ms: p95 * 3,
  by_step: steps,
});

let n = 0;
const run = (o) => ({
  id: `r${++n}`,
  test_id: 't1',
  test_name: 'Home',
  status: 'passed',
  started_at: '2026-11-18T09:00:00Z',
  duration_s: 120,
  workers: 1,
  host: 'www.stage.example.com',
  load_model: 'closed',
  peak_vus: 10,
  peak_rps: 30,
  summary: sum(400),
  ...o,
});

const runs = [
  run({ peak_vus: 10, peak_rps: 40, summary: sum(400, 0, 1000, { 'GET /': sum(400, 0, 1000) }) }),
  run({ peak_vus: 20, peak_rps: 70, summary: sum(900, 0.005, 2000, { 'GET /': sum(900, 0.005, 2000) }), started_at: '2026-11-19T09:00:00Z' }),
  run({ peak_vus: 50, peak_rps: 85, status: 'failed', summary: sum(2800, 0, 1800, { 'GET /cart': sum(2800, 0, 1800) }), started_at: '2026-11-19T10:00:00Z' }),
  run({ peak_vus: 30, peak_rps: 60, summary: sum(1200, 0, 900), host: 'stage.example.com', test_id: 't2', test_name: 'Search' }),
  run({ peak_vus: 100, peak_rps: 5, status: 'stopped', summary: sum(100) }),
  run({ peak_vus: 5, peak_rps: 9, host: 'other.example.org', summary: sum(200, 0.2) }),
];

test('domainOf merges www only when asked', () => {
  assert.equal(domainOf('WWW.Stage.Example.com', true), 'stage.example.com');
  assert.equal(domainOf('www.stage.example.com', false), 'www.stage.example.com');
  assert.equal(domainOf('', true), '');
});

test('domainOptions and testOptions', () => {
  assert.deepEqual(domainOptions(runs, true), [
    { domain: 'stage.example.com', runs: 5 },
    { domain: 'other.example.org', runs: 1 },
  ]);
  assert.deepEqual(
    domainOptions(runs, false).map((d) => d.domain),
    ['www.stage.example.com', 'other.example.org', 'stage.example.com'],
  );
  assert.deepEqual(testOptions(runs), [
    { id: 't1', name: 'Home' },
    { id: 't2', name: 'Search' },
  ]);
});

test('filterRuns: finished excludes stopped/error; domain, test and status filters', () => {
  const f = defaultCapacityFilters();
  assert.equal(filterRuns(runs, f).length, 5);
  assert.equal(filterRuns(runs, { ...f, domains: ['stage.example.com'] }).length, 4);
  assert.equal(filterRuns(runs, { ...f, domains: ['stage.example.com'], mergeWww: false }).length, 1);
  assert.equal(filterRuns(runs, { ...f, testId: 't2' }).length, 1);
  assert.equal(filterRuns(runs, { ...f, status: 'failed' }).length, 1);
  assert.equal(filterRuns(runs, { ...f, status: 'passed' }).length, 4);
});

test('meetsCriterion and capacitySummary', () => {
  const f = { ...defaultCapacityFilters(), domains: ['stage.example.com'] };
  const rs = filterRuns(runs, f);
  assert.equal(meetsCriterion(rs[0], f), true);
  assert.equal(meetsCriterion({ ...rs[0], summary: undefined }, f), false);
  const s = capacitySummary(rs, f);
  assert.equal(s.runs, 4);
  assert.equal(s.tests, 2);
  assert.equal(s.safeMax.peak_vus, 20); // 30 VU has p95 1200 > 1000, 50 VU failed the criterion too
  assert.equal(s.firstBreach.peak_vus, 30); // lowest level above 20 that broke
  assert.equal(s.maxRps.peak_rps, 85);
  assert.equal(s.bestP95.summary.p95_ms, 400);
  assert.equal(s.medianP95Ms, (900 + 1200) / 2);
  assert.ok(Math.abs(s.errorRate - 10 / 5700) < 1e-9);
  // A looser criterion moves the answer.
  assert.equal(capacitySummary(rs, { ...f, p95LimitMs: 3000 }).safeMax.peak_vus, 50);
  // Nothing met it.
  const none = capacitySummary(rs, { ...f, p95LimitMs: 100 });
  assert.equal(none.safeMax, null);
  assert.equal(none.firstBreach.peak_vus, 10);
  assert.equal(capacitySummary([], f).medianP95Ms, null);
});

test('domainRows, scatterPoints, trendByDay', () => {
  const f = defaultCapacityFilters();
  const rows = domainRows(filterRuns(runs, f), f);
  assert.deepEqual(
    rows.map((r) => [r.domain, r.runs, r.safeMaxVUs, r.maxVUs, r.maxRps]),
    [
      ['stage.example.com', 4, 20, 50, 85],
      ['other.example.org', 1, null, 5, 9],
    ],
  );
  const pts = scatterPoints(filterRuns(runs, f), f);
  assert.equal(pts.length, 5);
  assert.deepEqual(
    pts.map((p) => [p.vus, p.ok]),
    [
      [10, true],
      [20, true],
      [50, false],
      [30, false],
      [5, false],
    ],
  );
  const days = trendByDay(filterRuns(runs, f));
  assert.deepEqual(
    days.map((d) => [d.day, d.runs, d.maxRps]),
    [
      ['2026-11-18', 3, 60],
      ['2026-11-19', 2, 85],
    ],
  );
});

test('endpointRows: per step and domain, slowest first', () => {
  const rows = endpointRows(filterRuns(runs, defaultCapacityFilters()), true);
  assert.deepEqual(
    rows.map((r) => [r.step, r.domain, r.runs, r.requests, r.p95Ms]),
    [
      ['GET /cart', 'stage.example.com', 1, 1800, 2800],
      ['GET /', 'stage.example.com', 2, 3000, 650],
    ],
  );
  assert.ok(Math.abs(rows[1].errorRate - 10 / 3000) < 1e-9);
});

test('capacityCsv quotes and marks the criterion', () => {
  const f = defaultCapacityFilters();
  const csv = capacityCsv([run({ test_name: 'a,"b"', label: 'v1', peak_vus: 7 })], f).trim().split('\n');
  assert.equal(csv.length, 2);
  assert.ok(csv[0].startsWith('started_at,test,domain,status'));
  assert.ok(csv[1].includes('"a,""b"""'));
  assert.ok(csv[1].includes(',stage.example.com,passed,v1,closed,7,'));
  assert.ok(csv[1].includes(',yes,120,'));
});

test('query string round trip, defaults left out, bad values ignored', () => {
  const def = parseCapacityQuery(new URLSearchParams(''));
  assert.equal(def.period, '30');
  assert.equal(def.p95LimitMs, 1000);
  assert.equal(def.errorLimit, 0.01);
  assert.equal(def.mergeWww, true);
  assert.equal(capacityQueryString(def), '');
  const s = { ...def, period: 'custom', from: '2026-11-01', to: '2026-11-20', domains: ['a.com', 'b.com'], mergeWww: false, testId: 't1', status: 'passed', p95LimitMs: 800, errorLimit: 0.005 };
  const qs = capacityQueryString(s);
  assert.deepEqual(parseCapacityQuery(new URLSearchParams(qs)), s);
  const bad = parseCapacityQuery(new URLSearchParams('period=5&p95=-1&err=500&status=x&from=yesterday'));
  assert.equal(bad.period, '30');
  assert.equal(bad.p95LimitMs, 1000);
  assert.equal(bad.errorLimit, 0.01);
  assert.equal(bad.status, 'finished');
  assert.equal(bad.from, '');
});

test('capacityRange', () => {
  const now = new Date('2026-11-20T15:00:00Z');
  assert.deepEqual(capacityRange({ period: '7', from: '', to: '' }, now), { from: '2026-11-14', to: '2026-11-20' });
  assert.deepEqual(capacityRange({ period: 'custom', from: '2026-11-01', to: '2026-11-05' }, now), { from: '2026-11-01', to: '2026-11-05' });
  // An incomplete or reversed custom range falls back to 30 days.
  assert.deepEqual(capacityRange({ period: 'custom', from: '2026-11-05', to: '2026-11-01' }, now), { from: '2026-10-22', to: '2026-11-20' });
});

test('sortRuns: by date, concurrency and p95; runs without a summary sort last', () => {
  const rs = [
    run({ id: 'a', peak_vus: 10, started_at: '2026-11-01T00:00:00Z', summary: sum(300) }),
    run({ id: 'b', peak_vus: 30, started_at: '2026-11-03T00:00:00Z', summary: sum(900) }),
    run({ id: 'c', peak_vus: 20, started_at: '2026-11-02T00:00:00Z', summary: undefined }),
    run({ id: 'd', peak_vus: 30, started_at: '2026-11-04T00:00:00Z', summary: sum(100) }),
  ];
  const ids = (key, dir) => sortRuns(rs, key, dir).map((r) => r.id).join('');
  assert.equal(ids('date', 'desc'), 'dbca');
  assert.equal(ids('date', 'asc'), 'acbd');
  assert.equal(ids('vus', 'desc'), 'dbca'); // tie at 30 VU: newest first
  assert.equal(ids('vus', 'asc'), 'acdb'); // tie at 30 VU: newest first
  assert.equal(ids('p95', 'asc'), 'dabc');
  assert.equal(ids('p95', 'desc'), 'badc');
  assert.deepEqual(rs.map((r) => r.id), ['a', 'b', 'c', 'd']); // input untouched
});
