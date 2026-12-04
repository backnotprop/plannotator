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
 * - Working on offered while Settings → Checklist hides checklists.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxQuestion, InboxStepsWire, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn, expectFocusWithin } from '../../../tests/helpers/focus';
import { createStepsBus } from '../steps/useThreadSteps';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { useThreadSidePane } = (hasDom ? await import('./useThreadSidePane') : {}) as typeof import('./useThreadSidePane');

const TAB_KEY = 'plannotator-inbox-thread-pane-tab';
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
});

async function settle(times = 4) {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function paneProps(thread: InboxThread, options: { checklist?: boolean; phone?: boolean }) {
  return {
    thread,
    threadSteps: { on: options.checklist ?? true, subscribe: createStepsBus().subscribe, boardCard: null },
    sent: null,
    lookSeq: 4,
    phone: options.phone === true,
    onQuestions: () => {},
    onChanged: async () => {},
    onClose: () => {},
    file: null,
    onOpenFile: () => {},
    onOpenGuide: () => {},
  };
}

async function render(thread: InboxThread = THREAD, options: { checklist?: boolean; phone?: boolean } = {}) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ThreadPane {...paneProps(thread, options)} />);
  });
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
  // One open question (Codex's); the permission prompt is not counted.
  expect(button.querySelector('[data-thread-pane-count]')?.textContent).toBe('1');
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

test.skipIf(!hasDom)('the file pane and this pane are never open together', async () => {
  let closedFile = 0;
  let setFile: (open: boolean) => void = () => {};
  function Harness() {
    const [fileOpen, setFileOpen] = useState(false);
    setFile = setFileOpen;
    const side = useThreadSidePane({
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
});
