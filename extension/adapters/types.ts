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
  // body first, then html: the first one with a real (non-transparent) background decides.
  // YouTube's body is transparent - read as black, light pages got white-on-white buttons.
  for (const el of [document.body, html]) {
    const lum = el ? backgroundLuminance(getComputedStyle(el).backgroundColor) : null;
    if (lum !== null) return lum < 0.45 ? 'dark' : 'light';
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Luminance 0..1 of a CSS colour, or null when it is (nearly) transparent. */
export function backgroundLuminance(color: string): number | null {
  const match = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?/);
  if (!match) return null;
  if (match[4] !== undefined) {
    const alpha = match[4].endsWith('%') ? Number(match[4].slice(0, -1)) / 100 : Number(match[4]);
    if (alpha < 0.5) return null;
  }
  const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}
