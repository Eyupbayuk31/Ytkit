import { describe, expect, it, vi, beforeEach } from 'vitest';
import { YouTubeAdapter } from '../adapters/youtube';
import { TikTokAdapter } from '../adapters/tiktok';
import { InstagramAdapter } from '../adapters/instagram';
import { XAdapter } from '../adapters/x';
import { RedditAdapter } from '../adapters/reddit';
import { TwitchAdapter } from '../adapters/twitch';
import { FacebookAdapter } from '../adapters/facebook';
import { REGISTERED_ADAPTERS, matchAdapter } from '../adapters/registry';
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

  it('registers all 13 platform adapters and matches their domains', () => {
    expect(REGISTERED_ADAPTERS).toHaveLength(13);
    const urls: [string, string][] = [
      ['https://www.youtube.com/watch?v=1', 'youtube'],
      ['https://www.tiktok.com/@u/video/1', 'tiktok'],
      ['https://www.instagram.com/reel/abc/', 'instagram'],
      ['https://x.com/user/status/1', 'x'],
      ['https://www.facebook.com/watch/?v=1', 'facebook'],
      ['https://www.reddit.com/r/videos/comments/abc/', 'reddit'],
      ['https://www.twitch.tv/videos/123', 'twitch'],
      ['https://vimeo.com/1084537', 'vimeo'],
      ['https://soundcloud.com/a/b', 'soundcloud'],
      ['https://www.pinterest.com/pin/123/', 'pinterest'],
      ['https://www.dailymotion.com/video/x1', 'dailymotion'],
      ['https://kick.com/ch/videos/1', 'kick'],
      ['https://www.bilibili.com/video/BV1xx/', 'bilibili'],
    ];
    for (const [href, expected] of urls) {
      expect(matchAdapter(new URL(href))?.name).toBe(expected);
    }
    expect(matchAdapter(new URL('https://unknown-blog.example.org/post'))).toBeNull();
  });

  it('finds media targets on Instagram carousel, X tweet, Reddit post, Twitch VOD, and Facebook', () => {
    const ig = new InstagramAdapter();
    document.body.innerHTML = `<article><a href="https://www.instagram.com/p/XYZ/">Post</a><button aria-label="Next"></button><section><svg aria-label="Like"></svg></section></article>`;
    const igTargets = ig.findTargets(document, new URL('https://www.instagram.com/p/XYZ/'));
    expect(igTargets).toHaveLength(1);
    expect(igTargets[0]!.kind).toBe('carousel');

    const x = new XAdapter();
    document.body.innerHTML = `<article data-testid="tweet"><a href="https://x.com/nasa/status/99"><time></time></a><div data-testid="tweetPhoto"></div><div role="group"><button data-testid="like"></button></div></article>`;
    const xTargets = x.findTargets(document, new URL('https://x.com/home'));
    expect(xTargets).toHaveLength(1);
    expect(xTargets[0]!.hint).toBe('image');

    const reddit = new RedditAdapter();
    document.body.innerHTML = `<shreddit-post permalink="/r/pics/comments/1/" content-href="https://i.redd.it/abc.jpg"><div slot="credit-bar"></div></shreddit-post>`;
    expect(reddit.findTargets(document, new URL('https://www.reddit.com/r/pics/'))).toHaveLength(1);

    const twitch = new TwitchAdapter();
    document.body.innerHTML = `<div data-target="channel-header-right"></div>`;
    expect(twitch.findTargets(document, new URL('https://www.twitch.tv/videos/12345'))).toHaveLength(1);

    const fb = new FacebookAdapter();
    document.body.innerHTML = `<div role="article"><video></video><div><div aria-label="Share"></div></div></div>`;
    expect(fb.findTargets(document, new URL('https://www.facebook.com/'))).toHaveLength(1);
  });
});

describe('theme detection', () => {
  it('ignores transparent backgrounds instead of reading them as black', async () => {
    const { backgroundLuminance } = await import('../adapters/types');
    expect(backgroundLuminance('rgba(0, 0, 0, 0)')).toBeNull();
    expect(backgroundLuminance('transparent')).toBeNull();
    expect(backgroundLuminance('rgb(255, 255, 255)')).toBeCloseTo(1);
    expect(backgroundLuminance('rgb(15, 15, 15)')).toBeLessThan(0.1);
    expect(backgroundLuminance('rgb(255 255 255 / 0.2)')).toBeNull();
  });

  it('treats YouTube without <html dark> as light even when the OS prefers dark', () => {
    const app = document.createElement('ytd-app');
    document.body.appendChild(app);
    const mm = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('dark') }) as MediaQueryList) as typeof window.matchMedia;
    try {
      document.documentElement.removeAttribute('dark');
      expect(new YouTubeAdapter().theme()).toBe('light');
      document.documentElement.setAttribute('dark', '');
      expect(new YouTubeAdapter().theme()).toBe('dark');
    } finally {
      document.documentElement.removeAttribute('dark');
      app.remove();
      window.matchMedia = mm;
    }
  });
});
