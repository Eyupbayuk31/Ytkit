import {
  DEFAULT_BASE_URL,
  DownloadResult,
  SessionStreamStore,
  buildLegacySettingsMigrationPatch,
  classifyDownloadResponse,
  discoverServiceBaseUrl,
  needsReload,
  verifyService,
  parseReadableApiError,
} from '../lib/sync';
import { DetectedStream, DownloadOptions, JobSummary, MediaInfo, UserSettings } from '../lib/types';

interface StoredConfig {
  baseUrl: string;
  token: string;
  sitePolicies: Record<string, 'always' | 'deny'>;
}

const sessionStorageApi = (chrome.storage as typeof chrome.storage & { session?: chrome.storage.StorageArea }).session;
const streamStore = new SessionStreamStore(
  sessionStorageApi
    ? {
        get: (keys) => sessionStorageApi.get(keys),
        set: (items) => sessionStorageApi.set(items),
        remove: (keys) => sessionStorageApi.remove(keys),
      }
    : undefined,
  25,
);

let activeJobIds = new Set<string>();
let hasBadgeError = false;

function updateBadge(): void {
  try {
    if (!chrome.action?.setBadgeText) return;
    if (hasBadgeError && activeJobIds.size === 0) {
      void chrome.action.setBadgeText({ text: '!' });
    } else if (activeJobIds.size > 0) {
      void chrome.action.setBadgeText({ text: String(activeJobIds.size) });
    } else {
      void chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // ignore in environments without action API
  }
}

function notifyUser(title: string, message: string): void {
  try {
    if (!chrome.notifications?.create) return;
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icon/128.png'),
      title,
      message,
    });
  } catch {
    // icon or notifications API may not exist yet (icons added in design pass)
  }
}

async function getConfig(): Promise<StoredConfig> {
  const res = await chrome.storage.local.get(['savekitBaseUrl', 'savekitToken', 'savekitSitePolicies']);
  return {
    baseUrl: (res.savekitBaseUrl as string) || DEFAULT_BASE_URL,
    token: (res.savekitToken as string) || '',
    sitePolicies: (res.savekitSitePolicies as Record<string, 'always' | 'deny'>) || {},
  };
}

/** fetch() rejects with a TypeError ("Failed to fetch") when nothing listens on the port. */
function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof Error && /failed to fetch|networkerror|load failed/i.test(err.message));
}

function friendlyError(err: unknown): string {
  if (isNetworkError(err)) {
    return 'SaveKit çalışmıyor. Masaüstündeki SaveKit kısayoluna tıkla; açılınca Tekrar dene.';
  }
  return err instanceof Error ? err.message : String(err);
}

async function fetchWithPortDiscovery(path: string, init: RequestInit = {}): Promise<Response> {
  const cfg = await getConfig();
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (cfg.token) {
    const base = await discoverServiceBaseUrl(cfg.baseUrl, fetch, cfg.token);
    if (!base) throw new Error('SaveKit kimliği doğrulanamadı. Servisi veya eşleştirmeyi kontrol edin.');
    if (base !== cfg.baseUrl) {
      await chrome.storage.local.set({ savekitBaseUrl: base });
      void ensureWebSocket();
    }
    headers.set('X-SaveKit-Token', cfg.token);
    return fetch(base + path, { ...init, headers, redirect: 'error' });
  }

  try {
    return await fetch(`${cfg.baseUrl}${path}`, { ...init, headers });
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    // F29.6: Port discovery across 48721..48725
    const discovered = await discoverServiceBaseUrl(cfg.baseUrl);
    if (!discovered) throw err;
    if (discovered !== cfg.baseUrl) {
      await chrome.storage.local.set({ savekitBaseUrl: discovered });
    }
    return await fetch(`${discovered}${path}`, { ...init, headers });
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cfg = await getConfig();
  const resp = await fetchWithPortDiscovery(path, init);
  if (resp.status === 401 && cfg.token) {
    await chrome.storage.local.remove('savekitToken');
    void autoPair();
    throw new Error('SaveKit bağlantısı yenilenmeli: paneldeki "Bağla" düğmesine bas.');
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => resp.statusText);
    throw new Error(parseReadableApiError(errText, resp.status));
  }
  return (await resp.json()) as T;
}

// ── Unified settings & permissions sync (F29.1, F29.4) ────────────────────
async function syncFromService(): Promise<void> {
  const cfg = await getConfig();
  if (!cfg.token) return;
  try {
    // 1. One-time legacy local key migration -> service
    const legacyRaw = await chrome.storage.local.get([
      'hoverButtonEnabled',
      'hoverBlockedDomains',
      'sponsorblockConfig',
      'savekitPendingSettingsPatch',
    ]);
    const legacyPatch = buildLegacySettingsMigrationPatch(legacyRaw);
    const pendingPatch =
      legacyRaw.savekitPendingSettingsPatch && typeof legacyRaw.savekitPendingSettingsPatch === 'object'
        ? (legacyRaw.savekitPendingSettingsPatch as Record<string, unknown>)
        : null;

    if (legacyPatch) {
      await apiFetch('/api/settings', { method: 'PATCH', body: JSON.stringify(legacyPatch) }).catch(() => {});
      await chrome.storage.local.remove(['hoverButtonEnabled', 'hoverBlockedDomains', 'sponsorblockConfig']);
    }
    if (pendingPatch) {
      await apiFetch('/api/settings', { method: 'PATCH', body: JSON.stringify(pendingPatch) });
      await chrome.storage.local.remove('savekitPendingSettingsPatch');
    }

    // 2. Fetch authoritative settings & permissions from service
    const res = await apiFetch<{
      settings: UserSettings;
      permissions: Array<{ domain: string; policy: 'always' | 'deny' }>;
    }>('/api/settings');
    const policies: Record<string, 'always' | 'deny'> = {};
    for (const p of res.permissions || []) {
      policies[p.domain.toLowerCase()] = p.policy;
    }
    await chrome.storage.local.set({
      savekitSettings: res.settings,
      savekitSitePolicies: policies,
    });
  } catch {
    // Service offline or unpaired: cached savekitSettings stays usable
  }
}

async function patchServiceSettings(patch: Record<string, unknown>): Promise<UserSettings | null> {
  const stored = await chrome.storage.local.get(['savekitSettings', 'savekitPendingSettingsPatch']);
  const current = (stored.savekitSettings as Partial<UserSettings>) || {};
  const optimistic = { ...current, ...patch };
  await chrome.storage.local.set({ savekitSettings: optimistic });

  try {
    const res = await apiFetch<{ settings: UserSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await chrome.storage.local.set({ savekitSettings: res.settings });
    await chrome.storage.local.remove('savekitPendingSettingsPatch');
    return res.settings;
  } catch {
    const prevPending = (stored.savekitPendingSettingsPatch as Record<string, unknown>) || {};
    await chrome.storage.local.set({ savekitPendingSettingsPatch: { ...prevPending, ...patch } });
    return optimistic as UserSettings;
  }
}

// ── One-click pairing ─────────────────────────────────────────────────────
type PairState = 'idle' | 'waiting' | 'denied' | 'paired';
let pairing = false;

async function setPairState(state: PairState): Promise<void> {
  await chrome.storage.local.set({ savekitPairState: state });
}

async function autoPair(): Promise<void> {
  if (pairing) return;
  pairing = true;
  try {
    const started = Date.now();
    while (Date.now() - started < 15 * 60_000) {
      const cfg = await getConfig();
      if (cfg.token) {
        await setPairState('paired');
        return;
      }
      const stored = (await chrome.storage.local.get('savekitPairRequest')).savekitPairRequest as
        | { requestId: string; secret: string; baseUrl: string }
        | undefined;
      let req = stored && stored.baseUrl === cfg.baseUrl ? stored : undefined;
      if (!req) {
        const resp = await fetchWithPortDiscovery('/api/pair/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ browser: browserName() }),
        });
        if (!resp.ok) throw new Error(`pair request ${resp.status}`);
        const data = (await resp.json()) as { requestId: string; secret: string };
        const freshCfg = await getConfig();
        req = { ...data, baseUrl: freshCfg.baseUrl };
        await chrome.storage.local.set({ savekitPairRequest: req });
      }
      await setPairState('waiting');
      const resp = await fetch(`${req.baseUrl}/api/pair/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: req.requestId, secret: req.secret }),
      });
      const result = (await resp.json()) as { status: string; token?: string };
      if (result.status === 'approved' && result.token) {
        await chrome.storage.local.set({ savekitToken: result.token });
        await chrome.storage.local.remove('savekitPairRequest');
        await setPairState('paired');
        void syncFromService();
        void ensureWebSocket();
        return;
      }
      if (result.status === 'denied') {
        await chrome.storage.local.remove('savekitPairRequest');
        await setPairState('denied');
        return;
      }
      if (result.status === 'unknown') {
        await chrome.storage.local.remove('savekitPairRequest');
      }
    }
  } catch {
    // Service not running: next start/page/popup retries
  } finally {
    pairing = false;
  }
}

async function uploadDomainCookies(domain: string): Promise<string | null> {
  const cleanDomain = domain.replace(/^www\./i, '').toLowerCase();
  const cookies = await chrome.cookies.getAll({ domain: cleanDomain });
  if (!cookies.length) return null;

  const payload = {
    domain: cleanDomain,
    cookies: cookies.map((c) => ({
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      expirationDate: c.expirationDate ?? null,
      name: c.name,
      value: c.value,
    })),
  };
  const res = await apiFetch<{ cookiesRef: string }>('/api/cookies', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.cookiesRef;
}

function browserName(): string {
  const ua = navigator.userAgent;
  if ((navigator as Navigator & { brave?: unknown }).brave) return 'Brave';
  if (ua.includes('Edg/')) return 'Microsoft Edge';
  if (ua.includes('OPR/')) return 'Opera';
  if (ua.includes('Firefox/')) return 'Firefox';
  return 'Google Chrome';
}

let reloading = false;

async function reloadOnce(expected: unknown): Promise<void> {
  if (reloading || !needsReload(chrome.runtime.getManifest().version, expected)) return;
  reloading = true;
  try {
    const { savekitReloadVersion } = await chrome.storage.local.get('savekitReloadVersion');
    if (savekitReloadVersion === expected) return;
    await chrome.storage.local.set({ savekitReloadVersion: expected });
    chrome.runtime.reload();
  } finally {
    reloading = false;
  }
}

async function sayHello(): Promise<void> {
  try {
    const resp = await fetchWithPortDiscovery('/api/extension/hello', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: chrome.runtime.getManifest().version, browser: browserName() }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { reloadSuggested?: boolean; expectedVersion?: string };
      if (data.reloadSuggested) {
        await reloadOnce(data.expectedVersion);
      }
    }
  } catch {
    // service offline
  }
}

async function submitDownload(params: {
  url: string;
  options?: DownloadOptions;
  preset?: string | null;
  items?: number[] | null;
  cookiesRef?: string | null;
  force?: boolean;
}): Promise<DownloadResult> {
  void ensureWebSocket();
  const cfg = await getConfig();
  if (!cfg.token) {
    throw new Error('Eşleştirme gerekli: SaveKit panelinden eklentiyi bağla.');
  }
  const resp = await fetchWithPortDiscovery('/api/download', {
    method: 'POST',
    body: JSON.stringify({
      url: params.url,
      source: 'extension',
      preset: params.preset ?? null,
      options: params.options || { mode: 'best' },
      items: params.items ?? null,
      cookiesRef: params.cookiesRef ?? null,
      checkDuplicate: !params.force,
      force: Boolean(params.force),
    }),
  });
  if (resp.status === 401) {
    await chrome.storage.local.remove('savekitToken');
    void autoPair();
    throw new Error('SaveKit bağlantısı yenilenmeli: paneldeki "Bağla" düğmesine bas.');
  }
  const rawText = await resp.text().catch(() => '');
  let body: Record<string, unknown> = {};
  try {
    body = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
  } catch {
    body = {};
  }
  if (resp.status === 409 && body.reason === 'duplicate_active') {
    return classifyDownloadResponse(409, body);
  }
  if (!resp.ok) {
    throw new Error(parseReadableApiError(rawText, resp.status));
  }
  return classifyDownloadResponse(resp.status, body);
}

let ws: WebSocket | null = null;

async function ensureWebSocket(): Promise<void> {
  const cfg = await getConfig();
  if (!cfg.token) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  if (!await verifyService(cfg.baseUrl, cfg.token).catch(() => false)) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const wsUrl = cfg.baseUrl.replace(/^http/, 'ws') + `/ws?token=${encodeURIComponent(cfg.token)}`;
  try {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      void syncFromService();
      void refreshActiveBadgeCount();
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        const type = String(msg.type || '');
        if (type === 'security.token_rotated') {
          void chrome.storage.local.remove('savekitToken').then(() => autoPair());
          ws?.close();
        } else if (type === 'settings.updated' && msg.settings) {
          void chrome.storage.local.set({ savekitSettings: msg.settings });
        } else if (type === 'permissions.updated' && Array.isArray(msg.permissions)) {
          const policies: Record<string, 'always' | 'deny'> = {};
          for (const p of msg.permissions as Array<{ domain: string; policy: 'always' | 'deny' }>) {
            policies[p.domain.toLowerCase()] = p.policy;
          }
          void chrome.storage.local.set({ savekitSitePolicies: policies });
        } else if (type === 'extension.outdated') {
          void reloadOnce(msg.expectedVersion);
          return;
        } else if (type === 'job.created' && msg.job) {
          const j = msg.job as JobSummary;
          activeJobIds.add(j.id);
          hasBadgeError = false;
          updateBadge();
        } else if (type === 'job.completed' || type === 'job.cancelled') {
          const id = String(msg.jobId || (msg.job as JobSummary | undefined)?.id || '');
          if (id) activeJobIds.delete(id);
          updateBadge();
        } else if (type === 'job.failed') {
          const id = String(msg.jobId || (msg.job as JobSummary | undefined)?.id || '');
          if (id) activeJobIds.delete(id);
          hasBadgeError = true;
          updateBadge();
        }

        chrome.tabs.query({}, (tabs) => {
          for (const tab of tabs) {
            if (tab.id != null) {
              chrome.tabs.sendMessage(tab.id, { type: 'SAVEKIT_WS_EVENT', event: msg }).catch(() => {});
            }
          }
        });
      } catch {
        // ignore malformed WS frames
      }
    };
    ws.onclose = () => {
      ws = null;
    };
  } catch {
    ws = null;
  }
}

async function refreshActiveBadgeCount(): Promise<void> {
  try {
    const res = await apiFetch<{ jobs: JobSummary[] }>('/api/jobs?status=active&limit=50');
    activeJobIds = new Set((res.jobs || []).map((j) => j.id));
    updateBadge();
  } catch {
    // ignore
  }
}

function classifyStreamUrl(url: string): DetectedStream['kind'] | null {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8')) return 'hls';
  if (lower.includes('.mpd')) return 'dash';
  if (/\.(mp4|webm|m4v)(\?|$)/.test(lower)) return 'video';
  if (/\.(mp3|m4a|opus|ogg|aac)(\?|$)/.test(lower)) return 'audio';
  return null;
}

async function handleContextOrShortcutDownload(url: string, options: DownloadOptions): Promise<void> {
  try {
    const res = await submitDownload({ url, options });
    if (res.kind === 'duplicate_active') {
      notifyUser('SaveKit', 'Bu bağlantı zaten kuyrukta.');
    } else if (res.kind === 'already_downloaded') {
      notifyUser('SaveKit', 'Bu medya zaten indirildi.');
    } else {
      notifyUser('SaveKit', 'Kuyruğa eklendi.');
    }
  } catch (err) {
    notifyUser('SaveKit', friendlyError(err));
  }
}

export default defineBackground(() => {
  void ensureWebSocket();
  void sayHello();
  void syncFromService();
  void autoPair();

  // F29.7: Structured context menu with feedback
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'savekit-root',
        title: 'SaveKit',
        contexts: ['page', 'link', 'video', 'audio', 'image'],
      });
      chrome.contextMenus.create({
        id: 'savekit-video',
        parentId: 'savekit-root',
        title: 'Video olarak indir',
        contexts: ['page', 'link', 'video'],
      });
      chrome.contextMenus.create({
        id: 'savekit-audio',
        parentId: 'savekit-root',
        title: 'Ses olarak indir (MP3)',
        contexts: ['page', 'link', 'video', 'audio'],
      });
      chrome.contextMenus.create({
        id: 'savekit-image',
        parentId: 'savekit-root',
        title: 'Görseli indir',
        contexts: ['image', 'link'],
      });
      chrome.contextMenus.create({
        id: 'savekit-inspect',
        parentId: 'savekit-root',
        title: 'Bağlantıyı panelde incele',
        contexts: ['page', 'link', 'video', 'audio', 'image'],
      });
    });
  });

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    const targetUrl = info.srcUrl || info.linkUrl || info.pageUrl || tab?.url;
    if (!targetUrl) return;
    if (info.menuItemId === 'savekit-inspect') {
      try {
        await fetchWithPortDiscovery('/api/extension/open-panel', {
          method: 'POST',
          body: JSON.stringify({ inspectUrl: targetUrl }),
        });
      } catch (err) {
        notifyUser('SaveKit', friendlyError(err));
      }
      return;
    }
    if (info.menuItemId === 'savekit-audio') {
      await handleContextOrShortcutDownload(targetUrl, { mode: 'audio', audioFormat: 'mp3', audioBitrate: 320 });
    } else if (info.menuItemId === 'savekit-image') {
      await handleContextOrShortcutDownload(targetUrl, { mode: 'image' });
    } else if (info.menuItemId === 'savekit-video') {
      await handleContextOrShortcutDownload(targetUrl, { mode: 'video' });
    }
  });

  // F29.10: Keyboard shortcuts
  if (chrome.commands?.onCommand) {
    chrome.commands.onCommand.addListener(async (command) => {
      if (command === 'open-panel') {
        try {
          await fetchWithPortDiscovery('/api/extension/open-panel', { method: 'POST', body: '{}' });
        } catch (err) {
          notifyUser('SaveKit', friendlyError(err));
        }
        return;
      }
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = tab?.url;
      if (!url || !url.startsWith('http')) return;
      if (command === 'download-audio') {
        await handleContextOrShortcutDownload(url, { mode: 'audio', audioFormat: 'mp3', audioBitrate: 320 });
      } else if (command === 'download-page') {
        await handleContextOrShortcutDownload(url, { mode: 'best' });
      }
    });
  }

  // F29.8: Persistent webRequest stream observer in chrome.storage.session
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const kind = classifyStreamUrl(details.url);
      if (!kind) return;
      void streamStore.add(details.tabId, { url: details.url, kind, detectedAt: Date.now() });
    },
    { urls: ['http://*/*', 'https://*/*'] },
  );

  chrome.tabs.onRemoved.addListener((tabId) => {
    void streamStore.clearTab(tabId);
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) void streamStore.clearTab(tabId);
  });

  // Message router for content scripts and popup
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    void (async () => {
      try {
        if (msg.type === 'SAVEKIT_HEALTH') {
          if (msg.retryPair) {
            await chrome.storage.local.remove(['savekitToken', 'savekitPairRequest', 'savekitPairState']);
            ws?.close();
          }
          void sayHello();
          const resp = await fetchWithPortDiscovery('/api/health');
          const data = await resp.json();
          const cfg = await getConfig();
          if (!cfg.token) {
            void autoPair();
          } else {
            void syncFromService();
          }
          const { savekitPairState } = await chrome.storage.local.get('savekitPairState');
          sendResponse({
            ok: true,
            data,
            paired: Boolean(cfg.token),
            pairState: cfg.token ? 'paired' : (savekitPairState as PairState) || 'waiting',
            baseUrl: cfg.baseUrl,
          });
          return;
        }

        if (msg.type === 'SAVEKIT_PAIR') {
          const resp = await fetchWithPortDiscovery('/api/pair/exchange', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: msg.code }),
          });
          if (!resp.ok) {
            const txt = await resp.text().catch(() => '');
            throw new Error(parseReadableApiError(txt, resp.status));
          }
          const data = (await resp.json()) as { token: string };
          await chrome.storage.local.set({ savekitToken: data.token, savekitPairState: 'paired' });
          await chrome.storage.local.remove('savekitPairRequest');
          void syncFromService();
          void ensureWebSocket();
          sendResponse({ ok: true });
          return;
        }

        if (msg.type === 'SAVEKIT_SET_TOKEN') {
          await chrome.storage.local.set({ savekitToken: String(msg.token || '').trim() });
          void syncFromService();
          void ensureWebSocket();
          sendResponse({ ok: true });
          return;
        }

        if (msg.type === 'SAVEKIT_PATCH_SETTINGS') {
          const updated = await patchServiceSettings((msg.patch as Record<string, unknown>) || {});
          sendResponse({ ok: true, settings: updated });
          return;
        }

        if (msg.type === 'SAVEKIT_OPEN_FILE') {
          await apiFetch('/api/open-file', {
            method: 'POST',
            body: JSON.stringify({ jobId: msg.jobId }),
          });
          sendResponse({ ok: true });
          return;
        }

        if (msg.type === 'SAVEKIT_INFO') {
          const cfg = await getConfig();
          let cookiesRef: string | null = msg.cookiesRef ?? null;
          if (!cookiesRef) {
            const host = new URL(msg.url).hostname.replace(/^www\./i, '').toLowerCase();
            if (cfg.sitePolicies[host] === 'always') {
              cookiesRef = await uploadDomainCookies(host);
            }
          }
          const data = await apiFetch<MediaInfo>('/api/info', {
            method: 'POST',
            body: JSON.stringify({ url: msg.url, hint: msg.hint ?? null, cookiesRef }),
          });
          sendResponse({ ok: true, data });
          return;
        }

        if (msg.type === 'SAVEKIT_COOKIE_CONSENT') {
          const domain = String(msg.domain || '').replace(/^www\./i, '').toLowerCase();
          if (msg.choice === 'always') {
            const cfg = await getConfig();
            const next = { ...cfg.sitePolicies, [domain]: 'always' as const };
            await chrome.storage.local.set({ savekitSitePolicies: next });
            await apiFetch(`/api/permissions/${encodeURIComponent(domain)}`, {
              method: 'PUT',
              body: JSON.stringify({ policy: 'always' }),
            }).catch(() => {});
          }
          const ref = await uploadDomainCookies(domain);
          sendResponse({ ok: true, cookiesRef: ref });
          return;
        }

        if (msg.type === 'SAVEKIT_DOWNLOAD') {
          const res = await submitDownload({
            url: msg.url,
            preset: msg.preset ?? null,
            options: (msg.options as DownloadOptions) || { mode: 'best' },
            items: msg.items ?? null,
            cookiesRef: msg.cookiesRef ?? null,
            force: Boolean(msg.force),
          });
          sendResponse(res);
          return;
        }

        if (msg.type === 'SAVEKIT_GET_JOBS') {
          const data = await apiFetch<{ jobs: unknown[]; queue: unknown }>('/api/jobs?limit=20');
          sendResponse({ ok: true, data });
          return;
        }

        if (msg.type === 'SAVEKIT_GET_STREAMS') {
          const tabId = msg.tabId ?? sender.tab?.id;
          const streams = tabId != null ? await streamStore.list(tabId) : [];
          sendResponse({ ok: true, streams });
          return;
        }

        if (msg.type === 'SAVEKIT_REPORT_ADAPTER') {
          await apiFetch('/api/adapters/report', {
            method: 'POST',
            body: JSON.stringify({
              platform: msg.platform,
              status: 'degraded',
              url: msg.url,
              reason: msg.reason,
            }),
          }).catch(() => {});
          sendResponse({ ok: true });
          return;
        }

        sendResponse({ ok: false, error: 'Bilinmeyen mesaj türü' });
      } catch (err) {
        sendResponse({ ok: false, error: friendlyError(err), serviceDown: isNetworkError(err) });
      }
    })();
    return true;
  });
});
