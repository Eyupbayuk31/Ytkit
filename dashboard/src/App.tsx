import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  Download,
  FileText,
  FolderOpen,
  History,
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
  AdapterReport,
  HealthResponse,
  JobRecord,
  SitePermission,
  UpdatesStatus,
  UserSettings,
  apiRequest,
  bootstrapTokenFromUrl,
  connectWebSocket,
  formatBytes,
  formatEta,
  formatSpeed,
  saveToken,
} from './api';
import { AmbientBackdrop } from './components/AmbientBackdrop';

type PageKey = 'queue' | 'history' | 'platforms' | 'settings' | 'system' | 'logs';

const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];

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

const STATUS_LABELS: Record<string, string> = {
  queued: 'Kuyrukta',
  downloading: 'İndiriliyor',
  processing: 'İşleniyor',
  paused: 'Duraklatıldı',
  completed: 'Tamamlandı',
  failed: 'Başarısız',
  cancelled: 'İptal edildi',
};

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

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [permissions, setPermissions] = useState<SitePermission[]>([]);
  const [adapters, setAdapters] = useState<AdapterReport[]>([]);
  const [updates, setUpdates] = useState<UpdatesStatus | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [archiveCount, setArchiveCount] = useState<number>(0);

  // Queue paste form
  const [pasteUrl, setPasteUrl] = useState('');
  const [pasteMode, setPasteMode] = useState<'video' | 'audio' | 'image' | 'best'>('video');
  const [pasteQuality, setPasteQuality] = useState('1080p');
  const [notice, setNotice] = useState<string | null>(null);
  const [pairCode, setPairCode] = useState<string | null>(null);

  // History filters
  const [historySearch, setHistorySearch] = useState('');
  const [historyPlatform, setHistoryPlatform] = useState('all');

  // Async action flags
  const [busyHealthProbe, setBusyHealthProbe] = useState(false);
  const [busyUpdate, setBusyUpdate] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('savekit_theme', theme);
  }, [theme]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 4000);
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const h = await fetch('/api/health').then((r) => r.json() as Promise<HealthResponse>);
      setHealth(h);
    } catch {
      setHealth(null);
    }
    if (!token) return;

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
      if (err instanceof Error && err.message.includes('401')) {
        setToken('');
        saveToken('');
      }
    }
  }, [token]);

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
        } else if (type === 'health.updated' || type === 'update.status' || type === 'adapter.warning') {
          void refreshAll();
        }
      },
      setWsConnected,
    );
  }, [token, refreshAll]);

  const activeJobs = useMemo(
    () => jobs.filter((j) => ['queued', 'downloading', 'processing', 'paused'].includes(j.status)),
    [jobs],
  );

  const historyJobs = useMemo(() => {
    return jobs
      .filter((j) => ['completed', 'failed', 'cancelled'].includes(j.status))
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
  }, [jobs, historyPlatform, historySearch]);

  const knownPlatforms = useMemo(() => {
    const set = new Set<string>(Object.keys(health?.platforms || {}));
    jobs.forEach((j) => set.add(j.platform));
    return Array.from(set).sort();
  }, [health, jobs]);

  const handleStartDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pasteUrl.trim();
    if (!cleaned) return;
    try {
      await apiRequest('/api/download', {
        method: 'POST',
        body: JSON.stringify({
          url: cleaned,
          options: {
            mode: pasteMode,
            quality: pasteQuality,
            audioFormat: 'mp3',
            audioBitrate: 320,
          },
        }),
      });
      setPasteUrl('');
      showNotice('İndirme kuyruğa eklendi.');
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'İndirme başlatılamadı.');
    }
  };

  const handleJobAction = async (jobId: string, action: 'pause' | 'resume' | 'cancel' | 'retry') => {
    try {
      await apiRequest(`/api/jobs/${jobId}/${action}`, { method: 'POST' });
      void refreshAll();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'İşlem başarısız.');
    }
  };

  const handleOpenFolder = async (jobId: string) => {
    try {
      await apiRequest('/api/open-folder', { method: 'POST', body: JSON.stringify({ jobId }) });
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Klasör açılamadı.');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      await apiRequest(`/api/jobs/${jobId}`, { method: 'DELETE' });
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Kayıt silinemedi.');
    }
  };

  const handleRunHealthProbe = async () => {
    setBusyHealthProbe(true);
    try {
      await apiRequest('/api/health/platforms/run', { method: 'POST', body: JSON.stringify({}) });
      await refreshAll();
      showNotice('Platform sağlık testi tamamlandı.');
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Sağlık testi başarısız.');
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
    try {
      await apiRequest('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });
      showNotice('Ayarlar kaydedildi.');
      await refreshAll();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Ayarlar kaydedilemedi.');
    } finally {
      setSavingSettings(false);
    }
  };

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
      if (res.ok) showNotice('Motorlar başarıyla güncellendi ve smoke testten geçti.');
      else showNotice(res.rolledBack ? `Smoke test başarısız, yedekten geri alındı: ${res.error}` : `Hata: ${res.error}`);
    } finally {
      setBusyUpdate(false);
    }
  };

  const navItems: Array<{ key: PageKey; label: string; icon: typeof Download; badge?: number }> = [
    { key: 'queue', label: 'Kuyruk', icon: Download, badge: activeJobs.length },
    { key: 'history', label: 'Geçmiş', icon: History },
    { key: 'platforms', label: 'Platformlar', icon: ShieldCheck, badge: adapters.filter((a) => a.status === 'degraded').length || undefined },
    { key: 'settings', label: 'Ayarlar', icon: Settings },
    { key: 'system', label: 'Sistem', icon: Activity },
    { key: 'logs', label: 'Loglar', icon: FileText },
  ];

  const enterProps = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.14 } }
    : { initial: { opacity: 0, y: 6 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.22, ease: EASE_OUT } };

  return (
    <>
      <AmbientBackdrop />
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
                    onClick={() => setPage(item.key)}
                  >
                    <span className="nav-btn-left">
                      <Icon size={16} strokeWidth={1.75} />
                      <span>{item.label}</span>
                    </span>
                    {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="sidebar-foot">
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

        <main className="main">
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
              <AnimatePresence>
                {notice ? (
                  <motion.div
                    initial={{ opacity: 0, y: -8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.18, ease: EASE_OUT }}
                    className="panel"
                    style={{ marginBottom: 18, padding: '11px 15px', borderColor: 'var(--accent)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                  >
                    <span>{notice}</span>
                    <button type="button" className="btn btn-sm" onClick={() => setNotice(null)} aria-label="Bildirimi kapat">
                      <X size={13} />
                    </button>
                  </motion.div>
                ) : null}
              </AnimatePresence>

              {page === 'queue' && (
                <motion.section key="queue" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">Kuyruk</h2>
                      <p className="page-sub">Bağlantı yapıştırarak veya tarayıcı eklentisinden gelen indirmeleri canlı izle.</p>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn btn-sm" onClick={() => apiRequest('/api/queue/pause', { method: 'POST' }).then(refreshAll)}>
                        <Pause size={14} /> Tümünü duraklat
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => apiRequest('/api/queue/resume', { method: 'POST' }).then(refreshAll)}>
                        <Play size={14} /> Devam et
                      </button>
                    </div>
                  </header>

                  <form className="panel paste-bar" onSubmit={handleStartDownload}>
                    <input
                      className="input"
                      type="url"
                      placeholder="YouTube, TikTok, Instagram, X, SoundCloud veya medya bağlantısı yapıştır..."
                      value={pasteUrl}
                      onChange={(e) => setPasteUrl(e.target.value)}
                      required
                    />
                    <select className="select" value={pasteMode} onChange={(e) => setPasteMode(e.target.value as typeof pasteMode)}>
                      <option value="video">Video</option>
                      <option value="audio">Ses (MP3)</option>
                      <option value="image">Görsel / Galeri</option>
                      <option value="best">Otomatik</option>
                    </select>
                    <select className="select" value={pasteQuality} onChange={(e) => setPasteQuality(e.target.value)} disabled={pasteMode !== 'video'}>
                      <option value="best">En iyi</option>
                      <option value="2160p">2160p (4K)</option>
                      <option value="1080p">1080p</option>
                      <option value="720p">720p</option>
                      <option value="480p">480p</option>
                    </select>
                    <button className="btn btn-primary" type="submit">
                      <Download size={15} /> İndir
                    </button>
                  </form>

                  <div className="job-list">
                    <AnimatePresence mode="popLayout">
                      {activeJobs.length === 0 ? (
                        <motion.div key="empty" className="empty-state" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                          Şu an aktif indirme yok. Yukarıya bir bağlantı yapıştırabilir veya herhangi bir sitede SaveKit butonuna tıklayabilirsin.
                        </motion.div>
                      ) : (
                        activeJobs.map((job) => (
                          <motion.article
                            key={job.id}
                            layout={!reduceMotion}
                            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.2, ease: EASE_OUT }}
                            className="job-row"
                          >
                            <div className="job-top">
                              <div style={{ minWidth: 0 }}>
                                <div className="job-title">{job.title || job.url}</div>
                                <div className="job-meta">
                                  <span className="pill">{job.platform}</span>
                                  {job.engine ? <span className="pill">{job.engine}</span> : null}
                                  <span className="pill">{STATUS_LABELS[job.status] || job.status}</span>
                                  <span className="mono-metric">{Math.round(job.progress)}%</span>
                                  <span className="mono-metric">{formatSpeed(job.speedBps)}</span>
                                  <span className="mono-metric">Kalan: {formatEta(job.etaSeconds)}</span>
                                  {job.totalBytes ? (
                                    <span className="mono-metric">
                                      {formatBytes(job.downloadedBytes)} / {formatBytes(job.totalBytes)}
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                              <div style={{ display: 'flex', gap: 6 }}>
                                {job.status === 'paused' ? (
                                  <button type="button" className="btn btn-sm" onClick={() => handleJobAction(job.id, 'resume')}>
                                    <Play size={13} /> Devam
                                  </button>
                                ) : (
                                  <button type="button" className="btn btn-sm" onClick={() => handleJobAction(job.id, 'pause')}>
                                    <Pause size={13} /> Duraklat
                                  </button>
                                )}
                                <button type="button" className="btn btn-sm btn-danger" onClick={() => handleJobAction(job.id, 'cancel')}>
                                  <X size={13} /> İptal
                                </button>
                              </div>
                            </div>
                            <div className="progress-track">
                              <div className="progress-bar" style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, job.progress / 100))})` }} />
                            </div>
                          </motion.article>
                        ))
                      )}
                    </AnimatePresence>
                  </div>
                </motion.section>
              )}

              {page === 'history' && (
                <motion.section key="history" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">Geçmiş</h2>
                      <p className="page-sub">Tamamlanan ve başarısız indirmeler. Diskten silinen dosyalar otomatik işaretlenir.</p>
                    </div>
                  </header>

                  <div className="filters-row">
                    <input
                      className="input"
                      style={{ maxWidth: 320 }}
                      placeholder="Başlık, kanal veya bağlantı ara..."
                      value={historySearch}
                      onChange={(e) => setHistorySearch(e.target.value)}
                    />
                    <select className="select" style={{ maxWidth: 180 }} value={historyPlatform} onChange={(e) => setHistoryPlatform(e.target.value)}>
                      <option value="all">Tüm platformlar</option>
                      {knownPlatforms.map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                  </div>

                  {historyJobs.length === 0 ? (
                    <div className="empty-state">Eşleşen geçmiş kaydı bulunamadı.</div>
                  ) : (
                    <div className="job-list">
                      {historyJobs.map((job) => (
                        <article key={job.id} className="job-row">
                          <div className="job-top">
                            <div style={{ minWidth: 0 }}>
                              <div className="job-title">{job.title || job.url}</div>
                              <div className="job-meta">
                                <span className="pill">{job.platform}</span>
                                {job.engine ? <span className="pill">Motor: {job.engine}</span> : null}
                                <span className={`pill ${job.status === 'completed' ? 'ok' : 'err'}`}>
                                  {STATUS_LABELS[job.status] || job.status}
                                </span>
                                {job.status === 'completed' && job.fileExists === false ? (
                                  <span className="pill warn">Dosya silinmiş</span>
                                ) : null}
                                {job.watermarkWarning ? <span className="pill warn">Filigranlı</span> : null}
                              </div>
                              {job.error ? (
                                <div className="mono-metric" style={{ color: 'var(--err)', marginTop: 6 }}>{job.error}</div>
                              ) : null}
                            </div>
                            <div style={{ display: 'flex', gap: 6 }}>
                              {job.status === 'completed' && job.fileExists !== false ? (
                                <button type="button" className="btn btn-sm" onClick={() => handleOpenFolder(job.id)}>
                                  <FolderOpen size={13} /> Klasör
                                </button>
                              ) : null}
                              <button type="button" className="btn btn-sm" onClick={() => handleJobAction(job.id, 'retry')}>
                                <RotateCcw size={13} /> Tekrar indir
                              </button>
                              <button type="button" className="btn btn-sm" onClick={() => handleDeleteJob(job.id)} aria-label="Kaydı sil">
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </motion.section>
              )}

              {page === 'platforms' && (
                <motion.section key="platforms" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">Platformlar</h2>
                      <p className="page-sub">Günlük metadata sağlık matrisi, site adaptör uyarıları ve oturum izinleri.</p>
                    </div>
                    <button type="button" className="btn btn-primary" disabled={busyHealthProbe} onClick={handleRunHealthProbe}>
                      <RefreshCw size={14} /> {busyHealthProbe ? 'Test ediliyor…' : 'Sağlık testini çalıştır'}
                    </button>
                  </header>

                  <h3 className="section-heading">Platform sağlık durumu</h3>
                  <div className="panel" style={{ padding: 0, overflow: 'hidden' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Platform</th>
                          <th>Durum</th>
                          <th>Gecikme</th>
                          <th>Ayrıntı</th>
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
                          Object.entries(health?.platforms || {}).map(([plat, item]) => (
                            <tr key={plat}>
                              <td style={{ fontWeight: 500 }}>{plat}</td>
                              <td>
                                <span className={`pill ${item.status === 'green' ? 'ok' : item.status === 'yellow' ? 'warn' : item.status === 'red' ? 'err' : ''}`}>
                                  {item.status === 'green' ? 'Yeşil · Sağlıklı' : item.status === 'yellow' ? 'Sarı · Oturum / Sınırlı' : item.status === 'red' ? 'Kırmızı · Hata' : 'Bilinmiyor'}
                                </span>
                              </td>
                              <td className="mono-metric">{item.latencyMs != null ? `${item.latencyMs} ms` : '—'}</td>
                              <td style={{ color: 'var(--muted)', fontSize: 12.5 }}>{item.message || '—'}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  <h3 className="section-heading">Site çerez ve oturum izinleri</h3>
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
                      <div className="empty-state">Kalıcı oturum izni tanımlı site yok.</div>
                    ) : (
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Alan adı</th>
                            <th>Politika</th>
                            <th>İşlem</th>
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

                  <h3 className="section-heading">Site adaptör uyarıları</h3>
                  <div className="panel">
                    {adapters.length === 0 ? (
                      <div style={{ color: 'var(--muted)', fontSize: 13 }}>Tüm site adaptörleri normal çalışıyor.</div>
                    ) : (
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Site</th>
                            <th>Durum</th>
                            <th>Not</th>
                          </tr>
                        </thead>
                        <tbody>
                          {adapters.map((a) => (
                            <tr key={a.platform}>
                              <td style={{ fontWeight: 500 }}>{a.platform}</td>
                              <td><span className={`pill ${a.status === 'ok' ? 'ok' : 'warn'}`}>{a.status === 'ok' ? 'Normal' : 'Evrensel moda düştü'}</span></td>
                              <td style={{ color: 'var(--muted)', fontSize: 12.5 }}>{a.reason || '—'}</td>
                            </tr>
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
                      <h2 className="page-title">Ayarlar</h2>
                      <p className="page-sub">Klasör düzeni, kuyruk sınırları, eklenti eşleştirme ve YouTube SponsorBlock tercihleri.</p>
                    </div>
                    <button type="button" className="btn btn-primary" disabled={savingSettings} onClick={handleSaveSettings}>
                      {savingSettings ? 'Kaydediliyor…' : 'Değişiklikleri kaydet'}
                    </button>
                  </header>

                  <div className="panel form-grid">
                    <div className="field full">
                      <label htmlFor="dl-dir">İndirme klasörü</label>
                      <input
                        id="dl-dir"
                        className="input mono"
                        value={settings.downloadDir}
                        onChange={(e) => setSettings({ ...settings, downloadDir: e.target.value })}
                      />
                    </div>
                    <div className="field full">
                      <label htmlFor="fn-tmpl">Dosya düzeni şablonu</label>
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
                      <input
                        type="checkbox"
                        checked={settings.autoStart}
                        onChange={(e) => setSettings({ ...settings, autoStart: e.target.checked })}
                      />
                    </div>
                    <div className="switch-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>Arşiv ile tekrar indirmeyi atla</div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Profil/playlist tekrar çalıştırıldığında yalnızca yeni öğeleri indirir.</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.useArchive}
                        onChange={(e) => setSettings({ ...settings, useArchive: e.target.checked })}
                      />
                    </div>
                    <div className="switch-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>Pano izleme (varsayılan kapalı)</div>
                        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Desteklenen bir bağlantı kopyalandığında indirme bildirimi önerir.</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.clipboardWatch}
                        onChange={(e) => setSettings({ ...settings, clipboardWatch: e.target.checked })}
                      />
                    </div>
                  </div>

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
                      <div style={{ fontWeight: 500 }}>Tek kullanımlık 6 haneli eşleştirme kodu</div>
                      <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                        Kodu üretip tarayıcıdaki SaveKit eklenti popup'ına girerek bağlantıyı yetkilendir.
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      {pairCode ? <span className="mono-metric" style={{ fontSize: 20, color: 'var(--accent)', fontWeight: 600 }}>{pairCode}</span> : null}
                      <button type="button" className="btn" onClick={handleCreatePairCode}>Kod üret</button>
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
                          <th>Durum</th>
                          <th>Sürüm</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(health?.engines || {}).map(([name, eng]) => (
                          <tr key={name}>
                            <td className="mono-metric" style={{ color: 'var(--fg)' }}>{name}</td>
                            <td>
                              <span className={`pill ${eng.installed ? 'ok' : 'err'}`}>
                                {eng.installed ? 'Kurulu (izole)' : 'Eksik'}
                              </span>
                            </td>
                            <td className="mono-metric">{eng.version || '—'}</td>
                          </tr>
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
                </motion.section>
              )}

              {page === 'logs' && (
                <motion.section key="logs" {...enterProps}>
                  <header className="page-header">
                    <div>
                      <h2 className="page-title">Loglar</h2>
                      <p className="page-sub">Dönen servis logları. Çerezler ve erişim belirteçleri otomatik sansürlenir.</p>
                    </div>
                    <button type="button" className="btn" onClick={refreshLogs}>
                      <RefreshCw size={14} /> Yenile
                    </button>
                  </header>
                  <div className="log-box">{logs.length > 0 ? logs.join('\n') : 'Henüz log kaydı yok.'}</div>
                </motion.section>
              )}
            </>
          )}
        </main>
      </div>
    </>
  );
}
