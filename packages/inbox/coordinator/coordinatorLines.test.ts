/** A done thread in the coordinator's list, from the rows the Inbox list has: under Working only while its agent works on it. */
import { expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { machinesModel } from '../machines';
import { coordinatorLinesOf } from './useCoordinatorLines';

const NOW = Date.parse('2026-12-14T10:30:00.000Z');
const at = (minute: number) => new Date(Date.parse('2026-12-14T10:00:00.000Z') + minute * 60_000).toISOString();
const row = (id: string, over: Record<string, unknown>) =>
  ({
    thread_id: id, thread_name: id, subject: id, project: { id: 'prj_1', name: 'api' }, section: 'quiet', unread: false, created_at: at(0), last_at: at(5), last_agent_at: at(5),
    author: { kind: 'agent', host: 'codex', session: 'ses_1', name: 'Codex' }, participants: [{ host: 'codex', session: 'ses_1', name: 'Codex' }], addressee: { host: 'codex', session: 'ses_1' },
    questions: { open: 0, prompt: null }, sent: null, run: null, resolved_at: null, waiting_since: null, ...over,
  }) as unknown as InboxListRow;
const coordinator = {
  id: 'coo_1', thread_id: 'msg_chat', name: null, created_at: at(0),
  managed: [{ thread_id: 'msg_a', how: 'started', from_message_id: null, added_at: at(0), done_at: at(6) }],
} as InboxCoordinator;
const groupOfA = (...rows: InboxListRow[]) =>
  coordinatorLinesOf(coordinator, { sections: [{ id: 'quiet', threads: rows }] as unknown as InboxListSection[], groups: null, machines: machinesModel(undefined), labels: new Map() }, NOW)[0]!.place.group;

test('the person writes to it again and its agent works: Working; the agent stops: Done', () => {
  const again = { last_at: at(20), sent: { at: at(20), checked_at: at(20) } };
  expect(groupOfA(row('msg_a', { ...again, run: 'working' }))).toBe('working');
  expect(groupOfA(row('msg_a', again))).toBe('done');
});

test('its agent is used again for another thread: it stays Done, though its session is busy', () => {
  const other = row('msg_b', { created_at: at(15), last_at: at(15), last_agent_at: null, sent: { at: at(15), checked_at: at(15) }, run: 'working' });
  expect(groupOfA(row('msg_a', { run: 'working' }), other)).toBe('done');
  // Then the person writes to the done one, which had the older activity.
  expect(groupOfA(row('msg_a', { run: 'working', last_at: at(20), sent: { at: at(20), checked_at: at(20) } }), other)).toBe('working');
  // Written, not taken yet: the agent is still on the other one.
  expect(groupOfA(row('msg_a', { run: 'working', last_at: at(20), sent: { at: at(20), checked_at: null } }), other)).toBe('done');
});

test('its agent is being started again for it: Working at once', () => {
  expect(groupOfA(row('msg_a', { run: 'starting', last_at: at(20), sent: { at: at(20), checked_at: null } }))).toBe('working');
});
