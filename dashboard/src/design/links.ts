import { isHttpUrl } from '../api';

/** Every distinct http(s) link inside pasted or dropped text, in order, without trailing punctuation. */
export function extractLinks(raw: string): string[] {
  const matches = raw.match(/https?:\/\/[^\s<>"'\])]+/gi) ?? [];
  const out = new Set<string>();
  for (const m of matches) {
    const clean = m.replace(/[.,;:!?)]+$/, '');
    if (isHttpUrl(clean)) out.add(clean);
  }
  return [...out];
}

/** "https://www.youtube.com/watch?v=x" → "youtube.com" (the input itself when it is not a link). */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
