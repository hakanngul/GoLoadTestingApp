// A shared card (the dashboard's cards) on any page. It waits for the data it
// asked for, then renders the card component. Loaded lazily by CardPage so a
// page without shared cards does not ship the chart code.
import type { DashboardModel } from '../dashboard/types';
import { DashCard, DashSkeleton } from '../dashboard/DashCommon';
import { WIDGET_COMPONENTS } from '../dashboard/widgets';
import { cardMeta, needsMet, type CardSpan } from '../../lib/pageLayout';
import { SHARED_CARDS, type SharedCardId } from '../../lib/sharedCards';
import { CardBoundary } from './CardBoundary';

export default function SharedCard({ id, model, span }: { id: SharedCardId; model: DashboardModel; span: CardSpan }) {
  const meta = cardMeta(SHARED_CARDS, id);
  const C = WIDGET_COMPONENTS[id];
  // A card added after the last refresh waits for its data instead of showing an empty state.
  if (model.raw && !needsMet(meta.needs, model.raw.loadedNeeds)) {
    return (
      <DashCard title={meta.title}>
        <DashSkeleton lines={5} />
      </DashCard>
    );
  }
  return (
    <CardBoundary id={id} title={meta.title} resetKey={model.raw?.fetchedAt}>
      <C model={model} span={span} />
    </CardBoundary>
  );
}
