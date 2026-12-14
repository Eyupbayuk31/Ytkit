import {
  AdapterButtonStyle,
  MediaTarget,
  SelectorSet,
  SiteAdapter,
  ThemeMode,
  detectDocumentTheme,
  queryAllWithFallbacks,
  queryWithFallbacks,
} from './types';

export class YouTubeAdapter implements SiteAdapter {
  readonly name = 'youtube';
  readonly displayName = 'YouTube';
  readonly isFeedHeavy = false;

  readonly selectors: Record<string, SelectorSet> = {
    watchActions: {
      primary: 'ytd-watch-metadata #actions #top-level-buttons-computed',
      fallbacks: [
        '#above-the-fold #top-level-buttons-computed',
        'ytd-menu-renderer.ytd-watch-metadata #top-level-buttons-computed',
        '#actions-inner #top-level-buttons-computed',
      ],
    },
    shortsRenderer: {
      primary: 'ytd-reel-video-renderer[is-active]',
      fallbacks: ['ytd-reel-video-renderer'],
    },
    shortsActions: {
      primary: '#actions.ytd-reel-player-overlay-renderer',
      fallbacks: ['ytd-reel-player-overlay-renderer #actions', '#actions'],
    },
    musicActions: {
      primary: 'ytmusic-player-bar .middle-controls-buttons',
      fallbacks: ['ytmusic-player-bar .right-controls-buttons'],
    },
  };

  matches(url: URL): boolean {
    const host = url.hostname.toLowerCase();
    return (
      host === 'www.youtube.com' ||
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com'
    );
  }

  private getCurrentPlaybackTime(scope: ParentNode = document): number | undefined {
    const video = scope.querySelector<HTMLVideoElement>('video');
    if (video && Number.isFinite(video.currentTime) && video.currentTime > 0) {
      return Math.floor(video.currentTime);
    }
    return undefined;
  }

  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    const host = currentUrl.hostname.toLowerCase();
    const path = currentUrl.pathname;

    // 1. YouTube Music
    if (host === 'music.youtube.com') {
      const bar = queryWithFallbacks(root, this.selectors.musicActions);
      if (!bar) return [];
      const videoId = currentUrl.searchParams.get('v') || 'music-active';
      return [
        {
          id: `ytmusic:${videoId}`,
          element: bar,
          kind: 'single',
          platform: 'youtube',
          mediaUrl: currentUrl.href,
          currentTime: this.getCurrentPlaybackTime(),
          hint: 'audio',
        },
      ];
    }

    // 2. YouTube Shorts
    if (path.startsWith('/shorts/')) {
      const reels = queryAllWithFallbacks(root, this.selectors.shortsRenderer);
      const targets: MediaTarget[] = [];
      for (const reel of reels) {
        const actions = queryWithFallbacks(reel, this.selectors.shortsActions);
        if (!actions) continue;
        const shortId = path.split('/')[2] || reel.getAttribute('id') || 'short';
        targets.push({
          id: `ytshort:${shortId}`,
          element: actions,
          kind: 'short',
          platform: 'youtube',
          mediaUrl: currentUrl.href,
          currentTime: this.getCurrentPlaybackTime(reel),
        });
      }
      return targets;
    }

    // 3. Standard Watch page
    if (path === '/watch') {
      const actions = queryWithFallbacks(root, this.selectors.watchActions);
      if (!actions) return [];
      const videoId = currentUrl.searchParams.get('v') || 'watch';
      return [
        {
          id: `ytwatch:${videoId}`,
          element: actions,
          kind: 'single',
          platform: 'youtube',
          mediaUrl: currentUrl.href,
          currentTime: this.getCurrentPlaybackTime(),
        },
      ];
    }

    return [];
  }

  getMediaUrl(target: MediaTarget): string {
    return target.mediaUrl;
  }

  mountButton(target: MediaTarget): HTMLElement | null {
    const container = target.element;
    if (!container || !container.isConnected) return null;

    const host = document.createElement('div');
    host.className = 'savekit-mount-host';
    host.dataset.savekitTarget = target.id;
    host.style.display = 'inline-flex';
    host.style.alignItems = 'center';
    host.style.marginLeft = target.kind === 'short' ? '0' : '8px';
    host.style.marginTop = target.kind === 'short' ? '12px' : '0';

    if (target.kind === 'single') {
      // Place right after Share button when found, otherwise append to action bar
      const shareBtn = Array.from(container.children).find((el) =>
        /share|paylaş/i.test(el.textContent || '') ||
        Boolean(el.querySelector('[aria-label*="Share" i], [aria-label*="Paylaş" i]')),
      );
      if (shareBtn && shareBtn.nextSibling) {
        container.insertBefore(host, shareBtn.nextSibling);
      } else {
        container.appendChild(host);
      }
      return host;
    }

    container.appendChild(host);
    return host;
  }

  theme(): ThemeMode {
    // YouTube marks its dark theme with <html dark>; without it the page is light, whatever the
    // OS setting says. YouTube Music is always dark.
    if (location.hostname === 'music.youtube.com') return 'dark';
    if (document.documentElement.hasAttribute('dark')) return 'dark';
    if (document.querySelector('ytd-app')) return 'light';
    return detectDocumentTheme();
  }

  buttonStyle(target: MediaTarget, theme: ThemeMode): AdapterButtonStyle {
    if (target.kind === 'short') {
      return { variant: 'tiktok-column', theme, label: 'İndir', split: false };
    }
    return { variant: 'youtube-pill', theme, label: 'İndir', split: true };
  }
}
