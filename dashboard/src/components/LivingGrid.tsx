import { useEffect, useRef } from 'react';
import { PULSE_EVENT, type PulseDetail, type PulseKind } from './backdropBus';

/*
 * Living dot field drawn on one canvas (no DOM/CSS animation, no layout work):
 * - a slow swell drifts across the grid all the time,
 * - dots near the cursor grow and pick up the accent colour,
 * - ripples run outward on clicks and on app events (download started / done / failed, page change),
 * - while downloads are active a soft current flows diagonally, faster with more downloads.
 * Paused while the tab is hidden; idle frames are throttled. Reduced motion: one static frame.
 */

const SPACING = 24;
const CURSOR_R = 180;

type Ripple = { x: number; y: number; t0: number; speed: number; width: number; life: number; strength: number; err: boolean };

const RIPPLES: Record<PulseKind, Omit<Ripple, 'x' | 'y' | 't0'>> = {
  tap: { speed: 520, width: 26, life: 1.3, strength: 0.55, err: false },
  start: { speed: 640, width: 40, life: 2.0, strength: 0.85, err: false },
  done: { speed: 720, width: 60, life: 2.8, strength: 1, err: false },
  fail: { speed: 600, width: 44, life: 2.2, strength: 0.8, err: true },
  page: { speed: 900, width: 70, life: 1.6, strength: 0.45, err: false },
};

function cssColor(name: string): [number, number, number] {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const m = raw.match(/^#([0-9a-f]{6})$/i);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const r = raw.match(/rgba?\(([^)]+)\)/);
  if (r) {
    const [a, b, c] = r[1].split(',').map((v) => parseFloat(v));
    return [a, b, c];
  }
  return [20, 25, 23];
}

export function LivingGrid({ activity, still }: { activity: number; still: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activityRef = useRef(activity);
  activityRef.current = activity;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let w = 0;
    let h = 0;
    let xs = new Float32Array(0);
    let ys = new Float32Array(0);
    let mask = new Float32Array(0);
    let fg: [number, number, number] = [20, 25, 23];
    let accent: [number, number, number] = [14, 98, 81];
    let errC: [number, number, number] = [180, 35, 24];
    let dark = false;

    const readTheme = () => {
      fg = cssColor('--fg');
      accent = cssColor('--accent');
      errC = cssColor('--err');
      dark = document.documentElement.dataset.theme === 'dark';
    };

    const layout = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cols = Math.ceil(w / SPACING) + 1;
      const rows = Math.ceil(h / SPACING) + 1;
      const n = cols * rows;
      xs = new Float32Array(n);
      ys = new Float32Array(n);
      mask = new Float32Array(n);
      let k = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = c * SPACING + 6;
          const y = r * SPACING + 6;
          xs[k] = x;
          ys[k] = y;
          // Soft elliptical vignette centred upper-right of the content, like the old CSS mask.
          const dx = (x / w - 0.6) / 0.85;
          const dy = (y / h - 0.38) / 0.8;
          mask[k] = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy)) ** 0.8;
          k++;
        }
      }
    };

    readTheme();
    layout();

    const ripples: Ripple[] = [];
    const cursor = { x: -9999, y: -9999, tx: -9999, ty: -9999, s: 0, ts: 0 };
    const start = performance.now();
    const now = () => (performance.now() - start) / 1000;

    const addRipple = (kind: PulseKind, x?: number, y?: number) => {
      ripples.push({ ...RIPPLES[kind], x: x ?? w * 0.62, y: y ?? h * 0.4, t0: now() });
      if (kind === 'done') ripples.push({ ...RIPPLES.done, strength: 0.55, x: x ?? w * 0.62, y: y ?? h * 0.4, t0: now() + 0.28 });
      if (ripples.length > 12) ripples.splice(0, ripples.length - 12);
    };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      const act = Math.min(activityRef.current, 4);
      const speed = 1 + act * 0.55;
      const baseA = dark ? 0.075 : 0.07;
      const flowL = w + h;
      const flowPos = act > 0 ? ((t * (180 + act * 70)) % (flowL + 600)) - 300 : -1e9;
      const n = xs.length;

      // Ripples alive this frame
      const live = ripples.filter((r) => t >= r.t0 && t - r.t0 < r.life);

      // Pass 1: base field in the foreground ink.
      ctx.fillStyle = `rgb(${fg[0]},${fg[1]},${fg[2]})`;
      const hi = new Float32Array(n);
      const hiErr = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const m = mask[i];
        if (m <= 0.01) continue;
        const x = xs[i];
        const y = ys[i];
        const swell = 0.5 + 0.5 * Math.sin(x * 0.011 + t * 0.32 * speed) * Math.cos(y * 0.014 - t * 0.26 * speed);
        let hl = 0;
        if (cursor.s > 0.01) {
          const dx = x - cursor.x;
          const dy = y - cursor.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < CURSOR_R * CURSOR_R) {
            const c = 1 - Math.sqrt(d2) / CURSOR_R;
            hl += c * c * cursor.s;
          }
        }
        for (let j = 0; j < live.length; j++) {
          const r = live[j];
          const age = t - r.t0;
          const rad = age * r.speed;
          const dx = x - r.x;
          const dy = y - r.y;
          const off = Math.sqrt(dx * dx + dy * dy) - rad;
          if (off > -r.width * 2.5 && off < r.width * 2.5) {
            const ring = Math.exp(-(off * off) / (2 * r.width * r.width)) * r.strength * (1 - age / r.life);
            hl += ring;
            if (r.err && ring > 0.05) hiErr[i] = 1;
          }
        }
        if (act > 0) {
          const off = x + y - flowPos;
          if (off > -260 && off < 260) hl += Math.exp(-(off * off) / (2 * 110 * 110)) * 0.32;
        }
        hi[i] = Math.min(1, hl);
        const a = (baseA * (0.45 + 1.1 * swell) + 0.04 * hl) * (0.35 + 0.65 * m);
        if (a < 0.008) continue;
        ctx.globalAlpha = Math.min(1, a);
        const s = 1.3 + swell * 0.5;
        ctx.fillRect(x - s / 2, y - s / 2, s, s);
      }

      // Pass 2: accent highlights (cursor halo, ripples, flow), larger dots.
      for (let pass = 0; pass < 2; pass++) {
        const col = pass === 0 ? accent : errC;
        ctx.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
        for (let i = 0; i < n; i++) {
          const v = hi[i];
          if (v < 0.03 || (pass === 1) !== (hiErr[i] === 1)) continue;
          ctx.globalAlpha = Math.min(0.85, v * (dark ? 0.95 : 0.8)) * (0.45 + 0.55 * mask[i]);
          const s = 1.8 + v * 2.6;
          ctx.fillRect(xs[i] - s / 2, ys[i] - s / 2, s, s);
        }
      }
      ctx.globalAlpha = 1;

      for (let j = ripples.length - 1; j >= 0; j--) if (t - ripples[j].t0 >= ripples[j].life) ripples.splice(j, 1);
    };

    if (still) {
      draw(0);
      const onResize = () => {
        layout();
        draw(0);
      };
      const mo = new MutationObserver(() => {
        readTheme();
        draw(0);
      });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      window.addEventListener('resize', onResize);
      return () => {
        mo.disconnect();
        window.removeEventListener('resize', onResize);
      };
    }

    let raf = 0;
    let frame = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      // Smooth cursor (no overshoot: plain exponential approach).
      cursor.x += (cursor.tx - cursor.x) * 0.16;
      cursor.y += (cursor.ty - cursor.y) * 0.16;
      cursor.s += (cursor.ts - cursor.s) * 0.08;
      const busy = cursor.s > 0.02 || ripples.length > 0 || activityRef.current > 0;
      frame++;
      if (!busy && frame % 2 === 1) return; // idle: ~30 fps is plenty for the swell
      draw(now());
    };
    raf = requestAnimationFrame(loop);

    const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
    const onMove = (e: PointerEvent) => {
      if (cursor.ts === 0) {
        cursor.x = e.clientX;
        cursor.y = e.clientY;
      }
      cursor.tx = e.clientX;
      cursor.ty = e.clientY;
      cursor.ts = 1;
    };
    const onLeave = () => {
      cursor.ts = 0;
    };
    const onDown = (e: PointerEvent) => addRipple('tap', e.clientX, e.clientY);
    const onPulse = (e: Event) => {
      const d = (e as CustomEvent<PulseDetail>).detail;
      addRipple(d.kind, d.x, d.y);
    };
    const onResize = () => layout();
    const mo = new MutationObserver(readTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    if (fine) {
      window.addEventListener('pointermove', onMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', onLeave);
    }
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener(PULSE_EVENT, onPulse);
    window.addEventListener('resize', onResize);
    // Opening ripple from the top of the content.
    window.setTimeout(() => addRipple('page', w * 0.35, 60), 250);

    return () => {
      cancelAnimationFrame(raf);
      mo.disconnect();
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener(PULSE_EVENT, onPulse);
      window.removeEventListener('resize', onResize);
    };
  }, [still]);

  return <canvas ref={canvasRef} className="ambient-canvas" />;
}
