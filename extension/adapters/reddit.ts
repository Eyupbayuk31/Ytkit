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

export class RedditAdapter implements SiteAdapter {
  readonly name = 'reddit';
  readonly displayName = 'Reddit';
  readonly isFeedHeavy = true;

  readonly selectors: Record<string, SelectorSet> = {
    post: {
      primary: 'shreddit-post',
      fallbacks: ['[data-testid="post-container"]', 'article'],
    },
    actionRow: {
      primary: '[slot="credit-bar"]',
      fallbacks: ['div[class*="action"]', 'footer'],
    },
  };

  matches(url: URL): boolean {
    const h = url.hostname.toLowerCase();
    return h === 'www.reddit.com' || h === 'reddit.com' || h === 'old.reddit.com';
  }

  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    const posts = queryAllWithFallbacks(root, this.selectors.post);
    const targets: MediaTarget[] = [];
    for (let i = 0; i < posts.length; i++) {
      const post = posts[i]!;
      const permalink = post.getAttribute('permalink');
      const postUrl = permalink ? new URL(permalink, currentUrl.origin).href : currentUrl.href;
      const contentHref = post.getAttribute('content-href') || '';
      const hasMedia =
        Boolean(post.querySelector('shreddit-player, video, gallery-carousel, img[src*="redd.it"]')) ||
        contentHref.includes('v.redd.it') ||
        contentHref.includes('i.redd.it') ||
        contentHref.includes('/gallery/');
      if (!hasMedia) continue;

      const bar = queryWithFallbacks(post, this.selectors.actionRow) || post;
      targets.push({
        id: `reddit:${postUrl}:${i}`,
        element: bar,
        kind: 'feed-item',
        platform: 'reddit',
        mediaUrl: postUrl,
        hint: contentHref.includes('/gallery/') || contentHref.includes('i.redd.it') ? 'gallery' : undefined,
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
