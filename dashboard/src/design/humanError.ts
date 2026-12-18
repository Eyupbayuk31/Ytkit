/**
 * One plain sentence and one fix for a failed job, by error category (service retry categories).
 * The raw engine message stays available under "Ayrıntılar" for developer mode.
 */
const MESSAGES: Record<string, string> = {
  network: 'Bağlantı koptu. İnternetini kontrol edip tekrar dene.',
  rate_limited: 'Site çok fazla istek algıladı. Birkaç dakika sonra tekrar dene.',
  server: 'Sitenin sunucusu yanıt vermedi. Biraz sonra tekrar dene.',
  extractor_outdated: 'Site değişmiş olabilir. İndirme motoru güncelleniyor; birazdan tekrar dene.',
  auth: 'Bu içerik giriş istiyor. Tarayıcı eklentisiyle sayfanın üzerinden indir.',
  not_found: 'İçerik bulunamadı; silinmiş ya da gizli olabilir.',
  geo: 'Bu içerik bulunduğun bölgede açık değil.',
  disk_full: 'Diskte yer kalmadı. Biraz yer açıp tekrar dene.',
};

export function humanError(category: string | null | undefined): string {
  return (category && MESSAGES[category]) || 'İndirme tamamlanamadı. Tekrar dene; sürerse Ayarlar › Sorun bildir.';
}
