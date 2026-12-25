/** Relative day bucket used to group downloads: Bugün, Dün, Bu hafta, Bu ay, then the month. */
export function dayGroup(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return 'Tarihsiz';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Tarihsiz';
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86_400_000);
  if (days <= 0) return 'Bugün';
  if (days === 1) return 'Dün';
  if (days < 7) return 'Bu hafta';
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'Bu ay';
  return d.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' });
}

/** Neighbours with the same label become one group; the order of the list is kept. */
export function groupByDay<T>(list: T[], dateOf: (item: T) => string | null | undefined, now?: Date): Array<{ label: string; items: T[] }> {
  const out: Array<{ label: string; items: T[] }> = [];
  for (const item of list) {
    const label = dayGroup(dateOf(item), now);
    const last = out[out.length - 1];
    if (last && last.label === label) last.items.push(item);
    else out.push({ label, items: [item] });
  }
  return out;
}
