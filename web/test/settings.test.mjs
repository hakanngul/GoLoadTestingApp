// Tests for the Settings > General helpers (src/lib/settings.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowlistText, allowsAll, auditLabel, describeRetention, parseAllowlistInput, sameEntries } from '../src/lib/settings.ts';

test('parseAllowlistInput splits lines and commas and drops blanks', () => {
  assert.deepEqual(parseAllowlistInput('a.example.com\n *.b.example.com ,10.0.0.0/8\n\n'), ['a.example.com', '*.b.example.com', '10.0.0.0/8']);
  assert.deepEqual(parseAllowlistInput('  \n '), []);
});

test('allowlistText round-trips', () => {
  const e = ['a.example.com', '10.0.0.0/8'];
  assert.deepEqual(parseAllowlistInput(allowlistText(e)), e);
});

test('allowsAll only for a bare star', () => {
  assert.ok(allowsAll(['a.example.com', '*']));
  assert.ok(!allowsAll(['*.example.com']));
  assert.ok(!allowsAll([]));
});

test('sameEntries ignores order', () => {
  assert.ok(sameEntries(['a', 'b'], ['b', 'a']));
  assert.ok(!sameEntries(['a'], ['a', 'b']));
  assert.ok(!sameEntries(['a', 'b'], ['a', 'c']));
});

test('describeRetention / auditLabel', () => {
  assert.equal(describeRetention(''), 'Keep forever');
  assert.equal(describeRetention('90d'), 'Keep for 90d');
  assert.equal(auditLabel('setting.changed'), 'Setting changed');
  assert.equal(auditLabel('auth.login_succeeded'), 'Signed in');
  assert.equal(auditLabel('auth.login_failed'), 'Sign-in failed');
  assert.equal(auditLabel('auth.login_locked'), 'Sign-in blocked (locked)');
  assert.equal(auditLabel('something.new'), 'something.new');
});
