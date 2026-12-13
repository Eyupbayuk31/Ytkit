import { SiteAdapter } from './types';
import { TikTokAdapter } from './tiktok';
import { YouTubeAdapter } from './youtube';

export const REGISTERED_ADAPTERS: SiteAdapter[] = [
  new YouTubeAdapter(),
  new TikTokAdapter(),
];

export function matchAdapter(url: URL, adapters: SiteAdapter[] = REGISTERED_ADAPTERS): SiteAdapter | null {
  for (const adapter of adapters) {
    if (adapter.matches(url)) return adapter;
  }
  return null;
}
