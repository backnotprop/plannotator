/**
 * A schedule in words, two readers: the rows' `schedule_words` (agents read it in the scheduled tool and a run's
 * prompt) stays en-US; the window's `inboxScheduleWordsForPerson` follows the person's locale, and an English one
 * reads exactly the rows' words. What regresses: the agent's words following a locale, or a French window reading
 * "9:00 AM".
 */
import { describe, expect, test } from 'bun:test';
import { clockTime } from './inbox-format';
import { inboxScheduleWords, inboxScheduleWordsForPerson } from './inbox-scheduled-words';

const WEEKDAYS = { cron: '0 9 * * 1-5', tz: 'Europe/Paris' };
const ONCE = { at: '2026-11-20T17:00', tz: 'Europe/Paris' };
const plain = (s: string) => s.replace(/[  ]/g, ' ');

describe('schedule words', () => {
  test("the rows' words are en-US", () => {
    expect(inboxScheduleWords(WEEKDAYS)).toBe('Every weekday at 9:00 AM');
    expect(inboxScheduleWords(ONCE)).toBe('Once on Fri, Nov 20 at 5:00 PM');
    expect(inboxScheduleWords(null)).toBe('Runs when you run it.');
  });

  test('an en-US window reads exactly those words', () => {
    for (const s of [WEEKDAYS, ONCE, null, { cron: '30 14 * * 1,3', tz: 'UTC' }, { cron: '0 0 * * *', tz: 'UTC' }]) expect(inboxScheduleWordsForPerson(s, 'en-US')).toBe(inboxScheduleWords(s));
  });

  test("an en-GB window's schedule uses the same clock as its other times", () => {
    const weekdays = plain(inboxScheduleWordsForPerson(WEEKDAYS, 'en-GB'));
    expect(weekdays).toBe(`Every weekday at ${plain(clockTime(new Date(2026, 0, 1, 9, 0), 'en-GB'))}`);
    expect(weekdays).not.toMatch(/AM|PM/);
    expect(plain(inboxScheduleWordsForPerson(ONCE, 'en-GB'))).toContain(' at 17:00');
  });

  test("another locale reads its own clock and day; the words around them stay", () => {
    for (const locale of ['fr-FR', 'de-DE', 'ja-JP']) {
      const weekdays = plain(inboxScheduleWordsForPerson(WEEKDAYS, locale));
      expect(weekdays.startsWith('Every weekday at ')).toBe(true);
      expect(weekdays).toMatch(/0?9:00/);
      expect(weekdays).not.toMatch(/AM|PM/);
      const once = plain(inboxScheduleWordsForPerson(ONCE, locale));
      expect(once).toContain('17:00');
      // German shares "Nov." with English; the weekday tells: "Fri" is English only.
      expect(once).not.toMatch(/Fri|PM/);
    }
  });
});
