import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobRecord } from '../api';
import { formatBytes, formatSpeed } from '../api';
import { AnimatedNumber } from './motionKit';

const SAMPLES = 60; // one per second → last minute

function isToday(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

/** Four stat tiles; the speed tile carries a live one-minute sparkline with a hover crosshair. */
export function StatsStrip({ jobs }: { jobs: JobRecord[] }) {
  const downloading = jobs.filter((j) => j.status === 'downloading' || j.status === 'processing');
  const waiting = jobs.filter((j) => j.status === 'queued' || j.status === 'paused').length;
  const totalSpeed = downloading.reduce((sum, j) => sum + (j.speedBps || 0), 0);
  const doneToday = jobs.filter((j) => j.status === 'completed' && isToday(j.completedAt || j.updatedAt));
  const bytesToday = doneToday.reduce((sum, j) => sum + (j.totalBytes || j.downloadedBytes || 0), 0);

  const speedRef = useRef(totalSpeed);
  speedRef.current = totalSpeed;
  // Only real observations: the series starts empty and grows from the right edge (no invented zeros).
  const [samples, setSamples] = useState<number[]>([]);
  useEffect(() => {
    const t = window.setInterval(() => {
      setSamples((s) => [...s, speedRef.current].slice(-SAMPLES));
    }, 1000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <div className="stats-strip">
      <div className="stat-tile">
        <div className="stat-label">Aktif indirme</div>
        <div className="stat-value">
          <AnimatedNumber value={downloading.length} />
        </div>
        <div className="stat-sub">{waiting > 0 ? `${waiting} sırada bekliyor` : 'Sırada bekleyen yok'}</div>
      </div>
      <div className="stat-tile stat-tile-wide">
        <div className="stat-label">Toplam hız</div>
        <div className="stat-value">{totalSpeed > 0 ? formatSpeed(totalSpeed) : '—'}</div>
        <Sparkline samples={samples} />
      </div>
      <div className="stat-tile">
        <div className="stat-label">Bugün tamamlanan</div>
        <div className="stat-value">
          <AnimatedNumber value={doneToday.length} />
        </div>
        <div className="stat-sub">Geçmişte {jobs.filter((j) => j.status === 'completed').length} kayıt</div>
      </div>
      <div className="stat-tile">
        <div className="stat-label">Bugün indirilen</div>
        <div className="stat-value">{bytesToday > 0 ? formatBytes(bytesToday) : '—'}</div>
        <div className="stat-sub">Tamamlanan dosyaların toplamı</div>
      </div>
    </div>
  );
}

function Sparkline({ samples }: { samples: number[] }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const height = 38;

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const max = Math.max(...samples, 1) * 1.15;
  const step = width / (SAMPLES - 1);
  const offset = SAMPLES - samples.length; // newest sample sits on the right edge
  const points = useMemo(() => {
    if (width <= 0) return [] as Array<[number, number]>;
    // 1px inset top/bottom so the 2px stroke never clips.
    return samples.map((v, i) => [(offset + i) * step, 1 + (height - 2) * (1 - v / max)] as [number, number]);
  }, [samples, width, max, offset, step]);

  const line = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = points.length > 1 ? `${line} L${width.toFixed(1)},${height} L${points[0][0].toFixed(1)},${height} Z` : '';
  const hasData = samples.length > 1 && samples.some((v) => v > 0);
  const hp = hover != null ? points[hover] : null;

  return (
    <div
      ref={boxRef}
      className="sparkline"
      role="img"
      aria-label={`Son bir dakikadaki toplam indirme hızı, şu an ${formatSpeed(samples[samples.length - 1] ?? 0)}`}
      onPointerMove={(e) => {
        if (!points.length) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const slot = Math.round(((e.clientX - rect.left) / rect.width) * (SAMPLES - 1));
        const i = slot - offset;
        setHover(i >= 0 ? Math.min(samples.length - 1, i) : null);
      }}
      onPointerLeave={() => setHover(null)}
    >
      {width > 0 ? (
        <svg width={width} height={height} aria-hidden="true">
          <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} className="sparkline-base" />
          {hasData ? (
            <>
              <path d={area} className="sparkline-area" />
              <path d={line} className="sparkline-line" />
            </>
          ) : null}
          {hp ? (
            <>
              <line x1={hp[0]} x2={hp[0]} y1={0} y2={height} className="sparkline-cross" />
              <circle cx={hp[0]} cy={hp[1]} r={4} className="sparkline-dot" />
            </>
          ) : null}
        </svg>
      ) : null}
      {hp && hover != null ? (
        <div className="sparkline-tip" style={{ left: Math.min(Math.max(hp[0], 48), width - 48) }}>
          <strong>{samples[hover] > 0 ? formatSpeed(samples[hover]) : 'Boşta'}</strong>
          <span>{hover === samples.length - 1 ? 'şimdi' : `${samples.length - 1 - hover} sn önce`}</span>
        </div>
      ) : null}
    </div>
  );
}
