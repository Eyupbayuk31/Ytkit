import type { JobRecord } from '../../api';

/*
 * Turns a job's raw status/stage into what its card shows: progress parts, one plain sentence,
 * the colour of its left edge, and where it stands in the queue. Pure functions, tested alone.
 */

const RUNNING = ['downloading', 'processing', 'recording'];

export const isRunning = (j: JobRecord) => RUNNING.includes(j.status);

const modeOf = (j: JobRecord) => String(j.options?.mode ?? 'video');

/* ── Progress line ───────────────────────────────────────────────────────── */

export interface Part {
  key: 'file' | 'video' | 'audio' | 'finish';
  label: string;
  /** Width of the part relative to the others. */
  grow: number;
  /** 0..1 */
  fill: number;
  live: boolean;
}

/**
 * One line, or video · sound · merge when the two halves come down separately. The halves are only
 * drawn once the service has reported one, so a single-file download never shows empty parts.
 */
export function progressParts(job: JobRecord): Part[] {
  const now = Math.max(0, Math.min(1, (job.progress ?? 0) / 100));
  const done = job.status === 'completed';
  const finishing = job.status === 'processing' || job.stage === 'processing';
  const moving = job.status === 'downloading' && !finishing;
  const split = job.stream != null && modeOf(job) !== 'audio';
  if (!split) {
    return [{ key: 'file', label: 'Dosya', grow: 1, fill: done || finishing ? 1 : now, live: moving || finishing }];
  }
  const onSound = job.stream === 'audio';
  return [
    { key: 'video', label: 'Görüntü', grow: 78, fill: done || finishing || onSound ? 1 : now, live: moving && !onSound },
    { key: 'audio', label: 'Ses', grow: 14, fill: done || finishing ? 1 : onSound ? now : 0, live: moving && onSound },
    { key: 'finish', label: 'Birleştirme', grow: 8, fill: done || finishing ? 1 : 0, live: finishing && !done },
  ];
}

/* ── The sentence under the title ────────────────────────────────────────── */

export function stageText(job: JobRecord): string {
  switch (job.stage) {
    case 'starting':
      return 'Hazırlanıyor';
    case 'updating_engine':
      return 'İndirme motoru güncelleniyor, sonra devam edecek';
    case 'playlist_children':
      return 'Listenin öğeleri iniyor';
    case 'finalizing_recording':
      return 'Kayıt tamamlanıyor';
  }
  if (job.status === 'recording') return 'Yayın kaydediliyor';
  if (job.status === 'processing' || job.stage === 'processing') {
    return modeOf(job) === 'audio' ? 'Sese dönüştürülüyor' : job.stream ? 'Görüntü ve ses birleştiriliyor' : 'Son rötuşlar yapılıyor';
  }
  if (job.stream && modeOf(job) !== 'audio') return job.stream === 'audio' ? 'Ses iniyor' : 'Görüntü iniyor';
  return 'İniyor';
}

/* ── Waiting jobs: why, and until when ───────────────────────────────────── */

export type Tone = 'wait' | 'warn' | 'err';

export interface Waiting {
  tone: Tone;
  text: string;
}

const REASONS: Record<string, string> = {
  network: 'bağlantı koptu',
  rate_limited: 'site çok istek algıladı',
  server: 'site yanıt vermedi',
  extractor_outdated: 'site değişmiş olabilir',
};

/** 42 → "42 sn", 130 → "3 dk", 7300 → "2 sa". Rounded up: never promises too early. */
export function inShort(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 100) return `${s} sn`;
  const m = Math.ceil(s / 60);
  return m < 100 ? `${m} dk` : `${Math.ceil(m / 60)} sa`;
}

function clock(iso: string, now: number): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const day = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const days = Math.round((day(d) - day(new Date(now))) / 86_400_000);
  if (days === 0) return `bugün ${time}`;
  if (days === 1) return `yarın ${time}`;
  return `${d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' })} ${time}`;
}

const cap = (s: string) => s.charAt(0).toLocaleUpperCase('tr-TR') + s.slice(1);

/** Why this job is not moving, or null when it is running or simply next in line. */
export function waitingText(job: JobRecord, now: number, pausedDomains: Array<{ domain: string; remainingSec: number }> = []): Waiting | null {
  if (job.status === 'waiting_retry') {
    const left = job.retryAt ? (new Date(job.retryAt).getTime() - now) / 1000 : 0;
    const reason = REASONS[job.errorCategory ?? ''];
    const when = left > 0 ? `${inShort(left)} sonra yeniden denenecek` : 'Şimdi yeniden deneniyor';
    return { tone: 'warn', text: [cap(when), reason].filter(Boolean).join(' · ') };
  }
  if (job.status === 'scheduled' && job.scheduledAt) return { tone: 'wait', text: `${cap(clock(job.scheduledAt, now))} için zamanlandı` };
  if (job.status === 'needs_auth') return { tone: 'err', text: 'Giriş istiyor. Tarayıcı eklentisiyle sayfanın üzerinden indir.' };
  if (job.stage === 'quiet_hours') return { tone: 'wait', text: 'Sessiz saatler bitince devam edecek' };
  if (job.stage === 'waiting_update') return { tone: 'wait', text: 'İndirme motoru güncelleniyor, birazdan başlayacak' };
  if (job.status === 'paused') return { tone: 'wait', text: job.progress > 0 ? `%${Math.round(job.progress)} yerinde duraklatıldı` : 'Duraklatıldı' };
  if (job.status === 'queued') {
    const host = hostKey(job.url);
    const hit = pausedDomains.find((d) => host === d.domain || host.endsWith(`.${d.domain}`));
    if (hit) return { tone: 'warn', text: `${hit.domain} kısa molada, ${inShort(hit.remainingSec)} sonra başlayacak` };
  }
  return null;
}

function hostKey(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/* ── Order on screen ─────────────────────────────────────────────────────── */

export interface QueueGroups {
  /** Running or just finished, oldest first so cards do not jump when a new one starts. */
  running: JobRecord[];
  /** Next in line, in the order the service will start them. */
  queued: JobRecord[];
  /** Paused, scheduled, waiting for a retry or a sign-in. */
  waiting: JobRecord[];
}

export function groupQueue(jobs: JobRecord[]): QueueGroups {
  const byAge = (a: JobRecord, b: JobRecord) => a.createdAt.localeCompare(b.createdAt);
  // Same rule as the service's _ordered_pending(): priority, then place in the queue.
  const byTurn = (a: JobRecord, b: JobRecord) =>
    (b.priority ?? 0) - (a.priority ?? 0) || (a.queueOrder ?? 0) - (b.queueOrder ?? 0) || a.id.localeCompare(b.id);
  return {
    running: jobs.filter((j) => isRunning(j) || j.status === 'completed').sort(byAge),
    queued: jobs.filter((j) => j.status === 'queued').sort(byTurn),
    waiting: jobs.filter((j) => ['paused', 'scheduled', 'waiting_retry', 'needs_auth'].includes(j.status)).sort(byAge),
  };
}

/** The list the service will have after a manual reorder: priorities level out, places follow `ids`. */
export function applyOrder(jobs: JobRecord[], ids: string[]): JobRecord[] {
  const place = new Map(ids.map((id, i) => [id, i + 1]));
  return jobs.map((j) => (place.has(j.id) ? { ...j, priority: 0, queueOrder: place.get(j.id) } : j));
}
