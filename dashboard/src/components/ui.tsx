import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';

const SNAP = { type: 'spring', stiffness: 560, damping: 44 } as const; // over-damped: no bounce

/** Accessible toggle switch (role="switch"); knob slides with transform only. */
export function Switch({
  checked,
  onChange,
  label,
  id,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  id?: string;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      data-on={checked || undefined}
      onClick={() => onChange(!checked)}
    >
      <motion.span
        className="switch-knob"
        initial={false}
        animate={{ x: checked ? 16 : 0 }}
        transition={reduceMotion ? { duration: 0 } : SNAP}
      />
    </button>
  );
}

/** Segmented control whose active pill glides between options (shared layoutId). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  name,
  size = 'md',
}: {
  value: T;
  onChange: (next: T) => void;
  options: Array<{ value: T; label: ReactNode; hint?: ReactNode }>;
  /** Unique per control instance, used for the shared layout animation. */
  name: string;
  size?: 'sm' | 'md';
}) {
  const reduceMotion = useReducedMotion();
  return (
    <div className={`segmented segmented-${size}`} role="tablist">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            className="segmented-btn"
            onClick={() => onChange(opt.value)}
          >
            {active ? (
              <motion.span
                layoutId={`seg-${name}`}
                className="segmented-pill"
                transition={reduceMotion ? { duration: 0 } : SNAP}
              />
            ) : null}
            <span className="segmented-label">
              {opt.label}
              {opt.hint != null ? <span className="segmented-hint">{opt.hint}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Selectable chip used for formats, languages, items. */
export function Chip({
  selected,
  onClick,
  children,
  disabled,
  title,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button type="button" className="chip" aria-pressed={selected} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}
