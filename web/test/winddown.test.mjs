// Tests for the "finishing up" state of a live run (src/lib/winddown.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWindingDown } from '../src/lib/winddown.ts';

test('winding down: profile over, target 0, iterations still in flight', () => {
  assert.equal(isWindingDown('running', 304, 301, { target: 0, active: 163 }), true);
  assert.equal(isWindingDown('running', 300, 301, { target: 0, active: 12 }), true);
});

test('not winding down while the profile is still running', () => {
  assert.equal(isWindingDown('running', 120, 301, { target: 80, active: 80 }), false);
});

test('a target of 0 in the middle of a run (a pause stage) is not the end', () => {
  assert.equal(isWindingDown('running', 100, 301, { target: 0, active: 20 }), false);
});

test('nothing in flight, unknown length, no point or a finished run', () => {
  assert.equal(isWindingDown('running', 310, 301, { target: 0, active: 0 }), false);
  assert.equal(isWindingDown('running', 310, 0, { target: 0, active: 5 }), false);
  assert.equal(isWindingDown('running', 310, 301, undefined), false);
  assert.equal(isWindingDown('passed', 310, 301, { target: 0, active: 5 }), false);
});
