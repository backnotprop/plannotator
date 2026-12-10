/**
 * "An agent curates" in the super thread dialogs (NewSuperThread.tsx, NewSuperRows.tsx, CurateRows.tsx), in their real
 * components over a faked server (agentCurates.fixtures.tsx). What this catches: the mode offered by a server that
 * does not read events with an agent, or kept pickable after it stops; the dialog changing frame when the mode is
 * picked; Runs as offering a session the Inbox cannot wake; a Composio app's step 2 showing GitHub's repos or kinds
 * instead of the app's own triggers; any of it drawn while the experimental switch is off. From Runs as to Start
 * watching: agentCuratesSave.test.tsx.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { $, $$, agentCard, click, hasDom, openNew, openRunsAs, posted, server, settle, typeBringMe, useCurateWorld } from './agentCurates.fixtures';

const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { readSuperThreads } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');

useCurateWorld();

test.skipIf(!hasDom)('the agent card keeps "Coming later." and cannot be picked while the server does not read events with an agent', async () => {
  server.modes = undefined;
  adoptSuperOn(true);
  await openNew();
  expect(agentCard().getAttribute('aria-disabled')).toBe('true');
  expect(agentCard().textContent).toContain(W.modeAgentWhat);
  await click(agentCard());
  expect(agentCard().getAttribute('aria-checked')).toBe('false');
  await click($('[data-super-source="github"]'));
  expect($('[data-super-value="runs-as"]')).toBeNull();
});

test.skipIf(!hasDom)('picked, the agent mode adds Runs as and Bring me in the same dialog frame', async () => {
  adoptSuperOn(true);
  await openNew();
  const dialog = $('dialog')!;
  const frame = dialog.className;
  expect(agentCard().getAttribute('aria-disabled')).toBeNull();
  expect(agentCard().textContent).toContain(W.modeAgentWhatOn);
  await click(agentCard());
  expect(agentCard().getAttribute('aria-checked')).toBe('true');
  await click($('[data-super-source="github"]'));
  expect($('dialog')).toBe(dialog);
  expect(dialog.className).toBe(frame);
  expect($('[data-super-value="mode"]')?.textContent).toBe(W.modeAgent);
  expect($('[data-super-value="runs-as"]')).not.toBeNull();
  expect($('[data-super-bring]')).not.toBeNull();
});

// Bring me is the box alone: no per-app suggestions under it, and one grey example for GitHub and every app.
const bringIsBoxAlone = () => {
  const box = $<HTMLTextAreaElement>('[data-super-bring]')!;
  expect(box.placeholder).toBe(W.bringPlaceholder);
  expect(box.value).toBe('');
  expect([...box.parentElement!.children]).toEqual([box]);
  expect(box.parentElement!.parentElement!.querySelectorAll('button')).toHaveLength(0);
};

test.skipIf(!hasDom)('Bring me is the box alone with its grey example, for GitHub and for an app', async () => {
  adoptSuperOn(true);
  await openNew();
  await click(agentCard());
  await click($('[data-super-source="github"]'));
  bringIsBoxAlone();
  await click($('[data-super-back]'));
  await click($('[data-super-source="app:linear"]'));
  await settle();
  expect($('[data-super-add-repo]')).toBeNull();
  bringIsBoxAlone();
});

test.skipIf(!hasDom)('Runs as lists the running sessions the Inbox can wake and the agents it can start, never one with its Inbox off', async () => {
  await openRunsAs();
  expect($$('[data-super-runs-session]').map((el) => el.getAttribute('data-super-runs-session'))).toEqual(['s_cc', 's_cx']);
  expect($$('[data-super-runs-new]').map((el) => el.getAttribute('data-super-runs-new'))).toEqual(['claude-code', 'codex']);
  // An agent New message can't start here is shown as New message shows it, and cannot be picked.
  expect($('[data-super-runs-blocked="pi"]')?.getAttribute('aria-disabled')).toBe('true');
  expect($('[data-super-runs-session="s_off"]')).toBeNull();
});

test.skipIf(!hasDom)('the server stops reading events with an agent while the dialog is open: Start watching is held', async () => {
  await openRunsAs();
  await click($('[data-super-runs-session="s_cx"]'));
  await typeBringMe('Failures on my PRs.');
  const save = $<HTMLButtonElement>('[data-super-save]')!;
  expect(save.disabled).toBe(false);
  server.modes = ['every'];
  await act(async () => readSuperThreads());
  await settle();
  expect(save.disabled).toBe(true);
  await click(save);
  expect(posted()).toEqual([]);
});

test.skipIf(!hasDom)('a Composio app: no Repos row, Listen for offers the app’s own triggers, and its trigger is what is sent', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="app:linear"]'));
  await settle();
  expect($('[data-super-add-repo]')).toBeNull();
  expect($<HTMLButtonElement>('[data-super-save]')!.disabled).toBe(true);
  await click($('[data-super-value="listen"]'));
  expect($$('[data-super-reason]').map((el) => el.getAttribute('data-super-reason'))).toEqual(['LINEAR_ISSUE_CREATED', 'LINEAR_COMMENT_ADDED']);
  await click($('[data-super-reason="LINEAR_COMMENT_ADDED"]'));
  expect($('[data-super-value="listen"]')?.textContent).toBe('Comment added');
  await click($('[data-super-save]'));
  expect(posted()[0]!.triggers).toEqual([{ kind: 'composio', toolkit: 'linear', toolkit_name: 'Linear', triggers: ['LINEAR_COMMENT_ADDED'] }]);
});

test.skipIf(!hasDom)('switched off: nothing is drawn and nothing is read', async () => {
  await openNew();
  expect($('dialog')).toBeNull();
  expect(server.calls).toEqual([]);
});
