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

export class InstagramAdapter implements SiteAdapter {
  readonly name = 'instagram';
  readonly displayName = 'Instagram';
  readonly isFeedHeavy = true;

  readonly selectors: Record<string, SelectorSet> = {
    article: {
      primary: 'article',
      fallbacks: ['main section > div > div', '[role="presentation"]'],
    },
    actionRow: {
      primary: 'section:has(svg[aria-label*="Like" i], svg[aria-label*="Beğen" i])',
      fallbacks: ['section span button', 'div[role="button"]'],
    },
    profileHeader: {
      primary: 'header section h2, header section h1',
      fallbacks: ['header h2', 'header h1'],
    },
  };

  matches(url: URL): boolean {
    const h = url.hostname.toLowerCase();
    return h === 'www.instagram.com' || h === 'instagram.com';
  }

  private resolvePostUrl(el: HTMLElement, currentUrl: URL): string {
    const link = el.querySelector<HTMLAnchorElement>('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]');
    return link?.href || currentUrl.href;
  }

  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    const targets: MediaTarget[] = [];
    const path = currentUrl.pathname;

    // Profile page
    if (/^\/[a-zA-Z0-9._]+\/?$/.test(path) && !['/explore/', '/reels/', '/direct/'].includes(path)) {
      const header = queryWithFallbacks(root, this.selectors.profileHeader);
      if (header?.parentElement) {
        targets.push({
          id: `ig-profile:${path}`,
          element: header.parentElement,
          kind: 'profile',
          platform: 'instagram',
          mediaUrl: currentUrl.href,
          hint: 'gallery',
        });
      }
    }

    // Stories
    if (path.startsWith('/stories/')) {
      const section = root.querySelector<HTMLElement>('section');
      if (section) {
        targets.push({
          id: `ig-story:${path}`,
          element: section,
          kind: 'story',
          platform: 'instagram',
          mediaUrl: currentUrl.href,
        });
        return targets;
      }
    }

    // Feed posts, single posts, reels
    const articles = queryAllWithFallbacks(root, this.selectors.article);
    for (let i = 0; i < articles.length; i++) {
      const art = articles[i]!;
      const sections = Array.from(art.querySelectorAll<HTMLElement>('section'));
      const actionBar =
        sections.find((s) => s.querySelector('svg[aria-label*="Like" i], svg[aria-label*="Beğen" i], button')) ||
        sections[0];
      if (!actionBar) continue;
      const mediaUrl = this.resolvePostUrl(art, currentUrl);
      const isCarousel = Boolean(art.querySelector('button[aria-label*="Next" i], button[aria-label*="İleri" i], ul li img'));
      const isReel = mediaUrl.includes('/reel/') || path.startsWith('/reels/');
      targets.push({
        id: `ig-post:${mediaUrl}:${i}`,
        element: actionBar,
        kind: isReel ? 'reel' : isCarousel ? 'carousel' : 'feed-item',
        platform: 'instagram',
        mediaUrl,
        hint: isCarousel ? 'carousel' : undefined,
      });
    }

    return targets;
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
    host.style.marginLeft = '6px';
    target.element.appendChild(host);
    return host;
  }

  theme(): ThemeMode {
    return detectDocumentTheme();
  }

  buttonStyle(target: MediaTarget, theme: ThemeMode): AdapterButtonStyle {
    if (target.kind === 'profile') {
      return { variant: 'profile-pill', theme, label: 'Tümünü indir' };
    }
    return {
      variant: 'inline-action',
      theme,
      label: target.kind === 'carousel' ? 'İndir (Tümü/Öğe)' : 'İndir',
    };
  }
}
