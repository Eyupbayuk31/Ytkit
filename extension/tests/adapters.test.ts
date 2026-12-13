import { describe, expect, it, vi, beforeEach } from 'vitest';
import { YouTubeAdapter } from '../adapters/youtube';
import { TikTokAdapter } from '../adapters/tiktok';
import { AdapterRuntime, RuntimeBridge } from '../lib/adapterRuntime';

function createMockBridge(): RuntimeBridge {
  return {
    fetchInfo: vi.fn(),
    requestCookieConsent: vi.fn(),
    startDownload: vi.fn().mockResolvedValue({ jobId: 'job_1' }),
    reportBrokenAdapter: vi.fn().mockResolvedValue(undefined),
  };
}

describe('F6 Adapters & Runtime', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('dark');
  });

  it('mounts YouTube split button right after Share and does not duplicate on DOM mutations', () => {
    window.history.replaceState({}, '', '/watch?v=jNQXAC9IVRw');
    const url = new URL('https://www.youtube.com/watch?v=jNQXAC9IVRw');
    document.documentElement.setAttribute('dark', '');

    document.body.innerHTML = `
      <ytd-watch-metadata>
        <div id="actions">
          <div id="top-level-buttons-computed">
            <button>Beğen</button>
            <button aria-label="Paylaş">Paylaş</button>
            <button>Daha fazla</button>
          </div>
        </div>
      </ytd-watch-metadata>
    `;

    const yt = new YouTubeAdapter();
    expect(yt.matches(url)).toBe(true);
    expect(yt.theme()).toBe('dark');

    const targets = yt.findTargets(document, url);
    expect(targets).toHaveLength(1);
    const host = yt.mountButton(targets[0]!);
    expect(host).not.toBeNull();

    const bar = document.querySelector('#top-level-buttons-computed')!;
    const children = Array.from(bar.children);
    expect(children[1]?.textContent).toBe('Paylaş');
    expect(children[2]).toBe(host);
  });

  it('mounts TikTok action button on For You feed items and profile page', () => {
    const tt = new TikTokAdapter();
    const feedUrl = new URL('https://www.tiktok.com/foryou');
    document.body.innerHTML = `
      <article data-e2e="recommend-list-item-container">
        <a href="https://www.tiktok.com/@user/video/111">Video 1</a>
        <section class="ActionBarContainer-xyz"></section>
      </article>
      <article data-e2e="recommend-list-item-container">
        <a href="https://www.tiktok.com/@user/video/222">Video 2</a>
        <section class="ActionBarContainer-xyz"></section>
      </article>
    `;

    const feedTargets = tt.findTargets(document, feedUrl);
    expect(feedTargets).toHaveLength(2);
    expect(feedTargets[0]!.mediaUrl).toBe('https://www.tiktok.com/@user/video/111');
    expect(tt.buttonStyle(feedTargets[0]!, 'dark').variant).toBe('tiktok-column');

    const profileUrl = new URL('https://www.tiktok.com/@creator');
    document.body.innerHTML = `<div data-e2e="user-page"><div><h1 data-e2e="user-title">@creator</h1></div></div>`;
    const profTargets = tt.findTargets(document, profileUrl);
    expect(profTargets).toHaveLength(1);
    expect(tt.buttonStyle(profTargets[0]!, 'light').label).toBe('Tümünü indir');
  });

  it('prevents duplicate buttons across repeated scans and reports broken selectors after timeout', async () => {
    vi.useFakeTimers();
    const bridge = createMockBridge();
    const yt = new YouTubeAdapter();
    // Override matches so jsdom localhost URL matches our test adapter cleanly
    vi.spyOn(yt, 'matches').mockReturnValue(true);

    document.body.innerHTML = `
      <ytd-watch-metadata><div id="actions"><div id="top-level-buttons-computed">
        <button>Paylaş</button>
      </div></div></ytd-watch-metadata>
    `;
    window.history.replaceState({}, '', '/watch?v=abc');

    const runtime = new AdapterRuntime([yt], bridge);
    runtime.start();
    expect(runtime.mountedCount).toBe(1);

    // Re-scanning multiple times must NOT duplicate
    runtime.scanNow();
    runtime.scanNow();
    expect(document.querySelectorAll('.savekit-mount-host')).toHaveLength(1);

    // Broken DOM scenario -> silent fallback + reportBrokenAdapter
    document.body.innerHTML = `<div id="changed-dom"></div>`;
    window.history.pushState({}, '', '/watch?v=broken');
    vi.advanceTimersByTime(5100);
    expect(runtime.isFallbackActive).toBe(true);
    expect(bridge.reportBrokenAdapter).toHaveBeenCalledWith(
      'youtube',
      expect.stringContaining('/watch?v=broken'),
      expect.any(String),
    );
    runtime.stop();
    vi.useRealTimers();
  });
});
