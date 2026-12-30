/**
 * An existing super thread's settings and the new one's Try it (SuperDialog.tsx, settingsInput.ts, AppParts.tsx,
 * NewSuperRows.tsx), in their real components over a faked server (agentCurates.fixtures.tsx). What this catches: a
 * Save (a rename) that drops what an app's trigger holds and the dialog does not show (a Slack channel filter, its
 * config); "Connected to <app>." said without asking Composio, or when it says otherwise; a rename refused because the
 * reader's session has ended (the reader sent when it did not change); a model or effort set back to the default and
 * never cleared; Try it pressable for an app with nothing picked; a hint that says what Try it does not do.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { $, click, hasDom, openNew, openSettings, server, settle, useCurateWorld } from './agentCurates.fixtures';

const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');
const { settingsInputOf } = (hasDom ? await import('./settingsInput') : {}) as typeof import('./settingsInput');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');

useCurateWorld();

const LINEAR = {
  id: 'sch_lin',
  name: 'Linear issues',
  enabled: true,
  reach: 'every',
  grouping: 'per_item',
  triggers: [{ kind: 'composio', toolkit: 'linear', toolkit_name: 'Linear', triggers: ['LINEAR_ISSUE_CREATED'], config: { team_id: 'ENG' }, filters: { channels: ['eng'] }, poll_seconds: 60 }],
};
const CURATED = { id: 'sch_cur', name: 'Harbor PRs', enabled: true, reach: 'needs_me', grouping: 'per_item', triggers: [{ kind: 'github', repos: ['acme/harbor'] }], reader: { kind: 'session', host: 'claude-code', session: 's_gone' }, prompt: 'Reviews waiting on me.' };

const saved = () => server.calls.filter((c) => c.method === 'POST' && /^\/api\/inbox\/super\/sch_/.test(c.path)).map((c) => c.body!);
async function rename(name: string) {
  const input = $<HTMLInputElement>('[data-super-name]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test.skipIf(!hasDom)('renaming an app’s super thread keeps its trigger’s config, filters and poll cadence', async () => {
  server.records = [LINEAR];
  await openSettings('sch_lin');
  await rename('Linear for ENG');
  await click($('[data-super-save]'));
  const body = saved()[0]!;
  expect(body.name).toBe('Linear for ENG');
  expect(body.triggers).toEqual([LINEAR.triggers[0]]);
});

test.skipIf(!hasDom)('the settings of an app Composio says is not connected say so, with Connect', async () => {
  server.records = [LINEAR];
  server.linear = false;
  await openSettings('sch_lin');
  expect($('[data-super-app-line]')?.getAttribute('data-super-app-line')).toBe('not-connected');
  expect($('[data-super-app-connect]')).not.toBeNull();
  expect(document.body.textContent).not.toContain(W.appConnected('Linear'));
});

test.skipIf(!hasDom)('the settings ask past the server’s cache, once: an app disconnected since is not “Connected”', async () => {
  server.records = [LINEAR];
  server.linear = false;
  // The server's cached answer (hours old) still says connected; only a fresh read says what Composio says now.
  const live = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (/\/composio\/toolkits\?/.test(path) && !path.includes('fresh=1')) {
      server.calls.push({ path, method: 'GET', body: null });
      return Response.json({ toolkits: [{ slug: 'linear', name: 'Linear', connected: true }], error: null, error_code: null });
    }
    return live(input, init);
  }) as typeof fetch;
  await openSettings('sch_lin');
  expect($('[data-super-app-line]')?.getAttribute('data-super-app-line')).toBe('not-connected');
  expect(server.calls.filter((c) => /\/composio\/toolkits\?/.test(c.path)).map((c) => new URL(c.path, 'http://x').searchParams.get('fresh'))).toEqual(['1']);
});

test.skipIf(!hasDom)('an expired connection says it expired and that connecting again fixes it, beside Connect', async () => {
  server.records = [LINEAR];
  const live = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (/\/composio\/toolkits\?/.test(String(input))) return Response.json({ toolkits: [{ slug: 'linear', name: 'Linear', connected: false, connection_state: 'expired' }], error: null, error_code: null });
    return live(input, init);
  }) as typeof fetch;
  await openSettings('sch_lin');
  expect($('[data-super-app-line]')?.getAttribute('data-super-app-line')).toBe('expired');
  expect($('[data-super-app-line]')?.textContent).toContain(W.appExpired('Linear'));
  expect($('[data-super-app-connect]')).not.toBeNull();
});

test.skipIf(!hasDom)('the settings say nothing of the connection while Composio’s answer does not name the app', async () => {
  server.records = [LINEAR];
  server.linear = null;
  await openSettings('sch_lin');
  expect($('[data-super-app-line]')).toBeNull();
  expect(document.body.textContent).not.toContain(W.appConnected('Linear'));
});

test.skipIf(!hasDom)('a rename leaves the reader out, so a super thread whose session ended can still be saved', async () => {
  server.records = [CURATED];
  await openSettings('sch_cur');
  await rename('Harbor reviews');
  await click($('[data-super-save]'));
  const body = saved()[0]!;
  expect(body.name).toBe('Harbor reviews');
  expect(body.prompt).toBe('Reviews waiting on me.');
  expect(['reader', 'agent', 'model', 'effort', 'folder'].filter((key) => key in body)).toEqual([]);
});

test.skipIf(!hasDom)('a model and effort set back to the default are sent as empty, which clears them', () => {
  const pick = { kind: 'new' as const, agent: 'claude-code', folder: { project_id: 'p_harbor' } };
  const draft = { name: 'Harbor PRs', icon: 'github', app: null, repos: [], reasons: [], grouping: 'per_item' as const, pending: '', pendingProblem: null, reach: 'needs_me' as const, prompt: 'Reviews.', reader: pick };
  const input = settingsInputOf(draft, { ...pick, model: 'opus', effort: 'high' }) as Record<string, unknown>;
  expect(input).toMatchObject({ reader: { kind: 'new' }, agent: 'claude-code', model: '', effort: '' });
});

test.skipIf(!hasDom)('a project folder cleared in the settings is sent as a scratch folder, so the server does not keep the old one', () => {
  const pick = { kind: 'new' as const, agent: 'claude-code', folder: null };
  const draft = { name: 'Harbor PRs', icon: 'github', app: null, repos: [], reasons: [], grouping: 'per_item' as const, pending: '', pendingProblem: null, reach: 'needs_me' as const, prompt: 'Reviews.', reader: pick };
  const input = settingsInputOf(draft, { ...pick, folder: { project_id: 'p_harbor' } }) as Record<string, unknown>;
  expect(input.folder).toEqual({ scratch: true });
});

test.skipIf(!hasDom)('Try it’s hint for GitHub’s every event says what the last day would have brought', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="github"]'));
  expect($('.sp-try .sp-hint')?.textContent).toBe(W.tryHint);
});

test.skipIf(!hasDom)('Try it’s hint in the agent mode says the events would go to the agent, not what it would bring', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-mode="agent"]'));
  await click($('[data-super-source="github"]'));
  expect($('.sp-try .sp-hint')?.textContent).toBe("Shows which of the last day's events would have gone to the agent. Nothing is added.");
});

test.skipIf(!hasDom)('switching Mode after Try it clears its results: the hint says what Try it shows in the new mode', async () => {
  adoptSuperOn(true);
  const live = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/super/try')) return Response.json({ dry_run: true, github: { connected: true, state: 'ok', via: 'gh' }, total_fetched: 3, matched: 1, sample: [{ key: 'gh:acme/harbor#7', title: 'Fix the retry loop', url: 'https://github.com/acme/harbor/pull/7', repo: 'acme/harbor', at: new Date().toISOString() }], error: null, error_code: null });
    return live(input, init);
  }) as typeof fetch;
  await openNew();
  await click($('[data-super-source="github"]'));
  await click($('[data-super-try]'));
  await settle();
  expect($('[data-super-tried="matched"]')).not.toBeNull();
  await click($('[data-super-value="mode"]'));
  await click($('[data-super-mode-pick="agent"]'));
  expect($('[data-super-tried]')).toBeNull();
  expect($('.sp-try .sp-hint')?.textContent).toBe(W.tryHintAgent);
});

test.skipIf(!hasDom)('Try it waits for an app’s trigger, and its hint says it shows the app’s latest events', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="app:linear"]'));
  await settle();
  expect($('.sp-try .sp-hint')?.textContent).toBe("Shows the app's latest events. Nothing is added.");
  expect($<HTMLButtonElement>('[data-super-try]')!.disabled).toBe(true);
  await click($('[data-super-try]'));
  expect(server.calls.some((c) => c.path.endsWith('/super/try'))).toBe(false);
});

test.skipIf(!hasDom)('Try it for an app says it is checking that app, never GitHub', async () => {
  adoptSuperOn(true);
  const live = globalThis.fetch;
  let release: () => void = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/super/try')) return new Promise<Response>((resolve) => (release = () => resolve(Response.json({ dry_run: true, github: { connected: true, state: 'ok', via: 'gh' }, total_fetched: 0, matched: 0, sample: [], error: null, error_code: null }))));
    return live(input, init);
  }) as typeof fetch;
  await openNew();
  await click($('[data-super-source="app:linear"]'));
  await settle();
  await click($('[data-super-value="listen"]'));
  await click($('[data-super-reason="LINEAR_ISSUE_CREATED"]'));
  await click($('[data-super-try]'));
  expect($('[data-super-tried="loading"]')?.textContent).toBe(W.trying('Linear'));
  await act(async () => release());
});
