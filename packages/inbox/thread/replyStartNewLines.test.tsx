/**
 * What a reply whose "Start a new one" is ticked or was sent says, in the real ThreadPane over a mocked fetch
 * (replyStartNew.fixture.tsx). What this catches: the closed box saying "2 agents" where Send also starts a session
 * (the pill names the new one by its row's name; a phone shows its "+" mark), or keeping that face once it is unticked;
 * a session still starting (its placeholder, or started but not connected yet), or whose start failed, read as one that exists: a "Queued …" line for it under the reply,
 * "You added" above it, "tagged" in its header (thread/joinedStart.ts); once it started, any of the three missing; and,
 * once it stopped, its "stopped" line kept under the old reply for good (JoinedRunLine.tsx).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxRun } from '@plannotator/core/inbox-types';
import { CLAUDE_AGENT, M1, PROJECT, TWO_AGENTS, click, hasDom, installStartNewWorld, launchOf, openList, openReply, openThread, q, settle, startRows, until, world } from './replyStartNew.fixture';

installStartNewWorld();

const face = () => q('[data-recipient-chip] .ib-rto-full')?.textContent ?? null;

test.skipIf(!hasDom)('ticked, the closed box names the new session beside the reply\'s recipient, never a count; unticked, it reads as before', async () => {
  world.launch = launchOf([CLAUDE_AGENT]);
  await openReply(false);
  expect(face()).toBe('Pi');
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  // The new one first: a cut ("…") takes the others' names, never its.
  expect(face()).toBe('New Claude Code session, Pi');
  await click(chip);
  await until(() => startRows().length === 1, 'the list again');
  await click(startRows()[0]!.querySelector('[data-recipient-tick]'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi');
  expect(face()).toBe('Pi');
  // Two of the thread's own agents: still the count.
  await click([...document.querySelectorAll('[data-recipient-row="ses_claude"] [data-recipient-tick]')][0] ?? null);
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi ses_claude');
  expect(face()).toBe('2 agents');
});

test.skipIf(!hasDom)('a phone: ticked, the reply row\'s control shows the new session\'s "+" mark instead of a count', async () => {
  world.launch = launchOf([CLAUDE_AGENT]);
  await openReply(true);
  const control = () => q('[data-reply-row] [data-recipient]');
  await until(() => control() !== null, 'the control');
  expect(q('[data-start-new-pill]')).toBeNull();
  await click(control());
  await until(() => startRows().length === 1, 'the sheet\'s start row');
  await click(startRows()[0]!);
  await until(() => q('[data-sheet][data-shown]') === null, 'the sheet to close');
  expect(control()?.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  expect(control()?.hasAttribute('data-start-new-pill')).toBe(true);
  expect(control()?.querySelector('.ib-cp-plus')).not.toBeNull();
  expect(control()?.querySelector('[data-agent-count]')).toBeNull();
});

const JOINED = 'msg_01M4H8BBBBBBBBBBBBBBBBBBBB';
const LAUNCH = 'lch_01M4H8CCCCCCCCCCCCCCCCCCCC';
const AT = '2026-11-01T10:50:00.000Z';

/**
 * A reply to Pi (delivered) whose "Start a new one" started Codex: `session` its joined tag's, the placeholder until
 * it started; `took`: Codex connected and took the reply (its tag delivered), once it started unless said.
 */
function joinedReply(session: string, took = !session.startsWith('launch:')): InboxMessageWire {
  const started = !session.startsWith('launch:');
  return {
    id: JOINED, project_id: PROJECT.id, thread_id: M1, reply_to: M1, author: { kind: 'person' }, subject: null, body: 'Take the dead-letter page.', created_at: AT, resolved_at: null, idempotency_key: 'k1', wakes: true,
    to: { host: 'pi', session: 'ses_pi' }, delivery: { state: 'delivered', host: 'pi', session: 'ses_pi', at: AT },
    tags: [{ host: 'codex', session, wakes: true, joined: true, ...(took ? { delivery: { state: 'delivered', host: 'codex', session, at: '2026-11-01T10:51:00.000Z' } } : {}) }],
    launch: { id: LAUNCH, agent: 'codex', joins: true, folder: PROJECT.root, session_ref: started ? 'ref' : null, started_at: AT, ...(started ? { session } : {}) },
  } as unknown as InboxMessageWire;
}
const runOf = (state: 'starting' | 'failed' | 'stopped') => ({ launch_id: LAUNCH, agent: 'codex', state, since: '2026-11-01T10:50:01.000Z', project: 'harbor', cause: null }) as unknown as InboxRun;

for (const state of ['starting', 'failed'] as const) {
  test.skipIf(!hasDom)(`a joined session that ${state === 'starting' ? 'is still starting' : 'did not start'}: its run line only; no delivery line, "You added" or "tagged" for it`, async () => {
    world.thread = () => ({ ...TWO_AGENTS(), messages: [...TWO_AGENTS().messages, joinedReply(`launch:${LAUNCH}`)], joined_runs: { [JOINED]: runOf(state) } });
    await openThread(false, null);
    await until(() => q(`[data-joined-run="${JOINED}"]`) !== null, 'the joined line');
    expect(q(`[data-joined-run="${JOINED}"]`)!.textContent).toContain(state === 'starting' ? 'Starting Codex' : "Codex didn't start.");
    const article = q(`[data-message-article="${JOINED}"]`)!;
    expect(article.querySelector(`[data-tag-line="launch:${LAUNCH}"]`)).toBeNull();
    expect(article.textContent).not.toContain('Queued for Codex');
    expect(article.querySelector('[data-tagged-names]')).toBeNull();
    expect(q('[data-thread-move="added"]')).toBeNull();
    // The reply's own recipient keeps its line.
    expect(article.textContent).toContain('Delivered to Pi');
  });
}

test.skipIf(!hasDom)('started but not connected yet (its run line still starting): Starting… alone; no "Queued for" line, "You added" or "tagged" for it', async () => {
  world.thread = () => ({ ...TWO_AGENTS(), messages: [...TWO_AGENTS().messages, joinedReply('ses_codex', false)], joined_runs: { [JOINED]: runOf('starting') } });
  await openThread(false, null);
  await until(() => q(`[data-joined-run="${JOINED}"]`) !== null, 'the joined line');
  expect(q(`[data-joined-run="${JOINED}"]`)!.textContent).toContain('Starting Codex');
  const article = q(`[data-message-article="${JOINED}"]`)!;
  await settle(50);
  expect(article.querySelector('[data-tag-line="ses_codex"]')).toBeNull();
  expect(article.textContent).not.toContain('Queued for Codex');
  expect(article.querySelector('[data-tagged-names]')).toBeNull();
  expect(q('[data-thread-move="added"]')).toBeNull();
  expect(article.textContent).toContain('Delivered to Pi');
});

for (const run of [undefined, 'starting'] as const) test.skipIf(!hasDom)(`once it started and took the reply${run ? ' (its run line not read again yet)' : ''}: "You added Codex", "tagged Codex" and its delivered line`, async () => {
  world.thread = () => ({ ...TWO_AGENTS(), messages: [...TWO_AGENTS().messages, joinedReply('ses_codex')], ...(run ? { joined_runs: { [JOINED]: runOf(run) } } : {}) });
  await openThread(false, null);
  await until(() => q(`[data-message-article="${JOINED}"]`) !== null, 'the reply');
  const article = q(`[data-message-article="${JOINED}"]`)!;
  expect(q('[data-thread-move="added"]')?.textContent).toContain('Codex');
  expect(article.querySelector('[data-tagged-names]')?.textContent).toContain('Codex');
  await until(() => article.querySelector('[data-tag-line="ses_codex"]') !== null, 'its line');
  expect(article.querySelector('[data-tag-line="ses_codex"]')!.textContent).toContain('Delivered to Codex');
});

test.skipIf(!hasDom)('once it started and later stopped, its reply draws no line for it: an old reply never says it stopped for good', async () => {
  world.thread = () => ({ ...TWO_AGENTS(), messages: [...TWO_AGENTS().messages, joinedReply('ses_codex')], joined_runs: { [JOINED]: runOf('stopped') } });
  await openThread(false, null);
  await until(() => q(`[data-message-article="${JOINED}"]`) !== null, 'the reply');
  await until(() => q('[data-tag-line="ses_codex"]') !== null, 'its delivery line');
  expect(q(`[data-joined-run="${JOINED}"]`)).toBeNull();
});
