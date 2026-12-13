import { AdapterButtonStyle, MediaTarget, SelectorSet, SiteAdapter, ThemeMode, detectDocumentTheme, queryWithFallbacks } from './types';

export class KickAdapter implements SiteAdapter {
  readonly name = 'kick';
  readonly displayName = 'Kick';
  readonly selectors: Record<string, SelectorSet> = {
    actions: {
      primary: '[data-testid="video-actions"]',
      fallbacks: ['main .flex.items-center.gap-2', 'main section'],
    },
  };
  matches(url: URL): boolean {
    return url.hostname.toLowerCase().endsWith('kick.com');
  }
  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    if (!currentUrl.pathname.includes('/videos/') && !currentUrl.searchParams.has('clip')) return [];
    const bar = queryWithFallbacks(root, this.selectors.actions);
    if (!bar) return [];
    return [{ id: `kick:${currentUrl.href}`, element: bar, kind: 'single', platform: 'kick', mediaUrl: currentUrl.href }];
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
