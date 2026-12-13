import { AdapterButtonStyle, MediaTarget, SelectorSet, SiteAdapter, ThemeMode, detectDocumentTheme, queryWithFallbacks } from './types';

export class BilibiliAdapter implements SiteAdapter {
  readonly name = 'bilibili';
  readonly displayName = 'Bilibili';
  readonly selectors: Record<string, SelectorSet> = {
    toolbar: {
      primary: '.video-toolbar-left-main',
      fallbacks: ['#arc_toolbar_report .video-toolbar-left', '.video-toolbar-container'],
    },
  };
  matches(url: URL): boolean {
    return url.hostname.toLowerCase().endsWith('bilibili.com');
  }
  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[] {
    if (!currentUrl.pathname.startsWith('/video/')) return [];
    const bar = queryWithFallbacks(root, this.selectors.toolbar);
    if (!bar) return [];
    return [{ id: `bili:${currentUrl.pathname}`, element: bar, kind: 'single', platform: 'bilibili', mediaUrl: currentUrl.href }];
  }
  getMediaUrl(target: MediaTarget): string { return target.mediaUrl; }
  mountButton(target: MediaTarget): HTMLElement | null {
    if (!target.element?.isConnected) return null;
    const host = document.createElement('div');
    host.className = 'savekit-mount-host';
    host.dataset.savekitTarget = target.id;
    host.style.cssText = 'display:inline-flex;align-items:center;margin-left:10px;';
    target.element.appendChild(host);
    return host;
  }
  theme(): ThemeMode { return detectDocumentTheme(); }
  buttonStyle(_t: MediaTarget, theme: ThemeMode): AdapterButtonStyle {
    return { variant: 'inline-action', theme, label: 'İndir' };
  }
}
