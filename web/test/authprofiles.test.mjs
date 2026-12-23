// Tests for the auth profile helpers (src/lib/authProfiles.ts), the
// `auth: {profile: ...}` block of the scenario form (src/lib/scenario.ts,
// src/lib/quick.ts) and the Turkish texts of the profile server messages.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'yaml';
import { translateServerMessage } from '../src/i18n/server.ts';
import {
  MASKED,
  actionableBadges,
  cacheLabel,
  cacheTone,
  copyFromBase,
  emptyAccountRow,
  emptyProfileForm,
  emptySecretRow,
  ensureAccountRows,
  envBadgeState,
  envStatusLines,
  envTabs,
  errorsUnder,
  formToRequest,
  isLoginUrl,
  loginHost,
  parseLines,
  parseStatusList,
  parseWhole,
  passwordToSend,
  patchVariant,
  profileEnvBadges,
  profileToForm,
  profileVars,
  pruneBlankRows,
  resolveLoginUrl,
  saveErrorFields,
  secretToSend,
  setVariantEnabled,
  sortedByName,
  statusLines,
  tabErrors,
  tryResultText,
  validateProfileForm,
} from '../src/lib/authProfiles.ts';
import { formToQuick } from '../src/lib/quick.ts';
import { authHeaderPreview, formToYaml, yamlToForm } from '../src/lib/scenario.ts';

/** What GET /api/auth-profiles/{id} returns (secrets masked). */
const stored = () => ({
  id: 'p1',
  name: 'shop-stage',
  description: 'API token',
  login: {
    method: 'POST',
    url: 'https://api.stage.example.com/auth/login',
    headers: { Authorization: '{{basic_auth}}', 'Content-Type': 'application/json' },
    body: '{"loginName":"{{username}}","password":"{{password}}"}',
    extract: [{ var: 'token', from: 'json', expr: 'data.token' }],
    expect_status: 200,
  },
  accounts: [
    { username: 'alice', password: MASKED },
    { username: 'bob', password: MASKED },
  ],
  secret_vars: { basic_auth: MASKED, gateway_key: MASKED },
  failure: { permanent_status: [429, 423], permanent_body: ['captchaRequired', 'locked'], retries: 2, between_accounts_ms: 1000 },
  ttl_seconds: 1800,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-02T00:00:00Z',
  status: { cached: false, logins: 0 },
});

// ---------- parsing ----------

test('parseStatusList accepts commas and spaces, drops duplicates, reports non-statuses', () => {
  assert.deepEqual(parseStatusList('429, 423'), { values: [429, 423], invalid: [] });
  assert.deepEqual(parseStatusList(' 429 423,429;503 '), { values: [429, 423, 503], invalid: [] });
  assert.deepEqual(parseStatusList(''), { values: [], invalid: [] });
  assert.deepEqual(parseStatusList('429, abc, 42, 700, 4.5'), { values: [429], invalid: ['abc', '42', '700', '4.5'] });
});

test('parseLines trims and drops blank lines', () => {
  assert.deepEqual(parseLines('captchaRequired\n  locked  \n\n \n'), ['captchaRequired', 'locked']);
  assert.deepEqual(parseLines(''), []);
});

test('parseWhole accepts whole numbers in range only', () => {
  assert.equal(parseWhole('0', 0, 10), 0);
  assert.equal(parseWhole(' 7 ', 0, 10), 7);
  assert.equal(parseWhole('11', 0, 10), null);
  assert.equal(parseWhole('-1', 0, 10), null);
  assert.equal(parseWhole('1.5', 0, 10), null);
  assert.equal(parseWhole('', 0, 10), null);
  assert.equal(parseWhole('abc', 0, 10), null);
});

// ---------- form -> request ----------

test('a new profile starts with the documented defaults', () => {
  const f = emptyProfileForm();
  assert.equal(f.method, 'POST');
  assert.equal(f.permanentStatus, '429, 423');
  assert.equal(f.permanentBody, 'captchaRequired');
  assert.equal(f.retries, '2');
  assert.equal(f.betweenAccountsMs, '1000');
  assert.equal(f.ttlSeconds, '1800');
  assert.equal(f.expectStatus, '0');
  assert.equal(f.accounts.length, 1);
  const req = formToRequest({
    ...f,
    name: ' shop ',
    url: ' https://api.example.com/login ',
    accounts: [{ ...emptyAccountRow(), username: ' alice ', password: 'pw' }],
  });
  assert.equal(req.name, 'shop');
  assert.equal(req.login.url, 'https://api.example.com/login');
  assert.deepEqual(req.accounts, [{ username: 'alice', password: 'pw' }]);
  assert.deepEqual(req.failure, { permanent_status: [429, 423], permanent_body: ['captchaRequired'], retries: 2, between_accounts_ms: 1000, skip_seconds: 900 });
  assert.equal(req.ttl_seconds, 1800);
  assert.equal(req.login.expect_status, 0);
  assert.deepEqual(req.secret_vars, {});
});

test('formToRequest builds headers, extracts and secret variables and drops blank rows', () => {
  const f = emptyProfileForm();
  f.name = 'p';
  f.url = 'https://x.test/login';
  f.headers = [
    { key: 'Authorization', value: '{{basic_auth}}' },
    { key: '  ', value: '' },
    { key: ' X-Id ', value: '1' },
  ];
  f.extract = [
    { var: ' token ', from: 'json', expr: ' data.token ' },
    { var: '', from: 'json', expr: '' },
  ];
  f.accounts = [{ ...emptyAccountRow(), username: 'a', password: 'pw' }, emptyAccountRow()];
  f.secretVars = [{ ...emptySecretRow(), name: 'basic_auth', value: 'Basic abc' }, emptySecretRow()];
  f.expectStatus = '200';
  f.permanentStatus = '';
  f.permanentBody = '';
  const req = formToRequest(f);
  assert.deepEqual(req.login.headers, { Authorization: '{{basic_auth}}', 'X-Id': '1' });
  assert.deepEqual(req.login.extract, [{ var: 'token', from: 'json', expr: 'data.token' }]);
  assert.deepEqual(req.accounts, [{ username: 'a', password: 'pw' }]);
  assert.deepEqual(req.secret_vars, { basic_auth: 'Basic abc' });
  assert.equal(req.login.expect_status, 200);
  assert.deepEqual(req.failure.permanent_status, []);
  assert.deepEqual(req.failure.permanent_body, []);
});

test('pruneBlankRows drops blank rows but keeps a kept (masked) secret', () => {
  const f = profileToForm(stored());
  f.accounts.push(emptyAccountRow());
  f.secretVars.push(emptySecretRow());
  f.headers.push({ key: '', value: '' });
  f.extract.push({ var: '', from: 'json', expr: '' });
  const p = pruneBlankRows(f);
  assert.equal(p.accounts.length, 2);
  assert.equal(p.secretVars.length, 2);
  assert.equal(p.headers.length, 2);
  assert.equal(p.extract.length, 1);
});

// ---------- the "***" rule ----------

test('editing: unchanged secrets go back as "***"', () => {
  const f = profileToForm(stored());
  // The form never holds the masked text itself.
  assert.deepEqual(
    f.accounts.map((a) => [a.username, a.password, a.masked]),
    [
      ['alice', '', true],
      ['bob', '', true],
    ],
  );
  assert.deepEqual(
    f.secretVars.map((s) => [s.name, s.value, s.masked]),
    [
      ['basic_auth', '', true],
      ['gateway_key', '', true],
    ],
  );
  const req = formToRequest(f);
  assert.deepEqual(req.accounts, [
    { username: 'alice', password: '***' },
    { username: 'bob', password: '***' },
  ]);
  assert.deepEqual(req.secret_vars, { basic_auth: '***', gateway_key: '***' });
  assert.deepEqual(validateProfileForm(f), {});
});

test('editing: a typed password or value replaces the kept one', () => {
  const f = profileToForm(stored());
  f.accounts[0].password = 'new-pass';
  f.secretVars[1].value = 'new-key';
  const req = formToRequest(f);
  assert.deepEqual(req.accounts, [
    { username: 'alice', password: 'new-pass' },
    { username: 'bob', password: '***' },
  ]);
  assert.deepEqual(req.secret_vars, { basic_auth: '***', gateway_key: 'new-key' });
});

test('passwordToSend / secretToSend', () => {
  assert.equal(passwordToSend({ password: 'x', masked: true }), 'x');
  assert.equal(passwordToSend({ password: '', masked: true }), '***');
  assert.equal(passwordToSend({ password: '', masked: false }), '');
  assert.equal(secretToSend({ value: 'v', masked: false }), 'v');
  assert.equal(secretToSend({ value: '', masked: true }), '***');
});

test('an account stored without a password is not marked as kept', () => {
  const p = stored();
  p.accounts = [{ username: 'alice', password: '' }];
  const f = profileToForm(p);
  assert.equal(f.accounts[0].masked, false);
  assert.equal(formToRequest(f).accounts[0].password, '');
});

test('renaming an account or a variable without retyping the secret is a validation error', () => {
  const f = profileToForm(stored());
  f.accounts[0].username = 'alice2';
  f.secretVars[0].name = 'basic_auth2';
  const errs = validateProfileForm(f);
  assert.deepEqual(Object.keys(errs).sort(), ['accounts[0].password', 'secret_vars[0]']);
  // Retyping the secret clears it.
  f.accounts[0].password = 'pw';
  f.secretVars[0].value = 'v';
  assert.deepEqual(validateProfileForm(f), {});
});

// ---------- validation ----------

test('validateProfileForm reports the problems the server would reject', () => {
  const f = emptyProfileForm();
  f.method = 'POST';
  f.extract = [{ var: 'token', from: 'json', expr: '' }];
  f.expectStatus = '42';
  f.permanentStatus = '429, nope';
  f.retries = '11';
  f.betweenAccountsMs = '';
  f.ttlSeconds = '-5';
  f.accounts = [
    { ...emptyAccountRow(), username: 'a', password: 'x' },
    { ...emptyAccountRow(), username: 'a', password: 'y' },
  ];
  f.secretVars = [
    { ...emptySecretRow(), name: 'password', value: 'x' },
    { ...emptySecretRow(), name: 'ok', value: 'x' },
    { ...emptySecretRow(), name: 'ok', value: 'y' },
  ];
  const errs = validateProfileForm(f);
  assert.deepEqual(Object.keys(errs).sort(), [
    'accounts[1].username',
    'failure.between_accounts_ms',
    'failure.permanent_status',
    'failure.retries',
    'login.expect_status',
    'login.extract[0]',
    'login.url',
    'name',
    'secret_vars[0]',
    'secret_vars[2]',
    'ttl_seconds',
  ]);
});

test('validateProfileForm: no account is an "accounts" error; 0 and 100-599 are valid expected statuses', () => {
  const f = emptyProfileForm();
  f.name = 'p';
  f.url = 'https://x.test/login';
  f.accounts = [emptyAccountRow()];
  assert.deepEqual(Object.keys(validateProfileForm(f)), ['accounts']);
  f.accounts = [{ ...emptyAccountRow(), username: 'a', password: 'x' }];
  for (const ok of ['0', '', '200', '599']) {
    f.expectStatus = ok;
    assert.deepEqual(validateProfileForm(f), {}, ok);
  }
  for (const bad of ['50', '600', 'x']) {
    f.expectStatus = bad;
    assert.deepEqual(Object.keys(validateProfileForm(f)), ['login.expect_status'], bad);
  }
});

test('a login that only sets a cookie needs no extract', () => {
  const f = emptyProfileForm();
  f.name = 'p';
  f.url = 'https://x.test/login';
  f.extract = [];
  f.accounts = [{ ...emptyAccountRow(), username: 'a', password: 'x' }];
  assert.deepEqual(validateProfileForm(f), {});
  assert.deepEqual(formToRequest(f).login.extract, []);
});

// ---------- server errors ----------

test('saveErrorFields groups 400 details by field and puts a 409 under name', () => {
  const fe = saveErrorFields(400, 'invalid auth profile', [
    'name: must not be empty',
    'accounts[1].username: duplicate "a"',
    'login.extract[0].from: must be json, header or regex',
    'something without a field',
  ]);
  assert.deepEqual(fe, {
    name: ['must not be empty'],
    'accounts[1].username': ['duplicate "a"'],
    'login.extract[0].from': ['must be json, header or regex'],
    '': ['something without a field'],
  });
  const dup = saveErrorFields(409, 'an auth profile named "shop" already exists', []);
  assert.deepEqual(dup, { name: ['an auth profile named "shop" already exists'] });
});

test('errorsUnder matches a key, its dotted children and its indexed rows', () => {
  const fe = { accounts: ['a'], 'accounts[0].username': ['b'], 'accounts[10].username': ['c'], 'login.extract[0].from': ['d'], name: ['e'] };
  assert.deepEqual(errorsUnder(fe, 'accounts'), ['a', 'b', 'c']);
  assert.deepEqual(errorsUnder(fe, 'accounts[1]'), []);
  assert.deepEqual(errorsUnder(fe, 'accounts[10]'), ['c']);
  assert.deepEqual(errorsUnder(fe, 'login.extract'), ['d']);
  assert.deepEqual(errorsUnder(fe, 'login'), ['d']);
  assert.deepEqual(errorsUnder(fe, 'nam'), []);
});

// ---------- list display ----------

test('loginHost / profileVars / sortedByName', () => {
  assert.equal(loginHost('https://api.stage.example.com:8443/auth/login'), 'api.stage.example.com:8443');
  assert.equal(loginHost('not a url'), '');
  assert.deepEqual(profileVars(stored()), ['basic_auth', 'gateway_key', 'token']);
  assert.deepEqual(profileVars({ login: { extract: [] }, secret_vars: {} }), []);
  assert.deepEqual(
    sortedByName([{ name: 'b' }, { name: 'a' }]).map((p) => p.name),
    ['a', 'b'],
  );
});

test('cache status text: cached, failed and not cached', () => {
  const cached = { cached: true, account: 'alice', obtained_at: '2025-01-01T10:00:00Z', expires_at: '2025-01-01T10:30:00Z', logins: 3 };
  assert.equal(cacheLabel(cached), 'Cached');
  assert.equal(cacheTone(cached), 'good');
  assert.deepEqual(
    statusLines(cached).map((l) => l.label),
    ['Account', 'Obtained', 'Expires', 'Logins'],
  );
  assert.equal(statusLines(cached)[0].value, 'alice');
  assert.equal(statusLines(cached)[3].value, '3');

  // No TTL: no expires_at, the login lives until a 401.
  const noTtl = { cached: true, account: 'bob', obtained_at: '2025-01-01T10:00:00Z', logins: 1 };
  assert.equal(statusLines(noTtl).find((l) => l.label === 'Expires').value, 'until a 401');

  const failed = { cached: false, logins: 2, last_error: 'login as alice failed 3 times: status 500', last_error_at: '2025-01-01T10:00:00Z' };
  assert.equal(cacheLabel(failed), 'Login failed');
  assert.equal(cacheTone(failed), 'bad');
  const lines = statusLines(failed);
  assert.deepEqual(
    lines.map((l) => l.label),
    ['Logins', 'Last error'],
  );
  assert.equal(lines[1].tone, 'bad');
  assert.ok(lines[1].value.startsWith('login as alice failed 3 times: status 500 ('));

  const fresh = { cached: false, logins: 0 };
  assert.equal(cacheLabel(fresh), 'Not cached');
  assert.equal(cacheTone(fresh), '');
  assert.deepEqual(statusLines(fresh), [{ label: 'Logins', value: '0' }]);
});

test('tryResultText shows the account or the error', () => {
  assert.equal(tryResultText({ ok: true, account: 'alice' }), 'Logged in as alice');
  assert.equal(tryResultText({ ok: true }), 'Login succeeded');
  assert.equal(tryResultText({ ok: false, error: 'status 401' }), 'status 401');
  assert.equal(tryResultText({ ok: false }), 'Login failed');
});

// ---------- scenario form: auth: {profile: ...} ----------

const scenario = `name: t
target:
  base_url: "https://x.test"
load: {model: open, stages: [{duration: 30s, target: 5}, {duration: 1m, target: 5}]}
steps:
  - {name: s, method: GET, path: /a, headers: {token: "{{token}}"}}
`;

const fromYaml = (y) => {
  const { form, error } = yamlToForm(y);
  assert.equal(error, null);
  return form;
};

test('auth: {profile: x} without a type is read as the profile type and written back with it', () => {
  const f = fromYaml(`auth: {profile: shop-stage}\n${scenario}`);
  assert.equal(f.auth.type, 'profile');
  assert.equal(f.auth.profile, 'shop-stage');
  const out = parse(formToYaml(f));
  assert.deepEqual(out.auth, { type: 'profile', profile: 'shop-stage' });
  // Round trip is stable.
  assert.deepEqual(parse(formToYaml(fromYaml(formToYaml(f)))).auth, out.auth);
});

test('a profile with header and value keeps them; no value means no injected header', () => {
  const f = fromYaml(`auth: {type: profile, profile: p, header: X-Auth, value: "Bearer {{token}}"}\n${scenario}`);
  assert.deepEqual(parse(formToYaml(f)).auth, { type: 'profile', profile: 'p', header: 'X-Auth', value: 'Bearer {{token}}' });
  assert.deepEqual(authHeaderPreview(f.auth), { header: 'X-Auth', value: 'Bearer {{token}}' });
  f.auth.value = '';
  assert.equal(authHeaderPreview(f.auth), null);
});

test('fields of other auth types are not emitted with a profile', () => {
  const f = fromYaml(`auth: {profile: p}\n${scenario}`);
  f.auth.token = 'leftover';
  f.auth.username = 'u';
  const auth = parse(formToYaml(f)).auth;
  assert.deepEqual(Object.keys(auth), ['type', 'profile']);
});

test('quick mode does not take over a scenario that uses an auth profile', () => {
  const f = fromYaml(`auth: {profile: p}\n${scenario}`);
  const { reasons } = formToQuick(f);
  assert.ok(reasons.includes('Uses an auth profile'), reasons.join('|'));
});

// ---------- Turkish server messages ----------

const TR = (msg) => translateServerMessage(msg);

test('profile validation messages translate (including the field prefix)', () => {
  assert.equal(TR('name: must not be empty'), 'name: boş olamaz');
  assert.equal(TR('name: must be at most 100 characters'), 'name: en fazla 100 karakter olabilir');
  assert.equal(
    TR('login.url: must be an absolute http(s) URL, got "ftp://x"'),
    'login.url: mutlak bir http(s) URL’si olmalı, verilen: "ftp://x"',
  );
  assert.equal(TR('login.method: must be GET, POST, PUT or PATCH'), 'login.method: GET, POST, PUT veya PATCH olmalı');
  assert.equal(TR('login.extract[0]: var and expr are required'), 'login.extract[0]: var ve expr zorunlu');
  assert.equal(TR('login.extract[0].from: must be json, header or regex'), 'login.extract[0].from: json, header veya regex olmalı');
  assert.equal(TR('login.expect_status: must be an HTTP status or 0'), 'login.expect_status: bir HTTP status’ü ya da 0 olmalı');
  assert.equal(TR('accounts: at least one account is required'), 'accounts: en az bir hesap gerekli');
  assert.equal(TR('accounts[1].username: duplicate "a"'), 'accounts[1].username: "a" yinelenmiş');
  assert.equal(
    TR('secret_vars: invalid name "password" (username and password are reserved)'),
    'secret_vars: geçersiz ad "password" (username ve password ayrılmış adlardır)',
  );
  assert.equal(TR('failure.retries: must be between 0 and 10'), 'failure.retries: 0 ile 10 arasında olmalı');
  assert.equal(TR('failure.between_accounts_ms: must be between 0 and 60000'), 'failure.between_accounts_ms: 0 ile 60000 arasında olmalı');
  assert.equal(TR('ttl_seconds: must be between 0 and 604800'), 'ttl_seconds: 0 ile 604800 arasında olmalı');
});

test('profile API, scenario, trial and run messages translate', () => {
  assert.equal(TR('invalid auth profile'), 'geçersiz auth profili');
  assert.equal(TR('an auth profile named "shop" already exists'), '"shop" adında bir auth profili zaten var');
  assert.equal(TR('auth profiles are not available on this server'), 'bu sunucuda auth profilleri kullanılamıyor');
  assert.equal(
    TR('accounts: a new profile needs real passwords, not ***'),
    'accounts: yeni bir profilin gerçek şifrelere ihtiyacı var, *** olmaz',
  );
  assert.equal(
    TR('auth.type: must be one of login, bearer, basic, profile; got "x"'),
    'auth.type: login, bearer, basic, profile değerlerinden biri olmalı, verilen: "x"',
  );
  assert.equal(
    TR('auth.profile: required for type profile (the name of an auth profile in Settings)'),
    'auth.profile: type profile için zorunlu (Ayarlar’daki bir auth profilinin adı)',
  );
  assert.equal(TR('auth.profile: must be at most 100 characters'), 'auth.profile: en fazla 100 karakter olabilir');
  assert.equal(
    TR('auth.profile: no auth profile named "shop" (Settings › Auth profiles); runs will be rejected'),
    'auth.profile: "shop" adında bir auth profili yok (Ayarlar › Auth profilleri); koşumlar reddedilir',
  );
  assert.equal(
    TR('auth.profile: unknown auth profile "shop" (Settings › Auth profiles)'),
    'auth.profile: bilinmeyen auth profili "shop" (Ayarlar › Auth profilleri)',
  );
  assert.equal(
    TR('auth.profile: "shop" could not log in: no account of the auth profile can log in (alice: status 429 (permanent))'),
    'auth.profile: "shop" login olamadı: auth profilinin hiçbir hesabı login olamıyor (alice: status 429 (kalıcı hata))',
  );
  assert.equal(
    TR('Auth profile "shop" could not log in: login as alice failed 3 times: timeout. Check the profile in Settings › Auth profiles.'),
    '"shop" auth profili login olamadı: alice ile login 3 kez başarısız oldu: timeout. Profili Ayarlar › Auth profilleri bölümünden kontrol edin.',
  );
  assert.equal(
    TR('Logged in with auth profile "shop" as alice (shared login, obtained 10:00:00; reused by every run until a 401).'),
    '"shop" auth profiliyle alice olarak giriş yapıldı (ortak login, alınma: 10:00:00; 401 gelene kadar her koşum yeniden kullanır).',
  );
  assert.equal(TR('auth profile not found: "shop"'), 'auth profili bulunamadı: "shop"');
  assert.equal(TR('login URL: target host is not on the allowlist'), 'login URL’si: hedef host izin listesinde değil');
  assert.equal(
    TR('alice: skipped until 10:15:00 after a permanent failure'),
    'alice: kalıcı hatadan sonra 10:15:00 saatine kadar atlanıyor',
  );
  assert.equal(TR('auth profile: no login from the master'), 'auth profili: master’dan login gelmedi');
});

// ---------- environment variants ----------

/** The environments setting: stage is the base; dev has its own addresses, prod is disabled and empty. */
const envConfig = () => ({
  version: 2,
  default: 'stage',
  stored: true,
  variables: [
    { key: 'api', type: 'url' },
    { key: 'web', type: 'url' },
    { key: 'lang', type: 'text' },
  ],
  environments: [
    { name: 'stage', label: 'Stage', enabled: true, base: true, values: { api: 'https://api.stage.example.com', web: 'https://www.stage.example.com' }, hosts: [], profiles: [] },
    { name: 'dev', label: 'Dev', enabled: true, values: { api: 'https://api.dev.example.com' }, hosts: [], profiles: [] },
    { name: 'prod', enabled: false, values: {}, hosts: [], profiles: [] },
  ],
});

/** A stored profile that also has a dev variant (secrets masked as the API returns them). */
const withDev = () => ({
  ...stored(),
  environments: {
    dev: {
      url: '{{env.api}}/auth/login',
      accounts: [{ username: 'dave', password: MASKED }],
      secret_vars: { basic_auth: MASKED },
    },
  },
  env_status: { dev: { cached: false, logins: 1, last_error: 'status 500' } },
});

test('a profile without variants sends no environments key', () => {
  const req = formToRequest(profileToForm(stored()));
  assert.equal('environments' in req, false);
  assert.deepEqual(profileToForm(stored()).envs, {});
});

test('a variant keeps its stored secrets as "***" per environment, and an untouched base is not affected', () => {
  const f = profileToForm(withDev());
  assert.deepEqual(f.envs.dev, {
    enabled: true,
    url: '{{env.api}}/auth/login',
    accounts: [{ username: 'dave', password: '', masked: true, origUsername: 'dave' }],
    secretVars: [{ name: 'basic_auth', value: '', masked: true, origName: 'basic_auth' }],
  });
  const req = formToRequest(f);
  assert.deepEqual(req.environments, {
    dev: { url: '{{env.api}}/auth/login', accounts: [{ username: 'dave', password: '***' }], secret_vars: { basic_auth: '***' } },
  });
  assert.deepEqual(req.accounts, [
    { username: 'alice', password: '***' },
    { username: 'bob', password: '***' },
  ]);
  assert.deepEqual(validateProfileForm(f), {});
  // A typed value replaces the kept one in that variant only.
  f.envs.dev.accounts[0].password = 'new';
  const req2 = formToRequest(f);
  assert.equal(req2.environments.dev.accounts[0].password, 'new');
  assert.equal(req2.accounts[0].password, '***');
});

test('a variant without its own URL sends no url; a switched-off variant is not sent', () => {
  const f = profileToForm(withDev());
  f.envs.dev.url = '  ';
  assert.equal('url' in formToRequest(f).environments.dev, false);
  const off = setVariantEnabled(f, 'dev', false);
  assert.equal(off.envs.dev.enabled, false);
  assert.equal('environments' in formToRequest(off), false);
  // Switching back on restores what was there.
  const on = setVariantEnabled(off, 'dev', true);
  assert.equal(on.envs.dev.accounts[0].username, 'dave');
  assert.equal(formToRequest(on).environments.dev.accounts[0].password, '***');
  // Variants are sent sorted by environment name.
  const g = patchVariant(setVariantEnabled(profileToForm(stored()), 'prod', true), 'prod', {
    accounts: [{ ...emptyAccountRow(), username: 'p', password: 'x' }],
  });
  const both = { ...g, envs: { ...g.envs, dev: f.envs.dev } };
  assert.deepEqual(Object.keys(formToRequest(both).environments), ['dev', 'prod']);
});

test('a new variant starts empty and sends real passwords only', () => {
  const f = setVariantEnabled(profileToForm(stored()), 'dev', true);
  assert.deepEqual(f.envs.dev.accounts.map((a) => [a.username, a.password, a.masked]), [['', '', false]]);
  const filled = patchVariant(f, 'dev', { accounts: [{ ...emptyAccountRow(), username: 'dave', password: 'pw' }] });
  assert.deepEqual(formToRequest(filled).environments.dev, { accounts: [{ username: 'dave', password: 'pw' }], secret_vars: {} });
});

test('copyFromBase copies usernames and secret names with empty values and keeps existing rows', () => {
  const f = copyFromBase(profileToForm(stored()), 'dev');
  assert.equal(f.envs.dev.enabled, true);
  assert.deepEqual(f.envs.dev.accounts.map((a) => [a.username, a.password, a.masked, a.origUsername]), [
    ['alice', '', false, ''],
    ['bob', '', false, ''],
  ]);
  assert.deepEqual(f.envs.dev.secretVars.map((x) => [x.name, x.value, x.masked]), [
    ['basic_auth', '', false],
    ['gateway_key', '', false],
  ]);
  // Never "***": a copied row is a new secret the user must type.
  assert.deepEqual(formToRequest(f).environments.dev.accounts, [
    { username: 'alice', password: '' },
    { username: 'bob', password: '' },
  ]);
  // A second copy adds nothing and does not touch what was typed.
  f.envs.dev.accounts[0].password = 'typed';
  const again = copyFromBase(f, 'dev');
  assert.equal(again.envs.dev.accounts.length, 2);
  assert.equal(again.envs.dev.accounts[0].password, 'typed');
  // A variant that already has dave keeps him.
  const g = copyFromBase(profileToForm(withDev()), 'dev');
  assert.deepEqual(g.envs.dev.accounts.map((a) => a.username), ['dave', 'alice', 'bob']);
  assert.equal(g.envs.dev.accounts[0].masked, true);
});

test('pruneBlankRows and ensureAccountRows also work on variants', () => {
  let f = setVariantEnabled(profileToForm(withDev()), 'prod', true);
  f = patchVariant(f, 'dev', { accounts: [...f.envs.dev.accounts, emptyAccountRow()], secretVars: [emptySecretRow()] });
  const p = pruneBlankRows(f);
  assert.equal(p.envs.dev.accounts.length, 1);
  assert.equal(p.envs.dev.secretVars.length, 0);
  assert.equal(p.envs.prod.accounts.length, 0);
  assert.equal(ensureAccountRows(p).envs.prod.accounts.length, 1);
  assert.equal(ensureAccountRows(p).envs.dev.accounts.length, 1);
});

test('validation of variants: own keys, same user name allowed in another environment, kept secrets by name', () => {
  const f = profileToForm(withDev());
  // alice also exists in the base environment: fine.
  f.envs.dev.accounts.push({ ...emptyAccountRow(), username: 'alice', password: 'x' });
  assert.deepEqual(validateProfileForm(f), {});
  f.envs.dev.accounts[0].username = 'dave2';
  f.envs.dev.secretVars[0].name = 'other';
  f.envs.dev.url = 'ftp://x';
  assert.deepEqual(Object.keys(validateProfileForm(f)).sort(), [
    'environments.dev.accounts[0].password',
    'environments.dev.secret_vars[0]',
    'environments.dev.url',
  ]);
  // An enabled variant needs an account; a switched-off one is not checked.
  const g = setVariantEnabled(profileToForm(stored()), 'dev', true);
  assert.deepEqual(Object.keys(validateProfileForm(pruneBlankRows(g))), ['environments.dev.accounts']);
  assert.deepEqual(validateProfileForm(setVariantEnabled(g, 'dev', false)), {});
});

test('a login URL may start with {{env.KEY}} (base and variants)', () => {
  assert.equal(isLoginUrl('{{env.api}}/auth/login'), true);
  assert.equal(isLoginUrl(' {{ env.api }}/x'), true);
  assert.equal(isLoginUrl('https://x.test/login'), true);
  assert.equal(isLoginUrl('x.test/login'), false);
  assert.equal(isLoginUrl('/login'), false);
  assert.equal(isLoginUrl(''), false);
  const f = profileToForm(stored());
  f.url = '{{env.api}}/auth/login';
  assert.deepEqual(validateProfileForm(f), {});
});

test('saveErrorFields reads variant paths, including environment names with a hyphen', () => {
  const fe = saveErrorFields(400, 'invalid auth profile', [
    'environments.dev-2.accounts[0].username: duplicate "a"',
    'environments.dev.url: must be an absolute http(s) URL, got "x"',
    'environments.prod: there is no environment "prod" (Settings › Environments)',
    'name: must not be empty',
  ]);
  assert.deepEqual(Object.keys(fe).sort(), ['environments.dev-2.accounts[0].username', 'environments.dev.url', 'environments.prod', 'name']);
  assert.deepEqual(fe['environments.dev-2.accounts[0].username'], ['duplicate "a"']);
  assert.deepEqual(errorsUnder(fe, 'environments.dev'), fe['environments.dev.url']);
  assert.equal(errorsUnder(fe, 'environments.dev-2').length, 1);
});

test('tabErrors: base tab = login url, accounts, secrets; a variant tab = everything under its name', () => {
  const fe = {
    'login.url': ['a'],
    'accounts[0].username': ['b'],
    'environments.dev.url': ['c'],
    'environments.dev.accounts': ['d'],
    'environments.dev-2.secret_vars[0]': ['e'],
    name: ['f'],
  };
  assert.deepEqual(tabErrors(fe, ''), ['a', 'b']);
  assert.deepEqual(tabErrors(fe, 'dev'), ['c', 'd']);
  assert.deepEqual(tabErrors(fe, 'dev-2'), ['e']);
  assert.deepEqual(tabErrors(fe, 'prod'), []);
});

test('envTabs: base first, then the other environments (disabled marked), then variants of deleted environments', () => {
  const form = { dev: { enabled: true }, gone: { enabled: true } };
  assert.deepEqual(
    envTabs(envConfig(), form).map((x) => [x.key, x.label, x.base, x.disabled, x.known]),
    [
      ['', 'Stage', true, false, true],
      ['dev', 'Dev', false, false, true],
      ['prod', 'prod', false, true, true],
      ['gone', 'gone', false, false, false],
    ],
  );
  // Without the setting: the base tab and the variants.
  assert.deepEqual(
    envTabs(undefined, form).map((x) => [x.key, x.base, x.known]),
    [
      ['', true, true],
      ['dev', false, false],
      ['gone', false, false],
    ],
  );
  assert.equal(envTabs(undefined, {})[0].label, 'base');
});

// ---------- resolved login URL ----------

test('resolveLoginUrl: the base URL moves to the environment\'s address of the same key', () => {
  const cfg = envConfig();
  const base = 'https://api.stage.example.com/auth/login';
  assert.deepEqual(resolveLoginUrl(cfg, 'dev', base, ''), { url: 'https://api.dev.example.com/auth/login', missing: [], foreignHost: '' });
  // The environment has no address for the key: the stage host stays and is reported.
  assert.deepEqual(resolveLoginUrl(cfg, 'prod', base, ''), { url: base, missing: [], foreignHost: 'api.stage.example.com' });
  // The base environment shows the URL as written.
  assert.deepEqual(resolveLoginUrl(cfg, '', base, ''), { url: base, missing: [], foreignHost: '' });
});

test('resolveLoginUrl: {{env.KEY}} is expanded with the environment\'s value; a missing value is reported', () => {
  const cfg = envConfig();
  assert.deepEqual(resolveLoginUrl(cfg, 'dev', 'https://x.test/a', '{{env.api}}/auth/login'), {
    url: 'https://api.dev.example.com/auth/login',
    missing: [],
    foreignHost: '',
  });
  assert.deepEqual(resolveLoginUrl(cfg, 'dev', 'https://x.test/a', '{{env.web}}/login'), { url: '', missing: ['web'], foreignHost: '' });
  assert.deepEqual(resolveLoginUrl(cfg, 'dev', '{{env.api}}/auth/login', '').url, 'https://api.dev.example.com/auth/login');
  assert.deepEqual(resolveLoginUrl(cfg, '', '{{env.api}}/auth/login', '').url, 'https://api.stage.example.com/auth/login');
  // A variant's own URL wins over the base one; a base-environment tab ignores variant text.
  assert.equal(resolveLoginUrl(cfg, 'dev', 'https://api.stage.example.com/a', 'https://api.dev.example.com/b').url, 'https://api.dev.example.com/b');
  // Own address of another host is reported.
  assert.equal(resolveLoginUrl(cfg, 'dev', 'https://api.stage.example.com/a', 'https://other.test/b').foreignHost, 'other.test');
});

test('resolveLoginUrl: nothing to show without a URL, the setting or the environment', () => {
  const none = { url: '', missing: [], foreignHost: '' };
  assert.deepEqual(resolveLoginUrl(envConfig(), 'dev', '', ''), none);
  assert.deepEqual(resolveLoginUrl(undefined, 'dev', 'https://x.test/a', ''), none);
  assert.deepEqual(resolveLoginUrl(envConfig(), 'nope', 'https://x.test/a', ''), none);
});

// ---------- badges of the list ----------

test('envBadgeState: no accounts, failed (accounts, nothing cached, an error) or ready', () => {
  assert.equal(envBadgeState(false, { cached: false, logins: 0, last_error: 'x' }), 'noAccounts');
  assert.equal(envBadgeState(true, { cached: false, logins: 1, last_error: 'x' }), 'failed');
  assert.equal(envBadgeState(true, { cached: true, logins: 1, last_error: 'old' }), 'ready');
  assert.equal(envBadgeState(true, { cached: false, logins: 0 }), 'ready');
});

test('profileEnvBadges: base, enabled environments, and variants of others', () => {
  const p = { ...withDev(), status: { cached: true, account: 'alice', logins: 1 } };
  const badges = profileEnvBadges(p, envConfig());
  assert.deepEqual(
    badges.map((b) => [b.key, b.name, b.state, b.tone, b.text]),
    [
      ['', 'stage', 'ready', 'good', 'stage ✓ ready'],
      ['dev', 'dev', 'failed', 'bad', 'dev ✗ login failed'],
    ],
  );
  // prod is disabled and has no variant: left out. An enabled environment without a variant shows "no accounts".
  const cfg = envConfig();
  cfg.environments[2].enabled = true;
  const all = profileEnvBadges(stored(), cfg);
  assert.deepEqual(all.map((b) => b.text), ['stage ✓ ready', 'dev — no accounts', 'prod — no accounts']);
  // A disabled environment with a variant is shown; so is a variant of a deleted environment.
  const q = { ...withDev(), environments: { ...withDev().environments, prod: { accounts: [{ username: 'x', password: MASKED }], secret_vars: {} }, gone: { accounts: [{ username: 'y', password: MASKED }], secret_vars: {} } } };
  assert.deepEqual(profileEnvBadges(q, envConfig()).map((b) => b.key), ['', 'dev', 'prod', 'gone']);
  // Without the setting: base (unnamed) and the variants.
  assert.deepEqual(profileEnvBadges(withDev(), undefined).map((b) => b.text), ['base ✓ ready', 'dev ✗ login failed']);
  // A base with no accounts.
  assert.equal(profileEnvBadges({ ...stored(), accounts: [] }, envConfig())[0].state, 'noAccounts');
});

test('actionableBadges leaves out environments without accounts; envStatusLines names the environment in the last error', () => {
  const cfg = envConfig();
  cfg.environments[2].enabled = true;
  const badges = profileEnvBadges(withDev(), cfg);
  assert.deepEqual(actionableBadges(badges).map((b) => b.key), ['', 'dev']);
  const dev = badges.find((b) => b.key === 'dev');
  const lines = envStatusLines(dev);
  assert.deepEqual(lines.map((l) => l.label), ['Logins', 'Last error (dev)']);
  assert.equal(lines[1].value, 'status 500');
  assert.equal(lines[1].tone, 'bad');
  // A non-base environment that was never tried has no lines; the base one always shows its login count.
  const prod = badges.find((b) => b.key === 'prod');
  assert.deepEqual(envStatusLines(prod), []);
  assert.deepEqual(envStatusLines(badges[0]).map((l) => l.label), ['Logins']);
});
