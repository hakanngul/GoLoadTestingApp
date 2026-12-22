// Helpers of Settings > Data cleanup (pages/SettingsCleanup.tsx): building the
// POST /api/admin/cleanup requests (docs/cleanup-api.md), describing results,
// the typed confirmation word and the selection logic of the tables.
// Pure functions, no React; unit tested in test/cleanup.test.mjs.
import { parse } from 'yaml';
import { isFinished } from '../api/types.ts';
import type {
  APIToken,
  CleanupCounts,
  CleanupFileItem,
  CleanupRequest,
  CleanupResult,
  CleanupRunFilter,
  CleanupSkipped,
  Run,
  RunStatus,
  Schedule,
  Test,
} from '../api/types.ts';
import { getLang, t, type Lang } from '../i18n/index.ts';
import { domainOf } from './capacity.ts';
import { fmtBytes, fmtDateTime, fmtInt } from './format.ts';
import { isExpired } from './tokens.ts';

/** What a cleanup can delete, in the order results are listed. */
export const KINDS = ['runs', 'tests', 'suites', 'suite_runs', 'schedules', 'files', 'tokens'] as const;
export type Kind = (typeof KINDS)[number];

/** Statuses of runs that can be deleted (queued / running runs never are). */
export const DELETABLE_STATUSES: RunStatus[] = ['passed', 'failed', 'stopped', 'error'];

/** Rows the page loads from GET /api/runs. */
export const RUNS_LIMIT = 500;

// ---------- typed confirmation ----------

/** The word to type before a larger deletion: "DELETE" (English) or "SİL" (Turkish). */
export function confirmWord(lang: Lang = getLang()): string {
  return lang === 'tr' ? 'SİL' : 'DELETE';
}

/**
 * Upper-cases with the language's rules (Turkish: i -> İ, ı -> I) and folds İ to I,
 * so "sil", "SİL" and "SIL" all count as the Turkish word.
 */
function foldConfirm(s: string, lang: Lang): string {
  return s
    .trim()
    .toLocaleUpperCase(lang === 'tr' ? 'tr-TR' : 'en-US')
    .replace(/İ/g, 'I');
}

/** True when `input` is the confirmation word (case-insensitive, Turkish aware). */
export function isConfirmWord(input: string, lang: Lang = getLang()): boolean {
  return foldConfirm(input, lang) === foldConfirm(confirmWord(lang), lang);
}

/** Sum of the `deleted` counts (cascades included). */
export function totalDeleted(res: Pick<CleanupResult, 'deleted'>): number {
  const d = res.deleted;
  return KINDS.reduce((n, k) => n + (d?.[k] ?? 0), 0);
}

/** A real deletion of more than one item, and always a reset, needs the typed word. */
export function needsConfirmWord(req: CleanupRequest, preview: Pick<CleanupResult, 'deleted'>): boolean {
  return req.reset === true || totalDeleted(preview) > 1;
}

// ---------- request builders (every one returns a request without dry_run) ----------

export interface RunFilterSel {
  /** '' = all tests. */
  testId: string;
  /** '' = every deletable status. */
  status: '' | RunStatus;
  /** YYYY-MM-DD or ''. */
  from: string;
  to: string;
  /** Domain (www. stripped) or ''. */
  domain: string;
  problem: boolean;
}

export const emptyRunFilter: RunFilterSel = { testId: '', status: '', from: '', to: '', domain: '', problem: false };

export function isEmptyRunFilter(f: RunFilterSel): boolean {
  return !f.testId && !f.status && !f.from && !f.to && !f.domain && !f.problem;
}

/** The API filter of the UI selections: empty fields are left out. */
export function runFilterBody(f: RunFilterSel): CleanupRunFilter {
  const out: CleanupRunFilter = {};
  if (f.testId) out.test_id = f.testId;
  if (f.status) out.statuses = [f.status];
  if (f.from) out.from = f.from;
  if (f.to) out.to = f.to;
  if (f.domain) out.host = f.domain;
  if (f.problem) out.problem = true;
  return out;
}

export interface RunsSelection {
  ids: string[];
  /** "Select all matching": send the filter instead of the ids. */
  allMatching: boolean;
  filter: RunFilterSel;
  includePinned: boolean;
  includeBaselines: boolean;
}

/** Selected runs: ids, or (all matching) the filter. An empty filter means every finished run. */
export function runsRequest(sel: RunsSelection): CleanupRequest {
  const flags = { include_pinned: sel.includePinned, include_baselines: sel.includeBaselines };
  if (sel.allMatching) {
    const filter = isEmptyRunFilter(sel.filter) ? { statuses: [...DELETABLE_STATUSES] } : runFilterBody(sel.filter);
    return { runs: { filter, ...flags } };
  }
  return { runs: { ids: [...sel.ids], ...flags } };
}

/** "Delete problem runs": the server's own definition of a problem run. */
export function problemRunsRequest(): CleanupRequest {
  return { runs: { filter: { problem: true }, include_pinned: false, include_baselines: false } };
}

export function testsRequest(ids: string[]): CleanupRequest {
  return { tests: { ids: [...ids] } };
}

export function suitesRequest(ids: string[]): CleanupRequest {
  return { suites: { ids: [...ids] } };
}

/** Explicit suite runs, or every finished one (of `suiteId` when given). */
export function suiteRunsRequest(opts: { ids?: string[]; suiteId?: string }): CleanupRequest {
  if (opts.ids) return { suite_runs: { ids: [...opts.ids] } };
  return { suite_runs: opts.suiteId ? { suite_id: opts.suiteId, all_finished: true } : { all_finished: true } };
}

export function schedulesRequest(ids: string[]): CleanupRequest {
  return { schedules: { ids: [...ids] } };
}

export function unusedFilesRequest(): CleanupRequest {
  return { files: { unused: true } };
}

export function filesRequest(items: CleanupFileItem[]): CleanupRequest {
  return { files: { items: items.map((f) => ({ test_id: f.test_id, name: f.name })) } };
}

export function expiredTokensRequest(): CleanupRequest {
  return { tokens: { expired: true } };
}

export function tokensRequest(ids: string[]): CleanupRequest {
  return { tokens: { ids: [...ids] } };
}

export function resetRequest(): CleanupRequest {
  return { reset: true };
}

export function withDryRun(req: CleanupRequest, dryRun: boolean): CleanupRequest {
  return { ...req, dry_run: dryRun };
}

/** The first thing a request deletes (the dialog title); 'reset' for a full reset. */
export function requestKind(req: CleanupRequest): Kind | 'reset' | null {
  if (req.reset) return 'reset';
  return KINDS.find((k) => req[k] !== undefined) ?? null;
}

/** Stable key of a file (test + name). */
export function fileKey(f: CleanupFileItem): string {
  return `${f.test_id}\n${f.name}`;
}

// ---------- describing results ----------

/** "12 runs", "1 suite run": the count with its noun. */
export function countText(kind: Kind, count: number): string {
  return t(`settings:cleanup.kinds.${kind}`, { count, n: fmtInt(count) });
}

/** The non-zero counts of a result, in KINDS order. */
export function countParts(counts: Partial<CleanupCounts> | undefined): { kind: Kind; count: number; text: string }[] {
  return KINDS.flatMap((kind) => {
    const count = counts?.[kind] ?? 0;
    return count > 0 ? [{ kind, count, text: countText(kind, count) }] : [];
  });
}

/** "12 runs, 2 tests, 1 suite"; "nothing" when every count is zero. */
export function describeCounts(counts: Partial<CleanupCounts> | undefined): string {
  const parts = countParts(counts);
  return parts.length > 0 ? parts.map((p) => p.text).join(', ') : t('settings:cleanup.nothing');
}

/** The items a cleanup kept: "1 active item, 2 pinned runs"; '' when none. */
export function describeSkipped(skipped: Partial<CleanupSkipped> | undefined): string {
  const s = skipped ?? {};
  const parts: string[] = [];
  const n = (v: number | undefined) => ({ count: v ?? 0, n: fmtInt(v ?? 0) });
  if ((s.active ?? 0) > 0) parts.push(t('settings:cleanup.skipped.active', n(s.active)));
  if ((s.pinned ?? 0) > 0) parts.push(t('settings:cleanup.skipped.pinned', n(s.pinned)));
  if ((s.baselines ?? 0) > 0) parts.push(t('settings:cleanup.skipped.baselines', n(s.baselines)));
  return parts.join(', ');
}

/** Toast text after a real cleanup. */
export function describeDeleted(res: CleanupResult): string {
  const what = describeCounts(res.deleted);
  return res.reclaimed ? t('settings:cleanup.toast.deletedReclaimed', { what }) : t('settings:cleanup.toast.deleted', { what });
}

/** What goes along with the selection ("deleting tests also deletes their runs, files and schedules"). */
export function cascadeNotes(req: CleanupRequest): string[] {
  if (req.reset) return [t('settings:cleanup.cascade.reset')];
  const notes: string[] = [];
  if (req.tests) notes.push(t('settings:cleanup.cascade.tests'));
  if (req.suites) notes.push(t('settings:cleanup.cascade.suites'));
  return notes;
}

export interface PreviewGroup {
  kind: Kind;
  /** Total the cleanup deletes of this kind (cascades included). */
  count: number;
  /** The first `limit` items the server listed. */
  items: string[];
  /** Deleted items of this kind that are not listed. */
  more: number;
}

function runLine(r: { test_name: string; started_at: string; status: RunStatus }): string {
  return `${r.test_name} · ${fmtDateTime(r.started_at)} · ${t(`common:status.${r.status}`)}`;
}

/** The "what will be deleted" list: per kind the count and the first `limit` items. */
export function previewGroups(res: CleanupResult, limit = 5): PreviewGroup[] {
  const lists: Record<Kind, string[]> = {
    runs: (res.runs ?? []).map(runLine),
    tests: (res.tests ?? []).map((x) => x.name),
    suites: (res.suites ?? []).map((x) => x.name),
    suite_runs: [],
    schedules: (res.schedules ?? []).map((x) => x.name),
    files: (res.files ?? []).map((f) => `${f.test_name} / ${f.name}`),
    tokens: (res.tokens ?? []).map((x) => x.name),
  };
  return KINDS.flatMap((kind) => {
    const count = res.deleted?.[kind] ?? 0;
    if (count <= 0) return [];
    const items = lists[kind].slice(0, limit);
    return [{ kind, count, items, more: Math.max(0, count - items.length) }];
  });
}

// ---------- sizes, retention, export ----------

/** Database size, or "unknown" when the store cannot tell. */
export function dbSizeLabel(bytes: number | null | undefined): string {
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? fmtBytes(bytes) : t('settings:cleanup.unknown');
}

/** An estimated size, marked with a tilde. */
export function estimateLabel(bytes: number): string {
  return `~${fmtBytes(Math.max(0, bytes))}`;
}

/** "90 days", "12 hours" or "forever" for serve -retention (0 = forever). */
export function retentionLabel(seconds: number | undefined | null): string {
  if (!seconds || seconds <= 0) return t('settings:cleanup.retention.forever');
  if (seconds >= 86400) {
    const days = Math.round(seconds / 86400);
    return t('settings:cleanup.retention.days', { count: days, n: fmtInt(days) });
  }
  const hours = Math.max(1, Math.round(seconds / 3600));
  return t('settings:cleanup.retention.hours', { count: hours, n: fmtInt(hours) });
}

/** goload-export-YYYY-MM-DD.zip (local date). */
export function exportFilename(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `goload-export-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.zip`;
}

// ---------- selection ----------

export function toggleId(sel: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(sel);
  if (!next.delete(id)) next.add(id);
  return next;
}

export type PageState = 'none' | 'some' | 'all';

/** Whether none, some or all of the rows on the page are selected. */
export function pageSelectState(sel: ReadonlySet<string>, pageIds: readonly string[]): PageState {
  if (pageIds.length === 0) return 'none';
  const n = pageIds.filter((id) => sel.has(id)).length;
  return n === 0 ? 'none' : n === pageIds.length ? 'all' : 'some';
}

/** The header checkbox: selects the page, or clears it when it is fully selected. */
export function togglePage(sel: ReadonlySet<string>, pageIds: readonly string[]): Set<string> {
  const next = new Set(sel);
  if (pageSelectState(sel, pageIds) === 'all') for (const id of pageIds) next.delete(id);
  else for (const id of pageIds) next.add(id);
  return next;
}

/**
 * The "select all matching" banner: 'offer' when the whole page is selected and
 * more rows match, 'active' once all matching rows are chosen, else null.
 */
export function selectAllBanner(
  sel: ReadonlySet<string>,
  pageIds: readonly string[],
  matchingCount: number,
  allMatching: boolean,
): 'offer' | 'active' | null {
  if (allMatching) return 'active';
  if (pageSelectState(sel, pageIds) === 'all' && matchingCount > pageIds.length) return 'offer';
  return null;
}

/** How many items a delete would target. */
export function selectedCount(sel: ReadonlySet<string>, allMatching: boolean, matchingCount: number): number {
  return allMatching ? matchingCount : sel.size;
}

/** Rows of page `page` (0-based). */
export function pageSlice<T>(rows: readonly T[], page: number, size: number): T[] {
  return rows.slice(page * size, page * size + size);
}

// ---------- runs ----------

/** The base_url host of a scenario YAML without "www."; '' when there is none. */
export function domainFromYaml(yaml: string): string {
  if (!yaml || !yaml.trim()) return '';
  let doc: unknown;
  try {
    doc = parse(yaml);
  } catch {
    return '';
  }
  const target = doc && typeof doc === 'object' ? (doc as Record<string, unknown>).target : null;
  const base = target && typeof target === 'object' ? (target as Record<string, unknown>).base_url : null;
  const raw = typeof base === 'string' ? base.trim() : '';
  if (!raw) return '';
  try {
    return domainOf(new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`).hostname, true);
  } catch {
    return '';
  }
}

/** A run -> domain function that parses each distinct YAML once. */
export function makeDomainResolver(): (run: Pick<Run, 'yaml'>) => string {
  const cache = new Map<string, string>();
  return (run) => {
    const key = run.yaml ?? '';
    let d = cache.get(key);
    if (d === undefined) {
      d = domainFromYaml(key);
      cache.set(key, d);
    }
    return d;
  };
}

/** Same rule as runs.filter.problem: status error, no requests, or an error rate of 99.9% or more. */
export function isProblemRun(run: Pick<Run, 'status' | 'summary'>): boolean {
  if (run.status === 'error') return true;
  if (!isFinished(run.status)) return false;
  const s = run.summary;
  return !s || s.requests <= 0 || s.error_rate >= 0.999;
}

/** Whether `run` matches the filter (dates compare in UTC, like the server's day boundaries). */
export function runMatches(run: Run, f: RunFilterSel, domain: string): boolean {
  if (f.testId && run.test_id !== f.testId) return false;
  if (f.status && run.status !== f.status) return false;
  if (f.domain && domain !== f.domain) return false;
  if (f.problem && !isProblemRun(run)) return false;
  if (f.from || f.to) {
    const at = Date.parse(run.started_at);
    if (f.from && !(at >= Date.parse(`${f.from}T00:00:00Z`))) return false;
    if (f.to && !(at <= Date.parse(`${f.to}T00:00:00Z`) + 86_400_000 - 1)) return false;
  }
  return true;
}

export function filterCleanupRuns(runs: readonly Run[], f: RunFilterSel, domainOfRun: (r: Run) => string): Run[] {
  return runs.filter((r) => runMatches(r, f, domainOfRun(r)));
}

/** Ids of the runs that are the baseline of a test. */
export function baselineIds(tests: readonly Pick<Test, 'baseline_run_id'>[]): Set<string> {
  const out = new Set<string>();
  for (const x of tests) if (x.baseline_run_id) out.add(x.baseline_run_id);
  return out;
}

export interface RunFlags {
  active: boolean;
  pinned: boolean;
  baseline: boolean;
}

export function runFlags(run: Pick<Run, 'id' | 'status' | 'pinned'>, baselines: ReadonlySet<string>): RunFlags {
  return { active: !isFinished(run.status), pinned: run.pinned === true, baseline: baselines.has(run.id) };
}

/** A run the delete would actually remove: not active, and not pinned / baseline unless included. */
export function isRunSelectable(
  run: Pick<Run, 'id' | 'status' | 'pinned'>,
  baselines: ReadonlySet<string>,
  opts: { includePinned: boolean; includeBaselines: boolean },
): boolean {
  const f = runFlags(run, baselines);
  return !f.active && (opts.includePinned || !f.pinned) && (opts.includeBaselines || !f.baseline);
}

/** Domains of the runs with their run counts, most runs first. */
export function domainChoices(runs: readonly Run[], domainOfRun: (r: Run) => string): { domain: string; runs: number }[] {
  const m = new Map<string, number>();
  for (const r of runs) {
    const d = domainOfRun(r);
    if (d) m.set(d, (m.get(d) ?? 0) + 1);
  }
  return [...m.entries()].map(([domain, n]) => ({ domain, runs: n })).sort((a, b) => b.runs - a.runs || a.domain.localeCompare(b.domain));
}

// ---------- tests, suites, tokens ----------

export interface TestRow {
  id: string;
  name: string;
  /** Runs among the loaded ones. */
  runs: number;
  /** The run list hit its limit: the real count may be higher. */
  runsCapped: boolean;
  lastRunAt: string | undefined;
  files: number;
  schedules: number;
  /** The test has a baseline run. */
  hasBaseline: boolean;
}

/** Rows of the Tests table: runs from the loaded run list, schedules from the schedule list. */
export function testRows(
  tests: readonly Test[],
  runs: readonly Pick<Run, 'test_id'>[],
  schedules: readonly Pick<Schedule, 'test_id'>[],
  runsLimit = RUNS_LIMIT,
): TestRow[] {
  const runCount = new Map<string, number>();
  for (const r of runs) runCount.set(r.test_id, (runCount.get(r.test_id) ?? 0) + 1);
  const schedCount = new Map<string, number>();
  for (const s of schedules) if (s.test_id) schedCount.set(s.test_id, (schedCount.get(s.test_id) ?? 0) + 1);
  const capped = runs.length >= runsLimit;
  return tests.map((x) => ({
    id: x.id,
    name: x.name,
    runs: runCount.get(x.id) ?? 0,
    runsCapped: capped,
    lastRunAt: x.last_run?.started_at,
    files: (x.files ?? []).length,
    schedules: schedCount.get(x.id) ?? 0,
    hasBaseline: !!x.baseline_run_id,
  }));
}

/** Tokens whose expiry has passed. */
export function expiredTokens(tokens: readonly APIToken[], now = Date.now()): APIToken[] {
  return tokens.filter((tk) => isExpired(tk.expires_at, now));
}
