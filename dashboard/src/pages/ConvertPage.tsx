import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api';
import type { ToastKind } from '../components/Toasts';

interface RecipeInfo {
  label: string;
  ext: string;
  description: string;
}

interface LibraryLite {
  id: string;
  title: string | null;
  path: string;
  mediaType: string | null;
}

interface Props {
  onRefreshAll: () => void;
  showNotice: (text: string, kind?: ToastKind) => void;
  showError: (prefix: string, err: unknown) => void;
}

export function ConvertPage({ onRefreshAll, showNotice, showError }: Props) {
  const [recipes, setRecipes] = useState<Record<string, RecipeInfo>>({});
  const [hwaccel, setHwaccel] = useState<{ available: string[]; recommended: string | null }>({
    available: [],
    recommended: null,
  });
  const [libraryItems, setLibraryItems] = useState<LibraryLite[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [recipe, setRecipe] = useState('compat_h264');
  const [targetSizeMb, setTargetSizeMb] = useState('25');
  const [startSec, setStartSec] = useState('0');
  const [endSec, setEndSec] = useState('');
  const [degrees, setDegrees] = useState('90');
  const [busy, setBusy] = useState(false);

  // F28.2 Subtitle tool state
  const [srtText, setSrtText] = useState('');
  const [secondarySrt, setSecondarySrt] = useState('');
  const [offsetMs, setOffsetMs] = useState('500');
  const [subOutput, setSubOutput] = useState('');

  // F28.5 Batch image tool
  const [imgFormat, setImgFormat] = useState<'jpg' | 'png' | 'webp'>('jpg');
  const [imgMaxWidth, setImgMaxWidth] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [recRes, hwRes, libRes] = await Promise.all([
        apiRequest<{ builtin: Record<string, RecipeInfo> }>('/api/convert/recipes'),
        apiRequest<{ available: string[]; recommended: string | null }>('/api/convert/hwaccel'),
        apiRequest<{ items: LibraryLite[] }>('/api/library?limit=200'),
      ]);
      setRecipes(recRes.builtin || {});
      setHwaccel(hwRes);
      setLibraryItems(libRes.items || []);
    } catch (err) {
      showError('Dönüştürücü verileri yüklenemedi', err);
    }
  }, [showError]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleStartConvert = async () => {
    if (selectedIds.length === 0) {
      showNotice('Dönüştürmek için kütüphaneden en az bir dosya seçin.', 'err');
      return;
    }
    setBusy(true);
    try {
      const params: Record<string, unknown> = {};
      if (recipe === 'target_size') params.targetSizeMb = Number(targetSizeMb) || 25;
      if (recipe === 'trim') {
        params.startSec = Number(startSec) || 0;
        if (endSec.trim()) params.endSec = Number(endSec);
      }
      if (recipe === 'rotate') params.degrees = Number(degrees) || 90;
      await apiRequest('/api/convert', {
        method: 'POST',
        body: JSON.stringify({ inputs: selectedIds, recipe, params }),
      });
      showNotice('Dönüştürme işi kuyruğa eklendi.', 'ok');
      onRefreshAll();
    } catch (err) {
      showError('Dönüştürme başlatılamadı', err);
    } finally {
      setBusy(false);
    }
  };

  const handleSubtitleTool = async (action: 'shift' | 'to_vtt' | 'merge_bilingual') => {
    if (!srtText.trim()) {
      showNotice('Önce kaynak SRT metnini yapıştırın.', 'err');
      return;
    }
    try {
      const res = await apiRequest<{ result: string }>('/api/tools/subtitles', {
        method: 'POST',
        body: JSON.stringify({
          action,
          srtText,
          secondarySrtText: secondarySrt || null,
          offsetMs: Number(offsetMs) || 0,
        }),
      });
      setSubOutput(res.result);
      showNotice('Altyazı işlendi.', 'ok');
    } catch (err) {
      showError('Altyazı işlenemedi', err);
    }
  };

  const handleBatchImages = async () => {
    if (selectedIds.length === 0) {
      showNotice('Görsel işleme için en az bir dosya seçin.', 'err');
      return;
    }
    try {
      const res = await apiRequest<{ count: number }>('/api/tools/images', {
        method: 'POST',
        body: JSON.stringify({
          inputs: selectedIds,
          targetFormat: imgFormat,
          stripExif: true,
          maxWidth: imgMaxWidth.trim() ? Number(imgMaxWidth) : null,
        }),
      });
      showNotice(`${res.count} görsel dönüştürüldü (EXIF temizlendi).`, 'ok');
    } catch (err) {
      showError('Toplu görsel işleme başarısız', err);
    }
  };

  return (
    <div>
      <header className="page-header">
        <div>
          <h2 className="page-title">Dönüştürme ve Medya Araçları</h2>
          <p className="page-sub">
            Beyaz listeli FFmpeg tarifleri, donanım hızlandırma algılama, altyazı kaydırma/birleştirme ve toplu görsel işleme.
          </p>
        </div>
      </header>

      <div className="panel form-grid">
        <div className="field full">
          <h3>FFmpeg dönüştürme tarifi</h3>
          <p className="mono-metric">
            Donanım hızlandırma: {hwaccel.available.length > 0 ? hwaccel.available.join(', ') : 'Yazılım (CPU)'}
          </p>
        </div>
        <div className="field">
          <label htmlFor="conv-recipe">Tarif</label>
          <select id="conv-recipe" className="select" value={recipe} onChange={(e) => setRecipe(e.target.value)}>
            {Object.entries(recipes).map(([key, info]) => (
              <option key={key} value={key}>
                {info.label}
              </option>
            ))}
          </select>
        </div>
        {recipe === 'target_size' ? (
          <div className="field">
            <label htmlFor="conv-mb">Hedef boyut (MB)</label>
            <input id="conv-mb" className="input" type="number" min={1} value={targetSizeMb} onChange={(e) => setTargetSizeMb(e.target.value)} />
          </div>
        ) : null}
        {recipe === 'trim' ? (
          <>
            <div className="field">
              <label htmlFor="conv-start">Başlangıç (sn)</label>
              <input id="conv-start" className="input" type="number" min={0} value={startSec} onChange={(e) => setStartSec(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="conv-end">Bitiş (sn)</label>
              <input id="conv-end" className="input" type="number" min={1} value={endSec} onChange={(e) => setEndSec(e.target.value)} />
            </div>
          </>
        ) : null}
        {recipe === 'rotate' ? (
          <div className="field">
            <label htmlFor="conv-deg">Açı</label>
            <select id="conv-deg" className="select" value={degrees} onChange={(e) => setDegrees(e.target.value)}>
              <option value="90">90° Saat yönü</option>
              <option value="180">180°</option>
              <option value="270">270° Saat yönü tersi</option>
            </select>
          </div>
        ) : null}
        <div className="field full">
          <label>Kütüphane dosyaları ({selectedIds.length} seçili)</label>
          {libraryItems.length === 0 ? (
            <div className="empty-state">Kütüphanede dosya yok. Önce Kütüphane sayfasından tarama yapın.</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Seç</th>
                  <th>Başlık</th>
                  <th>Tür</th>
                </tr>
              </thead>
              <tbody>
                {libraryItems.slice(0, 50).map((it) => (
                  <tr key={it.id}>
                    <td>
                      <input type="checkbox" checked={selectedIds.includes(it.id)} onChange={() => toggleSelect(it.id)} />
                    </td>
                    <td>{it.title || it.path}</td>
                    <td className="mono-metric">{it.mediaType || 'other'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="field full">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleStartConvert()}>
            {busy ? 'Kuyruğa ekleniyor…' : 'Dönüştürmeyi başlat'}
          </button>
        </div>
      </div>

      <div className="panel form-grid">
        <div className="field full">
          <h3>Toplu görsel dönüştürme & EXIF temizliği</h3>
        </div>
        <div className="field">
          <label htmlFor="img-fmt">Hedef biçim</label>
          <select id="img-fmt" className="select" value={imgFormat} onChange={(e) => setImgFormat(e.target.value as 'jpg' | 'png' | 'webp')}>
            <option value="jpg">JPG</option>
            <option value="png">PNG</option>
            <option value="webp">WebP</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="img-w">En fazla genişlik (px · isteğe bağlı)</label>
          <input id="img-w" className="input" type="number" min={64} placeholder="Orijinal" value={imgMaxWidth} onChange={(e) => setImgMaxWidth(e.target.value)} />
        </div>
        <div className="field full">
          <button type="button" className="btn" onClick={() => void handleBatchImages()}>
            Seçili görselleri işle
          </button>
        </div>
      </div>

      <div className="panel form-grid">
        <div className="field full">
          <h3>Altyazı araçları (SRT kaydırma / VTT / İki dilli birleştirme)</h3>
        </div>
        <div className="field">
          <label htmlFor="srt-1">Birincil SRT metni</label>
          <textarea id="srt-1" className="input mono" rows={4} value={srtText} onChange={(e) => setSrtText(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="srt-2">İkincil SRT metni (iki dilli birleştirme için)</label>
          <textarea id="srt-2" className="input mono" rows={4} value={secondarySrt} onChange={(e) => setSecondarySrt(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="srt-off">Zaman kaydırma (ms)</label>
          <input id="srt-off" className="input" type="number" value={offsetMs} onChange={(e) => setOffsetMs(e.target.value)} />
        </div>
        <div className="field">
          <button type="button" className="btn btn-sm" onClick={() => void handleSubtitleTool('shift')}>
            Zamanı kaydır
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleSubtitleTool('to_vtt')}>
            VTT&apos;ye çevir
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleSubtitleTool('merge_bilingual')}>
            İki dilli birleştir
          </button>
        </div>
        {subOutput ? (
          <div className="field full">
            <label htmlFor="srt-out">Sonuç</label>
            <textarea id="srt-out" className="input mono" rows={5} readOnly value={subOutput} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
