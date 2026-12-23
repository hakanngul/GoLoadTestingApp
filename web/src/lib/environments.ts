// Helpers of environments (Settings > Environments, the run start dialog and
// the URL chips of the editors; server side: internal/environ/environ.go).
//
// The configuration is a table: variables (keys) are the rows, environments
// the columns, and each environment holds its OWN value of every key. Tests
// use a value as {{env.KEY}}. Tests are written for the base environment: a
// run in another environment replaces the base environment's values written
// in the test (addresses, auth profile) by that environment's value of the
// same key, and refuses to start when a host the test then targets is not
// one of the environment's own addresses.
//
// checkEnvironment() repeats that check in the browser so the start dialog
// can warn before the click; the server stays the authority.
import { parse } from 'yaml';
import type {
  AuthProfileView,
  EnvVar,
  EnvVarType,
  Environment,
  EnvironmentConfig,
  EnvironmentConfigPut,
  EnvironmentPut,
} from '../api/types';
import { t } from '../i18n/index.ts';

/** Environment names: 1-40 lower-case letters, digits or '-', not starting with '-'. */
export const ENV_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Variable keys: a letter, then letters, digits, '_' or '-' (at most 60). */
export const ENV_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,59}$/;
/** Longest text value. */
export const MAX_TEXT_VALUE = 2000;
/** Table groups in display order. */
export const VAR_TYPES: EnvVarType[] = ['url', 'profile', 'text'];
/**
 * Types a new variable can have. Profile variables are not offered: auth
 * profiles keep their own per-environment logins (Settings › Auth profiles);
 * an existing one (renaming a profile per environment) stays editable.
 */
export const NEW_VAR_TYPES: EnvVarType[] = ['url', 'text'];

/** Groups the Environments table shows: the profile group only while such variables exist. */
export function visibleVarTypes(cfg: Pick<EnvironmentConfig, 'variables'>): EnvVarType[] {
  return VAR_TYPES.filter((ty) => ty !== 'profile' || cfg.variables.some((v) => v.type === 'profile'));
}

/** Type choices of the variable dialog: the new-variable types, plus the edited variable's own. */
export function varTypeChoices(current?: EnvVarType): EnvVarType[] {
  return current && !NEW_VAR_TYPES.includes(current) ? VAR_TYPES.filter((ty) => NEW_VAR_TYPES.includes(ty) || ty === current) : NEW_VAR_TYPES;
}
/** The configuration layout this UI writes. */
export const ENV_CONFIG_VERSION = 2;

/** How a test refers to a variable: {{env.KEY}}. */
export function envRef(key: string): string {
  return `{{env.${key}}}`;
}

const REF_SOURCE = String.raw`\{\{\s*env\.([A-Za-z0-9_-]+)\s*\}\}`;
/** A {{env.KEY}} reference at the very start of a text. */
const LEADING_REF_RE = /^\{\{\s*env\.[A-Za-z0-9_-]+\s*\}\}/;

/** Keys of the {{env.KEY}} references in a text, in order of first use. */
export function envRefsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(new RegExp(REF_SOURCE, 'g'))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

// ---------- origins ----------

export type OriginError = 'invalid' | 'scheme' | 'extra';

/**
 * Checks an address the way the server does (environ.NormalizeOrigin):
 * absolute http(s) URL with a host and nothing else ("/" is accepted). Returns
 * the normalized "scheme://host[:port]" in lower case, or why it is not one.
 */
export function parseOrigin(s: string): { origin: string } | { error: OriginError } {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)(.*)$/.exec(s.trim());
  if (!m) return { error: 'invalid' };
  const [, scheme, authority, rest] = m;
  if (authority === '' || /\s/.test(authority)) return { error: 'invalid' };
  const sch = scheme.toLowerCase();
  if (sch !== 'http' && sch !== 'https') return { error: 'scheme' };
  if (authority.includes('@') || (rest !== '' && rest !== '/')) return { error: 'extra' };
  if (!/^[^\s:]+(:\d{1,5})?$/.test(authority) && !/^\[[0-9a-fA-F:.]+\](:\d{1,5})?$/.test(authority)) return { error: 'invalid' };
  return { origin: `${sch}://${authority.toLowerCase()}` };
}

/** The translated reason an address is not valid, or null when it is. */
export function originProblem(s: string): string | null {
  const r = parseOrigin(s);
  if ('origin' in r) return null;
  return t(`settings:environments.origin.${r.error}`);
}

/** The WebSocket form of an origin: https -> wss, http -> ws (as the server does). */
export function wsForm(origin: string): string {
  if (origin.startsWith('https://')) return `wss://${origin.slice('https://'.length)}`;
  if (origin.startsWith('http://')) return `ws://${origin.slice('http://'.length)}`;
  return origin;
}

/** Lower-case host[:port] of an absolute URL, '' when there is none or it is a template. */
export function hostOf(url: string): string {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(url.trim());
  if (!m) return '';
  const authority = m[1].slice(m[1].lastIndexOf('@') + 1);
  // "{{var}}" in the host: resolved per iteration, the server cannot vet it either.
  if (authority.includes('{') || authority.includes('}')) return '';
  return authority.toLowerCase();
}

// ---------- what a test targets ----------

export interface ScenarioTargets {
  /** base_url and the absolute http(s)/ws(s) step paths, as the server collects them. */
  urls: string[];
  /** auth.profile, '' when the test names none. */
  profile: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function targetsOfDoc(doc: Record<string, unknown>): ScenarioTargets {
  const urls: string[] = [];
  const target = doc.target;
  if (isRecord(target) && typeof target.base_url === 'string' && target.base_url.trim() !== '') urls.push(target.base_url);
  if (Array.isArray(doc.steps)) {
    for (const st of doc.steps) {
      if (!isRecord(st) || typeof st.path !== 'string') continue;
      if (/^(https?|wss?):\/\//i.test(st.path.trim())) urls.push(st.path);
    }
  }
  const auth = doc.auth;
  const profile = isRecord(auth) && typeof auth.profile === 'string' ? auth.profile.trim() : '';
  return { urls, profile };
}

/** Targets of a scenario YAML; null when the text is not a YAML mapping. */
export function scenarioTargets(yamlText: string): ScenarioTargets | null {
  const doc = parseYamlMap(yamlText);
  return doc ? targetsOfDoc(doc) : null;
}

function parseYamlMap(yamlText: string): Record<string, unknown> | null {
  let doc: unknown;
  try {
    doc = parse(yamlText);
  } catch {
    return null;
  }
  return isRecord(doc) ? doc : null;
}

/** Every string value of a parsed YAML document (never the keys). */
function collectStrings(v: unknown, out: string[]): void {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out);
  else if (isRecord(v)) for (const x of Object.values(v)) collectStrings(x, out);
}

function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (isRecord(v)) {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = mapStrings(x, f);
    return o;
  }
  return v;
}

// ---------- table accessors ----------

/** Display name: the label, or the name without one. */
export function envLabel(env: Pick<Environment, 'name' | 'label'>): string {
  return env.label?.trim() || env.name;
}

/** The environment called name. */
export function findEnv(cfg: EnvironmentConfig | undefined, name: string): Environment | undefined {
  return cfg?.environments.find((e) => e.name === name);
}

/** The base environment (the one the tests are written for). */
export function baseEnv(cfg: Pick<EnvironmentConfig, 'environments'>): Environment | undefined {
  return cfg.environments.find((e) => e.base);
}

/** Value of a variable in an environment ('' when it has none). */
export function valueOf(env: Pick<Environment, 'values'> | undefined, key: string): string {
  return (env?.values?.[key] ?? '').trim();
}

/** The variables of one type, in table order. */
export function varsOfType(cfg: Pick<EnvironmentConfig, 'variables'>, type: EnvVarType): EnvVar[] {
  return cfg.variables.filter((v) => v.type === type);
}

// ---------- replacing base values by an environment's (as the server does) ----------

interface Replacement {
  from: string;
  to: string;
}

/**
 * The origins to replace in a run in env: each url variable's base value
 * (and its WebSocket form) by env's value. Longer origins go first so that
 * https://a.b.c:8443 is not cut by https://a.b.c. A non-base environment
 * only; empty values on either side are skipped.
 */
function replacements(cfg: EnvironmentConfig, env: Environment): Replacement[] {
  const base = baseEnv(cfg);
  const out: Replacement[] = [];
  if (!base || env.base) return out;
  for (const v of cfg.variables) {
    if (v.type !== 'url') continue;
    const from = parseOrigin(valueOf(base, v.key));
    const to = parseOrigin(valueOf(env, v.key));
    if (!('origin' in from) || !('origin' in to)) continue;
    out.push({ from: from.origin, to: to.origin });
    out.push({ from: wsForm(from.origin), to: wsForm(to.origin) });
  }
  return out.sort((a, b) => b.from.length - a.from.length);
}

function isHostChar(c: string): boolean {
  return /[A-Za-z0-9\-.:_]/.test(c);
}

/**
 * Replaces every whole occurrence of origin in s: case-insensitive, and not
 * followed by a character that would make it another host or port ("https://api.x.de"
 * is replaced in "https://api.x.de/a?b" but not in "https://api.x.dev" or
 * "https://api.x.de:8443").
 */
export function replaceOrigin(s: string, origin: string, to: string): string {
  if (origin === '') return s;
  let lower = s.toLowerCase();
  if (lower.length !== s.length) lower = s;
  let out = '';
  let i = 0;
  for (;;) {
    const j = lower.indexOf(origin, i);
    if (j < 0) break;
    const end = j + origin.length;
    if (end < s.length && isHostChar(s[end])) {
      out += s.slice(i, end);
      i = end;
      continue;
    }
    out += s.slice(i, j) + to;
    i = end;
  }
  return i === 0 ? s : out + s.slice(i);
}

/**
 * s as a run in env sees it: {{env.KEY}} replaced by env's value (a reference
 * with no key or no value stays as written) and the base origins by env's
 * addresses. Outside the base environment only.
 */
export function resolveForEnv(cfg: EnvironmentConfig, env: Environment, s: string): string {
  return resolveWith(cfg, env, replacements(cfg, env), s);
}

/** s with each {{env.KEY}} replaced by env's value; a reference with no such key or no value stays as written. */
export function expandEnvRefs(cfg: Pick<EnvironmentConfig, 'variables'>, env: Pick<Environment, 'values'>, s: string): string {
  return s.replace(new RegExp(REF_SOURCE, 'g'), (m, key: string) => {
    const known = cfg.variables.some((v) => v.key === key);
    const val = valueOf(env, key);
    return known && val !== '' ? val : m;
  });
}

function resolveWith(cfg: EnvironmentConfig, env: Environment, reps: Replacement[], s: string): string {
  let r = expandEnvRefs(cfg, env, s);
  for (const x of reps) r = replaceOrigin(r, x.from, x.to);
  return r;
}

// ---------- check before a run ----------

export interface EnvCheck {
  /** {{env.KEY}} of the test with no such variable (sorted). */
  unknownRefs: string[];
  /** {{env.KEY}} of the test whose variable has no value in the environment (sorted). */
  missingRefs: string[];
  /** Hosts of the test (after the replacement) that are not addresses of the environment (sorted, unique). */
  unmappedHosts: string[];
  /**
   * auth.profile of the test when it has no accounts for the environment (no
   * variant for it and no profile row that maps it), else ''.
   */
  unmappedProfile: string;
}

/** What checkEnvironment needs to know of an auth profile. */
export type ProfileVariants = Pick<AuthProfileView, 'name' | 'environments'>;

export const NO_ENV_PROBLEMS: EnvCheck = { unknownRefs: [], missingRefs: [], unmappedHosts: [], unmappedProfile: '' };

/** True when the check found nothing to warn about. */
export function envCheckOk(c: EnvCheck): boolean {
  return c.unknownRefs.length === 0 && c.missingRefs.length === 0 && c.unmappedHosts.length === 0 && c.unmappedProfile === '';
}

/**
 * What the server would refuse (HTTP 400) when the test runs in env:
 * (a) {{env.KEY}} references with an unknown key or no value in env, in any
 * environment; and, outside the base environment, (b) hosts the test targets
 * that are not among env's url values once the base values written in the test
 * are replaced by env's, and (c) an auth.profile that is neither one of env's
 * profile values nor the base value of a profile variable env has a value for,
 * and which has no variant (accounts) for env either.
 *
 * profiles are the auth profiles: undefined = not known to the caller, the
 * profile rule (c) alone applies; null = not loaded (yet), a profile is not
 * reported; a list = a profile with a variant for env is fine.
 */
export function checkEnvironment(
  yamlText: string,
  cfg: EnvironmentConfig,
  env: Environment,
  profiles?: ProfileVariants[] | null,
): EnvCheck {
  const doc = parseYamlMap(yamlText);
  if (!doc) return NO_ENV_PROBLEMS;
  const strings: string[] = [];
  collectStrings(doc, strings);
  const unknown = new Set<string>();
  const missing = new Set<string>();
  for (const s of strings) {
    for (const key of envRefsIn(s)) {
      if (!cfg.variables.some((v) => v.key === key)) unknown.add(key);
      else if (valueOf(env, key) === '') missing.add(key);
    }
  }
  const out: EnvCheck = { unknownRefs: [...unknown].sort(), missingRefs: [...missing].sort(), unmappedHosts: [], unmappedProfile: '' };
  if (env.base) return out;

  const reps = replacements(cfg, env);
  const resolved = mapStrings(doc, (s) => resolveWith(cfg, env, reps, s));
  const targets = targetsOfDoc(resolved as Record<string, unknown>);

  const own = new Set<string>();
  for (const v of cfg.variables) {
    if (v.type !== 'url') continue;
    const h = hostOf(valueOf(env, v.key));
    if (h) own.add(h);
  }
  const hosts = new Set<string>();
  for (const u of targets.urls) {
    const h = hostOf(u);
    if (h && !own.has(h)) hosts.add(h);
  }
  out.unmappedHosts = [...hosts].sort();

  const profile = targets.profile;
  if (profile !== '' && !profile.includes('{{env.')) {
    const base = baseEnv(cfg);
    const profileVars = varsOfType(cfg, 'profile');
    const isOwn = profileVars.some((v) => valueOf(env, v.key) === profile);
    const mapped = profileVars.some((v) => valueOf(base, v.key) === profile && valueOf(env, v.key) !== '');
    const variant = (profiles ?? []).some((p) => p.name === profile && p.environments?.[env.name] !== undefined);
    if (!isOwn && !mapped && !variant && profiles !== null) out.unmappedProfile = profile;
  }
  return out;
}

// ---------- editing the configuration (immutable updates) ----------

/** A deep copy to edit. */
export function cloneConfig(cfg: EnvironmentConfig): EnvironmentConfig {
  return JSON.parse(JSON.stringify(cfg)) as EnvironmentConfig;
}

function mapEnv(cfg: EnvironmentConfig, name: string, f: (e: Environment) => Environment): EnvironmentConfig {
  return { ...cfg, environments: cfg.environments.map((e) => (e.name === name ? f(e) : e)) };
}

/** Sets one cell; an empty text removes the value ("not available in this environment"). */
export function setValue(cfg: EnvironmentConfig, envName: string, key: string, value: string): EnvironmentConfig {
  return mapEnv(cfg, envName, (e) => {
    const values = { ...e.values };
    if (value === '') delete values[key];
    else values[key] = value;
    return { ...e, values };
  });
}

/** Appends a row (no values yet). The key must be new (validateVarForm checks). */
export function addVariable(cfg: EnvironmentConfig, v: EnvVar): EnvironmentConfig {
  return { ...cfg, variables: [...cfg.variables, cleanVar(v)] };
}

/**
 * Replaces the row called oldKey, keeping its position. A new key is renamed
 * in every environment's values; the values are kept when the type changes.
 */
export function updateVariable(cfg: EnvironmentConfig, oldKey: string, v: EnvVar): EnvironmentConfig {
  const next = cleanVar(v);
  const environments =
    next.key === oldKey
      ? cfg.environments
      : cfg.environments.map((e) => {
          if (!(oldKey in e.values)) return e;
          const values: Record<string, string> = {};
          for (const [k, val] of Object.entries(e.values)) values[k === oldKey ? next.key : k] = val;
          return { ...e, values };
        });
  return { ...cfg, variables: cfg.variables.map((x) => (x.key === oldKey ? next : x)), environments };
}

/** Removes the row and its value in every environment. */
export function deleteVariable(cfg: EnvironmentConfig, key: string): EnvironmentConfig {
  return {
    ...cfg,
    variables: cfg.variables.filter((v) => v.key !== key),
    environments: cfg.environments.map((e) => {
      if (!(key in e.values)) return e;
      const values = { ...e.values };
      delete values[key];
      return { ...e, values };
    }),
  };
}

function cleanVar(v: EnvVar): EnvVar {
  const out: EnvVar = { key: v.key.trim(), type: v.type };
  const d = v.description?.trim();
  if (d) out.description = d;
  return out;
}

/** Why an environment cannot be deleted, or null when it can. */
export function deleteBlock(cfg: EnvironmentConfig, name: string): 'base' | 'default' | 'last' | null {
  const env = findEnv(cfg, name);
  if (!env) return null;
  if (env.base) return 'base';
  if (cfg.default === name) return 'default';
  if (cfg.environments.length <= 1) return 'last';
  return null;
}

/** cfg without the environment called name (the caller checks deleteBlock first). */
export function withoutEnv(cfg: EnvironmentConfig, name: string): EnvironmentConfig {
  return { ...cfg, environments: cfg.environments.filter((e) => e.name !== name) };
}

// ---------- the environment form (new column / pencil) ----------

export interface EnvForm {
  name: string;
  label: string;
  description: string;
  enabled: boolean;
  makeDefault: boolean;
  /** New environments only: name of the environment whose values pre-fill the column ('' = empty). */
  copyFrom: string;
}

export function emptyEnvForm(): EnvForm {
  return { name: '', label: '', description: '', enabled: true, makeDefault: false, copyFrom: '' };
}

export function envToForm(env: Environment, isDefault: boolean): EnvForm {
  return {
    name: env.name,
    label: env.label ?? '',
    description: env.description ?? '',
    enabled: env.enabled,
    makeDefault: isDefault,
    copyFrom: '',
  };
}

export interface EnvFormContext {
  /** Creating (name must be new and valid) or editing (name is fixed). */
  isNew: boolean;
  base: boolean;
  /** Names of the other environments. */
  otherNames: string[];
}

/**
 * Problems of the form by field: "name", "label", "description", "default".
 * Empty when the form can be applied. The server checks again.
 */
export function validateEnvForm(form: EnvForm, ctx: EnvFormContext): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (k: string, m: string) => (out[k] ??= []).push(m);
  const name = form.name.trim();
  if (ctx.isNew) {
    if (!ENV_NAME_RE.test(name)) add('name', t('settings:environments.err.name'));
    else if (ctx.otherNames.includes(name)) add('name', t('settings:environments.err.nameUsed', { name }));
  }
  if (form.label.trim().length > 100) add('label', t('settings:environments.err.label'));
  if (form.description.trim().length > 1000) add('description', t('settings:environments.err.description'));
  if (!ctx.base && !form.enabled && form.makeDefault) add('default', t('settings:environments.err.defaultDisabled'));
  return out;
}

/**
 * cfg with the environment of the form: appended as a new column (values copied
 * from form.copyFrom) when no environment of that name exists, else its
 * label, description and enabled flag replaced. makeDefault makes it the
 * default; unticking it never changes the default (pick another one instead).
 */
export function applyEnvForm(cfg: EnvironmentConfig, form: EnvForm): EnvironmentConfig {
  const name = form.name.trim();
  const label = form.label.trim();
  const description = form.description.trim();
  const existing = findEnv(cfg, name);
  let next: EnvironmentConfig;
  if (existing) {
    next = mapEnv(cfg, name, (e) => {
      const upd: Environment = { ...e, enabled: e.base ? true : form.enabled };
      if (label) upd.label = label;
      else delete upd.label;
      if (description) upd.description = description;
      else delete upd.description;
      return upd;
    });
  } else {
    const src = findEnv(cfg, form.copyFrom);
    const env: Environment = { name, enabled: form.enabled, values: src ? { ...src.values } : {}, hosts: [], profiles: [] };
    if (label) env.label = label;
    if (description) env.description = description;
    next = { ...cfg, environments: [...cfg.environments, env] };
  }
  return form.makeDefault ? { ...next, default: name } : next;
}

// ---------- the variable form (new row / pencil) ----------

export interface VarForm {
  key: string;
  type: EnvVarType;
  description: string;
}

export function emptyVarForm(type: EnvVarType): VarForm {
  return { key: '', type, description: '' };
}

export function varToForm(v: EnvVar): VarForm {
  return { key: v.key, type: v.type, description: v.description ?? '' };
}

/** Problems of the variable form by field: "key", "description". The server checks again. */
export function validateVarForm(form: VarForm, ctx: { oldKey?: string; keys: string[] }): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (k: string, m: string) => (out[k] ??= []).push(m);
  const key = form.key.trim();
  if (!ENV_KEY_RE.test(key)) add('key', t('settings:environments.err.key'));
  else if (key !== ctx.oldKey && ctx.keys.includes(key)) add('key', t('settings:environments.err.keyUsed', { key }));
  if (form.description.trim().length > 500) add('description', t('settings:environments.err.varDescription'));
  return out;
}

/** The row the form describes. */
export function formToVar(form: VarForm): EnvVar {
  return cleanVar({ key: form.key, type: form.type, description: form.description });
}

// ---------- cell validation ----------

/** Id of a cell in the problems map. */
export function cellKey(envName: string, key: string): string {
  return `${envName}\u0000${key}`;
}

/**
 * Problems of the table cells by cellKey(): a url value must be an origin,
 * a text at most 2000 characters, and in the base environment two url (or two
 * profile) variables must not share a value (the later one is flagged, as
 * the server does). Empty cells are fine.
 */
export function validateCells(cfg: EnvironmentConfig): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of cfg.environments) {
    const seen = new Map<string, string>(); // type + value -> key
    for (const v of cfg.variables) {
      const raw = valueOf(e, v.key);
      if (raw === '') continue;
      const id = cellKey(e.name, v.key);
      let value = raw;
      if (v.type === 'url') {
        const p = parseOrigin(raw);
        if ('error' in p) {
          out[id] = t(`settings:environments.origin.${p.error}`);
          continue;
        }
        value = p.origin;
      } else if (v.type === 'text' && raw.length > MAX_TEXT_VALUE) {
        out[id] = t('settings:environments.err.textLong', { max: MAX_TEXT_VALUE });
        continue;
      }
      if (e.base && v.type !== 'text') {
        const slot = `${v.type}\u0000${value}`;
        const other = seen.get(slot);
        if (other !== undefined) out[id] = t('settings:environments.err.baseDup', { value, key: other });
        else seen.set(slot, v.key);
      }
    }
  }
  return out;
}

// ---------- saving ----------

/**
 * The body to PUT: derived fields (hosts, profiles) left out, values trimmed
 * and empty ones dropped, values of unknown keys dropped, the version kept.
 */
export function toPutBody(cfg: EnvironmentConfig): EnvironmentConfigPut {
  const variables = cfg.variables.map(cleanVar);
  const environments: EnvironmentPut[] = cfg.environments.map((e) => {
    const values: Record<string, string> = {};
    for (const v of variables) {
      const val = valueOf(e, v.key);
      if (val !== '') values[v.key] = val;
    }
    const out: EnvironmentPut = { name: e.name.trim(), enabled: e.enabled, values };
    if (e.label?.trim()) out.label = e.label.trim();
    if (e.description?.trim()) out.description = e.description.trim();
    if (e.base) out.base = true;
    return out;
  });
  return { version: cfg.version || ENV_CONFIG_VERSION, default: cfg.default, variables, environments };
}

/** True when the draft differs from the saved configuration. */
export function isDirty(saved: EnvironmentConfig, draft: EnvironmentConfig): boolean {
  return JSON.stringify(toPutBody(saved)) !== JSON.stringify(toPutBody(draft));
}

/**
 * Keys whose base-environment value was changed (or removed) in the draft.
 * Saved tests that hard-code the old value keep it, so the UI warns about it.
 * A value set where the base had none is not a change of an existing value.
 */
export function baseValueEdits(saved: EnvironmentConfig, draft: EnvironmentConfig): string[] {
  const sb = baseEnv(saved);
  const db = baseEnv(draft);
  if (!sb || !db) return [];
  return draft.variables
    .filter((v) => {
      const before = valueOf(sb, v.key);
      return before !== '' && valueOf(db, v.key) !== before;
    })
    .map((v) => v.key);
}

// ---------- URL chips of the editors ----------

export interface UrlChip {
  key: string;
  /** {{env.KEY}} */
  ref: string;
  /** The base environment's value ('' when it has none), shown as tooltip. */
  value: string;
  description: string;
}

/** The url variables as chips, with the base environment's value. */
export function urlChips(cfg: EnvironmentConfig | undefined): UrlChip[] {
  if (!cfg) return [];
  const base = baseEnv(cfg);
  return varsOfType(cfg, 'url').map((v) => ({
    key: v.key,
    ref: envRef(v.key),
    value: valueOf(base, v.key),
    description: v.description ?? '',
  }));
}

/**
 * Puts ref in place of the base part of a URL or base_url: a leading
 * {{env.KEY}} or scheme://host[:port], or whatever precedes the first "/" of
 * an address typed without a scheme. The path, query and everything after it
 * stay. An empty value or a path ("/v1/x", "?a=1") gets the ref in front.
 */
export function replaceBasePart(value: string, ref: string): string {
  const v = value.trim();
  if (v === '') return ref;
  if (v.startsWith('/') || v.startsWith('?')) return ref + v;
  const lead = LEADING_REF_RE.exec(v) ?? /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*/.exec(v) ?? /^[^/?#]*/.exec(v);
  return ref + v.slice(lead ? lead[0].length : 0);
}

/** Key of the {{env.KEY}} a URL starts with, '' when it starts with something else. */
export function leadingEnvKey(value: string): string {
  const m = LEADING_REF_RE.exec(value.trim());
  return m ? (envRefsIn(m[0])[0] ?? '') : '';
}
