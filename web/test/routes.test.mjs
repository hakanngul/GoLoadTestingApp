// Tests for the legacy URL redirect table (src/lib/routes.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyRedirect } from '../src/lib/routes.ts';

test('moved pages redirect', () => {
  assert.equal(legacyRedirect('/dashboard', '', false), '/');
  assert.equal(legacyRedirect('/dashboard/', '', false), '/');
  assert.equal(legacyRedirect('/notifications', '', true), '/settings?tab=notifications');
  assert.equal(legacyRedirect('/users', '', true), '/settings?tab=users');
  assert.equal(legacyRedirect('/workers', '', true), '/settings?tab=workers');
});

test('the run report once called Reports 2, and the NewReports preview, redirect into Reports', () => {
  assert.equal(legacyRedirect('/reports2', '', true), '/run-report');
  assert.equal(legacyRedirect('/reports2/runs/abc', '', true), '/run-report/abc');
  assert.equal(legacyRedirect('/reports2/runs/abc', '?tab=diagnostics&slice=http5xx', false), '/run-report/abc?tab=diagnostics&slice=http5xx');
  assert.equal(legacyRedirect('/reports2/runs/abc/', '', true), '/run-report/abc');
  assert.equal(legacyRedirect('/newreports', '?days=7', true), '/reports?days=7');
  assert.equal(legacyRedirect('/newreports/tests/t1', '', true), '/reports/tests/t1');
  assert.equal(legacyRedirect('/newreports/runs/r1', '', true), '/runs/r1');
});

test('tokens go to Settings for admins and Account for the rest', () => {
  assert.equal(legacyRedirect('/tokens', '', true), '/settings?tab=tokens');
  assert.equal(legacyRedirect('/tokens', '', false), '/account');
});

test('unmoved paths are left alone', () => {
  for (const p of ['/', '/tests', '/tests/abc', '/runs', '/runs/1', '/suites', '/schedules', '/reports', '/reports/tests/t1', '/run-report', '/run-report/abc', '/settings', '/account', '/compare'])
    assert.equal(legacyRedirect(p, '', true), null, p);
});
