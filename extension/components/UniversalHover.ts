import { openDownloadPopover } from './DownloadPopover';
import { RuntimeBridge } from '../lib/adapterRuntime';
import { detectDocumentTheme } from '../adapters/types';

/**
 * "Videoyu indir" pill that sits on the top edge of whatever video is under the pointer, on every
 * site (like download managers do). Sites put transparent overlays on top of their players
 * (TikTok, YouTube, Instagram), so the pointer is never "on" the <video>: the video is found from
 * the pointer position instead, and the pill follows it while the page scrolls.
 */

const HOVER_CSS = `
:host {
  all: initial;
  position: fixed;
  top: 0;
  left: 0;
  z-index: 2147483645;
  pointer-events: none;
}
.sk-hover-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px 0 9px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(18, 18, 21, 0.82);
  color: #f4f4f0;
  font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 0.01em;
  cursor: pointer;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
  opacity: 0;
  transform: translateY(-4px) scale(0.96);
  transition: opacity 160ms cubic-bezier(0.23, 1, 0.32, 1), transform 160ms cubic-bezier(0.23, 1, 0.32, 1),
    background-color 140ms ease;
  pointer-events: none;
}
.sk-hover-btn[data-visible="true"] {
  opacity: 1;
  transform: translateY(0) scale(1);
  pointer-events: auto;
}
.sk-hover-btn:hover { background: rgba(14, 98, 81, 0.94); }
.sk-hover-btn:active { transform: scale(0.97); }
.sk-hover-btn:focus-visible { outline: 2px solid #2dd4bf; outline-offset: 2px; }
.sk-hover-icon {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #2dd4bf;
  color: #062e27;
}
@media (prefers-reduced-motion: reduce) {
  .sk-hover-btn { transition: none; transform: none; }
}
`;

const MIN_W = 160;
const MIN_H = 110;
const BTN_W = 118;

export function findVideoAt(x: number, y: number, doc: Document = document): HTMLVideoElement | null {
  let best: HTMLVideoElement | null = null;
  let bestArea = 0;
  for (const v of Array.from(doc.querySelectorAll('video'))) {
    const r = v.getBoundingClientRect();
    if (r.width < MIN_W || r.height < MIN_H) continue;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const style = getComputedStyle(v);
    if (style.visibility === 'hidden' || style.display === 'none' || (style.opacity !== '' && Number(style.opacity) === 0)) continue;
    const area = r.width * r.height;
    if (area > bestArea) {
      best = v;
      bestArea = area;
    }
  }
  return best;
}

const TIKTOK_ID = /(?:^|\D)(\d{17,20})(?:\D|$)/;

/** The page URL of the video (not its blob: stream), so the service can extract it. */
export function resolveVideoPageUrl(video: HTMLVideoElement, loc: Location = location): string {
  const host = loc.hostname.replace(/^www\./, '');
  const src = video.currentSrc || video.src || '';

  // Single-video pages: the address bar is the answer.
  if (/^\/(@[^/]+\/)?(video|photo)\/\d+/.test(loc.pathname) && host.endsWith('tiktok.com')) return loc.href;
  if (host.endsWith('youtube.com') && (loc.pathname === '/watch' || loc.pathname.startsWith('/shorts/'))) {
    if (video.closest('#movie_player, ytd-player, ytd-reel-video-renderer, ytd-shorts')) return loc.href;
  }

  // Walk up from the player: the first link to a single post, or (TikTok) a wrapper id carrying
  // the video id, e.g. <div id="xgwrapper-0-7716594837784366343">.
  let el: Element | null = video;
  for (let depth = 0; el && depth < 14; depth++, el = el.parentElement) {
    if (host.endsWith('tiktok.com')) {
      const id = (el.id || '').match(TIKTOK_ID)?.[1];
      if (id) {
        const user = el.closest('[data-e2e]')?.querySelector<HTMLAnchorElement>('a[href^="/@"]')?.getAttribute('href');
        const handle = user?.match(/^\/@([\w.-]+)/)?.[1] ?? '';
        return `https://www.tiktok.com/@${handle}/video/${id}`;
      }
    }
    const link = el.querySelector<HTMLAnchorElement>(
      'a[href*="/video/"], a[href*="/photo/"], a[href*="/watch?v="], a[href*="/shorts/"], a[href*="/reel/"], a[href*="/p/"], a[href*="/status/"]',
    );
    if (link?.href && !link.href.startsWith('javascript:')) return link.href;
  }

  if (src.startsWith('http://') || src.startsWith('https://')) return src;
  return loc.href;
}

export class UniversalHoverController {
  private host: HTMLElement | null = null;
  private btn: HTMLButtonElement | null = null;
  private activeMedia: HTMLVideoElement | null = null;
  private hideTimer: number | null = null;
  private frame = 0;
  private lastPointer = { x: -1, y: -1 };
  private enabled = true;

  constructor(private readonly bridge: RuntimeBridge) {}

  async start(): Promise<void> {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await this.refreshEnabled();
      chrome.storage.onChanged.addListener((changes) => {
        if (changes.hoverButtonEnabled || changes.hoverBlockedDomains) {
          void this.refreshEnabled();
        }
      });
    }

    this.createOverlay();
    document.addEventListener('pointermove', this.onPointerMove, { capture: true, passive: true });
    window.addEventListener('scroll', this.onViewportChange, { capture: true, passive: true });
    window.addEventListener('resize', this.onViewportChange, { passive: true });
  }

  private async refreshEnabled(): Promise<void> {
    const stored = await chrome.storage.local.get(['hoverButtonEnabled', 'hoverBlockedDomains']);
    const blocked = new Set<string>((stored.hoverBlockedDomains as string[]) || []);
    this.enabled = stored.hoverButtonEnabled !== false && !blocked.has(location.hostname);
    if (!this.enabled) this.hide();
  }

  private createOverlay(): void {
    const host = document.createElement('div');
    host.id = 'savekit-universal-hover';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = HOVER_CSS;
    shadow.appendChild(style);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sk-hover-btn';
    btn.setAttribute('aria-label', 'SaveKit ile videoyu indir');
    btn.innerHTML = `<span class="sk-hover-icon"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 10.5 5 5 5-5"/><path d="M5 20h14"/></svg></span><span>Videoyu indir</span>`;
    btn.addEventListener('pointerenter', () => this.cancelHide());
    btn.addEventListener('pointerleave', () => this.scheduleHide());
    // Sites listen for clicks on the player underneath; keep ours to ourselves.
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
      btn.addEventListener(type, (ev) => ev.stopPropagation());
    }
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const media = this.activeMedia;
      if (!media || !this.host) return;
      const url = resolveVideoPageUrl(media);
      openDownloadPopover({
        url,
        platform: location.hostname.replace(/^www\./, ''),
        currentTime: Number.isFinite(media.currentTime) ? Math.floor(media.currentTime) : undefined,
        theme: detectDocumentTheme(),
        anchor: btn,
        fetchInfo: (cookiesRef) => this.bridge.fetchInfo(url, undefined, cookiesRef),
        requestCookieConsent: (domain, choice) => this.bridge.requestCookieConsent(domain, choice),
        onSubmitDownload: async (options, items, cookiesRef) => {
          await this.bridge.startDownload(url, options, items, cookiesRef, null);
        },
      });
    });

    shadow.appendChild(btn);
    document.documentElement.appendChild(host);
    this.host = host;
    this.btn = btn;
  }

  private onPointerMove = (ev: PointerEvent): void => {
    if (!this.enabled) return;
    this.lastPointer = { x: ev.clientX, y: ev.clientY };
    this.requestUpdate();
  };

  private onViewportChange = (): void => {
    if (this.btn?.dataset.visible === 'true') this.requestUpdate();
  };

  private requestUpdate(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }

  private update(): void {
    if (!this.host || !this.btn) return;
    const { x, y } = this.lastPointer;
    const overButton = this.btn.matches(':hover');
    const video = overButton ? this.activeMedia : findVideoAt(x, y);
    if (!video || !video.isConnected) {
      this.scheduleHide();
      return;
    }
    const r = video.getBoundingClientRect();
    if (r.bottom < 40 || r.top > window.innerHeight - 40 || r.width < MIN_W) {
      this.hide();
      return;
    }
    this.cancelHide();
    this.activeMedia = video;
    // Top-left inside the video (players keep their own controls top-right and along the bottom).
    const left = Math.min(Math.max(8, r.left + 12), window.innerWidth - BTN_W - 8);
    const top = Math.min(Math.max(8, r.top + 12), window.innerHeight - 40);
    this.host.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
    this.btn.dataset.visible = 'true';
  }

  private cancelHide(): void {
    if (this.hideTimer) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private scheduleHide(): void {
    if (this.hideTimer) return;
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      this.hide();
    }, 450);
  }

  private hide(): void {
    if (this.btn) this.btn.dataset.visible = 'false';
  }
}
