/** Lets the app make the background react: a ripple runs through the dot field. */
export type PulseKind = 'done' | 'fail' | 'start' | 'page' | 'tap';

export interface PulseDetail {
  kind: PulseKind;
  x?: number;
  y?: number;
}

export const PULSE_EVENT = 'savekit:pulse';

export function pulseBackdrop(kind: PulseKind, x?: number, y?: number): void {
  window.dispatchEvent(new CustomEvent<PulseDetail>(PULSE_EVENT, { detail: { kind, x, y } }));
}

/** Ripple origin at the centre of an element (falls back to the viewport centre). */
export function pulseFrom(kind: PulseKind, selector: string): void {
  const el = document.querySelector(selector);
  if (!el) return pulseBackdrop(kind);
  const r = el.getBoundingClientRect();
  pulseBackdrop(kind, r.left + r.width / 2, r.top + r.height / 2);
}
