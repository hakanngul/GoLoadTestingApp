// Helpers of the Settings > Data cleanup import/export cards (pure, unit tested).
import type { ImportConflict, ImportReport, ImportSummary } from '../api/types';
import { t } from '../i18n/index.ts';
import { fmtInt } from './format.ts';

/** Shortest passphrase the server accepts for an export with passwords. */
export const MIN_PASSPHRASE = 8;

export type PassphraseProblem = 'short' | 'mismatch';

/** Checks the export passphrase and its confirmation; null = fine. */
export function passphraseProblem(passphrase: string, confirm: string): PassphraseProblem | null {
  if (passphrase.length < MIN_PASSPHRASE) return 'short';
  if (passphrase !== confirm) return 'mismatch';
  return null;
}

/** The file fields that identify a picked file (a File has all of them). */
export interface FileStamp {
  name: string;
  size: number;
  lastModified?: number;
}

export interface ImportChoice {
  file: FileStamp | null;
  passphrase: string;
  onConflict: ImportConflict;
}

/**
 * Identifies the file and options of a preview. The Import button is enabled
 * only while the current key equals the key of the last successful preview.
 */
export function previewKey(c: ImportChoice): string {
  if (!c.file) return '';
  return JSON.stringify([c.file.name, c.file.size, c.file.lastModified ?? 0, c.passphrase, c.onConflict]);
}

/** True when the shown preview still matches the current file and options. */
export function previewIsCurrent(report: ImportReport | null, shownKey: string, c: ImportChoice): boolean {
  if (!report || report.applied) return false;
  const key = previewKey(c);
  return key !== '' && key === shownKey;
}

/** True when applying the report would write at least one item. */
export function hasWork(report: ImportReport): boolean {
  return (report.summary?.create ?? 0) + (report.summary?.overwrite ?? 0) > 0 || report.environments?.action === 'set';
}

/** Whether the Import button may be pressed. */
export function canApply(report: ImportReport | null, shownKey: string, c: ImportChoice): boolean {
  return !!report && previewIsCurrent(report, shownKey, c) && hasWork(report);
}

/** CSS class of an action badge. */
export function actionBadgeClass(action: string): string {
  switch (action) {
    case 'create':
    case 'set':
      return 'badge good';
    case 'overwrite':
      return 'badge warn';
    case 'error':
      return 'badge bad';
    default:
      return 'badge plain';
  }
}

/** Display text of an action; unknown actions are shown as they are. */
export function actionLabel(action: string): string {
  switch (action) {
    case 'create':
    case 'overwrite':
    case 'skip':
    case 'error':
    case 'set':
      return t(`settings:cleanup.import.action.${action}`);
    default:
      return action;
  }
}

/**
 * "168 to create, 1 skipped, 1 error" for a preview and
 * "168 created, 1 skipped, 1 error" after an apply. Zero counts are left out.
 */
export function summaryText(report: Pick<ImportReport, 'applied' | 'summary'>): string {
  const s: Partial<ImportSummary> = report.summary ?? {};
  const mode = report.applied ? 'done' : 'plan';
  const parts: string[] = [];
  for (const k of ['create', 'overwrite', 'skip', 'error'] as const) {
    const n = s[k] ?? 0;
    if (n > 0) parts.push(t(`settings:cleanup.import.summary.${mode}.${k}`, { count: n, n: fmtInt(n) }));
  }
  return parts.length > 0 ? parts.join(', ') : t('settings:cleanup.import.summary.nothing');
}

/** Toast text after a successful apply. */
export function appliedToast(report: ImportReport): string {
  return t('settings:cleanup.import.toast.applied', { what: summaryText({ applied: true, summary: report.summary }) });
}
