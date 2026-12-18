# SaveKit

Yerel medya indirici ve YouTube sponsor atlayıcı monorepo projesi (kişisel kullanım, yalnızca `127.0.0.1`).

## Proje Yapısı

- `service/` — Python 3.11+ yerel servis (FastAPI + WebSocket, izole yt-dlp / gallery-dl / ffmpeg / deno motorları, SQLite WAL + FTS5)
- `extension/` — Chromium MV3 & Firefox tarayıcı eklentisi (TypeScript + WXT, site adaptörleri + evrensel mod + SponsorBlock)
- `dashboard/` — Yönetim paneli (React 19 + Motion + Vite, yerel servis tarafından sunulur)
- `installer/` — Windows kurulum (PyInstaller + Inno Setup), sistem tepsisi ve temiz kaldırıcı
- `scripts/` — Yardımcı araçlar (`bump_version.py` tek sürüm kaynağı)
- `docs/` — API sözleşmesi, adaptör mimarisi, mimari kararlar (ADR), sorun giderme ve tasarım iş listesi

## Geliştirme Kurulumu

### 1. Python Yerel Servis (`service/`)
```powershell
cd service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\pip.exe install -e ".[dev]"
```

Servisi geliştirme modunda başlatma:
```powershell
.\.venv\Scripts\python.exe -m savekit_service.main --tray --open-panel
```

### 2. Yönetim Paneli (`dashboard/`)
```powershell
cd dashboard
npm ci
npm run dev       # Geliştirme sunucusu (http://127.0.0.1:5173)
npm run build     # Üretim derlemesi (servis dashboard/dist klasöründen sunar)
```

### 3. Tarayıcı Eklentisi (`extension/`)
```powershell
cd extension
npm ci
npx wxt build              # Chromium MV3 -> extension/.output/chrome-mv3
npx wxt build -b firefox   # Firefox -> extension/.output/firefox-mv2
```
Chrome / Edge / Brave içinde `chrome://extensions` → Geliştirici modu → **Paketlenmemiş öğe yükle** → `extension/.output/chrome-mv3`.

## Test ve Doğrulama Komutları

```powershell
# Servis: lint, tip kontrolü ve tüm testler
cd service
.\.venv\Scripts\ruff.exe check savekit_service savekit_worker tests
.\.venv\Scripts\mypy.exe savekit_service savekit_worker
.\.venv\Scripts\python.exe -m pytest -q

# Panel: tip kontrolü, Vitest birim testleri ve üretim derlemesi
cd dashboard
npx tsc -b
npm test
npm run build

# Eklenti: tip kontrolü, Vitest birim testleri ve derleme
cd extension
npx tsc --noEmit
npx vitest run
npx wxt build

# Sürüm tutarlılığı kontrolü (tüm 7 dosya)
python scripts/bump_version.py --check
```

### Çevrimdışı E2E Duman Testi (Playwright + Sahte Motor)
```powershell
cd dashboard
npx @playwright/test test --config=playwright.config.ts
```

## Belgeler

- [API Sözleşmesi](docs/api.md)
- [Site Adaptörleri](docs/adapters.md)
- [Mimari Kararlar (ADR)](docs/decisions.md)
- [Sorun Giderme](docs/troubleshooting.md)
- [Kurulum ve Derleme](installer/README.md)
- [Tasarım Turu İş Listesi](docs/design-backlog.md)
