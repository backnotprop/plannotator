/**
 * New super thread (NewSuperThread.tsx, NewSuperRows.tsx) in its real components over a mocked fetch. What this
 * catches: the dialog changing size or frame between its two steps; "An agent curates" picked or sent; a ready-made
 * one not filling the second step; Listen for not following its menu; Start watching sending something other than
 * what the rows show; Back losing what was set; Try it writing anything or asking another route; any of it drawn or
 * read while the experimental switch is off.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { SuperDialogHost } = (hasDom ? await import('./SuperDialogHost') : {}) as typeof import('./SuperDialogHost');
const { openSuperDialog, closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let calls: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
const now = new Date().toISOString();

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  calls = [];
  adoptSuperOn(false);
  resetSuperStoreForTests();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ path, method, body });
    if (path === '/api/inbox/super/try') {
      return Response.json({ dry_run: true, github: { connected: true, state: 'ok', via: 'gh' }, total_fetched: 9, matched: 1, sample: [{ key: 'gh:acme/harbor#212', title: 'Fix the retry loop in the uploader', reason: 'review_requested', url: 'https://github.com/acme/harbor/pull/212', repo: 'acme/harbor', at: now }], error: null, error_code: null });
    }
    if (method === 'POST' && path === '/api/inbox/super') return Response.json({ super: { id: 'sch_new', name: body?.name } }, { status: 201 });
    if (path.startsWith('/api/inbox/super')) return Response.json({ super: [], counts: {}, sources: { github: { connected: true, state: 'ok', via: 'gh' } } });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  closeSuperDialog();
  globalThis.fetch = savedFetch;
  adoptSuperOn(false);
});

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
/** The dialog is its own chunk, drawn once it has arrived after the press (SuperDialogHost): waits for that chunk. */
async function dialogDrawn() {
  await import('./SuperDialog');
  await settle();
}
async function openNew() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<SuperDialogHost />));
  await act(async () => openSuperDialog({ kind: 'new' }));
  await dialogDrawn();
  await settle();
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const typeInto = async (el: Element | null, text: string) => {
  expect(el).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const value = (kind: string) => $(`[data-super-value="${kind}"]`)?.textContent ?? null;
const posts = () => calls.filter((c) => c.method === 'POST');

test.skipIf(!hasDom)('one dialog of one fixed size: the same frame at both steps, and an existing one’s settings in that frame too', async () => {
  adoptSuperOn(true);
  await openNew();
  const dialog = $('dialog')!;
  expect(dialog.className).toBe('ib-dlg sp-new');
  expect($('[data-super-step]')?.getAttribute('data-super-step')).toBe('1');
  await click($('[data-super-source="github"]'));
  // The same dialog element, never a new one drawn for the second step.
  expect($('dialog')).toBe(dialog);
  expect(dialog.className).toBe('ib-dlg sp-new');
  expect($('[data-super-step]')?.getAttribute('data-super-step')).toBe('2');
  await act(async () => closeSuperDialog());
  await act(async () => openSuperDialog({ kind: 'edit', id: 'sch_H', name: 'harbor PRs' }));
  await settle(50);
  expect($('[data-super-edit]')).not.toBeNull();
  expect($('dialog')?.className).toBe('ib-dlg sp-new');
});

/** "Add a repo"'s field, typed into and left as it is (no Enter). */
const typeRepo = async (text: string) => {
  await click($('[data-super-add-repo]'));
  await typeInto($('[data-super-repo-input]'), text);
};
const leaveField = async () => {
  await act(async () => void $('[data-super-repo-input]')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  await settle();
};

test.skipIf(!hasDom)('a repo typed without its owner holds Start watching and Try it back, so it never goes out as every repo', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="github"]'));
  await typeRepo('harbor');
  const save = $<HTMLButtonElement>('[data-super-save]')!;
  const tryIt = $<HTMLButtonElement>('[data-super-try]')!;
  expect(save.disabled).toBe(true);
  expect(tryIt.disabled).toBe(true);
  await leaveField();
  expect($('[data-super-repos-problem]')?.textContent).toBe(W.repoForm);
  expect($<HTMLInputElement>('[data-super-repo-input]')?.value).toBe('harbor');
  expect(save.disabled).toBe(true);
  await click(save);
  await click(tryIt);
  expect(posts()).toEqual([]);
  // Mended, it goes.
  await typeInto($('[data-super-repo-input]'), 'acme/harbor');
  expect(save.disabled).toBe(false);
});

test.skipIf(!hasDom)('a right repo still in the field is added by the press of Start watching, then sent', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="github"]'));
  await typeRepo('acme/harbor acme/fern-api');
  await click($('[data-super-save]'));
  const sent = posts().filter((c) => c.path === '/api/inbox/super');
  expect(sent.length).toBe(1);
  expect(sent[0]!.body).toMatchObject({ triggers: [{ kind: 'github', repos: ['acme/harbor', 'acme/fern-api'] }] });
});

test.skipIf(!hasDom)('Try it with a right repo still in the field tries it with that repo, and adds it to the row', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="github"]'));
  await typeRepo('acme/harbor');
  await click($('[data-super-try]'));
  await settle();
  expect(posts().map((c) => c.path)).toEqual(['/api/inbox/super/try']);
  expect(posts()[0]!.body).toMatchObject({ triggers: [{ kind: 'github', repos: ['acme/harbor'] }] });
  expect(value('repo')).toBe('acme/harbor');
});

test.skipIf(!hasDom)('An agent curates is shown and can never be picked, on either step; Start watching sends every event', async () => {
  adoptSuperOn(true);
  await openNew();
  const agent = $('[data-super-mode="agent"]')!;
  expect(agent.getAttribute('aria-disabled')).toBe('true');
  expect(agent.textContent).toContain(W.modeAgentWhat);
  await click(agent);
  expect(agent.getAttribute('aria-checked')).toBe('false');
  expect($('[data-super-mode="every"]')?.getAttribute('aria-checked')).toBe('true');
  await click($('[data-super-source="github"]'));
  await click($('[data-super-value="mode"]'));
  const pick = $('[data-super-mode-pick="agent"]')!;
  expect(pick.hasAttribute('data-disabled')).toBe(true);
  await click(pick);
  expect(value('mode')).toBe(W.modeEvery);
  await click($('[data-super-save]'));
  expect(posts().find((c) => c.path === '/api/inbox/super')?.body?.reach).toBe('every');
});

test.skipIf(!hasDom)('a ready-made one fills the second step: its name, what it listens for, how it groups', async () => {
  adoptSuperOn(true);
  await openNew();
  // Only what the back end watches today is offered.
  expect([...document.querySelectorAll('[data-super-source]')].map((b) => b.getAttribute('data-super-source'))).toEqual(['github', 'local']);
  expect([...document.querySelectorAll('[data-super-starter]')].map((b) => b.getAttribute('data-super-starter'))).toEqual(['reviews', 'checks', 'daily']);
  await click($('[data-super-starter="checks"]'));
  expect($<HTMLInputElement>('[data-super-name]')?.value).toBe('Checks');
  expect(value('listen')).toBe('Checks');
  expect(value('group')).toBe('One thread for all');
  await click($('[data-super-save]'));
  expect(posts().find((c) => c.path === '/api/inbox/super')?.body).toMatchObject({ name: 'Checks', triggers: [{ kind: 'github', reasons: ['ci_activity'] }], reach: 'every', grouping: 'rolling' });
});

test.skipIf(!hasDom)('Listen for: its menu ticks and unticks kinds, the value says what is ticked, and none ticked is all events', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="github"]'));
  expect(value('listen')).toBe('Review requests, Mentions, Assigned to you');
  await click($('[data-super-value="listen"]'));
  const item = (reason: string) => $(`[data-super-reason="${reason}"]`)!;
  expect(item('author').getAttribute('role')).toBe('menuitemcheckbox');
  expect(item('author').getAttribute('aria-checked')).toBe('false');
  await click(item('author'));
  // A tick keeps the menu open for the next one.
  expect(item('author').getAttribute('aria-checked')).toBe('true');
  expect(value('listen')).toBe('Review requests, Mentions, Assigned to you, Yours');
  for (const reason of ['review_requested', 'mention', 'assign', 'author']) await click(item(reason));
  expect(value('listen')).toBe(W.allEvents);
  await click(item('ci_activity'));
  expect(value('listen')).toBe('Checks');
});

test.skipIf(!hasDom)('Listen for’s menu is held to the room left and scrolls inside, so its last item is reachable', async () => {
  adoptSuperOn(true);
  const style = document.createElement('style');
  style.textContent = await Bun.file(new URL('./super.css', import.meta.url)).text();
  document.head.appendChild(style);
  try {
    await openNew();
    await click($('[data-super-source="github"]'));
    await click($('[data-super-value="listen"]'));
    const menu = $('[data-super-menu="listen"]')!;
    menu.style.setProperty('--available-height', '240px');
    expect(getComputedStyle(menu).maxHeight).toBe('240px');
    expect(getComputedStyle(menu).overflowY).toBe('auto');
    const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    await act(async () => void menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
    await settle();
    expectFocusOn(items.at(-1), 'the last item of the Listen for menu');
  } finally {
    style.remove();
  }
});

test.skipIf(!hasDom)('Start watching sends what the rows show: name, repos added, kinds, grouping', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="github"]'));
  await typeInto($('[data-super-name]'), 'harbor PRs');
  expect(value('repo')).toBeNull();
  await click($('[data-super-add-repo]'));
  const field = $<HTMLInputElement>('[data-super-repo-input]')!;
  await typeInto(field, 'harbor');
  await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle();
  expect($('[data-super-repos-problem]')?.textContent).toBe(W.repoForm);
  await typeInto(field, 'acme/harbor');
  await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle();
  expect(value('repo')).toBe('acme/harbor');
  await click($('[data-super-value="group"]'));
  await click($('[data-super-grouping="per_day"]'));
  expect(value('group')).toBe('One per day');
  await click($('[data-super-save]'));
  const sent = posts().filter((c) => c.path === '/api/inbox/super');
  expect(sent.length).toBe(1);
  expect(sent[0]!.body).toMatchObject({ name: 'harbor PRs', triggers: [{ kind: 'github', repos: ['acme/harbor'], reasons: ['review_requested', 'mention', 'assign'] }], reach: 'every', grouping: 'per_day' });
  expect($('dialog')).toBeNull();
});

test.skipIf(!hasDom)('Back returns to the first step with what was set kept; another start begins fresh', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-starter="reviews"]'));
  await typeInto($('[data-super-name]'), 'harbor reviews');
  await click($('[data-super-value="group"]'));
  await click($('[data-super-grouping="rolling"]'));
  await click($('[data-super-back]'));
  expect($('[data-super-step]')?.getAttribute('data-super-step')).toBe('1');
  expect($('[data-super-mode="every"]')?.getAttribute('aria-checked')).toBe('true');
  await click($('[data-super-starter="reviews"]'));
  expect($<HTMLInputElement>('[data-super-name]')?.value).toBe('harbor reviews');
  expect(value('group')).toBe('One thread for all');
  await click($('[data-super-back]'));
  await click($('[data-super-starter="daily"]'));
  expect($<HTMLInputElement>('[data-super-name]')?.value).toBe('GitHub today');
  expect(value('listen')).toBe(W.allEvents);
  expect(value('group')).toBe('One per day');
  expect(posts()).toEqual([]);
});

test.skipIf(!hasDom)('Try it asks only for the try of the filters shown, lists the matches where its hint was, and saves nothing', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-starter="reviews"]'));
  expect($('.sp-try')?.textContent).toContain(W.tryHint);
  await click($('[data-super-try]'));
  await settle();
  expect(posts().map((c) => c.path)).toEqual(['/api/inbox/super/try']);
  expect(posts()[0]!.body).toEqual({ triggers: [{ kind: 'github', reasons: ['review_requested'] }] });
  expect($('[data-super-tried="matched"]')?.textContent).toContain('Fix the retry loop in the uploader');
  expect($('.sp-try')?.textContent).not.toContain(W.tryHint);
  // Changing the filters puts the hint back: the matches were for the old ones.
  await click($('[data-super-value="listen"]'));
  await click($('[data-super-reason="mention"]'));
  expect($('[data-super-tried]')).toBeNull();
  expect($('.sp-try')?.textContent).toContain(W.tryHint);
});

test.skipIf(!hasDom)('off: asking for a new super thread draws nothing and reads nothing', async () => {
  await openNew();
  expect($('dialog')).toBeNull();
  expect(document.body.textContent).not.toContain(W.newTitle);
  expect(calls).toEqual([]);
});
