import { AdapterButtonStyle, MediaTarget, SelectorSet, SiteAdapter, ThemeMode, detectDocumentTheme, queryWithFallbacks } from './types';

export class VimeoAdapter implements SiteAdapter {
  readonly name = 'vimeo';
  readonly displayName = 'Vimeo';
  readonly selectors: Record<string, SelectorSet> = {
    actions: {
      primary: '[data-testid="action-bar"]',
      fallbacks: ['.clip_info-actions', 'main section header'],
    },
  };
  matches(url: URL): boolean {
    return url.hostname.toLowerCase().endsWith('vimeo.com');
  }
  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    if (!/\/\d+/.test(currentUrl.pathname)) return [];
    const bar = queryWithFallbacks(root, this.selectors.actions);
    if (!bar) return [];
    return [{ id: `vimeo:${currentUrl.pathname}`, element: bar, kind: 'single', platform: 'vimeo', mediaUrl: currentUrl.href }];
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
