import { DetectedStream, DownloadOptions, MediaInfo } from '../lib/types';

const DEFAULT_BASE_URL = 'http://127.0.0.1:48721';

interface StoredConfig {
  baseUrl: string;
  token: string;
  sitePolicies: Record<string, 'always' | 'deny'>;
}

const detectedStreamsByTab = new Map<number, DetectedStream[]>();

async function getConfig(): Promise<StoredConfig> {
  const res = await chrome.storage.local.get(['savekitBaseUrl', 'savekitToken', 'savekitSitePolicies']);
  return {
    baseUrl: (res.savekitBaseUrl as string) || DEFAULT_BASE_URL,
    token: (res.savekitToken as string) || '',
    sitePolicies: (res.savekitSitePolicies as Record<string, 'always' | 'deny'>) || {},
  };
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cfg = await getConfig();
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  if (cfg.token) headers.set('X-SaveKit-Token', cfg.token);

  const resp = await fetch(`${cfg.baseUrl}${path}`, { ...init, headers });
  if (resp.status === 401 && cfg.token) {
    // The service's token changed (reinstall, new data folder): forget ours and ask again.
    await chrome.storage.local.remove('savekitToken');
    void autoPair();
    throw new Error('SaveKit bağlantısı yenilenmeli: paneldeki "Bağla" düğmesine bas.');
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => resp.statusText);
    throw new Error(errText || `HTTP ${resp.status}`);
  }
  return (await resp.json()) as T;
}

// ── One-click pairing ─────────────────────────────────────────────────────
// Unpaired, the extension asks the service to connect; the user presses "Bağla" in the panel and
// the token comes back over a long-poll. No code to type. State: savekitPairState in storage.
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
      const cfg = await getConfig(); // also keeps the service worker alive between polls
      if (cfg.token) {
        await setPairState('paired');
        return;
      }
      const stored = (await chrome.storage.local.get('savekitPairRequest')).savekitPairRequest as
        | { requestId: string; secret: string; baseUrl: string }
        | undefined;
      let req = stored && stored.baseUrl === cfg.baseUrl ? stored : undefined;
      if (!req) {
        const resp = await fetch(`${cfg.baseUrl}/api/pair/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ browser: browserName() }),
        });
        if (!resp.ok) throw new Error(`pair request ${resp.status}`);
        const data = (await resp.json()) as { requestId: string; secret: string };
        req = { ...data, baseUrl: cfg.baseUrl };
        await chrome.storage.local.set({ savekitPairRequest: req });
      }
      await setPairState('waiting');
      const resp = await fetch(`${cfg.baseUrl}/api/pair/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: req.requestId, secret: req.secret }),
      });
      const result = (await resp.json()) as { status: string; token?: string };
      if (result.status === 'approved' && result.token) {
        await chrome.storage.local.set({ savekitToken: result.token });
        await chrome.storage.local.remove('savekitPairRequest');
        await setPairState('paired');
        void ensureWebSocket();
        return;
      }
      if (result.status === 'denied') {
        await chrome.storage.local.remove('savekitPairRequest');
        await setPairState('denied');
        return;
      }
      if (result.status === 'unknown') {
        // Expired or the service restarted: ask again on the next turn.
        await chrome.storage.local.remove('savekitPairRequest');
      }
    }
  } catch {
    // Service not running: the next start, page or popup open tries again.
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

function browserName(): string {
  const ua = navigator.userAgent;
  if ((navigator as Navigator & { brave?: unknown }).brave) return 'Brave';
  if (ua.includes('Edg/')) return 'Microsoft Edge';
  if (ua.includes('OPR/')) return 'Opera';
  if (ua.includes('Firefox/')) return 'Firefox';
  return 'Google Chrome';
}

/** Tells the local service an extension is installed (no token needed, nothing sensitive sent).
 *  The setup wizard in the panel uses it to tick the "install the extension" step live. */
async function sayHello(): Promise<void> {
  const cfg = await getConfig();
  try {
    await fetch(`${cfg.baseUrl}/api/extension/hello`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: chrome.runtime.getManifest().version, browser: browserName() }),
    });
  } catch {
    // service not running yet; the next start / popup open retries
  }
}

let ws: WebSocket | null = null;

async function ensureWebSocket(): Promise<void> {
  const cfg = await getConfig();
  if (!cfg.token) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  const wsUrl = cfg.baseUrl.replace(/^http/, 'ws') + `/ws?token=${encodeURIComponent(cfg.token)}`;
  try {
    ws = new WebSocket(wsUrl);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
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

function classifyStreamUrl(url: string): DetectedStream['kind'] | null {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8')) return 'hls';
  if (lower.includes('.mpd')) return 'dash';
  if (/\.(mp4|webm|m4v)(\?|$)/.test(lower)) return 'video';
  if (/\.(mp3|m4a|opus|ogg|aac)(\?|$)/.test(lower)) return 'audio';
  return null;
}

export default defineBackground(() => {
  void ensureWebSocket();
  void sayHello();
  void autoPair();

  // Context menu ("SaveKit ile indir")
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'savekit-download',
        title: 'SaveKit ile indir',
        contexts: ['page', 'link', 'video', 'audio', 'image'],
      });
    });
  });

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== 'savekit-download') return;
    const targetUrl = info.srcUrl || info.linkUrl || info.pageUrl || tab?.url;
    if (!targetUrl) return;
    try {
      await apiFetch('/api/download', {
        method: 'POST',
        body: JSON.stringify({
          url: targetUrl,
          source: 'extension',
          options: { mode: info.mediaType === 'image' ? 'image' : 'best' },
        }),
      });
    } catch {
      // Surface via popup/panel
    }
  });

  // Passive webRequest media stream observer (observe-only, never blocks)
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const kind = classifyStreamUrl(details.url);
      if (!kind) return;
      const list = detectedStreamsByTab.get(details.tabId) || [];
      if (!list.some((s) => s.url === details.url)) {
        list.unshift({ url: details.url, kind, detectedAt: Date.now() });
        detectedStreamsByTab.set(details.tabId, list.slice(0, 25));
      }
    },
    { urls: ['http://*/*', 'https://*/*'] },
  );

  chrome.tabs.onRemoved.addListener((tabId) => {
    detectedStreamsByTab.delete(tabId);
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) detectedStreamsByTab.delete(tabId);
  });

  // Message router for content scripts and popup
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    void (async () => {
      try {
        if (msg.type === 'SAVEKIT_HEALTH') {
          void sayHello();
          const cfg = await getConfig();
          const resp = await fetch(`${cfg.baseUrl}/api/health`);
          const data = await resp.json();
          if (!cfg.token) {
            if (msg.retryPair) await chrome.storage.local.remove(['savekitPairRequest', 'savekitPairState']);
            void autoPair();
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
          const cfg = await getConfig();
          const resp = await fetch(`${cfg.baseUrl}/api/pair/exchange`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: msg.code }),
          });
          if (!resp.ok) throw new Error('Eşleştirme kodu geçersiz.');
          const data = (await resp.json()) as { token: string };
          await chrome.storage.local.set({ savekitToken: data.token, savekitPairState: 'paired' });
          await chrome.storage.local.remove('savekitPairRequest');
          void ensureWebSocket();
          sendResponse({ ok: true });
          return;
        }

        if (msg.type === 'SAVEKIT_SET_TOKEN') {
          await chrome.storage.local.set({ savekitToken: String(msg.token || '').trim() });
          void ensureWebSocket();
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
          void ensureWebSocket();
          const data = await apiFetch<{ job: { id: string } }>('/api/download', {
            method: 'POST',
            body: JSON.stringify({
              url: msg.url,
              source: 'extension',
              preset: msg.preset ?? null,
              options: (msg.options as DownloadOptions) || { mode: 'best' },
              items: msg.items ?? null,
              cookiesRef: msg.cookiesRef ?? null,
            }),
          });
          sendResponse({ ok: true, jobId: data.job.id, job: data.job });
          return;
        }

        if (msg.type === 'SAVEKIT_GET_JOBS') {
          const data = await apiFetch<{ jobs: unknown[]; queue: unknown }>('/api/jobs?limit=20');
          sendResponse({ ok: true, data });
          return;
        }

        if (msg.type === 'SAVEKIT_GET_STREAMS') {
          const tabId = msg.tabId ?? sender.tab?.id;
          sendResponse({ ok: true, streams: tabId != null ? detectedStreamsByTab.get(tabId) || [] : [] });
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
