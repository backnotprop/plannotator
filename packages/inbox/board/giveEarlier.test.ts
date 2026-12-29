/**
 * What regresses: a second agent is told of an agent that never had the card, of itself, of the wrong one, or of a
 * thread it cannot open.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inboxCardMessageNotes, inboxCardStartBody, inboxCardStartTitle, inboxId, type InboxAuthor } from '@plannotator/core/inbox-types';
import { InboxStore } from '../../shared/inbox/store';
import { setLinkedMachines } from '../inboxUrl';
import type { CardAgent } from './cardRoute';
import { startEarlier } from './giveCard';

const PERSON: InboxAuthor = { kind: 'person' };
const HERE = inboxId('ibx');
const LAPTOP = inboxId('ibx');
const roots: string[] = [];
afterEach(() => {
  setLinkedMachines([]);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-give-earlier-'));
  roots.push(dir);
  let now = Date.parse('2026-12-23T12:00:00.000Z');
  const store = InboxStore.open(dir, { now: () => new Date((now += 1000)) });
  const project = store.ensureProject({ name: 'app', root: '/work/app' }).id;
  const { id } = store.createCard({ project_id: project, by: PERSON, title: 'Cap the retries', column: 'todo', notes: 'Three at most.' }).card;
  const wire = () => store.cardWire(store.card(id)!);
  /** The person gives it to `session`: the start message, and its thread. */
  const give = (session: string, host = 'claude-code', machine: string | null = null) => {
    const card = store.card(id)!;
    const { key } = store.setCardRoute(id, { to: { session, host, name: null }, ...(card.sent ? { sent: card.sent.at } : {}) }, PERSON).route!;
    const agent: CardAgent = { kind: 'session', session, host, name: null, project: null, machine };
    const body = inboxCardStartBody(wire(), startEarlier({ agent, self: HERE }, wire()));
    const thread = store.startPersonThread({ project_id: project, body, to: { host, session }, idempotency_key: `card-start:${key}` }).message;
    store.cardGiven({ id, key }, thread);
    return { body, thread: thread.id, has: () => store.recordDelivery(thread.id, { host, session }) };
  };
  const takeBack = () => store.unsendCard(id, store.card(id)!.sent!.at, PERSON);
  return { store, id, project, wire, give, takeBack };
}
const had = (name: string, thread: string) => `${name} had this card before you. Read its thread first (${thread}) and go on from what it did.`;

test('names the last agent that had the card: not one it was taken back from, and not the agent itself', () => {
  const w = world();
  w.give('ses_a');
  w.takeBack();
  const first = w.give('ses_b', 'codex');
  expect(first.body).not.toContain('before you');
  first.has();
  const again = w.give('ses_b', 'codex');
  expect(again.body).not.toContain('before you');
  again.has();
  const second = w.give('ses_c');
  expect(second.body).toBe(`Please start on “Cap the retries” (Board card ${w.id}).\n\n${had('Codex', again.thread)}\n\nThree at most.\n\nMove the card as the work goes.`);
  expect([inboxCardStartTitle(second.body), inboxCardMessageNotes(second.body)]).toEqual(['Cap the retries', 'Three at most.']);
  second.has();
  w.give('ses_d');
  w.takeBack();
  expect(w.give('ses_e').body).toContain(had('Claude Code', second.thread));
});

test('an agent whose start message was claimed by nobody alive, then left to nobody, did not have it', () => {
  const w = world();
  w.store.setDeliveryPresence({ connection: () => null, askerLive: () => false });
  const first = w.give('ses_a');
  w.store.handover.hand(w.store.message(first.thread)!, 'ses_a', 'poll');
  expect(w.give('ses_b').body).not.toContain('before you');
});

test('an agent that never got the card did not have it, though its thread is deleted since', () => {
  const w = world();
  w.store.deleteThread(w.give('ses_a').thread);
  expect(w.store.returnUnsentCards(() => null)).toBe(1);
  expect(w.give('ses_b').body).not.toContain('before you');
});

test('an agent with no thread for its card is named with no id', () => {
  const w = world();
  const by: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
  const { id } = w.store.createCard({ project_id: w.project, by, title: 'Slow endpoint', column: 'in_progress', say: 'Reading the log' }).card;
  w.store.setCardRoute(id, { to: { session: 'ses_b', host: 'codex', name: null } }, PERSON);
  const card = w.store.cardWire(w.store.card(id)!);
  const agent: CardAgent = { kind: 'session', session: 'ses_b', host: 'codex', name: null, project: null, machine: null };
  expect(inboxCardStartBody(card, startEarlier({ agent, self: HERE }, card))).toBe(`Please start on “Slow endpoint” (Board card ${id}).\n\nClaude Code had this card before you.\n\nMove the card as the work goes.`);
});

test('across computers the thread is named only where the second agent can read it, and the card takes it along', () => {
  const w = world();
  const first = w.give('ses_a');
  first.has();
  const laptop = { id: LAPTOP, name: 'Laptop', marks: ['agent-read'], both_ways: true, list_cursor: 1, state: 'online' };
  const line = (machine = laptop) => {
    setLinkedMachines([machine]);
    const agent: CardAgent = { kind: 'session', session: 'ses_far', host: 'codex', name: null, project: null, machine: LAPTOP };
    return inboxCardStartBody(there, startEarlier({ agent, self: HERE }, there)).split('\n\n')[1];
  };
  const routed = w.store.setCardRoute(w.id, { to: { session: 'ses_far', host: 'codex', name: null }, machine: LAPTOP, machine_name: 'Laptop', sent: w.store.card(w.id)!.sent!.at }, PERSON).route!;
  const far = world();
  const taken = far.store.takeCard({
    project_id: far.project, id: routed.card, title: 'Cap the retries', notes: null, refs: [], column: 'in_progress', route: { key: routed.key, to: routed.to },
    moved_from: { machine: HERE, machine_name: 'Studio', card: w.id, before: [], threads: [], earlier: { ...routed.earlier!, machine: HERE } },
  }).card;
  const there = { ...far.store.cardWire(taken), machine: LAPTOP };
  expect(line()).toBe(had('Claude Code', first.thread));
  for (const cannot of [{ both_ways: false }, { marks: [] }]) expect(line({ ...laptop, ...cannot })).toBe('Claude Code had this card before you.');
});
