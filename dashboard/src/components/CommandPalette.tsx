import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CornerDownLeft, Download, Search, type LucideIcon } from 'lucide-react';
import { extractLinks, hostOf } from '../design/links';
import { score } from '../design/search';
import { Overlay } from './Overlay';

export interface Command {
  id: string;
  label: string;
  group: string;
  icon: LucideIcon;
  /** Shown on the right: a shortcut or a short detail. */
  hint?: string;
  /** Extra words that should find it. */
  keywords?: string;
  /** Only listed once something is typed (long lists such as recent downloads). */
  searchOnly?: boolean;
  run: () => void;
}

const MAX_SHOWN = 12;

/** Commands that fit, best first inside each group; groups keep the order they were given in. */
export function matchCommands(commands: Command[], query: string): Command[] {
  const q = query.trim();
  if (!q) return commands.filter((c) => !c.searchOnly);
  const ranked = commands
    .map((c) => ({ c, s: Math.max(score(q, c.label), score(q, `${c.label} ${c.keywords ?? ''}`) * 0.8) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, MAX_SHOWN);
  const groups = [...new Set(ranked.map((r) => r.c.group))];
  return groups.flatMap((g) => ranked.filter((r) => r.c.group === g).map((r) => r.c));
}

/** Ctrl K: type to find a page, an action, a setting or a download; paste a link to inspect it. */
export function CommandPalette({
  open,
  onClose,
  commands,
  onLinks,
}: {
  open: boolean;
  onClose: () => void;
  commands: Command[];
  onLinks: (text: string) => void;
}) {
  return (
    <Overlay open={open} onClose={onClose} label="Komut paleti" className="palette">
      <PaletteBody commands={commands} onClose={onClose} onLinks={onLinks} />
    </Overlay>
  );
}

function PaletteBody({ commands, onClose, onLinks }: { commands: Command[]; onClose: () => void; onLinks: (text: string) => void }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const links = extractLinks(query);
    if (links.length > 0) {
      const label = links.length === 1 ? `Bağlantıyı incele: ${hostOf(links[0])}` : `${links.length} bağlantıyı ekle`;
      return [{ id: 'links', label, group: 'Bağlantı', icon: Download, run: () => onLinks(query) } satisfies Command];
    }
    return matchCommands(commands, query);
  }, [commands, query, onLinks]);

  const current = Math.min(index, Math.max(0, shown.length - 1));
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [current, shown]);

  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step && shown.length > 0) {
      e.preventDefault();
      setIndex((current + step + shown.length) % shown.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(shown[current]);
    }
  };

  return (
    <>
      <div className="palette-search">
        <Search size={17} strokeWidth={1.75} aria-hidden="true" />
        <input
          data-autofocus
          className="palette-input"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={shown[current] ? `cmd-${shown[current].id}` : undefined}
          aria-label="Komut ara"
          placeholder="Ara ya da bağlantı yapıştır"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
        <kbd>Esc</kbd>
      </div>
      <div ref={list} className="palette-list" id="palette-list" role="listbox" aria-label="Sonuçlar">
        {shown.length === 0 ? <p className="palette-empty">Eşleşen bir şey yok.</p> : null}
        {shown.map((c, i) => {
          const Icon = c.icon;
          return (
            <div key={c.id} role="presentation">
              {i === 0 || shown[i - 1].group !== c.group ? <div className="palette-group">{c.group}</div> : null}
              <div
                id={`cmd-${c.id}`}
                role="option"
                aria-selected={i === current}
                className="palette-item"
                onPointerMove={() => i !== current && setIndex(i)}
                onClick={() => run(c)}
              >
                <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                <span className="palette-label">{c.label}</span>
                {c.hint ? <span className="palette-hint">{c.hint}</span> : null}
                {i === current ? <CornerDownLeft className="palette-enter" size={13} strokeWidth={2} aria-hidden="true" /> : null}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
