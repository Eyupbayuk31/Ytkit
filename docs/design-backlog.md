# SaveKit Tasarım Turu İş Listesi (Design Backlog)

Bu dosya özellik fazları boyunca eklenen yeni/genişletilen ekran ve bileşenleri takip eder. Görsel tasarım, animasyon, boşluk ve CSS düzenlemeleri sonraki tasarım turunda bu listeye göre yapılacaktır.

| # | Bileşen / ekran | Dosya | Faz | Durumlar | Not |
| - | --- | --- | --- | --- | --- |
| 1 | Pano algılama eylem seçici | dashboard/src/App.tsx | F13 | kapalı, açık (bildir / panel / kuyruk) | Ayarlar sayfasında mevcut `Segmented` bileşeniyle işlevsel olarak eklendi |
| 2 | Kuyruk öncelik & sıralama düğmeleri | dashboard/src/App.tsx | F14 | bekleyen, zamanlanmış, yeniden deneme | "En üste al / En alta al / Şimdi başlat" eklendi; sürükle-bırak tasarım turuna bırakıldı |
| 3 | Kuyruk & Geçmiş çoklu seçim çubuğu | dashboard/src/App.tsx | F14 | seçili yok, N seçili | Onay kutusu + toplu işlem çubuğu eklendi; görsel hizalama tasarım turunda |
| 4 | Alan adı devre kesici (cooldown) uyarısı | dashboard/src/App.tsx | F14 | boş, aktif cooldown | Kuyruk üstünde düz panel olarak gösteriliyor |
| 5 | Zamanlama, yeniden deneme ve sınırlar sayfası | dashboard/src/pages/SchedulePage.tsx | F14/F31 | boş, yeniden deneme, sessiz/etkin saat, hız takvimi, alan adı sınırı, iş planlama/sıralama/hız sınırı | İşlevsel eklendi; sürükle-bırak ve görsel hizalama tasarım turunda |
| 6 | Dosya adı şablon önizleme, kurallar ve toplu düzenleme | dashboard/src/pages/RulesPage.tsx | F19/F31 | boş, çakışma/emoji, şablon önizleme, kural listesi/formu, reorganize önizleme/geri al | İşlevsel eklendi; görsel düzen tasarım turunda |
| 7 | Toplu yapıştırma, dosya içe/dışa aktarma, sayfalı liste seçici ve pano listesi | dashboard/src/components/PasteComposer.tsx, dashboard/src/pages/ImportExport.tsx | F15/F31 | tek/toplu yapıştırma, yinelenen uyarısı, dosya dryRun/import, kuyruk dışa aktar, sayfalı filtreli liste seçici, son pano algılamaları | İşlevsel eklendi; görsel düzen tasarım turunda |
| 8 | Tepsi ikonu durum varyantları | service/savekit_service/tray.py | F27 | boşta, iniyor, duraklatıldı, hata | Tooltip ve menü senkronu eklendi; durum varyantlı ikon çizimleri tasarım turunda |
| 9 | Exe ve kurulum ikonu + first_run.html | installer/savekit.iss, installer/first_run.html | F27/F28 | kurulum, masaüstü kısayolu, ilk açılış | Görsel varlıklar (ICO/PNG) ve first_run birleştirmesi tasarım turunda |
| 10 | Eklenti ikonları (16/32/48/128) ve rozet renkleri | extension/entrypoints/background.ts, extension/public/icon/ | F29 | boşta, aktif sayı, hata (`!`) | Rozet metni eklendi; ikon seti ve rozet rengi tasarım turunda |
| 11 | Eklenti popup/popover yinelenen indirme ve eklenti güncellendi bilgisi | extension/entrypoints/popup/main.ts, dashboard/src/App.tsx | F29 | zaten kuyrukta, zaten indirildi (aç / yine de indir), güncellendi | Mevcut düğme sınıflarıyla işlevsel eklendi; görsel düzen tasarım turunda |
| 12 | Güncelleme kanalı, ayar yedeği, uygulama güncelleme ve tanılama paketi kontrolleri | dashboard/src/App.tsx | F30/F31 | güncel, güncelleme var, indiriliyor, hata | Ayarlar ve Sistem sayfalarında mevcut bileşenlerle işlevsel eklendi |
| 13 | Abonelikler, FTS5 kütüphane arama, disk kotası/temizlik ve yerel API anahtarları | dashboard/src/pages/SubscriptionsPage.tsx | F32 | boş, liste, denetleniyor, arama sonuçları, kota uyarısı (%85+), tek seferlik anahtar gösterimi | Mevcut panel/tablo/form sınıflarıyla işlevsel eklendi; görsel tasarım turunda |
| 14 | Bölüm seçici/bölme, ASS altyazı ve ses/kapak son işleme seçenekleri | dashboard/src/components/PasteComposer.tsx | F32 | bölümler var/yok, ses normalizasyon/sessizlik kırpma, kare kapak, ASS | Mevcut `OptionRow`/`Switch`/`Chip` bileşenleriyle işlevsel eklendi; görsel düzen tasarım turunda |
| 15 | Hata bildiriminde "Tekrar dene" eylem düğmesi | service/savekit_service/notifications.py, uri_scheme.py | F32 | tamamlandı, başarısız (Tekrar dene protokol eylemi) | Toast XML şablonuna `savekit://retry/<jobId>` eklendi; görsel toast şablonu tasarım turunda |
| 16 | Medya kütüphanesi, yinelenen temizliği ve depolama/etkinlik istatistikleri | dashboard/src/pages/LibraryPage.tsx | F17 | boş, liste, taranıyor, favoriler, etiket düzenleme, yinelenen grupları, 7g/30g/1y istatistik | Mevcut tablo/form sınıflarıyla işlevsel eklendi; ızgara/kapak görünümü ve grafikler tasarım turunda |
