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

export class FacebookAdapter implements SiteAdapter {
  readonly name = 'facebook';
  readonly displayName = 'Facebook';
  readonly isFeedHeavy = true;

  readonly selectors: Record<string, SelectorSet> = {
    post: {
      primary: '[role="article"]',
      fallbacks: ['div[data-pagelet*="FeedUnit"]', 'div[role="main"]'],
    },
    actionBar: {
      primary: '[aria-label*="Share" i], [aria-label*="Paylaş" i]',
      fallbacks: ['[role="button"][tabindex="0"]'],
    },
  };

  matches(url: URL): boolean {
    const h = url.hostname.toLowerCase();
    return h === 'www.facebook.com' || h === 'facebook.com' || h === 'm.facebook.com' || h === 'fb.watch';
  }

  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    const posts = queryAllWithFallbacks(root, this.selectors.post);
    const targets: MediaTarget[] = [];
    for (let i = 0; i < posts.length; i++) {
      const post = posts[i]!;
      if (!post.querySelector('video, img[src*="fbcdn"]')) continue;
      const anchorBtn = queryWithFallbacks(post, this.selectors.actionBar);
      const bar = anchorBtn?.parentElement;
      if (!bar) continue;
      const link = post.querySelector<HTMLAnchorElement>('a[href*="/videos/"], a[href*="/reel/"], a[href*="/posts/"]');
      const mediaUrl = link?.href || currentUrl.href;
      targets.push({
        id: `fb:${mediaUrl}:${i}`,
        element: bar,
        kind: 'feed-item',
        platform: 'facebook',
        mediaUrl,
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

  buttonStyle(_target: MediaTarget, theme: ThemeMode): AdapterButtonStyle {
    return { variant: 'inline-action', theme, label: 'İndir' };
  }
}
