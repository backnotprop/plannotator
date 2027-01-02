/**
 * "Focused on" (FocusApps.tsx) in an existing super thread's settings (SuperDialog.tsx, settingsInput.ts), over the
 * faked server (agentCurates.fixtures.tsx). What this catches: an added app not saved, or a removed one kept; the
 * source's app removable, or missing from the row; the row on a super thread with no agent; an old record of one app
 * saved differently; a Save that drops a trigger the dialog does not show.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { $, $$, click, hasDom, openSettings, server, settle, useCurateWorld } from './agentCurates.fixtures';
import { expectFocusOn } from '../../../tests/helpers/focus';

useCurateWorld();

const CURATED = {
  id: 'sch_cur',
  name: 'Harbor PRs',
  enabled: true,
  reach: 'needs_me',
  grouping: 'per_item',
  triggers: [{ kind: 'github', repos: ['acme/harbor'] }],
  reader: { kind: 'new' },
  agent: 'claude-code',
  folder: { scratch: true },
  prompt: 'Reviews waiting on me.',
};
const LINEAR = {
  id: 'sch_lin',
  name: 'Linear issues',
  enabled: true,
  reach: 'every',
  grouping: 'per_item',
  triggers: [{ kind: 'composio', toolkit: 'linear', toolkit_name: 'Linear', triggers: ['LINEAR_ISSUE_CREATED'] }],
};

const saved = () => server.calls.filter((c) => c.method === 'POST' && /^\/api\/inbox\/super\/sch_/.test(c.path)).map((c) => c.body!);

test.skipIf(!hasDom)('an app added from the search is shown and saved beside the source, which stays as it is', async () => {
  server.records = [CURATED];
  await openSettings('sch_cur');
  expect($('[data-super-focus-app]')?.getAttribute('data-super-focus-app')).toBe('github');
  await click($('[data-super-add-app]'));
  await settle(250);
  await click($('[data-super-app-add="linear"]'));
  expect($('[data-super-value="focus-app"]')?.textContent).toBe('Linear');
  // The source has no menu: it cannot be removed.
  expect($$('[data-super-value="focus-app"]')).toHaveLength(1);
  await click($('[data-super-save]'));
  expect(saved()[0]!.apps).toEqual([{ toolkit: 'linear', toolkit_name: 'Linear' }]);
  expect(saved()[0]!.triggers).toEqual(CURATED.triggers);
});

test.skipIf(!hasDom)("a press on a result adds it as Safari presses (no focus on the button), and focus goes back to Add an app", async () => {
  server.records = [CURATED];
  await openSettings('sch_cur');
  await click($('[data-super-add-app]'));
  await settle(250);
  const result = $('[data-super-app-add="linear"]');
  await act(async () => {
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    result!.dispatchEvent(down);
    // Safari moves focus nowhere on a click: the field blurs with no related target unless the press kept focus.
    if (!down.defaultPrevented) $<HTMLInputElement>('[data-super-app-add-input]')!.blur();
  });
  await click(result);
  expect($('[data-super-value="focus-app"]')?.textContent).toBe('Linear');
  expectFocusOn($('[data-super-add-app]'), 'Add an app after adding');
});

test.skipIf(!hasDom)('an added app removed from its menu is saved as gone', async () => {
  server.records = [{ ...CURATED, apps: [{ toolkit: 'linear', toolkit_name: 'Linear' }] }];
  await openSettings('sch_cur');
  await click($('[data-super-value="focus-app"]'));
  await click($('[data-super-focus-remove="linear"]'));
  expect($('[data-super-value="focus-app"]')).toBeNull();
  await settle(50);
  expectFocusOn($('[data-super-add-app]'), 'Add an app after removing');
  await click($('[data-super-save]'));
  expect(saved()[0]!.apps).toEqual([]);
});

test.skipIf(!hasDom)('with no Composio key the search asks for one in place, and once it is saved lists the apps', async () => {
  server.records = [CURATED];
  server.composioKey = false;
  await openSettings('sch_cur');
  await click($('[data-super-add-app]'));
  await settle(250);
  expect($('[data-super-app-needs-key]')).not.toBeNull();
  expect($('[data-super-app-add-input]')).toBeNull();
  expectFocusOn($('[data-super-key-input]'), 'the key field in place of the search');
  const field = $<HTMLInputElement>('[data-super-key-input]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'ak_test');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click($('[data-super-key-save]'));
  await settle(250);
  expect($('[data-super-app-needs-key]')).toBeNull();
  expectFocusOn($('[data-super-app-add-input]'), 'the search once the key is saved');
  await click($('[data-super-app-add="linear"]'));
  expect($('[data-super-value="focus-app"]')?.textContent).toBe('Linear');
});

test.skipIf(!hasDom)('Escape in the key field drops the search and keeps the dialog', async () => {
  server.records = [CURATED];
  server.composioKey = false;
  await openSettings('sch_cur');
  await click($('[data-super-add-app]'));
  await settle(50);
  await act(async () => {
    $('[data-super-key-input]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await settle();
  expect($('[data-super-save]')).not.toBeNull();
  expect($('[data-super-key-input]')).toBeNull();
  expectFocusOn($('[data-super-add-app]'), 'Add an app after Escape');
});

test.skipIf(!hasDom)('every event with no agent has no row, and an old record of one app saves its trigger as it was', async () => {
  server.records = [LINEAR];
  await openSettings('sch_lin');
  expect($('[data-super-add-app]')).toBeNull();
  await click($('[data-super-save]'));
  expect(saved()[0]!.triggers).toEqual(LINEAR.triggers);
});

test.skipIf(!hasDom)('Save keeps a trigger the dialog does not show', async () => {
  const github = { kind: 'github', repos: ['acme/harbor'] };
  server.records = [{ ...LINEAR, triggers: [...LINEAR.triggers, github] }];
  await openSettings('sch_lin');
  await act(async () => {});
  await click($('[data-super-save]'));
  expect(saved()[0]!.triggers).toEqual([...LINEAR.triggers, github]);
});
