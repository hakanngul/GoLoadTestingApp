// Which Settings tabs each scope sees (src/lib/settingsTabs.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL_SETTINGS_TABS, pickSettingsTab, settingsTabs } from '../src/lib/settingsTabs.ts';

test('superadmins (admin scope) see every tab', () => {
  assert.deepEqual(settingsTabs('admin'), ALL_SETTINGS_TABS);
});

test('members (write scope) see tokens, auth profiles, environments and activity only', () => {
  assert.deepEqual(settingsTabs('write'), ['tokens', 'authProfiles', 'environments', 'activity']);
  for (const hidden of ['appearance', 'general', 'users', 'workers', 'notifications', 'cleanup']) {
    assert.ok(!settingsTabs('write').includes(hidden), hidden);
  }
});

test('read and run tokens get no Settings', () => {
  assert.deepEqual(settingsTabs('read'), []);
  assert.deepEqual(settingsTabs('run'), []);
});

test('a hidden ?tab= falls back to the first visible tab', () => {
  const member = settingsTabs('write');
  assert.equal(pickSettingsTab(member, 'cleanup'), 'tokens');
  assert.equal(pickSettingsTab(member, null), 'tokens');
  assert.equal(pickSettingsTab(member, 'activity'), 'activity');
  assert.equal(pickSettingsTab(ALL_SETTINGS_TABS, null), 'appearance');
  assert.equal(pickSettingsTab([], 'tokens'), undefined);
});
