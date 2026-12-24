// Tests for the Tests page browsing helpers (src/lib/testGroups.ts): name
// parsing, search, area filter, grouping and the view state in the URL.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  areaCounts,
  filterTests,
  foldText,
  groupTests,
  initialView,
  matchesArea,
  matchesTokens,
  packageKey,
  parseAreaFilter,
  parseCollapsed,
  parseTestName,
  parseViewMode,
  queryTokens,
  readViewParams,
  serializeCollapsed,
  toggleCollapsed,
  writeViewParams,
} from '../src/lib/testGroups.ts';

const e = (name, host) => ({ name, host });

const SAMPLE = [
  e('UI · Billing · Alpha', 'https://stage.example.com'),
  e('UI · Catalog · Gamma'),
  e('API · Accounts · Profile · Profile/Get', 'https://api.example.com'),
  e('API · Accounts · Profile · Profile/Add'),
  e('UI · Payment · Limits (login)'),
  e('UI · Billing · Beta'),
  e('Smoke · Health'),
  e('Nightly run'),
  e('API · Ping'),
];

test('parseTestName: three segments', () => {
  assert.deepEqual(parseTestName('UI · Billing · Alpha'), { area: 'UI', pkg: 'Billing', rest: 'Alpha' });
  assert.deepEqual(parseTestName('UI · Payment · Limits (login)'), { area: 'UI', pkg: 'Payment', rest: 'Limits (login)' });
});

test('parseTestName: four segments keep the tail as the name', () => {
  assert.deepEqual(parseTestName('API · Accounts · Profile · Profile/Get'), {
    area: 'API',
    pkg: 'Accounts',
    rest: 'Profile · Profile/Get',
  });
});

test('parseTestName: two segments have no package', () => {
  assert.deepEqual(parseTestName('API · Ping'), { area: 'API', pkg: '', rest: 'Ping' });
});

test('parseTestName: no separator means no area', () => {
  assert.deepEqual(parseTestName('Nightly run'), { area: '', pkg: '', rest: 'Nightly run' });
  assert.deepEqual(parseTestName('a·b'), { area: '', pkg: '', rest: 'a·b' });
  assert.deepEqual(parseTestName(''), { area: '', pkg: '', rest: '' });
});

test('foldText: every i, case and accents fold together', () => {
  assert.equal(foldText('İSTEK'), 'istek');
  assert.equal(foldText('ISPARTA'), 'isparta');
  assert.equal(foldText('ıspanak'), 'ispanak');
  assert.equal(foldText('Şükrü Çağlar'), 'sukru caglar');
  assert.equal(foldText('UI'), 'ui');
});

test('queryTokens: words, blanks dropped', () => {
  assert.deepEqual(queryTokens('  UI   Billing '), ['ui', 'billing']);
  assert.deepEqual(queryTokens('   '), []);
  assert.deepEqual(queryTokens(''), []);
});

test('search is case-insensitive and Turkish safe', () => {
  const items = [e('UI · Giriş · İstek'), e('UI · Giriş · ISTEK ikinci'), e('UI · Giriş · Diğer')];
  assert.equal(filterTests(items, 'istek', 'all').length, 2);
  assert.equal(filterTests(items, 'İSTEK', 'all').length, 2);
  assert.equal(filterTests(items, 'ıstek', 'all').length, 2);
  assert.equal(filterTests(items, 'giris', 'all').length, 3);
  assert.equal(filterTests(items, 'ui', 'all').length, 3);
  assert.equal(filterTests(items, 'diger', 'all').length, 1);
});

test('multi-word search: every word must match, in any order', () => {
  assert.deepEqual(
    filterTests(SAMPLE, 'billing ui', 'all').map((x) => x.name),
    ['UI · Billing · Alpha', 'UI · Billing · Beta'],
  );
  assert.deepEqual(
    filterTests(SAMPLE, 'alpha beta', 'all').map((x) => x.name),
    [],
  );
  assert.deepEqual(
    filterTests(SAMPLE, 'profile/get api', 'all').map((x) => x.name),
    ['API · Accounts · Profile · Profile/Get'],
  );
});

test('search covers the full name including area and package', () => {
  assert.equal(filterTests(SAMPLE, 'accounts', 'all').length, 2);
  assert.equal(filterTests(SAMPLE, 'ui · billing', 'all').length, 2);
});

test('search covers the target host when known', () => {
  assert.deepEqual(
    filterTests(SAMPLE, 'stage.example', 'all').map((x) => x.name),
    ['UI · Billing · Alpha'],
  );
  assert.deepEqual(
    filterTests(SAMPLE, 'api.example.com profile', 'all').map((x) => x.name),
    ['API · Accounts · Profile · Profile/Get'],
  );
  assert.equal(matchesTokens(e('x'), ['example']), false);
});

test('empty search matches everything and keeps the original order', () => {
  assert.deepEqual(filterTests(SAMPLE, '', 'all'), SAMPLE);
  assert.deepEqual(filterTests(SAMPLE, '   ', 'all'), SAMPLE);
});

test('area filter: UI, API, other, all', () => {
  assert.equal(filterTests(SAMPLE, '', 'UI').length, 4);
  assert.equal(filterTests(SAMPLE, '', 'API').length, 3);
  assert.deepEqual(
    filterTests(SAMPLE, '', 'other').map((x) => x.name),
    ['Smoke · Health', 'Nightly run'],
  );
  assert.equal(filterTests(SAMPLE, '', 'all').length, SAMPLE.length);
  assert.equal(matchesArea(e('ui · lower'), 'UI'), false, 'area names compare exactly');
});

test('area filter combines with the search', () => {
  assert.deepEqual(
    filterTests(SAMPLE, 'billing', 'API').map((x) => x.name),
    [],
  );
  assert.deepEqual(
    filterTests(SAMPLE, 'beta', 'UI').map((x) => x.name),
    ['UI · Billing · Beta'],
  );
});

test('areaCounts follow the search, not the area filter', () => {
  assert.deepEqual(areaCounts(SAMPLE, ''), { all: 9, UI: 4, API: 3, other: 2 });
  assert.deepEqual(areaCounts(SAMPLE, 'profile'), { all: 2, UI: 0, API: 2, other: 0 });
  assert.deepEqual(areaCounts([], 'x'), { all: 0, UI: 0, API: 0, other: 0 });
});

test('parseAreaFilter: unknown values fall back to all', () => {
  assert.equal(parseAreaFilter('UI'), 'UI');
  assert.equal(parseAreaFilter('other'), 'other');
  assert.equal(parseAreaFilter('ui'), 'all');
  assert.equal(parseAreaFilter(null), 'all');
  assert.equal(parseAreaFilter(undefined), 'all');
});

test('groupTests: areas UI, API, other named areas alphabetically, then no area', () => {
  const items = [e('Zeta · A · x'), e('Plain'), e('API · A · x'), e('Alpha · A · x'), e('UI · A · x'), e('Ωmega · A · x')];
  assert.deepEqual(
    groupTests(items).map((g) => g.area),
    ['UI', 'API', 'Alpha', 'Zeta', 'Ωmega', ''],
  );
});

test('groupTests: packages alphabetically, rows by the remaining name, counts add up', () => {
  const groups = groupTests(SAMPLE);
  assert.deepEqual(
    groups.map((g) => [g.area, g.count]),
    [
      ['UI', 4],
      ['API', 3],
      ['Smoke', 1],
      ['', 1],
    ],
  );
  const ui = groups[0];
  assert.deepEqual(
    ui.packages.map((p) => p.pkg),
    ['Billing', 'Catalog', 'Payment'],
  );
  assert.deepEqual(
    ui.packages[0].rows.map((r) => r.rest),
    ['Alpha', 'Beta'],
  );
  assert.equal(ui.packages[0].rows[0].item.name, 'UI · Billing · Alpha');
  const api = groups[1];
  // The package-less row comes first, then the packages.
  assert.deepEqual(
    api.packages.map((p) => p.pkg),
    ['', 'Accounts'],
  );
  assert.deepEqual(
    api.packages[1].rows.map((r) => r.rest),
    ['Profile · Profile/Add', 'Profile · Profile/Get'],
  );
  assert.equal(
    groups.reduce((n, g) => n + g.count, 0),
    SAMPLE.length,
  );
});

test('groupTests: numbers sort by value', () => {
  const g = groupTests([e('UI · P · Test 10'), e('UI · P · Test 2'), e('UI · P · Test 1')]);
  assert.deepEqual(
    g[0].packages[0].rows.map((r) => r.rest),
    ['Test 1', 'Test 2', 'Test 10'],
  );
});

test('groupTests: no entries, no sections; empty groups never appear', () => {
  assert.deepEqual(groupTests([]), []);
  const groups = groupTests(filterTests(SAMPLE, 'gamma', 'all'));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].area, 'UI');
  assert.equal(groups[0].packages.length, 1);
  assert.equal(groups[0].packages[0].pkg, 'Catalog');
  assert.deepEqual(groupTests(filterTests(SAMPLE, 'nothing-like-this', 'all')), []);
});

test('groupTests: section keys are unique and stable', () => {
  const groups = groupTests(SAMPLE);
  const keys = groups.flatMap((g) => [g.key, ...g.packages.map((p) => p.key)]);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(groups[0].packages[0].key, packageKey('UI', 'Billing'));
  assert.notEqual(packageKey('UI', 'Billing'), packageKey('API', 'Billing'));
});

test('groupTests: same name twice stays two rows', () => {
  const g = groupTests([{ name: 'UI · P · Same', id: 1 }, { name: 'UI · P · Same', id: 2 }]);
  assert.equal(g[0].count, 2);
});

test('collapsed state: parse, toggle, serialize', () => {
  assert.deepEqual([...parseCollapsed(null)], []);
  assert.deepEqual([...parseCollapsed('not json')], []);
  assert.deepEqual([...parseCollapsed('{"a":1}')], []);
  assert.deepEqual([...parseCollapsed('["a:UI",5,"p:UI/Billing"]')].sort(), ['a:UI', 'p:UI/Billing']);
  const s1 = toggleCollapsed(new Set(), 'a:UI');
  assert.ok(s1.has('a:UI'));
  const s2 = toggleCollapsed(s1, 'a:UI');
  assert.equal(s2.size, 0);
  assert.ok(s1.has('a:UI'), 'toggle does not change its input');
  assert.deepEqual([...parseCollapsed(serializeCollapsed(new Set(['b', 'a'])))], ['a', 'b']);
});

test('parseViewMode: grouped unless flat', () => {
  assert.equal(parseViewMode('flat'), 'flat');
  assert.equal(parseViewMode('grouped'), 'grouped');
  assert.equal(parseViewMode(null), 'grouped');
  assert.equal(parseViewMode('x'), 'grouped');
});

test('URL view: read, write, and the URL wins over the saved area', () => {
  assert.deepEqual(readViewParams(new URLSearchParams('q=cart&area=UI')), { q: 'cart', area: 'UI' });
  assert.deepEqual(readViewParams(new URLSearchParams('area=nope')), { q: undefined, area: undefined });

  assert.deepEqual(initialView(new URLSearchParams(''), 'API'), { q: '', area: 'API' });
  assert.deepEqual(initialView(new URLSearchParams('q=cart'), 'API'), { q: 'cart', area: 'all' });
  assert.deepEqual(initialView(new URLSearchParams('q=cart&area=UI'), 'API'), { q: 'cart', area: 'UI' });
  assert.deepEqual(initialView(new URLSearchParams('area=other'), 'API'), { q: '', area: 'other' });

  const p = writeViewParams(new URLSearchParams('tab=x'), 'ui cart', 'UI');
  assert.equal(p.get('q'), 'ui cart');
  assert.equal(p.get('area'), 'UI');
  assert.equal(p.get('tab'), 'x');
  const clean = writeViewParams(p, '  ', 'all');
  assert.equal(clean.toString(), 'tab=x');
  assert.deepEqual(readViewParams(new URLSearchParams(writeViewParams(new URLSearchParams(), 'İstek ö', 'other').toString())), {
    q: 'İstek ö',
    area: 'other',
  });
});
