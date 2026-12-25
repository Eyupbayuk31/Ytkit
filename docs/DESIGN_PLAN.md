# SaveKit Tasarım Revizyonu: "Mürekkep ve Kâğıt 2.0"

> Hazırlayan: Claude, 2026-12-18
> Çıkış noktası: ChatGPT düzeltmeleri uygulanmış yerel `main`. Servis 190, eklenti 24, panel 10 test geçiyor; build'ler temiz.
> Uygulayan: Claude. Bu plan tasarım turunun yol haritasıdır, sırayla uygulanacak.

---

## 1. Teşhis: bugün ne var?

Panel 1440×900'de açık ve koyu temada ekran ekran gezildi.

### Korunacak güçlü yanlar
- **Karakter.** Newsreader serif başlıklar, Plus Jakarta gövde metni ve JetBrains Mono sayılar sıradan bir "admin paneli" gibi değil, oturaklı duruyor.
- **Renk disiplini.** Tek bir mürekkep-yeşili/teal vurgu rengi, sıcak taş nötrler. Neon ve mor-mavi gradyan yok.
- **Canlı arka plan.** `LivingGrid` (canvas) ve aurora katmanları sakin ve ucuz: kare başına 1–3 ms, reduced-motion'da duruyor.
- **Kuyruk ekranı.** Bağlantı kutusu, istatistik şeridi, boş kuyruk sahnesi ve sağ sütun iyi bir temel.

### Sorunlar
1. **Bilgi mimarisi dağıldı.** Kenar çubuğunda 13 düz öğe var. Gruplama yok ve üç ikon iki kez kullanılmış:
   - `FolderOpen`: Kütüphane ve İçe/Dışa
   - `RefreshCw`: Dönüştür ve Abonelikler
   - `Activity`: Zamanlama ve Sistem

   Kullanıcı "nerede ne var" sorusunu cevaplayamıyor.
2. **Yeni sayfalar ham form yığını.** Kurallar, Zamanlama, Kütüphane, Abonelikler, İçe/Dışa ve Dönüştür, Gemini ve ChatGPT turlarında yalnızca işlev olarak eklendi:
   - Uzun, tek sütunlu, iki kolonlu input ızgaraları; başlıklar arasında hiyerarşi yok.
   - Yeniden deneme kategorileri 8 aynı satır anahtar listesi.
   - Kural formu hep açık ve 12 alanlı. Kural mantığı ("eğer … ise …") görünmüyor.
3. **Kaydetme modeli belirsiz.** "Değişiklikleri kaydet" düğmesi sağ üstte. Değişiklik yapılınca ne değiştiği, kaydedilip kaydedilmediği görünmüyor. Ayarlar, Kurallar ve Zamanlama'nın her biri ayrı kaydediyor.
4. **Boş durumlar ölü.** Kütüphane "Kayıtlı öğe yok" gibi gri metinler gösteriyor, istatistik kartları "—". Kullanıcıya bir sonraki adım önerilmiyor.
5. **Medya içeriği görsel değil.** Kütüphane, Geçmiş ve Abonelikler kapak resmi, kanal avatarı ya da süre rozeti kullanmıyor. Bir medya uygulamasında en güçlü görsel malzeme kullanılmıyor.
6. **Tutarsız parçalar.** `App.tsx` içinde yaklaşık 10 inline `style={{…}}` var. Select'ler tarayıcı varsayılanı. Butonların 4–5 farklı görünümü var. Odak halkası her yerde aynı değil.
7. **Masaüstü yüzeyleri tasarımsız:**
   - Tepsi ikonu tek durumlu.
   - Eklenti ikonu ve rozet rengi yok.
   - Kurulum sihirbazı görselleri ve exe ikonu yok.
   - `first_run.html` panelden kopuk, ayrı bir stilde.
   - Toast bildirimleri varsayılan şablonda.
8. **Panel paketi büyük.** 493 kB. Sayfalar `lazy()` değil, ilk açılış yavaş.

---

## 2. Tasarım yönü

**Konsept: "Arşivcinin masası".** SaveKit bir indirme aracından çok kişisel bir medya arşivi. Hissi: sakin, kesin, malzemesi iyi; iyi basılmış bir katalog ile hassas bir alet arasında.

**Üç ilke:**
1. **İçerik sahnede, arayüz kenarda.** Kapaklar, başlıklar ve süreler en büyük görsel ağırlığı taşır. Kontroller ancak gerektiğinde belirir (hover, odak, seçim).
2. **Her durum anlatır.** Boş, yükleniyor, hata, çevrimdışı ve başarılı durumlarının her birinin kendi sesi ve bir sonraki adımı var. Hiçbir ekranda yalnızca "—" kalmaz.
3. **Hareket = neden-sonuç.** Bir şey hareket ediyorsa nereden geldiğini ve nereye gittiğini gösterir:
   - Yapıştırılan bağlantı kutudan karta dönüşür.
   - Biten iş kütüphaneye akar.
   - Süslemek için animasyon yoktur.

**Korunanlar:** mürekkep-teal tek vurgu, sıcak taş nötrler, Newsreader + Plus Jakarta + JetBrains Mono, emoji yok, neon ve gradyan yok, reduced-motion zorunlu.

**Eklenenler:** ikinci, çok seyrek bir sıcak "amber mühür" rengi. Yalnızca favori, yeni ve abonelikteki yeni öğe için. Ayrıca daha derin yüzey katmanları ve kapak görselleri etrafında kurulan bir düzen.

---

## 2.5 Sadelik: Basit arayüz + "Geliştirici seçenekleri" (kullanıcı kararı)

> **Karar (2026-12-18):** Varsayılan tema **koyu**, vurgu **teal**. Kütüphane varsayılanı **kapak ızgarası** (Claude kararı).
> **İlke:** Ayarlar zaten otomatik çalışıyor. Sıradan kullanıcı yalnızca indirmek, bulmak ve birkaç temel tercihi görmek ister. Diğer her menü ve ayar, **Geliştirici seçenekleri** açılınca görünür. "Her yerde bir şey var" hissi kalkacak.

Bu bölüm planın geri kalanından önce gelir. Bölüm 5'teki ekranlar bu iki moda göre çizilecek.

### Mod mantığı
- **Yeni ayar:** `developerMode: bool = False`. Servis tarafında `UserSettings` içinde tutulur, böylece panel ve eklenti aynı modu görür.
- **Açma yolu:** Ayarlar sayfasının en altında tek satır, "Geliştirici seçenekleri". Açarken kısa bir onay çıkar: "Gelişmiş menüler ve ayarlar görünecek. Varsayılanlar zaten en iyi şekilde ayarlı."
- **Kapatınca hiçbir ayar sıfırlanmaz.** Yalnızca görünüm sadeleşir. Geliştirici modunda değiştirilmiş bir değer varsa basit modda Ayarlar'ın altında tek satır görünür: "3 gelişmiş ayar varsayılandan farklı · Varsayılanlara dön".
- **Komut paleti** basit modda yalnızca basit eylemleri gösterir. Geliştirici modunda tüm sayfalar ve ayarlar aranabilir.

### Gezinme: basit modda 4 öğe

| Basit mod (varsayılan) | Geliştirici modu ek olarak açar |
| --- | --- |
| **Kuyruk** (indirme + başarısız işler burada) | Kurallar |
| **Kütüphane** (Geçmiş artık burada: "Son indirilenler" sekmesi) | Zamanlama ve sınırlar |
| **Abonelikler** | Dönüştür |
| **Ayarlar** | İçe/Dışa aktar |
|  | Sağlık (Motorlar, Platformlar, Günlük) |

- Kenar çubuğu basit modda gruplanmaz: 4 öğe + alttaki servis durum kartı.
- Geliştirici modunda öğeler bölüm 5.1'deki 4 grup düzenine geçer.
- **Geçmiş ayrı bir sayfa olmaktan çıkar.** Başarılı indirmeler Kütüphane'de, başarısız ve iptal olanlar Kuyruk'un "Başarısız" bölümünde.
- **Sağlık uyarıları kaybolmaz.** Basit modda bir motor ya da platform bozulursa Kuyruk'un üstünde tek bir şerit çıkar: "YouTube indirmeleri şu an sorunlu · Otomatik onarılıyor". Sağlık sayfası olmadan da kullanıcı bilgilenir.

### Ayarlar: basit modda 8 satır

| # | Satır | Kontrol |
| - | --- | --- |
| 1 | İndirme klasörü | yol + "Değiştir" |
| 2 | Varsayılan kalite | En iyi · 1080p · 720p · Yalnızca ses (MP3) |
| 3 | YouTube'da sponsorları otomatik atla | anahtar (SponsorBlock "sponsor" kategorisi; diğerleri varsayılanında) |
| 4 | Bildirimler | Açık · Yalnızca hatalar · Kapalı |
| 5 | Windows açılışında başlat | anahtar |
| 6 | Tarayıcı eklentisi | durum: "Bağlı · Chrome" / "Bağlı değil · Bağla" |
| 7 | Görünüm | Koyu · Açık · Sistem + dil (Otomatik/Türkçe/English) |
| 8 | Geliştirici seçenekleri | anahtar |

Altında küçük bir "Hakkında" satırı: sürüm, "Güncellemeler otomatik", "Sorun bildir / Tanılama paketi".

### Her ayarın yeri

**Görünür:** basit modda görünür.
**Otomatik:** basit modda gizli, akıllı varsayılanla çalışır; geliştirici modunda düzenlenir.

| Ayar | Basit mod | Otomatik varsayılan |
| --- | --- | --- |
| `downloadDir` | Görünür | `İndirilenler\SaveKit` |
| `presets.*.quality` (tek "Varsayılan kalite" olarak) | Görünür | En iyi |
| `sponsorblock.sponsor` | Görünür (tek anahtar) | auto |
| `notifications` | Görünür | completed |
| `autoStart` | Görünür | açık |
| `language`, tema | Görünür | otomatik, koyu |
| `developerMode` | Görünür | kapalı |
| `maxConcurrent` | Otomatik | 3 |
| `rateLimitBps`, `bandwidthSchedule`, `quietHours`, `activeHours` | Otomatik | sınırsız, kapalı |
| `retry.*`, `perDomainConcurrency`, `profileRateLimitDelaySec` | Otomatik | mevcut değerler |
| `filenameTemplate`, `onConflict`, `stripEmoji`, `rules` | Otomatik | mevcut şablon, yeniden adlandır |
| `useArchive`, `playlistAsChildJobs`, `resumeInterruptedOnStart` | Otomatik | açık |
| `clipboardWatch`, `clipboardAction` | Otomatik | kapalı |
| `hoverButtonEnabled`, `hoverButtonDisabledDomains` | Otomatik (eklenti popup'ında "Bu sitede gizle" kalır) | açık |
| `appUpdates`, `engineUpdates`, `engineChannel`, `skipAutoUpdateOnMetered` | Otomatik | otomatik, stable, ölçülüde atla |
| `storageQuotaGb`, `autoCleanupDays`, `historyRetentionDays` | Otomatik | kapalı |
| `hwaccel`, `fragmentConcurrency`, `externalDownloader` | Otomatik | auto, mevcut, none |
| `hooks`, API anahtarları, yedek/geri yükle, bakım, token yenileme | Otomatik | kapalı |
| `customRecipes`, `experimentalTranscription` | Otomatik | boş, kapalı |
| `presets.*` (platform başına tüm alanlar), `sponsorblock` diğer kategoriler | Otomatik | mevcut |

Sonuç: Ayarlar **38 üst düzey alandan 8 görünür satıra** iner.

### Ekranların içi de sadeleşir
- **İnceleme kartı (indirme öncesi):** basit modda tek satır. Kapak + başlık + üç büyük seçenek: **Video (En iyi)** · **Ses (MP3)** · **Diğer…**
  - "Diğer…" kalite merdivenini ve klip/altyazı/bölüm sekmelerini açar.
  - Geliştirici modunda kart tam haliyle, sekmeleri açık gelir.
- **İş kartı:** basit modda ilerleme, hız, kalan süre, duraklat/iptal. Hata kategorisi, motor denemeleri, öncelik ve iş başına hız sınırı yalnızca geliştirici modunda (iş detayı sheet'i).
- **Hata mesajları:** basit modda insan dilinde tek cümle + tek çözüm. Örnek: "Bu video giriş istiyor. Tarayıcı eklentisiyle indir." Teknik metin "Ayrıntılar" altında katlanır; bu açılır yalnızca geliştirici modunda görünür.
- **Kütüphane:** basit modda kapak ızgarası + arama + platform çipleri. Facet paneli, yinelenenler, etiket düzenleme ve depolama grafiği geliştirici modunda.
- **Abonelikler:** basit modda "Kanal ekle" → bağlantı → "Yeni videoları otomatik indir" anahtarı. Filtreler ve sıklık geliştirici modunda; varsayılan 6 saat, shorts hariç.
- **Kurulum sihirbazı:** 5 adım → 3 adım: "Eklentiyi ekle", "Bağla", "Hazır". Motor ve FFmpeg kurulumu arka planda kendiliğinden yapılır, yalnızca bir sorun olursa adım olarak görünür.
- **Tarayıcı eklentisi:**
  - Popup basit modda yalnızca: durum, "Bu sayfadan indir", son 3 iş, "Paneli aç".
  - Tespit edilen akışlar listesi ve site bazlı ayarlar geliştirici modunda.
  - Sitedeki İndir düğmesinin popover'ı da aynı üç seçenekli basit kartla açılır.
- **Tepsi menüsü:** Paneli aç · İndirmeler klasörü · Duraklat/Devam · Çıkış. "Motorları güncelle" ve "Günlük klasörü" yalnızca geliştirici modunda.

### Uygulama notu
- **Servis:** `developerMode` alanı + `settings.updated` yayını. Yeni bir göç gerekmez, ayar JSON'da tutuluyor.
- **Panel:** `useMode()` hook'u + `<DevOnly>` sarmalayıcı. Gizleme mantığı tek yerde toplanır; sayfa dosyalarına dağılmaz.
- **Test:** iki modda gezinme öğe sayısı (4 / 10), Ayarlar satır sayısı (8 / tümü), basit modda geliştirici sayfasına doğrudan URL ile gidilince Kuyruk'a yönlendirme.

---

## 3. Tasarım sistemi v2 (`dashboard/src/design/`)

Tüm görsel kararlar tek kaynakta toplanacak. `styles.css` 2949 satır; parçalara bölünecek:

| Dosya | İçerik |
| --- | --- |
| `tokens.css` | Renk, boşluk, köşe, gölge, hareket |
| `base.css` | reset, tipografi |
| `components/*.css` | bileşen başına bir dosya |
| `pages/*.css` | yalnızca sayfaya özel düzen |

### 3.1 Renk
- **Nötr skala:** 12 adım (`--stone-0` … `--stone-11`), açık ve koyu için ayrı. Bugünkü `--bg` / `--surface` / `--surface-subtle` / `--border` bu skaladan türetilecek.
- **Vurgu skalası:** `--ink-1` … `--ink-9`. Bugünkü `--accent` = `ink-6`.
- **Yeni:** `--seal` (amber) yalnızca 3 yerde: favori yıldızı, "yeni" rozeti, abonelik yeni öğe noktası.
- **Anlamsal katman:** `--text`, `--text-muted`, `--text-faint`, `--surface-1/2/3` (yükselti), `--line`, `--line-strong`, `--focus`, `--ok/warn/err` + `-soft` + `-line`.
- **Kontrast:** Her metin/zemin çifti WCAG AA'yı geçmeli. Bunu kontrol eden bir küçük betik `npm run check:contrast` ile çalışacak.

### 3.2 Tipografi
| Rol | Yazı tipi | Boyut / satır |
| --- | --- | --- |
| Display (sayfa başlığı) | Newsreader 500, `opsz` | 34/38, sıkı harf aralığı |
| Bölüm başlığı | Newsreader 500 | 20/26 |
| Gövde | Plus Jakarta 400/500 | 14/21 |
| Küçük, etiket | Plus Jakarta 500 | 12/16, %2 harf aralığı, büyük harf yok |
| Sayı, süre, boyut | JetBrains Mono | `tabular-nums`, her yerde |

Yazı tipleri yerel paketlenecek (`@fontsource`). Panel çevrimdışı da aynı görünmeli; Google Fonts'a bağımlılık olmayacak.

### 3.3 Uzay, köşe, yükselti
- **Boşluk:** 4 pt ızgara: `--space-1` (4) … `--space-10` (64). Sayfa kenar boşluğu 40, kart iç boşluğu 20/24.
- **Köşe:** `--radius-s` 8 (input, chip), `-m` 12 (kart), `-l` 16 (modal, sheet), `-full`.
- **Yükselti:** 3 seviye gölge. Açık temada yumuşak ve sıcak gölge. Koyu temada gölge yerine üst kenarda 1 px iç ışık + yüzey tonu.

### 3.4 Hareket token'ları
| Token | Değer |
| --- | --- |
| `--dur-1` | 120 ms (hover, basma) |
| `--dur-2` | 200 ms (açılır menü, tooltip) |
| `--dur-3` | 320 ms (sheet, sayfa) |
| `--dur-4` | 520 ms (sahne geçişi) |
| `motionKit` yayları | `snappy`, `gentle`, `settle` (salınımsız) |

Kural: yalnızca `transform` ve `opacity` animasyonlu olur. `layout` animasyonları yalnızca `motion` ile, liste yeniden sıralamada.

### 3.5 Yoğunluk
"Rahat" (varsayılan) ve "Sıkı" modları. Sıkı modda satır yüksekliği 44 → 36 olur. Ayarlar > Görünüm'den seçilir. Kuyrukta 50+ iş olan kullanıcı için.

---

## 4. Bileşen kütüphanesi (`dashboard/src/design/components/`)

Her bileşen açık/koyu, hover/odak/basılı/devre dışı/yükleniyor durumlarıyla yazılacak. Bir **"Kitap" sayfası** (`/#/_kit`, yalnızca geliştirme modunda) hepsini tek ekranda gösterecek ve görsel kontrol orada yapılacak.

| Bileşen | Not |
| --- | --- |
| `Button` | primary / secondary / ghost / danger; s/m/l; ikonlu; yükleniyor |
| `IconButton` | tooltip zorunlu |
| `Field` | etiket + açıklama + hata + sayaç; `TextInput`, `NumberInput` (birimli: "KB/sn", "sn"), `PathInput` (Gözat) |
| `Select` | özel açılır liste, klavye ile gezilir, arama destekli. Tarayıcı varsayılanı kalkacak |
| `Switch`, `Checkbox`, `Radio`, `Segmented` | Segmented'a kayan seçili arka planı eklenecek |
| `Slider` | eşzamanlılık, kalite gibi aralıklar için, değer balonuyla |
| `Chip`, `Tag`, `Badge`, `StatusDot` | durum renkleri anlamsal token'lardan |
| `Tooltip`, `Popover`, `Menu` | |
| `Dialog`, `Sheet` | sağdan kayan düzenleme paneli; kural, abonelik ve iş detayı burada |
| `Toast` | geri al düğmeli, ilerlemeli, yığın en fazla 3 |
| `Thumbnail` | kapak, süre rozeti, platform işareti, yüklenirken bulanık yer tutucu, hata durumunda platform deseni |
| `Progress` | çizgi ve parçalı (video / ses / birleştirme aşamaları ayrı); belirsiz durum |
| `Sparkline`, `MiniBar` | hız ve günlük grafikleri |
| `EmptyState` | illüstrasyon (SVG çizgi), başlık, tek cümle, birincil eylem |
| `Skeleton` | |
| `KeyHint` | `Ctrl` `K` tuş görselleri |
| `SettingsRow` | solda başlık + açıklama, sağda kontrol. Ayar sayfalarının tek yapı taşı |
| `SettingsSection` | başlık + satırlar |
| `UnsavedBar` | altta yüzen "3 değişiklik · Geri al · Kaydet" çubuğu (bkz. 5.9) |
| `DataList` | sanal kaydırmalı liste (`@tanstack/react-virtual`), seçim ve klavye desteği |
| `CommandPalette` | bkz. 6.1 |

---

## 5. Ekran ekran revizyon

### 5.1 Uygulama kabuğu ve gezinme
Basit modda kenar çubuğu yalnızca **Kuyruk · Kütüphane · Abonelikler · Ayarlar** gösterir (bkz. 2.5).

Geliştirici modunda 4 gruba ayrılır. Grup başlıkları küçük, soluk; her ikon benzersiz:

```
İNDİR        Kuyruk · Kütüphane
OTOMASYON    Abonelikler · Kurallar · Zamanlama
ARAÇLAR      Dönüştür · İçe/Dışa aktar
SİSTEM       Sağlık · Ayarlar
```

- "Platformlar", "Sistem" ve "Loglar" tek bir **Sağlık** sayfasında sekmelere dönüşür: Durum / Motorlar / Platformlar / Günlük.
- **Kenar çubuğu altı:** servis durumu kartı (canlı nokta, port, sürüm), tema düğmesi, "Kurulum" yalnızca tamamlanmadıysa görünür.
- **Daraltılmış mod:** 72 px, yalnızca ikon + tooltip. Pencere genişliği 1100 px altına inince otomatik.
- **Üst sağ:** komut paleti tetikleyicisi (`Ctrl K`) ve genel duraklat/devam.

### 5.2 Kuyruk (ana ekran)
- **Bağlantı kutusu "sahne".**
  - Sayfanın üstünde geniş bir kutu. Odaklanınca hafifçe yükselir, panodaki bağlantı varsa "Panodaki bağlantıyı incele: youtube.com/…" önerisi çıkar.
  - Dosya veya metin sürüklenince tüm pencere bırakma alanına dönüşür.
  - Toplu metin yapıştırılınca "12 bağlantı bulundu" önizleme şeridi açılır.
- **İnceleme kartı** (bugünkü `PasteComposer`):
  - Solda büyük kapak, sağda başlık, yükleyen, süre.
  - Altında sekmeler: Video / Ses / Görsel / Klip / Altyazı / Liste.
  - Çözünürlükler yatay "kalite merdiveni" olarak dizilir (4K · 1440 · 1080 · 720 …). Her basamakta tahmini boyut ve codec etiketi var.
  - Bölümler (chapter) bir zaman çizelgesi üzerinde seçilir; klip aralığı aynı çizelgede sürükle-bırak tutamaçlarla belirlenir.
  - Birincil düğme "İndir · 1080p · ~412 MB".
- **İş kartları:**
  - Kapak küçük resmi, başlık, platform işareti.
  - **Parçalı ilerleme çizgisi:** video %, ses %, birleştirme aşamaları ayrı renk tonunda.
  - Hız sparkline'ı, ETA.
  - Hover'da beliren eylemler: duraklat, iptal, öne al, klasör.
  - Sürükleyerek sıralama (`motion` `Reorder`), klavyeyle `Alt ↑/↓`.
  - Bekleyen, zamanlanmış, yeniden deneme ve cooldown durumları kartın sol kenarında renkli bir şerit + açıklama satırı ("Yeniden deneme 42 sn sonra · hız sınırı").
- **Tamamlanan iş** 3 sn sonra küçülüp "Bugün tamamlananlar" yığınına akar. Yığına tıklanınca Geçmiş açılır.
- **Sağ sütun:**
  - 24 saat grafiği (gerçek veriyle; boşken "İlk indirmeden sonra burada saatlik grafik oluşur" metni)
  - son indirilenler (kapaklı)
  - platform sağlığı özeti
  - aktif cooldown'lar
- **İstatistik şeridi:** "—" yerine bağlamlı boş durum. Örnek: "Henüz indirme yok, ilk bağlantıyı yapıştır".

### 5.3 Geçmiş (artık Kütüphane'nin "Son indirilenler" sekmesi)
Ayrı sayfa olmaktan çıkar (bkz. 2.5). Başarısız ve iptal edilen işler Kuyruk'un "Başarısız" bölümüne taşınır. Sekmenin içeriği:
- Gün gruplu zaman çizelgesi: Bugün / Dün / Bu hafta / tarih.
- Her satır: kapak, başlık, boyut, süre, Oynat / Klasör / Tekrar.
- Üstte filtre çipleri: platform, tür, başarılı/başarısız. Arama da var.
- Çoklu seçimde alttan yüzen toplu işlem çubuğu çıkar: sil (Geri Dönüşüm), yeniden indir, dışa aktar.

### 5.4 Kütüphane
- **Izgara / liste** geçişi.
- **Izgara:** kapak ağırlıklı mozaik kartlar (16:9 video, 1:1 ses ve görsel). Hover'da kısa önizleme: video için 3 sn sessiz döngü (`<video preload="none">`), ses için dalga formu.
- **Sol panel:** facet'ler (platform, tür, yükleyen, etiket, yıl) sayılarıyla; FTS5 arama üstte, sonuçta eşleşen kelime vurgulu.
- **Ayrıntı sheet'i:** büyük önizleme, meta veriler, etiket düzenleme, favori (amber mühür), "Klasörde göster".
- **Yinelenenler:** ayrı sekme. Gruplar yan yana karşılaştırılır (boyut, çözünürlük, tarih); "Bunu sakla" seçilince diğerleri Geri Dönüşüm'e taşınır.
- **Depolama:** halka grafik (platforma göre) + kota çubuğu, %85'te amber, %95'te kırmızı.
- **Boş durum:** "Kütüphanen indirme klasöründen oluşur. Klasörü tara" düğmesi.

### 5.5 Abonelikler
- Kanal kartları: avatar, ad, platform, "son kontrol 2 sa önce · sonraki 4 sa içinde" (canlı geri sayım), yeni öğe sayısı (amber nokta).
- Kart açılınca son 10 öğe yatay kaydırmalı kapak şeridi olarak görünür.
- **Ekleme akışı:** kanal veya liste URL'si yapıştırılır → önizleme (avatar, öğe sayısı) → filtreler (shorts hariç, süre aralığı, yalnızca yeni) → sıklık seçimi. Sheet içinde 3 adım.

### 5.6 Kurallar
- **Cümle kurucu:** her kural bir kart:

  > **Eğer** platform **YouTube** ve süre **60 dk'dan uzun** ise → **Podcasts/{uploader}** klasörüne, **Ses · MP3 320** hazır ayarıyla, **podcast** etiketiyle.

  Koşullar ve eylemler tıklanabilir "jeton"lar. Tıklanınca küçük popover ile düzenlenir.
- Kartlar sürüklenerek sıralanır. Sıra önemlidir, "ilk eşleşen kazanır" ipucu görünür.
- **Canlı test:** üstte "Bir bağlantı veya geçmişten bir iş ile dene" alanı. Hangi kuralın eşleşeceği ve çıkacak dosya yolu anında görünür.
- **Dosya adı şablonu:** belirteçler (`{title}`, `{uploader}` …) sürüklenebilir çipler olarak gösterilir. Altında gerçek bir örnekle canlı önizleme ve uyarılar (240 karakter sınırı vb.).
- **Toplu yeniden düzenleme:** önce/sonra iki sütunlu önizleme, "Uygula" ve ardından toast'ta "Geri al".

### 5.7 Zamanlama ve sınırlar
- **Haftalık zaman çizelgesi:** 7 gün × 24 saat ızgarası. Sessiz saatler, etkin saatler ve hız kuralları renkli bantlar olarak çizilir; sürükleyerek oluşturulur ve boyutlandırılır. Bugünkü üç ayrı form tek görsel yüzeye iner.
- "Şu an" çizgisi ve "Şu an geçerli: sınırsız / 2 MB/sn · İş saatleri kuralı" özeti.
- **Yeniden deneme:** kategoriler iki sütunlu "Yeniden dene / Deneme" grupları. Her kategoride örnek hata metni ("429 Too Many Requests").
- **Geri çekilme:** küçük bir grafik "1. deneme 5 sn → 2. 10 sn → 3. 20 sn" gösterir.
- **Alan adı başına eşzamanlılık:** alan adı + adım düğmeli sayı listesi.

### 5.8 Dönüştür ve İçe/Dışa aktar
- **Dönüştür:** tarif kartları (MP4 → MP3, GIF yap, H.265'e küçült, altyazı göm, EXIF temizle).
  - Dosyalar sürükle-bırak ya da kütüphaneden seçilir.
  - Donanım hızlandırma rozeti (NVENC/QSV/AMF bulunduysa).
  - İş kuyruğa düşer, aynı iş kartı tasarımıyla izlenir.
- **İçe/Dışa:** iki büyük bölüm.
  - İçe aktar: bırakma alanı → dryRun tablosu (geçerli / yinelenen / geçersiz renkli) → "8 bağlantıyı kuyruğa ekle".
  - Dışa aktar: biçim seçimi (txt/csv/json/OPML) + kapsam.

### 5.9 Ayarlar
**Basit modda** tek sakin sayfa, yalnızca 2.5'teki 8 satır. İç gezinme yok.

**Geliştirici modunda** tek uzun sayfa yerine **sol iç gezinmeli** ayar düzeni. Her bölüm `SettingsSection` + `SettingsRow` ile kurulur.

| Bölüm | İçerik |
| --- | --- |
| Genel | dil, tema, yoğunluk, otomatik başlatma, bildirimler (+ "Test bildirimi") |
| İndirme | klasör (Gözat), eşzamanlılık (slider), hız sınırı (birimli), arşiv, yarım kalanları sürdür, liste alt işleri |
| Adlandırma | şablon (kısayol → Kurallar) |
| Hazır ayarlar | platform başına kart: YouTube, SoundCloud, Instagram, TikTok, X |
| Eklenti ve SponsorBlock | eşleştirme durumu, kategori başına üç konumlu seçici (Otomatik / Düğme / Kapalı), istatistik "toplam 3 sa 12 dk atlandı" |
| Gizlilik | site izinleri listesi, çerez politikası, pano izleme |
| Güncellemeler | uygulama ve motor kanalları, son kontrol, "Şimdi kontrol et" |
| Gelişmiş | kancalar, API anahtarları, yedek/geri yükle, bakım, token yenileme |

**Kaydetme modeli:**
- Anahtarlar ve seçiciler anında kaydedilir; küçük bir "Kaydedildi ✓" mikro geri bildirimi görünür.
- Metin ve sayı alanları için alttan `UnsavedBar` çıkar: "2 değişiklik · Geri al · Kaydet".
- `Ctrl+S` kaydeder.
- Sayfadan çıkarken kaydedilmemiş değişiklik varsa uyarı çıkar.
- 422 alan hataları ilgili satırda kırmızı metin olarak, satıra kaydırılarak gösterilir.

### 5.10 Sağlık (Sistem + Platformlar + Loglar)
- **Durum panosu:** servis, port, çalışma süresi, motorlar (yt-dlp, gallery-dl, deno, ffmpeg, runtime) kartları; her kartta sürüm, durum noktası ve "Güncelle".
- **Platformlar:** 13 site ızgarası, her birinde son test sonucu ve süresi, "Şimdi test et".
- **Günlük:** sanal liste, seviye çipleri (bilgi/uyarı/hata), arama, "Tanılama paketi indir".
- **Otomatik başlatma durumu:** mekanizma, yol doğru mu, son hata. Sorun varsa "Onar" düğmesi.

### 5.11 Kurulum sihirbazı ve ilk açılış
- Tam ekran, sol tarafta ilerleyen adım şeridi, sağda büyük illüstrasyonlu içerik.
- Eklenti yükleme adımında kısa döngüsel bir animasyon "Paketlenmemiş öğe yükle"ye tıklamayı gösterir.
- Klasör yolu tek tıkla kopyalanır.
- Eşleştirme adımı eklenti bağlanınca kendiliğinden ilerler (nabız atan bekleme göstergesi → onay işareti).
- Son adım "İlk indirmen hazır": 19 sn'lik örnek video kartı canlı ilerler.
- `installer/first_run.html` kaldırılır ya da yalnızca "paneli aç" yönlendirmesine indirgenir. Tek bir kurulum deneyimi kalır.

### 5.12 Hata, çevrimdışı ve izin durumları
- **Servis kapalı:** tüm pencere üstünde ince bir şerit + yumuşak gri katman. "SaveKit servisi kapalı · Yeniden bağlanılıyor (3)" ve "Servisi başlat" (`savekit://start` protokolü ile).
- **Oturum gerekli:** iş kartında "Bu içerik giriş istiyor. Eklentiyle indir" açıklaması ve eylemi.
- **Disk dolu, cooldown, bölge kısıtı:** her kategori için özel ikon + tek cümle + çözüm eylemi.

---

## 6. Yeni etkileşim özellikleri (tasarımla birlikte gelir)

1. **Komut paleti (`Ctrl K`):** "indir <bağlantı>", sayfaya git, "tümünü duraklat", "ayar: eşzamanlılık", son işler, kütüphanede ara. Bulanık arama, klavyeyle seçim.
2. **Klavye kısayolları:**
   - `/` bağlantı kutusu
   - `Space` seçili işi duraklat/devam
   - `Del` sil
   - `Ctrl A` tümünü seç
   - `G` ardından `Q`/`H`/`L` sayfa geçişi
   - `?` kısayol sayfası
3. **Pencereye sürükle-bırak:** bağlantı, `.txt` / `.csv` / `.html` ve medya dosyası (Dönüştür'e yönlendirir).
4. **Geri al her yerde:** sil, temizle, kural silme ve yeniden düzenleme toast'ta 8 sn "Geri al" sunar.
5. **İş detayı sheet'i:** formatlar, motor denemeleri, hata kategorisi, ham log satırları, "Bu hatayı kopyala".
6. **Başarı anları:** ilk indirme, 100. indirme, SponsorBlock ile 1 saat kazanıldı. Küçük, tek seferlik, sessiz kutlama kartları; konfeti yok.
7. **Çoklu pencere uyumu:** panel penceresi dar (< 900 px) açıldığında "kompakt mod": tek sütun, alt sekme çubuğu.

---

## 7. Tarayıcı eklentisi

- **Site içi "İndir" düğmesi:** her adaptörde o sitenin düğme diline uyumlu (YouTube hap, TikTok daire, Instagram çizgi ikon) ama SaveKit teal ikonuyla ayırt edilir.
  - Durumlar: hazır / inceleniyor (dönen halka) / kuyrukta (sayı) / bitti (onay, 2 sn) / hata.
- **İndirme popover'ı:** panelin inceleme kartının küçük kardeşi. Kapak + başlık, kalite merdiveni, Video / Ses sekmesi, tahmini boyut, tek birincil düğme. Yinelenen ve oturum durumları özel kartlar.
- **Video üstü düğme:** cam efektli küçük hap, video kenarında; hover'da "Videoyu indir" metni açılır.
- **Popup:**
  - üstte servis durumu
  - "Bu sayfadan indir" büyük düğmesi
  - mini kuyruk (son 5 iş, canlı ilerleme)
  - tespit edilen akışlar listesi
  - altta "Paneli aç"
- **İkon seti:** 16/32/48/128 px. Rozet rengi teal (aktif sayı), kırmızı (`!`).

---

## 8. Masaüstü yüzeyleri

- **Uygulama ikonu:** teal kare içinde aşağı ok + tepsi çizgisi (mevcut tepsi çiziminin rafine hali). `.ico` 16–256 px, açık ve koyu görev çubuğunda test edilir.
- **Tepsi ikonu durumları:**
  - boşta (düz)
  - iniyor (ikonun altında ilerleme çizgisi, 4 kare animasyon)
  - duraklatıldı (iki çizgi)
  - hata (kırmızı nokta)
- **Toast bildirimleri:** kapak resmi `hero` olarak, başlık, "platform · boyut · süre", eylemler: Oynat / Klasörü aç / Tekrar dene.
- **Inno Setup:** sihirbaz görselleri (`WizardImageFile` 164×314, `WizardSmallImageFile` 55×55), Türkçe metinler gözden geçirilir.

---

## 9. Erişilebilirlik ve kalite ölçütleri

- Tüm etkileşimler klavyeyle yapılabilir. Görünür, 2 px, `--focus` renkli odak halkası; `:focus-visible` ile.
- Metin kontrastı AA (4.5:1), büyük metin ve ikonlar 3:1.
- Her `IconButton`'da `aria-label`. Canlı ilerleme `aria-live="polite"` ile, en fazla 5 sn'de bir okunur.
- `prefers-reduced-motion`: canvas tek kare, liste animasyonları anında, sheet'ler yalnızca opaklıkla.
- İngilizce dil seçeneğinde metinler %30 daha uzun olabilir. Bileşenler taşmaya dayanıklı olmalı (kesme + tooltip).
- **Performans:**
  - sayfalar `React.lazy` ile bölünür; ilk paket < 250 kB gzip öncesi hedef
  - liste sanallaştırma 200+ öğede
  - canvas bütçesi kare başına < 4 ms

---

## 10. Uygulama sırası

Her aşama ayrı commit. Her aşama sonunda açık/koyu × 1280/1440/1920 ekran görüntüleriyle kontrol yapılır ve testler yeşil kalır.

| Aşama | Kapsam | Bitti sayılması için |
| --- | --- | --- |
| **D1 Temel** | `design/` klasörü, token'lar, yazı tiplerinin yerel paketlenmesi, `styles.css`'in bölünmesi, kontrast betiği, inline style'ların temizlenmesi | Görsel fark minimal, tüm sayfalar aynı görünür, `style={{` sayısı 0 |
| **D2 Bileşenler** | Bölüm 4'teki kütüphane + `_kit` sayfası | Her bileşen 2 tema × tüm durumlar kit sayfasında |
| **D3 Kabuk ve modlar** | `developerMode` (servis + panel + eklenti), `<DevOnly>`, basit 4 öğeli gezinme, geliştirici modunda gruplu kenar çubuğu, Geçmiş → Kütüphane, Sağlık birleşmesi, basit 8 satırlık Ayarlar, komut paleti, kısayollar, servis kapalı katmanı | Basit modda 4 öğe / 8 ayar satırı, geliştirici modunda 10 öğe; `Ctrl K` çalışır; mod değişince hiçbir ayar sıfırlanmaz |
| **D4 Kuyruk** | bağlantı sahnesi, inceleme kartı, kalite merdiveni, iş kartları, parçalı ilerleme, sıralama, tamamlanma akışı | Gerçek bir YouTube indirmesi baştan sona izlenir |
| **D5 Arşiv** | Geçmiş, Kütüphane ızgarası, ayrıntı sheet'i, yinelenenler, depolama | 50 öğelik örnek veride 60 fps kaydırma |
| **D6 Otomasyon** | Abonelikler, cümle kurucu kurallar, haftalık zaman çizelgesi, yeniden deneme | Kural testi canlı çalışır, zaman bandı sürüklenir |
| **D7 Ayarlar ve araçlar** | iç gezinmeli ayarlar, `UnsavedBar`, Dönüştür, İçe/Dışa, kurulum sihirbazı | Kaydetme modeli tüm ayar ekranlarında aynı |
| **D8 Eklenti ve masaüstü** | site düğmesi durumları, popover, popup, ikon setleri, tepsi durumları, toast şablonu, Inno görselleri | Gerçek YouTube ve TikTok sayfasında ekran görüntüsü kontrolü |
| **D9 Cila** | boş durum illüstrasyonları, başarı anları, mikro etkileşimler, son erişilebilirlik ve performans turu | Lighthouse a11y ≥ 95, ilk paket hedefi tutar |

---

## 10.5 İlerleme

| Aşama | Durum |
| --- | --- |
| D1 Temel | Tamam: `design/tokens.css` (stone/ink/seal ölçekleri, anlamsal katman, boşluk, köşe, gölge, hareket), yazı tipleri yerel (`@fontsource-variable`), `styles.css` → `styles/` altında 14 parça, koyu varsayılan tema (`savekit_theme_pref`), App içindeki inline style'lar sınıflara taşındı (kalan: dinamik ilerleme çubuğu; `PasteComposer` D4'te). |
| D3 Kabuk ve modlar | Tamam: `developerMode` (servis + panel + eklenti popup), `GET /api/settings/defaults`, `POST /api/settings/reset-advanced`, basit 4 / geliştirici 9 öğeli gruplu menü, Geçmiş → Kütüphane "Son indirilenler", Sistem + Platformlar + Loglar → Sağlık, 8 satırlık basit Ayarlar, anında kaydetme + `UnsavedBar` + Ctrl+S, Kuyruk'ta "Başarısız" bölümü ve tek satırlık sorun şeridi, insan dilinde hata cümleleri. Komut paleti ve kısayollar D3'ten D4'e kaydı. |
| D4 Kuyruk | Tamam: bağlantı kutusu (otomatik inceleme, toplu yapıştırma, pano önerisi, liste dosyası, sürükle-bırak örtüsü), inceleme kartı (basit: sekme + kalite + İndir; geliştirici: bütün seçenekler), kalite merdiveni, kırpma zaman çizgisi, kapaklı iş kartları (Şu an / Sırada / Bekliyor), görüntü · ses · birleştirme parçalı ilerleme, hız çizgisi, fareyle ve `Alt + ↑ ↓` ile sıralama, iptalde "Geri al", komut paleti (`Ctrl K`), kısayol sayfası (`?`). Sayılar sayfa diline göre yazılır (`3,3 MB`, `%90`). Servis: `thumbnailUrl`, `stream`, `uploader` alanları; hız sınırı artık indirmenin tamamına uygulanır. Gerçek YouTube indirmesiyle, koyu/açık temada, 1280–1920 genişlikte bakıldı. |
| D5 Arşiv | Tamam. **Basit mod** tek raf: sekme yok, kapak ızgarası (gün gün), arama ve yalnız işe yarayan süzgeç çipleri; kapağın üstünde beklenince 3 sn sessiz önizleme; tıklayınca sağdan ayrıntı sayfası (Oynat, Klasörde göster, Yeniden indir, Sil; `←` `→` ile gezme). **Geliştirici modu** İndirme geçmişi (toplu işlem + iş ayrıntısı: motor denemeleri, ham hata, "Bu hatayı kopyala"), Yinelenenler, Depolama, liste görünümü, kanal/etiket sütunu ve etiket düzenlemeyi ekler. Her silme 8 sn "Geri al" bekler, dosya ancak ondan sonra Geri Dönüşüm Kutusu'na gider. Servis: kapak/önizleme üretimi, `library.changed` olayı; albüm, liste, bölüm ve kırpılmış parçalar artık yinelenen sayılmaz. 60 öğede kaydırma ~180 kare/sn (p95 5,7 ms), 720–1920 genişlikte koyu ve açık temada bakıldı. |
| D5'te plandan sapmalar | Depolamada halka grafik yerine tek renkli yatay çubuklar (küçük paylar okunur, renk ezberi gerekmez). "Son indirilenler" sekmesi kalktı: basit modda aynı dosyalar iki yerde görünmesin. Üzerine gelince önizleme komutu (libx264) bu makinede gerçek FFmpeg ile denenemedi. |
| D4'ten kayanlar | Aboneliklerin basit görünümü → D6. |
| D2, D6–D9 | Sırada. |

## 11. Verilen kararlar

1. **Vurgu rengi:** mürekkep-teal korunuyor (kullanıcı).
2. **Varsayılan tema:** koyu (kullanıcı). Açık tema ve "Sistem" seçenek olarak kalır.
3. **Kütüphane varsayılan görünümü:** kapak ızgarası (Claude).
4. **Sadelik:** basit arayüz varsayılan, gelişmiş menü ve ayarlar yalnızca "Geliştirici seçenekleri" açılınca görünür (kullanıcı; ayrıntı 2.5).

Uygulama sırası buna göre **D1 → D2 → D3 (modlar) → D4 …** olarak kalır. D3, sadeliğin bütün ekranlara yayılmasından önce tamamlanır; sonraki aşamalar her ekranı önce basit, sonra geliştirici haliyle çizer.
