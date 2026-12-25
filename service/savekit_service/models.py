from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


def web_image_url(value: Any) -> str | None:
    """A plain http(s) address usable as a cover image, or None. Never raises."""
    text = value.strip() if isinstance(value, str) else ""
    if len(text) > 2048 or not text.lower().startswith(("https://", "http://")):
        return None
    return text


class ThumbnailInfo(BaseModel):
    url: str
    width: int | None = None
    height: int | None = None
    id: str | None = None


class FormatInfo(BaseModel):
    formatId: str
    label: str
    ext: str
    width: int | None = None
    height: int | None = None
    fps: float | None = None
    hdr: bool = False
    vcodec: str | None = None
    acodec: str | None = None
    codecGroup: Literal["compatible", "best", "other"] = "other"
    filesizeApprox: int | None = None
    hasVideo: bool = True
    hasAudio: bool = False
    watermarked: bool = False


class AudioFormatInfo(BaseModel):
    formatId: str
    ext: str
    abr: float | None = None
    acodec: str | None = None
    filesizeApprox: int | None = None


class SubtitleInfo(BaseModel):
    lang: str
    name: str
    auto: bool = False
    formats: list[str] = Field(default_factory=lambda: ["srt", "vtt"])


class ChapterInfo(BaseModel):
    title: str
    startTime: float
    endTime: float


class MediaItemInfo(BaseModel):
    index: int
    id: str | None = None
    title: str
    url: str
    mediaType: Literal["video", "audio", "image", "unknown"] = "video"
    thumbnail: str | None = None
    duration: float | None = None
    width: int | None = None
    height: int | None = None
    ext: str | None = None


class EngineAttempt(BaseModel):
    engine: str
    ok: bool
    error: str | None = None


class MediaInfoResponse(BaseModel):
    url: str
    platform: str
    engine: str
    engineAttempts: list[EngineAttempt] = Field(default_factory=list)
    mediaType: Literal["video", "audio", "image", "mixed", "playlist"] = "video"
    id: str | None = None
    title: str
    uploader: str | None = None
    uploadDate: str | None = None
    duration: float | None = None
    thumbnails: list[ThumbnailInfo] = Field(default_factory=list)
    formats: list[FormatInfo] = Field(default_factory=list)
    audioFormats: list[AudioFormatInfo] = Field(default_factory=list)
    subtitles: list[SubtitleInfo] = Field(default_factory=list)
    chapters: list[ChapterInfo] = Field(default_factory=list)
    items: list[MediaItemInfo] = Field(default_factory=list)
    requiresAuth: bool = False
    authReason: str | None = None
    domain: str | None = None
    watermarkWarning: str | None = None
    liveStatus: Literal["none", "is_live", "is_upcoming", "post_live", "was_live"] = "none"
    releaseTimestamp: int | None = None


class InfoRequest(BaseModel):
    url: str
    cookiesRef: str | None = None
    hint: str | None = None


class ItemFilters(BaseModel):
    minDuration: float | None = Field(default=None, ge=0.0)
    maxDuration: float | None = Field(default=None, ge=0.0)
    dateAfter: str | None = None
    dateBefore: str | None = None
    titleIncludes: str | None = None
    titleExcludes: str | None = None
    excludeShorts: bool = False
    excludeLive: bool = False
    onlyNotInArchive: bool = False


class InfoItemsRequest(BaseModel):
    url: str
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=50, ge=1, le=200)
    cookiesRef: str | None = None
    filters: ItemFilters | None = None


class DownloadOptions(BaseModel):
    mode: Literal["video", "audio", "image", "thumbnail", "subtitle", "clip", "live", "best"] = "video"
    quality: str = "best"
    formatId: str | None = None
    container: Literal["mp4", "mkv", "webm"] = "mp4"
    codecPreference: Literal["compatible", "best"] = "compatible"
    audioFormat: Literal["mp3", "m4a", "opus", "flac", "wav"] = "mp3"
    audioBitrate: int = Field(default=320, ge=64, le=512)
    imageFormat: Literal["original", "jpg", "png", "webp"] = "original"
    embedThumbnail: bool = True
    embedMetadata: bool = True
    subtitles: list[str] = Field(default_factory=list)
    autoSubtitles: bool = False
    embedSubtitles: bool = False
    subtitleFormat: Literal["srt", "vtt", "ass"] = "srt"
    clipStart: float | None = None
    clipEnd: float | None = None
    splitChapters: bool = False
    selectedChapters: list[int] = Field(default_factory=list)
    sponsorblockAction: Literal["none", "remove", "mark"] = "none"
    sponsorblockCategories: list[str] = Field(default_factory=lambda: ["sponsor"])
    audioNormalize: bool = False
    trimSilence: bool = False
    squareThumbnail: bool = False
    slideshowToVideo: bool = False
    gifConvert: bool = False
    useArchive: bool = True
    playlistRange: str | None = None
    rateLimitBps: int | None = None
    preferNoWatermark: bool = True
    targetFolder: str | None = None
    filenameTemplate: str | None = None
    postProcess: list[str] = Field(default_factory=list)
    liveFromStart: bool = False
    waitForStart: bool = False
    maxDurationSec: int | None = Field(default=None, ge=10)
    splitEveryMin: int | None = Field(default=None, ge=1)


JobSource = Literal["panel", "extension", "clipboard", "subscription", "cli", "import", "api"]


class DownloadRequest(BaseModel):
    url: str
    preset: str | None = None
    options: DownloadOptions = Field(default_factory=DownloadOptions)
    items: list[int] | None = None
    cookiesRef: str | None = None
    title: str | None = None
    uploader: str | None = None
    duration: float | None = None
    mediaType: str | None = None
    # Cover shown on the job card while it downloads; kept only when it is a plain http(s) address.
    thumbnailUrl: str | None = None
    source: JobSource = "api"
    priority: int = Field(default=0, ge=-10, le=10)
    scheduledAt: str | None = None
    subscriptionId: str | None = None
    parentId: str | None = None
    tags: list[str] = Field(default_factory=list)
    filters: ItemFilters | None = None
    force: bool = False
    checkDuplicate: bool = False
    childItems: list[dict[str, Any]] | None = None

    @field_validator("thumbnailUrl")
    @classmethod
    def _web_thumbnail_only(cls, value: str | None) -> str | None:
        # A bad cover address must never block a download: drop it instead of rejecting the request.
        return web_image_url(value)


class BatchDownloadRequest(BaseModel):
    urls: list[str] = Field(default_factory=list)
    text: str | None = None
    options: DownloadOptions | None = None
    preset: str | None = None
    dedupe: bool = True
    force: bool = False
    source: JobSource = "api"


class CookieItem(BaseModel):
    domain: str
    path: str = "/"
    secure: bool = False
    httpOnly: bool = False
    expirationDate: float | None = None
    name: str
    value: str


class CookieUploadRequest(BaseModel):
    domain: str
    cookies: list[CookieItem]


class OpenFolderRequest(BaseModel):
    jobId: str


class JobRecord(BaseModel):
    id: str
    url: str
    platform: str
    title: str | None = None
    uploader: str | None = None
    mediaType: str | None = None
    engine: str | None = None
    engineAttempts: list[dict[str, Any]] = Field(default_factory=list)
    status: str
    stage: str
    progress: float = 0.0
    downloadedBytes: int | None = None
    totalBytes: int | None = None
    speedBps: float | None = None
    etaSeconds: int | None = None
    outputPath: str | None = None
    outputFiles: list[str] = Field(default_factory=list)
    fileExists: bool | None = None
    options: dict[str, Any] = Field(default_factory=dict)
    error: str | None = None
    watermarkWarning: str | None = None
    priority: int = 0
    attempts: int = 0
    scheduledAt: str | None = None
    retryAt: str | None = None
    errorCategory: str | None = None
    queueOrder: int = 0
    requiresCookies: bool = False
    source: str = "api"
    subscriptionId: str | None = None
    parentId: str | None = None
    mediaId: str | None = None
    duration: float | None = None
    thumbnailUrl: str | None = None
    fileHash: str | None = None
    tags: list[str] = Field(default_factory=list)
    appliedRule: str | None = None
    createdAt: str
    updatedAt: str
    completedAt: str | None = None
