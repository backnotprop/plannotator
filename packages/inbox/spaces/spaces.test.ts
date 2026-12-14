import { describe, expect, test } from 'bun:test';
import type { Recorded } from '@plannotator/shared/inbox/spaces/fold';
import { routeOf } from '../app/route';
import { hashOf } from '../app/writeRoute';
import { pageLinks } from '../app/pageLinks';
import { createSpaceStore } from './spaceStore';
import type { SpaceRead } from './spacesApi';

const agent = { kind: 'agent' as const, id: 'agt_0123456789abcdef0123456789abcdef', name: 'Claude Code' };
const ID = 'pln_0123456789abcdef0123456789abcdef';
const at = (seq: number) => new Date(Date.UTC(2026, 11, 14, 9, seq)).toISOString();
const created: Recorded = { seq: 1, at: at(1), by: agent, event: { type: 'plan.created', title: 'Move the nightly backup to 04:00', summary: 'After the EU batch.' } } as Recorded;
const message = (seq: number): Recorded => ({ seq, at: at(seq), by: agent, event: { type: 'message.posted', text: `note ${seq}` } }) as Recorded;
const LOG = [created, ...Array.from({ length: 5 }, (_, i) => message(i + 2))];

/** A log the Inbox serves as its route does: events after `since`, `state` unused by the window's fold. */
function served(log: Recorded[]) {
  const asked: number[] = [];
  return {
    asked,
    read: async (_id: string, since: number): Promise<SpaceRead> => {
      asked.push(since);
      return { id: ID, seq: log.length, state: null as never, events: log.filter((e) => e.seq > since), origin_thread_id: 'msg_thread1' };
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the Spaces page address', () => {
  test('#spaces and #spaces=<id> read and write back the same; a thread address is still a thread', () => {
    expect(routeOf('#spaces')).toMatchObject({ page: 'spaces', space: null });
    expect(routeOf(`#spaces=${ID}`)).toMatchObject({ page: 'spaces', space: ID });
    expect(hashOf(routeOf(`#spaces=${ID}`))).toBe(`#spaces=${ID}`);
    expect(hashOf(routeOf('#spaces'))).toBe('#spaces');
    expect(routeOf('#thread=msg_1').page).toBe('inbox');
  });

  test('the sidebar gets a Spaces row only while the switch is on', () => {
    const off = pageLinks({ board: true, grid: false, scheduled: false, reviews: false }, () => {});
    expect(off.onSpaces).toBeUndefined();
    const went: unknown[] = [];
    pageLinks({ board: true, grid: false, scheduled: false, reviews: false, spaces: true }, (to) => went.push(to)).onSpaces!();
    expect(went).toEqual([{ page: 'spaces', project: null, thread: null }]);
  });
});

describe("the window's fold of a space", () => {
  test('catches up after a gap with only what came after its last seq, folded by the contract', async () => {
    const log = LOG.slice(0, 3);
    const server = served(log);
    const store = createSpaceStore(server.read);
    const off = store.watch(ID, () => {});
    await settle();
    expect(store.get(ID)?.state?.seq).toBe(3);
    // Three events land while the stream was away; the reconnect asks for what is missing.
    log.push(...LOG.slice(3));
    store.heard(null);
    await settle();
    await settle();
    expect(server.asked).toEqual([0, 3]);
    expect(store.get(ID)?.state?.seq).toBe(6);
    expect(store.get(ID)?.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(store.get(ID)?.origin).toBe('msg_thread1');
    off();
  });

  test('a burst of frames makes one read at a time and one more, never one per frame', async () => {
    const log = [created];
    const server = served(log);
    const store = createSpaceStore(server.read);
    store.watch(ID, () => {});
    await settle();
    log.push(...LOG.slice(1));
    for (let seq = 2; seq <= 6; seq++) store.heard({ id: ID, seq });
    await settle();
    await settle();
    expect(server.asked.length).toBeLessThanOrEqual(3);
    expect(store.get(ID)?.state?.seq).toBe(6);
  });

  test('a log that no longer folds onto the copy is read whole again', async () => {
    let log = LOG.slice(0, 3);
    const asked: number[] = [];
    const store = createSpaceStore(async (_id, since) => {
      asked.push(since);
      // The answer skips seq 4: applying 5 onto 3 is out of order, so the window reads from 0.
      const events = since === 3 ? log.filter((e) => e.seq > 4) : log.filter((e) => e.seq > since);
      return { id: ID, seq: log.length, state: null as never, events, origin_thread_id: null };
    });
    store.watch(ID, () => {});
    await settle();
    log = LOG;
    store.heard({ id: ID, seq: 6 });
    await settle();
    await settle();
    expect(asked).toEqual([0, 3, 0]);
    expect(store.get(ID)?.state?.seq).toBe(6);
  });
});
