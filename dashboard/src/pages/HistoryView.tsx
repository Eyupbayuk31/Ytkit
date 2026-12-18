import { useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { FolderOpen, Image as ImageIcon, Play, RotateCcw, Trash2 } from 'lucide-react';
import { formatBytes, type JobRecord } from '../api';
import type { TranslationKey } from '../i18n';
import { DoneCheck, rowVariants } from '../components/motionKit';
import { platformName } from '../components/QueueRail';
import { Segmented } from '../components/ui';
import { DevOnly } from '../design/mode';

type HistoryStatus = 'all' | 'completed' | 'failed';

/** Relative day bucket used to group the list. */
function dayGroup(iso: string | null | undefined): string {
  if (!iso) return 'Tarihsiz';
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(d)) / 86_400_000);
  if (days <= 0) return 'Bugün';
  if (days === 1) return 'Dün';
  if (days < 7) return 'Bu hafta';
  const now = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'Bu ay';
  return d.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' });
}

/** Button wording for opening a finished download with its default app. */
export function playLabel(mediaType: string | null | undefined): string {
  if (mediaType === 'audio') return 'Dinle';
  if (mediaType === 'image') return 'Aç';
  return 'Oynat';
}

export function PlayIcon({ mediaType }: { mediaType: string | null | undefined }) {
  return mediaType === 'image' ? <ImageIcon size={13} /> : <Play size={13} />;
}

/**
 * "Son indirilenler": the Library tab that replaced the separate History page.
 * Simple mode lists finished downloads; failed ones live in the Queue. Developer mode adds the
 * status filter (incl. failed/cancelled), bulk selection and the engine column.
 */
export function HistoryView({
  jobs,
  developer,
  statusLabel,
  tr,
  onOpenFile,
  onOpenFolder,
  onRetry,
  onDelete,
  onBulk,
  onRetryFailed,
}: {
  jobs: JobRecord[];
  developer: boolean;
  statusLabel: (status: string) => string;
  tr: (key: TranslationKey) => string;
  onOpenFile: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onRetry: (id: string) => void;
  onDelete: (id: string) => void;
  onBulk: (ids: string[], action: 'retry' | 'delete' | 'delete_with_files') => Promise<void>;
  onRetryFailed: () => void;
}) {
  const reduce = useReducedMotion();
  const rows = rowVariants(reduce);
  const [search, setSearch] = useState('');
  const [platform, setPlatform] = useState('all');
  const [status, setStatus] = useState<HistoryStatus>(developer ? 'all' : 'completed');
  const [selected, setSelected] = useState<string[]>([]);
  const effectiveStatus: HistoryStatus = developer ? status : 'completed';

  const finished = useMemo(() => jobs.filter((j) => ['completed', 'failed', 'cancelled'].includes(j.status)), [jobs]);
  const platforms = useMemo(() => Array.from(new Set(finished.map((j) => j.platform))).sort(), [finished]);
  const counts = useMemo(
    () => ({
      all: finished.length,
      completed: finished.filter((j) => j.status === 'completed').length,
      failed: finished.filter((j) => j.status !== 'completed').length,
    }),
    [finished],
  );

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = finished
      .filter((j) => (effectiveStatus === 'all' ? true : effectiveStatus === 'completed' ? j.status === 'completed' : j.status !== 'completed'))
      .filter((j) => (platform === 'all' ? true : j.platform === platform))
      .filter(
        (j) =>
          !q || (j.title || '').toLowerCase().includes(q) || j.url.toLowerCase().includes(q) || (j.uploader || '').toLowerCase().includes(q),
      )
      .sort((a, b) => new Date(b.completedAt || b.updatedAt).getTime() - new Date(a.completedAt || a.updatedAt).getTime());
    const out: Array<{ label: string; jobs: JobRecord[] }> = [];
    for (const job of list) {
      const label = dayGroup(job.completedAt || job.updatedAt);
      const last = out[out.length - 1];
      if (last && last.label === label) last.jobs.push(job);
      else out.push({ label, jobs: [job] });
    }
    return out;
  }, [finished, effectiveStatus, platform, search]);

  const total = groups.reduce((n, g) => n + g.jobs.length, 0);
  const toggle = (id: string) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const bulk = async (action: 'retry' | 'delete' | 'delete_with_files') => {
    await onBulk(selected, action);
    setSelected([]);
  };

  let i = 0;
  return (
    <div className="history-view">
      <div className="history-toolbar">
        <DevOnly>
          <Segmented
            name="history-status"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: 'Tümü', hint: counts.all },
              { value: 'completed', label: 'Tamamlanan', hint: counts.completed },
              { value: 'failed', label: 'Başarısız', hint: counts.failed },
            ]}
          />
        </DevOnly>
        <div className="filters-row">
          <input
            className="input input--search"
            placeholder={tr('history.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Son indirilenlerde ara"
          />
          {platforms.length > 1 ? (
            <select className="select select--compact" value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Platform">
              <option value="all">{tr('history.all')}</option>
              {platforms.map((p) => (
                <option key={p} value={p}>
                  {platformName(p)}
                </option>
              ))}
            </select>
          ) : null}
          <DevOnly>
            {counts.failed > 0 ? (
              <button type="button" className="btn btn-sm" onClick={onRetryFailed}>
                <RotateCcw size={14} /> Başarısızları tekrar dene
              </button>
            ) : null}
          </DevOnly>
        </div>
      </div>

      {developer && selected.length > 0 ? (
        <div className="bulk-bar" role="toolbar" aria-label="Toplu işlem">
          <span className="bulk-count">{selected.length} seçili</span>
          <button type="button" className="btn btn-sm" onClick={() => void bulk('retry')}>
            {tr('action.retry')}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void bulk('delete')}>
            {tr('history.delete')}
          </button>
          <button type="button" className="btn btn-sm btn-danger" onClick={() => void bulk('delete_with_files')}>
            Dosyayla sil (Çöp)
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelected([])}>
            {tr('queue.clear')}
          </button>
        </div>
      ) : null}

      {total === 0 ? (
        <div className="empty-state">
          {finished.length === 0 ? 'Henüz biten indirme yok. İlk indirmen bittiğinde burada görünür.' : tr('history.empty')}
        </div>
      ) : (
        <motion.div className="job-list" key={`${effectiveStatus}-${platform}`}>
          <AnimatePresence mode="popLayout">
            {groups.flatMap((group) => [
              <motion.div
                key={`g-${group.label}`}
                layout={!reduce}
                className="group-heading"
                custom={i++}
                variants={rows}
                initial="hidden"
                animate="show"
                exit="exit"
              >
                {group.label} <span className="group-count">{group.jobs.length}</span>
              </motion.div>,
              ...group.jobs.map((job) => (
                <motion.article
                  key={job.id}
                  layout={!reduce}
                  custom={i++}
                  variants={rows}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  className="job-row"
                >
                  <div className="job-top">
                    <div className="job-main">
                      <div className="job-title job-title-row">
                        {developer ? (
                          <input
                            type="checkbox"
                            checked={selected.includes(job.id)}
                            onChange={() => toggle(job.id)}
                            aria-label={tr('history.select')}
                          />
                        ) : null}
                        <span className="job-title-text">{job.title || job.url}</span>
                      </div>
                      <div className="job-meta">
                        <span className="pill">{platformName(job.platform)}</span>
                        {developer && job.engine ? <span className="pill">Motor: {job.engine}</span> : null}
                        <span className={`pill ${job.status === 'completed' ? 'ok' : 'err'}`}>
                          {job.status === 'completed' ? <DoneCheck size={14} /> : null}
                          {statusLabel(job.status)}
                        </span>
                        {job.status === 'completed' && job.fileExists === false ? (
                          <span className="pill warn">{tr('history.missing')}</span>
                        ) : null}
                        {job.watermarkWarning ? <span className="pill warn">{tr('history.mark')}</span> : null}
                        {job.totalBytes ? <span className="mono-metric">{formatBytes(job.totalBytes)}</span> : null}
                        <span className="mono-metric">
                          {new Date(job.completedAt || job.updatedAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      {developer && job.error ? <div className="job-error mono-metric">{job.error}</div> : null}
                    </div>
                    <div className="btn-row">
                      {job.status === 'completed' && job.fileExists !== false ? (
                        <>
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpenFile(job.id)}>
                            <PlayIcon mediaType={job.mediaType} /> {playLabel(job.mediaType)}
                          </button>
                          <button type="button" className="btn btn-sm" onClick={() => onOpenFolder(job.id)}>
                            <FolderOpen size={13} /> Klasör
                          </button>
                        </>
                      ) : null}
                      <button type="button" className="btn btn-sm" onClick={() => onRetry(job.id)}>
                        <RotateCcw size={13} /> Tekrar indir
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-icon"
                        onClick={() => onDelete(job.id)}
                        aria-label={tr('history.delete')}
                        title={tr('history.delete')}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </motion.article>
              )),
            ])}
          </AnimatePresence>
        </motion.div>
      )}
    </div>
  );
}
