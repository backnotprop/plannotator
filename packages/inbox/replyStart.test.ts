/**
 * The reply box's start row (thread/replyStart.ts): which agent and folder a new session for an ended session's reply
 * would start with. The failures this catches: a row where the machine can start nothing (starting off, Windows, no
 * agent, the folder gone), another agent than the ended one while that one can start, a folder other than the ended
 * session's, and a start that forgets the machine's last model and effort.
 */
import { expect, test } from 'bun:test';
import type { InboxComposeLaunch, InboxMessageWire, InboxSuperEventMeta, InboxThread } from '@plannotator/core/inbox-types';
import type { AskingSession } from './components/ReplyRoute';
import { eventStartOf, isStartRow, replyStartOf, replyStartsOf, savedResumeThere } from './thread/replyStart';

const thread = { thread_id: 'm1', project: { id: 'prj_ledger', key: 'ledger', name: 'ledger', root: '/work/ledger', created_at: '' }, subject: null, thread_name: null, resolved_at: null, messages: [] } as InboxThread;
const asking = (host: string, fromRoot?: string): AskingSession => ({
  session: 'ses_asker',
  host,
  name: 'Claude Code',
  message: { id: 'm1', author: { kind: 'agent', host, session: 'ses_asker' }, ...(fromRoot ? { from_project: { name: 'billing', root: fromRoot } } : {}) } as InboxMessageWire,
});
const block = (over: Partial<InboxComposeLaunch> = {}): InboxComposeLaunch => ({
  agents: [
    { agent: 'pi', name: 'Pi' },
    { agent: 'claude-code', name: 'Claude Code', choices: { models: ['opus'], efforts: ['high'], effort_word: 'Effort', last: { model: 'opus', effort: 'high' } } },
  ],
  projects: [
    { id: 'prj_ledger', name: 'ledger', root: '/work/ledger', exists: true },
    { id: 'prj_billing', name: 'billing', root: '/work/billing', exists: true },
  ],
  ...over,
});

test('the ended agent itself, in the thread\'s project, with the machine\'s last model and effort', () => {
  const start = replyStartOf(block(), thread, asking('claude-code'))!;
  expect(start.row).toMatchObject({ session: 'new:claude-code', host: 'claude-code', label: 'New Claude Code session', state: 'live', start: { project: 'ledger', asleep: false } });
  expect(start.to).toEqual({ launch: { agent: 'claude-code', project_id: 'prj_ledger', model: 'opus', effort: 'high' } });
  expect(isStartRow(start.row.session)).toBe(true);
  expect(isStartRow('ses_asker')).toBe(false);
});

test('the ended session worked in another folder: that folder', () => {
  expect(replyStartOf(block(), thread, asking('claude-code', '/work/billing'))!.to.launch.project_id).toBe('prj_billing');
});

test('an agent the machine cannot start (Qwen Code): the first one it can', () => {
  expect(replyStartOf(block(), thread, asking('qwen-code'))!.row.label).toBe('New Pi session');
});

test('no row: no block (starting off, Windows), no agent to start, the folder gone, or nothing ended', () => {
  expect(replyStartOf(undefined, thread, asking('claude-code'))).toBeNull();
  expect(replyStartOf(block({ agents: [] }), thread, asking('claude-code'))).toBeNull();
  expect(replyStartOf(block({ projects: [{ id: 'prj_ledger', name: 'ledger', root: '/work/ledger', exists: false }] }), thread, asking('claude-code'))).toBeNull();
  expect(replyStartOf(block(), thread, null)).toBeNull();
});

test('the thread\'s machine is away: the row says it starts when it is back', () => {
  expect(replyStartOf(block(), thread, asking('claude-code'), true)!.row.start).toEqual({ project: 'ledger', asleep: true });
});

test('the saved line offers Resume only for an agent that adopts the ended session there, in one of its projects', () => {
  const adopting = block({ agents: [{ agent: 'opencode', name: 'OpenCode', adopts: true }, { agent: 'claude-code', name: 'Claude Code' }] });
  expect(savedResumeThere(adopting, thread, asking('opencode'))).toBe(true);
  // Claude Code there doesn't adopt; a session of an agent the machine lacks has no Resume (never another agent's).
  expect(savedResumeThere(adopting, thread, asking('claude-code'))).toBe(false);
  expect(savedResumeThere(adopting, thread, asking('pi'))).toBe(false);
  expect(savedResumeThere(undefined, thread, asking('opencode'))).toBe(false);
  // The folder is not a project there any more: no Resume.
  expect(savedResumeThere({ ...adopting, projects: [{ id: 'prj_ledger', name: 'ledger', root: '/work/ledger', exists: false }] }, thread, asking('opencode'))).toBe(false);
  // The reply list never has a Resume row: only the ended session's start row.
  expect(replyStartsOf(adopting, thread, asking('opencode')).start!.row.session).toBe('new:opencode');
});

// A super thread's event has no session to get the reply. The failures these catch: an agent started in a folder that
// is not the event's repository, another project guessed, and a row from an Inbox that would refuse it.
const eventThread = { ...thread, project: { id: 'prj_super', key: 'super', name: 'Super threads', root: '/data/inbox/super', created_at: '' } } as InboxThread;
const event = (key: string, url?: string): InboxSuperEventMeta => ({ super_id: 'sch_1', source: 'github', key, grouping: 'per_item', ...(url ? { url } : {}) });
const feedBlock = (over: Partial<InboxComposeLaunch> = {}) => block({ repos: { 'github.com/acme/billing': ['prj_billing'] }, ...over });

test("a super thread's event: the first agent that machine can start, in the project on the event's repository", () => {
  for (const at of [event('gh:acme/billing#42'), event('gh:acme/billing@3f2a'), event('gh:acme/billing:n:9'), event('composio:x', 'https://github.com/Acme/Billing/pull/42')]) {
    const start = eventStartOf(feedBlock(), eventThread, at)!;
    expect(start.row).toMatchObject({ label: 'New Pi session', start: { project: 'billing', asleep: false } });
    expect(start.to).toEqual({ launch: { agent: 'pi', project_id: 'prj_billing' } });
  }
});

test("a super thread's event with no project on its repository: a new scratch folder, never another project", () => {
  const gone = feedBlock({ projects: [{ id: 'prj_billing', name: 'billing', root: '/work/billing', exists: false }] });
  for (const start of [eventStartOf(feedBlock(), eventThread, event('gh:acme/billing-web#42')), eventStartOf(feedBlock(), eventThread, event('digest:7')), eventStartOf(gone, eventThread, event('gh:acme/billing#42'))]) {
    expect(start!.row.start).toEqual({ project: 'scratch', asleep: false });
    expect(start!.to).toEqual({ launch: { agent: 'pi', scratch: true } });
  }
});

test("a super thread filed in a project: its own folder, unless another project is on the event's repository", () => {
  expect(eventStartOf(feedBlock(), thread, event('digest:7'))!.to.launch.project_id).toBe('prj_ledger');
  expect(eventStartOf(feedBlock(), thread, event('gh:acme/billing#42'))!.to.launch.project_id).toBe('prj_billing');
});

test("no row for a super thread's event: starting off, no agent, remotes unread or an older Inbox (no `repos`), or no event", () => {
  const at = event('gh:acme/billing#42');
  expect(eventStartOf(null, eventThread, at)).toBeNull();
  expect(eventStartOf(feedBlock({ agents: [] }), eventThread, at)).toBeNull();
  expect(eventStartOf(block(), eventThread, at)).toBeNull();
  expect(eventStartOf(feedBlock(), eventThread, undefined)).toBeNull();
});
