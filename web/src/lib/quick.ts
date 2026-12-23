// Quick test: a compact model for the common case (one HTTP endpoint, a
// ramp-up / hold / ramp-down profile, a few pass criteria and optional
// authentication) and conversion to and from the full ScenarioForm.
//
// formToQuick() also decides whether a scenario is representable in Quick
// mode; when it is not, it returns the reasons (shown as a tooltip on the
// disabled "Quick" switch). quickToForm(formToQuick(f)) must describe the same
// scenario as f for every representable f.
//
// Pure module (no React/DOM) so `node --test` can exercise it directly.
import {
  defaultForm,
  defaultTarget,
  emptyAuth,
  emptyStep,
  emptyWS,
  parseDuration,
  OP_SYMBOL,
  type FormStep,
  type KV,
  type ScenarioForm,
} from './scenario.ts';
import { t } from '../i18n/index.ts';

export const QUICK_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type QuickMethod = (typeof QUICK_METHODS)[number];
export type DurUnit = 's' | 'm' | 'h';
export const DUR_UNITS: DurUnit[] = ['s', 'm', 'h'];

/** A friendly duration: number + unit. value '' means "not set". */
export interface Dur {
  value: string;
  unit: DurUnit;
}

export type QuickAuthType = 'none' | 'bearer' | 'login';
/** csv: credentials come from a CSV file via {{vars}} in the body; fixed: one account. */
export type CredMode = 'csv' | 'fixed';

export interface QuickAuth {
  type: QuickAuthType;
  /** bearer */
  token: string;
  /** login */
  loginMethod: 'POST' | 'PUT';
  loginPath: string;
  credMode: CredMode;
  /** csv mode: JSON body with {{username}} / {{password}} placeholders. */
  bodyTemplate: string;
  /** fixed mode: body is {"<userField>": username, "<passField>": password}. */
  userField: string;
  passField: string;
  username: string;
  password: string;
  /** csv mode: data.file */
  csvFile: string;
  /** JSON path of the token in the login response. */
  tokenPath: string;
  scope: 'per_user' | 'shared';
  /** Re-login after this age; value '' = never. */
  refresh: Dur;
}

export interface QuickForm {
  name: string;
  /** Full request URL, e.g. https://api.example.com/v1/products?page=1 */
  url: string;
  method: QuickMethod;
  /** JSON body (non-GET). Content-Type: application/json is added automatically. */
  body: string;
  /** Headers sent with every request (target.headers, also used by the login request). */
  headers: KV[];
  /** vus = closed model (concurrent virtual users), rps = open model (arrivals per second). */
  mode: 'vus' | 'rps';
  target: string;
  rampUp: Dur;
  hold: Dur;
  rampDownOn: boolean;
  rampDown: Dur;
  checkStatus: boolean;
  status: string;
  checkP95: boolean;
  p95Ms: string;
  checkErrors: boolean;
  /** percent, e.g. "1" = 1% = error_rate 0.01 */
  errorPct: string;
  auth: QuickAuth;
  /** Step name kept from an existing scenario; '' = derived from method + path. */
  stepName: string;
}

export const TOKEN_PATH_PICKS = ['token', 'access_token', 'data.token', 'data.access_token'];

export function defaultQuickAuth(): QuickAuth {
  return {
    type: 'none',
    token: '',
    loginMethod: 'POST',
    loginPath: '/login',
    credMode: 'csv',
    bodyTemplate: '{"username":"{{username}}","password":"{{password}}"}',
    userField: 'username',
    passField: 'password',
    username: '',
    password: '',
    csvFile: 'users.csv',
    tokenPath: 'token',
    scope: 'per_user',
    refresh: { value: '', unit: 'm' },
  };
}

export function defaultQuick(): QuickForm {
  return {
    name: 'new-test',
    url: '',
    method: 'GET',
    body: '',
    headers: [],
    mode: 'vus',
    target: '10',
    rampUp: { value: '30', unit: 's' },
    hold: { value: '2', unit: 'm' },
    rampDownOn: false,
    rampDown: { value: '15', unit: 's' },
    checkStatus: true,
    status: '200',
    checkP95: true,
    p95Ms: '500',
    checkErrors: true,
    errorPct: '1',
    auth: defaultQuickAuth(),
    stepName: '',
  };
}

// ---------- small helpers ----------

/** Go duration string for a Dur ("" when unset/invalid). */
export function durToGo(d: Dur): string {
  const v = d.value.trim();
  if (v === '') return '';
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return '';
  return `${n}${d.unit}`;
}

export function durSeconds(d: Dur): number {
  const g = durToGo(d);
  return g ? parseDuration(g) : NaN;
}

/** Picks the largest unit that represents the duration exactly. */
export function durFromGo(s: string): Dur | null {
  const sec = parseDuration(s);
  if (!Number.isFinite(sec) || sec < 0) return null;
  if (sec > 0 && sec % 3600 === 0) return { value: String(sec / 3600), unit: 'h' };
  if (sec > 0 && sec % 60 === 0) return { value: String(sec / 60), unit: 'm' };
  return { value: String(Number(sec.toPrecision(12))), unit: 's' };
}

/**
 * {{var}} names used in a template, in order of first use. {{env.KEY}} is
 * not one: the environment supplies it, not a CSV column or an extract.
 */
export function templateVars(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) if (!/^env\./.test(m[1]) && !out.includes(m[1])) out.push(m[1]);
  return out;
}

/** A {{env.KEY}} reference standing in for the address (scheme://host[:port]). */
const ENV_BASE_SRC = String.raw`\{\{\s*env\.[A-Za-z0-9_-]+\s*\}\}`;

/**
 * Splits a full URL into base_url (scheme://host[:port], or {{env.KEY}}, which
 * the run replaces by the environment's address) and path. When
 * preferBase (the scenario's current base_url, which may carry a path
 * prefix) is a prefix of url it is kept, so editing does not churn YAML.
 */
export function splitUrl(url: string, preferBase = ''): { base: string; path: string; ok: boolean } {
  const u = url.trim();
  const pb = preferBase.trim().replace(/\/+$/, '');
  if (pb && (/^https?:\/\/[^/?#]+/i.test(pb) || new RegExp(`^${ENV_BASE_SRC}`).test(pb)) && u.startsWith(pb)) {
    const rest = u.slice(pb.length);
    if (rest === '' || rest.startsWith('/') || rest.startsWith('?')) {
      return { base: preferBase.trim(), path: rest === '' ? '/' : rest.startsWith('?') ? `/${rest}` : rest, ok: true };
    }
  }
  const env = new RegExp(`^(${ENV_BASE_SRC})(.*)$`).exec(u);
  if (env) {
    // "{{env.api}}v1" is not an address followed by a path.
    if (env[2] !== '' && !env[2].startsWith('/') && !env[2].startsWith('?')) return { base: u, path: '/', ok: false };
    return { base: env[1], path: env[2] === '' ? '/' : env[2].startsWith('?') ? `/${env[2]}` : env[2], ok: true };
  }
  const m = /^(https?:\/\/[^/?#\s]+)(.*)$/i.exec(u);
  if (!m) return { base: u, path: '/', ok: false };
  let path = m[2];
  if (path === '') path = '/';
  else if (!path.startsWith('/')) path = `/${path}`;
  return { base: m[1], path, ok: true };
}

export function joinUrl(base: string, path: string): string {
  const b = base.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(path)) return path;
  if (!b && (path === '/' || path === '')) return '';
  return b + (path.startsWith('/') ? path : `/${path}`);
}

function autoStepName(method: string, path: string): string {
  const p = path.split('?')[0] || '/';
  return `${method} ${p}`;
}

function pctFromFraction(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  return String(Number((n * 100).toPrecision(12)));
}
function fractionFromPct(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  return String(Number((n / 100).toPrecision(12)));
}

function isContentTypeJson(kv: KV): boolean {
  return kv.key.trim().toLowerCase() === 'content-type' && /^application\/json\b/i.test(kv.value.trim());
}

// ---------- quick -> full form ----------

/**
 * Builds the full form for a Quick test. Settings Quick mode does not show
 * (timeout, TLS verification, cookies, redirects, max_vus) are carried over
 * from base; a new Quick test gets the defaults (cookies kept per virtual
 * user, redirects followed).
 */
export function quickToForm(q: QuickForm, base?: ScenarioForm | null): ScenarioForm {
  const f = defaultForm();
  const { base: baseUrl, path } = splitUrl(q.url, base?.target.base_url ?? '');
  f.name = q.name;
  f.target = {
    ...(base ? base.target : defaultTarget()),
    base_url: baseUrl,
    headers: q.headers.map((h) => ({ ...h })),
  };

  const T = q.target.trim();
  const stages = [
    { duration: durToGo(q.rampUp), target: T },
    { duration: durToGo(q.hold), target: T },
  ];
  if (q.rampDownOn) stages.push({ duration: durToGo(q.rampDown), target: '0' });
  f.load = { model: q.mode === 'vus' ? 'closed' : 'open', stages, max_vus: base ? base.load.max_vus : '' };

  const step: FormStep = {
    ...emptyStep(1),
    name: q.stepName.trim() || autoStepName(q.method, path),
    method: q.method,
    path,
    headers: [],
    body: '',
    assert: [],
  };
  const hasBody = q.method !== 'GET' && q.body.trim() !== '';
  if (hasBody) {
    step.body = q.body;
    step.headers = [{ key: 'Content-Type', value: 'application/json' }];
  }
  if (q.checkStatus && q.status.trim()) step.assert = [{ type: 'status', expr: '', op: 'eq', value: q.status.trim() }];
  f.steps = [step];

  f.regression = base ? base.regression.map((r) => ({ ...r })) : [];
  f.thresholds = [];
  if (q.checkP95 && q.p95Ms.trim()) f.thresholds.push({ metric: 'latency.p95', op: 'lt', value: q.p95Ms.trim() });
  if (q.checkErrors && q.errorPct.trim())
    f.thresholds.push({ metric: 'error_rate', op: 'lt', value: fractionFromPct(q.errorPct.trim()) });

  f.auth = emptyAuth();
  f.data = { enabled: false, file: '', mode: 'sequential' };
  const a = q.auth;
  if (a.type === 'bearer') {
    f.auth.type = 'bearer';
    f.auth.token = a.token;
  } else if (a.type === 'login') {
    f.auth.type = 'login';
    f.auth.scope = a.scope;
    f.auth.refresh = durToGo(a.refresh);
    let lp = a.loginPath.trim();
    // A full URL on the request's host becomes a path on base_url.
    const b = baseUrl.replace(/\/+$/, '');
    if (b && lp.startsWith(b) && (lp.length === b.length || '/?'.includes(lp[b.length]))) lp = lp.slice(b.length) || '/';
    let body: string;
    if (a.credMode === 'fixed') {
      body = JSON.stringify({ [a.userField.trim() || 'username']: a.username, [a.passField.trim() || 'password']: a.password });
    } else {
      body = a.bodyTemplate;
      f.data = { enabled: true, file: a.csvFile.trim(), mode: 'sequential' };
    }
    f.auth.login = {
      name: '',
      type: 'http',
      method: a.loginMethod,
      path: lp,
      headers: [{ key: 'Content-Type', value: 'application/json' }],
      body,
      think_time: '',
      extract: [{ var: 'token', from: 'json', expr: a.tokenPath.trim() || 'token' }],
      assert: [],
      ws: emptyWS(),
    };
  }
  return f;
}

// ---------- full form -> quick (+ representability) ----------

export interface QuickOutcome {
  quick: QuickForm | null;
  /** Why the scenario cannot be edited in Quick mode (empty when it can). */
  reasons: string[];
}

export function formToQuick(f: ScenarioForm): QuickOutcome {
  const reasons: string[] = [];
  const q = defaultQuick();
  q.name = f.name;
  q.headers = f.target.headers.map((h) => ({ ...h }));

  // ----- steps -----
  if (f.code) reasons.push(t('tests:quick.reason.code'));
  else if (f.steps.length !== 1) reasons.push(t('tests:quick.reason.stepCount', { n: f.steps.length }));
  const s = f.steps[0];
  if (s) {
    if (s.type === 'ws') reasons.push(t('tests:quick.reason.ws'));
    else {
      if (!(QUICK_METHODS as readonly string[]).includes(s.method)) reasons.push(t('tests:quick.reason.method', { method: s.method }));
      else q.method = s.method as QuickMethod;
      if (s.extract.length) reasons.push(t('tests:quick.reason.extract'));
      if (s.think_time.trim()) reasons.push(t('tests:quick.reason.thinkTime'));
      if (s.follow_redirects !== undefined) reasons.push(t('tests:quick.reason.followRedirects'));
      const extraHeaders = s.headers.filter((h) => !(isContentTypeJson(h) && s.body.trim() !== ''));
      if (extraHeaders.length) reasons.push(t('tests:quick.reason.stepHeaders'));
      if (!/^\//.test(s.path)) reasons.push(t('tests:quick.reason.pathNotPlain'));
      if (s.body.trim() && s.method === 'GET') reasons.push(t('tests:quick.reason.getBody'));
      q.body = s.body;
      q.url = joinUrl(f.target.base_url, s.path || '/');
      q.stepName = s.name === autoStepName(s.method, s.path) ? '' : s.name;
      if (s.assert.length === 0) q.checkStatus = false;
      else if (s.assert.length === 1 && s.assert[0].type === 'status' && (s.assert[0].op || 'eq') === 'eq') {
        q.checkStatus = true;
        q.status = s.assert[0].value;
      } else reasons.push(t('tests:quick.reason.assertions'));
    }
  }

  // ----- load -----
  q.mode = f.load.model === 'closed' ? 'vus' : 'rps';
  const st = f.load.stages;
  const shapeOk =
    (st.length === 2 || st.length === 3) &&
    st[0].target.trim() !== '' &&
    st[0].target.trim() === st[1].target.trim() &&
    Number(st[0].target) > 0 &&
    (st.length === 2 || Number(st[2].target) === 0) &&
    st.every((x) => Number.isFinite(parseDuration(x.duration)) && parseDuration(x.duration) > 0);
  if (!shapeOk) reasons.push(t('tests:quick.reason.loadShape'));
  else {
    q.target = st[0].target.trim();
    q.rampUp = durFromGo(st[0].duration) ?? q.rampUp;
    q.hold = durFromGo(st[1].duration) ?? q.hold;
    q.rampDownOn = st.length === 3;
    if (st[2]) q.rampDown = durFromGo(st[2].duration) ?? q.rampDown;
  }

  // ----- thresholds -----
  q.checkP95 = false;
  q.checkErrors = false;
  const seen = new Set<string>();
  for (const th of f.thresholds) {
    if (seen.has(th.metric)) {
      reasons.push(t('tests:quick.reason.thresholdDup', { metric: th.metric }));
      continue;
    }
    seen.add(th.metric);
    if (th.metric === 'latency.p95' && th.op === 'lt') {
      q.checkP95 = true;
      q.p95Ms = th.value;
    } else if (th.metric === 'error_rate' && th.op === 'lt') {
      q.checkErrors = true;
      q.errorPct = pctFromFraction(th.value);
    } else {
      reasons.push(t('tests:quick.reason.thresholdOther', { metric: th.metric, op: OP_SYMBOL[th.op] ?? th.op, value: th.value }));
    }
  }

  if (f.regression.length) reasons.push(t('tests:quick.reason.regression'));

  // ----- auth + data -----
  const a = f.auth;
  let dataUsed = false;
  if (a.type === 'basic') reasons.push(t('tests:quick.reason.basicAuth'));
  else if (a.type === 'profile') reasons.push(t('tests:quick.reason.profileAuth'));
  else if (a.type !== 'none') {
    if (a.header.trim() && a.header.trim().toLowerCase() !== 'authorization') {
      reasons.push(t('tests:quick.reason.authHeader', { header: a.header }));
    }
    if (!a.inject) reasons.push(t('tests:quick.reason.injectOff'));
  }
  if (a.type === 'bearer') {
    if (a.value.trim()) reasons.push(t('tests:quick.reason.customAuthValue'));
    q.auth.type = 'bearer';
    q.auth.token = a.token;
  } else if (a.type === 'login') {
    q.auth.type = 'login';
    if (a.value.trim() && a.value.trim() !== 'Bearer {{token}}') reasons.push(t('tests:quick.reason.customAuthValue'));
    const l = a.login;
    if (l.method !== 'POST' && l.method !== 'PUT') reasons.push(t('tests:quick.reason.loginMethod', { method: l.method }));
    else q.auth.loginMethod = l.method;
    q.auth.loginPath = l.path;
    q.auth.scope = a.scope === 'shared' ? 'shared' : 'per_user';
    if (a.refresh.trim()) {
      const d = durFromGo(a.refresh);
      if (d) q.auth.refresh = d;
      else reasons.push(t('tests:quick.reason.refreshInvalid'));
    }
    if (l.extract.length !== 1 || l.extract[0].var !== 'token' || l.extract[0].from !== 'json')
      reasons.push(t('tests:quick.reason.loginExtract'));
    else q.auth.tokenPath = l.extract[0].expr;
    if (l.assert.length) reasons.push(t('tests:quick.reason.loginAssert'));
    if (l.think_time.trim()) reasons.push(t('tests:quick.reason.loginThinkTime'));
    if (l.headers.some((h) => !isContentTypeJson(h)) || l.headers.length !== 1)
      reasons.push(t('tests:quick.reason.loginHeaders'));
    const vars = templateVars(l.body);
    if (vars.length) {
      q.auth.credMode = 'csv';
      q.auth.bodyTemplate = l.body;
      if (!f.data.enabled) reasons.push(t('tests:quick.reason.loginVarsNoCsv', { vars: '{{variables}}' }));
      else {
        dataUsed = true;
        q.auth.csvFile = f.data.file;
      }
    } else {
      const fixed = fixedCreds(l.body);
      if (fixed) {
        q.auth.credMode = 'fixed';
        Object.assign(q.auth, fixed);
      } else if (l.body.trim()) {
        // Some other literal body: keep it as a template (no CSV needed).
        q.auth.credMode = 'csv';
        q.auth.bodyTemplate = l.body;
        reasons.push(t('tests:quick.reason.loginBodyNotCreds'));
      } else reasons.push(t('tests:quick.reason.loginNoBody'));
    }
  }
  if (f.data.enabled && !dataUsed) reasons.push(t('tests:quick.reason.csvOutsideLogin'));
  if (f.data.enabled && f.data.mode !== 'sequential') reasons.push(t('tests:quick.reason.dataMode', { mode: f.data.mode }));

  return reasons.length ? { quick: null, reasons } : { quick: q, reasons };
}

/** {"user": "...", "pass": "..."} with exactly two string fields and no placeholders. */
function fixedCreds(body: string): Pick<QuickAuth, 'userField' | 'passField' | 'username' | 'password'> | null {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const e = Object.entries(v as Record<string, unknown>);
  if (e.length !== 2 || e.some(([, x]) => typeof x !== 'string')) return null;
  return { userField: e[0][0], passField: e[1][0], username: e[0][1] as string, password: e[1][1] as string };
}

/** Problems the Quick form shows inline (the backend validates the rest). */
export function quickIssues(q: QuickForm): Partial<Record<'url' | 'target' | 'body' | 'loginBody' | 'csv' | 'loginPath', string>> {
  const out: Partial<Record<'url' | 'target' | 'body' | 'loginBody' | 'csv' | 'loginPath', string>> = {};
  if (q.url.trim() && !splitUrl(q.url).ok) out.url = t('tests:quick.issue.url');
  const n = Number(q.target);
  if (!(Number.isFinite(n) && n > 0 && Number.isInteger(n))) out.target = t('tests:quick.issue.target');
  const jsonProblem = (s: string) => {
    if (!s.trim()) return undefined;
    try {
      // Placeholders may sit outside quotes ({"n": {{n}}}); check JSON shape with them neutralised.
      JSON.parse(s.replace(/\{\{\s*[\w.-]+\s*\}\}/g, '0'));
      return undefined;
    } catch {
      return t('tests:quick.issue.notJson');
    }
  };
  if (q.method !== 'GET') out.body = jsonProblem(q.body);
  if (q.auth.type === 'login') {
    if (q.auth.credMode === 'csv') {
      out.loginBody = jsonProblem(q.auth.bodyTemplate);
      if (templateVars(q.auth.bodyTemplate).length && !q.auth.csvFile.trim()) out.csv = t('tests:quick.issue.csv');
    }
    if (!q.auth.loginPath.trim()) out.loginPath = t('tests:quick.issue.loginPath');
  }
  for (const k of Object.keys(out) as (keyof typeof out)[]) if (!out[k]) delete out[k];
  return out;
}
