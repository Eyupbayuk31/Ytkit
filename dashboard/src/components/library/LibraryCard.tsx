import { memo, useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { Star } from 'lucide-react';
import { formatBytes } from '../../api';
import { PlayIcon, playLabel } from '../playLabel';
import { platformName, timeAgo } from '../QueueRail';
import { LibraryCover } from './LibraryCover';
import { lengthOf, markMatches, nameOf, resolutionOf, type LibraryItem } from './model';

/** Stable for the life of the page, so one changed card re-renders alone. */
export interface LibraryActions {
  open: (id: string) => void;
  play: (item: LibraryItem) => void;
  star: (item: LibraryItem) => void;
}

const HOVER_DELAY = 350;

export function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {markMatches(text, query).map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : part.text))}
    </>
  );
}

export const LibraryCard = memo(function LibraryCard({
  item,
  query,
  list,
  actions,
}: {
  item: LibraryItem;
  query: string;
  /** One line with columns instead of a cover tile. */
  list: boolean;
  actions: LibraryActions;
}) {
  const reduce = useReducedMotion();
  const [clip, setClip] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const gone = item.fileExists === false;
  const name = nameOf(item);
  const length = lengthOf(item);
  // Title first; read out from the picture's corner, the length would come before it.
  const spoken = [name, item.uploader, length, gone ? 'dosya yerinde değil' : null].filter(Boolean).join(', ');
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const leave = () => {
    window.clearTimeout(timer.current);
    setClip(false);
  };

  return (
    <article
      className={list ? 'lib-row' : 'lib-card'}
      data-gone={gone || undefined}
      onPointerEnter={(e) => {
        // Only after resting on it: moving across the page must not start a clip on every card.
        if (e.pointerType === 'mouse' && !reduce && !list && !gone) timer.current = window.setTimeout(() => setClip(true), HOVER_DELAY);
      }}
      onPointerLeave={leave}
    >
      <button type="button" className="lib-open" data-lib-id={item.id} aria-label={spoken} onClick={() => actions.open(item.id)}>
        <span className="lib-frame">
          <LibraryCover key={item.id} item={item} clip={clip} iconSize={list ? 16 : 26} />
          {length && !list ? <span className="lib-time">{length}</span> : null}
          {gone ? <span className="lib-gone">Dosya yerinde değil</span> : null}
        </span>
        <span className="lib-text">
          <span className="lib-name" title={name}>
            <Marked text={name} query={query} />
          </span>
          <span className="lib-meta">
            {item.uploader ? <Marked text={item.uploader} query={query} /> : platformName(item.platform === 'local' ? 'Bilgisayar' : item.platform)}
            {list ? null : <> · {timeAgo(item.addedAt)}</>}
          </span>
        </span>
        {list ? (
          <>
            <span className="lib-cell">{resolutionOf(item) ?? (item.ext ?? '').toUpperCase()}</span>
            <span className="lib-cell">{length}</span>
            <span className="lib-cell">{formatBytes(item.size)}</span>
            <span className="lib-cell">{timeAgo(item.addedAt)}</span>
          </>
        ) : null}
      </button>
      {gone ? null : (
        // Same action as in the sheet, so it is left out of the Tab order: one stop per card.
        <button type="button" className="lib-play" tabIndex={-1} aria-label={`${playLabel(item.mediaType)}: ${name}`} onClick={() => actions.play(item)}>
          <PlayIcon mediaType={item.mediaType} size={list ? 14 : 20} />
        </button>
      )}
      <button
        type="button"
        className="lib-star"
        tabIndex={-1}
        aria-pressed={item.favorite}
        aria-label={item.favorite ? `Favorilerden çıkar: ${name}` : `Favorilere ekle: ${name}`}
        onClick={() => actions.star(item)}
      >
        <Star size={15} strokeWidth={1.8} />
      </button>
    </article>
  );
});
