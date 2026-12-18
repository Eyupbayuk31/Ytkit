/**
 * Collect downloadable media URLs from a live DOM page (F21.3 gallery collector).
 * Picks highest-resolution srcset candidates, video/source elements, CSS background images,
 * and direct media anchor links, deduplicated and filtered by optional minWidth / mediaType.
 */

export interface CollectedMedia {
  url: string;
  kind: 'image' | 'video' | 'audio';
  width: number;
  height: number;
  source: 'img' | 'video' | 'link' | 'bg';
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif)(\?|#|$)/i;
const VIDEO_EXT_RE = /\.(mp4|webm|m4v|mov|mkv)(\?|#|$)/i;
const AUDIO_EXT_RE = /\.(mp3|m4a|opus|ogg|flac|wav)(\?|#|$)/i;

export function pickBestSrcsetUrl(srcset: string): string | null {
  const candidates = srcset
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((entry) => {
      const [url, descriptor] = entry.split(/\s+/);
      let score = 1;
      if (descriptor?.endsWith('w')) score = Number.parseInt(descriptor, 10) || 1;
      else if (descriptor?.endsWith('x')) score = Math.round((Number.parseFloat(descriptor) || 1) * 1000);
      return { url, score };
    })
    .filter((c) => Boolean(c.url));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url ?? null;
}

function toAbsoluteHttp(raw: string | null | undefined, baseHref: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return null;
  try {
    const u = new URL(trimmed, baseHref);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function collectPageMedia(
  doc: Document,
  opts: { minWidth?: number; kind?: 'all' | 'image' | 'video' | 'audio' } = {},
): CollectedMedia[] {
  const minWidth = opts.minWidth ?? 0;
  const wantKind = opts.kind ?? 'all';
  const baseHref = doc.location?.href || 'https://example.com/';
  const seen = new Set<string>();
  const out: CollectedMedia[] = [];

  const push = (item: CollectedMedia) => {
    if (seen.has(item.url)) return;
    if (wantKind !== 'all' && item.kind !== wantKind) return;
    if (item.kind === 'image' && minWidth > 0 && item.width > 0 && item.width < minWidth) return;
    seen.add(item.url);
    out.push(item);
  };

  doc.querySelectorAll('img').forEach((img) => {
    const best = (img.srcset ? pickBestSrcsetUrl(img.srcset) : null) || img.getAttribute('src');
    const url = toAbsoluteHttp(best, baseHref);
    if (!url) return;
    const width = img.naturalWidth || img.width || Number.parseInt(img.getAttribute('width') || '0', 10) || 0;
    const height = img.naturalHeight || img.height || Number.parseInt(img.getAttribute('height') || '0', 10) || 0;
    push({ url, kind: 'image', width, height, source: 'img' });
  });

  doc.querySelectorAll('video, video source').forEach((el) => {
    const url = toAbsoluteHttp(el.getAttribute('src'), baseHref);
    if (!url) return;
    const width = el instanceof HTMLVideoElement ? el.videoWidth || 0 : 0;
    const height = el instanceof HTMLVideoElement ? el.videoHeight || 0 : 0;
    push({ url, kind: 'video', width, height, source: 'video' });
  });

  doc.querySelectorAll('a[href]').forEach((a) => {
    const url = toAbsoluteHttp(a.getAttribute('href'), baseHref);
    if (!url) return;
    if (VIDEO_EXT_RE.test(url)) push({ url, kind: 'video', width: 0, height: 0, source: 'link' });
    else if (IMAGE_EXT_RE.test(url)) push({ url, kind: 'image', width: 0, height: 0, source: 'link' });
    else if (AUDIO_EXT_RE.test(url)) push({ url, kind: 'audio', width: 0, height: 0, source: 'link' });
  });

  return out;
}
