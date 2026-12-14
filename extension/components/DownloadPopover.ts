import { DownloadOptions, FormatInfo, MediaInfo } from '../lib/types';

/**
 * Formats shown for a codec choice. "Uyumlu" no longer hides AV1/VP9: YouTube has H.264 only up
 * to 1080p, so hiding them capped 1440p/4K videos at 1080p. Each resolution appears once, as H.264
 * when there is one, otherwise as the AV1/VP9 version (tagged).
 */
export function visibleFormats(formats: FormatInfo[], codecPref: 'compatible' | 'best'): FormatInfo[] {
  if (codecPref === 'best') return formats;
  const byKey = new Map<string, FormatInfo>();
  for (const f of formats) {
    const key = `${f.height ?? f.label}|${f.fps && f.fps >= 50 ? 'hfr' : ''}|${f.hdr ? 'hdr' : ''}`;
    const cur = byKey.get(key);
    if (!cur || (cur.codecGroup !== 'compatible' && f.codecGroup === 'compatible')) byKey.set(key, f);
  }
  return [...byKey.values()];
}

function codecTag(f: FormatInfo): string {
  const vc = (f.vcodec || '').toLowerCase();
  if (vc.startsWith('av01')) return 'AV1';
  if (vc.startsWith('vp9') || vc.startsWith('vp09')) return 'VP9';
  if (vc.startsWith('hev') || vc.startsWith('hvc')) return 'HEVC';
  return '';
}

type TabKey = 'video' | 'audio' | 'image' | 'thumbnail' | 'subtitle' | 'clip' | 'playlist';

export interface PopoverContext {
  url: string;
  platform: string;
  currentTime?: number;
  hint?: string;
  theme: 'light' | 'dark';
  anchor: HTMLElement;
  fetchInfo: (cookiesRef?: string | null) => Promise<MediaInfo>;
  requestCookieConsent: (domain: string, choice: 'once' | 'always') => Promise<string | null>;
  onSubmitDownload: (options: DownloadOptions, items?: number[], cookiesRef?: string | null) => Promise<void>;
}

const POPOVER_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483646;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
}
.sk-pop {
  --bg: #f8f7f4;
  --surface: #ffffff;
  --border: #e4e1d8;
  --fg: #18181b;
  --muted: #63636b;
  --accent: #0f766e;
  --accent-hover: #0d625b;
  --accent-soft: rgba(15, 118, 110, 0.10);
  --ease: cubic-bezier(0.23, 1, 0.32, 1);
  width: 376px;
  max-width: calc(100vw - 24px);
  max-height: min(540px, calc(100vh - 32px));
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.06);
  overflow: hidden;
  opacity: 0;
  transform: scale(0.96);
  transition: opacity 180ms var(--ease), transform 180ms var(--ease);
}
.sk-pop[data-open="true"] {
  opacity: 1;
  transform: scale(1);
}
.sk-pop[data-theme="dark"] {
  --bg: #17171a;
  --surface: #202024;
  --border: #2e2e34;
  --fg: #f3f3f0;
  --muted: #a0a0a8;
  --accent: #14b8a6;
  --accent-hover: #0d9488;
  --accent-soft: rgba(20, 184, 166, 0.14);
  box-shadow: 0 22px 48px rgba(0, 0, 0, 0.48), 0 2px 10px rgba(0, 0, 0, 0.25);
}
.sk-head {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 16px 16px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
/* Grip: the header is the drag handle (double-click puts the window back next to the button). */
.sk-head::before {
  content: "";
  position: absolute;
  top: 6px;
  left: 50%;
  width: 34px;
  height: 4px;
  margin-left: -17px;
  border-radius: 2px;
  background: var(--border);
  transition: background-color 140ms ease;
}
.sk-head:hover::before { background: var(--muted); }
.sk-pop[data-dragging="true"] .sk-head { cursor: grabbing; }
.sk-pop[data-dragging="true"] { box-shadow: 0 26px 56px rgba(0, 0, 0, 0.28), 0 2px 10px rgba(0, 0, 0, 0.1); }
.sk-pop[data-dragging="true"][data-theme="dark"] { box-shadow: 0 28px 60px rgba(0, 0, 0, 0.6), 0 2px 10px rgba(0, 0, 0, 0.3); }
.sk-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.sk-meta {
  margin-top: 3px;
  font-size: 12px;
  color: var(--muted);
}
.sk-close {
  border: none;
  background: transparent;
  color: var(--muted);
  width: 28px;
  height: 28px;
  border-radius: 7px;
  cursor: pointer;
  flex-shrink: 0;
  font-size: 16px;
  transition: background-color 140ms ease, color 140ms ease;
}
.sk-close:hover { background: var(--accent-soft); color: var(--fg); }
.sk-tabs {
  display: flex;
  gap: 4px;
  padding: 8px 12px;
  overflow-x: auto;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.sk-tab {
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 500;
  padding: 6px 10px;
  border-radius: 8px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease, transform 120ms var(--ease);
}
.sk-tab:active { transform: scale(0.97); }
.sk-tab[aria-selected="true"] {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}
.sk-body {
  padding: 14px 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.sk-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sk-label {
  font-size: 12.5px;
  color: var(--muted);
  font-weight: 500;
}
.sk-select, .sk-input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--fg);
  font-size: 13px;
}
.sk-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 210px;
  overflow-y: auto;
}
.sk-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface);
  cursor: pointer;
  font-size: 13px;
  color: var(--fg);
  text-align: left;
  transition: border-color 140ms ease, background-color 140ms ease, transform 120ms var(--ease);
}
.sk-option:active { transform: scale(0.985); }
.sk-option[data-selected="true"] {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.sk-tag {
  display: inline-block;
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--border);
  font-size: 11px;
  color: var(--muted);
  margin-left: 5px;
}
.sk-foot {
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.sk-primary {
  flex: 1;
  border: none;
  border-radius: 9px;
  padding: 10px 14px;
  background: var(--accent);
  color: #ffffff;
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 140ms ease, transform 120ms var(--ease);
}
.sk-primary:hover { background: var(--accent-hover); }
.sk-primary:active { transform: scale(0.97); }
.sk-primary:disabled { opacity: 0.55; cursor: not-allowed; }
.sk-secondary {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 7px 11px;
  background: var(--surface);
  color: var(--fg);
  font-size: 12.5px;
  cursor: pointer;
}
.sk-warn {
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid rgba(180, 83, 9, 0.35);
  background: rgba(180, 83, 9, 0.08);
  font-size: 12.5px;
  line-height: 1.4;
}
.sk-skeleton {
  height: 36px;
  border-radius: 8px;
  background: var(--border);
  opacity: 0.55;
  animation: sk-pulse 1.2s ease-in-out infinite;
}
@keyframes sk-pulse {
  0%, 100% { opacity: 0.4; }
  50% { opacity: 0.8; }
}
@media (prefers-reduced-motion: reduce) {
  .sk-pop, .sk-tab, .sk-option, .sk-primary { transition: none; }
  .sk-skeleton { animation: none; }
}
`;

function formatSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

let activePopoverCleanup: (() => void) | null = null;

/** Where the user last dropped the window (viewport px). Loaded once so opening stays synchronous. */
const POS_KEY = 'savekitPopoverPos';
let savedPos: { left: number; top: number } | null = null;
try {
  chrome.storage?.local.get(POS_KEY).then((r) => {
    const p = r?.[POS_KEY] as { left?: unknown; top?: unknown } | undefined;
    if (p && typeof p.left === 'number' && typeof p.top === 'number') savedPos = { left: p.left, top: p.top };
  });
} catch {
  // storage unavailable (tests): fall back to anchoring
}

function clampToViewport(left: number, top: number, width: number): { left: number; top: number } {
  // Keep the header reachable: at least 120px of the window and its whole header stay on screen.
  return {
    left: Math.max(120 - width, Math.min(window.innerWidth - 120, left)),
    top: Math.max(0, Math.min(window.innerHeight - 56, top)),
  };
}

export function closeActivePopover(): void {
  activePopoverCleanup?.();
  activePopoverCleanup = null;
}

export function openDownloadPopover(ctx: PopoverContext): void {
  closeActivePopover();

  const host = document.createElement('div');
  host.id = 'savekit-popover-host';
  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = POPOVER_CSS;
  shadow.appendChild(styleEl);

  const pop = document.createElement('div');
  pop.className = 'sk-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'SaveKit indirme seçenekleri');
  pop.dataset.theme = ctx.theme;
  shadow.appendChild(pop);

  // Position anchored near trigger with origin-aware transform-origin
  const rect = ctx.anchor.getBoundingClientRect();
  const popWidth = 376;
  const anchoredLeft = Math.max(12, Math.min(window.innerWidth - popWidth - 12, rect.left));
  const openAbove = rect.bottom + 380 > window.innerHeight && rect.top > 320;
  const anchoredTop = openAbove ? Math.max(12, rect.top - 420) : Math.min(window.innerHeight - 160, rect.bottom + 8);
  const start = savedPos ? clampToViewport(savedPos.left, savedPos.top, popWidth) : { left: anchoredLeft, top: anchoredTop };
  host.style.left = `${start.left}px`;
  host.style.top = `${start.top}px`;
  pop.style.transformOrigin = savedPos ? 'top center' : openAbove ? 'bottom left' : 'top left';

  // Drag by the header. The host is moved with transform while dragging (no layout work per
  // frame); on release the offset is folded into left/top and remembered for next time.
  let base = { ...start };
  let drag: { id: number; x: number; y: number; dx: number; dy: number } | null = null;
  const isControl = (el: EventTarget | null) =>
    el instanceof Element && Boolean(el.closest('button, select, input, a, label, textarea'));
  pop.addEventListener('pointerdown', (e) => {
    const head = (e.target as Element | null)?.closest?.('.sk-head');
    if (!head || e.button !== 0 || isControl(e.target)) return;
    e.preventDefault();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
    (head as HTMLElement).setPointerCapture(e.pointerId);
    pop.dataset.dragging = 'true';
  });
  pop.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const target = clampToViewport(base.left + e.clientX - drag.x, base.top + e.clientY - drag.y, pop.offsetWidth || popWidth);
    drag.dx = target.left - base.left;
    drag.dy = target.top - base.top;
    host.style.transform = `translate3d(${drag.dx}px, ${drag.dy}px, 0)`;
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = Math.abs(drag.dx) + Math.abs(drag.dy) > 2;
    base = { left: base.left + drag.dx, top: base.top + drag.dy };
    drag = null;
    host.style.transform = '';
    host.style.left = `${base.left}px`;
    host.style.top = `${base.top}px`;
    delete pop.dataset.dragging;
    if (moved) {
      savedPos = { ...base };
      void chrome.storage?.local.set({ [POS_KEY]: savedPos }).catch(() => {});
    }
  };
  pop.addEventListener('pointerup', endDrag);
  pop.addEventListener('pointercancel', endDrag);
  pop.addEventListener('dblclick', (e) => {
    if (!(e.target as Element | null)?.closest?.('.sk-head') || isControl(e.target)) return;
    // Back next to the button, and forget the saved spot.
    base = { left: anchoredLeft, top: anchoredTop };
    host.style.left = `${base.left}px`;
    host.style.top = `${base.top}px`;
    savedPos = null;
    void chrome.storage?.local.remove(POS_KEY).catch(() => {});
  });

  document.documentElement.appendChild(host);

  let info: MediaInfo | null = null;
  let activeTab: TabKey = 'video';
  let selectedFormatId: string | null = null;
  let selectedQuality = 'best';
  let container: 'mp4' | 'mkv' | 'webm' = 'mp4';
  let codecPref: 'compatible' | 'best' = 'compatible';
  let audioFormat: 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav' = 'mp3';
  let audioBitrate = 320;
  let imageFormat: 'original' | 'jpg' | 'png' | 'webp' = 'original';
  let selectedItems = new Set<number>();
  let clipStart = ctx.currentTime ?? 0;
  let clipEnd = (ctx.currentTime ?? 0) + 30;
  let selectedSubLang = '';
  let embedSubs = false;
  let subFormat: 'srt' | 'vtt' = 'srt';
  let sponsorAction: 'none' | 'remove' | 'mark' = 'none';
  let slideshowToVideo = false;
  let gifConvert = false;
  let activeCookiesRef: string | null = null;
  let submitting = false;

  const cleanup = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('mousedown', onOutsideClick, true);
    host.remove();
  };
  activePopoverCleanup = cleanup;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeActivePopover();
    }
  };
  const onOutsideClick = (e: MouseEvent) => {
    const path = e.composedPath();
    if (!path.includes(host) && !path.includes(ctx.anchor)) {
      closeActivePopover();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('mousedown', onOutsideClick, true);

  const renderSkeleton = () => {
    pop.innerHTML = `
      <div class="sk-head">
        <div style="flex:1">
          <div class="sk-skeleton" style="height:18px;width:78%"></div>
          <div class="sk-skeleton" style="height:12px;width:45%;margin-top:8px"></div>
        </div>
        <button class="sk-close" type="button" aria-label="Kapat">×</button>
      </div>
      <div class="sk-body">
        <div class="sk-skeleton"></div>
        <div class="sk-skeleton"></div>
        <div class="sk-skeleton"></div>
      </div>
    `;
    pop.querySelector('.sk-close')?.addEventListener('click', closeActivePopover);
  };

  const renderConsent = (domain: string, reason: string) => {
    pop.innerHTML = `
      <div class="sk-head">
        <div>
          <h3 class="sk-title">Oturum onayı gerekiyor</h3>
          <div class="sk-meta">${domain} · ${reason}</div>
        </div>
        <button class="sk-close" type="button" aria-label="Kapat">×</button>
      </div>
      <div class="sk-body">
        <p style="margin:0;font-size:13px;line-height:1.5">
          Bu indirme için <strong>${domain}</strong> oturumun kullanılsın mı?
          Çerezler yalnızca bu alan adı için geçici dosyaya yazılır ve iş bitince silinir.
        </p>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px">
          <button class="sk-primary" data-consent="once" type="button">Bir kez kullan</button>
          <button class="sk-secondary" data-consent="always" type="button">Bu site için her zaman</button>
          <button class="sk-secondary" data-consent="no" type="button">Hayır</button>
        </div>
      </div>
    `;
    pop.querySelector('.sk-close')?.addEventListener('click', closeActivePopover);
    pop.querySelector('[data-consent="no"]')?.addEventListener('click', closeActivePopover);
    const handleChoice = async (choice: 'once' | 'always') => {
      renderSkeleton();
      const ref = await ctx.requestCookieConsent(domain, choice);
      if (!ref) {
        renderError('Çerezler alınamadı veya izin reddedildi.');
        return;
      }
      activeCookiesRef = ref;
      await loadInfo(ref);
    };
    pop.querySelector('[data-consent="once"]')?.addEventListener('click', () => handleChoice('once'));
    pop.querySelector('[data-consent="always"]')?.addEventListener('click', () => handleChoice('always'));
  };

  const renderError = (msg: string) => {
    pop.innerHTML = `
      <div class="sk-head">
        <div>
          <h3 class="sk-title">Bilgi alınamadı</h3>
          <div class="sk-meta">${ctx.platform}</div>
        </div>
        <button class="sk-close" type="button" aria-label="Kapat">×</button>
      </div>
      <div class="sk-body">
        <div class="sk-warn">${msg}</div>
      </div>
      <div class="sk-foot">
        <button class="sk-secondary" type="button" id="sk-retry">Tekrar dene</button>
        <button class="sk-primary" type="button" id="sk-fallback-dl">Varsayılanla indir</button>
      </div>
    `;
    pop.querySelector('.sk-close')?.addEventListener('click', closeActivePopover);
    pop.querySelector('#sk-retry')?.addEventListener('click', () => loadInfo(activeCookiesRef));
    pop.querySelector('#sk-fallback-dl')?.addEventListener('click', async () => {
      await ctx.onSubmitDownload({ mode: 'best' }, undefined, activeCookiesRef);
      closeActivePopover();
    });
  };

  const availableTabs = (m: MediaInfo): { key: TabKey; label: string }[] => {
    const tabs: { key: TabKey; label: string }[] = [];
    if (m.formats.length > 0 || m.mediaType === 'video' || m.mediaType === 'mixed') {
      tabs.push({ key: 'video', label: 'Video' });
    }
    if (m.audioFormats.length > 0 || m.mediaType === 'video' || m.mediaType === 'audio') {
      tabs.push({ key: 'audio', label: 'Ses' });
    }
    if (m.mediaType === 'image' || m.mediaType === 'mixed' || m.items.some((i) => i.mediaType === 'image')) {
      tabs.push({ key: 'image', label: 'Görsel' });
    }
    if (m.thumbnails.length > 0) {
      tabs.push({ key: 'thumbnail', label: 'Kapak' });
    }
    if (m.subtitles.length > 0) {
      tabs.push({ key: 'subtitle', label: 'Altyazı' });
    }
    if (m.duration && m.duration > 3) {
      tabs.push({ key: 'clip', label: 'Klip' });
    }
    if (m.items.length > 1 || m.mediaType === 'playlist') {
      tabs.push({ key: 'playlist', label: `Liste (${m.items.length})` });
    }
    if (tabs.length === 0) tabs.push({ key: 'video', label: 'Video' });
    return tabs;
  };

  const renderMain = () => {
    if (!info) return;
    const m = info;
    const tabs = availableTabs(m);
    if (!tabs.some((t) => t.key === activeTab)) {
      activeTab = tabs[0]!.key;
    }

    const tabsHtml = tabs
      .map(
        (t) =>
          `<button class="sk-tab" role="tab" type="button" data-tab="${t.key}" aria-selected="${t.key === activeTab}">${t.label}</button>`,
      )
      .join('');

    let bodyHtml = '';
    if (m.watermarkWarning) {
      bodyHtml += `<div class="sk-warn">${m.watermarkWarning}</div>`;
    }

    if (activeTab === 'video') {
      const list = visibleFormats(m.formats, codecPref);
      bodyHtml += `
        <div class="sk-row">
          <label class="sk-label">Kapsayıcı</label>
          <select class="sk-select" id="sk-container" style="width:110px">
            <option value="mp4" ${container === 'mp4' ? 'selected' : ''}>MP4</option>
            <option value="mkv" ${container === 'mkv' ? 'selected' : ''}>MKV</option>
            <option value="webm" ${container === 'webm' ? 'selected' : ''}>WebM</option>
          </select>
          <select class="sk-select" id="sk-codec" style="width:155px">
            <option value="compatible" ${codecPref === 'compatible' ? 'selected' : ''}>Uyumlu (H.264)</option>
            <option value="best" ${codecPref === 'best' ? 'selected' : ''}>En iyi (AV1/VP9)</option>
          </select>
        </div>
        <div class="sk-list">
          ${list
            .slice(0, 10)
            .map((f) => {
              const sel = selectedFormatId === f.formatId;
              const tags = [
                f.fps && f.fps >= 50 ? `${Math.round(f.fps)}fps` : '',
                f.hdr ? 'HDR' : '',
                f.codecGroup !== 'compatible' ? codecTag(f) : '',
                f.watermarked ? 'Filigran' : '',
              ]
                .filter(Boolean)
                .map((x) => `<span class="sk-tag">${x}</span>`)
                .join('');
              return `<button type="button" class="sk-option" data-fmt="${f.formatId}" data-q="${f.label}" data-selected="${sel}">
                <span><strong>${f.label}</strong>${tags}</span>
                <span class="sk-label">${formatSize(f.filesizeApprox)}</span>
              </button>`;
            })
            .join('') || `<div class="sk-label">En iyi mevcut kalite otomatik seçilecek.</div>`}
        </div>
      `;
      if (m.platform === 'youtube') {
        bodyHtml += `
          <div class="sk-row">
            <label class="sk-label">Sponsor bölümleri</label>
            <select class="sk-select" id="sk-sb" style="width:170px">
              <option value="none" ${sponsorAction === 'none' ? 'selected' : ''}>Dokunma</option>
              <option value="remove" ${sponsorAction === 'remove' ? 'selected' : ''}>İndirirken kes</option>
              <option value="mark" ${sponsorAction === 'mark' ? 'selected' : ''}>Bölüm olarak işaretle</option>
            </select>
          </div>
        `;
      }
      if (m.platform === 'x') {
        bodyHtml += `
          <label class="sk-row" style="font-size:12.5px;cursor:pointer">
            <span>GIF olarak dönüştür (.gif)</span>
            <input type="checkbox" id="sk-gif" ${gifConvert ? 'checked' : ''} />
          </label>
        `;
      }
    } else if (activeTab === 'audio') {
      bodyHtml += `
        <div class="sk-row">
          <label class="sk-label">Ses formatı</label>
          <select class="sk-select" id="sk-afmt" style="width:140px">
            <option value="mp3" ${audioFormat === 'mp3' ? 'selected' : ''}>MP3</option>
            <option value="m4a" ${audioFormat === 'm4a' ? 'selected' : ''}>M4A</option>
            <option value="opus" ${audioFormat === 'opus' ? 'selected' : ''}>Opus</option>
            <option value="flac" ${audioFormat === 'flac' ? 'selected' : ''}>FLAC</option>
            <option value="wav" ${audioFormat === 'wav' ? 'selected' : ''}>WAV</option>
          </select>
        </div>
        ${
          audioFormat === 'mp3'
            ? `<div class="sk-row">
                <label class="sk-label">Bit hızı</label>
                <select class="sk-select" id="sk-abr" style="width:140px">
                  <option value="320" ${audioBitrate === 320 ? 'selected' : ''}>320 kbps</option>
                  <option value="192" ${audioBitrate === 192 ? 'selected' : ''}>192 kbps</option>
                  <option value="128" ${audioBitrate === 128 ? 'selected' : ''}>128 kbps</option>
                </select>
              </div>`
            : ''
        }
        <div class="sk-label">Kapak görseli ve metadata dosyaya otomatik gömülür.</div>
      `;
    } else if (activeTab === 'image') {
      bodyHtml += `
        <div class="sk-row">
          <label class="sk-label">Görsel biçimi</label>
          <select class="sk-select" id="sk-ifmt" style="width:150px">
            <option value="original" ${imageFormat === 'original' ? 'selected' : ''}>Orijinal</option>
            <option value="jpg" ${imageFormat === 'jpg' ? 'selected' : ''}>JPG</option>
            <option value="png" ${imageFormat === 'png' ? 'selected' : ''}>PNG</option>
            <option value="webp" ${imageFormat === 'webp' ? 'selected' : ''}>WebP</option>
          </select>
        </div>
        ${
          m.platform === 'tiktok'
            ? `<label class="sk-row" style="font-size:12.5px;cursor:pointer">
                <span>Fotoğraf slaytını videoya birleştir</span>
                <input type="checkbox" id="sk-slide" ${slideshowToVideo ? 'checked' : ''} />
              </label>`
            : ''
        }
        ${
          m.items.length > 1
            ? `<div class="sk-row"><span class="sk-label">${m.items.length} öğe bulundu</span>
               <button type="button" class="sk-secondary" id="sk-sel-all">Tümünü seç</button></div>
               <div class="sk-list">${m.items
                 .map(
                   (it) => `<label class="sk-option"><span>#${it.index} ${it.title.slice(0, 34)}</span>
                   <input type="checkbox" data-item="${it.index}" ${selectedItems.has(it.index) ? 'checked' : ''} /></label>`,
                 )
                 .join('')}</div>`
            : ''
        }
      `;
    } else if (activeTab === 'thumbnail') {
      const best = m.thumbnails[0];
      bodyHtml += `
        <div class="sk-label">En yüksek çözünürlüklü kapak tek tıkla indirilir${best?.width ? ` (${best.width}×${best.height})` : ''}.</div>
      `;
    } else if (activeTab === 'subtitle') {
      if (!selectedSubLang && m.subtitles[0]) selectedSubLang = m.subtitles[0].lang;
      bodyHtml += `
        <div class="sk-row">
          <label class="sk-label">Dil</label>
          <select class="sk-select" id="sk-sub-lang" style="width:190px">
            ${m.subtitles
              .map(
                (s) =>
                  `<option value="${s.lang}" ${selectedSubLang === s.lang ? 'selected' : ''}>${s.name} (${s.lang})${s.auto ? ' · Otomatik' : ''}</option>`,
              )
              .join('')}
          </select>
        </div>
        <div class="sk-row">
          <label class="sk-label">Biçim</label>
          <select class="sk-select" id="sk-sub-fmt" style="width:120px">
            <option value="srt" ${subFormat === 'srt' ? 'selected' : ''}>SRT</option>
            <option value="vtt" ${subFormat === 'vtt' ? 'selected' : ''}>VTT</option>
          </select>
        </div>
        <label class="sk-row" style="font-size:12.5px;cursor:pointer">
          <span>Videoya gömülü indir</span>
          <input type="checkbox" id="sk-sub-embed" ${embedSubs ? 'checked' : ''} />
        </label>
      `;
    } else if (activeTab === 'clip') {
      const maxDur = Math.floor(m.duration || 60);
      if (clipEnd > maxDur) clipEnd = maxDur;
      bodyHtml += `
        <div class="sk-row">
          <div style="flex:1">
            <label class="sk-label">Başlangıç (sn)</label>
            <input class="sk-input" type="number" id="sk-cstart" min="0" max="${maxDur}" value="${clipStart}" />
          </div>
          <div style="flex:1">
            <label class="sk-label">Bitiş (sn)</label>
            <input class="sk-input" type="number" id="sk-cend" min="1" max="${maxDur}" value="${clipEnd}" />
          </div>
        </div>
        <div class="sk-label">Aralık: ${formatTime(clipStart)} – ${formatTime(clipEnd)} / ${formatTime(maxDur)}</div>
      `;
    } else if (activeTab === 'playlist') {
      bodyHtml += `
        <div class="sk-label">Öğe aralığı (ör. 1-10 veya seçili öğeler). Daha önce indirilenler arşivden atlanır.</div>
        <div class="sk-list">
          ${m.items
            .slice(0, 30)
            .map(
              (it) => `<label class="sk-option"><span>${it.index}. ${it.title.slice(0, 36)}</span>
              <input type="checkbox" data-item="${it.index}" ${selectedItems.has(it.index) ? 'checked' : ''} /></label>`,
            )
            .join('')}
        </div>
      `;
    }

    pop.innerHTML = `
      <div class="sk-head">
        <div style="min-width:0;flex:1">
          <h3 class="sk-title">${m.title}</h3>
          <div class="sk-meta">${m.platform}${m.uploader ? ` · ${m.uploader}` : ''}${m.duration ? ` · ${formatTime(m.duration)}` : ''} · ${m.engine}</div>
        </div>
        <button class="sk-close" type="button" aria-label="Kapat">×</button>
      </div>
      <div class="sk-tabs" role="tablist">${tabsHtml}</div>
      <div class="sk-body">${bodyHtml}</div>
      <div class="sk-foot">
        <button class="sk-primary" type="button" id="sk-submit" ${submitting ? 'disabled' : ''}>
          ${submitting ? 'Kuyruğa ekleniyor…' : 'İndir'}
        </button>
      </div>
    `;

    pop.querySelector('.sk-close')?.addEventListener('click', closeActivePopover);

    const tabBtns = Array.from(pop.querySelectorAll<HTMLButtonElement>('.sk-tab'));
    tabBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab as TabKey;
        renderMain();
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') {
          const next = tabBtns[(idx + 1) % tabBtns.length];
          next?.focus();
          next?.click();
        } else if (e.key === 'ArrowLeft') {
          const prev = tabBtns[(idx - 1 + tabBtns.length) % tabBtns.length];
          prev?.focus();
          prev?.click();
        }
      });
    });

    pop.querySelector('#sk-container')?.addEventListener('change', (e) => {
      container = (e.target as HTMLSelectElement).value as 'mp4' | 'mkv' | 'webm';
    });
    pop.querySelector('#sk-codec')?.addEventListener('change', (e) => {
      codecPref = (e.target as HTMLSelectElement).value as 'compatible' | 'best';
      if (info) {
        // Keep the chosen resolution, picking that resolution's format for the new codec choice.
        const list = visibleFormats(info.formats, codecPref);
        const prevHeight = info.formats.find((x) => x.formatId === selectedFormatId)?.height;
        const next = list.find((x) => x.height === prevHeight) || list[0];
        if (next) {
          selectedFormatId = next.formatId;
          selectedQuality = next.label;
        }
      }
      renderMain();
    });
    pop.querySelector('#sk-sb')?.addEventListener('change', (e) => {
      sponsorAction = (e.target as HTMLSelectElement).value as 'none' | 'remove' | 'mark';
    });
    pop.querySelector('#sk-gif')?.addEventListener('change', (e) => {
      gifConvert = (e.target as HTMLInputElement).checked;
    });
    pop.querySelector('#sk-afmt')?.addEventListener('change', (e) => {
      audioFormat = (e.target as HTMLSelectElement).value as typeof audioFormat;
      renderMain();
    });
    pop.querySelector('#sk-abr')?.addEventListener('change', (e) => {
      audioBitrate = Number((e.target as HTMLSelectElement).value);
    });
    pop.querySelector('#sk-ifmt')?.addEventListener('change', (e) => {
      imageFormat = (e.target as HTMLSelectElement).value as typeof imageFormat;
    });
    pop.querySelector('#sk-slide')?.addEventListener('change', (e) => {
      slideshowToVideo = (e.target as HTMLInputElement).checked;
    });
    pop.querySelector('#sk-sub-lang')?.addEventListener('change', (e) => {
      selectedSubLang = (e.target as HTMLSelectElement).value;
    });
    pop.querySelector('#sk-sub-fmt')?.addEventListener('change', (e) => {
      subFormat = (e.target as HTMLSelectElement).value as 'srt' | 'vtt';
    });
    pop.querySelector('#sk-sub-embed')?.addEventListener('change', (e) => {
      embedSubs = (e.target as HTMLInputElement).checked;
    });
    pop.querySelector('#sk-cstart')?.addEventListener('input', (e) => {
      clipStart = Number((e.target as HTMLInputElement).value);
    });
    pop.querySelector('#sk-cend')?.addEventListener('input', (e) => {
      clipEnd = Number((e.target as HTMLInputElement).value);
    });

    pop.querySelectorAll<HTMLButtonElement>('[data-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedFormatId = btn.dataset.fmt || null;
        selectedQuality = btn.dataset.q || 'best';
        renderMain();
      });
    });

    pop.querySelectorAll<HTMLInputElement>('[data-item]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.item);
        if (cb.checked) selectedItems.add(idx);
        else selectedItems.delete(idx);
      });
    });

    pop.querySelector('#sk-sel-all')?.addEventListener('click', () => {
      m.items.forEach((it) => selectedItems.add(it.index));
      renderMain();
    });

    pop.querySelector('#sk-submit')?.addEventListener('click', async () => {
      if (submitting) return;
      submitting = true;
      renderMain();

      const opts: DownloadOptions = {
        mode: activeTab === 'playlist' ? 'best' : activeTab === 'clip' ? 'video' : activeTab,
        quality: selectedQuality,
        formatId: activeTab === 'video' ? selectedFormatId : null,
        container,
        codecPreference: codecPref,
        audioFormat,
        audioBitrate,
        imageFormat,
        embedMetadata: true,
        embedThumbnail: true,
        subtitles: activeTab === 'subtitle' && selectedSubLang ? [selectedSubLang] : [],
        autoSubtitles: activeTab === 'subtitle' && Boolean(m.subtitles.find((s) => s.lang === selectedSubLang)?.auto),
        embedSubtitles: embedSubs,
        subtitleFormat: subFormat,
        clipStart: activeTab === 'clip' ? clipStart : null,
        clipEnd: activeTab === 'clip' ? clipEnd : null,
        sponsorblockAction: sponsorAction,
        slideshowToVideo,
        gifConvert,
        useArchive: true,
      };
      if (activeTab === 'subtitle' && embedSubs) {
        opts.mode = 'video';
      }

      const itemsArg = selectedItems.size > 0 ? Array.from(selectedItems).sort((a, b) => a - b) : undefined;
      try {
        await ctx.onSubmitDownload(opts, itemsArg, activeCookiesRef);
        closeActivePopover();
      } catch (err) {
        submitting = false;
        renderError(err instanceof Error ? err.message : String(err));
      }
    });
  };

  const loadInfo = async (cookiesRef?: string | null) => {
    renderSkeleton();
    try {
      const res = await ctx.fetchInfo(cookiesRef);
      if (res.requiresAuth && res.domain) {
        renderConsent(res.domain, res.authReason || 'giriş gerekli');
        return;
      }
      info = res;
      const top = visibleFormats(res.formats, codecPref)[0];
      if (top) {
        // Highest resolution first (the list is sorted best-first by the service).
        selectedFormatId = top.formatId;
        selectedQuality = top.label;
      }
      if (res.mediaType === 'audio') activeTab = 'audio';
      else if (res.mediaType === 'image') activeTab = 'image';
      else if (res.mediaType === 'playlist') activeTab = 'playlist';
      else activeTab = 'video';
      res.items.forEach((it) => selectedItems.add(it.index));
      renderMain();
    } catch (err) {
      renderError(err instanceof Error ? err.message : String(err));
    }
  };

  requestAnimationFrame(() => {
    pop.dataset.open = 'true';
  });

  void loadInfo();
}
