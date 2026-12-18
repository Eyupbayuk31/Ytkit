import { describe, expect, it, vi } from 'vitest';
import {
  SessionStreamStore,
  buildLegacySettingsMigrationPatch,
  classifyDownloadResponse,
  discoverServiceBaseUrl,
  needsReload,
  isHoverEnabledForHost,
  mapServiceSponsorBlock,
  parseReadableApiError,
  readSponsorBlockFromStorage,
} from '../lib/sync';

describe('F29 extension-service sync helpers', () => {
  it('maps service sponsorblock dictionary and respects off overrides', () => {
    const mapped = mapServiceSponsorBlock({ sponsor: 'off', selfpromo: 'auto', intro: 'button', unknown: 'bogus' });
    expect(mapped.sponsor).toBe('off');
    expect(mapped.selfpromo).toBe('auto');
    expect(mapped.intro).toBe('button');
    expect(mapped.outro).toBe('off');

    const fromUnified = readSponsorBlockFromStorage({
      savekitSettings: { sponsorblock: { sponsor: 'off' } },
      sponsorblockConfig: { sponsor: 'auto' },
    });
    expect(fromUnified.sponsor).toBe('off');
  });

  it('prefers unified savekitSettings over legacy hover keys and builds migration patch', () => {
    expect(
      isHoverEnabledForHost(
        {
          savekitSettings: { hoverButtonEnabled: true, hoverButtonDisabledDomains: ['example.com'] },
          hoverButtonEnabled: false,
        },
        'youtube.com',
      ),
    ).toBe(true);
    expect(
      isHoverEnabledForHost(
        { savekitSettings: { hoverButtonEnabled: true, hoverButtonDisabledDomains: ['example.com'] } },
        'example.com',
      ),
    ).toBe(false);

    const patch = buildLegacySettingsMigrationPatch({
      hoverButtonEnabled: false,
      hoverBlockedDomains: ['a.com'],
      sponsorblockConfig: { sponsor: 'off' },
    });
    expect(patch).toEqual({
      hoverButtonEnabled: false,
      hoverButtonDisabledDomains: ['a.com'],
      sponsorblock: { sponsor: 'off' },
    });
  });

  it('classifies duplicate_active, already_downloaded, and queued responses cleanly', () => {
    const dup = classifyDownloadResponse(409, {
      detail: 'Bu bağlantı zaten aktif kuyrukta.',
      reason: 'duplicate_active',
      job: { id: 'job_1' },
    });
    expect(dup.kind).toBe('duplicate_active');
    expect(dup.jobId).toBe('job_1');

    const arch = classifyDownloadResponse(200, {
      alreadyDownloaded: true,
      filePath: 'C:/Downloads/a.mp4',
      job: { id: 'job_2' },
    });
    expect(arch.kind).toBe('already_downloaded');
    expect(arch.filePath).toBe('C:/Downloads/a.mp4');

    const queued = classifyDownloadResponse(202, { job: { id: 'job_3' } });
    expect(queued.kind).toBe('queued');
    expect(queued.jobId).toBe('job_3');
  });

  it('parses FastAPI error JSON into readable messages instead of raw JSON', () => {
    expect(parseReadableApiError('{"detail":"Geçersiz bağlantı."}', 400)).toBe('Geçersiz bağlantı.');
    expect(parseReadableApiError('{"detail":[{"msg":"Alan zorunlu"}]}', 422)).toBe('Alan zorunlu');
    expect(parseReadableApiError('Plain failure', 500)).toBe('Plain failure');
  });

  it('discovers service across ports 48721..48725', async () => {
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes(':48723/api/health')) {
        return new Response(JSON.stringify({ service: 'savekit', status: 'ok' }), { status: 200 });
      }
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    const found = await discoverServiceBaseUrl('http://127.0.0.1:48721', mockFetch);
    expect(found).toBe('http://127.0.0.1:48723');
  });

  it('persists detected streams in session storage per tab and clears on navigation', async () => {
    const bag = new Map<string, unknown>();
    const fakeSession = {
      async get(keys: string | string[]) {
        const list = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of list) if (bag.has(k)) out[k] = bag.get(k);
        return out;
      },
      async set(items: Record<string, unknown>) {
        for (const [k, v] of Object.entries(items)) bag.set(k, v);
      },
      async remove(keys: string | string[]) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) bag.delete(k);
      },
    };

    const store = new SessionStreamStore(fakeSession, 25);
    await store.add(7, { url: 'https://cdn.example.com/a.m3u8', kind: 'hls', detectedAt: 1 });
    await store.add(7, { url: 'https://cdn.example.com/a.m3u8', kind: 'hls', detectedAt: 2 });
    const list = await store.list(7);
    expect(list).toHaveLength(1);
    expect(list[0]?.kind).toBe('hls');

    // Simulate MV3 worker restart with new store instance backed by same session storage
    const afterWake = new SessionStreamStore(fakeSession, 25);
    expect(await afterWake.list(7)).toHaveLength(1);

    await afterWake.clearTab(7);
    expect(await afterWake.list(7)).toHaveLength(0);
  });
});

it('ignores old, equivalent and malformed extension versions', () => {
  expect(needsReload('1.9', '1.10')).toBe(true);
  expect(needsReload('1.10', '1.9')).toBe(false);
  expect(needsReload('1.10', '1.10.0')).toBe(false);
  expect(needsReload('1.10', 'dev')).toBe(false);
});

it('rejects impersonators during paired discovery without disclosing credentials', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ service: 'savekit', proof: 'wrong' })));
  expect(await discoverServiceBaseUrl('http://127.0.0.1:48721', fetcher, 'secret')).toBeNull();
  expect(fetcher).toHaveBeenCalled();
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain('secret');
});
