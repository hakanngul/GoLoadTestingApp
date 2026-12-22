// Tests for the environment helpers (src/lib/environments.ts): the table
// edits (rows are keys, columns environments), cell validation, the body of
// the PUT, and the check of a test against an environment before a run
// (mirrors internal/environ.Apply).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ENV_KEY_RE,
  NO_ENV_PROBLEMS,
  addVariable,
  applyEnvForm,
  baseValueEdits,
  cellKey,
  checkEnvironment,
  cloneConfig,
  deleteBlock,
  deleteVariable,
  emptyEnvForm,
  emptyVarForm,
  envCheckOk,
  envLabel,
  envRef,
  envRefsIn,
  envToForm,
  expandEnvRefs,
  formToVar,
  hostOf,
  isDirty,
  leadingEnvKey,
  originProblem,
  parseOrigin,
  replaceBasePart,
  replaceOrigin,
  resolveForEnv,
  scenarioTargets,
  setValue,
  toPutBody,
  updateVariable,
  urlChips,
  validateCells,
  validateEnvForm,
  validateVarForm,
  withoutEnv,
  wsForm,
} from '../src/lib/environments.ts';

const cfg = () => ({
  version: 2,
  default: 'stage',
  stored: true,
  updated_at: '2026-01-01T00:00:00Z',
  variables: [
    { key: 'api', type: 'url', description: 'Member API' },
    { key: 'web', type: 'url' },
    { key: 'member', type: 'profile' },
    { key: 'lang', type: 'text' },
  ],
  environments: [
    {
      name: 'stage',
      label: 'Stage',
      enabled: true,
      base: true,
      values: {
        api: 'https://api.stage.example.com',
        web: 'https://www.stage.example.com',
        member: 'example-stage-member',
        lang: 'de',
      },
      hosts: [],
      profiles: [],
    },
    {
      name: 'dev',
      label: 'Dev (dev)',
      enabled: true,
      values: { api: 'https://api.dev.example.com', web: 'https://www.dev.example.com', lang: 'en' },
      hosts: [{ from: 'https://api.stage.example.com', to: 'https://api.dev.example.com' }],
      profiles: [],
    },
    { name: 'prod', enabled: false, values: {}, hosts: [], profiles: [] },
  ],
});
const env = (c, name) => c.environments.find((e) => e.name === name);

const yamlOf = (base, steps = [], auth = '') => `name: t
target:
  base_url: ${base}
${auth}steps:
${steps.map((p) => `  - name: s\n    path: ${p}\n`).join('')}`;

// ---------- origins ----------

test('parseOrigin accepts scheme://host[:port] and normalizes it', () => {
  assert.deepEqual(parseOrigin('https://API.stage.example.com'), { origin: 'https://api.stage.example.com' });
  assert.deepEqual(parseOrigin(' http://Localhost:8080/ '), { origin: 'http://localhost:8080' });
  assert.deepEqual(parseOrigin('https://[::1]:8443'), { origin: 'https://[::1]:8443' });
});

test('parseOrigin rejects what the server rejects', () => {
  assert.deepEqual(parseOrigin(''), { error: 'invalid' });
  assert.deepEqual(parseOrigin('api.stage.example.com'), { error: 'invalid' });
  assert.deepEqual(parseOrigin('https://'), { error: 'invalid' });
  assert.deepEqual(parseOrigin('https://a b.de'), { error: 'invalid' });
  assert.deepEqual(parseOrigin('ftp://files.example.com'), { error: 'scheme' });
  assert.deepEqual(parseOrigin('ws://x.example.com'), { error: 'scheme' });
  assert.deepEqual(parseOrigin('https://x.example.com/api'), { error: 'extra' });
  assert.deepEqual(parseOrigin('https://x.example.com?a=1'), { error: 'extra' });
  assert.deepEqual(parseOrigin('https://x.example.com#top'), { error: 'extra' });
  assert.deepEqual(parseOrigin('https://user:pw@x.example.com'), { error: 'extra' });
  assert.deepEqual(parseOrigin('{{env.api}}'), { error: 'invalid' });
});

test('originProblem is null for a valid origin and a text otherwise', () => {
  assert.equal(originProblem('https://api.example.com'), null);
  assert.match(originProblem('https://api.example.com/v1'), /path|host/i);
  assert.match(originProblem('nope'), /URL|https/);
});

test('wsForm follows the scheme', () => {
  assert.equal(wsForm('https://a.de'), 'wss://a.de');
  assert.equal(wsForm('http://a.de:8080'), 'ws://a.de:8080');
  assert.equal(wsForm('ftp://a.de'), 'ftp://a.de');
});

test('hostOf lower-cases, keeps the port, skips templates', () => {
  assert.equal(hostOf('https://API.Example.com:8443/x?y=1'), 'api.example.com:8443');
  assert.equal(hostOf('wss://live.example.com/socket'), 'live.example.com');
  assert.equal(hostOf('https://u:p@example.com/'), 'example.com');
  assert.equal(hostOf('/relative/path'), '');
  assert.equal(hostOf('https://{{host}}/x'), '');
  assert.equal(hostOf('{{env.api}}/x'), '');
});

test('replaceOrigin replaces whole origins only, case-insensitively', () => {
  assert.equal(replaceOrigin('https://api.x.de/a?b', 'https://api.x.de', 'https://api.y.de'), 'https://api.y.de/a?b');
  assert.equal(replaceOrigin('HTTPS://API.X.DE/a', 'https://api.x.de', 'https://api.y.de'), 'https://api.y.de/a');
  assert.equal(replaceOrigin('https://api.x.dev/a', 'https://api.x.de', 'https://api.y.de'), 'https://api.x.dev/a');
  assert.equal(replaceOrigin('https://api.x.de:8443/a', 'https://api.x.de', 'https://api.y.de'), 'https://api.x.de:8443/a');
  assert.equal(replaceOrigin('a https://api.x.de b https://api.x.de/c', 'https://api.x.de', 'H'), 'a H b H/c');
});

test('scenarioTargets: base_url, absolute step paths only, auth.profile', () => {
  const y = yamlOf('https://api.stage.example.com/v1', ['/me', 'https://www.stage.example.com/home', 'wss://live.stage.example.com/ws', '"{{url}}"'], 'auth:\n  profile: example-stage-member\n');
  assert.deepEqual(scenarioTargets(y), {
    urls: ['https://api.stage.example.com/v1', 'https://www.stage.example.com/home', 'wss://live.stage.example.com/ws'],
    profile: 'example-stage-member',
  });
  assert.deepEqual(scenarioTargets(yamlOf('https://a.de')), { urls: ['https://a.de'], profile: '' });
  assert.equal(scenarioTargets('::: not yaml: ['), null);
  assert.equal(scenarioTargets('- a\n- b\n'), null);
});

test('envRefsIn finds {{env.KEY}} once per key', () => {
  assert.deepEqual(envRefsIn('{{env.api}}/x?l={{ env.lang }}&m={{env.api}} {{token}}'), ['api', 'lang']);
  assert.deepEqual(envRefsIn('{{username}}'), []);
  assert.equal(envRef('api'), '{{env.api}}');
});

// ---------- table edits ----------

test('setValue sets a cell and an empty text removes it; the input is not changed', () => {
  const c = cfg();
  const n = setValue(c, 'dev', 'member', 'example-dev-member');
  assert.equal(env(n, 'dev').values.member, 'example-dev-member');
  assert.equal(env(c, 'dev').values.member, undefined);
  const gone = setValue(n, 'dev', 'lang', '');
  assert.ok(!('lang' in env(gone, 'dev').values));
  assert.equal(env(gone, 'stage').values.lang, 'de', 'other environments keep their value');
});

test('addVariable appends a row without values and trims it', () => {
  const n = addVariable(cfg(), { key: ' payment ', type: 'profile', description: ' Payment account ' });
  assert.deepEqual(n.variables.at(-1), { key: 'payment', type: 'profile', description: 'Payment account' });
  assert.ok(n.environments.every((e) => !('payment' in e.values)));
  assert.deepEqual(addVariable(cfg(), { key: 'k', type: 'text', description: ' ' }).variables.at(-1), { key: 'k', type: 'text' });
});

test('updateVariable renames the key in every environment and keeps the position', () => {
  const c = cfg();
  const n = updateVariable(c, 'api', { key: 'member_api', type: 'url', description: 'Member API' });
  assert.deepEqual(n.variables.map((v) => v.key), ['member_api', 'web', 'member', 'lang']);
  assert.equal(env(n, 'stage').values.member_api, 'https://api.stage.example.com');
  assert.equal(env(n, 'dev').values.member_api, 'https://api.dev.example.com');
  assert.ok(n.environments.every((e) => !('api' in e.values)));
  assert.deepEqual(env(n, 'prod').values, {}, 'environments without a value stay empty');
  assert.equal(env(c, 'stage').values.api, 'https://api.stage.example.com', 'the input is not changed');
  // Same key: only type / description change, values stay.
  const t = updateVariable(c, 'lang', { key: 'lang', type: 'text', description: 'UI language' });
  assert.equal(t.variables[3].description, 'UI language');
  assert.equal(env(t, 'dev').values.lang, 'en');
});

test('deleteVariable removes the row and its values everywhere', () => {
  const n = deleteVariable(cfg(), 'web');
  assert.deepEqual(n.variables.map((v) => v.key), ['api', 'member', 'lang']);
  assert.ok(n.environments.every((e) => !('web' in e.values)));
  assert.equal(env(n, 'dev').values.api, 'https://api.dev.example.com');
});

test('applyEnvForm adds a column; copyFrom pre-fills it with a copy of the values', () => {
  const c = cfg();
  const form = { ...emptyEnvForm(), name: ' qa ', label: ' QA ', description: 'QA box', copyFrom: 'dev' };
  const n = applyEnvForm(c, form);
  assert.deepEqual(n.environments.map((e) => e.name), ['stage', 'dev', 'prod', 'qa']);
  const qa = env(n, 'qa');
  assert.deepEqual(qa.values, env(c, 'dev').values);
  assert.notEqual(qa.values, env(c, 'dev').values, 'a copy, not the same object');
  assert.equal(qa.label, 'QA');
  assert.equal(qa.description, 'QA box');
  assert.equal(qa.enabled, true);
  assert.equal(qa.base, undefined);
  assert.equal(n.default, 'stage');
  // Without copyFrom the column starts empty; makeDefault makes it the default.
  const empty = applyEnvForm(c, { ...emptyEnvForm(), name: 'qa', makeDefault: true });
  assert.deepEqual(env(empty, 'qa').values, {});
  assert.equal(empty.default, 'qa');
  assert.equal(c.environments.length, 3, 'the input is not changed');
});

test('applyEnvForm on an existing environment edits label, description, enabled', () => {
  const c = cfg();
  const n = applyEnvForm(c, { ...envToForm(env(c, 'dev'), false), label: '', description: 'Dev box', enabled: false });
  const dev = env(n, 'dev');
  assert.equal(dev.label, undefined);
  assert.equal(dev.description, 'Dev box');
  assert.equal(dev.enabled, false);
  assert.deepEqual(dev.values, env(c, 'dev').values, 'values stay');
  // The base cannot be disabled.
  const b = applyEnvForm(c, { ...envToForm(env(c, 'stage'), true), enabled: false });
  assert.equal(env(b, 'stage').enabled, true);
});

test('envLabel, deleteBlock, withoutEnv', () => {
  assert.equal(envLabel({ name: 'dev', label: ' Dev (dev) ' }), 'Dev (dev)');
  assert.equal(envLabel({ name: 'dev' }), 'dev');
  const c = cfg();
  assert.equal(deleteBlock(c, 'stage'), 'base');
  assert.equal(deleteBlock(c, 'dev'), null);
  assert.equal(deleteBlock({ ...c, default: 'dev' }, 'dev'), 'default');
  assert.equal(deleteBlock({ ...c, environments: [c.environments[1]] }, 'dev'), 'last');
  assert.deepEqual(withoutEnv(c, 'prod').environments.map((e) => e.name), ['stage', 'dev']);
});

// ---------- the body of the PUT ----------

test('toPutBody drops hosts and profiles, empty values and values of unknown keys', () => {
  const c = cfg();
  env(c, 'dev').values.member = '   ';
  env(c, 'dev').values.ghost = 'x';
  env(c, 'dev').profiles = [{ from: 'a', to: 'b' }];
  const body = toPutBody(c);
  assert.equal(body.version, 2);
  assert.equal(body.default, 'stage');
  assert.deepEqual(Object.keys(body).sort(), ['default', 'environments', 'variables', 'version']);
  for (const e of body.environments) {
    assert.ok(!('hosts' in e) && !('profiles' in e), `${e.name} has no derived fields`);
  }
  assert.deepEqual(body.environments[1], {
    name: 'dev',
    label: 'Dev (dev)',
    enabled: true,
    values: { api: 'https://api.dev.example.com', web: 'https://www.dev.example.com', lang: 'en' },
  });
  assert.equal(body.environments[0].base, true);
  assert.deepEqual(body.environments[2], { name: 'prod', enabled: false, values: {} });
  assert.deepEqual(body.variables[0], { key: 'api', type: 'url', description: 'Member API' });
  assert.ok(!('stored' in body) && !('updated_at' in body));
});

test('isDirty ignores derived fields and ordering noise, sees real edits', () => {
  const saved = cfg();
  const draft = cloneConfig(saved);
  assert.equal(isDirty(saved, draft), false);
  draft.environments[1].hosts = [];
  draft.environments[1].values = { lang: 'en', web: 'https://www.dev.example.com', api: 'https://api.dev.example.com' };
  assert.equal(isDirty(saved, draft), false);
  assert.equal(isDirty(saved, setValue(draft, 'dev', 'lang', 'tr')), true);
  assert.equal(isDirty(saved, setValue(draft, 'dev', 'lang', '')), true);
  assert.equal(isDirty(saved, { ...draft, default: 'dev' }), true);
  assert.equal(isDirty(saved, addVariable(draft, { key: 'x', type: 'text' })), true);
  // Typing a value and erasing it again is no change.
  assert.equal(isDirty(saved, setValue(setValue(draft, 'prod', 'lang', 'x'), 'prod', 'lang', '')), false);
});

test('baseValueEdits lists keys whose existing base value changed', () => {
  const saved = cfg();
  assert.deepEqual(baseValueEdits(saved, cloneConfig(saved)), []);
  let d = setValue(cloneConfig(saved), 'stage', 'api', 'https://api2.stage.example.com');
  d = setValue(d, 'stage', 'lang', '');
  assert.deepEqual(baseValueEdits(saved, d), ['api', 'lang']);
  // Editing another environment, or adding a base value that did not exist, is not a base edit.
  assert.deepEqual(baseValueEdits(saved, setValue(cloneConfig(saved), 'dev', 'api', 'https://x.de')), []);
  const withNew = addVariable(saved, { key: 'extra', type: 'url' });
  assert.deepEqual(baseValueEdits(saved, setValue(withNew, 'stage', 'extra', 'https://e.stage.de')), []);
});

// ---------- validation ----------

test('validateVarForm: key regex, duplicates, description', () => {
  const keys = ['api', 'web'];
  const ok = (key, oldKey) => validateVarForm({ ...emptyVarForm('url'), key }, { keys, oldKey });
  assert.deepEqual(ok('gateway'), {});
  assert.deepEqual(ok('customer_internal'), {});
  assert.deepEqual(ok('a-b_9'), {});
  assert.ok(ok('').key);
  assert.ok(ok('1api').key, 'starts with a letter');
  assert.ok(ok('_api').key);
  assert.ok(ok('a b').key);
  assert.ok(ok('a.b').key);
  assert.ok(ok('ü').key);
  assert.ok(ok('a'.repeat(61)).key);
  assert.deepEqual(ok('a'.repeat(60)), {});
  assert.ok(ok('api').key, 'already used');
  assert.deepEqual(ok('api', 'api'), {}, 'the key of the row being edited is free');
  assert.ok(ok('web', 'api').key, 'another row\'s key is not');
  assert.ok(validateVarForm({ ...emptyVarForm('text'), key: 'k', description: 'x'.repeat(501) }, { keys }).description);
  assert.ok(ENV_KEY_RE.test('Lang'));
  assert.deepEqual(formToVar({ key: ' k ', type: 'text', description: ' d ' }), { key: 'k', type: 'text', description: 'd' });
});

test('validateEnvForm: name, label length, disabled default', () => {
  const ctx = { isNew: true, base: false, otherNames: ['stage', 'dev'] };
  const form = (name) => ({ ...emptyEnvForm(), name });
  assert.deepEqual(validateEnvForm(form('finance'), ctx), {});
  assert.ok(validateEnvForm(form(''), ctx).name);
  assert.ok(validateEnvForm(form('Finance'), ctx).name);
  assert.ok(validateEnvForm(form('-x'), ctx).name);
  assert.ok(validateEnvForm(form('a'.repeat(41)), ctx).name);
  assert.ok(validateEnvForm(form('dev'), ctx).name);
  // The name of an existing environment is not checked (it is fixed).
  assert.deepEqual(validateEnvForm(form('dev'), { ...ctx, isNew: false, otherNames: ['stage'] }), {});
  assert.ok(validateEnvForm({ ...form('qa'), label: 'x'.repeat(101) }, ctx).label);
  assert.ok(validateEnvForm({ ...form('qa'), enabled: false, makeDefault: true }, ctx).default);
  assert.deepEqual(validateEnvForm({ ...form('qa'), enabled: false }, ctx), {});
});

test('validateCells: url must be an origin', () => {
  const c = cfg();
  assert.deepEqual(validateCells(c), {});
  let n = setValue(c, 'dev', 'api', 'https://api.dev.example.com/v1');
  n = setValue(n, 'prod', 'web', 'www.prod.de');
  n = setValue(n, 'prod', 'api', 'ftp://x.de');
  const p = validateCells(n);
  assert.deepEqual(Object.keys(p).sort(), [cellKey('dev', 'api'), cellKey('prod', 'api'), cellKey('prod', 'web')].sort());
  assert.ok(p[cellKey('dev', 'api')]);
  // Origins with a trailing slash, upper case or a port are fine; empty cells are fine.
  n = setValue(c, 'dev', 'api', ' HTTPS://API.dev.de:8443/ ');
  n = setValue(n, 'prod', 'api', '');
  assert.deepEqual(validateCells(n), {});
});

test('validateCells: profile and text values are free text; text has a length limit', () => {
  let n = setValue(cfg(), 'dev', 'member', 'any profile name');
  n = setValue(n, 'dev', 'lang', 'x'.repeat(2000));
  assert.deepEqual(validateCells(n), {});
  n = setValue(n, 'dev', 'lang', 'x'.repeat(2001));
  assert.deepEqual(Object.keys(validateCells(n)), [cellKey('dev', 'lang')]);
});

test('validateCells: in the base environment two urls (or two profiles) must differ', () => {
  let n = setValue(cfg(), 'stage', 'web', 'https://API.stage.example.com/');
  let p = validateCells(n);
  assert.deepEqual(Object.keys(p), [cellKey('stage', 'web')], 'the later row is flagged, as the server does');
  assert.match(p[cellKey('stage', 'web')], /api/, 'names the other key');

  n = addVariable(cfg(), { key: 'admin', type: 'profile' });
  n = setValue(n, 'stage', 'admin', 'example-stage-member');
  p = validateCells(n);
  assert.deepEqual(Object.keys(p), [cellKey('stage', 'admin')]);

  // Other environments may share values; text variables may too.
  n = setValue(cfg(), 'dev', 'web', 'https://api.dev.example.com');
  assert.deepEqual(validateCells(n), {});
  n = addVariable(cfg(), { key: 'lang2', type: 'text' });
  n = setValue(n, 'stage', 'lang2', 'de');
  assert.deepEqual(validateCells(n), {});
  // A url and a profile with the same text are not duplicates of each other.
  n = addVariable(cfg(), { key: 'p2', type: 'profile' });
  assert.deepEqual(validateCells(setValue(n, 'stage', 'p2', 'https://api.stage.example.com')), {});
});

// ---------- the chips of the editors ----------

test('urlChips lists the url variables with the base value', () => {
  assert.deepEqual(urlChips(cfg()), [
    { key: 'api', ref: '{{env.api}}', value: 'https://api.stage.example.com', description: 'Member API' },
    { key: 'web', ref: '{{env.web}}', value: 'https://www.stage.example.com', description: '' },
  ]);
  assert.deepEqual(urlChips(undefined), []);
});

test('replaceBasePart puts the ref in place of the base part and keeps the path', () => {
  const r = '{{env.api}}';
  assert.equal(replaceBasePart('', r), r);
  assert.equal(replaceBasePart('https://api.stage.example.com/v1/x?a=1', r), '{{env.api}}/v1/x?a=1');
  assert.equal(replaceBasePart('https://api.stage.example.com', r), r);
  assert.equal(replaceBasePart('http://localhost:8080/p', r), '{{env.api}}/p');
  assert.equal(replaceBasePart('{{env.web}}/home', r), '{{env.api}}/home');
  assert.equal(replaceBasePart('{{ env.web }}/home', r), '{{env.api}}/home');
  assert.equal(replaceBasePart('/v1/x', r), '{{env.api}}/v1/x');
  assert.equal(replaceBasePart('api.example.com/v1', r), '{{env.api}}/v1');
  assert.equal(replaceBasePart('https://api.x.de/api', '{{env.web}}'), '{{env.web}}/api');
  assert.equal(leadingEnvKey('{{env.web}}/home'), 'web');
  assert.equal(leadingEnvKey('{{ env.web }}'), 'web');
  assert.equal(leadingEnvKey('https://x.de/{{env.web}}'), '');
});

// ---------- the check before a run ----------

test('base environment: only {{env.KEY}} references are checked', () => {
  const c = cfg();
  const stage = env(c, 'stage');
  const y = yamlOf('https://anything.example.com', ['https://other.example.com/x'], 'auth:\n  profile: whatever\n');
  assert.deepEqual(checkEnvironment(y, c, stage), NO_ENV_PROBLEMS);
  assert.ok(envCheckOk(checkEnvironment(y, c, stage)));
  const refs = yamlOf('"{{env.api}}"', ['/a?l={{env.lang}}', '/b?x={{env.nope}}']);
  assert.deepEqual(checkEnvironment(refs, c, stage), { ...NO_ENV_PROBLEMS, unknownRefs: ['nope'] });
  // A variable without a value in the base environment.
  const c2 = setValue(c, 'stage', 'lang', '');
  assert.deepEqual(checkEnvironment(refs, c2, env(c2, 'stage')).missingRefs, ['lang']);
});

test('(a) {{env.KEY}} with an unknown key or no value in the chosen environment', () => {
  const c = cfg();
  const dev = env(c, 'dev');
  const y = yamlOf('"{{env.api}}"', ['/x?l={{env.lang}}&t={{env.nope}}&m={{env.member}}']);
  const r = checkEnvironment(y, c, dev);
  assert.deepEqual(r.unknownRefs, ['nope']);
  assert.deepEqual(r.missingRefs, ['member'], 'member has no value in dev');
  assert.deepEqual(r.unmappedHosts, []);
  assert.ok(!envCheckOk(r));
  // Refs in a key position or in a comment are not references (values only).
  assert.deepEqual(checkEnvironment('name: t # {{env.nope}}\ntarget:\n  base_url: https://api.dev.example.com\nsteps: []\n', c, dev).unknownRefs, []);
});

test('(b) base addresses written in the test map to the environment\'s; others are reported', () => {
  const c = cfg();
  const dev = env(c, 'dev');
  const ok = yamlOf('https://api.stage.example.com', ['/me', 'https://www.stage.example.com/home']);
  assert.deepEqual(checkEnvironment(ok, c, dev), NO_ENV_PROBLEMS);
  // A reference resolves to dev's own address.
  assert.deepEqual(checkEnvironment(yamlOf('"{{env.api}}"', ['/me', '{{env.web}}/home']), c, dev), NO_ENV_PROBLEMS);
  // An address of dev itself passes.
  assert.deepEqual(checkEnvironment(yamlOf('https://api.dev.example.com', ['/me']), c, dev).unmappedHosts, []);
  // Unknown hosts are listed once, sorted, lower-case.
  const y = yamlOf('https://Gateway.stage.example.com', ['https://catalog.stage.example.com/a', 'https://gateway.stage.example.com/b', 'https://api.stage.example.com/c']);
  assert.deepEqual(checkEnvironment(y, c, dev).unmappedHosts, ['gateway.stage.example.com', 'catalog.stage.example.com']);
});

test('(b) matching is case-insensitive, port-aware and scheme-aware; ws follows the https mapping', () => {
  const c = cfg();
  const dev = env(c, 'dev');
  assert.deepEqual(checkEnvironment(yamlOf('https://API.STAGE.example.com/x'), c, dev).unmappedHosts, []);
  assert.deepEqual(checkEnvironment(yamlOf('https://api.stage.example.com:8443'), c, dev).unmappedHosts, ['api.stage.example.com:8443']);
  assert.deepEqual(checkEnvironment(yamlOf('http://api.stage.example.com/x'), c, dev).unmappedHosts, ['api.stage.example.com']);
  assert.deepEqual(checkEnvironment(yamlOf('https://api.stage.example.com', ['wss://api.stage.example.com/socket']), c, dev).unmappedHosts, []);
  assert.deepEqual(checkEnvironment(yamlOf('https://api.stage.example.com', ['ws://api.stage.example.com/socket']), c, dev).unmappedHosts, ['api.stage.example.com']);
  // A port in both values.
  let p = setValue(c, 'stage', 'api', 'https://api.stage.example.com:8443');
  p = setValue(p, 'dev', 'api', 'https://api.dev.example.com:8443');
  assert.deepEqual(checkEnvironment(yamlOf('https://api.stage.example.com:8443/x'), p, env(p, 'dev')).unmappedHosts, []);
  assert.deepEqual(checkEnvironment(yamlOf('https://api.stage.example.com/x'), p, env(p, 'dev')).unmappedHosts, ['api.stage.example.com']);
});

test('(b) a base address with no value in the environment is reported; template hosts are not checked', () => {
  const c = cfg();
  const prod = env(c, 'prod');
  assert.deepEqual(checkEnvironment(yamlOf('https://api.stage.example.com'), c, prod).unmappedHosts, ['api.stage.example.com']);
  assert.deepEqual(checkEnvironment(yamlOf('"{{base}}"', ['/a', '"{{url}}"']), c, env(c, 'dev')), NO_ENV_PROBLEMS);
});

test('(c) auth.profile: own or mapped is fine, anything else is reported', () => {
  let c = setValue(cfg(), 'dev', 'member', 'example-dev-member');
  const dev = env(c, 'dev');
  const y = (p) => yamlOf('https://api.stage.example.com', [], p ? `auth:\n  profile: ${p}\n` : '');
  assert.equal(checkEnvironment(y('example-stage-member'), c, dev).unmappedProfile, '', 'base name maps to the dev profile');
  assert.equal(checkEnvironment(y('example-dev-member'), c, dev).unmappedProfile, '', 'already dev\'s own');
  assert.equal(checkEnvironment(y('example-stage-admin'), c, dev).unmappedProfile, 'example-stage-admin');
  assert.equal(checkEnvironment(y(''), c, dev).unmappedProfile, '');
  assert.equal(checkEnvironment(y('Example-Stage-Member'), c, dev).unmappedProfile, 'Example-Stage-Member', 'exact, case-sensitive');
  // dev has no profile value yet: the base profile cannot be mapped.
  c = cfg();
  assert.equal(checkEnvironment(y('example-stage-member'), c, env(c, 'dev')).unmappedProfile, 'example-stage-member');
  // A profile written as a reference resolves through the environment's value.
  const viaRef = yamlOf('https://api.stage.example.com', [], 'auth:\n  profile: "{{env.member}}"\n');
  assert.deepEqual(checkEnvironment(viaRef, cfg(), env(cfg(), 'dev')).missingRefs, ['member']);
  assert.equal(checkEnvironment(viaRef, cfg(), env(cfg(), 'dev')).unmappedProfile, '', 'an unresolved reference is not a profile name');
  assert.deepEqual(checkEnvironment(viaRef, c = setValue(cfg(), 'dev', 'member', 'p-dev'), env(c, 'dev')), NO_ENV_PROBLEMS);
});

test('all three kinds of problem are reported together; a test that is not YAML is not checked', () => {
  const c = cfg();
  const y = yamlOf('https://gateway.stage.example.com', ['/x?l={{env.nope}}'], 'auth:\n  profile: p\n');
  assert.deepEqual(checkEnvironment(y, c, env(c, 'dev')), {
    unknownRefs: ['nope'],
    missingRefs: [],
    unmappedHosts: ['gateway.stage.example.com'],
    unmappedProfile: 'p',
  });
  assert.deepEqual(checkEnvironment('::: not yaml: [', c, env(c, 'dev')), NO_ENV_PROBLEMS);
  assert.deepEqual(checkEnvironment('- a\n- b\n', c, env(c, 'dev')), NO_ENV_PROBLEMS);
});

test('the check works on the locally upgraded config without profile rows (8 url variables only)', () => {
  const c = cfg();
  c.variables = c.variables.filter((v) => v.type === 'url');
  const dev = env(c, 'dev');
  const y = yamlOf('https://api.stage.example.com', ['/me'], 'auth:\n  profile: example-stage-member\n');
  assert.equal(checkEnvironment(y, c, dev).unmappedProfile, 'example-stage-member');
  assert.deepEqual(checkEnvironment(y, c, dev).unmappedHosts, []);
});

test('(c) an auth profile with a variant for the environment is fine; without one (and not mapped) it is reported', () => {
  const c = cfg();
  const dev = env(c, 'dev');
  const y = yamlOf('https://api.stage.example.com', [], 'auth:\n  profile: example-stage-admin\n');
  const profiles = [
    { name: 'example-stage-admin', environments: { dev: { accounts: [{ username: 'a', password: '***' }], secret_vars: {} } } },
    { name: 'other', environments: { prod: { accounts: [{ username: 'a', password: '***' }], secret_vars: {} } } },
    { name: 'plain' },
  ];
  assert.equal(checkEnvironment(y, c, dev, profiles).unmappedProfile, '', 'variant for dev');
  assert.equal(checkEnvironment(y, c, env(c, 'prod'), profiles).unmappedProfile, 'example-stage-admin', 'variant is for dev only');
  const other = yamlOf('https://api.stage.example.com', [], 'auth:\n  profile: other\n');
  assert.equal(checkEnvironment(other, c, dev, profiles).unmappedProfile, 'other');
  const plain = yamlOf('https://api.stage.example.com', [], 'auth:\n  profile: plain\n');
  assert.equal(checkEnvironment(plain, c, dev, profiles).unmappedProfile, 'plain');
  // The environment table still maps a profile name: no warning even without a variant.
  const m = setValue(cfg(), 'dev', 'member', 'example-dev-member');
  const mapped = yamlOf('https://api.stage.example.com', [], 'auth:\n  profile: example-stage-member\n');
  assert.equal(checkEnvironment(mapped, m, env(m, 'dev'), profiles).unmappedProfile, '');
  // Profiles not loaded (null): never reported. Not passed: the old rule.
  assert.equal(checkEnvironment(y, c, dev, null).unmappedProfile, '');
  assert.equal(checkEnvironment(y, c, dev).unmappedProfile, 'example-stage-admin');
  // The base environment is not checked.
  assert.equal(checkEnvironment(y, c, env(c, 'stage'), profiles).unmappedProfile, '');
});

test('resolveForEnv replaces references and base addresses as a run in the environment does', () => {
  const c = cfg();
  const dev = env(c, 'dev');
  assert.equal(resolveForEnv(c, dev, 'https://api.stage.example.com/auth/login'), 'https://api.dev.example.com/auth/login');
  assert.equal(resolveForEnv(c, dev, '{{env.api}}/x'), 'https://api.dev.example.com/x');
  assert.equal(resolveForEnv(c, dev, '{{env.member}}/x'), '{{env.member}}/x', 'no value: stays as written');
  assert.equal(expandEnvRefs(c, dev, '{{env.lang}}-{{env.nope}}'), 'en-{{env.nope}}');
});

test('the table shows the profile group only while profile variables exist; new variables are url or text', async () => {
  const { visibleVarTypes, varTypeChoices } = await import('../src/lib/environments.ts');
  assert.deepEqual(visibleVarTypes({ variables: [{ key: 'api', type: 'url' }] }), ['url', 'text']);
  assert.deepEqual(visibleVarTypes({ variables: [{ key: 'm', type: 'profile' }] }), ['url', 'profile', 'text']);
  assert.deepEqual(varTypeChoices(), ['url', 'text']);
  assert.deepEqual(varTypeChoices('text'), ['url', 'text']);
  assert.deepEqual(varTypeChoices('profile'), ['url', 'profile', 'text']);
});
