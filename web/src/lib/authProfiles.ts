// Helpers of Settings > Auth profiles: form state <-> API body, the "***"
// rule for unchanged secrets, list parsing and status text. The API calls
// are in api/client.ts (listAuthProfiles ... forgetAuthProfile).
import type {
  AuthAccount,
  AuthExtractFrom,
  AuthProfile,
  AuthProfileEnv,
  AuthProfileRequest,
  AuthProfileStatus,
  AuthProfileView,
  EnvironmentConfig,
} from '../api/types';
import { t } from '../i18n/index.ts';
import { trServer } from '../i18n/server.ts';
import { baseEnv, envLabel, envRefsIn, expandEnvRefs, findEnv, hostOf, resolveForEnv, valueOf } from './environments.ts';
import { fmtDateTime } from './format.ts';
import { fieldErrors } from './schedule.ts';

/** What the API returns for a stored secret; sent back unchanged it keeps the stored value. */
export const MASKED = '***';

// Defaults of a new profile (docs/auth-profiles.md).
export const DEFAULT_PERMANENT_STATUS = '429, 423';
export const DEFAULT_PERMANENT_BODY = 'captchaRequired';
export const DEFAULT_RETRIES = 2;
export const DEFAULT_BETWEEN_ACCOUNTS_MS = 1000;
export const DEFAULT_TTL_SECONDS = 1800;

export const LOGIN_METHODS = ['POST', 'GET', 'PUT', 'PATCH'] as const;
export const EXTRACT_SOURCES: AuthExtractFrom[] = ['json', 'header', 'regex'];

export interface KVRow {
  key: string;
  value: string;
}

export interface ExtractRow {
  var: string;
  from: AuthExtractFrom;
  expr: string;
}

/**
 * One account row. `masked` marks a stored password (the API sent "***"):
 * an empty `password` then means "keep it". `origUsername` is the stored
 * name: the server matches kept secrets by username, so a renamed account
 * must get its password again.
 */
export interface AccountRow {
  username: string;
  password: string;
  masked: boolean;
  origUsername: string;
}

/** One secret variable row; `masked` / `origName` as in AccountRow. */
export interface SecretRow {
  name: string;
  value: string;
  masked: boolean;
  origName: string;
}

/**
 * The editable variant of one environment other than the base one. The base
 * environment's own values are ProfileForm.url / accounts / secretVars.
 * `enabled` is the "use in this environment" switch: a variant that is off
 * is kept while the dialog is open (so switching back loses nothing) but is
 * not sent, which removes it from the profile.
 */
export interface EnvVariantForm {
  enabled: boolean;
  /** Empty = the base login URL, translated for the environment. */
  url: string;
  accounts: AccountRow[];
  secretVars: SecretRow[];
}

/** Editable state of the profile dialog. Numbers are text so half-typed input survives. */
export interface ProfileForm {
  name: string;
  description: string;
  method: string;
  url: string;
  headers: KVRow[];
  body: string;
  extract: ExtractRow[];
  expectStatus: string;
  accounts: AccountRow[];
  secretVars: SecretRow[];
  /** Variants by environment name (never the base environment). */
  envs: Record<string, EnvVariantForm>;
  /** Comma separated HTTP statuses. */
  permanentStatus: string;
  /** One substring per line. */
  permanentBody: string;
  retries: string;
  betweenAccountsMs: string;
  /** Seconds an account is skipped after a permanent failure ("" or 0 = 900). */
  skipSeconds: string;
  ttlSeconds: string;
}

export function emptyAccountRow(): AccountRow {
  return { username: '', password: '', masked: false, origUsername: '' };
}

export function emptySecretRow(): SecretRow {
  return { name: '', value: '', masked: false, origName: '' };
}

/** The form of a new profile, with the documented defaults. */
export function emptyProfileForm(): ProfileForm {
  return {
    name: '',
    description: '',
    method: 'POST',
    url: '',
    headers: [{ key: 'Content-Type', value: 'application/json' }],
    body: '{"username":"{{username}}","password":"{{password}}"}',
    extract: [{ var: 'token', from: 'json', expr: 'token' }],
    expectStatus: '0',
    accounts: [emptyAccountRow()],
    secretVars: [],
    envs: {},
    permanentStatus: DEFAULT_PERMANENT_STATUS,
    permanentBody: DEFAULT_PERMANENT_BODY,
    retries: String(DEFAULT_RETRIES),
    betweenAccountsMs: String(DEFAULT_BETWEEN_ACCOUNTS_MS),
    skipSeconds: String(DEFAULT_SKIP_SECONDS),
    ttlSeconds: String(DEFAULT_TTL_SECONDS),
  };
}

/** Account rows of stored accounts: passwords start empty and are marked as kept. */
function accountRowsOf(list: AuthAccount[] | undefined): AccountRow[] {
  return (list ?? []).map((a) => ({
    username: a.username,
    password: '',
    masked: a.password === MASKED,
    origUsername: a.username,
  }));
}

/** Secret variable rows of stored values (sorted by name), as accountRowsOf. */
function secretRowsOf(vars: Record<string, string> | undefined): SecretRow[] {
  return Object.entries(vars ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, v]) => ({ name, value: '', masked: v === MASKED, origName: name }));
}

/** The form for editing p: secrets start empty and are marked as kept (per environment). */
export function profileToForm(p: AuthProfile): ProfileForm {
  const accounts = accountRowsOf(p.accounts);
  const secretVars = secretRowsOf(p.secret_vars);
  const envs: Record<string, EnvVariantForm> = {};
  for (const [name, v] of Object.entries(p.environments ?? {})) {
    const rows = accountRowsOf(v.accounts);
    envs[name] = { enabled: true, url: v.url ?? '', accounts: rows.length > 0 ? rows : [emptyAccountRow()], secretVars: secretRowsOf(v.secret_vars) };
  }
  const f = p.failure;
  return {
    name: p.name,
    description: p.description ?? '',
    method: p.login.method || 'POST',
    url: p.login.url,
    headers: Object.entries(p.login.headers ?? {}).map(([key, value]) => ({ key, value })),
    body: p.login.body ?? '',
    extract: (p.login.extract ?? []).map((x) => ({ var: x.var, from: x.from, expr: x.expr })),
    expectStatus: String(p.login.expect_status ?? 0),
    accounts: accounts.length > 0 ? accounts : [emptyAccountRow()],
    secretVars,
    envs,
    permanentStatus: (f?.permanent_status ?? []).join(', '),
    permanentBody: (f?.permanent_body ?? []).join('\n'),
    retries: String(f?.retries ?? 0),
    betweenAccountsMs: String(f?.between_accounts_ms ?? 0),
    skipSeconds: String(f?.skip_seconds || DEFAULT_SKIP_SECONDS),
    ttlSeconds: String(p.ttl_seconds ?? 0),
  };
}

// ---------- parsing ----------

/** Result of parseStatusList: the valid statuses and the entries that are not HTTP statuses. */
export interface StatusList {
  values: number[];
  invalid: string[];
}

/** "429, 423" (commas and/or spaces) -> [429, 423]; duplicates are dropped, entries outside 100-599 are reported. */
export function parseStatusList(text: string): StatusList {
  const values: number[] = [];
  const invalid: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    if (part === '') continue;
    const n = /^\d+$/.test(part) ? Number(part) : NaN;
    if (!Number.isInteger(n) || n < 100 || n > 599) invalid.push(part);
    else if (!values.includes(n)) values.push(n);
  }
  return { values, invalid };
}

/** One entry per line, trimmed, blanks dropped. */
export function parseLines(text: string): string[] {
  return text
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/** A whole number within [min, max] or null (empty text and anything else is null). */
export function parseWhole(text: string, min: number, max: number): number | null {
  const s = text.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

// Limits of the server (authprofile.Validate).
const MAX_RETRIES = 10;
const MAX_BETWEEN_MS = 60000;
/** Skip after a permanent failure: the server default (15 min) and cap (24 h). */
export const DEFAULT_SKIP_SECONDS = 900;
const MAX_SKIP_SECONDS = 86400;
const MAX_TTL_SECONDS = 7 * 24 * 3600;

function isBlankKV(r: KVRow): boolean {
  return r.key.trim() === '' && r.value.trim() === '';
}

function isBlankExtract(x: ExtractRow): boolean {
  return x.var.trim() === '' && x.expr.trim() === '';
}

function isBlankAccount(a: AccountRow): boolean {
  return a.username.trim() === '' && a.password === '' && !a.masked;
}

function isBlankSecret(s: SecretRow): boolean {
  return s.name.trim() === '' && s.value === '' && !s.masked;
}

/**
 * f without its blank rows (so the row numbers in server messages such as
 * accounts[1].username match the rows the user sees after a save attempt).
 */
export function pruneBlankRows(f: ProfileForm): ProfileForm {
  const envs: Record<string, EnvVariantForm> = {};
  for (const [name, v] of Object.entries(f.envs)) {
    envs[name] = { ...v, accounts: v.accounts.filter((a) => !isBlankAccount(a)), secretVars: v.secretVars.filter((s) => !isBlankSecret(s)) };
  }
  return {
    ...f,
    headers: f.headers.filter((r) => !isBlankKV(r)),
    extract: f.extract.filter((x) => !isBlankExtract(x)),
    accounts: f.accounts.filter((a) => !isBlankAccount(a)),
    secretVars: f.secretVars.filter((s) => !isBlankSecret(s)),
    envs,
  };
}

// ---------- form -> request ----------

/** The password to send: the typed one, "***" for a kept one, else "". */
export function passwordToSend(a: Pick<AccountRow, 'password' | 'masked'>): string {
  if (a.password !== '') return a.password;
  return a.masked ? MASKED : '';
}

/** The secret variable value to send (same rule as passwordToSend). */
export function secretToSend(s: Pick<SecretRow, 'value' | 'masked'>): string {
  if (s.value !== '') return s.value;
  return s.masked ? MASKED : '';
}

function accountsToRequest(rows: AccountRow[]): AuthAccount[] {
  return rows.filter((a) => !isBlankAccount(a)).map((a) => ({ username: a.username.trim(), password: passwordToSend(a) }));
}

function secretsToRequest(rows: SecretRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of rows.filter((x) => !isBlankSecret(x))) out[s.name.trim()] = secretToSend(s);
  return out;
}

/**
 * The request body of f. Blank rows are dropped, text is trimmed where the
 * server trims too, and secrets the user did not retype go back as "***".
 * Call validateProfileForm first: numbers that do not parse become 0.
 */
export function formToRequest(f: ProfileForm): AuthProfileRequest {
  const headers: Record<string, string> = {};
  for (const r of f.headers) if (r.key.trim() !== '') headers[r.key.trim()] = r.value;
  const secret_vars = secretsToRequest(f.secretVars);
  const environments: Record<string, AuthProfileEnv> = {};
  for (const name of Object.keys(f.envs).sort()) {
    const v = f.envs[name];
    if (!v.enabled) continue;
    const out: AuthProfileEnv = { accounts: accountsToRequest(v.accounts), secret_vars: secretsToRequest(v.secretVars) };
    if (v.url.trim() !== '') out.url = v.url.trim();
    environments[name] = out;
  }
  return {
    name: f.name.trim(),
    description: f.description.trim(),
    login: {
      method: f.method || 'POST',
      url: f.url.trim(),
      headers,
      body: f.body,
      extract: f.extract
        .filter((x) => !isBlankExtract(x))
        .map((x) => ({ var: x.var.trim(), from: x.from, expr: x.expr.trim() })),
      expect_status: parseWhole(f.expectStatus, 0, 599) ?? 0,
    },
    accounts: accountsToRequest(f.accounts),
    secret_vars,
    ...(Object.keys(environments).length > 0 ? { environments } : {}),
    failure: {
      permanent_status: parseStatusList(f.permanentStatus).values,
      permanent_body: parseLines(f.permanentBody),
      retries: parseWhole(f.retries, 0, MAX_RETRIES) ?? 0,
      between_accounts_ms: parseWhole(f.betweenAccountsMs, 0, MAX_BETWEEN_MS) ?? 0,
      skip_seconds: parseWhole(f.skipSeconds, 0, MAX_SKIP_SECONDS) ?? 0,
    },
    ttl_seconds: parseWhole(f.ttlSeconds, 0, MAX_TTL_SECONDS) ?? 0,
  };
}

// ---------- validation ----------

/** An absolute http(s) URL or one that starts with {{env.KEY}} (what the server accepts as a login URL). */
export function isLoginUrl(url: string): boolean {
  const u = url.trim();
  return /^https?:\/\/[^\s/]+/i.test(u) || /^\{\{\s*env\.[A-Za-z0-9_-]+\s*\}\}/.test(u);
}

/**
 * Accounts and secret variables of one environment ("" = base, else
 * "environments.<name>." as the server's problem paths).
 */
function validateCredentials(add: (k: string, msg: string) => void, prefix: string, rows: AccountRow[], vars: SecretRow[]): void {
  const accounts = rows.filter((a) => !isBlankAccount(a));
  if (accounts.length === 0) add(`${prefix}accounts`, t('settings:authProfiles.errors.accountRequired'));
  const seen = new Set<string>();
  accounts.forEach((a, i) => {
    const name = a.username.trim();
    if (name === '') add(`${prefix}accounts[${i}].username`, t('settings:authProfiles.errors.usernameRequired'));
    else if (seen.has(name)) add(`${prefix}accounts[${i}].username`, t('settings:authProfiles.errors.usernameDuplicate', { name }));
    seen.add(name);
    if (a.masked && a.password === '' && name !== a.origUsername) {
      add(`${prefix}accounts[${i}].password`, t('settings:authProfiles.errors.passwordAfterRename'));
    }
  });

  const secrets = vars.filter((s) => !isBlankSecret(s));
  const names = new Set<string>();
  secrets.forEach((s, i) => {
    const name = s.name.trim();
    if (name === '' || /[{}\s]/.test(name) || name === 'username' || name === 'password') {
      add(`${prefix}secret_vars[${i}]`, t('settings:authProfiles.errors.secretName'));
    } else if (names.has(name)) {
      add(`${prefix}secret_vars[${i}]`, t('settings:authProfiles.errors.secretDuplicate', { name }));
    }
    names.add(name);
    if (s.masked && s.value === '' && name !== s.origName) {
      add(`${prefix}secret_vars[${i}]`, t('settings:authProfiles.errors.secretAfterRename'));
    }
  });
}

/**
 * Problems the browser can see before sending, keyed like the server's
 * "field: message" details (name, login.url, accounts[0].password ...).
 * The server stays the authority; this saves a round trip and catches the
 * one case it would accept silently: a kept secret whose username / name
 * was changed (the stored value is looked up by that name and not found).
 */
export function validateProfileForm(f: ProfileForm): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (k: string, msg: string) => (out[k] ??= []).push(msg);

  if (f.name.trim() === '') add('name', t('settings:authProfiles.errors.nameRequired'));
  if (!isLoginUrl(f.url)) add('login.url', t('settings:authProfiles.errors.urlInvalid'));
  if (f.expectStatus.trim() !== '') {
    const n = parseWhole(f.expectStatus, 0, 599);
    if (n === null || (n !== 0 && n < 100)) add('login.expect_status', t('settings:authProfiles.errors.expectStatus'));
  }

  const extract = f.extract.filter((x) => !isBlankExtract(x));
  extract.forEach((x, i) => {
    if (x.var.trim() === '' || x.expr.trim() === '') add(`login.extract[${i}]`, t('settings:authProfiles.errors.extractRow'));
  });

  validateCredentials(add, '', f.accounts, f.secretVars);
  for (const name of Object.keys(f.envs).sort()) {
    const v = f.envs[name];
    if (!v.enabled) continue;
    const prefix = `environments.${name}.`;
    if (v.url.trim() !== '' && !isLoginUrl(v.url)) add(`${prefix}url`, t('settings:authProfiles.errors.urlInvalid'));
    validateCredentials(add, prefix, v.accounts, v.secretVars);
  }

  const ps = parseStatusList(f.permanentStatus);
  if (ps.invalid.length > 0) {
    add('failure.permanent_status', t('settings:authProfiles.errors.permanentStatus', { list: ps.invalid.join(', ') }));
  }
  if (parseWhole(f.retries, 0, MAX_RETRIES) === null) {
    add('failure.retries', t('settings:authProfiles.errors.range', { min: 0, max: MAX_RETRIES }));
  }
  if (parseWhole(f.betweenAccountsMs, 0, MAX_BETWEEN_MS) === null) {
    add('failure.between_accounts_ms', t('settings:authProfiles.errors.range', { min: 0, max: MAX_BETWEEN_MS }));
  }
  if (parseWhole(f.skipSeconds, 0, MAX_SKIP_SECONDS) === null) {
    add('failure.skip_seconds', t('settings:authProfiles.errors.range', { min: 0, max: MAX_SKIP_SECONDS }));
  }
  if (parseWhole(f.ttlSeconds, 0, MAX_TTL_SECONDS) === null) {
    add('ttl_seconds', t('settings:authProfiles.errors.range', { min: 0, max: MAX_TTL_SECONDS }));
  }
  return out;
}

/**
 * Field errors of a failed save: validation details ("field: message") by
 * field, and a 409 (duplicate name) under "name". Anything else maps to
 * nothing (the caller shows the alert).
 */
export function saveErrorFields(status: number, message: string, details: string[]): Record<string, string[]> {
  // "environments.dev-2.accounts[0].username: ..." : environment names may contain '-', which fieldErrors does not read.
  const out: Record<string, string[]> = {};
  const rest: string[] = [];
  for (const d of details) {
    const m = /^(environments\.[a-z0-9][a-z0-9-]*(?:[.[][a-z0-9_.[\]]*)?): (.+)$/.exec(d);
    if (m) (out[m[1]] ??= []).push(trServer(m[2]));
    else rest.push(d);
  }
  for (const [k, v] of Object.entries(fieldErrors(rest))) (out[k] ??= []).push(...v);
  if (status === 409) (out.name ??= []).push(trServer(message));
  return out;
}

/** Messages for the keys and their sub-keys: "accounts" matches accounts[0].username and accounts.x. */
export function errorsUnder(fe: Record<string, string[]>, ...keys: string[]): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(fe)) {
    if (keys.some((key) => k === key || k.startsWith(`${key}.`) || k.startsWith(`${key}[`))) out.push(...v);
  }
  return out;
}

// ---------- list display ----------

/** Host of the login URL for the list ("" when it does not parse). */
export function loginHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** Variables a profile defines for steps: its extracts and secret variable names, sorted (authprofile.Vars). */
export function profileVars(p: Pick<AuthProfile, 'login' | 'secret_vars'>): string[] {
  const names = new Set<string>();
  for (const x of p.login?.extract ?? []) if (x.var.trim() !== '') names.add(x.var.trim());
  for (const k of Object.keys(p.secret_vars ?? {})) names.add(k);
  return [...names].sort();
}

export type StatusTone = 'good' | 'bad' | '';

/** Short cache state: cached, failed (last login failed, nothing cached) or not cached. */
export function cacheLabel(st: AuthProfileStatus): string {
  if (st.cached) return t('settings:authProfiles.status.cached');
  return st.last_error ? t('settings:authProfiles.status.failed') : t('settings:authProfiles.status.notCached');
}

export function cacheTone(st: AuthProfileStatus): StatusTone {
  if (st.cached) return 'good';
  return st.last_error ? 'bad' : '';
}

/** One "label: value" line of the status column. */
export interface StatusLine {
  label: string;
  value: string;
  tone?: StatusTone;
}

/**
 * The details of a profile's cache: account, obtained, expires, logins and
 * the last error. Nothing is made up: a field the server did not send is
 * left out (a cached login without expires_at has no TTL: "until a 401").
 */
export function statusLines(st: AuthProfileStatus): StatusLine[] {
  const out: StatusLine[] = [];
  if (st.cached) {
    if (st.account) out.push({ label: t('settings:authProfiles.status.account'), value: st.account });
    if (st.obtained_at) out.push({ label: t('settings:authProfiles.status.obtained'), value: fmtDateTime(st.obtained_at) });
    out.push({
      label: t('settings:authProfiles.status.expires'),
      value: st.expires_at ? fmtDateTime(st.expires_at) : t('settings:authProfiles.status.untilUnauthorized'),
    });
  }
  out.push({ label: t('settings:authProfiles.status.logins'), value: String(st.logins ?? 0) });
  if (st.last_error) {
    const when = st.last_error_at ? ` (${fmtDateTime(st.last_error_at)})` : '';
    out.push({ label: t('settings:authProfiles.status.lastError'), value: trServer(st.last_error) + when, tone: 'bad' });
  }
  return out;
}

/** Outcome line of "Try login". */
export function tryResultText(r: { ok: boolean; account?: string; error?: string }): string {
  if (r.ok) return r.account ? t('settings:authProfiles.try.okAs', { account: r.account }) : t('settings:authProfiles.try.ok');
  return r.error ? trServer(r.error) : t('settings:authProfiles.try.failed');
}

/** Sorted by name (the list the editor dropdown shows). */
export function sortedByName(list: AuthProfileView[]): AuthProfileView[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- environment variants (the dialog's tabs) ----------

/** A variant with one empty account row, switched on. */
export function newVariantForm(): EnvVariantForm {
  return { enabled: true, url: '', accounts: [emptyAccountRow()], secretVars: [] };
}

/** f with the variant of env replaced by the patch (a missing variant starts as a switched-off one). */
export function patchVariant(f: ProfileForm, env: string, patch: Partial<EnvVariantForm>): ProfileForm {
  const cur = f.envs[env] ?? { ...newVariantForm(), enabled: false };
  return { ...f, envs: { ...f.envs, [env]: { ...cur, ...patch } } };
}

/** The "use in this environment" switch: switching on starts an empty variant, off keeps what was typed. */
export function setVariantEnabled(f: ProfileForm, env: string, on: boolean): ProfileForm {
  if (on && !f.envs[env]) return { ...f, envs: { ...f.envs, [env]: newVariantForm() } };
  return patchVariant(f, env, { enabled: on });
}

/**
 * "Copy from the base environment": adds the base environment's usernames and
 * secret variable names that env's variant does not have yet, with empty
 * values (a stored value is masked and cannot be copied). Rows already in the
 * variant stay as they are; the variant is switched on.
 */
export function copyFromBase(f: ProfileForm, env: string): ProfileForm {
  const cur = f.envs[env] ?? newVariantForm();
  const accounts = cur.accounts.filter((a) => !isBlankAccount(a));
  const haveUsers = new Set(accounts.map((a) => a.username.trim()));
  for (const a of f.accounts) {
    const name = a.username.trim();
    if (name !== '' && !haveUsers.has(name)) {
      haveUsers.add(name);
      accounts.push({ ...emptyAccountRow(), username: name });
    }
  }
  const secretVars = cur.secretVars.filter((s) => !isBlankSecret(s));
  const haveNames = new Set(secretVars.map((s) => s.name.trim()));
  for (const s of f.secretVars) {
    const name = s.name.trim();
    if (name !== '' && !haveNames.has(name)) {
      haveNames.add(name);
      secretVars.push({ ...emptySecretRow(), name });
    }
  }
  return patchVariant(f, env, { enabled: true, accounts: accounts.length > 0 ? accounts : [emptyAccountRow()], secretVars });
}

/** One tab of the dialog. */
export interface EnvTab {
  /** '' = the base environment, else the environment name. */
  key: string;
  label: string;
  base: boolean;
  /** The environment is switched off in Settings › Environments. */
  disabled: boolean;
  /** The environment exists in Settings › Environments (a variant of a deleted one does not). */
  known: boolean;
}

/**
 * The tabs: the base environment first, then the other environments in the
 * order of the table, then variants whose environment no longer exists (so
 * they can be seen and switched off). Without the environments setting only
 * the base tab and such variants remain.
 */
export function envTabs(cfg: EnvironmentConfig | undefined, envs: Record<string, EnvVariantForm>): EnvTab[] {
  const base = cfg ? baseEnv(cfg) : undefined;
  const tabs: EnvTab[] = [{ key: '', label: base ? envLabel(base) : t('settings:authProfiles.env.base'), base: true, disabled: false, known: true }];
  const seen = new Set<string>();
  for (const e of cfg?.environments ?? []) {
    if (e.base) continue;
    seen.add(e.name);
    tabs.push({ key: e.name, label: envLabel(e), base: false, disabled: !e.enabled, known: true });
  }
  for (const name of Object.keys(envs).sort()) {
    if (!seen.has(name)) tabs.push({ key: name, label: name, base: false, disabled: false, known: false });
  }
  return tabs;
}

/** What a login URL field shows for an environment. */
export interface ResolvedLoginUrl {
  /** The address the login goes to; '' when it cannot be told. */
  url: string;
  /** {{env.KEY}} of the URL that have no value in the environment. */
  missing: string[];
  /** Host the URL still has although it is not an address of the environment (a base address with no counterpart). */
  foreignHost: string;
}

const NO_URL: ResolvedLoginUrl = { url: '', missing: [], foreignHost: '' };

/**
 * The login address in environment envName ('' = base) as the server works
 * it out: the variant's own URL, else the base one; {{env.KEY}} replaced by
 * the environment's value; and, outside the base environment, a plain address
 * moved to the environment's address of the same key (a base origin becomes
 * the other environment's value of the same url variable).
 */
export function resolveLoginUrl(cfg: EnvironmentConfig | undefined, envName: string, baseUrl: string, ownUrl: string): ResolvedLoginUrl {
  const raw = (envName === '' ? baseUrl : ownUrl.trim() !== '' ? ownUrl : baseUrl).trim();
  const env = cfg ? (envName === '' ? baseEnv(cfg) : findEnv(cfg, envName)) : undefined;
  if (raw === '' || !cfg || !env) return NO_URL;
  const hasRef = envRefsIn(raw).length > 0;
  const url = hasRef ? expandEnvRefs(cfg, env, raw) : env.base ? raw : resolveForEnv(cfg, env, raw);
  const missing = envRefsIn(url);
  if (missing.length > 0) return { url: '', missing, foreignHost: '' };
  if (env.base) return { url, missing: [], foreignHost: '' };
  const own = new Set<string>();
  for (const v of cfg.variables) {
    const h = v.type === 'url' ? hostOf(valueOf(env, v.key)) : '';
    if (h) own.add(h);
  }
  const host = hostOf(url);
  return { url, missing: [], foreignHost: host !== '' && !own.has(host) ? host : '' };
}

// ---------- environment badges of the list ----------

export type EnvBadgeState = 'ready' | 'noAccounts' | 'failed';

/** One environment of a profile in the list. */
export interface EnvBadge {
  /** '' = the base environment, else the environment name. */
  key: string;
  /** Environment name; the base one's when the environments setting is not loaded, else "". */
  name: string;
  base: boolean;
  state: EnvBadgeState;
  tone: StatusTone;
  status: AuthProfileStatus;
  /** "dev ✓ ready" */
  text: string;
}

const NO_STATUS: AuthProfileStatus = { cached: false, logins: 0 };
const STATE_MARK: Record<EnvBadgeState, string> = { ready: '✓', noAccounts: '—', failed: '✗' };

/**
 * ready: the environment has accounts and its last login did not fail (or a
 * login is cached); noAccounts: the profile has none for it; failed: it has
 * accounts, nothing is cached and the last login failed.
 */
export function envBadgeState(hasAccounts: boolean, st: AuthProfileStatus): EnvBadgeState {
  if (!hasAccounts) return 'noAccounts';
  return !st.cached && !!st.last_error ? 'failed' : 'ready';
}

function makeBadge(key: string, name: string, base: boolean, hasAccounts: boolean, status: AuthProfileStatus): EnvBadge {
  const state = envBadgeState(hasAccounts, status);
  const label = name || t('settings:authProfiles.env.base');
  return {
    key,
    name,
    base,
    state,
    tone: state === 'ready' ? 'good' : state === 'failed' ? 'bad' : '',
    status,
    text: `${label} ${STATE_MARK[state]} ${t(`settings:authProfiles.env.state.${state}`)}`,
  };
}

/**
 * The environments of p to show in the list: the base one, every enabled
 * environment of the table, and any other environment p has a variant for.
 * A disabled environment without a variant is left out. Nothing is assumed
 * about an environment the server sent no state for: it has no login yet.
 */
export function profileEnvBadges(p: Pick<AuthProfileView, 'accounts' | 'status' | 'environments' | 'env_status'>, cfg: EnvironmentConfig | undefined): EnvBadge[] {
  const base = cfg ? baseEnv(cfg) : undefined;
  const out: EnvBadge[] = [makeBadge('', base?.name ?? '', true, (p.accounts?.length ?? 0) > 0, p.status ?? NO_STATUS)];
  const variantOf = (name: string) => p.environments?.[name];
  const add = (name: string) => out.push(makeBadge(name, name, false, (variantOf(name)?.accounts?.length ?? 0) > 0, p.env_status?.[name] ?? NO_STATUS));
  const seen = new Set<string>();
  for (const e of cfg?.environments ?? []) {
    if (e.base) continue;
    seen.add(e.name);
    if (e.enabled || variantOf(e.name)) add(e.name);
  }
  for (const name of Object.keys(p.environments ?? {}).sort()) if (!seen.has(name)) add(name);
  return out;
}

/** The badges "Try login" and "Forget" can act on: the base one and those with accounts. */
export function actionableBadges(badges: EnvBadge[]): EnvBadge[] {
  return badges.filter((b) => b.base || b.state !== 'noAccounts');
}

/**
 * statusLines of one environment of the list. A non-base environment with no
 * login attempt yet has none; the last error names the environment.
 */
export function envStatusLines(b: EnvBadge): StatusLine[] {
  const st = b.status;
  if (!b.base && !st.cached && !st.last_error && (st.logins ?? 0) === 0) return [];
  const lastError = t('settings:authProfiles.status.lastError');
  return statusLines(st).map((l) =>
    l.label === lastError && b.name !== '' ? { ...l, label: t('settings:authProfiles.status.lastErrorIn', { env: b.name }) } : l,
  );
}

/**
 * The messages that belong to one tab of the dialog ('' = base): the login
 * URL, accounts and secret variables of the base environment, or everything
 * under environments.<name> of a variant.
 */
export function tabErrors(fe: Record<string, string[]>, key: string): string[] {
  return key === '' ? errorsUnder(fe, 'login.url', 'accounts', 'secret_vars') : errorsUnder(fe, `environments.${key}`);
}

/** f with at least one account row in the base environment and in every variant (the dialog always shows one). */
export function ensureAccountRows(f: ProfileForm): ProfileForm {
  const envs: Record<string, EnvVariantForm> = {};
  for (const [name, v] of Object.entries(f.envs)) envs[name] = v.accounts.length > 0 ? v : { ...v, accounts: [emptyAccountRow()] };
  return { ...f, accounts: f.accounts.length > 0 ? f.accounts : [emptyAccountRow()], envs };
}
