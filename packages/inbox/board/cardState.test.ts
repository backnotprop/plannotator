/**
 * What a card says about its agent. What regresses: a card that says an agent has it when none does, one that calls an
 * agent ended because a list was cut short or its computer sleeps, or a give that failed and shows nothing.
 */
import { expect, test } from 'bun:test';
import type { InboxAgent, InboxAgentsGroup, InboxCardWire, InboxListRow } from '@plannotator/core/inbox-types';
import { cardAgents, cardHolder, cardState } from './cardState';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const PERSON = { kind: 'person' } as const;
const CLAUDE = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' } as const;
const card = (over: Partial<InboxCardWire> = {}) =>
  ({ id: 'crd_1', title: 'x', column: 'in_progress', agent: CLAUDE, created_by: CLAUDE, heard_by: PERSON, heard_at: ago(60_000), moved_at: ago(60_000), moved_by: PERSON, said: null, you: null, threads: ['msg_1'], sent: { at: ago(60_000), to: CLAUDE, thread_id: 'msg_1' }, prs: [], refs: [], ...over }) as unknown as InboxCardWire;
const agent = (over: Partial<InboxAgent> = {}) => ({ id: 'agt', session: 'ses_a', host: 'claude-code', state: 'working', live: true, ...over }) as InboxAgent;
const group = (agents: InboxAgent[], total = agents.length, machine?: string) => ({ agents, total, ...(machine ? { machine } : {}) }) as InboxAgentsGroup;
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
  expect(state(card({ said: 'Halfway' }), [group([agent({ state: 'ended' })])])).toBe('ended');
  expect(state(card({ said: 'Halfway' }), [group([])])).toBe('ended');
});

test('never ended on a guess: the list not read, cut short, or its computer asleep', () => {
  const said = card({ said: 'Halfway' });
  expect(state(said, null)).toBe('working');
  expect(state(said, [group([agent({ session: 'ses_b' })], 41)])).toBe('working');
  expect(state({ ...said, machine: 'ibx_far' }, [group([]), group([], 0, 'ibx_far')], { asleep: true })).toBe('working');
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

test('given on to one that never took it: the first agent, still at work, comes first', () => {
  const unsent = { at: ago(1_000), to: { session: 'ses_b', host: 'codex', name: null }, thread_id: 'msg_2', why: null };
  const back = card({ picked_up: true, unsent } as never);
  expect(state(back, [group([agent()])])).toBe('working');
  expect(state(back, [group([agent()])], { row: { section: 'waiting', latest_preview: 'Which month?' } as never })).toBe('needs');
  expect(state(back, [group([])])).toBe('unsent');
  expect(state(card({ column: 'todo', sent: null, unsent } as never), [group([agent()])])).toBe('unsent');
});

test('what the card’s own Inbox says of the pickup stands, over its thread’s row and in Todo as in In progress', () => {
  const row = { delivery: { state: 'delivered' }, run: 'working' } as never;
  expect(state(card({ picked_up: false }), [group([agent()])], { row })).toBe('waiting');
  expect(state(card({ picked_up: true }), [group([agent()])])).toBe('working');
  const todo = (over: Partial<InboxCardWire>) => card({ column: 'todo', moved_at: ago(1_000), ...over });
  expect(state(todo({ picked_up: true }), [group([agent()])])).toBe('working');
  expect(state(todo({ picked_up: false }), [group([agent()])])).toBe('waiting');
  // It ended: nobody works on it, and Todo is where it stands.
  expect(state(todo({ picked_up: true }), [group([])])).toBeUndefined();
  expect(cardHolder(todo({}))?.session).toBe('ses_a');
});
