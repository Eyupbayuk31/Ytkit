# SaveKit Yerel Servis API Sözleşmesi

- **Taban URL:** `http://127.0.0.1:48721` (yalnızca loopback, `SAVEKIT_PORT` ile değiştirilebilir)
- **WebSocket:** `ws://127.0.0.1:48721/ws?token=<TOKEN>`
- **Kimlik Doğrulama:** `X-SaveKit-Token: <TOKEN>` başlığı.
  - `/api/health` temel sağlık ve sürüm özetini döner; diğer sistem/iş/ayar/çerez uç noktaları (eşleştirme ve eklenti selamı hariç) geçerli token gerektirir.
  - Token ilk kurulumda rastgele üretilir (`secrets.token_urlsafe(32)`) ve `%LOCALAPPDATA%\SaveKit\config.json` içinde saklanır.
- **CORS:** Yalnızca `chrome-extension://<id>`, `moz-extension://<id>` ve `http://127.0.0.1:<port>` origin'lerine izin verilir (`allow_private_network=True`).
- **URL Güvenliği (SSRF):** Yalnızca `http://` ve `https://` kabul edilir. `localhost`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, `fe80::/10` ve `file://` reddedilir (`400 Bad Request`).

---

## 1. Sistem, Sağlık, Eşleştirme & Kurulum Sihirbazı

### `GET /api/health`
Servis durumunu, motor sürümlerini, platform sağlık matrisini ve kuyruk özetini döner.

### `GET /api/service/status`
Süreç bilgisini (`pid`, `exe`, `frozen`, `port`, `uptimeSeconds`), kuyruk duraklatma durumunu ve ayrıntılı otomatik başlatma durumunu (`autostart: { setting, registered, mechanism, command, pathOk, lastError }`) döner. Token gerektirir.

### `POST /api/service/shutdown`
Düzgün kapanış başlatır: yeni iş kabulünü kapatır, aktif inen işleri `.part` korunarak `paused` işaretler, SQLite `WAL` checkpoint uygular ve servisi temiz kapatır. Token gerektirir.

### `POST /api/pair/code`
Panelden tek kullanımlık 6 haneli eşleştirme kodu üretir (TTL: 180 sn). Token gerektirir.

### `POST /api/pair/exchange`
Eklentinin 6 haneli kodu token ile değiştirmesini sağlar.

### `POST /api/pair/request`
Eşleşmemiş eklentinin tek tıkla eşleştirme isteği açmasını sağlar (yalnızca eklenti origin'i; token gerektirmez, tek başına yetki vermez).

### `POST /api/pair/poll`
Eklentinin `requestId` + `secret` ile onayı uzun yoklamayla (≤20 sn) beklemesini sağlar (yalnızca eklenti origin'i).

### `GET /api/pair/requests`
Bekleyen tek tıkla eşleştirme isteklerini listeler.

### `POST /api/pair/requests/{request_id}/{decision}`
Bekleyen eşleştirme isteğini onaylar (`approve`) veya reddeder (`deny`).

### `POST /api/extension/hello`
Eklenti kurulduğunu ve sürüm/tarayıcı bilgisini bildirir (token gerektirmez, yalnızca eklenti origin'i, hassas veri dönmez).

### `POST /api/extension/open-panel`
Eklentinin yerel panel penceresini açmasını tetikler (token'lı URL yalnızca yerel tarayıcı sürecine gider, 3 sn hız sınırı).

### `GET /api/onboarding/status`
İlk kurulum sihirbazının motor, tarayıcı, eklenti ve eşleştirme durum özetini döner.

### `POST /api/onboarding/open-extensions`
Belirtilen tarayıcının uzantılar sayfasını açar (`{ "browser": "chrome" | "edge" | "brave" }`).

### `POST /api/onboarding/reveal-extension`
Derlenmiş eklenti klasörünü Windows Gezgini'nde gösterir.

### `POST /api/onboarding/install-ffmpeg`
Taşınabilir FFmpeg kurulumunu arka planda başlatır.

### `POST /api/onboarding/complete`
İlk kurulum sihirbazını tamamlandı olarak işaretler.

### `POST /api/notifications/test`
Windows masaüstü test bildirimi gönderir.

---

## 2. Medya Bilgisi

### `POST /api/info`
URL için medya metadata'sını motor yönlendirici üzerinden çıkarır.

**İstek:** `{ "url": "https://...", "cookiesRef": null, "hint": null }`

**Hata (`requiresAuth: true`):** `authReason: "login_required" | "age_restricted" | "forbidden"`, `domain: "instagram.com"`.

### `POST /api/info/items`
Büyük oynatma listesi/kanal/profilleri sayfalı (`offset`, `limit`) ve servis tarafı filtrelerle (`minDuration`, `maxDuration`, `dateAfter`, `dateBefore`, `titleIncludes`, `titleExcludes`, `excludeShorts`, `excludeLive`, `onlyNotInArchive`) çeker.

---

## 3. Çerez Köprüsü & Site İzinleri

### `POST /api/cookies`
Eklentiden yalnızca ilgili alan adına ait çerezleri alır, kısa ömürlü (`TTL = 300 sn`) bir `cookiesRef` döner. DB'ye ve loglara asla yazılmaz.

### `GET /api/permissions`
Kayıtlı site çerez izinlerini listeler.

### `PUT /api/permissions/{domain}`
Bir alan adı için çerez politikasını (`always` | `deny`) günceller.

### `DELETE /api/permissions/{domain}`
Tek alan adının çerez iznini siler.

### `DELETE /api/permissions`
Tüm site çerez izinlerini ve bellekteki geçici çerezleri temizler.

---

## 4. İndirme, Kuyruk & Dosya İşlemleri

### `POST /api/download`
Yeni bir indirme işini kuyruğa ekler (`202 Accepted`).

Ek alanlar (F13.5 / F15): `source`, `priority` (`-10..10`), `scheduledAt`, `subscriptionId`, `parentId`, `tags`, `filters`, `checkDuplicate`, `force`, `childItems`, `thumbnailUrl`. `thumbnailUrl` iş kartındaki kapaktır; http(s) olmayan ya da 2048 karakterden uzun bir değer sessizce atılır, isteği reddettirmez. `checkDuplicate: true` iken aktif kuyrukta yinelenen bağlantı `409`, arşivdeki bağlantı `200 { alreadyDownloaded: true }` döner.

### `POST /api/download/batch`
Birden çok bağlantıyı (veya `text` içinden ayıklanan bağlantıları) SSRF + yinelenen denetiminden geçirerek toplu kuyruğa ekler (`202 Accepted`).

### `POST /api/import`
`.txt` (yt-dlp `--batch-file` / `#` yorumlu), `.csv` (`url,mode,quality,folder`) veya tarayıcı yer imi `.html` dosyasını multipart yükler. `?dryRun=true` ile önizleme döner.

### `GET /api/export/queue`
Kuyruktaki veya geçmişteki işleri `?format=txt|csv|json&status=active|all` biçiminde dışa aktarır.

### `GET /api/jobs`
Aktif, kuyruktaki ve geçmiş işleri listeler (`?status=active|completed|failed|all&platform=...&q=...&limit=100`).

### `POST /api/jobs/{job_id}/pause`
Bekleyen veya indirilen işi duraklatır (aksi durumda `409`).

### `POST /api/jobs/{job_id}/resume`
Duraklatılmış işi devam ettirir (aksi durumda `409`).

### `POST /api/jobs/{job_id}/cancel`
Bitmemiş işi iptal eder (aksi durumda `409`).

### `POST /api/jobs/{job_id}/stop-recording`
Aktif canlı yayın kaydını (`status="recording"`) dosyayı bozmadan düzgünce sonlandırıp `completed` durumuna geçirir.

### `GET /api/jobs/{job_id}/speeds`
İşin 5 saniyelik aralıklarla örneklenmiş gerçek indirme hızı geçmişini (`samples`) döner.

### `POST /api/jobs/{job_id}/retry`
Mevcut işin seçenekleriyle yeni bir indirme işi kuyruğa ekler (`202 Accepted`).

### `DELETE /api/jobs/{job_id}`
İş kaydını veritabanından siler (aktifse önce iptal eder). `?deleteFiles=true` verilirse indirme klasörü içindeki çıktı dosyalarını Geri Dönüşüm Kutusu'na taşır (kalıcı silme yapılmaz).

### `POST /api/jobs/{job_id}/priority`
İş önceliğini `-10..10` aralığında ayarlar (`{ "priority": 5 }`).

### `POST /api/jobs/{job_id}/move`
Kuyrukta bekleyen işi sıranın en üstüne (`"top"`), en altına (`"bottom"`) veya belirtilen indekse (`int`) taşır.

### `POST /api/jobs/reorder`
Kuyrukta bekleyen işleri verilen kimlik sırasına göre yeniden sıralar (`{ "ids": [...] }`).

### `POST /api/jobs/{job_id}/schedule`
Bekleyen veya duraklatılmış işi belirli bir zamana erteler (`{ "at": "2026-12-16T02:00:00+03:00" }`).

### `POST /api/jobs/{job_id}/start-now`
Zamanlanmış veya yeniden deneme bekleyen işi hemen kuyruğun başına alır.

### `POST /api/jobs/{job_id}/rate-limit`
İşe özel hız sınırını (`{ "bps": 524288 | null }`) ayarlar; çalışan işlerde `.part` dosyasını koruyarak yeni hız sınırıyla canlı devam ettirir.

### `POST /api/jobs/bulk`
Birden fazla iş üzerinde toplu işlem uygular (`action`: `pause|resume|cancel|retry|delete|delete_with_files|priority`).

### `POST /api/jobs/clear`
Belirtilen durumdaki (`completed|failed|cancelled`) geçmiş iş kayıtlarını temizler (dosyalara dokunmaz).

### `POST /api/queue/pause`
Tüm aktif ve bekleyen kuyruğu duraklatır.

### `POST /api/queue/resume`
Duraklatılmış kuyruğu devam ettirir.

### `GET /api/queue/cooldowns`
Aktif alan adı devre kesicilerini (`cooldowns`) ve güncel sessiz saat / hız sınırı zamanlama politikasını (`schedulePolicy`) döner.

### `GET /api/archive`
İndirme arşivindeki kayıt sayısını ve son 200 girdiyi döner.

### `DELETE /api/archive`
yt-dlp ve gallery-dl indirme arşiv dosyalarını sıfırlar.

### `POST /api/open-folder`
İndirilen dosyanın klasörünü Windows Gezgini'nde dosyayı seçili açar (`{ "jobId": "job_..." }`).

### `POST /api/open-file`
İndirilen medya dosyasını (yalnızca indirme klasöründeki video/ses/görsel; çalıştırılabilir dosyalar reddedilir) varsayılan uygulamayla açar (`{ "jobId": "job_..." }`).

---

## 5. Ayarlar, Pano İzleme, Güncellemeler & Loglar

### `GET /api/settings`
`UserSettings`, site izinleri ve adaptör raporlarını döner.

### `PUT /api/settings`
Ayarları günceller (kısmi alan gönderimi desteklenir, mevcut ayarlarla birleştirilir). Geçersiz alanlar `422` + alan bazlı Türkçe hata mesajları (`detail`, `fields`) döner.

### `PATCH /api/settings`
Ayarları kısmi olarak birleştirerek günceller (`presets` ve `sponsorblock` alt anahtarları korunur).

### `GET /api/settings/defaults`
Fabrika varsayılanı `UserSettings` değerlerini ve varsayılandan farklı gelişmiş ayarların adlarını döner (`{"settings": {...}, "advancedChanged": [...]}`). Panel, basit modda hangi gelişmiş ayarların varsayılandan farklı olduğunu göstermek ve "Varsayılanlara dön" için kullanır. `developerMode` (varsayılan `false`) gelişmiş menü ve ayarların görünürlüğünü belirler; kapatmak hiçbir değeri sıfırlamaz.

### `POST /api/settings/reset-advanced`
Gelişmiş (basit modda gizli) ayarların hepsini varsayılana döndürür. Basit ayarlar (klasör, kalite/hazır ayarlar, SponsorBlock, bildirimler, otomatik başlatma, dil, `developerMode`) ve kullanıcı içeriği (kurallar, özel tarifler, site bazlı düğme tercihleri) korunur. Yanıt: `{"settings": {...}, "reset": [...]}`.

### `GET /api/settings/export`
Geçerli `UserSettings` yapılandırmasını indirilebilir JSON olarak dışa aktarır (token ve çerez içermez).

### `POST /api/settings/import`
JSON ayar yedeğini doğrular; `?dryRun=true` iken değişiklik farkını (`diff`) döner, `?dryRun=false` iken uygular.

### `GET /api/app-update/status`
SaveKit uygulamasının mevcut sürümünü, son GitHub Release kontrol sonucunu ve güncelleme durumunu döner.

### `POST /api/app-update/check`
GitHub Releases üzerinden yeni SaveKit sürümü olup olmadığını hemen kontrol eder.

### `POST /api/app-update/install`
Kurulum dosyasını `tmp/` altına indirir, zorunlu SHA-256 doğrulamasından geçirir, düzgün kapanış başlatır ve sessiz kurulumu çalıştırır.

### `GET /api/diagnostics.zip`
Maskelenmiş son 2000 log satırı, `--self-test` çıktısı, ayarlar (token yok), platform sağlığı ve motor sürümlerini içeren ZIP tanılama paketi döner.

### `GET /api/clipboard/recent`
Pano izleyici durumunu (`watching`, `action`) ve son algılanan en fazla 50 desteklenen bağlantıyı (`items`) döner.

### `POST /api/naming/preview`
Dosya adı şablonunu örnek (veya belirtilen `sample` iş kaydı) verisiyle önizler; Windows güvenli yol ve uyarı listesi döner (`{ "template": "...", "sample": null, "stripEmoji": false }`).

### `POST /api/library/reorganize`
Tamamlanan iş dosyalarını yeni dosya adı şablonuna göre toplu yeniden adlandırır/taşır (`dryRun: true` ile önizleme, `dryRun: false` ile uygulama + geri alma `opId`).

### `POST /api/library/reorganize/{op_id}/undo`
Daha önce uygulanan toplu yeniden adlandırma/taşıma işlemini geri alır ve veritabanı yollarını eski haline döndürür.

### `GET /api/updates/status`
Motor sürümleri, son güncelleme durumu ve otomatik başlatma kaydını döner.

`running` denetim, indirme ve kurulumun tamamında `true` olur; kuyruk yalnız kısa kurulum adımında bekler. Otomatik güncelleme başarısız olursa `failures` artar ve sıradaki deneme `nextAttemptAt` anına (1, 3, sonra 12 saat) ertelenir.

### `POST /api/updates/run`
Güvenli motor güncellemesini (yedek + smoke test + geri alma) çalıştırır (`{ "includeFfmpeg": false }`).

Yeni paketler önce geçici klasöre iner, sonra kurulur. Elle başlatılan güncelleme `nextAttemptAt` beklemesinden etkilenmez.

### `POST /api/health/platforms/run`
Platform sağlık testini manuel tetikler (`{ "platforms": null }`).

### `POST /api/adapters/report`
Eklenti bir site adaptöründe seçici kırılması tespit ettiğinde panele bildirir.

### `GET /api/logs`
Dönen servis loglarını (çerezler asla yazılmaz) son `limit` satır olarak döner.

---

## 6. Abonelikler, Kütüphane Arama, Depolama ve API Anahtarları

### `GET /api/subscriptions`
Kayıtlı tüm kanal/liste/profil aboneliklerini döner.

### `POST /api/subscriptions`
Yeni bir abonelik ekler (`url`, `title`, `intervalMin`, `filters`, `preset`, `enabled`, `seedExisting`). SSRF doğrulaması uygular.

### `PATCH /api/subscriptions/{sub_id}`
Aboneliğin başlık, aralık, filtre, hazır ayar veya etkin durumunu günceller.

### `DELETE /api/subscriptions/{sub_id}`
Aboneliği ve görülen öğe kayıtlarını siler.

### `POST /api/subscriptions/{sub_id}/check-now`
Aboneliği hemen denetler, arşivde veya görülenlerde olmayan yeni öğeleri kuyruğa ekler ve `subscription.checked` olayı yayınlar.

### `POST /api/subscriptions/{sub_id}/mark-all-seen`
Abonelikteki mevcut öğeleri indirmeden görüldü olarak işaretler.

### `GET /api/subscriptions/{sub_id}/items`
Aboneliğin son görülen öğelerini ve eşleşen indirme işlerini listeler.

### `GET /api/subscriptions/export.opml`
Tüm abonelikleri YouTube uyumlu OPML 2.0 XML olarak dışa aktarır.

### `POST /api/subscriptions/import`
OPML dosyasından toplu abonelik içe aktarır (`multipart/form-data`, `?seedExisting=true`).

### `GET /api/library`
`library_items` dizininde FTS5 tam metin arama, platform, tür, yükleyen, etiket, favori, minimum süre, sıralama ve sayfalama destekli kütüphane sorgusu döner. `count` bu sayfadaki, `total` süzgece uyan bütün öğelerin sayısıdır. Her öğede ayrıca `thumbnailUrl` (sitenin kapak adresi, varsa) ve `fileExists` bulunur.

### `GET /api/library/facets`
Kütüphanedeki platform, tür, yükleyen ve etiket sayılarını döner.

### `POST /api/library/rescan`
İndirme klasörünü tarayarak yeni medya dosyalarını kütüphaneye ekler ve silinenleri `missing=1` olarak işaretler.

### `GET /api/library/duplicates`
Yinelenen dosya gruplarını ve her grupta tutulması önerilen en yüksek kaliteli öğeyi (`recommendedKeepId`) döner. `reason`: `same_content_hash` (aynı içerik) veya `same_media_id` (aynı video ya da ses ayrı ayrı indirilmiş; tür ve süre de aynı olmalıdır). Bir albümün, listenin, bölümlere ayrılmış videonun dosyaları ve kırpılmış parçalar yinelenen sayılmaz.

### `POST /api/library/duplicates/resolve`
Seçilen yinelenen dosyaları (`keep`, `remove`) yalnızca indirme klasörü içinde kalmak şartıyla Geri Dönüşüm Kutusu'na taşır.

### `PATCH /api/library/{item_id}`
Kütüphane öğesinin başlık, etiketler, favori veya puan (`1..5`) alanlarını günceller.

### `DELETE /api/library/{item_id}`
Kütüphane kaydını siler (`?deleteFile=true` iken dosyayı Geri Dönüşüm Kutusu'na taşır).

### `GET /api/library/{item_id}/thumb`
Öğe için yerel ffmpeg/Pillow ile üretilip önbelleklenen küçük resmi (`image/jpeg`) döner. Videoda bir kare, görselde kendisi, seste dosyaya gömülü kapaktır; yoksa `404`.

### `GET /api/library/{item_id}/preview`
Videonun ortasından 3 saniyelik, sessiz, küçük bir kesit (`video/mp4`) döner. İlk istekte üretilir, sonra önbellekten gelir; video değilse ya da FFmpeg yoksa `404`.

### `POST /api/library/{item_id}/open`
Dosyayı varsayılan uygulamada açar; `{ "reveal": true }` ise klasöründe gösterir. Yalnız indirme klasöründeki medya dosyaları açılır (`403`); dosya yerinde değilse `404`.

### `POST /api/library/{item_id}/redownload`
Kütüphane öğesinin kaynak URL'sini seçilen mod/kaliteyle yeniden kuyruğa ekler.

### `GET /api/library/{item_id}/tags`
Ses dosyasının ID3/MP4/Vorbis meta verilerini (`mutagen`) okur.

### `PUT /api/library/{item_id}/tags`
Ses dosyasının başlık, sanatçı, albüm, yıl ve tür etiketlerini (`mutagen`) günceller.

### `GET /api/stats/storage`
Kütüphanenin toplam, platform, tür ve yükleyen bazlı disk kullanımını ve en büyük 20 dosyayı döner.

### `GET /api/stats/activity`
Seçilen aralıkta (`?range=7d|30d|1y`, bugün dahil) bilgisayarın yerel takvimine göre gün bazında gerçek tamamlanan indirme adedi ve bayt toplamını döner.

### `GET /api/stats/sponsorblock`
Eklentinin bildirdiği toplam atlanan SponsorBlock segment adedi ve süresini döner.

### `POST /api/stats/sponsorblock`
Atlanan SponsorBlock segment sayısını ve saniye cinsinden süresini kalıcı istatistiğe ekler.

### `GET /api/convert/recipes`
Yerleşik beyaz listeli FFmpeg dönüştürme tariflerini ve kullanıcı özel tariflerini döner.

### `GET /api/convert/hwaccel`
Sistemdeki kullanılabilir donanım H.264 kodlayıcılarını (`h264_nvenc`, `h264_qsv`, `h264_amf`) döner.

### `POST /api/convert`
İndirme klasöründeki yerel medya dosyaları için beyaz listeli FFmpeg dönüştürme işi başlatır (`inputs`, `recipe`, `params`, `outputDir`).

### `POST /api/tools/subtitles`
SRT altyazı zaman kaydırma (`shift`), VTT dönüşümü (`to_vtt`) ve iki dilli birleştirme (`merge_bilingual`) yapar.

### `POST /api/tools/images`
İndirme klasöründeki görselleri Pillow ile toplu olarak JPG/PNG/WebP'ye çevirir, EXIF meta verisini temizler ve isteğe bağlı yeniden boyutlandırır.

### `POST /api/tools/transcribe`
`experimentalTranscription` ayarı açıkken opsiyonel yerel `faster-whisper` ile çevrimdışı `.srt` transkripsiyonu üretir.

### `GET /api/library/search`
SQLite FTS5 tam metin indeksiyle geçmiş işlerde başlık, yükleyen ve etiket araması yapar (`?q=&tag=&platform=&limit=100`).

### `GET /api/storage/status`
İndirme klasörünün toplam boyutunu, dosya sayısını, `storageQuotaGb` doluluk yüzdesini, `%85+` kota uyarısını ve boş disk alanını döner.

### `POST /api/storage/cleanup`
Belirtilen günden (`olderThanDays`) eski tamamlanan indirme dosyalarını yalnızca `downloadDir` içinde kalmak şartıyla önizler (`dryRun: true`) veya Geri Dönüşüm Kutusu'na taşır (`dryRun: false`).

### `GET /api/tokens`
Oluşturulmuş yerel kapsamlı API anahtarlarını listeler (anahtar metni asla dönmez, yalnızca meta veriler döner).

### `POST /api/tokens`
Yalnızca `download` kapsamlı yeni bir yerel API anahtarı oluşturur (`{ "name": "...", "scopes": ["download"] }`); ham anahtar yalnızca bu yanıtta bir kez gösterilir ve veritabanında SHA-256 özeti saklanır.

### `DELETE /api/tokens/{token_id}`
Yerel API anahtarını iptal eder (`revokedAt` atanır); iptal edilen anahtarlar `401` alır.

### `GET /api/backup`
Ayarlar, abonelikler, site izinleri ve isteğe bağlı (`?includeJobs=true`) iş/kütüphane kayıtlarını token ve çerez içermeden ZIP olarak dışa aktarır.

### `POST /api/restore`
SaveKit yedek ZIP dosyasını doğrular (`?dryRun=true&mode=merge|overwrite`) veya geri yükler.

### `POST /api/maintenance/run`
Geçmiş saklama süresi temizliği, 7 günden eski yetim `.part`/`.ytdl` temizliği, hız örneği budama ve `PRAGMA optimize` + `VACUUM` çalıştırır.

### `POST /api/security/rotate-token`
Ana yerel erişim belirtecini yeniler ve yeni belirteci döner (`security.token_rotated` olayı yayınlanır).

---

## 7. WebSocket Protokolü (`WS /ws`)

Sunucu aşağıdaki JSON olaylarını yayınlar:

- `connected`, `pong`
- `job.created`, `job.progress`, `job.completed`, `job.failed`, `job.cancelled`, `job.paused`, `job.resumed`, `job.needs_auth`, `job.children`
  - `job.progress` alanları: `jobId`, `status`, `stage`, `engine`, `progress`, `downloadedBytes`, `totalBytes`, `speedBps`, `etaSeconds`, `title`, `uploader`, `thumbnailUrl`, `stream`. `stream`, görüntü ve ses ayrı ayrı inip sonra birleştirilirken `"video"` ya da `"audio"` olur; diğer durumlarda `null`dur. `progress` o an inen parçanın yüzdesidir.
- `library.changed` (`{ jobId }`): biten indirme kütüphaneye eklendi. `job.completed` dosya dizine girmeden önce yayınlanır; kütüphane listesi bu olayla yenilenmelidir. `library.rescan` (`{ added, updated, missing, total }`)
- `queue.state`, `queue.paused`, `queue.reordered`, `domain.cooldown`
- `clipboard.detected` (`{ url, platform, detectedAt, action }`)
- `pair.requests`, `onboarding.updated`
- `settings.updated`, `permissions.updated`, `extension.outdated`
- `update.status`, `app_update.available`, `health.updated`, `adapter.warning`, `subscription.checked`
