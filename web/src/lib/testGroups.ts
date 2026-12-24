// Browsing helpers of the Tests page: split a test name into area / package /
// rest, search by words, filter by area, group into sections.
//
// Test names follow "<Area> · <Package> · <Name>", e.g. "UI · Billing · Alpha"
// or "API · Accounts · Profile · Profile/Get" (everything after the package is the
// name). A name without " · " belongs to no area ("Other").
//
// Everything here is pure (no React, no storage access) so it can be tested with node.

/** Separator between the name segments. */
export const NAME_SEP = ' · ';

/** Area key of tests whose name has no separator. */
export const NO_AREA = '';

/** The two well-known areas, shown first and in this order. */
export const MAIN_AREAS = ['UI', 'API'] as const;

export interface ParsedName {
  /** First segment; NO_AREA ('') when the name has no separator. */
  area: string;
  /** Second segment; '' when the name has fewer than three segments. */
  pkg: string;
  /** What is left of the name: shown in the row under its section. */
  rest: string;
}

/**
 * Splits a name at " · ". One segment: no area. Two segments: area + rest (no
 * package). Three or more: area, package, and the remaining segments rejoined.
 */
export function parseTestName(name: string): ParsedName {
  const parts = name
    .split(NAME_SEP)
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (parts.length < 2) return { area: NO_AREA, pkg: '', rest: name.trim() || name };
  if (parts.length === 2) return { area: parts[0], pkg: '', rest: parts[1] };
  return { area: parts[0], pkg: parts[1], rest: parts.slice(2).join(NAME_SEP) };
}

/**
 * Text folded for searching: lower case, accents removed, and every kind of
 * i (I, i, İ, ı) the same, so "istek" finds "İSTEK" and "ui" finds "UI".
 * (toLocaleLowerCase('tr') alone would turn "UI" into "uı" and break English
 * names; folding both sides avoids that.)
 */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toLowerCase();
}

/** The words of a search text, folded. Empty when there is nothing to search for. */
export function queryTokens(q: string): string[] {
  return foldText(q)
    .split(/\s+/)
    .filter((w) => w !== '');
}

/** What a list entry exposes to the browsing helpers. */
export interface TestEntry {
  /** Full test name. */
  name: string;
  /** Target host / base URL, when known; searched too. */
  host?: string;
}

/** True when every token appears in the name or the host. No tokens: everything matches. */
export function matchesTokens(e: TestEntry, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = foldText(`${e.name}\n${e.host ?? ''}`);
  return tokens.every((w) => hay.includes(w));
}

/** The quick filter: all, one of the main areas, or everything else (other areas and no area). */
export type AreaFilter = 'all' | 'UI' | 'API' | 'other';

export const AREA_FILTERS: readonly AreaFilter[] = ['all', 'UI', 'API', 'other'];

/** An AreaFilter from untrusted input (URL, storage); anything unknown is 'all'. */
export function parseAreaFilter(v: unknown): AreaFilter {
  return AREA_FILTERS.includes(v as AreaFilter) ? (v as AreaFilter) : 'all';
}

/** Like parseAreaFilter but undefined when the value is missing or unknown (to fall back to another source). */
export function areaFilterOrUndefined(v: unknown): AreaFilter | undefined {
  return AREA_FILTERS.includes(v as AreaFilter) ? (v as AreaFilter) : undefined;
}

export function matchesArea(e: TestEntry, f: AreaFilter): boolean {
  if (f === 'all') return true;
  const { area } = parseTestName(e.name);
  if (f === 'other') return !(MAIN_AREAS as readonly string[]).includes(area);
  return area === f;
}

/** Entries that match the search words and the area filter, in their original order. */
export function filterTests<T extends TestEntry>(items: readonly T[], q: string, area: AreaFilter): T[] {
  const tokens = queryTokens(q);
  return items.filter((e) => matchesArea(e, area) && matchesTokens(e, tokens));
}

/** How many entries each area filter would show for this search (the chip badges). */
export function areaCounts(items: readonly TestEntry[], q: string): Record<AreaFilter, number> {
  const tokens = queryTokens(q);
  const out: Record<AreaFilter, number> = { all: 0, UI: 0, API: 0, other: 0 };
  for (const e of items) {
    if (!matchesTokens(e, tokens)) continue;
    out.all++;
    const { area } = parseTestName(e.name);
    if (area === 'UI') out.UI++;
    else if (area === 'API') out.API++;
    else out.other++;
  }
  return out;
}

export interface GroupRow<T> {
  item: T;
  /** Name without the area and package. */
  rest: string;
}

export interface PackageGroup<T> {
  /** Package name; '' for rows that have no package (listed first, without a sub-header). */
  pkg: string;
  /** Collapse key, unique across the page. */
  key: string;
  rows: GroupRow<T>[];
}

export interface AreaGroup<T> {
  /** Area name; NO_AREA ('') for names without a separator. */
  area: string;
  /** Collapse key, unique across the page. */
  key: string;
  /** Number of rows in the area, packages included. */
  count: number;
  packages: PackageGroup<T>[];
}

const collator = new Intl.Collator('tr', { numeric: true, sensitivity: 'base' });

/** Alphabetical, numbers by value ("Test 2" before "Test 10"); a stable total order. */
export function compareText(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function areaRank(area: string): number {
  const i = (MAIN_AREAS as readonly string[]).indexOf(area);
  if (i >= 0) return i;
  return area === NO_AREA ? MAIN_AREAS.length + 1 : MAIN_AREAS.length;
}

/** Collapse key of an area section. */
export function areaKey(area: string): string {
  return `a:${area}`;
}

/** Collapse key of a package section. */
export function packageKey(area: string, pkg: string): string {
  return `p:${area}/${pkg}`;
}

/**
 * Groups entries by area, then by package. Areas: UI, API, the other named
 * areas alphabetically, then the names without an area. Packages
 * alphabetically (rows without a package first); rows by their remaining name.
 * Only sections that contain entries exist.
 */
export function groupTests<T extends TestEntry>(items: readonly T[]): AreaGroup<T>[] {
  const byArea = new Map<string, Map<string, GroupRow<T>[]>>();
  for (const item of items) {
    const { area, pkg, rest } = parseTestName(item.name);
    let pk = byArea.get(area);
    if (!pk) byArea.set(area, (pk = new Map()));
    let rows = pk.get(pkg);
    if (!rows) pk.set(pkg, (rows = []));
    rows.push({ item, rest });
  }
  const areas = [...byArea.keys()].sort((a, b) => areaRank(a) - areaRank(b) || compareText(a, b));
  return areas.map((area) => {
    const pk = byArea.get(area)!;
    const packages = [...pk.keys()]
      .sort(compareText)
      .map((pkg) => ({
        pkg,
        key: packageKey(area, pkg),
        rows: [...pk.get(pkg)!].sort((a, b) => compareText(a.rest, b.rest) || compareText(a.item.name, b.item.name)),
      }));
    return { area, key: areaKey(area), count: packages.reduce((n, p) => n + p.rows.length, 0), packages };
  });
}

// ----- view state: URL query, saved preferences -----

export type ViewMode = 'grouped' | 'flat';

export function parseViewMode(v: unknown): ViewMode {
  return v === 'flat' ? 'flat' : 'grouped';
}

/** Collapsed section keys from a saved string; bad input gives an empty set. */
export function parseCollapsed(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const v: unknown = JSON.parse(raw);
    return new Set(Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

export function serializeCollapsed(keys: ReadonlySet<string>): string {
  return JSON.stringify([...keys].sort());
}

/** A new set with the key collapsed when it was open and open when it was collapsed. */
export function toggleCollapsed(keys: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Query parameter names of the shared view. */
export const PARAM_Q = 'q';
export const PARAM_AREA = 'area';

/** The search text and area filter of a URL; a missing or unknown area is undefined (use the saved one). */
export function readViewParams(params: URLSearchParams): { q: string | undefined; area: AreaFilter | undefined } {
  const q = params.get(PARAM_Q);
  return { q: q === null ? undefined : q, area: areaFilterOrUndefined(params.get(PARAM_AREA)) };
}

/**
 * The view to start with. A URL that carries a search or an area wins over the
 * saved area; then a missing area means "all" so a shared link shows what its
 * sender saw. Without either, the saved area is used.
 */
export function initialView(params: URLSearchParams, savedArea: AreaFilter): { q: string; area: AreaFilter } {
  const { q, area } = readViewParams(params);
  if (q === undefined && area === undefined) return { q: '', area: savedArea };
  return { q: q ?? '', area: area ?? 'all' };
}

/**
 * A copy of params with q and area set; defaults (empty search, "all") are
 * left out so the URL stays clean. Other parameters are kept.
 */
export function writeViewParams(params: URLSearchParams, q: string, area: AreaFilter): URLSearchParams {
  const next = new URLSearchParams(params);
  if (q.trim() === '') next.delete(PARAM_Q);
  else next.set(PARAM_Q, q);
  if (area === 'all') next.delete(PARAM_AREA);
  else next.set(PARAM_AREA, area);
  return next;
}

// ---------- composing a name in the editors (area / package / name fields) ----------

/** The parts the editors show as separate fields. */
export interface NameParts {
  /** '' = no area (the name is used as is). */
  area: string;
  /** '' = no package. Ignored without an area. */
  pkg: string;
  name: string;
}

/** Splits a full test name into the editor fields (see parseTestName). */
export function nameParts(full: string): NameParts {
  const p = parseTestName(full);
  return { area: p.area, pkg: p.pkg, name: p.area === NO_AREA ? full.trim() : p.rest };
}

/** Removes the separator from a field so one field cannot add segments. */
function clean(s: string): string {
  return s.replace(/\s*·\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The full name from the editor fields: "Area · Package · Name",
 * "Area · Name" without a package, or just the name without an area.
 * Each field is trimmed and may not contain the separator (it is replaced
 * by a space), so the grouping on the Tests page stays the one chosen.
 * The name keeps its own " · " segments only when no area is given.
 */
export function composeName({ area, pkg, name }: NameParts): string {
  const a = clean(area);
  if (!a) return name.trim();
  const n = clean(name);
  const p = clean(pkg);
  return [a, p, n].filter((x) => x !== '').join(NAME_SEP);
}

/** Areas and packages already used by tests, for the editors' suggestion lists. */
export interface NameCatalog {
  /** UI and API first, then the others alphabetically. */
  areas: string[];
  /** Packages per area, alphabetically. */
  packages: Record<string, string[]>;
}

export function nameCatalog(names: readonly string[]): NameCatalog {
  const pk: Record<string, Set<string>> = {};
  const extra = new Set<string>();
  for (const n of names) {
    const { area, pkg } = parseTestName(n);
    if (area === NO_AREA) continue;
    if (!(MAIN_AREAS as readonly string[]).includes(area)) extra.add(area);
    if (pkg) (pk[area] ??= new Set()).add(pkg);
  }
  const sort = (s: Iterable<string>) => [...s].sort((x, y) => x.localeCompare(y));
  const packages: Record<string, string[]> = {};
  for (const [a, s] of Object.entries(pk)) packages[a] = sort(s);
  return { areas: [...MAIN_AREAS, ...sort(extra)], packages };
}
