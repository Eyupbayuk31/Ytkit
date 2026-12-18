"""Typed service interface to the standalone worker engine."""

from pathlib import Path

from savekit_worker.ytdlp_engine import (
    AuthRequiredError as AuthRequiredError,
    DownloadCancelledError as DownloadCancelledError,
    EngineError as EngineError,
    ExtractorOutdatedError as ExtractorOutdatedError,
    YtDlpEngine as WorkerEngine,
    classify_ytdlp_error as classify_ytdlp_error,
    detect_platform as detect_platform,
    extract_domain as extract_domain,
)
from ..models import MediaInfoResponse


class YtDlpEngine(WorkerEngine):
    def extract_info(self, url: str, *, cookiefile: Path | None = None) -> MediaInfoResponse:
        return MediaInfoResponse.model_validate(self.extract_data(url, cookiefile=cookiefile))
