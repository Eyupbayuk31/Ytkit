import { resolveLocale, t, type TranslationKey } from '../i18n';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertTriangle, Download, Link2, Loader2, Lock, X } from 'lucide-react';
import {
  apiRequest,
  formatBytes,
  formatDuration,
  isHttpUrl,
  parseTimecode,
  type DownloadOptionsInput,
  type JobRecord,
  type MediaFormat,
  type MediaInfo,
  type UserSettings,
} from '../api';
import { EASE_OUT } from './motionKit';
import { Chip, Kbd, Segmented, Switch } from './ui';
import type { ToastInput } from './Toasts';

type Tab = 'video' | 'audio' | 'image' | 'thumbnail' | 'subtitle' | 'clip' | 'list';

const TAB_LABELS: Record<Tab, string> = {
  video: 'Video',
  audio: 'Ses',
  image: 'Görsel',
  thumbnail: 'Kapak',
  subtitle: 'Altyazı',
  clip: 'Klip',
  list: 'Liste',
};

const AUDIO_CHOICES: Array<{ key: string; label: string; format: NonNullable<DownloadOptionsInput['audioFormat']>; bitrate: number }> = [
  { key: 'mp3-320', label: 'MP3 320', format: 'mp3', bitrate: 320 },
  { key: 'mp3-192', label: 'MP3 192', format: 'mp3', bitrate: 192 },
  { key: 'mp3-128', label: 'MP3 128', format: 'mp3', bitrate: 128 },
  { key: 'm4a', label: 'M4A', format: 'm4a', bitrate: 256 },
  { key: 'opus', label: 'Opus', format: 'opus', bitrate: 160 },
  { key: 'flac', label: 'FLAC', format: 'flac', bitrate: 320 },
  { key: 'wav', label: 'WAV', format: 'wav', bitrate: 320 },
];

export interface PasteComposerHandle {
  focus: () => void;
  analyze: (url: string) => void;
}

interface Props {
  settings: UserSettings | null;
  onQueued: (job: JobRecord | null) => void;
  toast: (t: ToastInput) => void;
  /** A link pasted elsewhere on the page; analysed as soon as the composer is mounted. */
  pendingUrl?: string | null;
  onPendingConsumed?: () => void;
  /** Incremented to request focus (the "/" shortcut). */
  focusSignal?: number;
}

/** One entry per resolution/fps/HDR, best first, with the largest size estimate kept. */
function videoChoices(formats: MediaFormat[]): MediaFormat[] {
  const byKey = new Map<string, MediaFormat>();
  for (const f of formats) {
    if (!f.hasVideo) continue;
    const key = `${f.height ?? f.label}|${(f.fps ?? 0) >= 50 ? 60 : 30}|${f.hdr ? 1 : 0}`;
    const prev = byKey.get(key);
    if (!prev || (f.filesizeApprox ?? 0) > (prev.filesizeApprox ?? 0)) byKey.set(key, f);
  }
  return [...byKey.values()].sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.fps ?? 0) - (a.fps ?? 0));
}

function bestThumbnail(info: MediaInfo): string | null {
  const sorted = [...info.thumbnails].sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0));
  return sorted[0]?.url ?? info.items.find((i) => i.thumbnail)?.thumbnail ?? null;
}

function formatUploadDate(d: string | null): string | null {
  if (!d || d.length !== 8) return null;
  const date = new Date(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));
  return date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' });
}

function extractUrlsFromText(raw: string): string[] {
  const matches = raw.match(/https?:\/\/[^\s<>"'\])]+/gi) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of matches) {
    const clean = m.replace(/[.,;:!?)]+$/, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export const PasteComposer = forwardRef<PasteComposerHandle, Props>(function PasteComposer({ settings, onQueued, toast, pendingUrl, onPendingConsumed, focusSignal }, ref) {
  const locale = resolveLocale(settings?.language);
  const tr = (key: TranslationKey) => t(key, locale);
  const reduceMotion = useReducedMotion();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [url, setUrl] = useState('');
  const [batchUrls, setBatchUrls] = useState<string[]>([]);
  const [duplicateInfo, setDuplicateInfo] = useState<{ jobId?: string | null; filePath?: string | null } | null>(null);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Choices
  const [tab, setTab] = useState<Tab>('video');
  const [videoKey, setVideoKey] = useState<string>('best');
  const [container, setContainer] = useState<'mp4' | 'mkv' | 'webm'>('mp4');
  const [codec, setCodec] = useState<'compatible' | 'best'>('compatible');
  const [audioKey, setAudioKey] = useState('mp3-320');
  const [imageFormat, setImageFormat] = useState<'original' | 'jpg' | 'png' | 'webp'>('original');
  const [selectedItems, setSelectedItems] = useState<number[]>([]);
  const [subs, setSubs] = useState<string[]>([]);
  const [embedSubs, setEmbedSubs] = useState(false);
  const [autoSubs, setAutoSubs] = useState(false);
  const [subFormat, setSubFormat] = useState<'srt' | 'vtt' | 'ass'>('srt');
  const [clipStart, setClipStart] = useState('');
  const [clipEnd, setClipEnd] = useState('');
  const [splitChapters, setSplitChapters] = useState(false);
  const [selectedChapters, setSelectedChapters] = useState<number[]>([]);
  const [audioNormalize, setAudioNormalize] = useState(false);
  const [trimSilence, setTrimSilence] = useState(false);
  const [squareThumbnail, setSquareThumbnail] = useState(false);
  const [sponsorAction, setSponsorAction] = useState<'none' | 'remove' | 'mark'>('none');
  const [playlistRange, setPlaylistRange] = useState('');

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setUrl('');
    setBatchUrls([]);
    setDuplicateInfo(null);
    setPhase('idle');
    setInfo(null);
    setError(null);
  }, []);

  /** Pre-fill the choices from the platform preset in Settings, then from the content itself. */
  const applyDefaults = useCallback(
    (data: MediaInfo, available: Tab[]) => {
      const preset = (settings?.presets?.[data.platform] ?? {}) as Record<string, unknown>;
      const mode = String(preset.mode ?? '');
      const wanted: Tab | undefined =
        mode === 'audio' ? 'audio' : mode === 'image' ? 'image' : mode === 'video' ? 'video' : undefined;
      setTab(wanted && available.includes(wanted) ? wanted : available[0] ?? 'video');

      const q = String(preset.quality ?? 'best');
      const match = videoChoices(data.formats).find((f) => f.label === q || `${f.height}p` === q);
      setVideoKey(match ? match.formatId : 'best');
      setContainer((preset.container as typeof container) ?? 'mp4');
      setCodec((preset.codecPreference as typeof codec) ?? 'compatible');
      const af = String(preset.audioFormat ?? 'mp3');
      const ab = Number(preset.audioBitrate ?? 320);
      setAudioKey(AUDIO_CHOICES.find((c) => c.format === af && (af !== 'mp3' || c.bitrate === ab))?.key ?? 'mp3-320');
      setImageFormat((preset.imageFormat as typeof imageFormat) ?? 'original');
      setSelectedItems(data.items.map((i) => i.index));
      const tr = data.subtitles.find((s) => s.lang.startsWith('tr') && !s.auto) ?? data.subtitles.find((s) => !s.auto);
      setSubs(tr ? [tr.lang] : []);
      setEmbedSubs(false);
      setAutoSubs(false);
      setClipStart('');
      setClipEnd('');
      setSplitChapters(false);
      setSelectedChapters([]);
      setAudioNormalize(false);
      setTrimSilence(false);
      setSquareThumbnail(false);
      setPlaylistRange('');
      const sb = settings?.sponsorblock?.sponsor;
      setSponsorAction(data.platform === 'youtube' && sb === 'auto' ? 'remove' : 'none');
    },
    [settings],
  );

  const analyze = useCallback(
    async (raw: string) => {
      const target = raw.trim();
      if (!isHttpUrl(target)) {
        setPhase('error');
        setError('Bu bir http(s) bağlantısı değil.');
        return;
      }
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setUrl(target);
      setPhase('loading');
      setError(null);
      setInfo(null);
      try {
        const raw = await apiRequest<Partial<MediaInfo>>('/api/info', {
          method: 'POST',
          body: JSON.stringify({ url: target }),
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        const data = normalizeInfo(raw, target);
        setInfo(data);
        applyDefaults(data, tabsFor(data));
        setPhase('ready');
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setPhase('error');
        setError(err instanceof Error ? err.message : 'Bilgi alınamadı.');
      }
    },
    [applyDefaults],
  );

  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus(), analyze: (u: string) => void analyze(u) }), [analyze]);
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (!pendingUrl) return;
    void analyze(pendingUrl);
    onPendingConsumed?.();
  }, [pendingUrl, analyze, onPendingConsumed]);

  useEffect(() => {
    if (focusSignal) inputRef.current?.focus();
  }, [focusSignal]);

  const tabs = useMemo(() => (info ? tabsFor(info) : []), [info]);
  const vChoices = useMemo(() => (info ? videoChoices(info.formats) : []), [info]);
  const selectedVideo = vChoices.find((f) => f.formatId === videoKey) ?? null;
  const audio = AUDIO_CHOICES.find((c) => c.key === audioKey) ?? AUDIO_CHOICES[0];
  const multiItems = (info?.items.length ?? 0) > 1;

  const buildOptions = (): { options: DownloadOptionsInput; items: number[] | null } => {
    const partialItems = multiItems && selectedItems.length > 0 && selectedItems.length < (info?.items.length ?? 0);
    const items = partialItems ? [...selectedItems].sort((a, b) => a - b) : null;
    const base = {
      container,
      codecPreference: codec,
      audioFormat: audio.format,
      audioBitrate: audio.bitrate,
      imageFormat,
      // The SponsorBlock choice is only offered (and only meaningful) for whole YouTube videos/audio.
      sponsorblockAction: tab === 'video' || tab === 'audio' ? sponsorAction : 'none',
    };
    const quality = selectedVideo?.height ? `${selectedVideo.height}p` : 'best';
    switch (tab) {
      case 'video':
        return {
          options: {
            ...base,
            mode: 'video',
            quality,
            formatId: selectedVideo?.formatId ?? null,
            subtitles: embedSubs ? subs : [],
            autoSubtitles: autoSubs,
            subtitleFormat: subFormat,
            embedSubtitles: embedSubs && subs.length > 0,
            splitChapters,
            selectedChapters: selectedChapters.length > 0 ? selectedChapters : undefined,
          },
          items,
        };
      case 'audio':
        return {
          options: {
            ...base,
            mode: 'audio',
            splitChapters,
            selectedChapters: selectedChapters.length > 0 ? selectedChapters : undefined,
            audioNormalize,
            trimSilence,
            squareThumbnail,
          },
          items,
        };
      case 'image':
        return { options: { ...base, mode: 'image' }, items };
      case 'thumbnail':
        return { options: { ...base, mode: 'thumbnail', squareThumbnail }, items: null };
      case 'subtitle':
        return { options: { ...base, mode: 'subtitle', subtitles: subs, autoSubtitles: autoSubs, subtitleFormat: subFormat }, items: null };
      case 'clip':
        return {
          options: {
            ...base,
            mode: 'clip',
            quality,
            formatId: selectedVideo?.formatId ?? null,
            clipStart: parseTimecode(clipStart),
            clipEnd: parseTimecode(clipEnd),
          },
          items: null,
        };
      case 'list':
        return { options: { ...base, mode: 'best', playlistRange: playlistRange.trim() || null }, items };
    }
  };

  const clipError = (() => {
    if (tab !== 'clip') return null;
    const s = parseTimecode(clipStart);
    const e = parseTimecode(clipEnd);
    if (clipStart.trim() && s == null) return 'Başlangıç zamanı okunamadı.';
    if (clipEnd.trim() && e == null) return 'Bitiş zamanı okunamadı.';
    if (s == null && e == null) return 'Başlangıç ya da bitiş gir.';
    if (s != null && e != null && e <= s) return 'Bitiş, başlangıçtan sonra olmalı.';
    if (info?.duration && e != null && e > info.duration) return `Video ${formatDuration(info.duration)} uzunluğunda.`;
    return null;
  })();
  const subtitleError = tab === 'subtitle' && subs.length === 0 ? 'En az bir dil seç.' : null;
  const itemsError = multiItems && ['image', 'list', 'video', 'audio'].includes(tab) && selectedItems.length === 0 ? 'En az bir öğe seç.' : null;
  const blocker = clipError || subtitleError || itemsError;

  const summary = (() => {
    if (!info) return '';
    switch (tab) {
      case 'video':
        return [selectedVideo ? selectedVideo.label : 'En iyi kalite', container.toUpperCase(), selectedVideo?.filesizeApprox ? `~${formatBytes(selectedVideo.filesizeApprox)}` : null]
          .filter(Boolean)
          .join(' · ');
      case 'audio':
        return audio.label;
      case 'image':
        return `${multiItems ? `${selectedItems.length} görsel · ` : ''}${imageFormat === 'original' ? 'Orijinal' : imageFormat.toUpperCase()}`;
      case 'thumbnail':
        return 'En yüksek çözünürlüklü kapak';
      case 'subtitle':
        return `${subs.length} dil · ${subFormat.toUpperCase()}`;
      case 'clip':
        return `${clipStart || '0:00'} → ${clipEnd || formatDuration(info.duration)}`;
      case 'list':
        return `${selectedItems.length} / ${info.items.length} öğe`;
    }
  })();

  const submitBatch = async () => {
    if (batchUrls.length === 0) return;
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        created: JobRecord[];
        skipped: Array<{ url: string; reason: string }>;
        summary: { created: number; skipped: number };
      }>('/api/download/batch', {
        method: 'POST',
        body: JSON.stringify({ urls: batchUrls, dedupe: true, source: 'panel' }),
      });
      toast({
        kind: 'ok',
        title: `${res.summary.created} bağlantı kuyruğa eklendi`,
        body: res.summary.skipped ? `${res.summary.skipped} atlandı (yinelenen/geçersiz).` : undefined,
      });
      onQueued(res.created[0] ?? null);
      reset();
    } catch (err) {
      toast({ kind: 'err', title: 'Toplu indirme başlatılamadı', body: err instanceof Error ? err.message : undefined });
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async (fallback = false, force = false) => {
    if (!url) return;
    setSubmitting(true);
    setDuplicateInfo(null);
    try {
      const payload = fallback
        ? { url, source: 'panel', checkDuplicate: !force, force, options: { mode: 'best' } }
        : {
            url,
            source: 'panel',
            checkDuplicate: !force,
            force,
            title: info?.title,
            uploader: info?.uploader,
            duration: info?.duration,
            ...(() => {
              const b = buildOptions();
              return { options: b.options, items: b.items };
            })(),
          };
      const res = await apiRequest<{
        job?: JobRecord | null;
        alreadyDownloaded?: boolean;
        filePath?: string | null;
      }>('/api/download', { method: 'POST', body: JSON.stringify(payload) });
      if (res.alreadyDownloaded) {
        setDuplicateInfo({ jobId: res.job?.id ?? null, filePath: res.filePath ?? null });
        toast({ kind: 'info', title: 'Bu medya zaten indirildi', body: info?.title || url });
        return;
      }
      toast({ kind: 'ok', title: 'Kuyruğa eklendi', body: info?.title || url });
      onQueued(res.job ?? null);
      reset();
    } catch (err) {
      toast({ kind: 'err', title: 'İndirme başlatılamadı', body: err instanceof Error ? err.message : undefined });
    } finally {
      setSubmitting(false);
    }
  };

  const thumb = info ? bestThumbnail(info) : null;
  const fade = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -4 } };

  return (
    <div className="composer panel">
      <form
        className="composer-bar"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (phase === 'ready') void submit();
          else void analyze(inputRef.current?.value ?? '');
        }}
      >
        <span className="composer-icon" aria-hidden="true">
          {phase === 'loading' ? <Loader2 size={17} className="spin" /> : <Link2 size={17} strokeWidth={1.75} />}
        </span>
        <input
          ref={inputRef}
          className="composer-input"
          type="url"
          inputMode="url"
          placeholder={tr('composer.placeholder')}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            if (phase !== 'idle' && phase !== 'loading') {
              setPhase('idle');
              setInfo(null);
              setError(null);
            }
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData('text');
            const extracted = extractUrlsFromText(text);
            if (extracted.length > 1) {
              e.preventDefault();
              setBatchUrls(extracted);
              setUrl(`${extracted.length} bağlantı`);
              setPhase('idle');
              setInfo(null);
              setError(null);
            } else if (extracted.length === 1) {
              e.preventDefault();
              setBatchUrls([]);
              void analyze(extracted[0]);
            } else if (isHttpUrl(text)) {
              e.preventDefault();
              setBatchUrls([]);
              void analyze(text);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') reset();
          }}
          aria-label={tr('composer.url')}
        />
        {url ? (
          <button type="button" className="icon-btn" aria-label={tr('composer.clear')} onClick={reset}>
            <X size={15} />
          </button>
        ) : (
          <span className="composer-hint" aria-hidden="true">
            <Kbd>/</Kbd> {tr('composer.focus')} <Kbd>Ctrl</Kbd>+<Kbd>V</Kbd>
          </span>
        )}
        {phase !== 'ready' ? (
          <button className="btn btn-primary" type="submit" disabled={!url.trim() || phase === 'loading'}>
            {phase === 'loading' ? tr('composer.loading') : tr('composer.inspect')}
          </button>
        ) : null}
      </form>

      {batchUrls.length > 1 ? (
        <div className="composer-body">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div>
              <strong>{batchUrls.length} bağlantı bulundu</strong>
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                Platform hazır ayarlarıyla toplu olarak kuyruğa eklenecek; yinelenenler atlanır.
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-sm" onClick={reset}>{tr('action.cancel')}</button>
              <button type="button" className="btn btn-sm btn-primary" disabled={submitting} onClick={() => void submitBatch()}>
                {submitting ? tr('composer.adding') : `Tümünü indir (${batchUrls.length})`}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {duplicateInfo ? (
        <div className="composer-body">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span>Bu bağlantı daha önce indirildi.</span>
            <div style={{ display: 'flex', gap: 8 }}>
              {duplicateInfo.jobId ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void apiRequest('/api/open-file', { method: 'POST', body: JSON.stringify({ jobId: duplicateInfo.jobId }) })}
                >
                  Dosyayı aç
                </button>
              ) : null}
              <button type="button" className="btn btn-sm btn-primary" disabled={submitting} onClick={() => void submit(false, true)}>
                Yine de indir
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        {phase === 'loading' ? (
          <motion.div key="skeleton" className="composer-body" {...fade} transition={{ duration: 0.2, ease: EASE_OUT }}>
            <div className="preview">
              <div className="preview-thumb skeleton" />
              <div className="preview-meta">
                <div className="skeleton skeleton-line" style={{ width: '72%', height: 16 }} />
                <div className="skeleton skeleton-line" style={{ width: '44%' }} />
                <div className="skeleton skeleton-line" style={{ width: '30%' }} />
              </div>
            </div>
            <div className="skeleton skeleton-line" style={{ width: '100%', height: 34, marginTop: 16 }} />
          </motion.div>
        ) : null}

        {phase === 'error' ? (
          <motion.div key="error" className="composer-body composer-error" {...fade} transition={{ duration: 0.2, ease: EASE_OUT }}>
            <AlertTriangle size={16} strokeWidth={1.75} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>{tr('composer.failed')}</div>
              <div className="composer-error-text">{error}</div>
            </div>
            {isHttpUrl(url) ? (
              <button type="button" className="btn btn-sm" disabled={submitting} onClick={() => void submit(true)}>
                Yine de otomatik indir
              </button>
            ) : null}
          </motion.div>
        ) : null}

        {phase === 'ready' && info ? (
          <motion.div key={`ready-${info.url}`} className="composer-body" {...fade} transition={{ duration: 0.28, ease: EASE_OUT }}>
            <div className="preview">
              <div className="preview-thumb">
                {thumb ? <FadeImg src={thumb} alt="" /> : null}
                {info.duration ? <span className="preview-duration">{formatDuration(info.duration)}</span> : null}
              </div>
              <div className="preview-meta">
                <div className="preview-title">{info.title}</div>
                <div className="preview-sub">
                  {[info.uploader, formatUploadDate(info.uploadDate)].filter(Boolean).join(' · ') || info.url}
                </div>
                <div className="job-meta" style={{ marginTop: 8 }}>
                  <span className="pill">{info.platform}</span>
                  <span className="pill">Motor: {info.engine}</span>
                  {multiItems ? <span className="pill">{info.items.length} öğe</span> : null}
                  {info.watermarkWarning ? <span className="pill warn">{tr('history.mark')}</span> : null}
                </div>
              </div>
            </div>

            {info.requiresAuth ? (
              <div className="inline-note">
                <Lock size={14} strokeWidth={1.75} />
                <span>
                  Bu içerik oturum istiyor{info.domain ? ` (${info.domain})` : ''}. Panel çerez gönderemez; en sağlamı tarayıcı eklentisindeki
                  butonla indirmek. Yine de denemek istersen devam edebilirsin.
                </span>
              </div>
            ) : null}

            <div className="composer-tabs">
              <Segmented
                name="composer-tab"
                value={tab}
                onChange={setTab}
                options={tabs.map((t) => ({ value: t, label: TAB_LABELS[t] }))}
              />
            </div>

            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={tab}
                className="tab-panel"
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, transition: { duration: 0.08 } }}
                transition={{ duration: 0.2, ease: EASE_OUT }}
              >
                {(tab === 'video' || tab === 'clip') && (
                  <>
                    <OptionRow label="Kalite">
                      <Chip selected={videoKey === 'best'} onClick={() => setVideoKey('best')}>
                        En iyi
                      </Chip>
                      {vChoices.map((f) => (
                        <Chip key={f.formatId} selected={videoKey === f.formatId} onClick={() => setVideoKey(f.formatId)}>
                          {f.label}
                          {(f.fps ?? 0) >= 50 ? <span className="chip-tag">60</span> : null}
                          {f.hdr ? <span className="chip-tag">HDR</span> : null}
                          {f.filesizeApprox ? <span className="chip-size">{formatBytes(f.filesizeApprox)}</span> : null}
                        </Chip>
                      ))}
                    </OptionRow>
                    {tab === 'video' ? (
                      <>
                        <OptionRow label="Kapsayıcı">
                          <Segmented
                            name="container"
                            size="sm"
                            value={container}
                            onChange={setContainer}
                            options={[
                              { value: 'mp4', label: 'MP4' },
                              { value: 'mkv', label: 'MKV' },
                              { value: 'webm', label: 'WebM' },
                            ]}
                          />
                        </OptionRow>
                        <OptionRow label="Codec">
                          <Segmented
                            name="codec"
                            size="sm"
                            value={codec}
                            onChange={setCodec}
                            options={[
                              { value: 'compatible', label: 'Uyumlu H.264' },
                              { value: 'best', label: 'En iyi AV1/VP9' },
                            ]}
                          />
                        </OptionRow>
                        {info.subtitles.length > 0 ? (
                          <OptionRow label="Altyazı göm">
                            <Switch checked={embedSubs} onChange={setEmbedSubs} label="Altyazıyı videoya göm" />
                            {embedSubs ? <SubtitleChips info={info} subs={subs} setSubs={setSubs} /> : null}
                          </OptionRow>
                        ) : null}
                        {info.chapters.length > 0 ? (
                          <OptionRow label="Bölümler">
                            <Switch checked={splitChapters} onChange={setSplitChapters} label="Her bölümü ayrı dosya olarak böl" />
                            {info.chapters.map((ch, idx) => (
                              <Chip
                                key={idx}
                                selected={selectedChapters.includes(idx)}
                                onClick={() =>
                                  setSelectedChapters((prev) =>
                                    prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx].sort((a, b) => a - b),
                                  )
                                }
                              >
                                {formatDuration(ch.startTime)} · {ch.title}
                              </Chip>
                            ))}
                          </OptionRow>
                        ) : null}
                      </>
                    ) : (
                      <OptionRow label="Aralık">
                        <input className="input mono time-input" placeholder="0:00" value={clipStart} onChange={(e) => setClipStart(e.target.value)} aria-label="Başlangıç" />
                        <span className="muted">→</span>
                        <input
                          className="input mono time-input"
                          placeholder={formatDuration(info.duration)}
                          value={clipEnd}
                          onChange={(e) => setClipEnd(e.target.value)}
                          aria-label="Bitiş"
                        />
                        {info.chapters.length > 0 ? (
                          <select
                            className="select"
                            style={{ maxWidth: 220 }}
                            value=""
                            onChange={(e) => {
                              const ch = info.chapters[Number(e.target.value)];
                              if (!ch) return;
                              setClipStart(formatDuration(ch.startTime));
                              setClipEnd(formatDuration(ch.endTime));
                            }}
                            aria-label="Bölümden seç"
                          >
                            <option value="">Bölümden seç…</option>
                            {info.chapters.map((c, i) => (
                              <option key={i} value={i}>
                                {formatDuration(c.startTime)} · {c.title}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </OptionRow>
                    )}
                  </>
                )}

                {tab === 'audio' && (
                  <>
                    <OptionRow label="Biçim">
                      {AUDIO_CHOICES.map((c) => (
                        <Chip key={c.key} selected={audioKey === c.key} onClick={() => setAudioKey(c.key)}>
                          {c.label}
                        </Chip>
                      ))}
                    </OptionRow>
                    <OptionRow label="Ses işleme">
                      <Switch checked={audioNormalize} onChange={setAudioNormalize} label="Ses normalizasyonu (loudnorm)" />
                      <Switch checked={trimSilence} onChange={setTrimSilence} label="Başlangıç sessizliğini kırp" />
                      <Switch checked={squareThumbnail} onChange={setSquareThumbnail} label="Kapağı 1:1 kare kırp" />
                      {info.chapters.length > 0 ? (
                        <Switch checked={splitChapters} onChange={setSplitChapters} label="Bölümleri ayrı parça olarak böl" />
                      ) : null}
                    </OptionRow>
                  </>
                )}

                {tab === 'image' && (
                  <OptionRow label="Biçim">
                    <Segmented
                      name="image-format"
                      size="sm"
                      value={imageFormat}
                      onChange={setImageFormat}
                      options={[
                        { value: 'original', label: 'Orijinal' },
                        { value: 'jpg', label: 'JPG' },
                        { value: 'png', label: 'PNG' },
                        { value: 'webp', label: 'WebP' },
                      ]}
                    />
                  </OptionRow>
                )}

                {tab === 'thumbnail' && (
                  <>
                    <p className="muted">
                      {info.thumbnails.length} kapak bulundu; en yüksek çözünürlüklüsü indirilir.
                    </p>
                    <OptionRow label="Kırpma">
                      <Switch checked={squareThumbnail} onChange={setSquareThumbnail} label="Kapağı 1:1 kare kırp" />
                    </OptionRow>
                  </>
                )}

                {tab === 'subtitle' && (
                  <>
                    <OptionRow label="Diller">
                      <SubtitleChips info={info} subs={subs} setSubs={setSubs} />
                    </OptionRow>
                    <OptionRow label="Biçim">
                      <Segmented
                        name="sub-format"
                        size="sm"
                        value={subFormat}
                        onChange={setSubFormat}
                        options={[
                          { value: 'srt', label: 'SRT' },
                          { value: 'vtt', label: 'VTT' },
                          { value: 'ass', label: 'ASS' },
                        ]}
                      />
                      <Switch checked={autoSubs} onChange={setAutoSubs} label="Otomatik altyazıları dahil et" />
                    </OptionRow>
                  </>
                )}

                {tab === 'list' && (
                  <OptionRow label="Aralık">
                    <input
                      className="input mono"
                      style={{ maxWidth: 200 }}
                      placeholder="ör. 1-10,15"
                      value={playlistRange}
                      onChange={(e) => setPlaylistRange(e.target.value)}
                      aria-label="Liste aralığı"
                    />
                    <span className="muted" style={{ fontSize: 12.5 }}>Boş bırakırsan seçili öğelerin hepsi iner.</span>
                  </OptionRow>
                )}

                {multiItems && ['image', 'list', 'video', 'audio'].includes(tab) ? (
                  <ItemPicker info={info} selected={selectedItems} setSelected={setSelectedItems} />
                ) : null}

                {info.platform === 'youtube' && (tab === 'video' || tab === 'audio') ? (
                  <OptionRow label="Sponsorlar">
                    <Segmented
                      name="sponsor"
                      size="sm"
                      value={sponsorAction}
                      onChange={setSponsorAction}
                      options={[
                        { value: 'none', label: 'Dokunma' },
                        { value: 'remove', label: 'Kes' },
                        { value: 'mark', label: 'Bölüm olarak işaretle' },
                      ]}
                    />
                  </OptionRow>
                ) : null}
              </motion.div>
            </AnimatePresence>

            <div className="composer-foot">
              <div className="composer-summary">
                <span className="muted">{tr('composer.selection')}</span>
                <strong>{summary}</strong>
                {blocker ? <span className="field-error">{blocker}</span> : null}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn" onClick={reset}>
                  Vazgeç
                </button>
                <button type="button" className="btn btn-primary" disabled={submitting || Boolean(blocker)} onClick={() => void submit()}>
                  <Download size={15} /> {submitting ? tr('composer.adding') : tr('action.download')}
                </button>
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
});

/** The auth-required reply from /api/info is partial (no lists); fill every field the UI reads. */
function normalizeInfo(raw: Partial<MediaInfo>, url: string): MediaInfo {
  return {
    url: raw.url ?? url,
    platform: raw.platform ?? 'generic',
    engine: raw.engine ?? '—',
    mediaType: raw.mediaType ?? 'video',
    title: raw.title ?? url,
    uploader: raw.uploader ?? null,
    uploadDate: raw.uploadDate ?? null,
    duration: raw.duration ?? null,
    thumbnails: raw.thumbnails ?? [],
    formats: raw.formats ?? [],
    audioFormats: raw.audioFormats ?? [],
    subtitles: raw.subtitles ?? [],
    chapters: raw.chapters ?? [],
    items: raw.items ?? [],
    requiresAuth: raw.requiresAuth ?? false,
    authReason: raw.authReason ?? null,
    domain: raw.domain ?? null,
    watermarkWarning: raw.watermarkWarning ?? null,
  };
}

function tabsFor(info: MediaInfo): Tab[] {
  const hasVideo = info.formats.some((f) => f.hasVideo) || info.mediaType === 'video';
  const hasImage = info.mediaType === 'image' || info.mediaType === 'mixed' || info.items.some((i) => i.mediaType === 'image');
  const out: Tab[] = [];
  if (hasVideo) out.push('video');
  if (hasVideo || info.mediaType === 'audio' || info.audioFormats.length > 0) out.push('audio');
  if (hasImage) out.push('image');
  if (info.mediaType === 'playlist' || (info.items.length > 1 && !hasImage)) out.push('list');
  if (hasVideo && info.duration && info.mediaType === 'video') out.push('clip');
  if (info.subtitles.length > 0) out.push('subtitle');
  if (info.thumbnails.length > 0) out.push('thumbnail');
  return out.length ? out : ['video'];
}

function OptionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="option-row">
      <div className="option-label">{label}</div>
      <div className="option-controls">{children}</div>
    </div>
  );
}

function SubtitleChips({ info, subs, setSubs }: { info: MediaInfo; subs: string[]; setSubs: Dispatch<SetStateAction<string[]>> }) {
  return (
    <>
      {info.subtitles.map((s) => (
        <Chip
          key={`${s.lang}-${s.auto}`}
          selected={subs.includes(s.lang)}
          onClick={() => setSubs((cur) => (cur.includes(s.lang) ? cur.filter((l) => l !== s.lang) : [...cur, s.lang]))}
        >
          {s.name}
          {s.auto ? <span className="chip-tag">oto</span> : null}
        </Chip>
      ))}
    </>
  );
}

function ItemPicker({ info, selected, setSelected }: { info: MediaInfo; selected: number[]; setSelected: Dispatch<SetStateAction<number[]>> }) {
  const all = selected.length === info.items.length;
  return (
    <div className="item-picker">
      <div className="item-picker-head">
        <span className="option-label" style={{ margin: 0 }}>
          Öğeler · {selected.length}/{info.items.length}
        </span>
        <button type="button" className="link-btn" onClick={() => setSelected(all ? [] : info.items.map((i) => i.index))}>
          {all ? 'Hiçbiri' : 'Tümü'}
        </button>
      </div>
      <div className="item-grid">
        {info.items.map((item) => {
          const on = selected.includes(item.index);
          return (
            <button
              key={item.index}
              type="button"
              className="item-tile"
              aria-pressed={on}
              title={item.title}
              onClick={() => setSelected((cur) => (cur.includes(item.index) ? cur.filter((i) => i !== item.index) : [...cur, item.index]))}
            >
              {item.thumbnail ? <FadeImg src={item.thumbnail} alt="" /> : <span className="item-fallback">{item.index}</span>}
              <span className="item-index">{item.index}</span>
              {item.duration ? <span className="item-duration">{formatDuration(item.duration)}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Remote thumbnail that fades in once decoded; no referrer is sent to the CDN. */
function FadeImg({ src, alt }: { src: string; alt: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="fade-img"
      data-loaded={loaded || undefined}
      onLoad={() => setLoaded(true)}
    />
  );
}
