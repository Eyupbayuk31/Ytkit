import { useCallback, useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Download, RefreshCw } from 'lucide-react';
import {
  apiRequest,
  type AdapterReport,
  type HealthResponse,
  type SitePermission,
  type UpdatesStatus,
} from '../api';
import { pageProps, rowVariants } from '../components/motionKit';
import { Segmented } from '../components/ui';
import { engineLabel, engineOk, shortVersion } from '../design/engines';

export type HealthTab = 'status' | 'platforms' | 'logs';

interface AppUpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  lastError: string | null;
}

/**
 * Health (developer option): service and engine status, platform checks and site permissions,
 * and the service log, as three tabs of one page (formerly Sistem, Platformlar and Loglar).
 */
export function HealthPage({
  tab,
  onTabChange,
  token,
  health,
  adapters,
  permissions,
  updates,
  onRefreshAll,
  showNotice,
  showError,
}: {
  tab: HealthTab;
  onTabChange: (tab: HealthTab) => void;
  token: string;
  health: HealthResponse | null;
  adapters: AdapterReport[];
  permissions: SitePermission[];
  updates: UpdatesStatus | null;
  onRefreshAll: () => Promise<void>;
  showNotice: (msg: string, kind?: 'info' | 'ok' | 'err') => void;
  showError: (title: string, err: unknown) => void;
}) {
  const reduce = useReducedMotion();
  const rows = rowVariants(reduce);
  const [busyProbe, setBusyProbe] = useState(false);
  const [busyUpdate, setBusyUpdate] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [appUpdate, setAppUpdate] = useState<AppUpdateStatus | null>(null);

  const refreshLogs = useCallback(async () => {
    try {
      const res = await apiRequest<{ lines: string[] }>('/api/logs?limit=250');
      setLogs(res.lines);
    } catch {
      // service may be restarting; the next refresh fills it
    }
  }, []);

  useEffect(() => {
    if (tab === 'logs') void refreshLogs();
  }, [tab, refreshLogs]);

  const runProbe = async () => {
    setBusyProbe(true);
    try {
      await apiRequest('/api/health/platforms/run', { method: 'POST', body: JSON.stringify({}) });
      await onRefreshAll();
      showNotice('Platform sağlık testi tamamlandı.', 'ok');
    } catch (err) {
      showError('Sağlık testi başarısız.', err);
    } finally {
      setBusyProbe(false);
    }
  };

  const runEngineUpdate = async (includeFfmpeg: boolean) => {
    setBusyUpdate(true);
    try {
      const res = await apiRequest<{ ok: boolean; rolledBack?: boolean; error?: string }>('/api/updates/run', {
        method: 'POST',
        body: JSON.stringify({ includeFfmpeg }),
      });
      await onRefreshAll();
      if (res.ok) showNotice('Motorlar güncellendi ve smoke testten geçti.', 'ok');
      else showNotice(res.rolledBack ? `Smoke test başarısız, yedekten geri alındı: ${res.error}` : `Hata: ${res.error}`, 'err');
    } catch (err) {
      showError('Motor güncellemesi başarısız', err);
    } finally {
      setBusyUpdate(false);
    }
  };

  const checkAppUpdate = async () => {
    try {
      const st = await apiRequest<AppUpdateStatus>('/api/app-update/check', { method: 'POST' });
      setAppUpdate(st);
      showNotice(st.updateAvailable ? `v${st.latestVersion} bulundu.` : 'Uygulama güncel.', 'info');
    } catch (err) {
      showError('Güncelleme kontrolü başarısız', err);
    }
  };

  const installAppUpdate = async () => {
    try {
      await apiRequest('/api/app-update/install', { method: 'POST' });
      showNotice('Kurulum başlatıldı; servis yeniden başlayacak.', 'ok');
    } catch (err) {
      showError('Kurulum başlatılamadı', err);
    }
  };

  const revokePermission = async (domain?: string) => {
    try {
      await apiRequest(domain ? `/api/permissions/${encodeURIComponent(domain)}` : '/api/permissions', { method: 'DELETE' });
      await onRefreshAll();
      showNotice(domain ? `${domain} oturum izni iptal edildi.` : 'Tüm site oturum izinleri iptal edildi.');
    } catch (err) {
      showError('İzin iptal edilemedi', err);
    }
  };

  const platformEntries = Object.entries(health?.platforms || {});
  const engineEntries = Object.entries(health?.engines || {});

  return (
    <motion.section key="health" {...pageProps(reduce)}>
      <header className="page-header">
        <div>
          <h2 className="page-title">Sağlık</h2>
          <p className="page-sub">Servis ve motor durumu, platform testleri, oturum izinleri ve servis günlüğü.</p>
        </div>
        <div className="page-actions">
          {tab === 'status' ? (
            <>
              <button type="button" className="btn" disabled={busyUpdate} onClick={() => void runEngineUpdate(true)}>
                FFmpeg dahil güncelle
              </button>
              <button type="button" className="btn btn-primary" disabled={busyUpdate} onClick={() => void runEngineUpdate(false)}>
                <RefreshCw size={14} /> {busyUpdate ? 'Güncelleniyor…' : 'Motorları güncelle'}
              </button>
            </>
          ) : null}
          {tab === 'platforms' ? (
            <button type="button" className="btn btn-primary" disabled={busyProbe} onClick={() => void runProbe()}>
              <RefreshCw size={14} /> {busyProbe ? 'Test ediliyor…' : 'Sağlık testini çalıştır'}
            </button>
          ) : null}
          {tab === 'logs' ? (
            <button type="button" className="btn" onClick={() => void refreshLogs()}>
              <RefreshCw size={14} /> Yenile
            </button>
          ) : null}
        </div>
      </header>

      <div className="page-tabs">
        <Segmented
          name="health-tab"
          value={tab}
          onChange={onTabChange}
          options={[
            { value: 'status', label: 'Durum' },
            {
              value: 'platforms',
              label: 'Platformlar',
              hint: adapters.filter((a) => a.status !== 'ok').length || undefined,
            },
            { value: 'logs', label: 'Günlük' },
          ]}
        />
      </div>

      {tab === 'status' ? (
        <>
          <div className="health-grid">
            {engineEntries.map(([name, eng], i) => (
              <motion.div key={name} className="health-card" custom={i} variants={rows} initial="hidden" animate="show">
                <div className="health-card-head">
                  <span className={`status-dot ${engineOk(eng) ? 'ok' : 'err'}`} aria-hidden="true" />
                  <span className="health-card-name">{engineLabel(name)}</span>
                </div>
                <div className="health-card-value mono-metric" title={eng.version || undefined}>
                  {shortVersion(eng.version)}
                </div>
                <div className="health-card-note" title={eng.path || undefined}>
                  {engineOk(eng) ? 'Hazır' : 'Eksik'}
                </div>
              </motion.div>
            ))}
          </div>

          <div className="panel stack-rows">
            <div className="switch-row">
              <span className="text-muted">Son motor güncellemesi</span>
              <span className="mono-metric">{updates?.lastPythonUpdateAt || 'Henüz çalışmadı'}</span>
            </div>
            <div className="switch-row">
              <span className="text-muted">Son durum</span>
              <span className={`pill ${updates?.lastStatus === 'ok' ? 'ok' : updates?.rolledBack ? 'warn' : ''}`}>
                {updates?.lastStatus || '—'}
                {updates?.rolledBack ? ' (yedekten geri alındı)' : ''}
              </span>
            </div>
            <div className="switch-row">
              <span className="text-muted">Windows açılışında başlatma</span>
              <span className={`pill ${updates?.autostartRegistered ? 'ok' : ''}`}>
                {updates?.autostartRegistered ? 'Kayıtlı' : 'Kapalı'}
              </span>
            </div>
          </div>

          <h3 className="section-heading">Uygulama güncellemesi ve tanılama</h3>
          <div className="panel">
            <div className="switch-row">
              <span>
                {appUpdate
                  ? appUpdate.updateAvailable
                    ? `Yeni sürüm var: v${appUpdate.latestVersion} (mevcut: v${appUpdate.currentVersion})`
                    : `Güncel (v${appUpdate.currentVersion})`
                  : `Mevcut sürüm: v${health?.version || '0.1.0'}`}
              </span>
              <div className="btn-row">
                <button type="button" className="btn btn-sm" onClick={() => void checkAppUpdate()}>
                  Güncellemeleri kontrol et
                </button>
                {appUpdate?.updateAvailable ? (
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => void installAppUpdate()}>
                    Güncelle
                  </button>
                ) : null}
                <DiagnosticsButton token={token} showNotice={showNotice} showError={showError} />
              </div>
            </div>
          </div>
        </>
      ) : null}

      {tab === 'platforms' ? (
        <>
          <h3 className="section-heading">Platform sağlığı</h3>
          <div className="panel panel--flush">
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
                {platformEntries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-muted">
                      Henüz sağlık testi yapılmadı. "Sağlık testini çalıştır" ile doğrulayabilirsin.
                    </td>
                  </tr>
                ) : (
                  platformEntries.map(([plat, item], i) => (
                    <motion.tr key={plat} custom={i} variants={rows} initial="hidden" animate="show">
                      <td className="cell-strong">{plat}</td>
                      <td>
                        <span
                          className={`pill ${item.status === 'green' ? 'ok' : item.status === 'yellow' ? 'warn' : item.status === 'red' ? 'err' : ''}`}
                        >
                          {item.status === 'green'
                            ? 'Sağlıklı'
                            : item.status === 'yellow'
                              ? 'Oturum / sınırlı'
                              : item.status === 'red'
                                ? 'Hata'
                                : 'Bilinmiyor'}
                        </span>
                      </td>
                      <td className="mono-metric">{item.latencyMs != null ? `${item.latencyMs} ms` : '—'}</td>
                      <td className="cell-muted">{item.message || '—'}</td>
                    </motion.tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <h3 className="section-heading">Oturum izinleri</h3>
          <div className="panel">
            <div className="panel-head-row">
              <span className="text-muted text-small">
                Çerezler yalnızca onay verdiğin alan adları için eklentiden geçici gönderilir ve iş sonunda silinir.
              </span>
              {permissions.length > 0 ? (
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void revokePermission()}>
                  Tümünü iptal et
                </button>
              ) : null}
            </div>
            {permissions.length === 0 ? (
              <div className="empty-state">Henüz oturum izni verilen site yok.</div>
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
                      <td>
                        <span className="pill">{p.policy === 'always' ? 'Her zaman oturumla' : 'Reddedildi'}</span>
                      </td>
                      <td>
                        <button type="button" className="btn btn-sm" onClick={() => void revokePermission(p.domain)}>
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
              <div className="text-muted text-small">Tüm site adaptörleri normal çalışıyor.</div>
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
                  {adapters.map((a, i) => (
                    <motion.tr key={a.platform} custom={i} variants={rows} initial="hidden" animate="show">
                      <td className="cell-strong">{a.platform}</td>
                      <td>
                        <span className={`pill ${a.status === 'ok' ? 'ok' : 'warn'}`}>
                          {a.status === 'ok' ? 'Normal' : 'Evrensel moda düştü'}
                        </span>
                      </td>
                      <td className="cell-muted">{a.reason || '—'}</td>
                    </motion.tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      ) : null}

      {tab === 'logs' ? (
        <>
          <p className="page-note">Dönen servis günlüğü. Çerezler ve erişim belirteçleri otomatik sansürlenir.</p>
          <div className="log-box">{logs.length > 0 ? logs.join('\n') : 'Henüz günlük satırı yok.'}</div>
        </>
      ) : null}
    </motion.section>
  );
}

/** Downloads the masked diagnostics zip (works in both modes; used by Settings › Hakkında too). */
export function DiagnosticsButton({
  token,
  showNotice,
  showError,
  label = 'Tanılama paketi indir',
}: {
  token: string;
  showNotice: (msg: string, kind?: 'info' | 'ok' | 'err') => void;
  showError: (title: string, err: unknown) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={async () => {
        try {
          const resp = await fetch('/api/diagnostics.zip', { headers: token ? { 'X-SaveKit-Token': token } : undefined });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const url = URL.createObjectURL(await resp.blob());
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
      <Download size={13} /> {label}
    </button>
  );
}
