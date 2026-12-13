import { AdapterButtonStyle, MediaTarget, SelectorSet, SiteAdapter, ThemeMode, detectDocumentTheme, queryWithFallbacks } from './types';

export class DailymotionAdapter implements SiteAdapter {
  readonly name = 'dailymotion';
  readonly displayName = 'Dailymotion';
  readonly selectors: Record<string, SelectorSet> = {
    actions: {
      primary: '[class*="VideoInfoActions"]',
      fallbacks: ['[data-testid="video-actions"]', 'main section'],
    },
  };
  matches(url: URL): boolean {
    const h = url.hostname.toLowerCase();
    return h.endsWith('dailymotion.com') || h === 'dai.ly';
  }
  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    if (!currentUrl.pathname.startsWith('/video/')) return [];
    const bar = queryWithFallbacks(root, this.selectors.actions);
    if (!bar) return [];
    return [{ id: `dm:${currentUrl.pathname}`, element: bar, kind: 'single', platform: 'dailymotion', mediaUrl: currentUrl.href }];
  }
  getMediaUrl(target: MediaTarget): string { return target.mediaUrl; }
  mountButton(target: MediaTarget): HTMLElement | null {
    if (!target.element?.isConnected) return null;
    const host = document.createElement('div');
    host.className = 'savekit-mount-host';
    host.dataset.savekitTarget = target.id;
    host.style.cssText = 'display:inline-flex;align-items:center;margin-left:8px;';
    target.element.appendChild(host);
    return host;
  }
  theme(): ThemeMode { return detectDocumentTheme(); }
  buttonStyle(_t: MediaTarget, theme: ThemeMode): AdapterButtonStyle {
    return { variant: 'inline-action', theme, label: 'İndir' };
  }
}
