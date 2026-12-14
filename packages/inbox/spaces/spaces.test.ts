import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Recorded } from '@plannotator/shared/inbox/spaces/fold';
import { eventsPage, SpaceStore } from '../../shared/inbox/spaces/store';
import { routeOf } from '../app/route';
import { hashOf } from '../app/writeRoute';
import { pageLinks } from '../app/pageLinks';
import { createSpaceStore, type SpaceReader } from './spaceStore';
import type { SpaceRead } from './spacesApi';
import { indexQuestionBlocks } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '@plannotator/core/markdown-blocks';
import { answeredEvent, questionSource } from './spaceQuestion';
import { threadGroups } from './spaceThreadGroups';
import { partsOf } from './spaceView';

const ID = 'pln_0123456789abcdef0123456789abcdef';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A real space log, read as the Inbox's route reads it: the folded state and one `eventsPage`. */
async function space(messages: number) {
  const root = mkdtempSync(join(tmpdir(), 'plannotator-spaces-page-'));
  roots.push(root);
  let t = Date.parse('2026-12-14T09:00:00.000Z');
  const spaces = new SpaceStore(join(root, 'spaces'), () => new Date((t += 1000)));
  const agent = await spaces.actor({ kind: 'agent', host: 'claude-code', session: 'ses-1', name: 'Claude Code' });
  const { id } = await spaces.create({ by: agent, title: 'Move the nightly backup to 04:00', summary: 'After the EU batch.' });
  const post = async (n: number) => {
    for (let i = 0; i < n; i++) await spaces.append(id, { by: agent, event: { type: 'message.posted', text: `note ${i}` } });
  };
  await post(messages);
  const asked: (number | undefined)[] = [];
  let gate: Promise<void> | null = null;
  const read: SpaceReader = async (_id, page = {}) => {
    asked.push(page.since);
    const { state, damaged } = spaces.read(id);
    const answer = { id, seq: state.seq, state, ...eventsPage(spaces.events(id), page.since ?? null, page.limit), origin_thread_id: spaces.originOf(id), ...(damaged ? { damaged } : {}) } as SpaceRead;
    if (gate) await gate;
    return answer;
  };
  return { id, spaces, agent, post, asked, read, hold: (until: Promise<void>) => void (gate = until), open: () => void (gate = null) };
}

const settle = async (rounds = 20) => {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const seqs = (events: readonly Recorded[] | undefined) => (events ?? []).map((e) => e.seq);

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

describe("the window's copy of a space", () => {
  test('a space of more than 200 events opens on its newest page with the server state, and reads earlier pages on demand', async () => {
    const s = await space(250);
    const store = createSpaceStore(s.read);
    store.watch(s.id, () => {});
    await settle();
    const entry = store.get(s.id)!;
    expect(entry.error).toBeNull();
    expect(entry.state?.seq).toBe(251);
    expect(seqs(entry.events)).toEqual(Array.from({ length: 200 }, (_, i) => 52 + i));
    expect(entry.earlier).toBe(51);
    await store.loadEarlier(s.id);
    expect(seqs(store.get(s.id)!.events)).toEqual(Array.from({ length: 251 }, (_, i) => 1 + i));
    expect(store.get(s.id)!.earlier).toBe(0);
  });

  test('catching up after a reconnect reads page after page until nothing is left', async () => {
    const s = await space(2);
    const store = createSpaceStore(s.read);
    store.watch(s.id, () => {});
    await settle();
    await s.post(450);
    store.heard(null);
    await settle(60);
    expect(s.asked).toEqual([undefined, 3, 203, 403]);
    expect(store.get(s.id)!.state?.seq).toBe(453);
    expect(seqs(store.get(s.id)!.events)).toEqual(Array.from({ length: 453 }, (_, i) => 1 + i));
  });

  test('a nudge heard while the first read is in flight is read after it, never lost', async () => {
    const s = await space(0);
    let release = () => {};
    s.hold(new Promise<void>((done) => (release = done)));
    const store = createSpaceStore(s.read);
    store.watch(s.id, () => {});
    await settle(2);
    // An agent writes while the first read (which saw seq 1) is still on its way.
    await s.post(1);
    store.heard({ id: s.id, seq: 2 });
    s.open();
    release();
    await settle();
    expect(store.get(s.id)!.state?.seq).toBe(2);
    expect(seqs(store.get(s.id)!.events)).toEqual([1, 2]);
  });

  test("a failed first read (429 space_busy) is tried again after its Retry-After", async () => {
    const s = await space(1);
    const waits: number[] = [];
    let refused = false;
    const store = createSpaceStore(
      async (id, page) => {
        if (!refused) {
          refused = true;
          throw Object.assign(new Error('space_busy'), { afterMs: 2000 });
        }
        return s.read(id, page);
      },
      (run, ms) => {
        waits.push(ms);
        run();
      },
    );
    store.watch(s.id, () => {});
    await settle();
    expect(waits).toEqual([2000]);
    expect(store.get(s.id)!.error).toBeNull();
    expect(store.get(s.id)!.state?.seq).toBe(2);
  });

  test('a kept copy is caught up when it comes back on screen; a space off screen is not read on a nudge', async () => {
    const s = await space(1);
    const store = createSpaceStore(s.read);
    const off = store.watch(s.id, () => {});
    await settle();
    off();
    await s.post(3);
    store.heard({ id: s.id, seq: 5 });
    await settle();
    expect(s.asked).toEqual([undefined]);
    expect(store.get(s.id)!.state?.seq).toBe(2);
    store.watch(s.id, () => {});
    await settle();
    expect(s.asked).toEqual([undefined, 2]);
    expect(store.get(s.id)!.state?.seq).toBe(5);
  });

  test('a burst of nudges makes one read at a time and one more, never one per nudge', async () => {
    const s = await space(0);
    const store = createSpaceStore(s.read);
    store.watch(s.id, () => {});
    await settle();
    await s.post(5);
    for (let seq = 2; seq <= 6; seq++) store.heard({ id: s.id, seq });
    await settle();
    expect(s.asked.length).toBeLessThanOrEqual(3);
    expect(store.get(s.id)!.state?.seq).toBe(6);
  });
});

describe("the Thread tab's groups", () => {
  test('a new event leaves the groups before it as they were, and what is drawn is capped by parts', async () => {
    const s = await space(30);
    const groupsOf = threadGroups();
    const first = await s.read(s.id);
    const before = groupsOf(first.events, first.state, false, undefined, 150);
    await s.spaces.append(s.id, { by: (await s.spaces.actor({ kind: 'person', name: 'You' })), event: { type: 'message.posted', text: 'From the person.' } });
    const next = await s.read(s.id);
    const after = groupsOf(next.events, next.state, false, undefined, 150);
    expect(after.groups.length).toBe(before.groups.length + 1);
    for (let i = 0; i < before.groups.length; i++) expect(after.groups[i]).toBe(before.groups[i]!);
    const capped = groupsOf(next.events, next.state, false, undefined, 1);
    expect(capped.groups.map((g) => g.parts.length)).toEqual([1]);
    expect(capped.more).toBe(true);
  });
});

describe('answering a question in the space', () => {
  const asked = { questionId: 'q-skip', prompt: 'Should the backup skip a night when the batch runs past 05:00?', choices: [{ id: 'skip', label: 'Skip that night' }, { id: 'wait', label: 'Wait for the batch' }], pick: 'wait', why: 'A skipped night leaves a 48 h gap.' };

  test("the card is drawn from the question's own choices and recommendation", () => {
    const [indexed] = indexQuestionBlocks(parseMarkdownToBlocks(questionSource(asked)));
    expect(indexed!.question.prompt).toBe(asked.prompt);
    expect(indexed!.question.choices.map((c) => c.label)).toEqual(['Skip that night', 'Wait for the batch']);
    expect(indexed!.question.choices.map((c) => c.recommended)).toEqual([false, true]);
  });

  test("the card's answer is the person's question.answered, and the read's state draws it as the answered line", async () => {
    const event = answeredEvent(asked, { v: 1, key: 'k', kind: 'choice', prompt: asked.prompt, selected: ['Wait for the batch'], note: 'Bob Tully is on call.' } as never)!;
    expect(event).toEqual({ type: 'question.answered', questionId: 'q-skip', choiceId: 'wait', text: 'Bob Tully is on call.' });
    expect(answeredEvent(asked, { v: 1, key: 'k', kind: 'choice', prompt: asked.prompt, selected: [] } as never)).toBeNull();
    const s = await space(0);
    await s.spaces.append(s.id, { by: s.agent, event: { type: 'question.asked', ...asked } });
    const open = await s.read(s.id);
    const askedEvent = open.events.at(-1)!;
    // Open (not yet answered), the card is offered; without a card (a damaged space) it is read-only.
    expect(partsOf(askedEvent, open.state, () => 'card')[0]).toMatchObject({ question: { state: 'open', card: 'card' } });
    expect(partsOf(askedEvent, open.state)[0]).toMatchObject({ question: { state: 'asked' } });
    await s.spaces.append(s.id, { by: await s.spaces.actor({ kind: 'person', name: 'You' }), event });
    const answered = await s.read(s.id);
    expect(partsOf(askedEvent, answered.state, () => 'card')[0]).toMatchObject({ kind: 'question', question: { state: 'answered', answer: 'Wait for the batch. Bob Tully is on call.' } });
  });
});
