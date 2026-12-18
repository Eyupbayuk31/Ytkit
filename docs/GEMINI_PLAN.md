# SaveKit: Eksikler ve Geliştirme Planı (Gemini için)

> Hazırlayan: Claude, 2026-12-18. Kaynak: `main` @ `29e53db` (F13, F14, F15, F19, F26 dahil) üzerinde tam kod incelemesi.
> Mevcut durum: Python 144 test, eklenti 13 test geçiyor; ruff, mypy, `tsc` temiz.
> Not: Yerel `main`, `origin/main`'in 5 commit önünde. Bu commitler GitHub'a henüz gönderilmedi.

---

## 0. Gemini için kurallar (önce bunu oku)

### 0.1 Tasarım yasağı
Tasarım turunu en sonda **Claude** yapacak. Senin işin **yalnızca işlev**.

**Yapma:**
- `dashboard/src/styles.css`, `extension/entrypoints/popup/style.css` ve `installer/first_run.html` içindeki `<style>` bloğunu **düzenleme**.
- Yeni CSS sınıfı, inline `style={{...}}`, renk, font, boşluk, gölge, animasyon, `motion` geçişi, ikon seti ya da görsel varlık (PNG, SVG, ICO) **ekleme**.
- Mevcut bileşenlerin görünümünü, yerleşimini ya da sırasını **değiştirme**: `LivingGrid`, `AmbientBackdrop`, `motionKit`, `EmptyQueue`, `StatsStrip`, `QueueRail`, `ui.tsx`.
- Eklentinin Shadow DOM stillerine **dokunma**: `ActionButton.ts`, `DownloadPopover.ts`, `UniversalHover.ts` içindeki CSS dizeleri.

**Yap:**
- Yeni ekranları ve alanları **yalnızca mevcut bileşenlerle** kur: `ui.tsx` içindekiler, `Segmented`, mevcut `Toggle`/`input`/`button` sınıfları. Görünüş çirkin kalabilir, sorun değil.
- Eklediğin **her** ekranı, alanı ya da durumu `docs/design-backlog.md` tablosuna bir satır olarak ekle: bileşen, dosya, faz, durumlar, not.
- Metinler Türkçe olsun. Emoji kullanma.

### 0.2 Çalışma biçimi
- Her faz ayrı bir commit olsun: `feat(f27): ...`, `fix(f27): ...` biçiminde, mevcut düzene uy.
- Her davranış değişikliği için test yaz. Servis için `service/tests/test_fXX_*.py`, eklenti için `extension/tests/*.test.ts`.
- Her yeni `/api/*` yolunu `docs/api.md` içine yaz. `test_api_doc_coverage.py` bunu zaten zorunlu tutuyor.
- Her mimari kararı `docs/decisions.md` içine yeni bir ADR olarak ekle (ADR-025'ten devam).
- Fazın sonunda şunlar geçmeli:
  - `service`: `ruff check`, `mypy savekit_service`, `pytest`
  - `extension`: `tsc --noEmit`, `vitest run`, `wxt build`
  - `dashboard`: `tsc -b`, `vite build`
- Windows'a özgü davranışları (Görev Zamanlayıcı, kayıt defteri, tepsi) gerçek makinede elle de doğrula. Ne yaptığını commit mesajına yaz.

### 0.3 Öncelik sırası
**P0**: kurulu sürümde kırık ya da kullanıcıyı yanıltan şeyler. Önce bunları bitir.
**P1**: güvenilirlik ve eksik bağlantılar.
**P2**: yeni özellikler.
**P3**: kalite ve yayın.

Önerilen faz sırası: **F27 → F28 → F29 → F30 → F31 → F32 → F33**

---

## F27: Otomatik başlatma ve yaşam döngüsü (P0)

### Bulunan sorunlar

1. **Ayar ile gerçek durum uyuşmuyor.** `UserSettings.autoStart` varsayılan olarak `True` (`config.py:165`). Ancak görev yalnızca ayar *değiştiğinde* oluşturuluyor (`app.py`, `_apply_settings_update`: `if prev.autoStart != saved.autoStart`).
   - Kurulumda "otomatik başlat" kutusu işaretlenmezse panel "Açık" der ama görev yoktur.
   - Geliştirme kurulumunda (installer olmadan) görev hiç oluşmaz.
   - Bu makinede doğrulandı: `schtasks /Query /TN SaveKitLocalService` sonucu "bulunamadı", ayar ise `True`.
2. **Görev Zamanlayıcı'nın varsayılanları servisi öldürüyor.** `schtasks /Create /SC ONLOGON` (hem `autostart.py` hem `savekit.iss`) Windows varsayılanlarıyla görev oluşturur:
   - "Yalnızca AC güçteyse başlat": dizüstü bilgisayar pilde açılırsa servis **hiç başlamaz**.
   - "Pile geçince durdur": fiş çekilince servis **kapanır**.
   - "3 günden uzun çalışırsa durdur" (`ExecutionTimeLimit PT72H`): sürekli açık bilgisayarda servis 3 gün sonra **öldürülür**.
   - Çökme sonrası yeniden başlatma yok.
3. **Yetki riski.** `ONLOGON` tetikleyicili görev oluşturmak birçok sistemde yönetici izni ister (`Access is denied`). Kurulum `PrivilegesRequired=lowest` ile çalışıyor, bu yüzden görev sessizce oluşmayabilir.
4. **Geliştirme modunda yanlış komut** (`autostart.py:_service_command`):
   - `sys.executable` genelde `python.exe` olduğu için oturum açılışında bir konsol penceresi açılır.
   - `-m savekit_service.main` için çalışma klasörü ayarlanmamış. Görev `System32`'de başlar ve `ModuleNotFoundError` verir (paket `pip install -e` ile kurulmadıysa).
5. **Eski yol.** Uygulama başka bir klasöre yeniden kurulursa görev eski exe yolunu göstermeye devam eder. Bu hiçbir yerde doğrulanmıyor.
6. **Kısayollar panel açmıyor.**
   - `savekit.iss` Başlat menüsü kısayolu yalnızca `--tray` ile başlatıyor. Kullanıcı tıklayınca hiçbir pencere görmüyor.
   - Masaüstü kısayolu yok, oysa ADR-014 "masaüstü kısayoluyla başlat" diyor.
   - İkinci açılış `--open-panel` olmadan yalnızca görünmeyen stderr'e yazıp çıkıyor (`main.py`).
7. **Tepsi ile panel senkron değil.** Tepsinin "Duraklat" durumu kendi `paused_state` sözlüğünde tutuluyor (`main.py`). Panelden `/api/queue/pause` yapılınca tepsi bunu bilmiyor (ya da tersi).
8. **Port çakışması sessiz kalıyor.** 48721 doluysa `pythonw` altında uvicorn yalnızca loga yazıp kapanıyor. Kullanıcı hiçbir şey görmüyor. Eklenti de portu sabit kullanıyor.
9. **Kapanış kaba.** Kaldırıcı ve güncelleme `taskkill /F` kullanıyor. İnen dosyalar yarım kalıyor, WAL kapanmıyor.

### Yapılacaklar

- **F27.1 Otomatik başlatma mekanizmasını yeniden yaz** (`autostart.py`).
  - Varsayılan mekanizma: `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\SaveKit` değeri. Yönetici izni gerektirmez, pil ya da süre sınırı yoktur.
  - Komut: `"<exe>" --tray --background --startup-delay 20`
  - Geliştirme modunda `sys.executable` yanındaki `pythonw.exe` kullanılsın. Paketin bulunabilmesi için `PYTHONPATH` / çalışma klasörü verilsin, ya da `service/` altına küçük bir `savekit_launcher.pyw` yazılsın.
  - `main.py`'ye `--startup-delay N` ekle: servis N saniye bekleyip sonra başlasın.
  - Eski `SaveKitLocalService` zamanlanmış görevini bulursan sil (taşıma işlemi).
  - Görev Zamanlayıcı'yı tercih edersen ya da ek seçenek olarak tutarsan, görevi **XML ile** oluştur (`schtasks /Create /XML`):
    - `DisallowStartIfOnBatteries=false`
    - `StopIfGoingOnBatteries=false`
    - `ExecutionTimeLimit=PT0S`
    - `MultipleInstancesPolicy=IgnoreNew`
    - `RestartOnFailure` (1 dk, 3 kez)
    - Yalnızca geçerli kullanıcı için `LogonTrigger` ve `Delay=PT20S`
    - Yetki hatasında Run anahtarına düş.
- **F27.2 Açılışta uzlaştırma.** Yeni bir fonksiyon yaz: `reconcile_autostart(settings) -> dict`. Lifespan başında çağrılsın.
  - Ayar `True` ama kayıt yoksa ya da yanlış exe yolunu gösteriyorsa: kaydı yeniden yaz.
  - Ayar `False` ama kayıt varsa: kaydı sil.
  - Sonucu logla.
  - `SAVEKIT_SKIP_OS_TASKS=1` iken hiçbir şey yapma.
- **F27.3 Kurulum tercihi ayara yazılsın.** `savekit.iss`, "otomatik başlat" görevi seçilmediyse `{localappdata}\SaveKit\install_prefs.json` içine `{"autoStart": false}` bıraksın. Servis ilk açılışta bunu ayara uygulasın ve dosyayı silsin. Kurulumdaki `schtasks` satırını kaldır, kaydı servis yapsın.
- **F27.4 Durum uç noktası.** `/api/updates/status` içindeki `autostartRegistered` değerini genişlet:
  - `{ autostart: { setting, registered, mechanism: "run_key"|"task", command, pathOk, lastError } }`
  - `GET /api/service/status` (token gerekli) bunu ve süreç bilgisini (pid, exe, frozen, port, uptime) dönsün.
  - `docs/api.md` içine yaz.
- **F27.5 Kısayollar.**
  - Başlat menüsü ve yeni masaüstü kısayolu (isteğe bağlı görev `desktopicon`): `--tray --open-panel`
  - `main.py`: ikinci açılışta, bayraktan bağımsız olarak her zaman paneli aç. Arka plan başlatmasında `--background` varsa açma.
- **F27.6 Tepsi senkronu.**
  - `JobManager.is_paused` özelliği ekle. `pause_all` / `resume_all` WS `queue.paused` olayı yayınlasın.
  - Tepsi menü etiketini `JobManager`'dan okusun.
  - Tepsi araç ipucunu her 5 sn'de güncelle: "SaveKit: 2 iniyor · 3,4 MB/s" ya da "SaveKit: boşta".
  - Menüye ekle: "Oturum açılışında başlat" onay işareti (ayarı değiştirir), "Günlük klasörünü aç".
- **F27.7 Düzgün kapanış.**
  - `POST /api/service/shutdown` (token gerekli): yeni iş almayı durdurur, inen işleri `paused` (`.part` korunarak) işaretler, WAL checkpoint yapar ve `server.should_exit = True` ile kapanır.
  - Tepsi "Çıkış": aktif indirme varsa Windows bildirimiyle "2 indirme duraklatıldı, açılışta devam edecek" desin.
  - `savekit.iss` içine `[Code] PrepareToInstall` ekle. Kurulum ya da güncelleme öncesi: `config.json`'dan token ve port oku → shutdown çağır → 10 sn bekle → hâlâ açıksa `taskkill`. `[UninstallRun]` da aynısını yapsın.
- **F27.8 Port çakışması.**
  - Açılışta port doluysa ve oradaki servis SaveKit değilse (`/api/health` içinde `service == "savekit"` yok), 48722–48725 aralığını dene. Seçilen portu `config.json`'a yaz.
  - Hiçbiri olmazsa Windows bildirimi göster: "SaveKit başlatılamadı: port 48721 kullanımda".
  - Eklenti tarafı: F29.6.
- **Testler:**
  - Run anahtarı yazma, okuma ve silme (`winreg` mock'lanır).
  - XML üretiminde pil ve süre alanları.
  - Uzlaştırma tablosu (4 durum).
  - `--startup-delay` bekleme.
  - Shutdown sonrası işlerin `paused` olması.
  - Port geri düşüşü.

---

## F28: Kurulu (PyInstaller) sürümde motorlar (P0)

### Bulunan sorunlar

1. **Motor güncelleyici kurulu sürümde hiç çalışmıyor.** `updater.py` `sys.executable -m pip install ...` çağırıyor. Ama PyInstaller sürümünde `sys.executable` = `SaveKitService.exe`, `-m pip` yok.
   - Smoke test `SaveKitService.exe -c "..."` çalıştırıyor. argparse hata verip çıkıyor.
   - Geri alma da pip kullandığı için başarısız oluyor.
   - Sonuç: her güncelleme "failed / rolled back" diye bitiyor.
   - `quick_auto_update_for_retry` her extractor hatasında bunu yeniden deniyor.
2. **gallery-dl kurulu sürümde çalışmıyor.** `gallerydl_engine.py:51`: `[sys.executable, "-m", "gallery_dl", ...]`. Bu, servisin exe'sini `-m gallery_dl` argümanıyla yeniden başlatıyor. Instagram, Pinterest, X görsel ve galeri indirmeleri kurulu sürümde başarısız oluyor.
3. **Güncelleme çalışan süreci etkilemiyor.** yt-dlp süreç içinde import ediliyor (`ytdlp_engine.py:10`). pip güncellemesi diske yazılsa bile çalışan servis eski modülü kullanmaya devam ediyor. "Güncelle ve 1 kez tekrar dene" akışı (`jobs._execute_with_extractor_update`) aynı eski kodla tekrar deniyor. Etkisi ancak yeniden başlatınca görülüyor.
4. **JS çalışma zamanı (deno) bulunmayabilir.** `_base_opts` yt-dlp'ye JS runtime yolu vermiyor. `deno` pip paketi `deno.exe`'yi venv `Scripts` klasörüne koyuyor. Bu klasör `pythonw` ya da otomatik başlatmayla açılan serviste PATH'te değil. PyInstaller sürümüne ise hiç girmiyor.
   - Sonuç: YouTube n/sig çözümü yapılamıyor, yüksek çözünürlüklü biçimler eksik geliyor ya da 403 alınıyor.
   - Sağlık ekranındaki "deno kurulu" bilgisi yanıltıcı: paket varlığına bakıyor, yt-dlp'nin onu bulup bulamadığına değil.
5. **PyInstaller spec eksik** (`installer/savekit_service.spec`):
   - `gallery_dl` çıkarıcıları dinamik import ediliyor. `collect_submodules("gallery_dl")` gerekli.
   - `installer/first_run.html` `datas` içinde yok. `/onboarding` yolu `Path(__file__).parents[2]` ile arandığı için kurulu sürümde bulunmuyor.
   - Exe ikonu ve sürüm bilgisi kaynağı yok.
6. `--pre` bayrağı tüm paketlere (deno, gallery-dl dahil) ön sürüm kuruyor. Bu, gereksiz kırılma riski demek.

### Yapılacaklar (önerilen mimari: süreç dışı motor işçisi)

- **F28.1 Motor çalışma zamanı.** `%LOCALAPPDATA%\SaveKit\engines\runtime\` altında yalnızca motorlar için ayrı bir Python oluştur.
  - Python'un resmi "embeddable" zip'i ve `pip` ya da `python -m venv` kullanılabilir. Kararı ADR'ye yaz.
  - İçine `yt-dlp[default,curl-cffi]`, `yt-dlp-ejs`, `gallery-dl`, `deno` kurulsun.
  - İlk açılışta, ffmpeg kurulumu gibi arka planda kurulsun. Kurulum sihirbazı ilerlemeyi göstersin (mevcut `onboarding.updated` olayı yeterli).
  - Geliştirme modunda mevcut `.venv` kullanılabilir (`SAVEKIT_ENGINE_PYTHON` ortam değişkeni ile).
- **F28.2 İşçi protokolü.** Yeni paket: `service/savekit_worker/`. İçinde `python -m savekit_worker extract|download|items` komutları olsun.
  - Girdi: stdin'den tek satır JSON (url, options, cookiefile, ffmpeg yolu, deno yolu, çıktı şablonu).
  - Çıktı: stdout'a satır satır JSON olaylar: `progress`, `postprocess`, `info`, `result`, `error` (sınıflandırılmış kategoriyle).
  - İptal = süreci sonlandır (`.part` dosyası korunur). Duraklat = sonlandır ve sonra `continuedl` ile sürdür.
  - `ytdlp_engine.py` ve `gallerydl_engine.py` bu işçiyi çağıran ince istemcilere dönüşsün. Mevcut `MediaInfoResponse` ve ilerleme sözleşmesi aynı kalsın, panel değişmesin.
  - Hata sınıflandırması (`engines/errors.py`) işçinin `error` olayından beslensin.
- **F28.3 Güncelleyici.** `updater.py` artık `runtime\python.exe -m pip` kullanacak. Smoke test için `runtime\python.exe -m savekit_worker selftest` çalışsın.
  - Güncelleme sonrası yeni işler yeni kodla başlar, servisi yeniden başlatmak gerekmez.
  - Güncelleme sürerken yeni iş başlatma. İşleri "güncelleme bekleniyor" diye beklet, en fazla 4 dk.
  - `--pre` yalnızca yt-dlp için ve yalnızca kanal `nightly` iken kullanılsın (bkz. F30.6).
- **F28.4 JS runtime.** İşçi, yt-dlp'ye deno yolunu açıkça versin (yt-dlp'nin JS runtime seçeneği: CLI'da `--js-runtimes deno:<yol>`; API karşılığını yt-dlp sürümüne göre doğrula).
  - `detect_engines` içine `jsRuntime: { name, path, version, usable }` ekle. `usable`, `deno --version` gerçekten çalışınca `true` olsun.
  - Platform sağlık testine bir YouTube biçim sayısı kontrolü ekle: 720p üstü biçim yoksa `degraded` + neden.
- **F28.5 Servis için `--self-test` bayrağı.** Ekrana JSON yazıp çıksın: sürüm, frozen, data dir, runtime python, yt-dlp, gallery-dl, deno, ffmpeg, dashboard dist, extension dir, onboarding sayfası.
- **F28.6 PyInstaller.**
  - `first_run.html`'i `datas`'a ekle ve `/onboarding` yolunu `sys._MEIPASS`'ı da deneyecek şekilde düzelt.
  - Servis artık yt-dlp ve gallery-dl'yi import etmediği için bunları `hiddenimports`'tan çıkar. Exe küçülür.
  - `version_file` ekle. İkon **ekleme**, tasarım turunda Claude ekleyecek. Bunu `design-backlog.md`'ye yaz.
- **F28.7 CI'da kurulu sürüm smoke testi** (`windows-latest`):
  - `build_release.ps1`'in PyInstaller adımını çalıştır.
  - `SaveKitService.exe --self-test` çıktısını doğrula.
  - exe'yi `--no-lock --port 48799` ile arka planda başlat, `/api/health` 200 dönsün, kapat.
- **Testler:**
  - İşçi protokolü ayrıştırıcısı (sahte işçi betiği ile).
  - İptalde süreç sonlanması.
  - Hata kategorisi eşleştirmesi.
  - Güncelleme sırasında iş bekletme.
  - `--self-test` çıktı şeması.

---

## F29: Eklenti ↔ servis senkronu (P0/P1)

### Bulunan sorunlar

1. **Panel ayarları eklentiye hiç ulaşmıyor.** Eklenti `/api/settings`'i hiç çağırmıyor. Panelde değiştirilen şunlar **hiçbir şeyi değiştirmiyor**:
   - `settings.sponsorblock` (kategori başına auto/button/off)
   - `hoverButtonEnabled`
   - `hoverButtonDisabledDomains`

   Eklenti kendi `chrome.storage.local` anahtarlarını kullanıyor: `sponsorblockConfig`, `hoverButtonEnabled`, `hoverBlockedDomains`. Bunlar yalnızca popup'tan değişiyor. Yani iki ayrı doğruluk kaynağı var.
2. **Servis ayar değişikliğini yayınlamıyor.** `_apply_settings_update` WS olayı göndermiyor. İkinci panel penceresi ya da eklenti eski ayarla kalıyor.
3. **Çerez izinleri çift tutuluyor.** Eklenti `savekitSitePolicies`'i yerelde tutuyor. Panelden izin silinse bile (`DELETE /api/permissions[/{domain}]`) eklenti "always" sanıp çerez göndermeye devam ediyor.
4. **Yinelenen indirme yanıtları ele alınmıyor.**
   - `/api/download` `409 duplicate_active` dönünce `apiFetch` ham JSON metnini hata mesajı olarak gösteriyor.
   - `200 alreadyDownloaded` yanıtı yeni iş gibi işleniyor. Kullanıcıya "zaten indirildi" denmiyor.
5. **Sağ tık menüsü sessiz.** `contextMenus.onClicked` hataları `catch {}` ile yutuyor. Servis kapalıysa ya da eşleşme yoksa kullanıcı hiçbir geri bildirim almıyor.
6. **Tespit edilen akışlar kayboluyor.** `detectedStreamsByTab` servis çalışanının belleğinde tutuluyor. MV3 servis çalışanı ~30 sn boşta kalınca uyuyor ve liste siliniyor. Popup'taki "Tespit edilen akışlar" çoğu zaman boş.
7. **Port sabit.** `DEFAULT_BASE_URL = 127.0.0.1:48721`. `savekitBaseUrl` depolamada var ama onu ayarlayan bir yol yok.
8. **Eklenti güncellenmiyor.** Paketlenmemiş eklenti, uygulama güncellendiğinde eski kalıyor. Servis ile eklenti sürümü karşılaştırılmıyor.

### Yapılacaklar

- **F29.1 Tek doğruluk kaynağı = servis.**
  - Arka plan betiği bağlanınca `GET /api/settings`'i çeksin ve `chrome.storage.local.savekitSettings` içine önbelleğe yazsın.
  - `settings.updated` WS olayı gelince yenilesin.
  - İçerik betikleri (`UniversalHover`, `sponsorblock`) yalnızca `savekitSettings`'i okusun. Eski anahtarlar bir kez servise taşınıp silinsin.
  - Popup'taki anahtarlar `PATCH /api/settings` ile yazsın. Servis kapalıyken yerel önbellek kullanılsın ve değişiklik kuyruğa alınsın.
- **F29.2 SponsorBlock biçim eşlemesi.** Servisteki `{kategori: "auto"|"button"|"off"}` ile eklentideki `SponsorBlockConfig` alanlarını eşle, gerekirse dönüştürücü yaz. Test: panelde `sponsor: off` → eklenti atlamıyor.
- **F29.3 `settings.updated` yayını.** `_apply_settings_update` başarıyla bitince `{"type": "settings.updated", "settings": ...}` yayınlansın. Panel de bunu dinleyip formu yenilesin (yalnızca veri, görünüm değişmez).
- **F29.4 İzin senkronu.** `savekitSitePolicies` her bağlantıda `GET /api/permissions`'tan yenilensin. İzin değişiminde servis `permissions.updated` olayı yayınlasın. Silinen izin yerelde de silinsin.
- **F29.5 Yinelenen indirme akışı.** `SAVEKIT_DOWNLOAD` yanıt tipleri: `{ ok, kind: "queued"|"duplicate_active"|"already_downloaded", job, filePath }`.
  - Popover ve popup bu durumlarda metin göstersin: "Zaten kuyrukta", "Zaten indirildi". Düğmeler: "Dosyayı aç" (`/api/open-file`) ve "Yine de indir" (`force: true`).
  - Görünüm için yalnızca mevcut öğeleri kullan, `design-backlog.md`'ye yaz.
  - `apiFetch` JSON hata gövdelerinde `detail` alanını çözsün, ham JSON göstermesin.
- **F29.6 Port keşfi.** Bağlantı hatasında 48721–48725 aralığında `/api/health` dene. `service === "savekit"` olanı `savekitBaseUrl`'e yaz.
- **F29.7 Sağ tık geri bildirimi.**
  - `chrome.notifications` izni ekle. Sonucu kısa bildirimle ver: "Kuyruğa eklendi", "Zaten indirildi", "SaveKit çalışmıyor", "Eşleştirme gerekli".
  - Menüyü alt öğelere böl: "Video olarak indir", "Ses olarak indir (MP3)", "Görseli indir", "Bağlantıyı panelde incele".
- **F29.8 Akışları kalıcı yap.** `detectedStreamsByTab` yerine `chrome.storage.session` kullan (sekme başına en fazla 25). Sekme kapanınca ve URL değişince temizle.
- **F29.9 Rozet.** WS `job.*` olaylarıyla `chrome.action.setBadgeText`: aktif iş sayısı. Hata varsa `!`. Rozet rengi tasarım turunda belirlenecek, varsayılanı bırak ve `design-backlog.md`'ye yaz.
- **F29.10 Klavye kısayolları.** Manifest `commands`: "Bu sayfayı indir" (Alt+Shift+S), "Ses olarak indir" (Alt+Shift+A), "Paneli aç".
- **F29.11 Eklenti sürüm uyumu.**
  - Servis, kurulu eklenti klasöründeki `manifest.json` sürümünü okusun (`find_extension_dir`).
  - `extension/hello` gelen sürümle farklıysa WS `extension.outdated` yayınlasın.
  - Eklenti bu olayı alınca, ya da hello yanıtında `reloadSuggested: true` görünce, `chrome.runtime.reload()` çağırsın. Paketlenmemiş eklenti klasörden yeniden yüklenir.
  - Panel "Eklenti güncellendi" bilgisini göstersin (metin).
- **Testler:**
  - Ayar senkronu (mock `fetch` + storage).
  - SponsorBlock eşlemesi.
  - Yinelenen yanıt ayrıştırma.
  - `storage.session` akış listesi.
  - Port keşfi.
  - Servis tarafı: `settings.updated` ve `permissions.updated` yayınları.

---

## F30: Servis sağlamlığı ve güvenlik (P1)

- **F30.1 WebSocket sızıntısı.** `app.py` `/ws`: yalnızca `WebSocketDisconnect` yakalanınca `ws_manager.disconnect` çağrılıyor. Başka bir istisnada soket yöneticide kalıyor. `disconnect`'i `finally` içine al. Test ekle.
- **F30.2 Eşleştirme kodu kaba kuvvete açık.** `/api/pair/exchange` token, köken kontrolü ve deneme sınırı olmadan 6 haneli kodu kabul ediyor.
  - Yalnızca eklenti kökeni kabul edilsin (`_extension_origin`).
  - 5 yanlış denemede kod geçersiz olsun.
  - Kod başına IP/köken başına hız sınırı uygulansın.
  - Test ekle.
- **F30.3 Log temizliği.** `RedactingFilter` yalnızca `getMessage()`'i temizliyor. `exc_info` / traceback metinleri ve uvicorn erişim logları (`?token=` içerebilir) temizlenmiyor. Formatter seviyesinde temizle ve uvicorn loggerlarına da filtre ekle.
- **F30.4 Eşzamanlılık hack'i.** `JobManager.set_max_concurrent`, `ThreadPoolExecutor._max_workers` özel alanını değiştiriyor. Bunun yerine kendi `threading.Semaphore` / sayaç tabanlı dağıtımını kullan, davranış testleri aynı kalsın.
- **F30.5 Uygulamanın kendi güncellemesi** (motor değil, SaveKit'in kendisi):
  - Günde bir kez `https://api.github.com/repos/Eyupbayuk31/Ytkit/releases/latest` kontrol edilsin.
  - Yeni sürüm varsa panelde ve tepside "Güncelleme var" gösterilsin.
  - "Güncelle" denince kurulum dosyası `%LOCALAPPDATA%\SaveKit\tmp`'ye indirilsin. SHA-256 sürüm notundaki değerle doğrulansın.
  - F27.7 kapanış yapılsın, kurulum `/VERYSILENT /SUPPRESSMSGBOXES` ile çalıştırılsın. Kurulum bitince servis yeniden başlasın.
  - Ayar: `appUpdates: "notify"|"auto"|"off"` (varsayılan `notify`).
- **F30.6 Motor güncelleme ayarları.**
  - `engineUpdates: "auto"|"notify"|"off"` (varsayılan `auto`)
  - `engineChannel: "stable"|"nightly"` (YouTube kırıldığında nightly gerekir)
  - Ölçülü bağlantıda otomatik güncellemeyi atla (Windows `NetworkCostType` API'si, yoksa atla).
  - Panelde bu üç ayar için düz alanlar ekle.
- **F30.7 Ayar yedeği.** `GET /api/settings/export` (JSON indir) ve `POST /api/settings/import`: doğrulama + `dryRun` farkı. Panelde iki düğme.
- **F30.8 Tanılama paketi.** `GET /api/diagnostics.zip` içinde şunlar olsun: son 2000 log satırı, `--self-test` çıktısı, ayarlar (token yok), platform sağlığı, motor sürümleri. Panelde "Tanılama paketi indir".
- **F30.9 Kaldırıcı eksikleri.** `[UninstallDelete]` şunları silmiyor:
  - `panel-window` profil klasörü
  - `HKCU\Software\Classes\AppUserModelId\SaveKit.Downloader` kayıt anahtarı
  - F27.1 Run anahtarı
  - motor runtime'ı (F28.1)

  Ekle. `uninstall.ps1`'i de aynı listeye eşitle. İndirilen dosyalara asla dokunma (mevcut kural).

---

## F31: Arka ucu hazır olup panelde arayüzü olmayan özellikler (P1, yalnızca işlevsel arayüz)

Bu özelliklerin API'si ve ayarı var ama panelde **hiçbir yerden** kullanılamıyor. Hepsini mevcut bileşenlerle, düz form ve liste olarak ekle. Her biri `design-backlog.md`'ye satır olarak gitsin. Bazıları zaten listede (#5, #6, #7); onları "işlevsel eklendi" diye güncelle.

| # | Özellik | Arka uç | Panelde şu an |
| - | --- | --- | --- |
| 1 | Çakışma politikası `onConflict` (rename/skip/overwrite) | `config.py` | yok |
| 2 | Emoji temizleme `stripEmoji` | `config.py`, `naming.py` | yok |
| 3 | Şablon önizleme | `POST /api/naming/preview` | yok (şablon alanı var, önizleme yok) |
| 4 | Kural motoru `rules` (koşul → klasör/şablon/hazır ayar/etiket) | `rules.py` | yok |
| 5 | Kütüphaneyi yeniden düzenle + geri al | `POST /api/library/reorganize`, `/undo` | yok |
| 6 | Dosyadan içe aktar (txt/csv/html, `dryRun` önizleme) | `POST /api/import` | yok |
| 7 | Kuyruğu dışa aktar (txt/csv/json) | `GET /api/export/queue` | yok |
| 8 | Liste/kanal sayfalı öğe seçimi ve filtreler (süre, tarih, başlık, shorts/canlı hariç, arşivde olmayanlar) | `POST /api/info/items` | yok |
| 9 | Liste öğelerini alt iş olarak indir `playlistAsChildJobs` + üst iş ilerlemesi (`job.children`) | `jobs.py` | ayar yok, üst/alt görünüm yok |
| 10 | Yeniden deneme ayarları `retry` (deneme sayısı, geri çekilme, kategori bazlı) | `config.py` | yok |
| 11 | Sessiz saatler, etkin saatler, gün/saat hız takvimi | `scheduler.py` | yok |
| 12 | Alan adı başına eşzamanlılık `perDomainConcurrency` | `jobs.py` | yok |
| 13 | İşi ileri bir zamana planla | `POST /api/jobs/{id}/schedule` | yok |
| 14 | Sürükleyerek sıralama | `POST /api/jobs/reorder` | yok. İşlev için "yukarı/aşağı" düğmesi yeterli; sürükle-bırak tasarım turunda |
| 15 | Son pano algılamaları listesi | `GET /api/clipboard/recent` | yok |
| 16 | İş başına hız sınırı | `POST /api/jobs/{id}/rate-limit` | yok (yalnızca genel hız sınırı ayarı var) |

**Kabul ölçütü:** Her satır panelden uçtan uca kullanılabilir olmalı (ayar kaydedilip yeniden açılınca korunmalı). 422 alan hataları ilgili alanın yanında metin olarak görünmeli (`fields` anahtarı zaten dönüyor).

> `App.tsx` 1657 satır. Yeni ekranları `dashboard/src/pages/` altında ayrı dosyalara koy: `RulesPage.tsx`, `SchedulePage.tsx`, `ImportExport.tsx`. `App.tsx`'e yalnızca yönlendirme ekle. Mevcut sayfaları taşıma ya da yeniden düzenleme, bu tasarım turunun işi.

---

## F32: Yeni özellikler (P2)

- **F32.1 Abonelik / izleme listesi.** Kanal, oynatma listesi ya da profil URL'si eklenir. Servis belirli aralıklarla (varsayılan 6 saat) `/api/info/items` mantığıyla yeni öğeleri bulur, arşivde olmayanları kurallara göre kuyruğa ekler.
  - Tablo: `subscriptions(id, url, platform, title, interval_min, last_checked_at, last_item_id, filters_json, preset, enabled)`. Göç ile ekle.
  - API: `GET/POST/PATCH/DELETE /api/subscriptions`, `POST /api/subscriptions/{id}/check-now`.
  - Panelde liste + form (işlevsel).
- **F32.2 Altyazı ve çeviri seçenekleri.** Dil seçimi, otomatik altyazı, SRT/VTT/ASS dönüştürme, videoya gömme. Hazır ayar alanlarına ekle.
- **F32.3 Bölüm (chapter) bazlı kesme.** `/api/info` bölümleri dönsün. Kullanıcı bölüm seçip yalnızca onları ya da her bölümü ayrı dosya olarak indirsin (yt-dlp `--split-chapters` / `download_sections`).
- **F32.4 SponsorBlock ile indirmede kesme.** İndirme sırasında sponsor bölümlerini kaldırma ya da bölüm olarak işaretleme (yt-dlp `sponsorblock_remove` / `sponsorblock_mark`). Hazır ayar seçeneği olsun.
- **F32.5 Ses son işleme.** Ses normalizasyonu (ffmpeg `loudnorm`), sessizlik kırpma, kapak resmini kare kırpma. Hazır ayar alanları.
- **F32.6 Kütüphane arama.** Geçmişte tam metin arama (SQLite FTS5: başlık, yükleyen, etiket), etiket filtreleme. `GET /api/library/search?q=`.
- **F32.7 Disk kotası ve temizlik.** `storageQuotaGb` dolmak üzereyken uyarı ver. "X günden eski indirmeleri Geri Dönüşüm Kutusu'na taşı" kuralı (isteğe bağlı, varsayılan kapalı, önizlemeli). Mevcut `trash.py` kullanılsın.
- **F32.8 Bildirim eylemleri.** Hata bildirimine "Tekrar dene" düğmesi. Protocol activation için `savekit://retry/<jobId>` URI şeması HKCU'ya kaydedilsin. Gelen çağrı çalışan servise iletilsin (ikinci açılış → yerel HTTP).
- **F32.9 Yerel API anahtarları (isteğe bağlı).** Başka betiklerin (ör. bir AutoHotkey kısayolu) indirme başlatabilmesi için panelden iptal edilebilir, yalnızca `download` kapsamlı ek token'lar.

---

## F33: Kalite ve yayın (P3)

- **F33.1 Tek sürüm kaynağı.** Sürüm şu an 6 yerde elle yazılıyor: `pyproject.toml`, `savekit_service/__init__.py`, `savekit.iss`, `extension/wxt.config.ts`, `extension/package.json`, `dashboard/package.json`.
  - `scripts/bump_version.py <x.y.z>` hepsini güncellesin.
  - CI'da hepsinin eşit olduğunu doğrulayan bir test olsun.
- **F33.2 Panel testleri.** Dashboard'da hiç test yok. `vitest` + `@testing-library/react` ekle. `api.ts`'in token bootstrap, WS yeniden bağlanma ve hata ayrıştırma davranışları ile F31 formlarının kaydetme ve yükleme akışını test et. CI'a ekle.
- **F33.3 Uçtan uca duman testi.** Servis + panel için Playwright: servis başlat, paneli aç, sahte motorla (`SAVEKIT_FAKE_ENGINE=1`) bir indirme kuyruğa al, tamamlanmayı gör. Ağ kullanma.
- **F33.4 Sürüm iş akışı.** `v*` etiketinde GitHub Actions şunları yapsın:
  - Windows'ta `build_release.ps1` + Inno Setup
  - `SaveKit-Setup-x.y.z.exe`, SHA-256 dosyası ve eklenti zip'i Release'e eklensin
  - Sürüm notunda SHA-256 bulunsun (F30.5 bunu okuyacak)
- **F33.5 Belgeler.**
  - `installer/README.md` hâlâ "F11 fazında eklenecektir" diyor. Gerçek kurulum, güncelleme ve kaldırma adımlarıyla yeniden yaz.
  - `docs/troubleshooting.md`'ye otomatik başlatma, port, JS runtime ve eklenti yeniden yükleme bölümlerini ekle.
  - README'ye geliştirme kurulumunu ekle: venv, `npm ci`, servisi ve paneli çalıştırma.
- **F33.6 Küçük temizlikler.**
  - `HTTP_422_UNPROCESSABLE_ENTITY` yerine `HTTP_422_UNPROCESSABLE_CONTENT` (deprecation uyarısı).
  - `fastapi.testclient` uyarısı için test bağımlılığını güncelle.
  - `.gitignore`'a `installer/dist`, `installer/build`, `installer/output` ekle.

---

## Tasarım turuna bırakılanlar (Gemini dokunmaz, Claude yapacak)

Bu listeyi `docs/design-backlog.md`'ye taşı ve fazlar ilerledikçe güncelle:
- Eklenti ikonları (16/32/48/128) ve rozet renkleri
- Tepsi ikonunun durum varyantları (boşta / iniyor / hata / duraklatıldı)
- Exe ve kurulum ikonu, kurulum sihirbazı görselleri
- `installer/first_run.html`'in panelin kurulum sihirbazıyla birleştirilmesi ya da yeniden tasarlanması
- F29.5 yinelenen indirme durumu, F29.11 eklenti güncellendi bilgisi
- F31'deki tüm yeni form ve listeler, sürükle-bırak sıralama
- F32 abonelik ekranı, bölüm seçici, kütüphane arama
- Bildirim (toast) görsel düzeni

---

## Özet kontrol listesi

- [ ] F27 Otomatik başlatma ve yaşam döngüsü
- [ ] F28 Kurulu sürümde motorlar (işçi süreci, JS runtime, PyInstaller)
- [ ] F29 Eklenti ↔ servis senkronu
- [ ] F30 Sağlamlık, güvenlik, uygulama güncellemesi
- [ ] F31 Panelde eksik işlevsel arayüzler
- [ ] F32 Yeni özellikler
- [ ] F33 Kalite ve yayın
- [ ] Her faz: testler yeşil, `api.md` / `decisions.md` / `design-backlog.md` güncel, CSS'e dokunulmadı
