/**
 * A coordinator's chat given to another agent, as the thread reads it (switchNotes.ts). What regresses if these fail:
 * the former agent stays among the thread's agents and its launch keeps the chat's Stop and Delete, so a press there
 * hits the wrong session; or a switch that moved nothing is drawn.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import { threadParticipants } from '../tags';
import { withoutUndrawnNotes } from './drawnMessages';
import { formerAgents, isOthersPrompt, launchedAtOf } from './switchNotes';

const PI = { host: 'pi', session: 'pi' };
const CLAUDE = { host: 'claude-code', session: 'claude' };
const launch = (id: string) => ({ id, agent: 'claude-code' });
const msg = (id: string, over: Record<string, unknown>) => ({ id, thread_id: 'root', created_at: '2026-12-14T10:00:00Z', body: '', ...over }) as unknown as InboxMessageWire;
const root = msg('root', { author: { kind: 'person' }, started_by_person: true, to: PI, launch: { ...launch('lch_pi'), agent: 'pi' } });
const said = (id: string, by: typeof PI) => msg(id, { author: { kind: 'agent', ...by } });
const note = (id: string, to: typeof PI, handoff: Record<string, unknown> | undefined, over: Record<string, unknown> = {}) =>
  msg(id, { author: { kind: 'person' }, to, coordinator_note: { coordinator: 'c', name: 'Release week', host: to.host, kind: 'switch' }, ...(handoff ? { handoff } : {}), ...over });
const moved = (from: typeof PI) => ({ from, at: '2026-12-14T10:05:00Z', settled_at: '2026-12-14T10:05:00Z' });
const agents = (messages: InboxMessageWire[]) => threadParticipants({ thread_id: 'root', messages } as unknown as InboxThread).map((p) => p.session);

test('while a new agent starts, and once cancelled: the chat keeps its agent and its launch, and nothing is drawn', () => {
  for (const handoff of [undefined, { from: null, at: 'x', undone_at: 'x' }]) {
    const all = [root, said('a', PI), note('s', CLAUDE, handoff, { launch: launch('lch_claude') })];
    const { messages } = withoutUndrawnNotes({ messages: all });
    expect(messages.map((m) => m.id)).toEqual(['root', 'a']);
    expect(agents(messages)).toEqual(['pi']);
    expect(launchedAtOf(messages)).toMatchObject({ launchedAt: root, switched: false });
  }
});

test('given to a new agent: its launch is the chat\'s, and the former agent is not in it', () => {
  const s = note('s', CLAUDE, moved(PI), { launch: launch('lch_claude') });
  const messages = [root, said('a', PI), s];
  expect(withoutUndrawnNotes({ messages }).messages).toHaveLength(3);
  expect(agents(messages)).toEqual(['claude']);
  expect(launchedAtOf(messages)).toMatchObject({ launchedAt: s, switched: true });
});

test('given to a running agent: no launch is the chat\'s, not the former agent\'s; given back, the first is its agent again', () => {
  const s = note('s', CLAUDE, moved(PI));
  expect(launchedAtOf([root, s]).launchedAt.launch).toBeUndefined();
  const back = [root, said('a', PI), s, said('b', CLAUDE), note('t', PI, moved(CLAUDE))];
  expect(launchedAtOf(back).launchedAt).toBe(root);
  expect([...formerAgents(back)]).toEqual(['claude']);
  expect(agents(back)).toEqual(['pi']);
});

test('a permission prompt the former agent asked is its own: never with the run line or terminal of the agent there now', () => {
  const prompt = msg('p', { author: { kind: 'agent', host: 'pi', session: 'perm:pi' } });
  const s = note('s', CLAUDE, moved(PI));
  expect(isOthersPrompt(prompt, launchedAtOf([root, prompt]).otherPrompts)).toBe(false);
  expect(isOthersPrompt(prompt, launchedAtOf([root, prompt, s]).otherPrompts)).toBe(true);
  expect(isOthersPrompt(prompt, launchedAtOf([root, prompt, s, note('t', PI, moved(CLAUDE))]).otherPrompts)).toBe(false);
});

test('its agent under a new session id: that one is in the chat, not the id the switch named', () => {
  const s = note('s', CLAUDE, { ...moved(PI), as: { host: 'claude-code', session: 'claude-2' } });
  expect(agents([root, said('a', PI), s, said('b', { host: 'claude-code', session: 'claude-2' })])).toEqual(['claude-2']);
});
