import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Check, Copy, Link2, X } from 'lucide-react';
import type { PairRequest } from '../api';
import { EASE_OUT } from './motionKit';

/** "Google Chrome eklentisi bağlanmak istiyor  [Reddet] [Bağla]" - one card per pending request. */
export function PairApproval({
  requests,
  onDecide,
  floating = false,
}: {
  requests: PairRequest[];
  onDecide: (id: string, approve: boolean) => Promise<void>;
  floating?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const [busy, setBusy] = useState<string | null>(null);

  const decide = async (id: string, approve: boolean) => {
    setBusy(id);
    try {
      await onDecide(id, approve);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={floating ? 'pair-approval pair-approval--floating' : 'pair-approval'}>
      <AnimatePresence initial={!floating}>
        {requests.map((r) => (
          <motion.div
            key={r.id}
            layout={!reduceMotion}
            className="pair-card"
            role="alertdialog"
            aria-label="Eklenti bağlanmak istiyor"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: floating ? 18 : 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: floating ? 14 : -6, scale: 0.98 }}
            transition={{ duration: 0.28, ease: EASE_OUT }}
          >
            <span className="pair-card-icon" aria-hidden="true">
              <Link2 size={17} strokeWidth={1.9} />
              <span className="pair-card-ring" />
            </span>
            <div className="pair-card-text">
              <strong>{r.browser || 'Tarayıcı'} eklentisi bağlanmak istiyor</strong>
              <span>Onaylarsan eklenti indirmeleri SaveKit'e gönderebilir. Sen başlatmadıysan reddet.</span>
            </div>
            <div className="pair-card-actions">
              <button type="button" className="btn btn-sm btn-ghost" disabled={busy === r.id} onClick={() => void decide(r.id, false)}>
                <X size={13} strokeWidth={1.9} />
                <span>Reddet</span>
              </button>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy === r.id} onClick={() => void decide(r.id, true)}>
                <Check size={13} strokeWidth={2} />
                <span>Bağla</span>
              </button>
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** Copies the pairing code; the icon turns into a tick for a moment. */
export function CopyCodeButton({ code, onCopied }: { code: string; onCopied?: () => void }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // Older webviews: fall back to a hidden textarea.
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    onCopied?.();
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <button type="button" className="btn btn-sm copy-code" data-copied={copied || undefined} onClick={() => void copy()}>
      <span className="copy-code-icon" aria-hidden="true">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={copied ? 'ok' : 'copy'}
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.6 }}
            transition={{ duration: 0.16, ease: EASE_OUT }}
          >
            {copied ? <Check size={13} strokeWidth={2.2} /> : <Copy size={13} strokeWidth={1.8} />}
          </motion.span>
        </AnimatePresence>
      </span>
      <span>{copied ? 'Kopyalandı' : 'Kopyala'}</span>
    </button>
  );
}
