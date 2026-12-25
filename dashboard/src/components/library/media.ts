import { useEffect, useState, type RefObject } from 'react';
import { apiBlob } from '../../api';

/*
 * Covers and hover clips made by the service. They need the access token, so an <img src> cannot
 * ask for them: they are fetched and kept as object URLs. Few at a time, or they would take every
 * connection the browser allows and hold up the rest of the panel.
 */

const LIMIT = 3;
let running = 0;
const waiting: Array<() => void> = [];

async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= LIMIT) await new Promise<void>((go) => waiting.push(go));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

const urls = new Map<string, Promise<string | null>>();
const KEEP = 400;

/** Object URL for a service picture, or null when it has none. Answers are remembered. */
export function mediaUrl(id: string, kind: 'thumb' | 'preview'): Promise<string | null> {
  const key = `${id}/${kind}`;
  const known = urls.get(key);
  if (known) return known;
  const url = slot(() => apiBlob(`/api/library/${id}/${kind}`)).then(
    (blob) => URL.createObjectURL(blob),
    () => null,
  );
  urls.set(key, url);
  if (urls.size > KEEP) {
    const [oldest, value] = urls.entries().next().value as [string, Promise<string | null>];
    urls.delete(oldest);
    void value.then((u) => u && URL.revokeObjectURL(u));
  }
  return url;
}

export function useMediaUrl(id: string, kind: 'thumb' | 'preview', wanted: boolean): string | null {
  const [url, setUrl] = useState<{ id: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void mediaUrl(id, kind).then((u) => live && setUrl({ id, url: u }));
    return () => {
      live = false;
    };
  }, [id, kind, wanted]);
  return wanted && url?.id === id ? url.url : null;
}

/** True once the element has come close to the screen. */
export function useNear(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    const io = new IntersectionObserver((hits) => hits.some((h) => h.isIntersecting) && setNear(true), { rootMargin: '400px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near, ref]);
  return near;
}
