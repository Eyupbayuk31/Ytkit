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

export class TikTokAdapter implements SiteAdapter {
  readonly name = 'tiktok';
  readonly displayName = 'TikTok';
  readonly isFeedHeavy = true;

  readonly selectors: Record<string, SelectorSet> = {
    feedCard: {
      primary: '[data-e2e="recommend-list-item-container"], article[data-e2e="recommend-list-item-container"]',
      fallbacks: ['div[class*="DivItemContainerV2"]', 'div[class*="DivContentContainer"]'],
    },
    actionColumn: {
      primary: 'section[class*="ActionBarContainer"]',
      fallbacks: [
        'div[class*="DivActionItemContainer"]',
        'section[class*="SectionActionBarContainer"]',
        '[data-e2e="browse-like-icon"]',
      ],
    },
    profileHeader: {
      primary: '[data-e2e="user-page"] [data-e2e="user-title"]',
      fallbacks: ['div[class*="ShareLayoutHeader"]', 'h1[data-e2e="user-title"]'],
    },
  };

  matches(url: URL): boolean {
    const host = url.hostname.toLowerCase();
    return host === 'www.tiktok.com' || host === 'tiktok.com' || host === 'm.tiktok.com';
  }

  private resolveVideoUrl(container: HTMLElement, currentUrl: URL): string {
    const link = container.querySelector<HTMLAnchorElement>('a[href*="/video/"], a[href*="/photo/"]');
    if (link?.href) return link.href;
    return currentUrl.href;
  }

  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    const targets: MediaTarget[] = [];
    const path = currentUrl.pathname;

    // 1. Profile page -> "Tümünü indir"
    if (/^\/@[^/]+\/?$/.test(path)) {
      const header = queryWithFallbacks(root, this.selectors.profileHeader);
      if (header?.parentElement) {
        targets.push({
          id: `tt-profile:${path}`,
          element: header.parentElement,
          kind: 'profile',
          platform: 'tiktok',
          mediaUrl: currentUrl.href,
        });
      }
    }

    // 2. Feed items (For You / Following)
    const cards = queryAllWithFallbacks(root, this.selectors.feedCard);
    if (cards.length > 0) {
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i]!;
        const col = queryWithFallbacks(card, this.selectors.actionColumn);
        if (!col) continue;
        const actionBar = col.matches('[data-e2e="browse-like-icon"]')
          ? (col.closest('section, div') as HTMLElement | null) || col
          : col;
        const mediaUrl = this.resolveVideoUrl(card, currentUrl);
        const video = card.querySelector<HTMLVideoElement>('video');
        targets.push({
          id: `tt-feed:${mediaUrl}:${i}`,
          element: actionBar,
          kind: 'feed-item',
          platform: 'tiktok',
          mediaUrl,
          currentTime: video && Number.isFinite(video.currentTime) ? Math.floor(video.currentTime) : undefined,
        });
      }
      return targets;
    }

    // 3. Single video / photo page
    if (path.includes('/video/') || path.includes('/photo/')) {
      const col = queryWithFallbacks(root, this.selectors.actionColumn);
      if (col) {
        const actionBar = col.matches('[data-e2e="browse-like-icon"]')
          ? (col.closest('section, div') as HTMLElement | null) || col
          : col;
        const video = document.querySelector<HTMLVideoElement>('video');
        targets.push({
          id: `tt-video:${path}`,
          element: actionBar,
          kind: 'single',
          platform: 'tiktok',
          mediaUrl: currentUrl.href,
          currentTime: video && Number.isFinite(video.currentTime) ? Math.floor(video.currentTime) : undefined,
          hint: path.includes('/photo/') ? 'image' : undefined,
        });
      }
    }

    return targets;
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
    host.style.justifyContent = 'center';
    if (target.kind === 'profile') {
      host.style.marginLeft = '10px';
    } else {
      host.style.marginTop = '8px';
    }
    container.appendChild(host);
    return host;
  }

  theme(): ThemeMode {
    return detectDocumentTheme();
  }

  buttonStyle(target: MediaTarget, theme: ThemeMode): AdapterButtonStyle {
    if (target.kind === 'profile') {
      return { variant: 'profile-pill', theme, label: 'Tümünü indir', split: false };
    }
    return { variant: 'tiktok-column', theme, label: 'İndir', split: false };
  }
}
