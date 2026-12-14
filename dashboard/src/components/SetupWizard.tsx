import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Puzzle,
  RefreshCw,
  Server,
  X,
} from 'lucide-react';
import { STATUS_LABELS, apiRequest, formatBytes, type JobRecord, type OnboardingStatus, type PairRequest } from '../api';
import { CopyCodeButton, PairApproval } from './PairApproval';
import { DoneCheck, EASE_OUT } from './motionKit';
import { Kbd } from './ui';
import type { ToastInput } from './Toasts';

const errText = (err: unknown) => (err instanceof Error ? err.message : undefined);

const SAMPLE_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const AUTO_ADVANCE_MS = 1300;
/** The test download stays a bit longer so its "Klasörü aç" button can be used. */
const AUTO_ADVANCE_DOWNLOAD_MS = 3200;
const POLL_MS = 2500;

type StepKey = 'engines' | 'extension' | 'pair' | 'download' | 'done';

const STEPS: Array<{ key: StepKey; title: string; icon: typeof Server }> = [
  { key: 'engines', title: 'Servis ve motorlar', icon: Server },
  { key: 'extension', title: 'Eklentiyi yükle', icon: Puzzle },
  { key: 'pair', title: 'Eşleştir', icon: KeyRound },
  { key: 'download', title: 'İlk indirme', icon: Download },
  { key: 'done', title: 'Hazır', icon: Check },
];

export interface SetupWizardProps {
  open: boolean;
  status: OnboardingStatus | null;
  refreshStatus: () => Promise<void>;
  jobs: JobRecord[];
  onClose: () => void;
  onFinish: () => void;
  onOpenFolder: (jobId: string) => void;
  toast: (t: ToastInput) => void;
  pairRequests: PairRequest[];
  onDecidePair: (id: string, approve: boolean) => Promise<void>;
}

function stepDone(key: StepKey, s: OnboardingStatus | null, testJob: JobRecord | undefined): boolean {
  if (!s) return false;
  switch (key) {
    case 'engines':
      return Boolean(s.engines.yt_dlp?.installed && s.engines.ffmpeg?.installed);
    case 'extension':
      return Boolean(s.extensionSeenAt);
    case 'pair':
      return Boolean(s.pairedAt);
    case 'download':
      return testJob?.status === 'completed' || s.completedDownloads > 0;
    case 'done':
      return Boolean(s.completedAt);
  }
}

export function SetupWizard(props: SetupWizardProps) {
  const { open, onClose } = props;
  // Esc = "later"
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return <AnimatePresence>{open ? <WizardDialog key="wizard" {...props} /> : null}</AnimatePresence>;
}

function WizardDialog({ status, refreshStatus, jobs, onClose, onFinish, onOpenFolder, toast, pairRequests, onDecidePair }: SetupWizardProps) {
  const reduceMotion = useReducedMotion();
  const [testJobId, setTestJobId] = useState<string | null>(null);
  const testJob = useMemo(() => jobs.find((j) => j.id === testJobId), [jobs, testJobId]);
  const done = useMemo(
    () => Object.fromEntries(STEPS.map((s) => [s.key, stepDone(s.key, status, testJob)])) as Record<StepKey, boolean>,
    [status, testJob],
  );

  const [index, setIndex] = useState(() => {
    const first = STEPS.findIndex((s) => s.key !== 'done' && !stepDone(s.key, status, undefined));
    return first === -1 ? STEPS.length - 1 : first;
  });
  const [direction, setDirection] = useState(1);
  const go = useCallback((next: number) => {
    setIndex((cur) => {
      setDirection(next >= cur ? 1 : -1);
      return Math.max(0, Math.min(STEPS.length - 1, next));
    });
  }, []);
  const step = STEPS[index];

  // Live status: poll while open (the service also pushes onboarding.updated over the WebSocket).
  useEffect(() => {
    void refreshStatus();
    const t = window.setInterval(() => void refreshStatus(), POLL_MS);
    return () => window.clearInterval(t);
  }, [refreshStatus]);

  // When the step on screen turns done while we watch it, move on by itself.
  // Depends on primitives only, so the status poll re-rendering every few seconds can't cancel the timer.
  const curDone = done[step.key];
  const prevDone = useRef({ key: step.key, done: curDone });
  useEffect(() => {
    const prev = prevDone.current;
    prevDone.current = { key: step.key, done: curDone };
    if (prev.key === step.key && !prev.done && curDone && step.key !== 'done') {
      const t = window.setTimeout(() => go(index + 1), step.key === 'download' ? AUTO_ADVANCE_DOWNLOAD_MS : AUTO_ADVANCE_MS);
      return () => window.clearTimeout(t);
    }
  }, [curDone, step.key, index, go]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const finish = async () => {
    try {
      await apiRequest('/api/onboarding/complete', { method: 'POST' });
    } catch {
      // not fatal: the wizard just shows up again next time
    }
    onFinish();
  };

  const slide = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, x: direction * 28 },
        animate: { opacity: 1, x: 0 },
        exit: { opacity: 0, x: direction * -20 },
      };

  const doneCount = STEPS.filter((s) => s.key !== 'done' && done[s.key]).length;

  return (
    <motion.div
      className="wizard-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2, ease: EASE_OUT }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={dialogRef}
        className="wizard"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wizard-title"
        tabIndex={-1}
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 18, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.99 }}
        transition={{ duration: 0.34, ease: EASE_OUT }}
      >
        <aside className="wizard-rail">
          <div className="wizard-rail-head">
            <span className="wizard-eyebrow">Kurulum yardımcısı</span>
            <span className="wizard-count">
              {doneCount}/{STEPS.length - 1} tamam
            </span>
          </div>
          <ol className="wizard-steps">
            {STEPS.map((s, i) => {
              const Icon = s.icon;
              const isDone = done[s.key];
              return (
                <li key={s.key}>
                  <button
                    type="button"
                    className="wizard-step"
                    aria-current={i === index ? 'step' : undefined}
                    data-done={isDone || undefined}
                    onClick={() => go(i)}
                  >
                    {i === index ? (
                      <motion.span
                        layoutId="wizard-step-active"
                        className="wizard-step-bg"
                        transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 480, damping: 44 }}
                      />
                    ) : null}
                    <span className="wizard-step-mark">
                      {isDone ? <DoneCheck size={22} /> : <Icon size={14} strokeWidth={1.9} />}
                    </span>
                    <span className="wizard-step-text">
                      <span className="wizard-step-title">{s.title}</span>
                      <span className="wizard-step-sub">{stepSubtitle(s.key, status, isDone)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="wizard-progress" aria-hidden="true">
            <motion.span
              className="wizard-progress-fill"
              initial={false}
              animate={{ scaleX: doneCount / (STEPS.length - 1) }}
              transition={reduceMotion ? { duration: 0 } : { duration: 0.5, ease: EASE_OUT }}
            />
          </div>
        </aside>

        <section className="wizard-body">
          <button type="button" className="icon-btn wizard-close" aria-label="Sonra devam et" title="Sonra (Esc)" onClick={onClose}>
            <X size={16} strokeWidth={1.8} />
          </button>

          <div className="wizard-stage">
            <AnimatePresence mode="wait" initial={false} custom={direction}>
              <motion.div key={step.key} className="wizard-pane" {...slide} transition={{ duration: 0.26, ease: EASE_OUT }}>
                {step.key === 'engines' ? <EnginesStep status={status} toast={toast} refreshStatus={refreshStatus} /> : null}
                {step.key === 'extension' ? <ExtensionStep status={status} toast={toast} /> : null}
                {step.key === 'pair' ? <PairStep paired={done.pair} extensionSeen={done.extension} toast={toast} requests={pairRequests} onDecide={onDecidePair} /> : null}
                {step.key === 'download' ? (
                  <DownloadStep
                    testJob={testJob}
                    alreadyDone={done.download && !testJob}
                    onStart={setTestJobId}
                    onOpenFolder={onOpenFolder}
                    toast={toast}
                  />
                ) : null}
                {step.key === 'done' ? <DoneStep done={done} /> : null}
              </motion.div>
            </AnimatePresence>
          </div>

          <footer className="wizard-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Sonra
            </button>
            <div className="wizard-foot-right">
              {index > 0 ? (
                <button type="button" className="btn" onClick={() => go(index - 1)}>
                  <ArrowLeft size={14} strokeWidth={1.8} />
                  <span>Geri</span>
                </button>
              ) : null}
              {step.key === 'done' ? (
                <button type="button" className="btn btn-primary" onClick={() => void finish()}>
                  <span>Paneli kullanmaya başla</span>
                  <ArrowRight size={14} strokeWidth={1.8} />
                </button>
              ) : done[step.key] ? (
                <button type="button" className="btn btn-primary" onClick={() => go(index + 1)}>
                  <span>Devam</span>
                  <ArrowRight size={14} strokeWidth={1.8} />
                </button>
              ) : (
                <button type="button" className="btn" onClick={() => go(index + 1)}>
                  <span>Bu adımı atla</span>
                  <ArrowRight size={14} strokeWidth={1.8} />
                </button>
              )}
            </div>
          </footer>
        </section>
      </motion.div>
    </motion.div>
  );
}

function stepSubtitle(key: StepKey, s: OnboardingStatus | null, isDone: boolean): string {
  if (!s) return 'Kontrol ediliyor';
  switch (key) {
    case 'engines':
      if (isDone) return 'Hazır';
      return s.ffmpegInstalling ? 'FFmpeg iniyor' : 'Eksik bileşen var';
    case 'extension':
      return isDone ? `Algılandı${s.extensionVersion ? ` · v${s.extensionVersion}` : ''}` : 'Bekleniyor';
    case 'pair':
      return isDone ? 'Bağlı' : 'Bekleniyor';
    case 'download':
      return isDone ? 'Çalışıyor' : 'İsteğe bağlı';
    case 'done':
      return isDone ? 'Tamamlandı' : 'Son adım';
  }
}

/* ── Steps ─────────────────────────────────────────────────────────────── */

function StepHead({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <header className="wizard-head">
      <span className="wizard-eyebrow">{eyebrow}</span>
      <h2 id="wizard-title" className="wizard-title">
        {title}
      </h2>
      {children ? <p className="wizard-lead">{children}</p> : null}
    </header>
  );
}

function LiveRow({ ok, waitingText, okText }: { ok: boolean; waitingText: string; okText: ReactNode }) {
  return (
    <div className="wizard-live" data-ok={ok || undefined} role="status" aria-live="polite">
      <AnimatePresence mode="wait" initial={false}>
        {ok ? (
          <motion.span key="ok" className="wizard-live-inner" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <DoneCheck size={20} />
            <span>{okText}</span>
          </motion.span>
        ) : (
          <motion.span key="wait" className="wizard-live-inner" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <span className="wizard-pulse" aria-hidden="true" />
            <span>{waitingText}</span>
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

const ENGINE_ROWS: Array<{ key: string; name: string; role: string; required: boolean }> = [
  { key: 'yt_dlp', name: 'yt-dlp', role: 'Video ve ses sitelerinin çoğu', required: true },
  { key: 'ffmpeg', name: 'FFmpeg', role: 'Görüntü + ses birleştirme, MP3, klip kesme', required: true },
  { key: 'gallery_dl', name: 'gallery-dl', role: 'Görsel galerileri ve gönderiler', required: false },
  { key: 'deno', name: 'Deno', role: 'YouTube imza çözümü', required: false },
];

function EnginesStep({
  status,
  toast,
  refreshStatus,
}: {
  status: OnboardingStatus | null;
  toast: (t: ToastInput) => void;
  refreshStatus: () => Promise<void>;
}) {
  const installFfmpeg = async () => {
    try {
      await apiRequest('/api/onboarding/install-ffmpeg', { method: 'POST' });
      await refreshStatus();
    } catch (err) {
      toast({ kind: 'err', title: 'FFmpeg kurulumu başlatılamadı', body: errText(err) });
    }
  };

  return (
    <>
      <StepHead eyebrow="Adım 1" title="Servis çalışıyor">
        SaveKit bilgisayarında yerel olarak çalışıyor; hiçbir indirme bir sunucudan geçmiyor. İndirme motorları aşağıda.
      </StepHead>
      <ul className="wizard-checklist">
        <li data-ok>
          <span className="wizard-check-mark">
            <DoneCheck size={20} />
          </span>
          <span className="wizard-check-text">
            <strong>Yerel servis</strong>
            <span>127.0.0.1 üzerinde, yalnızca bu bilgisayardan erişilebilir</span>
          </span>
        </li>
        {ENGINE_ROWS.map((row) => {
          const eng = status?.engines[row.key];
          const installing = row.key === 'ffmpeg' && status?.ffmpegInstalling;
          const ok = Boolean(eng?.installed);
          return (
            <li key={row.key} data-ok={ok || undefined}>
              <span className="wizard-check-mark">
                {ok ? <DoneCheck size={20} /> : installing ? <span className="wizard-spinner" aria-hidden="true" /> : <span className="wizard-dot-missing" />}
              </span>
              <span className="wizard-check-text">
                <strong>
                  {row.name}
                  {!row.required ? <em className="wizard-optional">isteğe bağlı</em> : null}
                </strong>
                <span>{row.role}</span>
              </span>
              <span className="wizard-check-meta mono">
                {ok ? (eng?.version ?? 'kurulu').slice(0, 24) : installing ? 'iniyor…' : null}
                {!ok && !installing && row.key === 'ffmpeg' ? (
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => void installFfmpeg()}>
                    Şimdi kur
                  </button>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {status?.ffmpegInstalling ? (
        <p className="wizard-note">FFmpeg taşınabilir sürümü indiriliyor (yaklaşık 80 MB). Bitince bu adım kendiliğinden tamamlanır.</p>
      ) : null}
    </>
  );
}

function ExtensionStep({ status, toast }: { status: OnboardingStatus | null; toast: (t: ToastInput) => void }) {
  const [opened, setOpened] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const browsers = status?.browsers ?? [];
  const seen = Boolean(status?.extensionSeenAt);

  const openPage = async (id: string, name: string) => {
    try {
      await apiRequest('/api/onboarding/open-extensions', { method: 'POST', body: JSON.stringify({ browser: id }) });
      setOpened(name);
    } catch (err) {
      toast({ kind: 'err', title: `${name} açılamadı`, body: errText(err) });
    }
  };

  const reveal = async () => {
    try {
      await apiRequest('/api/onboarding/reveal-extension', { method: 'POST' });
    } catch (err) {
      toast({ kind: 'err', title: 'Klasör açılamadı', body: errText(err) });
    }
  };

  const copyPath = async () => {
    if (!status?.extensionDir) return;
    try {
      await navigator.clipboard.writeText(status.extensionDir);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast({ kind: 'err', title: 'Panoya kopyalanamadı', body: 'Yolu elle seçip kopyalayabilirsin.' });
    }
  };

  return (
    <>
      <StepHead eyebrow="Adım 2" title="Tarayıcı eklentisini yükle">
        Tarayıcılar mağaza dışı eklentiyi bir programın kendiliğinden kurmasına izin vermiyor; tek tıklık kısmı senin. Gerisini
        buradan hallediyoruz.
      </StepHead>

      <ol className="wizard-howto">
        <li>
          <span className="wizard-howto-n">1</span>
          <div>
            <strong>Uzantılar sayfasını aç</strong>
            <div className="wizard-actions">
              {browsers.length ? (
                browsers.map((b) => (
                  <button key={b.id} type="button" className="btn btn-sm" onClick={() => void openPage(b.id, b.name)}>
                    <ExternalLink size={13} strokeWidth={1.8} />
                    <span>{b.name}</span>
                  </button>
                ))
              ) : (
                <span className="wizard-muted">
                  Chrome, Edge veya Brave bulunamadı. Tarayıcında <code>chrome://extensions</code> adresini aç.
                </span>
              )}
            </div>
            {opened ? <span className="wizard-muted">{opened} içinde uzantılar sayfası açıldı.</span> : null}
          </div>
        </li>
        <li>
          <span className="wizard-howto-n">2</span>
          <div>
            <strong>Sağ üstten “Geliştirici modu”nu aç</strong>
            <span className="wizard-muted">Açılınca üstte yeni butonlar belirir.</span>
          </div>
        </li>
        <li>
          <span className="wizard-howto-n">3</span>
          <div>
            <strong>“Paketlenmemiş öğe yükle”ye bas ve bu klasörü seç</strong>
            {status?.extensionDir ? (
              <>
                <div className="wizard-path">
                  <code className="mono">{status.extensionDir}</code>
                  <button type="button" className="btn btn-sm" onClick={() => void copyPath()}>
                    {copied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.8} />}
                    <span>{copied ? 'Kopyalandı' : 'Yolu kopyala'}</span>
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => void reveal()}>
                    <FolderOpen size={13} strokeWidth={1.8} />
                    <span>Klasörü göster</span>
                  </button>
                </div>
                <span className="wizard-muted">
                  İpucu: klasör seçme penceresinin adres çubuğuna yolu yapıştırıp <Kbd>Enter</Kbd>, sonra “Klasör seç”.
                </span>
              </>
            ) : (
              <span className="wizard-muted wizard-warn">Derlenmiş eklenti klasörü bulunamadı (extension/.output/chrome-mv3).</span>
            )}
          </div>
        </li>
      </ol>

      <LiveRow
        ok={seen}
        waitingText="Eklentinin kendini bildirmesi bekleniyor…"
        okText={
          <>
            Eklenti algılandı{status?.extensionVersion ? <span className="mono"> · v{status.extensionVersion}</span> : null}
          </>
        }
      />
    </>
  );
}

function PairStep({
  paired,
  extensionSeen,
  toast,
  requests,
  onDecide,
}: {
  paired: boolean;
  extensionSeen: boolean;
  toast: (t: ToastInput) => void;
  requests: PairRequest[];
  onDecide: (id: string, approve: boolean) => Promise<void>;
}) {
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [now, setNow] = useState(() => Date.now() / 1000);
  const [repair, setRepair] = useState(false);
  const wantCode = !paired || repair;

  const newCode = useCallback(async () => {
    try {
      setCode(await apiRequest<{ code: string; expiresAt: number }>('/api/pair/code', { method: 'POST' }));
    } catch (err) {
      toast({ kind: 'err', title: 'Kod üretilemedi', body: errText(err) });
    }
  }, [toast]);

  useEffect(() => {
    if (wantCode) void newCode();
  }, [wantCode, newCode]);

  useEffect(() => {
    if (!code) return;
    const t = window.setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(t);
  }, [code]);

  // A fresh pairing while re-pairing ends the re-pair mode.
  const pairedAtMount = useRef(paired);
  useEffect(() => {
    if (paired && !pairedAtMount.current) setRepair(false);
    pairedAtMount.current = paired;
  }, [paired]);

  const left = code ? Math.max(0, Math.round(code.expiresAt - now)) : 0;
  const expired = Boolean(code) && left === 0;

  return (
    <>
      <StepHead eyebrow="Adım 3" title="Eklentiyi servise bağla">
        Eklenti kendiliğinden bağlanma isteği gönderir; aşağıda çıkınca “Bağla”ya bas. Kod yazmana gerek yok.
      </StepHead>

      {paired && !repair ? (
        <div className="wizard-paired">
          <DoneCheck size={36} />
          <div>
            <strong>Eklenti bağlı</strong>
            <span className="wizard-muted">Sitelerde SaveKit butonları ve indirme bildirimleri çalışır.</span>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => setRepair(true)}>
            <RefreshCw size={13} strokeWidth={1.8} />
            <span>Yeniden eşleştir</span>
          </button>
        </div>
      ) : null}
      {paired && !repair && requests.length ? (
        <div className="pair-fallback-wiz">
          <PairApproval requests={requests} onDecide={onDecide} />
        </div>
      ) : null}
      {paired && !repair ? null : (
        <>
          {requests.length ? (
            <PairApproval requests={requests} onDecide={onDecide} />
          ) : (
            <LiveRow
              ok={false}
              waitingText={extensionSeen ? 'Eklentiden bağlanma isteği bekleniyor… (eklentinin penceresini bir kez açmak isteği hemen gönderir)' : 'Eklenti henüz algılanmadı; önceki adımı bitir, istek kendiliğinden gelir.'}
              okText=""
            />
          )}
          <details className="pair-fallback-wiz">
            <summary>Olmadı mı? Kodla eşleştir</summary>
            <div className="wizard-code-card" data-expired={expired || undefined}>
              <span className="wizard-code" aria-label={code ? `Eşleştirme kodu ${code.code.split('').join(' ')}` : 'Kod hazırlanıyor'}>
                {code ? (
                  <>
                    {code.code.slice(0, 3).split('').map((d, i) => (
                      <motion.span key={`${code.code}-a${i}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04, duration: 0.22, ease: EASE_OUT }}>
                        {d}
                      </motion.span>
                    ))}
                    <span className="wizard-code-gap" />
                    {code.code.slice(3).split('').map((d, i) => (
                      <motion.span key={`${code.code}-b${i}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: (i + 3) * 0.04, duration: 0.22, ease: EASE_OUT }}>
                        {d}
                      </motion.span>
                    ))}
                  </>
                ) : (
                  <span className="wizard-muted">······</span>
                )}
              </span>
              <span className="wizard-code-meta">
                {expired ? 'Süresi doldu' : code ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} kaldı` : ''}
                {code && !expired ? <CopyCodeButton code={code.code} /> : null}
                <button type="button" className="btn btn-sm" onClick={() => void newCode()}>
                  <RefreshCw size={13} strokeWidth={1.8} />
                  <span>Yeni kod</span>
                </button>
              </span>
            </div>
            <p className="wizard-note">Eklenti ikonuna tıkla, “Kodla eşleştir”i aç, kodu yapıştır ve “Eşleştir”e bas.</p>
          </details>
        </>
      )}
    </>
  );
}

function DownloadStep({
  testJob,
  alreadyDone,
  onStart,
  onOpenFolder,
  toast,
}: {
  testJob: JobRecord | undefined;
  alreadyDone: boolean;
  onStart: (id: string) => void;
  onOpenFolder: (id: string) => void;
  toast: (t: ToastInput) => void;
}) {
  const reduceMotion = useReducedMotion();
  const [starting, setStarting] = useState(false);

  const start = async () => {
    setStarting(true);
    try {
      const res = await apiRequest<{ job: JobRecord }>('/api/download', {
        method: 'POST',
        body: JSON.stringify({ url: SAMPLE_URL, options: { mode: 'video', quality: 'best', container: 'mp4' } }),
      });
      onStart(res.job.id);
    } catch (err) {
      toast({ kind: 'err', title: 'Deneme indirmesi başlatılamadı', body: errText(err) });
    } finally {
      setStarting(false);
    }
  };

  const pct = testJob ? Math.max(0, Math.min(100, testJob.progress || 0)) : 0;
  const status = testJob?.status;

  return (
    <>
      <StepHead eyebrow="Adım 4" title="Bir deneme indirmesi yap">
        19 saniyelik küçük bir YouTube videosu (1 MB'tan az) indirip her şeyin uçtan uca çalıştığını görelim.
      </StepHead>

      <div className="wizard-sample">
        <div className="wizard-sample-text">
          <strong>Me at the zoo</strong>
          <span className="wizard-muted mono">youtube.com · 0:19 · MP4</span>
        </div>
        {!testJob ? (
          <button type="button" className="btn btn-primary" disabled={starting} onClick={() => void start()}>
            <Download size={14} strokeWidth={1.8} />
            <span>{starting ? 'Başlatılıyor…' : 'Örneği indir'}</span>
          </button>
        ) : status === 'completed' ? (
          <button type="button" className="btn" onClick={() => onOpenFolder(testJob.id)}>
            <FolderOpen size={14} strokeWidth={1.8} />
            <span>Klasörü aç</span>
          </button>
        ) : status === 'failed' ? (
          <button type="button" className="btn" onClick={() => void start()}>
            <RefreshCw size={14} strokeWidth={1.8} />
            <span>Tekrar dene</span>
          </button>
        ) : null}
      </div>

      {testJob ? (
        <div className="wizard-job" data-status={status}>
          <div className="wizard-job-bar" aria-hidden="true">
            <motion.span
              className="wizard-job-fill"
              initial={false}
              animate={{ scaleX: status === 'completed' ? 1 : pct / 100 }}
              transition={reduceMotion ? { duration: 0 } : { duration: 0.35, ease: EASE_OUT }}
            />
          </div>
          <div className="wizard-job-meta" role="status" aria-live="polite">
            {status === 'completed' ? (
              <>
                <DoneCheck size={18} />
                <span>İndirildi{testJob.totalBytes ? ` · ${formatBytes(testJob.totalBytes)}` : ''}</span>
              </>
            ) : status === 'failed' ? (
              <span className="wizard-warn">{testJob.error || 'İndirme başarısız oldu.'}</span>
            ) : (
              <span className="mono">
                {STATUS_LABELS[status ?? ''] ?? status} · %{Math.round(pct)}
              </span>
            )}
          </div>
        </div>
      ) : alreadyDone ? (
        <LiveRow ok waitingText="" okText="Daha önce başarılı bir indirme yapılmış; bu adım tamam." />
      ) : null}

      <p className="wizard-note">
        Sonra: YouTube, TikTok, Instagram veya X'te sitenin kendi butonlarının yanında SaveKit'in İndir butonu çıkar.
      </p>
    </>
  );
}

function DoneStep({ done }: { done: Record<StepKey, boolean> }) {
  const items: Array<[StepKey, string]> = [
    ['engines', 'Motorlar kurulu'],
    ['extension', 'Eklenti yüklü'],
    ['pair', 'Eklenti eşleştirildi'],
    ['download', 'Deneme indirmesi'],
  ];
  return (
    <>
      <StepHead eyebrow="Bitti" title={items.every(([k]) => done[k]) ? 'Her şey hazır' : 'Neredeyse hazır'}>
        Atladığın adımlara sol taraftan veya kenar çubuğundaki “Kurulum” butonundan istediğin zaman dönebilirsin.
      </StepHead>
      <ul className="wizard-summary">
        {items.map(([k, label]) => (
          <li key={k} data-ok={done[k] || undefined}>
            {done[k] ? <DoneCheck size={20} /> : <span className="wizard-dot-missing" />}
            <span>{label}</span>
            {!done[k] ? <em className="wizard-optional">atlandı</em> : null}
          </li>
        ))}
      </ul>
      <div className="wizard-tips">
        <div>
          <Kbd>Ctrl</Kbd> + <Kbd>V</Kbd>
          <span>Panelin herhangi bir yerinde bağlantı yapıştır, önizleme açılsın</span>
        </div>
        <div>
          <Kbd>/</Kbd>
          <span>Bağlantı kutusuna atla</span>
        </div>
        <div>
          <span className="wizard-tip-icon">
            <FolderOpen size={14} strokeWidth={1.8} />
          </span>
          <span>Dosyalar İndirilenler\SaveKit altına iner; Ayarlar'dan değiştirebilirsin</span>
        </div>
      </div>
    </>
  );
}
