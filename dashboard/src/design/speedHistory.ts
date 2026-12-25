/**
 * Recent speed of each running job, for the small line on its card. Fed by the socket, one sample
 * per second at most; only real observations are kept and a finished job is forgotten.
 */
const KEEP = 40;
const GAP_MS = 1000;
const history = new Map<string, { at: number; samples: number[] }>();

export function recordSpeed(jobId: string, bps: number | null | undefined, now = Date.now()): void {
  if (!bps || !Number.isFinite(bps) || bps < 0) return;
  const entry = history.get(jobId);
  if (!entry) history.set(jobId, { at: now, samples: [bps] });
  else if (now - entry.at >= GAP_MS) {
    entry.at = now;
    entry.samples = [...entry.samples, bps].slice(-KEEP);
  }
}

export function speedsOf(jobId: string): number[] {
  return history.get(jobId)?.samples ?? [];
}

export function forgetSpeed(jobId: string): void {
  history.delete(jobId);
}
