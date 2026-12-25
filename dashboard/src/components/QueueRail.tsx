import { useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowUpRight, FolderOpen, Play } from 'lucide-react';
import { formatBytes, type HealthResponse, type JobRecord } from '../api';
import { AnimatedNumber, EASE_OUT } from './motionKit';
import { JobCover } from './jobs/JobCover';

/*
 * Right column of the queue page on wide screens: live, data-backed context instead of empty space.
 * - Last 24 hours: one bar per hour of completed downloads (bars grow in, staggered; scaleY only).
 * - Recent downloads: the latest finished files, click to reveal in Explorer.
 * - Platform health: status per platform; a soft ring breathes on healthy ones.
 */

const PLATFORM_NAMES: Record<string, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  x: 'X',
  twitter: 'X',
  soundcloud: 'SoundCloud',
  vimeo: 'Vimeo',
  reddit: 'Reddit',
  twitch: 'Twitch',
  facebook: 'Facebook',
};

export const platformName = (p?: string | null) => (p ? PLATFORM_NAMES[p.toLowerCase()] ?? p.charAt(0).toUpperCase() + p.slice(1) : 'Web');

export function timeAgo(iso?: string | null): string {
  if (!iso) return '';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'az önce';
  if (diff < 3600) return `${Math.floor(diff / 60)} dk önce`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} sa önce`;
  if (diff < 172800) return 'dün';
  const days = Math.floor(diff / 86400);
  if (days < 30) return `${days} gün önce`;
  if (days < 365) return `${Math.floor(days / 30)} ay önce`;
  return `${Math.floor(days / 365)} yıl önce`;
}

const HEALTH_LABEL: Record<string, string> = { green: 'Çalışıyor', yellow: 'Yavaş', red: 'Sorunlu', unknown: 'Bekleniyor' };

export function QueueRail({
  jobs,
  health,
  onOpenFolder,
  onOpenFile,
  onShowPlatforms,
  onShowHistory,
}: {
  jobs: JobRecord[];
  health: HealthResponse | null;
  onOpenFolder: (jobId: string) => void;
  onOpenFile: (jobId: string) => void;
  /** Missing in simple mode: platform status is developer detail; real trouble shows as a notice. */
  onShowPlatforms?: () => void;
  onShowHistory: () => void;
}) {
  const reduce = useReducedMotion();
  const completed = useMemo(
    () =>
      jobs
        .filter((j) => j.status === 'completed' && j.completedAt)
        .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '')),
    [jobs],
  );

  // 24 hourly buckets ending with the current hour.
  const hours = useMemo(() => {
    const now = new Date();
    now.setMinutes(0, 0, 0);
    const start = now.getTime() - 23 * 3600_000;
    const buckets = Array.from({ length: 24 }, (_, i) => ({ t: start + i * 3600_000, n: 0, bytes: 0 }));
    for (const j of completed) {
      const t = new Date(j.completedAt as string).getTime();
      const idx = Math.floor((t - start) / 3600_000);
      if (idx >= 0 && idx < 24) {
        buckets[idx].n += 1;
        buckets[idx].bytes += j.totalBytes ?? 0;
      }
    }
    return buckets;
  }, [completed]);
  const total24 = hours.reduce((s, h) => s + h.n, 0);
  const max = Math.max(1, ...hours.map((h) => h.n));
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover != null ? hours[hover] : null;

  const platforms = Object.entries(health?.platforms ?? {}).slice(0, 8);
  const recent = completed.slice(0, 5);

  const card = (i: number) =>
    reduce
      ? { initial: { opacity: 0 }, animate: { opacity: 1 } }
      : {
          initial: { opacity: 0, y: 14 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.4, ease: EASE_OUT, delay: 0.12 + i * 0.07 },
        };

  return (
    <aside className="queue-rail" aria-label="Özet">
      <motion.section className="rail-card" {...card(0)}>
        <header className="rail-head">
          <span className="rail-title">Son 24 saat</span>
          <span className="rail-figure">
            <AnimatedNumber value={total24} />
            <span className="rail-figure-unit">indirme</span>
          </span>
        </header>
        {total24 === 0 ? (
          <p className="rail-empty">İndirdiklerin burada saat saat görünecek.</p>
        ) : (
          <>
            <div className="rail-bars" onMouseLeave={() => setHover(null)} role="img" aria-label={`Son 24 saatte ${total24} indirme`}>
              {hours.map((h, i) => (
                <div key={h.t} className="rail-bar-hit" onMouseEnter={() => setHover(i)} data-active={hover === i || undefined}>
                  <motion.span
                    className="rail-bar"
                    data-now={i === 23 || undefined}
                    data-empty={h.n === 0 || undefined}
                    initial={reduce ? false : { scaleY: 0 }}
                    animate={{ scaleY: h.n === 0 ? 0.06 : 0.12 + (h.n / max) * 0.88 }}
                    transition={reduce ? { duration: 0 } : { duration: 0.55, ease: EASE_OUT, delay: 0.25 + i * 0.018 }}
                  />
                </div>
              ))}
            </div>
            <div className="rail-bars-foot">
              {shown ? (
                <span>
                  {new Date(shown.t).getHours().toString().padStart(2, '0')}:00 · {shown.n} indirme
                  {shown.bytes ? ` · ${formatBytes(shown.bytes)}` : ''}
                </span>
              ) : (
                <>
                  <span>24 sa önce</span>
                  <span>şimdi</span>
                </>
              )}
            </div>
          </>
        )}
      </motion.section>

      <motion.section className="rail-card" {...card(1)}>
        <header className="rail-head">
          <span className="rail-title">Son indirilenler</span>
          {completed.length > 0 ? (
            <button type="button" className="rail-link" onClick={onShowHistory}>
              Tümü <ArrowUpRight size={12} strokeWidth={2} />
            </button>
          ) : null}
        </header>
        {recent.length === 0 ? (
          <p className="rail-empty">İlk indirmen burada belirecek.</p>
        ) : (
          <ul className="rail-recent">
            {recent.map((j, i) => (
              <motion.li
                key={j.id}
                initial={reduce ? { opacity: 0 } : { opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.32, ease: EASE_OUT, delay: 0.22 + i * 0.05 }}
              >
                <div className="rail-recent-row">
                <button type="button" className="rail-recent-item" onClick={() => onOpenFile(j.id)} title={j.mediaType === 'audio' ? 'Dinle' : j.mediaType === 'image' ? 'Aç' : 'Oynat'}>
                  <JobCover job={j} />
                  <span className="rail-recent-text">
                    <span className="rail-recent-title">{j.title || j.url}</span>
                    <span className="rail-recent-meta">
                      {platformName(j.platform)}
                      {j.totalBytes ? ` · ${formatBytes(j.totalBytes)}` : ''} · {timeAgo(j.completedAt)}
                    </span>
                  </span>
                  <Play className="rail-recent-icon" size={14} strokeWidth={1.8} />
                </button>
                <button type="button" className="rail-recent-folder" onClick={() => onOpenFolder(j.id)} title="Klasörde göster" aria-label="Klasörde göster">
                  <FolderOpen size={14} strokeWidth={1.8} />
                </button>
                </div>
              </motion.li>
            ))}
          </ul>
        )}
      </motion.section>

      {onShowPlatforms && platforms.length > 0 ? (
        <motion.section className="rail-card" {...card(2)}>
          <header className="rail-head">
            <span className="rail-title">Platform durumu</span>
            <button type="button" className="rail-link" onClick={onShowPlatforms}>
              Ayrıntı <ArrowUpRight size={12} strokeWidth={2} />
            </button>
          </header>
          <ul className="rail-health">
            {platforms.map(([key, item]) => (
              <li key={key} title={item.message ?? undefined}>
                <span className="rail-health-dot" data-status={item.status}>
                  {item.status === 'green' && !reduce ? <span className="rail-health-ring" /> : null}
                </span>
                <span className="rail-health-name">{platformName(key)}</span>
                <span className="rail-health-state">{HEALTH_LABEL[item.status] ?? item.status}</span>
              </li>
            ))}
          </ul>
        </motion.section>
      ) : null}
    </aside>
  );
}
