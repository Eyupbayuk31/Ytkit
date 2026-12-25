import { useRef, type CSSProperties, type KeyboardEvent } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { formatBytes } from '../../api';
import type { Rung } from './model';

/**
 * Resolutions as a row of steps, best first. Each step shows its estimated size twice: as a number
 * and as a bar relative to the largest one, so "how much smaller is 720p" is visible at a glance.
 * Works as one radio group: arrows move the choice, Tab leaves the group.
 */
export function QualityLadder({
  rungs,
  value,
  onChange,
  showCodec,
}: {
  rungs: Rung[];
  value: string;
  onChange: (key: string) => void;
  /** Codec names are developer detail; simple mode leaves them out. */
  showCodec: boolean;
}) {
  const reduce = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const steps = [{ key: 'best', rung: null as Rung | null }, ...rungs.map((r) => ({ key: r.key, rung: r as Rung | null }))];
  const largest = Math.max(1, ...rungs.map((r) => r.bytes ?? 0));
  const active = Math.max(0, steps.findIndex((s) => s.key === value));

  const onKeyDown = (e: KeyboardEvent) => {
    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? steps.length - 1 : move ? (active + move + steps.length) % steps.length : null;
    if (next == null) return;
    e.preventDefault();
    onChange(steps[next].key);
    box.current?.querySelectorAll<HTMLButtonElement>('.rung')[next]?.focus();
  };

  return (
    <div ref={box} className="ladder" data-steps={steps.length <= 8 ? steps.length : undefined} style={{ '--steps': steps.length } as CSSProperties} role="radiogroup" aria-label="Kalite" onKeyDown={onKeyDown}>
      {steps.map(({ key, rung }, i) => {
        const on = i === active;
        const bytes = rung ? rung.bytes : null;
        const name = rung ? rung.label : 'En iyi';
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={[name, rung?.fast ? '60 kare' : null, rung?.hdr ? 'HDR' : null, bytes ? `yaklaşık ${formatBytes(bytes)}` : null]
              .filter(Boolean)
              .join(', ')}
            tabIndex={on ? 0 : -1}
            className="rung"
            onClick={() => onChange(key)}
          >
            {on ? (
              <motion.span
                layoutId="rung-active"
                className="rung-active"
                transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 46 }}
              />
            ) : null}
            <span className="rung-top">
              <span className="rung-name">{name}</span>
              {rung?.fast ? <span className="rung-tag">60</span> : null}
              {rung?.hdr ? <span className="rung-tag">HDR</span> : null}
            </span>
            <span className="rung-sub">
              {rung ? (bytes ? `~${formatBytes(bytes)}` : 'boyut belirsiz') : rungs[0]?.tier ? `en fazla ${rungs[0].label}` : 'otomatik'}
              {showCodec && rung?.codec ? <span className="rung-codec">{rung.codec}</span> : null}
            </span>
            <span className="rung-meter" aria-hidden="true">
              <span style={{ transform: `scaleX(${rung ? Math.max(0.03, (bytes ?? 0) / largest) : 1})` }} />
            </span>
          </button>
        );
      })}
    </div>
  );
}
