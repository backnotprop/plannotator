/**
 * The list row of a session begun on claude.ai (RowSlot.tsx). What regresses: two sessions in one repository reading
 * the same; a name the person gave not shown; the pairing's own private place shown as if it were a project.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { LeadLine } = (hasDom ? await import('./components/LeadLine') : {}) as typeof import('./components/LeadLine');
const { setInboxAgents } = await import('./agentsList');
const { lastStartedAgent } = await import('./cloud/cloudSessions');
const { setAgentNames } = await import('./agents/agentNames');

const PROJECT = { id: 'prj_env', name: 'Claude Code (Cloud)' };
const session = (id: string, label: string, cloud: InboxAgent['cloud_session']): InboxAgent => ({
  id,
  session: id,
  host: 'cloud-claude-session',
  label,
  cloud_session: cloud,
  project: PROJECT,
  state: 'idle',
  waiting: 0,
  live: true,
  started_at: '2026-12-03T09:00:00.000Z',
  last_seen_at: '2026-12-03T09:00:00.000Z',
});
const row = (id: string) => ({ thread_id: `thr_${id}`, subject: 'Login fix', project: PROJECT, author: { kind: 'agent', host: 'cloud-claude-session', session: id, name: null } }) as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  if (!hasDom) return;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  setInboxAgents(null);
  setAgentNames(new Map());
});

for (const picture of [true, false]) test.skipIf(!hasDom)(`${picture ? 'beside its picture' : 'with no picture'}: its thread, unless the row's own, then its repository; a given name first; a project start reads as any agent`, async () => {
  const environment = { id: 'cloud.eeeeeeeeeeee', name: PROJECT.name };
  const cloud = { environment, repo: 'acme/api', branch: 'main' };
  const one = { ...session('cloud.000000000001', 'acme/api · main', cloud), first_thread: { id: 't1', name: 'Login fix' } };
  const two = { ...session('cloud.000000000002', 'acme/api · main · 0002', cloud), first_thread: { id: 't2', name: 'Rate limits' } };
  const set = (...agents: InboxAgent[]) => setInboxAgents([{ agents, total: agents.length, ended_today: 0 }]);
  const draw = async (id: string) => {
    await act(async () => root!.render(<LeadLine row={row(id)} project={PROJECT.name} filtered={false} tip={false} picture={picture} />));
    await act(async () => {});
    return [...(host!.querySelector('[data-cloud-slot]')?.children ?? [])].map((el) => el.textContent);
  };
  set(one);
  expect(await draw(one.session)).toEqual(['acme/api']);
  // Its picture is the repository's, as its name is: every repository of one environment would look the same.
  if (picture) expect(host!.querySelector('.ib-rwho text')!.textContent).toBe('AI');
  await act(async () => set(one, two));
  expect(await draw(two.session)).toEqual(['Rate limits', 'acme/api']);
  await act(async () => setAgentNames(new Map([[one.id, 'Speedy']])));
  expect(await draw(one.session)).toEqual(['Speedy', 'acme/api']);
  await act(async () => set({ ...one, project: { id: PROJECT.id, name: 'harbor' } }));
  await draw(one.session);
  expect(host!.querySelector('[data-cloud-slot]')).toBeNull();
  if (picture) expect(host!.querySelector('.ib-p')!.textContent).toBe(PROJECT.name);
});

test('the agent started last: a cloud session counts from its start on; one begun on claude.ai that got a message does not', () => {
  const environment = { id: 'cloud.eeeeeeeeeeee', name: PROJECT.name };
  const begunThere = session('cloud.000000000001', 'acme/api', { environment, repo: 'acme/api' });
  const startedHere = { ...session('cloud.000000000002', 'harbor', { environment }), project: { id: 'prj_h', name: 'harbor' } };
  setInboxAgents([{ agents: [begunThere, startedHere], total: 2, ended_today: 0 }]);
  const pi = { created_at: '2026-12-03T09:00:00.000Z', run: null, addressee: { host: 'pi', session: 'ses_1' } };
  const to = (id: string) => ({ created_at: '2026-12-03T10:00:00.000Z', addressee: { host: 'cloud-claude-session', session: id } });
  expect(lastStartedAgent([pi, to(startedHere.session)])).toBe('claude-cloud');
  // Not listed until its first call.
  expect(lastStartedAgent([pi, to('cloud.eeeeeeeeeeee')])).toBe('claude-cloud');
  expect(lastStartedAgent([pi, to(begunThere.session)])).toBe('pi');
  setInboxAgents(null);
});
