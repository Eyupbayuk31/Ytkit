export interface EngineVersion {
  installed: boolean;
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
  downloadDir: string;
  filenameTemplate: string;
  maxConcurrent: number;
  rateLimitBps: number | null;
  autoStart: boolean;
  clipboardWatch: boolean;
  hoverButtonEnabled: boolean;
  hoverButtonDisabledDomains: string[];
  useArchive: boolean;
  profileRateLimitDelaySec: number;
  presets: Record<string, Record<string, unknown>>;
  sponsorblock: Record<string, string>;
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
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('X-SaveKit-Token', token);
  }
  const resp = await fetch(path, { ...init, headers });
  if (!resp.ok) {
    const text = await resp.text().catch(() => resp.statusText);
    throw new Error(text || `HTTP ${resp.status}`);
  }
  return (await resp.json()) as T;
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
    socket.onopen = () => onStateChange(true);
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

  open();
  return () => {
    active = false;
    if (retryTimer) window.clearTimeout(retryTimer);
    socket?.close();
  };
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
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
  return m > 0 ? `${m}dk ${s}sn` : `${s}sn`;
}
