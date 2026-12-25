import { t, resolveLocale, type TranslationKey } from './i18n';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeftRight,
  CalendarClock,
  Download,
  FolderInput,
  HeartPulse,
  Keyboard,
  Library,
  ListChecks,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Rss,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Workflow,
} from 'lucide-react';
import {
  ApiError,
  AdapterReport,
  HealthResponse,
  JobRecord,
  OnboardingStatus,
  PairRequest,
  SitePermission,
  UpdatesStatus,
  UserSettings,
  apiRequest,
  bootstrapTokenFromUrl,
  connectWebSocket,
  formatBytes,
  isHttpUrl,
  saveToken,
  STATUS_LABELS,
} from './api';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { CommandPalette, type Command } from './components/CommandPalette';
import { DropZone, type Dropped } from './components/DropZone';
import type { JobActions } from './components/jobs/JobCard';
import { applyOrder, groupQueue } from './components/jobs/jobStage';
import { AnimatedNumber, EASE_OUT, pageProps } from './components/motionKit';
import type { Incoming } from './components/PasteComposer';
import { SetupWizard } from './components/SetupWizard';
import { PairApproval } from './components/PairApproval';
import { ShortcutSheet } from './components/ShortcutSheet';
import { pulseBackdrop, pulseFrom } from './components/backdropBus';
import { platformName } from './components/QueueRail';
import { ToastStack, useToasts, type ToastKind } from './components/Toasts';
import { JobSheet } from './components/jobs/JobSheet';
import { playLabel } from './components/playLabel';
import { UnsavedBar } from './components/UnsavedBar';
import { ModeProvider } from './design/mode';
import { useTheme } from './design/theme';
import { humanError } from './design/humanError';
import { engineLabel, engineOk } from './design/engines';
import { extractLinks } from './design/links';
import { forgetSpeed, recordSpeed } from './design/speedHistory';
import { useUndoableRemoval } from './design/undo';
import { QueuePage, type Cooldown } from './pages/QueuePage';
import type { HealthTab } from './pages/HealthPage';
import type { LibraryTab } from './pages/LibraryPage';

const RulesPage = lazy(() => import('./pages/RulesPage').then((m) => ({ default: m.RulesPage })));
const SchedulePage = lazy(() => import('./pages/SchedulePage').then((m) => ({ default: m.SchedulePage })));
const ImportExportPage = lazy(() => import('./pages/ImportExport').then((m) => ({ default: m.ImportExportPage })));
const SubscriptionsPage = lazy(() => import('./pages/SubscriptionsPage').then((m) => ({ default: m.SubscriptionsPage })));
const LibraryPage = lazy(() => import('./pages/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const ConvertPage = lazy(() => import('./pages/ConvertPage').then((m) => ({ default: m.ConvertPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const HealthPage = lazy(() => import('./pages/HealthPage').then((m) => ({ default: m.HealthPage })));

type PageKey = 'queue' | 'library' | 'subscriptions' | 'settings' | 'rules' | 'schedule' | 'convert' | 'import' | 'health';
type NavGroup = 'download' | 'automation' | 'tools' | 'system';

/** Pages that exist only with developer options on; simple mode falls back to the queue. */
const DEV_PAGES: PageKey[] = ['rules', 'schedule', 'convert', 'import', 'health'];

const ACTIVE_STATUSES = ['queued', 'downloading', 'recording', 'processing', 'paused', 'waiting_retry', 'scheduled', 'needs_auth'];
/** How long a just-finished job stays in the queue showing its drawn check mark. */
const DONE_LINGER_MS = 2600;
/** Second key after "G". */
const GO_KEYS: Record<string, PageKey> = { q: 'queue', l: 'library', a: 'subscriptions', s: 'settings' };
/** Settings groups reachable from the command palette; all but the first need developer options. */
const SETTINGS_GROUPS = [
  { title: 'Temel', keywords: 'klasör kalite sponsor bildirim açılış eklenti görünüm tema dil' },
  { title: 'İndirme', keywords: 'eşzamanlı hız sınırı şablon dosya adı arşiv', dev: true },
  { title: 'Pano ve tarayıcı eklentisi', keywords: 'pano kod eşleştir düğme site', dev: true },
  { title: 'SponsorBlock kategorileri', keywords: 'sponsor intro reklam', dev: true },
  { title: 'Platform hazır ayarları', keywords: 'preset codec biçim youtube tiktok', dev: true },
  { title: 'Güncellemeler', keywords: 'yt-dlp motor sürüm kanal', dev: true },
  { title: 'Ayar yedeği', keywords: 'dışa aktar içe aktar yedek', dev: true },
];

const isField = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/** JSON with object keys sorted, so two settings objects compare by content, not key order. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

function changedKeys(draft: UserSettings | null, saved: UserSettings | null): string[] {
  if (!draft || !saved) return [];
  const d = draft as unknown as Record<string, unknown>;
  const s = saved as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(d), ...Object.keys(s)]);
  return [...keys].filter((k) => stable(d[k]) !== stable(s[k]));
}

export function App() {
  const reduceMotion = useReducedMotion();
  const theme = useTheme();
  const [token, setToken] = useState<string>(() => bootstrapTokenFromUrl());
  const [tokenInput, setTokenInput] = useState('');
  const [page, setPage] = useState<PageKey>('queue');
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('items');
  const [healthTab, setHealthTab] = useState<HealthTab>('status');
  const [wsConnected, setWsConnected] = useState(false);
  // The local service stopped (tray "Çıkış", crash): the panel window may still be open.
  const [serviceDown, setServiceDown] = useState(false);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [allJobs, setJobs] = useState<JobRecord[]>([]);
  // Counts finished files the service has added to the library.
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  // `settings` is the editable draft; `savedSettings` is what the service has. Text and number
  // fields edit the draft (Unsaved bar / Ctrl+S); switches and choices save at once (saveNow).
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [savedSettings, setSavedSettings] = useState<UserSettings | null>(null);
  const [permissions, setPermissions] = useState<SitePermission[]>([]);
  const [adapters, setAdapters] = useState<AdapterReport[]>([]);
  const [updates, setUpdates] = useState<UpdatesStatus | null>(null);
  const [archiveCount, setArchiveCount] = useState<number>(0);

  // Paste composer: a URL pasted anywhere on the page, ?inspect=<url> from extension, and "/" focus requests
  const [incoming, setIncoming] = useState<Incoming | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const inspect = params.get('inspect');
    if (inspect && isHttpUrl(inspect)) {
      params.delete('inspect');
      const clean = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${clean ? `?${clean}` : ''}`);
      return { text: inspect.trim() };
    }
    return null;
  });
  const [focusSignal, setFocusSignal] = useState(0);
  const [pairRequests, setPairRequests] = useState<PairRequest[]>([]);
  const { toasts, push: toast, dismiss: dismissToast } = useToasts();

  // First-run setup wizard
  const [setupStatus, setSetupStatus] = useState<OnboardingStatus | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const wizardAutoChecked = useRef(false);

  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [cooldowns, setCooldowns] = useState<Cooldown[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [settingsTarget, setSettingsTarget] = useState<string | null>(null);

  const [savingSettings, setSavingSettings] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [childProgress, setChildProgress] = useState<Record<string, { total: number; done: number; failed: number }>>({});

  const developer = savedSettings?.developerMode === true;
  const dirtyKeys = useMemo(() => changedKeys(settings, savedSettings), [settings, savedSettings]);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirtyKeys.length > 0;

  /** New settings from the service: always the saved copy; the draft only when nothing is pending. */
  const acceptServerSettings = useCallback((next: UserSettings) => {
    setSavedSettings(next);
    if (!dirtyRef.current) setSettings(next);
  }, []);

  const showNotice = useCallback((msg: string, kind: ToastKind = 'info') => toast({ kind, title: msg }), [toast]);
  const showError = useCallback(
    (title: string, err: unknown) => toast({ kind: 'err', title, body: err instanceof Error ? err.message : undefined }),
    [toast],
  );
  const { hidden, remove } = useUndoableRemoval(toast, showError);
  // A job being removed is gone from every list at once; "Geri al" brings it back.
  const jobs = useMemo(() => allJobs.filter((j) => !hidden.has(`job:${j.id}`)), [allJobs, hidden]);

  /** Hand links or a list file to the link box, from wherever they arrived. */
  const receive = useCallback((next: Incoming) => {
    setPage('queue');
    setIncoming(next);
  }, []);

  const clearIncoming = useCallback(() => setIncoming(null), []);

  const handleDrop = useCallback(
    (d: Dropped) => {
      if (d.kind === 'text') receive({ text: d.text });
      else if (d.kind === 'list') receive({ file: d.file });
      else
        toast({
          title: d.kind === 'media' ? 'Medya dosyası buraya bırakılamıyor' : 'Burada bağlantı bulamadım',
          body: 'Bir bağlantı ya da bağlantı listesi (.txt, .csv, .html) bırak.',
        });
    },
    [receive, toast],
  );

  const refreshAll = useCallback(async () => {
    try {
      const h = await fetch('/api/health').then((r) => r.json() as Promise<HealthResponse>);
      setHealth(h);
      setServiceDown(false);
    } catch {
      setHealth(null);
      setServiceDown(true);
    }
    if (!token) return;

    apiRequest<{ requests: PairRequest[] }>('/api/pair/requests')
      .then((r) => setPairRequests(r.requests))
      .catch(() => {});

    apiRequest<{ cooldowns: Cooldown[] }>('/api/queue/cooldowns')
      .then((r) => setCooldowns(r.cooldowns || []))
      .catch(() => {});

    try {
      const [jobsRes, setRes, updRes, archRes] = await Promise.all([
        apiRequest<{ jobs: JobRecord[] }>('/api/jobs?limit=200'),
        apiRequest<{ settings: UserSettings; permissions: SitePermission[]; adapters: AdapterReport[] }>('/api/settings'),
        apiRequest<UpdatesStatus>('/api/updates/status'),
        apiRequest<{ count: number }>('/api/archive'),
      ]);
      setJobs(jobsRes.jobs);
      acceptServerSettings(setRes.settings);
      setPermissions(setRes.permissions);
      setAdapters(setRes.adapters);
      setUpdates(updRes);
      setArchiveCount(archRes.count);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setToken('');
        saveToken('');
      }
    }
  }, [token, acceptServerSettings]);

  const refreshSetup = useCallback(async () => {
    if (!token) return;
    try {
      setSetupStatus(await apiRequest<OnboardingStatus>('/api/onboarding/status'));
    } catch {
      // older service without the wizard endpoints: leave it hidden
    }
  }, [token]);

  // Open the wizard by itself on first run (until it is finished or put off with "Sonra").
  useEffect(() => {
    if (!token || wizardAutoChecked.current) return;
    wizardAutoChecked.current = true;
    void (async () => {
      try {
        const st = await apiRequest<OnboardingStatus>('/api/onboarding/status');
        setSetupStatus(st);
        if (!st.completedAt && localStorage.getItem('savekit_setup_later') !== '1') setWizardOpen(true);
      } catch {
        // ignore
      }
    })();
  }, [token]);

  const closeWizard = useCallback(() => {
    localStorage.setItem('savekit_setup_later', '1');
    setWizardOpen(false);
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // While the socket is down, probe the service every few seconds; reload data once it is back.
  useEffect(() => {
    if (wsConnected) {
      setServiceDown(false);
      return;
    }
    const t = window.setInterval(async () => {
      try {
        const r = await fetch('/api/health', { cache: 'no-store' });
        if (r.ok) {
          setServiceDown(false);
          void refreshAll();
        } else setServiceDown(true);
      } catch {
        setServiceDown(true);
      }
    }, 3000);
    return () => window.clearInterval(t);
  }, [wsConnected, refreshAll]);

  useEffect(() => {
    if (!token) return;
    return connectWebSocket(
      token,
      (ev) => {
        const type = String(ev.type || '');
        if (type === 'job.created' && ev.job) {
          const created = ev.job as JobRecord;
          setJobs((prev) => [created, ...prev.filter((j) => j.id !== created.id)]);
        } else if (type === 'job.progress') {
          const id = String(ev.jobId || '');
          recordSpeed(id, ev.speedBps as number | null);
          // A retry comes with the whole job (when it runs again and why); progress ticks do not.
          const whole = ev.job as JobRecord | undefined;
          setJobs((prev) =>
            prev.map((j) =>
              j.id === id
                ? whole ?? {
                    ...j,
                    status: String(ev.status || j.status),
                    stage: String(ev.stage || j.stage),
                    engine: (ev.engine as string | null) ?? j.engine,
                    progress: typeof ev.progress === 'number' ? ev.progress : j.progress,
                    downloadedBytes: (ev.downloadedBytes as number | null) ?? j.downloadedBytes,
                    totalBytes: (ev.totalBytes as number | null) ?? j.totalBytes,
                    speedBps: (ev.speedBps as number | null) ?? j.speedBps,
                    etaSeconds: (ev.etaSeconds as number | null) ?? j.etaSeconds,
                    title: (ev.title as string | null) ?? j.title,
                    thumbnailUrl: (ev.thumbnailUrl as string | null) ?? j.thumbnailUrl,
                    uploader: (ev.uploader as string | null) ?? j.uploader,
                    // Merging names no half; remember that this file came in two.
                    stream: (ev.stream as JobRecord['stream']) ?? (ev.stage === 'processing' ? j.stream : null),
                  }
                : j,
            ),
          );
        } else if (
          (type === 'job.completed' || type === 'job.failed' || type === 'job.cancelled' || type === 'job.paused' || type === 'job.resumed') &&
          ev.job
        ) {
          const updated = ev.job as JobRecord;
          if (type !== 'job.paused' && type !== 'job.resumed') forgetSpeed(updated.id);
          setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
        } else if (type === 'library.changed') {
          setLibraryRevision((n) => n + 1);
        } else if (type === 'onboarding.updated') {
          void refreshSetup();
        } else if (type === 'pair.requests') {
          setPairRequests(Array.isArray(ev.requests) ? (ev.requests as PairRequest[]) : []);
        } else if (type === 'clipboard.detected' && typeof ev.url === 'string') {
          const detectedUrl = ev.url;
          const action = String(ev.action || 'notify');
          if (action === 'panel') {
            receive({ text: detectedUrl });
          } else if (action === 'notify') {
            toast({
              kind: 'info',
              title: 'Pano bağlantısı algılandı',
              body: detectedUrl,
              action: { label: 'İncele', onClick: () => receive({ text: detectedUrl }) },
            });
          }
        } else if (type === 'settings.updated' && ev.settings) {
          acceptServerSettings(ev.settings as UserSettings);
        } else if (type === 'permissions.updated' && Array.isArray(ev.permissions)) {
          setPermissions(ev.permissions as SitePermission[]);
        } else if (type === 'extension.outdated') {
          toast({
            kind: 'info',
            title: 'Eklenti güncellendi',
            body: `Yeni sürüm (${String(ev.expectedVersion || '')}) yeniden yükleniyor.`,
          });
        } else if (type === 'job.children' && typeof ev.parentId === 'string') {
          setChildProgress((prev) => ({
            ...prev,
            [ev.parentId as string]: {
              total: Number(ev.total || 0),
              done: Number(ev.done || 0),
              failed: Number(ev.failed || 0),
            },
          }));
          void refreshAll();
        } else if (type === 'queue.reordered' || type === 'domain.cooldown' || type === 'job.needs_auth') {
          void refreshAll();
        } else if (type === 'health.updated' || type === 'update.status' || type === 'adapter.warning' || type === 'subscription.checked') {
          void refreshAll();
        }
      },
      setWsConnected,
    );
  }, [token, refreshAll, refreshSetup, acceptServerSettings, toast, receive]);

  // Simple mode has no developer pages: never leave the user on one (e.g. after turning the mode off).
  useEffect(() => {
    if (savedSettings && !developer && DEV_PAGES.includes(page)) setPage('queue');
  }, [savedSettings, developer, page]);

  const jobsRef = useRef<JobRecord[]>(allJobs);
  jobsRef.current = allJobs;
  const activeJobs = useMemo(() => jobs.filter((j) => ACTIVE_STATUSES.includes(j.status)), [jobs]);

  // Jobs that just went from active to completed linger briefly in the queue with a check mark.
  const prevStatusRef = useRef<Record<string, string>>({});
  const [justCompleted, setJustCompleted] = useState<string[]>([]);
  useEffect(() => {
    const prev = prevStatusRef.current;
    const wasActive = (j: JobRecord) => Boolean(prev[j.id]) && ACTIVE_STATUSES.includes(prev[j.id]);
    const finishedJobs = jobs.filter((j) => j.status === 'completed' && wasActive(j));
    const failedJobs = jobs.filter((j) => j.status === 'failed' && wasActive(j));
    prevStatusRef.current = Object.fromEntries(jobs.map((j) => [j.id, j.status]));
    failedJobs.forEach((j) =>
      toast({
        kind: 'err',
        title: 'İndirme başarısız',
        body: `${j.title || j.url} — ${humanError(j.errorCategory)}`,
        action: { label: 'Tekrar dene', onClick: () => void handleJobAction(j.id, 'retry') },
      }),
    );
    finishedJobs.forEach((j) =>
      toast({
        kind: 'ok',
        title: 'İndirme tamamlandı',
        body: [j.title || j.url, [platformName(j.platform), j.totalBytes ? formatBytes(j.totalBytes) : null].filter(Boolean).join(' · ')]
          .filter(Boolean)
          .join(' — '),
        action: { label: playLabel(j.mediaType), onClick: () => void handleOpenFile(j.id) },
      }),
    );
    if (finishedJobs.length) pulseFrom('done', page === 'queue' ? '.job-list' : '.main');
    else if (failedJobs.length) pulseFrom('fail', page === 'queue' ? '.job-list' : '.main');
    const finished = finishedJobs.map((j) => j.id);
    if (finished.length === 0) return;
    setJustCompleted((ids) => [...ids, ...finished]);
    window.setTimeout(() => setJustCompleted((ids) => ids.filter((id) => !finished.includes(id))), DONE_LINGER_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);

  const queueJobs = useMemo(
    () => jobs.filter((j) => ACTIVE_STATUSES.includes(j.status) || justCompleted.includes(j.id)),
    [jobs, justCompleted],
  );

  const failedJobs = useMemo(
    () =>
      jobs
        .filter((j) => j.status === 'failed')
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
    [jobs],
  );

  /** Platforms that are currently in trouble, for the one-line notice on the queue page. */
  const troubled = useMemo(() => {
    const names = new Set<string>();
    adapters.filter((a) => a.status !== 'ok').forEach((a) => names.add(platformName(a.platform)));
    Object.entries(health?.platforms || {})
      .filter(([, p]) => p.status === 'red')
      .forEach(([k]) => names.add(platformName(k)));
    return [...names];
  }, [adapters, health]);
  const missingEngines = useMemo(
    () =>
      Object.entries(health?.engines || {})
        .filter(([, e]) => !engineOk(e))
        .map(([n]) => engineLabel(n)),
    [health],
  );

  const handleRetryFailed = async () => {
    if (failedJobs.length === 0) return;
    try {
      const res = await apiRequest<{ succeeded: number; failed: number }>('/api/jobs/bulk', {
        method: 'POST',
        body: JSON.stringify({ ids: failedJobs.map((j) => j.id), action: 'retry' }),
      });
      showNotice(`${res.succeeded} indirme yeniden kuyruğa alındı.`, res.failed === 0 ? 'ok' : 'err');
      void refreshAll();
    } catch (err) {
      showError('Yeniden denenemedi', err);
    }
  };

  const runBulk = async (ids: string[], action: 'pause' | 'resume' | 'cancel' | 'retry') => {
    if (ids.length === 0) return;
    try {
      const res = await apiRequest<{ succeeded: number; failed: number }>('/api/jobs/bulk', {
        method: 'POST',
        body: JSON.stringify({ ids, action }),
      });
      showNotice(`Toplu işlem: ${res.succeeded} başarılı${res.failed ? `, ${res.failed} başarısız` : ''}.`);
      void refreshAll();
    } catch (err) {
      showError('Toplu işlem başarısız', err);
    }
  };

  /** Show the new order at once; tell the service when the move is final. */
  const reorder = (ids: string[], commit: boolean) => {
    const next = ids.length > 0 ? applyOrder(jobsRef.current, ids) : jobsRef.current;
    if (ids.length > 0) {
      jobsRef.current = next;
      setJobs(next);
    }
    if (!commit) return;
    const order = groupQueue(next).queued.map((j) => j.id);
    apiRequest('/api/jobs/reorder', { method: 'POST', body: JSON.stringify({ ids: order }) }).catch((err) => {
      showError('Sıralama güncellenemedi', err);
      void refreshAll();
    });
  };

  const moveJob = (id: string, by: -1 | 1 | 'top') => {
    const ids = groupQueue(jobsRef.current).queued.map((j) => j.id);
    const from = ids.indexOf(id);
    const to = by === 'top' ? 0 : from + by;
    if (from < 0 || to < 0 || to >= ids.length || to === from) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    reorder(ids, true);
  };

  const cancelJob = async (id: string) => {
    const job = jobsRef.current.find((j) => j.id === id);
    try {
      await apiRequest(`/api/jobs/${id}/cancel`, { method: 'POST' });
      toast({
        title: 'İptal edildi',
        body: job?.title || job?.url,
        duration: 8000,
        action: { label: 'Geri al', onClick: () => void handleJobAction(id, 'retry') },
      });
      void refreshAll();
    } catch (err) {
      showError('İptal edilemedi', err);
    }
  };

  const setQueuePaused = (paused: boolean) =>
    apiRequest(paused ? '/api/queue/pause' : '/api/queue/resume', { method: 'POST' })
      .then(refreshAll)
      .catch((err) => showError(paused ? 'Kuyruk duraklatılamadı' : 'Kuyruk sürdürülemedi', err));

  const handleJobAction = async (jobId: string, action: 'pause' | 'resume' | 'retry' | 'start-now' | 'stop-recording') => {
    try {
      await apiRequest(`/api/jobs/${jobId}/${action}`, { method: 'POST' });
      void refreshAll();
    } catch (err) {
      showError('İşlem başarısız.', err);
    }
  };

  const handleOpenFile = async (jobId: string) => {
    try {
      await apiRequest('/api/open-file', { method: 'POST', body: JSON.stringify({ jobId }) });
    } catch (err) {
      showError('Dosya açılamadı.', err);
    }
  };

  const handleOpenFolder = async (jobId: string) => {
    try {
      await apiRequest('/api/open-folder', { method: 'POST', body: JSON.stringify({ jobId }) });
    } catch (err) {
      showError('Klasör açılamadı.', err);
    }
  };

  const refreshJobs = useCallback(() => void refreshAll(), [refreshAll]);
  const libraryChanged = useCallback(() => setLibraryRevision((n) => n + 1), []);
  const goQueue = useCallback(() => {
    setPage('queue');
    setFocusSignal((n) => n + 1);
  }, []);

  /** Take jobs out of the list, with their files or without; the toast can bring them back. */
  const removeJobs = (ids: string[], withFiles = false) => {
    if (ids.length === 0) return;
    const first = jobsRef.current.find((j) => j.id === ids[0]);
    remove({
      keys: ids.map((id) => `job:${id}`),
      title: withFiles ? 'Geri Dönüşüm Kutusu’na taşınıyor' : ids.length > 1 ? `${ids.length} kayıt kaldırıldı` : 'Listeden kaldırıldı',
      body: ids.length > 1 ? (withFiles ? `${ids.length} indirme, dosyalarıyla birlikte` : undefined) : first?.title || first?.url,
      commit: async (init) => {
        const res = await apiRequest<{ failed: number }>('/api/jobs/bulk', {
          ...init,
          method: 'POST',
          body: JSON.stringify({ ids, action: withFiles ? 'delete_with_files' : 'delete' }),
        });
        await refreshAll();
        if (withFiles) setLibraryRevision((n) => n + 1);
        if (res.failed > 0) throw new Error(`${res.failed} kayıt silinemedi.`);
      },
    });
  };

  // One object that never changes, so a progress tick re-renders only the card it belongs to.
  const latest = useRef({ handleJobAction, cancelJob, handleOpenFile, handleOpenFolder, moveJob });
  latest.current = { handleJobAction, cancelJob, handleOpenFile, handleOpenFolder, moveJob };
  const jobActions = useMemo<JobActions>(
    () => ({
      pause: (id) => void latest.current.handleJobAction(id, 'pause'),
      resume: (id) => void latest.current.handleJobAction(id, 'resume'),
      cancel: (id) => void latest.current.cancelJob(id),
      startNow: (id) => void latest.current.handleJobAction(id, 'start-now'),
      stopRecording: (id) => void latest.current.handleJobAction(id, 'stop-recording'),
      openFile: (id) => void latest.current.handleOpenFile(id),
      openFolder: (id) => void latest.current.handleOpenFolder(id),
      move: (id, by) => latest.current.moveJob(id, by),
      toggleSelect: (id) => setSelectedJobIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])),
      details: setDetailsId,
    }),
    [],
  );

  /** Save the whole draft (text/number edits). */
  const handleSaveSettings = async () => {
    if (!settings) return;
    setSavingSettings(true);
    setFieldErrors({});
    try {
      const res = await apiRequest<{ settings: UserSettings }>('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });
      setSavedSettings(res.settings);
      setSettings(res.settings);
      showNotice('Ayarlar kaydedildi.', 'ok');
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFieldErrors(err.fields);
      showError('Ayarlar kaydedilemedi', err);
    } finally {
      setSavingSettings(false);
    }
  };

  /** Save one change at once (switches, segmented choices). Other pending draft edits stay pending. */
  const saveNow = async (patch: Partial<UserSettings>): Promise<UserSettings | null> => {
    try {
      const res = await apiRequest<{ settings: UserSettings }>('/api/settings', { method: 'PATCH', body: JSON.stringify(patch) });
      const next = res.settings;
      setSavedSettings(next);
      setSettings((prev) => {
        if (!prev || !dirtyRef.current) return next;
        const merged = { ...prev } as unknown as Record<string, unknown>;
        for (const k of Object.keys(patch)) merged[k] = (next as unknown as Record<string, unknown>)[k];
        return merged as unknown as UserSettings;
      });
      return next;
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFieldErrors(err.fields);
      showError('Ayar kaydedilemedi', err);
      return null;
    }
  };

  const replaceSettings = (next: UserSettings) => {
    setSavedSettings(next);
    setSettings(next);
    setFieldErrors({});
  };

  // Ctrl+S saves pending edits; leaving the window with pending edits asks first.
  const saveRef = useRef(handleSaveSettings);
  saveRef.current = handleSaveSettings;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirtyRef.current) void saveRef.current();
      }
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  // Shortcuts and paste-anywhere. Nothing fires while typing, except Ctrl K.
  const blocked = !token || wizardOpen;
  useEffect(() => {
    if (blocked) return;
    let goUntil = 0;
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteOpen((open) => !open);
        return;
      }
      if (isField(e.target) || paletteOpen || shortcutsOpen) return;
      if ((e.ctrlKey || e.metaKey) && key === 'a' && developer && page === 'queue') {
        e.preventDefault();
        setSelectedJobIds(jobsRef.current.filter((j) => ACTIVE_STATUSES.includes(j.status)).map((j) => j.id));
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        setPage('queue');
        setFocusSignal((n) => n + 1);
      } else if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (Date.now() < goUntil && GO_KEYS[key]) {
        goUntil = 0;
        e.preventDefault();
        setPage(GO_KEYS[key]);
      } else {
        goUntil = key === 'g' ? Date.now() + 1200 : 0;
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isField(e.target)) return;
      const text = e.clipboardData?.getData('text') ?? '';
      if (extractLinks(text).length === 0) return;
      e.preventDefault();
      receive({ text });
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
    };
  }, [blocked, paletteOpen, shortcutsOpen, developer, page, receive]);

  // A settings group picked in the palette: scroll to it once the page is there.
  useEffect(() => {
    if (!settingsTarget || page !== 'settings') return;
    const t = window.setTimeout(() => {
      const group = [...document.querySelectorAll<HTMLElement>('.settings-section')].find((el) => el.getAttribute('aria-label') === settingsTarget);
      group?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      setSettingsTarget(null);
    }, 320);
    return () => window.clearTimeout(t);
  }, [settingsTarget, page, reduceMotion]);

  const decidePair = useCallback(
    async (id: string, approve: boolean) => {
      try {
        await apiRequest(`/api/pair/requests/${encodeURIComponent(id)}/${approve ? 'approve' : 'deny'}`, { method: 'POST' });
        setPairRequests((prev) => prev.filter((r) => r.id !== id));
        toast(approve ? { kind: 'ok', title: 'Eklenti bağlandı', body: 'Sitelerdeki SaveKit butonları artık çalışır.' } : { title: 'Bağlantı isteği reddedildi' });
        void refreshSetup();
      } catch (err) {
        toast({ kind: 'err', title: 'İşlem yapılamadı', body: err instanceof Error ? err.message : String(err) });
        apiRequest<{ requests: PairRequest[] }>('/api/pair/requests')
          .then((r) => setPairRequests(r.requests))
          .catch(() => {});
      }
    },
    [toast, refreshSetup],
  );

  const locale = resolveLocale(settings?.language);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const tr = (key: TranslationKey) => t(key, locale);
  const statusLabel = (status: string) => {
    const key = ('status.' + status) as TranslationKey;
    const label = tr(key);
    return label === key ? STATUS_LABELS[status] || status : label;
  };

  const navItems: Array<{ key: PageKey; label: string; icon: typeof Download; group: NavGroup; dev?: boolean; badge?: number }> = [
    { key: 'queue', label: tr('nav.queue'), icon: Download, group: 'download', badge: activeJobs.length },
    { key: 'library', label: tr('nav.library'), icon: Library, group: 'download' },
    { key: 'subscriptions', label: tr('nav.subscriptions'), icon: Rss, group: 'automation' },
    { key: 'rules', label: tr('nav.rules'), icon: Workflow, group: 'automation', dev: true },
    { key: 'schedule', label: tr('nav.schedule'), icon: CalendarClock, group: 'automation', dev: true },
    { key: 'convert', label: tr('nav.convert'), icon: ArrowLeftRight, group: 'tools', dev: true },
    { key: 'import', label: tr('nav.import'), icon: FolderInput, group: 'tools', dev: true },
    {
      key: 'health',
      label: tr('nav.health'),
      icon: HeartPulse,
      group: 'system',
      dev: true,
      badge: adapters.filter((a) => a.status !== 'ok').length || undefined,
    },
    { key: 'settings', label: tr('nav.settings'), icon: Settings, group: 'system' },
  ];
  const visibleNav = navItems.filter((i) => developer || !i.dev);
  const navGroups: Array<{ key: NavGroup; label: string }> = developer
    ? [
        { key: 'download', label: tr('nav.group.download') },
        { key: 'automation', label: tr('nav.group.automation') },
        { key: 'tools', label: tr('nav.group.tools') },
        { key: 'system', label: tr('nav.group.system') },
      ]
    : [{ key: 'download', label: '' }];

  const goHealth = (tab: HealthTab) => {
    setHealthTab(tab);
    setPage('health');
  };

  const enterProps = pageProps(reduceMotion);

  const renderNavButton = (item: (typeof navItems)[number]) => {
    const Icon = item.icon;
    return (
      <button
        key={item.key}
        type="button"
        className="nav-btn"
        aria-current={page === item.key ? 'page' : undefined}
        onClick={(e) => {
          if (item.key !== page) {
            const r = e.currentTarget.getBoundingClientRect();
            pulseBackdrop('page', r.right, r.top + r.height / 2);
          }
          setPage(item.key);
        }}
      >
        {page === item.key ? (
          <motion.span
            layoutId="nav-active"
            className="nav-active-bg"
            transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 46 }}
          />
        ) : null}
        <span className="nav-btn-left">
          <Icon size={16} strokeWidth={1.75} />
          <span>{item.label}</span>
        </span>
        <AnimatePresence initial={false}>
          {item.badge ? (
            <motion.span
              key="badge"
              className="nav-badge"
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={{ duration: 0.18, ease: EASE_OUT }}
            >
              <AnimatedNumber value={item.badge} />
            </motion.span>
          ) : null}
        </AnimatePresence>
      </button>
    );
  };

  const running = activeJobs.some((j) => j.status !== 'paused');
  const commands: Command[] = [
    { id: 'paste', group: 'Eylemler', label: 'Bağlantı yapıştır', icon: Download, hint: '/', keywords: 'indir incele link url', run: () => { setPage('queue'); setFocusSignal((n) => n + 1); } },
    ...(activeJobs.length > 0
      ? [
          running
            ? { id: 'pause', group: 'Eylemler', label: 'Tümünü duraklat', icon: Pause, keywords: 'durdur beklet', run: () => void setQueuePaused(true) }
            : { id: 'resume', group: 'Eylemler', label: 'Kuyruğa devam et', icon: Play, keywords: 'başlat sürdür', run: () => void setQueuePaused(false) },
        ]
      : []),
    ...(failedJobs.length > 0
      ? [{ id: 'retry', group: 'Eylemler', label: 'Başarısızları tekrar dene', icon: RotateCcw, hint: String(failedJobs.length), keywords: 'hata yeniden', run: () => void handleRetryFailed() }]
      : []),
    {
      id: 'theme',
      group: 'Eylemler',
      label: theme.resolved === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç',
      icon: theme.resolved === 'dark' ? Sun : Moon,
      keywords: 'görünüm renk karanlık aydınlık',
      run: () => theme.setPref(theme.resolved === 'dark' ? 'light' : 'dark'),
    },
    { id: 'shortcuts', group: 'Eylemler', label: 'Klavye kısayolları', icon: Keyboard, hint: '?', keywords: 'tuş yardım', run: () => setShortcutsOpen(true) },
    ...visibleNav.map((n) => ({ id: `page-${n.key}`, group: 'Sayfalar', label: n.label, icon: n.icon, keywords: 'sayfa git aç', run: () => setPage(n.key) })),
    ...SETTINGS_GROUPS.filter((g) => developer || !g.dev).map((g) => ({
      id: `settings-${g.title}`,
      group: 'Ayarlar',
      label: `Ayarlar › ${g.title}`,
      icon: SlidersHorizontal,
      keywords: g.keywords,
      searchOnly: true,
      run: () => {
        setSettingsTarget(g.title);
        setPage('settings');
      },
    })),
    ...jobs
      .filter((j) => j.status === 'completed' && j.fileExists !== false)
      .map((j) => ({
        id: j.id,
        group: 'İndirdiklerin',
        label: j.title || j.url,
        icon: Library,
        hint: playLabel(j.mediaType),
        keywords: `${platformName(j.platform)} ${j.uploader ?? ''}`,
        searchOnly: true,
        run: () => void handleOpenFile(j.id),
      })),
  ];

  const setupIncomplete = Boolean(setupStatus && !setupStatus.completedAt);

  return (
    <ModeProvider developer={developer}>
      <AmbientBackdrop activity={activeJobs.length} />
      <div className="shell" data-mode={developer ? 'developer' : 'simple'}>
        <aside className="sidebar">
          <div>
            <div className="brand-row">
              <h1 className="brand-mark">SaveKit</h1>
              <span className="live-indicator" title="Yerel servis bağlantısı">
                <span className={`dot ${wsConnected ? 'ok' : health ? 'warn' : 'err'}`} />
                {wsConnected ? 'Canlı' : health ? 'Hazır' : 'Kapalı'}
              </span>
            </div>

            <nav className="nav" aria-label="Ana menü">
              {developer
                ? navGroups.map((g) => {
                    const items = visibleNav.filter((i) => i.group === g.key);
                    if (items.length === 0) return null;
                    return (
                      <div key={g.key} className="nav-group" role="group" aria-label={g.label}>
                        <div className="nav-group-label">{g.label}</div>
                        {items.map(renderNavButton)}
                      </div>
                    );
                  })
                : visibleNav.map(renderNavButton)}
            </nav>
          </div>

          <div className="sidebar-foot">
            {token ? (
              <button type="button" className="btn btn-sm palette-launch" onClick={() => setPaletteOpen(true)}>
                <span className="palette-launch-label">
                  <Search size={14} strokeWidth={1.75} />
                  <span>Ara</span>
                </span>
                <kbd>Ctrl K</kbd>
              </button>
            ) : null}
            {token && setupIncomplete ? (
              <button type="button" className="btn btn-sm setup-launch" onClick={() => setWizardOpen(true)}>
                <ListChecks size={14} strokeWidth={1.75} />
                <span>Kurulumu tamamla</span>
                <span className="setup-launch-dot" aria-label="tamamlanmadı" />
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => theme.setPref(theme.resolved === 'dark' ? 'light' : 'dark')}
              aria-label={theme.resolved === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç'}
            >
              {theme.resolved === 'dark' ? <Sun size={14} strokeWidth={1.75} /> : <Moon size={14} strokeWidth={1.75} />}
              <span>{theme.resolved === 'dark' ? 'Açık tema' : 'Koyu tema'}</span>
            </button>
            <div className="sidebar-version mono-metric">
              <span className="sidebar-version-text">
                {developer ? '127.0.0.1 · ' : ''}v{health?.version || '0.1.0'}
              </span>
              {developer ? <span className="dev-badge">geliştirici</span> : null}
            </div>
          </div>
        </aside>

        <main className={`main${(page === 'queue' || page === 'library') && token ? ' main--wide' : ''}`}>
          {!token ? (
            <motion.section className="panel login-card" {...enterProps}>
              <h2 className="page-title">Yerel servis bağlantısı</h2>
              <p className="page-sub">
                Panel yalnızca yetkili yerel oturumla açılır. Sistem tepsisinden "Paneli Aç" diyebilir veya yerel yapılandırmadaki
                erişim belirtecini girebilirsin.
              </p>
              <form
                className="login-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!tokenInput.trim()) return;
                  saveToken(tokenInput.trim());
                  setToken(tokenInput.trim());
                }}
              >
                <input
                  className="input mono"
                  type="password"
                  placeholder="SaveKit token"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                />
                <button className="btn btn-primary" type="submit">
                  Bağlan
                </button>
              </form>
            </motion.section>
          ) : (
            <Suspense fallback={null}>
              <AnimatePresence mode="wait">
                {page === 'queue' && (
                  <QueuePage
                    key="queue"
                    tr={tr}
                    settings={savedSettings}
                    health={health}
                    jobs={jobs}
                    queueJobs={queueJobs}
                    failedJobs={failedJobs}
                    cooldowns={cooldowns}
                    childProgress={childProgress}
                    troubled={troubled}
                    missingEngines={missingEngines}
                    actions={jobActions}
                    onReorder={reorder}
                    selectedIds={selectedJobIds}
                    onSelectionChange={setSelectedJobIds}
                    onBulk={runBulk}
                    onQueuePaused={(paused) => void setQueuePaused(paused)}
                    onRetry={(id) => void handleJobAction(id, 'retry')}
                    onRetryFailed={() => void handleRetryFailed()}
                    onDelete={(id) => removeJobs([id])}
                    onQueued={(job) => {
                      pulseFrom('start', '.composer');
                      if (job) setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
                      void refreshAll();
                    }}
                    incoming={incoming}
                    onIncomingConsumed={clearIncoming}
                    focusSignal={focusSignal}
                    toast={toast}
                    onOpenSetup={() => setWizardOpen(true)}
                    onShowPlatforms={() => goHealth('platforms')}
                    onShowHistory={() => {
                      setLibraryTab('items');
                      setPage('library');
                    }}
                  />
                )}

                {page === 'library' && (
                  <motion.section key="library" {...enterProps}>
                    <LibraryPage
                      title={tr('nav.library')}
                      developer={developer}
                      tab={libraryTab}
                      onTab={setLibraryTab}
                      jobs={jobs}
                      statusLabel={statusLabel}
                      actions={jobActions}
                      onRetry={(ids) => void runBulk(ids, 'retry')}
                      onRemoveJobs={removeJobs}
                      revision={libraryRevision}
                      onChanged={libraryChanged}
                      hidden={hidden}
                      remove={remove}
                      toast={toast}
                      onError={showError}
                      onJobsChanged={refreshJobs}
                      onGoQueue={goQueue}
                    />
                  </motion.section>
                )}

                {page === 'subscriptions' && (
                  <SubscriptionsPage
                    settings={settings}
                    onSettingsChanged={acceptServerSettings}
                    onRefreshAll={refreshAll}
                    showNotice={showNotice}
                    showError={showError}
                  />
                )}

                {page === 'rules' && settings && (
                  <RulesPage
                    settings={settings}
                    onChangeSettings={setSettings}
                    onSaveSettings={handleSaveSettings}
                    saving={savingSettings}
                    fieldErrors={fieldErrors}
                    onNotice={showNotice}
                    onError={showError}
                  />
                )}

                {page === 'schedule' && settings && (
                  <SchedulePage
                    settings={settings}
                    jobs={jobs}
                    onChangeSettings={setSettings}
                    onSaveSettings={handleSaveSettings}
                    onRefreshJobs={refreshAll}
                    saving={savingSettings}
                    fieldErrors={fieldErrors}
                    onNotice={showNotice}
                    onError={showError}
                  />
                )}

                {page === 'import' && settings && (
                  <ImportExportPage
                    settings={settings}
                    onChangeSettings={setSettings}
                    onSaveSettings={handleSaveSettings}
                    onRefreshJobs={refreshAll}
                    onInspectUrl={(u) => receive({ text: u })}
                    onNotice={showNotice}
                    onError={showError}
                  />
                )}

                {page === 'convert' && <ConvertPage onRefreshAll={refreshAll} showNotice={showNotice} showError={showError} />}

                {page === 'health' && (
                  <HealthPage
                    tab={healthTab}
                    onTabChange={setHealthTab}
                    token={token}
                    health={health}
                    adapters={adapters}
                    permissions={permissions}
                    updates={updates}
                    onRefreshAll={refreshAll}
                    showNotice={showNotice}
                    showError={showError}
                  />
                )}

                {page === 'settings' && settings && (
                  <SettingsPage
                    settings={settings}
                    savedSettings={savedSettings}
                    onDraftChange={setSettings}
                    saveNow={saveNow}
                    onSettingsReplaced={replaceSettings}
                    fieldErrors={fieldErrors}
                    developer={developer}
                    themePref={theme.pref}
                    onThemePref={theme.setPref}
                    setupStatus={setupStatus}
                    onOpenWizard={() => setWizardOpen(true)}
                    token={token}
                    version={health?.version || '0.1.0'}
                    archiveCount={archiveCount}
                    onArchiveCleared={() => setArchiveCount(0)}
                    showNotice={showNotice}
                    showError={showError}
                    toast={toast}
                    onRefreshAll={refreshAll}
                  />
                )}
              </AnimatePresence>
            </Suspense>
          )}
        </main>
      </div>
      <UnsavedBar
        count={dirtyKeys.length}
        saving={savingSettings}
        onSave={() => void handleSaveSettings()}
        onDiscard={() => {
          if (savedSettings) setSettings(savedSettings);
          setFieldErrors({});
        }}
      />
      <SetupWizard
        open={wizardOpen && Boolean(token)}
        status={setupStatus}
        refreshStatus={refreshSetup}
        jobs={jobs}
        onClose={closeWizard}
        onFinish={() => {
          setWizardOpen(false);
          void refreshSetup();
          showNotice('Kurulum tamamlandı. İyi indirmeler.', 'ok');
        }}
        onOpenFolder={(id) => void handleOpenFolder(id)}
        toast={toast}
        pairRequests={pairRequests}
        onDecidePair={decidePair}
      />
      {token && !(wizardOpen && Boolean(token)) && pairRequests.length ? (
        <PairApproval requests={pairRequests} onDecide={decidePair} floating />
      ) : null}
      <AnimatePresence>
        {serviceDown ? (
          <motion.div
            key="service-down"
            className="service-down"
            role="alert"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -16 }}
            transition={{ duration: 0.3, ease: EASE_OUT }}
          >
            <span className="service-down-dot" aria-hidden="true" />
            <span>
              <strong>SaveKit servisi kapalı.</strong> Masaüstündeki SaveKit kısayoluna tıkla; açılınca bu pencere kendiliğinden bağlanır.
            </span>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} onLinks={(text) => receive({ text })} />
      <JobSheet
        job={developer ? jobs.find((j) => j.id === detailsId) ?? null : null}
        onClose={() => setDetailsId(null)}
        onRetry={(id) => {
          setDetailsId(null);
          void handleJobAction(id, 'retry');
        }}
        onOpenFile={(id) => void handleOpenFile(id)}
        onOpenFolder={(id) => void handleOpenFolder(id)}
      />
      <ShortcutSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <DropZone enabled={!blocked} onDrop={handleDrop} />
      <ToastStack toasts={toasts} dismiss={dismissToast} />
    </ModeProvider>
  );
}
