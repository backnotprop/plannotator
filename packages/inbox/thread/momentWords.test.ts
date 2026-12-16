/**
 * The open thread's header range ("Dec 1, 11:03 AM to Today, 9:03 AM") follows the person's locale. What regresses:
 *  - a dated day glued to its time with an English ", " in a language that joins them otherwise (a Japanese window
 *    read "12月1日, 11:03 to Today, 9:03");
 *  - en-US changing at all: it is checked against main's own expression (day, ", ", clock time).
 * The locale and the clock are passed per call; no global is changed.
 */
import { describe, expect, test } from 'bun:test';
import { clockTime, dayWords } from '../format';
import { momentWords, spanWords } from './helpers';

const NOW = new Date(2026, 11, 3, 18, 0);
const MORNING = new Date(2026, 11, 3, 9, 3).toISOString();
const EVENING = new Date(2026, 11, 3, 17, 48).toISOString();
const DEC_1 = new Date(2026, 11, 1, 11, 3).toISOString();
const YESTERDAY = new Date(2026, 11, 2, 16, 30).toISOString();
const LAST_YEAR = new Date(2025, 8, 2, 20, 22).toISOString();
const plain = (s: string) => s.replace(/[  ]/g, ' ');

// main's momentWords, pinned to en-US: the day in words, capitalised, ", ", the clock time.
const mainMoment = (iso: string) => {
  const day = dayWords(iso, NOW, 'en-US');
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}, ${clockTime(iso, 'en-US')}`;
};

describe("the thread header's moments", () => {
  test('ja-JP: a dated day and its time are not joined with ", "', () => {
    const range = spanWords(DEC_1, MORNING, NOW, 'ja-JP');
    expect(range).not.toMatch(/日,/);
    expect(range).toContain('11:03');
    expect(range.endsWith(`to Today, ${clockTime(MORNING, 'ja-JP')}`)).toBe(true);
    expect(momentWords(LAST_YEAR, NOW, 'ja-JP')).not.toMatch(/日,/);
    expect(momentWords(LAST_YEAR, NOW, 'ja-JP')).toContain('2025');
  });

  test('en-US reads byte for byte as main did', () => {
    for (const iso of [MORNING, DEC_1, YESTERDAY, LAST_YEAR]) expect(momentWords(iso, NOW, 'en-US')).toBe(mainMoment(iso));
    expect(spanWords(DEC_1, MORNING, NOW, 'en-US')).toBe(`${mainMoment(DEC_1)} to ${mainMoment(MORNING)}`);
    expect(spanWords(MORNING, EVENING, NOW, 'en-US')).toBe(`${mainMoment(MORNING)} to ${clockTime(EVENING, 'en-US')}`);
    expect(plain(spanWords(DEC_1, MORNING, NOW, 'en-US'))).toBe('Dec 1, 11:03 AM to Today, 9:03 AM');
    expect(plain(momentWords(LAST_YEAR, NOW, 'en-US'))).toBe('Sep 2, 2025, 8:22 PM');
  });
});
