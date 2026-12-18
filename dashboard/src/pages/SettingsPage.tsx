import { useEffect, useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Code2, ListChecks } from 'lucide-react';
import { apiRequest, type OnboardingStatus, type UserSettings } from '../api';
import { pageProps } from '../components/motionKit';
import { CopyCodeButton } from '../components/PairApproval';
import type { ToastKind } from '../components/Toasts';
import { Segmented, Switch } from '../components/ui';
import { DevOnly } from '../design/mode';
import { SettingsRow, SettingsSection } from '../design/SettingsLayout';
import type { ThemePref } from '../design/theme';
import { DiagnosticsButton } from './HealthPage';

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
const PRESET_MODES = [
  { value: 'video', label: 'Video' },
  { value: 'audio', label: 'Ses' },
  { value: 'image', label: 'Görsel' },
  { value: 'best', label: 'Otomatik' },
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

/** Platforms whose natural format is audio; the simple "default quality" leaves them alone. */
const AUDIO_NATIVE = new Set(['soundcloud']);

type Quality = 'best' | '1080p' | '720p' | 'audio' | 'custom';

/** One value for "Varsayılan kalite" derived from the per-platform presets. */
export function deriveDefaultQuality(presets: UserSettings['presets']): Quality {
  const entries = Object.entries(presets).filter(([p]) => !AUDIO_NATIVE.has(p));
  if (entries.length === 0) return 'best';
  if (entries.every(([, v]) => v.mode === 'audio')) return 'audio';
  if (entries.some(([, v]) => v.mode === 'audio')) return 'custom';
  const qualities = new Set(entries.map(([, v]) => String(v.quality ?? 'best')));
  if (qualities.size !== 1) return 'custom';
  const q = [...qualities][0];
  return q === 'best' || q === '1080p' || q === '720p' ? q : 'custom';
}

/** Presets patch that applies one simple quality choice to every non-audio platform. */
export function qualityPatch(
  quality: Exclude<Quality, 'custom'>,
  presets: UserSettings['presets'],
  defaults: UserSettings['presets'] | undefined,
): UserSettings['presets'] {
  const patch: UserSettings['presets'] = {};
  for (const [platform, current] of Object.entries(presets)) {
    if (AUDIO_NATIVE.has(platform)) continue;
    if (quality === 'audio') {
      patch[platform] = { mode: 'audio', audioFormat: 'mp3', audioBitrate: 320 };
    } else {
      const fallbackMode = String(defaults?.[platform]?.mode ?? 'best');
      const mode = current.mode === 'audio' ? (fallbackMode === 'audio' ? 'best' : fallbackMode) : current.mode ?? fallbackMode;
      patch[platform] = { mode, quality };
    }
  }
  return patch;
}

interface DefaultsInfo {
  settings: UserSettings;
  advancedChanged: string[];
}

export function SettingsPage({
  settings,
  savedSettings,
  onDraftChange,
  saveNow,
  onSettingsReplaced,
  fieldErrors,
  developer,
  themePref,
  onThemePref,
  setupStatus,
  onOpenWizard,
  token,
  version,
  archiveCount,
  onArchiveCleared,
  showNotice,
  showError,
  toast,
  onRefreshAll,
}: {
  settings: UserSettings;
  savedSettings: UserSettings | null;
  onDraftChange: (next: UserSettings) => void;
  saveNow: (patch: Partial<UserSettings>) => Promise<UserSettings | null>;
  onSettingsReplaced: (next: UserSettings) => void;
  fieldErrors: Record<string, string>;
  developer: boolean;
  themePref: ThemePref;
  onThemePref: (p: ThemePref) => void;
  setupStatus: OnboardingStatus | null;
  onOpenWizard: () => void;
  token: string;
  version: string;
  archiveCount: number;
  onArchiveCleared: () => void;
  showNotice: (msg: string, kind?: ToastKind) => void;
  showError: (title: string, err: unknown) => void;
  toast: (t: { kind?: ToastKind; title: string; body?: string; action?: { label: string; onClick: () => void } }) => void;
  onRefreshAll: () => Promise<void>;
}) {
  const reduce = useReducedMotion();
  const [defaults, setDefaults] = useState<DefaultsInfo | null>(null);
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  // Re-read after every save: "N advanced settings differ" must follow the saved state.
  useEffect(() => {
    let alive = true;
    apiRequest<DefaultsInfo>('/api/settings/defaults')
      .then((d) => alive && setDefaults(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [savedSettings]);

  const quality = useMemo(() => deriveDefaultQuality(settings.presets), [settings.presets]);
  const sponsorOn = (settings.sponsorblock?.sponsor ?? 'off') === 'auto';
  const extensionPaired = Boolean(setupStatus?.pairedAt);
  const changed = defaults?.advancedChanged ?? [];

  const setDraft = (patch: Partial<UserSettings>) => onDraftChange({ ...settings, ...patch });

  const toggleDeveloper = async (on: boolean) => {
    const saved = await saveNow({ developerMode: on });
    if (!saved) return;
    toast({
      kind: 'info',
      title: on ? 'Geliştirici seçenekleri açıldı' : 'Sade görünüme dönüldü',
      body: on
        ? 'Gelişmiş menüler ve ayarlar göründü. Varsayılanlar zaten en iyi şekilde ayarlı.'
        : 'Gelişmiş menüler gizlendi. Hiçbir ayar değişmedi.',
      action: { label: 'Geri al', onClick: () => void saveNow({ developerMode: !on }) },
    });
  };

  const resetAdvanced = async () => {
    setResetting(true);
    try {
      const res = await apiRequest<{ settings: UserSettings; reset: string[] }>('/api/settings/reset-advanced', { method: 'POST' });
      onSettingsReplaced(res.settings);
      showNotice(`${res.reset.length} gelişmiş ayar varsayılana döndü.`, 'ok');
    } catch (err) {
      showError('Varsayılanlara dönülemedi', err);
    } finally {
      setResetting(false);
    }
  };

  const updatePreset = (platform: string, patch: Record<string, unknown>) => void saveNow({ presets: { [platform]: patch } });

  return (
    <motion.section key="settings" {...pageProps(reduce)} className="settings-page">
      <header className="page-header">
        <div>
          <h2 className="page-title">Ayarlar</h2>
          <p className="page-sub">
            {developer
              ? 'Temel ayarlar ve geliştirici seçenekleri. Anahtarlar hemen kaydedilir; yazı alanları alttaki çubuktan.'
              : 'SaveKit akıllı varsayılanlarla kendiliğinden çalışır. Burada yalnızca temel tercihler var.'}
          </p>
        </div>
      </header>

      <SettingsSection title="Temel">
        <SettingsRow
          title="İndirme klasörü"
          description="Dosyalar platform ve kanal adına göre bu klasörün altına düzenlenir."
          htmlFor="dl-dir"
          stacked
          error={fieldErrors.downloadDir}
          control={
            <input
              id="dl-dir"
              className="input mono"
              value={settings.downloadDir}
              onChange={(e) => setDraft({ downloadDir: e.target.value })}
              spellCheck={false}
            />
          }
        />
        <SettingsRow
          title="Varsayılan kalite"
          description={
            quality === 'custom'
              ? 'Platformlara özel kalite seçimleri var. Buradan birini seçmek hepsini aynı yapar.'
              : 'Bağlantı incelenirken önceden seçili gelir; her indirmede değiştirebilirsin.'
          }
          control={
            <Segmented
              name="default-quality"
              size="sm"
              value={quality}
              onChange={(q) => {
                if (q === 'custom') return;
                void saveNow({ presets: qualityPatch(q, settings.presets, defaults?.settings.presets) });
              }}
              options={[
                { value: 'best', label: 'En iyi' },
                { value: '1080p', label: '1080p' },
                { value: '720p', label: '720p' },
                { value: 'audio', label: 'Yalnızca ses' },
              ]}
            />
          }
        />
        <SettingsRow
          title="YouTube'da sponsorları atla"
          description="Videodaki sponsor bölümleri indirilen dosyadan otomatik çıkarılır (SponsorBlock)."
          control={
            <Switch
              checked={sponsorOn}
              onChange={(v) => void saveNow({ sponsorblock: { sponsor: v ? 'auto' : 'off' } })}
              label="YouTube'da sponsorları atla"
            />
          }
        />
        <SettingsRow
          title="Bildirimler"
          description="İndirme bitince Windows bildirimi; Oynat ve Klasörü aç düğmeleriyle."
          control={
            <div className="btn-row">
              <Segmented
                name="notify-mode"
                size="sm"
                value={(settings.notifications ?? 'completed') as 'all' | 'completed' | 'off'}
                onChange={(v) => void saveNow({ notifications: v })}
                options={[
                  { value: 'all', label: 'Açık' },
                  { value: 'completed', label: 'Yalnızca bitenler' },
                  { value: 'off', label: 'Kapalı' },
                ]}
              />
              <DevOnly>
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
              </DevOnly>
            </div>
          }
        />
        <SettingsRow
          title="Windows açılışında başlat"
          description="Oturum açılınca arka planda, sistem tepsisinde sessizce başlar."
          control={
            <Switch checked={settings.autoStart} onChange={(v) => void saveNow({ autoStart: v })} label="Windows açılışında başlat" />
          }
        />
        <SettingsRow
          title="Tarayıcı eklentisi"
          description={
            extensionPaired
              ? `Bağlı${setupStatus?.extensionVersion ? ` · sürüm ${setupStatus.extensionVersion}` : ''}. Sitelerdeki İndir düğmeleri çalışıyor.`
              : 'Bağlı değil. Eklenti, YouTube ve diğer sitelere İndir düğmesi ekler.'
          }
          control={
            extensionPaired ? (
              <span className="pill ok">Bağlı</span>
            ) : (
              <button type="button" className="btn btn-sm btn-primary" onClick={onOpenWizard}>
                Bağla
              </button>
            )
          }
        />
        <SettingsRow
          title="Görünüm"
          description="Tema ve arayüz dili."
          control={
            <div className="btn-row">
              <Segmented
                name="theme-pref"
                size="sm"
                value={themePref}
                onChange={onThemePref}
                options={[
                  { value: 'dark', label: 'Koyu' },
                  { value: 'light', label: 'Açık' },
                  { value: 'system', label: 'Sistem' },
                ]}
              />
              <select
                className="select select--compact"
                aria-label="Dil"
                value={settings.language ?? 'auto'}
                onChange={(e) => void saveNow({ language: e.target.value as UserSettings['language'] })}
              >
                <option value="auto">Otomatik</option>
                <option value="tr">Türkçe</option>
                <option value="en">English</option>
              </select>
            </div>
          }
        />
        <SettingsRow
          title={
            <span className="title-with-icon">
              <Code2 size={14} strokeWidth={1.75} /> Geliştirici seçenekleri
            </span>
          }
          description="Kurallar, zamanlama, dönüştürme, sağlık sayfası ve tüm gelişmiş ayarları gösterir. Kapatınca hiçbir ayar sıfırlanmaz."
          control={<Switch checked={developer} onChange={(v) => void toggleDeveloper(v)} label="Geliştirici seçenekleri" />}
        />
        {!developer && changed.length > 0 ? (
          <div className="settings-note" role="status">
            <span>
              {changed.length === 1 ? '1 gelişmiş ayar' : `${changed.length} gelişmiş ayar`} varsayılandan farklı.
            </span>
            <span className="btn-row">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void toggleDeveloper(true)}>
                Göster
              </button>
              <button type="button" className="btn btn-sm" disabled={resetting} onClick={() => void resetAdvanced()}>
                {resetting ? 'Dönülüyor…' : 'Varsayılanlara dön'}
              </button>
            </span>
          </div>
        ) : null}
      </SettingsSection>

      <DevOnly>
        <SettingsSection title="İndirme" description="Eşzamanlılık, hız ve tekrar indirme davranışı.">
          <SettingsRow
            title="Dosya adı şablonu"
            description="Kurallar sayfasında canlı önizlemesi var."
            htmlFor="fn-tmpl"
            stacked
            error={fieldErrors.filenameTemplate}
            control={
              <input
                id="fn-tmpl"
                className="input mono"
                value={settings.filenameTemplate}
                onChange={(e) => setDraft({ filenameTemplate: e.target.value })}
                spellCheck={false}
              />
            }
          />
          <SettingsRow
            title="Eşzamanlı indirme"
            description="Aynı anda en fazla kaç iş çalışsın (1–8)."
            htmlFor="max-conc"
            error={fieldErrors.maxConcurrent}
            control={
              <input
                id="max-conc"
                className="input input--num"
                type="number"
                min={1}
                max={8}
                value={settings.maxConcurrent}
                onChange={(e) => setDraft({ maxConcurrent: Number(e.target.value) })}
              />
            }
          />
          <SettingsRow
            title="Hız sınırı"
            description="KB/sn. Boş bırakılırsa sınırsız."
            htmlFor="rate-limit"
            error={fieldErrors.rateLimitBps}
            control={
              <input
                id="rate-limit"
                className="input input--num"
                type="number"
                min={0}
                placeholder="Sınırsız"
                value={settings.rateLimitBps ? Math.round(settings.rateLimitBps / 1024) : ''}
                onChange={(e) => {
                  const kb = Number(e.target.value);
                  setDraft({ rateLimitBps: kb > 0 ? kb * 1024 : null });
                }}
              />
            }
          />
          <SettingsRow
            title="Toplu indirmede bekleme"
            description="Profil ve listelerde öğeler arası saniye (hız sınırı koruması)."
            htmlFor="profile-delay"
            error={fieldErrors.profileRateLimitDelaySec}
            control={
              <input
                id="profile-delay"
                className="input input--num"
                type="number"
                step={0.5}
                min={0}
                max={30}
                value={settings.profileRateLimitDelaySec}
                onChange={(e) => setDraft({ profileRateLimitDelaySec: Number(e.target.value) })}
              />
            }
          />
          <SettingsRow
            title="Arşiv ile tekrar indirmeyi atla"
            description={`Profil veya liste yeniden çalışınca yalnızca yeni öğeler iner. Arşivde ${archiveCount} kayıt var.`}
            control={
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={async () => {
                    try {
                      await apiRequest('/api/archive', { method: 'DELETE' });
                      onArchiveCleared();
                      showNotice('İndirme arşivi temizlendi.', 'ok');
                    } catch (err) {
                      showError('Arşiv temizlenemedi', err);
                    }
                  }}
                >
                  Arşivi sıfırla
                </button>
                <Switch checked={settings.useArchive} onChange={(v) => void saveNow({ useArchive: v })} label="Arşiv ile tekrar indirmeyi atla" />
              </div>
            }
          />
          <SettingsRow
            title="Yarım kalanları açılışta sürdür"
            description="SaveKit yeniden açılınca yarım kalan indirmeler kaldığı yerden devam eder."
            control={
              <Switch
                checked={settings.resumeInterruptedOnStart ?? true}
                onChange={(v) => void saveNow({ resumeInterruptedOnStart: v })}
                label="Yarım kalanları açılışta sürdür"
              />
            }
          />
        </SettingsSection>

        <SettingsSection title="Pano ve tarayıcı eklentisi">
          <SettingsRow
            title="Pano izleme"
            description="Desteklenen bir bağlantı kopyalandığında algılar."
            control={<Switch checked={settings.clipboardWatch} onChange={(v) => void saveNow({ clipboardWatch: v })} label="Pano izleme" />}
          />
          {settings.clipboardWatch ? (
            <SettingsRow
              title="Algılanınca"
              control={
                <Segmented
                  name="clipboard-action"
                  size="sm"
                  value={settings.clipboardAction ?? 'notify'}
                  onChange={(v) => void saveNow({ clipboardAction: v })}
                  options={[
                    { value: 'notify', label: 'Bildir' },
                    { value: 'panel', label: 'Panelde incele' },
                    { value: 'queue', label: 'Kuyruğa ekle' },
                  ]}
                />
              }
            />
          ) : null}
          <SettingsRow
            title="Video üzerinde indir düğmesi"
            description="Adaptörü olmayan sitelerde videonun köşesinde küçük bir indir düğmesi."
            control={
              <Switch
                checked={settings.hoverButtonEnabled}
                onChange={(v) => void saveNow({ hoverButtonEnabled: v })}
                label="Video üzerinde indir düğmesi"
              />
            }
          />
          {settings.hoverButtonDisabledDomains.length > 0 ? (
            <SettingsRow
              title="Bu sitelerde kapalı"
              description="Çıkarmak için tıkla."
              control={
                <div className="chip-row">
                  {settings.hoverButtonDisabledDomains.map((d) => (
                    <button
                      key={d}
                      type="button"
                      className="chip"
                      aria-pressed="false"
                      title="Listeden çıkar"
                      onClick={() =>
                        void saveNow({ hoverButtonDisabledDomains: settings.hoverButtonDisabledDomains.filter((x) => x !== d) })
                      }
                    >
                      <span className="mono-metric chip-strong">{d}</span> ×
                    </button>
                  ))}
                </div>
              }
            />
          ) : null}
          <SettingsRow
            title="Kodla eşleştir"
            description="Eklenti kendiliğinden bağlanamazsa 6 haneli kod üretip eklentide “Kodla eşleştir”e yapıştır."
            control={
              <div className="btn-row">
                {pairCode ? <span className="pair-code mono-metric">{pairCode}</span> : null}
                {pairCode ? <CopyCodeButton code={pairCode} /> : null}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    try {
                      setPairCode((await apiRequest<{ code: string }>('/api/pair/code', { method: 'POST' })).code);
                    } catch (err) {
                      showError('Kod üretilemedi', err);
                    }
                  }}
                >
                  Kod üret
                </button>
              </div>
            }
          />
        </SettingsSection>

        <SettingsSection
          title="SponsorBlock kategorileri"
          description="Veriler SponsorBlock (sponsor.ajay.app) tarafından CC BY-NC-SA 4.0 lisansıyla sağlanır."
        >
          {SPONSOR_CATEGORIES.map((cat) => (
            <SettingsRow
              key={cat.key}
              title={cat.label}
              control={
                <Segmented
                  name={`sb-${cat.key}`}
                  size="sm"
                  value={(settings.sponsorblock[cat.key] || 'off') as 'auto' | 'button' | 'off'}
                  onChange={(v) => void saveNow({ sponsorblock: { [cat.key]: v } })}
                  options={[
                    { value: 'auto', label: 'Otomatik atla' },
                    { value: 'button', label: 'Düğme' },
                    { value: 'off', label: 'Kapalı' },
                  ]}
                />
              }
            />
          ))}
        </SettingsSection>

        <SettingsSection title="Platform hazır ayarları" description="Bir bağlantı incelenirken seçimler bunlarla önceden dolar.">
          {Object.keys(settings.presets)
            .sort()
            .map((platform) => {
              const p = settings.presets[platform] as Record<string, unknown>;
              const mode = String(p.mode ?? 'best');
              const audioVal = `${String(p.audioFormat ?? 'mp3')}:${String(p.audioBitrate ?? 320)}`;
              return (
                <SettingsRow
                  key={platform}
                  title={<span className="cap">{platform}</span>}
                  control={
                    <div className="btn-row">
                      <select
                        className="select select--compact"
                        value={mode}
                        onChange={(e) => updatePreset(platform, { mode: e.target.value })}
                        aria-label={`${platform} varsayılan mod`}
                      >
                        {PRESET_MODES.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <select
                        className="select select--compact"
                        value={String(p.quality ?? 'best')}
                        disabled={mode === 'audio' || mode === 'image'}
                        onChange={(e) => updatePreset(platform, { quality: e.target.value })}
                        aria-label={`${platform} video kalitesi`}
                      >
                        {PRESET_QUALITIES.map((q) => (
                          <option key={q} value={q}>
                            {q === 'best' ? 'En iyi' : q}
                          </option>
                        ))}
                      </select>
                      <select
                        className="select select--compact"
                        value={PRESET_AUDIO.some((a) => a.value === audioVal) ? audioVal : 'mp3:320'}
                        onChange={(e) => {
                          const [fmt, br] = e.target.value.split(':');
                          updatePreset(platform, { audioFormat: fmt, audioBitrate: Number(br) });
                        }}
                        aria-label={`${platform} ses biçimi`}
                      >
                        {PRESET_AUDIO.map((a) => (
                          <option key={a.value} value={a.value}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  }
                />
              );
            })}
        </SettingsSection>

        <SettingsSection title="Güncellemeler">
          <SettingsRow
            title="Uygulama güncellemeleri"
            control={
              <Segmented
                name="app-updates"
                size="sm"
                value={settings.appUpdates ?? 'notify'}
                onChange={(v) => void saveNow({ appUpdates: v })}
                options={[
                  { value: 'auto', label: 'Otomatik' },
                  { value: 'notify', label: 'Bildir' },
                  { value: 'off', label: 'Kapalı' },
                ]}
              />
            }
          />
          <SettingsRow
            title="Motor güncellemeleri"
            description="yt-dlp ve gallery-dl; her güncelleme smoke testten geçmezse geri alınır."
            control={
              <Segmented
                name="engine-updates"
                size="sm"
                value={settings.engineUpdates ?? 'auto'}
                onChange={(v) => void saveNow({ engineUpdates: v })}
                options={[
                  { value: 'auto', label: 'Otomatik' },
                  { value: 'notify', label: 'Bildir' },
                  { value: 'off', label: 'Kapalı' },
                ]}
              />
            }
          />
          <SettingsRow
            title="yt-dlp kanalı"
            control={
              <Segmented
                name="engine-channel"
                size="sm"
                value={settings.engineChannel ?? 'stable'}
                onChange={(v) => void saveNow({ engineChannel: v })}
                options={[
                  { value: 'stable', label: 'Kararlı' },
                  { value: 'nightly', label: 'Nightly' },
                ]}
              />
            }
          />
          <SettingsRow
            title="Ölçülü bağlantıda otomatik güncellemeyi atla"
            control={
              <Switch
                checked={settings.skipAutoUpdateOnMetered ?? true}
                onChange={(v) => void saveNow({ skipAutoUpdateOnMetered: v })}
                label="Ölçülü bağlantıda otomatik güncellemeyi atla"
              />
            }
          />
        </SettingsSection>

        <SettingsSection title="Ayar yedeği">
          <SettingsRow
            title="Dışa aktar"
            description="Tüm ayarlar JSON olarak; token ve çerez içermez."
            control={
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  try {
                    const resp = await fetch('/api/settings/export', { headers: token ? { 'X-SaveKit-Token': token } : undefined });
                    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                    const url = URL.createObjectURL(await resp.blob());
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'savekit-settings.json';
                    a.click();
                    URL.revokeObjectURL(url);
                  } catch (err) {
                    showError('Ayarlar dışa aktarılamadı', err);
                  }
                }}
              >
                JSON indir
              </button>
            }
          />
          <SettingsRow
            title="İçe aktar"
            description="Bir yedek dosyasını doğrulayıp uygular."
            control={
              <label className="btn btn-sm file-btn">
                Dosya seç
                <input
                  type="file"
                  accept=".json"
                  className="visually-hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (!f) return;
                    try {
                      const raw = JSON.parse(await f.text());
                      await apiRequest('/api/settings/import?dryRun=false', { method: 'POST', body: JSON.stringify(raw) });
                      showNotice('Ayar yedeği içe aktarıldı.', 'ok');
                      await onRefreshAll();
                    } catch (err) {
                      showError('Ayar içe aktarılamadı', err);
                    }
                  }}
                />
              </label>
            }
          />
        </SettingsSection>
      </DevOnly>

      <SettingsSection title="Hakkında">
        <SettingsRow
          title={`SaveKit v${version}`}
          description="Uygulama ve indirme motorları kendiliğinden güncel tutulur."
          control={
            <div className="btn-row">
              <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenWizard}>
                <ListChecks size={13} /> Kurulum yardımcısı
              </button>
              <DiagnosticsButton token={token} showNotice={showNotice} showError={showError} label="Sorun bildir" />
            </div>
          }
        />
      </SettingsSection>
    </motion.section>
  );
}
