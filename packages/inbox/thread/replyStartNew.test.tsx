/**
 * "Start a new one" in the reply's "to" list (thread/replyStartNew.ts), in the real ThreadPane over a mocked fetch
 * (replyStartNew.fixture.tsx). What this catches: the row showing when nothing can start; one startable agent not
 * picked directly, or several not shown to choose from; a pick that starts something or posts anything before Send, or
 * leaves the list open (or focus off the words) where "Add an agent" closes it; the Send not carrying `add_launch` (or
 * carrying the row as a tag); an untrusted folder without Trust and start or its reading; a refusal losing the words
 * or the pick; the list's keys not reaching the row; a phone's sheet without it. More: replyStartNewKeeps.test.tsx.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { CLAUDE_AGENT, CODEX_AGENT, M2, PROJECT, click, hasDom, installStartNewWorld, key, launchOf, list, openList, openReply, postedBeyondDrafts, q, replyPost, send, sendButton, settle, startRows, until, world } from './replyStartNew.fixture';

installStartNewWorld();

test.skipIf(!hasDom)('nothing can start here: no "Start a new one" row', async () => {
  await openReply(false);
  await openList();
  await settle(30);
  expect(startRows()).toEqual([]);
  expect(list()?.textContent).not.toContain('Start a new one');
});

test.skipIf(!hasDom)('one agent can start: the row reads "Start a new one" "in harbor"; a press ticks it, closes the list as "Add an agent" does, starts nothing, and Send carries add_launch', async () => {
  world.launch = launchOf([CLAUDE_AGENT]);
  const text = await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  const row = startRows()[0]!;
  expect(row.textContent).toContain('Start a new one');
  expect(row.querySelector('.ib-cp-stin')?.textContent).toBe('in harbor');
  // Unticked: no value buttons yet.
  expect(row.querySelector('[data-start-new-values]')).toBeNull();
  const name = row.querySelector<HTMLButtonElement>('.ib-rpick-name')!;
  act(() => name.focus());
  await click(name);
  expect(list()).toBeNull();
  // Focus that was in the list goes back to the reply's words.
  expectFocusOn(text, 'the reply words after the pick');
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  // The pick starts nothing: no request but the draft's.
  expect(postedBeyondDrafts()).toEqual([]);
  // Open again: the row is ticked, named as New message names a session not started yet, with New message's value buttons.
  await click(chip);
  await until(() => startRows().length === 1, 'the list again');
  expect(startRows()[0]!.textContent).toContain('New Claude Code session');
  expect(startRows()[0]!.querySelector('[data-recipient-tick]')?.getAttribute('aria-checked')).toBe('true');
  expect(startRows()[0]!.querySelector('[data-start-new-values]')).not.toBeNull();
  await key(window, 'Escape');
  expect(list()).toBeNull();
  await send();
  const { path, body } = replyPost();
  expect(path).toContain(M2);
  expect(body.add_launch).toEqual({ agent: 'claude-code', label: 'Claude Code', model: 'opus', effort: 'high' });
  expect(body.tags).toBeUndefined();
  expect(body.to).toBeUndefined();
  // Sent: the next reply's list offers "Start a new one" again, nothing picked.
  await until(() => [...document.querySelectorAll('.ib-pfoot button')].some((b) => b.textContent?.trim() === 'Reply'), 'the Reply button');
  await click([...document.querySelectorAll('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply')!);
  await openList();
  await until(() => startRows().length === 1, 'the list after Send');
  expect(startRows()[0]!.textContent).toContain('Start a new one');
});

test.skipIf(!hasDom)('unticked, it is gone from the Send', async () => {
  world.launch = launchOf([CLAUDE_AGENT]);
  await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  await click(chip);
  await until(() => startRows().length === 1, 'the list again');
  await click(startRows()[0]!.querySelector('[data-recipient-tick]'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi');
  expect(startRows()[0]!.textContent).toContain('Start a new one');
  await click(chip);
  await send();
  expect(replyPost().body.add_launch).toBeUndefined();
});

test.skipIf(!hasDom)('several agents can start: a press shows one row per agent and keeps the list open; a pick ticks that one', async () => {
  world.launch = launchOf([CLAUDE_AGENT, CODEX_AGENT]);
  await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  expect(list()).not.toBeNull();
  expect(startRows().map((r) => r.textContent?.replace('in harbor', '').trim())).toEqual(['Claude Code', 'Codex']);
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi');
  await click(startRows()[1]!.querySelector('.ib-rpick-name'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:codex');
  expect(list()).toBeNull();
  expect(postedBeyondDrafts()).toEqual([]);
  await send();
  expect(replyPost().body.add_launch).toEqual({ agent: 'codex', label: 'Codex' });
});

test.skipIf(!hasDom)('keys: ↑ from the chip reaches the row (the last), Enter picks it and focus goes back to the words, Escape closes the list', async () => {
  world.launch = launchOf([CLAUDE_AGENT]);
  const text = await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  act(() => chip.focus());
  await key(chip, 'ArrowUp');
  const name = startRows()[0]!.querySelector<HTMLButtonElement>('.ib-rpick-name')!;
  expectFocusOn(name, 'the start row');
  // Enter on a focused button presses it (the browser's own): the press is a click.
  await click(document.activeElement);
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  expect(list()).toBeNull();
  expectFocusOn(text, 'the reply words after Enter');
  await click(chip);
  await until(() => list() !== null, 'the list again');
  await key(window, 'Escape');
  expect(list()).toBeNull();
});

test.skipIf(!hasDom)('a phone: the sheet has the row; a tap ticks it and closes the sheet, and Send carries add_launch', async () => {
  world.launch = launchOf([CLAUDE_AGENT]);
  await openReply(true);
  await until(() => q('[data-reply-row] [data-recipient]') !== null, 'the control');
  await click(q('[data-reply-row] [data-recipient]'));
  await until(() => startRows().length === 1, 'the sheet\'s start row');
  expect(startRows()[0]!.textContent).toContain('Start a new one');
  expect(startRows()[0]!.textContent).toContain('in harbor');
  await click(startRows()[0]!);
  await until(() => q('[data-sheet][data-shown]') === null, 'the sheet to close');
  expect(q('[data-reply-row] [data-recipient]')?.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  await send();
  expect(replyPost().body.add_launch).toEqual({ agent: 'claude-code', label: 'Claude Code', model: 'opus', effort: 'high' });
});

test.skipIf(!hasDom)('a folder the agent does not trust yet: Send reads "Trust and start" as New message\'s does, and carries the reading it was pressed on', async () => {
  const facts = ['It has hooks that run when the agent starts.'];
  world.launch = launchOf([{ ...CLAUDE_AGENT, untrusted: { [PROJECT.id]: { folder: PROJECT.root, facts } } }]);
  await openReply(false);
  await openList();
  await until(() => startRows().length === 1, 'the start row');
  // Not picked: Send is plain.
  expect(sendButton().textContent?.trim()).toBe('Send');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  await until(() => sendButton().textContent?.trim() === 'Trust and start', 'Trust and start');
  await click(sendButton());
  await until(() => world.posted.some((p) => p.path.endsWith('/reply')), 'the reply');
  expect(replyPost().body.add_launch).toEqual({ agent: 'claude-code', label: 'Claude Code', model: 'opus', effort: 'high', trust: { folder: PROJECT.root, facts } });
});

test.skipIf(!hasDom)('a refused start: the box says why and keeps the words and the pick; Send again carries add_launch again', async () => {
  world.launch = launchOf([CLAUDE_AGENT]);
  world.refusals = 1;
  const text = await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  await click(sendButton());
  await until(() => q('.ib-error[role="alert"]') !== null, 'the error line');
  expect(q('.ib-error[role="alert"]')!.textContent).toContain('Starting agents from the Inbox is off.');
  expect(text.value).toBe('Take the dead-letter page.');
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  await click(sendButton());
  await until(() => world.posted.filter((p) => p.path.endsWith('/reply')).length === 2, 'the second Send');
  const [first, second] = world.posted.filter((p) => p.path.endsWith('/reply'));
  expect(second!.body.add_launch).toEqual(first!.body.add_launch);
  expect(second!.body.add_launch).toEqual({ agent: 'claude-code', label: 'Claude Code', model: 'opus', effort: 'high' });
});
