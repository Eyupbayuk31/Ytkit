import { REGISTERED_ADAPTERS } from '../adapters/registry';
import { UniversalHoverController } from '../components/UniversalHover';
import { AdapterRuntime, RuntimeBridge } from '../lib/adapterRuntime';
import { YouTubeSponsorSkipper } from '../lib/sponsorblock';
import { DownloadOptions, MediaInfo } from '../lib/types';

function sendMsg<T>(payload: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!resp?.ok) {
        reject(new Error(resp?.error || 'SaveKit servisi yanıt vermedi.'));
        return;
      }
      resolve(resp as T);
    });
  });
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',

  main() {
    const bridge: RuntimeBridge = {
      async fetchInfo(url: string, hint?: string, cookiesRef?: string | null) {
        const res = await sendMsg<{ data: MediaInfo }>({ type: 'SAVEKIT_INFO', url, hint, cookiesRef });
        return res.data;
      },
      async requestCookieConsent(domain: string, choice: 'once' | 'always') {
        const res = await sendMsg<{ cookiesRef: string | null }>({
          type: 'SAVEKIT_COOKIE_CONSENT',
          domain,
          choice,
        });
        return res.cookiesRef;
      },
      async startDownload(url: string, options: DownloadOptions, items?: number[], cookiesRef?: string | null, preset?: string | null) {
        const res = await sendMsg<{ jobId: string }>({
          type: 'SAVEKIT_DOWNLOAD',
          url,
          options,
          items,
          cookiesRef,
          preset,
        });
        return { jobId: res.jobId };
      },
      async reportBrokenAdapter(platform: string, url: string, reason: string) {
        await sendMsg({ type: 'SAVEKIT_REPORT_ADAPTER', platform, url, reason }).catch(() => {});
      },
    };

    const universalHover = new UniversalHoverController(bridge);
    let hoverStarted = false;
    const enableUniversalHover = () => {
      if (hoverStarted) return;
      hoverStarted = true;
      void universalHover.start();
    };

    const runtime = new AdapterRuntime(REGISTERED_ADAPTERS, bridge, enableUniversalHover);
    runtime.start();
    // The video-overlay button runs on every site, also where a site adapter places its own
    // button: site layouts change often and the overlay still finds the video.
    enableUniversalHover();

    if (location.hostname.includes('youtube.com')) {
      const skipper = new YouTubeSponsorSkipper();
      void skipper.start();
    }

    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.type === 'SAVEKIT_WS_EVENT' && msg.event) {
        runtime.handleJobEvent(msg.event);
      }
    });
  },
});
