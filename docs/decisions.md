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
