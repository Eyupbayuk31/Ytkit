import { useState, type KeyboardEvent } from 'react';
import { useReducedMotion } from 'motion/react';
import { ChevronLeft, ChevronRight, ExternalLink, FolderOpen, RotateCcw, Star, Trash2, X } from 'lucide-react';
import { formatBytes } from '../../api';
import { useMode } from '../../design/mode';
import { Fact } from '../Fact';
import { Overlay } from '../Overlay';
import { PlayIcon, playLabel } from '../playLabel';
import { platformName } from '../QueueRail';
import { LibraryCover } from './LibraryCover';
import { lengthOf, nameOf, resolutionOf, type LibraryItem } from './model';

export interface ItemSheetActions {
  play: (item: LibraryItem) => void;
  reveal: (item: LibraryItem) => void;
  star: (item: LibraryItem) => void;
  tags: (item: LibraryItem, tags: string[]) => void;
  again: (item: LibraryItem) => void;
  /** With `keepFile` only the library entry goes. */
  remove: (item: LibraryItem, keepFile: boolean) => void;
  filter: (tag: string) => void;
}

/** Everything about one file, from the right edge. Arrow keys walk through the list behind it. */
export function ItemSheet({
  item,
  onClose,
  onStep,
  actions,
}: {
  item: LibraryItem | null;
  onClose: () => void;
  /** Missing at the ends of the list. */
  onStep: { back?: () => void; next?: () => void };
  actions: ItemSheetActions;
}) {
  return (
    <Overlay side open={item !== null} onClose={onClose} label={item ? nameOf(item) : ''}>
      {item ? <SheetBody item={item} onClose={onClose} onStep={onStep} actions={actions} /> : null}
    </Overlay>
  );
}

function SheetBody({ item, onClose, onStep, actions }: { item: LibraryItem; onClose: () => void; onStep: { back?: () => void; next?: () => void }; actions: ItemSheetActions }) {
  const { developer } = useMode();
  const reduce = useReducedMotion();
  const gone = item.fileExists === false;

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const step = e.key === 'ArrowLeft' ? onStep.back : e.key === 'ArrowRight' ? onStep.next : undefined;
    if (!step) return;
    e.preventDefault();
    step();
  };

  return (
    <div className="sheet-layout" onKeyDown={onKeyDown}>
      <header className="sheet-head">
        <button type="button" className="icon-btn" aria-label="Önceki" title="Önceki (←)" disabled={!onStep.back} onClick={onStep.back}>
          <ChevronLeft size={17} />
        </button>
        <button type="button" className="icon-btn" aria-label="Sonraki" title="Sonraki (→)" disabled={!onStep.next} onClick={onStep.next}>
          <ChevronRight size={17} />
        </button>
        <span className="sheet-gap" />
        <button
          type="button"
          className="icon-btn sheet-star"
          aria-pressed={item.favorite}
          aria-label={item.favorite ? 'Favorilerden çıkar' : 'Favorilere ekle'}
          title={item.favorite ? 'Favorilerden çıkar' : 'Favorilere ekle'}
          onClick={() => actions.star(item)}
        >
          <Star size={17} strokeWidth={1.8} />
        </button>
        <button type="button" className="icon-btn" aria-label="Kapat" title="Kapat (Esc)" onClick={onClose}>
          <X size={17} />
        </button>
      </header>

      <div className="sheet-body" key={item.id}>
        <div className="item-stage" data-kind={item.mediaType ?? undefined}>
          <LibraryCover item={item} clip={!reduce} iconSize={44} />
        </div>
        <h2 className="item-title">{nameOf(item)}</h2>
        <p className="item-by">{[item.uploader, platformName(item.platform === 'local' ? 'Bilgisayar' : item.platform)].filter(Boolean).join(' · ')}</p>

        {gone ? <p className="item-gone">Dosya yerinde değil: taşınmış ya da silinmiş olabilir.</p> : null}
        <div className="item-actions">
          {gone ? (
            item.url ? (
              <button type="button" className="btn btn-primary" data-autofocus onClick={() => actions.again(item)}>
                <RotateCcw size={15} /> Yeniden indir
              </button>
            ) : null
          ) : (
            <>
              <button type="button" className="btn btn-primary" data-autofocus onClick={() => actions.play(item)}>
                <PlayIcon mediaType={item.mediaType} size={15} /> {playLabel(item.mediaType)}
              </button>
              <button type="button" className="btn" onClick={() => actions.reveal(item)}>
                <FolderOpen size={15} /> Klasörde göster
              </button>
            </>
          )}
        </div>

        <dl className="facts">
          <Fact name="Süre">{lengthOf(item)}</Fact>
          <Fact name="Görüntü">{resolutionOf(item)}</Fact>
          <Fact name="Boyut">{formatBytes(item.size)}</Fact>
          <Fact name="Biçim">{item.ext?.toUpperCase()}</Fact>
          <Fact name="Eklendi">
            {new Date(item.addedAt).toLocaleString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </Fact>
          {developer ? (
            <>
              <Fact name="Kodek">{[item.vcodec, item.acodec].filter(Boolean).join(' + ')}</Fact>
              <Fact name="Dosya" long>
                {item.path}
              </Fact>
              <Fact name="İş" long>
                {item.jobId}
              </Fact>
            </>
          ) : null}
        </dl>

        {developer || item.tags.length > 0 ? <Tags item={item} editable={developer} actions={actions} /> : null}

        <footer className="item-foot">
          {item.url && /^https?:/i.test(item.url) ? (
            <a className="btn btn-sm btn-ghost" href={item.url} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={14} /> Kaynağı aç
            </a>
          ) : null}
          {item.url && !gone ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => actions.again(item)}>
              <RotateCcw size={14} /> Yeniden indir
            </button>
          ) : null}
          <span className="sheet-gap" />
          {developer && !gone ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => actions.remove(item, true)}>
              Yalnız kaydı kaldır
            </button>
          ) : null}
          <button type="button" className="btn btn-sm btn-ghost item-delete" onClick={() => actions.remove(item, false)}>
            <Trash2 size={14} /> {gone ? 'Listeden kaldır' : 'Sil'}
          </button>
        </footer>
      </div>
    </div>
  );
}

function Tags({ item, editable, actions }: { item: LibraryItem; editable: boolean; actions: ItemSheetActions }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const fresh = draft.split(',').map((t) => t.trim()).filter((t) => t && !item.tags.includes(t));
    setDraft('');
    if (fresh.length > 0) actions.tags(item, [...item.tags, ...new Set(fresh)]);
  };
  return (
    <section className="item-tags" aria-label="Etiketler">
      {item.tags.map((tag) => (
        <span key={tag} className="tag">
          <button type="button" className="tag-name" title="Bu etiketli dosyaları göster" onClick={() => actions.filter(tag)}>
            {tag}
          </button>
          {editable ? (
            <button type="button" className="tag-x" aria-label={`Etiketi kaldır: ${tag}`} onClick={() => actions.tags(item, item.tags.filter((t) => t !== tag))}>
              <X size={12} />
            </button>
          ) : null}
        </span>
      ))}
      {editable ? (
        <input
          className="tag-input"
          value={draft}
          placeholder="Etiket ekle"
          aria-label="Etiket ekle"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add();
            }
          }}
        />
      ) : null}
    </section>
  );
}
