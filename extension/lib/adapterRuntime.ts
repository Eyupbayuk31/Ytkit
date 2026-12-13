import { MediaTarget, SiteAdapter } from '../adapters/types';
import { ActionButtonController, mountActionButton } from '../components/ActionButton';
import { openDownloadPopover } from '../components/DownloadPopover';
import { DownloadOptions, MediaInfo } from './types';

export interface RuntimeBridge {
  fetchInfo(url: string, hint?: string, cookiesRef?: string | null): Promise<MediaInfo>;
  requestCookieConsent(domain: string, choice: 'once' | 'always'): Promise<string | null>;
  startDownload(
    url: string,
    options: DownloadOptions,
    items?: number[],
    cookiesRef?: string | null,
    preset?: string | null,
  ): Promise<{ jobId: string }>;
  reportBrokenAdapter(platform: string, url: string, reason: string): Promise<void>;
}

export class AdapterRuntime {
  private adapter: SiteAdapter | null = null;
  private mounted = new Map<string, { host: HTMLElement; controller: ActionButtonController; url: string }>();
  private jobToTarget = new Map<string, string>();
  private observer: MutationObserver | null = null;
  private intersection: IntersectionObserver | null = null;
  private pendingFeedTargets = new WeakMap<Element, MediaTarget>();
  private scanTimer: number | null = null;
  private healthTimer: number | null = null;
  private lastUrl = '';
  private brokenReported = false;
  private fallbackActive = false;

  constructor(
    private readonly adapters: SiteAdapter[],
    private readonly bridge: RuntimeBridge,
    private readonly onFallbackToUniversal?: () => void,
  ) {}

  start(): void {
    this.setupIntersectionObserver();
    this.setupHistoryListeners();
    this.setupMutationObserver();
    this.handleNavigation();
  }

  stop(): void {
    this.observer?.disconnect();
    this.intersection?.disconnect();
    if (this.scanTimer) window.clearTimeout(this.scanTimer);
    if (this.healthTimer) window.clearTimeout(this.healthTimer);
    this.clearMounted();
  }

  get mountedCount(): number {
    return this.mounted.size;
  }

  get isFallbackActive(): boolean {
    return this.fallbackActive;
  }

  handleJobEvent(event: { type: string; jobId?: string; progress?: number }): void {
    if (!event.jobId) return;
    const targetId = this.jobToTarget.get(event.jobId);
    if (!targetId) return;
    const entry = this.mounted.get(targetId);
    if (!entry) return;
    if (event.type === 'job.progress' && typeof event.progress === 'number') {
      entry.controller.setProgress(event.progress);
    } else if (event.type === 'job.completed') {
      entry.controller.setCompleted();
      this.jobToTarget.delete(event.jobId);
    } else if (event.type === 'job.failed' || event.type === 'job.cancelled') {
      entry.controller.setError();
      this.jobToTarget.delete(event.jobId);
    }
  }

  private setupIntersectionObserver(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    this.intersection = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = this.pendingFeedTargets.get(entry.target);
          if (target) {
            this.mountSingleTarget(target);
            this.intersection?.unobserve(entry.target);
            this.pendingFeedTargets.delete(entry.target);
          }
        }
      },
      { rootMargin: '250px' },
    );
  }

  private setupHistoryListeners(): void {
    const origPush = history.pushState.bind(history);
    const origReplace = history.replaceState.bind(history);
    const trigger = () => this.handleNavigation();

    history.pushState = (...args) => {
      origPush(...args);
      trigger();
    };
    history.replaceState = (...args) => {
      origReplace(...args);
      trigger();
    };
    window.addEventListener('popstate', trigger);
    window.addEventListener('yt-navigate-finish', trigger);
  }

  private setupMutationObserver(): void {
    this.observer = new MutationObserver(() => {
      if (typeof window === 'undefined' || !window.location) return;
      if (window.location.href !== this.lastUrl) {
        this.handleNavigation();
        return;
      }
      this.scheduleScan();
    });
    if (document.body) {
      this.observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  private clearMounted(): void {
    for (const entry of this.mounted.values()) {
      entry.controller.destroy();
    }
    this.mounted.clear();
  }

  handleNavigation(): void {
    const url = new URL(location.href);
    const changed = url.href !== this.lastUrl;
    this.lastUrl = url.href;
    this.brokenReported = false;
    this.fallbackActive = false;

    this.adapter = this.adapters.find((a) => a.matches(url)) || null;
    if (changed) {
      this.clearMounted();
    }

    if (!this.adapter) {
      this.fallbackActive = true;
      this.onFallbackToUniversal?.();
      return;
    }

    this.scanNow();

    // Check after 5s if matched adapter failed to find any selectors -> silent fallback + dashboard warning
    if (this.healthTimer) window.clearTimeout(this.healthTimer);
    const expectedUrl = url.href;
    const expectedAdapter = this.adapter;
    this.healthTimer = window.setTimeout(() => {
      if (location.href !== expectedUrl || this.adapter !== expectedAdapter) return;
      if (this.mounted.size === 0 && !this.brokenReported) {
        this.brokenReported = true;
        this.fallbackActive = true;
        void this.bridge.reportBrokenAdapter(
          expectedAdapter.name,
          expectedUrl,
          'Seçiciler sayfa içinde hedef bulamadı; evrensel moda düşüldü.',
        );
        this.onFallbackToUniversal?.();
      }
    }, 5000);
  }

  private scheduleScan(): void {
    if (this.scanTimer) window.clearTimeout(this.scanTimer);
    this.scanTimer = window.setTimeout(() => this.scanNow(), 150);
  }

  scanNow(): void {
    if (!this.adapter) return;
    const url = new URL(location.href);
    const theme = this.adapter.theme();

    // Prune disconnected hosts so buttons can re-mount if SPA re-rendered their parent
    for (const [id, entry] of Array.from(this.mounted.entries())) {
      if (!entry.host.isConnected) {
        this.mounted.delete(id);
      } else {
        entry.controller.updateTheme(theme);
      }
    }

    const targets = this.adapter.findTargets(document, url);
    for (const target of targets) {
      if (this.mounted.has(target.id)) continue;
      const alreadyExists = Array.from(
        target.element.querySelectorAll<HTMLElement>('.savekit-mount-host'),
      ).some((el) => el.dataset.savekitTarget === target.id);
      if (alreadyExists) {
        continue;
      }

      if (this.adapter.isFeedHeavy && target.kind === 'feed-item' && this.intersection) {
        this.pendingFeedTargets.set(target.element, target);
        this.intersection.observe(target.element);
      } else {
        this.mountSingleTarget(target);
      }
    }
  }

  private mountSingleTarget(target: MediaTarget): void {
    if (!this.adapter || this.mounted.has(target.id)) return;
    const host = this.adapter.mountButton(target);
    if (!host) return;

    const theme = this.adapter.theme();
    const style = this.adapter.buttonStyle(target, theme);
    const mediaUrl = this.adapter.getMediaUrl(target);

    const controller = mountActionButton(host, style, {
      onQuickDownload: async () => {
        controller.setProgress(8);
        try {
          const { jobId } = await this.bridge.startDownload(
            mediaUrl,
            { mode: target.hint === 'audio' ? 'audio' : 'video' },
            undefined,
            null,
            target.platform,
          );
          this.jobToTarget.set(jobId, target.id);
        } catch {
          controller.setError();
        }
      },
      onOpenMenu: (anchor) => {
        openDownloadPopover({
          url: mediaUrl,
          platform: target.platform,
          currentTime: target.currentTime,
          hint: target.hint,
          theme: this.adapter?.theme() || theme,
          anchor,
          fetchInfo: (cookiesRef) => this.bridge.fetchInfo(mediaUrl, target.hint, cookiesRef),
          requestCookieConsent: (domain, choice) => this.bridge.requestCookieConsent(domain, choice),
          onSubmitDownload: async (options, items, cookiesRef) => {
            controller.setProgress(5);
            const { jobId } = await this.bridge.startDownload(mediaUrl, options, items, cookiesRef, null);
            this.jobToTarget.set(jobId, target.id);
          },
        });
      },
    });

    this.mounted.set(target.id, { host, controller, url: mediaUrl });
  }
}
