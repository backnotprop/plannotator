/**
 * "An agent curates" in the new super thread dialog, from Runs as to Start watching (NewSuperThread.tsx,
 * NewSuperRows.tsx, CurateRows.tsx), in their real components over a faked server (agentCurates.fixtures.tsx). What
 * this catches: Start watching going out before both rows are filled (an empty or blank Bring me), or with anything
 * but the contract's fields; "Starts in" drawn as its own control, offering a place the agent cannot start
 * in, or not sent; a running session sent with a new agent's fields; a server's refusal shown in its own words; the
 * folder menu's button not closing it, or losing focus on Escape or a pick.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { $, $$, click, hasDom, openRunsAs, posted, server, SESSIONS, settle, typeBringMe, useCurateWorld } from './agentCurates.fixtures';

const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');

useCurateWorld();

test.skipIf(!hasDom)('Start watching waits for both rows (the grey example is not words), and it sends exactly the contract’s fields', async () => {
  await openRunsAs();
  const save = $<HTMLButtonElement>('[data-super-save]')!;
  expect(save.disabled).toBe(true);
  await click($('[data-super-runs-new="claude-code"]'));
  // A new agent: its model and effort, and where it runs.
  expect($('[data-super-value="folder"]')?.textContent).toBe(W.inFolder('harbor'));
  expect($('[data-compose-choice]')).not.toBeNull();
  // The empty box shows only its grey example: Start watching stays held, and blanks do not count as words.
  expect($<HTMLTextAreaElement>('[data-super-bring]')!.placeholder).toBe(W.bringPlaceholder);
  expect(save.disabled).toBe(true);
  await typeBringMe('   ');
  expect(save.disabled).toBe(true);
  await typeBringMe('Only what needs me.');
  expect(save.disabled).toBe(false);
  await click(save);
  const sent = posted()[0]!;
  expect(sent.reach).toBe('needs_me');
  expect(sent.prompt).toBe('Only what needs me.');
  expect(sent.reader).toEqual({ kind: 'new' });
  expect(sent.agent).toBe('claude-code');
  expect(sent.folder).toEqual({ project_id: 'p_harbor' });
  expect('model' in sent).toBe(false);
});

test.skipIf(!hasDom)('with no project to start in, a new agent starts in a scratch folder and Start watching waits only for the two rows', async () => {
  const launch = SESSIONS.launch!;
  SESSIONS.launch = { ...launch, projects: [] };
  try {
    await openRunsAs();
    await click($('[data-super-runs-new="claude-code"]'));
    expect($('[data-super-value="folder"]')?.textContent).toBe(W.inScratch);
    await typeBringMe('Only what needs me.');
    const save = $<HTMLButtonElement>('[data-super-save]')!;
    expect(save.disabled).toBe(false);
    await click(save);
    expect(posted()[0]).toMatchObject({ reach: 'needs_me', reader: { kind: 'new' }, agent: 'claude-code', folder: { scratch: true } });
  } finally {
    SESSIONS.launch = launch;
  }
});

test.skipIf(!hasDom)('"Starts in" is a group in Runs as’s menu, not another control on the row, and its pick is sent', async () => {
  const launch = SESSIONS.launch!;
  SESSIONS.launch = { ...launch, start_in: { default: 'inbox', places: [{ id: 'orca', agents: ['claude-code'], here: true }, { id: 't3', agents: ['codex'], here: true }] } };
  try {
    await openRunsAs();
    // Before a new agent is picked there is nothing to start anywhere.
    expect($('[data-super-starts-in]')).toBeNull();
    await click($('[data-super-runs-new="claude-code"]'));
    // The row: the value, model · effort and the folder; no Starts in button of its own.
    expect($('.sp-runs [data-compose-starts-in]')).toBeNull();
    expect($('[data-super-starts-in-value]')).toBeNull();
    await click($('[data-super-value="runs-as"]'));
    // Only where this agent can start: the background and Orca (T3 Code takes only Codex here).
    expect($$('[data-super-starts-in]').map((el) => el.getAttribute('data-super-starts-in'))).toEqual(['inbox', 'orca']);
    expect($('[data-super-menu="runs-as"]')!.contains($('[data-super-starts-in="orca"]'))).toBe(true);
    await click($('[data-super-starts-in="orca"]'));
    expect($('[data-super-starts-in-value]')?.getAttribute('data-super-starts-in-value')).toBe('orca');
    await typeBringMe('Only what needs me.');
    await click($('[data-super-save]'));
    expect(posted()[0]!.start_in).toBe('orca');
  } finally {
    SESSIONS.launch = launch;
  }
});

test.skipIf(!hasDom)('a running session is sent as the reader, with no new agent fields', async () => {
  await openRunsAs();
  await click($('[data-super-runs-session="s_cx"]'));
  expect($('[data-super-value="folder"]')).toBeNull();
  await typeBringMe('Failures on my PRs.');
  await click($('[data-super-save]'));
  const sent = posted()[0]!;
  expect(sent.reader).toEqual({ kind: 'session', host: 'codex', session: 's_cx' });
  expect(['agent', 'model', 'effort', 'folder'].filter((key) => key in sent)).toEqual([]);
});

test.skipIf(!hasDom)('the session picked ended before Start watching: the refusal says Runs as’s own words, not the server’s', async () => {
  server.createRefusal = { error: 'reader: session s_cx is not running', code: 'validation_error', field: 'reader' };
  await openRunsAs();
  await click($('[data-super-runs-session="s_cx"]'));
  await typeBringMe('Failures on my PRs.');
  await click($('[data-super-save]'));
  expect(posted().length).toBe(1);
  expect($('[role="alert"]')?.textContent).toBe(W.readerEnded);
  expect(document.body.textContent).not.toContain('not running');
});

test.skipIf(!hasDom)('the folder button closes its open menu, and Escape or a pick gives focus back to it', async () => {
  await openRunsAs();
  await click($('[data-super-runs-new="claude-code"]'));
  const button = $<HTMLButtonElement>('[data-super-value="folder"]')!;
  await click(button);
  expect($('[data-compose-folders]')).not.toBeNull();
  // A press on the button while its menu is open: the menu's outside press must not close it before the click.
  await act(async () => {
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    button.click();
  });
  await settle();
  expect($('[data-compose-folders]')).toBeNull();
  await click(button);
  const menu = $('[data-compose-folders]')!;
  await act(async () => {
    (document.activeElement ?? menu).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
  expect($('[data-compose-folders]')).toBeNull();
  expectFocusOn(button, 'the folder button after Escape');
  await click(button);
  await click($('[data-compose-folder-option="p_fern"]'));
  expect(button.textContent).toBe(W.inFolder('fern-api'));
  expectFocusOn(button, 'the folder button after a pick');
});
