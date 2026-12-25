import { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { AlertTriangle, Info, Pause, Play, RotateCcw, Trash2 } from 'lucide-react';
import { formatSpeed, type HealthResponse, type JobRecord, type UserSettings } from '../api';
import type { TranslationKey } from '../i18n';
import { humanError } from '../design/humanError';
import { useMode } from '../design/mode';
import type { JobActions } from '../components/jobs/JobCard';
import { QueueList } from '../components/jobs/QueueList';
import { isRunning } from '../components/jobs/jobStage';
import { pageProps } from '../components/motionKit';
import { PasteComposer, type Incoming } from '../components/PasteComposer';
import { QueueRail, platformName } from '../components/QueueRail';
import { StatsStrip } from '../components/StatsStrip';
import type { ToastInput } from '../components/Toasts';

/** Failed jobs listed at first; the rest open on request. */
const FAILED_SHOWN = 5;

export interface Cooldown {
  domain: string;
  remainingSec: number;
  consecutiveCount: number;
}

interface Props {
  tr: (key: TranslationKey) => string;
  settings: UserSettings | null;
  health: HealthResponse | null;
  jobs: JobRecord[];
  /** Active jobs plus the ones that just finished. */
  queueJobs: JobRecord[];
  failedJobs: JobRecord[];
  cooldowns: Cooldown[];
  childProgress: Record<string, { total: number; done: number; failed: number }>;
  /** Platform names in trouble, and missing download engines. */
  troubled: string[];
  missingEngines: string[];
  actions: JobActions;
  onReorder: (ids: string[], commit: boolean) => void;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onBulk: (ids: string[], action: 'pause' | 'resume' | 'cancel') => Promise<void>;
  onQueuePaused: (paused: boolean) => void;
  onRetry: (id: string) => void;
  onRetryFailed: () => void;
  onDelete: (id: string) => void;
  onQueued: (job: JobRecord | null) => void;
  incoming: Incoming | null;
  onIncomingConsumed: () => void;
  focusSignal: number;
  toast: (t: ToastInput) => void;
  onOpenSetup: () => void;
  onShowPlatforms: () => void;
  onShowHistory: () => void;
}

export function QueuePage(p: Props) {
  const { developer } = useMode();
  const reduce = useReducedMotion();
  const { tr, actions } = p;
  const [allFailed, setAllFailed] = useState(false);
  const active = p.queueJobs.filter((j) => j.status !== 'completed');
  const allPaused = active.length > 0 && active.every((j) => j.status === 'paused');
  const speed = active.filter(isRunning).reduce((sum, j) => sum + (j.speedBps ?? 0), 0);
  const clearSelection = () => p.onSelectionChange([]);

  return (
    <motion.section {...pageProps(reduce)}>
      <header className="page-header">
        <div>
          <h2 className="page-title">{tr('nav.queue')}</h2>
          <p className="page-sub">{tr('queue.help')}</p>
        </div>
        {active.length > 0 ? (
          <div className="page-actions">
            {speed > 0 && !developer ? (
              <span className="queue-speed" title="Toplam indirme hızı">
                {formatSpeed(speed)}
              </span>
            ) : null}
            <button type="button" className="btn btn-sm" onClick={() => p.onQueuePaused(!allPaused)}>
              {allPaused ? <Play size={14} /> : <Pause size={14} />} {tr(allPaused ? 'queue.resume' : 'queue.pauseAll')}
            </button>
          </div>
        ) : null}
      </header>

      {p.troubled.length > 0 || p.missingEngines.length > 0 ? (
        <div className="notice-strip warn" role="status">
          <AlertTriangle size={15} strokeWidth={1.9} aria-hidden="true" />
          <span className="notice-strip-text">
            {p.troubled.length > 0
              ? `${p.troubled.join(', ')} indirmeleri şu an sorunlu olabilir. SaveKit kendiliğinden onarmayı deniyor.`
              : `Bir indirme motoru eksik (${p.missingEngines.join(', ')}). Kurulum yardımcısı tek tıkla kurar.`}
          </span>
          {p.troubled.length === 0 ? (
            <button type="button" className="btn btn-sm" onClick={p.onOpenSetup}>
              Kur
            </button>
          ) : developer ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={p.onShowPlatforms}>
              Ayrıntılar
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="queue-layout">
        <div className="queue-main">
          <PasteComposer
            settings={p.settings}
            toast={p.toast}
            incoming={p.incoming}
            onIncomingConsumed={p.onIncomingConsumed}
            focusSignal={p.focusSignal}
            onQueued={p.onQueued}
          />

          {developer ? <StatsStrip jobs={p.jobs} /> : null}

          {p.cooldowns.length > 0 ? (
            <div className="notice-strip" role="status">
              <span className="notice-strip-text">
                <strong>Kısa mola:</strong> {p.cooldowns.map((c) => `${c.domain} (${Math.ceil(c.remainingSec)} sn)`).join(' · ')} çok istek
                algıladığı için bekliyor, sonra kendiliğinden devam eder.
              </span>
            </div>
          ) : null}

          {developer && p.selectedIds.length > 0 ? (
            <div className="bulk-bar" role="toolbar" aria-label="Toplu işlem">
              <span className="bulk-count">{p.selectedIds.length} seçili</span>
              <button type="button" className="btn btn-sm" onClick={() => void p.onBulk(p.selectedIds, 'pause').then(clearSelection)}>
                {tr('queue.pause')}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => void p.onBulk(p.selectedIds, 'resume').then(clearSelection)}>
                {tr('queue.continue')}
              </button>
              <button type="button" className="btn btn-sm btn-danger" onClick={() => void p.onBulk(p.selectedIds, 'cancel').then(clearSelection)}>
                {tr('queue.cancel')}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={clearSelection}>
                {tr('queue.clear')}
              </button>
            </div>
          ) : null}

          <QueueList
            jobs={p.queueJobs}
            actions={actions}
            childProgress={p.childProgress}
            selectedIds={p.selectedIds}
            cooldowns={p.cooldowns}
            onReorder={p.onReorder}
          />

          {p.failedJobs.length > 0 ? (
            <section className="failed-block" aria-label="Başarısız indirmeler">
              <header className="failed-head">
                <h3 className="section-heading">
                  Başarısız <span className="group-count">{p.failedJobs.length}</span>
                </h3>
                <button type="button" className="btn btn-sm" onClick={p.onRetryFailed}>
                  <RotateCcw size={13} /> Hepsini tekrar dene
                </button>
              </header>
              <ul className="failed-list">
                {p.failedJobs.slice(0, allFailed ? undefined : FAILED_SHOWN).map((job) => (
                  <li key={job.id} className="failed-row">
                    <div className="failed-text">
                      <div className="failed-title">{job.title || job.url}</div>
                      <div className="failed-reason">
                        <span className="pill">{platformName(job.platform)}</span> {humanError(job.errorCategory)}
                      </div>
                    </div>
                    <div className="btn-row">
                      {developer ? (
                        <button type="button" className="icon-btn" aria-label="Ayrıntılar" title="Ayrıntılar" onClick={() => actions.details(job.id)}>
                          <Info size={15} strokeWidth={1.8} />
                        </button>
                      ) : null}
                      <button type="button" className="btn btn-sm" onClick={() => p.onRetry(job.id)}>
                        <RotateCcw size={13} /> Tekrar dene
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-icon"
                        onClick={() => p.onDelete(job.id)}
                        aria-label="Listeden kaldır"
                        title="Listeden kaldır"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              {p.failedJobs.length > FAILED_SHOWN ? (
                <button type="button" className="link-btn" onClick={() => setAllFailed((v) => !v)}>
                  {allFailed ? 'Daha az göster' : `${p.failedJobs.length - FAILED_SHOWN} başarısız daha`}
                </button>
              ) : null}
            </section>
          ) : null}
        </div>
        <QueueRail
          jobs={p.jobs}
          health={p.health}
          onOpenFolder={actions.openFolder}
          onOpenFile={actions.openFile}
          onShowPlatforms={developer ? p.onShowPlatforms : undefined}
          onShowHistory={p.onShowHistory}
        />
      </div>
    </motion.section>
  );
}
