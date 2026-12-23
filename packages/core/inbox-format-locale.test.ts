/**
 * Dates and times a person reads follow their locale (inbox-format.ts). What regresses:
 *  - en-US changing at all: every helper is checked against the exact expression the Inbox used before it followed
 *    the locale (fixed en-US Intl formats), so an English window reads byte for byte what it did;
 *  - a hardcoded locale coming back, so a French, German or Japanese window reads "8:22 PM" and "Oct";
 *  - a day and a time glued with ", " in a language that joins them otherwise ("10月10日, 20:22");
 *  - the agent-facing helpers following the locale;
 *  - one formatter shared across options that differ only in time zone.
 * The locale is passed per call; no global is changed. Assertions on other locales avoid ICU's exact punctuation.
 */
import { describe, expect, test } from 'bun:test';
import {
  agentClockTime,
  agentWhenTime,
  clockTime,
  dateFormat,
  dateTime,
  dayDate,
  dayOfMonth,
  dayWords,
  fullTime,
  hourOfDay,
  isEnglishDateLocale,
  mediumDateTime,
  monthDay,
  monthDayClock,
  monthDayTime,
  monthDayYear,
  shortTime,
  weekdayMonthDay,
  weekdayName,
  whenTime,
} from './inbox-format';

const NOW = new Date(2026, 11, 3, 18, 0);
const TODAY = new Date(2026, 11, 3, 14, 20);
const EARLIER = new Date(2026, 9, 10, 20, 22);
const LAST_YEAR = new Date(2025, 8, 2, 20, 22);
const iso = (d: Date) => d.toISOString();

// What the Inbox computed before (main): fixed en-US formatters.
const was = (d: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', options).format(d);
const WAS_TIME = (d: Date) => was(d, { hour: 'numeric', minute: '2-digit' });
const WAS_DAY = (d: Date) => was(d, { month: 'short', day: 'numeric' });
const WAS_DAY_YEAR = (d: Date) => was(d, { month: 'short', day: 'numeric', year: 'numeric' });
const plain = (s: string) => s.replace(/[  ]/g, ' ');

describe('en-US reads exactly as before', () => {
  test('the thread and list helpers, against the old formats and their known words', () => {
    expect(shortTime(iso(TODAY), NOW, 'en-US')).toBe(WAS_TIME(TODAY));
    expect(shortTime(iso(EARLIER), NOW, 'en-US')).toBe(WAS_DAY(EARLIER));
    expect(shortTime(iso(LAST_YEAR), NOW, 'en-US')).toBe(WAS_DAY_YEAR(LAST_YEAR));
    expect(whenTime(iso(TODAY), NOW, 'en-US')).toBe(WAS_TIME(TODAY));
    expect(whenTime(iso(EARLIER), NOW, 'en-US')).toBe(`${WAS_DAY(EARLIER)}, ${WAS_TIME(EARLIER)}`);
    expect(whenTime(iso(LAST_YEAR), NOW, 'en-US')).toBe(`${WAS_DAY_YEAR(LAST_YEAR)}, ${WAS_TIME(LAST_YEAR)}`);
    expect(dateTime(iso(TODAY), NOW, 'en-US')).toBe(`${WAS_DAY(TODAY)}, ${WAS_TIME(TODAY)}`);
    expect(dayWords(iso(LAST_YEAR), NOW, 'en-US')).toBe(WAS_DAY_YEAR(LAST_YEAR));
    expect(clockTime(iso(EARLIER), 'en-US')).toBe(WAS_TIME(EARLIER));
    expect(fullTime(iso(EARLIER), 'en-US')).toBe(was(EARLIER, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }));
    // The words themselves, as the window and its tests have always read them.
    expect(plain(whenTime(iso(EARLIER), NOW, 'en-US'))).toBe('Oct 10, 8:22 PM');
    expect(plain(whenTime(iso(LAST_YEAR), NOW, 'en-US'))).toBe('Sep 2, 2025, 8:22 PM');
    expect(plain(fullTime(iso(EARLIER), 'en-US'))).toBe('Saturday, October 10, 2026 at 8:22 PM');
  });

  test('the named helpers that replaced direct toLocale… calls, against those calls', () => {
    expect(monthDay(EARLIER, 'en-US')).toBe(EARLIER.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
    expect(monthDayYear(EARLIER, 'en-US')).toBe(EARLIER.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }));
    expect(monthDayClock(EARLIER, 'en-US')).toBe(EARLIER.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    expect(dayDate(LAST_YEAR, NOW, 'en-US')).toBe(WAS_DAY_YEAR(LAST_YEAR));
    expect(dayDate(EARLIER, NOW, 'en-US')).toBe(WAS_DAY(EARLIER));
    expect(weekdayMonthDay(EARLIER, 'en-US')).toBe(EARLIER.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }));
    expect(weekdayMonthDay(EARLIER, 'en-US', 'UTC')).toBe(EARLIER.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }));
    expect(weekdayName(EARLIER, 'short', 'en-US')).toBe(EARLIER.toLocaleDateString('en-US', { weekday: 'short' }));
    expect(weekdayName(EARLIER, 'narrow', 'en-US')).toBe(EARLIER.toLocaleDateString('en-US', { weekday: 'narrow' }));
    expect(weekdayName(EARLIER, 'long', 'en-US')).toBe(EARLIER.toLocaleDateString('en-US', { weekday: 'long' }));
    expect(dayOfMonth(EARLIER, 'en-US')).toBe(EARLIER.toLocaleDateString('en-US', { day: 'numeric' }));
    expect(hourOfDay(EARLIER, 'en-US')).toBe(EARLIER.toLocaleTimeString('en-US', { hour: 'numeric' }));
    expect(mediumDateTime(EARLIER, 'en-US')).toBe(EARLIER.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }));
    expect(clockTime(EARLIER.getTime(), 'en-US', 'UTC')).toBe(EARLIER.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }));
  });

  test('a date that is not one is nothing', () => {
    for (const f of [monthDay, monthDayYear, monthDayClock, mediumDateTime, (x: string) => clockTime(x), (x: string) => dayDate(x)]) expect(f('not a date')).toBe('');
  });
});

describe('other locales read their own clock, month names and order', () => {
  const locales = ['fr-FR', 'de-DE', 'ja-JP'];
  test('a 24-hour clock, no AM or PM, no English month', () => {
    for (const locale of locales) {
      expect(shortTime(iso(TODAY), NOW, locale)).toContain('14:20');
      expect(clockTime(iso(EARLIER), locale)).not.toMatch(/AM|PM/);
      expect(whenTime(iso(EARLIER), NOW, locale)).toContain('20:22');
      expect(whenTime(iso(EARLIER), NOW, locale)).not.toMatch(/Oct|PM/);
      expect(shortTime(iso(EARLIER), NOW, locale)).not.toMatch(/Oct/);
      expect(dateTime(iso(LAST_YEAR), NOW, locale)).toContain('2025');
      expect(monthDay(EARLIER, locale)).not.toMatch(/Oct/);
    }
    expect(shortTime(iso(EARLIER), NOW, 'fr-FR')).toMatch(/oct/);
    expect(shortTime(iso(EARLIER), NOW, 'de-DE')).toMatch(/Okt/);
    expect(shortTime(iso(EARLIER), NOW, 'ja-JP')).toMatch(/10月10日/);
  });

  test("a day and its time are joined the language's own way, never glued with an English comma", () => {
    // ja joins with a space ("10月10日 20:22"); the old ", " join read "10月10日, 20:22".
    expect(whenTime(iso(EARLIER), NOW, 'ja-JP')).not.toMatch(/日,/);
    expect(dateTime(iso(LAST_YEAR), NOW, 'ja-JP')).not.toMatch(/日,/);
    for (const locale of locales) {
      const one = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(EARLIER);
      expect(whenTime(iso(EARLIER), NOW, locale)).toBe(one);
    }
    // English keeps ", " (Intl's own English join is " at "), en-GB included.
    expect(isEnglishDateLocale('en-GB')).toBe(true);
    expect(isEnglishDateLocale('fr-FR')).toBe(false);
    expect(plain(whenTime(iso(EARLIER), NOW, 'en-GB'))).toBe('10 Oct, 20:22');
  });

  test("monthDayTime (a routine's runs) joins the same way: en-US as main wrote it, ja-JP with no comma, never a year", () => {
    expect(monthDayTime(LAST_YEAR, 'en-US')).toBe(`${WAS_DAY(LAST_YEAR)}, ${WAS_TIME(LAST_YEAR)}`);
    expect(monthDayTime(LAST_YEAR, 'ja-JP')).not.toMatch(/日,|2025/);
    expect(monthDayTime(LAST_YEAR, 'ja-JP')).toContain('20:22');
    expect(monthDayTime('not a date', 'ja-JP')).toBe('');
  });
});

describe('what an agent reads stays en-US', () => {
  test('agentWhenTime and agentClockTime are the en-US forms', () => {
    expect(agentWhenTime(iso(EARLIER), NOW)).toBe(whenTime(iso(EARLIER), NOW, 'en-US'));
    expect(agentWhenTime(iso(TODAY), NOW)).toBe(WAS_TIME(TODAY));
    expect(agentClockTime(EARLIER.getTime())).toBe(WAS_TIME(EARLIER));
  });
});

describe('formatters are cached', () => {
  test('one per locale and options, the time zone part of the options', () => {
    expect(dateFormat({ hour: 'numeric' }, 'fr-FR')).toBe(dateFormat({ hour: 'numeric' }, 'fr-FR'));
    expect(dateFormat({ hour: 'numeric' }, 'fr-FR')).not.toBe(dateFormat({ hour: 'numeric' }, 'de-DE'));
    expect(dateFormat({ hour: 'numeric', timeZone: 'UTC' }, 'fr-FR')).not.toBe(dateFormat({ hour: 'numeric', timeZone: 'Asia/Tokyo' }, 'fr-FR'));
    expect(clockTime(EARLIER, 'en-US', 'UTC')).not.toBe(clockTime(EARLIER, 'en-US', 'Asia/Tokyo'));
  });
});
