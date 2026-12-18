import { t, resolveLocale, type TranslationKey } from './i18n';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CalendarClock,
  Download,
  FolderInput,
  HeartPulse,
  Library,
  ListChecks,
  Moon,
  Pause,
  Play,
  Rss,
  RotateCcw,
  Settings,
  Sun,
  Trash2,
  Workflow,
  X,
  FolderOpen,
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
  formatEta,
  formatSpeed,
  isHttpUrl,
  saveToken,
  STATUS_LABELS,
} from './api';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { AnimatedNumber, DoneCheck, EASE_OUT, pageProps, rowVariants } from './components/motionKit';
import { PasteComposer } from './components/PasteComposer';
import { SetupWizard } from './components/SetupWizard';
import { PairApproval } from './components/PairApproval';
import { EmptyQueue } from './components/EmptyQueue';
import { pulseBackdrop, pulseFrom } from './components/backdropBus';
import { QueueRail, platformName } from './components/QueueRail';
import { StatsStrip } from './components/StatsStrip';
import { ToastStack, useToasts, type ToastKind } from './components/Toasts';
import { Segmented } from './components/ui';
import { UnsavedBar } from './components/UnsavedBar';
import { ModeProvider } from './design/mode';
import { useTheme } from './design/theme';
import { humanError } from './design/humanError';
import { engineLabel, engineOk } from './design/engines';
import { HistoryView, PlayIcon, playLabel } from './pages/HistoryView';
import type { HealthTab } from './pages/HealthPage';

const RulesPage = lazy(() => import('./pages/RulesPage').then((m) => ({ default: m.RulesPage })));
const SchedulePage = lazy(() => import('./pages/SchedulePage').then((m) => ({ default: m.SchedulePage })));
const ImportExportPage = lazy(() => import('./pages/ImportExport').then((m) => ({ default: m.ImportExportPage })));
const SubscriptionsPage = lazy(() => import('./pages/SubscriptionsPage').then((m) => ({ default: m.SubscriptionsPage })));
const LibraryPage = lazy(() => import('./pages/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const ConvertPage = lazy(() => import('./pages/ConvertPage').then((m) => ({ default: m.ConvertPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const HealthPage = lazy(() => import('./pages/HealthPage').then((m) => ({ default: m.HealthPage })));

type PageKey = 'queue' | 'library' | 'subscriptions' | 'settings' | 'rules' | 'schedule' | 'convert' | 'import' | 'health';
type LibraryTab = 'recent' | 'items';
type NavGroup = 'download' | 'automation' | 'tools' | 'system';

/** Pages that exist only with developer options on; simple mode falls back to the queue. */
const DEV_PAGES: PageKey[] = ['rules', 'schedule', 'convert', 'import', 'health'];

const ACTIVE_STATUSES = ['queued', 'downloading', 'recording', 'processing', 'paused', 'waiting_retry', 'scheduled', 'needs_auth'];
/** How long a just-finished job stays in the queue showing its drawn check mark. */
const DONE_LINGER_MS = 2600;
/** Failed jobs shown in the queue's "Başarısız" block (the rest stay in Library › Son indirilenler). */
const FAILED_IN_QUEUE = 5;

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
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('recent');
  const [healthTab, setHealthTab] = useState<HealthTab>('status');
  const [wsConnected, setWsConnected] = useState(false);
  // The local service stopped (tray "Çıkış", crash): the panel window may still be open.
  const [serviceDown, setServiceDown] = useState(false);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  // `settings` is the editable draft; `savedSettings` is what the service has. Text and number
  // fields edit the draft (Unsaved bar / Ctrl+S); switches and choices save at once (saveNow).
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [savedSettings, setSavedSettings] = useState<UserSettings | null>(null);
  const [permissions, setPermissions] = useState<SitePermission[]>([]);
  const [adapters, setAdapters] = useState<AdapterReport[]>([]);
  const [updates, setUpdates] = useState<UpdatesStatus | null>(null);
  const [archiveCount, setArchiveCount] = useState<number>(0);

  // Paste composer: a URL pasted anywhere on the page, ?inspect=<url> from extension, and "/" focus requests
  const [pendingUrl, setPendingUrl] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const inspect = params.get('inspect');
    if (inspect && isHttpUrl(inspect)) {
      params.delete('inspect');
      const clean = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${clean ? `?${clean}` : ''}`);
      return inspect.trim();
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
  const [cooldowns, setCooldowns] = useState<Array<{ domain: string; remainingSec: number; consecutiveCount: number }>>([]);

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

  // "/" focuses the link box; pasting a link anywhere (outside a text field) opens it in the composer.
  useEffect(() => {
    const editable = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || editable(e.target)) return;
      e.preventDefault();
      setPage('queue');
      setFocusSignal((n) => n + 1);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (editable(e.target)) return;
      const text = e.clipboardData?.getData('text') ?? '';
      if (!isHttpUrl(text)) return;
      e.preventDefault();
      setPage('queue');
      setPendingUrl(text.trim());
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
    };
  }, []);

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

    apiRequest<{ cooldowns: Array<{ domain: string; remainingSec: number; consecutiveCount: number }> }>('/api/queue/cooldowns')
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
          setJobs((prev) =>
            prev.map((j) =>
              j.id === id
                ? {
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
                  }
                : j,
            ),
          );
        } else if (
          (type === 'job.completed' || type === 'job.failed' || type === 'job.cancelled' || type === 'job.paused' || type === 'job.resumed') &&
          ev.job
        ) {
          const updated = ev.job as JobRecord;
          setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
        } else if (type === 'onboarding.updated') {
          void refreshSetup();
        } else if (type === 'pair.requests') {
          setPairRequests(Array.isArray(ev.requests) ? (ev.requests as PairRequest[]) : []);
        } else if (type === 'clipboard.detected' && typeof ev.url === 'string') {
          const detectedUrl = ev.url;
          const action = String(ev.action || 'notify');
          if (action === 'panel') {
            setPage('queue');
            setPendingUrl(detectedUrl);
          } else if (action === 'notify') {
            toast({
              kind: 'info',
              title: 'Pano bağlantısı algılandı',
              body: detectedUrl,
              action: {
                label: 'İncele',
                onClick: () => {
                  setPage('queue');
                  setPendingUrl(detectedUrl);
                },
              },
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
  }, [token, refreshAll, refreshSetup, acceptServerSettings, toast]);

  // Simple mode has no developer pages: never leave the user on one (e.g. after turning the mode off).
  useEffect(() => {
    if (savedSettings && !developer && DEV_PAGES.includes(page)) setPage('queue');
  }, [savedSettings, developer, page]);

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

  const toggleJobSelect = (id: string) => {
    setSelectedJobIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runBulk = async (ids: string[], action: 'pause' | 'resume' | 'cancel' | 'retry' | 'delete' | 'delete_with_files') => {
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

  const handleMoveJob = async (id: string, position: 'top' | 'bottom') => {
    try {
      await apiRequest(`/api/jobs/${id}/move`, { method: 'POST', body: JSON.stringify({ position }) });
      void refreshAll();
    } catch (err) {
      showError('Sıralama güncellenemedi', err);
    }
  };

  const handleStartJobNow = async (id: string) => {
    try {
      await apiRequest(`/api/jobs/${id}/start-now`, { method: 'POST' });
      void refreshAll();
    } catch (err) {
      showError('İş başlatılamadı', err);
    }
  };

  const handleJobAction = async (jobId: string, action: 'pause' | 'resume' | 'cancel' | 'retry') => {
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

  const handleDeleteJob = async (jobId: string) => {
    try {
      await apiRequest(`/api/jobs/${jobId}`, { method: 'DELETE' });
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
    } catch (err) {
      showError('Kayıt silinemedi.', err);
    }
  };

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
  const rows = rowVariants(reduceMotion);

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

        <main className={`main${page === 'queue' && token ? ' main--wide' : ''}`}>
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
                  <motion.section key="queue" {...enterProps}>
                    <header className="page-header">
                      <div>
                        <h2 className="page-title">{tr('nav.queue')}</h2>
                        <p className="page-sub">{tr('queue.help')}</p>
                      </div>
                      {activeJobs.length > 0 ? (
                        <div className="page-actions">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => apiRequest('/api/queue/pause', { method: 'POST' }).then(refreshAll)}
                          >
                            <Pause size={14} /> {tr('queue.pauseAll')}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => apiRequest('/api/queue/resume', { method: 'POST' }).then(refreshAll)}
                          >
                            <Play size={14} /> {tr('queue.resume')}
                          </button>
                        </div>
                      ) : null}
                    </header>

                    {troubled.length > 0 || missingEngines.length > 0 ? (
                      <div className="notice-strip warn" role="status">
                        <AlertTriangle size={15} strokeWidth={1.9} aria-hidden="true" />
                        <span className="notice-strip-text">
                          {troubled.length > 0
                            ? `${troubled.join(', ')} indirmeleri şu an sorunlu olabilir. SaveKit kendiliğinden onarmayı deniyor.`
                            : `Bir indirme motoru eksik (${missingEngines.join(', ')}). Kurulum yardımcısı tek tıkla kurar.`}
                        </span>
                        {troubled.length === 0 ? (
                          <button type="button" className="btn btn-sm" onClick={() => setWizardOpen(true)}>
                            Kur
                          </button>
                        ) : developer ? (
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => goHealth('platforms')}>
                            Ayrıntılar
                          </button>
                        ) : null}
                      </div>
                    ) : null}

                    <div className="queue-layout">
                      <div className="queue-main">
                        <PasteComposer
                          settings={settings}
                          toast={toast}
                          pendingUrl={pendingUrl}
                          onPendingConsumed={() => setPendingUrl(null)}
                          focusSignal={focusSignal}
                          onQueued={(job) => {
                            pulseFrom('start', '.composer');
                            if (job) setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
                            void refreshAll();
                          }}
                        />

                        <StatsStrip jobs={jobs} />

                        {cooldowns.length > 0 ? (
                          <div className="notice-strip" role="status">
                            <span className="notice-strip-text">
                              <strong>Kısa mola:</strong> {cooldowns.map((c) => `${c.domain} (${Math.ceil(c.remainingSec)} sn)`).join(' · ')}
                              {' '}çok istek algıladığı için bekliyor, sonra kendiliğinden devam eder.
                            </span>
                          </div>
                        ) : null}

                        {developer && selectedJobIds.length > 0 ? (
                          <div className="bulk-bar" role="toolbar" aria-label="Toplu işlem">
                            <span className="bulk-count">{selectedJobIds.length} seçili</span>
                            <button type="button" className="btn btn-sm" onClick={() => void runBulk(selectedJobIds, 'pause').then(() => setSelectedJobIds([]))}>
                              {tr('queue.pause')}
                            </button>
                            <button type="button" className="btn btn-sm" onClick={() => void runBulk(selectedJobIds, 'resume').then(() => setSelectedJobIds([]))}>
                              {tr('queue.continue')}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => void runBulk(selectedJobIds, 'cancel').then(() => setSelectedJobIds([]))}
                            >
                              {tr('queue.cancel')}
                            </button>
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelectedJobIds([])}>
                              {tr('queue.clear')}
                            </button>
                          </div>
                        ) : null}

                        <motion.div className="job-list">
                          <AnimatePresence mode="popLayout">
                            {queueJobs.length === 0 ? (
                              <motion.div
                                key="empty"
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1, transition: { duration: 0.3, delay: 0.1 } }}
                                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                              >
                                <EmptyQueue />
                              </motion.div>
                            ) : (
                              queueJobs.map((job, i) => {
                                const done = job.status === 'completed';
                                return (
                                  <motion.article
                                    key={job.id}
                                    layout={!reduceMotion}
                                    custom={i}
                                    variants={rows}
                                    initial="hidden"
                                    animate="show"
                                    exit="exit"
                                    className="job-row"
                                  >
                                    <div className="job-top">
                                      <div className="job-main">
                                        <div className="job-title job-title-row">
                                          {developer && !done ? (
                                            <input
                                              type="checkbox"
                                              checked={selectedJobIds.includes(job.id)}
                                              onChange={() => toggleJobSelect(job.id)}
                                              aria-label={tr('queue.select')}
                                            />
                                          ) : null}
                                          {done ? <DoneCheck /> : null}
                                          <span className="job-title-text">{job.title || job.url}</span>
                                        </div>
                                        <div className="job-meta">
                                          <span className="pill">{platformName(job.platform)}</span>
                                          {developer && job.engine ? <span className="pill">{job.engine}</span> : null}
                                          <span className={`pill ${done ? 'ok' : job.status === 'needs_auth' ? 'warn' : ''}`}>{statusLabel(job.status)}</span>
                                          {childProgress[job.id] ? (
                                            <span className="pill">
                                              {childProgress[job.id].done}/{childProgress[job.id].total} öğe
                                            </span>
                                          ) : null}
                                          {developer && job.parentId ? <span className="pill">{tr('queue.child')}</span> : null}
                                          <span className="mono-metric">
                                            <AnimatedNumber value={done ? 100 : job.progress} suffix="%" />
                                          </span>
                                          {done ? null : (
                                            <>
                                              <span className="mono-metric">{formatSpeed(job.speedBps)}</span>
                                              <span className="mono-metric">Kalan: {formatEta(job.etaSeconds)}</span>
                                            </>
                                          )}
                                          {job.totalBytes ? (
                                            <span className="mono-metric">
                                              {formatBytes(job.downloadedBytes)} / {formatBytes(job.totalBytes)}
                                            </span>
                                          ) : null}
                                        </div>
                                        {job.status === 'needs_auth' ? <div className="job-hint">{humanError('auth')}</div> : null}
                                      </div>
                                      {done ? (
                                        <div className="btn-row">
                                          {job.fileExists !== false ? (
                                            <button type="button" className="btn btn-sm btn-primary" onClick={() => handleOpenFile(job.id)}>
                                              <PlayIcon mediaType={job.mediaType} /> {playLabel(job.mediaType)}
                                            </button>
                                          ) : null}
                                          <button type="button" className="btn btn-sm" onClick={() => handleOpenFolder(job.id)}>
                                            <FolderOpen size={13} /> Klasör
                                          </button>
                                        </div>
                                      ) : (
                                        <div className="btn-row">
                                          {developer && job.status === 'queued' ? (
                                            <>
                                              <button type="button" className="btn btn-sm" onClick={() => void handleMoveJob(job.id, 'top')}>
                                                En üste al
                                              </button>
                                              <button type="button" className="btn btn-sm" onClick={() => void handleMoveJob(job.id, 'bottom')}>
                                                En alta al
                                              </button>
                                            </>
                                          ) : null}
                                          {job.status === 'scheduled' || job.status === 'waiting_retry' ? (
                                            <button type="button" className="btn btn-sm" onClick={() => void handleStartJobNow(job.id)}>
                                              Şimdi başlat
                                            </button>
                                          ) : null}
                                          {job.status === 'paused' ? (
                                            <button type="button" className="btn btn-sm" onClick={() => handleJobAction(job.id, 'resume')}>
                                              <Play size={13} /> {tr('queue.continue')}
                                            </button>
                                          ) : (
                                            <button type="button" className="btn btn-sm" onClick={() => handleJobAction(job.id, 'pause')}>
                                              <Pause size={13} /> {tr('queue.pause')}
                                            </button>
                                          )}
                                          <button type="button" className="btn btn-sm btn-danger" onClick={() => handleJobAction(job.id, 'cancel')}>
                                            <X size={13} /> {tr('queue.cancel')}
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                    <div className="progress-track">
                                      <div
                                        className={`progress-bar${done ? ' is-done' : job.status === 'downloading' ? ' is-live' : ''}`}
                                        style={{ transform: `scaleX(${done ? 1 : Math.max(0.02, Math.min(1, job.progress / 100))})` }}
                                      />
                                    </div>
                                  </motion.article>
                                );
                              })
                            )}
                          </AnimatePresence>
                        </motion.div>

                        {failedJobs.length > 0 ? (
                          <section className="failed-block" aria-label="Başarısız indirmeler">
                            <header className="failed-head">
                              <h3 className="section-heading">
                                Başarısız <span className="group-count">{failedJobs.length}</span>
                              </h3>
                              <button type="button" className="btn btn-sm" onClick={() => void handleRetryFailed()}>
                                <RotateCcw size={13} /> Hepsini tekrar dene
                              </button>
                            </header>
                            <ul className="failed-list">
                              {failedJobs.slice(0, FAILED_IN_QUEUE).map((job) => (
                                <li key={job.id} className="failed-row">
                                  <div className="failed-text">
                                    <div className="failed-title">{job.title || job.url}</div>
                                    <div className="failed-reason">
                                      <span className="pill">{platformName(job.platform)}</span> {humanError(job.errorCategory)}
                                    </div>
                                    {developer && job.error ? (
                                      <details className="failed-details">
                                        <summary>Ayrıntılar</summary>
                                        <code>{job.error}</code>
                                      </details>
                                    ) : null}
                                  </div>
                                  <div className="btn-row">
                                    <button type="button" className="btn btn-sm" onClick={() => handleJobAction(job.id, 'retry')}>
                                      <RotateCcw size={13} /> Tekrar dene
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-icon"
                                      onClick={() => void handleDeleteJob(job.id)}
                                      aria-label="Listeden kaldır"
                                      title="Listeden kaldır"
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  </div>
                                </li>
                              ))}
                            </ul>
                            {failedJobs.length > FAILED_IN_QUEUE ? (
                              <button
                                type="button"
                                className="link-btn"
                                onClick={() => {
                                  setLibraryTab('recent');
                                  setPage('library');
                                }}
                              >
                                +{failedJobs.length - FAILED_IN_QUEUE} başarısız daha
                              </button>
                            ) : null}
                          </section>
                        ) : null}
                      </div>
                      <QueueRail
                        jobs={jobs}
                        health={health}
                        onOpenFolder={(id) => void handleOpenFolder(id)}
                        onOpenFile={(id) => void handleOpenFile(id)}
                        onShowPlatforms={developer ? () => goHealth('platforms') : undefined}
                        onShowHistory={() => {
                          setLibraryTab('recent');
                          setPage('library');
                        }}
                      />
                    </div>
                  </motion.section>
                )}

                {page === 'library' && (
                  <motion.section key="library" {...enterProps}>
                    <header className="page-header">
                      <div>
                        <h2 className="page-title">{tr('nav.library')}</h2>
                        <p className="page-sub">İndirdiklerin burada. Oynat, klasörünü aç ya da yeniden indir.</p>
                      </div>
                    </header>
                    <div className="page-tabs">
                      <Segmented
                        name="library-tab"
                        value={libraryTab}
                        onChange={setLibraryTab}
                        options={[
                          { value: 'recent', label: tr('library.tab.recent') },
                          { value: 'items', label: tr('library.tab.items') },
                        ]}
                      />
                    </div>
                    {libraryTab === 'recent' ? (
                      <HistoryView
                        jobs={jobs}
                        developer={developer}
                        statusLabel={statusLabel}
                        tr={tr}
                        onOpenFile={(id) => void handleOpenFile(id)}
                        onOpenFolder={(id) => void handleOpenFolder(id)}
                        onRetry={(id) => void handleJobAction(id, 'retry')}
                        onDelete={(id) => void handleDeleteJob(id)}
                        onBulk={(ids, action) => runBulk(ids, action)}
                        onRetryFailed={() => void handleRetryFailed()}
                      />
                    ) : (
                      <LibraryPage embedded developer={developer} onRefreshAll={refreshAll} showNotice={showNotice} showError={showError} />
                    )}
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
                    onInspectUrl={(u) => {
                      setPage('queue');
                      setPendingUrl(u);
                    }}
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
      <ToastStack toasts={toasts} dismiss={dismissToast} />
    </ModeProvider>
  );
}
