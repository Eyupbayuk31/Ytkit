import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  clearSponsorCache,
  fetchSponsorSegments,
  sha256Hex,
  SPONSORBLOCK_ATTRIBUTION,
} from '../lib/sponsorblock';

describe('F8 SponsorBlock hash-prefix client', () => {
  beforeEach(() => {
    clearSponsorCache();
  });

  it('computes SHA-256 hash prefix and fetches only 4-char prefix with caching', async () => {
    const hash = await sha256Hex('dQw4w9WgXcQ');
    expect(hash).toHaveLength(64);
    const prefix = hash.slice(0, 4);

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        {
          videoID: 'dQw4w9WgXcQ',
          segments: [
            { UUID: 'u1', category: 'sponsor', segment: [10.5, 45.2] },
            { UUID: 'u2', category: 'outro', segment: [195, 212] },
          ],
        },
        {
          videoID: 'otherVideoId',
          segments: [{ UUID: 'u3', category: 'sponsor', segment: [1, 5] }],
        },
      ],
    });

    const segs1 = await fetchSponsorSegments('dQw4w9WgXcQ', mockFetch as unknown as typeof fetch);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toContain(`/api/skipSegments/${prefix}?`);
    expect(segs1).toHaveLength(2);
    expect(segs1[0]!.category).toBe('sponsor');

    // Second call uses cache (no extra network request)
    const segs2 = await fetchSponsorSegments('dQw4w9WgXcQ', mockFetch as unknown as typeof fetch);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(segs2).toHaveLength(2);
  });

  it('includes CC BY-NC-SA 4.0 attribution text', () => {
    expect(SPONSORBLOCK_ATTRIBUTION).toContain('CC BY-NC-SA 4.0');
    expect(SPONSORBLOCK_ATTRIBUTION).toContain('SponsorBlock');
  });
});
