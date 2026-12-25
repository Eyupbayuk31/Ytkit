import { formatDecimal } from './i18n';

export interface EngineVersion {
  /** Missing on the "jsRuntime" entry, which reports `usable` instead. */
  installed?: boolean;
  usable?: boolean;
  name?: string;
  version: string | null;
  path?: string | null;
}

export interface PlatformHealthItem {
  status: 'green' | 'yellow' | 'red' | 'unknown';
  checkedAt: string | null;
  latencyMs: number | null;
  message: string | null;
}

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
  uptimeSeconds: number;
  engines: Record<string, EngineVersion>;
  platforms: Record<string, PlatformHealthItem>;
  queue: {
    active: number;
    queued: number;
    paused: number;
    completed: number;
    failed: number;
  };
}

export interface JobRecord {
  id: string;
  url: string;
  platform: string;
  title: string | null;
  uploader: string | null;
  mediaType: string | null;
  engine: string | null;
  engineAttempts: Array<{ engine: string; ok: boolean; error: string | null }>;
  status: string;
  stage: string;
  progress: number;
  downloadedBytes: number | null;
  totalBytes: number | null;
  speedBps: number | null;
  etaSeconds: number | null;
  outputPath: string | null;
  outputFiles: string[];
  fileExists: boolean | null;
  error: string | null;
  watermarkWarning: string | null;
  priority?: number;
  attempts?: number;
  scheduledAt?: string | null;
  retryAt?: string | null;
  errorCategory?: string | null;
  queueOrder?: number;
  requiresCookies?: boolean;
  source?: 'panel' | 'extension' | 'clipboard' | 'subscription' | 'cli' | 'import' | 'api' | string;
  subscriptionId?: string | null;
  parentId?: string | null;
  mediaId?: string | null;
  duration?: number | null;
  thumbnailUrl?: string | null;
  fileHash?: string | null;
  tags?: string[];
  /** Download options the job was created with. */
  options?: Record<string, unknown>;
  /** Which half is coming down when picture and sound arrive separately; live events only. */
  stream?: 'video' | 'audio' | null;
  appliedRule?: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface SitePermission {
  domain: string;
  policy: 'always' | 'deny';
  updatedAt: string;
}

export interface AdapterReport {
  platform: string;
  status: 'ok' | 'degraded';
  url: string | null;
  reason: string | null;
  reportedAt: string;
}

export interface UserSettings {
  settingsVersion?: number;
  downloadDir: string;
  filenameTemplate: string;
  onConflict?: 'rename' | 'skip' | 'overwrite';
  stripEmoji?: boolean;
  rules?: Array<{
    id?: string | null;
    name: string;
    enabled: boolean;
    condition: {
      platform?: string | null;
      mediaType?: string | null;
      uploader?: string | null;
      durationGt?: number | null;
      durationLt?: number | null;
      titleMatches?: string | null;
      source?: string | null;
    };
    action: {
      folder?: string | null;
      template?: string | null;
      preset?: string | null;
      postProcess?: string[];
      tags?: string[];
    };
  }>;
  maxConcurrent: number;
  rateLimitBps: number | null;
  autoStart: boolean;
  clipboardWatch: boolean;
  clipboardAction?: 'notify' | 'queue' | 'panel';
  hoverButtonEnabled: boolean;
  hoverButtonDisabledDomains: string[];
  /** Desktop toasts: also failures | completed only | off */
  notifications?: 'all' | 'completed' | 'off';
  useArchive: boolean;
  playlistAsChildJobs?: boolean;
  storageQuotaGb?: number | null;
  autoCleanupDays?: number | null;
  historyRetentionDays?: number | null;
  hwaccel?: 'auto' | 'off';
  fragmentConcurrency?: number;
  externalDownloader?: 'none' | 'aria2c';
  language?: 'auto' | 'tr' | 'en';
  experimentalTranscription?: boolean;
  appUpdates?: 'notify' | 'auto' | 'off';
  engineUpdates?: 'auto' | 'notify' | 'off';
  engineChannel?: 'stable' | 'nightly';
  skipAutoUpdateOnMetered?: boolean;
  profileRateLimitDelaySec: number;
  resumeInterruptedOnStart?: boolean;
  retry?: {
    maxAttempts: number;
    backoffBaseSec: number;
    backoffMaxSec: number;
    rateLimitThreshold: number;
    rateLimitCooldownSec: number;
    categories: Record<string, boolean>;
  };
  quietHours?: {
    enabled: boolean;
    start: string;
    end: string;
    mode: 'pause' | 'limit';
    limitBps: number | null;
  };
  activeHours?: {
    enabled: boolean;
    start: string;
    end: string;
  };
  bandwidthSchedule?: Array<{
    id?: string | null;
    name?: string | null;
    enabled: boolean;
    days: number[];
    start: string;
    end: string;
    limitBps: number;
  }>;
  perDomainConcurrency?: Record<string, number>;
  presets: Record<string, Record<string, unknown>>;
  sponsorblock: Record<string, string>;
  /** Shows advanced menus and settings in the panel and extension. Off by default. */
  developerMode?: boolean;
}

export interface UpdatesStatus {
  lastPythonUpdateAt: string | null;
  lastFfmpegUpdateAt: string | null;
  lastStatus: string;
  lastError: string | null;
  rolledBack: boolean;
  running: boolean;
  autostartRegistered: boolean;
  versions: Record<string, string | null>;
}

const TOKEN_STORAGE_KEY = 'savekit_dashboard_token';

export function bootstrapTokenFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('token');
  if (fromQuery) {
    localStorage.setItem(TOKEN_STORAGE_KEY, fromQuery);
    params.delete('token');
    const clean = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${clean ? `?${clean}` : ''}`);
    return fromQuery;
  }
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function saveToken(token: string): void {
  localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
}

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  return (await (await send(path, init)).json()) as T;
}

/** A file from the service (covers, hover clips). */
export async function apiBlob(path: string): Promise<Blob> {
  return (await send(path)).blob();
}

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  // The browser sets the multipart boundary itself for uploads.
  if (!headers.has('Content-Type') && init.body && !(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('X-SaveKit-Token', token);
  }
  const resp = await fetch(path, { ...init, headers });
  if (!resp.ok) {
    const text = await resp.text().catch(() => resp.statusText);
    const fields = extractFieldErrors(text);
    throw new ApiError(resp.status, readableError(text) || `HTTP ${resp.status}`, fields);
  }
  return resp;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}

function extractFieldErrors(text: string): Record<string, string> | undefined {
  try {
    const body = JSON.parse(text) as { fields?: unknown };
    if (body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(body.fields as Record<string, unknown>)) {
        out[k] = String(v);
      }
      return out;
    }
  } catch {
    // not JSON
  }
  return undefined;
}

/** FastAPI returns {"detail": "..."} or {"detail": [{msg}]}; show the human part, not raw JSON. */
function readableError(text: string): string {
  try {
    const body = JSON.parse(text) as { detail?: unknown };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail)) {
      return body.detail.map((d) => (d && typeof d === 'object' && 'msg' in d ? String(d.msg) : String(d))).join(' · ');
    }
  } catch {
    // not JSON
  }
  return text;
}

export interface MediaThumbnail {
  url: string;
  width: number | null;
  height: number | null;
}

export interface MediaFormat {
  formatId: string;
  label: string;
  ext: string;
  width: number | null;
  height: number | null;
  fps: number | null;
  hdr: boolean;
  vcodec: string | null;
  acodec: string | null;
  codecGroup: 'compatible' | 'best' | 'other';
  filesizeApprox: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  watermarked: boolean;
}

export interface MediaAudioFormat {
  formatId: string;
  ext: string;
  abr: number | null;
  acodec: string | null;
  filesizeApprox: number | null;
}

export interface MediaSubtitle {
  lang: string;
  name: string;
  auto: boolean;
  formats: string[];
}

export interface MediaItem {
  index: number;
  id: string | null;
  title: string;
  url: string;
  mediaType: 'video' | 'audio' | 'image' | 'unknown';
  thumbnail: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  ext: string | null;
}

export interface MediaInfo {
  url: string;
  platform: string;
  engine: string;
  mediaType: 'video' | 'audio' | 'image' | 'mixed' | 'playlist';
  title: string;
  uploader: string | null;
  uploadDate: string | null;
  duration: number | null;
  thumbnails: MediaThumbnail[];
  formats: MediaFormat[];
  audioFormats: MediaAudioFormat[];
  subtitles: MediaSubtitle[];
  chapters: Array<{ title: string; startTime: number; endTime: number }>;
  items: MediaItem[];
  requiresAuth: boolean;
  authReason: string | null;
  domain?: string | null;
  watermarkWarning: string | null;
  liveStatus?: 'none' | 'is_live' | 'is_upcoming' | 'post_live' | 'was_live';
  releaseTimestamp?: number | null;
}

export type DownloadMode = 'video' | 'audio' | 'image' | 'thumbnail' | 'subtitle' | 'clip' | 'live' | 'best';

export interface DownloadOptionsInput {
  mode: DownloadMode;
  quality?: string;
  formatId?: string | null;
  container?: 'mp4' | 'mkv' | 'webm';
  codecPreference?: 'compatible' | 'best';
  audioFormat?: 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav';
  audioBitrate?: number;
  imageFormat?: 'original' | 'jpg' | 'png' | 'webp';
  subtitles?: string[];
  autoSubtitles?: boolean;
  embedSubtitles?: boolean;
  subtitleFormat?: 'srt' | 'vtt' | 'ass';
  clipStart?: number | null;
  clipEnd?: number | null;
  splitChapters?: boolean;
  selectedChapters?: number[];
  audioNormalize?: boolean;
  trimSilence?: boolean;
  squareThumbnail?: boolean;
  sponsorblockAction?: 'none' | 'remove' | 'mark';
  sponsorblockCategories?: string[];
  playlistRange?: string | null;
  slideshowToVideo?: boolean;
  liveFromStart?: boolean;
  waitForStart?: boolean;
  maxDurationSec?: number | null;
  splitEveryMin?: number | null;
}

export interface SubscriptionRecord {
  id: string;
  url: string;
  platform: string;
  title: string | null;
  intervalMin: number;
  lastCheckedAt: string | null;
  lastItemId: string | null;
  filters: Record<string, unknown>;
  preset: string | null;
  enabled: boolean;
  createdAt: string;
}

export interface StorageStatus {
  downloadDir: string;
  usedBytes: number;
  fileCount: number;
  storageQuotaGb: number | null;
  quotaBytes: number | null;
  percentUsed: number | null;
  quotaWarning: boolean;
  freeDiskBytes: number | null;
  autoCleanupDays: number | null;
}

export interface ApiTokenRecord {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export function isHttpUrl(text: string): boolean {
  try {
    const u = new URL(text.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatDuration(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Accepts "90", "1:30", "1:02:03". Returns seconds or null when empty/invalid. */
export function parseTimecode(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const parts = t.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export function connectWebSocket(
  token: string,
  onEvent: (event: Record<string, unknown>) => void,
  onStateChange: (connected: boolean) => void,
): () => void {
  let active = true;
  let socket: WebSocket | null = null;
  let retryTimer: number | null = null;

  const open = () => {
    if (!active || !token) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
    socket = new WebSocket(wsUrl);
    socket.onopen = () => {
      onStateChange(true);
      reportFocus();
    };
    socket.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(String(ev.data)) as Record<string, unknown>);
      } catch {
        // ignore malformed message
      }
    };
    socket.onclose = () => {
      onStateChange(false);
      if (active) {
        retryTimer = window.setTimeout(open, 2500);
      }
    };
    socket.onerror = () => {
      socket?.close();
    };
  };

  // Tell the service whether this panel is in front, so it skips duplicate desktop toasts.
  const reportFocus = () => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(document.visibilityState === 'visible' && document.hasFocus() ? 'focus' : 'blur');
    }
  };
  window.addEventListener('focus', reportFocus);
  window.addEventListener('blur', reportFocus);
  document.addEventListener('visibilitychange', reportFocus);

  open();
  return () => {
    window.removeEventListener('focus', reportFocus);
    window.removeEventListener('blur', reportFocus);
    document.removeEventListener('visibilitychange', reportFocus);
    active = false;
    if (retryTimer) window.clearTimeout(retryTimer);
    socket?.close();
  };
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes >= 1024 ** 3) return `${formatDecimal(bytes / 1024 ** 3, 2)} GB`;
  if (bytes >= 1024 ** 2) return `${formatDecimal(bytes / 1024 ** 2, 1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function formatSpeed(bps?: number | null): string {
  if (!bps || bps <= 0) return '—';
  return `${formatBytes(bps)}/sn`;
}

export function formatEta(seconds?: number | null): string {
  if (seconds == null || seconds < 0) return '—';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m > 0 ? `${m} dk ${s} sn` : `${s} sn`;
}

export interface DetectedBrowser {
  id: 'chrome' | 'edge' | 'brave';
  name: string;
  path: string;
}

/** First-run setup wizard state (GET /api/onboarding/status). Timestamps are epoch seconds. */
export interface PairRequest {
  id: string;
  origin: string;
  browser: string | null;
  createdAt: number;
}

export interface OnboardingStatus {
  engines: Record<string, EngineVersion>;
  ffmpegInstalling: boolean;
  extensionDir: string | null;
  browsers: DetectedBrowser[];
  extensionSeenAt: number | null;
  extensionVersion: string | null;
  pairedAt: number | null;
  completedAt: number | null;
  completedDownloads: number;
}

/** Human (Turkish) labels for job statuses. */
export const STATUS_LABELS: Record<string, string> = {
  queued: 'Kuyrukta',
  downloading: 'İndiriliyor',
  recording: 'Kaydediliyor',
  processing: 'İşleniyor',
  paused: 'Duraklatıldı',
  waiting_retry: 'Yeniden denenecek',
  scheduled: 'Zamanlandı',
  needs_auth: 'Oturum gerekli',
  completed: 'Tamamlandı',
  failed: 'Başarısız',
  cancelled: 'İptal edildi',
};
