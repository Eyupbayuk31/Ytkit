import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveToken, type UserSettings } from '../api';
import { RulesPage } from '../pages/RulesPage';
import { SchedulePage } from '../pages/SchedulePage';
import { ImportExportPage } from '../pages/ImportExport';
import { SubscriptionsPage } from '../pages/SubscriptionsPage';

function makeSettings(): UserSettings {
  return {
    downloadDir: 'C:\\Users\\Test\\Downloads\\SaveKit',
    filenameTemplate: '{platform}/{uploader}/{title}.{ext}',
    onConflict: 'rename',
    stripEmoji: false,
    rules: [],
    maxConcurrent: 2,
    rateLimitBps: null,
    autoStart: true,
    clipboardWatch: false,
    clipboardAction: 'notify',
    hoverButtonEnabled: true,
    hoverButtonDisabledDomains: [],
    notifications: 'all',
    useArchive: true,
    playlistAsChildJobs: false,
    storageQuotaGb: 50,
    autoCleanupDays: null,
    profileRateLimitDelaySec: 0,
    resumeInterruptedOnStart: true,
    retry: {
      maxAttempts: 3,
      backoffBaseSec: 5,
      backoffMaxSec: 300,
      rateLimitThreshold: 3,
      rateLimitCooldownSec: 180,
      categories: { network: true, rate_limited: true },
    },
    quietHours: { enabled: false, start: '01:00', end: '07:00', mode: 'pause', limitBps: null },
    activeHours: { enabled: false, start: '00:00', end: '23:59' },
    bandwidthSchedule: [],
    perDomainConcurrency: { default: 2 },
    presets: {},
    sponsorblock: {},
  };
}

describe('F31 & F32 functional pages', () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveToken('tok_test');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('RulesPage previews filename template and saves settings', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          path: 'C:\\Downloads\\youtube\\Demo\\Video.mp4',
          relativePath: 'youtube/Demo/Video.mp4',
          warnings: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const onSave = vi.fn().mockResolvedValue(undefined);
    const onChange = vi.fn();

    render(
      <RulesPage
        settings={makeSettings()}
        onChangeSettings={onChange}
        onSaveSettings={onSave}
        saving={false}
        fieldErrors={{}}
        onNotice={vi.fn()}
        onError={vi.fn()}
      />,
    );

    const previewBtn = screen.getByRole('button', { name: /Şablonu önizle/i });
    fireEvent.click(previewBtn);

    await waitFor(() => {
      expect(screen.getByText(/youtube\/Demo\/Video\.mp4/i)).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/naming/preview',
      expect.objectContaining({ method: 'POST' }),
    );

    const saveBtn = screen.getByRole('button', { name: /Kaydet/i });
    fireEvent.click(saveBtn);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('SchedulePage updates retry policy and triggers save', () => {
    const onChange = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <SchedulePage
        settings={makeSettings()}
        jobs={[]}
        onChangeSettings={onChange}
        onSaveSettings={onSave}
        onRefreshJobs={vi.fn().mockResolvedValue(undefined)}
        saving={false}
        fieldErrors={{ 'retry.maxAttempts': 'Geçersiz değer' }}
        onNotice={vi.fn()}
        onError={vi.fn()}
      />,
    );

    expect(screen.getByText('Geçersiz değer')).toBeInTheDocument();
    const saveBtn = screen.getByRole('button', { name: /Kaydet/i });
    fireEvent.click(saveBtn);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('ImportExportPage loads recent clipboard items on mount', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          watching: true,
          action: 'notify',
          items: [
            {
              url: 'https://www.youtube.com/watch?v=abc123',
              platform: 'youtube',
              detectedAt: '2026-12-18T10:00:00Z',
              action: 'notify',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ImportExportPage
        settings={makeSettings()}
        onChangeSettings={vi.fn()}
        onSaveSettings={vi.fn().mockResolvedValue(undefined)}
        onRefreshJobs={vi.fn().mockResolvedValue(undefined)}
        onInspectUrl={vi.fn()}
        onNotice={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/youtube\.com\/watch\?v=abc123/i)).toBeInTheDocument();
    });
  });

  it('SubscriptionsPage loads subscriptions, storage status, and creates API token', async () => {
    const fetchMock = vi.fn().mockImplementation((input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/subscriptions') {
        return Promise.resolve(
          new Response(JSON.stringify({ subscriptions: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url === '/api/storage/status') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              downloadDir: 'C:\\Downloads',
              usedBytes: 1048576,
              fileCount: 3,
              storageQuotaGb: 50,
              quotaBytes: 53687091200,
              percentUsed: 0.01,
              quotaWarning: false,
              freeDiskBytes: 107374182400,
              autoCleanupDays: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url === '/api/tokens' && init?.method === 'POST') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              token: 'sk_tok_generated_once',
              record: {
                id: 'tok_1',
                name: 'AHK',
                scopes: ['download'],
                createdAt: '2026-12-18T10:00:00Z',
                lastUsedAt: null,
                revokedAt: null,
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ tokens: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <SubscriptionsPage
        settings={makeSettings()}
        onSettingsChanged={vi.fn()}
        onRefreshAll={vi.fn()}
        showNotice={vi.fn()}
        showError={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/3 dosya/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/Anahtar adı/i), { target: { value: 'AHK' } });
    fireEvent.click(screen.getByRole('button', { name: /API anahtarı oluştur/i }));

    await waitFor(() => {
      expect(screen.getByDisplayValue('sk_tok_generated_once')).toBeInTheDocument();
    });
  });
});
