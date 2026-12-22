// Pure helpers for API tokens, permissions and "started by" labels.
import { t } from '../i18n/index.ts';

export type Scope = 'read' | 'run' | 'write' | 'admin';

export const SCOPES: Scope[] = ['read', 'run', 'write', 'admin'];

// Labels are getters so they follow the UI language at read time (the
// objects are built once at module load).
const scopeInfo = (s: Scope) => ({
  get label(): string {
    return t(`settings:scopes.${s}.label`);
  },
  get description(): string {
    return t(`settings:scopes.${s}.description`);
  },
});

export const SCOPE_INFO: Record<Scope, { label: string; description: string }> = {
  read: scopeInfo('read'),
  run: scopeInfo('run'),
  write: scopeInfo('write'),
  admin: scopeInfo('admin'),
};

/** Recommended presets shown next to the scope picker. */
export const PRESETS: { label: string; scope: Scope }[] = [
  {
    get label() {
      return t('settings:presets.agent');
    },
    scope: 'run',
  },
  {
    get label() {
      return t('settings:presets.ci');
    },
    scope: 'run',
  },
  {
    get label() {
      return t('settings:presets.viewer');
    },
    scope: 'read',
  },
];

export const EXPIRY_OPTIONS: { days: number; label: string }[] = [
  {
    days: 30,
    get label() {
      return t('settings:expiry.days30');
    },
  },
  {
    days: 90,
    get label() {
      return t('settings:expiry.days90');
    },
  },
  {
    days: 365,
    get label() {
      return t('settings:expiry.year1');
    },
  },
  {
    days: 0,
    get label() {
      return t('settings:expiry.never');
    },
  },
];
export const DEFAULT_EXPIRY_DAYS = 90;

export function authDisabledMessage(): string {
  return t('settings:tokens.authDisabledMessage');
}

const RANK: Record<Scope, number> = { read: 0, run: 1, write: 2, admin: 3 };

/** True when `have` is at least as powerful as `need`. */
export function scopeAllows(have: Scope | undefined | null, need: Scope): boolean {
  if (!have) return false;
  return RANK[have] >= RANK[need];
}

export interface TokenForm {
  name: string;
  scope: Scope;
  expiresDays: number;
}

export function emptyTokenForm(): TokenForm {
  return { name: '', scope: 'run', expiresDays: DEFAULT_EXPIRY_DAYS };
}

/** Field errors keyed by field name. */
export function validateTokenForm(f: TokenForm): Record<string, string> {
  const errs: Record<string, string> = {};
  const name = f.name.trim();
  if (!name) errs.name = t('settings:tokens.validation.nameRequired');
  else if (name.length > 100) errs.name = t('settings:tokens.validation.nameTooLong');
  if (!SCOPES.includes(f.scope)) errs.scope = t('settings:tokens.validation.chooseScope');
  if (!Number.isInteger(f.expiresDays) || f.expiresDays < 0 || f.expiresDays > 365) {
    errs.expires = t('settings:tokens.validation.expiryRange');
  }
  return errs;
}

export function tokenRequest(f: TokenForm): { name: string; scope: Scope; expires_in_days?: number } {
  const req: { name: string; scope: Scope; expires_in_days?: number } = { name: f.name.trim(), scope: f.scope };
  if (f.expiresDays > 0) req.expires_in_days = f.expiresDays;
  return req;
}

/** "glt_abcd…" */
export function fmtPrefix(prefix: string): string {
  return `${prefix}…`;
}

export function isExpired(expiresAt: string | undefined | null, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const t = Date.parse(expiresAt);
  return Number.isFinite(t) && t <= now;
}

/** Expiry cell text: "never", "expired" or "in 12d". */
export function expiryLabel(expiresAt: string | undefined | null, now = Date.now()): string {
  if (!expiresAt) return t('settings:tokens.expiryNever');
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return t('settings:tokens.expiryNever');
  if (at <= now) return t('settings:tokens.expiryExpired');
  const d = (at - now) / 1000;
  if (d < 3600) return t('settings:tokens.expiryMinutes', { n: Math.max(1, Math.ceil(d / 60)) });
  if (d < 86400) return t('settings:tokens.expiryHours', { n: Math.floor(d / 3600) });
  return t('settings:tokens.expiryDays', { n: Math.floor(d / 86400) });
}

/** Last-used cell text; "never" when the token was not used yet. */
export function lastUsedLabel(lastUsedAt: string | undefined | null, ago: (iso: string) => string): string {
  return lastUsedAt ? ago(lastUsedAt) : t('settings:tokens.lastUsedNever');
}

/** Formats started_by: "token:kiro" -> "kiro (token)". Empty -> "". */
export function formatStartedBy(by: string | undefined | null): string {
  const s = (by ?? '').trim();
  if (!s) return '';
  const i = s.indexOf(':');
  if (i < 0) return s;
  const kind = s.slice(0, i);
  const name = s.slice(i + 1).trim();
  if ((kind === 'token' || kind === 'schedule' || kind === 'user') && name) return `${name} (${t(`settings:tokens.startedByKind.${kind}`)})`;
  return s;
}

/** Prefixes a 403 message so it reads as a permission problem. */
export function forbiddenMessage(message: string): string {
  const m = message.trim();
  const prefix = t('settings:tokens.forbiddenPrefix');
  const lower = m.toLowerCase();
  return lower.startsWith('not allowed') || lower.startsWith(prefix.toLowerCase()) ? m : `${prefix}: ${m}`;
}

/** Snippet for registering the MCP server with the new token. */
export function mcpSnippet(origin: string): string {
  return `GOLOAD_TOKEN=<token> goloadtest mcp --server ${origin}`;
}

/** Snippet for a CI pipeline. */
export function ciSnippet(origin: string): string {
  return `# CI secret: GOLOAD_TOKEN\ncurl -fsS -H "Authorization: Bearer $GOLOAD_TOKEN" ${origin}/api/health`;
}
