import { openDownloadPopover } from './DownloadPopover';
import { RuntimeBridge } from '../lib/adapterRuntime';
import { detectDocumentTheme } from '../adapters/types';

const HOVER_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483645;
  pointer-events: auto;
}
.sk-hover-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(20, 20, 23, 0.84);
  color: #f4f4f0;
  font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.96);
  transition: opacity 150ms cubic-bezier(0.23, 1, 0.32, 1), transform 150ms cubic-bezier(0.23, 1, 0.32, 1);
}
.sk-hover-btn[data-visible="true"] {
  opacity: 1;
  transform: scale(1);
}
.sk-hover-btn:active { transform: scale(0.97); }
@media (prefers-reduced-motion: reduce) {
  .sk-hover-btn { transition: none; }
}
`;

export class UniversalHoverController {
  private host: HTMLElement | null = null;
  private btn: HTMLButtonElement | null = null;
  private activeMedia: HTMLMediaElement | null = null;
  private hideTimer: number | null = null;
  private enabled = true;

  constructor(private readonly bridge: RuntimeBridge) {}

  async start(): Promise<void> {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const stored = await chrome.storage.local.get(['hoverButtonEnabled', 'hoverBlockedDomains']);
      const blocked = new Set<string>((stored.hoverBlockedDomains as string[]) || []);
      if (stored.hoverButtonEnabled === false || blocked.has(location.hostname)) {
        this.enabled = false;
        return;
      }
      chrome.storage.onChanged.addListener((changes) => {
        if (changes.hoverButtonEnabled || changes.hoverBlockedDomains) {
          void this.refreshEnabled();
        }
      });
    }

    this.createOverlay();
    document.addEventListener('pointerover', this.onPointerOver, true);
    document.addEventListener('pointerleave', this.onPointerLeave, true);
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
    btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 19h14"/></svg><span>İndir</span>`;
    btn.addEventListener('mouseenter', () => {
      if (this.hideTimer) window.clearTimeout(this.hideTimer);
    });
    btn.addEventListener('mouseleave', () => this.scheduleHide());
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!this.activeMedia || !this.host) return;
      const src = this.resolveMediaUrl(this.activeMedia);
      openDownloadPopover({
        url: src,
        platform: location.hostname.replace(/^www\./, ''),
        currentTime: Number.isFinite(this.activeMedia.currentTime) ? Math.floor(this.activeMedia.currentTime) : undefined,
        theme: detectDocumentTheme(),
        anchor: this.host,
        fetchInfo: (cookiesRef) => this.bridge.fetchInfo(src, undefined, cookiesRef),
        requestCookieConsent: (domain, choice) => this.bridge.requestCookieConsent(domain, choice),
        onSubmitDownload: async (options, items, cookiesRef) => {
          await this.bridge.startDownload(src, options, items, cookiesRef, null);
        },
      });
    });

    shadow.appendChild(btn);
    document.documentElement.appendChild(host);
    this.host = host;
    this.btn = btn;
  }

  private resolveMediaUrl(el: HTMLMediaElement): string {
    const candidate = el.currentSrc || el.src || el.querySelector('source')?.src || '';
    if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
      return candidate;
    }
    return location.href;
  }

  private onPointerOver = (ev: PointerEvent): void => {
    if (!this.enabled || !this.host || !this.btn) return;
    const target = ev.target as Element | null;
    const media = target?.closest?.('video, audio') as HTMLMediaElement | null;
    if (!media) return;
    const rect = media.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 60) return;

    if (this.hideTimer) window.clearTimeout(this.hideTimer);
    this.activeMedia = media;
    this.host.style.top = `${Math.max(8, rect.top + 10)}px`;
    this.host.style.left = `${Math.max(8, rect.right - 84)}px`;
    this.btn.dataset.visible = 'true';
  };

  private onPointerLeave = (ev: PointerEvent): void => {
    const target = ev.target as Element | null;
    if (target?.matches?.('video, audio')) {
      this.scheduleHide();
    }
  };

  private scheduleHide(): void {
    if (this.hideTimer) window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hide(), 400);
  }

  private hide(): void {
    if (this.btn) this.btn.dataset.visible = 'false';
  }
}
