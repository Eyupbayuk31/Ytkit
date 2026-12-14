import { describe, expect, it } from 'vitest';
import { findVideoAt, resolveVideoPageUrl } from '../components/UniversalHover';

function loc(href: string): Location {
  const u = new URL(href);
  return { href: u.href, hostname: u.hostname, pathname: u.pathname } as Location;
}

function rect(el: Element, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
}

describe('video overlay button', () => {
  it('finds the video under the pointer even when an overlay covers it', () => {
    document.body.innerHTML = `<div id="p"><video id="v"></video><div id="overlay"></div></div><video id="tiny"></video>`;
    rect(document.getElementById('v')!, 100, 100, 400, 700);
    rect(document.getElementById('tiny')!, 120, 120, 60, 40);
    expect(findVideoAt(300, 400)?.id).toBe('v');
    expect(findVideoAt(10, 10)).toBeNull();
  });

  it('turns a TikTok feed player into its video page URL', () => {
    document.body.innerHTML = `
      <article data-e2e="recommend-list-item-container">
        <a href="/@nidawix">nidawix</a>
        <div id="xgwrapper-0-7716594837784366343"><video src="blob:https://www.tiktok.com/abc"></video></div>
      </article>`;
    const v = document.querySelector('video')!;
    expect(resolveVideoPageUrl(v, loc('https://www.tiktok.com/foryou'))).toBe(
      'https://www.tiktok.com/@nidawix/video/7716594837784366343',
    );
  });

  it('uses the address bar on a TikTok video page and a YouTube watch page', () => {
    document.body.innerHTML = `<div><video src="blob:x"></video></div>`;
    const v = document.querySelector('video')!;
    const tt = 'https://www.tiktok.com/@nidawix/video/7716594837784366343?lang=tr-TR';
    expect(resolveVideoPageUrl(v, loc(tt))).toBe(tt);

    document.body.innerHTML = `<div id="movie_player"><video src="blob:y"></video></div>`;
    const yv = document.querySelector('video')!;
    const yt = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
    expect(resolveVideoPageUrl(yv, loc(yt))).toBe(yt);
  });

  it('finds the post link around an inline feed video', () => {
    document.body.innerHTML = `<div class="card"><a href="https://x.com/u/status/123">post</a><div><video src="blob:z"></video></div></div>`;
    const v = document.querySelector('video')!;
    expect(resolveVideoPageUrl(v, loc('https://x.com/home'))).toBe('https://x.com/u/status/123');
  });
});
