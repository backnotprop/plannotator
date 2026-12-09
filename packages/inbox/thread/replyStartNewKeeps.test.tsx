/**
 * "Start a new one" (thread/replyStartNew.ts) where a choice is kept or changed, in the real ThreadPane over a mocked
 * fetch (replyStartNew.fixture.tsx). What this catches: a restored draft's tick without its agent picked (the row's
 * values at their defaults with no trust reading, so an untrusted folder's Send reads "Send" and the start fails); a
 * press on the agent already picked, among those shown again, unticking it while the row still names it; the tick
 * becoming the first recipient and the Send dropping it; a joined session's own line missing under its reply, or the
 * thread's header taken over by it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxRun } from '@plannotator/core/inbox-types';
import { startNewLast, startNewSend } from './replyStartNew';
import { CLAUDE_AGENT, CODEX_AGENT, M1, PROJECT, TWO_AGENTS, click, hasDom, installStartNewWorld, key, launchOf, list, openList, openReply, openThread, q, replyPost, sendButton, startRows, until, world } from './replyStartNew.fixture';

installStartNewWorld();

test.skipIf(!hasDom)('a restored draft with the tick: its agent is picked, its values and trust reading with it, and Send reads Trust and start', async () => {
  const facts = ['It has hooks that run when the agent starts.'];
  world.launch = launchOf([{ ...CLAUDE_AGENT, untrusted: { [PROJECT.id]: { folder: PROJECT.root, facts } } }]);
  world.draft = { body: 'Take the dead-letter page.', recipients: ['ses_pi', 'add-new:claude-code'] };
  await openThread(false, null);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  expect(startRows()[0]!.textContent).toContain('New Claude Code session');
  expect(startRows()[0]!.querySelector('[data-start-new-values]')).not.toBeNull();
  await until(() => sendButton().textContent?.trim() === 'Trust and start', 'Trust and start');
  await click(sendButton());
  await until(() => world.posted.some((p) => p.path.endsWith('/reply')), 'the reply');
  expect(replyPost().body.add_launch).toEqual({ agent: 'claude-code', label: 'Claude Code', model: 'opus', effort: 'high', trust: { folder: PROJECT.root, facts } });
});

test.skipIf(!hasDom)('several agents: pressing the agent already picked among those shown again keeps it ticked; another replaces it', async () => {
  world.launch = launchOf([CLAUDE_AGENT, CODEX_AGENT]);
  await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  await click(startRows()[1]!.querySelector('.ib-rpick-name'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:codex');
  // Open again: the agent button on the ticked row shows the agents again.
  await click(chip);
  await until(() => q('[data-start-new-agent]') !== null, 'the agent button');
  await click(q('[data-start-new-agent]'));
  await until(() => startRows().length === 2, 'the agents again');
  await click(startRows()[1]!.querySelector('.ib-rpick-name'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:codex');
  if (!list()) await click(chip);
  await until(() => startRows().length === 1, 'the ticked row');
  expect(startRows()[0]!.textContent).toContain('New Codex session');
  expect(startRows()[0]!.querySelector('[data-recipient-tick]')?.getAttribute('aria-checked')).toBe('true');
  // Another agent among those shown replaces it: one tick, one new session.
  await click(q('[data-start-new-agent]'));
  await until(() => startRows().length === 2, 'the agents once more');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
});

test('the tick is never the first recipient, and the Send finds it wherever it is', () => {
  expect(startNewLast(['add-new:codex'], 'ses_pi')).toEqual(['ses_pi', 'add-new:codex']);
  expect(startNewLast(['add-new:codex', 'ses_claude'], 'ses_pi')).toEqual(['ses_claude', 'add-new:codex']);
  expect(startNewLast(['ses_pi', 'add-new:codex'], 'ses_claude')).toEqual(['ses_pi', 'add-new:codex']);
  // No lead to answer: the choice stays, and the Send still carries the tick.
  expect(startNewLast(['add-new:codex'], null)).toEqual(['add-new:codex']);
  const place = { agents: [{ agent: 'codex', name: 'Codex' }], project: 'harbor', projectId: PROJECT.id, root: PROJECT.root } as never;
  expect(startNewSend(place, ['add-new:codex'])).toEqual({ agent: 'codex', label: 'Codex' });
  expect(startNewSend(place, ['ses_pi', 'add-new:codex'])).toEqual({ agent: 'codex', label: 'Codex' });
});

const STARTS_IN = '[data-recipient-list] button[data-compose-starts-in]';
const LEDGER = 'session:22222222-2222-4222-8222-222222222222';
const placeRow = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-compose-starts-in-place-row]')].find((row) => row.textContent?.includes(name)) ?? null;
const startsInText = () => (q(STARTS_IN)?.textContent ?? '').replace(/\s+/g, ' ').trim();

test.skipIf(!hasDom)('a Send refused because the place picked in "Starts in" is gone: it goes back to the default, as New message does, and the next Send carries no place', async () => {
  world.launch = launchOf([CLAUDE_AGENT], { start_in: { default: 'rex', places: [{ id: 'rex', agents: ['claude-code'], here: true }], lists: true } });
  world.refusals = 1;
  world.refusal = { error: "That session isn't in Rex now. Nothing was sent.", code: 'place_unavailable' };
  // Rex's places, read when "Choose a session…" is pressed (the fixture's afterEach puts the real fetch back).
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes('/launch/places')
      ? Response.json({ start_in: 'rex', places: [{ place: { rex_session: 'session:11111111-1111-4111-8111-111111111111' }, name: 'harbor', whose: 'inbox', default: true }, { place: { rex_session: LEDGER }, name: 'ledger-ops', whose: 'yours' }] })
      : inner(input, init)) as typeof fetch;
  const text = await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  await click(chip);
  await until(() => q(STARTS_IN) !== null, 'the Starts in button');
  expect(startsInText()).toBe('Starts in Rex');
  await click(q(STARTS_IN));
  await until(() => q('[data-compose-starts-in-choose]') !== null, 'Choose a session…');
  await click(q('[data-compose-starts-in-choose]'));
  await until(() => placeRow('ledger-ops') !== null, 'the places');
  await click(placeRow('ledger-ops'));
  await until(() => startsInText() === 'Starts in Rex · ledger-ops', 'the place picked');
  for (let i = 0; i < 3 && list(); i++) await key(window, 'Escape');
  expect(list()).toBeNull();
  await click(sendButton());
  await until(() => q('.ib-error[role="alert"]') !== null, 'the error line');
  expect(q('.ib-error[role="alert"]')!.textContent).toContain("That session isn't in Rex now. Nothing was sent.");
  expect(replyPost().body.add_launch).toMatchObject({ agent: 'claude-code', start_in: 'rex', place: { rex_session: LEDGER } });
  // The words and the tick stay; the place is back at Rex's default.
  expect(text.value).toBe('Take the dead-letter page.');
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  await click(chip);
  await until(() => q(STARTS_IN) !== null, 'the Starts in button again');
  expect(startsInText()).toBe('Starts in Rex');
  await key(window, 'Escape');
  await click(sendButton());
  await until(() => world.posted.filter((p) => p.path.endsWith('/reply')).length === 2, 'the second Send');
  const second = world.posted.filter((p) => p.path.endsWith('/reply'))[1]!.body.add_launch as Record<string, unknown>;
  expect(second).toMatchObject({ agent: 'claude-code' });
  expect(second).not.toHaveProperty('place');
});

const JOINED = 'msg_01M4H8BBBBBBBBBBBBBBBBBBBB';
const LAUNCH = 'lch_01M4H8CCCCCCCCCCCCCCCCCCCC';

test.skipIf(!hasDom)('a joined session that did not start: its line, with Try again, is under the reply that started it; the thread\'s header is not its', async () => {
  const reply: InboxMessageWire = {
    id: JOINED, project_id: PROJECT.id, thread_id: M1, reply_to: M1, author: { kind: 'person' }, subject: null, body: 'Take the dead-letter page.', created_at: '2026-11-01T10:50:00.000Z', resolved_at: null, idempotency_key: 'k1', wakes: true,
    tags: [{ host: 'codex', session: `launch:${LAUNCH}`, wakes: true, joined: true }],
    launch: { id: LAUNCH, agent: 'codex', joins: true, folder: PROJECT.root, session_ref: null, started_at: '2026-11-01T10:50:00.000Z', error: 'untrusted' },
  } as unknown as InboxMessageWire;
  const run = { launch_id: LAUNCH, agent: 'codex', state: 'failed', since: '2026-11-01T10:50:01.000Z', project: 'harbor', cause: null } as unknown as InboxRun;
  world.thread = () => ({ ...TWO_AGENTS(), messages: [...TWO_AGENTS().messages, reply], joined_runs: { [JOINED]: run } });
  await openThread(false, null);
  await until(() => q(`[data-joined-run="${JOINED}"]`) !== null, 'the joined line');
  const line = q(`[data-joined-run="${JOINED}"]`)!;
  expect(line.textContent).toContain("Codex didn't start.");
  expect(line.querySelector('[data-run-retry]')).not.toBeNull();
  // Right after its reply's article.
  expect(line.previousElementSibling?.getAttribute('data-message-article')).toBe(JOINED);
  // An agent started this thread: no "You started Codex" header.
  expect(q('[data-started-by]')).toBeNull();
});
