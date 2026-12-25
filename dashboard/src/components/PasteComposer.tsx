import { resolveLocale, t, type TranslationKey } from '../i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertTriangle, ArrowLeft, ClipboardPaste, CopyCheck, Download, Layers, Link2, Loader2, Lock, X } from 'lucide-react';
import { apiRequest, formatBytes, formatDuration, isHttpUrl, type JobRecord, type MediaInfo, type UserSettings } from '../api';
import { extractLinks, hostOf } from '../design/links';
import { useMode } from '../design/mode';
import { FullOptions } from './composer/FullOptions';
import {
  bestThumbnail,
  blockerFor,
  buildOptions,
  defaultChoices,
  defaultTab,
  hasManyItems,
  ladder,
  normalizeInfo,
  summaryFor,
  tabsFor,
  type Choices,
  type Tab,
} from './composer/model';
import { FadeImg } from './composer/parts';
import { QuickPick, quickTabs } from './composer/QuickPick';
import { EASE_OUT } from './motionKit';
import { platformName } from './QueueRail';
import { Kbd } from './ui';
import type { ToastInput } from './Toasts';

interface Props {
  settings: UserSettings | null;
  onQueued: (job: JobRecord | null) => void;
  toast: (t: ToastInput) => void;
  /** Pasted or dropped somewhere else in the window. */
  incoming?: Incoming | null;
  onIncomingConsumed?: () => void;
  /** Incremented to request focus (the "/" shortcut). */
  focusSignal?: number;
}

/** Text with links in it (one is inspected, several become a batch), or a list file. */
export type Incoming = { text: string } | { file: File };

/** Several links waiting for one "Tümünü indir". */
interface Batch {
  count: number;
  detail: string;
  /** A list file is sent whole: the service understands its quality columns and bookmarks. */
  source: string[] | File;
}

type Phase =
  | { name: 'idle' }
  | { name: 'loading' }
  | { name: 'error'; message: string }
  | { name: 'ready'; info: MediaInfo };

type Busy = Tab | 'auto' | 'batch' | null;

function formatUploadDate(d: string | null, locale: string): string | null {
  if (!d || d.length !== 8) return null;
  const date = new Date(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));
  return date.toLocaleDateString(locale === 'en' ? 'en-US' : 'tr-TR', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "youtube.com 8 · tiktok.com 4", most frequent first. */
function hostSummary(urls: string[]): string {
  const counts = new Map<string, number>();
  urls.forEach((u) => counts.set(hostOf(u), (counts.get(hostOf(u)) ?? 0) + 1));
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([host, n]) => `${host} ${n}`)
    .join(' · ');
}

function upload<T>(file: File, dryRun: boolean): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  return apiRequest<T>(`/api/import?dryRun=${dryRun}`, { method: 'POST', body: form });
}

export function PasteComposer({ settings, onQueued, toast, incoming, onIncomingConsumed, focusSignal }: Props) {
  const locale = resolveLocale(settings?.language);
  const tr = (key: TranslationKey) => t(key, locale);
  const { developer, simple } = useMode();
  const reduceMotion = useReducedMotion();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [url, setUrl] = useState('');
  const [phase, setPhase] = useState<Phase>({ name: 'idle' });
  const [batch, setBatch] = useState<Batch | null>(null);
  const [duplicate, setDuplicate] = useState<{ tab: Tab | 'auto'; jobId: string | null } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [fromClipboard, setFromClipboard] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>('video');
  const [choices, setChoices] = useState<Choices | null>(null);
  /** Simple mode starts with the big buttons; "Diğer…" opens the full card for this link only. */
  const [expanded, setExpanded] = useState(false);

  const info = phase.name === 'ready' ? phase.info : null;

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setUrl('');
    setBatch(null);
    setDuplicate(null);
    setPhase({ name: 'idle' });
  }, []);

  const analyze = useCallback(
    async (raw: string) => {
      const target = raw.trim();
      setBatch(null);
      setDuplicate(null);
      setFromClipboard(null);
      if (!isHttpUrl(target)) {
        setPhase({ name: 'error', message: 'Bu bir http(s) bağlantısı değil.' });
        return;
      }
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setUrl(target);
      setPhase({ name: 'loading' });
      try {
        const res = await apiRequest<Partial<MediaInfo>>('/api/info', {
          method: 'POST',
          body: JSON.stringify({ url: target }),
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        const data = normalizeInfo(res, target);
        setTab(defaultTab(data, settings));
        setChoices(defaultChoices(data, settings, simple));
        setExpanded(false);
        setPhase({ name: 'ready', info: data });
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setPhase({ name: 'error', message: err instanceof Error ? err.message : 'Bilgi alınamadı.' });
      }
    },
    [settings, simple],
  );

  /** Pasted or dropped text. Returns false when there is no link in it. */
  const take = useCallback(
    (text: string): boolean => {
      const links = extractLinks(text);
      if (links.length === 0) return false;
      if (links.length === 1) {
        void analyze(links[0]);
        return true;
      }
      reset();
      setBatch({ count: links.length, detail: `${hostSummary(links)}. Yinelenenler atlanır.`, source: links });
      return true;
    },
    [analyze, reset],
  );

  /** A dropped list file: the service reads it first, nothing is queued until "Tümünü indir". */
  const takeFile = useCallback(
    async (file: File) => {
      reset();
      try {
        const found = await upload<{ valid: number; duplicates: number; invalid: number }>(file, true);
        if (found.valid === 0) {
          toast({ kind: 'info', title: 'İndirilecek yeni bağlantı yok', body: file.name });
          return;
        }
        const left = [found.duplicates ? `${found.duplicates} tanesi zaten var` : '', found.invalid ? `${found.invalid} tanesi okunamadı` : ''];
        setBatch({ count: found.valid, detail: [file.name, ...left].filter(Boolean).join(' · '), source: file });
      } catch (err) {
        toast({ kind: 'err', title: 'Dosya okunamadı', body: err instanceof Error ? err.message : undefined });
      }
    },
    [reset, toast],
  );

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (!incoming) return;
    if ('file' in incoming) void takeFile(incoming.file);
    else take(incoming.text);
    onIncomingConsumed?.();
  }, [incoming, take, takeFile, onIncomingConsumed]);

  useEffect(() => {
    if (focusSignal) inputRef.current?.focus();
  }, [focusSignal]);

  // The service already watches the clipboard when the user turned that on; the panel never reads it itself.
  const suggestFromClipboard = async () => {
    if (!settings?.clipboardWatch || url || phase.name !== 'idle') return;
    try {
      const res = await apiRequest<{ items?: Array<{ url: string }> }>('/api/clipboard/recent');
      setFromClipboard(res.items?.[0]?.url ?? null);
    } catch {
      // a suggestion only: nothing to report
    }
  };

  const tabs = useMemo(() => (info ? tabsFor(info) : []), [info]);
  const rungs = useMemo(
    () => (info && choices ? ladder(info.formats, choices.codec, !developer) : []),
    [info, choices, developer],
  );
  const full = developer || expanded;
  const quick = quickTabs(tabs, tab);
  const showQuick = !full && quick.length > 0;
  const blocker = info && choices && !showQuick ? blockerFor(tab, choices, info) : null;
  const summary = info && choices ? summaryFor(tab, choices, info, rungs) : null;

  const submitBatch = async () => {
    if (!batch) return;
    setBusy('batch');
    try {
      type Result = { created: JobRecord[]; summary: { created: number; skipped: number } };
      const res =
        batch.source instanceof File
          ? await upload<Result>(batch.source, false)
          : await apiRequest<Result>('/api/download/batch', {
              method: 'POST',
              body: JSON.stringify({ urls: batch.source, dedupe: true, source: 'panel' }),
            });
      toast({
        kind: 'ok',
        title: `${res.summary.created} bağlantı kuyruğa eklendi`,
        body: res.summary.skipped ? `${res.summary.skipped} tanesi atlandı (yinelenen ya da geçersiz).` : undefined,
      });
      onQueued(res.created[0] ?? null);
      reset();
    } catch (err) {
      toast({ kind: 'err', title: 'Toplu indirme başlatılamadı', body: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  /** `auto` skips the choices: used when the link could not be inspected but may still download. */
  const submit = async (as: Tab | 'auto', force = false) => {
    if (!url || busy) return;
    setBusy(as);
    setDuplicate(null);
    const title = info?.title || url;
    try {
      const body =
        as !== 'auto' && info && choices
          ? {
              title: info.title,
              uploader: info.uploader,
              duration: info.duration,
              thumbnailUrl: bestThumbnail(info),
              ...buildOptions(as, choices, info, rungs),
            }
          : { options: { mode: 'best' } };
      const res = await apiRequest<{ job?: JobRecord | null; alreadyDownloaded?: boolean }>('/api/download', {
        method: 'POST',
        body: JSON.stringify({ url, source: 'panel', checkDuplicate: !force, force, ...body }),
      });
      if (res.alreadyDownloaded) {
        setDuplicate({ tab: as, jobId: res.job?.id ?? null });
        return;
      }
      toast({ kind: 'ok', title: 'Kuyruğa eklendi', body: title });
      onQueued(res.job ?? null);
      reset();
    } catch (err) {
      toast({ kind: 'err', title: 'İndirme başlatılamadı', body: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const fade = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -4 } };
  const thumb = info ? bestThumbnail(info) : null;

  return (
    <div className="composer panel">
      <form
        className="composer-bar"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!info) void analyze(url);
          else if (!blocker) void submit(showQuick ? quick[0] : tab);
        }}
      >
        <span className="composer-icon" aria-hidden="true">
          {phase.name === 'loading' ? <Loader2 size={18} className="spin" /> : <Link2 size={18} strokeWidth={1.75} />}
        </span>
        <input
          ref={inputRef}
          className="composer-input"
          type="url"
          inputMode="url"
          placeholder={tr('composer.placeholder')}
          value={url}
          onFocus={() => void suggestFromClipboard()}
          onChange={(e) => {
            abortRef.current?.abort();
            setUrl(e.target.value);
            setBatch(null);
            setDuplicate(null);
            setFromClipboard(null);
            setPhase({ name: 'idle' });
          }}
          onPaste={(e) => {
            if (take(e.clipboardData.getData('text'))) e.preventDefault();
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
            <Kbd>Ctrl</Kbd>
            <Kbd>V</Kbd>
          </span>
        )}
        {!info ? (
          <button className="btn btn-primary" type="submit" disabled={!url.trim() || phase.name === 'loading'}>
            {phase.name === 'loading' ? tr('composer.loading') : tr('composer.inspect')}
          </button>
        ) : null}
      </form>

      {fromClipboard && !url && !batch ? (
        <button type="button" className="composer-suggest" onClick={() => void analyze(fromClipboard)}>
          <ClipboardPaste size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>Panodaki bağlantıyı incele</span>
          <span className="composer-suggest-url">{fromClipboard.replace(/^https?:\/\/(www\.)?/, '')}</span>
        </button>
      ) : null}

      {batch ? (
        <div className="composer-strip">
          <Layers size={18} strokeWidth={1.75} aria-hidden="true" />
          <div className="composer-strip-text">
            <strong>{batch.count} bağlantı bulundu</strong>
            <span>{batch.detail}</span>
          </div>
          <div className="btn-row">
            <button type="button" className="btn btn-sm" onClick={reset}>
              {tr('action.cancel')}
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={busy != null} onClick={() => void submitBatch()}>
              {busy === 'batch' ? tr('composer.adding') : 'Tümünü indir'}
            </button>
          </div>
        </div>
      ) : null}

      {duplicate ? (
        <div className="composer-strip" role="status">
          <CopyCheck size={18} strokeWidth={1.75} aria-hidden="true" />
          <div className="composer-strip-text">
            <strong>Bunu daha önce indirmiştin</strong>
            <span>Dosya duruyorsa yeniden indirmene gerek yok.</span>
          </div>
          <div className="btn-row">
            {duplicate.jobId ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void apiRequest('/api/open-file', { method: 'POST', body: JSON.stringify({ jobId: duplicate.jobId }) }).catch((err) =>
                    toast({ kind: 'err', title: 'Dosya açılamadı', body: err instanceof Error ? err.message : undefined }),
                  )
                }
              >
                Dosyayı aç
              </button>
            ) : null}
            <button type="button" className="btn btn-sm btn-primary" disabled={busy != null} onClick={() => void submit(duplicate.tab, true)}>
              Yine de indir
            </button>
          </div>
        </div>
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        {phase.name === 'loading' ? (
          <motion.div key="skeleton" className="composer-body" {...fade} transition={{ duration: 0.2, ease: EASE_OUT }}>
            <div className="preview">
              <div className="preview-thumb skeleton" />
              <div className="preview-meta">
                <div className="skeleton skeleton-line skeleton-line--title" />
                <div className="skeleton skeleton-line skeleton-line--mid" />
                <div className="skeleton skeleton-line skeleton-line--short" />
              </div>
            </div>
            <div className="skeleton skeleton-block" />
          </motion.div>
        ) : null}

        {phase.name === 'error' ? (
          <motion.div key="error" className="composer-strip composer-strip--err" role="alert" {...fade} transition={{ duration: 0.2, ease: EASE_OUT }}>
            <AlertTriangle size={18} strokeWidth={1.75} aria-hidden="true" />
            <div className="composer-strip-text">
              <strong>{tr('composer.failed')}</strong>
              <span>{phase.message}</span>
            </div>
            {isHttpUrl(url) ? (
              <button type="button" className="btn btn-sm" disabled={busy != null} onClick={() => void submit('auto')}>
                Yine de dene
              </button>
            ) : null}
          </motion.div>
        ) : null}

        {info && choices && summary ? (
          <motion.div key={`ready-${info.url}`} className="composer-body" {...fade} transition={{ duration: 0.28, ease: EASE_OUT }}>
            <div className="preview">
              <div className="preview-thumb">
                {thumb ? <FadeImg src={thumb} alt="" /> : null}
                {info.duration ? <span className="preview-duration">{formatDuration(info.duration)}</span> : null}
              </div>
              <div className="preview-meta">
                <div className="preview-title">{info.title}</div>
                <div className="preview-sub">
                  {[info.uploader, formatUploadDate(info.uploadDate, locale)].filter(Boolean).join(' · ') || hostOf(info.url)}
                </div>
                <div className="job-meta">
                  <span className="pill">{platformName(info.platform)}</span>
                  {developer ? <span className="pill">{info.engine}</span> : null}
                  {hasManyItems(info) ? <span className="pill">{info.items.length} öğe</span> : null}
                  {info.liveStatus === 'is_live' ? <span className="pill err">Canlı</span> : null}
                  {info.watermarkWarning ? <span className="pill warn">{tr('history.mark')}</span> : null}
                </div>
              </div>
            </div>

            {info.requiresAuth ? (
              <div className="inline-note">
                <Lock size={14} strokeWidth={1.75} />
                <span>
                  Bu içerik {info.domain ? `${info.domain} üzerinde ` : ''}giriş istiyor. En kolayı, sayfayı tarayıcında açıp SaveKit eklentisinin
                  düğmesiyle indirmek. Buradan da deneyebilirsin.
                </span>
              </div>
            ) : null}

            {showQuick ? (
              <QuickPick
                options={quick.map((q) => ({ tab: q, summary: summaryFor(q, choices, info, rungs) }))}
                busy={busy === 'auto' || busy === 'batch' ? null : busy}
                moreHint={tabs.includes('video') ? 'Kalite, klip, altyazı' : hasManyItems(info) ? 'Tek tek seç' : 'Biçim ve kapak'}
                onPick={(q) => void submit(q)}
                onMore={() => setExpanded(true)}
              />
            ) : (
              <>
                <FullOptions
                  info={info}
                  tabs={tabs}
                  tab={tab}
                  onTab={setTab}
                  choices={choices}
                  set={(patch) => setChoices((cur) => (cur ? { ...cur, ...patch } : cur))}
                  rungs={rungs}
                />
                <div className="composer-foot">
                  <div className="composer-summary">
                    {simple && quick.length > 0 ? (
                      <button type="button" className="link-btn link-btn--back" onClick={() => setExpanded(false)}>
                        <ArrowLeft size={13} strokeWidth={2} /> Kısa görünüm
                      </button>
                    ) : null}
                    {blocker ? (
                      <span className="field-error" role="status">
                        {blocker}
                      </span>
                    ) : null}
                  </div>
                  <div className="btn-row">
                    <button type="button" className="btn" onClick={reset}>
                      {tr('action.cancel')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy != null || Boolean(blocker)}
                      onClick={() => void submit(tab)}
                    >
                      <Download size={15} />
                      {busy === tab
                        ? tr('composer.adding')
                        : [
                            tab === 'live' ? 'Kaydet' : tr('action.download'),
                            blocker || tab === 'live' ? null : summary.label,
                            !blocker && summary.bytes ? `~${formatBytes(summary.bytes)}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                    </button>
                  </div>
                </div>
              </>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
