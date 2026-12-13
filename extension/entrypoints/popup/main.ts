import { DetectedStream, JobSummary, MediaInfo } from '../../lib/types';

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

  // Load local quick settings & SponsorBlock stats
  const stored = await chrome.storage.local.get([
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
  toggleHover.checked = stored.hoverButtonEnabled !== false;
  const blockedDomains = new Set<string>((stored.hoverBlockedDomains as string[]) || []);
  const updateBlockLabel = () => {
    toggleSiteBlock.textContent = blockedDomains.has(currentHost) ? 'Bu sitede göster' : 'Bu sitede gizle';
  };
  updateBlockLabel();

  toggleHover.addEventListener('change', async () => {
    await chrome.storage.local.set({ hoverButtonEnabled: toggleHover.checked });
  });

  toggleSiteBlock.addEventListener('click', async () => {
    if (!currentHost) return;
    if (blockedDomains.has(currentHost)) blockedDomains.delete(currentHost);
    else blockedDomains.add(currentHost);
    await chrome.storage.local.set({ hoverBlockedDomains: Array.from(blockedDomains) });
    updateBlockLabel();
  });

  let baseUrl = 'http://127.0.0.1:48721';

  const refreshHealthAndJobs = async () => {
    try {
      const h = await sendMsg<{ data: { version: string; queue: { active: number; queued: number } }; paired: boolean; baseUrl: string }>({
        type: 'SAVEKIT_HEALTH',
      });
      baseUrl = h.baseUrl;
      statusLine.textContent = h.paired
        ? `Çalışıyor · v${h.data.version}`
        : `Servis açık · Eşleştirme gerekli`;
      statusLine.className = `status ${h.paired ? 'ok' : ''}`;
      pairBox.classList.toggle('hidden', h.paired);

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
    } catch {
      statusLine.textContent = 'Yerel servis erişilemiyor (127.0.0.1:48721)';
      statusLine.className = 'status err';
    }
  };

  openPanelBtn.addEventListener('click', async () => {
    const { savekitToken } = await chrome.storage.local.get(['savekitToken']);
    const target = savekitToken ? `${baseUrl}/?token=${encodeURIComponent(String(savekitToken))}` : baseUrl;
    chrome.tabs.create({ url: target });
  });

  pairSubmit.addEventListener('click', async () => {
    const val = pairInput.value.trim();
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

  // Detected network streams (m3u8/mpd/mp4)
  if (tab?.id != null) {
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
      pageResult.querySelector('#dl-best-video')?.addEventListener('click', async () => {
        await sendMsg({ type: 'SAVEKIT_DOWNLOAD', url: currentUrl, options: { mode: 'best' } });
        await refreshHealthAndJobs();
      });
      pageResult.querySelector('#dl-audio-only')?.addEventListener('click', async () => {
        await sendMsg({ type: 'SAVEKIT_DOWNLOAD', url: currentUrl, options: { mode: 'audio', audioFormat: 'mp3', audioBitrate: 320 } });
        await refreshHealthAndJobs();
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
