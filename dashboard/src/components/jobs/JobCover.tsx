import { useState } from 'react';
import { Film, Image as ImageIcon, ListVideo, Music2, Radio } from 'lucide-react';
import type { JobRecord } from '../../api';
import { FadeImg } from '../composer/parts';

const ICONS = { audio: Music2, image: ImageIcon, thumbnail: ImageIcon, live: Radio, best: ListVideo } as const;

/** YouTube covers follow from the video id, so links added in bulk have one before they start. */
export function coverOf(job: Pick<JobRecord, 'thumbnailUrl' | 'url' | 'platform'>): string | null {
  if (job.thumbnailUrl && /^https?:\/\//i.test(job.thumbnailUrl)) return job.thumbnailUrl;
  if (job.platform !== 'youtube') return null;
  const id = /(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})(?:[?&#/]|$)/.exec(job.url)?.[1];
  return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null;
}

/** Cover of a job, or a quiet icon for its kind when there is none (or the site refuses to show it). */
export function JobCover({ job }: { job: JobRecord }) {
  const [broken, setBroken] = useState<string | null>(null);
  const cover = coverOf(job);
  const src = cover !== broken ? cover : null;
  const mode = String(job.options?.mode ?? '');
  const Icon = (job.mediaType === 'audio' ? Music2 : job.mediaType === 'image' ? ImageIcon : ICONS[mode as keyof typeof ICONS]) ?? Film;
  return (
    <span className="job-cover" aria-hidden="true">
      <Icon size={20} strokeWidth={1.6} />
      {src ? <FadeImg key={src} src={src} alt="" onError={() => setBroken(src)} /> : null}
    </span>
  );
}
