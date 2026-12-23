/**
 * The time suite's formatting, run by scripts/mobile/vectors.ts in its own
 * process once per time zone of the fixture, with TZ set to it: the window's
 * formatters (packages/core/inbox-format.ts) read the zone when they load, so
 * the zone is fixed before they do. Prints the cases as JSON. The locale is pinned to en-US, as the iOS test pins
 * en_US: the formatters follow the runtime's locale otherwise, and the vectors must not depend on this machine's.
 */
import { clockTime, dateTime, dayWords, fullTime, shortTime, whenTime } from '../../packages/core/inbox-format';
import { readRepoText } from './lib';

const LOCALE = 'en-US';
const fixture = JSON.parse(readRepoText('apps/mobile/contract/fixtures/time.json')) as { now: string; moments: string[] };
const now = new Date(fixture.now);
const cases = fixture.moments.map((iso) => ({
  iso,
  shortTime: shortTime(iso, now, LOCALE),
  whenTime: whenTime(iso, now, LOCALE),
  dayWords: dayWords(iso, now, LOCALE),
  dateTime: dateTime(iso, now, LOCALE),
  clockTime: clockTime(iso, LOCALE),
  fullTime: fullTime(iso, LOCALE),
}));
process.stdout.write(JSON.stringify({ time_zone: process.env.TZ, cases }));
