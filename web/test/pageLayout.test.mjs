// Tests for the page-layout helpers (src/lib/pageLayout.ts): a catalog per
// page, pinned cards, one storage key per page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addCard,
  cardMeta,
  defaultLayout,
  hiddenCards,
  layoutKey,
  layoutNeeds,
  loadLayout,
  moveCard,
  removeCard,
  resetLayout,
  sanitizeLayout,
  saveLayout,
  setCardSpan,
  shiftCard,
  usesSharedData,
} from '../src/lib/pageLayout.ts';

const card = (id, o = {}) => ({
  id,
  title: id,
  description: id,
  spans: [4, 6, 12],
  defaultSpan: 12,
  defaultVisible: false,
  needs: [],
  ...o,
});
const CATALOG = [
  card('table', { pinned: true, defaultVisible: true }),
  card('summary', { defaultVisible: true, defaultSpan: 6 }),
  card('latency', { shared: true, needs: ['focus-run'] }),
  card('errors', { shared: true, needs: ['focus-run', 'error-groups'] }),
];
const ids = (l) => l.items.map((i) => i.id);

function withStorage(fn) {
  const saved = globalThis.localStorage;
  try {
    const m = new Map();
    globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
    fn(m);
  } finally {
    if (saved === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = saved;
  }
}

test('each page has its own storage key; the dashboard keeps the one it always had', () => {
  assert.equal(layoutKey('dashboard'), 'goload.dashboard.layout');
  assert.equal(layoutKey('runs'), 'goload.layout.runs');
  assert.equal(layoutKey('reports2.overview'), 'goload.layout.reports2.overview');
  assert.notEqual(layoutKey('runs'), layoutKey('tests'));
});

test('defaultLayout: visible and pinned cards in catalog order', () => {
  const l = defaultLayout(CATALOG);
  assert.deepEqual(ids(l), ['table', 'summary']);
  assert.deepEqual(l.items.map((i) => i.span), [12, 6]);
  assert.deepEqual(hiddenCards(l, CATALOG).map((c) => c.id), ['latency', 'errors']);
});

test('a pinned card cannot be removed, others can', () => {
  const l = defaultLayout(CATALOG);
  assert.deepEqual(removeCard(l, 'table', CATALOG), l);
  assert.deepEqual(ids(removeCard(l, 'summary', CATALOG)), ['table']);
  assert.deepEqual(removeCard(l, 'nope', CATALOG), l);
});

test('sanitizeLayout brings a missing pinned card back at its catalog position', () => {
  const stored = { version: 1, items: [{ id: 'latency', span: 6 }, { id: 'summary', span: 4 }] };
  const l = sanitizeLayout(stored, CATALOG);
  // table is first in the catalog: it goes before the first card that comes later in the catalog.
  assert.deepEqual(ids(l), ['table', 'latency', 'summary']);
  assert.equal(l.items.find((i) => i.id === 'summary').span, 4);
});

test('sanitizeLayout against another page\'s catalog drops unknown cards', () => {
  const other = [card('only-here', { pinned: true, defaultVisible: true })];
  const l = sanitizeLayout({ version: 1, items: [{ id: 'summary', span: 6 }, { id: 'only-here', span: 12 }] }, other);
  assert.deepEqual(ids(l), ['only-here']);
});

test('sanitizeLayout fixes spans, drops duplicates and defaults unusable input', () => {
  const l = sanitizeLayout({ version: 1, items: [{ id: 'summary', span: 3 }, { id: 'summary', span: 6 }, { id: 'table', span: 12 }] }, CATALOG);
  assert.deepEqual(ids(l), ['summary', 'table']); // stored order kept, duplicate dropped
  assert.equal(l.items.find((i) => i.id === 'summary').span, 6); // 3 is not allowed: the default
  for (const bad of [null, undefined, 'x', 42, [], {}, { version: 2, items: [] }]) {
    assert.deepEqual(sanitizeLayout(bad, CATALOG), defaultLayout(CATALOG));
  }
});

test('usesSharedData and layoutNeeds follow the cards on the page', () => {
  const plain = defaultLayout(CATALOG);
  assert.equal(usesSharedData(plain, CATALOG), false);
  assert.deepEqual(layoutNeeds(plain, CATALOG), { focusRun: false, errorGroups: false });
  const withLatency = addCard(plain, 'latency', CATALOG);
  assert.equal(usesSharedData(withLatency, CATALOG), true);
  assert.deepEqual(layoutNeeds(withLatency, CATALOG), { focusRun: true, errorGroups: false });
  assert.deepEqual(layoutNeeds(addCard(withLatency, 'errors', CATALOG), CATALOG), { focusRun: true, errorGroups: true });
});

test('moveCard, shiftCard, setCardSpan and addCard work on any catalog', () => {
  let l = addCard(defaultLayout(CATALOG), 'latency', CATALOG);
  assert.deepEqual(ids(l), ['table', 'summary', 'latency']);
  l = moveCard(l, 'latency', 'table');
  assert.deepEqual(ids(l), ['latency', 'table', 'summary']);
  l = shiftCard(l, 'latency', 1);
  assert.deepEqual(ids(l), ['table', 'latency', 'summary']);
  assert.equal(setCardSpan(l, 'latency', 6, CATALOG).items.find((i) => i.id === 'latency').span, 6);
  assert.deepEqual(setCardSpan(l, 'latency', 3, CATALOG), l); // not allowed
  assert.equal(cardMeta(CATALOG, 'table').pinned, true);
  assert.throws(() => cardMeta(CATALOG, 'nope'));
});

test('layouts of different pages are stored apart; reset only touches one page', () => {
  withStorage((m) => {
    const runs = addCard(defaultLayout(CATALOG), 'latency', CATALOG);
    saveLayout('runs', runs);
    assert.deepEqual(loadLayout('runs', CATALOG), runs);
    assert.deepEqual(loadLayout('tests', CATALOG), defaultLayout(CATALOG)); // untouched
    saveLayout('tests', defaultLayout(CATALOG));
    assert.deepEqual(resetLayout('runs', CATALOG), defaultLayout(CATALOG));
    assert.equal(m.has(layoutKey('runs')), false);
    assert.equal(m.has(layoutKey('tests')), true);
  });
});

test('the dashboard\'s stored layout from before still loads', () => {
  withStorage((m) => {
    m.set('goload.dashboard.layout', JSON.stringify({ version: 1, items: [{ id: 'kpis', span: 12 }] }));
    const l = loadLayout('dashboard', [card('kpis', { spans: [12], defaultSpan: 12, defaultVisible: true })]);
    assert.deepEqual(l.items, [{ id: 'kpis', span: 12 }]);
  });
});

test('since: an older layout gets a new default card once, in its catalog position', () => {
  const cat = [card('a', { defaultVisible: true }), card('b', { defaultVisible: true, since: 1 }), card('c', { defaultVisible: true }), card('x', { since: 1 })];
  const old = sanitizeLayout({ version: 1, items: [{ id: 'a', span: 12 }, { id: 'c', span: 12 }] }, cat);
  assert.deepEqual(ids(old), ['a', 'b', 'c']); // b is default and new; x is new but not a default card
  assert.equal(old.rev, 1);
  const kept = sanitizeLayout({ version: 1, rev: 1, items: [{ id: 'a', span: 12 }, { id: 'c', span: 12 }] }, cat);
  assert.deepEqual(ids(kept), ['a', 'c']); // already caught up: b stays removed
  assert.equal(defaultLayout(cat).rev, 1);
  assert.equal(defaultLayout(CATALOG).rev, undefined); // no card has a revision
});
