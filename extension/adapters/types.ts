export type ThemeMode = 'light' | 'dark';

export interface SelectorSet {
  primary: string;
  fallbacks: string[];
}

export type ButtonVariant = 'youtube-pill' | 'tiktok-column' | 'inline-action' | 'profile-pill';

export interface AdapterButtonStyle {
  variant: ButtonVariant;
  theme: ThemeMode;
  label?: string;
  split?: boolean;
}

export interface MediaTarget {
  id: string;
  element: HTMLElement;
  kind: 'single' | 'feed-item' | 'carousel' | 'story' | 'profile' | 'short' | 'reel';
  platform: string;
  mediaUrl: string;
  currentTime?: number;
  carouselIndex?: number;
  carouselCount?: number;
  hint?: string;
}

export interface SiteAdapter {
  readonly name: string;
  readonly displayName: string;
  readonly selectors: Record<string, SelectorSet>;
  readonly isFeedHeavy?: boolean;

  matches(url: URL): boolean;
  findTargets(root: ParentNode, currentUrl: URL): MediaTarget[];
  getMediaUrl(target: MediaTarget): string;
  mountButton(target: MediaTarget): HTMLElement | null;
  theme(): ThemeMode;
  buttonStyle(target: MediaTarget, theme: ThemeMode): AdapterButtonStyle;
}

export function queryWithFallbacks<T extends Element = HTMLElement>(
  root: ParentNode,
  set?: SelectorSet,
): T | null {
  if (!set) return null;
  const first = root.querySelector<T>(set.primary);
  if (first) return first;
  for (const fb of set.fallbacks) {
    const found = root.querySelector<T>(fb);
    if (found) return found;
  }
  return null;
}

export function queryAllWithFallbacks<T extends Element = HTMLElement>(
  root: ParentNode,
  set?: SelectorSet,
): T[] {
  if (!set) return [];
  const first = Array.from(root.querySelectorAll<T>(set.primary));
  if (first.length > 0) return first;
  for (const fb of set.fallbacks) {
    const found = Array.from(root.querySelectorAll<T>(fb));
    if (found.length > 0) return found;
  }
  return [];
}

export function detectDocumentTheme(): ThemeMode {
  const html = document.documentElement;
  if (html.hasAttribute('dark') || html.classList.contains('dark') || html.dataset.theme === 'dark') {
    return 'dark';
  }
  const colorScheme = getComputedStyle(html).colorScheme;
  if (colorScheme.includes('dark') && !colorScheme.includes('light')) {
    return 'dark';
  }
  const bg = getComputedStyle(document.body || html).backgroundColor;
  const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (match) {
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance < 0.45 ? 'dark' : 'light';
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
