/** Lower case without Turkish or accent marks, so "ayarlar", "AYARLAR" and "bağ"/"bag" all match. */
export function plain(text: string): string {
  return text
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * How well `query` fits `text`: 0 means no match. Every word must appear; a word start beats the
 * middle of a word, and scattered letters ("kyp" → "Kuyruğu duraklat … p") only count for short queries.
 */
export function score(query: string, text: string): number {
  const hay = plain(text);
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  let total = 0;
  for (const word of words) {
    const at = hay.indexOf(word);
    if (at === 0) total += 100;
    else if (at > 0) total += /[\s:›·/]/.test(hay[at - 1]) ? 70 : 40;
    else if (scattered(word, hay)) total += 8;
    else return 0;
  }
  return total / words.length - hay.length * 0.02;
}

function scattered(word: string, hay: string): boolean {
  if (word.length < 2 || word.length > 6) return false;
  let from = 0;
  for (const ch of word) {
    const at = hay.indexOf(ch, from);
    if (at < 0 || (from > 0 && at - from > 8)) return false;
    from = at + 1;
  }
  return true;
}
