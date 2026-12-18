import { useEffect, useState } from 'react';

/** Dark is the default (ADR, 2026-12-18); "system" follows Windows. */
export type ThemePref = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

// New key on purpose: the old 'savekit_theme' was written on every start from the OS theme, so it
// cannot tell a real choice from a default. Everyone starts on the new dark default once.
const KEY = 'savekit_theme_pref';

function readPref(): ThemePref {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
  return saved === 'light' || saved === 'system' || saved === 'dark' ? saved : 'dark';
}

function systemTheme(): ResolvedTheme {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** Theme preference persisted in localStorage and applied to <html data-theme>. */
export function useTheme(): { pref: ThemePref; resolved: ResolvedTheme; setPref: (p: ThemePref) => void } {
  const [pref, setPref] = useState<ThemePref>(readPref);
  const [sys, setSys] = useState<ResolvedTheme>(systemTheme);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: light)');
    if (!mq) return;
    const on = () => setSys(mq.matches ? 'light' : 'dark');
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);

  const resolved: ResolvedTheme = pref === 'system' ? sys : pref;

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#0f1413' : '#f3f5f4');
  }, [resolved]);

  useEffect(() => {
    localStorage.setItem(KEY, pref);
  }, [pref]);

  return { pref, resolved, setPref };
}
