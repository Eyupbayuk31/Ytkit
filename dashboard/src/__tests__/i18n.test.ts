import { describe, expect, it } from 'vitest';
import tr from '../i18n/tr.json';
import en from '../i18n/en.json';
import { formatLocaleDate, formatLocaleNumber, resolveLocale, t } from '../i18n';

describe('dashboard i18n (tr/en)', () => {
  it('keeps tr.json and en.json translation keys 100% aligned', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(tr).sort());
  });

  it('resolves locales and interpolates parameters', () => {
    expect(resolveLocale('tr')).toBe('tr');
    expect(resolveLocale('en')).toBe('en');
    expect(t('nav.library', 'tr')).toBe('Kütüphane');
    expect(t('nav.library', 'en')).toBe('Library');
    expect(t('summary.itemsCount', 'tr', { count: 5 })).toBe('5 öğe');
    expect(t('summary.itemsCount', 'en', { count: 5 })).toBe('5 items');
  });

  it('formats dates and numbers via Intl', () => {
    expect(formatLocaleDate('2026-12-18T12:00:00Z', 'en')).toContain('2026');
    expect(formatLocaleDate(null, 'tr')).toBe('—');
    expect(formatLocaleNumber(12345, 'en')).toBe('12,345');
  });
});
