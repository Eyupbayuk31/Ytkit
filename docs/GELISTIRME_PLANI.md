# SaveKit — Büyük Geliştirme Planı (Özellik Odaklı)

> **Kime:** Bu planı uygulayacak geliştirici (Gemini).
> **Kapsam:** Yalnızca **özellikler, mantık, API, veri, test ve altyapı**. **Tasarım YOK.**
> Görsel tasarım, animasyon, renk, yerleşim ve `styles.css` düzenlemeleri bu planın dışındadır; özellikler bittikten sonra ayrı bir turda (Claude) yapılacaktır.
> **Tarih:** 2026-12-15 · **Temel sürüm:** `9a469ac` (F1–F12 + kurulum sihirbazı tamam)

---

## 0. Mevcut Durum Özeti (inceleme sonucu)

| Katman | Klasör | Ne var |
| --- | --- | --- |
| Servis | `service/savekit_service/` | FastAPI + WebSocket, 127.0.0.1:48721, token kimlik doğrulama, SQLite (WAL), `JobManager` (iş parçacığı havuzu), `EngineRouter` (yt-dlp → gallery-dl → doğrudan HTTP), FFmpeg yöneticisi, motor güncelleyici (yedek + smoke test + geri alma), platform sağlık testi, geçici çerez kasası, tepsi, otomatik başlatma, Windows bildirimleri, panel uygulama penceresi, kurulum sihirbazı API'si |
| Eklenti | `extension/` | WXT MV3, 13 site adaptörü, evrensel video üstü düğme, indirme penceresi (popover), SponsorBlock atlayıcı, sağ tık menüsü, ağ akışı gözlemi, tek tıkla eşleştirme |
| Panel | `dashboard/` | React + Vite + Motion; sayfalar: Kuyruk, Geçmiş, Platformlar, Ayarlar, Sistem, Loglar; incele-sonra-indir (`PasteComposer`), kurulum sihirbazı |
| Kurulum | `installer/` | PyInstaller spec, Inno Setup, derleme betiği |
| Belgeler | `docs/` | `api.md`, `adapters.md`, `decisions.md` (ADR-001…020), `troubleshooting.md` |

### İncelemede bulunan eksikler / borçlar
1. **`clipboardWatch` ayarı var ama hiçbir yerde uygulanmıyor** (yalnızca `config.py`, `App.tsx`, `api.ts` içinde geçiyor). Panelde açılıp kapanıyor, hiçbir şey olmuyor.
2. **Veritabanı şema sürümü yok.** `db.py` yalnızca `CREATE TABLE IF NOT EXISTS` kullanıyor; yeni sütun eklemek mevcut kullanıcıların DB'sini bozar. Göç (migration) sistemi şart.
3. **`docs/api.md` güncel değil:** `/api/open-file`, `/api/pair/request|poll|requests`, `/api/extension/*`, `/api/onboarding/*`, `/api/queue/pause|resume`, `/api/archive`, `DELETE /api/jobs/{id}`, `/api/notifications/test` belgelenmemiş.
4. **Yeniden deneme yalnızca "extractor eski" hatasında** (`jobs.py::_execute_with_retry`). Ağ kopması, 429, 5xx için ayarlanabilir geri çekilmeli yeniden deneme yok.
5. **Yarım kalan işler açılışta başarısız sayılıyor** (ADR-017). Kaldığı yerden otomatik devam seçeneği yok.
6. **Kuyrukta öncelik / sıralama yok**; iş havuzu FIFO.
7. **Firefox desteği** ADR-006'da "ileride" denmiş, yapılmamış.
8. **Toplu işlem yok:** çoklu seçimle iptal/sil/tekrar dene, çoklu URL yapıştırma, dosyadan içe aktarma.
9. **Kütüphane yok:** inen dosyalar yalnızca iş kaydı olarak var; arama, etiket, yinelenen tespiti, disk kullanımı yok.
10. **CI yok:** GitHub Actions ile pytest / vitest / tsc çalışmıyor.
11. **SaveKit'in kendisi için güncelleme yok** (yalnızca motorlar güncelleniyor).

---

## 1. Gemini İçin Çalışma Kuralları (ZORUNLU)

### 1.1 Tasarım sınırı
- `dashboard/src/styles.css`, `AmbientBackdrop.tsx`, `LivingGrid.tsx`, `motionKit.tsx`, `backdropBus.ts`, eklentideki popover/düğme **görsel stilleri** değiştirilmez.
- Yeni özelliklerin arayüzü **işlevsel ve sade** olur: mevcut bileşenler (`ui.tsx` içindekiler, mevcut sınıf adları) yeniden kullanılır, yeni CSS sınıfı yazılmaz; gerekiyorsa yalnızca **sınıf adı** eklenir, stili yazılmaz.
- Her yeni ekran / bileşen için `docs/design-backlog.md` dosyasına bir satır eklenir: *bileşen adı · dosya · ne gösteriyor · hangi durumlar var (boş/yükleniyor/hata/dolu)*. Tasarım turunda bu liste kullanılacak.

### 1.2 Mimari değişmezler (bozulursa iş reddedilir)
- Servis **yalnızca 127.0.0.1** dinler (ADR-001). LAN/uzak erişim eklenmez.
- Çerezler DB'ye/loglara **asla** yazılmaz (ADR-005).
- SSRF koruması (`security.py`) her yeni URL giriş noktasında uygulanır.
- Alt süreçler konsol penceresi açmaz (ADR-013, `winproc`).
- `open-file` hiçbir koşulda çalıştırılabilir dosya açmaz (ADR-017). Yeni "dosya aç/çalıştır" özellikleri de bu kurala uyar.
- Token gerektiren her uç nokta token gerektirmeye devam eder; yeni uç noktalar varsayılan olarak token ister.
- Kullanıcı tarafından verilen komut/şablon **asla** `shell=True` ile çalıştırılmaz.

### 1.3 Süreç
- Her faz ayrı commit dizisi: `feat(f13): ...`, `feat(f14): ...` (mevcut stil).
- Her özellik için: **kod + test + `docs/api.md` güncellemesi + gerekiyorsa ADR** (`docs/decisions.md`, ADR-021'den devam).
- Testler: servis `service/tests/test_fNN_*.py` (pytest), eklenti `extension/tests/*.test.ts` (vitest). Ağ gerektiren testler mock'lanır; `conftest.py`'deki `SAVEKIT_NO_NOTIFY`, `SAVEKIT_DOWNLOAD_DIR` düzeni korunur.
- Her fazın sonunda: `pytest`, `npx vitest run`, `npx tsc --noEmit` (eklenti + panel) temiz geçmeli.
- Ayarlara eklenen her alan `UserSettings` (Python) **ve** `dashboard/src/api.ts` + `extension/lib/types.ts` tiplerine eklenir, varsayılanıyla.
- Kullanıcıya görünen metinler Türkçe (F27'de i18n altyapısına taşınacak; yeni metinleri baştan `t('anahtar')` ile yazmak tercih edilir, F27'den önce yapılıyorsa düz Türkçe kabul).

### 1.4 Öncelik etiketleri
- **P0** = temel / diğerlerinin önkoşulu · **P1** = yüksek değer · **P2** = güzel olur · **P3** = isteğe bağlı / deneysel

---

## 2. Faz Haritası ve Bağımlılıklar

```
F13 Temel & borç kapatma (P0) ──┬─► F14 Kuyruk motoru 2.0 (P0)
                                ├─► F15 Toplu indirme & içe aktarma (P1)
                                ├─► F17 Kütüphane (P1) ──► F18 Dönüştürme hattı (P1)
                                │                     └─► F19 Dosya adı & düzen (P1)
                                ├─► F16 Abonelikler / takip (P1)  [F14 + F19 gerekir]
                                ├─► F20 Canlı yayın kaydı (P2)    [F14 gerekir]
                                ├─► F21 Eklenti 2.0 (P1)
                                ├─► F22 Otomasyon & entegrasyon (P2)
                                ├─► F23 Yedekleme, bakım, tanı (P1)
                                ├─► F24 Performans (P2)
                                ├─► F25 Uygulama güncelleyici (P2)
                                ├─► F26 CI & kalite (P0, paralel yapılabilir)
                                ├─► F27 Çoklu dil altyapısı (P2)
                                └─► F28 Deneysel: transkripsiyon vb. (P3)
```

Önerilen sıra: **F13 → F26 → F14 → F19 → F15 → F17 → F18 → F23 → F21 → F16 → F20 → F24 → F22 → F25 → F27 → F28**

---

## F13 — Temel ve Borç Kapatma (P0)

### F13.1 Veritabanı göç sistemi
- **Amaç:** Şema değişikliklerini mevcut kullanıcı verisini bozmadan uygulamak.
- **Yapılacak:**
  - `service/savekit_service/migrations.py`: sıralı göç listesi `MIGRATIONS: list[tuple[int, Callable[[sqlite3.Connection], None]]]`.
  - `settings` tablosunda `meta:schema_version` (veya `PRAGMA user_version`) tutulur. `Database._init_schema` önce v1 şemasını (mevcut) kurar, sonra eksik göçleri sırayla bir işlem (transaction) içinde uygular.
  - Göç öncesi `savekit.db` dosyası `backups/db-<tarih>.sqlite` olarak kopyalanır (son 5 tutulur).
  - Göç hatasında işlem geri alınır, servis açık bir log satırıyla durur (yarım şema bırakılmaz).
- **Kabul:** Eski (v1) bir DB dosyasıyla açılış → tüm göçler uygulanır, veri korunur. Aynı DB ile ikinci açılışta hiçbir göç tekrar çalışmaz.
- **Test:** `test_f13_migrations.py` — v1 fixture DB oluştur, göçleri uygula, sütunları ve satırları doğrula; bozuk göçte geri alma.

### F13.2 Pano izleme (`clipboardWatch`) gerçek uygulaması
- **Amaç:** Ayar açıkken kopyalanan desteklenen bağlantıyı otomatik algılamak.
- **Yapılacak:**
  - `service/savekit_service/clipboard_watch.py`: Windows'ta `ctypes` ile `AddClipboardFormatListener` (gizli mesaj penceresi, ayrı iş parçacığı) — yoklama yerine olay tabanlı. Windows dışı ortamda (test/geliştirme) 1 sn yoklamalı yedek ya da no-op.
  - Algılanan metin: tek satır, http(s), SSRF kontrolünden geçen, `detect_platform` ile tanınan ya da doğrudan medya uzantılı bağlantı.
  - Aynı bağlantı 60 sn içinde tekrar bildirilmez; son 50 bağlantı bellekte.
  - Davranış ayarı `clipboardAction`: `notify` (varsayılan; bildirimde "İndir" / "İncele" düğmesi) · `queue` (doğrudan platform hazır ayarıyla kuyruğa ekle) · `panel` (panele `clipboard.detected` WS olayı gönder, panel incele akışını açar).
  - Bildirim düğmeleri protocol activation ile çalışır (`savekit://download?url=...` — F22.2 ile ortak; F22 önce yapılmadıysa yalnızca `panel` + `queue` modları).
  - Ayar değişince izleyici canlı başlar/durur (servis yeniden başlatmadan).
- **API:** `GET /api/clipboard/recent`, WS `clipboard.detected { url, platform, detectedAt }`.
- **Kabul:** Ayar kapalıyken pano hiç okunmaz. Açıkken YouTube bağlantısı kopyalanınca 1 sn içinde olay yayınlanır.
- **Test:** URL filtreleme ve tekrar engelleme saf fonksiyon olarak test edilir; Windows API kısmı mock.

### F13.3 Ayar şeması sürümleme ve doğrulama
- `UserSettings`'e `settingsVersion: int` eklenir; `db.get_settings` eski sürümleri yükseltir (mevcut `_upgrade_presets` bu çatıya taşınır).
- `PUT /api/settings` kısmi güncellemeyi destekler (`PATCH /api/settings` eklenir; yalnızca gönderilen alanlar birleştirilir). Panel ve eklenti birbirinin ayarını ezmesin.
- Geçersiz alanlar 422 + alan bazlı Türkçe hata mesajı döner.

### F13.4 API belgesini eşitleme
- `docs/api.md` tüm mevcut uç noktalarla güncellenir (yukarıdaki eksik liste). FastAPI'nin `/openapi.json` çıktısı ile karşılaştıran bir test: `test_api_doc_coverage.py` — `app.routes` içindeki her `/api/*` yolu `api.md`'de geçmeli.

### F13.5 İş kaydına yeni alanlar (göç v2)
- `jobs` tablosuna: `priority INTEGER DEFAULT 0`, `attempts INTEGER DEFAULT 0`, `scheduled_at TEXT NULL`, `source TEXT` (`panel|extension|clipboard|subscription|cli|import|api`), `subscription_id TEXT NULL`, `parent_id TEXT NULL` (liste işleri için), `media_id TEXT NULL`, `duration REAL NULL`, `thumbnail_url TEXT NULL`, `file_hash TEXT NULL`, `tags TEXT NULL` (JSON).
- `JobRecord` modeli, `_row_to_job`, `api.ts` tipi güncellenir.
- Tüm iş oluşturma noktaları `source` doldurur.

---

## F14 — Kuyruk Motoru 2.0 (P0)

### F14.1 Öncelik ve yeniden sıralama
- `JobManager` FIFO havuzu yerine **öncelik kuyruğu** (`heapq`: `(-priority, created_seq)`), sabit sayıda işçi (`maxConcurrent`), ayar değişince işçi sayısı canlı ayarlanır.
- **API:** `POST /api/jobs/{id}/priority { priority: -10..10 }`, `POST /api/jobs/{id}/move { position: "top"|"bottom"|int }`, `POST /api/jobs/reorder { ids: [...] }`.
- WS: `queue.reordered { ids }`.
- Panel: bekleyen işlerde "En üste al / En alta al" (işlevsel düğme; sürükle-bırak tasarım turuna bırakılır, backlog'a yaz).
- **Kabul:** 3 eşzamanlı sınırında 10 iş; sonuncuyu en üste al → boşalan ilk yuvada o başlar.

### F14.2 Akıllı yeniden deneme politikası
- Hata sınıflandırması (`engines/errors.py` merkezi): `network` (bağlantı koptu, zaman aşımı), `rate_limited` (429, "Too Many Requests", YouTube "Sign in to confirm you're not a bot"), `server` (5xx), `auth`, `not_found` (404/silinmiş/özel), `geo` (bölge kısıtı), `extractor_outdated`, `disk_full`, `cancelled`, `unknown`.
- Ayarlar: `retry.maxAttempts` (varsayılan 3), `retry.backoffBaseSec` (5), `retry.backoffMaxSec` (300), sınıf bazlı açık/kapalı (`auth`, `not_found`, `geo` varsayılan **yeniden denenmez**).
- Üstel geri çekilme + jitter; bekleme sırasında iş `status=waiting_retry`, `stage=retry_in`, `retryAt` alanı; WS ile geri sayım.
- `rate_limited` alan adı bazında **devre kesici**: aynı alan adında 3 ardışık 429 → o alan adındaki tüm işler X dk bekletilir (`domain.cooldown` WS olayı, Sistem sayfasında görünür).
- Mevcut extractor-güncelleme davranışı korunur, bu çatıya taşınır.
- **Test:** sınıflandırıcı için 30+ gerçek hata metni örneği; geri çekilme zamanlaması (saat mock).

### F14.3 Yarım kalan işleri sürdürme
- Ayar `resumeInterruptedOnStart` (varsayılan `true`).
- Açılışta `downloading/queued/paused` kalan işler: `true` ise eski durumlarına göre yeniden kuyruğa alınır (`paused` olan duraklatılmış kalır), yt-dlp `.part` dosyalarıyla kaldığı yerden devam eder (`continuedl`). `false` ise mevcut davranış (ADR-017).
- Geçici çerez gerektiren işler çerez TTL'i dolduğu için `needs_auth` durumuna alınır, eklenti bir sonraki bağlantıda yeniden çerez ister (WS `job.needs_auth`).

### F14.4 Zamanlanmış indirme ve sessiz saatler
- `DownloadRequest.scheduledAt` (ISO, yerel saat dilimi bilgisiyle). Zamanı gelmeyen iş `status=scheduled`.
- Ayar `quietHours: { enabled, start: "01:00", end: "07:00", mode: "pause"|"limit", limitBps }` ve `activeHours` (yalnızca bu saatlerde indir).
- Ayar `bandwidthSchedule`: gün/saat aralığına göre hız sınırı listesi (ör. hafta içi 09–18 → 2 MB/sn).
- Zamanlayıcı mevcut `_background_scheduler` yerine ayrı bir `scheduler.py` modülünde, dakikalık tik; test için saat enjekte edilebilir.
- **API:** `POST /api/jobs/{id}/schedule { at }`, `POST /api/jobs/{id}/start-now`.

### F14.5 Çalışan işin hız sınırını canlı değiştirme
- yt-dlp ratelimit'i süreç içinde değiştirilemediği için: işin `rateLimitBps` değeri değişince indirme `.part` korunarak durdurulur ve yeni sınırla devam ettirilir (pause+resume mekanizması yeniden kullanılır). Küresel sınır değişince tüm aktif işlere uygulanır.
- **API:** `POST /api/jobs/{id}/rate-limit { bps|null }`.

### F14.6 Toplu iş işlemleri
- **API:** `POST /api/jobs/bulk { ids: [...], action: "pause"|"resume"|"cancel"|"retry"|"delete"|"delete_with_files"|"priority", value? }` → her id için sonuç listesi (kısmi başarı 207 benzeri gövde, 200 döner).
- `POST /api/jobs/clear { status: "completed"|"failed"|"cancelled" }` — geçmişi temizle.
- Panel: Kuyruk ve Geçmiş'te çoklu seçim (onay kutusu) + işlem çubuğu (işlevsel).

### F14.7 Alan adı bazlı eşzamanlılık
- Ayar `perDomainConcurrency: { "default": 2, "instagram.com": 1, "tiktok.com": 1 }` — Instagram/TikTok engellerini azaltır. Kuyruk zamanlayıcısı hem küresel hem alan adı sınırına bakar.

### F14.8 Dosya silme ile iş silme
- `DELETE /api/jobs/{id}?deleteFiles=true` — `outputFiles` yalnızca indirme kökü içindeyse **Geri Dönüşüm Kutusu'na** taşınır (Windows `SHFileOperationW` / `IFileOperation`, `send2trash` paketi kabul edilebilir). Kalıcı silme yok.

---

## F15 — Toplu İndirme ve İçe Aktarma (P1)

### F15.1 Çoklu bağlantı yapıştırma
- `POST /api/download/batch { urls: [...], options, preset?, dedupe: true }` → oluşturulan işler + atlananlar (`duplicate_active`, `in_archive`, `invalid`, `blocked_ssrf`) listesi.
- Panel bağlantı kutusu: birden çok satır/boşlukla ayrılmış bağlantı algılanırsa "N bağlantı bulundu" toplu moduna geçer (incele adımı atlanır, platform hazır ayarı kullanılır). Metin içinden bağlantı ayıklama (ör. bir sohbet mesajı yapıştırıldığında) — regex ile.

### F15.2 Dosyadan içe aktarma
- `POST /api/import` (multipart): `.txt` (satır başına URL), `.csv` (`url,mode,quality,folder` sütunları), yt-dlp `--batch-file` biçimi (`#` yorum satırları), tarayıcı yer imi HTML dışa aktarımı (`<a href>`).
- Önizleme modu: `?dryRun=true` → kaç geçerli, kaç yinelenen, kaç geçersiz.
- Dışa aktarma: `GET /api/export/queue?format=txt|csv|json`.

### F15.3 Liste / kanal / profil öğe seçici
- `/api/info` büyük listelerde (ör. 2000 videolu kanal) sayfalı çalışır: `POST /api/info/items { url, offset, limit }` (yt-dlp `extract_flat` + `playlist_items`).
- Filtreler (servis tarafı): `minDuration`, `maxDuration`, `dateAfter`, `dateBefore`, `titleIncludes`, `titleExcludes`, `excludeShorts`, `excludeLive`, `onlyNotInArchive`.
- `DownloadRequest.filters` alanı; yt-dlp `match_filter` ve `daterange` ile uygulanır; gallery-dl için `--filter`.
- Liste indirmesi bir **üst iş** (`parent_id`) + her öğe için **alt iş** olarak modellenir: tek tek iptal/tekrar dene, üst işte toplam ilerleme. (Mevcut davranış tek iş içinde liste indiriyor; bu kırılmamalı — ayar `playlistAsChildJobs`, varsayılan `true`.)
- WS: `job.children { parentId, total, done, failed }`.

### F15.4 Yinelenen tespiti (kuyruğa eklemeden önce)
- URL normalizasyonu (`normalize_url`): `youtu.be/x` = `youtube.com/watch?v=x`, `shorts/x` = `watch?v=x`, izleme parametreleri (`si`, `utm_*`, `feature`, `igsh`) atılır, `m.`/`www.` eşitlenir.
- Kontrol sırası: aktif kuyrukta aynı normalize URL → `409 duplicate_active` (mevcut iş döner); arşivde aynı `platform+media_id` → `200 { alreadyDownloaded: true, job, filePath }` + `force: true` ile yine indirme seçeneği.
- Eklenti ve panel bu yanıtı "Zaten indirildi · Dosyayı aç · Yine de indir" olarak gösterir (işlevsel).

---

## F16 — Abonelikler / Takip Listesi (P1)

> Kanal, oynatma listesi, profil veya SoundCloud kullanıcısını takip et; yeni içerik çıkınca otomatik indir.

### F16.1 Veri modeli (göç v3)
```sql
CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  platform TEXT NOT NULL,
  title TEXT,
  kind TEXT NOT NULL,              -- channel | playlist | profile | user
  enabled INTEGER NOT NULL DEFAULT 1,
  interval_minutes INTEGER NOT NULL DEFAULT 180,
  options TEXT NOT NULL,           -- DownloadOptions JSON
  filters TEXT,                    -- F15.3 filtreleri JSON
  target_dir TEXT,                 -- null = varsayılan şablon
  filename_template TEXT,
  only_new_after TEXT,             -- abonelik anından önceki içerikleri alma
  max_items_per_check INTEGER DEFAULT 20,
  keep_last INTEGER,               -- yalnızca son N dosyayı tut (eskileri çöpe)
  needs_cookies INTEGER DEFAULT 0,
  last_checked_at TEXT, last_new_at TEXT, last_error TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE subscription_seen (
  subscription_id TEXT, media_id TEXT, seen_at TEXT,
  PRIMARY KEY (subscription_id, media_id)
);
```

### F16.2 Denetleyici
- `subscriptions.py`: zamanlayıcı (F14.4) her abonelik için `interval_minutes` dolunca `extract_flat` ile son `max_items_per_check` öğeyi çeker, `subscription_seen` ve arşivde olmayanları **filtrelerden geçirip** kuyruğa ekler (`source=subscription`, `subscription_id`).
- YouTube kanalları için önce hafif RSS (`https://www.youtube.com/feeds/videos.xml?channel_id=...`) denenir — hızlı ve kota dostu; olmazsa yt-dlp.
- İlk eklemede `only_new_after = now`: geçmiş içeriği indirmez (kullanıcı isterse "Son N içeriği de indir" seçeneği).
- Aynı anda en fazla 2 abonelik denetimi; alan adı devre kesicisine (F14.2) uyar.
- Çerez gerektiren abonelikler (ör. Instagram profili) eklenti bağlı ve izinliyse çerez ister (WS `subscription.needs_cookies` → eklenti arka planı `site_permissions` 'always' ise çerezi otomatik gönderir).
- `keep_last`: yeni dosya indikçe en eski dosyalar Geri Dönüşüm Kutusu'na.

### F16.3 API
- `GET/POST /api/subscriptions`, `GET/PATCH/DELETE /api/subscriptions/{id}`, `POST /api/subscriptions/{id}/check-now`, `POST /api/subscriptions/{id}/mark-all-seen`, `GET /api/subscriptions/{id}/items` (son görülenler + durumları).
- WS: `subscription.checked { id, newCount, error }`.
- Eklenti: kanal/profil sayfasında "Takip et" eylemi (adaptörlerin `kind: 'profile'` hedeflerinde + popup'ta).
- Panel: yeni sayfa anahtarı `subscriptions` (işlevsel liste + form; tasarım backlog'a).
- Dışa/içe aktarma: OPML (YouTube abonelik dışa aktarımı ile uyumlu) `GET /api/subscriptions/export.opml`, `POST /api/subscriptions/import`.

### F16.4 Kabul
- Sahte extractor ile: 5 öğeli kanal ekle → hiçbiri inmez; 2 yeni öğe "çıkar" → yalnızca 2 iş oluşur; tekrar denetimde 0.

---

## F17 — Kütüphane (P1)

### F17.1 Dizin (göç v4)
```sql
CREATE TABLE library_items (
  id TEXT PRIMARY KEY,
  job_id TEXT,                 -- null olabilir (klasör taramasıyla bulunanlar)
  path TEXT NOT NULL UNIQUE,
  platform TEXT, media_id TEXT, url TEXT,
  title TEXT, uploader TEXT, upload_date TEXT,
  media_type TEXT, ext TEXT, size INTEGER,
  duration REAL, width INTEGER, height INTEGER, vcodec TEXT, acodec TEXT,
  hash_quick TEXT,             -- ilk+son 1 MB + boyut (hızlı)
  hash_full TEXT,              -- isteğe bağlı sha256
  tags TEXT, favorite INTEGER DEFAULT 0, rating INTEGER,
  added_at TEXT, last_seen_at TEXT, missing INTEGER DEFAULT 0
);
CREATE VIRTUAL TABLE library_fts USING fts5(title, uploader, tags, content='library_items');
```
- Tamamlanan her iş kütüphaneye işlenir (`ffprobe` ile süre/çözünürlük/codec).
- `POST /api/library/rescan`: indirme kökünü tarar, SaveKit dışında eklenen medyayı da ekler, silinenleri `missing=1` yapar. Arka planda, ilerleme WS ile.
- Mevcut geçmiş işler için tek seferlik geri doldurma (backfill) göçü.

### F17.2 Arama ve filtreleme
- `GET /api/library?q=&platform=&type=&uploader=&tag=&favorite=&minDuration=&sort=added|title|size|duration&order=&offset=&limit=` (FTS5).
- `GET /api/library/facets` → platform/uploader/etiket/tür sayıları.

### F17.3 İşlemler
- `PATCH /api/library/{id}` (etiket, favori, puan, başlık), `POST /api/library/{id}/open`, `/reveal`, `DELETE /api/library/{id}?deleteFile=true` (çöpe).
- `POST /api/library/{id}/redownload` — farklı kalitede yeniden indir (orijinal URL ile).

### F17.4 Yinelenen dosyalar
- `GET /api/library/duplicates` → aynı `platform+media_id` **veya** aynı `hash_quick` grupları, önerilen tutulacak dosya (en yüksek çözünürlük/en büyük).
- `POST /api/library/duplicates/resolve { keep: id, remove: [ids] }` (çöpe).

### F17.5 Disk kullanımı istatistiği
- `GET /api/stats/storage` → toplam, platform/uploader/tür bazında boyut, en büyük 20 dosya, boş disk alanı.
- `GET /api/stats/activity?range=7d|30d|1y` → gün bazında indirilen adet/bayt (gerçek veriden; uydurma yok — ADR-009 ilkesi).

### F17.6 Panel
- Yeni sayfa anahtarı `library` (liste + arama + filtre; ızgara/kapak görünümü tasarım turunda). Küçük resimler: `GET /api/library/{id}/thumb` — ffmpeg ile üretilip `data_dir/thumbs/` altında önbelleklenir (yerel dosyadan; dış istek yok).

---

## F18 — Dönüştürme ve Son İşlem Hattı (P1)

### F18.1 İş türü: `convert`
- Kuyruğa yalnızca indirme değil **dönüştürme işi** de girebilsin: `POST /api/convert { inputs: [libraryId|jobId], recipe, outputDir? }`. Aynı kuyruk, aynı ilerleme protokolü (ffmpeg `-progress pipe:1` ayrıştırılır).
- Girdi yolları indirme kökü veya kütüphane içinde olmalı (yol kaçışı engellenir).

### F18.2 Hazır tarifler (recipe)
| Tarif | Açıklama |
| --- | --- |
| `compat_h264` | Her cihazda açılır: H.264 High + AAC, `yuv420p`, `+faststart` |
| `target_size` | Hedef boyuta sıkıştır (ör. 8 / 25 / 50 / 100 MB — Discord, WhatsApp, e-posta); iki geçişli bitrate hesabı, gerekirse çözünürlük düşürme |
| `audio_extract` | Videodan ses çıkar (mp3/m4a/opus/flac/wav, bitrate) |
| `audio_normalize` | EBU R128 `loudnorm` iki geçiş (ses düzeyi eşitleme) |
| `trim` | Başlangıç/bitiş ile kesme (`-c copy` hızlı mod + yeniden kodlamalı hassas mod) |
| `split_chapters` | Bölümlere göre ayrı dosyalar (yt-dlp `split_chapters` veya ffmpeg) |
| `gif` / `webp_anim` | Mevcut `convert_to_gif` genişletilir: fps, genişlik, palet, döngü |
| `merge` | Birden çok dosyayı birleştir (concat demuxer; uyumsuzsa yeniden kodla) |
| `remux` | Kapsayıcı değiştir (mkv↔mp4) kayıpsız |
| `rotate` / `crop_vertical` | 90° döndürme, dikey (9:16) kırpma |
| `thumbnail_frame` | Belirli saniyeden kare yakala (png/jpg) |
| `strip_metadata` | Tüm meta veriyi sil (gizlilik) |

- Kullanıcı tarifleri: `settings.customRecipes` — **yalnızca beyaz listeli parametreler** (codec, crf, preset, bitrate, ölçek, fps). Serbest ffmpeg argümanı **kabul edilmez**.
- Donanım hızlandırma (opsiyonel, P2): `h264_nvenc` / `h264_qsv` / `h264_amf` varlığı `ffmpeg -encoders` ile algılanır; ayar `hwaccel: auto|off`.

### F18.3 İndirme sonrası otomatik tarif
- Platform hazır ayarlarına ve aboneliklere `postProcess: [recipe...]` alanı. Ör. "TikTok indir → `compat_h264`", "SoundCloud → `audio_normalize`".
- `keepOriginal: bool`.

### F18.4 Meta veri / etiket düzenleyici
- `GET/PUT /api/library/{id}/tags` — ses dosyalarında ID3/Vorbis/MP4 etiketleri (başlık, sanatçı, albüm, yıl, kapak resmi). `mutagen` bağımlılığı eklenir (saf Python, PyInstaller uyumlu).
- Toplu düzenleme: aynı albüm adını N dosyaya yaz.

---

## F19 — Dosya Adı ve Düzenleme Kuralları (P1)

### F19.1 Şablon motoru
- Mevcut `{platform}/{uploader}/{date}_{title}.{ext}` → yt-dlp dönüştürmesi (`ytdlp_engine.py` ~465. satır) merkezi `naming.py` modülüne taşınır; gallery-dl ve doğrudan motor da aynı motoru kullanır.
- Yeni belirteçler: `{id}`, `{year}`, `{month}`, `{day}`, `{time}`, `{resolution}`, `{fps}`, `{vcodec}`, `{duration}`, `{playlist}`, `{playlist_index}`, `{channel_id}`, `{subscription}`, `{ext}`, `{index}` (galeri öğesi), `{title:40}` (kesme), `{uploader|unknown}` (varsayılan değer), `{date:%Y-%m}` (biçim).
- Windows güvenli ad: yasak karakterler, ayrılmış adlar (`CON`, `NUL`…), sondaki nokta/boşluk, 240 karakter yol sınırı (uzun yolda başlık kısaltılır, uzantı korunur), emoji/kontrol karakteri seçeneği (`stripEmoji`).
- **API:** `POST /api/naming/preview { template, sample?: jobId|libraryId }` → örnek dosya yolu + uyarılar.

### F19.2 Çakışma politikası
- Ayar `onConflict: rename|skip|overwrite` (varsayılan `rename` → `ad (2).mp4`).

### F19.3 Kurallar (rule engine)
- `settings.rules`: sıralı liste; koşul (`platform`, `mediaType`, `uploader`, `durationGt/Lt`, `titleMatches` [regex, 200 karakter sınırı, zaman aşımı korumalı], `source`) → eylem (`folder`, `template`, `preset`, `postProcess`, `tags`).
- Ör. "Süre < 60 sn ve platform=youtube → `Shorts/` klasörü", "mediaType=audio → `Müzik/{uploader}/`".
- İş başlamadan önce değerlendirilir; hangi kuralın uygulandığı iş kaydına yazılır (`appliedRule`).
- **Test:** kural eşleştirme tablosu testleri.

### F19.4 Toplu yeniden adlandırma / taşıma
- `POST /api/library/reorganize { template, ids|filter, dryRun }` → eski→yeni yol listesi; onayla uygula; kütüphane ve iş kayıtlarındaki yollar güncellenir. Geri alma için işlem günlüğü (`reorganize_log` tablosu) + `POST /api/library/reorganize/{opId}/undo`.

---

## F20 — Canlı Yayın Kaydı (P2)

- **Kapsam:** YouTube Live, Twitch, Kick, (yt-dlp destekliyorsa) TikTok Live.
- `/api/info` yanıtına `liveStatus: none|is_live|is_upcoming|post_live|was_live`, `releaseTimestamp`.
- `mode: "live"` seçenekleri: `fromStart` (YouTube `live_from_start`), `waitForStart` (planlanmış yayını bekle, `wait_for_video`), `maxDurationSec`, `splitEveryMin` (uzun yayını parçalara böl).
- Durum: `recording` (ilerleme yüzde yerine geçen süre + boyut). "Kaydı durdur" → ffmpeg'e düzgün kapanış (dosya bozulmaz), ardından remux.
- Takip (F16) ile birleşim: abonelikte `recordLive: true` → kanal yayına girince otomatik kayıt (Twitch/Kick için denetim aralığı 2–5 dk).
- **Test:** sahte yt-dlp ile durdurma akışı, dosyanın sonlandırıldığı.

---

## F21 — Eklenti 2.0 (P1)

### F21.1 Klavye kısayolları
- `manifest.commands`: `download-current` (Alt+Shift+D: geçerli sayfa/video hazır ayarla), `download-audio` (Alt+Shift+A), `open-panel` (Alt+Shift+S). `chrome://extensions/shortcuts` üzerinden değiştirilebilir.

### F21.2 Sağ tık menüsü genişletme
- Alt menü: "Video olarak indir", "Yalnızca ses (MP3)", "En iyi kalite", "İncele…", "Bağlantıdaki tüm medyayı indir", "Takip et" (profil/kanal bağlantısında). Seçilen metindeki bağlantıları toplu indir.

### F21.3 Sayfadaki tüm medyayı topla (galeri modu)
- Popup'ta "Bu sayfadaki görseller/videolar": DOM'dan `img[src|srcset]` (en yüksek srcset), `video source`, arka plan görselleri, `a[href$=.jpg|.png|.mp4…]` + ağ gözlemi sonuçları. Boyut filtresi (min genişlik), türe göre filtre, çoklu seçim → `POST /api/download/batch` (doğrudan motor).

### F21.4 Akışta çoklu seçim
- Adaptörlü akış sayfalarında (TikTok profil, Instagram profil, X, Reddit) "Seçim modu": her hedefe onay kutusu, sayaç, "Seçilenleri indir". Adaptör `MediaTarget` listesi yeniden kullanılır.

### F21.5 Popup'tan kuyruk kontrolü
- Aktif işler: ilerleme, duraklat/devam/iptal, "Tümünü duraklat". WS olayları zaten arka plana geliyor (`background.ts`), popup'a iletilir.
- Rozet (badge): aktif iş sayısı / hata göstergesi (`chrome.action.setBadgeText`).

### F21.6 Firefox desteği
- WXT `-b firefox` derlemesi (MV2 veya MV3 gecko), `browser_specific_settings.gecko.id`, `moz-extension://` CORS zaten serviste var. `chrome.cookies` partitionKey farkları, `webRequest` farkları test edilir.
- `package.json` betikleri: `build:firefox`, `zip:firefox`. Kurulum sihirbazı (ADR-010) Firefox'u da algılasın (`about:debugging` yönergesi).

### F21.7 Adaptör sağlamlığı
- Seçici sağlık telemetrisi (yerel): her adaptör hangi seçicinin (primary/fallback N) tuttuğunu `/api/adapters/report`'a özetler → Platformlar sayfasında "fallback'e düştü" uyarısı.
- Adaptör seçicilerini **uzaktan güncelleme yok** (güvenlik); ama `adapters/selectors.json` ayrı dosyaya taşınır, böylece güncellemesi kolaylaşır.
- Vitest: her adaptör için kaydedilmiş HTML fikstürleri (`extension/tests/fixtures/<site>/*.html`) ile `findTargets` testleri.

### F21.8 SponsorBlock geliştirmeleri
- Kategori bazlı "otomatik atla / düğme göster / yalnızca işaretle / kapalı" zaten var → ek: atlanan toplam süre istatistiği servise raporlanır (`POST /api/stats/sponsorblock`), panelde sayı. Kanal bazlı beyaz liste (bu kanalda atlama). Video başına geçici kapatma.
- İndirmede `sponsorblockAction: remove|mark` için kategori seçimi popover'da (mevcut model alanı `sponsorblockCategories` zaten var, UI'ya bağlanır).

### F21.9 Kalite hafızası
- Site bazında son seçilen biçim/kalite `chrome.storage` + servis hazır ayarına "Bunu varsayılan yap" ile yazılır.

---

## F22 — Otomasyon ve Entegrasyon (P2)

### F22.1 Komut satırı aracı
- `savekit` CLI (`service/savekit_service/cli.py`, `pyproject` `[project.scripts]`): `savekit add <url> [--audio] [--quality 1080p] [--preset x]`, `savekit list`, `savekit pause|resume|cancel <id>`, `savekit import file.txt`, `savekit status`. Token'ı `config.json`'dan okur, servis kapalıysa açık hata mesajı.
- PyInstaller'da ayrı konsol exe (`savekit-cli.exe`).

### F22.2 `savekit://` protokol işleyicisi
- Kurulumda HKCU `Software\Classes\savekit` kaydı. `savekit://download?url=...&preset=audio`, `savekit://open-panel`, `savekit://inspect?url=...`.
- Protokol çağrısı **asla doğrudan indirmez**: varsayılan olarak panelde onay ister (başka sitelerin kullanıcıyı tetiklemesini engellemek için). Bildirim düğmeleri (F13.2) için tek kullanımlık nonce ile onaysız izin.

### F22.3 Windows "Gönder" / Gezgin entegrasyonu
- "SaveKit ile dönüştür" sağ tık menüsü (yerel dosyalar için F18 tarifleri), `.url`/`.txt` dosyaları için "SaveKit'e aktar". İsteğe bağlı, Ayarlar'dan aç/kapa (HKCU, yönetici gerekmez).

### F22.4 Tamamlanma kancaları (hooks)
- Ayar `hooks.onComplete`: (a) **yerel webhook** — yalnızca `http://127.0.0.1:*` adresine JSON POST (SSRF kuralının tersi: yalnızca loopback'e izin), (b) **program çalıştır** — exe yolu + sabit argüman şablonu listesi (`{path}`, `{title}`, `{url}` yer tutucuları ayrı argv öğesi olarak; shell yok), zaman aşımı 60 sn, çıktı loga.
- Olaylar: `job.completed`, `job.failed`, `subscription.new`.

### F22.5 Yerel REST API anahtarları
- Üçüncü parti yerel araçlar (AutoHotkey, Stream Deck eklentisi vb.) için kapsamlı ek token'lar: `POST /api/tokens { name, scopes: ["download","read"] }`. Ana token'dan ayrı, iptal edilebilir. DB'de yalnızca hash saklanır.

---

## F23 — Yedekleme, Bakım ve Tanı (P1)

### F23.1 Ayar ve veri yedeği
- `GET /api/backup` → zip: `settings`, `subscriptions`, `rules`, `customRecipes`, `site_permissions`, (isteğe bağlı) `jobs` + `library_items` + `download_archive`. **Token ve çerez dahil edilmez.**
- `POST /api/restore` (önizleme + birleştir/üzerine yaz seçimi). Sürüm uyumluluğu kontrolü (göç sistemiyle).
- Otomatik haftalık yedek `data_dir/backups/auto/` (son 4).

### F23.2 Bakım görevleri
- Geçmiş saklama: `historyRetentionDays` (varsayılan sınırsız) → eski tamamlanan iş kayıtlarını sil (dosyalara dokunmadan).
- `tmp/` ve yetim `.part` / `.ytdl` dosyaları temizliği (7 günden eski, aktif işe ait değilse).
- Haftalık `VACUUM` + `PRAGMA optimize`, log rotasyonu kontrolü.
- `POST /api/maintenance/run` + Sistem sayfasında son bakım raporu.

### F23.3 Tanı paketi
- `GET /api/diagnostics` → zip: son loglar (çerez/token/URL sorgu parametreleri **maskelenmiş**), motor sürümleri, ayarlar (yollar maskeli), platform sağlığı, son 50 hata özeti, sistem bilgisi (Windows sürümü, boş alan). Kullanıcı sorun bildirirken ekler.
- Log maskelemesi için birim testleri (çerez, `token=`, `X-SaveKit-Token`, `Authorization`, e-posta).

### F23.4 Token yenileme
- `config.rotate_token()` var ama uç noktası yok → `POST /api/security/rotate-token` (panel yeni token'ı alır, tüm eklenti eşleşmeleri düşer ve tek tıkla eşleştirme yeniden tetiklenir). Eşleşmiş eklentiler listesi + tek tek iptal: `GET/DELETE /api/security/clients` (eklenti başına ayrı token'a geçiş — göç).

### F23.5 Sağlık izleme genişletme
- Platform sağlık testi zamanlanmış (günlük) çalışsın (şu an yalnızca hiç sonuç yoksa çalışıyor — `app.py::_background_scheduler`).
- Kırmızıya dönen platform için bildirim (ayar ile) + otomatik motor güncelleme denemesi.

---

## F24 — Performans (P2)

- **Parçalı eşzamanlı indirme:** yt-dlp `concurrent_fragment_downloads` (HLS/DASH), ayar `fragmentConcurrency` (varsayılan 4).
- **aria2c harici indirici (opsiyonel):** motor yöneticisine aria2c (portable) indirme/güncelleme; doğrudan HTTP ve büyük dosyalarda çok bağlantılı indirme. Ayar `externalDownloader: none|aria2c`.
- **Bilgi önbelleği:** `/api/info` yanıtları 10 dk bellekte (URL normalize anahtarlı) — panelde incele + indir akışında iki kez çıkarım yapılmasın; indirme isteği info sonucunu yeniden kullanır (`infoRef`).
- **WS ilerleme kısma:** iş başına en fazla 4 olay/sn, birleştirilmiş `jobs.progress` toplu olayı (çok işli kuyrukta panel yükü).
- **DB:** `jobs(status, created_at)`, `jobs(platform)`, `library_items(platform, media_id)` dizinleri; `list_jobs` sayfalama imleci (cursor).
- **Hız geçmişi:** iş başına örneklenmiş hız (5 sn) `job_speed_samples` tablosuna (saklama 7 gün) → gerçek geçmiş grafiği için veri (ADR-009 "uydurma yok" kuralıyla uyumlu).
- **Profil:** 100 işlik kuyrukta servis bellek/CPU ölçümü, sonuç ADR'ye.

---

## F25 — SaveKit Uygulama Güncelleyici (P2)

- Şu an yalnızca motorlar güncelleniyor. Uygulamanın kendisi için:
  - GitHub Releases (bu repo) üzerinden sürüm kontrolü: `GET /api/app-update/status` (mevcut / son sürüm / sürüm notları).
  - İndirilen kurulum dosyasının **SHA-256 doğrulaması** (sürüm varlığında `.sha256` dosyası) zorunlu; doğrulanmazsa çalıştırılmaz.
  - "Şimdi güncelle": kuyruk boşalınca (veya kullanıcı onayıyla) servis kapanır, Inno Setup `/SILENT` çalışır, servis yeniden başlar.
  - Kanal: `stable` / `beta`. Kontrol sıklığı günde 1.
- `installer/build_release.ps1`: sürüm etiketi + `.sha256` üretimi + `latest.json` manifesti.
- Eklenti sürüm uyumluluğu: servis `minExtensionVersion` döner, eski eklentiye panelde/popup'ta uyarı.

---

## F26 — CI ve Kalite (P0, paralel)

- `.github/workflows/ci.yml`:
  - `service`: Python 3.11 ve 3.13, `pip install -e .[dev]`, `pytest -q`, `ruff check`, `mypy savekit_service` (önce gevşek, kademeli sıkılaştır).
  - `extension`: Node 20, `npm ci`, `npx tsc --noEmit`, `npx vitest run`, `npx wxt build` (chrome + firefox).
  - `dashboard`: `npm ci`, `npx tsc --noEmit`, `npm run build`.
  - Windows runner'da (`windows-latest`) servis testlerinin bir alt kümesi (winproc, shell_open, notifications XML).
- `pyproject.toml`'a ruff/mypy ayarları; `pre-commit` yapılandırması (opsiyonel).
- Panel için Playwright duman testi: servis test modunda başlatılır, panel açılır, bağlantı yapıştır → incele (mock motor) → indir → kuyrukta görünür. (Ekran görüntüsü karşılaştırması **yok** — tasarım değişecek.)
- Test kapsama raporu (`pytest-cov`), hedef servis ≥ %75.
- `dashboard/tsconfig.tsbuildinfo` repodan çıkarılır, `.gitignore`'a eklenir.

---

## F27 — Çoklu Dil Altyapısı (P2)

- Panel ve eklenti metinleri anahtar tabanlı sözlüklere taşınır: `dashboard/src/i18n/{tr,en}.json`, eklentide WXT `_locales` (`tr`, `en`).
- Servisin kullanıcıya dönen hata mesajları kod + parametre ile (`{ code: "disk_full", params: {...}, message: "<tr>" }`) — istemci çeviriyi yapar; geriye uyumluluk için `message`/`error` alanı korunur.
- Bildirim metinleri ayardaki dile göre.
- Ayar `language: auto|tr|en`.
- Tarih/sayı/boyut biçimleri `Intl` ile.

---

## F28 — Deneysel / İsteğe Bağlı (P3)

> Her biri ayrı ayar arkasında, varsayılan kapalı, ayrı motor olarak indirilen bileşenler. Ana kurulumu büyütmez.

1. **Yerel transkripsiyon:** `faster-whisper` (CPU, `small`/`base` modeli isteğe bağlı indirilir) → videodan `.srt` altyazı üretme tarifi (F18). Dil algılama. İnternet gerektirmez.
2. **Altyazı birleştirme/dönüştürme:** srt↔vtt↔ass, zaman kaydırma, iki dilli altyazı birleştirme.
3. **Ses ayrıştırma (stems)** — çok ağır; yalnızca araştırma notu olarak ADR'ye.
4. **Akıllı kırpma önerisi:** SponsorBlock + bölüm bilgisiyle "yalnızca içerik" klibi.
5. **Görsel toplu işleme:** WebP/AVIF → JPG/PNG toplu, EXIF temizleme, boyutlandırma (Pillow zaten bağımlılık — tepsi ikonu için).
6. **Yerel ağ paylaşımı / telefondan gönderme:** ADR-001 ile çelişir → **yapılmaz**; yalnızca gelecekte açık onaylı ayrı bir mod olarak tartışılmak üzere not.

---

## 3. Tasarım Turuna Devredilecekler (Gemini doldurur → Claude yapar)

`docs/design-backlog.md` biçimi:

```md
| # | Bileşen / ekran | Dosya | Faz | Durumlar | Not |
| - | --- | --- | --- | --- | --- |
| 1 | Abonelikler sayfası | dashboard/src/pages/Subscriptions.tsx | F16 | boş, liste, form, hata, denetleniyor | sürükle-bırak yok |
```

Beklenen yeni ekranlar (tahmini): Abonelikler, Kütüphane, Dönüştür, Kurallar, Toplu içe aktarma önizlemesi, Yinelenenler, Depolama istatistiği, Bakım/Tanı, Zamanlama/sessiz saatler, Popup kuyruk görünümü, Galeri modu, Akış seçim modu, Canlı kayıt kartı, Uygulama güncelleme kartı.

**Gemini bu bileşenleri işlevsel yapar; renk, boşluk, animasyon, ikon seçimi, boş durum illüstrasyonu, responsive yerleşim tasarım turunda yapılacak.**

---

## 4. Faz Tamamlanma Kontrol Listesi (her faz için)

- [ ] Kod + göç (gerekiyorsa) + geri uyumluluk
- [ ] Servis testleri yeşil (`pytest`)
- [ ] Eklenti testleri + tip kontrolü yeşil
- [ ] Panel tip kontrolü + build yeşil
- [ ] `docs/api.md` güncel (F13.4 kapsama testi geçiyor)
- [ ] ADR eklendi (mimari karar varsa)
- [ ] `docs/design-backlog.md` güncel
- [ ] Güvenlik değişmezleri (1.2) bozulmadı — özellikle yeni URL girişleri SSRF'den, yeni dosya işlemleri yol kaçışından geçiyor
- [ ] Commit mesajı `feat(fNN): ...`

---

## 5. Kaba Büyüklük Tahmini

| Faz | Büyüklük | Not |
| --- | --- | --- |
| F13 | M | Göç sistemi diğer her şeyin önkoşulu |
| F14 | L | `JobManager` yeniden yazımı en riskli kısım; mevcut `test_job_states.py` korunmalı |
| F15 | M | |
| F16 | L | |
| F17 | L | FTS5 + ffprobe + tarama |
| F18 | L | ffmpeg ilerleme ayrıştırma |
| F19 | M | |
| F20 | M | |
| F21 | L | Firefox + fikstür testleri |
| F22 | M | |
| F23 | M | |
| F24 | M | |
| F25 | M | |
| F26 | S–M | |
| F27 | M | |
| F28 | L | isteğe bağlı |
