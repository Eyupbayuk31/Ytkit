import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveToken, type JobRecord } from '../api';
import { errorReport, optionList } from '../components/jobs/JobSheet';
import {
  activityColumns,
  lengthOf,
  libraryQuery,
  markMatches,
  neighbour,
  NO_FILTERS,
  planCleanup,
  quotaTone,
  resolutionOf,
  shares,
  type DuplicateGroup,
  type LibraryItem,
} from '../components/library/model';
import { ToastStack, useToasts } from '../components/Toasts';
import { groupByDay } from '../design/days';
import { ModeProvider } from '../design/mode';
import { useUndoableRemoval } from '../design/undo';
import { LibraryPage, type LibraryTab } from '../pages/LibraryPage';

function item(id: string, over: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id,
    jobId: null,
    path: `C:\\İndirilenler\\${id}.mp4`,
    platform: 'youtube',
    url: `https://example.com/${id}`,
    title: `Video ${id}`,
    uploader: 'Kanal',
    mediaType: 'video',
    ext: 'mp4',
    size: 1000,
    duration: 60,
    width: 1920,
    height: 1080,
    tags: [],
    favorite: false,
    addedAt: new Date().toISOString(),
    fileExists: true,
    ...over,
  };
}

describe('library rules', () => {
  it('asks the service only for what is filtered', () => {
    expect(libraryQuery(NO_FILTERS, 0, 60)).toBe('/api/library?sort=added&order=desc&offset=0&limit=60');
    const q = libraryQuery({ ...NO_FILTERS, q: ' ney ', type: 'audio', favorite: true, sort: 'title' }, 60, 60);
    expect(q).toBe('/api/library?q=ney&type=audio&favorite=true&sort=title&order=asc&offset=60&limit=60');
  });

  it('marks found words from their start, also with Turkish letters', () => {
    const hits = (text: string, q: string) => markMatches(text, q).filter((p) => p.hit).map((p) => p.text);
    expect(hits('İstanbul Işıkları', 'ist ışık')).toEqual(['İst', 'Işık']);
    expect(hits('Kanarya kana kana', 'kana')).toEqual(['Kana', 'kana', 'kana']);
    expect(hits('Ekşi maya', 'aya')).toEqual([]);
    expect(markMatches('Bir <b> iki', 'b').map((p) => p.text).join('')).toBe('Bir <b> iki');
  });

  it('names resolutions the way sites do', () => {
    expect(resolutionOf(item('a'))).toBe('1080p');
    expect(resolutionOf(item('a', { width: 1080, height: 1920 }))).toBe('1080p');
    expect(resolutionOf(item('a', { width: 1920, height: 800 }))).toBe('1080p');
    expect(resolutionOf(item('a', { mediaType: 'image', width: 1600, height: 1067 }))).toBe('1600 × 1067');
    expect(resolutionOf(item('a', { mediaType: 'audio', width: 600, height: 600 }))).toBeNull();
  });

  it('gives pictures no length', () => {
    expect(lengthOf(item('a', { duration: 204 }))).toBe('3:24');
    expect(lengthOf(item('a', { mediaType: 'image', duration: 0.04 }))).toBeNull();
    expect(lengthOf(item('a', { duration: null }))).toBeNull();
  });

  it('moves through the grid with arrow keys', () => {
    // Like a real DOMRect: values behind getters, not own properties.
    class Box {
      constructor(private x: number, private y: number) {}
      get left() { return this.x; }
      get top() { return this.y; }
      get width() { return 100; }
    }
    const box = (left: number, top: number) => new Box(left, top);
    const grid = [box(0, 0), box(110, 0), box(220, 0), box(0, 90), box(110, 90)];
    expect(neighbour(grid, 0, 'ArrowRight')).toBe(1);
    expect(neighbour(grid, 1, 'ArrowDown')).toBe(4);
    expect(neighbour(grid, 2, 'ArrowDown')).toBe(4);
    expect(neighbour(grid, 3, 'ArrowUp')).toBe(0);
    expect(neighbour(grid, 4, 'ArrowRight')).toBeNull();
    expect(neighbour(grid, 0, 'ArrowUp')).toBeNull();
  });

  it('groups by calendar day', () => {
    const now = new Date(2026, 11, 25, 9);
    const iso = (d: number, h = 23) => new Date(2026, 11, d, h).toISOString();
    expect(groupByDay([iso(25, 1), iso(24), iso(22), iso(3)], (x) => x, now).map((g) => g.label)).toEqual(['Bugün', 'Dün', 'Bu hafta', 'Bu ay']);
  });

  it('never cleans away a file that another group keeps', () => {
    const [a, b, c] = [item('a', { size: 5 }), item('b', { size: 3 }), item('c', { size: 2 })];
    const plan = planCleanup([
      { keep: 'a', items: [a, b, c] },
      { keep: 'b', items: [a, b] },
    ]);
    expect(plan.items.map((i) => i.id)).toEqual(['c']);
    expect(plan.bytes).toBe(2);
  });

  it('fills empty days and sums months', () => {
    const now = new Date(2026, 11, 25, 9);
    const week = activityColumns([{ day: '2026-12-24', count: 3, bytes: 9 }], '7d', now);
    expect(week).toHaveLength(7);
    expect(week.map((c) => c.count)).toEqual([0, 0, 0, 0, 0, 3, 0]);
    const year = activityColumns([{ day: '2026-12-01', count: 1, bytes: 1 }, { day: '2026-12-24', count: 3, bytes: 9 }], '1y', now);
    expect(year).toHaveLength(12);
    expect(year[11]).toMatchObject({ key: '2026-12', count: 4, bytes: 10 });
    expect(year[0].key).toBe('2026-01');
  });

  it('folds small shares together and grades the quota', () => {
    const rows = shares({ a: 9, b: 8, c: 7, d: 2, e: 1, z: 0 }, (k) => k.toUpperCase(), 4);
    expect(rows.map((r) => [r.name, r.bytes])).toEqual([['A', 9], ['B', 8], ['C', 7], ['Diğer (2)', 3]]);
    expect([84.9, 85, 95].map(quotaTone)).toEqual(['ok', 'warn', 'err']);
  });

  it('writes a bug report without file paths', () => {
    const job = {
      url: 'https://x.com/a',
      platform: 'x',
      errorCategory: 'auth',
      error: 'login required',
      outputPath: 'C:\\Users\\Ben\\a.mp4',
      engineAttempts: [{ engine: 'yt-dlp', ok: false, error: '403' }],
    } as unknown as JobRecord;
    expect(errorReport(job)).toBe('Bağlantı: https://x.com/a\nPlatform: x\nHata türü: auth\nyt-dlp: 403\nHata: login required');
    expect(optionList({ mode: 'video', clipStart: null, embed: false, subs: [], langs: ['tr'] })).toBe('mode: video\nlangs: ["tr"]');
  });
});

/* ── The page ────────────────────────────────────────────────────────────── */

let items: LibraryItem[];
let groups: DuplicateGroup[];
let calls: Array<{ method: string; url: string; body?: unknown }>;

function serve(input: string | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const method = init?.method ?? 'GET';
  calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const json = (data: unknown) => Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  if (url.endsWith('/thumb') || url.endsWith('/preview')) return Promise.resolve(new Response('', { status: 404 }));
  if (url === '/api/library/facets') return json({ platforms: { youtube: items.length }, types: { video: items.length }, uploaders: { Kanal: items.length }, tags: {} });
  if (url === '/api/library/duplicates') return json({ groups });
  if (url === '/api/library/duplicates/resolve') return json({ removedCount: 1, errors: [] });
  if (url === '/api/library/rescan') return json({ added: 0, updated: 0, missing: 0 });
  if (method === 'DELETE') {
    items = items.filter((it) => !url.includes(it.id));
    return json({ deleted: true });
  }
  if (url.startsWith('/api/library?')) return json({ items, total: items.length });
  return json({});
}

function Page({ developer = false, tab = 'items' }: { developer?: boolean; tab?: LibraryTab }) {
  const { toasts, push, dismiss } = useToasts();
  const { hidden, remove } = useUndoableRemoval(push, onError);
  return (
    <ModeProvider developer={developer}>
      <LibraryPage
        title="Kütüphane"
        developer={developer}
        tab={tab}
        onTab={vi.fn()}
        jobs={[]}
        statusLabel={(s) => s}
        actions={{} as never}
        onRetry={vi.fn()}
        onRemoveJobs={vi.fn()}
        revision={0}
        onChanged={vi.fn()}
        hidden={hidden}
        remove={remove}
        toast={push}
        onError={onError}
        onJobsChanged={vi.fn()}
        onGoQueue={vi.fn()}
      />
      <ToastStack toasts={toasts} dismiss={dismiss} />
    </ModeProvider>
  );
}

const onError = vi.fn();
/** Same path as its timer running out (jsdom has no animation events). */
const closeToast = () => fireEvent.click(screen.getAllByRole('button', { name: 'Bildirimi kapat' }).at(-1) as HTMLElement);
const sent = (method: string) => calls.filter((c) => c.method === method);

describe('library page', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveToken('tok_test');
    items = [item('a'), item('b')];
    groups = [];
    calls = [];
    onError.mockClear();
    vi.stubGlobal('fetch', vi.fn(serve));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows one plain shelf in simple mode', async () => {
    render(<Page />);
    expect(await screen.findByRole('button', { name: 'Video a, Kanal, 1:00' })).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    // One site and one kind: nothing to filter by.
    expect(within(screen.getByRole('group', { name: 'Süzgeçler' })).queryAllByRole('button')).toHaveLength(0);
    expect(calls.some((c) => c.url === '/api/library/duplicates')).toBe(false);
  });

  it('adds the other views with developer options', async () => {
    render(<Page developer />);
    expect((await screen.findAllByRole('tab')).map((t) => t.textContent)).toEqual(expect.arrayContaining(['Dosyalar', 'İndirme geçmişi', 'Yinelenenler', 'Depolama']));
    expect(await screen.findByRole('complementary', { name: 'Kanal ve etiketler' })).toBeInTheDocument();
  });

  const openSheet = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /^Video a/ }));
    return screen.findByRole('dialog', { name: 'Video a' });
  };

  it('deletes only after the toast is gone, and "Geri al" calls it off', async () => {
    render(<Page />);
    fireEvent.click(within(await openSheet()).getByRole('button', { name: 'Sil' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Video a/ })).not.toBeInTheDocument());
    expect(sent('DELETE')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Geri al' }));
    expect(await screen.findByRole('button', { name: /^Video a/ })).toBeInTheDocument();
    expect(sent('DELETE')).toHaveLength(0);

    fireEvent.click(within(await openSheet()).getByRole('button', { name: 'Sil' }));
    closeToast();
    await waitFor(() => expect(sent('DELETE').map((c) => c.url)).toEqual(['/api/library/a?deleteFile=true']));
  });

  it('finishes a waiting delete when the window closes', async () => {
    render(<Page />);
    fireEvent.click(within(await openSheet()).getByRole('button', { name: 'Sil' }));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(sent('DELETE')).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'DELETE')?.[1]).toMatchObject({ keepalive: true });
  });

  it('offers a new download when the file is gone', async () => {
    items = [item('a', { fileExists: false })];
    render(<Page />);
    const sheet = await openSheet();
    expect(within(sheet).queryByRole('button', { name: 'Oynat' })).not.toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Yeniden indir' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/library/a/redownload')).toBe(true));
  });

  it('walks through the files with arrow keys', async () => {
    render(<Page />);
    fireEvent.keyDown(within(await openSheet()).getByRole('button', { name: 'Oynat' }), { key: 'ArrowRight' });
    expect(await screen.findByRole('dialog', { name: 'Video b' })).toBeInTheDocument();
  });

  it('looks into the folder once before calling the library empty', async () => {
    items = [];
    render(<Page />);
    expect(await screen.findByText('Kütüphanen burada oluşacak')).toBeInTheDocument();
    expect(calls.filter((c) => c.url === '/api/library/rescan')).toHaveLength(1);
  });

  it('keeps the chosen copy and removes the rest', async () => {
    groups = [{ reason: 'same_content_hash', recommendedKeepId: 'a', items: [item('a'), item('b')] }];
    render(<Page developer tab="duplicates" />);
    fireEvent.click((await screen.findAllByRole('radio'))[1]);
    fireEvent.click(screen.getByRole('button', { name: /Fazlasını sil/ }));
    expect(await screen.findByText('Yinelenen dosya yok.')).toBeInTheDocument();
    closeToast();
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/resolve'))?.body).toEqual({ keep: 'b', remove: ['a'] }));
  });
});
