import { t, resolveLocale, type TranslationKey } from './i18n';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  Download,
  FileText,
  FolderOpen,
  History,
  Image as ImageIcon,
  ListChecks,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sun,
  Moon,
  Trash2,
  X,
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
import { CopyCodeButton, PairApproval } from './components/PairApproval';
import { EmptyQueue } from './components/EmptyQueue';
import { pulseBackdrop, pulseFrom } from './components/backdropBus';
import { QueueRail, platformName } from './components/QueueRail';
import { StatsStrip } from './components/StatsStrip';
import { ToastStack, useToasts, type ToastKind } from './components/Toasts';
import { Segmented, Switch } from './components/ui';
const RulesPage = lazy(() => import('./pages/RulesPage').then(m => ({ default: m.RulesPage })));
const SchedulePage = lazy(() => import('./pages/SchedulePage').then(m => ({ default: m.SchedulePage })));
const ImportExportPage = lazy(() => import('./pages/ImportExport').then(m => ({ default: m.ImportExportPage })));
const SubscriptionsPage = lazy(() => import('./pages/SubscriptionsPage').then(m => ({ default: m.SubscriptionsPage })));
const LibraryPage = lazy(() => import('./pages/LibraryPage').then(m => ({ default: m.LibraryPage })));
const ConvertPage = lazy(() => import('./pages/ConvertPage').then(m => ({ default: m.ConvertPage })));

type PageKey = 'queue' | 'history' | 'library' | 'convert' | 'rules' | 'schedule' | 'import' | 'subscriptions' | 'platforms' | 'settings' | 'system' | 'logs';

const ACTIVE_STATUSES = ['queued', 'downloading', 'recording', 'processing', 'paused', 'waiting_retry', 'scheduled', 'needs_auth'];
/** How long a just-finished job stays in the queue showing its drawn check mark. */
const DONE_LINGER_MS = 2600;

type HistoryStatus = 'all' | 'completed' | 'failed';

/** Relative day bucket used to group the history list. */
function dayGroup(iso: string | null | undefined): string {
  if (!iso) return 'Tarihsiz';
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(d)) / 86_400_000);
  if (days <= 0) return 'Bugün';
  if (days === 1) return 'Dün';
  if (days < 7) return 'Bu hafta';
  const now = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'Bu ay';
  return d.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' });
}

const PRESET_QUALITIES = ['best', '2160p', '1440p', '1080p', '720p', '480p'];
const PRESET_AUDIO = [
  { value: 'mp3:320', label: 'MP3 320' },
  { value: 'mp3:192', label: 'MP3 192' },
  { value: 'mp3:128', label: 'MP3 128' },
  { value: 'm4a:256', label: 'M4A' },
  { value: 'opus:160', label: 'Opus' },
  { value: 'flac:320', label: 'FLAC' },
  { value: 'wav:320', label: 'WAV' },
];

const SPONSOR_CATEGORIES: Array<{ key: string; label: string }> = [
  { key: 'sponsor', label: 'Sponsor' },
  { key: 'selfpromo', label: 'Kendi tanıtımı' },
  { key: 'interaction', label: 'Abone / beğeni hatırlatması' },
  { key: 'intro', label: 'Giriş' },
  { key: 'outro', label: 'Kapanış' },
  { key: 'preview', label: 'Önizleme' },
  { key: 'filler', label: 'Dolgu' },
  { key: 'music_offtopic', label: 'Müzik dışı bölüm' },
];


export function App() {
  const reduceMotion = useReducedMotion();
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('savekit_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const [token, setToken] = useState<string>(() => bootstrapTokenFromUrl());
  const [tokenInput, setTokenInput] = useState('');
  const [page, setPage] = useState<PageKey>('queue');
  const [wsConnected, setWsConnected] = useState(false);
  // The local service stopped (tray "Çıkış", crash): the panel window may still be open.
  const [serviceDown, setServiceDown] = useState(false);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [permissions, setPermissions] = useState<SitePermission[]>([]);
  const [adapters, setAdapters] = useState<AdapterReport[]>([]);
  const [updates, setUpdates] = useState<UpdatesStatus | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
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
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairRequests, setPairRequests] = useState<PairRequest[]>([]);
  const { toasts, push: toast, dismiss: dismissToast } = useToasts();

  // First-run setup wizard
  const [setupStatus, setSetupStatus] = useState<OnboardingStatus | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const wizardAutoChecked = useRef(false);

  // History filters & bulk selection (F14.6)
  const [historySearch, setHistorySearch] = useState('');
  const [historyPlatform, setHistoryPlatform] = useState('all');
  const [historyStatus, setHistoryStatus] = useState<HistoryStatus>('all');
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [cooldowns, setCooldowns] = useState<Array<{ domain: string; remainingSec: number; consecutiveCount: number }>>([]);

  // Async action flags
  const [busyHealthProbe, setBusyHealthProbe] = useState(false);
  const [busyUpdate, setBusyUpdate] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [childProgress, setChildProgress] = useState<Record<string, { total: number; done: number; failed: number }>>({});
  const [appUpdateStatus, setAppUpdateStatus] = useState<{
    currentVersion: string;
    latestVersion: string | null;
    updateAvailable: boolean;
    lastError: string | null;
  } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('savekit_theme', theme);
  }, [theme]);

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
      setSettings(setRes.settings);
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
  }, [token]);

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

  const refreshLogs = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiRequest<{ lines: string[] }>('/api/logs?limit=250');
      setLogs(res.lines);
    } catch {
      // ignore
    }
  }, [token]);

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
    if (page === 'logs') void refreshLogs();
  }, [page, refreshLogs]);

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
                label: tr('composer.inspect'),
                onClick: () => {
                  setPage('queue');
                  setPendingUrl(detectedUrl);
                },
              },
            });
          }
        } else if (type === 'settings.updated' && ev.settings) {
          setSettings(ev.settings as UserSettings);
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
  }, [token, refreshAll, refreshSetup]);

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
        body: j.title || j.url,
        action: { label: tr('action.retry'), onClick: () => void handleJobAction(j.id, 'retry') },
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

  const historyJobs = useMemo(() => {
    return jobs
      .filter((j) => ['completed', 'failed', 'cancelled'].includes(j.status))
      .filter((j) => (historyStatus === 'all' ? true : historyStatus === 'completed' ? j.status === 'completed' : j.status !== 'completed'))
      .filter((j) => (historyPlatform === 'all' ? true : j.platform === historyPlatform))
      .filter((j) => {
        const q = historySearch.trim().toLowerCase();
        if (!q) return true;
        return (
          (j.title || '').toLowerCase().includes(q) ||
          j.url.toLowerCase().includes(q) ||
          (j.uploader || '').toLowerCase().includes(q)
        );
      });
  }, [jobs, historyPlatform, historySearch, historyStatus]);

  const historyGroups = useMemo(() => {
    const sorted = [...historyJobs].sort(
      (a, b) => new Date(b.completedAt || b.updatedAt).getTime() - new Date(a.completedAt || a.updatedAt).getTime(),
    );
    const groups: Array<{ label: string; jobs: JobRecord[] }> = [];
    for (const job of sorted) {
      const label = dayGroup(job.completedAt || job.updatedAt);
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.jobs.push(job);
      else groups.push({ label, jobs: [job] });
    }
    return groups;
  }, [historyJobs]);

  const historyCounts = useMemo(() => {
    const finished = jobs.filter((j) => ['completed', 'failed', 'cancelled'].includes(j.status));
    return {
      all: finished.length,
      completed: finished.filter((j) => j.status === 'completed').length,
      failed: finished.filter((j) => j.status !== 'completed').length,
    };
  }, [jobs]);

  const handleRetryFailed = async () => {
    const failed = jobs.filter((j) => j.status === 'failed');
    if (failed.length === 0) return;
    const res = await apiRequest<{ succeeded: number; failed: number }>('/api/jobs/bulk', {
      method: 'POST',
      body: JSON.stringify({ ids: failed.map((j) => j.id), action: 'retry' }),
    });
    showNotice(`${res.succeeded} indirme yeniden kuyruğa alındı.`, res.failed === 0 ? 'ok' : 'err');
    void refreshAll();
  };

  const toggleJobSelect = (id: string) => {
    setSelectedJobIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBulkAction = async (action: 'pause' | 'resume' | 'cancel' | 'retry' | 'delete' | 'delete_with_files') => {
    if (selectedJobIds.length === 0) return;
    try {
      const res = await apiRequest<{ succeeded: number; failed: number }>('/api/jobs/bulk', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedJobIds, action }),
      });
      setSelectedJobIds([]);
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

  const updatePreset = (platform: string, patch: Record<string, unknown>) => {
    if (!settings) return;
    setSettings({
      ...settings,
      presets: { ...settings.presets, [platform]: { ...(settings.presets[platform] || {}), ...patch } },
    });
  };

  const knownPlatforms = useMemo(() => {
    const set = new Set<string>(Object.keys(health?.platforms || {}));
    jobs.forEach((j) => set.add(j.platform));
    return Array.from(set).sort();
  }, [health, jobs]);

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

  const handleRunHealthProbe = async () => {
    setBusyHealthProbe(true);
    try {
      await apiRequest('/api/health/platforms/run', { method: 'POST', body: JSON.stringify({}) });
      await refreshAll();
      showNotice('Platform sağlık testi tamamlandı.', 'ok');
    } catch (err) {
      showError('Sağlık testi başarısız.', err);
    } finally {
      setBusyHealthProbe(false);
    }
  };

  const handleRevokePermission = async (domain?: string) => {
    const path = domain ? `/api/permissions/${encodeURIComponent(domain)}` : '/api/permissions';
    await apiRequest(path, { method: 'DELETE' });
    await refreshAll();
    showNotice(domain ? `${domain} oturum izni iptal edildi.` : 'Tüm site oturum izinleri iptal edildi.');
  };

  const handleSaveSettings = async () => {
    if (!settings) return;
    setSavingSettings(true);
    setFieldErrors({});
    try {
      await apiRequest('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });
      showNotice(tr('settings.saved'), 'ok');
      await refreshAll();
    } catch (err) {
      if (err instanceof ApiError && err.fields) {
        setFieldErrors(err.fields);
      }
      showError(tr('settings.failed'), err);
    } finally {
      setSavingSettings(false);
    }
  };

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

  const handleCreatePairCode = async () => {
    const res = await apiRequest<{ code: string }>('/api/pair/code', { method: 'POST' });
    setPairCode(res.code);
  };

  const handleRunUpdate = async (includeFfmpeg: boolean) => {
    setBusyUpdate(true);
    try {
      const res = await apiRequest<{ ok: boolean; rolledBack?: boolean; error?: string }>('/api/updates/run', {
        method: 'POST',
        body: JSON.stringify({ includeFfmpeg }),
      });
      await refreshAll();
      if (res.ok) showNotice('Motorlar güncellendi ve smoke testten geçti.', 'ok');
      else showNotice(res.rolledBack ? `Smoke test başarısız, yedekten geri alındı: ${res.error}` : `Hata: ${res.error}`, 'err');
    } finally {
      setBusyUpdate(false);
    }
  };

  const locale = resolveLocale(settings?.language);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const tr = (key: TranslationKey) => t(key, locale);
  const PRESET_MODES = [
    { value: 'video', label: 'Video' },
    { value: 'audio', label: locale === 'en' ? 'Audio' : 'Ses' },
    { value: 'image', label: locale === 'en' ? 'Image' : 'Görsel' },
    { value: 'best', label: tr('settings.auto') },
  ];
  const statusLabel = (status: string) => {
    const key = ('status.' + status) as TranslationKey;
    const label = tr(key);
    return label === key ? STATUS_LABELS[status] || status : label;
  };
  const navItems: Array<{ key: PageKey; label: string; icon: typeof Download; badge?: number }> = [
    { key: 'queue', label: tr('nav.queue'), icon: Download, badge: activeJobs.length },
    { key: 'history', label: tr('nav.history'), icon: History },
    { key: 'library', label: tr('nav.library'), icon: FolderOpen },
    { key: 'convert', label: tr('nav.convert'), icon: RefreshCw },
    { key: 'rules', label: tr('nav.rules'), icon: ListChecks },
    { key: 'schedule', label: tr('nav.schedule'), icon: Activity },
    { key: 'import', label: tr('nav.import'), icon: FolderOpen },
    { key: 'subscriptions', label: tr('nav.subscriptions'), icon: RefreshCw },
    { key: 'platforms', label: tr('nav.platforms'), icon: ShieldCheck, badge: adapters.filter((a) => a.status === 'degraded').length || undefined },
    { key: 'settings', label: tr('nav.settings'), icon: Settings },
    { key: 'system', label: tr('nav.system'), icon: Activity },
    { key: 'logs', label: tr('nav.logs'), icon: FileText },
  ];

  const enterProps = pageProps(reduceMotion);
  const rows = rowVariants(reduceMotion);

  return (
    <>
      <AmbientBackdrop activity={activeJobs.length} />
      <div className="shell">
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
              {navItems.map((item) => {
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
              })}
            </nav>
          </div>

          <div className="sidebar-foot">
            {token ? (
              <button type="button" className="btn btn-sm setup-launch" onClick={() => setWizardOpen(true)}>
                <ListChecks size={14} strokeWidth={1.75} />
                <span>Kurulum</span>
                {setupStatus && !setupStatus.completedAt ? <span className="setup-launch-dot" aria-label="tamamlanmadı" /> : null}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            >
              {theme === 'light' ? <Moon size={14} strokeWidth={1.75} /> : <Sun size={14} strokeWidth={1.75} />}
              <span>{theme === 'light' ? 'Koyu tema' : 'Açık tema'}</span>
            </button>
            <div className="mono-metric" style={{ padding: '0 6px' }}>
              127.0.0.1 · v{health?.version || '0.1.0'}
            </div>
          </div>
        </aside>

        <main className={`main${page === 'queue' && token ? ' main--wide' : ''}`}>
          {!token ? (
            <motion.section className="panel" {...enterProps} style={{ maxWidth: 480, marginTop: 40 }}>
              <h2 className="page-title" style={{ fontSize: 26 }}>Yerel servis bağlantısı</h2>
              <p className="page-sub" style={{ marginBottom: 18 }}>
                Panel yalnızca yetkili yerel oturumla açılır. Sistem tepsisinden "Paneli Aç" diyebilir veya
                yerel yapılandırmadaki erişim belirtecini girebilirsin.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!tokenInput.trim()) return;
                  saveToken(tokenInput.trim());
                  setToken(tokenInput.trim());
                }}
                style={{ display: 'flex', gap: 10 }}
              >
                <input
                  className="input mono"
                  type="password"
                  placeholder="SaveKit token"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                />
                <button className="btn btn-primary" type="submit">Bağlan</button>
              </form>
            </motion.section>
          ) : (
            <>
              <Suspense fallback={null}>
              <AnimatePresence mode="wait">
              {page === 'queue' && (
                <motion.section key="queue" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">{tr('nav.queue')}</h2>
                      <p className="page-sub">{tr('queue.help')}</p>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn btn-sm" onClick={() => apiRequest('/api/queue/pause', { method: 'POST' }).then(refreshAll)}>
                        <Pause size={14} /> {tr('queue.pauseAll')}
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => apiRequest('/api/queue/resume', { method: 'POST' }).then(refreshAll)}>
                        <Play size={14} /> {tr('queue.resume')}
                      </button>
                    </div>
                  </header>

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
                    <div className="panel" style={{ marginBottom: 12 }}>
                      <strong>Alan adı bekleme (rate limit): </strong>
                      {cooldowns.map((c) => `${c.domain} (${Math.ceil(c.remainingSec)}sn)`).join(' · ')}
                    </div>
                  ) : null}

                  {selectedJobIds.length > 0 && page === 'queue' ? (
                    <div className="panel" style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                      <span>{selectedJobIds.length} seçili</span>
                      <button type="button" className="btn btn-sm" onClick={() => void handleBulkAction('pause')}>{tr('queue.pause')}</button>
                      <button type="button" className="btn btn-sm" onClick={() => void handleBulkAction('resume')}>{tr('queue.continue')}</button>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => void handleBulkAction('cancel')}>{tr('queue.cancel')}</button>
                      <button type="button" className="btn btn-sm" onClick={() => setSelectedJobIds([])}>{tr('queue.clear')}</button>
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
                              <div style={{ minWidth: 0 }}>
                                <div className="job-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  {!done ? (
                                    <input
                                      type="checkbox"
                                      checked={selectedJobIds.includes(job.id)}
                                      onChange={() => toggleJobSelect(job.id)}
                                      aria-label={tr('queue.select')}
                                    />
                                  ) : null}
                                  {done ? <DoneCheck /> : null}
                                  <span>{job.title || job.url}</span>
                                </div>
                                <div className="job-meta">
                                  <span className="pill">{platformName(job.platform)}</span>
                                  {job.engine ? <span className="pill">{job.engine}</span> : null}
                                  <span className={`pill ${done ? 'ok' : ''}`}>{statusLabel(job.status)}</span>
                                  {childProgress[job.id] ? (
                                    <span className="pill">
                                      {childProgress[job.id].done}/{childProgress[job.id].total} öğe
                                    </span>
                                  ) : null}
                                  {job.parentId ? <span className="pill">{tr('queue.child')}</span> : null}
                                  <span className="mono-metric"><AnimatedNumber value={done ? 100 : job.progress} suffix="%" /></span>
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
                              </div>
                              {done ? (
                                <div style={{ display: 'flex', gap: 6 }}>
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
                              <div style={{ display: 'flex', gap: 6 }}>
                                {job.status === 'queued' ? (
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
                  </div>
                  <QueueRail
                    jobs={jobs}
                    health={health}
                    onOpenFolder={(id) => void handleOpenFolder(id)}
                    onOpenFile={(id) => void handleOpenFile(id)}
                    onShowPlatforms={() => setPage('platforms')}
                    onShowHistory={() => setPage('history')}
                  />
                  </div>
                </motion.section>
              )}

              {page === 'history' && (
                <motion.section key="history" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">{tr('nav.history')}</h2>
                      <p className="page-sub">{tr('history.help')}</p>
                    </div>
                    {jobs.some((j) => j.status === 'failed') ? (
                      <button type="button" className="btn btn-sm" onClick={handleRetryFailed}>
                        <RotateCcw size={14} /> Başarısızları tekrar dene
                      </button>
                    ) : null}
                  </header>

                  <div className="history-toolbar">
                    <Segmented
                      name="history-status"
                      value={historyStatus}
                      onChange={setHistoryStatus}
                      options={[
                        { value: 'all', label: 'Tümü', hint: historyCounts.all },
                        { value: 'completed', label: 'Tamamlanan', hint: historyCounts.completed },
                        { value: 'failed', label: 'Başarısız', hint: historyCounts.failed },
                      ]}
                    />
                    <div className="filters-row">
                      <input
                        className="input"
                        style={{ maxWidth: 280 }}
                        placeholder={tr('history.search')}
                        value={historySearch}
                        onChange={(e) => setHistorySearch(e.target.value)}
                      />
                      <select className="select" style={{ maxWidth: 170 }} value={historyPlatform} onChange={(e) => setHistoryPlatform(e.target.value)}>
                        <option value="all">{tr('history.all')}</option>
                        {knownPlatforms.map((p) => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {selectedJobIds.length > 0 ? (
                    <div className="panel" style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                      <span>{selectedJobIds.length} seçili</span>
                      <button type="button" className="btn btn-sm" onClick={() => void handleBulkAction('retry')}>{tr('action.retry')}</button>
                      <button type="button" className="btn btn-sm" onClick={() => void handleBulkAction('delete')}>{tr('history.delete')}</button>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => void handleBulkAction('delete_with_files')}>
                        Dosyayla sil (Çöp)
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => setSelectedJobIds([])}>{tr('queue.clear')}</button>
                    </div>
                  ) : null}

                  {historyJobs.length === 0 ? (
                    <div className="empty-state">{tr('history.empty')}</div>
                  ) : (
                    <motion.div className="job-list" key={`${historyStatus}-${historyPlatform}`}>
                      <AnimatePresence mode="popLayout">
                      {(() => {
                        let i = 0;
                        return historyGroups.flatMap((group) => [
                          <motion.div
                            key={`g-${group.label}`}
                            layout={!reduceMotion}
                            className="group-heading"
                            custom={i++}
                            variants={rows}
                            initial="hidden"
                            animate="show"
                            exit="exit"
                          >
                            {group.label} <span className="group-count">{group.jobs.length}</span>
                          </motion.div>,
                          ...group.jobs.map((job) => (
                        <motion.article
                          key={job.id}
                          layout={!reduceMotion}
                          custom={i++}
                          variants={rows}
                          initial="hidden"
                          animate="show"
                          exit="exit"
                          className="job-row"
                        >
                          <div className="job-top">
                            <div style={{ minWidth: 0 }}>
                              <div className="job-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <input
                                  type="checkbox"
                                  checked={selectedJobIds.includes(job.id)}
                                  onChange={() => toggleJobSelect(job.id)}
                                  aria-label={tr('history.select')}
                                />
                                <span>{job.title || job.url}</span>
                              </div>
                              <div className="job-meta">
                                <span className="pill">{platformName(job.platform)}</span>
                                {job.engine ? <span className="pill">Motor: {job.engine}</span> : null}
                                <span className={`pill ${job.status === 'completed' ? 'ok' : 'err'}`}>
                                  {job.status === 'completed' ? <DoneCheck size={14} /> : null}
                                  {statusLabel(job.status)}
                                </span>
                                {job.status === 'completed' && job.fileExists === false ? (
                                  <span className="pill warn">{tr('history.missing')}</span>
                                ) : null}
                                {job.watermarkWarning ? <span className="pill warn">{tr('history.mark')}</span> : null}
                                {job.totalBytes ? <span className="mono-metric">{formatBytes(job.totalBytes)}</span> : null}
                                <span className="mono-metric">
                                  {new Date(job.completedAt || job.updatedAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}
                                </span>
                              </div>
                              {job.error ? (
                                <div className="mono-metric" style={{ color: 'var(--err)', marginTop: 6 }}>{job.error}</div>
                              ) : null}
                            </div>
                            <div style={{ display: 'flex', gap: 6 }}>
                              {job.status === 'completed' && job.fileExists !== false ? (
                                <>
                                  <button type="button" className="btn btn-sm btn-primary" onClick={() => handleOpenFile(job.id)}>
                                    <PlayIcon mediaType={job.mediaType} /> {playLabel(job.mediaType)}
                                  </button>
                                  <button type="button" className="btn btn-sm" onClick={() => handleOpenFolder(job.id)}>
                                    <FolderOpen size={13} /> Klasör
                                  </button>
                                </>
                              ) : null}
                              <button type="button" className="btn btn-sm" onClick={() => handleJobAction(job.id, 'retry')}>
                                <RotateCcw size={13} /> Tekrar indir
                              </button>
                              <button type="button" className="btn btn-sm" onClick={() => handleDeleteJob(job.id)} aria-label={tr('history.delete')}>
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        </motion.article>
                          )),
                        ]);
                      })()}
                      </AnimatePresence>
                    </motion.div>
                  )}
                </motion.section>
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

              {page === 'subscriptions' && (
                <SubscriptionsPage
                  settings={settings}
                  onSettingsChanged={setSettings}
                  onRefreshAll={refreshAll}
                  showNotice={showNotice}
                  showError={showError}
                />
              )}

              {page === 'library' && (
                <LibraryPage
                  onRefreshAll={refreshAll}
                  showNotice={showNotice}
                  showError={showError}
                />
              )}

              {page === 'convert' && (
                <ConvertPage
                  onRefreshAll={refreshAll}
                  showNotice={showNotice}
                  showError={showError}
                />
              )}

              {page === 'platforms' && (
                <motion.section key="platforms" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">{tr('nav.platforms')}</h2>
                      <p className="page-sub">Günlük metadata sağlık matrisi, site adaptör uyarıları ve oturum izinleri.</p>
                    </div>
                    <button type="button" className="btn btn-primary" disabled={busyHealthProbe} onClick={handleRunHealthProbe}>
                      <RefreshCw size={14} /> {busyHealthProbe ? 'Test ediliyor…' : 'Sağlık testini çalıştır'}
                    </button>
                  </header>

                  <h3 className="section-heading">{tr('platform.health')}</h3>
                  <div className="panel" style={{ padding: 0, overflow: 'hidden' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Platform</th>
                          <th>{tr('platform.status')}</th>
                          <th>{tr('platform.latency')}</th>
                          <th>{tr('platform.detail')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(health?.platforms || {}).length === 0 ? (
                          <tr>
                            <td colSpan={4} style={{ color: 'var(--muted)' }}>
                              Henüz sağlık testi yapılmadı. Yukarıdan "Sağlık testini çalıştır" ile doğrulayabilirsin.
                            </td>
                          </tr>
                        ) : (
                          Object.entries(health?.platforms || {}).map(([plat, item], i) => (
                            <motion.tr key={plat} custom={i} variants={rows} initial="hidden" animate="show">
                              <td style={{ fontWeight: 500 }}>{plat}</td>
                              <td>
                                <span className={`pill ${item.status === 'green' ? 'ok' : item.status === 'yellow' ? 'warn' : item.status === 'red' ? 'err' : ''}`}>
                                  {item.status === 'green' ? 'Yeşil · Sağlıklı' : item.status === 'yellow' ? 'Sarı · Oturum / Sınırlı' : item.status === 'red' ? 'Kırmızı · Hata' : 'Bilinmiyor'}
                                </span>
                              </td>
                              <td className="mono-metric">{item.latencyMs != null ? `${item.latencyMs} ms` : '—'}</td>
                              <td style={{ color: 'var(--muted)', fontSize: 12.5 }}>{item.message || '—'}</td>
                            </motion.tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  <h3 className="section-heading">{tr('platform.permissions')}</h3>
                  <div className="panel">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                        Çerezler yalnızca onay verdiğin alan adları için eklentiden geçici gönderilir ve iş sonunda silinir.
                      </span>
                      {permissions.length > 0 ? (
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => handleRevokePermission()}>
                          Tümünü iptal et
                        </button>
                      ) : null}
                    </div>
                    {permissions.length === 0 ? (
                      <div className="empty-state">{tr('platform.none')}</div>
                    ) : (
                      <table className="table">
                        <thead>
                          <tr>
                            <th>{tr('platform.domain')}</th>
                            <th>{tr('platform.policy')}</th>
                            <th>{tr('platform.action')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {permissions.map((p) => (
                            <tr key={p.domain}>
                              <td className="mono-metric">{p.domain}</td>
                              <td><span className="pill">{p.policy === 'always' ? 'Her zaman oturumla' : 'Reddedildi'}</span></td>
                              <td>
                                <button type="button" className="btn btn-sm" onClick={() => handleRevokePermission(p.domain)}>
                                  İptal et
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  <h3 className="section-heading">{tr('platform.warnings')}</h3>
                  <div className="panel">
                    {adapters.length === 0 ? (
                      <div style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('platform.ok')}</div>
                    ) : (
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Site</th>
                            <th>{tr('platform.status')}</th>
                            <th>Not</th>
                          </tr>
                        </thead>
                        <tbody>
                          {adapters.map((a, i) => (
                            <motion.tr key={a.platform} custom={i} variants={rows} initial="hidden" animate="show">
                              <td style={{ fontWeight: 500 }}>{a.platform}</td>
                              <td><span className={`pill ${a.status === 'ok' ? 'ok' : 'warn'}`}>{a.status === 'ok' ? 'Normal' : 'Evrensel moda düştü'}</span></td>
                              <td style={{ color: 'var(--muted)', fontSize: 12.5 }}>{a.reason || '—'}</td>
                            </motion.tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </motion.section>
              )}

              {page === 'settings' && settings && (
                <motion.section key="settings" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">{tr('nav.settings')}</h2>
                      <p className="page-sub">{tr('settings.help')}</p>
                    </div>
                    <button type="button" className="btn btn-primary" disabled={savingSettings} onClick={handleSaveSettings}>
                      {savingSettings ? tr('settings.saving') : tr('settings.save')}
                    </button>
                  </header>

                  <div className="panel form-grid">
                    <div className="field full">
                      <label htmlFor="language">{tr('settings.language')}</label>
                      <select className="input" id="language" value={settings.language ?? 'auto'}
                        onChange={(e) => setSettings({ ...settings, language: e.target.value as UserSettings['language'] })}>
                        <option value="auto">{tr('settings.auto')}</option>
                        <option value="tr">Türkçe</option>
                        <option value="en">English</option>
                      </select>
                    </div>
                    <div className="field full">
                      <label htmlFor="dl-dir">{tr('settings.folder')}</label>
                      <input
                        id="dl-dir"
                        className="input mono"
                        value={settings.downloadDir}
                        onChange={(e) => setSettings({ ...settings, downloadDir: e.target.value })}
                      />
                    </div>
                    <div className="field full">
                      <label htmlFor="fn-tmpl">{tr('settings.template')}</label>
                      <input
                        id="fn-tmpl"
                        className="input mono"
                        value={settings.filenameTemplate}
                        onChange={(e) => setSettings({ ...settings, filenameTemplate: e.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="max-conc">Eş zamanlı indirme sayısı (1–8)</label>
                      <input
                        id="max-conc"
                        className="input"
                        type="number"
                        min={1}
                        max={8}
                        value={settings.maxConcurrent}
                        onChange={(e) => setSettings({ ...settings, maxConcurrent: Number(e.target.value) })}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="rate-limit">Hız sınırı (KB/sn · boş = sınırsız)</label>
                      <input
                        id="rate-limit"
                        className="input"
                        type="number"
                        min={0}
                        placeholder="Sınırsız"
                        value={settings.rateLimitBps ? Math.round(settings.rateLimitBps / 1024) : ''}
                        onChange={(e) => {
                          const kb = Number(e.target.value);
                          setSettings({ ...settings, rateLimitBps: kb > 0 ? kb * 1024 : null });
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="profile-delay">Toplu/profil bekleme süresi (sn · rate limit koruması)</label>
                      <input
                        id="profile-delay"
                        className="input"
                        type="number"
                        step={0.5}
                        min={0}
                        max={30}
                        value={settings.profileRateLimitDelaySec}
                        onChange={(e) => setSettings({ ...settings, profileRateLimitDelaySec: Number(e.target.value) })}
                      />
                    </div>
                    <div className="field" style={{ justifyContent: 'flex-end' }}>
                      <label>İndirme arşivi ({archiveCount} kayıt)</label>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={async () => {
                          await apiRequest('/api/archive', { method: 'DELETE' });
                          setArchiveCount(0);
                          showNotice('İndirme arşivi temizlendi.');
                        }}
                      >
                        Arşivi sıfırla
                      </button>
                    </div>
                  </div>

                  <div className="panel" style={{ marginTop: 16 }}>
                    <div className="switch-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>Windows açılışında otomatik başlat</div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Görev Zamanlayıcı ile oturum açılışında 30sn gecikmeli başlar.</div>
                      </div>
                      <Switch
                        checked={settings.autoStart}
                        onChange={(v) => setSettings({ ...settings, autoStart: v })}
                        label="Windows açılışında otomatik başlat"
                      />
                    </div>
                    <div className="switch-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>Arşiv ile tekrar indirmeyi atla</div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Profil/playlist tekrar çalıştırıldığında yalnızca yeni öğeleri indirir.</div>
                      </div>
                      <Switch
                        checked={settings.useArchive}
                        onChange={(v) => setSettings({ ...settings, useArchive: v })}
                        label="Arşiv ile tekrar indirmeyi atla"
                      />
                    </div>
                    <div className="switch-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>Yarım kalan işleri açılışta sürdür</div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>SaveKit yeniden açıldığında yarım kalan indirmeleri kaldığı yerden kuyruğa alır.</div>
                      </div>
                      <Switch
                        checked={settings.resumeInterruptedOnStart ?? true}
                        onChange={(v) => setSettings({ ...settings, resumeInterruptedOnStart: v })}
                        label="Yarım kalan işleri açılışta sürdür"
                      />
                    </div>
                    <div className="switch-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>Pano izleme (varsayılan kapalı)</div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Desteklenen bir bağlantı kopyalandığında otomatik algılar.</div>
                      </div>
                      <Switch
                        checked={settings.clipboardWatch}
                        onChange={(v) => setSettings({ ...settings, clipboardWatch: v })}
                        label="Pano izleme"
                      />
                    </div>
                    {settings.clipboardWatch ? (
                      <div className="switch-row">
                        <div>
                          <div style={{ fontWeight: 500 }}>Pano algılama davranışı</div>
                          <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Bağlantı kopyalandığında yapılacak işlem.</div>
                        </div>
                        <Segmented
                          name="clipboard-action"
                          size="sm"
                          value={settings.clipboardAction ?? 'notify'}
                          onChange={(v) => setSettings({ ...settings, clipboardAction: v })}
                          options={[
                            { value: 'notify', label: 'Bildir' },
                            { value: 'panel', label: 'Panelde incele' },
                            { value: 'queue', label: 'Kuyruğa ekle' },
                          ]}
                        />
                      </div>
                    ) : null}
                  </div>

                  <div className="panel" style={{ marginTop: 16 }}>
                    <div className="switch-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>Masaüstü bildirimleri</div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                          Windows bildiriminde dosya adı, boyutu ve Dosyayı aç / Klasörü göster butonları. Art arda bitenler tek bildirimde toplanır.
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <Segmented
                          name="notify-mode"
                          size="sm"
                          value={settings.notifications ?? 'completed'}
                          onChange={(v) => setSettings({ ...settings, notifications: v })}
                          options={[
                            { value: 'completed', label: 'Tamamlananlar' },
                            { value: 'all', label: 'Hatalar da' },
                            { value: 'off', label: 'Kapalı' },
                          ]}
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            apiRequest('/api/notifications/test', { method: 'POST' })
                              .then(() => showNotice('Test bildirimi gönderildi.', 'ok'))
                              .catch((err) => showError('Test bildirimi gönderilemedi', err))
                          }
                        >
                          Dene
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="panel" style={{ marginTop: 16 }}>
                    <div className="switch-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>Video üzerinde indirme butonu</div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                          Adaptörü olmayan sitelerde &lt;video&gt; üzerine gelince köşede küçük indir butonu gösterir.
                        </div>
                      </div>
                      <Switch
                        checked={settings.hoverButtonEnabled}
                        onChange={(v) => setSettings({ ...settings, hoverButtonEnabled: v })}
                        label="Video üzerinde indirme butonu"
                      />
                    </div>
                    {settings.hoverButtonDisabledDomains.length > 0 ? (
                      <div className="switch-row" style={{ alignItems: 'flex-start' }}>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Bu sitelerde kapalı</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' }}>
                          {settings.hoverButtonDisabledDomains.map((d) => (
                            <button
                              key={d}
                              type="button"
                              className="chip"
                              aria-pressed="false"
                              title="Listeden çıkar"
                              onClick={() =>
                                setSettings({ ...settings, hoverButtonDisabledDomains: settings.hoverButtonDisabledDomains.filter((x) => x !== d) })
                              }
                            >
                              <span className="mono-metric" style={{ color: 'var(--fg)' }}>{d}</span> ×
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <h3 className="section-heading">Platform presetleri</h3>
                  <div className="panel" style={{ padding: 0, overflow: 'hidden' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Platform</th>
                          <th>Varsayılan</th>
                          <th>Video kalitesi</th>
                          <th>Ses</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.keys(settings.presets).sort().map((platform) => {
                          const p = settings.presets[platform] as Record<string, unknown>;
                          const mode = String(p.mode ?? 'best');
                          const audioVal = `${String(p.audioFormat ?? 'mp3')}:${String(p.audioBitrate ?? 320)}`;
                          return (
                            <tr key={platform} className="preset-row">
                              <td style={{ fontWeight: 500 }}>{platform}</td>
                              <td>
                                <select className="select" value={mode} onChange={(e) => updatePreset(platform, { mode: e.target.value })} aria-label={`${platform} varsayılan mod`}>
                                  {PRESET_MODES.map((m) => (
                                    <option key={m.value} value={m.value}>{m.label}</option>
                                  ))}
                                </select>
                              </td>
                              <td>
                                <select
                                  className="select"
                                  value={String(p.quality ?? 'best')}
                                  disabled={mode === 'audio' || mode === 'image'}
                                  onChange={(e) => updatePreset(platform, { quality: e.target.value })}
                                  aria-label={`${platform} video kalitesi`}
                                >
                                  {PRESET_QUALITIES.map((q) => (
                                    <option key={q} value={q}>{q === 'best' ? 'En iyi' : q}</option>
                                  ))}
                                </select>
                              </td>
                              <td>
                                <select
                                  className="select"
                                  value={PRESET_AUDIO.some((a) => a.value === audioVal) ? audioVal : 'mp3:320'}
                                  onChange={(e) => {
                                    const [fmt, br] = e.target.value.split(':');
                                    updatePreset(platform, { audioFormat: fmt, audioBitrate: Number(br) });
                                  }}
                                  aria-label={`${platform} ses biçimi`}
                                >
                                  {PRESET_AUDIO.map((a) => (
                                    <option key={a.value} value={a.value}>{a.label}</option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <p style={{ margin: '8px 2px 0', fontSize: 12, color: 'var(--muted)' }}>
                    Panelde bir bağlantı incelendiğinde seçimler bu presetlerle önceden doldurulur. Değişiklikler "Değişiklikleri kaydet" ile kalıcı olur.
                  </p>

                  <h3 className="section-heading">YouTube SponsorBlock</h3>
                  <div className="panel">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Kategori</th>
                          <th>Davranış</th>
                        </tr>
                      </thead>
                      <tbody>
                        {SPONSOR_CATEGORIES.map((cat) => (
                          <tr key={cat.key}>
                            <td>{cat.label}</td>
                            <td>
                              <select
                                className="select"
                                style={{ maxWidth: 180, height: 32 }}
                                value={settings.sponsorblock[cat.key] || 'off'}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    sponsorblock: { ...settings.sponsorblock, [cat.key]: e.target.value },
                                  })
                                }
                              >
                                <option value="auto">Otomatik atla</option>
                                <option value="button">Buton göster</option>
                                <option value="off">Kapalı</option>
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p style={{ margin: '12px 0 0', fontSize: 12, color: 'var(--muted)' }}>
                      Sponsor segment verileri SponsorBlock (sponsor.ajay.app) tarafından CC BY-NC-SA 4.0 lisansı ile sağlanmaktadır.
                    </p>
                  </div>

                  <h3 className="section-heading">Tarayıcı eklentisi eşleştirme</h3>
                  <div className="panel" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                    <div>
                      <div style={{ fontWeight: 500 }}>Eklenti kendiliğinden bağlanma isteği gönderir</div>
                      <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                        İstek gelince sağ altta “Bağla” kartı çıkar. Olmazsa 6 haneli kod üretip eklentide “Kodla eşleştir”e yapıştır.
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      {pairCode ? <span className="mono-metric" style={{ fontSize: 20, color: 'var(--accent)', fontWeight: 600 }}>{pairCode}</span> : null}
                      {pairCode ? <CopyCodeButton code={pairCode} /> : null}
                      <button type="button" className="btn" onClick={handleCreatePairCode}>Kod üret</button>
                      <button type="button" className="btn" onClick={() => setWizardOpen(true)}>Adım adım</button>
                    </div>
                  </div>

                  <h3 className="section-heading">Güncelleme ve ayar yedeği</h3>
                  <div className="panel form-grid">
                    <div className="field">
                      <label>Uygulama güncellemeleri</label>
                      <Segmented
                        name="app-updates"
                        size="sm"
                        value={settings.appUpdates ?? 'notify'}
                        onChange={(v) => setSettings({ ...settings, appUpdates: v })}
                        options={[
                          { value: 'notify', label: 'Bildir' },
                          { value: 'auto', label: tr('settings.auto') },
                          { value: 'off', label: 'Kapalı' },
                        ]}
                      />
                    </div>
                    <div className="field">
                      <label>Motor güncellemeleri</label>
                      <Segmented
                        name="engine-updates"
                        size="sm"
                        value={settings.engineUpdates ?? 'auto'}
                        onChange={(v) => setSettings({ ...settings, engineUpdates: v })}
                        options={[
                          { value: 'auto', label: tr('settings.auto') },
                          { value: 'notify', label: 'Bildir' },
                          { value: 'off', label: 'Kapalı' },
                        ]}
                      />
                    </div>
                    <div className="field">
                      <label>yt-dlp kanalı</label>
                      <Segmented
                        name="engine-channel"
                        size="sm"
                        value={settings.engineChannel ?? 'stable'}
                        onChange={(v) => setSettings({ ...settings, engineChannel: v })}
                        options={[
                          { value: 'stable', label: 'Kararlı' },
                          { value: 'nightly', label: 'Nightly' },
                        ]}
                      />
                    </div>
                    <div className="field">
                      <label>Ölçülü bağlantıda otomatik güncellemeyi atla</label>
                      <Switch
                        checked={settings.skipAutoUpdateOnMetered ?? true}
                        onChange={(v) => setSettings({ ...settings, skipAutoUpdateOnMetered: v })}
                        label="Ölçülü bağlantıda otomatik güncellemeyi atla"
                      />
                    </div>
                    <div className="field full">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={async () => {
                          const resp = await fetch('/api/settings/export', { headers: token ? { 'X-SaveKit-Token': token } : undefined });
                          const blob = await resp.blob();
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = 'savekit-settings.json';
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                      >
                        Ayarları dışa aktar (JSON)
                      </button>
                      <input
                        type="file"
                        accept=".json"
                        aria-label="Ayar yedeği içe aktar"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          try {
                            const raw = JSON.parse(await f.text());
                            await apiRequest('/api/settings/import?dryRun=false', { method: 'POST', body: JSON.stringify(raw) });
                            showNotice('Ayar yedeği içe aktarıldı.', 'ok');
                            await refreshAll();
                          } catch (err) {
                            showError('Ayar içe aktarılamadı', err);
                          }
                        }}
                      />
                    </div>
                  </div>
                </motion.section>
              )}

              {page === 'system' && (
                <motion.section key="system" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">Sistem ve güncellemeler</h2>
                      <p className="page-sub">İzole motor sürümleri, otomatik yedekleme ve geri alma durumu.</p>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn" disabled={busyUpdate} onClick={() => handleRunUpdate(true)}>
                        FFmpeg dahil güncelle
                      </button>
                      <button type="button" className="btn btn-primary" disabled={busyUpdate} onClick={() => handleRunUpdate(false)}>
                        <RefreshCw size={14} /> {busyUpdate ? 'Güncelleniyor…' : 'Motorları güncelle'}
                      </button>
                    </div>
                  </header>

                  <div className="panel" style={{ padding: 0, overflow: 'hidden' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Motor</th>
                          <th>{tr('platform.status')}</th>
                          <th>Sürüm</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(health?.engines || {}).map(([name, eng], i) => (
                          <motion.tr key={name} custom={i} variants={rows} initial="hidden" animate="show">
                            <td className="mono-metric" style={{ color: 'var(--fg)' }}>{name}</td>
                            <td>
                              <span className={`pill ${eng.installed ? 'ok' : 'err'}`}>
                                {eng.installed ? 'Kurulu (izole)' : 'Eksik'}
                              </span>
                            </td>
                            <td className="mono-metric">{eng.version || '—'}</td>
                          </motion.tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {updates ? (
                    <div className="panel" style={{ marginTop: 16 }}>
                      <div className="switch-row">
                        <span style={{ color: 'var(--muted)' }}>Son motor güncellemesi</span>
                        <span className="mono-metric">{updates.lastPythonUpdateAt || 'Henüz çalışmadı'}</span>
                      </div>
                      <div className="switch-row">
                        <span style={{ color: 'var(--muted)' }}>Son durum</span>
                        <span className={`pill ${updates.lastStatus === 'ok' ? 'ok' : updates.rolledBack ? 'warn' : ''}`}>
                          {updates.lastStatus}{updates.rolledBack ? ' (yedekten geri alındı)' : ''}
                        </span>
                      </div>
                      <div className="switch-row">
                        <span style={{ color: 'var(--muted)' }}>Windows Görev Zamanlayıcı</span>
                        <span className="pill">{updates.autostartRegistered ? 'Kayıtlı' : 'Kapalı'}</span>
                      </div>
                    </div>
                  ) : null}

                  <h3 className="section-heading">SaveKit uygulama güncellemesi ve tanılama</h3>
                  <div className="panel">
                    <div className="switch-row">
                      <span>
                        {appUpdateStatus
                          ? appUpdateStatus.updateAvailable
                            ? `Yeni sürüm var: v${appUpdateStatus.latestVersion} (mevcut: v${appUpdateStatus.currentVersion})`
                            : `Güncel (v${appUpdateStatus.currentVersion})`
                          : `Mevcut sürüm: v${health?.version || '0.1.0'}`}
                      </span>
                      <div>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={async () => {
                            try {
                              const st = await apiRequest<{
                                currentVersion: string;
                                latestVersion: string | null;
                                updateAvailable: boolean;
                                lastError: string | null;
                              }>('/api/app-update/check', { method: 'POST' });
                              setAppUpdateStatus(st);
                              showNotice(st.updateAvailable ? `v${st.latestVersion} bulundu.` : 'Uygulama güncel.', 'info');
                            } catch (err) {
                              showError('Güncelleme kontrolü başarısız', err);
                            }
                          }}
                        >
                          Güncellemeleri kontrol et
                        </button>
                        {appUpdateStatus?.updateAvailable ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={async () => {
                              try {
                                await apiRequest('/api/app-update/install', { method: 'POST' });
                                showNotice('Kurulum başlatıldı; servis yeniden başlayacak.', 'ok');
                              } catch (err) {
                                showError('Kurulum başlatılamadı', err);
                              }
                            }}
                          >
                            Güncelle
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={async () => {
                            try {
                              const resp = await fetch('/api/diagnostics.zip', {
                                headers: token ? { 'X-SaveKit-Token': token } : undefined,
                              });
                              if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                              const blob = await resp.blob();
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = 'savekit-diagnostics.zip';
                              a.click();
                              URL.revokeObjectURL(url);
                              showNotice('Tanılama paketi indirildi.', 'ok');
                            } catch (err) {
                              showError('Tanılama paketi alınamadı', err);
                            }
                          }}
                        >
                          Tanılama paketi indir
                        </button>
                      </div>
                    </div>
                  </div>
                </motion.section>
              )}

              {page === 'logs' && (
                <motion.section key="logs" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">{tr('nav.logs')}</h2>
                      <p className="page-sub">Dönen servis logları. Çerezler ve erişim belirteçleri otomatik sansürlenir.</p>
                    </div>
                    <button type="button" className="btn" onClick={refreshLogs}>
                      <RefreshCw size={14} /> Yenile
                    </button>
                  </header>
                  <div className="log-box">{logs.length > 0 ? logs.join('\n') : tr('logs.empty')}</div>
                </motion.section>
              )}
              </AnimatePresence>
              </Suspense>
            </>
          )}
        </main>
      </div>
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
    </>
  );
}


/** Button wording for opening a finished download with its default app. */
function playLabel(mediaType: string | null | undefined): string {
  if (mediaType === 'audio') return 'Dinle';
  if (mediaType === 'image') return 'Aç';
  return 'Oynat';
}

function PlayIcon({ mediaType }: { mediaType: string | null | undefined }) {
  return mediaType === 'image' ? <ImageIcon size={13} /> : <Play size={13} />;
}
