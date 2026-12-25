import { useCallback, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, Info, X } from 'lucide-react';
import { DoneCheck, EASE_OUT } from './motionKit';

export type ToastKind = 'ok' | 'err' | 'info';

export interface ToastInput {
  kind?: ToastKind;
  title: string;
  body?: string;
  action?: { label: string; onClick: () => void };
  /** Called once when the toast goes away for any reason (also after its action). */
  onClose?: () => void;
  /** Milliseconds before it leaves on its own. Default 4500 (errors 7000). */
  duration?: number;
}

interface Toast extends Required<Pick<ToastInput, 'title'>> {
  id: number;
  kind: ToastKind;
  body?: string;
  action?: ToastInput['action'];
  onClose?: () => void;
  duration: number;
}

const MAX_VISIBLE = 4;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  // Kept beside the state so a toast that leaves can report it exactly once.
  const list = useRef<Toast[]>([]);
  const update = useCallback((next: Toast[]) => {
    const gone = list.current.filter((t) => !next.includes(t));
    list.current = next;
    setToasts(next);
    gone.forEach((t) => t.onClose?.());
  }, []);

  const dismiss = useCallback((id: number) => update(list.current.filter((t) => t.id !== id)), [update]);

  const push = useCallback((input: ToastInput) => {
    const kind = input.kind ?? 'info';
    const toast: Toast = {
      id: nextId.current++,
      kind,
      title: input.title,
      body: input.body,
      action: input.action,
      onClose: input.onClose,
      duration: input.duration ?? (kind === 'err' ? 7000 : 4500),
    };
    update([...list.current, toast].slice(-MAX_VISIBLE));
  }, [update]);

  return { toasts, push, dismiss };
}

/**
 * Bottom-right toast stack. The thin timer bar under each toast is a CSS animation;
 * its `animationend` dismisses the toast, and hovering pauses it (animation-play-state).
 */
export function ToastStack({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  const reduceMotion = useReducedMotion();
  return (
    <div className="toast-stack" role="region" aria-label="Bildirimler" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout={!reduceMotion}
            className={`toast toast-${t.kind}`}
            role={t.kind === 'err' ? 'alert' : 'status'}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, transition: { duration: 0.14 } }}
            transition={{ duration: 0.26, ease: EASE_OUT }}
          >
            <span className="toast-icon">
              {t.kind === 'ok' ? <DoneCheck size={20} /> : t.kind === 'err' ? <AlertCircle size={17} strokeWidth={1.75} /> : <Info size={17} strokeWidth={1.75} />}
            </span>
            <div className="toast-text">
              <div className="toast-title">{t.title}</div>
              {t.body ? <div className="toast-body">{t.body}</div> : null}
            </div>
            {t.action ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  t.action?.onClick();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            ) : null}
            <button type="button" className="toast-close" aria-label="Bildirimi kapat" onClick={() => dismiss(t.id)}>
              <X size={14} />
            </button>
            <span
              className="toast-timer"
              style={{ animationDuration: `${t.duration}ms` }}
              onAnimationEnd={() => dismiss(t.id)}
            />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
