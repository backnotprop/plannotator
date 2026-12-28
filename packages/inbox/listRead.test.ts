/**
 * The window's list reads (listRead.ts, #2593). What this catches: a burst of
 * events reading the list once each again (Fix 2); a read asked for while
 * one is out answered by that older read, which may predate what the caller
 * just did (an action's own result missing from the list); a change put on a
 * list it was not made from (rows of another version); and a failed read
 * losing the list held, so every later read is a whole one.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { createListReader, type ListReadAnswer } from './listRead';

type Model = { sections: { id: 'waiting'; label: string; threads: InboxListRow[] }[]; cursor: number; list_version?: string };

const row = (id: string, subject: string) => ({ thread_id: id, subject }) as InboxListRow;
const whole = (version: string, cursor: number, ...rows: InboxListRow[]): Model => ({ cursor, list_version: version, sections: [{ id: 'waiting', label: 'Waiting on you', threads: rows }] });
const change = (since: string, version: string, cursor: number, rows: InboxListRow[], order: string[]): ListReadAnswer<Model> => ({
  cursor,
  list_version: version,
  delta: { since, rows, sections: [{ id: 'waiting', label: 'Waiting on you', threads: order }], lists: {} },
});

/** A fetch the test answers by hand, recording each `since` and when each read started. */
function scripted() {
  const asked: string[] = [];
  const pending: { since: string; answer: (a: ListReadAnswer<Model>) => void; fail: (e: Error) => void }[] = [];
  const fetchList = (since: string) =>
    new Promise<ListReadAnswer<Model>>((answer, fail) => {
      asked.push(since);
      pending.push({ since, answer, fail });
    });
  return { asked, pending, fetchList };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('the list reader', () => {
  test('calls in the same tick share one read', async () => {
    const s = scripted();
    const reader = createListReader<Model>(s.fetchList);
    const burst = [reader.read(), reader.read(), reader.read()];
    await tick();
    expect(s.asked).toEqual(['']);
    s.pending[0]!.answer(whole('v1', 1, row('a', 'A')));
    const first = await Promise.all(burst);
    expect(new Set(first).size).toBe(1);
    // The next tick's calls: one more read, shared, asking for the changes since.
    const after = [reader.read(), reader.read()];
    await tick();
    expect(s.asked).toEqual(['', 'v1']);
    s.pending[1]!.answer(change('v1', 'v2', 2, [row('b', 'B')], ['b', 'a']));
    const second = await Promise.all(after);
    expect(new Set(second).size).toBe(1);
    expect(second[0]!.sections[0]!.threads.map((r) => r.subject)).toEqual(['B', 'A']);
  });

  test('a call while a read is out starts its own at once (a slow answer never holds a newer one back), and both land right in either order', async () => {
    const s = scripted();
    const reader = createListReader<Model>(s.fetchList);
    const one = reader.read();
    await tick();
    s.pending[0]!.answer(whole('v1', 1, row('a', 'A')));
    await one;
    const slow = reader.read();
    await tick();
    const fast = reader.read();
    await tick();
    expect(s.asked).toEqual(['', 'v1', 'v1']);
    // The later read lands first, then the slow one: each is put together with the list it asked against (v1).
    s.pending[2]!.answer(change('v1', 'v3', 3, [row('a', 'A3'), row('c', 'C')], ['c', 'a']));
    expect((await fast).sections[0]!.threads.map((r) => r.subject)).toEqual(['C', 'A3']);
    s.pending[1]!.answer(change('v1', 'v2', 2, [row('a', 'A2')], ['a']));
    expect((await slow).sections[0]!.threads.map((r) => r.subject)).toEqual(['A2']);
    // The next read names the list of the read that started last, not the one that landed last.
    const later = reader.read();
    await tick();
    expect(s.asked.at(-1)).toBe('v3');
    s.pending[3]!.answer(change('v3', 'v4', 4, [], ['c', 'a']));
    expect((await later).sections[0]!.threads.map((r) => r.subject)).toEqual(['C', 'A3']);
  });

  test('a change from another version than the one held is never applied: the whole list is read instead', async () => {
    const s = scripted();
    const reader = createListReader<Model>(s.fetchList);
    const one = reader.read();
    await tick();
    s.pending[0]!.answer(whole('v1', 1, row('a', 'A')));
    await one;
    const two = reader.read();
    await tick();
    s.pending[1]!.answer(change('v0', 'v2', 2, [], ['a']));
    await tick();
    expect(s.asked).toEqual(['', 'v1', '']);
    s.pending[2]!.answer(whole('v3', 3, row('a', 'A again')));
    expect((await two).sections[0]!.threads[0]!.subject).toBe('A again');
  });

  test('a change naming a row neither it nor the held list has is never drawn with a hole: the whole list is read', async () => {
    const s = scripted();
    const reader = createListReader<Model>(s.fetchList);
    const one = reader.read();
    await tick();
    s.pending[0]!.answer(whole('v1', 1, row('a', 'A')));
    await one;
    const two = reader.read();
    await tick();
    s.pending[1]!.answer(change('v1', 'v2', 2, [], ['a', 'ghost']));
    await tick();
    expect(s.asked.at(-1)).toBe('');
    s.pending[2]!.answer(whole('v3', 3, row('a', 'A'), row('ghost', 'G')));
    expect((await two).sections[0]!.threads.map((r) => r.thread_id)).toEqual(['a', 'ghost']);
  });

  test('a failed read keeps the list held: the next read still asks for the changes since it', async () => {
    const s = scripted();
    const reader = createListReader<Model>(s.fetchList);
    const one = reader.read();
    await tick();
    s.pending[0]!.answer(whole('v1', 1, row('a', 'A')));
    await one;
    const failed = reader.read();
    await tick();
    s.pending[1]!.fail(new Error('offline'));
    await expect(failed).rejects.toThrow('offline');
    const again = reader.read();
    await tick();
    expect(s.asked).toEqual(['', 'v1', 'v1']);
    s.pending[2]!.answer(change('v1', 'v2', 2, [row('a', 'A2')], ['a']));
    expect((await again).sections[0]!.threads[0]!.subject).toBe('A2');
  });

  test('a read out across a reset answers its caller but keeps nothing: the next read is a whole one', async () => {
    // A window taken off with a read still out (packages/inbox/priority.test.tsx): that read must not become the list
    // the next window's first read is put together with.
    const s = scripted();
    const reader = createListReader<Model>(s.fetchList);
    const out = reader.read();
    await tick();
    // Asked for, not started yet (this tick's shared read), when the reset comes.
    const queued = reader.read();
    reader.reset();
    s.pending[0]!.answer(whole('old', 1, row('a', 'A kept from before')));
    expect((await out).list_version).toBe('old');
    await tick();
    s.pending[1]!.answer(whole('old2', 2, row('a', 'A kept from before')));
    await queued;
    const next = reader.read();
    await tick();
    expect(s.asked).toEqual(['', '', '']);
    s.pending[2]!.answer(whole('v1', 3, row('a', 'A')));
    expect((await next).sections[0]!.threads[0]!.subject).toBe('A');
  });

  test('an Inbox that answers without a version (older) is read whole every time', async () => {
    const s = scripted();
    const reader = createListReader<Model>(s.fetchList);
    const one = reader.read();
    await tick();
    s.pending[0]!.answer({ cursor: 1, sections: [{ id: 'waiting', label: 'Waiting on you', threads: [row('a', 'A')] }] });
    await one;
    const two = reader.read();
    await tick();
    expect(s.asked).toEqual(['', '']);
    s.pending[1]!.answer({ cursor: 2, sections: [] } as unknown as Model);
    await two;
  });

  test('five frames during one slow read: its change is still put with the list it was asked against, with no second read', async () => {
    const s = scripted();
    const reader = createListReader<Model>(s.fetchList);
    const first = reader.read();
    await tick();
    s.pending[0]!.answer(whole('a.1.1', 1, row('a', 'A1')));
    await first;
    const slow = reader.read();
    await tick();
    for (let n = 2; n <= 6; n++) reader.take({ asked: '', ...change(`a.1.${n - 1}`, `a.1.${n}`, 1, [row('a', `A${n}`)], ['a']) } as never);
    s.pending[1]!.answer(change('a.1.1', 'a.1.7', 1, [row('a', 'A7')], ['a']));
    expect((await slow).sections[0]!.threads[0]!.subject).toBe('A7');
    expect(s.asked).toEqual(['', 'a.1.1']);
  });

  test('a read of the list the window just left lands after the new one: the new one stays', async () => {
    const s = scripted();
    let shows = 'plain';
    const reader = createListReader<Model>(s.fetchList, () => shows);
    const left = reader.read();
    await tick();
    shows = 'grid';
    const now = reader.read();
    await tick();
    s.pending[1]!.answer(whole('a.2.2', 1, row('a', 'Grid')));
    await now;
    s.pending[0]!.answer(whole('a.1.3', 1, row('a', 'Plain')));
    expect((await left).sections[0]!.threads[0]!.subject).toBe('Grid');
    void reader.read();
    await tick();
    expect(s.asked).toEqual(['', '', 'a.2.2']);
  });
});
