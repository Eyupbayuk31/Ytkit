import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../api';
import { isFiltered, libraryQuery, type Facets, type Filters, type LibraryItem } from './model';

const PAGE = 60;
const MAX_REFRESH = 500; // the service's own limit per request

interface Answer {
  items: LibraryItem[];
  total?: number;
}

/**
 * The library list, one page at a time. A changed filter starts over; a changed `revision` (a
 * download finished) refreshes what is already on screen without jumping to the top.
 */
export function useLibrary(filters: Filters, revision: number, onError: (prefix: string, err: unknown) => void) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [state, setState] = useState<'loading' | 'scanning' | 'ready'>('loading');
  const turn = useRef(0);
  const count = useRef(0);
  const busy = useRef(false);
  const scanned = useRef(false);
  count.current = items.length;

  const load = useCallback(
    async (offset: number, limit: number) => {
      const mine = ++turn.current;
      busy.current = true;
      try {
        const [page, counts] = await Promise.all([
          apiRequest<Answer>(libraryQuery(filters, offset, limit)),
          offset === 0 ? apiRequest<Facets>('/api/library/facets') : null,
        ]);
        if (mine !== turn.current) return;
        const got = page.items ?? [];
        if (counts) setFacets(counts);
        // Nothing indexed yet: look into the download folder once before calling it empty.
        if (offset === 0 && got.length === 0 && !isFiltered(filters) && !scanned.current) {
          scanned.current = true;
          setState('scanning');
          await apiRequest('/api/library/rescan', { method: 'POST' });
          if (mine === turn.current) await load(0, limit);
          return;
        }
        setItems((prev) => (offset === 0 ? got : [...prev, ...got.filter((g) => !prev.some((p) => p.id === g.id))]));
        setTotal(page.total ?? offset + got.length);
        setState('ready');
      } catch (err) {
        if (mine !== turn.current) return;
        setState('ready');
        onError('Kütüphane yüklenemedi', err);
      } finally {
        if (mine === turn.current) busy.current = false;
      }
    },
    [filters, onError],
  );

  useEffect(() => {
    void load(0, PAGE);
  }, [load]);

  const refresh = useCallback(() => load(0, Math.min(MAX_REFRESH, Math.max(PAGE, count.current))), [load]);

  const seen = useRef(revision);
  useEffect(() => {
    if (seen.current === revision) return;
    seen.current = revision;
    void refresh();
  }, [revision, refresh]);

  const more = useCallback(() => {
    if (!busy.current) void load(count.current, PAGE);
  }, [load]);

  const rescan = useCallback(async () => {
    setState('scanning');
    try {
      const res = await apiRequest<{ added: number; updated: number; missing: number }>('/api/library/rescan', { method: 'POST' });
      await refresh();
      return res;
    } catch (err) {
      setState('ready');
      onError('Klasör taranamadı', err);
      return null;
    }
  }, [refresh, onError]);

  /** Show a change at once; put it back if the service refuses. */
  const patch = useCallback(
    async (item: LibraryItem, change: Partial<Pick<LibraryItem, 'favorite' | 'tags'>>) => {
      const apply = (c: Partial<LibraryItem>) => setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, ...c } : it)));
      apply(change);
      try {
        await apiRequest(`/api/library/${item.id}`, { method: 'PATCH', body: JSON.stringify(change) });
        if (change.tags) setFacets(await apiRequest<Facets>('/api/library/facets'));
      } catch (err) {
        apply({ favorite: item.favorite, tags: item.tags });
        onError('Değişiklik kaydedilemedi', err);
      }
    },
    [onError],
  );

  return { items, total, facets, state, more, refresh, rescan, patch };
}
