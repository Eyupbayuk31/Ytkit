import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { EASE_OUT } from './motionKit';

/**
 * Floating bar for text/number edits that wait for an explicit save.
 * Switches and choice controls save at once and never raise it. Ctrl+S saves too (wired in App).
 */
export function UnsavedBar({
  count,
  saving,
  onSave,
  onDiscard,
}: {
  count: number;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence>
      {count > 0 ? (
        <motion.div
          key="unsaved"
          className="unsaved-bar"
          role="region"
          aria-label="Kaydedilmemiş değişiklikler"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.98 }}
          transition={{ duration: 0.22, ease: EASE_OUT }}
        >
          <span className="unsaved-dot" aria-hidden="true" />
          <span className="unsaved-text">
            {count === 1 ? '1 kaydedilmemiş değişiklik' : `${count} kaydedilmemiş değişiklik`}
          </span>
          <span className="unsaved-hint">
            <kbd>Ctrl</kbd> <kbd>S</kbd>
          </span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onDiscard} disabled={saving}>
            Geri al
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={onSave} disabled={saving}>
            {saving ? 'Kaydediliyor…' : 'Kaydet'}
          </button>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
