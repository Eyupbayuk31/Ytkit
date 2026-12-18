import { useCallback, useEffect, useState } from 'react';
import {
  apiRequest,
  formatBytes,
  STATUS_LABELS,
  type ApiTokenRecord,
  type JobRecord,
  type StorageStatus,
  type SubscriptionRecord,
  type UserSettings,
} from '../api';
import { Switch } from '../components/ui';
import type { ToastKind } from '../components/Toasts';

interface SubscriptionsPageProps {
  settings: UserSettings | null;
  onSettingsChanged: (next: UserSettings) => void;
  onRefreshAll: () => void;
  showNotice: (text: string, kind?: ToastKind) => void;
  showError: (prefix: string, err: unknown) => void;
}

interface CleanupPreview {
  dryRun: boolean;
  olderThanDays: number;
  candidateCount: number;
  trashedCount: number;
  reclaimedBytes: number;
  candidates: Array<{ jobId: string; title: string; path: string; sizeBytes: number; completedAt: string | null }>;
}

export function SubscriptionsPage({
  settings,
  onSettingsChanged,
  onRefreshAll,
  showNotice,
  showError,
}: SubscriptionsPageProps) {
  // F32.1 Subscriptions
  const [subs, setSubs] = useState<SubscriptionRecord[]>([]);
  const [subUrl, setSubUrl] = useState('');
  const [subTitle, setSubTitle] = useState('');
  const [subInterval, setSubInterval] = useState('360');
  const [subPreset, setSubPreset] = useState('');
  const [subExcludeShorts, setSubExcludeShorts] = useState(false);
  const [subExcludeLive, setSubExcludeLive] = useState(false);
  const [subSeedExisting, setSubSeedExisting] = useState(true);
  const [busySubId, setBusySubId] = useState<string | null>(null);

  // F32.6 Library FTS5 search
  const [searchQ, setSearchQ] = useState('');
  const [searchTag, setSearchTag] = useState('');
  const [searchPlatform, setSearchPlatform] = useState('all');
  const [searchResults, setSearchResults] = useState<JobRecord[]>([]);
  const [searchedOnce, setSearchedOnce] = useState(false);

  // F32.7 Storage quota & cleanup
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [quotaGb, setQuotaGb] = useState('');
  const [autoCleanupDays, setAutoCleanupDays] = useState('');
  const [cleanupDays, setCleanupDays] = useState('30');
  const [cleanupPreview, setCleanupPreview] = useState<CleanupPreview | null>(null);

  // F32.9 Local API tokens
  const [tokens, setTokens] = useState<ApiTokenRecord[]>([]);
  const [tokenName, setTokenName] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [subRes, storRes, tokRes] = await Promise.all([
        apiRequest<{ subscriptions: SubscriptionRecord[] }>('/api/subscriptions'),
        apiRequest<StorageStatus>('/api/storage/status'),
        apiRequest<{ tokens: ApiTokenRecord[] }>('/api/tokens'),
      ]);
      setSubs(subRes.subscriptions || []);
      setStorage(storRes);
      setTokens(tokRes.tokens || []);
    } catch (err) {
      showError('Veriler yüklenemedi', err);
    }
  }, [showError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (settings) {
      setQuotaGb(settings.storageQuotaGb != null ? String(settings.storageQuotaGb) : '');
      setAutoCleanupDays(settings.autoCleanupDays != null ? String(settings.autoCleanupDays) : '');
    }
  }, [settings]);

  const handleAddSub = async () => {
    const clean = subUrl.trim();
    if (!clean) {
      showNotice('Abonelik için geçerli bir URL girin.', 'err');
      return;
    }
    try {
      const filters: Record<string, unknown> = {};
      if (subExcludeShorts) filters.excludeShorts = true;
      if (subExcludeLive) filters.excludeLive = true;
      await apiRequest('/api/subscriptions', {
        method: 'POST',
        body: JSON.stringify({
          url: clean,
          title: subTitle.trim() || null,
          intervalMin: Math.max(5, Number(subInterval) || 360),
          preset: subPreset.trim() || null,
          filters,
          enabled: true,
          seedExisting: subSeedExisting,
        }),
      });
      setSubUrl('');
      setSubTitle('');
      showNotice('Abonelik eklendi.', 'ok');
      await loadAll();
    } catch (err) {
      showError('Abonelik eklenemedi', err);
    }
  };

  const handleToggleSub = async (sub: SubscriptionRecord) => {
    try {
      await apiRequest(`/api/subscriptions/${sub.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !sub.enabled }),
      });
      await loadAll();
    } catch (err) {
      showError('Abonelik güncellenemedi', err);
    }
  };

  const handleCheckNow = async (subId: string) => {
    setBusySubId(subId);
    try {
      const res = await apiRequest<{ newCount: number; error: string | null }>(`/api/subscriptions/${subId}/check-now`, {
        method: 'POST',
      });
      if (res.error) {
        showNotice(`Denetim uyarısı: ${res.error}`, 'err');
      } else {
        showNotice(res.newCount > 0 ? `${res.newCount} yeni öğe kuyruğa eklendi.` : 'Yeni öğe bulunamadı.', 'ok');
      }
      await loadAll();
      onRefreshAll();
    } catch (err) {
      showError('Abonelik denetlenemedi', err);
    } finally {
      setBusySubId(null);
    }
  };

  const handleDeleteSub = async (subId: string) => {
    try {
      await apiRequest(`/api/subscriptions/${subId}`, { method: 'DELETE' });
      showNotice('Abonelik silindi.', 'info');
      await loadAll();
    } catch (err) {
      showError('Abonelik silinemedi', err);
    }
  };

  const handleSearch = async () => {
    const params = new URLSearchParams();
    if (searchQ.trim()) params.set('q', searchQ.trim());
    if (searchTag.trim()) params.set('tag', searchTag.trim());
    if (searchPlatform && searchPlatform !== 'all') params.set('platform', searchPlatform);
    params.set('limit', '100');
    try {
      const res = await apiRequest<{ jobs: JobRecord[]; count: number }>(`/api/library/search?${params.toString()}`);
      setSearchResults(res.jobs || []);
      setSearchedOnce(true);
    } catch (err) {
      showError('Kütüphane araması başarısız', err);
    }
  };

  const handleSaveQuotaSettings = async () => {
    if (!settings) return;
    const nextQuota = quotaGb.trim() ? Number(quotaGb) : null;
    const nextDays = autoCleanupDays.trim() ? Number(autoCleanupDays) : null;
    try {
      const res = await apiRequest<{ settings: UserSettings }>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          storageQuotaGb: nextQuota && nextQuota > 0 ? nextQuota : null,
          autoCleanupDays: nextDays && nextDays > 0 ? Math.round(nextDays) : null,
        }),
      });
      onSettingsChanged(res.settings);
      showNotice('Depolama ayarları kaydedildi.', 'ok');
      await loadAll();
    } catch (err) {
      showError('Depolama ayarları kaydedilemedi', err);
    }
  };

  const handleCleanup = async (dryRun: boolean) => {
    const days = Math.max(1, Number(cleanupDays) || 30);
    try {
      const res = await apiRequest<CleanupPreview>('/api/storage/cleanup', {
        method: 'POST',
        body: JSON.stringify({ olderThanDays: days, dryRun }),
      });
      setCleanupPreview(res);
      if (!dryRun) {
        showNotice(`${res.trashedCount} dosya Geri Dönüşüm Kutusu'na taşındı.`, 'ok');
        await loadAll();
      }
    } catch (err) {
      showError('Temizlik işlemi başarısız', err);
    }
  };

  const handleCreateToken = async () => {
    const name = tokenName.trim();
    if (!name) {
      showNotice('Anahtar adı girin.', 'err');
      return;
    }
    try {
      const res = await apiRequest<{ token: string; record: ApiTokenRecord }>('/api/tokens', {
        method: 'POST',
        body: JSON.stringify({ name, scopes: ['download'] }),
      });
      setCreatedToken(res.token);
      setTokenName('');
      showNotice('Yeni indirme API anahtarı oluşturuldu. Şimdi kopyalayın.', 'ok');
      await loadAll();
    } catch (err) {
      showError('API anahtarı oluşturulamadı', err);
    }
  };

  const handleRevokeToken = async (id: string) => {
    try {
      await apiRequest(`/api/tokens/${id}`, { method: 'DELETE' });
      showNotice('API anahtarı iptal edildi.', 'info');
      await loadAll();
    } catch (err) {
      showError('API anahtarı iptal edilemedi', err);
    }
  };

  return (
    <div>
      <header className="page-header">
        <div>
          <h2 className="page-title">Abonelikler ve Kütüphane Araçları</h2>
          <p className="page-sub">
            Kanal/liste abonelikleri, tam metin kütüphane araması, disk kotası temizliği ve yerel indirme API anahtarları.
          </p>
        </div>
      </header>

      <div className="panel form-grid">
        <div className="field full">
          <h3>Yeni abonelik ekle</h3>
        </div>
        <div className="field full">
          <label htmlFor="sub-url">Kanal, oynatma listesi veya profil URL</label>
          <input
            id="sub-url"
            className="input mono"
            placeholder="https://www.youtube.com/@kanal/videos"
            value={subUrl}
            onChange={(e) => setSubUrl(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="sub-title">Başlık (isteğe bağlı)</label>
          <input id="sub-title" className="input" value={subTitle} onChange={(e) => setSubTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="sub-interval">Denetim aralığı (dakika)</label>
          <input
            id="sub-interval"
            className="input"
            type="number"
            min={5}
            value={subInterval}
            onChange={(e) => setSubInterval(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="sub-preset">Hazır ayar adı (isteğe bağlı)</label>
          <input id="sub-preset" className="input" placeholder="youtube" value={subPreset} onChange={(e) => setSubPreset(e.target.value)} />
        </div>
        <div className="field">
          <Switch checked={subExcludeShorts} onChange={setSubExcludeShorts} label="Shorts içeriklerini hariç tut" />
          <Switch checked={subExcludeLive} onChange={setSubExcludeLive} label="Canlı yayınları hariç tut" />
          <Switch checked={subSeedExisting} onChange={setSubSeedExisting} label="Mevcut öğeleri görüldü olarak işaretle" />
        </div>
        <div className="field full">
          <button type="button" className="btn btn-primary" onClick={() => void handleAddSub()}>
            Abonelik ekle
          </button>
        </div>
      </div>

      <div className="panel">
        <h3>Abonelik listesi ({subs.length})</h3>
        {subs.length === 0 ? (
          <div className="empty-state">Henüz kayıtlı abonelik yok.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Başlık / URL</th>
                <th>Platform</th>
                <th>Aralık</th>
                <th>Son denetim</th>
                <th>Durum</th>
                <th>İşlemler</th>
              </tr>
            </thead>
            <tbody>
              {subs.map((s) => (
                <tr key={s.id}>
                  <td>
                    <div>{s.title || s.url}</div>
                    <div className="mono-metric">{s.url}</div>
                  </td>
                  <td>
                    <span className="pill">{s.platform}</span>
                  </td>
                  <td className="mono-metric">{s.intervalMin} dk</td>
                  <td className="mono-metric">{s.lastCheckedAt ? new Date(s.lastCheckedAt).toLocaleString('tr-TR') : 'Henüz yok'}</td>
                  <td>
                    <span className={`pill ${s.enabled ? 'ok' : ''}`}>{s.enabled ? 'Etkin' : 'Duraklatıldı'}</span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busySubId === s.id}
                      onClick={() => void handleCheckNow(s.id)}
                    >
                      {busySubId === s.id ? 'Denetleniyor…' : 'Şimdi denetle'}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => void handleToggleSub(s)}>
                      {s.enabled ? 'Duraklat' : 'Etkinleştir'}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => void handleDeleteSub(s.id)}>
                      Sil
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel form-grid">
        <div className="field full">
          <h3>Kütüphane tam metin arama (FTS5)</h3>
        </div>
        <div className="field">
          <label htmlFor="lib-q">Başlık, yükleyen veya etiket ara</label>
          <input
            id="lib-q"
            className="input"
            placeholder="ör. belgesel, müzik, kanal adı…"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSearch();
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="lib-tag">Etiket filtresi</label>
          <input id="lib-tag" className="input" placeholder="ör. arşiv" value={searchTag} onChange={(e) => setSearchTag(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="lib-platform">Platform</label>
          <select id="lib-platform" className="select" value={searchPlatform} onChange={(e) => setSearchPlatform(e.target.value)}>
            <option value="all">Tümü</option>
            <option value="youtube">YouTube</option>
            <option value="instagram">Instagram</option>
            <option value="tiktok">TikTok</option>
            <option value="x">X / Twitter</option>
            <option value="reddit">Reddit</option>
            <option value="pinterest">Pinterest</option>
          </select>
        </div>
        <div className="field">
          <button type="button" className="btn btn-primary" onClick={() => void handleSearch()}>
            Kütüphanede ara
          </button>
        </div>
        {searchedOnce ? (
          <div className="field full">
            {searchResults.length === 0 ? (
              <div className="empty-state">Eşleşen kayıt bulunamadı.</div>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Başlık</th>
                    <th>Yükleyen</th>
                    <th>Platform</th>
                    <th>Etiketler</th>
                    <th>Durum</th>
                  </tr>
                </thead>
                <tbody>
                  {searchResults.map((job) => (
                    <tr key={job.id}>
                      <td>{job.title || job.url}</td>
                      <td>{job.uploader || '—'}</td>
                      <td>
                        <span className="pill">{job.platform}</span>
                      </td>
                      <td>{(job.tags || []).join(', ') || '—'}</td>
                      <td>{STATUS_LABELS[job.status] || job.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : null}
      </div>

      <div className="panel form-grid">
        <div className="field full">
          <h3>Disk kotası ve temizlik</h3>
          {storage ? (
            <p className="mono-metric">
              Kullanılan: {formatBytes(storage.usedBytes)} ({storage.fileCount} dosya)
              {storage.percentUsed != null ? ` · Kota: %${storage.percentUsed}` : ''}
              {storage.freeDiskBytes != null ? ` · Boş disk: ${formatBytes(storage.freeDiskBytes)}` : ''}
              {storage.quotaWarning ? ' · KOTA UYARISI (%85+)' : ''}
            </p>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="quota-gb">Disk kotası (GB · boş = sınırsız)</label>
          <input
            id="quota-gb"
            className="input"
            type="number"
            min={0}
            step="0.5"
            placeholder="ör. 50"
            value={quotaGb}
            onChange={(e) => setQuotaGb(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="auto-clean-days">Otomatik temizlik eşiği (gün · boş = kapalı)</label>
          <input
            id="auto-clean-days"
            className="input"
            type="number"
            min={1}
            placeholder="Kapalı"
            value={autoCleanupDays}
            onChange={(e) => setAutoCleanupDays(e.target.value)}
          />
        </div>
        <div className="field full">
          <button type="button" className="btn" onClick={() => void handleSaveQuotaSettings()}>
            Kota ayarlarını kaydet
          </button>
        </div>
        <div className="field">
          <label htmlFor="cleanup-days">Şu günden eski tamamlananları temizle</label>
          <input
            id="cleanup-days"
            className="input"
            type="number"
            min={1}
            value={cleanupDays}
            onChange={(e) => setCleanupDays(e.target.value)}
          />
        </div>
        <div className="field">
          <button type="button" className="btn" onClick={() => void handleCleanup(true)}>
            Önizle
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void handleCleanup(false)}>
            Geri Dönüşüm Kutusu&apos;na taşı
          </button>
        </div>
        {cleanupPreview ? (
          <div className="field full">
            <p className="mono-metric">
              {cleanupPreview.dryRun ? 'Önizleme' : 'Tamamlandı'}: {cleanupPreview.candidateCount} aday dosya (
              {formatBytes(cleanupPreview.reclaimedBytes)})
              {!cleanupPreview.dryRun ? ` · Taşınan: ${cleanupPreview.trashedCount}` : ''}
            </p>
          </div>
        ) : null}
      </div>

      <div className="panel form-grid">
        <div className="field full">
          <h3>Yerel API anahtarları (yalnızca indirme kapsamı)</h3>
          <p className="page-sub">
            AutoHotkey veya yerel betikler için yalnızca indirme başlatabilen, ayarları değiştiremeyen iptal edilebilir anahtarlar.
          </p>
        </div>
        <div className="field">
          <label htmlFor="tok-name">Anahtar adı</label>
          <input
            id="tok-name"
            className="input"
            placeholder="ör. AutoHotkey Kısayolu"
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
          />
        </div>
        <div className="field">
          <button type="button" className="btn btn-primary" onClick={() => void handleCreateToken()}>
            API anahtarı oluştur
          </button>
        </div>
        {createdToken ? (
          <div className="field full">
            <label htmlFor="tok-once">Yeni anahtar (yalnızca bu kez gösterilir)</label>
            <input id="tok-once" className="input mono" readOnly value={createdToken} />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                void navigator.clipboard?.writeText(createdToken);
                showNotice('Anahtar panoya kopyalandı.', 'ok');
              }}
            >
              Kopyala
            </button>
          </div>
        ) : null}
        <div className="field full">
          {tokens.length === 0 ? (
            <div className="empty-state">Oluşturulmuş yerel API anahtarı yok.</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Ad</th>
                  <th>Kapsam</th>
                  <th>Oluşturulma</th>
                  <th>Son kullanım</th>
                  <th>Durum</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((t) => (
                  <tr key={t.id}>
                    <td>{t.name}</td>
                    <td className="mono-metric">{t.scopes.join(', ')}</td>
                    <td className="mono-metric">{new Date(t.createdAt).toLocaleString('tr-TR')}</td>
                    <td className="mono-metric">{t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString('tr-TR') : 'Hiç'}</td>
                    <td>
                      <span className={`pill ${t.revokedAt ? '' : 'ok'}`}>{t.revokedAt ? 'İptal edildi' : 'Etkin'}</span>
                    </td>
                    <td>
                      {!t.revokedAt ? (
                        <button type="button" className="btn btn-sm" onClick={() => void handleRevokeToken(t.id)}>
                          İptal et
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
