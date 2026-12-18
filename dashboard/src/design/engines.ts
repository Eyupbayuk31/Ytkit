import type { EngineVersion } from '../api';

const ENGINE_LABELS: Record<string, string> = {
  yt_dlp: 'yt-dlp',
  yt_dlp_ejs: 'yt-dlp EJS',
  curl_cffi: 'curl_cffi',
  gallery_dl: 'gallery-dl',
  runtimePython: 'Python',
  jsRuntime: 'JS çalışma zamanı',
  deno: 'Deno',
  ffmpeg: 'FFmpeg',
};

export function engineLabel(key: string): string {
  return ENGINE_LABELS[key] ?? key;
}

/** Whether an engine entry is usable: most report `installed`, the JS runtime reports `usable`. */
export function engineOk(e: EngineVersion): boolean {
  return e.installed ?? e.usable ?? Boolean(e.version);
}

/** Short version text for a card ("2.9.9 (stable, …)" → "2.9.9"). */
export function shortVersion(v: string | null | undefined): string {
  if (!v) return '—';
  return v.split(/\s|\(/)[0] || v;
}
