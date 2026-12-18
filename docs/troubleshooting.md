# SaveKit Sorun Giderme

## 1. Otomatik başlatma (Windows oturumu) çalışmıyor
- SaveKit, Görev Zamanlayıcı yerine `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\SaveKit` kayıt anahtarını kullanır (`--tray --background --startup-delay 20`).
- **Panel → Sistem** veya `GET /api/service/status` üzerinden `autostart.pathOk` ve `autostart.method` değerlerini kontrol edin.
- Uygulama başka bir klasöre taşındıysa servis bir sonraki açılışta `reconcile_autostart` ile eski yolu otomatik düzeltir ve eski `SaveKitLocalService` zamanlanmış görevini temizler.
- Geliştirme ortamında otomatik başlatma penceresiz `service/savekit_launcher.pyw` üzerinden çalışır.

## 2. Servis başlamıyor veya port kullanımda (`48721–48725`)
- Varsayılan port `48721`'dir. Başka bir uygulama bu portu tutuyorsa SaveKit otomatik olarak `48722–48725` aralığında ilk boş portu seçer ve `config.json` içine yazar.
- Eklenti bağlantı hatası aldığında `48721–48725` aralığını tarayıp çalışan SaveKit portunu kendisi keşfeder.
- Tüm 5 port doluysa servis hata bildirimi gösterip çıkış kodu `1` ile kapanır. İsterseniz `--port <port>` veya `SAVEKIT_PORT=<port>` ile farklı bir port belirleyebilirsiniz.
- Loglar `%LOCALAPPDATA%\SaveKit\logs\savekit.log` (geliştirmede `.savekit-data/logs/savekit.log`) içinde tutulur; token ve çerezler otomatik maskelenir.

## 3. YouTube yalnızca 360p/720p iniyor veya JS runtime (deno) uyarısı görünüyor
- Modern YouTube çıkarıcıları 1080p/4K formatları çözmek için `deno` JavaScript çalışma zamanına ve `yt-dlp-ejs` paketine ihtiyaç duyar.
- Teşhis için:
  ```powershell
  SaveKitService.exe --self-test
  ```
  Çıktıda `engines.jsRuntime.usable: true` ve `engines.yt_dlp_ejs.installed: true` olmalıdır.
- **Panel → Sistem → Motorları güncelle** ile izole çalışma zamanındaki (`%LOCALAPPDATA%\SaveKit\engines\runtime`) `yt-dlp` ve `yt-dlp-ejs` paketlerini güncelleyin. YouTube ani bir değişiklik yaptıysa **Ayarlar → Motor güncelleme kanalı** seçeneğini `nightly` yapıp güncelleyebilirsiniz.

## 4. Eklenti güncellendikten sonra bağlanmıyor veya eski sürüm uyarısı veriyor
- Eklenti her bağlantıda sürümünü `POST /api/extension/hello` ile servise bildirir. Kurulu klasördeki `manifest.json` sürümü daha yeniyse servis `reloadSuggested: true` ve `extension.outdated` olayı döner; paketlenmemiş eklenti kendini `chrome.runtime.reload()` ile yeniler.
- Otomatik yenileme gerçekleşmezse `chrome://extensions` sayfasında SaveKit kartındaki **Yenile** simgesine tıklayın.
- Eşleştirme token'ı uyuşmuyorsa **Panel → Ayarlar → Eklenti Eşleştirme** bölümünden yeniden eşleştirin (5 yanlış kod denemesinde kod güvenlik gereği iptal olur).

## 5. Site indirmesi "giriş gerekli / 403" hatası veriyor
- Eklenti sizden ilgili alan adı için geçici oturum (çerez) onayı ister ("Bir kez" veya "Bu site için her zaman").
- Çerezler veritabanına ve loglara asla yazılmaz, yalnızca o iş için geçici kullanılıp silinir.

## 6. Bir sitede "İndir" butonu görünmüyor
- Site arayüzü değişmiş olabilir. SaveKit otomatik olarak evrensel moda düşer ve **Panel → Platformlar** sayfasında uyarı gösterir.
- Eklenti açılır penceresini, sağ tık **SaveKit ile indir** alt menüsünü veya `Alt+Shift+S` / `Alt+Shift+A` kısayollarını kullanabilirsiniz.

## 7. Destek için tanılama paketi alma
- **Panel → Sistem → Tanılama paketi indir** (`GET /api/diagnostics.zip`) ile son 2000 maskelenmiş log satırını, `--self-test` çıktısını, tokensız ayarları ve motor sürümlerini tek ZIP olarak indirebilirsiniz.
