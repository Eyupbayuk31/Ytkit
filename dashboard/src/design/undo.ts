import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToastInput } from '../components/Toasts';

export interface Removal {
  /** What disappears from the screen at once, e.g. "lib:abc". */
  keys: string[];
  title: string;
  body?: string;
  /** Does the real work. `init` must be passed on to the request so it survives a closing window. */
  commit: (init: RequestInit) => Promise<unknown>;
  /** After the service has done it. */
  done?: () => void;
}

export type Remove = (removal: Removal) => void;

/**
 * Deleting with "Geri al": the item leaves the screen at once, the service is only told when the
 * toast goes away. Files moved to the Recycle Bin cannot be fetched back from here, so waiting is
 * the one undo that always works. Closing the window counts as "yes, delete".
 */
export function useUndoableRemoval(toast: (t: ToastInput) => void, onError: (prefix: string, err: unknown) => void) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const open = useRef(new Set<(init: RequestInit) => void>());

  const remove = useCallback<Remove>(
    ({ keys, title, body, commit, done }) => {
      const show = (visible: boolean) =>
        setHidden((prev) => {
          const next = new Set(prev);
          for (const k of keys) if (visible) next.delete(k);
            else next.add(k);
          return next;
        });
      let settled = false;
      const finish = (init: RequestInit) => {
        if (settled) return;
        settled = true;
        open.current.delete(finish);
        commit(init).then(done, (err: unknown) => {
          show(true);
          onError('Silinemedi', err);
        });
      };
      show(false);
      open.current.add(finish);
      toast({
        title,
        body,
        duration: 8000,
        action: {
          label: 'Geri al',
          onClick: () => {
            if (settled) return;
            settled = true;
            open.current.delete(finish);
            show(true);
          },
        },
        onClose: () => finish({}),
      });
    },
    [toast, onError],
  );

  useEffect(() => {
    const waiting = open.current;
    const flush = () => [...waiting].forEach((finish) => finish({ keepalive: true }));
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);

  return { hidden, remove };
}
