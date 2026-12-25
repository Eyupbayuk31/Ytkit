import tr from './tr.json';
import en from './en.json';

export type SupportedLocale = 'tr' | 'en';
export type LanguagePreference = 'auto' | SupportedLocale;
export type TranslationKey = keyof typeof tr;

const DICTIONARIES: Record<SupportedLocale, Record<string, string>> = { tr, en };

export function resolveLocale(pref: LanguagePreference = 'auto'): SupportedLocale {
  if (pref === 'tr' || pref === 'en') return pref;
  const nav = typeof navigator !== 'undefined' ? (navigator.language || '').toLowerCase() : 'tr';
  return nav.startsWith('en') ? 'en' : 'tr';
}

export function t(
  key: TranslationKey,
  locale: SupportedLocale = 'tr',
  params?: Record<string, string | number>,
): string {
  const dict = DICTIONARIES[locale] ?? DICTIONARIES.tr;
  let template = dict[key] ?? DICTIONARIES.tr[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}

export function formatLocaleDate(iso: string | null | undefined, locale: SupportedLocale = 'tr'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const bcp47 = locale === 'en' ? 'en-US' : 'tr-TR';
  return new Intl.DateTimeFormat(bcp47, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

/** The language the page is shown in, for number helpers that have no settings at hand. */
const pageTag = () => (typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en-US' : 'tr-TR');

/** 3.32 → "3,3" in Turkish, "3.3" in English. */
export function formatDecimal(n: number, digits: number): string {
  return n.toLocaleString(pageTag(), { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
}

/** 90 → "%90" in Turkish, "90%" in English. */
export function formatPercent(n: number): string {
  return (Math.round(n) / 100).toLocaleString(pageTag(), { style: 'percent' });
}

export function formatLocaleNumber(n: number, locale: SupportedLocale = 'tr'): string {
  const bcp47 = locale === 'en' ? 'en-US' : 'tr-TR';
  return new Intl.NumberFormat(bcp47).format(n);
}
