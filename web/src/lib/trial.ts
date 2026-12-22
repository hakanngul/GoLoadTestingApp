// Helpers for the "Test request" panel (POST /api/tests/try).
//
// Pure module (no React/DOM) so `node --test` can exercise it directly.
import type { TryFix, TryHint, TryResult, TryStep } from '../api/types.ts';
import { t } from '../i18n/index.ts';
import { localDecimal } from '../i18n/lang.ts';
import type { ScenarioForm } from './scenario.ts';

/**
 * Returns a copy of form with fix applied, or null when the fix does not
 * apply (e.g. the step no longer exists).
 */
export function applyFix(form: ScenarioForm, fix: TryFix): ScenarioForm | null {
  const next: ScenarioForm = structuredClone(form);
  switch (fix.kind) {
    case 'base_url':
      if (!/^https?:\/\/[^/]+/i.test(fix.value)) return null;
      next.target.base_url = fix.value;
      return next;
    case 'step_path':
      if (fix.step === -1) {
        if (next.auth.type !== 'login') return null;
        next.auth.login.path = fix.value;
        return next;
      }
      if (fix.step < 0 || fix.step >= next.steps.length) return null;
      next.steps[fix.step].path = fix.value;
      return next;
  }
  return null;
}

/** One line per followed redirect: "302 GET /a → /b", shortened to paths on the first request's origin. */
export function redirectLines(s: TryStep): { status: number; text: string; cookies: string[] }[] {
  const origin = originOf(s.url ?? '');
  const short = (u: string) => (origin && u.startsWith(origin) ? u.slice(origin.length) || '/' : u);
  return (s.redirects ?? []).map((h) => ({
    status: h.status,
    text: `${h.method} ${short(h.url)} → ${short(h.location)}`,
    cookies: h.cookies_set ?? [],
  }));
}

function originOf(u: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i.exec(u);
  return m ? m[0] : '';
}

export type BadgeTone = 'good' | 'bad' | 'warn' | 'info' | '';

/** Badge text and tone for a step row. */
export function stepBadge(s: TryStep): { label: string; tone: BadgeTone } {
  if (s.state === 'not_run') return { label: t('tests:trial.badgeNotRun'), tone: '' };
  if (s.status === 0) {
    const failed = s.state === 'failed';
    return { label: failed ? t('tests:trial.badgeError') : t('tests:trial.badgeOk'), tone: failed ? 'bad' : 'good' };
  }
  const label = String(s.status);
  if (s.state === 'failed') return { label, tone: 'bad' };
  if (s.status >= 300 && s.status < 400 && s.status !== 304) return { label, tone: 'warn' };
  return { label, tone: 'good' };
}

/** Headline for the result: "All 4 steps passed" / "Failed at step 2 of 4: home". */
export function summary(r: TryResult): { tone: 'good' | 'bad'; text: string } {
  const n = r.steps.length;
  if (r.ok) return { tone: 'good', text: t('tests:trial.allPassed', { count: n }) };
  const i = r.steps.findIndex((s) => s.state === 'failed');
  if (i >= 0) return { tone: 'bad', text: t('tests:trial.failedAt', { step: i + 1, total: n, name: r.steps[i].name }) };
  return { tone: 'bad', text: t('tests:trial.notRun') };
}

const LEVEL_ORDER: Record<TryHint['level'], number> = { error: 0, warning: 1, info: 2 };

/** Hints sorted by severity (stable), errors first. */
export function sortHints(h: TryHint[]): TryHint[] {
  return h
    .map((x, i) => ({ x, i }))
    .sort((a, b) => LEVEL_ORDER[a.x.level] - LEVEL_ORDER[b.x.level] || a.i - b.i)
    .map((p) => p.x);
}

/** "123 ms" / "1.24 s". */
export function fmtMs(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${localDecimal((ms / 1000).toFixed(2))} s`;
  if (ms >= 10) return `${Math.round(ms)} ms`;
  return `${localDecimal(ms.toFixed(1))} ms`;
}

/** Pretty-prints a JSON body; other text is returned unchanged. */
export function prettyBody(body: string, contentType = ''): string {
  const t = body.trim();
  if (!(contentType.includes('json') || t.startsWith('{') || t.startsWith('['))) return body;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return body; // truncated or not JSON after all
  }
}

/** Value of a header (case-insensitive) in a TryHeader list. */
export function headerValue(h: { name: string; value: string }[], name: string): string {
  const n = name.toLowerCase();
  return h.find((x) => x.name.toLowerCase() === n)?.value ?? '';
}
