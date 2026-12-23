// Tests for the dashboard layout helpers (src/lib/dashboardLayout.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addWidget,
  defaultLayout,
  hiddenWidgets,
  LAYOUT_KEY,
  layoutNeeds,
  needsMet,
  loadLayout,
  moveWidget,
  removeWidget,
  resetLayout,
  sanitizeLayout,
  saveLayout,
  setWidgetSpan,
  shiftWidget,
  widgetMeta,
  WIDGETS,
} from '../src/lib/dashboardLayout.ts';

const ids = (l) => l.items.map((i) => i.id);
/** A layout of the given cards at their default widths, independent of the default layout. */
const fixed = (...list) => list.reduce(addWidget, { version: 1, items: [] });

function withStorage(fn) {
  const saved = globalThis.localStorage;
  try {
    const m = new Map();
    globalThis.localStorage = {
      getItem: (k) => m.get(k) ?? null,
      setItem: (k, v) => m.set(k, v),
      removeItem: (k) => m.delete(k),
    };
    fn(m);
  } finally {
    if (saved === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = saved;
  }
}

test('widget metadata is consistent', () => {
  for (const w of WIDGETS) assert.ok(w.title && w.description, w.id);
  assert.ok(WIDGETS.some((w) => w.defaultVisible));
  assert.equal(new Set(WIDGETS.map((w) => w.id)).size, WIDGETS.length);
  for (const w of WIDGETS) {
    assert.ok(w.spans.includes(w.defaultSpan), w.id);
    assert.deepEqual([...w.spans].sort((a, b) => a - b), w.spans, `${w.id} spans narrowest first`);
    assert.equal(widgetMeta(w.id), w);
  }
  assert.throws(() => widgetMeta('nope'));
});

test('defaultLayout shows the default cards in catalog order with default spans', () => {
  const l = defaultLayout();
  assert.equal(l.version, 1);
  assert.deepEqual(ids(l), [
    'kpis',
    'active-tests',
    'performance-overview',
    'regression',
    'workers',
    'recent-runs',
    'schedules',
    'alerts',
    'failed-runs',
  ]);
  assert.deepEqual(l.items.map((i) => i.span), l.items.map((i) => widgetMeta(i.id).defaultSpan));
  // The detail cards are in the catalog but off by default.
  assert.deepEqual(hiddenWidgets(l).map((w) => w.id), [
    'slo',
    'rps-vus',
    'latency',
    'errors',
    'health',
    'slowest-endpoints',
    'trend',
  ]);
  assert.notEqual(defaultLayout(), l); // a fresh object each time
});

test('needsMet: a card waits until the refresh fetched what it asked for', () => {
  const none = { focusRun: false, errorGroups: false };
  const focus = { focusRun: true, errorGroups: false };
  const all = { focusRun: true, errorGroups: true };
  assert.equal(needsMet([], none), true);
  assert.equal(needsMet(['focus-run'], none), false);
  assert.equal(needsMet(['focus-run'], focus), true);
  assert.equal(needsMet(['focus-run', 'error-groups'], focus), false);
  assert.equal(needsMet(['focus-run', 'error-groups'], all), true);
});

test('layoutNeeds: only the cards on the dashboard ask for extra data', () => {
  // The default layout has the performance overview, which follows the focus run.
  assert.deepEqual(layoutNeeds(defaultLayout()), { focusRun: true, errorGroups: false });
  assert.deepEqual(layoutNeeds(fixed('kpis', 'regression')), { focusRun: false, errorGroups: false });
  assert.deepEqual(layoutNeeds(fixed('kpis', 'latency')), { focusRun: true, errorGroups: false });
  assert.deepEqual(layoutNeeds(fixed('errors')), { focusRun: true, errorGroups: true });
  assert.deepEqual(layoutNeeds(fixed('trend')), { focusRun: false, errorGroups: false });
  assert.deepEqual(layoutNeeds({ version: 1, items: [] }), { focusRun: false, errorGroups: false });
});

test('sanitizeLayout drops unknown ids and duplicates and fixes spans', () => {
  const l = sanitizeLayout({
    version: 1,
    rev: 1,
    items: [
      { id: 'latency', span: 12 },
      { id: 'bogus', span: 6 },
      { id: 'latency', span: 6 },
      { id: 'errors', span: 12 }, // not allowed for errors -> default 4
      { id: 'kpis' },
      null,
      'x',
      { id: 'alerts', span: 4 },
    ],
  });
  assert.deepEqual(l, {
    version: 1,
    rev: 1,
    items: [
      { id: 'latency', span: 12 },
      { id: 'errors', span: 4 },
      { id: 'kpis', span: 12 },
      { id: 'alerts', span: 4 },
    ],
  });
});

test('sanitizeLayout drops the removed resources widget from stored layouts', () => {
  const l = sanitizeLayout({
    version: 1,
    rev: 1,
    items: [
      { id: 'errors', span: 3 },
      { id: 'resources', span: 3 },
      { id: 'workers', span: 4 },
    ],
  });
  assert.deepEqual(l, {
    version: 1,
    rev: 1,
    items: [
      { id: 'errors', span: 3 },
      { id: 'workers', span: 4 },
    ],
  });
  assert.ok(!WIDGETS.some((w) => w.id === 'resources'));
  assert.ok(!hiddenWidgets(l).some((w) => w.id === 'resources'));
});

test('sanitizeLayout drops the removed quick-actions widget from stored layouts', () => {
  const l = sanitizeLayout({
    version: 1,
    rev: 1,
    items: [
      { id: 'trend', span: 4 },
      { id: 'quick-actions', span: 2 },
      { id: 'alerts', span: 6 },
    ],
  });
  assert.deepEqual(l, {
    version: 1,
    rev: 1,
    items: [
      { id: 'trend', span: 4 },
      { id: 'alerts', span: 6 },
    ],
  });
  assert.ok(!WIDGETS.some((w) => w.id === 'quick-actions'));
  assert.ok(!hiddenWidgets(l).some((w) => w.id === 'quick-actions'));
});

test('sanitizeLayout keeps an empty layout and defaults unusable input', () => {
  assert.deepEqual(sanitizeLayout({ version: 1, rev: 1, items: [] }), { version: 1, rev: 1, items: [] });
  for (const bad of [null, undefined, 'x', 42, [], {}, { version: 2, items: [] }, { version: 1, items: 'x' }]) {
    assert.deepEqual(sanitizeLayout(bad), defaultLayout());
  }
});

test('moveWidget places before another widget or at the end, without mutating', () => {
  const l = fixed('kpis', 'active-tests', 'slo', 'latency', 'trend');
  const before = JSON.stringify(l);
  const a = moveWidget(l, 'latency', 'kpis');
  assert.equal(ids(a)[0], 'latency');
  assert.equal(ids(a).length, l.items.length);
  assert.equal(new Set(ids(a)).size, l.items.length);
  const b = moveWidget(l, 'kpis', null);
  assert.equal(ids(b).at(-1), 'kpis');
  const c = moveWidget(l, 'kpis', 'slo');
  assert.deepEqual(ids(c).slice(0, 3), ['active-tests', 'kpis', 'slo']);
  assert.equal(a.items.find((i) => i.id === 'latency').span, 6); // span travels with the widget
  assert.equal(JSON.stringify(l), before);
});

test('moveWidget ignores unknown ids and self moves', () => {
  const l = fixed('kpis', 'active-tests');
  assert.deepEqual(moveWidget(l, 'alerts', 'kpis'), l);
  assert.deepEqual(moveWidget(l, 'kpis', 'alerts'), l);
  assert.deepEqual(moveWidget(l, 'kpis', 'kpis'), l);
});

test('shiftWidget moves one step and stops at the edges', () => {
  const l = fixed('kpis', 'active-tests', 'slo', 'trend');
  assert.deepEqual(ids(shiftWidget(l, 'active-tests', -1)).slice(0, 2), ['active-tests', 'kpis']);
  assert.deepEqual(ids(shiftWidget(l, 'kpis', 1)).slice(0, 2), ['active-tests', 'kpis']);
  assert.deepEqual(shiftWidget(l, 'kpis', -1), l);
  assert.deepEqual(shiftWidget(l, 'trend', 1), l);
  assert.deepEqual(shiftWidget(l, 'alerts', 1), l);
  const s = shiftWidget(l, 'slo', 1);
  assert.equal(s.items.find((i) => i.id === 'slo').span, 4);
});

test('addWidget appends hidden widgets once with the default span', () => {
  const l = fixed('kpis');
  const a = addWidget(l, 'alerts');
  assert.deepEqual(a.items.at(-1), { id: 'alerts', span: 6 });
  assert.deepEqual(addWidget(a, 'alerts'), a);
  assert.deepEqual(addWidget(l, 'nope'), l);
  assert.equal(l.items.length, 1); // original untouched
});

test('removeWidget and hiddenWidgets keep WIDGETS order', () => {
  let l = fixed('kpis', 'active-tests', 'slo', 'trend');
  l = removeWidget(l, 'trend');
  l = removeWidget(l, 'kpis');
  assert.ok(!ids(l).includes('trend') && !ids(l).includes('kpis'));
  const hidden = hiddenWidgets(l).map((w) => w.id);
  assert.deepEqual(hidden, WIDGETS.map((w) => w.id).filter((id) => !ids(l).includes(id)));
  assert.deepEqual(removeWidget(l, 'trend'), l);
  let empty = l;
  for (const id of ids(l)) empty = removeWidget(empty, id);
  assert.deepEqual(empty.items, []);
  assert.equal(hiddenWidgets(empty).length, WIDGETS.length);
});

test('setWidgetSpan changes allowed spans only', () => {
  const l = fixed('kpis', 'latency');
  const a = setWidgetSpan(l, 'latency', 12);
  assert.equal(a.items.find((i) => i.id === 'latency').span, 12);
  assert.equal(l.items.find((i) => i.id === 'latency').span, 6);
  assert.deepEqual(setWidgetSpan(l, 'latency', 3), l);
  assert.deepEqual(setWidgetSpan(l, 'kpis', 6), l);
  assert.deepEqual(setWidgetSpan(l, 'alerts', 6), l); // not shown
});

test('load/save/reset survive missing storage', () => {
  const saved = globalThis.localStorage;
  try {
    delete globalThis.localStorage;
    assert.deepEqual(loadLayout(), defaultLayout());
    saveLayout(defaultLayout()); // must not throw
    assert.deepEqual(resetLayout(), defaultLayout());
  } finally {
    if (saved !== undefined) globalThis.localStorage = saved;
  }
});

test('load/save/reset round-trip through storage and cope with broken values', () => {
  withStorage((m) => {
    assert.deepEqual(loadLayout(), defaultLayout());
    const l = moveWidget(addWidget(defaultLayout(), 'alerts'), 'alerts', 'kpis');
    saveLayout(l);
    assert.ok(m.has(LAYOUT_KEY));
    assert.deepEqual(loadLayout(), l);
    saveLayout({ version: 1, rev: 1, items: [] });
    assert.deepEqual(loadLayout(), { version: 1, rev: 1, items: [] });
    m.set(LAYOUT_KEY, '{not json');
    assert.deepEqual(loadLayout(), defaultLayout());
    m.set(LAYOUT_KEY, JSON.stringify({ version: 1, rev: 1, items: [{ id: 'bogus', span: 3 }, { id: 'slo', span: 9 }] }));
    assert.deepEqual(loadLayout(), { version: 1, rev: 1, items: [{ id: 'slo', span: 4 }] });
    assert.deepEqual(resetLayout(), defaultLayout());
    assert.equal(m.has(LAYOUT_KEY), false);
  });
});

test('storage that throws never breaks load/save/reset', () => {
  const saved = globalThis.localStorage;
  try {
    const boom = () => {
      throw new Error('denied');
    };
    globalThis.localStorage = { getItem: boom, setItem: boom, removeItem: boom };
    assert.deepEqual(loadLayout(), defaultLayout());
    saveLayout(defaultLayout());
    assert.deepEqual(resetLayout(), defaultLayout());
  } finally {
    if (saved === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = saved;
  }
});

test('a layout saved before a default card existed gets that card once', () => {
  withStorage((m) => {
    // Saved by an older version: no `rev`, and no performance overview.
    m.set(LAYOUT_KEY, JSON.stringify({ version: 1, items: [{ id: 'kpis', span: 12 }, { id: 'active-tests', span: 12 }, { id: 'workers', span: 4 }] }));
    const l = loadLayout();
    assert.deepEqual(ids(l), ['kpis', 'active-tests', 'performance-overview', 'workers']); // at its catalog position
    assert.equal(l.items.find((i) => i.id === 'performance-overview').span, 12);
    assert.equal(l.rev, 1);
    // The user removes it: after saving, it stays away.
    saveLayout(removeWidget(l, 'performance-overview'));
    assert.deepEqual(ids(loadLayout()), ['kpis', 'active-tests', 'workers']);
  });
});

test('a layout that already caught up is left alone, and a fresh one starts at the current revision', () => {
  assert.equal(defaultLayout().rev, 1);
  const own = sanitizeLayout({ version: 1, rev: 1, items: [{ id: 'kpis', span: 12 }] });
  assert.deepEqual(ids(own), ['kpis']);
});
