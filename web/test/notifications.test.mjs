// Tests for the notification-channel helpers (src/lib/notifications.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  channelToForm,
  describeEvents,
  emptyNotificationForm,
  formToRequest,
  toggleEvent,
  slackChannelError,
  slackTokenError,
  toggleRequest,
  urlError,
  validateForm,
} from '../src/lib/notifications.ts';

const channel = {
  id: 'c1',
  name: 'ops',
  kind: 'slack',
  url_masked: 'https://hooks.slack.com/…a1b2',
  events: ['run_finished'],
  only_failures: true,
  enabled: true,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

test('urlError requires https, allows http only for localhost', () => {
  assert.equal(urlError('https://hooks.slack.com/services/T/B/x'), '');
  assert.equal(urlError(' https://example.com/x '), '');
  assert.equal(urlError('http://localhost:18202/x'), '');
  assert.equal(urlError('http://127.0.0.1/x'), '');
  assert.notEqual(urlError('http://example.com/x'), '');
  assert.notEqual(urlError('ftp://example.com/x'), '');
  assert.notEqual(urlError('example.com/x'), '');
  assert.notEqual(urlError(''), '');
});

test('validateForm: URL is optional only when editing', () => {
  const f = { ...emptyNotificationForm(), name: 'ops' };
  assert.deepEqual(Object.keys(validateForm(f, false)), ['url']);
  assert.deepEqual(validateForm(f, true), {});
  assert.ok(validateForm({ ...f, url: 'http://example.com' }, true).url);
  assert.ok(validateForm({ ...f, name: '  ', url: 'https://x.test/y' }, false).name);
  assert.ok(validateForm({ ...f, name: 'x'.repeat(101), url: 'https://x.test/y' }, false).name);
  assert.ok(validateForm({ ...f, url: 'https://x.test/y', events: [] }, false).events);
  assert.deepEqual(validateForm({ ...f, url: 'https://x.test/y' }, false), {});
});

test('toggleEvent keeps canonical order', () => {
  assert.deepEqual(toggleEvent(['suite_finished'], 'run_finished'), ['run_finished', 'suite_finished']);
  assert.deepEqual(toggleEvent(['run_finished', 'suite_finished'], 'run_finished'), ['suite_finished']);
  assert.deepEqual(toggleEvent([], 'suite_finished'), ['suite_finished']);
});

test('describeEvents', () => {
  assert.equal(describeEvents(['suite_finished', 'run_finished']), 'Run finished, Suite finished');
  assert.equal(describeEvents([]), 'none');
});

test('channelToForm never carries a URL; formToRequest trims', () => {
  assert.equal(channelToForm(channel).url, '');
  assert.equal(channelToForm(channel).only_failures, true);
  const req = formToRequest({ ...channelToForm(channel), name: ' ops ', url: ' https://x.test/y ' });
  assert.equal(req.name, 'ops');
  assert.equal(req.url, 'https://x.test/y');
});

test('toggleRequest flips enabled and sends no URL', () => {
  const req = toggleRequest(channel);
  assert.equal(req.enabled, false);
  assert.equal(req.url, '');
  assert.deepEqual(req.events, ['run_finished']);
});

const appChannel = { ...channel, id: 'c2', kind: 'slack_app', url_masked: 'xoxb-…ab12', slack_channel: 'C0123ABCDEF' };

test('slack app: channel id and token checks', () => {
  assert.equal(slackChannelError('C0123ABCDEF'), '');
  assert.equal(slackChannelError(' G0123ABC '), '');
  assert.notEqual(slackChannelError('#general'), '');
  assert.notEqual(slackChannelError('c0123abcdef'), '');
  assert.equal(slackTokenError('xoxb-1111-2222-abcdefGHIJ'), '');
  assert.notEqual(slackTokenError('https://hooks.slack.com/services/x'), '');
  assert.notEqual(slackTokenError('xoxb-short'), '');
});

test('validateForm: slack app needs channel and token; token kept only for the same kind', () => {
  const f = { ...emptyNotificationForm(), name: 'load', kind: 'slack_app', slack_channel: 'C0123ABCDEF' };
  assert.deepEqual(Object.keys(validateForm(f, false)), ['slack_token']);
  assert.deepEqual(validateForm(f, true, 'slack_app'), {});
  assert.deepEqual(Object.keys(validateForm(f, true, 'slack')), ['slack_token']);
  assert.ok(validateForm({ ...f, slack_channel: '#x', slack_token: 'xoxb-1111-2222-abcdefGHIJ' }, false).slack_channel);
  // switching an app channel to a webhook needs a URL again
  assert.deepEqual(Object.keys(validateForm({ ...f, kind: 'slack' }, true, 'slack_app')), ['url']);
});

test('slack app form and requests carry channel and token but no URL', () => {
  const form = channelToForm(appChannel);
  assert.equal(form.slack_channel, 'C0123ABCDEF');
  assert.equal(form.slack_token, '');
  const req = formToRequest({ ...form, slack_token: ' xoxb-1111-2222-abcdefGHIJ ', url: 'https://ignored.test' });
  assert.equal(req.url, '');
  assert.equal(req.slack_token, 'xoxb-1111-2222-abcdefGHIJ');
  assert.equal(req.slack_channel, 'C0123ABCDEF');
  const tog = toggleRequest(appChannel);
  assert.equal(tog.slack_channel, 'C0123ABCDEF');
  assert.equal(tog.slack_token, undefined);
  assert.equal(formToRequest(channelToForm(channel)).slack_token, undefined);
});
