// Page layouts: which cards a page shows, in which order and how wide. A
// page has a catalog (every card it knows) and a layout (the cards the user
// put on it). The layout is personal and kept per browser in localStorage,
// one key per page. Cards sit on a 12-column grid; each card allows a few
// widths (spans).
//
// Everything here is pure (no React) so it can be tested with node.

/** Columns out of 12. */
export type CardSpan = 2 | 3 | 4 | 6 | 8 | 12;

/** Extra data a card needs beyond what every card gets (see dashboardData.ts). */
export type CardNeed =
  /** The newest finished run (points + report) when nothing is running. */
  | 'focus-run'
  /** Error groups of the focus run and of the failed runs of the period. */
  | 'error-groups';

export interface CardMeta {
  id: string;
  title: string;
  description: string;
  /** Allowed widths, narrowest first; defaultSpan is one of them. */
  spans: CardSpan[];
  defaultSpan: CardSpan;
  /** Shown on a fresh page; otherwise available through "Add card". */
  defaultVisible: boolean;
  /** Fetched only while the card is on the page. */
  needs: CardNeed[];
  /** The page's own main content: it can be moved and resized but not removed. */
  pinned?: boolean;
  /** Drawn from the shared dashboard data (DashboardModel). */
  shared?: boolean;
  /**
   * The catalog revision that introduced the card (default 0). A layout saved
   * before that revision gets the card once, when it is defaultVisible, so a
   * new default card reaches people who arranged their page earlier. A card
   * the user removes afterwards stays removed.
   */
  since?: number;
}

export type Catalog = readonly CardMeta[];

export interface LayoutItem {
  id: string;
  span: CardSpan;
}

export interface PageLayout {
  version: 1;
  items: LayoutItem[];
  /** The catalog revision this layout has caught up with (see CardMeta.since). */
  rev?: number;
}

/** The newest revision any card of the catalog was introduced in (0 when none). */
export function catalogRev(catalog: Catalog): number {
  return catalog.reduce((m, c) => Math.max(m, c.since ?? 0), 0);
}

const LAYOUT_PREFIX = 'goload.layout.';

/** localStorage key of a page's layout. The dashboard keeps the key it always had. */
export function layoutKey(pageId: string): string {
  return pageId === 'dashboard' ? 'goload.dashboard.layout' : `${LAYOUT_PREFIX}${pageId}`;
}

export function findCard(catalog: Catalog, id: unknown): CardMeta | undefined {
  return catalog.find((c) => c.id === id);
}

export function cardMeta(catalog: Catalog, id: string): CardMeta {
  const meta = findCard(catalog, id);
  if (!meta) throw new Error(`unknown card: ${id}`);
  return meta;
}

/** The layout of a fresh page: the cards marked defaultVisible (and pinned ones), in catalog order. */
export function defaultLayout(catalog: Catalog): PageLayout {
  const rev = catalogRev(catalog);
  return {
    version: 1,
    items: catalog.filter((c) => c.defaultVisible || c.pinned).map((c) => ({ id: c.id, span: c.defaultSpan })),
    ...(rev > 0 ? { rev } : {}),
  };
}

/** True when every need of a card is covered by what the last refresh fetched. */
export function needsMet(needs: readonly CardNeed[], loaded: { focusRun: boolean; errorGroups: boolean }): boolean {
  return needs.every((n) => (n === 'focus-run' ? loaded.focusRun : loaded.errorGroups));
}

/** What the cards of a layout need fetched. */
export function layoutNeeds(l: PageLayout, catalog: Catalog): { focusRun: boolean; errorGroups: boolean } {
  const needs = new Set(l.items.flatMap((i) => findCard(catalog, i.id)?.needs ?? []));
  return { focusRun: needs.has('focus-run'), errorGroups: needs.has('error-groups') };
}

/** True when the layout has a card drawn from the shared dashboard data. */
export function usesSharedData(l: PageLayout, catalog: Catalog): boolean {
  return l.items.some((i) => findCard(catalog, i.id)?.shared === true);
}

/**
 * A layout from untrusted input (localStorage): unknown ids, duplicates and
 * spans a card does not allow are dropped/fixed; pinned cards that went
 * missing come back at their catalog position; an unusable value gives the
 * default layout. An empty items list is kept (the user removed all).
 */
export function sanitizeLayout(v: unknown, catalog: Catalog): PageLayout {
  if (typeof v !== 'object' || v === null) return defaultLayout(catalog);
  const raw = v as { version?: unknown; items?: unknown };
  if (raw.version !== 1 || !Array.isArray(raw.items)) return defaultLayout(catalog);
  const seen = new Set<string>();
  const items: LayoutItem[] = [];
  for (const it of raw.items as unknown[]) {
    if (typeof it !== 'object' || it === null) continue;
    const { id, span } = it as { id?: unknown; span?: unknown };
    const meta = findCard(catalog, id);
    if (!meta || seen.has(meta.id)) continue;
    seen.add(meta.id);
    items.push({ id: meta.id, span: meta.spans.includes(span as CardSpan) ? (span as CardSpan) : meta.defaultSpan });
  }
  const order = (id: string) => catalog.findIndex((c) => c.id === id);
  const savedRev = typeof (raw as { rev?: unknown }).rev === 'number' ? (raw as { rev: number }).rev : 0;
  for (const c of catalog) {
    const comesBack = c.pinned || (c.defaultVisible && (c.since ?? 0) > savedRev);
    if (!comesBack || seen.has(c.id)) continue;
    const at = items.findIndex((i) => order(i.id) > order(c.id));
    items.splice(at < 0 ? items.length : at, 0, { id: c.id, span: c.defaultSpan });
  }
  const rev = catalogRev(catalog);
  return { version: 1, items, ...(rev > 0 ? { rev } : {}) };
}

/** Stored layout or the default; never throws (missing/broken storage). */
export function loadLayout(pageId: string, catalog: Catalog): PageLayout {
  try {
    const raw = localStorage.getItem(layoutKey(pageId));
    if (!raw) return defaultLayout(catalog);
    return sanitizeLayout(JSON.parse(raw), catalog);
  } catch {
    return defaultLayout(catalog);
  }
}

/** Stores the layout; never throws. */
export function saveLayout(pageId: string, l: PageLayout): void {
  try {
    localStorage.setItem(layoutKey(pageId), JSON.stringify(l));
  } catch {
    /* storage unavailable: the layout lasts for this page view only */
  }
}

/** Removes the stored layout and returns the default. */
export function resetLayout(pageId: string, catalog: Catalog): PageLayout {
  try {
    localStorage.removeItem(layoutKey(pageId));
  } catch {
    /* storage unavailable */
  }
  return defaultLayout(catalog);
}

/**
 * Moves `id` so it sits before `beforeId` (null = to the end). Returns a new
 * layout; unknown ids or id === beforeId return the layout unchanged.
 */
export function moveCard(l: PageLayout, id: string, beforeId: string | null): PageLayout {
  if (id === beforeId) return l;
  const moving = l.items.find((i) => i.id === id);
  if (!moving) return l;
  if (beforeId !== null && !l.items.some((i) => i.id === beforeId)) return l;
  const rest = l.items.filter((i) => i.id !== id);
  const at = beforeId === null ? rest.length : rest.findIndex((i) => i.id === beforeId);
  return { ...l, items: [...rest.slice(0, at), { ...moving }, ...rest.slice(at)] };
}

/** Moves by one position (-1 earlier, +1 later), for keyboard / buttons. */
export function shiftCard(l: PageLayout, id: string, dir: -1 | 1): PageLayout {
  const from = l.items.findIndex((i) => i.id === id);
  const to = from + dir;
  if (from < 0 || to < 0 || to >= l.items.length) return l;
  const items = l.items.map((i) => ({ ...i }));
  const tmp = items[from];
  items[from] = items[to];
  items[to] = tmp;
  return { ...l, items };
}

/** Appends a hidden card with its default span (no-op if already shown or unknown). */
export function addCard(l: PageLayout, id: string, catalog: Catalog): PageLayout {
  const meta = findCard(catalog, id);
  if (!meta || l.items.some((i) => i.id === id)) return l;
  return { ...l, items: [...l.items.map((i) => ({ ...i })), { id, span: meta.defaultSpan }] };
}

/** Removes a card; a pinned card stays. */
export function removeCard(l: PageLayout, id: string, catalog: Catalog): PageLayout {
  if (!l.items.some((i) => i.id === id)) return l;
  if (findCard(catalog, id)?.pinned) return l;
  return { ...l, items: l.items.filter((i) => i.id !== id).map((i) => ({ ...i })) };
}

/** Sets the width; a span the card does not allow is ignored. */
export function setCardSpan(l: PageLayout, id: string, span: CardSpan, catalog: Catalog): PageLayout {
  const meta = findCard(catalog, id);
  if (!meta || !meta.spans.includes(span) || !l.items.some((i) => i.id === id)) return l;
  return { ...l, items: l.items.map((i) => (i.id === id ? { ...i, span } : { ...i })) };
}

/** Cards that can still be added (not in the layout), in catalog order. */
export function hiddenCards(l: PageLayout, catalog: Catalog): CardMeta[] {
  const shown = new Set(l.items.map((i) => i.id));
  return catalog.filter((c) => !shown.has(c.id));
}
