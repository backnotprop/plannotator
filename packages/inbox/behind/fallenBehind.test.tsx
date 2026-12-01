/**
 * Fallen behind in the window (behind/): the pill, its dialog and the thread's nudge note, over a stand-in for the two
 * routes (no Inbox runs). What regresses: the pill reading again on every render (a request storm), Resume posting a
 * reply in the person's name, a "Nudged 3×" thread losing the person's own Nudge, the announcements, opening a thread
 * leaving the dialog up, buttons Tab cannot reach, focus lost when the dialog closes, and a nudge drawn as a Tidy.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BehindAnswer, BehindRow } from './behindApi';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { BehindPill } = (hasDom ? await import('./BehindPill') : {}) as typeof import('./BehindPill');
const { BehindDialogHost, closeBehindDialog } = (hasDom ? await import('./BehindDialogHost') : {}) as typeof import('./BehindDialogHost');
const { useBehind, BEHIND_SETTLE_MS } = (hasDom ? await import('./useBehind') : {}) as typeof import('./useBehind');
const { BEHIND_WORDS } = (hasDom ? await import('./behindWords') : {}) as typeof import('./behindWords');
const { TidyNote } = (hasDom ? await import('../components/Tidy') : {}) as typeof import('../components/Tidy');

const pi = { host: 'pi', name: 'Pi' };
const base = { agent: pi, quietMs: 96 * 3_600_000, age: '4d', ended: false, nudged: 0, reason: 'its checklist is at 3 of 6' };
const ROWS: BehindRow[] = [
  { ...base, id: 'msg_a', name: 'Harbor deploy window', signal: { kind: 'pr', state: 'draft', label: '#212', why: 'quiet' }, action: 'nudge' },
  { ...base, id: 'msg_b', name: 'fern-api retries', signal: { kind: 'steps', done: 3, total: 6 }, action: 'nudge' },
  { ...base, id: 'msg_d', name: 'ledger export', signal: { kind: 'steps', done: 2, total: 7 }, action: 'stuck', nudged: 3 },
  { ...base, id: 'msg_c', name: 'quill-docs search', signal: { kind: 'steps', done: 1, total: 4 }, action: 'resume', ended: true },
];

let rows: BehindRow[] = [];
/** Rows that changed on the server after the dialog read them: null, no longer behind; else the row as it is now. */
let changed: Record<string, BehindRow | null> = {};
let gets = 0;
let posts: { path: string; body: Record<string, unknown> }[] = [];
let savedFetch: typeof fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;
let opened: string[] = [];

/** "Nudge on its own" on the stand-in server, and whether its save sticks. */
let auto = false;
let autoSaves = true;
let autoLost = false;
const answerOf = (): BehindAnswer => ({
  count: rows.filter((r) => (auto ? r.action === 'stuck' || r.action === 'resume' : r.action !== 'nudged' && r.action !== 'none')).length,
  rows,
  auto,
});

beforeEach(() => {
  if (!hasDom) return;
  rows = ROWS.map((r) => ({ ...r }));
  auto = false;
  autoSaves = true;
  autoLost = false;
  changed = {};
  gets = 0;
  posts = [];
  opened = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ path, body });
      if (path.endsWith('/settings') && 'behind_nudge' in body) {
        // `autoLost`: saved, but the answer never came back (the window cannot tell what happened).
        if (autoLost) auto = (body.behind_nudge as { on: boolean }).on;
        if (!autoSaves || autoLost) return new Response(JSON.stringify({ error: 'config.json could not be saved', code: 'config_not_saved' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
        const on = (body.behind_nudge as { on: boolean }).on;
        // Turned on, the server nudges this computer's threads that offer Nudge as it saves (Nudge all's pass).
        if (on && !auto) rows = rows.map((r) => (r.action === 'nudge' && !r.machine ? { ...r, action: 'nudged' as const } : r));
        auto = on;
        return json({ behind_nudge: { on } });
      }
      if (!path.includes('/behind/nudge')) return json({});
      const ids = body.threads as string[];
      // What changed since the dialog read: the server skips these (gone: no longer behind; or redrawn).
      const skipped = ids.filter((id) => id in changed);
      rows = rows.flatMap((r) => (r.id in changed ? (changed[r.id] ? [changed[r.id]!] : []) : ids.includes(r.id) ? [{ ...r, action: 'nudged' as const }] : [r]));
      return json({ ...answerOf(), nudged: ids.filter((id) => !skipped.includes(id)), skipped });
    }
    if (path.endsWith('/settings')) return json({ behind_nudge: { on: auto } });
    if (path.includes('/behind')) gets += 1;
    return json(answerOf());
  }) as typeof fetch;
  host = document.createElement('div');
  // The sidebar foot the dialog falls back to when its pill is gone.
  host.innerHTML = '<aside class="ib-side"><button type="button" class="ib-cpill" data-connect="">Connect agent</button></aside><div data-mount=""></div>';
  document.body.appendChild(host);
  root = createRoot(host.querySelector('[data-mount]')!);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => closeBehindDialog());
  sheetClosed = 0;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

let sheetClosed = 0;

/** The window: the sidebar's pill (gone while a phone's sheet is closed: `sheet: false`) and the dialog's host outside it. */
function Harness({ cursor, sheet = true }: { cursor: number; tick?: object; sheet?: boolean }) {
  const behind = useBehind(true, cursor);
  return (
    <>
      {sheet && <BehindPill answer={behind.answer} onAnswer={behind.set} onOpenThread={(thread) => opened.push(thread)} onOpen={() => (sheetClosed += 1)} />}
      <BehindDialogHost />
    </>
  );
}

const settle = async (ms = 0) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel as never) as T | null;
const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
  });
  await settle();
};
const live = () => q('[data-fb-live]')!.textContent!.trim();

async function openDialog() {
  act(() => root!.render(<Harness cursor={1} />));
  await settle();
  const pill = q('[data-fallen-behind]')!;
  pill.focus();
  await click(pill);
  return pill;
}

test.skipIf(!hasDom)('renders many times with the same list cursor: one read; a burst of cursor moves: one more read once it settles', async () => {
  for (let i = 0; i < 25; i++) act(() => root!.render(<Harness cursor={7} tick={{}} />));
  await settle(50);
  expect(gets).toBe(1);
  for (const cursor of [8, 9, 10]) act(() => root!.render(<Harness cursor={cursor} tick={{}} />));
  await settle(BEHIND_SETTLE_MS + 200);
  expect(gets).toBe(2);
});

test.skipIf(!hasDom)('the pill counts what the person can act on, and opens the dialog on the first thread', async () => {
  await openDialog();
  expect(q('[data-fallen-behind]')!.getAttribute('data-fallen-behind')).toBe('4');
  expect(q('[data-dialog="fallen-behind"]')).not.toBeNull();
  expect(document.activeElement?.classList.contains('ib-fb-name')).toBe(true);
  // The scrolling list a screen reader enters is named by the dialog's own visible title.
  const list = q('[data-dialog="fallen-behind"] [role="list"]')!;
  expect(document.getElementById(list.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(BEHIND_WORDS.title);
});

test.skipIf(!hasDom)("opening it closes a phone's sidebar sheet, and the dialog stays over the list once the sheet (and its pill) is gone", async () => {
  await openDialog();
  expect(sheetClosed).toBe(1);
  act(() => root!.render(<Harness cursor={1} sheet={false} />));
  await settle();
  expect(q('[data-fallen-behind]')).toBeNull();
  expect(q('[data-dialog="fallen-behind"]')).not.toBeNull();
  await click(q('[data-fb-nudge="msg_a"]'));
  expect(q('[data-fb-row="msg_a"] [data-fb-nudged]')).not.toBeNull();
});

test.skipIf(!hasDom)("Nudge on a row nudges that thread alone, and says so", async () => {
  await openDialog();
  await click(q('[data-fb-nudge="msg_a"]'));
  expect(posts.map((p) => [p.path.includes('/behind/nudge'), p.body.threads])).toEqual([[true, ['msg_a']]]);
  // The person's press, never the switch's (which would pass over a 3× row and never start a stopped session).
  expect(posts[0]!.body.auto).toBeUndefined();
  expect(q('[data-fb-row="msg_a"] [data-fb-nudged]')).not.toBeNull();
  expect(live()).toBe(BEHIND_WORDS.nudged);
});

test.skipIf(!hasDom)("Nudge on a linked computer's row shows Nudged at once and leaves the pill's count, though the merged list read after it still gives that computer's rows from before", async () => {
  const LAPTOP = 'ibx_01JZ7APT0P0000000000000000';
  const far: BehindRow = { ...base, id: 'msg_f', name: 'Broken anchor links', signal: { kind: 'steps', done: 2, total: 5 }, action: 'nudge', machine: LAPTOP, machine_name: 'Laptop' };
  // The merged read keeps answering Laptop's row as it was before the press.
  rows = [rows[0]!, far];
  const stub = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method !== 'POST' || !path.startsWith(`/api/inbox/m/${LAPTOP}/behind/nudge`)) return stub(input, init);
    posts.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    // Laptop's own answer, read there after the press: its own rows, which name no computer.
    const { machine: _m, machine_name: _n, ...theirs } = far;
    return new Response(JSON.stringify({ count: 0, rows: [{ ...theirs, action: 'nudged' }], nudged: ['msg_f'], skipped: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const { resetMachineRoutes } = await import('../inboxUrl');
  try {
    await openDialog();
    expect(q('[data-fallen-behind]')!.getAttribute('data-fallen-behind')).toBe('2');
    await click(q('[data-fb-nudge="msg_f"]'));
    expect(posts.map((p) => p.path)).toEqual([`/api/inbox/m/${LAPTOP}/behind/nudge`]);
    expect(q('[data-fb-row="msg_f"] [data-fb-nudged]')).not.toBeNull();
    expect(q('[data-fb-row="msg_f"] [data-fb-machine]')!.textContent).toBe('Laptop');
    expect(q('[data-fb-all]')!.textContent).toBe(BEHIND_WORDS.all(1));
    expect(q('[data-fallen-behind]')!.getAttribute('data-fallen-behind')).toBe('1');
  } finally {
    resetMachineRoutes();
  }
});

test.skipIf(!hasDom)('Nudge all nudges every thread with a Nudge showing (not the ended one, not Nudged 3×), and says how many', async () => {
  await openDialog();
  await click(q('[data-fb-all]'));
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body.threads).toEqual(['msg_a', 'msg_b']);
  expect(q('.ib-fb-sent')!.textContent).toContain(BEHIND_WORDS.sent(2));
  expect(live()).toBe(BEHIND_WORDS.sent(2));
});

test.skipIf(!hasDom)("Resume sends the thread's nudge to the ended session, never a reply in the person's name", async () => {
  await openDialog();
  await click(q('[data-fb-resume="msg_c"]'));
  expect(posts.map((p) => p.path.includes('/behind/nudge'))).toEqual([true]);
  expect(posts[0]!.body.threads).toEqual(['msg_c']);
  // It says it is a Resume press: the only press the server lets start an ended session.
  expect(posts[0]!.body.resume).toBe(true);
  expect(posts.some((p) => p.path.includes('/reply'))).toBe(false);
  expect(q('[data-fb-row="msg_c"] [data-fb-starting]')).not.toBeNull();
  expect(live()).toBe(BEHIND_WORDS.starting);
});

test.skipIf(!hasDom)('Nudge and Nudge all never say they are a Resume', async () => {
  await openDialog();
  await click(q('[data-fb-nudge="msg_a"]'));
  await click(q('[data-fb-all]'));
  expect(posts).toHaveLength(2);
  expect(posts.every((p) => p.body.resume === undefined)).toBe(true);
});

test.skipIf(!hasDom)('a Nudge the server skipped shows what is true: the ended session redraws as ended, never "Nudged"', async () => {
  await openDialog();
  changed = { msg_a: { ...ROWS[0]!, action: 'resume', ended: true } };
  await click(q('[data-fb-nudge="msg_a"]'));
  expect(q('[data-fb-row="msg_a"] [data-fb-nudged]')).toBeNull();
  expect(q('[data-fb-row="msg_a"] [data-fb-resume="msg_a"]')).not.toBeNull();
  expect(q('[data-fb-row="msg_a"]')!.textContent).toContain(BEHIND_WORDS.ended);
  expect(live()).toBe('');
});

test.skipIf(!hasDom)('a Nudge on a thread no longer behind: the row leaves, and nothing says Nudged', async () => {
  await openDialog();
  changed = { msg_b: null };
  await click(q('[data-fb-nudge="msg_b"]'));
  expect(q('[data-fb-row="msg_b"]')).toBeNull();
  expect(live()).toBe('');
});

test.skipIf(!hasDom)('Nudge all with a stale list announces only what was sent', async () => {
  await openDialog();
  changed = { msg_b: { ...ROWS[1]!, action: 'resume', ended: true } };
  await click(q('[data-fb-all]'));
  expect(posts[0]!.body.threads).toEqual(['msg_a', 'msg_b']);
  expect(live()).toBe(BEHIND_WORDS.sent(1));
  expect(q('[data-fb-row="msg_b"] [data-fb-resume="msg_b"]')).not.toBeNull();
});

test.skipIf(!hasDom)('a thread nudged 3 times says so and keeps the Nudge button the person can still reach and press', async () => {
  await openDialog();
  const row = q('[data-fb-row="msg_d"]')!;
  expect(row.querySelector('.ib-fb-stuck')!.textContent).toBe(BEHIND_WORDS.stuck);
  // A phone always shows Nudge, so its second line carries the words (behind.css, from this attribute).
  expect(row.querySelector('.ib-fb-c1')!.getAttribute('data-stuck-word')).toBe(BEHIND_WORDS.stuck);
  expect(q('[data-fb-row="msg_a"] .ib-fb-c1')!.hasAttribute('data-stuck-word')).toBe(false);
  await click(row.querySelector('[data-fb-nudge="msg_d"]'));
  expect(posts[0]!.body.threads).toEqual(['msg_d']);
});

test.skipIf(!hasDom)("every row's action and the foot are in Tab's reach (enabled, not taken out of the tab order)", async () => {
  await openDialog();
  const dialog = q('[data-dialog="fallen-behind"]')!;
  const reachable = new Set([...dialog.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.disabled && b.tabIndex >= 0 && !b.closest('[hidden], [inert]')));
  for (const sel of ['[data-fb-nudge="msg_a"]', '[data-fb-nudge="msg_b"]', '[data-fb-nudge="msg_d"]', '[data-fb-resume="msg_c"]', '[data-fb-all]', '.ib-fb-how']) {
    expect(reachable.has(dialog.querySelector<HTMLButtonElement>(sel)!)).toBe(true);
  }
  for (const id of ['msg_a', 'msg_b', 'msg_d']) expect(dialog.querySelector(`[data-fb-nudge="${id}"]`)!.getAttribute('aria-label')).toContain(rows.find((r) => r.id === id)!.name);
});

test.skipIf(!hasDom)('opening a thread from its name closes the dialog and opens that thread', async () => {
  await openDialog();
  await click(q('[data-fb-row="msg_b"] .ib-fb-name'));
  expect(opened).toEqual(['msg_b']);
  expect(q('[data-dialog="fallen-behind"]')).toBeNull();
});

test.skipIf(!hasDom)('closing returns focus to the pill; with the pill gone after Nudge all took the count to 0, to the sidebar foot', async () => {
  const pill = await openDialog();
  await click(q('[data-dialog="fallen-behind"] [aria-label="Close"]'));
  expectFocusOn(pill, 'the pill');
  rows = rows.filter((r) => r.action === 'nudge');
  act(() => root!.unmount());
  root = createRoot(host!.querySelector('[data-mount]')!);
  await openDialog();
  await click(q('[data-fb-all]'));
  expect(q('[data-fallen-behind]')).toBeNull();
  await click(q('[data-dialog="fallen-behind"] [aria-label="Close"]'));
  expectFocusOn(q('[data-connect]'), 'the Connect agent pill');
});

test.skipIf(!hasDom)("a nudge in its thread is its own quiet line with the agent's name and the words it got, never a Tidy", async () => {
  const words = 'This thread looks unfinished: its checklist is at 3 of 6.';
  act(() => root!.render(<TidyNote run="ndg_01M80000000000000000000009" agent="Pi" words={words} time="9:02 AM" fullWhen="Nov 30, 2026, 9:02 AM" />));
  const note = q('[data-nudge-note]')!;
  expect(note).not.toBeNull();
  expect(q('[data-tidy-note]')).toBeNull();
  expect(note.textContent).toContain(BEHIND_WORDS.sentTo('Pi'));
  expect(note.querySelector('[data-nudge-words]')!.textContent).toBe(words);
});

/** A linked computer (Laptop) whose rows the merged list gives with `machine`; its door is reached through the forward. */
const LAPTOP = 'ibx_01JZ7APT0P0000000000000000';
const farRows = (): BehindRow[] => [
  { ...base, id: 'msg_far1', name: 'Broken anchor links', signal: { kind: 'pr', state: 'open', label: '#23', why: 'failing' }, action: 'nudge', machine: LAPTOP, machine_name: 'Laptop' },
  { ...base, id: 'msg_far2', name: 'Health check endpoint', signal: { kind: 'steps', done: 2, total: 5 }, action: 'nudge', machine: LAPTOP, machine_name: 'Laptop' },
];

test.skipIf(!hasDom)("a linked computer's rows are listed and counted, name their computer, and their Nudge goes to that computer; Nudge all splits by computer", async () => {
  rows = [...rows, ...farRows()];
  await openDialog();
  expect(posts).toEqual([]);
  // Named by its computer under its name; this computer's rows name none.
  expect(q('[data-fb-row="msg_far1"] [data-fb-machine]')!.textContent).toBe('Laptop');
  expect(q('[data-fb-row="msg_a"] [data-fb-machine]')).toBeNull();
  await click(q('[data-fb-row="msg_far1"] [data-fb-nudge="msg_far1"]'));
  expect(posts.map((p) => [p.path, p.body.threads])).toEqual([[`/api/inbox/m/${LAPTOP}/behind/nudge`, ['msg_far1']]]);
  expect(q('[data-fb-row="msg_far1"] [data-fb-nudged]')).not.toBeNull();
  posts = [];
  await click(q('[data-fb-all]'));
  const sent = Object.fromEntries(posts.map((p) => [p.path, p.body.threads]));
  expect(sent).toEqual({ '/api/inbox/behind/nudge': ['msg_a', 'msg_b'], [`/api/inbox/m/${LAPTOP}/behind/nudge`]: ['msg_far2'] });
  // One press, one key on both computers.
  expect(new Set(posts.map((p) => p.body.idempotency_key)).size).toBe(1);
  expect(live()).toBe(BEHIND_WORDS.sent(3));
});

test.skipIf(!hasDom)('Nudge all with a linked computer that could not take it: its rows are never shown as nudged, and only what was sent is announced', async () => {
  rows = [...rows, ...farRows()];
  const stand = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/m/')) return new Response(JSON.stringify({ error: 'Laptop is not online.', code: 'machine_offline' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    return stand(input, init);
  }) as typeof fetch;
  await openDialog();
  await click(q('[data-fb-all]'));
  expect(q('[data-fb-row="msg_far1"] [data-fb-nudged]')).toBeNull();
  expect(q('[data-fb-row="msg_far2"] [data-fb-nudged]')).toBeNull();
  expect(q('[data-fb-row="msg_a"] [data-fb-nudged]')).not.toBeNull();
  expect(live()).toBe(BEHIND_WORDS.sent(2));
});

const autoSwitch = () => q<HTMLButtonElement>('.ib-fb-foot [role="switch"]');
const textOf = (ids: string | null) => (ids ? document.getElementById(ids)?.textContent?.trim() : undefined);

test.skipIf(!hasDom)('"Nudge on its own" is a real switch in the foot\'s one row, beside Nudge all, named by its label and described by its line', async () => {
  await openDialog();
  const sw = autoSwitch()!;
  expect(sw.getAttribute('aria-checked')).toBe('false');
  expect(textOf(sw.getAttribute('aria-labelledby'))).toBe(BEHIND_WORDS.autoLabel);
  expect(textOf(sw.getAttribute('aria-describedby'))).toBe(BEHIND_WORDS.autoLine);
  expect(sw.disabled).toBe(false);
  expect(sw.closest('.ib-fb-foot')!.querySelector('[data-fb-all]')).not.toBeNull();
});

test.skipIf(!hasDom)('flipping it on saves it, the rows turn Nudged, Nudge all goes, it is announced, and no other line appears', async () => {
  await openDialog();
  await click(autoSwitch());
  expect(posts.map((p) => [p.path, p.body])).toEqual([['/api/inbox/settings', { behind_nudge: { on: true } }]]);
  expect(autoSwitch()!.getAttribute('aria-checked')).toBe('true');
  expect(q('[data-fb-row="msg_a"] [data-fb-nudged]')).not.toBeNull();
  expect(q('[data-fb-row="msg_b"] [data-fb-nudged]')).not.toBeNull();
  // Never the ones it does not touch: Nudged 3× waits for the person, and an ended session keeps its Resume.
  expect(q('[data-fb-row="msg_d"]')!.getAttribute('data-stuck')).toBe('true');
  expect(q('[data-fb-row="msg_c"] [data-fb-resume]')).not.toBeNull();
  expect(q('[data-fb-all]')).toBeNull();
  expect(q('.ib-fb-foot')!.textContent).toBe(`${BEHIND_WORDS.autoLabel}${BEHIND_WORDS.autoLine}`);
  expect(live()).toBe(BEHIND_WORDS.autoLine);
  // The pill counts what still needs the person.
  expect(q('[data-fallen-behind]')!.getAttribute('data-fallen-behind')).toBe('2');
});

test.skipIf(!hasDom)('flipping it on keeps the foot as tall as it was with Nudge all, so the sheet does not jump', async () => {
  // The browser's measure: the foot is 71 px tall while Nudge all sits beside the switch's wrapped line.
  const measure = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const box = measure.call(this);
    return this.classList.contains('ib-fb-foot') && this.querySelector('[data-fb-all]') ? ({ ...box.toJSON(), height: 71 } as DOMRect) : box;
  };
  try {
    await openDialog();
    expect(q<HTMLElement>('.ib-fb-foot')!.style.minHeight).toBe('');
    await click(autoSwitch());
    expect(q('[data-fb-all]')).toBeNull();
    expect(q<HTMLElement>('.ib-fb-foot')!.style.minHeight).toBe('71px');
    // Off again, the foot takes its own height (what it holds then decides it).
    await click(autoSwitch());
    expect(autoSwitch()!.getAttribute('aria-checked')).toBe('false');
    expect(q<HTMLElement>('.ib-fb-foot')!.style.minHeight).toBe('');
  } finally {
    HTMLElement.prototype.getBoundingClientRect = measure;
  }
});

test.skipIf(!hasDom)("flipping it on presses a linked computer's rows as Nudge all would, so they turn at once", async () => {
  rows = [...rows, ...farRows()];
  await openDialog();
  await click(autoSwitch());
  expect(posts.map((p) => [p.path, p.body.threads ?? p.body.behind_nudge])).toEqual([
    ['/api/inbox/settings', { on: true }],
    [`/api/inbox/m/${LAPTOP}/behind/nudge`, ['msg_far1', 'msg_far2']],
  ]);
  // The switch's press, not the person's: that computer sends only to a row that offers Nudge there now (never a
  // 4th to a thread this list may still show before its 3×).
  expect(posts[1]!.body.auto).toBe(true);
  expect(q('[data-fb-row="msg_far1"] [data-fb-nudged]')).not.toBeNull();
});

test.skipIf(!hasDom)('a save that fails puts the switch back, with no new words and nothing nudged', async () => {
  autoSaves = false;
  await openDialog();
  act(() => autoSwitch()!.focus());
  await click(autoSwitch());
  expect(autoSwitch()!.getAttribute('aria-checked')).toBe('false');
  expectFocusOn(autoSwitch(), 'the Nudge on its own switch');
  expect(q('[data-fb-row="msg_a"] [data-fb-nudged]')).toBeNull();
  expect(q('[data-dialog="fallen-behind"] [role="alert"]')).toBeNull();
  expect(q('[data-fb-all]')).not.toBeNull();
  expect(live()).toBe('');
});

test.skipIf(!hasDom)('a save whose answer is lost shows what is saved, and the focus stays on the switch', async () => {
  autoLost = true;
  await openDialog();
  act(() => autoSwitch()!.focus());
  await click(autoSwitch());
  // The server did save it: the switch reads it again and shows it on, not back off.
  expect(autoSwitch()!.getAttribute('aria-checked')).toBe('true');
  expectFocusOn(autoSwitch(), 'the Nudge on its own switch');
});

test.skipIf(!hasDom)('Settings → Capabilities: the row shows the saved switch, reads it again as it shows, and sets the same setting', async () => {
  const { BehindSettingsRow, behindAutoOfSettings } = await import('./BehindSettingsRow');
  expect(behindAutoOfSettings({ behind_nudge: { on: true } })).toBe(true);
  expect(behindAutoOfSettings({ board: { on: true } })).toBeNull();
  // The window read it off; the dialog (or a linked computer) turned it on since.
  auto = true;
  act(() => root!.render(<BehindSettingsRow saved={false} />));
  await settle();
  const sw = () => q('[data-settings-behind-nudge] [role="switch"]');
  expect(sw()!.getAttribute('aria-checked')).toBe('true');
  expect(q('[data-settings-behind-nudge] .ib-l')!.textContent).toBe(BEHIND_WORDS.autoLabel);
  await click(sw());
  expect(posts.map((p) => p.body)).toEqual([{ behind_nudge: { on: false } }]);
  expect(auto).toBe(false);
  expect(sw()!.getAttribute('aria-checked')).toBe('false');
  // A save that fails: back to what is saved, wordless, focus kept.
  autoSaves = false;
  act(() => sw()!.focus());
  await click(sw());
  expect(sw()!.getAttribute('aria-checked')).toBe('false');
  expectFocusOn(sw(), 'the switch');
});

test.skipIf(!hasDom)('opened with it on: only what still needs the person, the switch on, and no Nudge all', async () => {
  auto = true;
  await openDialog();
  expect(q('[data-fallen-behind]')!.getAttribute('data-fallen-behind')).toBe('2');
  expect([...document.querySelectorAll('[data-fb-row]')].map((r) => r.getAttribute('data-fb-row'))).toEqual(['msg_d', 'msg_c']);
  expect(autoSwitch()!.getAttribute('aria-checked')).toBe('true');
  expect(q('[data-fb-all]')).toBeNull();
  // Turned off here: Nudge all is back for what is listed (nothing listed offers Nudge, so there is none to press).
  await click(autoSwitch());
  expect(posts.map((p) => p.body)).toEqual([{ behind_nudge: { on: false } }]);
  expect(autoSwitch()!.getAttribute('aria-checked')).toBe('false');
});

test.skipIf(!hasDom)('"How this decides" says the schedule under Nudges when', async () => {
  await openDialog();
  await click(q('.ib-fb-how'));
  const card = q('[data-fb-how]')!;
  expect(card.querySelector('div > p')!.textContent).toBe('At most 3 nudges per thread: after 2 quiet hours, then 8 hours later, then a day after that.');
  expect(card.querySelector('div > p')!.parentElement!.querySelector('b')!.textContent).toBe(BEHIND_WORDS.howYes);
});
