import { describe, expect, test } from 'bun:test';
import type { Recorded } from '@plannotator/shared/inbox/spaces/fold';
import { routeOf } from '../app/route';
import { hashOf } from '../app/writeRoute';
import { pageLinks } from '../app/pageLinks';
import { createSpaceStore } from './spaceStore';
import type { SpaceRead } from './spacesApi';
import { indexQuestionBlocks } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '@plannotator/core/markdown-blocks';
import { answeredEvent, questionSource } from './spaceQuestion';
import { partsOf } from './spaceView';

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

describe('answering a question in the space', () => {
  const asked = { questionId: 'q-skip', prompt: 'Should the backup skip a night when the batch runs past 05:00?', choices: [{ id: 'skip', label: 'Skip that night' }, { id: 'wait', label: 'Wait for the batch' }], pick: 'wait', why: 'A skipped night leaves a 48 h gap.' };
  const askedEvent: Recorded = { seq: 2, at: at(2), by: agent, event: { type: 'question.asked', ...asked } } as Recorded;

  test("the card is drawn from the question's own choices and recommendation", () => {
    const [indexed] = indexQuestionBlocks(parseMarkdownToBlocks(questionSource(asked)));
    expect(indexed!.question.prompt).toBe(asked.prompt);
    expect(indexed!.question.choices.map((c) => c.label)).toEqual(['Skip that night', 'Wait for the batch']);
    expect(indexed!.question.choices.map((c) => c.recommended)).toEqual([false, true]);
  });

  test("the card's answer is the person's question.answered, and it folds back as the answered line", async () => {
    const event = answeredEvent(asked, { v: 1, key: 'k', kind: 'choice', prompt: asked.prompt, selected: ['Wait for the batch'], note: 'Bob Tully is on call.' } as never)!;
    expect(event).toEqual({ type: 'question.answered', questionId: 'q-skip', choiceId: 'wait', text: 'Bob Tully is on call.' });
    expect(answeredEvent(asked, { v: 1, key: 'k', kind: 'choice', prompt: asked.prompt, selected: [] } as never)).toBeNull();
    // What the route stores comes back on the read and folds: the question is answered, the card gone.
    const log = [created, askedEvent, { seq: 3, at: at(3), by: { kind: 'person', id: 'person', name: 'You' }, event } as Recorded];
    const store = createSpaceStore(async () => ({ id: ID, seq: 3, state: null as never, events: log, origin_thread_id: null }));
    store.watch(ID, () => {});
    await settle();
    const state = store.get(ID)!.state!;
    expect(state.questions['q-skip']?.answer?.choiceId).toBe('wait');
    const [part] = partsOf(askedEvent, state, () => 'card');
    expect(part).toMatchObject({ kind: 'question', question: { state: 'answered', answer: 'Wait for the batch. Bob Tully is on call.' } });
    // Open (not yet answered), the card is offered; without a card (a damaged space) it is read-only.
    const open = createSpaceStore(async () => ({ id: ID, seq: 2, state: null as never, events: log.slice(0, 2), origin_thread_id: null }));
    open.watch(ID, () => {});
    await settle();
    expect(partsOf(askedEvent, open.get(ID)!.state!, () => 'card')[0]).toMatchObject({ question: { state: 'open', card: 'card' } });
    expect(partsOf(askedEvent, open.get(ID)!.state!)[0]).toMatchObject({ question: { state: 'asked' } });
  });
});
