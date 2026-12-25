import { memo, useEffect, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { ArrowUpToLine, FolderOpen, GripVertical, Info, Pause, Play, Square, X } from 'lucide-react';
import { formatBytes, formatEta, formatSpeed, type JobRecord } from '../../api';
import { useMode } from '../../design/mode';
import { speedsOf } from '../../design/speedHistory';
import { formatPercent } from '../../i18n';
import { AnimatedNumber, DoneCheck } from '../motionKit';
import { PlayIcon, playLabel } from '../playLabel';
import { platformName } from '../QueueRail';
import { JobCover } from './JobCover';
import { isRunning, progressParts, stageText, waitingText } from './jobStage';

export interface JobActions {
  pause: (id: string) => void;
  resume: (id: string) => void;
  cancel: (id: string) => void;
  startNow: (id: string) => void;
  stopRecording: (id: string) => void;
  openFile: (id: string) => void;
  openFolder: (id: string) => void;
  /** Move within the waiting line: -1 up, +1 down, 'top' first. */
  move: (id: string, by: -1 | 1 | 'top') => void;
  toggleSelect: (id: string) => void;
  /** Engine attempts, options and raw error of a job (developer mode). */
  details: (id: string) => void;
}

interface Props {
  job: JobRecord;
  actions: JobActions;
  /** 1-based place in the waiting line; null for jobs that are not waiting their turn. */
  place?: number | null;
  /** Starts a drag; present only where the card can be reordered. */
  onGrip?: (e: PointerEvent) => void;
  /** Finished and total items of a playlist job. */
  items?: { done: number; total: number };
  selected?: boolean;
  cooldowns?: Array<{ domain: string; remainingSec: number }>;
}

/** Re-renders once a second while `on`, so "42 sn sonra" counts down. */
function useSecond(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

export const JobCard = memo(function JobCard({ job, actions, place, onGrip, items, selected, cooldowns }: Props) {
  const { developer } = useMode();
  const done = job.status === 'completed';
  const running = isRunning(job);
  const now = useSecond(job.status === 'waiting_retry');
  const waiting = done ? null : waitingText(job, now, cooldowns);
  // Links added in bulk have no title until they start; the bare address reads better than https://www.
  const title = job.title && job.title !== job.url ? job.title : job.url.replace(/^https?:\/\/(www\.)?/, '');

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return; // keys pressed on a button inside belong to that button
    const card = e.currentTarget;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      if (place == null) return;
      e.preventDefault();
      actions.move(job.id, e.key === 'ArrowUp' ? -1 : 1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const all = [...document.querySelectorAll<HTMLElement>('.job-card')];
      const next = all[all.indexOf(card) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (!next) return;
      e.preventDefault();
      next.focus();
    } else if (e.key === ' ' && !done) {
      e.preventDefault();
      if (job.status === 'paused') actions.resume(job.id);
      else if (job.status === 'downloading' || job.status === 'queued') actions.pause(job.id);
    } else if (e.key === 'Delete' && !done) {
      e.preventDefault();
      actions.cancel(job.id);
    } else if (e.key === 'Enter' && done) {
      e.preventDefault();
      actions.openFile(job.id);
    }
  };

  return (
    <article
      className="job-card"
      tabIndex={0}
      aria-label={title}
      data-tone={waiting?.tone}
      data-state={done ? 'done' : running ? 'running' : 'waiting'}
      onKeyDown={onKeyDown}
    >
      {onGrip ? (
        <span className="job-grip" onPointerDown={onGrip} title="Sürükleyerek sırala (Alt + ↑ ↓)" aria-hidden="true">
          <GripVertical size={16} strokeWidth={1.75} />
        </span>
      ) : null}
      <JobCover job={job} />

      <div className="job-body">
        <div className="job-line">
          {developer && !done ? (
            <input type="checkbox" checked={selected ?? false} onChange={() => actions.toggleSelect(job.id)} aria-label={`Seç: ${title}`} />
          ) : null}
          {done ? <DoneCheck /> : null}
          <span className="job-name" title={title}>
            {title}
          </span>
        </div>

        <div className="job-facts">
          <span>{[platformName(job.platform), job.uploader].filter(Boolean).join(' · ')}</span>
          {items ? (
            <span>
              {items.done}/{items.total} öğe
            </span>
          ) : null}
          {developer && job.engine ? <span className="job-tech">{job.engine}</span> : null}
          {developer && job.parentId ? <span className="job-tech">alt iş</span> : null}
        </div>

        {running ? <Progress job={job} /> : null}

        {done ? (
          <div className="job-status job-status--ok">İndirildi{job.totalBytes ? ` · ${formatBytes(job.totalBytes)}` : ''}</div>
        ) : running ? (
          <div className="job-status">
            <span className="job-stage">{stageText(job)}</span>
            {job.status === 'downloading' && job.stage === 'downloading' ? (
              <>
                <span className="job-percent">
                  <AnimatedNumber value={job.progress} format={formatPercent} />
                </span>
                {job.speedBps ? <span>{formatSpeed(job.speedBps)}</span> : null}
                {job.etaSeconds != null ? <span>{formatEta(job.etaSeconds)} kaldı</span> : null}
              </>
            ) : null}
            {job.totalBytes && job.stage === 'downloading' ? (
              <span className="job-size">
                {formatBytes(job.downloadedBytes)} / {formatBytes(job.totalBytes)}
              </span>
            ) : null}
          </div>
        ) : (
          <div className="job-status" data-tone={waiting?.tone}>
            {waiting?.text ?? (place === 1 ? 'Sıradaki' : place ? `${place}. sırada` : 'Sırada')}
          </div>
        )}
      </div>

      {running && job.status === 'downloading' ? <SpeedLine samples={speedsOf(job.id)} /> : null}

      <div className="job-buttons">
        {developer ? (
          <IconButton label="Ayrıntılar" onClick={() => actions.details(job.id)} quiet>
            <Info size={15} strokeWidth={1.8} />
          </IconButton>
        ) : null}
        <Buttons job={job} actions={actions} place={place} />
      </div>
    </article>
  );
});

function Buttons({ job, actions, place }: Pick<Props, 'job' | 'actions' | 'place'>) {
  if (job.status === 'completed') {
    return (
      <>
        {job.fileExists !== false ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => actions.openFile(job.id)}>
            <PlayIcon mediaType={job.mediaType} /> {playLabel(job.mediaType)}
          </button>
        ) : null}
        <IconButton label="Klasörde göster" onClick={() => actions.openFolder(job.id)}>
          <FolderOpen size={15} strokeWidth={1.8} />
        </IconButton>
      </>
    );
  }
  const early = job.status === 'scheduled' || job.status === 'waiting_retry';
  const canPause = job.status === 'downloading' || job.status === 'queued';
  return (
    <>
      {place != null && place > 1 ? (
        <IconButton label="Öne al" onClick={() => actions.move(job.id, 'top')} quiet>
          <ArrowUpToLine size={15} strokeWidth={1.8} />
        </IconButton>
      ) : null}
      {early ? (
        <button type="button" className="btn btn-sm" onClick={() => actions.startNow(job.id)}>
          Şimdi başlat
        </button>
      ) : null}
      {job.status === 'recording' ? (
        <button type="button" className="btn btn-sm" onClick={() => actions.stopRecording(job.id)}>
          <Square size={12} strokeWidth={2} /> Kaydı bitir
        </button>
      ) : null}
      {job.status === 'paused' ? (
        <IconButton label="Devam et" onClick={() => actions.resume(job.id)}>
          <Play size={15} strokeWidth={1.8} />
        </IconButton>
      ) : canPause ? (
        <IconButton label="Duraklat" onClick={() => actions.pause(job.id)}>
          <Pause size={15} strokeWidth={1.8} />
        </IconButton>
      ) : null}
      <IconButton label="İptal et" onClick={() => actions.cancel(job.id)} danger>
        <X size={16} strokeWidth={1.8} />
      </IconButton>
    </>
  );
}

function IconButton({
  label,
  onClick,
  children,
  danger,
  quiet,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  danger?: boolean;
  /** Appears when the card is hovered or focused; always there on touch screens. */
  quiet?: boolean;
}) {
  return (
    <button
      type="button"
      className="icon-btn"
      data-danger={danger || undefined}
      data-quiet={quiet || undefined}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function Progress({ job }: { job: JobRecord }) {
  const parts = progressParts(job);
  return (
    <div
      className="job-progress"
      role="progressbar"
      aria-label={stageText(job)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(job.progress)}
    >
      {parts.map((p) => (
        <span key={p.key} className="job-part" data-part={p.key} style={{ flexGrow: p.grow }} title={parts.length > 1 ? p.label : undefined}>
          <span className={`progress-bar${p.live ? ' is-live' : ''}`} style={{ transform: `scaleX(${p.live ? Math.max(0.02, p.fill) : p.fill})` }} />
        </span>
      ))}
    </div>
  );
}

const LINE_W = 84;
const LINE_H = 28;

/** The last ~40 seconds of this job's speed. Decorative: the number next to it carries the value. */
function SpeedLine({ samples }: { samples: number[] }) {
  if (samples.length < 3) return <span className="job-speed" aria-hidden="true" />;
  const max = Math.max(...samples) * 1.1;
  const step = LINE_W / (samples.length - 1);
  const d = samples.map((v, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)},${(LINE_H - 1 - (LINE_H - 2) * (v / max)).toFixed(1)}`).join(' ');
  return (
    <span className="job-speed" aria-hidden="true">
      <svg width={LINE_W} height={LINE_H}>
        <path d={`${d} L${LINE_W},${LINE_H} L0,${LINE_H} Z`} className="sparkline-area" />
        <path d={d} className="job-speed-line" />
      </svg>
    </span>
  );
}
