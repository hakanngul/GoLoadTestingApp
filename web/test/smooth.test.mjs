// Tests for the RPS smoothing helpers (src/lib/smooth.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peakOfMean, trailingMean } from '../src/lib/smooth.ts';

test('trailingMean averages the last values, fewer at the start', () => {
  assert.deepEqual(trailingMean([10, 20, 30, 40], 2), [10, 15, 25, 35]);
  assert.deepEqual(trailingMean([5], 5), [5]);
  assert.deepEqual(trailingMean([], 5), []);
  const m = trailingMean([1, 1, 1, 1, 1, 11], 5);
  assert.equal(m[5], 3); // (1+1+1+1+11) / 5
});

test('peakOfMean is the best average, not the best single value', () => {
  assert.equal(peakOfMean([10, 10, 10, 100, 10, 10, 10, 10], 5), 28);
  assert.equal(peakOfMean([10, 20], 5), 15);
  assert.equal(peakOfMean([], 5), 0);
  assert.equal(peakOfMean([3, 9, 4], 1), 9);
  assert.equal(peakOfMean([1, 2, 3, 4, 5, 6, 7], 5), 5);
});

test('the same values as the Go side (report.PeakMean)', () => {
  // internal/report/peakmean_test.go uses these cases.
  assert.equal(peakOfMean([10, 10, 10, 100, 10, 10, 10, 10], 5), 28);
  assert.equal(peakOfMean([50, 50, 50, 50, 50, 50], 5), 50);
});
