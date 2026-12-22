// Pure helpers for user accounts (sign-in, registration, profile).
// Limits mirror internal/api/password.go.
import { t } from '../i18n/index.ts';

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;
export const MAX_NAME = 100;
export const MIN_QUESTION = 3;
export const MAX_QUESTION = 200;
export const MAX_ANSWER = 100;

/** Session tokens from email/password sign-in start with this prefix. */
export const SESSION_PREFIX = 'gls_';

export function isSessionToken(token: string | null | undefined): boolean {
  return !!token && token.startsWith(SESSION_PREFIX);
}

const squash = (s: string) => s.trim().split(/\s+/).filter(Boolean).join(' ');

export function passwordError(pw: string): string | null {
  const n = [...pw].length;
  if (n < MIN_PASSWORD || n > MAX_PASSWORD) return t('auth:validation.passwordLength', { min: MIN_PASSWORD, max: MAX_PASSWORD });
  return null;
}

export function emailError(email: string): string | null {
  const e = email.trim();
  if (!e) return t('auth:validation.emailRequired');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return t('auth:validation.emailInvalid');
  return null;
}

export function nameError(name: string): string | null {
  const n = [...squash(name)].length;
  if (n < 1) return t('auth:validation.nameRequired');
  if (n > MAX_NAME) return t('auth:validation.nameTooLong', { max: MAX_NAME });
  return null;
}

export function questionError(q: string): string | null {
  const n = [...squash(q)].length;
  if (n < MIN_QUESTION || n > MAX_QUESTION) return t('auth:validation.questionLength', { min: MIN_QUESTION, max: MAX_QUESTION });
  return null;
}

export function answerError(a: string): string | null {
  const n = [...squash(a)].length;
  if (n < 1) return t('auth:validation.answerRequired');
  if (n > MAX_ANSWER) return t('auth:validation.answerTooLong', { max: MAX_ANSWER });
  return null;
}

export interface RegisterForm {
  fullName: string;
  email: string;
  password: string;
  confirm: string;
  question: string;
  answer: string;
}

export function emptyRegisterForm(): RegisterForm {
  return { fullName: '', email: '', password: '', confirm: '', question: '', answer: '' };
}

/** Field errors keyed by field name (empty = valid). */
export function validateRegister(f: RegisterForm): Record<string, string> {
  const errs: Record<string, string> = {};
  const add = (k: string, m: string | null) => {
    if (m) errs[k] = m;
  };
  add('fullName', nameError(f.fullName));
  add('email', emailError(f.email));
  add('password', passwordError(f.password));
  if (!errs.password && f.password !== f.confirm) errs.confirm = t('auth:validation.passwordsMismatch');
  add('question', questionError(f.question));
  add('answer', answerError(f.answer));
  return errs;
}

// Label and description are getters so they follow the UI language at read time.
const roleInfo = (r: 'superadmin' | 'member') => ({
  get label(): string {
    return t(`settings:roles.${r}.label`);
  },
  get description(): string {
    return t(`settings:roles.${r}.description`);
  },
});

export const ROLE_INFO: Record<'superadmin' | 'member', { label: string; description: string }> = {
  superadmin: roleInfo('superadmin'),
  member: roleInfo('member'),
};
