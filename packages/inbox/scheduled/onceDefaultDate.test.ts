/**
 * Once picked with no date yet, a routine runs tomorrow by the person's own calendar. It used to be tomorrow in UTC
 * (24 hours on, cut to its UTC date): in the evening west of UTC that showed the day after tomorrow, early in the
 * morning east of UTC it showed today, and on a 23-hour day "24 hours on" can be two calendar days. The clock and the
 * zone are set inside each test and put back after it.
 */
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { localZone, scheduleOf } from './ScheduleRow';

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

/** This process's zone and clock, as a person in `zone` at `iso` has them. */
function at(zone: string, iso: string) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  restore.push(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  setSystemTime(new Date(iso));
  restore.push(() => setSystemTime());
  // The zone took: the default the row reads is the one set here.
  expect(localZone()).toBe(zone);
}

const PARTS = { hour: 17, minute: 0, day: 5, date: '', cron: '' };
const onceDate = () => {
  const schedule = scheduleOf('once', PARTS, localZone());
  return schedule && 'at' in schedule ? schedule.at.slice(0, 10) : null;
};

test('20:00 at UTC-5 (New York, November): tomorrow is the next day there, not the day after', () => {
  at('America/New_York', '2026-11-29T20:00:00-05:00');
  expect(onceDate()).toBe('2026-11-30');
});

test('01:00 at UTC+9 (Tokyo): tomorrow is the next day there, not today', () => {
  at('Asia/Tokyo', '2026-11-30T01:00:00+09:00');
  expect(onceDate()).toBe('2026-12-01');
});

test('late on a 23-hour day (New York, the clocks go forward): one calendar day on, not 24 hours', () => {
  at('America/New_York', '2026-03-08T23:30:00-04:00');
  expect(onceDate()).toBe('2026-03-09');
});

test('late on a 25-hour day (New York, the clocks go back): one calendar day on', () => {
  at('America/New_York', '2026-11-01T23:30:00-05:00');
  expect(onceDate()).toBe('2026-11-02');
});

test("a schedule set to another zone: tomorrow in that zone, so its time hasn't already passed there", () => {
  // 23:00 in New York is 18:00 the next day on Kiritimati (UTC+14): New York's tomorrow at 17:00 there has passed.
  at('America/New_York', '2026-11-29T23:00:00-05:00');
  expect(scheduleOf('once', PARTS, 'Pacific/Kiritimati')).toEqual({ at: '2026-12-01T17:00', tz: 'Pacific/Kiritimati' });
});

test('a date the person picked is kept', () => {
  at('America/New_York', '2026-11-29T20:00:00-05:00');
  expect(scheduleOf('once', { ...PARTS, date: '2027-01-04' }, localZone())).toEqual({ at: '2027-01-04T17:00', tz: 'America/New_York' });
});
