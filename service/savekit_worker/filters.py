def build_audio_postprocess_args(*, normalize: bool = False, trim_silence: bool = False) -> list[str]:
    """Return safe, whitelisted FFmpeg audio filter arguments (F32.5)."""
    filters: list[str] = []
    if trim_silence:
        filters.append("silenceremove=start_periods=1:start_silence=0.5:start_threshold=-40dB")
    if normalize:
        filters.append("loudnorm")
    if not filters:
        return []
    return ["-af", ",".join(filters)]


def build_square_thumbnail_args() -> list[str]:
    """Return safe FFmpeg center-crop arguments to turn cover art into a 1:1 square (F32.5)."""
    return ["-vf", "crop='min(iw,ih)':'min(iw,ih)'"]
