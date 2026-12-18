# SaveKit Teknik ve Mimari Kararlar (ADR)

Bu dosya geliştirme boyunca yapılan varsayımları ve mimari kararları kayıt altına alır.

## ADR-001: Yerel Port ve Adres
- **Karar:** Servis varsayılan olarak `127.0.0.1:48721` üzerinde dinler (`SAVEKIT_HOST` her zaman loopback'e zorlanır; `SAVEKIT_PORT` ile port değiştirilebilir).
- **Gerekçe:** 48721 yaygın geliştirici portlarıyla (3000, 5173, 8000, 8080) çakışmaz ve yalnızca yerel erişim sağlar.

## ADR-002: İzole Motor Dizini
- **Karar:** `yt-dlp`, `yt-dlp-ejs`, `deno`, `curl_cffi`, `gallery-dl` servisin kendi sanal ortamında/motor klasöründe (`%LOCALAPPDATA%\SaveKit\engines` veya geliştirme modunda `.venv` + `engines/bin`), `ffmpeg`/`ffprobe` ikilileri ise `engines/ffmpeg/bin` altında tutulur.
- **Gerekçe:** Sistemin küresel PATH'ini kirletmeden kendi kendini güncelleyebilen, yedekleyip geri alabilen yapı sağlar.

## ADR-003: Python Çalışma Zamanı
- **Durum:** Geliştirme makinesinde `Python 3.15.3` kurulu.
- **Karar:** Servis Python 3.11+ uyumlu tip/sözdizimi kullanır. Paket kurulumunda 3.15 için prebuilt wheel bulunmayan bağımlılıklar olursa `decisions.md`'ye not edilip çözüm uygulanır.

## ADR-004: Veritabanı ve Kalıcılık
- **Karar:** Kuyruk, indirme geçmişi, site çerez izinleri, platform sağlık sonuçları ve indirme arşivi için Python yerleşik `sqlite3` (WAL modu) kullanılır.
- **Gerekçe:** Sıfır dış bağımlılık, Windows'ta kurulum gerektirmeme, PyInstaller ile sorunsuz paketleme.

## ADR-005: Çerez Güvenliği
- **Karar:** Çerezler yalnızca tarayıcı eklentisinin `chrome.cookies.getAll({ domain })` çağrısıyla ve kullanıcı onayından sonra HTTP üzerinden gönderilir. Servis tarafında bellekte + işlem anında geçici dosyada (`tempfile` + `0600` ACL) tutulur; işlem bitince `finally` bloğunda güvenli silinir. Veritabanına veya loglara asla yazılmaz.

## ADR-006: Eklenti Çerçevesi
- **Karar:** Chromium MV3 (ve ileride Firefox) için TypeScript + WXT kullanılır. Shadow DOM izolasyonu için WXT'nin `createShadowRootUi` ve özel hafif Shadow DOM yardımcıları tercih edilir.

## ADR-007: Yönetim Paneli Tasarımı
- **Karar:** React + Vite + Motion (`motion/react`). Sıcak nötr taş/kağıt tonları + tek derin mürekkep-yeşil/teal vurgu rengi, karakterli font çifti (`Instrument Serif` veya `Plus Jakarta Sans` + `JetBrains Mono`), sıfır emoji, sıfır neon/gradient, `prefers-reduced-motion` zorunlu.

## ADR-008: Vimeo Oturumsuz Yedek Akış
- **Durum:** Vimeo'nun `vimeo.com/<id>` web istemcisi anonim isteklerde oturum istemekte, ancak herkese açık videolar `player.vimeo.com/video/<id>` üzerinden çerezsiz çekilebilmektedir.
- **Karar:** `vimeo.com/<id>` çerezsiz istekte `AuthRequiredError` aldığında motor otomatik olarak `player.vimeo.com/video/<id>` dener; o da reddedilirse kullanıcıdan çerez onayı ister.

## ADR-009: Panelde İncele-Sonra-İndir Akışı ve Motion Katmanı
- **Karar:** Paneldeki bağlantı kutusu doğrudan indirmek yerine önce `POST /api/info` çağırır; kapak, başlık, süre ve içeriğe göre dinamik sekmeler (Video, Ses, Görsel, Klip, Altyazı, Kapak, Liste) gösterir. Seçimler istemci tarafında `settings.presets[platform]` ile önceden doldurulur; servis `preset` alanı gönderilmez (açık seçimlerin presetle ezilmemesi için). `/api/info` başarısız olursa "Yine de otomatik indir" (`mode: best`) sunulur.
- **Karar:** Sayfanın herhangi bir yerinde (metin alanı dışında) yapıştırılan http(s) bağlantısı Kuyruk sayfasında otomatik incelenir; `/` bağlantı kutusuna odaklanır. Pano izni gerekmez (yalnızca `paste` olayı okunur).
- **Karar:** Panel, çerez gönderemez; `requiresAuth` dönen içeriklerde kullanıcıya eklenti üzerinden indirmesi önerilir.
- **Karar:** Arka plan üç yavaş renk alanı + silik nokta ızgarası + film grain'den oluşur; tüm animasyonlar yalnızca transform/opacity kullanır, yaylar sönümlü (salınımsız) ayarlıdır. Kenar çubuğunda `backdrop-filter` kullanılmaz (hareketli katmanı her karede yeniden bulanıklaştırmasın diye). Hız grafiği yalnızca panel açıldıktan sonra gözlenen değerleri çizer; geçmiş uydurulmaz.

## ADR-010: İlk Açılış Kurulum Sihirbazı
- **Sınır:** Chromium, mağaza dışı (paketlenmemiş) eklentinin bir program tarafından kendiliğinden kurulmasına izin vermez (yalnızca kurumsal politika / mağaza ile mümkün). Bu yüzden "Paketlenmemiş öğe yükle" tıklaması kullanıcıda kalır; sihirbaz geri kalan her şeyi otomatikleştirir.
- **Akış (panel, ilk açılışta kendiliğinden):** 1) servis + motor durumu, eksikse FFmpeg'i tek tıkla kur; 2) servis, kurulu Chrome/Edge/Brave'i App Paths + bilinen yollardan bulur ve uzantılar sayfasını açar (sabit exe yolu + argüman listesi, shell yok), eklenti klasörünü Gezgin'de gösterir / yolu kopyalar; 3) eşleştirme kodu kendiliğinden üretilir; 4) 19 sn'lik örnek videoyla deneme indirmesi; 5) özet.
- **Canlı algılama:** Eklenti açılışta ve popup açılınca `POST /api/extension/hello` (sürüm + tarayıcı adı) gönderir. Uç nokta token istemez (eşleşmemiş eklentinin token'ı yok) ama yalnızca `chrome-extension://` / `moz-extension://` Origin'ini kabul eder, hassas veri döndürmez, ayar değiştirmez. Eşleştirme ve selam `onboarding.updated` WebSocket olayı yayınlar; sihirbaz ayrıca 2,5 sn'de bir durumu yoklar.
- **Kalıcılık:** İlerleme `settings` tablosunda `meta:onboarding` anahtarında. "Sonra" sihirbazı kapatır (localStorage), kenar çubuğundaki "Kurulum" butonu her zaman yeniden açar.

## ADR-011: Panel Ayrı Uygulama Penceresinde, Zengin Bildirimler
- **Pencere:** Panel artık tarayıcı sekmesinde değil, Chromium uygulama modunda (`--app=URL`) açılıyor: sekme ve adres çubuğu yok, görev çubuğunda kendi girişi var. Sıra Edge → Chrome → Brave (Edge her Windows'ta var); hiçbiri yoksa normal sekmeye düşer. Ayrı `--user-data-dir` (`%LOCALAPPDATA%\SaveKit\panel-window`), kullanıcının açık tarayıcısından bağımsız açılmasını ve pencere konumunu hatırlamasını sağlar. pywebview/WebView2 düşünüldü: Python 3.15 için pythonnet tekerleği yok, ek bağımlılık ve risk.
- **Bildirim kaynağı hatası:** Test paketi tamamlanan sahte işlerle gerçek Windows bildirimi ("Private Reel") gösteriyordu. `tests/conftest.py` `SAVEKIT_NO_NOTIFY=1` koyar; gönderici bu durumda hiçbir şey yapmaz.
- **Bildirim içeriği:** ToastGeneric: başlık, medya adı, "platform · boyut · yükleyen", görsel indirmelerde önizleme, "Dosyayı aç" / "Klasörü göster" butonları (protocol activation, arka planda dinleyici gerekmez). 2,5 sn içinde biten indirmeler tek bildirimde toplanır. HKCU `AppUserModelId\SaveKit.Downloader` ile ad + ikon kaydı.
- **Gürültü:** Ayar `notifications`: completed (varsayılan) / all (hatalar da) / off. Panel penceresi öndeyken (WebSocket `focus`/`blur`) tamamlanma bildirimi gösterilmez; panel kendi bildirimini gösteriyor.
- **Geniş ekran:** Kuyruk sayfası ≥1280 px'te iki sütun: sağda son 24 saat grafiği, son indirilenler, platform durumu. Boş kuyruk için animasyonlu tepsi sahnesi. Arka plan havuzları daha hızlı (28–36 sn) ve belirgin. Hepsi yalnızca transform/opacity, reduced-motion'da durağan.

## ADR-012: Canlı Arka Plan (Canvas Nokta Alanı)
- CSS nokta ızgarası yerine tek bir `<canvas>`: sürekli kayan yumuşak dalga, imleç çevresinde büyüyüp accent rengine dönen noktalar, tıklamada ve uygulama olaylarında yayılan halkalar (indirme başladı: bağlantı kutusundan; bitti: kuyruktan çift halka; hata: `--err` renginde; sayfa değişimi: menüden), aktif indirme varken çapraz akan bir akım (indirme sayısıyla hızlanır).
- "Yalnızca transform/opacity" kuralı CSS özellik animasyonları için; canvas çizimi layout/paint tetiklemez. Ölçüm: 1600×900'de kare başına medyan 1 ms, en kötü 3 ms. Sekme gizliyken durur, boşta ~30 fps'e düşer. Reduced motion: tek statik kare.
- Ek katmanlar: yavaş dönen aurora şeridi (rotate/translate) ve 18 sn'de bir ekranı geçen hafif ışık süpürmesi (translate/opacity). Renkler nötr + tek accent; neon, mor-mavi gradyan, zıplama yok.

## ADR-013: Alt Süreçlerde Konsol Penceresi Yok
- Servis konsolsuz çalışınca (pythonw, otomatik başlatma, pencereli PyInstaller) başlattığı her konsol programı (ffmpeg, deno, schtasks, powershell, pip, gallery-dl, yt-dlp'nin kendi çağrıları) kısa süreliğine cmd penceresi açıyordu. `winproc.hide_child_consoles()` açılışta `subprocess.Popen`'a `CREATE_NO_WINDOW` ekler; konsoldan başlatılınca devreye girmez, açıkça yeni konsol isteyen çağrılara dokunmaz. pythonw altında ölçüldü: düzeltmesiz 1 yeni konsol penceresi, düzeltmeyle 0.
- `ffmpeg -version` artık ikili dosya (yol + mtime) başına önbellekte; panel /api/health'i birkaç saniyede bir sorduğu için en sık yanıp sönen pencere buydu.

## ADR-014: Servis Kapalıyken Açık Mesaj
- Eklenti "Failed to fetch" gösteriyordu: servis (127.0.0.1:48721) kapanmıştı ama kullanıcı bunu göremiyordu. Arka plan betiği ağ hatalarını "SaveKit çalışmıyor, masaüstü kısayoluyla başlat" mesajına çeviriyor; açılır pencere de aynı dili kullanıyor.
- Panel penceresi servis kapalıyken üstte kırmızı noktalı bir uyarı gösterir, 3 sn'de bir yoklar, servis dönünce uyarıyı kaldırıp verileri yeniler.
- Kapanış nedeni artık savekit.log'a yazılıyor (tepsi "Çıkış", sinyal numarası ya da beklenmeyen hata), böylece sessiz kapanmalar teşhis edilebilir.

## ADR-015: Chrome Yerel Ağ Ön Kontrolüne İzin
- Eklentinin "Failed to fetch" hatasının asıl nedeni: Chrome, 127.0.0.1'e giden isteklerden önce `Access-Control-Request-Private-Network: true` başlıklı bir ön kontrol yapıyor. Starlette 1.10 bunu varsayılan olarak reddediyor (400 "Disallowed CORS private-network"), Chrome isteği hiç göndermiyordu.
- CORS'ta `allow_private_network=True`. Kaynak listesi değişmedi (yalnızca eklenti ve 127.0.0.1), başka siteler hâlâ 400 alıyor ve izin başlığı almıyor. Test eklendi.

## ADR-016: Tek Tıkla Eşleştirme (Kod Yazmadan)
- Eşleşmemiş eklenti açılışta, sayfa ya da açılır pencere açıldığında `POST /api/pair/request` ile istek gönderir (yalnızca eklenti kaynağı; web sitesi ve kaynaksız istek 403). Panel WebSocket `pair.requests` olayıyla "… eklentisi bağlanmak istiyor · Reddet / Bağla" kartını gösterir (sağ alt; sihirbaz açıksa eşleştirme adımında).
- Onay yalnızca belirteç sahibi panelden verilir. Eklenti belirteci `POST /api/pair/poll` uzun yoklamasıyla (≤20 sn) ve yalnızca kendisinin bildiği gizli değerle alır; onaylanan istek bir kez tüketilir. İstekler 10 dk geçerli, aynı eklentiden yeni istek eskisinin yerini alır, en fazla 5 bekleyen istek.
- Neden belirteç sistemi hâlâ var: servis yerel ağda dinliyor; başka bir eklenti ya da bilgisayardaki herhangi bir program indirme başlatıp ayarları değiştirebilmesin. Kullanıcıya yük sadece tek "Bağla" tıklaması.
- 6 haneli kod yedek yol olarak kaldı ("Olmadı mı? Kodla eşleştir"); "Kopyala" düğmesi eklendi, eklenti boşluklu kodu da kabul ediyor.
- Eklentinin belirteci 401 alırsa (servis yeniden kuruldu) belirteci unutup yeniden istek gönderir.
- `POST /api/extension/open-panel`: eşleşmemiş eklenti bile panel penceresini açtırabilir (onay için); belirteçli adres yalnızca yerel tarayıcı sürecine gider, çağırana dönmez; 3 sn'de bir sınırı.

## ADR-017: Klasör/Oynat ve İş Durumu Kuralları
- "Klasör" boşluklu dosya adlarında Belgeler'i açıyordu: `subprocess` `/select,<yol>` parametresini bütünüyle tırnaklıyor, Explorer bunu okuyamayıp varsayılana düşüyor. `shell_open.reveal` artık `explorer.exe /select,"<yol>"` komutunu dize olarak veriyor. Gerçek Explorer'da karşılaştırıldı: eski komut Belgeler, yeni komut doğru klasör ve dosya seçili.
- "Oynat" / "Dinle" / "Aç" (medya türüne göre): `POST /api/open-file` dosyayı varsayılan uygulamayla açar. Yalnızca indirme klasöründeki video/ses/görsel uzantıları; çalıştırılabilir dosya asla açılmaz. Kuyrukta, geçmişte, sağ paneldeki "Son indirilenler"de ve tamamlanma bildiriminde var. Dosya silinmiş ama klasörü duruyorsa "Klasör" yine klasörü açar.
- İş durumu kuralları (aksi 409): duraklat yalnızca bekleyen/inen işe, devam yalnızca duraklatılmışa, iptal yalnızca bitmemişe. Kuyrukta bekleyen işe devam "Kuyrukta"ya döner ("İndiriliyor"da takılmaz). Başlamadan iptal edilen iş sırası gelince başlamaz. Süren işin kaydı silinirse önce iptal edilir.
- Açılışta önceki oturumdan "kuyrukta/iniyor/duraklatıldı" kalan işler "SaveKit kapandığında yarım kaldı" hatasıyla başarısız sayılır; aktif sayısını şişirmez, Tekrar indir ile yeniden başlatılabilir.

## ADR-018: Sitedeki İndir Düğmesi Teması ve Sürüklenebilir Pencere
- Sitedeki "İndir" düğmesi açık YouTube'da beyaz üstüne beyaz görünüyordu: tema, `body` arka planından okunuyordu; YouTube'un `body`'si saydam (`rgba(0,0,0,0)`) ve bu siyah sayılıyordu. Saydam (alfa < 0.5) renkler artık atlanıyor, `body` sonra `html`, en son işletim sistemi tercihi. YouTube'da `<html dark>` yoksa sayfa açık kabul edilir (işletim sistemi koyu olsa bile); YouTube Music her zaman koyu.
- Düğme ikonu SaveKit accent renginde (sitenin kendi düğmelerinden ayırt edilsin); hata durumu kırmızı.
- İndirme seçenekleri penceresi başlığından sürüklenir (sürüklerken transform, bırakınca left/top; başlık ekranda kalacak şekilde sınırlanır). Bırakılan yer `chrome.storage.local` içinde `savekitPopoverPos` olarak saklanır, sonraki açılışta orada açılır; başlığa çift tıklamak düğmenin yanına döndürür ve kaydı siler.

## ADR-019: Her Videonun Üstünde "Videoyu indir" Düğmesi
- Video üstü düğme önceden yalnızca site adaptörü olmayan sitelerde açılıyordu ve farenin doğrudan `<video>` üstünde olmasını bekliyordu. TikTok/YouTube/Instagram oynatıcının üstüne saydam katman koyduğu için hiç çıkmıyordu; TikTok adaptörünün seçicileri de site değiştikçe tutmuyor.
- Artık her sitede çalışır (adaptörün kendi düğmesine ek olarak). Farenin altındaki video konumdan bulunur (en büyük görünür video, en az 160×110), düğme videonun sol üstüne yerleşir ve kaydırırken onu izler (transform, rAF ile en fazla kare başına bir hesap). Oynatıcıya giden tıklamalar düğmede durdurulur.
- Adres: TikTok video sayfasında ve YouTube izleme/Shorts sayfasında adres çubuğu; akışta oynatıcının üst öğelerinde gönderi bağlantısı ya da TikTok oynatıcı kimliği (`xgwrapper-…-<videoId>` → `tiktok.com/@kullanıcı/video/<id>`); son çare http kaynak adresi ya da sayfa adresi (blob: adresleri asla gönderilmez).
- Eklenti penceresindeki "Video üzeri indir butonu" ve "Bu sitede gizle" ayarları bu düğmeyi açıp kapatır.

## ADR-020: En Yüksek Kalite Varsayılanı
- "Uyumlu (H.264)" seçeneği `bestvideo[vcodec^=avc1]` ile yalnızca H.264 istiyordu; YouTube H.264'ü en fazla 1080p verdiği için 1440p/4K videolar 1080p iniyordu. Artık yt-dlp `format_sort` önce çözünürlük ve kare hızına bakar (`res, fps`), H.264/AAC yalnızca aynı çözünürlükteki biçimler arasında tercih edilir. "En iyi" AV1/VP9'u tercih eder. Kalite seçimi (ör. 720p) yine üst sınırdır.
- YouTube hızlı indirme hazır ayarı `quality: 1080p` yerine `best`. Kayıtlı ayarlarda eski varsayılanın birebir aynısı varsa açılışta `best`'e yükseltilir; kullanıcının değiştirdiği hazır ayara dokunulmaz.
- İndirme penceresi "Uyumlu" seçiliyken AV1/VP9 biçimlerini gizlemiyor: her çözünürlük bir kez görünür (varsa H.264, yoksa VP9/AV1 etiketiyle), en yüksek çözünürlük varsayılan seçilir; codec değişince seçili çözünürlük korunur.
- Tamamlanan işin boyutu diskteki dosyalardan yazılır (ilerleme yalnızca son inen akışı, çoğu zaman ses parçasını biliyordu: 513 MB'lık dosya 18.6 MB görünüyordu).
- Testler indirmeleri geçici klasöre yazar (`conftest.py` `SAVEKIT_DOWNLOAD_DIR`); daha önce kullanıcının İndirilenler\SaveKit klasörüne bozuk `recovered.mp4` bırakıyordu.

## ADR-021: Veritabanı Göç Sistemi, Ayar Sürümleme ve Olay Tabanlı Pano İzleme (F13)
- **Göç sistemi (`migrations.py`):** Şema sürümü `settings` tablosunda `meta:schema_version` ve `PRAGMA user_version` ile senkron tutulur. Bekleyen göç varsa önce SQLite backup API ile `backups/db-<tarih>.sqlite` yedeği alınır (son 5 korunur), ardından her göç açık `BEGIN IMMEDIATE ... COMMIT` işlemi içinde uygulanır; hata durumunda geri alınır ve servis yarım şemayla açılmaz.
- **Kısmi ayar güncelleme (`PUT`/`PATCH /api/settings`):** Panel ve eklenti birbirinin ayarını ezmesin diye kısmi gövdeler mevcut ayarlarla birleştirilir (`presets` ve `sponsorblock` alt anahtarları korunur). `settingsVersion` ile eski şema yükseltmeleri merkezi hale getirildi. Doğrulama hataları alan bazlı Türkçe mesajlarla (`fields`) 422 döner.
- **Pano izleme (`clipboard_watch.py`):** Ayar kapalıyken pano hiç okunmaz. Açıkken Windows'ta `AddClipboardFormatListener` ile olay tabanlı (yoklamasız) dinlenir; her URL SSRF doğrulamasından geçer ve 60 sn tekrar engellemesi uygulanır. Davranış `clipboardAction` (`notify` | `panel` | `queue`) ile seçilir.
- **API belge kapsama testi:** `test_api_doc_coverage.py` her `/api/*` yolunun `docs/api.md` içinde belgelendiğini otomatik doğrular.

## ADR-022: Kuyruk Motoru 2.0, Akıllı Yeniden Deneme ve Geri Dönüşüm Kutusu (F14)
- **Öncelik ve alan adı bazlı eşzamanlılık:** `JobManager` bekleyen işleri `(-priority, queue_order)` önceliğiyle dağıtır; hem küresel `maxConcurrent` (canlı güncellenebilir) hem de `perDomainConcurrency` (`default: 2`, `instagram.com: 1`, `tiktok.com: 1`) sınırlarına uyar.
- **Akıllı yeniden deneme ve devre kesici (`engines/errors.py`):** Tüm motor hataları 10 kategoriye sınıflandırılır (`network`, `rate_limited`, `server`, `auth`, `not_found`, `geo`, `extractor_outdated`, `disk_full`, `cancelled`, `unknown`). Varsayılan olarak `auth`, `not_found`, `geo`, `disk_full` yeniden denenmez. Yeniden denemeler üstel geri çekilme + jitter ile işçi yuvasını bloklamadan zamanlanır; aynı alan adında ardışık 3 `rate_limited` hatası alan adı devre kesicisini (`domain.cooldown`) tetikler.
- **Açılışta yarım kalan işler:** `resumeInterruptedOnStart` (varsayılan `true`) açıkken önceki oturumdan kalan işler yeniden kuyruğa alınır (`paused` olanlar duraklatılmış kalır); geçici çerez gerektiren işler çerez TTL'i dolduğu için `needs_auth` durumuna çekilir. Kapalıysa ADR-017 davranışı korunur.
- **Zamanlama ve canlı hız sınırı:** `scheduler.py` gelecekteki işleri, sessiz saatleri (`pause`/`limit`), etkin saatleri ve gün/saat hız kurallarını saat enjekte edilebilir şekilde değerlendirir. Çalışan işin hız sınırı değişince `.part` korunarak motor yeniden başlatılır.
- **Dosyayla silme (`trash.py`):** `DELETE /api/jobs/{id}?deleteFiles=true` yalnızca indirme kökü içindeki dosyaları Windows `SHFileOperationW` (`FOF_ALLOWUNDO`) ile Geri Dönüşüm Kutusu'na taşır; kalıcı silme yapılmaz.

## ADR-023: Merkezi Dosya Adlandırma Şablonu ve Kural Motoru (F19)
- **Merkezi şablon motoru (`naming.py`):** Tüm belirteçler (`{title:40}`, `{uploader|unknown}`, `{date:%Y-%m}`, `{resolution}`, `{id}`, `{playlist_index}` vb.), Windows ayrılmış ad/karakter temizliği, isteğe bağlı emoji temizliği (`stripEmoji`) ve 240 karakter toplam yol sınırı tek yerde uygulanır; `ytdlp_engine.py` bu modülü kullanır.
- **Kural motoru (`rules.py`):** `settings.rules` iş başlamadan önce sıralı değerlendirilir; ilk eşleşen kural klasör, şablon, hazır ayar, son işlem ve etiket uygular (`appliedRule`). Kullanıcı regex'leri 200 karakter ve iç içe niceleyici (ReDoS) korumasıyla sınırlandırılır.
- **Geri alınabilir toplu düzenleme:** `POST /api/library/reorganize` yalnızca indirme kökü içindeki dosyaları taşır, tüm taşımaları `reorganize_log` tablosuna kaydeder ve `/undo` ile eksiksiz geri alır.

## ADR-024: URL Normalizasyonu, Toplu İçe/Dışa Aktarma ve Üst/Alt Liste İşleri (F15)
- **Normalizasyon (`url_utils.py`):** `youtu.be/<id>` ve `youtube.com/shorts/<id>` bağlantıları `youtube.com/watch?v=<id>` olarak eşitlenir; `m.`/`www.` ve izleme parametreleri (`si`, `utm_*`, `igsh`, `feature` vb.) atılır.
- **Yinelenen denetimi:** Aktif kuyrukta normalize URL eşleşmesi `409 duplicate_active`, arşivde `platform+media_id` eşleşmesi `200 alreadyDownloaded` döner (`force: true` ile geçersiz kılınabilir). Tüm motorlar tamamlanan işlerde `download_archive` tablosunu besler.
- **Toplu içe aktarma:** `.txt`/`--batch-file`, `.csv` (`url,mode,quality,folder`) ve tarayıcı yer imi `.html` dosyaları `?dryRun=true` önizlemesi ve SSRF doğrulamasıyla desteklenir.
- **Liste üst/alt işleri:** `playlistAsChildJobs` açıkken liste öğeleri üst iş (`parent_id`) + bireysel alt işler olarak yürütülür ve WS `job.children` olayıyla toplam ilerleme yayınlanır.

## ADR-025: HKCU Run Otomatik Başlatma, Açılışta Uzlaştırma ve Düzgün Kapanış (F27)
- **Otomatik başlatma (`autostart.py`):** Yönetici izni gerektirmeyen, pil veya 72 saat sınırı bulunmayan `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\SaveKit` anahtarı varsayılan mekanizma yapıldı (`--tray --background --startup-delay 20`). Geliştirme modunda `pythonw.exe` + `service/savekit_launcher.pyw` kullanılır. Eski `SaveKitLocalService` zamanlanmış görevi otomatik temizlenir; görev zamanlayıcı gerektiğinde pil/süre/yeniden-başlatma korumalı XML üretilir.
- **Açılışta uzlaştırma (`reconcile_autostart`):** Servis her açılışta `install_prefs.json` varsa uygulayıp siler, ardından `UserSettings.autoStart` ile gerçek işletim sistemi kaydını ve yürütülebilir dosya yolunu eşitler.
- **Düzgün kapanış & Port geri düşüşü:** `POST /api/service/shutdown` yeni iş alımını kapatır, çalışan işleri `.part` koruyarak `paused` yapar ve SQLite `PRAGMA wal_checkpoint(TRUNCATE)` çalıştırır. Kurulum/güncelleme/kaldırma önce bu uç noktayı çağırır, yalnızca 10 sn sonunda kapanmazsa `taskkill` kullanır. Port 48721 başka bir süreççe doluysa 48722–48725 denenir ve seçilen port `config.json`'a yazılır.
- **Tepsi senkronu:** Tepsi menüsü duraklatma ve otomatik başlatma durumunu doğrudan `JobManager.is_paused` ve veritabanından okur, 5 sn'de bir araç ipucunu günceller.

## ADR-026: İzole Motor Çalışma Zamanı ve Süreç Dışı İşçi Protokolü (F28)
- **Çalışma zamanı (`runtime_manager.py`):** PyInstaller ile paketlenmiş sürümde `sys.executable` `SaveKitService.exe` olduğu için `-m pip` veya `-m gallery_dl` çalışamıyordu. Motorlar (`yt-dlp`, `yt-dlp-ejs`, `gallery-dl`, `deno`) `%LOCALAPPDATA%\SaveKit\engines\runtime\` altında ayrı bir embeddable Python ortamında tutulur; geliştirme modunda `.venv` veya `SAVEKIT_ENGINE_PYTHON` kullanılır.
- **İşçi protokolü (`savekit_worker` + `worker_client.py`):** Tüm çıkarım ve indirmeler ayrı süreçte (`python -m savekit_worker extract|download|items|selftest`) yürütülür; stdin'den tek satır JSON alınır, stdout'a satır satır JSON olayları (`progress`, `postprocess`, `info`, `result`, `error`) yazılır. İptalde süreç sonlandırılarak `.part` korunur; motor güncellendiğinde yeni işler yeniden başlatma gerekmeden anında yeni sürümü kullanır.
- **JS runtime (deno) ve güncelleme koruması:** `deno` yolu `js_runtimes: {"deno": {"path": ...}}` ile yt-dlp'ye açıkça verilir ve `deno --version` ile doğrulanır (`jsRuntime.usable`). Güncelleme sırasında `--pre` yalnızca `nightly` kanalında `yt-dlp` için kullanılır; güncelleme sürerken yeni işler bekletilir (`stage="waiting_update"`).
- **PyInstaller paketleme:** `yt_dlp`, `gallery_dl`, `curl_cffi` ana servis exe'sinden çıkarıldı; `first_run.html`, `savekit_worker` ve `version_info.txt` eklendi. `--self-test` ile kurulu sürüm CI'da doğrulanır.

## ADR-027: Eklenti–Servis Tek Doğruluk Kaynağı, Oturum Akışları ve Sürüm Senkronu (F29)
- **Tek doğruluk kaynağı:** `GET /api/settings` ve `GET /api/permissions` servisin yetkili kaynağıdır; eklenti bunları `chrome.storage.local.savekitSettings` ve `savekitSitePolicies` altında önbellekler, `settings.updated` / `permissions.updated` WS olaylarıyla canlı yeniler. Eski yerel anahtarlar (`sponsorblockConfig`, `hoverButtonEnabled`, `hoverBlockedDomains`) ilk bağlantıda servise taşınıp temizlenir.
- **Sağlam iletişim & Port keşfi:** `extension/lib/sync.ts` FastAPI hata yanıtlarındaki `detail` metnini ayıklar, `409 duplicate_active` / `200 alreadyDownloaded` yanıtlarını yapısal ele alır ve bağlantı hatasında 48721–48725 portlarında SaveKit'i keşfeder.
- **MV3 dayanıklılığı ve kısayollar:** Tespit edilen ağ akışları servis çalışanı uyusa bile kaybolmasın diye `chrome.storage.session` içinde tutulur. Sağ tık menüsü alt öğelere bölündü ve `chrome.notifications` ile geri bildirim verir; klavye kısayolları (`Alt+Shift+S/A/P`) ve aktif iş rozeti eklendi.
- **Eklenti sürüm uyumu:** `POST /api/extension/hello` kurulu klasördeki `manifest.json` sürümüyle eşleşmezse `reloadSuggested: true` ve WS `extension.outdated` yayınlar; paketlenmemiş eklenti `chrome.runtime.reload()` ile yenilenir.

## ADR-028: Eşleştirme Kaba Kuvvet Koruması, Tam Log Maskeleme ve SHA-256 Uygulama Güncelleyici (F30)
- **WebSocket temizliği & Eşleştirme sertleştirmesi:** `/ws` her türlü istisnada soketi `finally` bloğunda temizler. `/api/pair/exchange` artık yalnızca eklenti origin'ini kabul eder, 5 yanlış denemede kodu geçersiz kılar ve dakikada 10 deneme üstünü `429` ile keser.
- **Formatter seviyesinde log maskeleme:** `RedactingFormatter` `exc_info`/traceback dahil tüm formatlanmış çıktıları temizler ve `uvicorn.access`/`uvicorn.error` logger'larına bağlanır.
- **Eşzamanlılık sayacı:** `JobManager` artık `ThreadPoolExecutor._max_workers` yerine kendi `self._max_concurrent` sayacıyla dağıtım yapar.
- **Uygulama güncelleyici (`app_updater.py`):** GitHub Releases'tan sürüm kontrolü yapar, indirilen kurulum dosyasının SHA-256 özetini doğrulamadan asla çalıştırmaz; ölçülü bağlantıda otomatik güncellemeler atlanabilir. Ayar yedeği (`/api/settings/export|import`) ve maskelenmiş tanılama paketi (`/api/diagnostics.zip`) eklendi.

## ADR-029: Abonelikler, Medya Son İşleme, FTS5 Arama, Kota, URI Protokolü ve Kapsamlı Anahtarlar (F32)
- **Göç v5 (`migrations.py`):** `subscriptions`, `subscription_seen`, `api_tokens` tabloları ve `jobs_fts` (SQLite FTS5) sanal tablosu tek seferlik şema göçüyle eklendi. `jobs` üzerindeki ekleme/güncelleme/silme işlemleri FTS5 indeksini senkron tutar.
- **Medya son işleme & bölümler (`ytdlp_engine.py`, `ffmpeg_manager.py`):** `FFmpegSubtitlesConvertor` (`srt|vtt|ass`), `FFmpegSplitChapters` + seçili bölüm aralıkları (`selectedChapters`), güvenli beyaz listeli ses filtreleri (`loudnorm`, `silenceremove`) ve 1:1 kare kapak kırpma (`FFmpegThumbnailsConvertor`) kullanıcı girdisi kabuğa geçirilmeden eklendi.
- **Bildirim eylemleri (`uri_scheme.py`, `notifications.py`):** Hata bildirimlerine `savekit://retry/<jobId>` protokol düğmesi eklendi; HKCU altında `savekit://` şeması kaydedilir ve `--uri` ile çalışan yerel servise iletilir.
- **Depolama kotası ve temizlik:** `storageQuotaGb` doluluk yüzdesi `%85+` uyarısı üretir; `POST /api/storage/cleanup` yalnızca `downloadDir` içindeki eski tamamlanan dosyaları `dryRun` önizlemeli olarak Geri Dönüşüm Kutusu'na (`trash.py`) taşır.
- **Kapsamlı yerel API anahtarları (`security.py`):** `api_tokens` tablosu yalnızca SHA-256 özet saklar; `download` kapsamlı anahtarlar `/api/download`, `/api/download/batch` ve `/api/jobs` uçlarına erişebilirken ayar/yönetim uçları `403 Forbidden` döner.

## ADR-030: Tek Sürüm Kaynağı, Panel Testleri, Çevrimdışı E2E ve Otomatik Yayın Hattı (F33)
- **Tek sürüm kaynağı (`scripts/bump_version.py`):** 7 sürüm dosyasını (`pyproject.toml`, `__init__.py`, `savekit.iss`, `version_info.txt`, `wxt.config.ts`, `extension/package.json`, `dashboard/package.json`) tek komutla günceller; `test_version_consistency.py` tümünün eşitliğini CI'da zorunlu kılar.
- **Panel birim testleri:** `dashboard/` altına `vitest` + `@testing-library/react` + `jsdom` eklendi (`api.test.ts`, `pages.test.tsx`); CI'da her commit'te çalışır.
- **Çevrimdışı E2E (`SAVEKIT_FAKE_ENGINE=1`):** `FakeEngineRouter` harici ağa çıkmadan deterministik metadata ve `.mp4` dosyası üretir; hem `pytest` (`test_f33_smoke_e2e.py`) hem Playwright (`dashboard/e2e/smoke.spec.ts`) bu modla servis + panel akışını doğrular.
- **Yayın iş akışı (`.github/workflows/release.yml`):** `v*` etiketinde sürüm tutarlılığını kontrol eder, Windows kurulum dosyasını ve eklenti zip'ini üretir, SHA-256 özetini hem `.sha256` dosyası hem Release notu olarak yayınlar.
- **Temizlik:** `HTTP_422_UNPROCESSABLE_CONTENT` geçişi ve `httpx2` geliştirme bağımlılığı ile `pytest` sıfır uyarıya indirildi; `installer/dist|build|output` `.gitignore`'a eklendi.

## ADR-031: Medya Kütüphanesi Dizini, Hızlı Özet Yinelenen Tespiti, Mutagen Etiketleri ve OPML (F17)
- **Göç v6 (`migrations.py`):** `library_items`, `library_fts` (FTS5), `job_speed_samples`, `sponsorblock_stats` tabloları ve sorgu dizinleri eklendi; `subscriptions` tablosuna `record_live` ve `keep_last` sütunları eklendi.
- **Hızlı özet (`compute_quick_hash`):** Çok gigabaytlık video dosyalarında bile hızlı yinelenen tespiti için `boyut + ilk 1 MB + son 1 MB` SHA-256 özeti kullanılır; silme işlemleri daima `trash.send_to_trash` ile Geri Dönüşüm Kutusu'na gider.
- **Yerel küçük resimler & etiketler:** Küçük resimler yalnızca yerel dosyadan ffmpeg/Pillow ile üretilip `data_dir/thumbs/` altında önbelleklenir; ses etiketleri saf Python `mutagen` ile indirme klasörü dışına çıkılmadan okunur/yazılır.
- **OPML:** Abonelikler YouTube Takeout uyumlu OPML 2.0 XML olarak dışa/içe aktarılabilir.

## ADR-032: Beyaz Listeli Dönüştürme Hattı, Donanım Hızlandırma ve F28 Medya Araçları (F18/F28)
- **Güvenli FFmpeg tarifleri (`converter.py`):** Tüm dönüştürme komutları (`compat_h264`, `target_size`, `audio_extract`, `audio_normalize`, `trim`, `gif`, `webp_anim`, `merge`, `remux`, `rotate`, `crop_vertical`, `thumbnail_frame`, `strip_metadata`, `custom`) yalnızca beyaz listeli codec/preset/sayısal parametrelerle argv olarak üretilir; ham kullanıcı bayrakları ve `shell=True` kesinlikle yasaktır. Tüm girdi/çıktı yolları `ensure_inside_root` ile denetlenir.
- **F28 araçları & kapsam sınırları:** SRT zaman kaydırma / VTT / iki dilli birleştirme ve Pillow toplu görsel + EXIF temizliği yerleşik eklendi. `faster-whisper` yerel transkripsiyonu opsiyonel ve `experimentalTranscription` ayarı arkasında varsayılan kapalıdır. Ses ayrıştırma (stems) kurulum boyutu nedeniyle kapsam dışı bırakıldı; yerel ağ/telefon paylaşımı ADR-001 (yalnızca `127.0.0.1`) gereği yapılmaz.

## ADR-033: Canlı Yayın Kaydı ve Düzgün Sonlandırma (F20)
- **Canlı yayın meta verisi & seçenekleri:** `MediaInfoResponse` `liveStatus` (`none|is_live|is_upcoming|post_live|was_live`) ve `releaseTimestamp` döner; `DownloadOptions(mode="live")` DVR (`liveFromStart`), planlı yayın bekleme (`waitForStart`), azami süre (`maxDurationSec`) ve dakikalık bölme (`splitEveryMin`) seçeneklerini `hls_use_mpegts=True` ile uygular.
- **Düzgün durdurma:** `POST /api/jobs/{job_id}/stop-recording` canlı kaydı iptal etmek yerine `stop_recording_ev` işaretler ve diske yazılmış `.ts`/`.mp4` kaydını `completed` olarak sonlandırıp kütüphaneye dizinler.

## ADR-034: Yerel CLI, Loopback Kancaları, Tam Yedekleme/Bakım ve Token Yenileme (F22/F23)
- **CLI (`savekit`):** `cli.py` yalnızca `127.0.0.1` üzerindeki çalışan servise `config.json` token'ıyla bağlanır (`add`, `list`, `pause`, `resume`, `cancel`, `import`, `status`).
- **Tamamlanma kancaları (`hooks.py`):** Webhook'lar ters-SSRF kuralıyla **yalnızca `127.0.0.1`/`localhost`** adreslerine izin verir; program kancası yer tutucuları ayrı `argv` öğelerine yerleştirerek `shell=False` ve 60 sn zaman aşımıyla çalıştırır.
- **Yedekleme & Bakım (`maintenance.py`):** `GET /api/backup` token ve çerezleri kesinlikle dışarıda bırakır; `POST /api/maintenance/run` yetim `.part`/`.ytdl` dosyalarını (>7 gün) temizler ve SQLite `VACUUM` + `PRAGMA optimize` uygular. `POST /api/security/rotate-token` ana belirteci güvenli biçimde yeniler.

## ADR-035: Performans (Parçalı İndirme, Bilgi Önbelleği, Hız Örneklemesi) ve Eklenti 2.0 (F24/F21)
- **Performans (`ytdlp_engine.py`, `app.py`, `jobs.py`):** `fragmentConcurrency` (`concurrent_fragment_downloads`) ve opsiyonel `aria2c` harici indirici ayarlandı; herkese açık `/api/info` yanıtları normalize URL anahtarıyla 10 dk bellekte (en fazla 128 kayıt, çerezli istekler hariç) önbelleklenir; WS ilerleme olayları 250 ms kısma ile gider ve 5 sn'lik hız örnekleri `job_speed_samples` tablosuna yazılır.
- **Eklenti 2.0 (`mediaCollector.ts`, `wxt.config.ts`):** DOM medya toplayıcısı (srcset yüksek çözünürlük, video, doğrudan bağlantılar, min genişlik filtresi) eklendi; Firefox MV2 için `browser_specific_settings.gecko.id` ve `zip:firefox` betiği tanımlandı; SponsorBlock atlama istatistikleri `/api/stats/sponsorblock` ile kalıcı tutulur.

## ADR-036: Çoklu Dil Altyapısı (i18n `tr`/`en`)
- **Sözlükler & `Intl`:** Panel için `dashboard/src/i18n/{tr,en}.json` ve `Intl` tarih/sayı biçimleyicileri (`index.ts`), eklenti için standart WebExtensions `_locales/{tr,en}/messages.json`, servis için yapısal hata/bildirim kodları (`i18n.py`: `{ code, params, message }`) eklendi. `tr` ve `en` anahtar eşitliği birim testlerle güvence altına alındı.
