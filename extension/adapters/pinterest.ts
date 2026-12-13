import { AdapterButtonStyle, MediaTarget, SelectorSet, SiteAdapter, ThemeMode, detectDocumentTheme, queryWithFallbacks } from './types';

export class PinterestAdapter implements SiteAdapter {
  readonly name = 'pinterest';
  readonly displayName = 'Pinterest';
  readonly isFeedHeavy = true;
  readonly selectors: Record<string, SelectorSet> = {
    pinActions: {
      primary: '[data-test-id="closeup-action-items"]',
      fallbacks: ['[data-test-id="pin-action-bar"]', '[data-test-id="closeup-body-header"]'],
    },
  };
  matches(url: URL): boolean {
    return url.hostname.toLowerCase().includes('pinterest.');
  }
  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    if (!currentUrl.pathname.includes('/pin/')) return [];
    const bar = queryWithFallbacks(root, this.selectors.pinActions);
    if (!bar) return [];
    return [{ id: `pin:${currentUrl.pathname}`, element: bar, kind: 'single', platform: 'pinterest', mediaUrl: currentUrl.href, hint: 'image' }];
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
