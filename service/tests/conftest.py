"""Shared test setup.

Tests must never touch the real desktop: no Windows toasts (a completed fake job used to pop a
real "SaveKit · İndirme tamamlandı / Private Reel" notification on every test run) and no
HKCU registry writes for the toast identity.
"""

from __future__ import annotations

import os

os.environ["SAVEKIT_NO_NOTIFY"] = "1"
os.environ.setdefault("SAVEKIT_NO_CLIPBOARD_WIN32", "1")
os.environ.setdefault("SAVEKIT_SKIP_OS_TASKS", "1")

# Downloads go to a throwaway folder: a test once left a broken "recovered.mp4" in the user's real
# Downloads\SaveKit (the default download folder) on every run.
import tempfile  # noqa: E402

os.environ.setdefault("SAVEKIT_DOWNLOAD_DIR", tempfile.mkdtemp(prefix="savekit-test-dl-"))
