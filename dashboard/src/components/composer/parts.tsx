import { useState, type ReactNode } from 'react';
import { formatDuration, type MediaInfo } from '../../api';
import { Chip } from '../ui';

export function OptionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="option-row">
      <div className="option-label">{label}</div>
      <div className="option-controls">{children}</div>
    </div>
  );
}

/** A switch with its words next to it (the switch itself only carries an aria-label). */
export function SwitchLabel({ children, text }: { children: ReactNode; text: string }) {
  return (
    <span className="switch-label">
      {children}
      <span aria-hidden="true">{text}</span>
    </span>
  );
}

export function SubtitleChips({ info, selected, onChange }: { info: MediaInfo; selected: string[]; onChange: (next: string[]) => void }) {
  return (
    <div className="chip-scroll">
      {info.subtitles.map((s) => (
        <Chip
          key={`${s.lang}-${s.auto}`}
          selected={selected.includes(s.lang)}
          onClick={() => onChange(selected.includes(s.lang) ? selected.filter((l) => l !== s.lang) : [...selected, s.lang])}
        >
          {s.name}
          {s.auto ? <span className="chip-tag">oto</span> : null}
        </Chip>
      ))}
    </div>
  );
}

export function ItemPicker({ info, selected, onChange }: { info: MediaInfo; selected: number[]; onChange: (next: number[]) => void }) {
  const all = selected.length === info.items.length;
  return (
    <div className="item-picker">
      <div className="item-picker-head">
        <span className="option-label">
          Öğeler · {selected.length}/{info.items.length}
        </span>
        <button type="button" className="link-btn" onClick={() => onChange(all ? [] : info.items.map((i) => i.index))}>
          {all ? 'Hiçbiri' : 'Tümü'}
        </button>
      </div>
      <div className="item-grid">
        {info.items.map((item) => (
          <button
            key={item.index}
            type="button"
            className="item-tile"
            aria-pressed={selected.includes(item.index)}
            title={item.title}
            onClick={() =>
              onChange(selected.includes(item.index) ? selected.filter((i) => i !== item.index) : [...selected, item.index])
            }
          >
            {item.thumbnail ? <FadeImg src={item.thumbnail} alt="" /> : <span className="item-fallback">{item.index}</span>}
            <span className="item-index">{item.index}</span>
            {item.duration ? <span className="item-duration">{formatDuration(item.duration)}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Remote thumbnail that fades in once decoded; no referrer is sent to the CDN. */
export function FadeImg({ src, alt, onError }: { src: string; alt: string; onError?: () => void }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="fade-img"
      data-loaded={loaded || undefined}
      onLoad={() => setLoaded(true)}
      onError={onError}
    />
  );
}
