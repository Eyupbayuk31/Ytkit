import { useCallback, useEffect, useState } from 'react';
import { apiRequest, formatBytes, formatDuration } from '../api';
import type { ToastKind } from '../components/Toasts';

interface LibraryItem {
  id: string;
  jobId: string | null;
  path: string;
  platform: string | null;
  url: string | null;
  title: string | null;
  uploader: string | null;
  mediaType: string | null;
  ext: string | null;
  size: number;
  duration: number | null;
  width: number | null;
  height: number | null;
  tags: string[];
  favorite: boolean;
  rating: number | null;
  addedAt: string;
}

interface DuplicateGroup {
  reason: string;
  recommendedKeepId: string;
  items: LibraryItem[];
}

interface StorageStats {
  totalBytes: number;
  itemCount: number;
  byPlatform: Record<string, number>;
  byType: Record<string, number>;
  freeDiskBytes: number | null;
}

interface ActivityStats {
  range: string;
  totalCount: number;
  totalBytes: number;
  days: Array<{ day: string; count: number; bytes: number }>;
}

interface Props {
  /** Rendered inside the Library tabs: the parent owns the page title. */
  embedded?: boolean;
  /** Duplicates and storage statistics are developer options. */
  developer?: boolean;
  onRefreshAll: () => void;
  showNotice: (text: string, kind?: ToastKind) => void;
  showError: (prefix: string, err: unknown) => void;
}

export function LibraryPage({ onRefreshAll, showNotice, showError, embedded = false, developer = true }: Props) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [q, setQ] = useState('');
  const [platform, setPlatform] = useState('all');
  const [mediaType, setMediaType] = useState('all');
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [sort, setSort] = useState<'added' | 'title' | 'size' | 'duration'>('added');
  const [scanning, setScanning] = useState(false);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([]);
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [activity, setActivity] = useState<ActivityStats | null>(null);
  const [activityRange, setActivityRange] = useState<'7d' | '30d' | '1y'>('30d');
  const [tagEditId, setTagEditId] = useState<string | null>(null);
  const [tagDraft, setTagDraft] = useState('');

  const loadLibrary = useCallback(async () => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (platform !== 'all') params.set('platform', platform);
    if (mediaType !== 'all') params.set('type', mediaType);
    if (favoriteOnly) params.set('favorite', 'true');
    params.set('sort', sort);
    params.set('limit', '100');
    try {
      const [libRes, dupRes, storRes, actRes] = await Promise.all([
        apiRequest<{ items: LibraryItem[] }>(`/api/library?${params.toString()}`),
        apiRequest<{ groups: DuplicateGroup[] }>('/api/library/duplicates'),
        apiRequest<StorageStats>('/api/stats/storage'),
        apiRequest<ActivityStats>(`/api/stats/activity?range=${activityRange}`),
      ]);
      setItems(libRes.items || []);
      setDuplicates(dupRes.groups || []);
      setStorage(storRes);
      setActivity(actRes);
    } catch (err) {
      showError('Kütüphane yüklenemedi', err);
    }
  }, [q, platform, mediaType, favoriteOnly, sort, activityRange, showError]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const handleRescan = async () => {
    setScanning(true);
    try {
      const res = await apiRequest<{ added: number; updated: number; missing: number }>('/api/library/rescan', {
        method: 'POST',
      });
      showNotice(`Tarama tamamlandı: +${res.added} yeni, ${res.updated} güncel, ${res.missing} eksik.`, 'ok');
      await loadLibrary();
    } catch (err) {
      showError('Klasör taranamadı', err);
    } finally {
      setScanning(false);
    }
  };

  const handleToggleFav = async (item: LibraryItem) => {
    try {
      await apiRequest(`/api/library/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ favorite: !item.favorite }),
      });
      await loadLibrary();
    } catch (err) {
      showError('Favori güncellenemedi', err);
    }
  };

  const handleSaveTags = async (itemId: string) => {
    const tags = tagDraft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await apiRequest(`/api/library/${itemId}`, {
        method: 'PATCH',
        body: JSON.stringify({ tags }),
      });
      setTagEditId(null);
      showNotice('Etiketler güncellendi.', 'ok');
      await loadLibrary();
    } catch (err) {
      showError('Etiketler kaydedilemedi', err);
    }
  };

  const handleDelete = async (itemId: string, deleteFile: boolean) => {
    try {
      await apiRequest(`/api/library/${itemId}?deleteFile=${deleteFile ? 'true' : 'false'}`, {
        method: 'DELETE',
      });
      showNotice(deleteFile ? "Dosya Geri Dönüşüm Kutusu'na taşındı." : 'Kütüphane kaydı kaldırıldı.', 'info');
      await loadLibrary();
    } catch (err) {
      showError('Öğe silinemedi', err);
    }
  };

  const handleRedownload = async (itemId: string) => {
    try {
      await apiRequest(`/api/library/${itemId}/redownload`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'video', quality: 'best' }),
      });
      showNotice('Yeniden indirme kuyruğa eklendi.', 'ok');
      onRefreshAll();
    } catch (err) {
      showError('Yeniden indirilemedi', err);
    }
  };

  const handleResolveDup = async (group: DuplicateGroup) => {
    const remove = group.items.filter((x) => x.id !== group.recommendedKeepId).map((x) => x.id);
    try {
      const res = await apiRequest<{ removedCount: number }>('/api/library/duplicates/resolve', {
        method: 'POST',
        body: JSON.stringify({ keep: group.recommendedKeepId, remove }),
      });
      showNotice(`${res.removedCount} yinelenen dosya Geri Dönüşüm Kutusu'na taşındı.`, 'ok');
      await loadLibrary();
    } catch (err) {
      showError('Yinelenenler temizlenemedi', err);
    }
  };

  return (
    <div>
      {embedded ? (
        <div className="toolbar-row">
          <span className="text-muted text-small">İndirme klasöründeki dosyalar. Yeni dosyalar kendiliğinden eklenir.</span>
          <button type="button" className="btn btn-sm" disabled={scanning} onClick={() => void handleRescan()}>
            {scanning ? 'Taranıyor…' : 'Klasörü yeniden tara'}
          </button>
        </div>
      ) : (
        <header className="page-header">
          <div>
            <h2 className="page-title">Medya Kütüphanesi</h2>
            <p className="page-sub">
              İndirilen dosyaların tam metin dizini, favori/etiket yönetimi, yinelenen dosya temizliği ve kullanım istatistikleri.
            </p>
          </div>
          <button type="button" className="btn btn-primary" disabled={scanning} onClick={() => void handleRescan()}>
            {scanning ? 'Taranıyor…' : 'Klasörü yeniden tara'}
          </button>
        </header>
      )}

      <div className="panel form-grid">
        <div className="field">
          <label htmlFor="lib-search">Ara (FTS5)</label>
          <input
            id="lib-search"
            className="input"
            placeholder="Başlık, yükleyen veya etiket…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="lib-plat">Platform</label>
          <select id="lib-plat" className="select" value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="all">Tümü</option>
            <option value="youtube">YouTube</option>
            <option value="instagram">Instagram</option>
            <option value="tiktok">TikTok</option>
            <option value="x">X / Twitter</option>
            <option value="local">Yerel</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="lib-type">Tür</label>
          <select id="lib-type" className="select" value={mediaType} onChange={(e) => setMediaType(e.target.value)}>
            <option value="all">Tümü</option>
            <option value="video">Video</option>
            <option value="audio">Ses</option>
            <option value="image">Görsel</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="lib-sort">Sırala</label>
          <select
            id="lib-sort"
            className="select"
            value={sort}
            onChange={(e) => setSort(e.target.value as 'added' | 'title' | 'size' | 'duration')}
          >
            <option value="added">Eklenme tarihi</option>
            <option value="size">Dosya boyutu</option>
            <option value="duration">Süre</option>
            <option value="title">Başlık</option>
          </select>
        </div>
        <div className="field">
          <button
            type="button"
            className={`btn btn-sm ${favoriteOnly ? 'btn-primary' : ''}`}
            onClick={() => setFavoriteOnly((v) => !v)}
          >
            {favoriteOnly ? 'Yalnızca favoriler: Açık' : 'Yalnızca favoriler'}
          </button>
        </div>
      </div>

      <div className="panel">
        <h3>Kütüphane öğeleri ({items.length})</h3>
        {items.length === 0 ? (
          <div className="empty-state">Kayıtlı kütüphane öğesi yok. &quot;Klasörü yeniden tara&quot; ile mevcut dosyaları dizine alabilirsin.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Başlık</th>
                <th>Tür / Boyut</th>
                <th>Süre / Çözünürlük</th>
                <th>Etiketler</th>
                <th>İşlemler</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={it.id}>
                  <td>
                    <div>{it.title || it.path}</div>
                    <div className="mono-metric">{it.platform || 'local'} · {it.uploader || '—'}</div>
                  </td>
                  <td className="mono-metric">
                    {it.mediaType || 'other'} · {formatBytes(it.size)}
                  </td>
                  <td className="mono-metric">
                    {formatDuration(it.duration)} {it.height ? `· ${it.height}p` : ''}
                  </td>
                  <td>
                    {tagEditId === it.id ? (
                      <div>
                        <input
                          className="input"
                          value={tagDraft}
                          onChange={(e) => setTagDraft(e.target.value)}
                          placeholder="etiket1, etiket2"
                        />
                        <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleSaveTags(it.id)}>
                          Kaydet
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => setTagEditId(null)}>
                          Vazgeç
                        </button>
                      </div>
                    ) : (
                      <span>{it.tags.join(', ') || '—'}</span>
                    )}
                  </td>
                  <td>
                    <button type="button" className="btn btn-sm" onClick={() => void handleToggleFav(it)}>
                      {it.favorite ? 'Favoriden çıkar' : 'Favori'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setTagEditId(it.id);
                        setTagDraft(it.tags.join(', '));
                      }}
                    >
                      Etiket
                    </button>
                    {it.url ? (
                      <button type="button" className="btn btn-sm" onClick={() => void handleRedownload(it.id)}>
                        Yeniden indir
                      </button>
                    ) : null}
                    <button type="button" className="btn btn-sm" onClick={() => void handleDelete(it.id, true)}>
                      Çöpe taşı
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {developer ? (
      <>
      <div className="panel">
        <h3>Yinelenen dosyalar ({duplicates.length} grup)</h3>
        {duplicates.length === 0 ? (
          <div className="empty-state">Yinelenen dosya bulunmadı.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Neden</th>
                <th>Önerilen tutulacak</th>
                <th>Grup boyutu</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {duplicates.map((g, idx) => (
                <tr key={idx}>
                  <td>{g.reason === 'same_media_id' ? 'Aynı medya kimliği' : 'Aynı dosya içeriği'}</td>
                  <td>{g.items.find((x) => x.id === g.recommendedKeepId)?.title || g.recommendedKeepId}</td>
                  <td className="mono-metric">{g.items.length} dosya</td>
                  <td>
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleResolveDup(g)}>
                      Fazlalıkları çöpe taşı
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel form-grid">
        <div className="field">
          <h3>Depolama özeti</h3>
          {storage ? (
            <p className="mono-metric">
              Toplam: {formatBytes(storage.totalBytes)} ({storage.itemCount} öğe)
              {storage.freeDiskBytes != null ? ` · Boş alan: ${formatBytes(storage.freeDiskBytes)}` : ''}
            </p>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="act-range">Etkinlik aralığı</label>
          <select
            id="act-range"
            className="select"
            value={activityRange}
            onChange={(e) => setActivityRange(e.target.value as '7d' | '30d' | '1y')}
          >
            <option value="7d">Son 7 gün</option>
            <option value="30d">Son 30 gün</option>
            <option value="1y">Son 1 yıl</option>
          </select>
          {activity ? (
            <p className="mono-metric">
              Tamamlanan: {activity.totalCount} indirme · {formatBytes(activity.totalBytes)}
            </p>
          ) : null}
        </div>
      </div>
      </>
      ) : null}
    </div>
  );
}
