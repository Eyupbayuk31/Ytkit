export type SponsorCategory =
  | 'sponsor'
  | 'selfpromo'
  | 'interaction'
  | 'intro'
  | 'outro'
  | 'preview'
  | 'filler'
  | 'music_offtopic';

export type SkipBehavior = 'auto' | 'button' | 'off';

export type SponsorBlockConfig = Record<SponsorCategory, SkipBehavior>;

export interface SponsorSegment {
  UUID: string;
  category: SponsorCategory;
  segment: [number, number];
  actionType?: string;
}

export interface SponsorStats {
  savedSeconds: number;
  skippedCount: number;
}

export const SPONSORBLOCK_ATTRIBUTION =
  'Sponsor segment verileri SponsorBlock (sponsor.ajay.app) tarafından CC BY-NC-SA 4.0 lisansı ile sağlanmaktadır.';

export const DEFAULT_SPONSORBLOCK_CONFIG: SponsorBlockConfig = {
  sponsor: 'auto',
  selfpromo: 'button',
  interaction: 'button',
  intro: 'off',
  outro: 'off',
  preview: 'off',
  filler: 'off',
  music_offtopic: 'off',
};

export const CATEGORY_LABELS: Record<SponsorCategory, { label: string; color: string }> = {
  sponsor: { label: 'Sponsor', color: '#00d400' },
  selfpromo: { label: 'Kendi tanıtımı', color: '#eab308' },
  interaction: { label: 'Hatırlatma (Abone/Beğen)', color: '#c026d3' },
  intro: { label: 'Giriş', color: '#06b6d4' },
  outro: { label: 'Kapanış', color: '#3b82f6' },
  preview: { label: 'Önizleme', color: '#2563eb' },
  filler: { label: 'Dolgu', color: '#7c3aed' },
  music_offtopic: { label: 'Müzik dışı bölüm', color: '#f97316' },
};

const ALL_CATEGORIES = Object.keys(CATEGORY_LABELS) as SponsorCategory[];
const CACHE_TTL_MS = 30 * 60 * 1000;
const segmentCache = new Map<string, { expiresAt: number; segments: SponsorSegment[] }>();

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function fetchSponsorSegments(
  videoId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SponsorSegment[]> {
  const cached = segmentCache.get(videoId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.segments;
  }

  const hash = await sha256Hex(videoId);
  const prefix = hash.slice(0, 4);
  const params = new URLSearchParams({
    categories: JSON.stringify(ALL_CATEGORIES),
  });
  const url = `https://sponsor.ajay.app/api/skipSegments/${prefix}?${params.toString()}`;

  const resp = await fetchImpl(url);
  if (resp.status === 404) {
    segmentCache.set(videoId, { expiresAt: Date.now() + CACHE_TTL_MS, segments: [] });
    return [];
  }
  if (!resp.ok) {
    throw new Error(`SponsorBlock HTTP ${resp.status}`);
  }

  const videos = (await resp.json()) as Array<{ videoID: string; segments: SponsorSegment[] }>;
  const match = videos.find((v) => v.videoID === videoId);
  const segments = (match?.segments || []).filter(
    (s) => Array.isArray(s.segment) && s.segment.length === 2 && s.segment[1] > s.segment[0],
  );
  segmentCache.set(videoId, { expiresAt: Date.now() + CACHE_TTL_MS, segments });
  return segments;
}

export function clearSponsorCache(): void {
  segmentCache.clear();
}

const TOAST_CSS = `
:host {
  all: initial;
  position: absolute;
  right: 16px;
  bottom: 72px;
  z-index: 60;
  pointer-events: auto;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
}
.sk-sb-pill {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 9px 13px;
  border-radius: 10px;
  background: rgba(20, 20, 23, 0.90);
  color: #f4f4f0;
  border: 1px solid rgba(255, 255, 255, 0.14);
  font-size: 13px;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.35);
  transition: opacity 180ms cubic-bezier(0.23, 1, 0.32, 1), transform 180ms cubic-bezier(0.23, 1, 0.32, 1);
}
.sk-sb-btn {
  border: none;
  background: #0f766e;
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  padding: 5px 10px;
  border-radius: 7px;
  cursor: pointer;
}
.sk-sb-btn:active { transform: scale(0.97); }
.sk-sb-ghost {
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: transparent;
  color: #f4f4f0;
  font-size: 12px;
  padding: 4px 9px;
  border-radius: 7px;
  cursor: pointer;
}
@media (prefers-reduced-motion: reduce) {
  .sk-sb-pill { transition: none; }
}
`;

export class YouTubeSponsorSkipper {
  private config: SponsorBlockConfig = { ...DEFAULT_SPONSORBLOCK_CONFIG };
  private currentVideoId: string | null = null;
  private segments: SponsorSegment[] = [];
  private skippedOnce = new Set<string>();
  private undoneIds = new Set<string>();
  private videoEl: HTMLVideoElement | null = null;
  private toastHost: HTMLElement | null = null;
  private toastTimer: number | null = null;
  private activeManualUuid: string | null = null;
  private onTimeUpdateBound = () => this.onTimeUpdate();

  async start(): Promise<void> {
    if (!location.hostname.includes('youtube.com')) return;
    await this.loadConfig();
    this.attachForCurrentVideo();
    window.addEventListener('yt-navigate-finish', () => this.attachForCurrentVideo());
    window.addEventListener('popstate', () => this.attachForCurrentVideo());
  }

  private async loadConfig(): Promise<void> {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    const res = await chrome.storage.local.get(['sponsorblockConfig']);
    if (res.sponsorblockConfig) {
      this.config = { ...DEFAULT_SPONSORBLOCK_CONFIG, ...(res.sponsorblockConfig as Partial<SponsorBlockConfig>) };
    }
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.sponsorblockConfig?.newValue) {
        this.config = {
          ...DEFAULT_SPONSORBLOCK_CONFIG,
          ...(changes.sponsorblockConfig.newValue as Partial<SponsorBlockConfig>),
        };
        this.renderProgressMarkers();
      }
    });
  }

  private getVideoId(): string | null {
    const url = new URL(location.href);
    if (url.pathname === '/watch') return url.searchParams.get('v');
    if (url.pathname.startsWith('/shorts/')) return url.pathname.split('/')[2] || null;
    return null;
  }

  async attachForCurrentVideo(): Promise<void> {
    const videoId = this.getVideoId();
    if (!videoId || videoId === this.currentVideoId) return;

    this.currentVideoId = videoId;
    this.segments = [];
    this.skippedOnce.clear();
    this.undoneIds.clear();
    this.activeManualUuid = null;
    this.clearToast();
    this.clearMarkers();

    try {
      this.segments = await fetchSponsorSegments(videoId);
    } catch {
      this.segments = [];
    }

    const video = document.querySelector<HTMLVideoElement>('video.html5-main-video, video');
    if (this.videoEl && this.videoEl !== video) {
      this.videoEl.removeEventListener('timeupdate', this.onTimeUpdateBound);
    }
    if (video) {
      this.videoEl = video;
      video.addEventListener('timeupdate', this.onTimeUpdateBound);
      video.addEventListener('loadedmetadata', () => this.renderProgressMarkers(), { once: true });
      this.renderProgressMarkers();
    }
  }

  private recordSavedTime(seconds: number): void {
    if (seconds <= 0 || typeof chrome === 'undefined' || !chrome.storage?.local) return;
    chrome.storage.local.get(['sponsorblockStats'], (res) => {
      const prev = (res.sponsorblockStats as SponsorStats) || { savedSeconds: 0, skippedCount: 0 };
      const next: SponsorStats = {
        savedSeconds: Math.round((prev.savedSeconds + seconds) * 10) / 10,
        skippedCount: prev.skippedCount + 1,
      };
      void chrome.storage.local.set({ sponsorblockStats: next });
    });
  }

  private onTimeUpdate(): void {
    const video = this.videoEl;
    if (!video || !this.segments.length) return;
    const now = video.currentTime;

    for (const seg of this.segments) {
      const mode = this.config[seg.category] || 'off';
      if (mode === 'off') continue;
      if (this.undoneIds.has(seg.UUID)) continue;

      const [start, end] = seg.segment;
      if (now >= start && now < end - 0.35) {
        if (mode === 'auto' && !this.skippedOnce.has(seg.UUID)) {
          this.skippedOnce.add(seg.UUID);
          const saved = Math.max(0, end - now);
          video.currentTime = end;
          this.recordSavedTime(saved);
          const meta = CATEGORY_LABELS[seg.category];
          this.showToast(`${meta.label} atlandı`, 'Geri al', () => {
            this.undoneIds.add(seg.UUID);
            video.currentTime = start;
            this.clearToast();
          });
          return;
        }
        if (mode === 'button' && this.activeManualUuid !== seg.UUID) {
          this.activeManualUuid = seg.UUID;
          const meta = CATEGORY_LABELS[seg.category];
          this.showToast(`${meta.label} bölümü`, 'Atla', () => {
            this.skippedOnce.add(seg.UUID);
            const saved = Math.max(0, end - video.currentTime);
            video.currentTime = end;
            this.recordSavedTime(saved);
            this.clearToast();
          });
          return;
        }
      }
    }
  }

  private clearMarkers(): void {
    document.querySelectorAll('.savekit-sb-marker').forEach((el) => el.remove());
  }

  renderProgressMarkers(): void {
    this.clearMarkers();
    const video = this.videoEl;
    const bar = document.querySelector<HTMLElement>('.ytp-progress-list');
    if (!video || !bar || !video.duration || !Number.isFinite(video.duration)) return;

    for (const seg of this.segments) {
      const mode = this.config[seg.category] || 'off';
      if (mode === 'off') continue;
      const [start, end] = seg.segment;
      const leftPct = Math.max(0, Math.min(100, (start / video.duration) * 100));
      const widthPct = Math.max(0.4, Math.min(100 - leftPct, ((end - start) / video.duration) * 100));
      const marker = document.createElement('div');
      marker.className = 'savekit-sb-marker';
      marker.title = `SaveKit SponsorBlock: ${CATEGORY_LABELS[seg.category].label}`;
      marker.style.cssText = `
        position: absolute;
        top: 0;
        bottom: 0;
        left: ${leftPct}%;
        width: ${widthPct}%;
        background: ${CATEGORY_LABELS[seg.category].color};
        opacity: 0.72;
        pointer-events: none;
        z-index: 35;
      `;
      bar.appendChild(marker);
    }
  }

  private clearToast(): void {
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastHost?.remove();
    this.toastHost = null;
  }

  private showToast(text: string, actionLabel: string, onAction: () => void): void {
    this.clearToast();
    const player = document.querySelector<HTMLElement>('.html5-video-player') || document.body;
    const host = document.createElement('div');
    host.className = 'savekit-sb-toast';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = TOAST_CSS;
    shadow.appendChild(style);

    const pill = document.createElement('div');
    pill.className = 'sk-sb-pill';
    pill.innerHTML = `<span>${text}</span>`;

    const actBtn = document.createElement('button');
    actBtn.type = 'button';
    actBtn.className = actionLabel === 'Geri al' ? 'sk-sb-ghost' : 'sk-sb-btn';
    actBtn.textContent = actionLabel;
    actBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onAction();
    });
    pill.appendChild(actBtn);
    shadow.appendChild(pill);
    player.appendChild(host);
    this.toastHost = host;
    this.toastTimer = window.setTimeout(() => this.clearToast(), 5000);
  }
}
