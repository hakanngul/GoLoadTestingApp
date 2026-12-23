// A page's card layout: the user's arrangement, kept in this browser, plus
// the customize-mode switch. The catalog says which cards the page knows.
import { useCallback, useMemo, useState } from 'react';
import { layoutNeeds, loadLayout, resetLayout, saveLayout, usesSharedData, type Catalog, type PageLayout } from '../../lib/pageLayout';

export function useCardLayout(pageId: string, catalog: Catalog) {
  const [layout, setLayout] = useState<PageLayout>(() => loadLayout(pageId, catalog));
  const [editing, setEditing] = useState(false);

  const change = useCallback(
    (l: PageLayout) => {
      setLayout(l);
      saveLayout(pageId, l);
    },
    [pageId],
  );
  const reset = useCallback(() => setLayout(resetLayout(pageId, catalog)), [pageId, catalog]);

  const needs = useMemo(() => layoutNeeds(layout, catalog), [layout, catalog]);
  const shared = useMemo(() => usesSharedData(layout, catalog), [layout, catalog]);

  return { layout, change, reset, editing, setEditing, needs, usesShared: shared };
}
