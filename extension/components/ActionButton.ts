import { AdapterButtonStyle } from '../adapters/types';

export interface ActionButtonController {
  setProgress(percent: number): void;
  setCompleted(): void;
  setIdle(): void;
  setError(): void;
  updateTheme(theme: 'light' | 'dark'): void;
  destroy(): void;
}

const DOWNLOAD_ICON_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 19h14"/></svg>`;
const CHEVRON_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const CHECK_SVG = `<svg class="sk-check" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="sk-check-path" d="M5 12.5 9.5 17 19 7.5"/></svg>`;

const BUTTON_CSS = `
:host {
  all: initial;
  display: inline-flex;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
.sk-wrap {
  --sk-ease: cubic-bezier(0.23, 1, 0.32, 1);
  --sk-accent: #0f766e;
  --sk-bg: rgba(0, 0, 0, 0.05);
  --sk-bg-hover: rgba(0, 0, 0, 0.10);
  --sk-fg: #0f0f0f;
  --sk-border: rgba(0, 0, 0, 0.08);
  position: relative;
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
}
.sk-wrap[data-theme="dark"] {
  --sk-accent: #2dd4bf;
  --sk-bg: rgba(255, 255, 255, 0.10);
  --sk-bg-hover: rgba(255, 255, 255, 0.18);
  --sk-fg: #f1f1f1;
  --sk-border: rgba(255, 255, 255, 0.14);
}
.sk-btn {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: none;
  background: var(--sk-bg);
  color: var(--sk-fg);
  font: 500 14px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  user-select: none;
  transition: background-color 150ms ease, transform 140ms var(--sk-ease), color 150ms ease;
}
.sk-btn:active {
  transform: scale(0.97);
}
.sk-btn:focus-visible {
  outline: 2px solid var(--sk-accent);
  outline-offset: 2px;
}
@media (hover: hover) and (pointer: fine) {
  .sk-btn:hover {
    background: var(--sk-bg-hover);
  }
}
.sk-fill {
  position: absolute;
  inset: 0;
  background: rgba(15, 118, 110, 0.22);
  transform-origin: left center;
  transform: scaleX(0);
  transition: transform 200ms var(--sk-ease);
  pointer-events: none;
}
/* SaveKit's colour on the icon so the button is told apart from the site's own ones. */
.sk-btn-main .sk-content > span:first-child { color: var(--sk-accent); }
.sk-wrap[data-state="error"] .sk-btn-main { color: #b42318; }
.sk-wrap[data-theme="dark"][data-state="error"] .sk-btn-main { color: #f97066; }
.sk-content {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
/* YouTube Pill Split */
.sk-wrap[data-variant="youtube-pill"] .sk-btn-main {
  height: 36px;
  padding: 0 12px 0 14px;
  border-radius: 18px 0 0 18px;
}
.sk-wrap[data-variant="youtube-pill"] .sk-btn-menu {
  height: 36px;
  padding: 0 10px 0 8px;
  border-radius: 0 18px 18px 0;
  border-left: 1px solid var(--sk-border);
}
.sk-wrap[data-variant="youtube-pill"]:not([data-split="true"]) .sk-btn-main {
  border-radius: 18px;
  padding: 0 14px;
}
/* TikTok / Shorts Circular Column */
.sk-wrap[data-variant="tiktok-column"] {
  flex-direction: column;
  gap: 4px;
}
.sk-wrap[data-variant="tiktok-column"] .sk-btn-main {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  padding: 0;
}
.sk-wrap[data-variant="tiktok-column"] .sk-col-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--sk-fg);
  opacity: 0.9;
}
/* Inline Action (Instagram, X, Reddit, Facebook, etc.) */
.sk-wrap[data-variant="inline-action"] .sk-btn-main {
  height: 32px;
  padding: 0 10px;
  border-radius: 999px;
  background: transparent;
  font-size: 13px;
}
@media (hover: hover) and (pointer: fine) {
  .sk-wrap[data-variant="inline-action"] .sk-btn-main:hover {
    background: var(--sk-bg-hover);
  }
}
/* Profile Pill */
.sk-wrap[data-variant="profile-pill"] .sk-btn-main {
  height: 34px;
  padding: 0 14px;
  border-radius: 8px;
  border: 1px solid var(--sk-border);
  font-size: 13px;
}
/* Drawn checkmark on completion */
.sk-check-path {
  stroke-dasharray: 24;
  stroke-dashoffset: 24;
  animation: sk-draw 260ms var(--sk-ease) forwards;
}
.sk-wrap[data-state="done"] .sk-btn-main {
  color: #0f766e;
}
.sk-wrap[data-theme="dark"][data-state="done"] .sk-btn-main {
  color: #5eead4;
}
@keyframes sk-draw {
  to { stroke-dashoffset: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .sk-btn, .sk-fill { transition: none; }
  .sk-check-path { animation: none; stroke-dashoffset: 0; }
}
`;

export function mountActionButton(
  host: HTMLElement,
  style: AdapterButtonStyle,
  handlers: {
    onQuickDownload: (anchor: HTMLElement) => void;
    onOpenMenu: (anchor: HTMLElement) => void;
  },
): ActionButtonController {
  const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '';

  const styleEl = document.createElement('style');
  styleEl.textContent = BUTTON_CSS;
  shadow.appendChild(styleEl);

  const wrap = document.createElement('div');
  wrap.className = 'sk-wrap';
  wrap.dataset.theme = style.theme;
  wrap.dataset.variant = style.variant;
  wrap.dataset.split = String(Boolean(style.split));
  wrap.dataset.state = 'idle';

  const mainBtn = document.createElement('button');
  mainBtn.type = 'button';
  mainBtn.className = 'sk-btn sk-btn-main';
  mainBtn.setAttribute('aria-label', style.label || 'SaveKit ile indir');
  mainBtn.title = style.split ? 'Hızlı indir (varsayılan preset)' : 'SaveKit indirme seçenekleri';

  const fill = document.createElement('span');
  fill.className = 'sk-fill';

  const content = document.createElement('span');
  content.className = 'sk-content';

  const iconSlot = document.createElement('span');
  iconSlot.style.display = 'inline-flex';
  iconSlot.innerHTML = DOWNLOAD_ICON_SVG;
  content.appendChild(iconSlot);

  let textSpan: HTMLSpanElement | null = null;
  if (style.variant !== 'tiktok-column' && style.label) {
    textSpan = document.createElement('span');
    textSpan.textContent = style.label;
    content.appendChild(textSpan);
  }

  mainBtn.appendChild(fill);
  mainBtn.appendChild(content);
  wrap.appendChild(mainBtn);

  if (style.variant === 'tiktok-column' && style.label) {
    const colLabel = document.createElement('span');
    colLabel.className = 'sk-col-label';
    colLabel.textContent = style.label;
    wrap.appendChild(colLabel);
  }

  mainBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (style.split) {
      handlers.onQuickDownload(host);
    } else {
      handlers.onOpenMenu(host);
    }
  });

  if (style.split) {
    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'sk-btn sk-btn-menu';
    menuBtn.setAttribute('aria-label', 'Format ve kalite seçenekleri');
    menuBtn.setAttribute('aria-haspopup', 'dialog');
    menuBtn.innerHTML = CHEVRON_SVG;
    menuBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      handlers.onOpenMenu(host);
    });
    wrap.appendChild(menuBtn);
  }

  shadow.appendChild(wrap);

  return {
    setProgress(percent: number) {
      const clamped = Math.max(0, Math.min(100, percent));
      wrap.dataset.state = 'downloading';
      fill.style.transform = `scaleX(${clamped / 100})`;
      if (textSpan) textSpan.textContent = `${Math.round(clamped)}%`;
    },
    setCompleted() {
      wrap.dataset.state = 'done';
      fill.style.transform = 'scaleX(1)';
      iconSlot.innerHTML = CHECK_SVG;
      if (textSpan) textSpan.textContent = 'İndirildi';
      window.setTimeout(() => {
        wrap.dataset.state = 'idle';
        fill.style.transform = 'scaleX(0)';
        iconSlot.innerHTML = DOWNLOAD_ICON_SVG;
        if (textSpan && style.label) textSpan.textContent = style.label;
      }, 3200);
    },
    setIdle() {
      wrap.dataset.state = 'idle';
      fill.style.transform = 'scaleX(0)';
      iconSlot.innerHTML = DOWNLOAD_ICON_SVG;
      if (textSpan && style.label) textSpan.textContent = style.label;
    },
    setError() {
      wrap.dataset.state = 'error';
      fill.style.transform = 'scaleX(0)';
      if (textSpan) textSpan.textContent = 'Hata';
    },
    updateTheme(theme: 'light' | 'dark') {
      wrap.dataset.theme = theme;
    },
    destroy() {
      host.remove();
    },
  };
}
