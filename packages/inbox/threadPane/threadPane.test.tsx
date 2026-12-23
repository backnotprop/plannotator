/**
 * The thread pane, "Work and decisions" (threadPane/), in the real ThreadPane over a mocked fetch. What regresses:
 * - the header button drawn on a thread with nothing for the pane, missing on one that has, or its waiting count wrong
 *   (a launched agent's permission prompt counted);
 * - a way in landing on the wrong tab (the button on the tab last used, the open questions list on Waiting on you, the
 *   checklist on Working on), the last tab forgotten, or the pane kept open on another thread;
 * - the file pane and this pane open together;
 * - Escape not closing it, closing it while a field or a menu has the key, or reaching the thread's close as well;
 * - an item not taking the person to its card (scrolled to, focused, ringed);
 * - a phone getting a side pane instead of its sheet; the pane leaving its thread's slot in a split view;
 * - Working on offered while Settings → Checklist hides checklists;
 * - Escape taken from a layer over the thread, or the pane left open under Artifacts or a guided review;
 * - the pane opening again by itself, or taking focus from a reply, after the thread stopped offering it;
 * - keys pressed in the pane over the thread acting on the thread under it;
 * - a draft pick counted (the counts must be the foot's less its permission prompts);
 * - the slot crossing the beside/over line: focus lost or taken, the thread under it reachable, a reply covered;
 * - focus not landing on the tab a way in opened, or dropped to the page on × and Escape;
 * - a phone's foot sheets carrying the way in;
 * - the pane open again when the person comes back to a thread;
 * - a prototype window making the pane flip between beside and over on each resize, or losing its Escape to the pane;
 * - a key from the page itself acting on a covered thread; an Escape from the page closing a pane in another slot;
 * - focus dropped to the page when the pane closes by itself; a part of the thread drawn while covered left in reach;
 * - focus put on the hidden header button (so dropped to the page) when a phone's bar had given it away to the ⋯ sheet.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import * as paneModel from '@plannotator/shared/inbox/thread-pane';
import { adoptThreadPaneDefaultTab, adoptThreadPaneOn } from './threadPaneOn';
import { resetThreadPaneTabForTests } from '../data/actions/threadPaneTab';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxQuestion, InboxStepsWire, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn, expectFocusWithin } from '../../../tests/helpers/focus';
import { createStepsBus } from '../steps/useThreadSteps';

import { PaneScopeContext } from '../panes/scope';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { useThreadSidePane } = (hasDom ? await import('./useThreadSidePane') : {}) as typeof import('./useThreadSidePane');

const TAB_KEY = 'plannotator-inbox-thread-pane-tab';
/** Each build of the pane's model (it still builds it). */
const modelBuilt = spyOn(paneModel, 'threadPaneModel');
const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-01T09:00:00.000Z' };
const CLAUDE: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const CODEX: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'codex', session: 'ses_b', name: null };
const PERMISSION: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'perm:ses_a', name: null };
const id = (n: number) => `msg_01M5TP0000000000000000000${n}`;
const ROOT = id(1);
const pick = (prompt: string) => [':::question', prompt, '', '- [ ] Oldest first', '- [ ] Newest first', ':::'].join('\n');

function message(n: number, author: InboxAuthor, body: string, edit: (q: InboxQuestion) => InboxQuestion = (q) => q): InboxMessageWire {
  const messageId = id(n);
  const questions: InboxQuestion[] = parseInboxQuestionBlocks(body).map((q) =>
    edit({
      key: q.key,
      position: q.position,
      kind: q.kind,
      prompt: q.prompt,
      context: q.parsed.context,
      choices: q.parsed.choices,
      recommendation: null,
      suggested_text: null,
      stopped: q.stopped,
      holds_up: q.holds_up,
      asked_by_agent_id: author.kind === 'agent' ? author.session : null,
      orphaned: false,
      state: 'open',
      answer: null,
      revision: 0,
      sent_revision: 0,
      picked_by: null,
      picked_at: null,
      sent_reply_id: null,
      message_id: messageId,
      superseded_by: null,
    }),
  );
  return {
    id: messageId,
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: n === 1 ? null : ROOT,
    author,
    subject: n === 1 ? 'Offline queue and conflicts' : null,
    body,
    created_at: `2026-12-03T${String(9 + n).padStart(2, '0')}:15:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
    seq: n,
    ...(questions.length > 0 ? { questions } : {}),
  } as InboxMessageWire;
}

/** Claude Code's question answered and sent (M1, the person's reply M2), Codex stopped on one (M3), a permission prompt (M4). */
const answered = (q: InboxQuestion): InboxQuestion => ({ ...q, state: 'sent', revision: 1, sent_revision: 1, sent_reply_id: id(2), answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['Oldest first'] } });
const THREAD: InboxThread = {
  thread_id: ROOT,
  project: PROJECT,
  subject: 'Offline queue and conflicts',
  thread_name: null,
  resolved_at: null,
  messages: [
    message(1, CLAUDE, `Replay first.\n\n${pick('Replay the oldest writes first, or the newest?')}`, answered),
    message(2, { kind: 'person' }, 'Oldest first.'),
    message(3, CODEX, `Tests pass.\n\n${[':::question', 'Where should the conflict test fixtures live?', '', 'Stopped: I cannot write them yet.', '', '- [ ] tests/fixtures', '- [ ] packages/sync', ':::'].join('\n')}`),
    message(4, PERMISSION, pick('Allow Bash: rm -r build?')),
  ],
} as InboxThread;
/** Nothing for the pane: a message with no ask, no decision, and no checklist. */
const QUIET: InboxThread = { ...THREAD, messages: [message(1, CLAUDE, 'Started the queue.')] } as InboxThread;

const LIST: InboxStepsWire = {
  id: 'stp_ses_a',
  project_id: PROJECT.id,
  thread_id: ROOT,
  agent: CLAUDE,
  updated_at: '2026-12-03T14:40:00.000Z',
  presence: 'working',
  steps: [
    { step: 'Queue writes while offline', status: 'done', note: null, at: '2026-12-03T11:05:00.000Z' },
    { step: 'Conflict handling for edited notes', status: 'doing', note: null, at: '2026-12-03T14:20:00.000Z' },
    { step: 'Background sync on iOS', status: 'todo', note: null, at: '2026-12-03T09:12:00.000Z' },
  ],
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let steps: InboxStepsWire[] = [LIST];

beforeEach(() => {
  if (!hasDom) return;
  // Experimental, off by default: every test here but the switch's own runs with it on.
  adoptThreadPaneOn(true);
  resetThreadPaneTabForTests();
  localStorage.removeItem(TAB_KEY);
  steps = [LIST];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith('/steps')) return Response.json({ serverSession: 's', on: true, steps });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  document.querySelectorAll('.ib-oq-pos, .ib-st-pos').forEach((n) => n.remove());
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  localStorage.removeItem(TAB_KEY);
  adoptThreadPaneOn(false);
  resetThreadPaneTabForTests();
  modelBuilt.mockClear();
});

async function settle(times = 4) {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

type Options = { checklist?: boolean; phone?: boolean; covered?: boolean; inactiveSlot?: boolean };

/** The thread pane as the slot draws it: in a split view's slot that is not the active one when asked. */
function drawn(thread: InboxThread, options: Options) {
  const pane = <ThreadPane {...paneProps(thread, options)} />;
  return options.inactiveSlot ? <PaneScopeContext.Provider value={{ paneId: 'pane_2', active: false }}>{pane}</PaneScopeContext.Provider> : pane;
}

function paneProps(thread: InboxThread, options: Options) {
  return {
    thread,
    threadSteps: { on: options.checklist ?? true, subscribe: createStepsBus().subscribe, boardCard: null },
    sent: null,
    lookSeq: 4,
    phone: options.phone === true,
    covered: options.covered === true,
    onQuestions: () => {},
    onChanged: async () => {},
    onClose: () => {},
    file: null,
    onOpenFile: () => {},
    onOpenGuide: () => {},
  };
}

async function render(thread: InboxThread = THREAD, options: Options = {}) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(drawn(thread, options));
  });
  await settle();
}

async function rerender(thread: InboxThread, options: Options = {}) {
  act(() => root!.render(drawn(thread, options)));
  await settle();
}

const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const paneButton = () => q<HTMLButtonElement>('[data-thread-pane-button]');
const pane = () => q('[data-thread-pane]');
const selectedTab = () => q('[data-thread-pane-tab][aria-selected="true"]')?.getAttribute('data-thread-pane-tab') ?? null;
async function press(el: Element | null) {
  if (!el) throw new Error('nothing to press');
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    (el as HTMLElement).click();
  });
  await settle();
}
function escape(on: Element = document.body): { usedFirst: boolean } {
  let usedFirst = false;
  const app = (event: KeyboardEvent) => (usedFirst = event.defaultPrevented);
  window.addEventListener('keydown', app);
  act(() => {
    on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  window.removeEventListener('keydown', app);
  return { usedFirst };
}

test.skipIf(!hasDom)('the header button: none on a thread with nothing for the pane; on one with asks, the count of what waits, permission prompts left out', async () => {
  await render(QUIET, { checklist: false });
  expect(paneButton()).toBeNull();
  act(() => root?.unmount());
  host?.remove();

  await render(THREAD);
  const button = paneButton()!;
  expect(button).not.toBeNull();
  // One open question (Codex's); the permission prompt is not counted. The count rides the icon and its name.
  expect(button.querySelector('[data-thread-pane-count]')!.textContent).toBe('1');
  expect(button.getAttribute('aria-label')).toBe('Work and decisions, 1 waiting on you');
  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(button.hasAttribute('aria-keyshortcuts')).toBe(false);
  await press(button);
  expect(pane()).not.toBeNull();
  expect(button.getAttribute('aria-pressed')).toBe('true');
  const waiting = [...document.querySelectorAll('[data-thread-pane-list="waiting"] [data-thread-pane-item]')].map((el) => el.textContent ?? '');
  expect(waiting).toHaveLength(1);
  expect(waiting[0]).toContain('Where should the conflict test fixtures live?');
  expect(waiting[0]).toContain('Stopped');
  await press(q('[data-thread-pane-tab="decided"]'));
  const decided = [...document.querySelectorAll('[data-thread-pane-list="decided"] [data-thread-pane-item]')].map((el) => el.textContent ?? '');
  expect(decided).toHaveLength(1);
  expect(decided[0]).toContain('Oldest first');
  // Pressed again, it closes.
  await press(button);
  expect(pane()).toBeNull();
});

test.skipIf(!hasDom)('a prompt written in markdown reads as its plain words in Waiting on you and Decided, never its marks', async () => {
  const boldPick = (prompt: string) => [':::question', prompt, '', '- [ ] **Oldest** first', '- [ ] Newest first', ':::'].join('\n');
  const boldAnswered = (q: InboxQuestion): InboxQuestion => ({ ...answered(q), answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['**Oldest** first'] } });
  await render({
    ...THREAD,
    messages: [message(1, CLAUDE, boldPick('**Replay the `oldest` writes first?**'), boldAnswered), message(2, { kind: 'person' }, 'Oldest first.'), message(3, CODEX, pick('**Which [fixtures](docs/fixtures.md) ship?**'))],
  } as InboxThread);
  await press(paneButton());
  expect(q('[data-thread-pane-list="waiting"] .ib-tp-prompt')?.textContent).toBe('Which fixtures ship?');
  await press(q('[data-thread-pane-tab="decided"]'));
  expect(q('[data-thread-pane-list="decided"] .ib-tp-q')?.textContent).toBe('Replay the oldest writes first?');
  expect(q('[data-thread-pane-list="decided"] .ib-tp-a')?.textContent).toBe('Oldest first');
});

test.skipIf(!hasDom)('a tab past 99 draws "99+" (a row\'s rule), its name keeps the exact count; each label holds its own words, the width it takes when chosen', async () => {
  const many = Array.from({ length: 101 }, (_, i) => message(10 + i, CLAUDE, pick(`Replay batch ${i + 1} oldest or newest first?`), answered));
  await render({ ...THREAD, messages: [...THREAD.messages, ...many] } as InboxThread);
  await press(paneButton());
  const decided = q('[data-thread-pane-tab="decided"]')!;
  expect(decided.querySelector('.ib-tp-n')?.textContent).toBe('99+');
  expect(decided.getAttribute('aria-label')).toBe('Decided, 102 answers');
  expect(q('[data-thread-pane-tab="waiting"] .ib-tp-n')?.textContent).toBe('1');
  // The chosen label is drawn heavier; each reserves that width from its own words, so choosing one moves no tab.
  const labels = [...document.querySelectorAll<HTMLElement>('[data-thread-pane-tab] .ib-tp-l')];
  expect(labels.map((l) => l.textContent)).toEqual(['Working on', 'Waiting on you', 'Decided']);
  for (const label of labels) expect(label.dataset.label).toBe(label.textContent!);
});

test.skipIf(!hasDom)('each way in lands on its tab: the button on Waiting on you, the open questions list on Waiting on you, the checklist on Working on', async () => {
  await render(THREAD);
  await press(paneButton());
  expect(selectedTab()).toBe('waiting');
  // Over the thread here (happy-dom measures no room): its way back closes it.
  await press(q('[data-thread-pane-back]'));
  expect(pane()).toBeNull();

  await press(q('section.ib-pane [data-steps-button]'));
  await press(q('[data-steps-pane]'));
  expect(selectedTab()).toBe('working');
  expect(q('[data-steps-panel]')).toBeNull();
  expect(q('[data-thread-pane-list="working"]')?.textContent).toContain('Conflict handling for edited notes');
  await press(q('[data-thread-pane-back]'));

  await press(q('section.ib-pane [data-open-questions]'));
  await press(q('[data-open-questions-pane]'));
  expect(selectedTab()).toBe('waiting');
  expectFocusWithin(pane(), 'the pane, after its way in from the open questions list');
});

test.skipIf(!hasDom)('the tab last used is remembered; whether the pane is open is not: another thread starts closed', async () => {
  await render(THREAD);
  await press(paneButton());
  await press(q('[data-thread-pane-tab="decided"]'));
  await press(paneButton());
  expect(pane()).toBeNull();
  await press(paneButton());
  expect(selectedTab()).toBe('decided');

  act(() => root!.render(<ThreadPane {...paneProps({ ...THREAD, thread_id: id(9) } as InboxThread, {})} />));
  await settle();
  expect(pane()).toBeNull();
  await press(paneButton());
  expect(selectedTab()).toBe('decided');
});

test.skipIf(!hasDom)('Checklist hidden: no Working on tab, no checklist way in; a thread with no checklist yet says so in one line', async () => {
  await render(THREAD, { checklist: false });
  await press(paneButton());
  expect([...document.querySelectorAll('[data-thread-pane-tab]')].map((t) => t.getAttribute('data-thread-pane-tab'))).toEqual(['waiting', 'decided']);
  expect(q('[data-steps-button]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();

  steps = [];
  await render(THREAD);
  await press(paneButton());
  await press(q('[data-thread-pane-tab="working"]'));
  expect(q('[data-thread-pane-empty="working"]')?.textContent).toBe('No checklist in this thread yet.');
});

test.skipIf(!hasDom)('Escape closes the pane and uses the key, so the thread stays; a field or a menu keeps its own Escape', async () => {
  await render(THREAD);
  await press(paneButton());
  // A field's Escape is the field's.
  const field = document.createElement('textarea');
  q('section.ib-pane')!.appendChild(field);
  expect(escape(field).usedFirst).toBe(false);
  expect(pane()).not.toBeNull();
  // A menu's Escape is the menu's.
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  const item = document.createElement('button');
  menu.appendChild(item);
  document.body.appendChild(menu);
  escape(item);
  expect(pane()).not.toBeNull();
  menu.remove();
  field.remove();
  // Anywhere else in the thread: the pane closes, and App's close of the thread sees the key used.
  expect(escape(q('section.ib-pane')!).usedFirst).toBe(true);
  expect(pane()).toBeNull();
  // With the pane closed, Escape is left to the thread.
  expect(escape(q('section.ib-pane')!).usedFirst).toBe(false);
});

test.skipIf(!hasDom)('an item takes the person to its card: focused and ringed', async () => {
  await render(THREAD);
  await press(paneButton());
  await press(q('[data-thread-pane-list="waiting"] [data-thread-pane-item]'));
  await settle(6);
  const card = q(`[data-message-id="${id(3)}"] [data-question-key]`)!;
  expect(card).not.toBeNull();
  expectFocusOn(card, 'the question card the item named');
  expect(card.classList.contains('ib-q-target')).toBe(true);
});

test.skipIf(!hasDom)('a phone gets the full-height sheet: "‹ Thread" closes it, no ×', async () => {
  await render(THREAD, { phone: true });
  await press(paneButton());
  const sheet = pane()!;
  expect(sheet.classList.contains('ib-full')).toBe(true);
  expect(sheet.classList.contains('ib-phone')).toBe(true);
  expect(q('[data-thread-pane-close]')).toBeNull();
  await press(q('[data-thread-pane-back]'));
  expect(pane()).toBeNull();
});

test.skipIf(!hasDom)('it stays in its own thread\'s slot: beside the thread when both fit, over the thread (inside it) when they do not', async () => {
  const wide = () => ({ x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 800, width: 1200, height: 800, toJSON: () => ({}) }) as DOMRect;
  const saved = HTMLElement.prototype.getBoundingClientRect;
  // A wide slot: the thread's section is 1200 px across.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this.matches('section.ib-pane') ? wide() : saved.call(this);
  };
  try {
    await render(THREAD);
    const slot = host!;
    await press(paneButton());
    const section = q('section.ib-pane')!;
    expect(section.nextElementSibling).toBe(pane());
    expect(pane()!.parentElement).toBe(slot);
    expect(pane()!.hasAttribute('data-thread-pane-covers')).toBe(false);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = saved;
  }
  // A narrow one (happy-dom measures nothing): the pane covers the thread from inside its section.
  act(() => window.dispatchEvent(new Event('resize')));
  await settle();
  expect(q('section.ib-pane')!.contains(pane())).toBe(true);
  expect(pane()!.hasAttribute('data-thread-pane-covers')).toBe(true);
});

test.skipIf(!hasDom)('the file pane, the other pane beside the thread and this pane are never open together', async () => {
  let closedFile = 0;
  let setFile: (open: boolean) => void = () => {};
  let setOther: (open: boolean) => void = () => {};
  let otherOpen = false;
  function Harness() {
    const [fileOpen, setFileOpen] = useState(false);
    setFile = setFileOpen;
    const [other, setOtherOpen] = useState(false);
    setOther = setOtherOpen;
    otherOpen = other;
    const side = useThreadSidePane({
      covered: false,
      other: { open: other, close: () => setOtherOpen(false) },
      body: { current: null },
      threadId: ROOT,
      messages: THREAD.messages,
      open: { questions: [], actions: [] },
      checklist: { shown: true, lists: [LIST] },
      phone: true,
      fileOpen,
      closeFile: () => {
        closedFile += 1;
        setFileOpen(false);
      },
      jumpTo: () => {},
      host: { current: null },
    });
    return (
      <>
        {side.button}
        {side.pane}
      </>
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Harness />);
  });
  await settle();
  await press(paneButton());
  expect(pane()).not.toBeNull();
  // A file opening closes the pane.
  act(() => setFile(true));
  await settle();
  expect(pane()).toBeNull();
  // Opening the pane with the file open closes the file.
  await press(paneButton());
  expect(closedFile).toBe(1);
  expect(pane()).not.toBeNull();
  // The other pane opening closes this one; this one opening closes the other.
  act(() => setOther(true));
  await settle();
  expect(pane()).toBeNull();
  await press(paneButton());
  expect(pane()).not.toBeNull();
  expect(otherOpen).toBe(false);
});

/** The thread's section measured `width` px across (happy-dom measures nothing: 0, a slot too narrow for both). */
function slotWidth(width: () => number): () => void {
  const saved = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const w = width();
    return w > 0 && this.matches('section.ib-pane') ? ({ x: 0, y: 0, top: 0, left: 0, right: w, bottom: 800, width: w, height: 800, toJSON: () => ({}) } as DOMRect) : saved.call(this);
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = saved;
  };
}
async function resize() {
  act(() => window.dispatchEvent(new Event('resize')));
  await settle();
}
function field(): HTMLTextAreaElement {
  const el = document.createElement('textarea');
  q('section.ib-pane')!.appendChild(el);
  act(() => el.focus());
  return el;
}

test.skipIf(!hasDom)('Escape in a layer over the thread (the Ask AI window, a guided review) is that layer\'s; anything covering the thread closes the pane for good', async () => {
  await render(THREAD);
  await press(paneButton());
  for (const mark of ['data-chat-window', 'data-review-pane']) {
    const layer = document.createElement('div');
    layer.setAttribute(mark, '');
    const inside = document.createElement('button');
    layer.appendChild(inside);
    document.body.appendChild(layer);
    expect(escape(inside).usedFirst).toBe(false);
    expect(pane()).not.toBeNull();
    layer.remove();
  }
  // A guided review (or Artifacts) over the thread: the pane closes, and the thread uncovered does not bring it back.
  await rerender(THREAD, { covered: true });
  expect(pane()).toBeNull();
  await rerender(THREAD);
  expect(pane()).toBeNull();
});

test.skipIf(!hasDom)('a thread that stops offering the pane closes it: a new ask later never opens it again or takes focus from a reply', async () => {
  await render(THREAD);
  await press(paneButton());
  expect(pane()).not.toBeNull();
  await rerender(QUIET, { checklist: false });
  expect(paneButton()).toBeNull();
  expect(pane()).toBeNull();
  const reply = field();
  await rerender(THREAD);
  expect(paneButton()).not.toBeNull();
  expect(pane()).toBeNull();
  expectFocusOn(reply, 'the reply being typed');
});

test.skipIf(!hasDom)('keys pressed in the pane over the thread are not the thread\'s: R opens no reply box under it', async () => {
  const key = (on: Element, k: string) =>
    act(() => {
      on.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, bubbles: true, cancelable: true }));
    });
  await render(THREAD);
  await press(paneButton());
  expect(pane()!.hasAttribute('data-thread-pane-covers')).toBe(true);
  key(q('[data-thread-pane-tab][aria-selected="true"]')!, 'r');
  await settle();
  expect(q('.ib-rbox')).toBeNull();
  // The same key in the thread itself opens the box.
  await press(q('[data-thread-pane-back]'));
  key(q('section.ib-pane')!, 'r');
  await settle();
  expect(q('.ib-rbox')).not.toBeNull();
});

test.skipIf(!hasDom)('a question picked in the draft stays listed as Draft but is not counted: the counts are the foot\'s less its permission prompts', async () => {
  const asks = [':::question', 'Where should the conflict test fixtures live?', '', '- [ ] tests/fixtures', '- [ ] packages/sync', ':::', '', ':::question', 'Keep the old queue file?', '', '- [ ] Keep it', '- [ ] Drop it', ':::'].join('\n');
  const draft = (q: InboxQuestion): InboxQuestion => (q.prompt.startsWith('Keep') ? { ...q, state: 'picked', revision: 1, picked_at: '2026-12-03T13:20:00.000Z', answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['Keep it'] } } : q);
  const thread = { ...THREAD, messages: [THREAD.messages[0]!, THREAD.messages[1]!, message(3, CODEX, asks, draft), THREAD.messages[3]!] } as InboxThread;
  await render(thread);
  const foot = q('section.ib-pane [data-open-questions]')!;
  // The foot: Codex's open question and the permission prompt; the draft pick is the draft's.
  expect(Number(foot.getAttribute('data-oq-n')) + Number(foot.getAttribute('data-oq-actions'))).toBe(2);
  expect(paneButton()!.getAttribute('aria-label')).toBe('Work and decisions, 1 waiting on you');
  await press(paneButton());
  expect(q('[data-thread-pane-tab="waiting"] .ib-tp-n')?.textContent).toBe('1');
  const rows = [...document.querySelectorAll('[data-thread-pane-list="waiting"] [data-thread-pane-item]')].map((el) => el.textContent ?? '');
  expect(rows).toHaveLength(2);
  expect(rows.filter((row) => row.includes('Draft'))).toHaveLength(1);
});

test.skipIf(!hasDom)('the slot crossing the line: the pane moves over the thread keeping focus in it and the thread under it inert; with a reply in progress it closes instead', async () => {
  let width = 1200;
  const restore = slotWidth(() => width);
  try {
    await render(THREAD);
    await press(paneButton());
    expect(pane()!.hasAttribute('data-thread-pane-covers')).toBe(false);
    expectFocusOn(q('[data-thread-pane-tab="waiting"]'), 'the tab the button opened');
    width = 0;
    await resize();
    expect(pane()!.hasAttribute('data-thread-pane-covers')).toBe(true);
    expectFocusOn(q('[data-thread-pane-tab="waiting"]'), 'the same tab, the pane drawn over the thread');
    const section = q('section.ib-pane')!;
    const under = [...section.children].filter((el) => el !== pane());
    expect(under.length).toBeGreaterThan(0);
    expect(under.every((el) => el.hasAttribute('inert'))).toBe(true);
    // Beside again: the thread is back in reach.
    width = 1200;
    await resize();
    expect(pane()!.hasAttribute('data-thread-pane-covers')).toBe(false);
    expect(under.some((el) => el.hasAttribute('inert'))).toBe(false);
    // A reply in progress: narrowing closes the pane instead of covering the reply, and focus stays in the reply.
    const reply = field();
    width = 0;
    await resize();
    expect(pane()).toBeNull();
    expectFocusOn(reply, 'the reply being typed');
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('focus: a way in while open lands on its tab; × and Escape from inside put it back on the header button', async () => {
  const restore = slotWidth(() => 1200);
  try {
    await render(THREAD);
    await press(paneButton());
    expectFocusOn(q('[data-thread-pane-tab="waiting"]'), 'Waiting on you, opened by the button');
    await press(q('section.ib-pane [data-steps-button]'));
    await press(q('[data-steps-pane]'));
    expectFocusOn(q('[data-thread-pane-tab="working"]'), 'Working on, from the checklist with the pane open');
    await press(q('[data-thread-pane-close]'));
    expect(pane()).toBeNull();
    expectFocusOn(paneButton(), 'the header button after ×');
    await press(paneButton());
    escape(q('[data-thread-pane-tab][aria-selected="true"]')!);
    await settle();
    expect(pane()).toBeNull();
    expectFocusOn(paneButton(), 'the header button after Escape');
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('a phone: the foot\'s sheets leave the way in out (the header button is it), and the thread under the sheet is inert', async () => {
  await render(THREAD, { phone: true });
  await press(q('section.ib-pane [data-open-questions]'));
  expect(q('[data-open-questions-pane]')).toBeNull();
  await press(q('[data-open-questions-close]'));
  await press(paneButton());
  expect(q('section.ib-pane')!.hasAttribute('inert')).toBe(true);
  await press(q('[data-thread-pane-back]'));
  expect(q('section.ib-pane')!.hasAttribute('inert')).toBe(false);
});

const covering = () => pane()?.hasAttribute('data-thread-pane-covers') ?? false;
const keyDown = (on: Element, k: string) =>
  act(() => {
    on.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, bubbles: true, cancelable: true }));
  });
/** A prototype window as Thread draws it: a full-window modal, the thread section's next sibling. */
function prototypeWindow(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('data-prototype-window', '');
  q('section.ib-pane')!.after(el);
  return el;
}

test.skipIf(!hasDom)('back on a thread after another (J then K), the pane is still closed: it never opens again by itself', async () => {
  await render(THREAD);
  await press(paneButton());
  expect(pane()).not.toBeNull();
  await rerender({ ...THREAD, thread_id: id(9) } as InboxThread);
  expect(pane()).toBeNull();
  await rerender(THREAD);
  expect(pane()).toBeNull();
  expect(q('section.ib-pane [inert]')).toBeNull();
});

test.skipIf(!hasDom)('a prototype window between the thread and the pane beside it: the pane stays beside on every resize', async () => {
  const saved = HTMLElement.prototype.getBoundingClientRect;
  const rect = (left: number, width: number) => ({ x: left, y: 0, top: 0, left, right: left + width, bottom: 800, width, height: 800, toJSON: () => ({}) }) as DOMRect;
  // A slot of 1100 px: the thread 700 beside the pane's 400, or all 1100 with the pane over it.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const beside = [...(this.parentElement?.children ?? [])].some((el) => el.matches('[data-thread-pane]'));
    if (this.matches('section.ib-pane')) return rect(0, beside ? 700 : 1100);
    if (this.matches('[data-thread-pane]') && !this.closest('section.ib-pane')) return rect(700, 400);
    return saved.call(this);
  };
  try {
    await render(THREAD);
    await press(paneButton());
    expect(covering()).toBe(false);
    const proto = prototypeWindow();
    for (let i = 0; i < 3; i++) {
      await resize();
      expect(covering()).toBe(false);
    }
    proto.remove();
  } finally {
    HTMLElement.prototype.getBoundingClientRect = saved;
  }
});

test.skipIf(!hasDom)('Escape with a prototype window open is the window\'s: the pane under it stays open', async () => {
  await render(THREAD);
  await press(paneButton());
  const proto = prototypeWindow();
  expect(escape(document.body).usedFirst).toBe(false);
  expect(pane()).not.toBeNull();
  proto.remove();
  expect(escape(document.body).usedFirst).toBe(true);
  expect(pane()).toBeNull();
});

test.skipIf(!hasDom)('a key from the page itself while the pane covers the thread (over it, or a phone\'s sheet) is not the thread\'s', async () => {
  await render(THREAD);
  await press(paneButton());
  expect(covering()).toBe(true);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  keyDown(document.body, 'r');
  await settle();
  expect(q('.ib-rbox')).toBeNull();
  // The pane closed, the same key from the page opens the reply box.
  await press(q('[data-thread-pane-back]'));
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  keyDown(document.body, 'r');
  await settle();
  expect(q('.ib-rbox')).not.toBeNull();
  act(() => root?.unmount());
  host?.remove();

  await render(THREAD, { phone: true });
  await press(paneButton());
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  keyDown(document.body, 'r');
  await settle();
  expect(q('.ib-rbox')).toBeNull();
});

test.skipIf(!hasDom)('in a split view, an Escape from the page itself is the active slot\'s: the pane in another slot stays open', async () => {
  await render(THREAD, { inactiveSlot: true });
  await press(paneButton());
  expect(escape(document.body).usedFirst).toBe(false);
  expect(pane()).not.toBeNull();
  // From inside its own pane, its Escape still closes it.
  expect(escape(q('[data-thread-pane-tab][aria-selected="true"]')!).usedFirst).toBe(true);
  expect(pane()).toBeNull();
});

test.skipIf(!hasDom)('the pane closing by itself with focus inside (the thread covered) puts focus on the header button, not the page', async () => {
  const restore = slotWidth(() => 1200);
  try {
    await render(THREAD);
    await press(paneButton());
    expectFocusOn(q('[data-thread-pane-tab="waiting"]'), 'the tab the button opened');
    await rerender(THREAD, { covered: true });
    expect(pane()).toBeNull();
    expectFocusOn(paneButton(), 'the header button after the pane closed by itself');
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('a phone\'s bar short of room gives the button to the ⋯ sheet, whose item opens the pane as the button does', async () => {
  await render(THREAD, { phone: true });
  const head = q('section.ib-pane .ib-phead')!;
  const more = () => q('section.ib-pane [data-thread-more]');
  // The bar with its button: the sheet has no item for it.
  await press(more());
  expect(q('[data-thread-menu]')).not.toBeNull();
  expect(q('[data-thread-pane-menu-item]')).toBeNull();
  escape(q('[data-thread-menu]')!);
  await settle();
  // The bar gave it away (headFit.ts `pane`; happy-dom lays nothing out, so the step is set by hand).
  head.setAttribute('data-fit', 'tight pane');
  await press(more());
  const item = q('[data-thread-pane-menu-item]')!;
  expect(item).not.toBeNull();
  expect(item.getAttribute('aria-label')).toBe('Work and decisions, 1 waiting on you');
  await press(item);
  expect(pane()!.classList.contains('ib-phone')).toBe(true);
  expect(selectedTab()).toBe('waiting');
});

test.skipIf(!hasDom)('the sheet closing on a phone whose bar gave the button away puts focus on the header\'s ⋯, not on the hidden button or the page', async () => {
  // The pane's own rules, so the given-away button is not drawn here as on the page.
  const style = document.createElement('style');
  style.textContent = readFileSync(new URL('./threadPane.css', import.meta.url), 'utf8');
  document.head.appendChild(style);
  try {
    await render(THREAD, { phone: true });
    q('section.ib-pane .ib-phead')!.setAttribute('data-fit', 'tight pane');
    await press(q('section.ib-pane [data-thread-more]'));
    await press(q('[data-thread-pane-menu-item]'));
    expectFocusOn(q('[data-thread-pane-tab="waiting"]'), 'Waiting on you, opened from the ⋯ sheet');
    await press(q('[data-thread-pane-back]'));
    expect(pane()).toBeNull();
    expectFocusOn(q('section.ib-pane [data-thread-more]'), "the header's ⋯ after ‹ Thread");
  } finally {
    style.remove();
  }
});

test.skipIf(!hasDom)('a part of the thread drawn while the pane covers it is out of reach too, and back in reach once it closes', async () => {
  await render(THREAD);
  await press(paneButton());
  expect(covering()).toBe(true);
  const late = document.createElement('div');
  act(() => {
    q('section.ib-pane')!.appendChild(late);
  });
  await settle();
  expect(late.hasAttribute('inert')).toBe(true);
  await press(q('[data-thread-pane-back]'));
  expect(late.hasAttribute('inert')).toBe(false);
  late.remove();
});

/** Anything of the pane in the page: its button, the pane, and each way in. */
const anyOfThePane = () => document.querySelector('[data-thread-pane-button], .ib-tp-btn, [data-thread-pane], [data-open-questions-pane], [data-steps-pane], [data-thread-pane-menu-item]');

test.skipIf(!hasDom)("switched off (everyone's default): no header button, no way in from the open questions list or the checklist, no remembered tab reopening it, and no model built; turned on, it is all there at once; off again, the open pane goes", async () => {
  adoptThreadPaneOn(false);
  // A tab used before (the pane was on once): it opens nothing by itself.
  localStorage.setItem(TAB_KEY, 'decided');
  await render(THREAD);
  expect(anyOfThePane()).toBeNull();
  // The foot's two lists are as they were before the pane: the open questions list ends with "Skip…".
  await press(q('section.ib-pane [data-steps-button]'));
  expect(q('[data-steps-panel]')).not.toBeNull();
  expect(anyOfThePane()).toBeNull();
  escape(q('[data-steps-panel]')!);
  await settle();
  await press(q('section.ib-pane [data-open-questions]'));
  const items = [...document.querySelectorAll<HTMLElement>('[data-open-questions-list] [role="menuitem"]')];
  expect(items.length > 0 && items.at(-1)!.hasAttribute('data-open-questions-skip-mode')).toBe(true);
  expect(anyOfThePane()).toBeNull();
  escape(q('[data-open-questions-list]')!);
  await settle();
  // Nothing of the pane was built for the thread, render after render.
  expect(modelBuilt).not.toHaveBeenCalled();

  // Turned on (Settings, another window, a linked computer): the button comes without a reload.
  act(() => adoptThreadPaneOn(true));
  await settle();
  expect(modelBuilt).toHaveBeenCalled();
  expect(paneButton()?.getAttribute('aria-label')).toBe('Work and decisions, 1 waiting on you');
  await press(paneButton());
  expect(selectedTab()).toBe('decided');
  // Off again while it is open: the pane and the button go.
  act(() => adoptThreadPaneOn(false));
  await settle();
  expect(anyOfThePane()).toBeNull();
});

test.skipIf(!hasDom)("switched off on a phone: no item in the ⋯ sheet, even on a bar that would have given the button away", async () => {
  adoptThreadPaneOn(false);
  await render(THREAD, { phone: true });
  expect(anyOfThePane()).toBeNull();
  // As a narrow bar's fit would have it with the switch on (happy-dom lays nothing out, so it is set by hand).
  q('section.ib-pane .ib-phead')!.setAttribute('data-fit', 'tight pane');
  await press(q('section.ib-pane [data-thread-more]'));
  expect(q('[data-thread-menu]')).not.toBeNull();
  expect(anyOfThePane()).toBeNull();
  expect(modelBuilt).not.toHaveBeenCalled();
});

test.skipIf(!hasDom)('configured default tab "waiting": overrides remembered tab even with zero waiting items, keeps manual switches while open, and reapplies on reopen or another agent thread', async () => {
  // Remembered tab in localStorage is "decided"; thread has only a decided question and checklist (0 waiting).
  localStorage.setItem(TAB_KEY, 'decided');
  adoptThreadPaneDefaultTab('waiting');
  const noWaiting: InboxThread = {
    ...THREAD,
    messages: [
      message(1, CLAUDE, `Replay first.\n\n${pick('Replay the oldest writes first, or the newest?')}`, answered),
      message(2, { kind: 'person' }, 'Oldest first.'),
    ],
  } as InboxThread;
  await render(noWaiting);
  await press(paneButton());
  expect(selectedTab()).toBe('waiting');

  // Manually switching tabs during the session stays on that tab while the pane remains open.
  await press(q('[data-thread-pane-tab="decided"]'));
  expect(selectedTab()).toBe('decided');

  // Closing and reopening applies the configured default tab again.
  await press(q('[data-thread-pane-back]'));
  expect(pane()).toBeNull();
  await press(paneButton());
  expect(selectedTab()).toBe('waiting');

  // Explicit Checklist popover entry still opens Working on.
  await press(q('[data-thread-pane-back]'));
  await press(q('section.ib-pane [data-steps-button]'));
  await press(q('[data-steps-pane]'));
  expect(selectedTab()).toBe('working');

  // Switching to another agent's thread closes the pane; opening it there uses the configured default ("waiting").
  const otherAgentThread: InboxThread = {
    ...THREAD,
    thread_id: id(9),
    messages: [message(9, CODEX, `Check status.\n\n${pick('Approve release?')}`, answered)],
  } as InboxThread;
  await rerender(otherAgentThread);
  expect(pane()).toBeNull();
  await press(paneButton());
  expect(selectedTab()).toBe('waiting');
});

test.skipIf(!hasDom)('configured default tab "working" falls back to waiting when Checklist is off, and a live setting change takes effect on the next open', async () => {
  adoptThreadPaneDefaultTab('working');
  await render(THREAD, { checklist: false });
  await press(paneButton());
  expect(selectedTab()).toBe('waiting');
  await press(q('[data-thread-pane-back]'));

  // Changing default tab live to "decided" takes effect on the next open without a reload.
  act(() => adoptThreadPaneDefaultTab('decided'));
  await settle();
  await press(paneButton());
  expect(selectedTab()).toBe('decided');
});

test.skipIf(!hasDom)('a linked machine thread applies this window\'s configured default tab identically to a local thread', async () => {
  localStorage.setItem(TAB_KEY, 'decided');
  adoptThreadPaneDefaultTab('waiting');
  const remoteThread: InboxThread = {
    ...THREAD,
    thread_id: id(8),
    machine: 'ibx_01MAA000000000000000000001',
    messages: [
      message(1, CLAUDE, `Remote decision.\n\n${pick('Ship remote change?')}`, answered),
      message(2, { kind: 'person' }, 'Yes.'),
    ],
  } as InboxThread;
  await render(remoteThread);
  await press(paneButton());
  expect(selectedTab()).toBe('waiting');
});
