/**
 * A reply's "Start a new one" session before it started, in the real ThreadPane over a mocked fetch
 * (replyStartNew.fixture.tsx). What this catches: a session still starting, or whose start failed, counted as one of
 * the thread's (its joined tag still holds the launch's placeholder, core's `inboxUnstartedJoin`): the header's
 * "3 sessions", an ended row for it in the reply's To list, and the real rows named apart from it by folder
 * ("Claude Code (harbor)"); the same once it started but has not connected (its run line still starting); once it
 * connected, it not counted.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxRun } from '@plannotator/core/inbox-types';
import { M1, PROJECT, TWO_AGENTS, hasDom, installStartNewWorld, openList, openThread, q, until, world } from './replyStartNew.fixture';

installStartNewWorld();

const JOINED = 'msg_01M4H8BBBBBBBBBBBBBBBBBBBB';
const LAUNCH = 'lch_01M4H8CCCCCCCCCCCCCCCCCCCC';
const AT = '2026-11-01T10:50:00.000Z';

/** A reply to Pi whose "Start a new one" starts one more Claude Code: `session` its joined tag's (the placeholder until it started). */
function joinedReply(session: string): InboxMessageWire {
  const started = !session.startsWith('launch:');
  return {
    id: JOINED, project_id: PROJECT.id, thread_id: M1, reply_to: M1, author: { kind: 'person' }, subject: null, body: 'Take the dead-letter page.', created_at: AT, resolved_at: null, idempotency_key: 'k1', wakes: true,
    to: { host: 'pi', session: 'ses_pi' }, delivery: { state: 'delivered', host: 'pi', session: 'ses_pi', at: AT },
    tags: [{ host: 'claude-code', session, wakes: true, joined: true }],
    launch: { id: LAUNCH, agent: 'claude-code', joins: true, folder: PROJECT.root, session_ref: started ? 'ref' : null, started_at: AT, ...(started ? { session } : {}) },
  } as unknown as InboxMessageWire;
}
const runOf = (state: 'starting' | 'failed') => ({ launch_id: LAUNCH, agent: 'claude-code', state, since: '2026-11-01T10:50:01.000Z', project: 'harbor', cause: null }) as unknown as InboxRun;
const sessionsCount = () => q('[data-thread-sessions]')?.getAttribute('data-thread-sessions') ?? null;
const rowName = (session: string) => q(`[data-recipient-list] [data-recipient-row="${session}"] .ib-rpick-l`)?.textContent ?? null;

for (const state of ['starting', 'failed'] as const) {
  test.skipIf(!hasDom)(`a joined session that ${state === 'starting' ? 'is still starting' : 'did not start'} is no thread session: not counted, no To row, no folder on the real rows`, async () => {
    world.thread = () => ({ ...TWO_AGENTS(), messages: [...TWO_AGENTS().messages, joinedReply(`launch:${LAUNCH}`)], joined_runs: { [JOINED]: runOf(state) } });
    await openThread(false);
    await until(() => q(`[data-joined-run="${JOINED}"]`) !== null, 'the joined line');
    expect(sessionsCount()).toBe('2');
    await openList();
    await until(() => rowName('ses_claude') !== null, 'the To rows');
    expect(q(`[data-recipient-row="launch:${LAUNCH}"]`)).toBeNull();
    expect(rowName('ses_claude')).toBe('Claude Code');
    expect(rowName('ses_pi')).toBe('Pi');
  });
}

test.skipIf(!hasDom)('started but not connected yet (its run line still starting): still no thread session and no To row', async () => {
  world.thread = () => ({ ...TWO_AGENTS(), messages: [...TWO_AGENTS().messages, joinedReply('ses_new')], joined_runs: { [JOINED]: runOf('starting') } });
  await openThread(false);
  await until(() => q(`[data-joined-run="${JOINED}"]`) !== null, 'the joined line');
  expect(sessionsCount()).toBe('2');
  await openList();
  await until(() => rowName('ses_claude') !== null, 'the To rows');
  expect(q('[data-recipient-list] [data-recipient-row="ses_new"]')).toBeNull();
});

test.skipIf(!hasDom)('once it started, it is one of the thread\'s sessions and has its To row', async () => {
  world.thread = () => ({ ...TWO_AGENTS(), messages: [...TWO_AGENTS().messages, joinedReply('ses_new')] });
  await openThread(false);
  await until(() => sessionsCount() !== null, 'the sessions');
  expect(sessionsCount()).toBe('3');
  await openList();
  await until(() => q('[data-recipient-list] [data-recipient-row="ses_new"]') !== null, 'its row');
});