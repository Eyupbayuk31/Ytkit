# SaveKit Sorun Giderme

## 1. Servis başlamıyor veya port kullanımda
- Varsayılan port `48721`. Başka bir süreç kullanıyorsa `SAVEKIT_PORT=48722` ortam değişkeniyle başlatabilirsiniz.
- Loglar `%LOCALAPPDATA%\SaveKit\logs\savekit.log` (geliştirmede `.savekit-data/logs/savekit.log`) dosyasında döner şekilde tutulur.

## 2. Eklenti servise bağlanamıyor
- Servisin çalıştığını doğrulayın: `http://127.0.0.1:48721/api/health`
- Eşleştirme token'ının güncel olduğundan emin olun (Panel → Ayarlar → Eklenti Eşleştirme).

## 3. Site indirmesi "giriş gerekli / 403" hatası veriyor
- Eklenti sizden ilgili site için oturum (çerez) onayı isteyecektir. "Bir kez" veya "Bu site için her zaman" seçin.
- Çerezler yalnızca o alan adı için geçici kullanılır ve iş bitince silinir.

## 4. Bir sitede "İndir" butonu görünmüyor
- Site arayüzünü değiştirmiş olabilir. SaveKit otomatik olarak evrensel moda düşer ve Panel → Platformlar sayfasında uyarı gösterir.
- Eklenti ikonuna tıklayıp "Bu sayfadan indir" veya sağ tık "SaveKit ile indir" seçeneğini kullanabilirsiniz.

## 5. YouTube / TikTok indirmesi extractor hatası veriyor
- SaveKit "extractor / signature / challenge / 403" hatalarında motorları otomatik güncelleyip 1 kez tekrar dener.
- Manuel güncelleme için Panel → Sistem/Güncellemeler → "Şimdi Güncelle" butonunu kullanın.
