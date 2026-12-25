import { useMemo, useState } from 'react';
import { Check, FolderOpen, Trash2 } from 'lucide-react';
import { apiRequest, formatBytes } from '../../api';
import type { Remove } from '../../design/undo';
import { LibraryCover } from './LibraryCover';
import { lengthOf, nameOf, planCleanup, resolutionOf, type DuplicateGroup, type LibraryItem } from './model';

/** Files that hold the same thing: pick the one to keep, the rest goes to the Recycle Bin. */
export function Duplicates({
  groups,
  hidden,
  remove,
  onReveal,
  onDone,
}: {
  /** null while loading */
  groups: DuplicateGroup[] | null;
  hidden: ReadonlySet<string>;
  remove: Remove;
  onReveal: (item: LibraryItem) => void;
  onDone: () => void;
}) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const shown = useMemo(
    () =>
      (groups ?? [])
        .map((g) => ({ ...g, key: g.items.map((it) => it.id).join('|'), items: g.items.filter((it) => !hidden.has(`lib:${it.id}`)) }))
        .filter((g) => g.items.length > 1)
        .map((g) => {
          const want = picked[g.key] ?? g.recommendedKeepId;
          return { ...g, keep: g.items.some((it) => it.id === want) ? want : g.items[0].id };
        }),
    [groups, hidden, picked],
  );
  const all = planCleanup(shown);

  const clean = (list: typeof shown) => {
    const plan = planCleanup(list);
    if (plan.items.length === 0) return;
    remove({
      keys: plan.items.map((it) => `lib:${it.id}`),
      title: `${plan.items.length} dosya Geri Dönüşüm Kutusu’na taşınıyor`,
      body: `${formatBytes(plan.bytes)} yer açılacak.`,
      commit: async (init) => {
        const res = await apiRequest<{ errors: Array<{ error: string }> }>('/api/library/duplicates/resolve', {
          ...init,
          method: 'POST',
          body: JSON.stringify({ keep: list[0].keep, remove: plan.items.map((it) => it.id) }),
        });
        onDone(); // also when only some of them could be moved
        if (res.errors.length > 0) throw new Error(res.errors[0].error);
      },
    });
  };

  if (groups === null) return <p className="lib-note" role="status">Dosyalar karşılaştırılıyor…</p>;
  if (shown.length === 0) {
    return (
      <div className="lib-none">
        <Check size={22} strokeWidth={1.7} aria-hidden="true" />
        <p>Yinelenen dosya yok.</p>
      </div>
    );
  }
  return (
    <div className="dups">
      <div className="dups-head">
        <p>
          <strong>{shown.length} grupta</strong> aynı içerik birden çok kez duruyor. Fazlaları silersen <strong>{formatBytes(all.bytes)}</strong> açılır.
        </p>
        {shown.length > 1 ? (
          <button type="button" className="btn btn-primary" onClick={() => clean(shown)}>
            <Trash2 size={15} /> Tüm fazlaları sil
          </button>
        ) : null}
      </div>
      {shown.map((g) => (
        <section key={g.key} className="dup" aria-label={nameOf(g.items[0])}>
          <header className="dup-head">
            <h3>{nameOf(g.items.find((it) => it.id === g.keep) ?? g.items[0])}</h3>
            <span>{g.reason === 'same_content_hash' ? 'Birebir aynı dosya' : 'Aynı içerik, ayrı indirilmiş'}</span>
          </header>
          <ul className="dup-files">
            {g.items.map((it) => (
              <li key={it.id} className="dup-file" data-keep={it.id === g.keep || undefined}>
                <label>
                  <input type="radio" name={`keep-${g.key}`} checked={it.id === g.keep} onChange={() => setPicked((p) => ({ ...p, [g.key]: it.id }))} />
                  <span className="dup-cover">
                    <LibraryCover key={it.id} item={it} iconSize={18} />
                  </span>
                  <span className="dup-text">
                    <span className="dup-facts">
                      {[resolutionOf(it), it.ext?.toUpperCase(), formatBytes(it.size), lengthOf(it)].filter(Boolean).join(' · ')}
                    </span>
                    <span className="dup-path" title={it.path}>
                      {it.path}
                    </span>
                  </span>
                  <span className="dup-fate">{it.id === g.keep ? 'Kalacak' : 'Silinecek'}</span>
                </label>
                <button type="button" className="icon-btn" aria-label={`Klasörde göster: ${it.path}`} title="Klasörde göster" onClick={() => onReveal(it)}>
                  <FolderOpen size={15} strokeWidth={1.8} />
                </button>
              </li>
            ))}
          </ul>
          <footer className="dup-foot">
            <button type="button" className="btn btn-sm" onClick={() => clean([g])}>
              <Trash2 size={13} /> {g.items.length === 2 ? 'Fazlasını sil' : `${g.items.length - 1} fazlayı sil`} · {formatBytes(planCleanup([g]).bytes)}
            </button>
          </footer>
        </section>
      ))}
    </div>
  );
}
