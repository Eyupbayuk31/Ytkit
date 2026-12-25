import { useEffect, useState } from 'react';
import { AlertTriangle, FolderOpen, Trash2 } from 'lucide-react';
import { apiRequest, formatBytes, type StorageStatus } from '../../api';
import { formatPercent } from '../../i18n';
import type { Remove } from '../../design/undo';
import { platformName } from '../QueueRail';
import { Segmented } from '../ui';
import { activityColumns, nameOf, quotaTone, shares, type Column, type LibraryItem, type Range } from './model';

const TYPES: Record<string, string> = { video: 'Video', audio: 'Ses', image: 'Görsel', other: 'Diğer dosyalar' };

type Large = Pick<LibraryItem, 'id' | 'title' | 'path' | 'size' | 'platform'>;

interface Totals {
  totalBytes: number;
  itemCount: number;
  byPlatform: Record<string, number>;
  byType: Record<string, number>;
  largestFiles: Large[];
  freeDiskBytes: number | null;
}

interface Activity {
  days: Array<{ day: string; count: number; bytes: number }>;
}

/** Where the space goes: totals, quota, shares by site and kind, activity, and the biggest files. */
export function Storage({
  revision,
  hidden,
  remove,
  onReveal,
  onError,
  onChanged,
}: {
  revision: string | number;
  hidden: ReadonlySet<string>;
  remove: Remove;
  onReveal: (item: Pick<LibraryItem, 'id'>) => void;
  onError: (prefix: string, err: unknown) => void;
  onChanged: () => void;
}) {
  const [totals, setTotals] = useState<Totals | null>(null);
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [range, setRange] = useState<Range>('30d');
  const [activity, setActivity] = useState<{ range: Range; data: Activity } | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([apiRequest<Totals>('/api/stats/storage'), apiRequest<StorageStatus>('/api/storage/status')]).then(
      ([t, s]) => {
        if (!live) return;
        setTotals(t);
        setStatus(s);
      },
      (err) => live && onError('Depolama bilgisi alınamadı', err),
    );
    return () => {
      live = false;
    };
  }, [revision, onError]);

  useEffect(() => {
    let live = true;
    apiRequest<Activity>(`/api/stats/activity?range=${range}`).then(
      (data) => live && setActivity({ range, data }),
      (err) => live && onError('Etkinlik alınamadı', err),
    );
    return () => {
      live = false;
    };
  }, [range, revision, onError]);

  if (!totals || !status) return <p className="lib-note" role="status">Hesaplanıyor…</p>;
  const large = totals.largestFiles.filter((f) => !hidden.has(`lib:${f.id}`)).slice(0, 10);

  return (
    <div className="storage">
      <section className="storage-top" aria-label="Özet">
        <Figure name="SaveKit dosyaları" value={formatBytes(totals.totalBytes)} note={`${totals.itemCount} dosya`} />
        <Figure name="Diskte boş" value={formatBytes(status.freeDiskBytes)} note={status.downloadDir} />
        {status.quotaBytes && status.percentUsed != null ? <Quota percent={status.percentUsed} used={status.usedBytes} quota={status.quotaBytes} /> : null}
      </section>

      <div className="storage-pair">
        <Bars title="Siteye göre" rows={shares(totals.byPlatform, (p) => platformName(p === 'local' ? 'Bilgisayar' : p))} total={totals.totalBytes} />
        <Bars title="Türe göre" rows={shares(totals.byType, (t) => TYPES[t] ?? t)} total={totals.totalBytes} />
      </div>

      <section className="storage-card">
        <header className="storage-head">
          <h3>İndirme etkinliği</h3>
          <Segmented
            name="activity-range"
            size="sm"
            value={range}
            onChange={setRange}
            options={[
              { value: '7d', label: '7 gün' },
              { value: '30d', label: '30 gün' },
              { value: '1y', label: '1 yıl' },
            ]}
          />
        </header>
        {activity ? <Columns columns={activityColumns(activity.data.days, activity.range)} unit={activity.range === '1y' ? 'ay' : 'gün'} /> : null}
      </section>

      <section className="storage-card">
        <header className="storage-head">
          <h3>En büyük dosyalar</h3>
        </header>
        <ul className="large">
          {large.map((f) => (
            <li key={f.id}>
              <span className="large-name" title={f.path}>
                {nameOf(f)}
              </span>
              <span className="large-site">{platformName(f.platform === 'local' ? 'Bilgisayar' : f.platform)}</span>
              <span className="large-size">{formatBytes(f.size)}</span>
              <button type="button" className="icon-btn" aria-label={`Klasörde göster: ${nameOf(f)}`} title="Klasörde göster" onClick={() => onReveal(f)}>
                <FolderOpen size={15} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className="icon-btn"
                data-danger
                aria-label={`Sil: ${nameOf(f)}`}
                title="Sil"
                onClick={() =>
                  remove({
                    keys: [`lib:${f.id}`],
                    title: 'Geri Dönüşüm Kutusu’na taşınıyor',
                    body: `${nameOf(f)} · ${formatBytes(f.size)}`,
                    commit: (init) => apiRequest(`/api/library/${f.id}?deleteFile=true`, { ...init, method: 'DELETE' }),
                    done: onChanged,
                  })
                }
              >
                <Trash2 size={15} strokeWidth={1.8} />
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Figure({ name, value, note }: { name: string; value: string; note: string }) {
  return (
    <div className="figure">
      <span className="figure-name">{name}</span>
      <span className="figure-value">{value}</span>
      <span className="figure-note" title={note}>
        {note}
      </span>
    </div>
  );
}

function Quota({ percent, used, quota }: { percent: number; used: number; quota: number }) {
  const tone = quotaTone(percent);
  return (
    <div className="figure figure--wide">
      <span className="figure-name">Ayırdığın alan</span>
      <span className="figure-value">{formatPercent(Math.round(percent))}</span>
      <span className="meter" data-tone={tone} role="meter" aria-label="Kota doluluğu" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
        <span style={{ width: `${Math.min(100, percent)}%` }} />
      </span>
      <span className="figure-note">
        {tone !== 'ok' ? <AlertTriangle size={13} aria-hidden="true" /> : null}
        {tone === 'err' ? 'Dolmak üzere: ' : tone === 'warn' ? 'Az kaldı: ' : ''}
        {formatBytes(used)} / {formatBytes(quota)}
      </span>
    </div>
  );
}

function Bars({ title, rows, total }: { title: string; rows: Array<{ key: string; name: string; bytes: number }>; total: number }) {
  const most = Math.max(1, ...rows.map((r) => r.bytes));
  return (
    <section className="storage-card">
      <header className="storage-head">
        <h3>{title}</h3>
      </header>
      {rows.length === 0 ? <p className="lib-note">Henüz dosya yok.</p> : null}
      <ul className="bars">
        {rows.map((r) => (
          <li key={r.key} title={`${r.name}: ${formatBytes(r.bytes)} (${formatPercent(Math.round((r.bytes / Math.max(1, total)) * 100))})`}>
            <span className="bar-name">{r.name}</span>
            <span className="bar-track">
              <span className="bar" style={{ width: `${Math.max(0.6, (r.bytes / most) * 100)}%` }} />
            </span>
            <span className="bar-value">{formatBytes(r.bytes)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Columns({ columns, unit }: { columns: Column[]; unit: string }) {
  const [at, setAt] = useState<number | null>(null);
  const top = Math.max(1, ...columns.map((c) => c.count));
  const sum = columns.reduce((n, c) => n + c.count, 0);
  const shown = at == null ? null : columns[at];
  // Every column named when there is room, else about six names.
  const every = columns.length <= 12 ? 1 : Math.ceil(columns.length / 6);
  return (
    <figure className="columns">
      <figcaption className="columns-now" aria-live="off">
        {shown ? (
          <>
            <strong>{shown.name}</strong> · {shown.count > 0 ? `${shown.count} indirme · ${formatBytes(shown.bytes)}` : 'indirme yok'}
          </>
        ) : (
          <>
            Toplam <strong>{sum}</strong> indirme
            {sum > 0 ? <> · en yoğun {unit} {top}</> : null}
          </>
        )}
      </figcaption>
      <div className="columns-plot" onPointerLeave={() => setAt(null)} aria-hidden="true">
        {columns.map((c, i) => (
          <span key={c.key} className="column" data-on={at === i || undefined} data-dim={(at != null && at !== i) || undefined} onPointerEnter={() => setAt(i)}>
            <span className="column-bar" data-empty={c.count === 0 || undefined} style={{ height: c.count === 0 ? 2 : `${Math.max(4, (c.count / top) * 100)}%` }} />
          </span>
        ))}
      </div>
      <div className="columns-ticks" aria-hidden="true">
        {columns.map((c, i) => (
          <span key={c.key}>{(columns.length - 1 - i) % every === 0 ? c.tick : ''}</span>
        ))}
      </div>
      <table className="visually-hidden">
        <caption>İndirme etkinliği</caption>
        <tbody>
          {columns
            .filter((c) => c.count > 0)
            .map((c) => (
              <tr key={c.key}>
                <th scope="row">{c.name}</th>
                <td>{c.count} indirme</td>
                <td>{formatBytes(c.bytes)}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </figure>
  );
}
