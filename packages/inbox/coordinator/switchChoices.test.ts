/**
 * The running agents a coordinator's Agent menu offers (switchChoices.ts). What regresses if this fails: the menu offers
 * an agent the Inbox refuses (its own, another coordinator's, a cloud one), or lets one of its own workers be picked.
 */
import { expect, test } from 'bun:test';
import type { InboxComposeProject } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { runningChoices } from './switchChoices';

const session = (id: string, over: Record<string, unknown> = {}) => ({ session: id, host: 'claude-code', started_at: '', last_seen_at: '', busy: false, idle_since: null, last_thread: null, ...over });
const coordinator = (id: string, agent: string, holds: { thread_id: string; done_at?: string }[]) =>
  ({ id, thread_id: `chat_${id}`, chat_agent: { session: agent, host: 'pi' }, managed: holds.map((h) => ({ added_at: 'x', how: 'started', ...h })) }) as unknown as InboxCoordinator;

test('free agents can be picked, its own workers are named and cannot, the others are not offered', () => {
  const mine = coordinator('a', 'own', [{ thread_id: 'msg_worker' }, { thread_id: 'msg_done', done_at: '2026-12-14T10:00:00Z' }]);
  const other = coordinator('b', 'theirs', [{ thread_id: 'msg_theirs' }]);
  const at = (id: string) => ({ last_thread: { id, subject: null, at: '' } });
  const projects = [
    {
      project: { id: 'p', name: 'harbor', root: '/harbor' },
      sessions: [session('own'), session('theirs'), session('free', at('msg_else')), session('worker', at('msg_worker')), session('was-worker', at('msg_done')), session('their-worker', at('msg_theirs')), session('off', { inbox_off: true }), session('cloud', { host: 'cloud-grok' })],
    },
  ] as unknown as InboxComposeProject[];
  expect(runningChoices({ projects }, mine, [mine, other]).map((c) => [c.target.session, c.worksOn])).toEqual([
    ['free', null],
    ['worker', 'msg_worker'],
    ['was-worker', null],
  ]);
});
