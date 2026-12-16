/** Who carries the coordinator's name in its chat, and who keeps an author head. */
import { expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { threadSpeaker } from '../thread/speaker';
import { coordinatorChatSpeaker, speaksForCoordinator } from './coordinatorSpeaker';

const from = (session: string, host: string, over: Record<string, unknown> = {}, author: Record<string, unknown> = {}) =>
  ({ id: `msg_${session}`, author: { kind: 'agent', host, name: null, session, ...author }, body: '', ...over }) as unknown as InboxMessageWire;
const speakers = new Map([['ses_now', 'Harbor desk'], ['ses_before', 'Harbor desk']]);
const former = new Set(['ses_before']);
const nameOf = (m: InboxMessageWire) => coordinatorChatSpeaker(m, speakers, (names) => threadSpeaker(m, names?.get((m.author as { session: string }).session) ?? null, null));
const bare = (m: InboxMessageWire) => speaksForCoordinator(m, speakers, former);

test('its agent and the one before a switch carry its name; only its agent now draws no head', () => {
  const now = from('ses_now', 'claude-code');
  const before = from('ses_before', 'pi');
  expect([nameOf(now).name, bare(now)]).toEqual(['Harbor desk', true]);
  expect([nameOf(before).name, bare(before)]).toEqual(['Harbor desk', false]);
  // Its head still says which agent that was.
  expect(nameOf(before).kind).toBe('Pi');
});

test("a guest keeps its own name and head, its computer's name after it, even from a session that speaks elsewhere", () => {
  const guest = from('ses_guest', 'codex', { coordinator_guest: true }, { machine: 'ibx_far', machine_name: 'Laptop' });
  expect([nameOf(guest).name, bare(guest)]).toEqual(['Codex · Laptop', false]);
  const own = from('ses_now', 'claude-code', { coordinator_guest: true });
  expect([nameOf(own).name, bare(own)]).toEqual(['Claude Code', false]);
});
