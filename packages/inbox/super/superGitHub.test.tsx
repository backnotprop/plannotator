/**
 * Super threads and GitHub in the window (round 2 of the back end), each piece in its real component over a mocked
 * fetch. What this catches: a GitHub state that says another state's words or offers more than one action; "Try it"
 * ever asking for the route that writes a made-up event, or listing more than five; repos that the server would refuse
 * saved without a word; a check asked too soon reading like a failure; a super thread whose last check failed with no
 * sign in its thread or the sidebar; the held bar saying a super thread "replied in" itself; any of it reading the
 * server while the switch is off.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { SuperSection, SUPER_OPEN_COOKIE } = (hasDom ? await import('./SuperSection') : {}) as typeof import('./SuperSection');
const { SuperDialogHost } = (hasDom ? await import('./SuperDialogHost') : {}) as typeof import('./SuperDialogHost');
const { useSuperLine } = (hasDom ? await import('./SuperTopLine') : {}) as typeof import('./SuperTopLine');
const { openSuperDialog, closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn, adoptSuperTailnet } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { PHONE_QUERY } = (hasDom ? await import('../phone') : {}) as typeof import('../phone');
const { resetSuperStoreForTests, superCountsFrame } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { superErrorWords } = (hasDom ? await import('./superInput') : {}) as typeof import('./superInput');
const { clockTime, lastCheckSays } = (hasDom ? await import('./githubWords') : {}) as typeof import('./githubWords');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');
const { InboxApiError } = (hasDom ? await import('../apiError') : {}) as typeof import('../apiError');
const { HeldNoticeLine } = (hasDom ? await import('../components/HeldNoticeLine') : {}) as typeof import('../components/HeldNoticeLine');
const { arrivalOf, hereLine, elsewhereLine } = (hasDom ? await import('../newsWords') : {}) as typeof import('../newsWords');
const { storage, setStorageBackend, resetStorageBackend } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');
const stored = new Map<string, string>();

const HARBOR = 'sch_01M9SUPERGHUB0000000000HA';
const now = new Date().toISOString();
const inTenMinutes = new Date(Date.now() + 10 * 60_000).toISOString();
const record = (id: string, name: string) => ({
  id,
  name,
  enabled: true,
  approved_at: now,
  prompt: '',
  schedule: null,
  if_missed: 'skip',
  runs_on: 'this_computer',
  folder: { scratch: true },
  agent: 'claude-code',
  attachments: [],
  thread_id: null,
  handled_through: null,
  triggers: [{ kind: 'github', repos: ['acme/harbor'] }],
  reach: 'every',
  grouping: 'per_item',
  created_at: now,
  updated_at: now,
});
const counts = (code: string | null = null) => ({ quiet: 0, surfaced: 4, deduped: 0, today: 4, last_event_at: now, last_poll_at: now, last_error: code ? 'GitHub said no.' : null, last_error_code: code });
const THREAD = {
  thread_id: 'msg_a',
  messages: [{ created_at: now, super_event: { super_id: HARBOR, source: 'github' as const, key: 'gh:acme/harbor#212', name: 'harbor PRs' } }],
};
const ROWS = [{ thread_id: 'msg_a', project: { id: 'prj_1', name: 'acme/harbor' }, project_id: 'prj_1', last_at: now, unread: true, thread_name: null, participants: [], super: { id: HARBOR, name: 'harbor PRs', source: 'github', event_count: 1 } } as unknown as InboxListRow];
const sample = (n: number) => ({ key: `gh:acme/harbor#${n}`, title: `Fix flaky upload test ${n}`, reason: 'review_requested', url: `https://github.com/acme/harbor/pull/${n}`, repo: 'acme/harbor', at: now });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let calls: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
let github: Record<string, unknown> = { connected: true, state: 'ok', via: 'gh', retry_at: null, error: null };
let lastCode: string | null = null;
let saved: Record<string, unknown> = {};
let pollAnswer: Record<string, unknown> = { polled: true, queued: 0, deduped: 0, not_modified: false, error: null, error_code: null };
let dryAnswer: () => Promise<Response> = async () => Response.json({});
let signInAnswer: () => Response = () => Response.json({ ok: true });
const undo: (() => void)[] = [];
/** The window's computer as the browser says it (signIn.ts reads `navigator.platform`): a Mac unless a test says not. */
const onPlatform = (platform: string) => {
  const before = Object.getOwnPropertyDescriptor(navigator, 'platform');
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true });
  undo.push(() => (before ? Object.defineProperty(navigator, 'platform', before) : delete (navigator as { platform?: string }).platform));
};
/** A phone-sized window (phone.ts `usePhone` reads PHONE_QUERY). */
const onPhone = () => {
  const before = window.matchMedia;
  window.matchMedia = ((query: string) => ({ media: query, matches: query === PHONE_QUERY, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  undo.push(() => void (window.matchMedia = before));
};

beforeEach(() => {
  if (!hasDom) return;
  onPlatform('MacIntel');
  signInAnswer = () => Response.json({ ok: true });
  savedFetch = globalThis.fetch;
  calls = [];
  github = { connected: true, state: 'ok', via: 'gh', retry_at: null, error: null };
  lastCode = null;
  saved = {};
  pollAnswer = { polled: true, queued: 0, deduped: 0, not_modified: false, error: null, error_code: null };
  adoptSuperOn(false);
  resetSuperStoreForTests();
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  storage.removeItem(SUPER_OPEN_COOKIE);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ path, method, body });
    if (path.endsWith('/sources/github/sign-in')) return signInAnswer();
    if (path.endsWith('/test')) return dryAnswer();
    if (path.endsWith('/poll')) return Response.json(pollAnswer);
    if (path.includes('/sources/github/status')) return Response.json(github);
    if (path.includes('/quiet?')) return Response.json({ items: [], next: null, counts: counts() });
    if (path.startsWith('/api/inbox/super')) return Response.json({ super: [{ ...record(HARBOR, 'harbor PRs'), ...saved }], counts: { [HARBOR]: counts(lastCode) }, sources: { github } });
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
  adoptSuperTailnet(false);
  for (const step of undo.splice(0).reverse()) step();
  storage.removeItem(SUPER_OPEN_COOKIE);
  resetStorageBackend();
});

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
async function draw(node: ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await settle();
}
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
const superCalls = () => calls.filter((c) => c.path.startsWith('/api/inbox/super'));
function TopLine() {
  const ui = useSuperLine({ row: null as ReactNode }, THREAD);
  return <div data-meta="">{ui.row}</div>;
}
const openEdit = async () => {
  await act(async () => openSuperDialog({ kind: 'edit', id: HARBOR, name: 'harbor PRs' }));
  await settle(50);
};

test.skipIf(!hasDom)('each GitHub state says its own words, with at most one action', async () => {
  adoptSuperOn(true);
  await draw(<SuperDialogHost />);
  const states: [Record<string, unknown>, string, string | null][] = [
    [{ connected: true, state: 'ok', via: 'gh' }, W.ghViaCli, 'try-it'],
    [{ connected: true, state: 'ok', via: 'env' }, W.ghViaEnv, 'try-it'],
    [{ connected: false, state: 'gh_missing', via: null }, W.ghMissing, 'check'],
    [{ connected: false, state: 'signed_out', via: null }, W.ghSignedOut, 'sign-in'],
    [{ connected: false, state: 'token_rejected', via: 'gh' }, W.ghRejected, 'sign-in'],
    [{ connected: false, state: 'token_rejected', via: null }, W.ghRejected, 'sign-in'],
    [{ connected: false, state: 'token_rejected', via: 'env' }, W.ghRejectedEnv, 'check'],
    [{ connected: true, state: 'rate_limited', via: 'gh', retry_at: inTenMinutes }, W.ghWait(clockTime(inTenMinutes)), null],
    [{ connected: true, state: 'error', via: 'gh', error: 'GitHub answered 502.' }, W.ghError, 'check'],
  ];
  for (const [status, words, action] of states) {
    await act(async () => closeSuperDialog());
    resetSuperStoreForTests();
    github = status;
    await openEdit();
    // The line reads "reading" until the connection's read answers: 50 ms was not always enough on a busy machine.
    const at = `[data-super-github="${String(status.state)}"]`;
    for (const end = Date.now() + 3_000; !document.querySelector(at) && Date.now() < end; ) await settle(20);
    const line = document.querySelector(at);
    expect(line?.textContent).toContain(words);
    const buttons = line ? [...line.querySelectorAll('button')] : [];
    expect(buttons.length).toBe(action ? 1 : 0);
    if (action === 'try-it') expect(line?.querySelector('[data-super-try-it]')).not.toBeNull();
    if (action === 'check') expect(line?.querySelector('[data-super-check]')).not.toBeNull();
    if (action === 'sign-in') expect(line?.querySelector('[data-super-sign-in]')?.textContent).toBe(W.signIn);
    // Sign in only where signing in fixes it: a GITHUB_TOKEN turned down, a missing CLI or GitHub down never offer it.
    if (action !== 'sign-in') expect(line?.querySelector('[data-super-sign-in]')).toBeNull();
  }
  // The wait says a clock time, from the server's retry_at.
  expect(W.ghWait(clockTime(inTenMinutes))).toMatch(/Trying again at \d{1,2}:\d{2}/);
});

test.skipIf(!hasDom)('Check again: a new one reads the connection again; a saved one asks GitHub, and too soon says when the next check is', async () => {
  adoptSuperOn(true);
  github = { connected: false, state: 'gh_missing', via: null };
  await draw(<SuperDialogHost />);
  await act(async () => openSuperDialog({ kind: 'new' }));
  await settle(50);
  await click(document.querySelector('[data-super-source="github"]'));
  github = { connected: true, state: 'ok', via: 'gh' };
  await click(document.querySelector('[data-super-check]'));
  // Asked fresh: the server must not answer from what it held before the sign-in.
  expect(superCalls().some((c) => c.method === 'GET' && c.path.endsWith('/sources/github/status?fresh=1'))).toBe(true);
  expect(superCalls().some((c) => c.path.endsWith('/poll'))).toBe(false);
  expect(document.querySelector('[data-super-github="ok"]')?.textContent).toContain(W.ghViaCli);

  await act(async () => closeSuperDialog());
  resetSuperStoreForTests();
  github = { connected: false, state: 'token_rejected', via: 'env' };
  pollAnswer = { polled: false, queued: 0, deduped: 0, not_modified: true, error: null, error_code: null, retry_at: inTenMinutes };
  await openEdit();
  await click(document.querySelector('[data-super-check]'));
  await settle(50);
  expect(superCalls().find((c) => c.path.endsWith('/poll'))?.path).toBe(`/api/inbox/super/${HARBOR}/poll`);
  const line = document.querySelector('[data-super-github]')!;
  expect(line.textContent).toContain(W.nextCheck(clockTime(inTenMinutes)!));
  expect(line.textContent).not.toContain(W.ghRejectedEnv);
});

const statusReads = () => superCalls().filter((c) => c.method === 'GET' && c.path.includes('/sources/github/status')).length;

test.skipIf(!hasDom)('Sign in asks the Inbox to open the sign-in once and nothing else; back in front, the window reads it signed in', async () => {
  adoptSuperOn(true);
  github = { connected: false, state: 'signed_out', via: null };
  await draw(<SuperDialogHost />);
  await openEdit();
  const before = calls.length;
  await click(document.querySelector('[data-super-sign-in]'));
  const sent = calls.slice(before);
  expect(sent.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/inbox/super/sources/github/sign-in']);
  // Nothing in the body says what to run: the command is the server's own.
  expect(Object.keys(sent[0]!.body ?? {}).filter((key) => key !== 'serverSession')).toEqual([]);
  expect(document.querySelector('[data-super-github="signed_out"]')?.textContent).toContain(W.signInOpened);
  // While Terminal is open the line says so in place of the button: no press opens a second one.
  expect(document.querySelector('[data-super-github="signed_out"]')?.querySelectorAll('button').length).toBe(0);

  github = { connected: true, state: 'ok', via: 'gh' };
  const reads = statusReads();
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await settle(50);
  expect(statusReads()).toBe(reads + 1);
  expect(document.querySelector('[data-super-github="ok"]')?.textContent).toContain(W.ghViaCli);
  expect(document.querySelector('[data-super-try-it]')).not.toBeNull();

  // Signed in, or the dialog closed: coming back to the front reads nothing.
  const signedIn = statusReads();
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await settle(50);
  expect(statusReads()).toBe(signedIn);
  act(() => resetSuperStoreForTests());
  github = { connected: false, state: 'signed_out', via: null };
  await act(async () => closeSuperDialog());
  const closed = statusReads();
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await settle(50);
  expect(statusReads()).toBe(closed);
});

test.skipIf(!hasDom)('a terminal that did not open says so, and the line offers Check again', async () => {
  adoptSuperOn(true);
  github = { connected: false, state: 'token_rejected', via: 'gh' };
  signInAnswer = () => Response.json({ error: 'Terminal did not open.', code: 'open_unavailable' }, { status: 409 });
  await draw(<SuperDialogHost />);
  await openEdit();
  await click(document.querySelector('[data-super-sign-in]'));
  const line = document.querySelector('[data-super-github="token_rejected"]')!;
  expect(line.textContent).toContain(`${W.ghRejected} ${W.signInFailed}`);
  expect([...line.querySelectorAll('button')].map((b) => b.textContent)).toEqual([W.checkAgain]);
});

test.skipIf(!hasDom)('where no terminal opens in front of the person (a phone, a page over the tailnet, not a Mac), the line keeps Check again', async () => {
  adoptSuperOn(true);
  github = { connected: false, state: 'signed_out', via: null };
  await draw(<SuperDialogHost />);
  const offered = async () => {
    await act(async () => closeSuperDialog());
    await openEdit();
    const line = document.querySelector('[data-super-github="signed_out"]')!;
    expect(line.textContent).toContain(W.ghSignedOut);
    return [...line.querySelectorAll('button')].map((b) => b.textContent);
  };
  expect(await offered()).toEqual([W.signIn]);
  act(() => adoptSuperTailnet(true));
  expect(await offered()).toEqual([W.checkAgain]);
  act(() => adoptSuperTailnet(false));
  onPlatform('Linux x86_64');
  expect(await offered()).toEqual([W.checkAgain]);
  onPlatform('Win32');
  expect(await offered()).toEqual([W.signIn]);
  onPlatform('MacIntel');
  onPhone();
  expect(await offered()).toEqual([W.checkAgain]);
  expect(calls.some((c) => c.path.endsWith('/sign-in'))).toBe(false);
});

test.skipIf(!hasDom)('Try it lists up to five matches under the line, and only ever asks for the dry run', async () => {
  adoptSuperOn(true);
  let release: () => void = () => {};
  dryAnswer = () =>
    new Promise((resolve) => {
      release = () => resolve(Response.json({ dry_run: true, github: { connected: true, state: 'ok', via: 'gh' }, total_fetched: 30, matched: 7, sample: [1, 2, 3, 4, 5, 6, 7].map(sample), error: null, error_code: null }));
    });
  await draw(<SuperDialogHost />);
  await openEdit();
  await click(document.querySelector('[data-super-try-it]'));
  expect(document.querySelector('[data-super-tried="loading"]')?.textContent).toBe(W.trying('GitHub'));
  await act(async () => release());
  await settle();
  const tried = document.querySelector('[data-super-tried="matched"]')!;
  // Seven match and five are listed: the line says which five, never a count the list does not show.
  const items = [...tried.querySelectorAll('[data-super-sample]')];
  expect(items.length).toBe(5);
  expect(tried.querySelector('.sp-note')?.textContent).toBe(W.tryMatched('7', '30', String(items.length)));
  expect(items[0]!.textContent).toContain('Fix flaky upload test 1');
  expect(items[0]!.textContent).toContain('acme/harbor');
  expect(items[0]!.querySelector('time')).not.toBeNull();

  dryAnswer = async () => Response.json({ dry_run: true, github: { connected: true, state: 'ok', via: 'gh' }, total_fetched: 12, matched: 0, sample: [], error: null, error_code: null });
  await click(document.querySelector('[data-super-try-it]'));
  expect(document.querySelector('[data-super-tried="none"]')?.textContent).toBe(W.tryNone('12'));

  dryAnswer = async () => Response.json({ dry_run: true, github: { connected: true, state: 'ok', via: 'gh' }, total_fetched: 0, matched: 0, sample: [], error: null, error_code: null });
  await click(document.querySelector('[data-super-try-it]'));
  expect(document.querySelector('[data-super-tried="none"]')?.textContent).toBe(W.tryEmpty);

  dryAnswer = async () => Response.json({ dry_run: true, github: { connected: false, state: 'token_rejected', via: 'gh' }, total_fetched: 0, matched: 0, sample: [], error: 'Bad credentials', error_code: 'token_rejected' });
  await click(document.querySelector('[data-super-try-it]'));
  expect(document.querySelector('[data-super-tried="error"]')?.textContent).toBe(W.ghRejected);

  const tests = superCalls().filter((c) => c.path.endsWith('/test'));
  expect(tests.length).toBe(4);
  for (const call of tests) expect(call.body).toEqual({ dry_run: true });
});

test.skipIf(!hasDom)('settings: the new one’s rows (no tab-style switch), a wrong repo holds Save back, a right one left in the field is saved', async () => {
  adoptSuperOn(true);
  await draw(<SuperDialogHost />);
  await openEdit();
  // The same rows as a new one's second step, each a value whose menu changes it; no segmented switch, no chips.
  expect([...document.querySelectorAll('.sp-rows .sp-rl')].map((el) => el.textContent)).toEqual([W.mode, W.repos, W.listenFor, W.groupInto, W.recent]);
  expect(document.querySelector('dialog [role="radiogroup"], dialog input[type="radio"], dialog input[type="checkbox"]')).toBeNull();
  expect(document.querySelector('[data-super-value="repo"]')?.textContent).toBe('acme/harbor');
  expect(document.querySelector('[data-super-value="listen"]')?.textContent).toBe(W.allEvents);
  expect(document.querySelector('[data-super-value="group"]')?.textContent).toBe(W.perItem);
  await click(document.querySelector('[data-super-value="group"]'));
  await click(document.querySelector('[data-super-grouping="per_day"]'));
  expect(document.querySelector('[data-super-value="group"]')?.textContent).toBe(W.perDay);

  const save = () => document.querySelector<HTMLButtonElement>('[data-super-save]')!;
  await click(document.querySelector('[data-super-add-repo]'));
  await typeInto(document.querySelector('[data-super-repo-input]'), 'fern-api');
  expect(save().disabled).toBe(true);
  await typeInto(document.querySelector('[data-super-repo-input]'), 'acme/fern-api');
  expect(save().disabled).toBe(false);
  await click(save());
  const sent = superCalls().find((c) => c.method === 'PATCH' || (c.method === 'POST' && c.path === `/api/inbox/super/${HARBOR}`));
  expect(sent?.body).toMatchObject({ triggers: [{ kind: 'github', repos: ['acme/harbor', 'acme/fern-api'] }], grouping: 'per_day' });
  // The server's 422 on the repos (`field: triggers`) says the field's own words.
  expect(superErrorWords(new InboxApiError(422, 'validation_error', "triggers[].repos: invalid repository 'fern' (expected 'owner/repo').", 'triggers'))).toBe(W.repoForm);
  expect(superErrorWords(new InboxApiError(422, 'validation_error', 'triggers[].repos: at most 50 repositories.', 'triggers'))).toBe(W.reposMany);
});

test.skipIf(!hasDom)('a failed last check takes the top line, with one action, and marks the sidebar row; Try again too soon says when', async () => {
  adoptSuperOn(true);
  lastCode = 'network';
  pollAnswer = { polled: false, queued: 0, deduped: 0, not_modified: true, error: null, error_code: null, retry_at: inTenMinutes };
  storage.setItem(SUPER_OPEN_COOKIE, '1');
  await draw(
    <>
      <SuperSection rows={ROWS} pick={(go) => go} phone={false} />
      <TopLine />
      <SuperDialogHost />
    </>,
  );
  await settle(50);
  const top = document.querySelector(`[data-super-top="${HARBOR}"]`)!;
  expect(top.getAttribute('data-super-failed')).toBe('network');
  expect(top.textContent).toContain(W.lastFailed('GitHub'));
  expect(top.textContent).not.toContain('today');
  expect(top.querySelectorAll('button').length).toBe(1);
  const mark = document.querySelector(`[data-super-row="${HARBOR}"] [data-super-row-failed="network"]`);
  expect(mark?.getAttribute('aria-label')).toBe(W.lastFailed('GitHub'));
  await click(top.querySelector('[data-super-top-act="retry"]'));
  await settle(50);
  expect(superCalls().find((c) => c.path.endsWith('/poll'))?.path).toBe(`/api/inbox/super/${HARBOR}/poll`);
  expect(top.textContent).toContain(W.nextCheck(clockTime(inTenMinutes)!));
  expect(top.querySelectorAll('button').length).toBe(0);
});

test.skipIf(!hasDom)("an app's failed check names that app, never GitHub; an expired connection says so and points to the settings", async () => {
  adoptSuperOn(true);
  saved = { triggers: [{ kind: 'composio', toolkit: 'jira', toolkit_name: 'Jira', triggers: ['JIRA_NEW_ISSUE_TRIGGER'] }] };
  lastCode = 'forbidden';
  storage.setItem(SUPER_OPEN_COOKIE, '1');
  await draw(
    <>
      <SuperSection rows={ROWS} pick={(go) => go} phone={false} />
      <TopLine />
    </>,
  );
  await settle(50);
  expect(document.querySelector(`[data-super-row="${HARBOR}"] [data-super-row-failed]`)?.getAttribute('aria-label')).toBe(W.lastFailed('Jira'));
  expect(document.querySelector(`[data-super-top="${HARBOR}"]`)?.textContent).toContain(W.lastFailed('Jira'));
  expect(lastCheckSays('connection_expired', null, 'Jira')).toEqual({ words: W.lastExpired('Jira'), action: 'settings' });
});

test.skipIf(!hasDom)('the open group with no super threads says in one line what they are, as Agents and Projects do', async () => {
  adoptSuperOn(true);
  const live = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith('/api/inbox/super') ? Response.json({ super: [], counts: {}, sources: { github } }) : live(input, init))) as typeof fetch;
  storage.setItem(SUPER_OPEN_COOKIE, '1');
  await draw(<SuperSection rows={[]} pick={(go) => go} phone={false} />);
  await settle(50);
  expect(document.querySelector('[data-super-section] .ib-side-empty')?.textContent).toBe(W.groupEmpty);
});

test.skipIf(!hasDom)('a paused one says Paused in the sidebar, dimmed, in place of its count, and in its top line', async () => {
  adoptSuperOn(true);
  saved = { enabled: false };
  storage.setItem(SUPER_OPEN_COOKIE, '1');
  await draw(
    <>
      <SuperSection rows={ROWS} pick={(go) => go} phone={false} />
      <TopLine />
    </>,
  );
  await settle(50);
  const row = document.querySelector(`[data-super-row="${HARBOR}"]`)!;
  expect(row.classList.contains('ib-proj-quiet')).toBe(true);
  expect(row.querySelector('[data-super-paused]')?.textContent).toBe(W.paused);
  expect(row.querySelector('.ib-n:not([data-super-paused])')).toBeNull();
  expect(document.querySelector(`[data-super-top="${HARBOR}"]`)?.textContent).toContain(`· ${W.paused} ·`);
});

test.skipIf(!hasDom)('a sign-in failure points to the settings; a wait has no action', async () => {
  adoptSuperOn(true);
  lastCode = 'token_rejected';
  await draw(
    <>
      <TopLine />
      <SuperDialogHost />
    </>,
  );
  await settle(50);
  const top = document.querySelector(`[data-super-top="${HARBOR}"]`)!;
  expect(top.textContent).toContain(W.lastRejected);
  await click(top.querySelector('[data-super-top-act="settings"]'));
  await settle(50);
  expect(document.querySelector<HTMLInputElement>('[data-super-name]')?.value).toBe('harbor PRs');
  // A token without the notifications scope (GitHub's 403) is fixed by signing in, never by trying again.
  expect(lastCheckSays('forbidden', null)).toEqual({ words: W.lastSignedOut, action: 'settings' });

  await act(async () => closeSuperDialog());
  act(() => root?.unmount());
  resetSuperStoreForTests();
  lastCode = 'rate_limited';
  github = { connected: true, state: 'rate_limited', via: 'gh', retry_at: inTenMinutes };
  await draw(<TopLine />);
  await settle(50);
  const waiting = document.querySelector(`[data-super-top="${HARBOR}"]`)!;
  expect(waiting.textContent).toContain(W.ghWait(clockTime(inTenMinutes)));
  expect(waiting.querySelectorAll('button').length).toBe(0);
});

test.skipIf(!hasDom)('a check that starts failing while the settings are open changes the connection line, with no reload', async () => {
  adoptSuperOn(true);
  await draw(<SuperDialogHost />);
  await openEdit();
  expect(document.querySelector('[data-super-github="ok"]')).not.toBeNull();
  const before = superCalls().filter((c) => c.path.includes('/sources/github/status')).length;
  github = { connected: false, state: 'signed_out', via: null };
  await act(async () => superCountsFrame(JSON.stringify({ counts: { [HARBOR]: counts('signed_out') } })));
  await settle(50);
  expect(document.querySelector('[data-super-github="signed_out"]')?.textContent).toContain(W.ghSignedOut);
  // The same failure heard again asks nothing more.
  await act(async () => superCountsFrame(JSON.stringify({ counts: { [HARBOR]: counts('signed_out') } })));
  await settle(50);
  expect(superCalls().filter((c) => c.path.includes('/sources/github/status')).length).toBe(before + 1);
});

test.skipIf(!hasDom)('the held bar: a super event says the new-thread form, or the count when its title is its own name; off, as before', async () => {
  const T1 = new Date(Date.now() + 1000).toISOString();
  const base = (id: string, over: Partial<InboxListRow>) =>
    ({
      thread_id: id,
      project: { id: 'prj_gh', name: 'acme/fern-api' },
      author: { kind: 'agent', host: 'github', session: null, name: 'fern-api PRs' },
      thread_name: null,
      subject: 'Fix the parser',
      last_at: T1,
      last_agent_at: T1,
      last_author: 'agent',
      questions: { open: 0, answered: 0, total: 0 },
      sent: null,
      ...over,
    }) as unknown as InboxListRow;
  const supered = { super: { id: 'sch_f', name: 'fern-api PRs', source: 'github' as const } };
  const perItem = base('msg_1', supered);
  const rolling = base('msg_2', { ...supered, thread_name: 'fern-api PRs', subject: 'fern-api PRs · 3 new events' });
  const wasRolling = { ...rolling, last_at: now, last_agent_at: now };

  adoptSuperOn(true);
  expect(hereLine([arrivalOf(perItem, undefined)])?.full).toBe('New from fern-api PRs: “Fix the parser”');
  expect(hereLine([arrivalOf(perItem, { ...perItem, last_agent_at: now })])?.full).toBe('New from fern-api PRs: “Fix the parser”');
  expect(hereLine([arrivalOf(rolling, wasRolling)])?.full).toBe('1 new in acme/fern-api');
  expect(hereLine([arrivalOf(perItem, undefined), arrivalOf(rolling, wasRolling)])?.full).toBe('2 new in acme/fern-api');
  expect(elsewhereLine([arrivalOf(perItem, undefined)])?.full).toBe('1 new in acme/fern-api');
  await draw(<HeldNoticeLine here={hereLine([arrivalOf(rolling, wasRolling)])} elsewhere={null} onShow={() => {}} />);
  const bar = document.querySelector('[data-inbox-notice]')!;
  expect(bar.textContent).toContain('1 new');
  expect(bar.textContent).not.toContain('replied in');

  // Off: the row's `super` is not read; the line is as it always was.
  adoptSuperOn(false);
  expect(hereLine([arrivalOf(rolling, wasRolling)])?.full).toContain('replied in “fern-api PRs”');
});

test.skipIf(!hasDom)('off: a failed check, the sidebar and a dialog asked for read nothing and draw nothing', async () => {
  lastCode = 'network';
  storage.setItem(SUPER_OPEN_COOKIE, '1');
  await draw(
    <>
      <SuperSection rows={ROWS} pick={(go) => go} phone={false} />
      <TopLine />
      <SuperDialogHost />
    </>,
  );
  await act(async () => openSuperDialog({ kind: 'edit', id: HARBOR, name: 'harbor PRs' }));
  await settle(50);
  expect(document.querySelector('[data-super-top], [data-super-row-failed], [data-super-github], dialog')).toBeNull();
  expect(superCalls()).toEqual([]);
});
