import { Image as ImageIcon, Play } from 'lucide-react';

/** Button wording for opening a finished download with its default app. */
export function playLabel(mediaType: string | null | undefined): string {
  if (mediaType === 'audio') return 'Dinle';
  if (mediaType === 'image') return 'Aç';
  return 'Oynat';
}

export function PlayIcon({ mediaType, size = 13 }: { mediaType: string | null | undefined; size?: number }) {
  return mediaType === 'image' ? <ImageIcon size={size} /> : <Play size={size} />;
}
