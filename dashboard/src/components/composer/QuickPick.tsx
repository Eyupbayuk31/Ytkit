import { Film, Image as ImageIcon, ListVideo, Music2, Radio, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import { formatBytes } from '../../api';
import type { Summary, Tab } from './model';

const LOOK: Partial<Record<Tab, { icon: LucideIcon; label: string }>> = {
  video: { icon: Film, label: 'Video indir' },
  audio: { icon: Music2, label: 'Ses indir' },
  image: { icon: ImageIcon, label: 'Görselleri indir' },
  list: { icon: ListVideo, label: 'Listeyi indir' },
  live: { icon: Radio, label: 'Yayını kaydet' },
};

/** Tabs that make sense as a single big button. */
export function quickTabs(tabs: Tab[], preferred: Tab): Tab[] {
  const usable = tabs.filter((t) => LOOK[t]);
  const ordered = usable.includes(preferred) ? [preferred, ...usable.filter((t) => t !== preferred)] : usable;
  return ordered.slice(0, 2);
}

/** The simple card: one click downloads with the user's own defaults; "Diğer…" opens the rest. */
export function QuickPick({
  options,
  busy,
  moreHint,
  onPick,
  onMore,
}: {
  options: Array<{ tab: Tab; summary: Summary }>;
  busy: Tab | null;
  /** What waits behind "Diğer…", so nobody has to open it to find out. */
  moreHint: string;
  onPick: (tab: Tab) => void;
  onMore: () => void;
}) {
  return (
    <div className="quick" data-count={options.length + 1}>
      {options.map(({ tab, summary }, i) => {
        const look = LOOK[tab]!;
        const Icon = look.icon;
        return (
          <button
            key={tab}
            type="button"
            className={`quick-btn${i === 0 ? ' quick-btn--main' : ''}`}
            disabled={busy != null}
            onClick={() => onPick(tab)}
          >
            <Icon size={20} strokeWidth={1.7} aria-hidden="true" />
            <span className="quick-label">{busy === tab ? 'Ekleniyor…' : look.label}</span>
            <span className="quick-sub">
              {summary.label}
              {summary.bytes ? ` · ~${formatBytes(summary.bytes)}` : ''}
            </span>
          </button>
        );
      })}
      <button type="button" className="quick-btn" onClick={onMore}>
        <SlidersHorizontal size={20} strokeWidth={1.7} aria-hidden="true" />
        <span className="quick-label">Diğer…</span>
        <span className="quick-sub">{moreHint}</span>
      </button>
    </div>
  );
}
