"""Windowless dev-mode launcher for SaveKit autostart (F27.1).

Ensures `service/` is on sys.path even when Windows starts the process with CWD=System32.
"""

from __future__ import annotations

import sys
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from savekit_service.main import main  # noqa: E402

if __name__ == "__main__":
    main()
