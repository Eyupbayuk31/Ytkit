from __future__ import annotations

import uvicorn

from .app import create_app
from .config import ServiceConfig


def main() -> None:
    config = ServiceConfig()
    app = create_app(config)
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=config.port,
        log_level="info",
    )


if __name__ == "__main__":
    main()
