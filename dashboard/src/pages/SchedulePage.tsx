import { useState } from 'react';
import { JobRecord, UserSettings, apiRequest } from '../api';
import { Segmented, Switch } from '../components/ui';

interface Props {
  settings: UserSettings;
  jobs: JobRecord[];
  onChangeSettings: (next: UserSettings) => void;
  onSaveSettings: () => Promise<void>;
  onRefreshJobs: () => Promise<void>;
  saving: boolean;
  fieldErrors: Record<string, string>;
  onNotice: (msg: string, kind?: 'info' | 'ok' | 'err') => void;
  onError: (title: string, err: unknown) => void;
}

const RETRY_CAT_LABELS: Array<{ key: string; label: string }> = [
  { key: 'network', label: 'Ağ kopması / zaman aşımı' },
  { key: 'rate_limited', label: 'Hız sınırı (429 / bot kontrolü)' },
  { key: 'server', label: 'Sunucu hatası (5xx)' },
  { key: 'extractor_outdated', label: 'Motor çıkarıcı eski' },
  { key: 'auth', label: 'Oturum gerekli' },
  { key: 'not_found', label: 'Bulunamadı (404)' },
  { key: 'geo', label: 'Bölge kısıtı' },
  { key: 'disk_full', label: 'Disk dolu' },
];

export function SchedulePage({
  settings,
  jobs,
  onChangeSettings,
  onSaveSettings,
  onRefreshJobs,
  saving,
  fieldErrors,
  onNotice,
  onError,
}: Props) {
  const retry = settings.retry ?? {
    maxAttempts: 3,
    backoffBaseSec: 5,
    backoffMaxSec: 300,
    rateLimitThreshold: 3,
    rateLimitCooldownSec: 180,
    categories: {},
  };
  const quiet = settings.quietHours ?? { enabled: false, start: '01:00', end: '07:00', mode: 'pause' as const, limitBps: null };
  const active = settings.activeHours ?? { enabled: false, start: '00:00', end: '23:59' };
  const bwRules = settings.bandwidthSchedule ?? [];
  const perDomain = settings.perDomainConcurrency ?? { default: 2 };

  // Add bandwidth rule
  const [bwName, setBwName] = useState('');
  const [bwStart, setBwStart] = useState('09:00');
  const [bwEnd, setBwEnd] = useState('18:00');
  const [bwLimitKb, setBwLimitKb] = useState(2048);

  // Add per-domain concurrency
  const [domKey, setDomKey] = useState('');
  const [domLimit, setDomLimit] = useState(1);

  // Per-job schedule & rate limit controls (F31 #13, #14, #16)
  const [scheduleInputs, setScheduleInputs] = useState<Record<string, string>>({});
  const [rateInputs, setRateInputs] = useState<Record<string, string>>({});

  const queuedJobs = jobs.filter((j) => ['queued', 'scheduled', 'paused', 'waiting_retry', 'downloading'].includes(j.status));
  const reorderableJobs = jobs.filter((j) => j.status === 'queued');

  const handleScheduleJob = async (jobId: string) => {
    const val = scheduleInputs[jobId];
    if (!val) {
      onNotice('Tarih ve saat seç.', 'err');
      return;
    }
    try {
      await apiRequest(`/api/jobs/${jobId}/schedule`, {
        method: 'POST',
        body: JSON.stringify({ at: new Date(val).toISOString() }),
      });
      onNotice('İş zamanlandı.', 'ok');
      await onRefreshJobs();
    } catch (err) {
      onError('Zamanlama başarısız', err);
    }
  };

  const handleJobRateLimit = async (jobId: string) => {
    const raw = (rateInputs[jobId] ?? '').trim();
    const bps = raw ? Math.max(0, Number(raw) * 1024) : null;
    try {
      await apiRequest(`/api/jobs/${jobId}/rate-limit`, {
        method: 'POST',
        body: JSON.stringify({ bps: bps && bps > 0 ? bps : null }),
      });
      onNotice(bps ? `İş hız sınırı ${raw} KB/sn yapıldı.` : 'İş hız sınırı kaldırıldı.', 'ok');
      await onRefreshJobs();
    } catch (err) {
      onError('Hız sınırı güncellenemedi', err);
    }
  };

  const moveQueuedByStep = async (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= reorderableJobs.length) return;
    const ids = reorderableJobs.map((j) => j.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(target, 0, moved);
    try {
      await apiRequest('/api/jobs/reorder', { method: 'POST', body: JSON.stringify({ ids }) });
      await onRefreshJobs();
    } catch (err) {
      onError('Sıralama başarısız', err);
    }
  };

  return (
    <section>
      <header className="page-header">
        <div>
          <h2 className="page-title">Zamanlama, Yeniden Deneme ve Sınırlar</h2>
          <p className="page-sub">Sessiz saatler, hız takvimi, yeniden deneme politikası, alan adı eşzamanlılığı ve iş bazlı planlama.</p>
        </div>
        <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void onSaveSettings()}>
          {saving ? 'Kaydediliyor…' : 'Değişiklikleri kaydet'}
        </button>
      </header>

      <h3 className="section-heading">Akıllı yeniden deneme</h3>
      <div className="panel form-grid">
        <div className="field">
          <label htmlFor="retry-max">En fazla deneme (0–10)</label>
          <input
            id="retry-max"
            className="input"
            type="number"
            min={0}
            max={10}
            value={retry.maxAttempts}
            onChange={(e) => onChangeSettings({ ...settings, retry: { ...retry, maxAttempts: Number(e.target.value) } })}
          />
          {fieldErrors['retry.maxAttempts'] ? <span className="field-error">{fieldErrors['retry.maxAttempts']}</span> : null}
        </div>
        <div className="field">
          <label htmlFor="retry-base">Başlangıç bekleme (sn)</label>
          <input
            id="retry-base"
            className="input"
            type="number"
            min={1}
            value={retry.backoffBaseSec}
            onChange={(e) => onChangeSettings({ ...settings, retry: { ...retry, backoffBaseSec: Number(e.target.value) } })}
          />
        </div>
        <div className="field">
          <label htmlFor="retry-cap">Üst bekleme sınırı (sn)</label>
          <input
            id="retry-cap"
            className="input"
            type="number"
            min={1}
            value={retry.backoffMaxSec}
            onChange={(e) => onChangeSettings({ ...settings, retry: { ...retry, backoffMaxSec: Number(e.target.value) } })}
          />
        </div>
        <div className="field">
          <label htmlFor="retry-cd">429 devre kesici beklemesi (sn)</label>
          <input
            id="retry-cd"
            className="input"
            type="number"
            min={10}
            value={retry.rateLimitCooldownSec}
            onChange={(e) => onChangeSettings({ ...settings, retry: { ...retry, rateLimitCooldownSec: Number(e.target.value) } })}
          />
        </div>
        <div className="field full">
          {RETRY_CAT_LABELS.map((cat) => (
            <div className="switch-row" key={cat.key}>
              <span>{cat.label}</span>
              <Switch
                checked={Boolean(retry.categories[cat.key])}
                onChange={(v) =>
                  onChangeSettings({
                    ...settings,
                    retry: { ...retry, categories: { ...retry.categories, [cat.key]: v } },
                  })
                }
                label={cat.label}
              />
            </div>
          ))}
        </div>
      </div>

      <h3 className="section-heading">Sessiz saatler ve etkin saatler</h3>
      <div className="panel form-grid">
        <div className="field full">
          <div className="switch-row">
            <span>Sessiz saatler etkin</span>
            <Switch
              checked={quiet.enabled}
              onChange={(v) => onChangeSettings({ ...settings, quietHours: { ...quiet, enabled: v } })}
              label="Sessiz saatler etkin"
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="quiet-start">Sessiz saat başlangıç (HH:MM)</label>
          <input id="quiet-start" className="input mono" value={quiet.start} onChange={(e) => onChangeSettings({ ...settings, quietHours: { ...quiet, start: e.target.value } })} />
        </div>
        <div className="field">
          <label htmlFor="quiet-end">Sessiz saat bitiş (HH:MM)</label>
          <input id="quiet-end" className="input mono" value={quiet.end} onChange={(e) => onChangeSettings({ ...settings, quietHours: { ...quiet, end: e.target.value } })} />
        </div>
        <div className="field">
          <label>Sessiz saat modu</label>
          <Segmented
            name="quiet-mode"
            size="sm"
            value={quiet.mode}
            onChange={(v) => onChangeSettings({ ...settings, quietHours: { ...quiet, mode: v } })}
            options={[
              { value: 'pause', label: 'Duraklat' },
              { value: 'limit', label: 'Hız sınırla' },
            ]}
          />
        </div>
        <div className="field">
          <label htmlFor="quiet-limit">Sessiz saat hız sınırı (KB/sn)</label>
          <input
            id="quiet-limit"
            className="input"
            type="number"
            min={0}
            value={quiet.limitBps ? Math.round(quiet.limitBps / 1024) : ''}
            onChange={(e) => {
              const kb = Number(e.target.value);
              onChangeSettings({ ...settings, quietHours: { ...quiet, limitBps: kb > 0 ? kb * 1024 : null } });
            }}
          />
        </div>
        <div className="field full">
          <div className="switch-row">
            <span>Yalnızca etkin saatlerde indir</span>
            <Switch
              checked={active.enabled}
              onChange={(v) => onChangeSettings({ ...settings, activeHours: { ...active, enabled: v } })}
              label="Etkin saatler"
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="act-start">Etkin başlangıç (HH:MM)</label>
          <input id="act-start" className="input mono" value={active.start} onChange={(e) => onChangeSettings({ ...settings, activeHours: { ...active, start: e.target.value } })} />
        </div>
        <div className="field">
          <label htmlFor="act-end">Etkin bitiş (HH:MM)</label>
          <input id="act-end" className="input mono" value={active.end} onChange={(e) => onChangeSettings({ ...settings, activeHours: { ...active, end: e.target.value } })} />
        </div>
      </div>

      <h3 className="section-heading">Hız takvimi</h3>
      <div className="panel form-grid">
        <div className="field">
          <label htmlFor="bw-name">Ad</label>
          <input id="bw-name" className="input" value={bwName} onChange={(e) => setBwName(e.target.value)} placeholder="ör. Mesai saatleri" />
        </div>
        <div className="field">
          <label htmlFor="bw-start">Başlangıç</label>
          <input id="bw-start" className="input mono" value={bwStart} onChange={(e) => setBwStart(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="bw-end">Bitiş</label>
          <input id="bw-end" className="input mono" value={bwEnd} onChange={(e) => setBwEnd(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="bw-kb">Sınır (KB/sn)</label>
          <input id="bw-kb" className="input" type="number" min={1} value={bwLimitKb} onChange={(e) => setBwLimitKb(Number(e.target.value))} />
        </div>
        <div className="field full">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              onChangeSettings({
                ...settings,
                bandwidthSchedule: [
                  ...bwRules,
                  { id: `bw_${Date.now()}`, name: bwName || `${bwStart}-${bwEnd}`, enabled: true, days: [], start: bwStart, end: bwEnd, limitBps: Math.max(1024, bwLimitKb * 1024) },
                ],
              });
              setBwName('');
            }}
          >
            Hız kuralı ekle
          </button>
        </div>
        {bwRules.length > 0 ? (
          <div className="field full">
            <table className="table">
              <thead>
                <tr>
                  <th>Ad</th>
                  <th>Aralık</th>
                  <th>Sınır</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {bwRules.map((r, i) => (
                  <tr key={r.id || i}>
                    <td>{r.name || 'Kural'}</td>
                    <td className="mono-metric">{r.start} – {r.end}</td>
                    <td className="mono-metric">{Math.round(r.limitBps / 1024)} KB/sn</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => onChangeSettings({ ...settings, bandwidthSchedule: bwRules.filter((_, idx) => idx !== i) })}
                      >
                        Sil
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      <h3 className="section-heading">Alan adı başına eşzamanlılık</h3>
      <div className="panel form-grid">
        <div className="field">
          <label htmlFor="dom-key">Alan adı (veya default)</label>
          <input id="dom-key" className="input mono" value={domKey} onChange={(e) => setDomKey(e.target.value)} placeholder="instagram.com" />
        </div>
        <div className="field">
          <label htmlFor="dom-lim">Eşzamanlı sınır</label>
          <input id="dom-lim" className="input" type="number" min={1} max={8} value={domLimit} onChange={(e) => setDomLimit(Number(e.target.value))} />
        </div>
        <div className="field full">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              const k = domKey.trim().toLowerCase();
              if (!k) return;
              onChangeSettings({ ...settings, perDomainConcurrency: { ...perDomain, [k]: Math.max(1, domLimit) } });
              setDomKey('');
            }}
          >
            Alan adı sınırı ekle
          </button>
        </div>
        <div className="field full">
          <table className="table">
            <thead>
              <tr>
                <th>Alan adı</th>
                <th>Sınır</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(perDomain).map(([domain, count]) => (
                <tr key={domain}>
                  <td className="mono-metric">{domain}</td>
                  <td className="mono-metric">{count}</td>
                  <td>
                    {domain !== 'default' ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => {
                          const next = { ...perDomain };
                          delete next[domain];
                          onChangeSettings({ ...settings, perDomainConcurrency: next });
                        }}
                      >
                        Sil
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <h3 className="section-heading">Kuyruktaki işler: sıralama, ileri zamanlama ve iş hız sınırı</h3>
      <div className="panel">
        {queuedJobs.length === 0 ? (
          <div className="empty-state">Kuyrukta planlanabilecek veya hız sınırlanabilecek aktif iş yok.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>İş</th>
                <th>Durum</th>
                <th>Sıra</th>
                <th>Zamanla</th>
                <th>İş hız sınırı (KB/sn)</th>
              </tr>
            </thead>
            <tbody>
              {queuedJobs.map((j) => {
                const qIdx = reorderableJobs.findIndex((x) => x.id === j.id);
                return (
                  <tr key={j.id}>
                    <td>{j.title || j.url}</td>
                    <td><span className="pill">{j.status}</span></td>
                    <td>
                      {qIdx >= 0 ? (
                        <div>
                          <button type="button" className="btn btn-sm" disabled={qIdx === 0} onClick={() => void moveQueuedByStep(qIdx, -1)}>
                            Yukarı
                          </button>
                          <button type="button" className="btn btn-sm" disabled={qIdx === reorderableJobs.length - 1} onClick={() => void moveQueuedByStep(qIdx, 1)}>
                            Aşağı
                          </button>
                        </div>
                      ) : '—'}
                    </td>
                    <td>
                      {j.status !== 'downloading' ? (
                        <div>
                          <input
                            type="datetime-local"
                            className="input"
                            aria-label="Zamanlama tarihi"
                            value={scheduleInputs[j.id] || ''}
                            onChange={(e) => setScheduleInputs({ ...scheduleInputs, [j.id]: e.target.value })}
                          />
                          <button type="button" className="btn btn-sm" onClick={() => void handleScheduleJob(j.id)}>
                            Zamanla
                          </button>
                        </div>
                      ) : '—'}
                    </td>
                    <td>
                      <div>
                        <input
                          type="number"
                          min={0}
                          className="input"
                          placeholder="Sınırsız"
                          aria-label="İş hız sınırı KB/sn"
                          value={rateInputs[j.id] ?? ''}
                          onChange={(e) => setRateInputs({ ...rateInputs, [j.id]: e.target.value })}
                        />
                        <button type="button" className="btn btn-sm" onClick={() => void handleJobRateLimit(j.id)}>
                          Uygula
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
