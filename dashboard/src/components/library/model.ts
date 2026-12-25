/* What the library shows, as data: types, requests and small rules. No React here. */

import { formatDuration } from '../../api';

export interface LibraryItem {
  id: string;
  jobId: string | null;
  path: string;
  platform: string | null;
  url: string | null;
  title: string | null;
  uploader: string | null;
  mediaType: string | null;
  ext: string | null;
  size: number;
  duration: number | null;
  width: number | null;
  height: number | null;
  vcodec?: string | null;
  acodec?: string | null;
  tags: string[];
  favorite: boolean;
  addedAt: string;
  thumbnailUrl?: string | null;
  fileExists?: boolean;
}

export interface Facets {
  platforms: Record<string, number>;
  types: Record<string, number>;
  uploaders: Record<string, number>;
  tags: Record<string, number>;
}

export type SortKey = 'added' | 'title' | 'size' | 'duration';

export interface Filters {
  q: string;
  platform: string | null;
  type: string | null;
  uploader: string | null;
  tag: string | null;
  favorite: boolean;
  sort: SortKey;
}

export const NO_FILTERS: Filters = { q: '', platform: null, type: null, uploader: null, tag: null, favorite: false, sort: 'added' };

export const isFiltered = (f: Filters) => Boolean(f.q.trim() || f.platform || f.type || f.uploader || f.tag || f.favorite);

export function libraryQuery(f: Filters, offset: number, limit: number): string {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.platform) p.set('platform', f.platform);
  if (f.type) p.set('type', f.type);
  if (f.uploader) p.set('uploader', f.uploader);
  if (f.tag) p.set('tag', f.tag);
  if (f.favorite) p.set('favorite', 'true');
  p.set('sort', f.sort);
  p.set('order', f.sort === 'title' ? 'asc' : 'desc');
  p.set('offset', String(offset));
  p.set('limit', String(limit));
  return `/api/library?${p.toString()}`;
}

export const nameOf = (item: Pick<LibraryItem, 'title' | 'path'>) => item.title || item.path.split(/[\\/]/).pop() || item.path;

/** 1920×1080 → "1080p"; vertical clips by their short side, the way sites name them. */
export function resolutionOf(item: Pick<LibraryItem, 'width' | 'height' | 'mediaType'>): string | null {
  const { width, height } = item;
  if (!width || !height) return null;
  if (item.mediaType === 'image') return `${width} × ${height}`;
  if (item.mediaType === 'audio') return null;
  const lines = width >= height ? Math.max(height, Math.round((width * 9) / 16)) : width;
  const step = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144].find((s) => Math.abs(lines - s) <= s * 0.06);
  return `${step ?? lines}p`;
}

/** "3:24", or null: a picture has no length, even where ffprobe reports one frame's worth. */
export const lengthOf = (item: Pick<LibraryItem, 'duration' | 'mediaType'>): string | null =>
  item.duration && item.mediaType !== 'image' ? formatDuration(item.duration) : null;

const fold = (s: string) => s.toLocaleLowerCase('tr-TR');

/** Cuts `text` so the searched words can be marked. Words match from their start, as the search does. */
export function markMatches(text: string, query: string): Array<{ text: string; hit: boolean }> {
  const words = [...new Set(fold(query).split(/\s+/).filter(Boolean))];
  const low = fold(text);
  // Lower-casing can change the length of rare letters; then marking would be off, so skip it.
  if (words.length === 0 || low.length !== text.length) return [{ text, hit: false }];
  const hits: Array<[number, number]> = [];
  for (const w of words) {
    for (let i = low.indexOf(w); i !== -1; i = low.indexOf(w, i + w.length)) {
      if (i === 0 || !/[\p{L}\p{N}]/u.test(low[i - 1])) hits.push([i, i + w.length]);
    }
  }
  hits.sort((a, b) => a[0] - b[0]);
  const out: Array<{ text: string; hit: boolean }> = [];
  let at = 0;
  for (const [from, to] of hits) {
    if (to <= at) continue;
    const start = Math.max(from, at);
    if (start > at) out.push({ text: text.slice(at, start), hit: false });
    out.push({ text: text.slice(start, to), hit: true });
    at = to;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

/** The card an arrow key leads to: next/previous in reading order, or the closest one a row up/down. */
export function neighbour(boxes: Array<{ left: number; top: number; width: number }>, from: number, key: string): number | null {
  if (key === 'ArrowRight') return from + 1 < boxes.length ? from + 1 : null;
  if (key === 'ArrowLeft') return from > 0 ? from - 1 : null;
  const here = boxes[from];
  if (!here || (key !== 'ArrowDown' && key !== 'ArrowUp')) return null;
  const down = key === 'ArrowDown';
  // Named one by one: a DOMRect keeps these on its prototype, so spreading it copies nothing.
  const rows = boxes.map((b, i) => ({ left: b.left, top: b.top, width: b.width, i })).filter((b) => (down ? b.top > here.top + 1 : b.top < here.top - 1));
  if (rows.length === 0) return null;
  const top = down ? Math.min(...rows.map((b) => b.top)) : Math.max(...rows.map((b) => b.top));
  const middle = here.left + here.width / 2;
  const off = (b: { left: number; width: number }) => Math.abs(b.left + b.width / 2 - middle);
  return rows.filter((b) => Math.abs(b.top - top) <= 1).reduce((best, b) => (off(b) < off(best) ? b : best)).i;
}

export interface DuplicateGroup {
  reason: 'same_media_id' | 'same_content_hash';
  recommendedKeepId: string;
  items: LibraryItem[];
}

/**
 * What cleaning these groups removes. A file can sit in two groups at once: whatever one group
 * keeps, no other group may take away, or both copies could go.
 */
export function planCleanup(groups: Array<{ keep: string; items: LibraryItem[] }>): { items: LibraryItem[]; bytes: number } {
  const kept = new Set(groups.map((g) => g.keep));
  const items = [...new Map(groups.flatMap((g) => g.items).map((it) => [it.id, it])).values()].filter((it) => !kept.has(it.id));
  return { items, bytes: items.reduce((sum, it) => sum + it.size, 0) };
}

/* ── Statistics ──────────────────────────────────────────────────────────── */

export type Range = '7d' | '30d' | '1y';

export interface Column {
  key: string;
  /** Full name for the tooltip and the table: "24 Aralık Perşembe", "14–20 Aralık", "Aralık 2026". */
  name: string;
  /** Short name under the axis. */
  tick: string;
  count: number;
  bytes: number;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Every day of the range, also the empty ones (the service only lists days with downloads); months for a year. */
export function activityColumns(days: Array<{ day: string; count: number; bytes: number }>, range: Range, now: Date = new Date()): Column[] {
  if (range === '1y') {
    return Array.from({ length: 12 }, (_, i) => {
      const month = new Date(now.getFullYear(), now.getMonth() - 11 + i, 1);
      const key = dayKey(month).slice(0, 7);
      const inside = days.filter((d) => d.day.startsWith(key));
      return {
        key,
        name: month.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' }),
        tick: month.toLocaleDateString('tr-TR', { month: 'short' }),
        count: inside.reduce((n, d) => n + d.count, 0),
        bytes: inside.reduce((n, d) => n + d.bytes, 0),
      };
    });
  }
  const known = new Map(days.map((d) => [d.day, d]));
  const length = range === '7d' ? 7 : 30;
  return Array.from({ length }, (_, i) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (length - 1) + i);
    const key = dayKey(day);
    return {
      key,
      name: day.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', weekday: 'long' }),
      tick: range === '7d' ? day.toLocaleDateString('tr-TR', { weekday: 'short' }) : day.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' }),
      count: known.get(key)?.count ?? 0,
      bytes: known.get(key)?.bytes ?? 0,
    };
  });
}

/** Largest first; what does not fit in `most` rows becomes "Diğer". */
export function shares(sizes: Record<string, number>, name: (key: string) => string, most = 6): Array<{ key: string; name: string; bytes: number }> {
  const rows = Object.entries(sizes)
    .filter(([, bytes]) => bytes > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([key, bytes]) => ({ key, name: name(key), bytes }));
  if (rows.length <= most) return rows;
  const rest = rows.slice(most - 1);
  return [...rows.slice(0, most - 1), { key: '…', name: `Diğer (${rest.length})`, bytes: rest.reduce((n, r) => n + r.bytes, 0) }];
}

/** Quota levels as the service sees them: a warning from 85 %, full from 95 %. */
export const quotaTone = (percent: number): 'ok' | 'warn' | 'err' => (percent >= 95 ? 'err' : percent >= 85 ? 'warn' : 'ok');
