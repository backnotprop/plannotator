/**
 * What a card says about its agent. What regresses: a card that says an agent has it when none does, one that calls an
 * agent ended because a list was cut short or its computer sleeps, or a give that failed and shows nothing.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboxAgent, InboxAgentsGroup, InboxCardWire, InboxListRow } from '@plannotator/core/inbox-types';
import { InboxStore } from '../../shared/inbox/store';
import { agentRests, cardAgents, cardHolder, cardState, stateRank } from './cardState';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const PERSON = { kind: 'person' } as const;
const CLAUDE = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' } as const;
const card = (over: Partial<InboxCardWire> = {}) =>
  ({ id: 'crd_1', title: 'x', column: 'in_progress', agent: CLAUDE, created_by: CLAUDE, heard_by: PERSON, heard_at: ago(60_000), moved_at: ago(60_000), moved_by: PERSON, said: null, you: null, threads: ['msg_1'], sent: { at: ago(60_000), to: CLAUDE, thread_id: 'msg_1' }, prs: [], refs: [], ...over }) as unknown as InboxCardWire;
const agent = (over: Partial<InboxAgent> = {}) => ({ id: 'agt', session: 'ses_a', host: 'claude-code', state: 'working', live: true, ...over }) as InboxAgent;
/** As the server lists them: this computer's group names it too, linked or not. */
const group = (agents: InboxAgent[], total = agents.length, machine = 'ibx_self', cards_ended?: string[]) => ({ agents, total, machine, cards_ended }) as InboxAgentsGroup;
const state = (one: InboxCardWire, groups: InboxAgentsGroup[] | null, more: { row?: Partial<InboxListRow>; asleep?: boolean; why?: string | null; idle?: boolean } = {}) =>
  cardState(one, {
    rowOf: () => (more.row ?? null) as InboxListRow | null,
    agents: cardAgents(groups, 'ibx_self'),
    give: more.why === undefined ? undefined : { to: { session: 'ses_a', host: 'claude-code', name: null }, machine: null, why: more.why },
    now: NOW,
    asleep: !!more.asleep,
    resting: () => !!more.idle,
  })?.kind;

test('given and not picked up, picked up, asking, ended', () => {
  expect(state(card(), [group([agent()])])).toBe('waiting');
  expect(state(card(), [group([agent()])], { row: { delivery: { state: 'delivered' } } as never })).toBe('working');
  expect(state(card({ said: 'Halfway' }), [group([agent()])], { row: { section: 'waiting', latest_preview: 'Which month?' } as never })).toBe('needs');
  expect(state(card({ said: 'Halfway' }), [group([agent({ state: 'ended' })], 1, 'ibx_self', ['ses_a'])])).toBe('ended');
  expect(state(card({ said: 'Halfway' }), [group([], 0, 'ibx_self', ['ses_a'])])).toBe('ended');
  expect(state({ ...card({ said: 'Halfway' }), machine: 'ibx_far' }, [group([]), group([], 0, 'ibx_far', ['ses_a'])])).toBe('ended');
});

test('In progress: what waits on the person, then stopped, then no agent; an ended one keeps its place', () => {
  const rank = [{ kind: 'needs', text: 'x', thread: null }, { kind: 'unsent', why: null }, { kind: 'stopped', name: 'Codex', you: true }, { kind: 'none' }, { kind: 'ended', at: null }, { kind: 'working', atWork: true, resting: false }].map((one) => stateRank(one as Parameters<typeof stateRank>[0]));
  expect(rank).toEqual([0, 0, 1, 2, 3, 3]);
});

/** The person pressed Stop on the session the Inbox runs for it: listed idle, since a reply starts it again. */
const STOPPED = agent({ state: 'idle', launch: { id: 'lch_1', thread_id: 'msg_1', started: true, run: 'stopped', stopped: 'you', scratch: null } });

test('its session stopped: nobody works on it, until a reply starts it again', () => {
  const taken = card({ picked_up: true });
  expect(state(taken, [group([STOPPED])])).toBe('stopped');
  expect(state(card({ picked_up: false }), [group([STOPPED])])).toBe('waiting');
  // An idle session after an Inbox restart, or one that may still be running: `run` alone says stopped.
  expect(state(taken, [group([{ ...STOPPED, launch: { ...STOPPED.launch!, stopped: undefined } }])])).toBe('working');
  expect(state(taken, [group([{ ...STOPPED, state: 'working', launch: { ...STOPPED.launch!, run: 'working', stopped: undefined } }])])).toBe('working');
});

test('never ended on a guess: the list not read, cut short, or its computer asleep', () => {
  const said = card({ said: 'Halfway' });
  expect(state(said, null)).toBe('working');
  expect(state(said, [group([agent({ session: 'ses_b' })], 41)])).toBe('working');
  expect(state({ ...said, machine: 'ibx_far' }, [group([]), group([], 0, 'ibx_far', ['ses_a'])], { asleep: true })).toBe('working');
});

test('its computer has it no more and does not say it ended (heard only through its tools): not ended, not at work, and it can be given on', () => {
  for (const listed of [[], [agent({ state: 'ended' })]])
    for (const machine of [undefined, 'ibx_far']) {
      const one = { ...card({ said: 'Halfway' }), machine } as InboxCardWire;
      const facts = { rowOf: () => null, agents: cardAgents([group([]), group(listed, listed.length, machine ?? 'ibx_self')], 'ibx_self'), give: undefined, now: NOW, asleep: false, resting: () => false };
      expect(cardState(one, facts)).toEqual({ kind: 'working', atWork: false, resting: true });
    }
});

test('on a linked computer: idle is at rest only when that computer can say its turns are not known, and does not', () => {
  const rests = (over: Partial<InboxAgent>, marks: string[]) => agentRests({ ...card(), machine: 'ibx_far' }, agent({ state: 'idle', ...over }), 'ses_a', new Set(), () => marks);
  expect([rests({}, ['agent-read']), rests({ turns_unknown: true }, ['agent-read']), rests({}, [])]).toEqual([true, false, false]);
});

test('no agent has it: said only in In progress, and a send that failed or was never finished says so', () => {
  const mine = card({ agent: null, sent: null, created_by: PERSON });
  expect(state(mine, [])).toBe('none');
  expect(state({ ...mine, column: 'todo' }, [])).toBeUndefined();
  const route = (at: string) => ({ ...mine, column: 'todo', route: { key: 'k', at, to: { session: 'ses_a', host: 'claude-code', name: null } } }) as InboxCardWire;
  expect(state(route(ago(2_000)), [])).toBe('giving');
  expect(state(route(ago(60_000)), [])).toBe('unsent');
  expect(state(mine, [], { why: 'The connection dropped.' })).toBe('unsent');
});

describe('given on to one that ended before taking it: the failed give shows until the first agent writes on the card again', () => {
  const roots: string[] = [];
  afterEach(() => roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const AGENTS = { idle: agent({ state: 'idle' }), working: agent(), ended: agent({ state: 'ended' }) };
  type Column = 'todo' | 'in_progress' | 'in_review';
  function stateAfter(column: Column, as: keyof typeof AGENTS, wrote: 'before' | 'after') {
    const dir = mkdtempSync(join(tmpdir(), 'plannotator-card-state-'));
    roots.push(dir);
    const store = InboxStore.open(dir);
    const live = new Set(['ses_a', 'ses_b']);
    store.setDeliveryPresence({ connection: () => null, askerLive: (session) => live.has(session) });
    const project_id = store.ensureProject({ name: 'app', root: '/work/app' }).id;
    const { id } = store.createCard({ project_id, by: PERSON, title: 'x', column: 'todo' }).card;
    const start = (session: string, key: string) => store.startPersonThread({ project_id, body: 'Do it.', to: { host: 'claude-code', session }, idempotency_key: key }).message;
    const first = store.sendCard(id, { thread_id: start('ses_a', 'k1').id }).sent!;
    store.recordDelivery(first.thread_id, { host: 'claude-code', session: 'ses_a' });
    store.updateCard(id, { by: CLAUDE, say: 'Halfway' });
    if (column === 'in_review') store.updateCard(id, { by: CLAUDE, column, you: 'Merge it' });
    if (column === 'todo') store.updateCard(id, { by: PERSON, column });
    const { key } = store.setCardRoute(id, { to: { session: 'ses_b', host: 'claude-code', name: null }, sent: first.at, picked_up: true }, PERSON).route!;
    store.cardGiven({ id, key }, start('ses_b', `card-start:${key}`));
    live.delete('ses_b');
    expect(store.returnUnsentCards(() => null)).toBe(1);
    // The person's own edit is not the agent's word.
    store.updateCard(id, { by: PERSON, title: 'y' });
    if (wrote === 'after') store.updateCard(id, { by: CLAUDE, say: 'Tests next' });
    const now = store.cardWire(store.card(id)!);
    expect(now).toMatchObject({ column, agent: { session: 'ses_a' } });
    return state(now, [group([AGENTS[as]], 1, 'ibx_self', as === 'ended' ? ['ses_a'] : [])], { idle: as === 'idle' });
  }
  const AFTER = { todo: { idle: 'working', working: 'working', ended: undefined }, in_progress: { idle: 'working', working: 'working', ended: 'ended' }, in_review: { idle: 'needs', working: 'needs', ended: 'needs' } } as const;
  for (const column of ['todo', 'in_progress', 'in_review'] as const) {
    for (const as of ['idle', 'working', 'ended'] as const) {
      test(`${column}, ${as}, wrote before`, () => expect(stateAfter(column, as, 'before')).toBe('unsent'));
      test(`${column}, ${as}, wrote after`, () => expect(stateAfter(column, as, 'after')).toBe(AFTER[column][as]));
    }
  }
});

/**
 * One table for a card that A has and the person gives on to B, whose session then ends. `before`, `since`: what A did
 * before that give, and between it and B's end; `after`: once the card was back; `stopped`: then the person stops A. A question since the give
 * waits on the person and shows; a word does not hide that the give failed.
 */
type Did = '-' | 'word' | 'asks';
type Row = { before: Did | 'nobody'; since?: Did; b?: Did | 'moves, older Inbox' | 'word, older Inbox'; c?: Did; after?: Did; stopped?: true; has: 'A' | 'B' | null; shows: string };
const TABLE: Row[] = [
  { before: 'nobody', has: null, shows: 'unsent' },
  { before: 'word', has: 'A', shows: 'unsent' },
  { before: 'asks', has: 'A', shows: 'unsent' },
  { before: 'word', after: 'word', has: 'A', shows: 'working' },
  { before: 'word', after: 'word', stopped: true, has: 'A', shows: 'stopped' },
  { before: 'word', after: 'asks', stopped: true, has: 'A', shows: 'needs' },
  { before: 'word', stopped: true, has: 'A', shows: 'unsent' },
  { before: 'word', after: 'asks', has: 'A', shows: 'needs' },
  { before: 'asks', after: 'word', has: 'A', shows: 'needs' },
  { before: 'word', since: 'word', has: 'A', shows: 'unsent' },
  { before: 'word', since: 'asks', has: 'A', shows: 'needs' },
  { before: 'asks', since: 'word', has: 'A', shows: 'unsent' },
  { before: 'asks', since: 'asks', has: 'A', shows: 'needs' },
  { before: 'word', c: 'word', has: 'A', shows: 'unsent' },
  { before: 'asks', c: 'word', has: 'A', shows: 'unsent' },
  { before: 'word', c: 'asks', has: 'A', shows: 'unsent' },
  { before: 'word', since: 'word', c: 'word', has: 'A', shows: 'unsent' },
  { before: 'word', since: 'asks', c: 'word', has: 'A', shows: 'needs' },
  { before: 'word', b: 'word', has: 'B', shows: 'ended' },
  { before: 'word', b: 'asks', has: 'B', shows: 'needs' },
  { before: 'word', since: 'word', b: 'word', has: 'B', shows: 'ended' },
  { before: 'word', b: 'word, older Inbox', has: 'B', shows: 'ended' },
  { before: 'word', b: 'moves, older Inbox', has: 'B', shows: 'ended' },
];
const rowName = (row: Row) => `A before: ${row.before} | A since: ${row.since ?? '-'} | B: ${row.b ?? '-'} | another: ${row.c ?? '-'} | A after: ${row.after ?? '-'}${row.stopped ? ', stopped' : ''}`;

test('a card given on to an agent that ends: who has it and what the Board shows, row by row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-card-table-'));
  try {
    const wrong = TABLE.flatMap((row, n) => {
      const store = InboxStore.open(join(dir, String(n)));
      const live = new Set(['ses_a', 'ses_b']);
      store.setDeliveryPresence({ connection: () => null, askerLive: (session) => live.has(session) });
      const project_id = store.ensureProject({ name: 'app', root: '/work/app' }).id;
      const { id } = store.createCard({ project_id, by: PERSON, title: 'x', column: 'todo' }).card;
      const start = (session: string, key: string) => store.startPersonThread({ project_id, body: 'Do it.', to: { host: 'claude-code', session }, idempotency_key: key }).message;
      const does = (session: string, did: Did | undefined, text: string) => {
        const by = { ...CLAUDE, session };
        if (did === 'word') store.updateCard(id, { by, say: text });
        if (did === 'asks') store.updateCard(id, { by, column: 'in_review', you: text });
      };
      if (row.before !== 'nobody') {
        store.recordDelivery(store.sendCard(id, { thread_id: start('ses_a', 'k1').id }).sent!.thread_id, { host: 'claude-code', session: 'ses_a' });
        does('ses_a', row.before, 'before');
      }
      const had = store.card(id)!.sent;
      const { key } = store.setCardRoute(id, { to: { session: 'ses_b', host: 'claude-code', name: null }, ...(had ? { sent: had.at } : {}) }, PERSON).route!;
      store.cardGiven({ id, key }, start('ses_b', `card-start:${key}`));
      does('ses_a', row.since, 'since');
      does('ses_c', row.c, 'another');
      if (row.b === 'word' || row.b === 'asks') does('ses_b', row.b, 'B');
      else if (row.b) {
        const card = store.card(id)!;
        const { spoken: _spoken, ...sent } = card.sent!;
        const late = new Date(Date.parse(sent.at) + 1).toISOString();
        const did = row.b.startsWith('word') ? { said: 'B' } : { moved_by: { ...CLAUDE, session: 'ses_b' }, moved_at: late };
        (store as unknown as { cards: { set(id: string, card: InboxCardWire): void } }).cards.set(id, { ...card, sent, heard_by: PERSON, heard_at: late, ...did });
      }
      store.updateCard(id, { by: PERSON, title: 'y' });
      live.delete('ses_b');
      store.returnUnsentCards(() => null);
      does('ses_a', row.after, 'after');
      const card = store.cardWire(store.card(id)!);
      const has = card.sent ? { ses_a: 'A', ses_b: 'B' }[card.sent.to.kind === 'agent' ? card.sent.to.session! : ''] : null;
      const shows = state(card, [group([row.stopped ? STOPPED : agent(), agent({ id: 'b', session: 'ses_b', state: 'ended' })], 2, 'ibx_self', ['ses_b'])]);
      return has === row.has && shows === row.shows ? [] : [`${rowName(row)}: ${row.has ?? 'nobody'} has it, "${row.shows}"; was ${has ?? 'nobody'}, "${shows}"`];
    });
    expect(wrong).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('what the card’s own Inbox says of the pickup stands, over its thread’s row and in Todo as in In progress', () => {
  const row = { delivery: { state: 'delivered' }, run: 'working' } as never;
  expect(state(card({ picked_up: false }), [group([agent()])], { row })).toBe('waiting');
  expect(state(card({ picked_up: true }), [group([agent()])])).toBe('working');
  const todo = (over: Partial<InboxCardWire>) => card({ column: 'todo', moved_at: ago(1_000), ...over });
  expect(state(todo({ picked_up: true }), [group([agent()])])).toBe('working');
  expect(state(todo({ picked_up: false }), [group([agent()])])).toBe('waiting');
  // It ended: nobody works on it, and Todo is where it stands.
  expect(state(todo({ picked_up: true }), [group([], 0, 'ibx_self', ['ses_a'])])).toBeUndefined();
  expect(cardHolder(todo({}))?.session).toBe('ses_a');
});
