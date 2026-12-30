/**
 * Floating reply drafts and Ask AI in the corner (approval "inbox-reply-floaters"), over a scripted Inbox (fetch
 * stubbed, nothing started). Failures to catch:
 * - a draft that does not float after the person typed and left (or closed the box), or that floats after they only
 *   read the thread;
 * - a floating draft's Send posting to the wrong thread or message, or leaving its draft behind (it would come back
 *   in the thread and float again); Discard leaving it; a thread with picks waiting sent without them;
 * - Ask's window listing drafts (the owner: separate windows, "no drafts in Ask's menu");
 * - a draft coming back after Discard because a file was still uploading; Undo losing the files or failing silently;
 * - the window closing itself when the person empties the words to rewrite them; Escape minimizing it (Ask's window
 *   takes no Escape, and this is Ask's window); the bin working while a Send is on its way;
 * - Ask's return arrow pressable with nothing to ask, or not turning into Stop while an answer runs;
 * - a draft floating while "Float reply drafts" is off (the default, the owner 2026-11-08), or a draft that floated
 *   before staying in the corner once it is known to be off; no Ask row in the drafts' corner (the minimized chat is
 *   Ask's own circle in the window's corner, ask/sideCorner.test.tsx).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxReplyDraft, InboxReplyDraftRow, InboxThread } from '@plannotator/core/inbox-types';
import { ChatWindowStore } from '@plannotator/ui/components/chat';

const hasDom = typeof document !== 'undefined';
const mods = (hasDom
  ? {
      ...(await import('./useReplyFloaters')),
      ...(await import('./model')),
      ...(await import('../ask/AskChat')),
      ...(await import('../ask/AskChatMenu')),
      ...(await import('../components/MentionMenuItem')),
      ...(await import('../data/threadMentionRefs')),
      ...(await import('@base-ui/react/menu')),
      ...(await import('../components/Thread')),
      ...(await import('../app/route')),
      ...(await import('../replyDraft')),
      ...(await import('../threadMentions')),
    }
  : {}) as typeof import('./useReplyFloaters') &
  typeof import('./model') &
  typeof import('../ask/AskChat') &
  typeof import('../ask/AskChatMenu') &
  typeof import('../components/MentionMenuItem') &
  typeof import('../data/threadMentionRefs') &
  typeof import('@base-ui/react/menu') &
  typeof import('../components/Thread') &
  typeof import('../app/route') &
  typeof import('../replyDraft') &
  typeof import('../threadMentions');

const PROJECT = { id: 'prj_1', name: 'billing' };
const T0 = '2026-11-07T10:00:00.000Z';

interface Fake {
  drafts: Map<string, InboxReplyDraft>;
  threads: Map<string, InboxThread>;
  posts: { path: string; body: Record<string, unknown> }[];
  saves: number;
  /** Draft saves answer 409 draft_conflict (another window wrote meanwhile). */
  refuseSaves: boolean;
  /** The reply POST waits for this. */
  holdReply: Promise<void> | null;
  /** A Send is refused (after `holdReply`), and draft saves compare their base as the server does. */
  refuseReply: boolean;
}
let fake: Fake;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let toasts: { lead: string; icon?: string; onUndo?: () => void }[] = [];
let opened: string[] = [];

function thread(id: string, agent = 'msg_' + id): InboxThread {
  return {
    thread_id: id,
    subject: `Subject ${id}`,
    project: { ...PROJECT, key: 'billing-1', root: '/w', created_at: T0 },
    messages: [
      {
        id: agent,
        thread_id: id,
        author: { kind: 'agent', name: 'Claude Code', host: 'claude-code', session: 'ses_' + id },
        body: 'I traced the double charge to the retry worker.',
        questions: [],
        created_at: T0,
      },
    ],
  } as unknown as InboxThread;
}

function draft(id: string, body: string, at = T0): InboxReplyDraft {
  return { v: 1, thread_id: id, body, created_at: T0, updated_at: at, files: [] };
}

function row(id: string, picks = 0): InboxReplyDraftRow {
  const saved = fake.drafts.get(id);
  return {
    thread_id: id,
    subject: `Subject ${id}`,
    thread_name: null,
    project: PROJECT,
    author: { kind: 'agent', name: 'Claude Code', host: 'claude-code', session: 'ses_' + id },
    unseen: 0,
    unsent: { reply_at: saved?.updated_at ?? null, picks, comments: 0 },
    reply_preview: saved?.body ?? null,
  } as unknown as InboxReplyDraftRow;
}

let stamp = 0;
const json = (value: unknown) => Response.json(value);

beforeEach(() => {
  if (!hasDom) return;
  fake = { drafts: new Map(), threads: new Map(), posts: [], saves: 0, refuseSaves: false, holdReply: null, refuseReply: false };
  toasts = [];
  opened = [];
  window.localStorage.clear();
  mods.rereadFloatEntries();
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://inbox.test');
    const path = url.pathname;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (init?.method === 'POST') fake.posts.push({ path, body });
    let m = path.match(/\/threads\/([^/]+)\/draft\/delete$/);
    if (m) {
      fake.drafts.delete(decodeURIComponent(m[1]!));
      return json({ ok: true, deleted: true });
    }
    m = path.match(/\/threads\/([^/]+)\/draft$/);
    if (m) {
      const id = decodeURIComponent(m[1]!);
      if (init?.method === 'POST') {
        fake.saves += 1;
        if (fake.refuseSaves) return Response.json({ code: 'draft_conflict', error: 'The draft changed.' }, { status: 409 });
        const now = fake.drafts.get(id) ?? null;
        if (fake.refuseReply && (now?.updated_at ?? null) !== (body.base ?? null)) return Response.json({ code: 'draft_conflict', error: 'The draft changed.' }, { status: 409 });
        const words = String(body.body ?? '');
        if (!words) {
          fake.drafts.delete(id);
          return json({ draft: null });
        }
        const next = draft(id, words, new Date(Date.parse(T0) + ++stamp * 1000).toISOString());
        fake.drafts.set(id, next);
        return json({ draft: next });
      }
      return json({ draft: fake.drafts.get(id) ?? null });
    }
    m = path.match(/\/messages\/([^/]+)\/reply$/);
    if (m) {
      if (fake.holdReply) await fake.holdReply;
      if (fake.refuseReply) return Response.json({ code: 'down', error: 'That did not go.' }, { status: 500 });
      const owner = [...fake.threads.values()].find((t) => t.messages.some((msg) => msg.id === decodeURIComponent(m![1]!)));
      // The server's compare-and-set clear: the draft named by `clear_draft` goes.
      if (owner && fake.drafts.get(owner.thread_id)?.updated_at === body.clear_draft) fake.drafts.delete(owner.thread_id);
      return json({ message_id: m[1], questions: [], reply: { id: 'msg_reply' }, replayed: false });
    }
    m = path.match(/\/threads\/([^/]+)$/);
    if (m) {
      const found = fake.threads.get(decodeURIComponent(m[1]!));
      return found ? json({ serverSession: 's', cursor: 1, thread: found }) : new Response('{}', { status: 404 });
    }
    if (path.includes('/attachments')) return json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return json({ serverSession: 's', home: '/h', project: PROJECT, sessions: [] });
    // The drafts list holds every reply draft, so a menu that read it would list them.
    if (path.endsWith('/drafts')) return json({ serverSession: 's', drafts: [], replies: [...fake.drafts.keys()].map((id) => row(id)) });
    if (path.endsWith('/ask')) return json({ chats: [{ thread_id: 'thr_ask', subject: 'Ledger schema review', project: 'billing', host: 'claude-code', at: T0, unread: false, answering: false }] });
    if (path.includes('/skills')) return json({ skills: [] });
    return json({});
  }) as typeof fetch;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  // The box's last save (sent as it unmounts) is answered by this test's fetch: one failing on the real fetch would
  // be kept for the thread and show in the next test's box.
  for (let i = 0; i < 100 && mods.replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const left = mods.replyDraftUnsaved();
  globalThis.fetch = savedFetch;
  if (left) throw new Error('the test left a reply draft save on its way, or words not saved');
});

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await wait(25);
  }
}

function fakeAsk(over: Partial<import('../ask/useInboxAsk').AskCorner> = {}): import('../ask/useInboxAsk').AskCorner {
  const store = new ChatWindowStore();
  return { on: true, threadId: null, hasChat: false, unseen: false, answering: false, host: 'claude-code', subject: null, minimized: true, circle: false, store, open: () => {}, minimize: () => {}, ...over };
}

let setThreadId: (id: string | null) => void = () => {};
let setRows: (rows: InboxReplyDraftRow[]) => void = () => {};
let setFloatDrafts: (on: boolean | null) => void = () => {};

/** `floatDrafts`: Settings → "Float reply drafts" (on here unless a test says otherwise; null: settings not read yet). */
function Harness({ start, rows: first, ask, floatDrafts: firstFloat = true }: { start: string | null; rows: InboxReplyDraftRow[]; ask: import('../ask/useInboxAsk').AskCorner; floatDrafts?: boolean | null }) {
  const [threadId, setThread] = useState<string | null>(start);
  const [rows, setRowsState] = useState(first);
  const [floatDrafts, setFloat] = useState<boolean | null>(firstFloat);
  setThreadId = setThread;
  setRows = setRowsState;
  setFloatDrafts = setFloat;
  const { layer } = mods.useReplyFloaters({
    rows,
    rowsRead: true,
    threadId,
    phone: false,
    off: false,
    floatDrafts,
    ask,
    openThread: (id) => opened.push(id),
    openDrafts: () => opened.push('drafts'),
    refreshDrafts: () => setRowsState([...fake.drafts.keys()].map((id) => row(id))),
    toast: (next) => toasts.push({ lead: next.lead ?? '', icon: next.icon, onUndo: next.onUndo }),
    dismissToast: () => {},
  });
  return <>{layer}</>;
}

const card = (id: string) => document.querySelector<HTMLElement>(`[data-rf-card="${id}"] .ib-rf-cardopen`);
const floating = () => mods.floatEntries().map((entry) => entry.id);

test('the corner measures the reply bar only while a draft can use it', async () => {
  if (!hasDom) return;
  const pane = document.createElement('section');
  pane.className = 'ib-pane';
  const foot = document.createElement('div');
  foot.className = 'ib-pfoot';
  pane.append(foot);
  document.body.append(pane);
  let reads = 0;
  foot.getBoundingClientRect = () => {
    reads++;
    return new DOMRect(0, 600, 800, 60);
  };
  try {
    fake.drafts.set('thr_a', draft('thr_a', 'Check the totals'));
    await act(async () => root!.render(<Harness start={null} rows={[row('thr_a')]} ask={fakeAsk()} />));
    expect(reads).toBe(0);
    act(() => mods.floatThread('thr_a'));
    await until(() => card('thr_a') !== null, 'the draft beside the reply bar');
    expect(reads).toBeGreaterThan(0);
    expect(host!.hasAttribute('data-rf-room')).toBe(true);
    act(() => mods.unfloatThread('thr_a'));
    expect(host!.hasAttribute('data-rf-room')).toBe(false);
    reads = 0;
    act(() => void window.dispatchEvent(new Event('resize')));
    await wait(50);
    expect(reads).toBe(0);
    // The foot disappeared while nothing was watching. The next draft must start in the window corner.
    foot.hidden = true;
    act(() => mods.floatThread('thr_a'));
    expect(document.querySelector('[data-rf-corner]')?.getAttribute('data-rf-spot')).toBe('corner');
    expect(host!.hasAttribute('data-rf-room')).toBe(false);
  } finally {
    pane.remove();
  }
});

test('a draft floats once its thread is left after typing, or its box closed; a thread only read floats nothing', async () => {
  if (!hasDom) return;
  for (const id of ['thr_a', 'thr_b', 'thr_c']) fake.threads.set(id, thread(id));
  fake.drafts.set('thr_a', draft('thr_a', 'Do the small fix first'));
  fake.drafts.set('thr_b', draft('thr_b', 'Already here before the visit'));
  await act(async () => root!.render(<Harness start="thr_a" rows={[row('thr_a'), row('thr_b')]} ask={fakeAsk()} />));
  // Typed in A (its draft saved again), then left for B.
  fake.drafts.set('thr_a', draft('thr_a', 'Do the small fix first: key on invoice_id', '2026-11-07T10:01:00.000Z'));
  act(() => setThreadId('thr_b'));
  await until(() => floating().includes('thr_a'), 'A to float');
  act(() => setRows([row('thr_a'), row('thr_b')]));
  await until(() => card('thr_a') !== null, "A's row in the corner");
  // B only read: its draft is as it was when B opened. Leaving it floats nothing.
  act(() => setThreadId('thr_c'));
  await wait(600);
  expect(floating()).toEqual(['thr_a']);
  // T6's down arrow in C after typing: C floats, but shows only once the person is elsewhere.
  fake.drafts.set('thr_c', draft('thr_c', 'Write down the 23 reports', '2026-11-07T10:02:00.000Z'));
  act(() => setRows([row('thr_a'), row('thr_b'), row('thr_c')]));
  act(() => mods.replyBoxSetAside('thr_c'));
  await until(() => floating().includes('thr_c'), 'C to float on the down arrow');
  expect(card('thr_c')).toBeNull();
  act(() => setThreadId(null));
  await until(() => card('thr_c') !== null, "C's row once out of C");
  // A stray half word set aside floats nowhere.
  fake.threads.set('thr_d', thread('thr_d'));
  act(() => setThreadId('thr_d'));
  fake.drafts.set('thr_d', draft('thr_d', 'ok', '2026-11-07T10:03:00.000Z'));
  act(() => mods.replyBoxSetAside('thr_d'));
  await wait(700);
  expect(floating()).not.toContain('thr_d');
});

test('Send from a floating draft posts to that thread’s message and clears its draft; Discard removes it', async () => {
  if (!hasDom) return;
  fake.threads.set('thr_a', thread('thr_a', 'msg_agent_a'));
  fake.threads.set('thr_b', thread('thr_b', 'msg_agent_b'));
  fake.drafts.set('thr_a', draft('thr_a', 'Key the retry on invoice_id alone'));
  fake.drafts.set('thr_b', draft('thr_b', 'Leave the ledger for next sprint'));
  mods.floatThread('thr_b', Date.now() - 10_000);
  mods.floatThread('thr_a', Date.now() - 10_000);
  await act(async () => root!.render(<Harness start={null} rows={[row('thr_a'), row('thr_b')]} ask={fakeAsk()} />));
  await until(() => card('thr_a') !== null, 'the corner');
  // Two rows: a press spreads first, then opens.
  act(() => card('thr_a')!.click());
  act(() => card('thr_a')!.click());
  await until(() => document.querySelector<HTMLTextAreaElement>('[data-rf-box="thr_a"] textarea')?.value === 'Key the retry on invoice_id alone', "A's words in its window");
  // Only that draft: no other draft's words, and no Ask transcript.
  expect(document.querySelector('[data-rf-box="thr_a"]')!.textContent).not.toContain('Leave the ledger');
  await until(() => document.querySelector('[data-rf-box="thr_a"] [data-rf-peek]') !== null, 'the thread read');
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_a"] [data-rf-send]')!.click());
  await until(() => fake.posts.some((p) => p.path.endsWith('/reply')), 'the reply');
  const reply = fake.posts.find((p) => p.path.endsWith('/reply'))!;
  expect(reply.path).toEndWith('/messages/msg_agent_a/reply');
  expect(reply.body.words).toBe('Key the retry on invoice_id alone');
  expect(reply.body.clear_draft).toBe(T0);
  await until(() => toasts.some((t) => t.lead === 'Sent to Claude Code'), 'the sent toast');
  expect(fake.drafts.has('thr_a')).toBe(false);
  expect(fake.drafts.has('thr_b')).toBe(true);
  expect(floating()).toEqual(['thr_b']);
  await until(() => document.querySelector('[data-rf-box]') === null, 'the window to close');

  // Discard, from the bin.
  await until(() => card('thr_b') !== null, "B's row");
  act(() => card('thr_b')!.click());
  await until(() => document.querySelector<HTMLTextAreaElement>('[data-rf-box="thr_b"] textarea')?.value === 'Leave the ledger for next sprint', "B's words");
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_b"] [data-rf-discard]')!.click());
  await until(() => fake.posts.some((p) => p.path.endsWith('/threads/thr_b/draft/delete')), 'the discard');
  expect(fake.drafts.has('thr_b')).toBe(false);
  expect(floating()).toEqual([]);
  expect(toasts.at(-1)!.lead).toBe('Reply discarded');
  await until(() => document.querySelector('[data-rf-corner]') === null, 'the corner to go');
});

test('a draft whose thread holds picks hands its Send to the thread and posts nothing', async () => {
  if (!hasDom) return;
  fake.threads.set('thr_p', thread('thr_p'));
  fake.drafts.set('thr_p', draft('thr_p', 'And here is why I picked B'));
  mods.floatThread('thr_p', Date.now() - 10_000);
  await act(async () => root!.render(<Harness start={null} rows={[row('thr_p', 2)]} ask={fakeAsk()} />));
  await until(() => card('thr_p') !== null, 'the corner');
  act(() => card('thr_p')!.click());
  await until(() => document.querySelector('[data-rf-box="thr_p"] [data-rf-send]')?.textContent === 'Open to send', 'Open to send');
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_p"] [data-rf-send]')!.click());
  await wait(100);
  expect(opened).toEqual(['thr_p']);
  expect(fake.posts.some((p) => p.path.endsWith('/reply'))).toBe(false);
});

test('the corner never lists Ask’s chat, only the drafts, and Ask’s own menu never lists a draft', async () => {
  if (!hasDom) return;
  fake.threads.set('thr_a', thread('thr_a'));
  fake.drafts.set('thr_a', draft('thr_a', 'Do the small fix first'));
  mods.floatThread('thr_a', Date.now() - 10_000);
  const ask = fakeAsk({ threadId: 'thr_ask', hasChat: true, subject: 'Ledger schema review' });
  await act(async () => root!.render(<Harness start="thr_ask" rows={[row('thr_a')]} ask={ask} />));
  await until(() => card('thr_a') !== null, "the draft's row");
  // No Ask row in the corner (the owner, 2026-11-09): this thread's chat, minimized, has no button there.
  expect(card('ask')).toBeNull();
  expect(document.querySelectorAll('[data-rf-card]').length).toBe(1);
  act(() => root!.unmount());

  // Ask's header menu, beside the corner with a draft floating (the corner lists it; the drafts list the server
  // answers holds it too): chats only.
  root = createRoot(host!);
  const chat = { thread_id: 'thr_ask', subject: 'Ledger schema review', project: 'billing', host: 'claude-code', at: T0, unread: false, answering: false };
  await act(async () =>
    root!.render(
      <>
        <Harness start={null} rows={[row('thr_a')]} ask={fakeAsk()} />
        <mods.AskChatMenu current={chat} phone={false} onPick={() => {}} />
      </>,
    ),
  );
  await until(() => card('thr_a') !== null, "the draft's row in the corner, beside Ask's menu");
  const chip = document.querySelector<HTMLElement>('[data-ask-chip]')!;
  expect(chip.textContent).toContain('Ask AI · Ledger schema review');
  act(() => chip.click());
  await until(() => document.querySelector('[data-ask-menu] [data-ask-chat]') !== null, 'the menu');
  const menu = document.querySelector('[data-ask-menu]')!;
  expect(menu.textContent).not.toContain('Subject thr_a');
  expect(menu.textContent).not.toContain('Draft');
  expect([...menu.querySelectorAll('[role="menuitem"]')].every((item) => item.hasAttribute('data-ask-chat'))).toBe(true);
});

test('Ask’s return arrow is grey and off while the box is empty, sends once there are words, and is Stop while an answer runs', async () => {
  if (!hasDom) return;
  let sends = 0;
  let stops = 0;
  const box = (words: string, busy: boolean, phone = false) => (
    <mods.AskBox words={words} onWords={() => {}} onSend={() => (sends += 1)} onStop={() => (stops += 1)} busy={busy} posting={false} disabled={false} phone={phone} composerRef={createRef()} notices={null} />
  );
  await act(async () => root!.render(box('', false)));
  const ask = () => document.querySelector<HTMLButtonElement>('[aria-label="Ask"]')!;
  expect(ask().disabled).toBe(true);
  expect(ask().hasAttribute('data-ready')).toBe(false);
  expect(ask().querySelector('[data-ask-glyph="enter"]')).not.toBeNull();
  act(() => ask().click());
  expect(sends).toBe(0);
  await act(async () => root!.render(box('Why did the retry charge twice?', false)));
  expect(ask().disabled).toBe(false);
  expect(ask().hasAttribute('data-ready')).toBe(true);
  act(() => ask().click());
  expect(sends).toBe(1);
  // It sits at the right end of the row (the bin's place on a computer), never as the thread's Send pill.
  expect(ask().closest('.ib-rrow')).not.toBeNull();
  expect(ask().classList.contains('ib-rsend')).toBe(false);
  await act(async () => root!.render(box('Why did the retry charge twice?', true)));
  expect(document.querySelector('[aria-label="Ask"]')).toBeNull();
  act(() => document.querySelector<HTMLElement>('[aria-label="Stop"]')!.click());
  expect(stops).toBe(1);
  // A phone draws an up arrow (its Enter makes a new line).
  await act(async () => root!.render(box('', false, true)));
  expect(ask().querySelector('[data-ask-glyph="up"]')).not.toBeNull();
  expect(ask().disabled).toBe(true);
});

const box = (id: string) => document.querySelector<HTMLElement>(`[data-rf-box="${id}"]`);
const field = (id: string) => document.querySelector<HTMLTextAreaElement>(`[data-rf-box="${id}"] textarea`);

function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function openFloating(id: string, words: string, files: InboxReplyDraft['files'] = [], ask = fakeAsk()) {
  fake.threads.set(id, thread(id));
  fake.drafts.set(id, { ...draft(id, words), files });
  mods.floatThread(id, Date.now() - 10_000);
  await act(async () => root!.render(<Harness start={null} rows={[row(id)]} ask={ask} />));
  await until(() => card(id) !== null, 'the corner');
  act(() => card(id)!.click());
  await until(() => field(id)?.value === words, 'the words in the window');
}

/** The draft's window: its offsets from the viewport's right and bottom, as ChatFrame places it. */
function windowAt(id: string) {
  const win = box(id)!.closest<HTMLElement>('[data-chat-window]') ?? box(id)!;
  return { right: win.style.right, bottom: win.style.bottom };
}

test("a draft's window rests clear of the minimized chat's circle, and above it if moved onto it", async () => {
  if (!hasDom) return;
  // The circle shows (a thread's chat minimized): the window opens lifted clear of the circle's 44 px corner box.
  const circle = fakeAsk({ threadId: 'thr_x', hasChat: true, minimized: true, circle: true });
  await openFloating('thr_a', 'Key the retry on invoice_id alone', [], circle);
  expect(windowAt('thr_a')).toEqual({ right: '16px', bottom: '52px' });
  expect(document.querySelector('[data-rf-layer]')!.hasAttribute('data-rf-over-circle')).toBe(true);
  // No circle: the plain corner, and Ask's layer stays above.
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_a"] [aria-label="Minimize"]')!.click());
  await until(() => box('thr_a') === null, 'the window minimized');
  const plain = fakeAsk();
  await act(async () => root!.render(<Harness start={null} rows={[row('thr_a')]} ask={plain} />));
  await until(() => card('thr_a') !== null, 'the corner');
  act(() => card('thr_a')!.click());
  await until(() => box('thr_a') !== null, 'the window again');
  expect(windowAt('thr_a')).toEqual({ right: '16px', bottom: '16px' });
  expect(document.querySelector('[data-rf-layer]')!.hasAttribute('data-rf-over-circle')).toBe(false);
  // The circle comes while the window rests on the corner (another thread's chat minimized): the window moves up.
  await act(async () => root!.render(<Harness start={null} rows={[row('thr_a')]} ask={{ ...plain, threadId: 'thr_x', hasChat: true, circle: true }} />));
  await until(() => windowAt('thr_a').bottom === '52px', 'the window lifted');
  expect(windowAt('thr_a').right).toBe('16px');
});

test("in a thread with no reply foot on screen (its Artifacts view), the pile rests straight above the minimized chat's circle; back at the foot, beside it", async () => {
  if (!hasDom) return;
  // The open thread in its Artifacts view: its foot is hidden.
  const pane = document.createElement('section');
  pane.className = 'ib-pane';
  const foot = document.createElement('div');
  foot.className = 'ib-pfoot';
  foot.hidden = true;
  pane.appendChild(foot);
  document.body.appendChild(pane);
  try {
    fake.drafts.set('thr_a', draft('thr_a', 'Key the retry on invoice_id alone'));
    mods.floatThread('thr_a', Date.now() - 10_000);
    const pile = () => document.querySelector<HTMLElement>('[data-rf-corner]');
    // No circle (no chat on this thread): the plain corner, 16 px in.
    await act(async () => root!.render(<Harness start="thr_x" rows={[row('thr_a')]} ask={fakeAsk({ threadId: 'thr_x' })} />));
    await until(() => pile() !== null, 'the pile');
    expect(pile()!.getAttribute('data-rf-spot')).toBe('corner');
    expect({ right: pile()!.style.right, bottom: pile()!.style.bottom }).toEqual({ right: '16px', bottom: '16px' });
    // The thread's chat minimized, its circle drawn: the pile stays, lifted clear of the circle's 44 px box (as a draft's
    // window is), its right edge the circle's own (5 px in), so its middle is 8 px off the circle's (centred, it would
    // run past the window's edge); before, 16 px in, it sat 19 px off.
    const circle = fakeAsk({ threadId: 'thr_x', hasChat: true, minimized: true, circle: true });
    await act(async () => root!.render(<Harness start="thr_x" rows={[row('thr_a')]} ask={circle} />));
    await until(() => pile()?.style.bottom === '52px', 'the pile above the circle');
    expect(pile()!.style.right).toBe('5px');
    // The reply foot back on screen (the thread view): level with Send again, nothing lifted.
    foot.hidden = false;
    window.dispatchEvent(new Event('resize'));
    await until(() => pile()?.getAttribute('data-rf-spot') === 'foot', 'the pile at the foot');
    expect(pile()!.style.bottom).not.toBe('52px');
    expect(pile()!.style.right).not.toBe('5px');
  } finally {
    pane.remove();
  }
});

test('Discard while a file still uploads: the upload stops and no draft comes back', async () => {
  if (!hasDom) return;
  const RealXHR = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
  let finish: () => void = () => {};
  let aborted = 0;
  class FakeXHR {
    status = 0;
    responseText = '';
    upload: Record<string, unknown> = {};
    onload: (() => void) | null = null;
    onabort: (() => void) | null = null;
    onerror: (() => void) | null = null;
    open() {}
    setRequestHeader() {}
    send() {
      finish = () => {
        this.status = 200;
        this.responseText = JSON.stringify({ upload: { upload_id: 'up_1', name: 'notes.txt', size: 5, kind: 'file', sha256: 'x', created_at: T0 } });
        this.onload?.();
      };
    }
    abort() {
      aborted += 1;
      this.onabort?.();
    }
  }
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXHR;
  try {
    await openFloating('thr_b', 'Leave the ledger for next sprint');
    const input = document.querySelector<HTMLInputElement>('[data-rf-box="thr_b"] input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hello'], 'notes.txt', { type: 'text/plain' })], configurable: true });
    act(() => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await wait(100);
    act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_b"] [data-rf-discard]')!.click());
    await until(() => fake.posts.some((p) => p.path.endsWith('/threads/thr_b/draft/delete')), 'the discard');
    const deletedAt = fake.posts.findIndex((p) => p.path.endsWith('/threads/thr_b/draft/delete'));
    finish();
    await wait(500);
    // Nothing saved the thread's draft again after the bin (the real store would keep a file-only draft).
    expect(fake.posts.slice(deletedAt + 1).filter((p) => p.path.endsWith('/threads/thr_b/draft'))).toEqual([]);
    expect(aborted).toBe(1);
    expect(fake.drafts.has('thr_b')).toBe(false);
  } finally {
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = RealXHR;
  }
});

test('a floating reply ignores other threads and catches up on changes missed offline', async () => {
  if (!hasDom) return;
  await openFloating('thr_a', 'Before the trip');
  fake.drafts.set('thr_a', draft('thr_a', 'Changed on the phone', '2026-11-07T10:01:00.000Z'));
  await act(async () => mods.emitFloaterEvent('draft', 'thr_b'));
  expect(field('thr_a')!.value).toBe('Before the trip');
  act(() => mods.emitFloaterEvent('reconnect', null));
  await until(() => field('thr_a')?.value === 'Changed on the phone', 'the missing draft after reconnect');
});

test('emptying the words to rewrite them keeps the window open; Escape does not minimize it; minimized empty, it stops floating', async () => {
  if (!hasDom) return;
  await openFloating('thr_a', 'Key the retry on invoice_id alone');
  typeInto(field('thr_a')!, '');
  await until(() => !fake.drafts.has('thr_a'), 'the empty save to delete the draft');
  // What App does on the drafts event: tell the floaters, then read the drafts list again (it no longer has A).
  act(() => mods.emitFloaterEvent('draft', 'thr_a'));
  act(() => setRows([...fake.drafts.keys()].map((id) => row(id))));
  await wait(300);
  expect(box('thr_a')).not.toBeNull();
  expect(floating()).toEqual(['thr_a']);
  // Escape: Ask's window takes none, and neither does this one.
  act(() => {
    field('thr_a')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await wait(50);
  expect(box('thr_a')).not.toBeNull();
  // Rewritten: the draft is back, in the same window.
  typeInto(field('thr_a')!, 'Key it on the invoice and the attempt');
  await until(() => fake.drafts.get('thr_a')?.body === 'Key it on the invoice and the attempt', 'the new words saved');
  // Emptied again and minimized: nothing to float, so the float entry goes too.
  typeInto(field('thr_a')!, '');
  await until(() => !fake.drafts.has('thr_a'), 'the draft gone again');
  act(() => setRows([]));
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_a"] [aria-label="Minimize"]')!.click());
  await until(() => floating().length === 0, 'the float entry to go');
  expect(box('thr_a')).toBeNull();
});

/** A list row's menu (right-click), drawn beside the corner: its Mention in reply item, or null. */
function mentionMenu() {
  const menuHost = document.createElement('div');
  document.body.appendChild(menuHost);
  const menuRoot = createRoot(menuHost);
  const other = { thread_id: 'thr_other', thread_name: 'Rate limit for the public API', subject: null, resolved_at: null, project: PROJECT } as never;
  return {
    item: () => {
      act(() =>
        menuRoot.render(
          <mods.Menu.Root open>
            <mods.Menu.Portal>
              <mods.Menu.Positioner>
                <mods.Menu.Popup>
                  <mods.MentionMenuItem rows={[other]} phone={false} />
                </mods.Menu.Popup>
              </mods.Menu.Positioner>
            </mods.Menu.Portal>
          </mods.Menu.Root>,
        ),
      );
      return document.querySelector<HTMLElement>('[data-row-action="mention"]');
    },
    done: () => {
      act(() => menuRoot.unmount());
      menuHost.remove();
    },
  };
}

test("a draft's open window with words is the reply a row menu's Mention in reply goes to; emptied, sending or closed, no item", async () => {
  if (!hasDom) return;
  window.location.hash = '';
  await openFloating('thr_a', 'Key the retry on invoice_id alone');
  const menu = mentionMenu();
  mods.noteMentionRefs([{ id: 'thr_a', title: 'Subject thr_a', project: PROJECT.name }]);
  expect(menu.item()?.textContent).toBe('Mention in replySubject thr_a');
  // Emptied to rewrite: no words, no item; words again, it is back.
  typeInto(field('thr_a')!, ' ');
  expect(menu.item()?.textContent ?? null).toBeNull();
  typeInto(field('thr_a')!, 'Key it on the invoice and the attempt');
  expect(menu.item()?.textContent ?? null).not.toBeNull();
  // A Send on its way: the reply is sent, so no item.
  let release = () => {};
  fake.holdReply = new Promise<void>((done) => (release = done));
  await until(() => document.querySelector('[data-rf-box="thr_a"] [data-rf-peek]') !== null, 'the thread read');
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_a"] [data-rf-send]')!.click());
  await until(() => fake.posts.some((p) => p.path.endsWith('/reply')), 'the reply on its way');
  expect(menu.item()?.textContent ?? null).toBeNull();
  release();
  fake.holdReply = null;
  await until(() => box('thr_a') === null, 'the window to close once sent');
  expect(menu.item()?.textContent ?? null).toBeNull();
  menu.done();
});

test("a draft's window minimized: no item", async () => {
  if (!hasDom) return;
  window.location.hash = '';
  await openFloating('thr_a', 'Key the retry on invoice_id alone');
  const menu = mentionMenu();
  expect(menu.item()?.textContent ?? null).not.toBeNull();
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_a"] [aria-label="Minimize"]')!.click());
  await until(() => box('thr_a') === null, 'the window to close');
  expect(menu.item()?.textContent ?? null).toBeNull();
  menu.done();
});

test("the item pressed for a floating draft: its thread opens in the pane, the window closes, and the mention lands after the draft's words", async () => {
  if (!hasDom) return;
  window.location.hash = '';
  // An open thread (not archived), as the list's pane would show it.
  const open = thread('thr_a');
  fake.threads.set('thr_a', { ...open, thread_name: null, resolved_at: null, messages: open.messages.map((m) => ({ ...m, resolved_at: null, reply_to: null })) } as InboxThread);
  fake.drafts.set('thr_a', draft('thr_a', 'Key the retry on invoice_id alone'));
  mods.floatThread('thr_a', Date.now() - 10_000);
  let setPane: (id: string | null) => void = () => {};
  /** App's half: the thread the address names, open in the pane beside the corner. */
  function WithPane() {
    const [pane, setPaneState] = useState<string | null>(null);
    setPane = setPaneState;
    const open = pane ? fake.threads.get(pane) : undefined;
    return (
      <>
        <Harness start={null} rows={[row('thr_a')]} ask={fakeAsk()} />
        {open && <mods.ThreadPane thread={open} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />}
      </>
    );
  }
  await act(async () => root!.render(<WithPane />));
  await until(() => card('thr_a') !== null, 'the corner');
  act(() => card('thr_a')!.click());
  await until(() => field('thr_a')?.value === 'Key the retry on invoice_id alone', 'the words in the window');
  const menu = mentionMenu();
  const item = menu.item()!;
  await act(async () => {
    item.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  // The press went to the draft's thread (the address); App opens it in the pane.
  const to = mods.readRoute().thread;
  expect(to).toBe('thr_a');
  act(() => {
    setThreadId(to);
    setPane(to);
  });
  await until(() => box('thr_a') === null, 'the window to close (the thread has the draft now)');
  const paneField = () => document.querySelector<HTMLTextAreaElement>('.ib-rbox textarea');
  await until(() => paneField()?.value === 'Key the retry on invoice_id alone Rate limit for the public API ', "the mention after the draft's words");
  menu.done();
});

test('Undo after Discard brings back the words and the files; a refused Undo says so', async () => {
  if (!hasDom) return;
  const kept = { upload_id: 'up_9', name: 'trace.log', size: 12, kind: 'file', sha256: 'x', created_at: T0 } as unknown as NonNullable<InboxReplyDraft['files']>[number];
  await openFloating('thr_b', 'See the trace for the second charge', [kept]);
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_b"] [data-rf-discard]')!.click());
  await until(() => toasts.some((t) => t.lead === 'Reply discarded'), 'the discard toast');
  const undo = toasts.find((t) => t.lead === 'Reply discarded')!.onUndo!;
  const before = fake.posts.length;
  act(() => void undo());
  await until(() => fake.posts.slice(before).some((p) => p.path.endsWith('/threads/thr_b/draft')), 'the restore');
  const restore = fake.posts.slice(before).find((p) => p.path.endsWith('/threads/thr_b/draft'))!;
  expect(restore.body.body).toBe('See the trace for the second charge');
  expect(restore.body.files_add).toEqual([{ upload_id: 'up_9' }]);
  await until(() => floating().includes('thr_b'), 'it floats again');

  // Refused (another window wrote a draft meanwhile): a toast says it, nothing is thrown away quietly.
  fake.refuseSaves = true;
  act(() => void undo());
  await until(() => toasts.some((t) => t.icon === 'warn' && t.lead === 'The reply could not be restored.'), 'the refused toast');
});

/** A thread mention standing in a floating draft's words, as a typed `[[` pick leaves it. */
const RATE_ID = 'msg_01JD5RATE00000000000000000';
const RATE_TITLE = 'Rate limit for the public API';
function mentionIn(threadId: string, words: string) {
  act(() => mods.addReplyMentions(threadId, words, [mods.mentionAt({ id: RATE_ID, title: RATE_TITLE, project: null }, RATE_TITLE, words.indexOf(RATE_TITLE))]));
}

test("a floating draft's Send carries its thread mentions to the agent, as the thread's own Send does", async () => {
  if (!hasDom) return;
  const words = `Same limit as ${RATE_TITLE}`;
  await openFloating('thr_b', words);
  mentionIn('thr_b', words);
  await until(() => document.querySelector('[data-rf-box="thr_b"] [data-rf-peek]') !== null, 'the thread read');
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_b"] [data-rf-send]')!.click());
  await until(() => fake.posts.some((p) => p.path.endsWith('/reply')), 'the reply');
  const sent = String(fake.posts.find((p) => p.path.endsWith('/reply'))!.body.words);
  expect(sent).toContain(RATE_ID);
  expect(sent).not.toBe(words);
});

test("a retry after a lost answer keeps the reply's key when only a space before its words changed, mention and all", async () => {
  if (!hasDom) return;
  const words = `Same limit as ${RATE_TITLE}`;
  await openFloating('thr_b', words);
  mentionIn('thr_b', words);
  await until(() => document.querySelector('[data-rf-box="thr_b"] [data-rf-peek]') !== null, 'the thread read');
  // The first reply reaches the Inbox, but its answer is lost on the way back.
  const answered = globalThis.fetch;
  let lose = 1;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await answered(input, init);
    if (lose > 0 && new URL(String(input), 'http://inbox.test').pathname.endsWith('/reply')) {
      lose -= 1;
      throw new TypeError('Failed to fetch');
    }
    return response;
  }) as typeof fetch;
  const replies = () => fake.posts.filter((p) => p.path.endsWith('/reply'));
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_b"] [data-rf-send]')!.click());
  await until(() => document.querySelector('[data-rf-box="thr_b"] .ib-rf-err') !== null, 'the failed Send');
  // A space typed before the words: the mention moves with them, and the reply is the same one.
  typeInto(field('thr_b')!, ` ${words}`);
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_b"] [data-rf-send]')!.click());
  await until(() => replies().length === 2, 'the retry');
  const [first, retry] = replies();
  expect(String(retry!.body.words)).toContain(RATE_ID);
  expect(retry!.body.words).toBe(first!.body.words);
  expect(retry!.body.idempotency_key).toBe(first!.body.idempotency_key);
});

test('Undo after Discard brings the thread mentions back with the words', async () => {
  if (!hasDom) return;
  const words = `Same limit as ${RATE_TITLE}`;
  await openFloating('thr_b', words);
  mentionIn('thr_b', words);
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_b"] [data-rf-discard]')!.click());
  await until(() => toasts.some((t) => t.lead === 'Reply discarded'), 'the discard toast');
  const before = fake.posts.length;
  act(() => void toasts.find((t) => t.lead === 'Reply discarded')!.onUndo!());
  await until(() => fake.posts.slice(before).some((p) => p.path.endsWith('/threads/thr_b/draft')), 'the restore');
  const restore = fake.posts.slice(before).find((p) => p.path.endsWith('/threads/thr_b/draft'))!;
  expect(restore.body.body).toBe(words);
  expect((restore.body.mentions as { thread_id: string }[]).map((m) => m.thread_id)).toEqual([RATE_ID]);
});

test('the bin is off while a Send is on its way', async () => {
  if (!hasDom) return;
  let release: () => void = () => {};
  fake.holdReply = new Promise<void>((resolve) => (release = resolve));
  await openFloating('thr_a', 'Key the retry on invoice_id alone');
  await until(() => document.querySelector('[data-rf-box="thr_a"] [data-rf-peek]') !== null, 'the thread read');
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_a"] [data-rf-send]')!.click());
  await until(() => fake.posts.some((p) => p.path.endsWith('/reply')), 'the reply on its way');
  const bin = document.querySelector<HTMLButtonElement>('[data-rf-box="thr_a"] [data-rf-discard]')!;
  expect(bin.disabled).toBe(true);
  act(() => bin.click());
  await wait(50);
  expect(fake.posts.some((p) => p.path.endsWith('/draft/delete'))).toBe(false);
  release();
  await until(() => toasts.some((t) => t.lead === 'Sent to Claude Code'), 'the sent toast');
});

test('a floating Send that is refused, another window wrote meanwhile: both texts are kept, as a conflict', async () => {
  if (!hasDom) return;
  await openFloating('thr_a', 'Words of A');
  await until(() => document.querySelector('[data-rf-box="thr_a"] [data-rf-peek]') !== null, 'the thread read');
  let release!: () => void;
  fake.holdReply = new Promise((done) => (release = done));
  fake.refuseReply = true;
  act(() => document.querySelector<HTMLElement>('[data-rf-box="thr_a"] [data-rf-send]')!.click());
  await until(() => fake.posts.some((post) => post.path.endsWith('/reply')), 'the Send');
  fake.drafts.set('thr_a', draft('thr_a', 'Words of B, newer', new Date(Date.parse(T0) + ++stamp * 1000).toISOString()));
  act(() => mods.emitFloaterEvent('draft', 'thr_a'));
  await wait(100);
  release();
  const choice = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-rf-box="thr_a"] button')].find((b) => b.textContent === label);
  await until(() => choice('Keep mine') !== undefined, 'the conflict');
  await wait(700);
  expect([fake.drafts.get('thr_a')?.body, field('thr_a')?.value]).toEqual(['Words of B, newer', 'Words of A']);
  act(() => choice('Discard mine')!.click());
  await until(() => field('thr_a')?.value === 'Words of B, newer', "the other window's words");
});

test('"Float reply drafts" off (the default): typing and leaving floats nothing, a draft that floated stops, and Ask has no corner row', async () => {
  if (!hasDom) return;
  for (const id of ['thr_a', 'thr_b', 'thr_ask']) fake.threads.set(id, thread(id));
  fake.drafts.set('thr_a', draft('thr_a', 'Do the small fix first'));
  fake.drafts.set('thr_old', draft('thr_old', 'Floated under 0.28.54, before the setting'));
  // A draft floating from before the upgrade; the settings not read yet: it is kept, and nothing shows.
  mods.floatThread('thr_old', Date.now() - 10_000);
  const ask = fakeAsk({ threadId: 'thr_ask', hasChat: true, subject: 'Ledger schema review', minimized: true });
  ask.store.setMinimized(true);
  await act(async () => root!.render(<Harness start="thr_a" rows={[row('thr_a'), row('thr_old')]} ask={ask} floatDrafts={null} />));
  expect(card('thr_old')).toBeNull();
  expect(floating()).toEqual(['thr_old']);
  // Read as off: it stops floating, and stays a draft.
  act(() => setFloatDrafts(false));
  await until(() => floating().length === 0, 'the old float to stop');
  expect(fake.drafts.has('thr_old')).toBe(true);
  // Typed in A, then left; then T6's down arrow in B after typing: neither floats, no draft row, no draft window.
  fake.drafts.set('thr_a', draft('thr_a', 'Do the small fix first: key on invoice_id', '2026-11-07T10:01:00.000Z'));
  act(() => setThreadId('thr_b'));
  fake.drafts.set('thr_b', draft('thr_b', 'Write down the 23 reports', '2026-11-07T10:02:00.000Z'));
  act(() => setRows([row('thr_a'), row('thr_b'), row('thr_old')]));
  act(() => mods.replyBoxSetAside('thr_b'));
  act(() => setThreadId('thr_ask'));
  await wait(900);
  expect(floating()).toEqual([]);
  expect(document.querySelector('[data-rf-card][data-kind="draft"]')).toBeNull();
  expect(document.querySelector('[data-rf-box]')).toBeNull();
  // The drafts' corner has no Ask row: a minimized chat is the circle in the window's corner, which Ask draws itself
  // (ask/SideChatCorner.tsx, the owner's decision of 2026-11-20; proved in ask/sideCorner.test.tsx), never a row here.
  expect(document.querySelectorAll('[data-rf-card], [data-rf-corner]').length).toBe(0);
  // Turned on (0.28.54's behaviour): typing and leaving floats again.
  act(() => setFloatDrafts(true));
  act(() => setThreadId('thr_a'));
  await wait(50);
  fake.drafts.set('thr_a', draft('thr_a', 'Key the retry on invoice_id alone', '2026-11-07T10:03:00.000Z'));
  act(() => setThreadId('thr_ask'));
  await until(() => floating().includes('thr_a'), 'A to float with the setting on');
  act(() => setRows([row('thr_a'), row('thr_b'), row('thr_old')]));
  await until(() => card('thr_a') !== null, "A's row in the corner");
});
