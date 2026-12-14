import { useEffect } from 'react';
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform, type MotionValue } from 'motion/react';
import { LivingGrid } from './LivingGrid';

/*
 * Slow, low-contrast, neutral ambient layer.
 * - Three soft colour pools drift on long multi-point paths (transform only).
 * - A very faint dot grid and film grain give the surface texture and hide gradient banding.
 * - On fine pointers the pools follow the cursor a little (over-damped spring, no bounce).
 * - prefers-reduced-motion: everything stays still.
 */

type PoolPath = { x: number[]; y: number[]; scale: number[]; duration: number };

const POOLS: Array<{ className: string; depth: number; path: PoolPath }> = [
  {
    className: 'ambient-pool ambient-pool-a',
    depth: 1,
    path: { x: [0, -260, -90, -340, 0], y: [0, 150, 300, 90, 0], scale: [1, 1.14, 0.94, 1.1, 1], duration: 28 },
  },
  {
    className: 'ambient-pool ambient-pool-b',
    depth: -0.7,
    path: { x: [0, 280, 380, 140, 0], y: [0, -180, -40, -300, 0], scale: [1, 0.92, 1.12, 1.02, 1], duration: 36 },
  },
  {
    className: 'ambient-pool ambient-pool-c',
    depth: 0.45,
    path: { x: [0, 200, -150, -60, 0], y: [0, 220, 120, -170, 0], scale: [1, 1.1, 1, 0.93, 1], duration: 32 },
  },
];

const PARALLAX_PX = 44;

function Pool({
  className,
  depth,
  path,
  still,
  px,
  py,
}: {
  className: string;
  depth: number;
  path: PoolPath;
  still: boolean;
  px: MotionValue<number>;
  py: MotionValue<number>;
}) {
  const x = useTransform(px, (v) => v * PARALLAX_PX * depth);
  const y = useTransform(py, (v) => v * PARALLAX_PX * depth);

  return (
    <motion.div className="ambient-parallax" style={still ? undefined : { x, y }}>
      <motion.div
        className={className}
        animate={still ? undefined : { x: path.x, y: path.y, scale: path.scale }}
        transition={
          still
            ? undefined
            : { duration: path.duration, ease: 'easeInOut', repeat: Infinity, repeatType: 'loop', times: [0, 0.25, 0.5, 0.75, 1] }
        }
      />
    </motion.div>
  );
}

export function AmbientBackdrop({ activity = 0 }: { activity?: number }) {
  const reduceMotion = useReducedMotion();
  const still = Boolean(reduceMotion);

  // Pointer position normalised to -1..1 around the viewport centre.
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  // Over-damped (damping > 2*sqrt(stiffness)) so it glides and never overshoots.
  const px = useSpring(rawX, { stiffness: 40, damping: 22, mass: 1 });
  const py = useSpring(rawY, { stiffness: 40, damping: 22, mass: 1 });

  useEffect(() => {
    if (still) return;
    const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
    if (!fine) return;
    const onMove = (e: PointerEvent) => {
      rawX.set((e.clientX / window.innerWidth) * 2 - 1);
      rawY.set((e.clientY / window.innerHeight) * 2 - 1);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [still, rawX, rawY]);

  const ribbonX = useTransform(px, (v) => v * -36);
  const ribbonY = useTransform(py, (v) => v * -24);

  return (
    <div className="ambient-layer" aria-hidden="true">
      {POOLS.map((pool) => (
        <Pool key={pool.className} {...pool} still={still} px={px} py={py} />
      ))}
      {/* Aurora ribbon: a long soft band that slowly turns and drifts (rotate + translate only). */}
      <motion.div className="ambient-parallax" style={still ? undefined : { x: ribbonX, y: ribbonY }}>
        <motion.div
          className="ambient-ribbon"
          animate={still ? undefined : { rotate: [-18, 14, -6, -18], x: [0, 120, -80, 0], y: [0, -60, 40, 0], scaleX: [1, 1.15, 0.92, 1] }}
          transition={still ? undefined : { duration: 40, ease: 'easeInOut', repeat: Infinity, times: [0, 0.35, 0.7, 1] }}
        />
      </motion.div>
      <LivingGrid activity={activity} still={still} />
      {still ? null : (
        <motion.div
          className="ambient-sheen"
          initial={{ x: '-70vw', opacity: 0 }}
          animate={{ x: ['-70vw', '-70vw', '130vw'], opacity: [0, 1, 1] }}
          transition={{ duration: 18, times: [0, 0.6, 1], ease: [0.45, 0, 0.25, 1], repeat: Infinity }}
        />
      )}
      <div className="ambient-grain" />
    </div>
  );
}
