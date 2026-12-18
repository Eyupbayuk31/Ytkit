import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveToken, type UserSettings } from '../api';
import { App } from '../App';
import { ModeProvider } from '../design/mode';
import { SettingsPage, deriveDefaultQuality, qualityPatch } from '../pages/SettingsPage';

function makeSettings(developerMode: boolean): UserSettings {
  return {
    downloadDir: 'C:\\Users\\Test\\Downloads\\SaveKit',
    filenameTemplate: '{platform}/{uploader}/{title}.{ext}',
    onConflict: 'rename',
    stripEmoji: false,
    rules: [],
    maxConcurrent: 3,
    rateLimitBps: null,
    autoStart: true,
    clipboardWatch: false,
    clipboardAction: 'notify',
    hoverButtonEnabled: true,
    hoverButtonDisabledDomains: [],
    notifications: 'completed',
    useArchive: true,
    playlistAsChildJobs: false,
    storageQuotaGb: null,
    autoCleanupDays: null,
    profileRateLimitDelaySec: 1.5,
    resumeInterruptedOnStart: true,
    retry: { maxAttempts: 3, backoffBaseSec: 5, backoffMaxSec: 300, rateLimitThreshold: 3, rateLimitCooldownSec: 180, categories: {} },
    quietHours: { enabled: false, start: '01:00', end: '07:00', mode: 'pause', limitBps: null },
    activeHours: { enabled: false, start: '00:00', end: '23:59' },
    bandwidthSchedule: [],
    perDomainConcurrency: { default: 2 },
    presets: {
      youtube: { mode: 'video', quality: 'best' },
      soundcloud: { mode: 'audio', audioFormat: 'mp3', audioBitrate: 320 },
      instagram: { mode: 'best' },
    },
    sponsorblock: { sponsor: 'auto' },
    language: 'tr',
    developerMode,
  } as UserSettings;
}

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function mockService(settings: UserSettings) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/health')) return json({ ok: true, version: '0.2.0', engines: {}, platforms: {} });
    if (url.startsWith('/api/jobs')) return json({ jobs: [] });
    if (url.startsWith('/api/settings/defaults')) return json({ settings, advancedChanged: [] });
    if (url.startsWith('/api/settings')) return json({ settings, permissions: [], adapters: [] });
    if (url.startsWith('/api/updates/status')) return json({ lastStatus: 'ok' });
    if (url.startsWith('/api/archive')) return json({ count: 0 });
    if (url.startsWith('/api/onboarding/status')) return json({ completedAt: 1, pairedAt: 1, engines: {}, browsers: [] });
    if (url.startsWith('/api/pair/requests')) return json({ requests: [] });
    if (url.startsWith('/api/queue/cooldowns')) return json({ cooldowns: [] });
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class FakeSocket {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;
  close() {}
  send() {}
  addEventListener() {}
  removeEventListener() {}
}

describe('Simple interface and developer options', () => {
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

  it('shows four menu items in simple mode', async () => {
    mockService(makeSettings(false));
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Ana menü' });
    await waitFor(() => expect(within(nav).getAllByRole('button')).toHaveLength(4));
    expect(within(nav).queryByText('Kurallar')).toBeNull();
    expect(within(nav).getByText('Kütüphane')).toBeInTheDocument();
  });

  it('shows grouped advanced pages with developer options on', async () => {
    mockService(makeSettings(true));
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Ana menü' });
    await waitFor(() => expect(within(nav).getAllByRole('button')).toHaveLength(9));
    expect(within(nav).getAllByRole('group')).toHaveLength(4);
    expect(within(nav).getByText('Sağlık')).toBeInTheDocument();
  });

  it('defaults to the dark theme', () => {
    mockService(makeSettings(false));
    render(<App />);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('settings show eight rows in simple mode and more with developer options', async () => {
    mockService(makeSettings(false));
    const props = {
      savedSettings: null,
      onDraftChange: vi.fn(),
      saveNow: vi.fn().mockResolvedValue(null),
      onSettingsReplaced: vi.fn(),
      fieldErrors: {},
      themePref: 'dark' as const,
      onThemePref: vi.fn(),
      setupStatus: null,
      onOpenWizard: vi.fn(),
      token: 'tok_test',
      version: '0.2.0',
      archiveCount: 0,
      onArchiveCleared: vi.fn(),
      showNotice: vi.fn(),
      showError: vi.fn(),
      toast: vi.fn(),
      onRefreshAll: vi.fn().mockResolvedValue(undefined),
    };
    const { container, unmount } = render(
      <ModeProvider developer={false}>
        <SettingsPage {...props} settings={makeSettings(false)} developer={false} />
      </ModeProvider>,
    );
    const basic = container.querySelector('section[aria-label="Temel"]')!;
    expect(basic.querySelectorAll('.settings-row')).toHaveLength(8);
    expect(container.querySelector('section[aria-label="İndirme"]')).toBeNull();
    unmount();

    const dev = render(
      <ModeProvider developer>
        <SettingsPage {...props} settings={makeSettings(true)} developer />
      </ModeProvider>,
    );
    expect(dev.container.querySelector('section[aria-label="İndirme"]')).not.toBeNull();
    expect(dev.container.querySelectorAll('.settings-row').length).toBeGreaterThan(20);
  });
});

describe('Default quality', () => {
  it('derives one value from per-platform presets, ignoring audio-native platforms', () => {
    expect(deriveDefaultQuality(makeSettings(false).presets)).toBe('best');
    expect(deriveDefaultQuality({ youtube: { mode: 'video', quality: '1080p' }, soundcloud: { mode: 'audio' } })).toBe('1080p');
    expect(deriveDefaultQuality({ youtube: { mode: 'audio' }, x: { mode: 'audio' } })).toBe('audio');
    expect(deriveDefaultQuality({ youtube: { mode: 'video', quality: '1080p' }, x: { mode: 'best', quality: '720p' } })).toBe('custom');
  });

  it('applies a choice to every non-audio platform and restores video mode from defaults', () => {
    const presets = { youtube: { mode: 'audio' }, soundcloud: { mode: 'audio' }, instagram: { mode: 'best' } };
    const defaults = { youtube: { mode: 'video' }, instagram: { mode: 'best' } };
    expect(qualityPatch('720p', presets, defaults)).toEqual({
      youtube: { mode: 'video', quality: '720p' },
      instagram: { mode: 'best', quality: '720p' },
    });
    expect(qualityPatch('audio', presets, defaults).youtube).toEqual({ mode: 'audio', audioFormat: 'mp3', audioBitrate: 320 });
    expect(qualityPatch('audio', presets, defaults).soundcloud).toBeUndefined();
  });
});
