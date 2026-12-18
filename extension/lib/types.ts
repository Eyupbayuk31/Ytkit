export interface ThumbnailInfo {
  url: string;
  width?: number | null;
  height?: number | null;
}

export interface FormatInfo {
  formatId: string;
  label: string;
  ext: string;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  hdr?: boolean;
  vcodec?: string | null;
  acodec?: string | null;
  codecGroup: 'compatible' | 'best' | 'other';
  filesizeApprox?: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  watermarked?: boolean;
}

export interface AudioFormatInfo {
  formatId: string;
  ext: string;
  abr?: number | null;
  acodec?: string | null;
  filesizeApprox?: number | null;
}

export interface SubtitleInfo {
  lang: string;
  name: string;
  auto: boolean;
  formats: string[];
}

export interface ChapterInfo {
  title: string;
  startTime: number;
  endTime: number;
}

export interface MediaItemInfo {
  index: number;
  id?: string | null;
  title: string;
  url: string;
  mediaType: 'video' | 'audio' | 'image' | 'unknown';
  thumbnail?: string | null;
  duration?: number | null;
  width?: number | null;
  height?: number | null;
  ext?: string | null;
}

export interface MediaInfo {
  url: string;
  platform: string;
  engine: string;
  mediaType: 'video' | 'audio' | 'image' | 'mixed' | 'playlist';
  title: string;
  uploader?: string | null;
  duration?: number | null;
  thumbnails: ThumbnailInfo[];
  formats: FormatInfo[];
  audioFormats: AudioFormatInfo[];
  subtitles: SubtitleInfo[];
  chapters: ChapterInfo[];
  items: MediaItemInfo[];
  requiresAuth?: boolean;
  authReason?: string | null;
  domain?: string | null;
  watermarkWarning?: string | null;
}

export interface DownloadOptions {
  mode: 'video' | 'audio' | 'image' | 'thumbnail' | 'subtitle' | 'clip' | 'best';
  quality?: string;
  formatId?: string | null;
  container?: 'mp4' | 'mkv' | 'webm';
  codecPreference?: 'compatible' | 'best';
  audioFormat?: 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav';
  audioBitrate?: number;
  imageFormat?: 'original' | 'jpg' | 'png' | 'webp';
  embedThumbnail?: boolean;
  embedMetadata?: boolean;
  subtitles?: string[];
  autoSubtitles?: boolean;
  embedSubtitles?: boolean;
  subtitleFormat?: 'srt' | 'vtt';
  clipStart?: number | null;
  clipEnd?: number | null;
  sponsorblockAction?: 'none' | 'remove' | 'mark';
  sponsorblockCategories?: string[];
  slideshowToVideo?: boolean;
  gifConvert?: boolean;
  useArchive?: boolean;
  playlistRange?: string | null;
  preferNoWatermark?: boolean;
}

export interface JobSummary {
  id: string;
  url: string;
  platform: string;
  title?: string | null;
  status: string;
  stage: string;
  engine?: string | null;
  progress: number;
  speedBps?: number | null;
  etaSeconds?: number | null;
  outputPath?: string | null;
  error?: string | null;
  priority?: number;
  attempts?: number;
  scheduledAt?: string | null;
  retryAt?: string | null;
  errorCategory?: string | null;
  source?: string;
  subscriptionId?: string | null;
  parentId?: string | null;
  mediaId?: string | null;
  duration?: number | null;
  thumbnailUrl?: string | null;
  tags?: string[];
}

export interface UserSettings {
  settingsVersion?: number;
  downloadDir: string;
  filenameTemplate: string;
  maxConcurrent: number;
  rateLimitBps: number | null;
  autoStart: boolean;
  clipboardWatch: boolean;
  clipboardAction?: 'notify' | 'queue' | 'panel';
  hoverButtonEnabled: boolean;
  hoverButtonDisabledDomains: string[];
  /** Advanced popup sections (detected streams) show only when this is on. */
  developerMode?: boolean;
  notifications?: 'all' | 'completed' | 'off';
  useArchive: boolean;
  profileRateLimitDelaySec: number;
  presets: Record<string, Record<string, unknown>>;
  sponsorblock: Record<string, string>;
}

export interface DetectedStream {
  url: string;
  kind: 'hls' | 'dash' | 'video' | 'audio';
  detectedAt: number;
}
