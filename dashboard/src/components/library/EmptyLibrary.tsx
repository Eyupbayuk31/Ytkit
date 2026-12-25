import { ArrowRight, FolderSearch } from 'lucide-react';

/** First visit: three empty frames waiting for a picture, and the two ways to fill them. */
export function EmptyLibrary({ onScan, onGoQueue }: { onScan: () => void; onGoQueue: () => void }) {
  return (
    <div className="lib-empty">
      <svg className="lib-empty-art" viewBox="0 0 260 120" fill="none" aria-hidden="true">
        <g stroke="currentColor" strokeWidth="1.5">
          <rect x="14" y="34" width="84" height="54" rx="7" transform="rotate(-6 56 61)" opacity=".45" />
          <rect x="162" y="34" width="84" height="54" rx="7" transform="rotate(6 204 61)" opacity=".45" />
          <rect x="78" y="22" width="104" height="66" rx="8" className="lib-empty-front" />
          <path d="M122 45.5v19l16-9.5-16-9.5Z" strokeLinejoin="round" className="lib-empty-play" />
          <path d="M92 101h76M108 110h44" strokeLinecap="round" opacity=".45" />
        </g>
      </svg>
      <h3>Kütüphanen burada oluşacak</h3>
      <p>İndirdiğin her şey kapağıyla buraya dizilir. İndirme klasöründeki eski dosyaların da görünür.</p>
      <div className="lib-empty-actions">
        <button type="button" className="btn btn-primary" onClick={onGoQueue}>
          Bir şey indir <ArrowRight size={15} />
        </button>
        <button type="button" className="btn" onClick={onScan}>
          <FolderSearch size={15} /> Klasörü tara
        </button>
      </div>
    </div>
  );
}
