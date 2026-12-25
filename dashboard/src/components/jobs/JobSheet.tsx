import { useState } from 'react';
import { Check, Copy, ExternalLink, FolderOpen, RotateCcw, X } from 'lucide-react';
import { formatBytes, STATUS_LABELS, type JobRecord } from '../../api';
import { humanError } from '../../design/humanError';
import { Fact } from '../Fact';
import { Overlay } from '../Overlay';
import { PlayIcon, playLabel } from '../playLabel';
import { platformName } from '../QueueRail';
import { coverOf, JobCover } from './JobCover';

const SOURCES: Record<string, string> = {
  panel: 'Panel',
  extension: 'Tarayıcı eklentisi',
  clipboard: 'Pano',
  subscription: 'Abonelik',
  cli: 'Komut satırı',
  import: 'İçe aktarma',
  api: 'API',
};

const at = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : null;

/** Text for a bug report: everything that explains the failure, nothing about the computer. */
export function errorReport(job: JobRecord): string {
  return [
    `Bağlantı: ${job.url}`,
    `Platform: ${job.platform}`,
    `Hata türü: ${job.errorCategory ?? 'bilinmiyor'}`,
    ...job.engineAttempts.map((a) => `${a.engine}: ${a.ok ? 'başarılı' : a.error ?? 'başarısız'}`),
    job.error ? `Hata: ${job.error}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Developer view of one job: what was asked, what each engine did, and why it stopped. */
export function JobSheet({
  job,
  onClose,
  onRetry,
  onOpenFile,
  onOpenFolder,
}: {
  job: JobRecord | null;
  onClose: () => void;
  onRetry: (id: string) => void;
  onOpenFile: (id: string) => void;
  onOpenFolder: (id: string) => void;
}) {
  return (
    <Overlay side open={job !== null} onClose={onClose} label="İndirme ayrıntıları">
      {job ? (
        <div className="sheet-layout">
          <header className="sheet-head">
            <span className="sheet-title">İndirme ayrıntıları</span>
            <span className="sheet-gap" />
            <button type="button" className="icon-btn" data-autofocus aria-label="Kapat" title="Kapat (Esc)" onClick={onClose}>
              <X size={17} />
            </button>
          </header>
          <div className="sheet-body">
            {coverOf(job) ? (
              <div className="item-stage">
                <JobCover key={job.id} job={job} />
              </div>
            ) : null}
            <h2 className="item-title">{job.title || job.url}</h2>
            <p className="item-by">{[job.uploader, platformName(job.platform)].filter(Boolean).join(' · ')}</p>

            <div className="item-actions">
              {job.status === 'completed' && job.fileExists !== false ? (
                <>
                  <button type="button" className="btn btn-primary" onClick={() => onOpenFile(job.id)}>
                    <PlayIcon mediaType={job.mediaType} size={15} /> {playLabel(job.mediaType)}
                  </button>
                  <button type="button" className="btn" onClick={() => onOpenFolder(job.id)}>
                    <FolderOpen size={15} /> Klasörde göster
                  </button>
                </>
              ) : null}
              {['failed', 'cancelled', 'completed'].includes(job.status) ? (
                <button type="button" className={job.status === 'failed' ? 'btn btn-primary' : 'btn'} onClick={() => onRetry(job.id)}>
                  <RotateCcw size={15} /> {job.status === 'completed' ? 'Yeniden indir' : 'Tekrar dene'}
                </button>
              ) : null}
            </div>

            {job.error ? <Problem job={job} /> : null}

            {job.engineAttempts.length > 0 ? (
              <section className="sheet-part">
                <h3>Motor denemeleri</h3>
                <ol className="attempts">
                  {job.engineAttempts.map((a, i) => (
                    <li key={i} data-ok={a.ok || undefined}>
                      <span className="attempt-name">{a.engine}</span>
                      <span className="attempt-result">{a.ok ? 'başarılı' : a.error ?? 'başarısız'}</span>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}

            <dl className="facts">
              <Fact name="Durum">{STATUS_LABELS[job.status] ?? job.status}</Fact>
              <Fact name="Motor">{job.engine}</Fact>
              <Fact name="Boyut">{formatBytes(job.totalBytes)}</Fact>
              <Fact name="Deneme">{job.attempts && job.attempts > 1 ? job.attempts : null}</Fact>
              <Fact name="Nereden">{job.source ? SOURCES[job.source] ?? job.source : null}</Fact>
              <Fact name="Kural">{job.appliedRule}</Fact>
              <Fact name="Eklendi">{at(job.createdAt)}</Fact>
              <Fact name="Bitti">{at(job.completedAt)}</Fact>
              <Fact name="Dosya" long>
                {job.outputPath}
              </Fact>
              <Fact name="Seçenekler" long>
                {optionList(job.options)}
              </Fact>
              <Fact name="İş" long>
                {job.id}
              </Fact>
            </dl>

            {/^https?:/i.test(job.url) ? (
              <footer className="item-foot">
                <a className="btn btn-sm btn-ghost" href={job.url} target="_blank" rel="noreferrer noopener">
                  <ExternalLink size={14} /> Kaynağı aç
                </a>
              </footer>
            ) : null}
          </div>
        </div>
      ) : null}
    </Overlay>
  );
}

/** Only what was chosen: empty and switched-off options say nothing. */
export function optionList(options: Record<string, unknown> | undefined): string {
  return Object.entries(options ?? {})
    .filter(([, v]) => v != null && v !== false && v !== '' && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join('\n');
}

function Problem({ job }: { job: JobRecord }) {
  const [copied, setCopied] = useState(false);
  return (
    <section className="sheet-part problem">
      <p className="problem-plain">{humanError(job.errorCategory)}</p>
      <pre className="problem-raw">{job.error}</pre>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          void navigator.clipboard?.writeText(errorReport(job)).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
          });
        }}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Kopyalandı' : 'Bu hatayı kopyala'}
      </button>
    </section>
  );
}
