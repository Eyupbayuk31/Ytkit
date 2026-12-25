import { useEffect } from 'react';
import { motion, useReducedMotion, useSpring, useTransform, type Variants } from 'motion/react';

export const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];

/** Max number of rows that get an individual stagger delay; later rows enter with the last one. */
const STAGGER_CAP = 10;
const STAGGER_STEP = 0.035;

/**
 * Row variants for staggered list entry. Pass the row index as `custom`.
 * Only transform + opacity, no bounce.
 */
export function rowVariants(reduceMotion: boolean | null): Variants {
  if (reduceMotion) {
    return {
      hidden: { opacity: 0 },
      show: { opacity: 1, transition: { duration: 0.12 } },
      exit: { opacity: 0, transition: { duration: 0.1 } },
    };
  }
  return {
    hidden: { opacity: 0, y: 10 },
    show: (i: number = 0) => ({
      opacity: 1,
      y: 0,
      transition: { duration: 0.32, ease: EASE_OUT, delay: Math.min(i, STAGGER_CAP) * STAGGER_STEP },
    }),
    exit: { opacity: 0, scale: 0.985, transition: { duration: 0.16, ease: EASE_OUT } },
  };
}

/** Page enter/exit used inside <AnimatePresence mode="wait">. */
export function pageProps(reduceMotion: boolean | null) {
  if (reduceMotion) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1, transition: { duration: 0.14 } },
      exit: { opacity: 0, transition: { duration: 0.1 } },
    };
  }
  return {
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.34, ease: EASE_OUT } },
    exit: { opacity: 0, y: -6, transition: { duration: 0.14, ease: EASE_OUT } },
  };
}

/** Number that eases to its new value instead of jumping. Over-damped spring: no overshoot. */
export function AnimatedNumber({ value, format = String }: { value: number; format?: (v: number) => string }) {
  const reduceMotion = useReducedMotion();
  const spring = useSpring(value, { stiffness: 110, damping: 26, mass: 1 });
  const text = useTransform(spring, (v) => format(Math.round(v)));

  useEffect(() => {
    if (reduceMotion) spring.jump(value);
    else spring.set(value);
  }, [value, reduceMotion, spring]);

  return <motion.span style={{ fontVariantNumeric: 'tabular-nums' }}>{text}</motion.span>;
}

/** Small check mark that draws itself once on mount (CSS stroke animation, reduced-motion aware). */
export function DoneCheck({ size = 18 }: { size?: number }) {
  // Small sizes (inside pills) have no circle behind them, so the glyph uses the full box.
  const glyph = size < 16 ? size : size * 0.62;
  return (
    <span className="done-check" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={glyph} height={glyph} viewBox="0 0 12 12" fill="none">
        <path d="M2.5 6.3 5 8.6 9.6 3.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
