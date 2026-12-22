// Tests for the chart axis helper (src/lib/format.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fmtCompact, niceAxis } from '../src/lib/format.ts';

test('niceAxis: round steps from zero to a round maximum', () => {
  assert.deepEqual(niceAxis(842), { max: 1000, ticks: [0, 250, 500, 750, 1000] });
  assert.deepEqual(niceAxis(3200), { max: 4000, ticks: [0, 1000, 2000, 3000, 4000] });
  assert.deepEqual(niceAxis(24), { max: 40, ticks: [0, 10, 20, 30, 40] });
  assert.deepEqual(niceAxis(8), { max: 8, ticks: [0, 2, 4, 6, 8] });
  assert.deepEqual(niceAxis(1000), { max: 1000, ticks: [0, 250, 500, 750, 1000] });
});

test('niceAxis: the maximum always covers the data', () => {
  for (const v of [0.3, 1, 3, 7.7, 99, 101, 5300, 123456]) {
    const a = niceAxis(v);
    assert.ok(a.max >= v, `${v} -> ${a.max}`);
    assert.equal(a.ticks.length, 5);
    assert.equal(a.ticks[0], 0);
    assert.equal(a.ticks[4], a.max);
  }
});

test('niceAxis: no data gives a usable axis', () => {
  for (const v of [0, -5, NaN, Infinity]) {
    const a = niceAxis(v);
    assert.ok(a.max > 0 && a.ticks.length === 5, String(v));
  }
});

test('fmtCompact: small numbers lose noise digits', () => {
  assert.equal(fmtCompact(696.92), '697');
  assert.equal(fmtCompact(42.37), '42.4');
  assert.equal(fmtCompact(3.456), '3.46');
  assert.equal(fmtCompact(0), '0');
  assert.equal(fmtCompact(1400), '1.4k');
  assert.equal(fmtCompact(99000), '99k');
});
