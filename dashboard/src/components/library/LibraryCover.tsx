import { useRef, useState } from 'react';
import { Film, Image as ImageIcon, Music2 } from 'lucide-react';
import { coverOf } from '../jobs/JobCover';
import { FadeImg } from '../composer/parts';
import { useMediaUrl, useNear } from './media';
import type { LibraryItem } from './model';

const ICONS = { audio: Music2, image: ImageIcon } as const;

/**
 * The picture on a library card: the site's cover, else one the service makes from the file, else a
 * quiet icon. `clip` plays a short silent piece on top. Give it a `key` of the item's id.
 */
export function LibraryCover({ item, clip = false, iconSize = 26 }: { item: LibraryItem; clip?: boolean; iconSize?: number }) {
  const box = useRef<HTMLSpanElement>(null);
  const near = useNear(box);
  const [broken, setBroken] = useState(false);
  // A picture is its own best cover; site addresses are for videos and songs.
  const site = item.mediaType === 'image' || broken ? null : coverOf({ thumbnailUrl: item.thumbnailUrl ?? null, url: item.url ?? '', platform: item.platform ?? '' });
  const made = useMediaUrl(item.id, 'thumb', near && !site);
  const moving = useMediaUrl(item.id, 'preview', clip && item.mediaType === 'video' && item.fileExists !== false);
  const src = site ?? made;
  const tall = Boolean(item.width && item.height && item.height > item.width * 1.05);
  const Icon = ICONS[item.mediaType as keyof typeof ICONS] ?? Film;
  return (
    <span ref={box} className="lib-cover" data-shape={item.mediaType === 'audio' ? 'square' : tall ? 'tall' : undefined} aria-hidden="true">
      <Icon size={iconSize} strokeWidth={1.4} />
      {src && tall ? <img className="lib-cover-back" src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : null}
      {src ? <FadeImg key={src} src={src} alt="" onError={() => (site ? setBroken(true) : undefined)} /> : null}
      {moving ? <video key={moving} className="lib-cover-clip" src={moving} autoPlay muted loop playsInline /> : null}
    </span>
  );
}
