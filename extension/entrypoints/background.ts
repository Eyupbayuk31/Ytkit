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
  if (!resp.ok) {
    const errText = await resp.text().catch(() => resp.statusText);
    throw new Error(errText || `HTTP ${resp.status}`);
  }
  return (await resp.json()) as T;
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
          const cfg = await getConfig();
          const resp = await fetch(`${cfg.baseUrl}/api/health`);
          const data = await resp.json();
          sendResponse({ ok: true, data, paired: Boolean(cfg.token), baseUrl: cfg.baseUrl });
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
          await chrome.storage.local.set({ savekitToken: data.token });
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
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  });
});
