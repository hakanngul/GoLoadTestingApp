// Tests for the import/export helpers of Settings > Data cleanup (src/lib/importer.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MIN_PASSPHRASE,
  actionBadgeClass,
  actionLabel,
  appliedToast,
  canApply,
  hasWork,
  passphraseProblem,
  previewIsCurrent,
  previewKey,
  summaryText,
} from '../src/lib/importer.ts';

const file = { name: 'goload-export.zip', size: 1234, lastModified: 1700000000000 };
const choice = (over = {}) => ({ file, passphrase: '', onConflict: 'skip', ...over });
const report = (over = {}) => ({
  applied: false,
  summary: { create: 3, overwrite: 0, skip: 1, error: 0 },
  tests: [],
  auth_profiles: [],
  suites: [],
  schedules: [],
  environments: { action: 'skip' },
  warnings: [],
  ...over,
});

test('passphraseProblem: length first, then match', () => {
  assert.equal(MIN_PASSPHRASE, 8);
  assert.equal(passphraseProblem('', ''), 'short');
  assert.equal(passphraseProblem('1234567', '1234567'), 'short');
  assert.equal(passphraseProblem('12345678', '1234567'), 'mismatch');
  assert.equal(passphraseProblem('12345678', '12345678'), null);
});

test('previewKey: empty without a file, changes with every option', () => {
  assert.equal(previewKey(choice({ file: null })), '');
  const base = previewKey(choice());
  assert.notEqual(base, '');
  assert.equal(previewKey(choice()), base);
  assert.notEqual(previewKey(choice({ passphrase: 'secret-pass' })), base);
  assert.notEqual(previewKey(choice({ onConflict: 'overwrite' })), base);
  assert.notEqual(previewKey(choice({ file: { ...file, size: 1235 } })), base);
  assert.notEqual(previewKey(choice({ file: { ...file, name: 'other.zip' } })), base);
  assert.notEqual(previewKey(choice({ file: { ...file, lastModified: 1 } })), base);
});

test('previewIsCurrent / canApply: only the same file and options after a preview', () => {
  const key = previewKey(choice());
  assert.equal(previewIsCurrent(report(), key, choice()), true);
  assert.equal(canApply(report(), key, choice()), true);
  // changing an option invalidates the preview
  assert.equal(previewIsCurrent(report(), key, choice({ onConflict: 'overwrite' })), false);
  assert.equal(canApply(report(), key, choice({ passphrase: 'x' })), false);
  // no preview, no file, or an already applied report
  assert.equal(canApply(null, key, choice()), false);
  assert.equal(canApply(report(), previewKey(choice({ file: null })), choice({ file: null })), false);
  assert.equal(canApply(report({ applied: true }), key, choice()), false);
});

test('hasWork: needs something to create or overwrite, or environments to set', () => {
  assert.equal(hasWork(report()), true);
  const none = { create: 0, overwrite: 0, skip: 4, error: 1 };
  assert.equal(hasWork(report({ summary: none })), false);
  assert.equal(hasWork(report({ summary: { ...none, overwrite: 1 } })), true);
  assert.equal(hasWork(report({ summary: none, environments: { action: 'set' } })), true);
  assert.equal(canApply(report({ summary: none }), previewKey(choice()), choice()), false);
});

test('actionBadgeClass maps actions to the badge tones', () => {
  assert.equal(actionBadgeClass('create'), 'badge good');
  assert.equal(actionBadgeClass('set'), 'badge good');
  assert.equal(actionBadgeClass('overwrite'), 'badge warn');
  assert.equal(actionBadgeClass('error'), 'badge bad');
  assert.equal(actionBadgeClass('skip'), 'badge plain');
  assert.equal(actionBadgeClass('whatever'), 'badge plain');
});

test('actionLabel: known actions are translated, unknown ones kept', () => {
  assert.equal(actionLabel('create'), 'create');
  assert.equal(actionLabel('overwrite'), 'overwrite');
  assert.equal(actionLabel('mystery'), 'mystery');
});

test('summaryText: plan before apply, done after, zero counts left out', () => {
  const summary = { create: 168, overwrite: 2, skip: 1, error: 1 };
  assert.equal(summaryText({ applied: false, summary }), '168 to create, 2 to overwrite, 1 skipped, 1 error');
  assert.equal(summaryText({ applied: true, summary }), '168 created, 2 overwritten, 1 skipped, 1 error');
  assert.equal(summaryText({ applied: true, summary: { create: 5, overwrite: 0, skip: 0, error: 3 } }), '5 created, 3 errors');
  assert.equal(summaryText({ applied: false, summary: { create: 0, overwrite: 0, skip: 0, error: 0 } }), 'nothing');
  assert.equal(summaryText({ applied: false, summary: undefined }), 'nothing');
});

test('appliedToast names what was imported', () => {
  assert.equal(appliedToast(report({ applied: true })), 'Import finished: 3 created, 1 skipped.');
});
