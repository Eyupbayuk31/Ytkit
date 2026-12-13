# SaveKit

Yerel medya indirici ve YouTube sponsor atlayıcı monorepo projesi (kişisel kullanım).

## Yapı

- `service/` — Python 3.11+ yerel servis (FastAPI + WebSocket, izole yt-dlp / gallery-dl / ffmpeg motorları)
- `extension/` — Chromium MV3 tarayıcı eklentisi (TypeScript + WXT, site adaptörleri + evrensel mod + SponsorBlock)
- `dashboard/` — Yönetim paneli (React + Motion + Vite, servis tarafından sunulur)
- `installer/` — Windows kurulum (PyInstaller + Inno Setup), sistem tepsisi ve Görev Zamanlayıcı
- `docs/` — API sözleşmesi, adaptör mimarisi, teknik kararlar ve sorun giderme

## Belgeler

- [API Sözleşmesi](docs/api.md)
- [Site Adaptörleri](docs/adapters.md)
- [Mimari Kararlar](docs/decisions.md)
- [Sorun Giderme](docs/troubleshooting.md)
