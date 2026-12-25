import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import { EASE_OUT } from './motionKit';

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Modal layer over a plain dim: focus moves in, stays in, and returns where it was.
 * Escape or a click outside closes it. `side` makes it a sheet that slides in from the right.
 */
export function Overlay({
  open,
  onClose,
  label,
  className = '',
  side = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  className?: string;
  side?: boolean;
  children: ReactNode;
}) {
  return createPortal(
    <AnimatePresence>
      {open ? (
        <Layer key="overlay" onClose={onClose} label={label} className={className} side={side}>
          {children}
        </Layer>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

function Layer({
  onClose,
  label,
  className,
  side,
  children,
}: {
  onClose: () => void;
  label: string;
  className: string;
  side: boolean;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  // While it fades out it must not catch clicks meant for the page below.
  const present = useIsPresent();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>('[data-autofocus]') ?? box.current;
    first?.focus();
    return () => {
      // Only when nothing took the focus meanwhile (a command may have moved it to the link box).
      if (!document.activeElement || document.activeElement === document.body) before?.focus?.();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const stops = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    if (stops.length === 0) return;
    const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
    if (document.activeElement === edge || document.activeElement === box.current) {
      e.preventDefault();
      (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
    }
  };

  return (
    <motion.div
      className={side ? 'overlay overlay--side' : 'overlay'}
      data-leaving={!present || undefined}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.14 }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`${side ? 'sheet' : 'overlay-box'} ${className}`}
        initial={reduce ? { opacity: 0 } : side ? { x: '100%' } : { opacity: 0, y: -10, scale: 0.985 }}
        animate={side && !reduce ? { x: 0 } : { opacity: 1, y: 0, scale: 1 }}
        exit={reduce ? { opacity: 0 } : side ? { x: '100%' } : { opacity: 0, y: -6, scale: 0.99 }}
        transition={{ duration: side ? 0.32 : 0.18, ease: EASE_OUT }}
        onKeyDown={onKeyDown}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}
