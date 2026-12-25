import { X } from 'lucide-react';
import { useMode } from '../design/mode';
import { Overlay } from './Overlay';

type Row = [keys: string[], text: string, developer?: boolean];

const GROUPS: Array<{ title: string; rows: Row[] }> = [
  {
    title: 'Her yerde',
    rows: [
      [['Ctrl', 'K'], 'Komut paleti'],
      [['/'], 'Bağlantı kutusuna git'],
      [['Ctrl', 'V'], 'Bağlantıyı yapıştır ve incele'],
      [['?'], 'Bu sayfa'],
    ],
  },
  {
    title: 'Sayfalar',
    rows: [
      [['G', 'Q'], 'Kuyruk'],
      [['G', 'L'], 'Kütüphane'],
      [['G', 'A'], 'Abonelikler'],
      [['G', 'S'], 'Ayarlar'],
    ],
  },
  {
    title: 'Seçili iş kartı',
    rows: [
      [['↑', '↓'], 'Kartlar arasında gez'],
      [['Boşluk'], 'Duraklat ya da devam et'],
      [['Alt', '↑ ↓'], 'Sırada yukarı ya da aşağı taşı'],
      [['Del'], 'İptal et'],
      [['Ctrl', 'A'], 'Tüm işleri seç', true],
    ],
  },
  {
    title: 'Kütüphane',
    rows: [
      [['← ↑ ↓ →'], 'Dosyalar arasında gez'],
      [['Enter'], 'Ayrıntıları aç'],
      [['←', '→'], 'Ayrıntıda önceki ya da sonraki'],
      [['Del'], 'Geri Dönüşüm Kutusu’na taşı'],
    ],
  },
];

/** "?" opens it. Lists only what works in the current mode. */
export function ShortcutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { developer } = useMode();
  return (
    <Overlay open={open} onClose={onClose} label="Klavye kısayolları" className="shortcuts">
      <header className="shortcuts-head">
        <h2>Klavye kısayolları</h2>
        <button type="button" className="icon-btn" data-autofocus aria-label="Kapat" onClick={onClose}>
          <X size={16} strokeWidth={1.8} />
        </button>
      </header>
      <div className="shortcuts-body">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3>{g.title}</h3>
            <dl>
              {g.rows
                .filter(([, , dev]) => developer || !dev)
                .map(([keys, text]) => (
                  <div key={text} className="shortcuts-row">
                    <dt>{text}</dt>
                    <dd>
                      {keys.map((k) => (
                        <kbd key={k}>{k}</kbd>
                      ))}
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        ))}
      </div>
    </Overlay>
  );
}
