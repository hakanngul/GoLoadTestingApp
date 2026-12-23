// The cards every page can offer. The dashboard shows most of them by
// default; on other pages they are extra cards a user may add. They all draw
// from the shared dashboard data (see useDashboardModel).
//
// One entry describes a card; map its id to a component in
// components/dashboard/widgets/index.tsx and it appears in "Add card" on
// every page.
import { t } from '../i18n/index.ts';
import type { CardMeta, CardNeed, CardSpan } from './pageLayout.ts';

// Titles and descriptions: locales/<lang>/dashboard.ts, `cards.<id>`.
export const SHARED_CARD_DEFS = {
  kpis: {
    spans: [12],
    defaultSpan: 12,
    defaultVisible: true,
    needs: [],
  },
  'active-tests': {
    spans: [6, 8, 12],
    defaultSpan: 12,
    defaultVisible: true,
    needs: [],
  },
  'performance-overview': {
    since: 1,
    spans: [6, 8, 12],
    defaultSpan: 12,
    defaultVisible: true,
    needs: ['focus-run'],
  },
  regression: {
    spans: [6, 8, 12],
    defaultSpan: 8,
    defaultVisible: true,
    needs: [],
  },
  workers: {
    spans: [3, 4, 6],
    defaultSpan: 4,
    defaultVisible: true,
    needs: [],
  },
  'recent-runs': {
    spans: [4, 6, 8, 12],
    defaultSpan: 8,
    defaultVisible: true,
    needs: [],
  },
  schedules: {
    spans: [3, 4, 6],
    defaultSpan: 4,
    defaultVisible: true,
    needs: [],
  },
  alerts: {
    spans: [4, 6, 12],
    defaultSpan: 6,
    defaultVisible: true,
    needs: [],
  },
  'failed-runs': {
    spans: [4, 6, 8, 12],
    defaultSpan: 6,
    defaultVisible: true,
    needs: [],
  },
  slo: {
    spans: [3, 4, 6],
    defaultSpan: 4,
    defaultVisible: false,
    needs: ['focus-run'],
  },
  'rps-vus': {
    spans: [6, 8, 12],
    defaultSpan: 6,
    defaultVisible: false,
    needs: ['focus-run'],
  },
  latency: {
    spans: [6, 8, 12],
    defaultSpan: 6,
    defaultVisible: false,
    needs: ['focus-run'],
  },
  errors: {
    spans: [3, 4, 6],
    defaultSpan: 4,
    defaultVisible: false,
    needs: ['focus-run', 'error-groups'],
  },
  health: {
    spans: [3, 4, 6],
    defaultSpan: 4,
    defaultVisible: false,
    needs: ['focus-run'],
  },
  'slowest-endpoints': {
    spans: [3, 4, 6, 8],
    defaultSpan: 4,
    defaultVisible: false,
    needs: ['focus-run'],
  },
  trend: {
    spans: [3, 4, 6, 8],
    defaultSpan: 4,
    defaultVisible: false,
    needs: [],
  },
} satisfies Record<string, Omit<CardMeta, 'id' | 'title' | 'description'>>;

export type SharedCardId = keyof typeof SHARED_CARD_DEFS;

/**
 * Every shared card, in the order of the dashboard's default layout. The
 * title and description are read when used (getters), so they follow the
 * language; spreading a card copies the text at that moment, so build
 * catalogs inside a component or function, not at module level.
 */
export const SHARED_CARDS: CardMeta[] = (Object.keys(SHARED_CARD_DEFS) as SharedCardId[]).map((id) => ({
  id,
  ...SHARED_CARD_DEFS[id],
  get title() {
    return t(`dashboard:cards.${id}.title`);
  },
  get description() {
    return t(`dashboard:cards.${id}.description`);
  },
  spans: [...SHARED_CARD_DEFS[id].spans] as CardSpan[],
  needs: [...SHARED_CARD_DEFS[id].needs] as CardNeed[],
  shared: true,
}));

/** A page's own main content as a card: it can be moved and resized but not removed. */
export function pinnedCard(id: string, title: string, description: string, spans: CardSpan[] = [8, 12]): CardMeta {
  return { id, title, description, spans, defaultSpan: 12, defaultVisible: true, needs: [], pinned: true };
}

/** The catalog of a page: its own cards first, then the shared cards (off by default). */
export function pageCatalog(own: CardMeta[]): CardMeta[] {
  return [...own, ...SHARED_CARDS.map((c) => ({ ...c, defaultVisible: false }))];
}

/** A card a page defines itself: shown by default, can be removed and added back. */
export function ownCard(
  id: string,
  title: string,
  description: string,
  spans: CardSpan[],
  defaultSpan: CardSpan,
  defaultVisible = true,
): CardMeta {
  return { id, title, description, spans, defaultSpan, defaultVisible, needs: [] };
}
