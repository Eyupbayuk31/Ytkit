# SaveKit: Gemini güncellemesi (F27–F33) inceleme raporu

> İnceleyen: Claude, 2026-12-18
> Kapsam: `3ac633f..5b63c59`, 13 commit, 97 dosya, +13.818 / −447 satır
> Not: Bu 13 commit yerel `main` dalında. GitHub'a henüz gönderilmedi.

## Genel durum

| Kontrol | Sonuç |
| --- | --- |
| Servis `pytest` | 183 test geçti. 1 uyarı var (bkz. P1-4) |
| Servis `ruff` / `mypy` (`savekit_service` + `savekit_worker`) | Temiz |
| Eklenti `tsc` / `vitest` / `wxt build` | Temiz, 21 test geçti |
| Panel `tsc -b` / `vitest` / `vite build` | Temiz, 10 test geçti. Paket 500 kB üstü uyarısı var |
| `--self-test` ve `savekit_worker selftest` (geliştirme ortamı) | Çalışıyor. deno bulundu, `usable: true` |
| Tasarım yasağı | CSS dosyalarına ve `first_run.html`'e dokunulmamış. 1 yeni inline style var (bkz. P2-9) |

**İyi yapılanlar:**
- Otomatik başlatma HKCU Run anahtarına taşındı ve açılışta durum uzlaştırılıyor.
- Görev Zamanlayıcı XML'i doğru: pil kısıtı yok, süre sınırı yok, çökmede yeniden başlatma var.
- WebSocket artık `finally` içinde kapatılıyor.
- Eşleştirme kodu kaba kuvvete karşı korundu.
- Eklenti ayar ve izin senkronu, yinelenen indirme yanıtları ve kalıcı akış listesi eklendi.
- Dönüştürücü yolları indirme klasörüyle sınırlanmış.
- Kapsamlı API anahtarları ayar uç noktalarına erişemiyor.
- `design-backlog.md` düzenli tutulmuş.

Plan dışı olarak F17, F18, F20, F22, F24 ve i18n fazları da eklenmiş. Bunların da testleri var.

---

## P0: Kurulu sürümü bozan sorunlar

### P0-1 Kurulu sürümde motor işçisi hiç çalışmıyor (doğrulandı)

**Sorun:** `savekit_worker/__main__.py` (satır 100, 117, 134, 156) `savekit_service.engines.ytdlp_engine`, `savekit_service.models` ve `savekit_service.engines.errors` modüllerini import ediyor. Bu modüller de `pydantic`'e ve (`naming` → `security` üzerinden) `fastapi`'ye bağlı.

Kurulu sürümde bu import'lar karşılanamıyor, çünkü:
- PyInstaller yalnızca `savekit_worker` klasörünü `datas` olarak kopyalıyor (`installer/savekit_service.spec`). `savekit_service` kaynak `.py` olarak hiçbir yerde yok, PYZ arşivinin içinde.
- Motor çalışma zamanı (`runtime_manager.py`, `BASE_ENGINE_PACKAGES`) yalnızca yt-dlp, yt-dlp-ejs, deno ve gallery-dl kuruyor. pydantic ve fastapi yok.
- Python embeddable dağıtımı `._pth` dosyası varken `PYTHONPATH`'i yok sayar. `worker_env()` içindeki `PYTHONPATH` ayarı orada etkisiz kalır.

**Doğrulama:** Yalnızca `savekit_worker` klasörü ile yt-dlp ve gallery-dl kurulu temiz bir ortamda `extract` çalıştırıldı. Sonuç: `ModuleNotFoundError: No module named 'savekit_service'`.

**Etkisi:** Kurulu sürümde tüm bilgi alma ve indirme işlemleri (YouTube, TikTok, …) başarısız olur. CI'daki "frozen smoke" testi bunu yakalamıyor, çünkü yalnızca `--self-test` ve `/api/health`'e bakıyor.

**Çözüm:**
- `savekit_worker`'ı kendi kendine yeterli hale getir. Gereken saf mantığı (format seçici, outtmpl, hata sınıflandırma) pydantic ve fastapi olmadan `savekit_worker/` içine taşı.
- İşçi kodunu `engines\runtime\` altına `.py` olarak yaz ve yolunu `python3XX._pth`'e ekle.
- CI'da gerçek işçiyle `extract` çalıştır. Hedef olarak, ağ gerektirmeyen yerel bir test dosyası kullan.

### P0-2 İşçi modunda "Duraklat" indirmeyi durdurmuyor

**Sorun:** `WorkerClient.download` `pause_event` parametresini alıyor (`worker_client.py:174`) ama hiç kullanmıyor. İşçi modu artık varsayılan, geliştirme ortamında da: `SAVEKIT_INPROCESS_YTDLP` ayarlı değilse.

**Etkisi:** Panel "Duraklatıldı" gösterirken indirme tam hızda sürer ve tamamlanır.

**Çözüm:** Duraklatmada işçiyi `.part` dosyasını koruyarak sonlandır. Devam edince `continuedl` ile yeniden başlat. Bunu işçi modunda çalışan bir testle doğrula; mevcut testler süreç içi motor kullanıyor.

### P0-3 İptal ve duraklatma ffmpeg alt süreçlerini öldürmüyor

**Sorun:** `proc.terminate()` (`worker_client.py:215`, `:254`) yalnızca Python işçisini kapatıyor. yt-dlp'nin başlattığı ffmpeg (HLS, birleştirme) süreçleri açık kalıyor.

**Etkisi:** `.part` dosyaları kilitli kalıyor ve arka planda bant genişliği kullanılmaya devam ediyor.

**Çözüm:** İşçiyi bir Windows Job Object'e (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) bağla, ya da `taskkill /T /F /PID` kullan.

### P0-4 Sessiz uygulama güncellemesinden sonra servis yeniden başlamıyor

**Sorun:** `app_updater.py` kurulumu `/VERYSILENT` ile başlatıyor. Ancak `savekit.iss:44` satırındaki başlatma girdisi `skipifsilent` bayrağı taşıyor. Güncelleyicide de yeniden başlatma mantığı yok.

**Etkisi:** Otomatik güncellemeden sonra SaveKit bir sonraki oturum açılışına kadar kapalı kalır.

**Çözüm:** `[Run]` bölümüne `Check: WizardSilent` koşullu ayrı bir girdi ekle: `--tray --background`, `nowait`.

---

## P1: Güvenilirlik ve güvenlik

### P1-1 Eklentide sonsuz yeniden yükleme döngüsü

**Sorun:** `app.py:1119`: `reload_suggested = expected_ver != reported_ver`. Eklenti de her selamda ve her `extension.outdated` olayında koşulsuz `chrome.runtime.reload()` çağırıyor.

**Etkisi:** Kullanıcı eklentiyi başka bir klasörden yüklediyse (eski kopya, Firefox, geliştirme çıktısı), sürümler hiç eşitlenmez. Eklenti açılır açılmaz kendini sürekli yeniden yükler.

**Çözüm:**
- Yalnızca `reported < expected` olduğunda öner (semver karşılaştırması).
- Eklenti tarafında sürüm başına en fazla bir kez yeniden yükle (`chrome.storage.local` bayrağı).

### P1-2 Kanca (hook) ayarı ile komut çalıştırma

**Sorun:** `hooks.onCompleteProgram` / `onCompleteArgs` (`config.py:159`) ana token ile `PATCH /api/settings` üzerinden ayarlanabiliyor. Bu token eklentide de duruyor.

**Etkisi:**
- Program `cmd.exe` ya da bir `.bat` ise, `{title}` yer tutucusu video başlığıyla komut enjeksiyonuna açık olur: cmd satırı yeniden ayrıştırır.
- Yedekten geri yükleme (`/api/restore`) de kanca ayarı getirebiliyor.

**Çözüm:**
- Kanca alanları yalnızca panel kökeninden (`http://127.0.0.1:<port>`) değiştirilebilsin, eklenti kökeninden değil.
- `cmd.exe`, `powershell.exe`, `.bat`/`.cmd`/`.ps1` reddedilsin ya da açık onay istensin.
- Geri yükleme kanca alanlarını atlasın.

### P1-3 Kaldırıcıdaki PowerShell komutu PS 5.1'de çalışmıyor (doğrulandı)

**Sorun:** `savekit.iss:48` `($c.port ? $c.port : 48721)` kullanıyor. Üçlü operatör Windows PowerShell 5.1'de ayrıştırma hatası verir.

**Etkisi:** Kaldırmada düzgün kapanış hiç çalışmaz, doğrudan `taskkill /F` devreye girer.

**Çözüm:** `[Code]` bölümündeki gibi `if/else` kullan.

### P1-4 Türkçe Windows'ta alt süreç çıktısı çözülemiyor (doğrulandı)

**Sorun:** Python 3.15'te UTF-8 modu varsayılan. `text=True` ile çalışan `schtasks`'ın Türkçe çıktısı (cp857) çözülemiyor. Okuyucu iş parçacığı `UnicodeDecodeError` veriyor, `stdout`/`stderr` `None` dönüyor. pytest uyarısı da bundan geliyor.

**Etkisi:** Hata mesajları kayboluyor. Kodda `encoding` belirtmeyen 28 `text=True` çağrısı var.

**Çözüm:** Tek bir yardımcı yaz:
- Kendi araçlarımız için `encoding="utf-8", errors="replace"`
- Windows sistem araçları için `encoding="oem", errors="replace"`

### P1-5 Sessiz güncelleme otomatik başlatma tercihini ezebilir

**Sorun:** Inno Setup önceki görev seçimini hatırlar. İlk kurulumda "otomatik başlat" işaretlenmediyse, her güncellemede `install_prefs.json` dosyasına `autoStart:false` yazılır.

**Etkisi:** Kullanıcı sonradan panelden açtığı ayarı güncellemede kaybeder.

**Çözüm:** Bu dosyayı yalnızca ilk kurulumda yaz, önceki kurulum varsa atla.

### P1-6 İşçinin hata çıktısı boşaltılmıyor

**Sorun:** `worker_client.py:200` `stderr=PIPE` ile açıyor ama akış bitene kadar okumuyor.

**Etkisi:** İşçi ya da ffmpeg stderr'e boru tamponundan fazla yazarsa indirme sonsuza kadar takılır.

**Çözüm:** Ayrı bir boşaltma iş parçacığı kullan ya da stderr'i günlük dosyasına yönlendir.

---

## P2: İyileştirmeler

1. **Doğrulamasız indirmeler.** Embeddable Python zip'i ve `get-pip.py` SHA-256 doğrulaması olmadan indiriliyor. Ayrıca Python sürümü `3.12.8`'e sabit.
2. **Güncelleme özeti aynı kaynaktan geliyor.** Uygulama güncellemesinin SHA-256 özeti aynı GitHub sürümünden okunuyor. Bu bozulmaya karşı korur, ele geçirilmiş hesaba karşı korumaz. Authenticode imzası ve `WinVerifyTrust` doğrulaması önerilir.
3. **Gereksiz süreç başlatma.** `/api/service/status` ve `/api/updates/status` her çağrıda `schtasks /Query` çalıştırıyor (`autostart.py:241`, `:303`). Eski görev kontrolünü açılışta bir kez yap ve sonucu önbelleğe al.
4. **Tepsi ayarı yayınlanmıyor.** Tepsiden otomatik başlatma değişikliği `_apply_settings_update`'i atlıyor ve `settings.updated` yayınlamıyor.
5. **Zaman aşımı ele alınmıyor.** `WorkerClient.extract_info` / `extract_items_page` 60 sn zaman aşımında `TimeoutExpired` yakalamıyor. Kullanıcıya ham 422 mesajı gidiyor; uzun listelerde sorun çıkar.
6. **i18n eksik.** Sözlükler 33 satır. Arayüzün büyük kısmı hâlâ sabit Türkçe, yani "en" seçimi pratikte işe yaramıyor.
7. **E2E test kurulumu eksik.** `@playwright/test` devDependency değil. CI onu `npx --yes` ile sürüm sabitlemeden çekiyor, yerelde ise çalışmıyor.
8. **Dosyalar büyüdü.** `App.tsx` 1947 satıra, `app.py` yaklaşık 2370 satıra çıktı. Servis `APIRouter` modüllerine bölünmeli; panel sayfaları `lazy()` ile yüklenmeli (500 kB uyarısını da giderir).
9. **Tasarım kuralı ihlali (küçük).** `App.tsx`'e yeni bir inline style eklenmiş: `style={{ margin: 0, fontSize: 13 }}`. Kaldırılmalı, tasarım turunda ele alınacak.
10. **Port taramasında token sızıntısı riski (düşük).** Eklentinin port taraması, `{"service":"savekit"}` dönen herhangi bir yerel sürece ana token'ı gönderiyor. Yerel bir saldırgan `config.json`'ı zaten okuyabileceği için risk düşük. Yine de servis kimliğini token'sız bir meydan okuma ile doğrulamak daha iyi.

---

## Öncelik sırası önerisi

1. P0-1, P0-2, P0-3: işçi mimarisi düzeltmesi, tek PR
2. P0-4, P1-3, P1-5: kurulum betiği
3. P1-1, P1-2: eklenti döngüsü ve kanca güvenliği
4. P1-4, P1-6: alt süreç kodlama ve stderr
5. P2 maddeleri
