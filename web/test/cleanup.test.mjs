// Tests for the Settings > Data cleanup helpers (src/lib/cleanup.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  baselineIds,
  cascadeNotes,
  confirmWord,
  countParts,
  dbSizeLabel,
  describeCounts,
  describeDeleted,
  describeSkipped,
  domainChoices,
  domainFromYaml,
  emptyRunFilter,
  estimateLabel,
  expiredTokens,
  expiredTokensRequest,
  exportFilename,
  fileKey,
  filesRequest,
  filterCleanupRuns,
  isConfirmWord,
  isProblemRun,
  isRunSelectable,
  makeDomainResolver,
  needsConfirmWord,
  pageSelectState,
  pageSlice,
  previewGroups,
  problemRunsRequest,
  requestKind,
  resetRequest,
  retentionLabel,
  runFilterBody,
  runsRequest,
  schedulesRequest,
  selectAllBanner,
  selectedCount,
  suiteRunsRequest,
  suitesRequest,
  testRows,
  testsRequest,
  toggleId,
  togglePage,
  tokensRequest,
  totalDeleted,
  unusedFilesRequest,
  withDryRun,
} from '../src/lib/cleanup.ts';

const counts = (o = {}) => ({ runs: 0, tests: 0, suites: 0, suite_runs: 0, schedules: 0, files: 0, tokens: 0, ...o });
const run = (o = {}) => ({
  id: 'r1',
  test_id: 't1',
  test_name: 'Carts',
  status: 'passed',
  yaml: 'target:\n  base_url: https://www.stage.example.com/app\n',
  started_at: '2026-11-10T12:00:00Z',
  summary: { requests: 100, error_rate: 0 },
  ...o,
});

// ---------- confirmation word ----------

test('confirmation word per language', () => {
  assert.equal(confirmWord('en'), 'DELETE');
  assert.equal(confirmWord('tr'), 'SİL');
  assert.equal(confirmWord(), 'DELETE'); // node tests run in English
});

test('isConfirmWord is case-insensitive and Turkish aware', () => {
  assert.ok(isConfirmWord('delete', 'en'));
  assert.ok(isConfirmWord(' Delete ', 'en'));
  assert.ok(!isConfirmWord('delet', 'en'));
  assert.ok(!isConfirmWord('', 'en'));
  assert.ok(isConfirmWord('sil', 'tr')); // i upper-cases to İ
  assert.ok(isConfirmWord('SİL', 'tr'));
  assert.ok(isConfirmWord('Sil', 'tr'));
  assert.ok(isConfirmWord('SIL', 'tr')); // plain ASCII keyboards
  assert.ok(!isConfirmWord('sill', 'tr'));
  assert.ok(!isConfirmWord('DELETE', 'tr'));
});

test('typed word: required for reset and for more than one deleted item', () => {
  assert.equal(needsConfirmWord({ reset: true }, { deleted: counts() }), true);
  assert.equal(needsConfirmWord({ runs: { ids: ['a'] } }, { deleted: counts({ runs: 1 }) }), false);
  assert.equal(needsConfirmWord({ runs: { ids: ['a', 'b'] } }, { deleted: counts({ runs: 2 }) }), true);
  // one test with its runs is more than one item
  assert.equal(needsConfirmWord({ tests: { ids: ['t'] } }, { deleted: counts({ tests: 1, runs: 5 }) }), true);
  assert.equal(needsConfirmWord({ tests: { ids: ['t'] } }, { deleted: counts({ tests: 1 }) }), false);
  assert.equal(needsConfirmWord({ runs: { ids: [] } }, { deleted: counts() }), false);
});

test('totalDeleted sums every kind', () => {
  assert.equal(totalDeleted({ deleted: counts({ runs: 12, tests: 2, suites: 1, suite_runs: 4, schedules: 3, files: 1, tokens: 2 }) }), 25);
  assert.equal(totalDeleted({ deleted: counts() }), 0);
});

// ---------- request builders ----------

test('runs request by ids carries the include flags', () => {
  const base = { ids: ['a', 'b'], allMatching: false, filter: emptyRunFilter, includePinned: false, includeBaselines: false };
  assert.deepEqual(runsRequest(base), { runs: { ids: ['a', 'b'], include_pinned: false, include_baselines: false } });
  assert.deepEqual(runsRequest({ ...base, includePinned: true, includeBaselines: true }), {
    runs: { ids: ['a', 'b'], include_pinned: true, include_baselines: true },
  });
});

test('all matching sends the filter instead of the ids', () => {
  const filter = { testId: 't1', status: 'failed', from: '2026-11-01', to: '2026-11-20', domain: 'stage.example.com', problem: true };
  const req = runsRequest({ ids: ['a'], allMatching: true, filter, includePinned: false, includeBaselines: true });
  assert.deepEqual(req, {
    runs: {
      filter: { test_id: 't1', statuses: ['failed'], from: '2026-11-01', to: '2026-11-20', host: 'stage.example.com', problem: true },
      include_pinned: false,
      include_baselines: true,
    },
  });
  assert.equal(req.runs.ids, undefined);
});

test('all matching with an empty filter means every finished run', () => {
  const req = runsRequest({ ids: [], allMatching: true, filter: emptyRunFilter, includePinned: false, includeBaselines: false });
  assert.deepEqual(req.runs.filter, { statuses: ['passed', 'failed', 'stopped', 'error'] });
});

test('runFilterBody leaves out empty fields', () => {
  assert.deepEqual(runFilterBody(emptyRunFilter), {});
  assert.deepEqual(runFilterBody({ ...emptyRunFilter, domain: 'a.example.com' }), { host: 'a.example.com' });
});

test('quick action requests', () => {
  assert.deepEqual(problemRunsRequest(), { runs: { filter: { problem: true }, include_pinned: false, include_baselines: false } });
  assert.deepEqual(unusedFilesRequest(), { files: { unused: true } });
  assert.deepEqual(expiredTokensRequest(), { tokens: { expired: true } });
  assert.deepEqual(resetRequest(), { reset: true });
});

test('requests for tests, suites, schedules, files, tokens and suite runs', () => {
  assert.deepEqual(testsRequest(['a']), { tests: { ids: ['a'] } });
  assert.deepEqual(suitesRequest(['a']), { suites: { ids: ['a'] } });
  assert.deepEqual(schedulesRequest(['a', 'b']), { schedules: { ids: ['a', 'b'] } });
  assert.deepEqual(tokensRequest(['x']), { tokens: { ids: ['x'] } });
  assert.deepEqual(filesRequest([{ test_id: 't', name: 'users.csv', extra: 1 }]), { files: { items: [{ test_id: 't', name: 'users.csv' }] } });
  assert.deepEqual(suiteRunsRequest({ ids: ['s1'] }), { suite_runs: { ids: ['s1'] } });
  assert.deepEqual(suiteRunsRequest({}), { suite_runs: { all_finished: true } });
  assert.deepEqual(suiteRunsRequest({ suiteId: 'su' }), { suite_runs: { suite_id: 'su', all_finished: true } });
});

test('withDryRun does not change the original', () => {
  const req = testsRequest(['a']);
  assert.deepEqual(withDryRun(req, true), { tests: { ids: ['a'] }, dry_run: true });
  assert.deepEqual(withDryRun(req, false), { tests: { ids: ['a'] }, dry_run: false });
  assert.equal(req.dry_run, undefined);
});

test('requestKind names the first thing a request deletes', () => {
  assert.equal(requestKind(resetRequest()), 'reset');
  assert.equal(requestKind(testsRequest(['a'])), 'tests');
  assert.equal(requestKind(suiteRunsRequest({})), 'suite_runs');
  assert.equal(requestKind(expiredTokensRequest()), 'tokens');
  assert.equal(requestKind({ dry_run: true }), null);
});

// ---------- describing results ----------

test('counts as text', () => {
  assert.equal(describeCounts(counts({ runs: 12, tests: 2, suites: 1, schedules: 3, files: 1, tokens: 2 })), '12 runs, 2 tests, 1 test suite, 3 schedules, 1 file, 2 API tokens');
  assert.equal(describeCounts(counts({ runs: 1, suite_runs: 1 })), '1 run, 1 suite run');
  assert.equal(describeCounts(counts({ runs: 1200 })), '1,200 runs');
  assert.equal(describeCounts(counts()), 'nothing');
  assert.equal(describeCounts(undefined), 'nothing');
  assert.deepEqual(countParts(counts({ tests: 2, files: 1 })).map((p) => p.kind), ['tests', 'files']);
});

test('skipped items as text', () => {
  assert.equal(describeSkipped({ active: 1, pinned: 2, baselines: 1 }), '1 active item (queued or running), 2 pinned runs, 1 baseline run');
  assert.equal(describeSkipped({ active: 0, pinned: 0, baselines: 0 }), '');
  assert.equal(describeSkipped(undefined), '');
});

test('toast text after a cleanup', () => {
  const res = { dry_run: false, deleted: counts({ runs: 3, tests: 1 }), skipped: { active: 0, pinned: 0, baselines: 0 }, reclaimed: false };
  assert.equal(describeDeleted(res), 'Deleted: 3 runs, 1 test.');
  assert.equal(describeDeleted({ ...res, reclaimed: true }), 'Deleted: 3 runs, 1 test. Disk space was reclaimed.');
});

test('cascade notes explain what goes along', () => {
  assert.deepEqual(cascadeNotes(testsRequest(['a'])), ['Deleting a test also deletes its runs, data files and schedules.']);
  assert.deepEqual(cascadeNotes(suitesRequest(['a'])), ['Deleting a test suite also deletes its suite runs. The tests stay.']);
  assert.equal(cascadeNotes(resetRequest()).length, 1);
  assert.equal(cascadeNotes({ ...suitesRequest(['b']), ...testsRequest(['a']) }).length, 2);
  assert.deepEqual(cascadeNotes(schedulesRequest(['a'])), []);
});

test('previewGroups lists the first items and what is left', () => {
  const res = {
    dry_run: true,
    deleted: counts({ runs: 12, tests: 2, files: 1 }),
    skipped: { active: 0, pinned: 0, baselines: 0 },
    runs: Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, test_name: 'Carts', started_at: '2026-11-10T12:00:00Z', status: 'failed' })),
    tests: [
      { id: 't1', name: 'Carts' },
      { id: 't2', name: 'Gamma' },
    ],
    files: [{ test_id: 't1', test_name: 'Carts', name: 'users.csv' }],
    reclaimed: false,
  };
  const groups = previewGroups(res, 5);
  assert.deepEqual(
    groups.map((g) => [g.kind, g.count, g.items.length, g.more]),
    [
      ['runs', 12, 5, 7],
      ['tests', 2, 2, 0],
      ['files', 1, 1, 0],
    ],
  );
  assert.match(groups[0].items[0], /^Carts · .* · failed$/);
  assert.deepEqual(groups[1].items, ['Carts', 'Gamma']);
  assert.deepEqual(groups[2].items, ['Carts / users.csv']);
});

test('previewGroups keeps a count without a list (suite runs)', () => {
  const res = { dry_run: true, deleted: counts({ suite_runs: 4 }), skipped: { active: 0, pinned: 0, baselines: 0 }, reclaimed: false };
  assert.deepEqual(previewGroups(res), [{ kind: 'suite_runs', count: 4, items: [], more: 4 }]);
});

// ---------- sizes, retention, export ----------

test('size labels', () => {
  assert.equal(dbSizeLabel(null), 'unknown');
  assert.equal(dbSizeLabel(undefined), 'unknown');
  assert.equal(dbSizeLabel(4542464), '4.3 MB');
  assert.equal(dbSizeLabel(0), '0 B');
  assert.equal(estimateLabel(7536640), '~7.2 MB');
});

test('retention label', () => {
  assert.equal(retentionLabel(0), 'forever');
  assert.equal(retentionLabel(undefined), 'forever');
  assert.equal(retentionLabel(90 * 86400), '90 days');
  assert.equal(retentionLabel(86400), '1 day');
  assert.equal(retentionLabel(36 * 3600), '2 days');
  assert.equal(retentionLabel(5 * 3600), '5 hours');
  assert.equal(retentionLabel(60), '1 hour');
});

test('export file name uses the local date', () => {
  assert.equal(exportFilename(new Date(2026, 10, 17, 9, 30)), 'goload-export-2026-11-17.zip');
  assert.equal(exportFilename(new Date(2026, 0, 5)), 'goload-export-2026-01-05.zip');
});

// ---------- selection ----------

test('toggleId and page selection', () => {
  const a = toggleId(new Set(), 'x');
  assert.deepEqual([...a], ['x']);
  assert.deepEqual([...toggleId(a, 'x')], []);
  assert.equal(pageSelectState(new Set(), ['a', 'b']), 'none');
  assert.equal(pageSelectState(new Set(['a']), ['a', 'b']), 'some');
  assert.equal(pageSelectState(new Set(['a', 'b', 'z']), ['a', 'b']), 'all');
  assert.equal(pageSelectState(new Set(['a']), []), 'none');
});

test('togglePage selects the page, then clears it', () => {
  const page = ['a', 'b'];
  const on = togglePage(new Set(['z']), page);
  assert.deepEqual([...on].sort(), ['a', 'b', 'z']);
  const off = togglePage(on, page);
  assert.deepEqual([...off], ['z']);
  const some = togglePage(new Set(['a']), page);
  assert.deepEqual([...some].sort(), ['a', 'b']);
});

test('select-all-matching banner', () => {
  const all = new Set(['a', 'b']);
  assert.equal(selectAllBanner(all, ['a', 'b'], 120, false), 'offer');
  assert.equal(selectAllBanner(all, ['a', 'b'], 2, false), null); // the page is everything
  assert.equal(selectAllBanner(new Set(['a']), ['a', 'b'], 120, false), null);
  assert.equal(selectAllBanner(new Set(), ['a', 'b'], 120, true), 'active');
  assert.equal(selectedCount(new Set(['a']), false, 120), 1);
  assert.equal(selectedCount(new Set(['a']), true, 120), 120);
});

test('pageSlice', () => {
  const rows = [1, 2, 3, 4, 5];
  assert.deepEqual(pageSlice(rows, 0, 2), [1, 2]);
  assert.deepEqual(pageSlice(rows, 2, 2), [5]);
  assert.deepEqual(pageSlice(rows, 3, 2), []);
});

// ---------- runs ----------

test('domainFromYaml takes the base_url host without www', () => {
  assert.equal(domainFromYaml('target:\n  base_url: https://www.stage.example.com/app\n'), 'stage.example.com');
  assert.equal(domainFromYaml('target:\n  base_url: http://Api.Example.com:8080\n'), 'api.example.com');
  assert.equal(domainFromYaml('target:\n  base_url: example.com/x\n'), 'example.com');
  assert.equal(domainFromYaml('name: x\n'), '');
  assert.equal(domainFromYaml(''), '');
  assert.equal(domainFromYaml(': : not yaml ['), '');
});

test('makeDomainResolver parses each YAML once', () => {
  const resolve = makeDomainResolver();
  const a = run();
  assert.equal(resolve(a), 'stage.example.com');
  assert.equal(resolve({ yaml: a.yaml }), 'stage.example.com');
  assert.equal(resolve({ yaml: '' }), '');
});

test('isProblemRun', () => {
  assert.equal(isProblemRun(run({ status: 'error', summary: undefined })), true);
  assert.equal(isProblemRun(run({ summary: { requests: 0, error_rate: 0 } })), true);
  assert.equal(isProblemRun(run({ status: 'failed', summary: undefined })), true);
  assert.equal(isProblemRun(run({ summary: { requests: 50, error_rate: 0.999 } })), true);
  assert.equal(isProblemRun(run({ summary: { requests: 50, error_rate: 0.2 } })), false);
  assert.equal(isProblemRun(run()), false);
  assert.equal(isProblemRun(run({ status: 'running', summary: undefined })), false);
});

test('filterCleanupRuns by test, status, domain, dates and problem', () => {
  const runs = [
    run({ id: 'a', started_at: '2026-11-01T00:00:00Z' }),
    run({ id: 'b', test_id: 't2', status: 'failed', started_at: '2026-11-10T23:59:59Z' }),
    run({ id: 'c', yaml: 'target:\n  base_url: https://other.example.org\n', started_at: '2026-11-20T10:00:00Z', summary: { requests: 0, error_rate: 0 } }),
  ];
  const resolve = makeDomainResolver();
  const ids = (f) => filterCleanupRuns(runs, { ...emptyRunFilter, ...f }, resolve).map((r) => r.id);
  assert.deepEqual(ids({}), ['a', 'b', 'c']);
  assert.deepEqual(ids({ testId: 't2' }), ['b']);
  assert.deepEqual(ids({ status: 'failed' }), ['b']);
  assert.deepEqual(ids({ domain: 'other.example.org' }), ['c']);
  assert.deepEqual(ids({ domain: 'stage.example.com' }), ['a', 'b']);
  assert.deepEqual(ids({ from: '2026-11-02' }), ['b', 'c']);
  assert.deepEqual(ids({ to: '2026-11-10' }), ['a', 'b']); // up to the end of that day
  assert.deepEqual(ids({ from: '2026-11-01', to: '2026-11-01' }), ['a']);
  assert.deepEqual(ids({ problem: true }), ['c']);
});

test('domainChoices counts runs per domain', () => {
  const runs = [run(), run({ id: 'r2' }), run({ id: 'r3', yaml: 'target:\n  base_url: https://b.example.org\n' }), run({ id: 'r4', yaml: '' })];
  assert.deepEqual(domainChoices(runs, makeDomainResolver()), [
    { domain: 'stage.example.com', runs: 2 },
    { domain: 'b.example.org', runs: 1 },
  ]);
});

test('pinned, baseline and active runs are not selectable unless included', () => {
  const baselines = baselineIds([{ baseline_run_id: 'b1' }, {}, { baseline_run_id: '' }]);
  assert.deepEqual([...baselines], ['b1']);
  const off = { includePinned: false, includeBaselines: false };
  assert.equal(isRunSelectable(run(), baselines, off), true);
  assert.equal(isRunSelectable(run({ pinned: true }), baselines, off), false);
  assert.equal(isRunSelectable(run({ pinned: true }), baselines, { ...off, includePinned: true }), true);
  assert.equal(isRunSelectable(run({ id: 'b1' }), baselines, off), false);
  assert.equal(isRunSelectable(run({ id: 'b1' }), baselines, { ...off, includeBaselines: true }), true);
  assert.equal(isRunSelectable(run({ status: 'running' }), baselines, { includePinned: true, includeBaselines: true }), false);
  assert.equal(isRunSelectable(run({ status: 'queued' }), baselines, { includePinned: true, includeBaselines: true }), false);
});

// ---------- tests, files, tokens ----------

test('testRows counts runs and schedules per test', () => {
  const tests = [
    { id: 't1', name: 'Carts', files: [{ name: 'a.csv', size: 1 }], last_run: { started_at: '2026-11-10T12:00:00Z' }, baseline_run_id: 'r1' },
    { id: 't2', name: 'Gamma', files: null },
  ];
  const runs = [{ test_id: 't1' }, { test_id: 't1' }, { test_id: 't2' }];
  const schedules = [{ test_id: 't1' }, { suite_id: 's1' }];
  const rows = testRows(tests, runs, schedules, 500);
  assert.deepEqual(rows[0], { id: 't1', name: 'Carts', runs: 2, runsCapped: false, lastRunAt: '2026-11-10T12:00:00Z', files: 1, schedules: 1, hasBaseline: true });
  assert.deepEqual(rows[1], { id: 't2', name: 'Gamma', runs: 1, runsCapped: false, lastRunAt: undefined, files: 0, schedules: 0, hasBaseline: false });
  assert.equal(testRows(tests, runs, schedules, 3)[0].runsCapped, true);
});

test('fileKey is unique per test and name', () => {
  assert.notEqual(fileKey({ test_id: 'a', name: 'b.csv' }), fileKey({ test_id: 'a', name: 'c.csv' }));
  assert.notEqual(fileKey({ test_id: 'a', name: 'x.csv' }), fileKey({ test_id: 'b', name: 'x.csv' }));
});

test('expiredTokens keeps only tokens whose expiry has passed', () => {
  const now = Date.parse('2026-11-17T00:00:00Z');
  const tokens = [
    { id: '1', expires_at: '2026-11-01T00:00:00Z' },
    { id: '2', expires_at: '2026-12-01T00:00:00Z' },
    { id: '3' },
  ];
  assert.deepEqual(expiredTokens(tokens, now).map((x) => x.id), ['1']);
});
