import { DownloadResult } from '../../lib/sync';
import { DetectedStream, JobSummary, MediaInfo, UserSettings } from '../../lib/types';

function sendMsg<T>(payload: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!resp?.ok) {
        reject(new Error(resp?.error || 'Hata'));
        return;
      }
      resolve(resp as T);
    });
  });
}

async function init() {
  const statusLine = document.getElementById('status-line')!;
  const pairBox = document.getElementById('pair-box')!;
  const pairInput = document.getElementById('pair-code') as HTMLInputElement;
  const pairSubmit = document.getElementById('pair-submit')!;
  const pairMsg = document.getElementById('pair-msg')!;
  const pairTitle = document.getElementById('pair-title')!;
  const pairSub = document.getElementById('pair-sub')!;
  const pairRetry = document.getElementById('pair-retry')!;
  const pairOpenPanel = document.getElementById('pair-open-panel')!;
  let pairPoll: number | undefined;
  const openPanelBtn = document.getElementById('open-panel')!;
  const downloadPageBtn = document.getElementById('download-page') as HTMLButtonElement;
  const pageResult = document.getElementById('page-result')!;
  const streamsSec = document.getElementById('streams-sec')!;
  const streamsCount = document.getElementById('streams-count')!;
  const streamsList = document.getElementById('streams-list')!;
  const jobsCount = document.getElementById('jobs-count')!;
  const jobsList = document.getElementById('jobs-list')!;
  const toggleHover = document.getElementById('toggle-hover') as HTMLInputElement;
  const toggleSiteBlock = document.getElementById('toggle-site-block')!;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentUrl = tab?.url || '';
  const currentHost = currentUrl.startsWith('http') ? new URL(currentUrl).hostname : '';

  // Load unified settings (F29.1) & SponsorBlock stats
  const stored = await chrome.storage.local.get([
    'savekitSettings',
    'hoverButtonEnabled',
    'hoverBlockedDomains',
    'savekitToken',
    'sponsorblockStats',
  ]);
  const sbStatsEl = document.getElementById('sb-stats');
  const sbStats = (stored.sponsorblockStats as { savedSeconds?: number; skippedCount?: number } | undefined) || {};
  if (sbStatsEl) {
    const secs = Math.round(sbStats.savedSeconds || 0);
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    sbStatsEl.textContent = mins > 0 ? `${mins} dk ${rem} sn (${sbStats.skippedCount || 0} atlama)` : `${secs} sn kazanıldı`;
  }
  const unifiedSettings = (stored.savekitSettings as Partial<UserSettings> | undefined) || {};
  toggleHover.checked =
    unifiedSettings.hoverButtonEnabled !== undefined
      ? unifiedSettings.hoverButtonEnabled
      : stored.hoverButtonEnabled !== false;
  const blockedDomains = new Set<string>(
    unifiedSettings.hoverButtonDisabledDomains || (stored.hoverBlockedDomains as string[]) || [],
  );
  const updateBlockLabel = () => {
    toggleSiteBlock.textContent = blockedDomains.has(currentHost) ? 'Bu sitede göster' : 'Bu sitede gizle';
  };
  updateBlockLabel();

  toggleHover.addEventListener('change', async () => {
    await sendMsg({ type: 'SAVEKIT_PATCH_SETTINGS', patch: { hoverButtonEnabled: toggleHover.checked } }).catch(() => {});
  });

  toggleSiteBlock.addEventListener('click', async () => {
    if (!currentHost) return;
    if (blockedDomains.has(currentHost)) blockedDomains.delete(currentHost);
    else blockedDomains.add(currentHost);
    await sendMsg({
      type: 'SAVEKIT_PATCH_SETTINGS',
      patch: { hoverButtonDisabledDomains: Array.from(blockedDomains) },
    }).catch(() => {});
    updateBlockLabel();
  });

  let baseUrl = 'http://127.0.0.1:48721';
  let retryPair = false;

  const refreshHealthAndJobs = async () => {
    try {
      const h = await sendMsg<{
        data: { version: string; queue: { active: number; queued: number } };
        paired: boolean;
        pairState: 'idle' | 'waiting' | 'denied' | 'paired';
        baseUrl: string;
      }>({ type: 'SAVEKIT_HEALTH', retryPair });
      retryPair = false;
      baseUrl = h.baseUrl;
      statusLine.textContent = h.paired ? `Çalışıyor · v${h.data.version}` : 'Servis açık · bağlanmayı bekliyor';
      statusLine.className = `status ${h.paired ? 'ok' : ''}`;
      pairBox.classList.toggle('hidden', h.paired);
      const denied = h.pairState === 'denied';
      pairTitle.textContent = denied ? 'Bağlantı panelde reddedildi' : 'SaveKit panelinde “Bağla”ya bas';
      pairSub.textContent = denied
        ? 'Yanlışlıkla olduysa Tekrar iste, sonra panelde Bağla.'
        : 'Eklenti bağlanmak istiyor. Onaylayınca burası kendiliğinden güncellenir.';
      pairRetry.classList.toggle('hidden', !denied);
      // While waiting, re-check every 2 s so the popup flips to "Çalışıyor" right after approval.
      window.clearTimeout(pairPoll);
      if (!h.paired) pairPoll = window.setTimeout(() => void refreshHealthAndJobs(), 2000);

      if (h.paired) {
        const j = await sendMsg<{ data: { jobs: JobSummary[] } }>({ type: 'SAVEKIT_GET_JOBS' });
        const list = j.data.jobs.slice(0, 6);
        jobsCount.textContent = String(list.length);
        jobsList.innerHTML =
          list
            .map(
              (job) => `<li class="item">
                <div style="min-width:0">
                  <div class="item-title">${job.title || job.url}</div>
                  <div class="item-meta">${job.platform} · ${job.engine || 'bekliyor'} · ${job.status}</div>
                </div>
                <span class="count">${Math.round(job.progress || 0)}%</span>
              </li>`,
            )
            .join('') || `<li class="hint">Henüz indirme yok.</li>`;
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('kimliği doğrulanamadı')) {
        statusLine.textContent = err.message;
        statusLine.className = 'status err';
        pairBox.classList.remove('hidden');
        pairTitle.textContent = 'Eşleştirmeyi yenile';
        pairSub.textContent = 'SaveKit açıksa tekrar iste ve panelden onayla.';
        pairRetry.classList.remove('hidden');
        return;
      }
      statusLine.textContent = 'SaveKit çalışmıyor · masaüstündeki SaveKit kısayoluyla başlat';
      statusLine.className = 'status err';
      window.clearTimeout(pairPoll);
      pairPoll = window.setTimeout(() => void refreshHealthAndJobs(), 3000);
    }
  };

  const openPanelWindow = async () => {
    // Opens SaveKit's own app window (not a browser tab), the same one the desktop shortcut opens.
    try {
      const resp = await fetch(`${baseUrl}/api/extension/open-panel`, { method: 'POST' });
      if (!resp.ok) throw new Error(String(resp.status));
    } catch {
      pairMsg.textContent = 'SaveKit çalışmıyor · masaüstündeki SaveKit kısayoluyla başlat';
      statusLine.textContent = 'SaveKit çalışmıyor · masaüstündeki SaveKit kısayoluyla başlat';
      statusLine.className = 'status err';
    }
  };
  openPanelBtn.addEventListener('click', () => void openPanelWindow());

  pairRetry.addEventListener('click', () => {
    retryPair = true;
    void refreshHealthAndJobs();
  });
  pairOpenPanel.addEventListener('click', () => void openPanelWindow());

  pairSubmit.addEventListener('click', async () => {
    const raw = pairInput.value.trim();
    // Codes are shown as '094 596' in the panel: accept them with spaces or dashes too.
    const val = /^[\d\s-]+$/.test(raw) ? raw.replace(/[\s-]/g, '') : raw;
    if (!val) return;
    try {
      if (/^\d{6}$/.test(val)) {
        await sendMsg({ type: 'SAVEKIT_PAIR', code: val });
      } else {
        await sendMsg({ type: 'SAVEKIT_SET_TOKEN', token: val });
      }
      pairMsg.textContent = 'Eşleştirme tamamlandı.';
      await refreshHealthAndJobs();
    } catch (err) {
      pairMsg.textContent = err instanceof Error ? err.message : 'Eşleştirme başarısız.';
    }
  });

  // Detected network streams (m3u8/mpd/mp4): an advanced tool, shown only with developer options on.
  if (tab?.id != null && unifiedSettings.developerMode === true) {
    try {
      const s = await sendMsg<{ streams: DetectedStream[] }>({ type: 'SAVEKIT_GET_STREAMS', tabId: tab.id });
      if (s.streams.length > 0) {
        streamsSec.classList.remove('hidden');
        streamsCount.textContent = String(s.streams.length);
        streamsList.innerHTML = s.streams
          .slice(0, 8)
          .map(
            (st, idx) => `<li class="item">
              <div style="min-width:0">
                <div class="item-title">${st.url.split('/').pop()?.split('?')[0] || st.url}</div>
                <div class="item-meta">${st.kind.toUpperCase()}</div>
              </div>
              <button class="ghost-btn" data-stream-idx="${idx}" type="button">İndir</button>
            </li>`,
          )
          .join('');
        streamsList.querySelectorAll<HTMLButtonElement>('[data-stream-idx]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const st = s.streams[Number(btn.dataset.streamIdx)];
            if (!st) return;
            btn.disabled = true;
            btn.textContent = 'Eklendi';
            await sendMsg({
              type: 'SAVEKIT_DOWNLOAD',
              url: st.url,
              options: { mode: st.kind === 'audio' ? 'audio' : 'video' },
            });
            await refreshHealthAndJobs();
          });
        });
      }
    } catch {
      // ignore
    }
  }

  // "Bu sayfadan indir"
  downloadPageBtn.addEventListener('click', async () => {
    if (!currentUrl.startsWith('http')) {
      pageResult.classList.remove('hidden');
      pageResult.textContent = 'Bu sekme indirilebilir bir web sayfası değil.';
      return;
    }
    downloadPageBtn.disabled = true;
    downloadPageBtn.textContent = 'Medya taranıyor…';
    try {
      const res = await sendMsg<{ data: MediaInfo }>({ type: 'SAVEKIT_INFO', url: currentUrl });
      const info = res.data;
      pageResult.classList.remove('hidden');
      pageResult.innerHTML = `
        <div class="item-title" style="max-width:none">${info.title}</div>
        <div class="item-meta">${info.platform} · ${info.mediaType} · ${info.engine}</div>
        <div class="row">
          <button id="dl-best-video" class="primary-btn" style="flex:1" type="button">En iyi indir</button>
          <button id="dl-audio-only" class="ghost-btn" type="button">Sadece ses</button>
        </div>
      `;
      const handleDownloadClick = async (options: Record<string, unknown>, force = false) => {
        const dl = await sendMsg<DownloadResult>({ type: 'SAVEKIT_DOWNLOAD', url: currentUrl, options, force });
        if (dl.kind === 'duplicate_active') {
          pageResult.innerHTML = `<div class="item-meta">Zaten kuyrukta.</div>`;
        } else if (dl.kind === 'already_downloaded') {
          pageResult.innerHTML = `
            <div class="item-meta">Zaten indirildi.</div>
            <div class="row">
              ${dl.jobId ? '<button id="dl-open-existing" class="ghost-btn" type="button">Dosyayı aç</button>' : ''}
              <button id="dl-force-again" class="primary-btn" type="button">Yine de indir</button>
            </div>
          `;
          pageResult.querySelector('#dl-open-existing')?.addEventListener('click', () => {
            if (dl.jobId) void sendMsg({ type: 'SAVEKIT_OPEN_FILE', jobId: dl.jobId });
          });
          pageResult.querySelector('#dl-force-again')?.addEventListener('click', () => {
            void handleDownloadClick(options, true);
          });
        }
        await refreshHealthAndJobs();
      };
      pageResult.querySelector('#dl-best-video')?.addEventListener('click', () => {
        void handleDownloadClick({ mode: 'best' });
      });
      pageResult.querySelector('#dl-audio-only')?.addEventListener('click', () => {
        void handleDownloadClick({ mode: 'audio', audioFormat: 'mp3', audioBitrate: 320 });
      });
    } catch (err) {
      pageResult.classList.remove('hidden');
      pageResult.textContent = err instanceof Error ? err.message : 'Medya bulunamadı.';
    } finally {
      downloadPageBtn.disabled = false;
      downloadPageBtn.textContent = 'Bu sayfadan indir';
    }
  });

  await refreshHealthAndJobs();
}

void init();
