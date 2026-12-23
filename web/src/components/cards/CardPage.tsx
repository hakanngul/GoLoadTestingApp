// The body of a page whose cards the user arranges: a "Customize" bar and
// the card grid. The page keeps its own header, filters and data; it hands
// over a catalog (the cards it knows) and a render function for each of its
// own cards. Cards from the shared catalog (the dashboard's) need no code
// here: the page only has to list them in the catalog.
import { lazy, Suspense, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui';
import { DashSkeleton } from '../dashboard/DashCommon';
import { useDashboardModel } from '../dashboard/useDashboardModel';
import { cardMeta, findCard, type CardSpan, type Catalog } from '../../lib/pageLayout';
import type { SharedCardId } from '../../lib/sharedCards';
import { CardBoundary } from './CardBoundary';
import { CardGrid } from './CardGrid';
import { useCardLayout } from './useCardLayout';
import './cardpage.css';

// The shared cards pull in the chart code: load it only when a page uses one.
const SharedCard = lazy(() => import('./SharedCard'));

/** Period of the shared cards when the page has no period filter of its own. */
const DEFAULT_DAYS = 30;
const SHARED_REFRESH_SEC = 30;

export function CardPage({
  pageId,
  catalog,
  own,
  days = DEFAULT_DAYS,
}: {
  pageId: string;
  catalog: Catalog;
  /** Renders the page's own cards by id; the card sits in a grid cell of `span` columns. */
  own: Record<string, (span: CardSpan) => ReactNode>;
  /** The page's own period filter (7 / 30 / 90), so shared cards follow it. */
  days?: number;
}) {
  const { t } = useTranslation(['dashboard', 'common']);
  const { layout, change, reset, editing, setEditing, needs, usesShared } = useCardLayout(pageId, catalog);
  // The shared cards' data is fetched only while the page has such a card.
  const { model } = useDashboardModel({
    days,
    needs,
    autoRefresh: true,
    intervalSec: SHARED_REFRESH_SEC,
    enabled: usesShared,
  });

  const renderCard = useMemo(
    () => (id: string, span: CardSpan) => {
      const meta = cardMeta(catalog, id);
      if (findCard(catalog, id)?.shared) {
        return (
          <Suspense
            fallback={
              <div className="cardpage-skeleton">
                <DashSkeleton lines={5} />
              </div>
            }
          >
            <SharedCard id={id as SharedCardId} model={model} span={span} />
          </Suspense>
        );
      }
      const render = own[id];
      return (
        <CardBoundary id={id} title={meta.title}>
          {render ? render(span) : null}
        </CardBoundary>
      );
    },
    [catalog, own, model],
  );

  return (
    <div className="cardpage">
      <div className="cardpage-bar no-print">
        <button type="button" className={`btn sm ${editing ? 'primary' : ''}`} aria-pressed={editing} onClick={() => setEditing(!editing)}>
          <Icon name={editing ? 'check' : 'settings'} size={14} /> {editing ? t('common:actions.done') : t('common:actions.customize')}
        </button>
      </div>
      <CardGrid catalog={catalog} layout={layout} onChange={change} editing={editing} renderCard={renderCard} onReset={reset} />
    </div>
  );
}
