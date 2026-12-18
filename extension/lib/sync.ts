/**
 * Shared synchronization, error parsing, port discovery, and session stream helpers (F29).
 * Pure/injectable functions so every behavior is covered by Vitest unit tests.
 */

import type { SkipBehavior, SponsorBlockConfig, SponsorCategory } from './sponsorblock';
import { DetectedStream, JobSummary, UserSettings } from './types';

export const PORT_SCAN_START = 48721;
export const PORT_SCAN_END = 48725;
export const DEFAULT_BASE_URL = `http://127.0.0.1:${PORT_SCAN_START}`;

const VALID_SKIP_BEHAVIORS = new Set<SkipBehavior>(['auto', 'button', 'off']);
const BASE_SPONSORBLOCK_DEFAULTS: SponsorBlockConfig = {
  sponsor: 'auto',
  selfpromo: 'button',
  interaction: 'button',
  intro: 'off',
  outro: 'off',
  preview: 'off',
  filler: 'off',
  music_offtopic: 'off',
};
const SPONSOR_CATEGORIES = Object.keys(BASE_SPONSORBLOCK_DEFAULTS) as SponsorCategory[];

/** F29.5: Extract human-readable detail from FastAPI JSON error responses instead of showing raw JSON. */
export function parseReadableApiError(rawText: string, status: number): string {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return `HTTP ${status}`;
  try {
    const body = JSON.parse(trimmed) as { detail?: unknown; error?: unknown };
    if (typeof body.detail === 'string' && body.detail.trim()) return body.detail.trim();
    if (Array.isArray(body.detail)) {
      const msgs = body.detail
        .map((item) => (item && typeof item === 'object' && 'msg' in item ? String(item.msg) : String(item)))
        .filter(Boolean);
      if (msgs.length) return msgs.join(' · ');
    }
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim();
  } catch {
    // plain text
  }
  return trimmed;
}

/** F29.2: Map service settings.sponsorblock dictionary into strongly-typed SponsorBlockConfig. */
export function mapServiceSponsorBlock(raw: Record<string, string> | undefined | null): SponsorBlockConfig {
  const result: SponsorBlockConfig = { ...BASE_SPONSORBLOCK_DEFAULTS };
  if (!raw || typeof raw !== 'object') return result;
  for (const cat of SPONSOR_CATEGORIES) {
    const val = raw[cat];
    if (typeof val === 'string' && VALID_SKIP_BEHAVIORS.has(val as SkipBehavior)) {
      result[cat] = val as SkipBehavior;
    }
  }
  return result;
}

export interface DownloadResult {
  ok: boolean;
  kind: 'queued' | 'duplicate_active' | 'already_downloaded';
  jobId?: string;
  job?: JobSummary | null;
  filePath?: string | null;
  message?: string;
}

/** F29.5: Interpret /api/download status + JSON body into a structured result. */
export function classifyDownloadResponse(status: number, body: Record<string, unknown>): DownloadResult {
  const job = (body.job as JobSummary | null | undefined) ?? null;
  if (status === 409 && body.reason === 'duplicate_active') {
    return {
      ok: true,
      kind: 'duplicate_active',
      jobId: job?.id,
      job,
      message: typeof body.detail === 'string' ? body.detail : 'Bu bağlantı zaten kuyrukta.',
    };
  }
  if (status === 200 && body.alreadyDownloaded) {
    return {
      ok: true,
      kind: 'already_downloaded',
      jobId: job?.id,
      job,
      filePath: typeof body.filePath === 'string' ? body.filePath : job?.outputPath ?? null,
      message: 'Bu medya daha önce indirildi.',
    };
  }
  return {
    ok: true,
    kind: 'queued',
    jobId: job?.id,
    job,
  };
}

export async function verifyService(base: string, token: string, fetchImpl = fetch): Promise<boolean> {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || !token) return false;
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
  const response = await fetchImpl(base + '/api/extension/proof?nonce=' + nonce, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) return false;
  const { proof } = await response.json();
  if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const signature = Uint8Array.from(proof.match(/../g)!, hex => parseInt(hex, 16));
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode('savekit:' + new URL(base).port + ':' + nonce));
}

export function needsReload(current: string, expected: unknown): expected is string {
  if (typeof expected !== 'string' || ![current, expected].every(v => /^\d{1,5}(\.\d{1,5}){0,3}$/.test(v))) return false;
  const a = current.split('.').map(Number), b = expected.split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const delta = (b[i] ?? 0) - (a[i] ?? 0);
    if (delta) return delta > 0;
  }
  return false;
}

/** F29.6: Scan loopback ports 48721..48725 for a live SaveKit service (`service === 'savekit'`). */
export async function discoverServiceBaseUrl(
  preferredUrl: string,
  fetchImpl: typeof fetch = fetch,
  token = '',
): Promise<string | null> {
  const candidates: string[] = [];
  if (preferredUrl) candidates.push(preferredUrl.replace(/\/$/, ''));
  for (let p = PORT_SCAN_START; p <= PORT_SCAN_END; p++) {
    const url = `http://127.0.0.1:${p}`;
    if (!candidates.includes(url)) candidates.push(url);
  }
  for (const base of candidates) {
    try {
      if (token) {
        if (await verifyService(base, token, fetchImpl)) return base;
        continue;
      }
      const resp = await fetchImpl(`${base}/api/health`, { cache: 'no-store' });
      if (!resp.ok) continue;
      const data = (await resp.json()) as { service?: string };
      if (data?.service === 'savekit') return base;
    } catch {
      // try next port
    }
  }
  return null;
}

export interface SessionStorageLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

/** F29.8: Persist detected streams per tab in chrome.storage.session (survives MV3 worker sleep). */
export class SessionStreamStore {
  private readonly keyPrefix = 'savekitStreams_';
  private readonly memoryFallback = new Map<number, DetectedStream[]>();

  constructor(private readonly storage: SessionStorageLike | undefined, private readonly maxPerTab = 25) {}

  private tabKey(tabId: number): string {
    return `${this.keyPrefix}${tabId}`;
  }

  async list(tabId: number): Promise<DetectedStream[]> {
    if (!this.storage) return this.memoryFallback.get(tabId) || [];
    try {
      const key = this.tabKey(tabId);
      const res = await this.storage.get(key);
      return Array.isArray(res[key]) ? (res[key] as DetectedStream[]) : [];
    } catch {
      return this.memoryFallback.get(tabId) || [];
    }
  }

  async add(tabId: number, stream: DetectedStream): Promise<DetectedStream[]> {
    const current = await this.list(tabId);
    if (current.some((s) => s.url === stream.url)) return current;
    const next = [stream, ...current].slice(0, this.maxPerTab);
    this.memoryFallback.set(tabId, next);
    if (this.storage) {
      try {
        await this.storage.set({ [this.tabKey(tabId)]: next });
      } catch {
        // fallback already updated
      }
    }
    return next;
  }

  async clearTab(tabId: number): Promise<void> {
    this.memoryFallback.delete(tabId);
    if (this.storage) {
      try {
        await this.storage.remove(this.tabKey(tabId));
      } catch {
        // ignore
      }
    }
  }
}

/** F29.1: Extract one-time legacy local storage keys into a service settings patch. */
export function buildLegacySettingsMigrationPatch(
  stored: Record<string, unknown>,
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};
  let hasAny = false;
  if (typeof stored.hoverButtonEnabled === 'boolean') {
    patch.hoverButtonEnabled = stored.hoverButtonEnabled;
    hasAny = true;
  }
  if (Array.isArray(stored.hoverBlockedDomains)) {
    patch.hoverButtonDisabledDomains = stored.hoverBlockedDomains.map((d) => String(d));
    hasAny = true;
  }
  if (stored.sponsorblockConfig && typeof stored.sponsorblockConfig === 'object') {
    patch.sponsorblock = stored.sponsorblockConfig;
    hasAny = true;
  }
  return hasAny ? patch : null;
}

/** Helper to read hover button enablement from unified savekitSettings (with legacy fallback). */
export function isHoverEnabledForHost(
  stored: Record<string, unknown>,
  hostname: string,
): boolean {
  const settings = stored.savekitSettings as Partial<UserSettings> | undefined;
  if (settings && typeof settings === 'object') {
    const enabled = settings.hoverButtonEnabled !== false;
    const blocked = new Set<string>(settings.hoverButtonDisabledDomains || []);
    return enabled && !blocked.has(hostname);
  }
  const blocked = new Set<string>((stored.hoverBlockedDomains as string[]) || []);
  return stored.hoverButtonEnabled !== false && !blocked.has(hostname);
}

/** Helper to read SponsorBlock config from unified savekitSettings (with legacy fallback). */
export function readSponsorBlockFromStorage(stored: Record<string, unknown>): SponsorBlockConfig {
  const settings = stored.savekitSettings as Partial<UserSettings> | undefined;
  if (settings && settings.sponsorblock) {
    return mapServiceSponsorBlock(settings.sponsorblock);
  }
  if (stored.sponsorblockConfig && typeof stored.sponsorblockConfig === 'object') {
    return mapServiceSponsorBlock(stored.sponsorblockConfig as Record<string, string>);
  }
  return { ...BASE_SPONSORBLOCK_DEFAULTS };
}
