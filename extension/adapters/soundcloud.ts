import { AdapterButtonStyle, MediaTarget, SelectorSet, SiteAdapter, ThemeMode, detectDocumentTheme, queryAllWithFallbacks } from './types';

export class SoundCloudAdapter implements SiteAdapter {
  readonly name = 'soundcloud';
  readonly displayName = 'SoundCloud';
  readonly isFeedHeavy = true;
  readonly selectors: Record<string, SelectorSet> = {
    actionBar: {
      primary: '.soundActions .sc-button-group',
      fallbacks: ['.listenEngagement__actions .sc-button-group', '.sc-button-group'],
    },
  };
  matches(url: URL): boolean {
    return url.hostname.toLowerCase().endsWith('soundcloud.com');
  }
  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    const bars = queryAllWithFallbacks(root, this.selectors.actionBar);
    return bars.slice(0, 20).map((bar, i) => {
      const container = bar.closest('.sound, .listenEngagement, article');
      const link = container?.querySelector<HTMLAnchorElement>('a.soundTitle__title');
      const mediaUrl = link?.href || currentUrl.href;
      return {
        id: `sc:${mediaUrl}:${i}`,
        element: bar,
        kind: bars.length > 1 ? 'feed-item' : 'single',
        platform: 'soundcloud',
        mediaUrl,
        hint: 'audio',
      };
    });
  }
  getMediaUrl(target: MediaTarget): string { return target.mediaUrl; }
  mountButton(target: MediaTarget): HTMLElement | null {
    if (!target.element?.isConnected) return null;
    const host = document.createElement('div');
    host.className = 'savekit-mount-host';
    host.dataset.savekitTarget = target.id;
    host.style.cssText = 'display:inline-flex;align-items:center;margin-left:6px;';
    target.element.appendChild(host);
    return host;
  }
  theme(): ThemeMode { return detectDocumentTheme(); }
  buttonStyle(_t: MediaTarget, theme: ThemeMode): AdapterButtonStyle {
    return { variant: 'inline-action', theme, label: 'İndir' };
  }
}
