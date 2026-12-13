import {
  AdapterButtonStyle,
  MediaTarget,
  SelectorSet,
  SiteAdapter,
  ThemeMode,
  detectDocumentTheme,
  queryWithFallbacks,
} from './types';

export class TwitchAdapter implements SiteAdapter {
  readonly name = 'twitch';
  readonly displayName = 'Twitch';
  readonly isFeedHeavy = false;

  readonly selectors: Record<string, SelectorSet> = {
    actions: {
      primary: '[data-target="channel-header-right"]',
      fallbacks: ['div[class*="metadata-layout__support"]', 'div[data-a-target="video-info-action-bar"]', 'main section'],
    },
  };

  matches(url: URL): boolean {
    const h = url.hostname.toLowerCase();
    return h === 'www.twitch.tv' || h === 'twitch.tv' || h === 'clips.twitch.tv';
  }

  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    const path = currentUrl.pathname;
    const isVodOrClip =
      path.startsWith('/videos/') ||
      path.includes('/clip/') ||
      currentUrl.hostname === 'clips.twitch.tv';
    if (!isVodOrClip) return [];

    const bar = queryWithFallbacks(root, this.selectors.actions);
    if (!bar) return [];
    const video = document.querySelector<HTMLVideoElement>('video');
    return [
      {
        id: `twitch:${path}`,
        element: bar,
        kind: 'single',
        platform: 'twitch',
        mediaUrl: currentUrl.href,
        currentTime: video && Number.isFinite(video.currentTime) ? Math.floor(video.currentTime) : undefined,
      },
    ];
  }

  getMediaUrl(target: MediaTarget): string {
    return target.mediaUrl;
  }

  mountButton(target: MediaTarget): HTMLElement | null {
    if (!target.element?.isConnected) return null;
    const host = document.createElement('div');
    host.className = 'savekit-mount-host';
    host.dataset.savekitTarget = target.id;
    host.style.display = 'inline-flex';
    host.style.alignItems = 'center';
    host.style.marginLeft = '8px';
    target.element.appendChild(host);
    return host;
  }

  theme(): ThemeMode {
    return detectDocumentTheme();
  }

  buttonStyle(_target: MediaTarget, theme: ThemeMode): AdapterButtonStyle {
    return { variant: 'inline-action', theme, label: 'İndir' };
  }
}
