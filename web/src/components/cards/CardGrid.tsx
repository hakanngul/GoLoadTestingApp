// The card grid of a page: a 12-column CSS grid with native HTML5 drag and
// drop (plus keyboard and button controls) to reorder, resize, remove and add
// cards. No drag-and-drop library. Used by every page that lets the user
// arrange its cards; the page passes its catalog and renders the cards.
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  addCard,
  cardMeta,
  hiddenCards,
  moveCard,
  removeCard,
  setCardSpan,
  shiftCard,
  type Catalog,
  type CardSpan,
  type PageLayout,
} from '../../lib/pageLayout';
import { Icon } from '../ui';
import './grid.css';

const SPAN_FRACTION: Record<Exclude<CardSpan, 12>, string> = {
  2: '1/6',
  3: '1/4',
  4: '1/3',
  6: '1/2',
  8: '2/3',
};

/** `inert` is not in React 18's types; React passes the string attribute through. */
const INERT = { inert: '' } as Record<string, string>;

type FocusTarget = { id: string; act: 'handle' | 'earlier' | 'later' };

export function CardGrid({
  catalog,
  layout,
  onChange,
  editing,
  renderCard,
  onReset,
}: {
  catalog: Catalog;
  layout: PageLayout;
  onChange: (l: PageLayout) => void;
  /** Customize mode: drag handles, size, remove, add tray. Off = the plain page. */
  editing: boolean;
  renderCard: (id: string, span: CardSpan) => ReactNode;
  onReset: () => void;
}) {
  const { t } = useTranslation(['dashboard', 'common']);
  const spanLabel = (s: CardSpan) => (s === 12 ? t('grid.spanFull') : SPAN_FRACTION[s]);
  const gridRef = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  // Where the dragged card would land: a card id (before it), null (the
  // end) or undefined (not over a drop position yet).
  const [dropBefore, setDropBefore] = useState<string | null | undefined>(undefined);
  const [announcement, setAnnouncement] = useState('');
  const pendingFocus = useRef<FocusTarget | null>(null);

  const items = layout.items;
  const hidden = editing ? hiddenCards(layout, catalog) : [];

  // Focus can be lost when React reorders the DOM nodes; give it back to the
  // control the user just used.
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const item = gridRef.current?.querySelector<HTMLElement>(`[data-wid="${target.id}"]`);
    const el =
      item?.querySelector<HTMLButtonElement>(`[data-act="${target.act}"]:not(:disabled)`) ??
      item?.querySelector<HTMLButtonElement>('[data-act="handle"]');
    el?.focus();
  }, [layout]);

  // Leaving customize mode cancels a drag in progress.
  useEffect(() => {
    if (!editing) {
      setDragId(null);
      setDropBefore(undefined);
    }
  }, [editing]);

  const positionOf = (l: PageLayout, id: string) => l.items.findIndex((i) => i.id === id) + 1;

  const sameOrder = (a: PageLayout, b: PageLayout) =>
    a.items.length === b.items.length && a.items.every((it, i) => it.id === b.items[i].id);

  const announceMove = (l: PageLayout, id: string) =>
    setAnnouncement(t('grid.moved', { title: cardMeta(catalog, id).title, pos: positionOf(l, id), total: l.items.length }));

  const shift = (id: string, dir: -1 | 1, act: FocusTarget['act']) => {
    const next = shiftCard(layout, id, dir);
    if (sameOrder(next, layout)) {
      setAnnouncement(t(dir < 0 ? 'grid.alreadyFirst' : 'grid.alreadyLast', { title: cardMeta(catalog, id).title }));
      return;
    }
    pendingFocus.current = { id, act };
    onChange(next);
    announceMove(next, id);
  };

  const onHandleKey = (e: KeyboardEvent<HTMLButtonElement>, id: string) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      shift(id, -1, 'handle');
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      shift(id, 1, 'handle');
    }
  };

  const onSpan = (id: string, span: CardSpan) => {
    onChange(setCardSpan(layout, id, span, catalog));
    setAnnouncement(t('grid.widthSet', { title: cardMeta(catalog, id).title, width: spanLabel(span) }));
  };

  const onRemove = (id: string) => {
    onChange(removeCard(layout, id, catalog));
    setAnnouncement(t('grid.removed', { title: cardMeta(catalog, id).title }));
  };

  const onAdd = (id: string) => {
    onChange(addCard(layout, id, catalog));
    setAnnouncement(t('grid.added', { title: cardMeta(catalog, id).title }));
  };

  const onResetClick = () => {
    if (window.confirm(t('grid.confirmReset'))) onReset();
  };

  // ---- drag and drop ----
  const onDragStart = (e: DragEvent<HTMLButtonElement>, id: string) => {
    const item = e.currentTarget.closest<HTMLElement>('[data-wid]');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id); // Firefox needs data to start a drag
    if (item) {
      const r = item.getBoundingClientRect();
      e.dataTransfer.setDragImage(item, e.clientX - r.left, e.clientY - r.top);
    }
    setDragId(id);
    setDropBefore(undefined);
  };

  const endDrag = () => {
    setDragId(null);
    setDropBefore(undefined);
  };

  /** The drop position under the pointer; undefined when not over a position (e.g. a gap). */
  const resolveBefore = (e: DragEvent<HTMLElement>): string | null | undefined => {
    const grid = gridRef.current;
    const target = e.target as Element | null;
    if (!grid || !target || typeof target.closest !== 'function') return undefined;
    const el = target.closest<HTMLElement>('[data-wid]');
    if (el && grid.contains(el)) {
      const id = el.dataset.wid as string;
      const r = el.getBoundingClientRect();
      // Full-width items are stacked: use the vertical half, else the horizontal one.
      const stacked = r.width >= grid.clientWidth * 0.9;
      const after = stacked ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
      if (!after) return id;
      const idx = items.findIndex((i) => i.id === id);
      return items[idx + 1]?.id ?? null;
    }
    if (target.closest('[data-end]')) return null;
    return undefined;
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!dragId) return; // not our drag (a file, a link ...)
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const b = resolveBefore(e);
    if (b !== undefined) setDropBefore(b);
  };

  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    const to = e.relatedTarget as Node | null;
    if (!to || !e.currentTarget.contains(to)) setDropBefore(undefined);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!dragId) return;
    e.preventDefault();
    const b = resolveBefore(e) ?? dropBefore;
    if (b !== undefined) {
      const next = moveCard(layout, dragId, b);
      if (!sameOrder(next, layout)) {
        onChange(next);
        announceMove(next, dragId);
      }
    }
    endDrag();
  };

  // Would dropping here change anything? (No indicator for a no-op position.)
  const preview = dragId && dropBefore !== undefined ? moveCard(layout, dragId, dropBefore) : null;
  const showIndicator = preview !== null && !sameOrder(preview, layout);

  const empty = items.length === 0;

  return (
    <div className={`dgrid-wrap${editing ? ' editing' : ''}`}>
      <div
        ref={gridRef}
        className={`dgrid${dragId ? ' is-dragging' : ''}`}
        onDragOver={editing ? onDragOver : undefined}
        onDragLeave={editing ? onDragLeave : undefined}
        onDrop={editing ? onDrop : undefined}
      >
        {items.map((it, idx) => {
          const meta = cardMeta(catalog, it.id);
          // A card with a single allowed width always has it.
          const span: CardSpan = meta.spans.length === 1 ? meta.spans[0] : it.span;
          const cls = [
            'dgrid-item',
            editing ? 'framed' : '',
            dragId === it.id ? 'dragging' : '',
            showIndicator && dropBefore === it.id ? 'drop-before' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <div key={it.id} className={cls} data-wid={it.id} data-span={span}>
              {editing && (
                <div className="dgrid-bar">
                  <button
                    type="button"
                    className="dgrid-handle"
                    data-act="handle"
                    draggable
                    aria-label={t('grid.moveLabel', { title: meta.title })}
                    title={t('grid.dragToMove')}
                    onDragStart={(e) => onDragStart(e, it.id)}
                    onDragEnd={endDrag}
                    onKeyDown={(e) => onHandleKey(e, it.id)}
                  >
                    <Icon name="grip" />
                  </button>
                  <span className="dgrid-title">{meta.title}</span>
                  {meta.spans.length > 1 && (
                    <select
                      className="dgrid-size"
                      aria-label={t('grid.widthOf', { title: meta.title })}
                      value={span}
                      onChange={(e) => onSpan(it.id, Number(e.target.value) as CardSpan)}
                    >
                      {meta.spans.map((s) => (
                        <option key={s} value={s}>
                          {spanLabel(s)}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    className="dgrid-btn"
                    data-act="earlier"
                    aria-label={t('grid.moveEarlierLabel', { title: meta.title })}
                    title={t('grid.moveEarlier')}
                    disabled={idx === 0}
                    onClick={() => shift(it.id, -1, 'earlier')}
                  >
                    <Icon name="up" />
                  </button>
                  <button
                    type="button"
                    className="dgrid-btn"
                    data-act="later"
                    aria-label={t('grid.moveLaterLabel', { title: meta.title })}
                    title={t('grid.moveLater')}
                    disabled={idx === items.length - 1}
                    onClick={() => shift(it.id, 1, 'later')}
                  >
                    <Icon name="down" />
                  </button>
                  {!meta.pinned && (
                    <button
                      type="button"
                      className="dgrid-btn danger"
                      aria-label={t('grid.removeLabel', { title: meta.title })}
                      title={t('common:actions.remove')}
                      onClick={() => onRemove(it.id)}
                    >
                      <Icon name="x" />
                    </button>
                  )}
                </div>
              )}
              <div className="dgrid-body" {...(editing ? INERT : {})}>
                {renderCard(it.id, span)}
              </div>
            </div>
          );
        })}
        {editing && !empty && (
          <div className={`dgrid-end${dragId ? ' active' : ''}${showIndicator && dropBefore === null ? ' drop-before' : ''}`} data-end />
        )}
      </div>

      {empty && (
        <div className="dgrid-empty">
          <strong>{t('grid.noCards')}</strong>
          <span>{editing ? t('grid.addFromList') : t('grid.useCustomize')}</span>
        </div>
      )}

      {editing && (
        <section className="dgrid-tray" aria-label={t('grid.addCards')}>
          <div className="dgrid-tray-head">
            <h2>{t('grid.addCards')}</h2>
            <button type="button" className="dgrid-reset" onClick={onResetClick}>
              <Icon name="refresh" size={14} />
              {t('grid.resetLayout')}
            </button>
          </div>
          {hidden.length === 0 ? (
            <p className="dgrid-tray-empty">{t('grid.allShown')}</p>
          ) : (
            <ul className="dgrid-cards">
              {hidden.map((w) => (
                <li key={w.id} className="dgrid-card">
                  <div className="dgrid-card-text">
                    <strong>{w.title}</strong>
                    <span>{w.description}</span>
                  </div>
                  <button
                    type="button"
                    className="dgrid-add"
                    aria-label={t('grid.addLabel', { title: w.title })}
                    onClick={() => onAdd(w.id)}
                  >
                    <Icon name="plus" size={14} />
                    {t('common:actions.add')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <div className="dgrid-live" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}
