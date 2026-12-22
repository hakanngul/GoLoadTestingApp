// Helpers of the Settings > General form (retention, public URL, allowlist).
import { t } from '../i18n/index.ts';

/** Allowlist entries from the textarea: one per line (commas also work), blanks dropped. */
export function parseAllowlistInput(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/** The allowlist as shown in the textarea. */
export function allowlistText(entries: string[]): string {
  return entries.join('\n');
}

/** True when the entries allow load to any host. */
export function allowsAll(entries: string[]): boolean {
  return entries.some((e) => e === '*');
}

/** Entries equal, ignoring order. */
export function sameEntries(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

/** "" means keep forever. */
export function describeRetention(v: string): string {
  return v === '' ? t('settings:general.retention.keepForever') : t('settings:general.retention.keepFor', { value: v });
}

/** Audit actions as short labels (functions, so the label follows the UI language). */
export const AUDIT_LABEL: Record<string, () => string> = {
  'setting.changed': () => t('settings:audit.settingChanged'),
  'notification.created': () => t('settings:audit.notificationCreated'),
  'notification.updated': () => t('settings:audit.notificationUpdated'),
  'notification.deleted': () => t('settings:audit.notificationDeleted'),
  'auth_profile.created': () => t('settings:audit.authProfileCreated'),
  'data.import': () => t('settings:audit.dataImport'),
  'environments.changed': () => t('settings:audit.environmentsChanged'),
  'auth_profile.updated': () => t('settings:audit.authProfileUpdated'),
  'auth_profile.deleted': () => t('settings:audit.authProfileDeleted'),
  'auth_profile.tested': () => t('settings:audit.authProfileTested'),
  'user.created': () => t('settings:audit.userCreated'),
  'user.registered': () => t('settings:audit.userRegistered'),
  'user.updated': () => t('settings:audit.userUpdated'),
  'user.password_reset': () => t('settings:audit.userPasswordReset'),
  'user.security_reset': () => t('settings:audit.userSecurityReset'),
  'user.deleted': () => t('settings:audit.userDeleted'),
  'run.sent': () => t('settings:audit.runSent'),
  'token.created': () => t('settings:audit.tokenCreated'),
  'token.revoked': () => t('settings:audit.tokenRevoked'),
  'auth.login_succeeded': () => t('settings:audit.loginSucceeded'),
  'auth.login_failed': () => t('settings:audit.loginFailed'),
  'auth.login_locked': () => t('settings:audit.loginLocked'),
};

export function auditLabel(action: string): string {
  return Object.prototype.hasOwnProperty.call(AUDIT_LABEL, action) ? AUDIT_LABEL[action]() : action;
}
