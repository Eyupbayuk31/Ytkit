import { useMemo, useState } from 'react';
import { FolderOpen, RotateCcw, Trash2 } from 'lucide-react';
import { formatBytes, type JobRecord } from '../api';
import { groupByDay } from '../design/days';
import { humanError } from '../design/humanError';
import type { JobActions } from '../components/jobs/JobCard';
import { JobCover } from '../components/jobs/JobCover';
import { platformName } from '../components/QueueRail';
import { Segmented } from '../components/ui';

type HistoryStatus = 'all' | 'completed' | 'failed';

const endedAt = (j: JobRecord) => j.completedAt || j.updatedAt;

/**
 * Developer tab "İndirme geçmişi": every job that ended, also failed and cancelled ones, with bulk
 * actions. A row opens the job's details. Files themselves live in the library next to it.
 */
export function HistoryView({
  jobs,
  statusLabel,
  actions,
  onRetry,
  onRemove,
}: {
  jobs: JobRecord[];
  statusLabel: (status: string) => string;
  actions: JobActions;
  onRetry: (ids: string[]) => void;
  onRemove: (ids: string[], withFiles?: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const [platform, setPlatform] = useState('all');
  const [status, setStatus] = useState<HistoryStatus>('all');
  const [picked, setPicked] = useState<string[]>([]);

  const finished = useMemo(
    () =>
      jobs
        .filter((j) => ['completed', 'failed', 'cancelled'].includes(j.status))
        .sort((a, b) => new Date(endedAt(b)).getTime() - new Date(endedAt(a)).getTime()),
    [jobs],
  );
  const platforms = useMemo(() => [...new Set(finished.map((j) => j.platform))].sort(), [finished]);
  const failed = useMemo(() => finished.filter((j) => j.status === 'failed'), [finished]);
  const completed = finished.filter((j) => j.status === 'completed').length;

  const list = useMemo(() => {
    const q = search.trim().toLocaleLowerCase('tr-TR');
    return finished
      .filter((j) => status === 'all' || (j.status === 'completed') === (status === 'completed'))
      .filter((j) => platform === 'all' || j.platform === platform)
      .filter((j) => !q || [j.title, j.url, j.uploader].some((s) => s?.toLocaleLowerCase('tr-TR').includes(q)));
  }, [finished, status, platform, search]);
  const groups = useMemo(() => groupByDay(list, endedAt), [list]);

  // Rows that left the list (removed, filtered away) are no longer selected.
  const selected = picked.filter((id) => list.some((j) => j.id === id));
  const toggle = (id: string) => setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const run = (work: (ids: string[]) => void) => {
    work(selected);
    setPicked([]);
  };

  return (
    <div className="history">
      <div className="lib-bar">
        <Segmented
          name="history-status"
          size="sm"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'Tümü', hint: finished.length },
            { value: 'completed', label: 'Tamamlanan', hint: completed },
            { value: 'failed', label: 'Yarım kalan', hint: finished.length - completed },
          ]}
        />
        <input className="input input--search" placeholder="Başlık, kanal ya da bağlantı" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Geçmişte ara" />
        {platforms.length > 1 ? (
          <select className="select select--compact" value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Platform">
            <option value="all">Tüm siteler</option>
            {platforms.map((p) => (
              <option key={p} value={p}>
                {platformName(p)}
              </option>
            ))}
          </select>
        ) : null}
        {failed.length > 0 ? (
          <button type="button" className="btn btn-sm" onClick={() => onRetry(failed.map((j) => j.id))}>
            <RotateCcw size={14} /> Başarısızları tekrar dene
          </button>
        ) : null}
      </div>

      {selected.length > 0 ? (
        <div className="bulk-bar" role="toolbar" aria-label="Toplu işlem">
          <span className="bulk-count">{selected.length} seçili</span>
          <button type="button" className="btn btn-sm" onClick={() => run(onRetry)}>
            Yeniden indir
          </button>
          <button type="button" className="btn btn-sm" onClick={() => run((ids) => onRemove(ids))}>
            Kaydı sil
          </button>
          <button type="button" className="btn btn-sm btn-danger" onClick={() => run((ids) => onRemove(ids, true))}>
            Dosyalarıyla sil
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPicked([])}>
            Seçimi temizle
          </button>
        </div>
      ) : null}

      {list.length === 0 ? (
        <div className="lib-none">
          <p>{finished.length === 0 ? 'Henüz biten indirme yok.' : 'Eşleşen kayıt yok.'}</p>
        </div>
      ) : (
        groups.map((g) => (
          <section key={g.label} aria-label={g.label}>
            <h3 className="lib-day">
              {g.label} <span className="lib-total">{g.items.length}</span>
            </h3>
            <ul className="hist-list">
              {g.items.map((job) => (
                <li key={job.id} className="hist-row" data-selected={selected.includes(job.id) || undefined}>
                  <input type="checkbox" checked={selected.includes(job.id)} onChange={() => toggle(job.id)} aria-label={`Seç: ${job.title || job.url}`} />
                  <button type="button" className="hist-open" onClick={() => actions.details(job.id)}>
                    <JobCover job={job} />
                    <span className="hist-text">
                      <span className="hist-title">{job.title || job.url}</span>
                      <span className="hist-meta">
                        {[platformName(job.platform), job.uploader, job.engine, job.totalBytes ? formatBytes(job.totalBytes) : null].filter(Boolean).join(' · ')}
                        {job.status === 'failed' ? <span className="hist-why">{humanError(job.errorCategory)}</span> : null}
                      </span>
                    </span>
                    <State job={job} label={statusLabel(job.status)} />
                    <span className="hist-time">{new Date(endedAt(job)).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</span>
                  </button>
                  <span className="hist-actions">
                    {job.status === 'completed' && job.fileExists !== false ? (
                      <button type="button" className="icon-btn" aria-label="Klasörde göster" title="Klasörde göster" onClick={() => actions.openFolder(job.id)}>
                        <FolderOpen size={15} strokeWidth={1.8} />
                      </button>
                    ) : (
                      <button type="button" className="icon-btn" aria-label="Tekrar dene" title="Tekrar dene" onClick={() => onRetry([job.id])}>
                        <RotateCcw size={15} strokeWidth={1.8} />
                      </button>
                    )}
                    <button type="button" className="icon-btn" data-danger aria-label="Kaydı sil" title="Kaydı sil" onClick={() => onRemove([job.id])}>
                      <Trash2 size={15} strokeWidth={1.8} />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function State({ job, label }: { job: JobRecord; label: string }) {
  if (job.status === 'completed' && job.fileExists === false) return <span className="pill warn">Dosya yok</span>;
  if (job.watermarkWarning) return <span className="pill warn">Filigranlı</span>;
  return <span className={`pill ${job.status === 'completed' ? 'ok' : job.status === 'failed' ? 'err' : ''}`}>{label}</span>;
}
