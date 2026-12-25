import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUpDown, FolderSearch, LayoutGrid, List, Search, Star, X } from 'lucide-react';
import { apiRequest } from '../../api';
import { groupByDay } from '../../design/days';
import type { Remove } from '../../design/undo';
import { platformName } from '../QueueRail';
import type { ToastInput } from '../Toasts';
import { Chip, Segmented } from '../ui';
import { ItemSheet, type ItemSheetActions } from './ItemSheet';
import { LibraryCard, type LibraryActions } from './LibraryCard';
import { EmptyLibrary } from './EmptyLibrary';
import { isFiltered, nameOf, neighbour, NO_FILTERS, type Filters, type LibraryItem, type SortKey } from './model';
import { useLibrary } from './useLibrary';

const TYPE_NAMES: Record<string, string> = { video: 'Video', audio: 'Ses', image: 'Görsel' };
const SORTS: Array<{ value: SortKey; label: string }> = [
  { value: 'added', label: 'En yeni' },
  { value: 'title', label: 'Ada göre' },
  { value: 'size', label: 'En büyük' },
  { value: 'duration', label: 'En uzun' },
];
const VIEW_KEY = 'savekit_library_view';

interface Props {
  developer: boolean;
  /** Grows whenever files came or went. */
  revision: number;
  hidden: ReadonlySet<string>;
  remove: Remove;
  toast: (t: ToastInput) => void;
  onError: (prefix: string, err: unknown) => void;
  onJobsChanged: () => void;
  /** Files left the library. */
  onChanged: () => void;
  onGoQueue: () => void;
}

/** Cover grid of everything on disk: search, a few chips, and a sheet for one file. */
export function Browse({ developer, revision, hidden, remove, toast, onError, onJobsChanged, onChanged, onGoQueue }: Props) {
  const [typed, setTyped] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [openId, setOpenId] = useState<string | null>(null);
  const [listView, setListView] = useState(() => localStorage.getItem(VIEW_KEY) === 'list');
  const set = useCallback((change: Partial<Filters>) => setFilters((f) => ({ ...f, ...change })), []);
  const lib = useLibrary(filters, revision, onError);
  const list = developer && listView;

  useEffect(() => {
    const t = window.setTimeout(() => setFilters((f) => (f.q === typed.trim() ? f : { ...f, q: typed.trim() })), 180);
    return () => window.clearTimeout(t);
  }, [typed]);

  const items = useMemo(() => lib.items.filter((it) => !hidden.has(`lib:${it.id}`)), [lib.items, hidden]);
  const total = Math.max(items.length, lib.total - (lib.items.length - items.length));
  const byDay = filters.sort === 'added' && !filters.q;
  const groups = useMemo(() => (byDay ? groupByDay(items, (it) => it.addedAt) : [{ label: '', items }]), [items, byDay]);
  const at = items.findIndex((it) => it.id === openId);

  // Once there is a star, its filter stays: it must not come and go with every search.
  const starred = useRef(false);
  if (items.some((it) => it.favorite)) starred.current = true;

  const shelf = useRef<HTMLDivElement>(null);
  /** After a card is gone, the keyboard goes on from the one that took its place. */
  const keepPlace = useCallback((id: string) => {
    const at = latest.current.items.findIndex((it) => it.id === id);
    const next = latest.current.items[at + 1] ?? latest.current.items[at - 1];
    const focus = () => {
      if (next && document.activeElement === document.body) shelf.current?.querySelector<HTMLElement>(`[data-lib-id="${next.id}"]`)?.focus({ preventScroll: true });
    };
    window.setTimeout(focus, 30);
    window.setTimeout(focus, 420); // once a closing sheet has let go of it
  }, []);

  const latest = useRef({ lib, items, remove });
  latest.current = { lib, items, remove };
  const actions = useMemo<LibraryActions & ItemSheetActions & { open: (id: string) => void }>(() => {
    const show = (item: LibraryItem, reveal: boolean) =>
      apiRequest(`/api/library/${item.id}/open`, { method: 'POST', body: JSON.stringify({ reveal }) }).catch((err) => {
        onError(reveal ? 'Klasör açılamadı' : 'Dosya açılamadı', err);
        void latest.current.lib.refresh();
      });
    return {
      open: setOpenId,
      play: (item) => void show(item, false),
      reveal: (item) => void show(item, true),
      star: (item) => void latest.current.lib.patch(item, { favorite: !item.favorite }),
      tags: (item, tags) => void latest.current.lib.patch(item, { tags }),
      filter: (tag) => {
        setOpenId(null);
        set({ tag });
      },
      again: (item) => {
        const mode = item.mediaType === 'audio' ? 'audio' : item.mediaType === 'image' ? 'image' : 'video';
        apiRequest(`/api/library/${item.id}/redownload`, { method: 'POST', body: JSON.stringify({ mode, quality: 'best' }) })
          .then(() => {
            toast({ kind: 'ok', title: 'Yeniden indiriliyor', body: nameOf(item), action: { label: 'Kuyruk', onClick: onGoQueue } });
            onJobsChanged();
          })
          .catch((err) => onError('Yeniden indirilemedi', err));
      },
      remove: (item, keepFile) => {
        setOpenId(null);
        keepPlace(item.id);
        const file = !keepFile && item.fileExists !== false;
        latest.current.remove({
          keys: [`lib:${item.id}`],
          title: file ? 'Geri Dönüşüm Kutusu’na taşınıyor' : 'Listeden kaldırıldı',
          body: nameOf(item),
          commit: (init) => apiRequest(`/api/library/${item.id}?deleteFile=${file}`, { ...init, method: 'DELETE' }),
          done: onChanged,
        });
      },
    };
  }, [keepPlace, onChanged, onError, onGoQueue, onJobsChanged, set, toast]);

  /* More pages as the end comes close. */
  const end = useRef<HTMLDivElement>(null);
  const { more } = lib;
  const hasMore = lib.items.length < lib.total;
  useEffect(() => {
    const el = end.current;
    if (!hasMore || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((hits) => hits.some((h) => h.isIntersecting) && more(), { rootMargin: '900px 0px' });
    io.observe(el);
    return () => io.disconnect();
    // Watched anew after each page: if the end is still in reach, the next one loads.
  }, [hasMore, more, lib.items.length]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>('[data-lib-id]');
    if (!card || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Delete') {
      const item = latest.current.items.find((it) => it.id === card.dataset.libId);
      if (item) actions.remove(item, false);
      return;
    }
    if (!e.key.startsWith('Arrow')) return;
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-lib-id]')];
    const to = neighbour(cards.map((c) => c.getBoundingClientRect()), cards.indexOf(card), e.key);
    if (to == null) return;
    e.preventDefault();
    cards[to].focus();
    cards[to].scrollIntoView({ block: 'nearest' });
  };

  const rescan = async () => {
    const res = await lib.rescan();
    if (!res) return;
    const parts = [res.added && `${res.added} yeni dosya`, res.missing && `${res.missing} dosya artık yok`].filter(Boolean);
    toast({ kind: 'ok', title: 'Klasör tarandı', body: parts.join(', ') || 'Her şey güncel.' });
  };

  const platforms = Object.entries(lib.facets?.platforms ?? {});
  const types = Object.keys(lib.facets?.types ?? {}).filter((t) => TYPE_NAMES[t]);
  const scanning = lib.state === 'scanning';
  const filtered = isFiltered(filters);
  if (lib.state === 'ready' && !filtered && items.length === 0) return <EmptyLibrary onScan={() => void rescan()} onGoQueue={onGoQueue} />;

  return (
    <div className="library" data-panel={developer || undefined}>
      <div className="lib-bar">
        <label className="lib-search">
          <Search size={16} strokeWidth={1.8} aria-hidden="true" />
          <input type="search" value={typed} placeholder="Ad, kanal ya da etiket ara" aria-label="Kütüphanede ara" onChange={(e) => setTyped(e.target.value)} />
          {typed ? (
            <button type="button" className="icon-btn" aria-label="Aramayı temizle" onClick={() => setTyped('')}>
              <X size={14} />
            </button>
          ) : null}
        </label>
        <label className="lib-sort">
          <ArrowUpDown size={14} strokeWidth={1.8} aria-hidden="true" />
          <select value={filters.sort} aria-label="Sıralama" onChange={(e) => set({ sort: e.target.value as SortKey })}>
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {developer ? (
          <Segmented
            name="library-view"
            size="sm"
            value={list ? 'list' : 'grid'}
            onChange={(v) => {
              setListView(v === 'list');
              localStorage.setItem(VIEW_KEY, v);
            }}
            options={[
              { value: 'grid', label: <LayoutGrid size={15} aria-label="Izgara" /> },
              { value: 'list', label: <List size={15} aria-label="Liste" /> },
            ]}
          />
        ) : null}
        <button type="button" className="icon-btn" aria-label="Klasörü yeniden tara" title="Klasörü yeniden tara" disabled={scanning} onClick={() => void rescan()}>
          <FolderSearch size={17} strokeWidth={1.7} />
        </button>
      </div>

      {/* Only choices that would change something: one platform or one kind needs no filter. */}
      <div className="lib-chips" role="group" aria-label="Süzgeçler">
        {types.length > 1
          ? types.map((t) => (
              <Chip key={t} selected={filters.type === t} onClick={() => set({ type: filters.type === t ? null : t })}>
                {TYPE_NAMES[t]}
              </Chip>
            ))
          : null}
        {types.length > 1 && platforms.length > 1 ? <span className="lib-chip-gap" /> : null}
        {platforms.length > 1
          ? platforms.slice(0, 8).map(([p]) => (
              <Chip key={p} selected={filters.platform === p} onClick={() => set({ platform: filters.platform === p ? null : p })}>
                {platformName(p === 'local' ? 'Bilgisayar' : p)}
              </Chip>
            ))
          : null}
        {filters.favorite || starred.current ? (
          <Chip selected={filters.favorite} onClick={() => set({ favorite: !filters.favorite })}>
            <Star size={13} strokeWidth={1.8} /> Favoriler
          </Chip>
        ) : null}
        {filters.uploader ? <Chip selected onClick={() => set({ uploader: null })}>{filters.uploader} ×</Chip> : null}
        {filters.tag ? <Chip selected onClick={() => set({ tag: null })}>#{filters.tag} ×</Chip> : null}
      </div>

      <div className="lib-main">
        {developer && lib.facets ? (
          <aside className="lib-facets" aria-label="Kanal ve etiketler">
            <FacetList title="Kanallar" counts={lib.facets.uploaders} value={filters.uploader} onPick={(uploader) => set({ uploader })} />
            <FacetList title="Etiketler" counts={lib.facets.tags} value={filters.tag} onPick={(tag) => set({ tag })} />
          </aside>
        ) : null}
        <div ref={shelf} className="lib-shelf" onKeyDown={onKeyDown} aria-busy={lib.state !== 'ready'}>
          {scanning ? <p className="lib-note" role="status">İndirme klasörü taranıyor…</p> : null}
          {lib.state !== 'ready' && items.length === 0 ? <Skeleton list={list} /> : null}
          {lib.state === 'ready' && items.length === 0 ? (
            <div className="lib-none">
              <p>{filters.q ? `“${filters.q}” için bir şey yok.` : 'Bu süzgece uyan dosya yok.'}</p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setTyped('');
                  setFilters({ ...NO_FILTERS, sort: filters.sort });
                }}
              >
                Süzgeçleri temizle
              </button>
            </div>
          ) : null}
          {groups.map((g, i) =>
            g.items.length > 0 ? (
              <section key={g.label || 'all'} aria-label={g.label || 'Dosyalar'}>
                {g.label || i === 0 ? (
                  <h3 className="lib-day">
                    {g.label || `${total} dosya`}
                    {i === 0 && g.label ? <span className="lib-all">Toplam {total} dosya</span> : null}
                  </h3>
                ) : null}
                <div className={list ? 'lib-list' : 'lib-grid'}>
                  {g.items.map((it) => (
                    <LibraryCard key={it.id} item={it} query={filters.q} list={list} actions={actions} />
                  ))}
                </div>
              </section>
            ) : null,
          )}
          <div ref={end} aria-hidden="true" />
        </div>
      </div>

      <ItemSheet
        item={items[at] ?? null}
        onClose={() => setOpenId(null)}
        onStep={{
          back: at > 0 ? () => setOpenId(items[at - 1].id) : undefined,
          next: at >= 0 && at + 1 < items.length ? () => setOpenId(items[at + 1].id) : undefined,
        }}
        actions={actions}
      />
    </div>
  );
}

function FacetList({ title, counts, value, onPick }: { title: string; counts: Record<string, number>; value: string | null; onPick: (v: string | null) => void }) {
  const [all, setAll] = useState(false);
  const rows = Object.entries(counts);
  if (rows.length === 0) return null;
  return (
    <section>
      <h3 className="facet-title">{title}</h3>
      <ul className="facet-list">
        {rows.slice(0, all ? undefined : 8).map(([name, n]) => (
          <li key={name}>
            <button type="button" className="facet" aria-pressed={value === name} onClick={() => onPick(value === name ? null : name)}>
              <span className="facet-name">{name}</span>
              <span className="facet-count">{n}</span>
            </button>
          </li>
        ))}
      </ul>
      {rows.length > 8 ? (
        <button type="button" className="link-btn" onClick={() => setAll((v) => !v)}>
          {all ? 'Daha az' : `${rows.length - 8} tane daha`}
        </button>
      ) : null}
    </section>
  );
}

function Skeleton({ list }: { list: boolean }) {
  return (
    <div className={list ? 'lib-list' : 'lib-grid'} aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="lib-ghost" data-list={list || undefined} />
      ))}
    </div>
  );
}
