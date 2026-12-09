/**
 * A thread with one agent, in the real ThreadPane over a mocked fetch (replyStartNew.fixture.tsx). What this catches:
 * a one-agent thread that draws no "to" control while there is a session to start ("Start a new one") or a running
 * one to add ("Add an agent"), so neither can be reached there (thread/replyAddAgent.ts `pillShown`), on the desktop
 * and on a phone; and one with nothing to add or start that draws a control at all (it stays as it was).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { expect, test } from 'bun:test';
import { CLAUDE_AGENT, M1, TWO_AGENTS, agentMessage, click, hasDom, installStartNewWorld, launchOf, openReply, q, settle, startRows, until, world } from './replyStartNew.fixture';

installStartNewWorld();

/** The thread with Claude Code alone; `others`: whether Pi runs beside it (a session "Add an agent" offers). */
function oneAgent(others: boolean) {
  world.thread = () => ({ ...TWO_AGENTS(), messages: [agentMessage(M1, { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: null }, 41)] });
  if (!others) world.taggable = world.taggable.filter((s) => s.session === 'ses_claude');
}
const control = () => q('.ib-rbox [data-recipient]');
const addRows = () => document.querySelectorAll('[data-recipient-list] [data-recipient-add]').length;

test.skipIf(!hasDom)('one agent and one to start: the control, that agent\'s, and its list ends with "Start a new one"', async () => {
  oneAgent(false);
  world.launch = launchOf([CLAUDE_AGENT]);
  await openReply(false);
  await until(() => control() !== null, 'the control');
  expect(control()!.getAttribute('data-recipient-chosen')).toBe('ses_claude');
  await click(q('[data-recipient-chip]'));
  await until(() => startRows().length === 1, 'the start row');
  expect(startRows()[0]!.textContent).toContain('Start a new one');
});

test.skipIf(!hasDom)('a phone, one agent and one to start: the row\'s control opens the sheet with "Start a new one"', async () => {
  oneAgent(false);
  world.launch = launchOf([CLAUDE_AGENT]);
  await openReply(true);
  const pill = () => q('[data-reply-row] [data-recipient]');
  await until(() => pill() !== null, 'the control');
  await click(pill());
  await until(() => startRows().length === 1, 'the sheet\'s start row');
});

test.skipIf(!hasDom)('one agent and another running: the control, and "Add an agent" offers it', async () => {
  oneAgent(true);
  await openReply(false);
  await until(() => control() !== null, 'the control');
  await click(q('[data-recipient-chip]'));
  await until(() => addRows() > 0, 'the add row');
  expect(q('[data-recipient-list] [data-recipient-row="ses_pi"]')).not.toBeNull();
});

for (const phone of [false, true]) {
  test.skipIf(!hasDom)(`${phone ? 'a phone, ' : ''}one agent and nothing to add or start: no control, as before`, async () => {
    oneAgent(false);
    await openReply(phone);
    for (let i = 0; i < 10; i++) await settle(20);
    expect(q('[data-recipient]')).toBeNull();
    expect(q('[data-recipient-list], [data-sheet]')).toBeNull();
  });
}
