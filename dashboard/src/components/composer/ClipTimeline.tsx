import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { formatDuration } from '../../api';
import { toTimecode } from './model';

interface Chapter {
  title: string;
  startTime: number;
  endTime: number;
}

type Grip = 'start' | 'end' | 'range';

/** Shortest clip the handles allow, so they never cross. */
const MIN_CLIP = 0.5;

/**
 * Pick a part of the video on a line: two handles, a movable selection, chapter marks.
 * Handles are real sliders (arrows ±1 s, Shift ±10 s, Home/End), so it works without a mouse.
 */
export function ClipTimeline({
  duration,
  start,
  end,
  chapters,
  onChange,
}: {
  duration: number;
  start: number;
  end: number;
  chapters: Chapter[];
  onChange: (start: number, end: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ grip: Grip; at: number; start: number; end: number } | null>(null);
  const step = duration < 120 ? 0.1 : 1;

  const snap = (v: number) => Math.min(duration, Math.max(0, Math.round(v / step) * step));
  const setStart = (v: number) => onChange(Math.min(snap(v), Math.max(0, end - MIN_CLIP)), end);
  const setEnd = (v: number) => onChange(start, Math.max(snap(v), Math.min(duration, start + MIN_CLIP)));

  const timeAt = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    return r && r.width > 0 ? ((clientX - r.left) / r.width) * duration : 0;
  };

  const begin = (grip: Grip) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.currentTarget.focus?.();
    drag.current = { grip, at: timeAt(e.clientX), start, end };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const now = timeAt(e.clientX);
    if (d.grip === 'start') setStart(now);
    else if (d.grip === 'end') setEnd(now);
    else {
      const length = d.end - d.start;
      const next = Math.min(duration - length, Math.max(0, snap(d.start + now - d.at)));
      onChange(next, next + length);
    }
  };
  const finish = () => {
    drag.current = null;
  };

  const keys = (value: number, set: (v: number) => void) => (e: KeyboardEvent) => {
    const by = e.shiftKey ? 10 : 1;
    const next =
      e.key === 'ArrowRight' || e.key === 'ArrowUp'
        ? value + by
        : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
          ? value - by
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? duration
              : null;
    if (next == null) return;
    e.preventDefault();
    set(next);
  };

  /** A click on the empty track brings the nearer handle there. */
  const onTrack = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const at = timeAt(e.clientX);
    if (Math.abs(at - start) <= Math.abs(at - end)) setStart(at);
    else setEnd(at);
  };

  const pct = (v: number) => `${(v / duration) * 100}%`;
  const handle = (grip: 'start' | 'end', value: number, set: (v: number) => void, label: string) => (
    <span
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={value}
      aria-valuetext={toTimecode(value)}
      className="clip-handle"
      data-grip={grip}
      style={{ left: pct(value) }}
      onPointerDown={begin(grip)}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={keys(value, set)}
    />
  );

  return (
    <div className="clip">
      <div ref={track} className="clip-track" onPointerDown={onTrack}>
        {chapters.slice(1).map((c) => (
          <span key={c.startTime} className="clip-mark" style={{ left: pct(c.startTime) }} aria-hidden="true" />
        ))}
        <span
          className="clip-range"
          aria-hidden="true"
          style={{ left: pct(start), width: pct(end - start) }}
          onPointerDown={begin('range')}
          onPointerMove={move}
          onPointerUp={finish}
          onPointerCancel={finish}
        />
        {handle('start', start, setStart, 'Klip başlangıcı')}
        {handle('end', end, setEnd, 'Klip bitişi')}
      </div>
      <div className="clip-scale" aria-hidden="true">
        <span>0:00</span>
        <span className="clip-length">{formatDuration(end - start)} seçili</span>
        <span>{formatDuration(duration)}</span>
      </div>
      {chapters.length > 0 ? (
        <div className="chip-scroll" role="group" aria-label="Bölümden seç">
          {chapters.map((c) => {
            const on = Math.abs(start - c.startTime) < 1 && Math.abs(end - Math.min(c.endTime, duration)) < 1;
            return (
              <button
                key={c.startTime}
                type="button"
                className="chip chip--chapter"
                aria-pressed={on}
                onClick={() => onChange(Math.max(0, c.startTime), Math.min(duration, c.endTime))}
              >
                <span className="chip-size">{formatDuration(c.startTime)}</span>
                <span className="chip-text">{c.title}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
