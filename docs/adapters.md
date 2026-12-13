# SaveKit Site Adaptör Mimarisi

Eklenti, desteklenen popüler sitelerde sitenin kendi aksiyon alanlarına doğal görünümlü "İndir" butonu yerleştirir; desteklenmeyen sitelerde veya seçici kırılmasında sessizce evrensel moda düşer.

## 1. Ortak Adaptör Arayüzü (`/extension/adapters/types.ts`)

```ts
export type ThemeMode = 'light' | 'dark';

export interface SelectorSet {
  primary: string;
  fallbacks: string[];
}

export interface MediaTarget {
  id: string;
  element: HTMLElement;
  kind: 'single' | 'feed-item' | 'carousel' | 'story' | 'profile' | 'short' | 'reel';
  platform: string;
  mediaUrl: string;
  currentTime?: number;
  carouselIndex?: number;
  carouselCount?: number;
}

export interface SiteAdapter {
  readonly name: string;
  readonly displayName: string;
  readonly selectors: Record<string, SelectorSet>;

  matches(url: URL): boolean;
  findTargets(root: ParentNode): MediaTarget[];
  getMediaUrl(target: MediaTarget): string;
  mountButton(target: MediaTarget): HTMLElement | null;
  theme(): ThemeMode;
  buttonStyle(target: MediaTarget, theme: ThemeMode): AdapterButtonStyle;
}
```

## 2. SPA, Performans ve Shadow DOM Kuralları

1. **SPA Gezinme:** `history.pushState` / `replaceState` / `popstate` ve `yt-navigate-finish` gibi özel olaylar izlenir; URL değişiminde eski butonlar temizlenip yeni hedefler taranır.
2. **Debounce + MutationObserver:** DOM değişimleri 150ms debounce ile taranır; her hedefte `data-savekit-mounted="<targetId>"` işareti bulunur (buton asla çoğalmaz).
3. **IntersectionObserver (Feed Performansı):** TikTok For You, X akışı, Instagram feed, Reddit, Facebook ve Pinterest gibi uzun feed'lerde yalnızca görünür alana (`rootMargin: '250px'`) giren gönderilere buton monte edilir.
4. **Shadow DOM İzolasyonu:** Tüm butonlar ve indirme popover'ı kapalı/açık Shadow DOM içinde oluşturulur; sitenin CSS'i SaveKit'i bozmaz, SaveKit sitenin stillerini kirletmez.
5. **Seçici Kırılma Koruması:** Adaptör URL ile eşleştiği halde sayfa yüklendikten 5 saniye sonra hiçbir `primary` veya `fallback` seçici hedef bulamazsa sessizce evrensel moda geçilir ve `/api/adapters/report` üzerinden panele uyarı gönderilir.

## 3. Site Bazında Yerleşim Tablosu

| Site | Dosya | Desteklenen Sayfalar | Yerleşim | Özel Davranış |
| --- | --- | --- | --- | --- |
| YouTube | `adapters/youtube.ts` | Watch, Shorts, Music | Paylaş butonundan sonra split button | O anki oynatma süresi klip varsayılanı, SponsorBlock entegrasyonu |
| TikTok | `adapters/tiktok.ts` | Video, For You feed, Profil | Sağdaki aksiyon sütunu (beğeni/yorum/paylaş ile aynı dairesel stil) | Profil sayfasında "Tümünü indir", sadece müzik, slayt desteği |
| Instagram | `adapters/instagram.ts` | Reels, Gönderi, Carousel, Hikaye, Profil | Aksiyon satırı (beğen/yorum/paylaş yanı) | Carousel'de "Bu öğe / Tümü" seçimi |
| X / Twitter | `adapters/x.ts` | Tweet detay, Akış, Profil | Tweet aksiyon satırı (yanıt/RT/beğeni/paylaş yanı) | Video, GIF (MP4/GIF), çoklu fotoğraf |
| Facebook | `adapters/facebook.ts` | Video, Reels, Gönderi | Aksiyon çubuğu | Feed IntersectionObserver |
| Reddit | `adapters/reddit.ts` | Gönderi, Akış, Galeri | Post aksiyon satırı | Video + galeri desteği |
| Twitch | `adapters/twitch.ts` | VOD, Klip | Oynatıcı alt aksiyon çubuğu | Klip ve VOD zaman damgası |
| Vimeo | `adapters/vimeo.ts` | Video sayfası | Aksiyon buton satırı | Yüksek bit hızlı kaynaklar |
| SoundCloud | `adapters/soundcloud.ts` | Parça, Çalma listesi | Parça aksiyon barı | Varsayılan ses preset'i |
| Pinterest | `adapters/pinterest.ts` | Pin, Akış | Pin aksiyon çubuğu | Orijinal yüksek çözünürlüklü görsel/video |
| Dailymotion | `adapters/dailymotion.ts` | Video sayfası | Oynatıcı aksiyon barı | Standart video/ses |
| Kick | `adapters/kick.ts` | VOD, Klip | Video alt aksiyon alanı | VOD ve klip |
| Bilibili | `adapters/bilibili.ts` | Video sayfası | Toolbar aksiyon alanı | Çoklu akış / altyazı |

## 4. Evrensel Mod

Adaptör eşleşmediğinde veya kırıldığında:
- **Popup:** "Bu sayfadan indir" butonu `/api/info` çağırır ve tespit edilen akışları listeler.
- **Hover Butonu:** Sayfadaki `<video>` ve `<audio>` öğelerinin üzerine gelince sağ üstte sade küçük indir butonu belirir (ayardan kapatılabilir, site bazında engellenebilir).
- **Sağ Tık Menüsü:** Bağlantı, video, görsel ve sayfa üzerinde "SaveKit ile indir".
- **Ağ Akışı Gözlemi:** `chrome.webRequest.onBeforeRequest` (sadece gözlem, engelleme yok) ile sekmenin çektiği `.m3u8`, `.mpd`, `.mp4`, `.mp3`, `.webm` istekleri yakalanıp popup'ta "Tespit edilen akışlar" olarak gösterilir.
