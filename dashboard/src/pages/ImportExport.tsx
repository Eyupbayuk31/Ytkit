import { useCallback, useEffect, useState } from 'react';
import { UserSettings, apiRequest, formatDuration, getStoredToken } from '../api';
import { Switch } from '../components/ui';

interface Props {
  settings: UserSettings;
  onChangeSettings: (next: UserSettings) => void;
  onSaveSettings: () => Promise<void>;
  onRefreshJobs: () => Promise<void>;
  onInspectUrl: (url: string) => void;
  onNotice: (msg: string, kind?: 'info' | 'ok' | 'err') => void;
  onError: (title: string, err: unknown) => void;
}

interface PagedItem {
  index: number;
  id: string | null;
  title: string;
  url: string;
  duration: number | null;
}

interface ClipboardItem {
  url: string;
  platform: string;
  detectedAt: string;
  action: string;
}

export function ImportExportPage({
  settings,
  onChangeSettings,
  onSaveSettings,
  onRefreshJobs,
  onInspectUrl,
  onNotice,
  onError,
}: Props) {
  // F31 #6: File import
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<{
    total: number;
    valid: number;
    duplicates: number;
    invalid: number;
  } | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  // F31 #8 & #9: Paged playlist/channel explorer + filters
  const [listUrl, setListUrl] = useState('');
  const [minDuration, setMinDuration] = useState('');
  const [maxDuration, setMaxDuration] = useState('');
  const [dateAfter, setDateAfter] = useState('');
  const [dateBefore, setDateBefore] = useState('');
  const [titleIncludes, setTitleIncludes] = useState('');
  const [titleExcludes, setTitleExcludes] = useState('');
  const [excludeShorts, setExcludeShorts] = useState(false);
  const [excludeLive, setExcludeLive] = useState(false);
  const [onlyNotInArchive, setOnlyNotInArchive] = useState(true);
  const [offset, setOffset] = useState(0);
  const [listTitle, setListTitle] = useState('');
  const [items, setItems] = useState<PagedItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [selectedUrls, setSelectedUrls] = useState<string[]>([]);
  const [listBusy, setListBusy] = useState(false);

  // F31 #15: Recent clipboard detections
  const [clipboardRecent, setClipboardRecent] = useState<ClipboardItem[]>([]);

  const loadClipboard = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: ClipboardItem[] }>('/api/clipboard/recent');
      setClipboardRecent(res.items || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadClipboard();
  }, [loadClipboard]);

  const handleImport = async (dryRun: boolean) => {
    if (!importFile) {
      onNotice('Önce bir .txt, .csv veya .html dosyası seç.', 'err');
      return;
    }
    setImportBusy(true);
    try {
      const form = new FormData();
      form.append('file', importFile);
      const token = getStoredToken();
      const resp = await fetch(`/api/import?dryRun=${dryRun ? 'true' : 'false'}`, {
        method: 'POST',
        headers: token ? { 'X-SaveKit-Token': token } : undefined,
        body: form,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (dryRun) {
        setImportPreview({
          total: data.total,
          valid: data.valid,
          duplicates: data.duplicates,
          invalid: data.invalid,
        });
      } else {
        setImportPreview(null);
        onNotice(`${data.summary?.created ?? 0} bağlantı içe aktarıldı.`, 'ok');
        await onRefreshJobs();
      }
    } catch (err) {
      onError('İçe aktarma başarısız', err);
    } finally {
      setImportBusy(false);
    }
  };

  const handleExportQueue = async (format: 'txt' | 'csv' | 'json') => {
    try {
      const token = getStoredToken();
      const resp = await fetch(`/api/export/queue?format=${format}&status=all`, {
        headers: token ? { 'X-SaveKit-Token': token } : undefined,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `savekit-kuyruk.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      onNotice(`Kuyruk ${format.toUpperCase()} olarak indirildi.`, 'ok');
    } catch (err) {
      onError('Dışa aktarma başarısız', err);
    }
  };

  const fetchItemsPage = async (nextOffset: number) => {
    if (!listUrl.trim()) return;
    setListBusy(true);
    try {
      const res = await apiRequest<{
        title: string;
        hasMore: boolean;
        items: PagedItem[];
      }>('/api/info/items', {
        method: 'POST',
        body: JSON.stringify({
          url: listUrl.trim(),
          offset: nextOffset,
          limit: 30,
          filters: {
            minDuration: minDuration.trim() ? Number(minDuration) : null,
            maxDuration: maxDuration.trim() ? Number(maxDuration) : null,
            dateAfter: dateAfter.trim() || null,
            dateBefore: dateBefore.trim() || null,
            titleIncludes: titleIncludes.trim() || null,
            titleExcludes: titleExcludes.trim() || null,
            excludeShorts,
            excludeLive,
            onlyNotInArchive,
          },
        }),
      });
      setOffset(nextOffset);
      setListTitle(res.title || listUrl);
      setHasMore(res.hasMore);
      setItems(res.items || []);
      setSelectedUrls((res.items || []).map((i) => i.url));
    } catch (err) {
      onError('Liste öğeleri alınamadı', err);
    } finally {
      setListBusy(false);
    }
  };

  const enqueueSelectedItems = async () => {
    const picked = items.filter((i) => selectedUrls.includes(i.url));
    if (picked.length === 0) return;
    try {
      await apiRequest('/api/download', {
        method: 'POST',
        body: JSON.stringify({
          url: listUrl.trim(),
          title: listTitle || listUrl.trim(),
          source: 'panel',
          childItems: picked.map((p) => ({ url: p.url, title: p.title })),
          options: { mode: 'best' },
        }),
      });
      onNotice(`${picked.length} öğe kuyruğa eklendi.`, 'ok');
      await onRefreshJobs();
    } catch (err) {
      onError('Liste indirilemedi', err);
    }
  };

  return (
    <section>
      <header className="page-header">
        <div>
          <h2 className="page-title">İçe / Dışa Aktarma, Liste Seçici ve Pano</h2>
          <p className="page-sub">Dosyadan toplu bağlantı yükle, kuyruğu dışa aktar, büyük kanalları filtreleyerek indir ve son pano algılamalarını gör.</p>
        </div>
      </header>

      <h3 className="section-heading">Dosyadan içe aktar (.txt / .csv / yer imi .html)</h3>
      <div className="panel form-grid">
        <div className="field full">
          <label htmlFor="import-file">Dosya seç</label>
          <input
            id="import-file"
            type="file"
            accept=".txt,.csv,.html,.htm"
            onChange={(e) => {
              setImportFile(e.target.files?.[0] || null);
              setImportPreview(null);
            }}
          />
        </div>
        <div className="field full">
          <div>
            <button type="button" className="btn btn-sm" disabled={importBusy} onClick={() => void handleImport(true)}>
              Önizle (dry run)
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={importBusy} onClick={() => void handleImport(false)}>
              Kuyruğa aktar
            </button>
          </div>
          {importPreview ? (
            <div className="mono-metric">
              Toplam: {importPreview.total} · Geçerli: {importPreview.valid} · Yinelenen: {importPreview.duplicates} · Geçersiz: {importPreview.invalid}
            </div>
          ) : null}
        </div>
      </div>

      <h3 className="section-heading">Kuyruğu dışa aktar</h3>
      <div className="panel">
        <button type="button" className="btn btn-sm" onClick={() => void handleExportQueue('txt')}>TXT indir</button>
        <button type="button" className="btn btn-sm" onClick={() => void handleExportQueue('csv')}>CSV indir</button>
        <button type="button" className="btn btn-sm" onClick={() => void handleExportQueue('json')}>JSON indir</button>
      </div>

      <h3 className="section-heading">Sayfalı liste / kanal seçici ve filtreler</h3>
      <div className="panel form-grid">
        <div className="field full">
          <div className="switch-row">
            <span>Liste öğelerini ayrı alt iş olarak indir</span>
            <Switch
              checked={settings.playlistAsChildJobs ?? true}
              onChange={(v) => {
                onChangeSettings({ ...settings, playlistAsChildJobs: v });
                void onSaveSettings();
              }}
              label="Liste öğelerini alt iş olarak indir"
            />
          </div>
        </div>
        <div className="field full">
          <label htmlFor="list-url">Kanal / oynatma listesi bağlantısı</label>
          <input id="list-url" className="input mono" value={listUrl} onChange={(e) => setListUrl(e.target.value)} placeholder="https://www.youtube.com/playlist?list=..." />
        </div>
        <div className="field">
          <label htmlFor="flt-min">En az süre (sn)</label>
          <input id="flt-min" className="input" type="number" min={0} value={minDuration} onChange={(e) => setMinDuration(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="flt-max">En fazla süre (sn)</label>
          <input id="flt-max" className="input" type="number" min={0} value={maxDuration} onChange={(e) => setMaxDuration(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="flt-after">Tarihten sonra (YYYYMMDD)</label>
          <input id="flt-after" className="input mono" value={dateAfter} onChange={(e) => setDateAfter(e.target.value)} placeholder="20260101" />
        </div>
        <div className="field">
          <label htmlFor="flt-before">Tarihten önce (YYYYMMDD)</label>
          <input id="flt-before" className="input mono" value={dateBefore} onChange={(e) => setDateBefore(e.target.value)} placeholder="20261231" />
        </div>
        <div className="field">
          <label htmlFor="flt-inc">Başlık içerir</label>
          <input id="flt-inc" className="input" value={titleIncludes} onChange={(e) => setTitleIncludes(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="flt-exc">Başlık hariç tut</label>
          <input id="flt-exc" className="input" value={titleExcludes} onChange={(e) => setTitleExcludes(e.target.value)} />
        </div>
        <div className="field full">
          <div className="switch-row">
            <span>Shorts hariç</span>
            <Switch checked={excludeShorts} onChange={setExcludeShorts} label="Shorts hariç" />
          </div>
          <div className="switch-row">
            <span>Canlı yayınlar hariç</span>
            <Switch checked={excludeLive} onChange={setExcludeLive} label="Canlı yayınlar hariç" />
          </div>
          <div className="switch-row">
            <span>Yalnızca arşivde olmayanlar</span>
            <Switch checked={onlyNotInArchive} onChange={setOnlyNotInArchive} label="Yalnızca arşivde olmayanlar" />
          </div>
        </div>
        <div className="field full">
          <button type="button" className="btn btn-sm btn-primary" disabled={listBusy} onClick={() => void fetchItemsPage(0)}>
            {listBusy ? 'Yükleniyor…' : 'Öğeleri getir'}
          </button>
          {offset > 0 ? (
            <button type="button" className="btn btn-sm" disabled={listBusy} onClick={() => void fetchItemsPage(Math.max(0, offset - 30))}>
              Önceki sayfa
            </button>
          ) : null}
          {hasMore ? (
            <button type="button" className="btn btn-sm" disabled={listBusy} onClick={() => void fetchItemsPage(offset + 30)}>
              Sonraki sayfa
            </button>
          ) : null}
          {selectedUrls.length > 0 ? (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void enqueueSelectedItems()}>
              Seçilenleri indir ({selectedUrls.length})
            </button>
          ) : null}
        </div>
      </div>

      {items.length > 0 ? (
        <div className="panel">
          <table className="table">
            <thead>
              <tr>
                <th>Seç</th>
                <th>#</th>
                <th>Başlık</th>
                <th>Süre</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={`${it.index}-${it.url}`}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selectedUrls.includes(it.url)}
                      onChange={() =>
                        setSelectedUrls((cur) =>
                          cur.includes(it.url) ? cur.filter((u) => u !== it.url) : [...cur, it.url],
                        )
                      }
                      aria-label={it.title}
                    />
                  </td>
                  <td className="mono-metric">{it.index}</td>
                  <td>{it.title}</td>
                  <td className="mono-metric">{formatDuration(it.duration)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <h3 className="section-heading">Son pano algılamaları</h3>
      <div className="panel">
        <button type="button" className="btn btn-sm" onClick={() => void loadClipboard()}>
          Yenile
        </button>
        {clipboardRecent.length === 0 ? (
          <div className="empty-state">Henüz panodan algılanan bağlantı yok.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Platform</th>
                <th>Bağlantı</th>
                <th>Eylem</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {clipboardRecent.map((c, idx) => (
                <tr key={`${c.url}-${idx}`}>
                  <td><span className="pill">{c.platform}</span></td>
                  <td className="mono-metric">{c.url}</td>
                  <td>{c.action}</td>
                  <td>
                    <button type="button" className="btn btn-sm" onClick={() => onInspectUrl(c.url)}>
                      İncele
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
