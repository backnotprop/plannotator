/**
 * Dates and times a person reads follow their locale (inbox-format.ts). What regresses:
 *  - a hardcoded locale coming back, so a French or German window reads "2:20 PM" and "Oct 3";
 *  - en-US output changing (the window's tests and the person's eye rely on "2:20 PM", "Oct 10, 8:22 PM");
 *  - a formatter built on every call (lists format hundreds of times).
 * The locale is set per call through the helpers' `locale` parameter; no global is changed.
 */
import { describe, expect, test } from 'bun:test';
import { clockTime, dateFormat, dateTime, dayDate, formatDate, fullTime, shortTime, TIME_OPTIONS, whenTime } from './inbox-format';

const NOW = new Date(2026, 11, 3, 18, 0);
const TODAY = new Date(2026, 11, 3, 14, 20).toISOString();
const EARLIER = new Date(2026, 9, 10, 20, 22).toISOString();
const LAST_YEAR = new Date(2025, 8, 2, 20, 22).toISOString();
const plain = (s: string) => s.replace(/[  ]/g, ' ');

describe('dates and times follow the locale', () => {
  test('en-US reads as it always has', () => {
    expect(plain(shortTime(TODAY, NOW, 'en-US'))).toBe('2:20 PM');
    expect(shortTime(EARLIER, NOW, 'en-US')).toBe('Oct 10');
    expect(shortTime(LAST_YEAR, NOW, 'en-US')).toBe('Sep 2, 2025');
    expect(plain(whenTime(EARLIER, NOW, 'en-US'))).toBe('Oct 10, 8:22 PM');
    expect(plain(whenTime(LAST_YEAR, NOW, 'en-US'))).toBe('Sep 2, 2025, 8:22 PM');
    expect(plain(dateTime(TODAY, NOW, 'en-US'))).toBe('Dec 3, 2:20 PM');
    expect(plain(clockTime(EARLIER, 'en-US'))).toBe('8:22 PM');
    expect(plain(fullTime(EARLIER, 'en-US'))).toBe('Saturday, October 10, 2026 at 8:22 PM');
    expect(dayDate(LAST_YEAR, NOW, 'en-US')).toBe('Sep 2, 2025');
  });

  test('a 24-hour locale reads a 24-hour clock and its own month names and order', () => {
    expect(shortTime(TODAY, NOW, 'fr-FR')).toBe('14:20');
    expect(shortTime(EARLIER, NOW, 'fr-FR')).toBe('10 oct.');
    expect(plain(whenTime(EARLIER, NOW, 'fr-FR'))).toBe('10 oct., 20:22');
    expect(shortTime(TODAY, NOW, 'de-DE')).toBe('14:20');
    expect(shortTime(EARLIER, NOW, 'de-DE')).toBe('10. Okt.');
    expect(shortTime(TODAY, NOW, 'ja-JP')).toBe('14:20');
    expect(shortTime(EARLIER, NOW, 'ja-JP')).toBe('10月10日');
    for (const locale of ['fr-FR', 'de-DE', 'ja-JP']) expect(clockTime(TODAY, locale)).not.toMatch(/AM|PM/);
  });

  test('no locale given means the runtime default, the same as asking Intl for it', () => {
    expect(clockTime(TODAY)).toBe(new Intl.DateTimeFormat(undefined, TIME_OPTIONS).format(new Date(TODAY)));
    expect(formatDate('not a date', TIME_OPTIONS)).toBe('');
  });

  test('a formatter is built once per locale and options', () => {
    expect(dateFormat(TIME_OPTIONS, 'fr-FR')).toBe(dateFormat({ ...TIME_OPTIONS }, 'fr-FR'));
    expect(dateFormat(TIME_OPTIONS, 'fr-FR')).not.toBe(dateFormat(TIME_OPTIONS, 'de-DE'));
  });
});
