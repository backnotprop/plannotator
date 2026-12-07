/**
 * New message names a running session as the sidebar does, name first (the owner's pick, 2026-12-07: "A · Name
 * first"; compose/sessionNames.tsx). What this catches: To's list or To's button naming a session by something other
 * than the sidebar's order (its own name, else its generated title, else the name of the thread it got first), the
 * agent leading a row that has a name, a cloud agent's name said twice, and a session with no name of any kind losing
 * today's words.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxAgentsGroup, InboxComposeProject } from '@plannotator/core/inbox-types';
import { composeGroups, type ComposeTarget } from './model';

const hasDom = typeof document !== 'undefined';
const { ToPicker } = (hasDom ? await import('./ToPicker') : {}) as typeof import('./ToPicker');
const { ToSessionWords, composeSessionName } = (hasDom ? await import('./sessionNames') : {}) as typeof import('./sessionNames');
const { setInboxAgents, withGivenNames } = (hasDom ? await import('../agentsList') : {}) as typeof import('../agentsList');

const PROJECT = { id: 'prj_h', name: 'harbor', root: '/home/charlie/projects/harbor' };
const CLOUD = 'cloud.0123456789ab';
const live = (session: string, host: string, label?: string) => ({ session, host, started_at: '2026-12-07T09:40:00.000Z', last_seen_at: '2026-12-07T10:00:00.000Z', busy: false, idle_since: null, last_thread: null, ...(label ? { label } : {}) });
const agent = (session: string, over: Partial<InboxAgent> = {}): InboxAgent => ({
  id: session,
  session,
  host: 'claude-code',
  project: { id: PROJECT.id, name: PROJECT.name },
  state: 'idle',
  waiting: 0,
  live: true,
  started_at: '2026-12-07T09:40:00.000Z',
  last_seen_at: '2026-12-07T10:00:00.000Z',
  ...over,
});
const groups = (agents: InboxAgent[]): InboxAgentsGroup[] => [{ agents, total: agents.length, ended_today: 0 }];
const target = (session: string, host = 'claude-code', label?: string): ComposeTarget => ({ ...live(session, host, label), project: PROJECT });

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  setInboxAgents?.(null);
});

function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

test.skipIf(!hasDom)("a session's name in the sidebar's order: a name given in the Inbox, else its own or generated name (the sessions read's label), else its first thread's name; none of them, null", () => {
  const first = { id: 'thr_1', name: 'Berth scheduler' };
  // The sidebar's agents as the window draws them: a name given in the Inbox is the agent's label there.
  const read = withGivenNames(
    groups([agent('ses_given', { label: 'Old host name', first_thread: first }), agent('ses_own', { label: 'Berth scheduler fix', first_thread: first }), agent('ses_thread', { first_thread: first }), agent('ses_bare')]),
    new Map([['ses_given', 'Harbor lights']]),
  );
  expect(composeSessionName(target('ses_given', 'claude-code', 'Old host name'), read)).toBe('Harbor lights');
  // The sessions read's label is its own name, else its generated title (inbox-sessions.ts allLive): it outranks the thread.
  expect(composeSessionName(target('ses_own', 'claude-code', 'Berth scheduler fix'), read)).toBe('Berth scheduler fix');
  expect(composeSessionName(target('ses_thread'), read)).toBe('Berth scheduler');
  // Not in the sidebar's read (yet): the sessions read's name for it; nothing at all: no name.
  expect(composeSessionName(target('ses_new', 'claude-code', 'Docs sidebar'), read)).toBe('Docs sidebar');
  expect(composeSessionName(target('ses_bare'), read)).toBeNull();
  expect(composeSessionName(target('ses_new'), null)).toBeNull();
  // A session the sidebar lists under the id its conversation had before.
  expect(composeSessionName(target('ses_old'), groups([agent('ses_now', { continues: ['ses_old'], first_thread: { id: 'thr_2', name: 'Retry queue backoff' } })]))).toBe('Retry queue backoff');
});

test.skipIf(!hasDom)("To's list leads each named row with the sidebar's name, its agent and project muted after; a cloud agent says \"cloud agent\"; a row with no name is as before", () => {
  setInboxAgents(groups([agent('ses_a', { title: 'Tide window tests', first_thread: { id: 'thr_1', name: 'Harbor docs' } }), agent('ses_b', { first_thread: { id: 'thr_2', name: 'Berth scheduler' } })]));
  const projects: InboxComposeProject[] = [{ project: PROJECT, sessions: [live('ses_a', 'claude-code', 'Tide window tests'), live('ses_b', 'codex'), live('ses_plain', 'claude-code'), live(CLOUD, 'cloud-grok', 'Grok Bot')] }];
  render(<ToPicker groups={composeGroups(projects, null)} selected={null} home="/home/charlie" phone={false} onPick={() => {}} onClose={() => {}} />);
  const row = (session: string) => host!.querySelector<HTMLElement>(`[role="option"][data-compose-session="${session}"]`)!;
  const said = (session: string) => [row(session).querySelector('.ib-cp-oa')?.textContent, row(session).querySelector('.ib-cp-om, .ib-cp-op')?.textContent];
  expect(said('ses_a')).toEqual(['Tide window tests', 'Claude Code · harbor']);
  expect(said('ses_b')).toEqual(['Berth scheduler', 'Codex · harbor']);
  expect(said(CLOUD)).toEqual(['Grok Bot', 'cloud agent']);
  expect(row(CLOUD).textContent!.split('Grok Bot').length - 1).toBe(1);
  // No name of any kind: today's row, the agent first, then the project and its folder.
  expect(said('ses_plain')).toEqual(['Claude Code', 'harbor']);
  expect(row('ses_plain').querySelector('.ib-cp-of')?.textContent).toBe('~/projects/harbor');
  expect(row('ses_plain').hasAttribute('data-compose-named')).toBe(false);
});

test.skipIf(!hasDom)("To's button names a picked session first, then its project; with no name, its agent first as before", () => {
  render(
    <>
      <span data-to="named">
        <ToSessionWords target={target('ses_a', 'claude-code', 'Berth scheduler fix')} machine={null} />
      </span>
      <span data-to="plain">
        <ToSessionWords target={target('ses_plain')} machine={null} />
      </span>
    </>,
  );
  const to = (which: string) => host!.querySelector(`[data-to="${which}"]`)!;
  expect(to('named').querySelector('b')?.textContent).toBe('Berth scheduler fix');
  expect(to('named').querySelector('[data-compose-detail]')?.textContent).toBe('· harbor');
  expect(to('plain').querySelector('b')?.textContent).toBe('Claude Code');
  expect(to('plain').querySelector('[data-compose-detail]')?.textContent).toBe('· harbor');
});
