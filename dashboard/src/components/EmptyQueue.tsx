import { motion, useReducedMotion } from 'motion/react';
import { Film, ImageIcon, Music2 } from 'lucide-react';
import { EASE_OUT } from './motionKit';
import { Kbd } from './ui';

/*
 * Empty queue scene: three media cards take turns dropping into a tray, the tray settles,
 * and the loop repeats. Transform + opacity only, no bounce (over-damped timing curves).
 * Reduced motion: the cards rest in the tray.
 */

const CARDS = [
  { Icon: Film, label: 'Video', x: -54, rot: -8 },
  { Icon: Music2, label: 'Ses', x: 0, rot: 2 },
  { Icon: ImageIcon, label: 'Görsel', x: 54, rot: 7 },
];

const CYCLE = 7.2; // seconds for all three drops
const SITES = ['YouTube', 'TikTok', 'Instagram', 'X', 'SoundCloud', 'Vimeo', 'Reddit'];

export function EmptyQueue() {
  const reduce = useReducedMotion();

  return (
    <div className="empty-queue">
      <div className="empty-scene" aria-hidden="true">
        <span className="empty-scene-glow" />
        {CARDS.map(({ Icon, x, rot }, i) =>
          reduce ? (
            <span key={i} className="empty-card" style={{ transform: `translate(${x}px, 62px) rotate(${rot}deg)` }}>
              <Icon size={18} strokeWidth={1.7} />
            </span>
          ) : (
            <motion.span
              key={i}
              className="empty-card"
              initial={{ x, y: -80, rotate: rot * 2, opacity: 0 }}
              animate={{
                y: [-80, -80, 62, 62, 74],
                rotate: [rot * 2, rot * 2, rot, rot, rot],
                opacity: [0, 1, 1, 1, 0],
              }}
              transition={{
                duration: CYCLE,
                times: [0, 0.08, 0.26, 0.82, 1],
                ease: [EASE_OUT, EASE_OUT, 'linear', 'easeIn'],
                repeat: Infinity,
                delay: i * (CYCLE / 3.4),
              }}
            >
              <Icon size={18} strokeWidth={1.7} />
            </motion.span>
          ),
        )}
        {reduce ? (
          <span className="empty-tray" />
        ) : (
          <motion.span
            className="empty-tray"
            animate={{ y: [0, 0, 3, 0] }}
            transition={{ duration: CYCLE / 3.4, times: [0, 0.24, 0.3, 0.42], repeat: Infinity, ease: 'easeOut' }}
          />
        )}
        <span className="empty-tray-lip" />
      </div>

      <div className="empty-copy">
        <h3>Kuyruk boş</h3>
        <p>
          Bir bağlantıyı yukarıdaki kutuya bırak ya da panelin herhangi bir yerinde <Kbd>Ctrl</Kbd> + <Kbd>V</Kbd> yap. Eklenti
          yüklüyse sitelerdeki SaveKit butonu da buraya gönderir.
        </p>
        <ul className="empty-sites">
          {SITES.map((s, i) => (
            <motion.li
              key={s}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.15 + i * 0.05, duration: 0.3, ease: EASE_OUT }}
            >
              {s}
            </motion.li>
          ))}
          <motion.li
            className="empty-sites-more"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.15 + SITES.length * 0.05, duration: 0.3 }}
          >
            ve yüzlercesi
          </motion.li>
        </ul>
      </div>
    </div>
  );
}
