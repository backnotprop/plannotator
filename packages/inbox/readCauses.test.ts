/** One list request keeps every cause that joined it, one nobody named is `own-act`, and a minute is one line. */
import { afterAll, expect, jest, mock, test } from 'bun:test';
import { resolve } from 'node:path';

const notes: { ev: string; fields: unknown }[] = [];
mock.module(resolve(import.meta.dir, './debugLog.ts'), () => ({ debugLogOn: () => true, debugNote: (ev: string, fields: unknown) => void notes.push({ ev, fields }) }));
const { because, eventCauses, listAsked, listReadSent, READ_COUNT_MS } = await import('./readCauses');
const { createListReader } = await import('./listRead');
afterAll(() => jest.useRealTimers());

test('requests are counted by everything that joined them', async () => {
  jest.useFakeTimers();
  let sent = 0;
  const reader = createListReader(() => listReadSent(Promise.resolve({ sections: [], n: ++sent } as never)));
  const ask = () => (listAsked(), reader.read());
  eventCauses.add('pins');
  eventCauses.add('deliveries');
  eventCauses.due();
  const joined = [ask(), (because('record'), ask())];
  jest.advanceTimersByTime(0);
  await Promise.all(joined);
  const own = ask();
  jest.advanceTimersByTime(0);
  await own;
  expect(sent).toBe(2);
  jest.advanceTimersByTime(READ_COUNT_MS);
  expect(notes).toEqual([{ ev: 'list_reads', fields: { n: 2, lists: { 'deliveries+pins+record': 1, 'own-act': 1 }, launched: undefined, steps: undefined } }]);
});
