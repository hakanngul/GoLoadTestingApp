// Dashboard layout: the page-layout helpers (pageLayout.ts) bound to the
// dashboard's catalog, which is the shared card list. Kept as the dashboard's
// own API so the page and its tests read the same as before.
import {
  addCard,
  cardMeta,
  defaultLayout as defaultPageLayout,
  hiddenCards,
  layoutKey,
  layoutNeeds as layoutNeedsFor,
  loadLayout as loadPageLayout,
  moveCard,
  needsMet,
  removeCard,
  resetLayout as resetPageLayout,
  sanitizeLayout as sanitizePageLayout,
  saveLayout as savePageLayout,
  setCardSpan,
  shiftCard,
  type CardMeta,
  type CardNeed,
  type CardSpan,
  type LayoutItem,
  type PageLayout,
} from './pageLayout.ts';
import { SHARED_CARDS, type SharedCardId } from './sharedCards.ts';

export type WidgetSpan = CardSpan;
export type WidgetNeed = CardNeed;
export type WidgetMeta = CardMeta;
export type WidgetId = SharedCardId;
export type DashboardLayout = PageLayout;
export type { LayoutItem };
export { needsMet };

/** Every widget the dashboard knows. */
export const WIDGETS: WidgetMeta[] = SHARED_CARDS;

const PAGE = 'dashboard';

/** localStorage key of the layout. */
export const LAYOUT_KEY = layoutKey(PAGE);

export const defaultLayout = (): DashboardLayout => defaultPageLayout(WIDGETS);
export const layoutNeeds = (l: DashboardLayout) => layoutNeedsFor(l, WIDGETS);
export const sanitizeLayout = (v: unknown): DashboardLayout => sanitizePageLayout(v, WIDGETS);
export const loadLayout = (): DashboardLayout => loadPageLayout(PAGE, WIDGETS);
export const saveLayout = (l: DashboardLayout): void => savePageLayout(PAGE, l);
export const resetLayout = (): DashboardLayout => resetPageLayout(PAGE, WIDGETS);
export const moveWidget = (l: DashboardLayout, id: WidgetId, beforeId: WidgetId | null): DashboardLayout => moveCard(l, id, beforeId);
export const shiftWidget = (l: DashboardLayout, id: WidgetId, dir: -1 | 1): DashboardLayout => shiftCard(l, id, dir);
export const addWidget = (l: DashboardLayout, id: WidgetId): DashboardLayout => addCard(l, id, WIDGETS);
export const removeWidget = (l: DashboardLayout, id: WidgetId): DashboardLayout => removeCard(l, id, WIDGETS);
export const setWidgetSpan = (l: DashboardLayout, id: WidgetId, span: WidgetSpan): DashboardLayout => setCardSpan(l, id, span, WIDGETS);
export const hiddenWidgets = (l: DashboardLayout): WidgetMeta[] => hiddenCards(l, WIDGETS);
export const widgetMeta = (id: WidgetId): WidgetMeta => cardMeta(WIDGETS, id);
