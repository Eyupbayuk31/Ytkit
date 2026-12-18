// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { collectPageMedia, pickBestSrcsetUrl } from '../lib/mediaCollector';

describe('mediaCollector (F21.3)', () => {
  it('picks highest-width candidate from srcset', () => {
    expect(pickBestSrcsetUrl('https://cdn.test/a-320.jpg 320w, https://cdn.test/a-1920.jpg 1920w')).toBe(
      'https://cdn.test/a-1920.jpg',
    );
  });

  it('collects images, videos, and direct links while filtering by minWidth and deduping', () => {
    document.body.innerHTML = `
      <img src="https://cdn.test/small.jpg" width="40" height="40" />
      <img src="https://cdn.test/small.jpg" srcset="https://cdn.test/hd.jpg 1200w" width="1200" height="800" />
      <video><source src="https://cdn.test/clip.mp4" /></video>
      <a href="https://cdn.test/track.mp3">Audio</a>
      <img src="data:image/png;base64,AAA" />
    `;

    const all = collectPageMedia(document, { minWidth: 200 });
    expect(all.map((m) => m.url)).toEqual([
      'https://cdn.test/hd.jpg',
      'https://cdn.test/clip.mp4',
      'https://cdn.test/track.mp3',
    ]);

    const onlyVideo = collectPageMedia(document, { kind: 'video' });
    expect(onlyVideo).toHaveLength(1);
    expect(onlyVideo[0]?.url).toBe('https://cdn.test/clip.mp4');
  });
});
