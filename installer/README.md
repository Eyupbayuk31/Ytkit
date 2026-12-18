# SaveKit Windows Kurulum, Güncelleme ve Kaldırma

Bu klasör SaveKit'in Windows için tek paket kurulumunu, dondurulmuş (PyInstaller) servisini ve temiz kaldırıcısını içerir.

## 1. Sürüm Derleme (Windows)

Önkoşullar:
- Python 3.11+ (`service/.venv` oluşturulmuş ve `pip install -e ".[dev]" pyinstaller` kurulmuş)
- Node.js 20+ (`extension` ve `dashboard` için `npm ci` tamamlanmış)
- Inno Setup 6 (`ISCC.exe`)

Derleme adımları:
```powershell
# İsteğe bağlı: sürümü tüm dosyalarda eşitle
python scripts/bump_version.py 0.2.0
python scripts/bump_version.py --check

# Eklenti + Panel + PyInstaller + Inno Setup tek adımda
.\installer\build_release.ps1
```

Çıktılar:
- Dondurulmuş servis: `installer\dist\SaveKitService\SaveKitService.exe`
- Windows kurulum dosyası: `installer\output\SaveKit-Setup-<sürüm>.exe`
- İlk çalıştırma rehberi: `installer\first_run.html`

İmzalı dağıtım için `SAVEKIT_SIGNING_THUMBPRINT` ortam değişkenine `Cert:\CurrentUser\My` deposundaki kod imzalama sertifikasının parmak izini verin. Derleme betiği hem servisi hem kurulum dosyasını imzalar. İmzalı kurulumlar yalnızca aynı geçerli sertifikayla imzalanmış güncellemeleri kabul eder. İlk imzalı sürüme geçiş ve sertifika değişimi elle kurulum gerektirir. İmzasız iki sürüm arasında yalnızca SHA-256 kontrolü yapılır.

Dondurulmuş sürümün tanılama çıktısını almak için
```powershell
$env:SAVEKIT_SELF_TEST_OUTPUT = Join-Path $env:TEMP 'savekit-selftest.json'
Start-Process -FilePath .\installer\dist\SaveKitService\SaveKitService.exe -ArgumentList '--self-test' -Wait -WindowStyle Hidden
Get-Content -Raw $env:SAVEKIT_SELF_TEST_OUTPUT
```

## 2. Kurulum ve Otomatik Başlatma

- Kurulum kullanıcı düzeyindedir (`%LOCALAPPDATA%\SaveKit\app`, yönetici yetkisi gerekmez).
- Kurulum sırasında:
  - **Windows oturumunda otomatik başlat** seçiliyse servis açılışta `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\SaveKit` anahtarını `--tray --background --startup-delay 20` ile senkronlar (pilde de çalışır, zaman aşımıyla kesilmez).
  - Seçilmezse `install_prefs.json` ile `autoStart: false` kaydedilir ve ilk açılışta kayıt temizlenir.
  - **Masaüstü kısayolu** isteğe bağlı olarak eklenebilir.
- Çalışan bir kopya varken yeni sürüm kurulurken `PrepareToInstall` önce `POST /api/service/shutdown` ile düzgün kapanış yapar (aktif indirmeleri `.part` korunarak duraklatır, SQLite WAL checkpoint alır).

## 3. Uygulama Güncelleme

- Panel → Sistem → **Güncellemeleri kontrol et** veya otomatik kontrol (`appUpdates: "notify" | "auto" | "off"`).
- İndirilen kurulum dosyasının SHA-256 özeti GitHub Release notundaki değerle doğrulanmadan kurulum başlatılmaz.
- Doğrulama geçerse düzgün kapanış yapılır ve kurulum `/VERYSILENT /SUPPRESSMSGBOXES` ile çalışıp servisi yeniden başlatır.

## 4. Temiz Kaldırma

- Standart kaldırma: Windows **Ayarlar → Yüklü uygulamalar → SaveKit → Kaldır**.
- Betik ile kaldırma:
  ```powershell
  .\installer\uninstall.ps1 -Force
  ```
- Kaldırılanlar: çalışan servis, `HKCU\...\Run\SaveKit`, eski `SaveKitLocalService` zamanlanmış görevi, `AppUserModelId\SaveKit.Downloader`, `savekit://` URI şeması, `panel-window`, `engines/` (Runtime + FFmpeg), `logs/`, `tmp/`, `backups/`, `savekit.db*`, `config.json`.
- **Asla silinmez:** `%USERPROFILE%\Downloads\SaveKit` altındaki indirilen medya dosyalarınız.
