import { useState } from 'react';
import { ApiError, UserSettings, apiRequest } from '../api';
import { Segmented, Switch } from '../components/ui';

type RuleItem = NonNullable<UserSettings['rules']>[number];

interface Props {
  settings: UserSettings;
  onChangeSettings: (next: UserSettings) => void;
  onSaveSettings: () => Promise<void>;
  saving: boolean;
  fieldErrors: Record<string, string>;
  onNotice: (msg: string, kind?: 'info' | 'ok' | 'err') => void;
  onError: (title: string, err: unknown) => void;
}

export function RulesPage({
  settings,
  onChangeSettings,
  onSaveSettings,
  saving,
  fieldErrors,
  onNotice,
  onError,
}: Props) {
  // F31 #3: Template preview
  const [previewResult, setPreviewResult] = useState<{
    path: string;
    relativePath: string;
    warnings: string[];
  } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  // F31 #4: New rule form
  const [ruleName, setRuleName] = useState('');
  const [condPlatform, setCondPlatform] = useState('');
  const [condMediaType, setCondMediaType] = useState('');
  const [condUploader, setCondUploader] = useState('');
  const [condDurationLt, setCondDurationLt] = useState('');
  const [condDurationGt, setCondDurationGt] = useState('');
  const [condTitleMatches, setCondTitleMatches] = useState('');
  const [actFolder, setActFolder] = useState('');
  const [actTemplate, setActTemplate] = useState('');
  const [actPreset, setActPreset] = useState('');
  const [actTags, setActTags] = useState('');

  // F31 #5: Reorganize + undo
  const [reorgTemplate, setReorgTemplate] = useState(settings.filenameTemplate);
  const [reorgPlatform, setReorgPlatform] = useState('');
  const [reorgPreview, setReorgPreview] = useState<{
    count: number;
    items: Array<{ jobId: string; oldPath: string; newPath: string | null; skipped: boolean; warnings: string[] }>;
  } | null>(null);
  const [lastOpId, setLastOpId] = useState<string | null>(null);
  const [reorgBusy, setReorgBusy] = useState(false);

  const rules = settings.rules || [];

  const handlePreview = async () => {
    setPreviewBusy(true);
    try {
      const res = await apiRequest<{ path: string; relativePath: string; warnings: string[] }>('/api/naming/preview', {
        method: 'POST',
        body: JSON.stringify({
          template: settings.filenameTemplate,
          stripEmoji: settings.stripEmoji ?? false,
        }),
      });
      setPreviewResult(res);
    } catch (err) {
      onError('Şablon önizlenemedi', err);
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleAddRule = () => {
    if (!ruleName.trim()) {
      onNotice('Kural adı gerekli.', 'err');
      return;
    }
    const nextRule: RuleItem = {
      id: `rule_${Date.now()}`,
      name: ruleName.trim(),
      enabled: true,
      condition: {
        platform: condPlatform.trim() || null,
        mediaType: condMediaType.trim() || null,
        uploader: condUploader.trim() || null,
        durationLt: condDurationLt.trim() ? Number(condDurationLt) : null,
        durationGt: condDurationGt.trim() ? Number(condDurationGt) : null,
        titleMatches: condTitleMatches.trim() || null,
      },
      action: {
        folder: actFolder.trim() || null,
        template: actTemplate.trim() || null,
        preset: actPreset.trim() || null,
        tags: actTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      },
    };
    onChangeSettings({ ...settings, rules: [...rules, nextRule] });
    setRuleName('');
    setCondPlatform('');
    setCondMediaType('');
    setCondUploader('');
    setCondDurationLt('');
    setCondDurationGt('');
    setCondTitleMatches('');
    setActFolder('');
    setActTemplate('');
    setActPreset('');
    setActTags('');
    onNotice('Kural listeye eklendi; kalıcı olması için kaydet.', 'info');
  };

  const toggleRule = (idx: number, enabled: boolean) => {
    const next = rules.map((r, i) => (i === idx ? { ...r, enabled } : r));
    onChangeSettings({ ...settings, rules: next });
  };

  const removeRule = (idx: number) => {
    onChangeSettings({ ...settings, rules: rules.filter((_, i) => i !== idx) });
  };

  const runReorganize = async (dryRun: boolean) => {
    setReorgBusy(true);
    try {
      const res = await apiRequest<{
        dryRun: boolean;
        opId: string | null;
        count: number;
        items: Array<{ jobId: string; oldPath: string; newPath: string | null; skipped: boolean; warnings: string[] }>;
      }>('/api/library/reorganize', {
        method: 'POST',
        body: JSON.stringify({
          template: reorgTemplate,
          platform: reorgPlatform.trim() || null,
          dryRun,
        }),
      });
      setReorgPreview({ count: res.count, items: res.items });
      if (!dryRun) {
        setLastOpId(res.opId);
        onNotice(`${res.count} dosya yeniden düzenlendi.`, 'ok');
      }
    } catch (err) {
      onError('Yeniden düzenleme başarısız', err);
    } finally {
      setReorgBusy(false);
    }
  };

  const handleUndoReorganize = async () => {
    if (!lastOpId) return;
    setReorgBusy(true);
    try {
      const res = await apiRequest<{ restored: number }>(`/api/library/reorganize/${encodeURIComponent(lastOpId)}/undo`, {
        method: 'POST',
      });
      setLastOpId(null);
      setReorgPreview(null);
      onNotice(`${res.restored} dosya eski yoluna geri alındı.`, 'ok');
    } catch (err) {
      if (err instanceof ApiError) onError('Geri alma başarısız', err);
      else onError('Geri alma başarısız', err);
    } finally {
      setReorgBusy(false);
    }
  };

  return (
    <section>
      <header className="page-header">
        <div>
          <h2 className="page-title">Dosya Adı ve Kurallar</h2>
          <p className="page-sub">Şablon önizleme, çakışma politikası, otomatik yönlendirme kuralları ve toplu yeniden düzenleme.</p>
        </div>
        <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void onSaveSettings()}>
          {saving ? 'Kaydediliyor…' : 'Değişiklikleri kaydet'}
        </button>
      </header>

      <h3 className="section-heading">Dosya adlandırma ve çakışma</h3>
      <div className="panel form-grid">
        <div className="field full">
          <label htmlFor="rules-template">Dosya adı şablonu</label>
          <input
            id="rules-template"
            className="input mono"
            value={settings.filenameTemplate}
            onChange={(e) => onChangeSettings({ ...settings, filenameTemplate: e.target.value })}
          />
          {fieldErrors.filenameTemplate ? <span className="field-error">{fieldErrors.filenameTemplate}</span> : null}
        </div>
        <div className="field">
          <label>Aynı dosya adı varsa (çakışma politikası)</label>
          <Segmented
            name="on-conflict"
            size="sm"
            value={settings.onConflict ?? 'rename'}
            onChange={(v) => onChangeSettings({ ...settings, onConflict: v })}
            options={[
              { value: 'rename', label: 'Yeniden adlandır' },
              { value: 'skip', label: 'Atla' },
              { value: 'overwrite', label: 'Üzerine yaz' },
            ]}
          />
          {fieldErrors.onConflict ? <span className="field-error">{fieldErrors.onConflict}</span> : null}
        </div>
        <div className="field">
          <label>Dosya adlarından emojileri temizle</label>
          <Switch
            checked={settings.stripEmoji ?? false}
            onChange={(v) => onChangeSettings({ ...settings, stripEmoji: v })}
            label="Dosya adlarından emojileri temizle"
          />
        </div>
        <div className="field full">
          <button type="button" className="btn btn-sm" disabled={previewBusy} onClick={() => void handlePreview()}>
            {previewBusy ? 'Önizleniyor…' : 'Şablonu önizle'}
          </button>
          {previewResult ? (
            <div>
              <div className="mono-metric">{previewResult.relativePath}</div>
              {previewResult.warnings.length > 0 ? (
                <div className="field-error">{previewResult.warnings.join(' · ')}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <h3 className="section-heading">Otomatik yönlendirme kuralları</h3>
      <div className="panel form-grid">
        <div className="field">
          <label htmlFor="rule-name">Kural adı</label>
          <input id="rule-name" className="input" value={ruleName} onChange={(e) => setRuleName(e.target.value)} placeholder="ör. YouTube Shorts" />
        </div>
        <div className="field">
          <label htmlFor="rule-plat">Platform koşulu</label>
          <input id="rule-plat" className="input" value={condPlatform} onChange={(e) => setCondPlatform(e.target.value)} placeholder="youtube, tiktok, x…" />
        </div>
        <div className="field">
          <label htmlFor="rule-mtype">Medya türü koşulu</label>
          <select id="rule-mtype" className="select" value={condMediaType} onChange={(e) => setCondMediaType(e.target.value)}>
            <option value="">Tümü</option>
            <option value="video">Video</option>
            <option value="audio">Ses</option>
            <option value="image">Görsel</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="rule-uploader">Kanal / yükleyen içerir</label>
          <input id="rule-uploader" className="input" value={condUploader} onChange={(e) => setCondUploader(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="rule-durlt">Süre küçük (sn)</label>
          <input id="rule-durlt" className="input" type="number" min={0} value={condDurationLt} onChange={(e) => setCondDurationLt(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="rule-durgt">Süre büyük (sn)</label>
          <input id="rule-durgt" className="input" type="number" min={0} value={condDurationGt} onChange={(e) => setCondDurationGt(e.target.value)} />
        </div>
        <div className="field full">
          <label htmlFor="rule-regex">Başlık düzenli ifadesi (regex)</label>
          <input id="rule-regex" className="input mono" value={condTitleMatches} onChange={(e) => setCondTitleMatches(e.target.value)} placeholder="ör. podcast|bölüm" />
        </div>
        <div className="field">
          <label htmlFor="rule-folder">Hedef alt klasör</label>
          <input id="rule-folder" className="input" value={actFolder} onChange={(e) => setActFolder(e.target.value)} placeholder="ör. Shorts" />
        </div>
        <div className="field">
          <label htmlFor="rule-tmpl">Özel şablon (isteğe bağlı)</label>
          <input id="rule-tmpl" className="input mono" value={actTemplate} onChange={(e) => setActTemplate(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="rule-preset">Hazır ayar anahtarı</label>
          <input id="rule-preset" className="input" value={actPreset} onChange={(e) => setActPreset(e.target.value)} placeholder="ör. soundcloud" />
        </div>
        <div className="field">
          <label htmlFor="rule-tags">Etiketler (virgülle)</label>
          <input id="rule-tags" className="input" value={actTags} onChange={(e) => setActTags(e.target.value)} placeholder="shorts, arşiv" />
        </div>
        <div className="field full">
          <button type="button" className="btn btn-sm" onClick={handleAddRule}>
            Kural ekle
          </button>
        </div>
      </div>

      <div className="panel">
        {rules.length === 0 ? (
          <div className="empty-state">Henüz kural tanımlanmadı.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Etkin</th>
                <th>Ad</th>
                <th>Koşullar</th>
                <th>Eylem</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r, idx) => (
                <tr key={r.id || idx}>
                  <td>
                    <Switch checked={r.enabled} onChange={(v) => toggleRule(idx, v)} label={`${r.name} etkin`} />
                  </td>
                  <td>{r.name}</td>
                  <td className="mono-metric">
                    {[
                      r.condition.platform ? `platform=${r.condition.platform}` : null,
                      r.condition.mediaType ? `tür=${r.condition.mediaType}` : null,
                      r.condition.durationLt != null ? `<${r.condition.durationLt}sn` : null,
                      r.condition.durationGt != null ? `>${r.condition.durationGt}sn` : null,
                      r.condition.titleMatches ? `/${r.condition.titleMatches}/` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'tümü'}
                  </td>
                  <td className="mono-metric">
                    {[
                      r.action.folder ? `klasör=${r.action.folder}` : null,
                      r.action.preset ? `preset=${r.action.preset}` : null,
                      r.action.tags?.length ? `etiket=${r.action.tags.join(',')}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </td>
                  <td>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => removeRule(idx)}>
                      Sil
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h3 className="section-heading">Kütüphaneyi toplu yeniden düzenle</h3>
      <div className="panel form-grid">
        <div className="field full">
          <label htmlFor="reorg-tmpl">Yeni şablon</label>
          <input id="reorg-tmpl" className="input mono" value={reorgTemplate} onChange={(e) => setReorgTemplate(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="reorg-plat">Platform filtresi (boş = tümü)</label>
          <input id="reorg-plat" className="input" value={reorgPlatform} onChange={(e) => setReorgPlatform(e.target.value)} placeholder="youtube" />
        </div>
        <div className="field">
          <label>İşlemler</label>
          <div>
            <button type="button" className="btn btn-sm" disabled={reorgBusy} onClick={() => void runReorganize(true)}>
              Önizle (dry run)
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={reorgBusy} onClick={() => void runReorganize(false)}>
              Uygula
            </button>
            {lastOpId ? (
              <button type="button" className="btn btn-sm btn-danger" disabled={reorgBusy} onClick={() => void handleUndoReorganize()}>
                Son düzenlemeyi geri al
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {reorgPreview ? (
        <div className="panel">
          <div>{reorgPreview.count} dosya etkilenecek</div>
          {reorgPreview.items.length > 0 ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Eski yol</th>
                  <th>Yeni yol</th>
                  <th>Durum</th>
                </tr>
              </thead>
              <tbody>
                {reorgPreview.items.slice(0, 50).map((it) => (
                  <tr key={it.jobId}>
                    <td className="mono-metric">{it.oldPath}</td>
                    <td className="mono-metric">{it.newPath || '—'}</td>
                    <td>{it.skipped ? 'Atlandı' : 'Taşınacak'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
