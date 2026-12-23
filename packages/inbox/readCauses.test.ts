/** One list request keeps every cause that joined it, one nobody named is `unnamed`, and a minute is one line. */
import { afterAll, expect, jest, mock, test } from 'bun:test';
import { resolve } from 'node:path';

const notes: { ev: string; fields: unknown }[] = [];
let counting = false;
mock.module(resolve(import.meta.dir, './debugLog.ts'), () => ({ debugLogOn: () => counting, debugNote: (ev: string, fields: unknown) => void notes.push({ ev, fields }) }));
const { because, eventCauses, listAsked, listReadSent, noteDeliveriesReads, READ_COUNT_MS } = await import('./readCauses');
const { createListReader } = await import('./listRead');
afterAll(() => jest.useRealTimers());

test('requests are counted by everything that joined them, a minute at a time', async () => {
  // A cause another file's test left named, with no read after it.
  listAsked();
  listReadSent(null);
  counting = true;
  jest.useFakeTimers();
  let sent = 0;
  const reader = createListReader(() => listReadSent(Promise.resolve({ sections: [], n: ++sent } as never)));
  const ask = () => (listAsked(), reader.read());
  const settled = async (reads: Promise<unknown>[]) => {
    jest.advanceTimersByTime(0);
    await Promise.all(reads);
  };
  eventCauses.add('pins');
  eventCauses.add('deliveries');
  eventCauses.due();
  noteDeliveriesReads('launched', 2);
  await settled([ask(), (because('record'), ask())]);
  eventCauses.due();
  await settled([ask()]);
  expect(sent).toBe(2);
  jest.advanceTimersByTime(READ_COUNT_MS);
  because('look');
  await settled([ask()]);
  jest.advanceTimersByTime(READ_COUNT_MS);
  expect(notes).toEqual([
    { ev: 'list_reads', fields: { n: 2, lists: { 'deliveries+pins+record': 1, unnamed: 1 }, launched: 2, steps: undefined } },
    { ev: 'list_reads', fields: { n: 1, lists: { look: 1 }, launched: undefined, steps: undefined } },
  ]);
});
