import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Download } from 'lucide-react';
import { extractLinks } from '../design/links';
import { EASE_OUT } from './motionKit';

const LIST_FILE = /\.(txt|csv|html?)$/i;
const SHORTCUT_FILE = /\.(url|webloc)$/i;
const MEDIA_FILE = /\.(mp4|mkv|webm|mov|avi|m4v|mp3|m4a|opus|ogg|flac|wav|jpe?g|png|webp|gif)$/i;

export type Dropped = { kind: 'text'; text: string } | { kind: 'list'; file: File } | { kind: 'media' } | { kind: 'nothing' };

/** Decides what a drop means. A dragged link wins over the page text the browser sends with it. */
export async function readDrop(data: Pick<DataTransfer, 'files' | 'getData'>): Promise<Dropped> {
  const file = data.files[0];
  if (file) {
    if (LIST_FILE.test(file.name)) return { kind: 'list', file };
    if (SHORTCUT_FILE.test(file.name)) {
      const text = await file.text();
      return extractLinks(text).length > 0 ? { kind: 'text', text } : { kind: 'nothing' };
    }
    return MEDIA_FILE.test(file.name) ? { kind: 'media' } : { kind: 'nothing' };
  }
  const text = data.getData('text/uri-list') || data.getData('text/plain');
  return extractLinks(text).length > 0 ? { kind: 'text', text } : { kind: 'nothing' };
}

/** The whole window accepts links and link lists; a cover shows it while something hovers above. */
export function DropZone({ enabled, onDrop }: { enabled: boolean; onDrop: (d: Dropped) => void }) {
  const reduce = useReducedMotion();
  const [over, setOver] = useState(false);
  const handler = useRef(onDrop);
  handler.current = onDrop;

  useEffect(() => {
    if (!enabled) return;
    let depth = 0;
    // Something dragged from inside the panel (a cover, selected text) is not a delivery.
    let own = false;
    const fits = (e: DragEvent) => {
      const types = [...(e.dataTransfer?.types ?? [])];
      const field = e.target instanceof HTMLElement && ['INPUT', 'TEXTAREA'].includes(e.target.tagName);
      return !own && (types.includes('Files') || (!field && (types.includes('text/uri-list') || types.includes('text/plain'))));
    };
    const start = () => {
      own = true;
    };
    const end = () => {
      own = false;
      depth = 0;
      setOver(false);
    };
    const enter = (e: DragEvent) => {
      if (!fits(e)) return;
      e.preventDefault();
      depth += 1;
      setOver(true);
    };
    const move = (e: DragEvent) => {
      if (!fits(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = () => {
      if (depth === 0) return;
      depth -= 1;
      if (depth === 0) setOver(false);
    };
    const drop = (e: DragEvent) => {
      const take = fits(e);
      end();
      if (!take || !e.dataTransfer) return;
      e.preventDefault();
      void readDrop(e.dataTransfer).then((d) => handler.current(d));
    };
    window.addEventListener('dragstart', start);
    window.addEventListener('dragend', end);
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', move);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragstart', start);
      window.removeEventListener('dragend', end);
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', move);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [enabled]);

  return (
    <AnimatePresence>
      {over ? (
        <motion.div
          key="drop"
          className="dropzone"
          aria-hidden="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
        >
          <motion.div
            className="dropzone-card"
            initial={reduce ? false : { y: 10, scale: 0.98 }}
            animate={{ y: 0, scale: 1 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
          >
            <Download size={26} strokeWidth={1.6} />
            <strong>Bırak, inceleyelim</strong>
            <span>Bağlantı ya da bağlantı listesi (.txt, .csv, .html)</span>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
