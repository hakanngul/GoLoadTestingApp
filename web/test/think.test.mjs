// Tests for the think-time text of a step: "3s" or a random range "1s-5s" (src/lib/scenario.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseThink } from '../src/lib/scenario.ts';

test('a fixed think time', () => {
  assert.deepEqual(parseThink('3s'), { min: 3, max: 3 });
  assert.deepEqual(parseThink(' 500ms '), { min: 0.5, max: 0.5 });
  assert.deepEqual(parseThink('1m30s'), { min: 90, max: 90 });
  assert.deepEqual(parseThink('0'), { min: 0, max: 0 });
});

test('a range of think times', () => {
  assert.deepEqual(parseThink('1s-5s'), { min: 1, max: 5 });
  assert.deepEqual(parseThink('500ms-2s'), { min: 0.5, max: 2 });
  assert.deepEqual(parseThink('1m-1m30s'), { min: 60, max: 90 });
  assert.deepEqual(parseThink('0s-3s'), { min: 0, max: 3 });
});

test('invalid think times', () => {
  for (const bad of ['', '1-5', '5s-1s', '1s-', '-5s', 'abc', '1s to 5s', '1s-5']) {
    assert.equal(parseThink(bad), null, bad);
  }
});
