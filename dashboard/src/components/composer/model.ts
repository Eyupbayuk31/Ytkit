import {
  formatDuration,
  parseTimecode,
  type DownloadOptionsInput,
  type MediaFormat,
  type MediaInfo,
  type UserSettings,
} from '../../api';

/*
 * What the inspection card offers and what it sends. Pure functions only: the components draw
 * these results, so the rules (default quality, sizes, blockers, request body) can be tested alone.
 */

export type Tab = 'live' | 'video' | 'audio' | 'image' | 'thumbnail' | 'subtitle' | 'clip' | 'list';

export const TAB_LABELS: Record<Tab, string> = {
  live: 'Canlı yayın',
  video: 'Video',
  audio: 'Ses',
  image: 'Görsel',
  thumbnail: 'Kapak',
  subtitle: 'Altyazı',
  clip: 'Klip',
  list: 'Liste',
};

type AudioFormat = NonNullable<DownloadOptionsInput['audioFormat']>;

export const AUDIO_CHOICES: Array<{ key: string; label: string; format: AudioFormat; bitrate: number }> = [
  { key: 'mp3-320', label: 'MP3 320', format: 'mp3', bitrate: 320 },
  { key: 'mp3-192', label: 'MP3 192', format: 'mp3', bitrate: 192 },
  { key: 'mp3-128', label: 'MP3 128', format: 'mp3', bitrate: 128 },
  { key: 'm4a', label: 'M4A', format: 'm4a', bitrate: 256 },
  { key: 'opus', label: 'Opus', format: 'opus', bitrate: 160 },
  { key: 'flac', label: 'FLAC', format: 'flac', bitrate: 320 },
  { key: 'wav', label: 'WAV', format: 'wav', bitrate: 320 },
];

export interface Choices {
  /** 'best' or a rung key. */
  rung: string;
  container: 'mp4' | 'mkv' | 'webm';
  codec: 'compatible' | 'best';
  audioKey: string;
  imageFormat: 'original' | 'jpg' | 'png' | 'webp';
  items: number[];
  subs: string[];
  embedSubs: boolean;
  autoSubs: boolean;
  subFormat: 'srt' | 'vtt' | 'ass';
  clipStart: string;
  clipEnd: string;
  splitChapters: boolean;
  chapters: number[];
  audioNormalize: boolean;
  trimSilence: boolean;
  squareThumbnail: boolean;
  sponsor: 'none' | 'remove' | 'mark';
  playlistRange: string;
  liveFromStart: boolean;
}

/* ── Quality ladder ──────────────────────────────────────────────────────── */

export interface Rung {
  key: string;
  /** Familiar name of the resolution: 2160 for "4K", 1080, 720 … */
  tier: number;
  label: string;
  fast: boolean;
  hdr: boolean;
  codec: string;
  bytes: number | null;
  format: MediaFormat;
}

const TIERS = [144, 240, 360, 480, 540, 720, 1080, 1440, 2160, 4320];

/**
 * The resolution people know a format by. Height alone misleads: a vertical 1080×1920 clip is
 * "1080p", and so is a 1920×804 cinema crop.
 */
export function tierOf(f: Pick<MediaFormat, 'width' | 'height'>): number {
  if (!f.height) return 0;
  if (!f.width) return f.height;
  const size = Math.max(Math.min(f.width, f.height), Math.round((Math.max(f.width, f.height) * 9) / 16));
  return TIERS.find((t) => Math.abs(size - t) / t < 0.06) ?? size;
}

export function tierLabel(tier: number): string {
  if (tier === 4320) return '8K';
  if (tier === 2160) return '4K';
  return `${tier}p`;
}

export function codecName(vcodec: string | null): string {
  const v = (vcodec ?? '').toLowerCase();
  if (v.startsWith('avc') || v.startsWith('h264')) return 'H.264';
  if (v.startsWith('av01') || v.startsWith('av1')) return 'AV1';
  if (v.startsWith('vp9') || v.startsWith('vp09')) return 'VP9';
  if (v.startsWith('hev') || v.startsWith('hvc') || v.startsWith('h265')) return 'HEVC';
  return '';
}

/**
 * Best first. One rung per resolution, frame rate and HDR; within a rung the codec preference
 * decides, then the larger file. `simple` keeps one rung per resolution (smooth, not HDR) and
 * leaves out the tiny ones, so the choice stays readable.
 */
export function ladder(formats: MediaFormat[], codec: Choices['codec'], simple: boolean): Rung[] {
  const byKey = new Map<string, Rung>();
  for (const f of formats) {
    if (!f.hasVideo) continue;
    const tier = tierOf(f);
    const fast = (f.fps ?? 0) >= 50;
    const key = tier ? `${tier}${fast ? '-60' : ''}${f.hdr ? '-hdr' : ''}` : f.label;
    const rung: Rung = {
      key,
      tier,
      label: tier ? tierLabel(tier) : f.label,
      fast,
      hdr: f.hdr,
      codec: codecName(f.vcodec),
      bytes: f.filesizeApprox,
      format: f,
    };
    const prev = byKey.get(key);
    const fits = (r: Rung) => Number(!r.format.watermarked) * 2 + Number(r.format.codecGroup === codec);
    if (!prev || fits(rung) > fits(prev) || (fits(rung) === fits(prev) && (rung.bytes ?? 0) > (prev.bytes ?? 0))) {
      byKey.set(key, rung);
    }
  }
  const all = [...byKey.values()].sort((a, b) => b.tier - a.tier || Number(b.hdr) - Number(a.hdr) || Number(b.fast) - Number(a.fast));
  if (!simple) return all;

  const perTier = new Map<string, Rung>();
  for (const r of all) {
    const id = r.tier ? String(r.tier) : r.key;
    const prev = perTier.get(id);
    const rank = (x: Rung) => Number(!x.hdr) * 2 + Number(x.fast);
    if (!prev || rank(r) > rank(prev)) perTier.set(id, r);
  }
  const rungs = [...perTier.values()];
  const readable = rungs.filter((r) => r.tier === 0 || r.tier >= 360);
  return readable.length ? readable : rungs;
}

/** The rung for a saved quality ("1080p"): exact, else the closest one below it, else the best. */
export function rungForQuality(rungs: Rung[], quality: string): string {
  const wanted = Number(/^(\d+)p$/.exec(quality)?.[1] ?? 0);
  if (!wanted) return 'best';
  const top = Math.max(0, ...rungs.map((r) => r.tier));
  if (top && top <= wanted) return 'best';
  return rungs.find((r) => r.tier > 0 && r.tier <= wanted)?.key ?? 'best';
}

export function selectedRung(rungs: Rung[], key: string): Rung | null {
  return rungs.find((r) => r.key === key) ?? null;
}

/* ── What this content can be downloaded as ──────────────────────────────── */

/** The auth-required reply from /api/info is partial (no lists); fill every field the UI reads. */
export function normalizeInfo(raw: Partial<MediaInfo>, url: string): MediaInfo {
  return {
    url: raw.url ?? url,
    platform: raw.platform ?? 'generic',
    engine: raw.engine ?? '—',
    mediaType: raw.mediaType ?? 'video',
    title: raw.title ?? url,
    uploader: raw.uploader ?? null,
    uploadDate: raw.uploadDate ?? null,
    duration: raw.duration ?? null,
    thumbnails: raw.thumbnails ?? [],
    formats: raw.formats ?? [],
    audioFormats: raw.audioFormats ?? [],
    subtitles: raw.subtitles ?? [],
    chapters: raw.chapters ?? [],
    items: raw.items ?? [],
    requiresAuth: raw.requiresAuth ?? false,
    authReason: raw.authReason ?? null,
    domain: raw.domain ?? null,
    watermarkWarning: raw.watermarkWarning ?? null,
    liveStatus: raw.liveStatus ?? 'none',
    releaseTimestamp: raw.releaseTimestamp ?? null,
  };
}

const isLive = (info: MediaInfo) => info.liveStatus === 'is_live' || info.liveStatus === 'is_upcoming';

export function tabsFor(info: MediaInfo): Tab[] {
  // A running or upcoming broadcast has no finished file: recording is the only thing that makes sense.
  if (isLive(info)) return info.thumbnails.length > 0 ? ['live', 'thumbnail'] : ['live'];
  const hasVideo = info.formats.some((f) => f.hasVideo) || info.mediaType === 'video';
  const hasImage = info.mediaType === 'image' || info.mediaType === 'mixed' || info.items.some((i) => i.mediaType === 'image');
  const out: Tab[] = [];
  if (hasVideo) out.push('video');
  if (hasVideo || info.mediaType === 'audio' || info.audioFormats.length > 0) out.push('audio');
  if (hasImage) out.push('image');
  if (info.mediaType === 'playlist' || (info.items.length > 1 && !hasImage)) out.push('list');
  if (hasVideo && info.duration && info.mediaType === 'video') out.push('clip');
  if (info.subtitles.length > 0) out.push('subtitle');
  if (info.thumbnails.length > 0) out.push('thumbnail');
  return out.length ? out : ['video'];
}

export function bestThumbnail(info: MediaInfo): string | null {
  const area = (t: { width: number | null; height: number | null }) => (t.width ?? 0) * (t.height ?? 0);
  const sorted = [...info.thumbnails].sort((a, b) => area(b) - area(a));
  return sorted[0]?.url ?? info.items.find((i) => i.thumbnail)?.thumbnail ?? null;
}

/* ── Defaults from Settings ──────────────────────────────────────────────── */

function presetFor(info: MediaInfo, settings: UserSettings | null): Record<string, unknown> {
  return (settings?.presets?.[info.platform] ?? {}) as Record<string, unknown>;
}

export function defaultTab(info: MediaInfo, settings: UserSettings | null): Tab {
  const available = tabsFor(info);
  const mode = String(presetFor(info, settings).mode ?? '');
  const wanted = available.find((t) => t === mode && (t === 'audio' || t === 'image' || t === 'video'));
  return available[0] === 'live' ? 'live' : wanted ?? available[0];
}

export function defaultChoices(info: MediaInfo, settings: UserSettings | null, simple: boolean): Choices {
  const preset = presetFor(info, settings);
  const codec = (preset.codecPreference as Choices['codec']) ?? 'compatible';
  const audioFormat = String(preset.audioFormat ?? 'mp3');
  const bitrate = Number(preset.audioBitrate ?? 320);
  const ownSubs = info.subtitles.filter((s) => !s.auto);
  const sub = ownSubs.find((s) => s.lang.startsWith('tr')) ?? ownSubs[0];
  return {
    rung: rungForQuality(ladder(info.formats, codec, simple), String(preset.quality ?? 'best')),
    container: (preset.container as Choices['container']) ?? 'mp4',
    codec,
    audioKey: AUDIO_CHOICES.find((c) => c.format === audioFormat && (audioFormat !== 'mp3' || c.bitrate === bitrate))?.key ?? 'mp3-320',
    imageFormat: (preset.imageFormat as Choices['imageFormat']) ?? 'original',
    items: info.items.map((i) => i.index),
    subs: sub ? [sub.lang] : [],
    embedSubs: false,
    autoSubs: false,
    subFormat: 'srt',
    clipStart: '',
    clipEnd: '',
    splitChapters: false,
    chapters: [],
    audioNormalize: false,
    trimSilence: false,
    squareThumbnail: false,
    sponsor: info.platform === 'youtube' && settings?.sponsorblock?.sponsor === 'auto' ? 'remove' : 'none',
    playlistRange: '',
    liveFromStart: false,
  };
}

/* ── Request body ────────────────────────────────────────────────────────── */

export const hasManyItems = (info: MediaInfo) => info.items.length > 1;
export const PICKS_ITEMS: Tab[] = ['image', 'list', 'video', 'audio'];

export function audioChoice(c: Choices) {
  return AUDIO_CHOICES.find((a) => a.key === c.audioKey) ?? AUDIO_CHOICES[0];
}

export function buildOptions(
  tab: Tab,
  c: Choices,
  info: MediaInfo,
  rungs: Rung[],
): { options: DownloadOptionsInput; items: number[] | null } {
  const partial = hasManyItems(info) && c.items.length > 0 && c.items.length < info.items.length;
  const items = partial ? [...c.items].sort((a, b) => a - b) : null;
  const rung = selectedRung(rungs, c.rung);
  const audio = audioChoice(c);
  const base = {
    container: c.container,
    codecPreference: c.codec,
    audioFormat: audio.format,
    audioBitrate: audio.bitrate,
    imageFormat: c.imageFormat,
    // Only offered (and only meaningful) for whole YouTube videos and audio.
    sponsorblockAction: tab === 'video' || tab === 'audio' ? c.sponsor : ('none' as const),
  };
  const picture = { quality: rung?.format.height ? `${rung.format.height}p` : 'best', formatId: rung?.format.formatId ?? null };
  const chapters = { splitChapters: c.splitChapters, selectedChapters: c.chapters.length > 0 ? c.chapters : undefined };

  switch (tab) {
    case 'live':
      return {
        options: { ...base, mode: 'live', liveFromStart: c.liveFromStart, waitForStart: info.liveStatus === 'is_upcoming' },
        items: null,
      };
    case 'video':
      return {
        options: {
          ...base,
          ...picture,
          ...chapters,
          mode: 'video',
          subtitles: c.embedSubs ? c.subs : [],
          autoSubtitles: c.autoSubs,
          subtitleFormat: c.subFormat,
          embedSubtitles: c.embedSubs && c.subs.length > 0,
        },
        items,
      };
    case 'audio':
      return {
        options: {
          ...base,
          ...chapters,
          mode: 'audio',
          audioNormalize: c.audioNormalize,
          trimSilence: c.trimSilence,
          squareThumbnail: c.squareThumbnail,
        },
        items,
      };
    case 'image':
      return { options: { ...base, mode: 'image' }, items };
    case 'thumbnail':
      return { options: { ...base, mode: 'thumbnail', squareThumbnail: c.squareThumbnail }, items: null };
    case 'subtitle':
      return {
        options: { ...base, mode: 'subtitle', subtitles: c.subs, autoSubtitles: c.autoSubs, subtitleFormat: c.subFormat },
        items: null,
      };
    case 'clip':
      return {
        options: { ...base, ...picture, mode: 'clip', clipStart: parseTimecode(c.clipStart), clipEnd: parseTimecode(c.clipEnd) },
        items: null,
      };
    case 'list':
      return { options: { ...base, mode: 'best', playlistRange: c.playlistRange.trim() || null }, items };
  }
}

/** Why "İndir" cannot be pressed yet, in one sentence, or null. */
export function blockerFor(tab: Tab, c: Choices, info: MediaInfo): string | null {
  if (tab === 'clip') {
    const s = parseTimecode(c.clipStart);
    const e = parseTimecode(c.clipEnd);
    if (c.clipStart.trim() && s == null) return 'Başlangıç zamanı okunamadı.';
    if (c.clipEnd.trim() && e == null) return 'Bitiş zamanı okunamadı.';
    if (!s && (e == null || (info.duration != null && e >= info.duration))) return 'Çizelgede bir aralık seç.';
    if (e != null && e <= (s ?? 0)) return 'Bitiş, başlangıçtan sonra olmalı.';
    if (info.duration && Math.max(s ?? 0, e ?? 0) > info.duration) return `Video ${formatDuration(info.duration)} uzunluğunda.`;
  }
  if (tab === 'subtitle' && c.subs.length === 0) return 'En az bir dil seç.';
  if (hasManyItems(info) && PICKS_ITEMS.includes(tab) && c.items.length === 0) return 'En az bir öğe seç.';
  return null;
}

/* ── What the button says ────────────────────────────────────────────────── */

export interface Summary {
  label: string;
  bytes: number | null;
}

/** Estimated size of the audio file: exact for fixed bitrates, unknown for FLAC. */
function audioBytes(c: Choices, duration: number | null): number | null {
  const a = audioChoice(c);
  if (!duration || a.format === 'flac') return null;
  const kbps = a.format === 'wav' ? 1411 : a.bitrate;
  return Math.round((duration * kbps * 1000) / 8);
}

export function summaryFor(tab: Tab, c: Choices, info: MediaInfo, rungs: Rung[]): Summary {
  const rung = selectedRung(rungs, c.rung);
  const shown = rung ?? rungs[0] ?? null;
  const picture = shown?.tier ? shown.label : 'En iyi kalite';
  // Sizes describe one file; with several items they would be wrong, so none is shown.
  const many = hasManyItems(info);
  const count = many ? `${c.items.length} öğe` : null;
  const join = (...parts: Array<string | null | undefined>) => parts.filter(Boolean).join(' · ');
  switch (tab) {
    case 'live':
      return { label: info.liveStatus === 'is_upcoming' ? 'Yayın başlayınca kaydeder' : 'Yayın bitene kadar kaydeder', bytes: null };
    case 'video':
      return { label: join(count, picture), bytes: many ? null : shown?.bytes ?? null };
    case 'audio':
      return { label: join(count, audioChoice(c).label), bytes: many ? null : audioBytes(c, info.duration) };
    case 'image':
      return { label: join(count, c.imageFormat === 'original' ? 'Orijinal' : c.imageFormat.toUpperCase()), bytes: null };
    case 'thumbnail':
      return { label: 'En büyük kapak', bytes: null };
    case 'subtitle':
      return { label: `${c.subs.length} dil · ${c.subFormat.toUpperCase()}`, bytes: null };
    case 'clip': {
      const s = parseTimecode(c.clipStart) ?? 0;
      const e = parseTimecode(c.clipEnd) ?? info.duration ?? 0;
      const length = Math.max(0, e - s);
      const share = info.duration ? length / info.duration : 0;
      return { label: join(formatDuration(length), picture), bytes: shown?.bytes && share ? Math.round(shown.bytes * share) : null };
    }
    case 'list':
      return { label: c.playlistRange.trim() || `${c.items.length} öğe`, bytes: null };
  }
}

/** Seconds → "1:05" or "1:05.4" (accepted back by parseTimecode). */
export function toTimecode(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const whole = formatDuration(Math.floor(tenths / 10));
  return tenths % 10 ? `${whole}.${tenths % 10}` : whole;
}
