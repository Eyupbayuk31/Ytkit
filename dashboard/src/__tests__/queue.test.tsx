import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveToken, type JobRecord, type MediaFormat, type MediaInfo, type UserSettings } from '../api';
import { App } from '../App';
import { matchCommands, type Command } from '../components/CommandPalette';
import { ClipTimeline } from '../components/composer/ClipTimeline';
import { blockerFor, buildOptions, defaultChoices, ladder, normalizeInfo, rungForQuality, summaryFor, tabsFor, tierOf } from '../components/composer/model';
import { readDrop } from '../components/DropZone';
import { coverOf } from '../components/jobs/JobCover';
import { applyOrder, groupQueue, inShort, progressParts, stageText, waitingText } from '../components/jobs/jobStage';
import { extractLinks } from '../design/links';
import { score } from '../design/search';

/* ── Fixtures ────────────────────────────────────────────────────────────── */

function format(over: Partial<MediaFormat>): MediaFormat {
  const height = over.height ?? 1080;
  return {
    formatId: `f${height}`,
    label: `${height}p`,
    ext: 'mp4',
    width: Math.round((height * 16) / 9),
    height,
    fps: 30,
    hdr: false,
    vcodec: 'avc1.640028',
    acodec: null,
    codecGroup: 'compatible',
    filesizeApprox: height * 100_000,
    hasVideo: true,
    hasAudio: false,
    watermarked: false,
    ...over,
  };
}

const COVER = 'https://i.ytimg.com/vi/abc/maxres.jpg';

function info(over: Partial<MediaInfo> = {}): MediaInfo {
  return normalizeInfo(
    {
      platform: 'youtube',
      engine: 'yt-dlp',
      mediaType: 'video',
      title: 'Deneme videosu',
      uploader: 'Kanal',
      duration: 200,
      thumbnails: [{ url: COVER, width: 1280, height: 720 }],
      formats: [format({ height: 2160, vcodec: 'vp9', codecGroup: 'best' }), format({ height: 1080 }), format({ height: 720 })],
      ...over,
    },
    'https://www.youtube.com/watch?v=abc',
  );
}

function job(over: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job_1',
    url: 'https://www.youtube.com/watch?v=abc',
    platform: 'youtube',
    title: 'Deneme videosu',
    uploader: null,
    mediaType: null,
    engine: null,
    engineAttempts: [],
    status: 'downloading',
    stage: 'downloading',
    progress: 40,
    downloadedBytes: null,
    totalBytes: null,
    speedBps: null,
    etaSeconds: null,
    outputPath: null,
    outputFiles: [],
    fileExists: null,
    error: null,
    watermarkWarning: null,
    createdAt: '2026-01-01T10:00:00Z',
    updatedAt: '2026-01-01T10:00:00Z',
    completedAt: null,
    ...over,
  };
}

/* ── Rules ───────────────────────────────────────────────────────────────── */

describe('Quality ladder', () => {
  it('names vertical and cinema formats the way people know them', () => {
    expect(tierOf({ width: 1080, height: 1920 })).toBe(1080);
    expect(tierOf({ width: 1920, height: 804 })).toBe(1080);
    expect(tierOf({ width: 3840, height: 2160 })).toBe(2160);
    expect(tierOf({ width: null, height: 480 })).toBe(480);
  });

  it('lets the codec preference decide inside one resolution', () => {
    const formats = [
      format({ formatId: 'h264', height: 1080, filesizeApprox: 100 }),
      format({ formatId: 'av1', height: 1080, vcodec: 'av01.0', codecGroup: 'best', filesizeApprox: 300 }),
    ];
    expect(ladder(formats, 'compatible', false).map((r) => r.format.formatId)).toEqual(['h264']);
    expect(ladder(formats, 'best', false).map((r) => r.format.formatId)).toEqual(['av1']);
  });

  it('keeps one readable step per resolution in simple mode', () => {
    const formats = [
      format({ formatId: 'hdr', height: 1080, hdr: true }),
      format({ formatId: 'fast', height: 1080, fps: 60 }),
      format({ formatId: 'slow', height: 1080 }),
      format({ formatId: 'tiny', height: 144 }),
    ];
    expect(ladder(formats, 'compatible', false)).toHaveLength(4);
    expect(ladder(formats, 'compatible', true).map((r) => r.format.formatId)).toEqual(['fast']);
  });

  it('uses the closest lower step when the saved quality is missing', () => {
    const rungs = ladder([format({ height: 2160 }), format({ height: 720 })], 'compatible', true);
    expect(rungForQuality(rungs, '1080p')).toBe('720');
    expect(rungForQuality(rungs, 'best')).toBe('best');
    expect(rungForQuality(ladder([format({ height: 720 })], 'compatible', true), '1080p')).toBe('best');
  });
});

describe('Inspection card rules', () => {
  const data = info();
  const rungs = ladder(data.formats, 'compatible', true);
  const base = defaultChoices(data, null, true);

  it('sends the picked format', () => {
    const { options } = buildOptions('video', { ...base, rung: '1080' }, data, rungs);
    expect(options).toMatchObject({ mode: 'video', quality: '1080p', formatId: 'f1080' });
    expect(buildOptions('video', base, data, rungs).options.formatId).toBeNull();
  });

  it('asks for a part of the video before a clip can start', () => {
    expect(blockerFor('clip', base, data)).toMatch(/aralık seç/);
    expect(blockerFor('clip', { ...base, clipStart: '0:00', clipEnd: '3:20' }, data)).toMatch(/aralık seç/);
    expect(blockerFor('clip', { ...base, clipStart: '0:10', clipEnd: '0:05' }, data)).toMatch(/sonra olmalı/);
    expect(blockerFor('clip', { ...base, clipStart: '0:10', clipEnd: '9:00' }, data)).toMatch(/uzunluğunda/);
    expect(blockerFor('clip', { ...base, clipStart: '0:10', clipEnd: '1:00' }, data)).toBeNull();
  });

  it('estimates sizes for one file and stays quiet for several', () => {
    expect(summaryFor('video', { ...base, rung: '720' }, data, rungs)).toEqual({ label: '720p', bytes: 72_000_000 });
    expect(summaryFor('audio', base, data, rungs)).toEqual({ label: 'MP3 320', bytes: 8_000_000 });
    expect(summaryFor('clip', { ...base, rung: '720', clipStart: '0:00', clipEnd: '1:40' }, data, rungs).bytes).toBe(36_000_000);
  });

  it('offers only recording for a running broadcast', () => {
    const live = info({ liveStatus: 'is_live' });
    expect(tabsFor(live)[0]).toBe('live');
    expect(tabsFor(live)).not.toContain('video');
    expect(buildOptions('live', base, live, []).options).toMatchObject({ mode: 'live', waitForStart: false });
    expect(buildOptions('live', base, info({ liveStatus: 'is_upcoming' }), []).options).toMatchObject({ waitForStart: true });
  });
});

describe('Clip timeline', () => {
  it('moves by keyboard and never crosses the other handle', () => {
    const onChange = vi.fn();
    render(<ClipTimeline duration={200} start={50} end={60} chapters={[]} onChange={onChange} />);
    const start = screen.getByRole('slider', { name: 'Klip başlangıcı' });
    fireEvent.keyDown(start, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith(51, 60);
    fireEvent.keyDown(start, { key: 'ArrowRight', shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(59.5, 60);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Klip bitişi' }), { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith(50, 200);
  });
});

describe('Job card texts and progress', () => {
  it('draws parts only when picture and sound come separately', () => {
    expect(progressParts(job())).toHaveLength(1);
    const sound = progressParts(job({ stream: 'audio', progress: 50 }));
    expect(sound.map((p) => [p.key, p.fill, p.live])).toEqual([
      ['video', 1, false],
      ['audio', 0.5, true],
      ['finish', 0, false],
    ]);
    const merging = progressParts(job({ stream: 'audio', stage: 'processing', status: 'processing', progress: 99 }));
    expect(merging[2]).toMatchObject({ fill: 1, live: true });
    expect(progressParts(job({ stream: 'audio', options: { mode: 'audio' } }))).toHaveLength(1);
  });

  it('says what is happening in plain words', () => {
    expect(stageText(job({ stream: 'video' }))).toBe('Görüntü iniyor');
    expect(stageText(job({ status: 'processing', stage: 'processing', options: { mode: 'audio' } }))).toBe('Sese dönüştürülüyor');
    expect(stageText(job({ stage: 'starting' }))).toBe('Hazırlanıyor');
  });

  it('explains why a job waits', () => {
    const now = Date.parse('2026-01-01T10:00:00Z');
    const retry = job({ status: 'waiting_retry', retryAt: '2026-01-01T10:00:42Z', errorCategory: 'rate_limited' });
    expect(waitingText(retry, now)).toEqual({ tone: 'warn', text: '42 sn sonra yeniden denenecek · site çok istek algıladı' });
    const queued = job({ status: 'queued', stage: 'queued' });
    expect(waitingText(queued, now)).toBeNull();
    expect(waitingText(queued, now, [{ domain: 'youtube.com', remainingSec: 30 }])?.text).toContain('youtube.com kısa molada');
    expect(inShort(130)).toBe('3 dk');
  });

  it('orders the line like the service and applies a manual order', () => {
    const jobs = [
      job({ id: 'c', status: 'queued', queueOrder: 3 }),
      job({ id: 'a', status: 'queued', queueOrder: 9, priority: 5 }),
      job({ id: 'b', status: 'queued', queueOrder: 1 }),
      job({ id: 'x' }),
      job({ id: 'p', status: 'paused' }),
    ];
    const g = groupQueue(jobs);
    expect(g.queued.map((j) => j.id)).toEqual(['a', 'b', 'c']);
    expect(g.running.map((j) => j.id)).toEqual(['x']);
    expect(g.waiting.map((j) => j.id)).toEqual(['p']);
    expect(groupQueue(applyOrder(jobs, ['c', 'b', 'a'])).queued.map((j) => j.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('Job covers', () => {
  it('finds a cover for YouTube links that have none yet, and never trusts odd addresses', () => {
    const none = { platform: 'youtube', thumbnailUrl: null };
    const expected = 'https://i.ytimg.com/vi/aqz-KE-bpKQ/mqdefault.jpg';
    expect(coverOf({ ...none, url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=3' })).toBe(expected);
    expect(coverOf({ ...none, url: 'https://youtu.be/aqz-KE-bpKQ' })).toBe(expected);
    expect(coverOf({ ...none, url: 'https://www.youtube.com/@kanal' })).toBeNull();
    expect(coverOf({ url: 'https://vimeo.com/1', platform: 'vimeo', thumbnailUrl: 'javascript:alert(1)' })).toBeNull();
  });
});

describe('Links, search and drops', () => {
  it('finds distinct links in messy text', () => {
    expect(extractLinks('bak: https://a.com/1, (https://b.com/2) https://a.com/1.')).toEqual(['https://a.com/1', 'https://b.com/2']);
    expect(extractLinks('javascript:alert(1) ftp://x.com')).toEqual([]);
  });

  it('matches without caring about Turkish letters or case', () => {
    expect(score('kutup', 'Kütüphane')).toBeGreaterThan(0);
    expect(score('AYAR indir', 'Ayarlar › İndirme')).toBeGreaterThan(0);
    expect(score('zzz', 'Kütüphane')).toBe(0);
    expect(score('kuyruk', 'Kuyruk')).toBeGreaterThan(score('kuyruk', 'Sonraki kuyruk'));
  });

  it('hides long lists until something is typed', () => {
    const icon = (() => null) as unknown as Command['icon'];
    const list: Command[] = [
      { id: 'q', group: 'Sayfalar', label: 'Kuyruk', icon, run: () => {} },
      { id: 'd', group: 'İndirdiklerin', label: 'Kedi videosu', icon, searchOnly: true, run: () => {} },
    ];
    expect(matchCommands(list, '').map((c) => c.id)).toEqual(['q']);
    expect(matchCommands(list, 'kedi').map((c) => c.id)).toEqual(['d']);
  });

  it('tells links, list files and media apart', async () => {
    const drop = (files: File[], text = '') => readDrop({ files: files as unknown as FileList, getData: () => text });
    expect((await drop([new File(['x'], 'liste.CSV')])).kind).toBe('list');
    expect((await drop([new File(['x'], 'film.mp4')])).kind).toBe('media');
    expect((await drop([new File(['x'], 'a.exe')])).kind).toBe('nothing');
    expect((await drop([], 'https://a.com/1')).kind).toBe('text');
    expect((await drop([], 'yalnızca yazı')).kind).toBe('nothing');
  });
});

/* ── In the app ──────────────────────────────────────────────────────────── */

function makeSettings(developerMode: boolean): UserSettings {
  return {
    downloadDir: 'C:\\SaveKit',
    filenameTemplate: '{title}.{ext}',
    maxConcurrent: 2,
    rateLimitBps: null,
    autoStart: true,
    clipboardWatch: false,
    hoverButtonEnabled: true,
    hoverButtonDisabledDomains: [],
    useArchive: true,
    profileRateLimitDelaySec: 0,
    presets: { youtube: { mode: 'video', quality: '1080p' } },
    sponsorblock: {},
    language: 'tr',
    developerMode,
  } as UserSettings;
}

interface Call {
  path: string;
  body: Record<string, unknown> | null;
}

function mockService(options: { developer?: boolean; jobs?: JobRecord[]; download?: unknown } = {}) {
  const calls: Call[] = [];
  const answer = (path: string): unknown => {
    if (path.startsWith('/api/health')) return { version: '0.2.0', engines: {}, platforms: {} };
    if (path === '/api/info') return info();
    if (path === '/api/download') return options.download ?? { job: job({ id: 'job_new', status: 'queued', stage: 'queued' }) };
    if (path === '/api/jobs/reorder') return { ids: [] };
    if (path.startsWith('/api/jobs?')) return { jobs: options.jobs ?? [] };
    if (path.startsWith('/api/settings')) return { settings: makeSettings(options.developer ?? false), permissions: [], adapters: [] };
    if (path.startsWith('/api/archive')) return { count: 0 };
    if (path.startsWith('/api/onboarding/status')) return { completedAt: 1, pairedAt: 1, engines: {}, browsers: [] };
    if (path.startsWith('/api/pair/requests')) return { requests: [] };
    if (path.startsWith('/api/queue/cooldowns')) return { cooldowns: [] };
    return {};
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      calls.push({ path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify(answer(path)), { status: 200 });
    }),
  );
  return calls;
}

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class FakeSocket {
  onopen = null;
  onclose = null;
  onmessage = null;
  onerror = null;
  readyState = 0;
  close() {}
  send() {}
}

async function pasteLink(text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: { getData: () => text } });
  await act(async () => {
    window.dispatchEvent(event);
  });
}

describe('Queue screen', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveToken('tok_test');
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const ready = async () => {
    await screen.findByLabelText('İndirilecek bağlantı');
    await waitFor(() => expect(screen.getByText('Ara')).toBeInTheDocument());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  };

  it('downloads with one click in simple mode, using the saved quality', async () => {
    const calls = mockService();
    render(<App />);
    await ready();
    await pasteLink('https://www.youtube.com/watch?v=abc');
    const button = await screen.findByRole('button', { name: /Video indir/ });
    expect(button).toHaveTextContent('1080p');
    expect(screen.queryByRole('radiogroup', { name: 'Kalite' })).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/download')).toBe(true));
    expect(calls.find((c) => c.path === '/api/download')!.body).toMatchObject({
      thumbnailUrl: COVER,
      checkDuplicate: true,
      options: { mode: 'video', formatId: 'f1080' },
    });
  });

  it('opens the ladder behind "Diğer…" without codec or container', async () => {
    mockService();
    render(<App />);
    await ready();
    await pasteLink('https://www.youtube.com/watch?v=abc');
    fireEvent.click(await screen.findByRole('button', { name: /Diğer/ }));
    const steps = within(await screen.findByRole('radiogroup', { name: 'Kalite' })).getAllByRole('radio');
    expect(steps).toHaveLength(4);
    expect(steps.find((s) => s.getAttribute('aria-checked') === 'true')).toHaveAccessibleName(/1080p/);
    expect(screen.queryByText('Codec')).toBeNull();
    fireEvent.click(steps[3]);
    expect(screen.getByRole('button', { name: /İndir · 720p/ })).toBeEnabled();
  });

  it('shows the full card at once with developer options', async () => {
    mockService({ developer: true });
    render(<App />);
    await ready();
    await pasteLink('https://www.youtube.com/watch?v=abc');
    expect(await screen.findByText('Codec')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Diğer/ })).toBeNull();
  });

  it('offers a repeat download only on request', async () => {
    const calls = mockService({ download: { alreadyDownloaded: true, job: null } });
    render(<App />);
    await ready();
    await pasteLink('https://www.youtube.com/watch?v=abc');
    fireEvent.click(await screen.findByRole('button', { name: /Ses indir/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yine de indir' }));
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/download')).toHaveLength(2));
    expect(calls.filter((c) => c.path === '/api/download')[1].body).toMatchObject({ force: true, options: { mode: 'audio' } });
  });

  it('counts several pasted links before adding them', async () => {
    mockService();
    render(<App />);
    await ready();
    await pasteLink('https://youtube.com/1\nhttps://youtube.com/2\nhttps://tiktok.com/3');
    expect(await screen.findByText('3 bağlantı bulundu')).toBeInTheDocument();
    expect(screen.getByText(/youtube.com 2 · tiktok.com 1/)).toBeInTheDocument();
  });

  it('moves a waiting job with Alt and the arrows', async () => {
    const waiting = ['a', 'b', 'c'].map((id, i) => job({ id, title: `İş ${id}`, status: 'queued', stage: 'queued', queueOrder: i + 1 }));
    const calls = mockService({ jobs: waiting });
    render(<App />);
    const card = await screen.findByRole('article', { name: 'İş c' });
    expect(card).toHaveTextContent('3. sırada');
    fireEvent.keyDown(card, { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(calls.find((c) => c.path === '/api/jobs/reorder')?.body).toEqual({ ids: ['a', 'c', 'b'] }));
    expect(screen.getByRole('article', { name: 'İş c' })).toHaveTextContent('2. sırada');
  });

  it('cancels from the keyboard and offers to undo it', async () => {
    const calls = mockService({ jobs: [job()] });
    render(<App />);
    fireEvent.keyDown(await screen.findByRole('article', { name: 'Deneme videosu' }), { key: 'Delete' });
    fireEvent.click(await screen.findByRole('button', { name: 'Geri al' }));
    await waitFor(() => expect(calls.map((c) => c.path)).toEqual(expect.arrayContaining(['/api/jobs/job_1/cancel', '/api/jobs/job_1/retry'])));
  });

  it('goes places from the command palette and the G keys', async () => {
    mockService();
    render(<App />);
    await ready();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByRole('combobox', { name: 'Komut ara' });
    expect(screen.queryByText('Kurallar')).toBeNull();
    fireEvent.change(input, { target: { value: 'kutup' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const nav = screen.getByRole('navigation', { name: 'Ana menü' });
    await waitFor(() => expect(within(nav).getByRole('button', { name: /Kütüphane/ })).toHaveAttribute('aria-current', 'page'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.keyDown(document.body, { key: 'g' });
    fireEvent.keyDown(document.body, { key: 'q' });
    await waitFor(() => expect(within(nav).getByRole('button', { name: /Kuyruk/ })).toHaveAttribute('aria-current', 'page'));
  });

  it('lists shortcuts with "?" and hides developer ones', async () => {
    mockService();
    render(<App />);
    await ready();
    fireEvent.keyDown(document.body, { key: '?' });
    const sheet = await screen.findByRole('dialog', { name: 'Klavye kısayolları' });
    expect(within(sheet).getByText('Komut paleti')).toBeInTheDocument();
    expect(within(sheet).queryByText('Tüm işleri seç')).toBeNull();
  });
});
