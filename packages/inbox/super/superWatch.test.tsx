/**
 * "Check on a schedule" in the super thread dialogs (NewSuperRows.tsx's Listen for, CurateRows.tsx's Watch for and
 * Runs as), in their real components over a faked server (agentCurates.fixtures.tsx). What this catches: an app with no
 * triggers left with nothing to listen for; the schedule not offered beside GitHub's kinds or an app's triggers; a
 * watch sent without its words or agent, or with GitHub's filters; Runs as offering running sessions or a folder for a
 * watch; a saved watch's settings not reading back as one; any of it drawn while the experimental switch is off.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { inboxUrl } from '../inboxUrl';
import { $, $$, click, hasDom, openNew, openSettings, posted, server, SESSIONS, settle, useCurateWorld } from './agentCurates.fixtures';

const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');

useCurateWorld();

// PagerDuty: an app Composio has tools for and no triggers.
beforeEach(() => {
  if (!hasDom) return;
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.startsWith(inboxUrl('/super/sources/composio/toolkits/pagerduty/triggers'))) {
      server.calls.push({ path, method: 'GET', body: null });
      return Response.json({ toolkit: 'pagerduty', triggers: [], error: null, error_code: null });
    }
    if (path.startsWith(inboxUrl('/super/sources/composio/toolkits?'))) {
      server.calls.push({ path, method: 'GET', body: null });
      return Response.json({ toolkits: [{ slug: 'pagerduty', name: 'PagerDuty', description: 'Incidents', triggers_count: 0, connected: true, polished: false }], error: null, error_code: null });
    }
    return inner(input, init);
  }) as typeof fetch;
});

const typeWatch = async (text: string) => {
  const el = $<HTMLTextAreaElement>('[data-super-bring="watch"]');
  expect(el).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

test.skipIf(!hasDom)('an app with no triggers checks on a schedule: Watch for and Runs as, a new agent each check on its cheap model, and the watch is what is sent', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="app:pagerduty"]'));
  await settle();
  expect($('[data-super-value="listen"]')?.textContent).toBe(W.checkEvery(10));
  expect($('[data-super-value="mode"]')).toBeNull();
  expect($('[data-super-try]')).toBeNull();
  expect($('[data-super-watch-hint]')?.textContent).toBe(W.watchHint);
  const save = $<HTMLButtonElement>('[data-super-save]')!;
  expect(save.disabled).toBe(true);

  await click($('[data-super-value="listen"]'));
  expect($$('[data-super-every]').map((el) => el.getAttribute('data-super-every'))).toEqual(['5', '10', '30', '60']);
  await click($('[data-super-every="30"]'));
  expect($('[data-super-value="listen"]')?.textContent).toBe(W.checkEvery(30));

  await typeWatch('The checkout-api service on harbor: any new incident, and when one is acknowledged or resolved.');
  expect(save.disabled).toBe(true);
  await click($('[data-super-value="runs-as"]'));
  // A watch starts a new agent each check: no running sessions, no folder.
  expect($$('[data-super-runs-session]')).toHaveLength(0);
  // The agent's cheap model is picked first when it offers one.
  const claude = SESSIONS.launch!.agents.find((a) => a.agent === 'claude-code')!.choices!;
  const models = claude.models;
  claude.models = [...models, 'haiku'];
  try {
    await click($('[data-super-runs-new="claude-code"]'));
  } finally {
    claude.models = models;
  }
  expect($('[data-super-value="folder"]')).toBeNull();
  expect($('[data-super-value="runs-as"]')?.textContent).toContain(W.watchBy('Claude Code'));
  expect(save.disabled).toBe(false);
  await click(save);
  const sent = posted()[0]!;
  expect(sent.triggers).toEqual([{ kind: 'watch', what: 'The checkout-api service on harbor: any new incident, and when one is acknowledged or resolved.', every_minutes: 30, toolkit: 'pagerduty', toolkit_name: 'PagerDuty' }]);
  expect(sent).toMatchObject({ reach: 'every', agent: 'claude-code', model: 'haiku', grouping: 'rolling' });
  expect(sent.reader).toBeUndefined();
  expect(sent.folder).toBeUndefined();
});

test.skipIf(!hasDom)('GitHub offers the schedule beside its kinds; a kind ticked again goes back to events', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="github"]'));
  await click($('[data-super-value="listen"]'));
  expect($$('[data-super-reason]').length).toBeGreaterThan(0);
  await click($('[data-super-every="10"]'));
  expect($('[data-super-add-repo]')).toBeNull();
  expect($('[data-super-bring="watch"]')).not.toBeNull();
  // A watch is one rolling thread: Group into is not offered.
  expect($('[data-super-value="group"]')).toBeNull();
  await click($('[data-super-value="listen"]'));
  await click($('[data-super-reason="mention"]'));
  expect($('[data-super-bring="watch"]')).toBeNull();
  expect($('[data-super-add-repo]')).not.toBeNull();
  expect($('[data-super-value="group"]')).not.toBeNull();
  expect($('[data-super-try]')).not.toBeNull();
});

test.skipIf(!hasDom)('"On this computer" goes straight to a watch with no app: no GitHub kinds or line, and no app is sent', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="local"]'));
  await settle();
  expect($('[data-super-value="listen"]')?.textContent).toBe(W.checkEvery(10));
  expect($('[data-super-bring="watch"]')).not.toBeNull();
  expect($('[data-super-add-repo]')).toBeNull();
  await click($('[data-super-value="listen"]'));
  expect($$('[data-super-reason]')).toHaveLength(0);
  expect($$('[data-super-every]').length).toBe(4);
  await click($('[data-super-every="60"]'));
  await typeWatch("The nightly job's log in ~/jobs/nightly.log: any run that failed or did not finish.");
  await click($('[data-super-value="runs-as"]'));
  await click($('[data-super-runs-new="claude-code"]'));
  await click($('[data-super-save]'));
  const sent = posted()[0]!;
  expect(sent.triggers).toEqual([{ kind: 'watch', what: "The nightly job's log in ~/jobs/nightly.log: any run that failed or did not finish.", every_minutes: 60 }]);
  expect(sent.icon).toBeUndefined();
});

test.skipIf(!hasDom)("a saved watch's settings read back as one, and Save keeps it a watch", async () => {
  server.records = [{ id: 'sch_watch', name: 'checkout-api incidents', enabled: true, reach: 'every', grouping: 'rolling', agent: 'claude-code', model: 'haiku', triggers: [{ kind: 'watch', what: 'Any new incident on checkout-api.', every_minutes: 10, toolkit: 'pagerduty', toolkit_name: 'PagerDuty' }] }];
  await openSettings('sch_watch');
  expect($('[data-super-value="listen"]')?.textContent).toBe(W.checkEvery(10));
  expect($<HTMLTextAreaElement>('[data-super-bring="watch"]')?.value).toBe('Any new incident on checkout-api.');
  await click($('[data-super-save]'));
  const saved = server.calls.find((c) => c.method === 'POST' && c.path === inboxUrl('/super/sch_watch'))!.body!;
  expect(saved.triggers).toEqual([{ kind: 'watch', what: 'Any new incident on checkout-api.', every_minutes: 10, toolkit: 'pagerduty', toolkit_name: 'PagerDuty' }]);
  expect(saved).toMatchObject({ agent: 'claude-code', model: 'haiku' });
});

test.skipIf(!hasDom)("a watch's thread says who checks and how often, never \"every event, no AI\"", async () => {
  server.records = [{ id: 'sch_watch', name: 'checkout-api incidents', enabled: true, reach: 'every', agent: 'claude-code', triggers: [{ kind: 'watch', what: 'x', every_minutes: 10, toolkit: 'pagerduty', toolkit_name: 'PagerDuty' }] }];
  adoptSuperOn(true);
  const { SuperTopLine } = await import('./SuperTopLine');
  const { createRoot } = await import('react-dom/client');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<SuperTopLine meta={{ super_id: 'sch_watch', source: 'composio', toolkit: 'pagerduty', key: 'k' }} today={2} />));
    await settle();
    const line = $('[data-super-top="sch_watch"]')?.textContent ?? '';
    expect(line).toContain(W.checksEvery('Claude Code', 10));
    expect(line).not.toContain(W.everyEvent);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

test.skipIf(!hasDom)('switched off: nothing is drawn and nothing is read', async () => {
  await openNew();
  expect($('dialog')).toBeNull();
  expect(server.calls).toEqual([]);
});
