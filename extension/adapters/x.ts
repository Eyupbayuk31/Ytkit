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

export class XAdapter implements SiteAdapter {
  readonly name = 'x';
  readonly displayName = 'X / Twitter';
  readonly isFeedHeavy = true;

  readonly selectors: Record<string, SelectorSet> = {
    tweet: {
      primary: 'article[data-testid="tweet"]',
      fallbacks: ['article[role="article"]'],
    },
    actionRow: {
      primary: '[role="group"]:has([data-testid="like"], [data-testid="unlike"], [data-testid="reply"])',
      fallbacks: ['div[role="group"]'],
    },
  };

  matches(url: URL): boolean {
    const h = url.hostname.toLowerCase();
    return h === 'x.com' || h === 'www.x.com' || h === 'twitter.com' || h === 'www.twitter.com';
  }

  private hasMedia(tweet: HTMLElement): boolean {
    return Boolean(
      tweet.querySelector(
        '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"], video, img[src*="pbs.twimg.com/media"]',
      ),
    );
  }

  private resolveTweetUrl(tweet: HTMLElement, currentUrl: URL): string {
    const timeLink = tweet.querySelector<HTMLAnchorElement>('a[href*="/status/"] time')?.closest('a');
    if (timeLink?.href) return timeLink.href;
    const anyLink = tweet.querySelector<HTMLAnchorElement>('a[href*="/status/"]');
    if (anyLink?.href) return anyLink.href;
    return currentUrl.href;
  }

  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    const tweets = queryAllWithFallbacks(root, this.selectors.tweet);
    const targets: MediaTarget[] = [];
    for (let i = 0; i < tweets.length; i++) {
      const tweet = tweets[i]!;
      if (!this.hasMedia(tweet)) continue;
      const group = queryWithFallbacks(tweet, this.selectors.actionRow);
      if (!group) continue;
      const mediaUrl = this.resolveTweetUrl(tweet, currentUrl);
      const hasPhotoOnly =
        Boolean(tweet.querySelector('[data-testid="tweetPhoto"]')) &&
        !tweet.querySelector('video, [data-testid="videoPlayer"]');
      targets.push({
        id: `x-tweet:${mediaUrl}:${i}`,
        element: group,
        kind: 'feed-item',
        platform: 'x',
        mediaUrl,
        hint: hasPhotoOnly ? 'image' : undefined,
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
