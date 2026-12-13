import { BilibiliAdapter } from './bilibili';
import { DailymotionAdapter } from './dailymotion';
import { FacebookAdapter } from './facebook';
import { InstagramAdapter } from './instagram';
import { KickAdapter } from './kick';
import { PinterestAdapter } from './pinterest';
import { RedditAdapter } from './reddit';
import { SoundCloudAdapter } from './soundcloud';
import { TikTokAdapter } from './tiktok';
import { TwitchAdapter } from './twitch';
import { SiteAdapter } from './types';
import { VimeoAdapter } from './vimeo';
import { XAdapter } from './x';
import { YouTubeAdapter } from './youtube';

export const REGISTERED_ADAPTERS: SiteAdapter[] = [
  new YouTubeAdapter(),
  new TikTokAdapter(),
  new InstagramAdapter(),
  new XAdapter(),
  new FacebookAdapter(),
  new RedditAdapter(),
  new TwitchAdapter(),
  new VimeoAdapter(),
  new SoundCloudAdapter(),
  new PinterestAdapter(),
  new DailymotionAdapter(),
  new KickAdapter(),
  new BilibiliAdapter(),
];

export function matchAdapter(url: URL, adapters: SiteAdapter[] = REGISTERED_ADAPTERS): SiteAdapter | null {
  for (const adapter of adapters) {
    if (adapter.matches(url)) return adapter;
  }
  return null;
}
