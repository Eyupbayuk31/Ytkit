# SaveKit Tasarım Turu İş Listesi (Design Backlog)

Bu dosya özellik fazları boyunca eklenen yeni/genişletilen ekran ve bileşenleri takip eder. Görsel tasarım, animasyon, boşluk ve CSS düzenlemeleri sonraki tasarım turunda bu listeye göre yapılacaktır.

| # | Bileşen / ekran | Dosya | Faz | Durumlar | Not |
| - | --- | --- | --- | --- | --- |
| 1 | Pano algılama eylem seçici | dashboard/src/App.tsx | F13 | kapalı, açık (bildir / panel / kuyruk) | Ayarlar sayfasında mevcut `Segmented` bileşeniyle işlevsel olarak eklendi |
| 2 | Kuyruk öncelik & sıralama düğmeleri | dashboard/src/App.tsx | F14 | bekleyen, zamanlanmış, yeniden deneme | "En üste al / En alta al / Şimdi başlat" eklendi; sürükle-bırak tasarım turuna bırakıldı |
| 3 | Kuyruk & Geçmiş çoklu seçim çubuğu | dashboard/src/App.tsx | F14 | seçili yok, N seçili | Onay kutusu + toplu işlem çubuğu eklendi; görsel hizalama tasarım turunda |
| 4 | Alan adı devre kesici (cooldown) uyarısı | dashboard/src/App.tsx | F14 | boş, aktif cooldown | Kuyruk üstünde düz panel olarak gösteriliyor |
| 5 | Zamanlama / sessiz saatler ayar paneli | dashboard/src/App.tsx | F14 | kapalı, sessiz saat, etkin saat, hız takvimi | API ve `UserSettings` hazır; detaylı zamanlama editörü tasarım turunda |
| 6 | Şablon önizleme ve Kurallar (Rule Engine) ekranı | dashboard/src/App.tsx | F19 | boş, kural listesi, kural formu, şablon önizleme, toplu düzenleme önizleme | API (`naming/preview`, `library/reorganize`) ve `UserSettings.rules` hazır; UI tasarım turunda |
| 7 | Toplu yapıştırma ve yinelenen uyarısı | dashboard/src/components/PasteComposer.tsx | F15 | tek bağlantı, N bağlantı toplu, zaten indirildi (aç / yine de indir) | İşlevsel eklendi; dosya içe aktarma önizleme modalı tasarım turunda |
