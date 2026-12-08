/**
 * The `ui` usage facts on a real thread's foot and reply (usageMarks.ts), as ThreadPane draws them: the one-click
 * 👍 Looks good counts `ui.foot.looks_good` (it once counted only the 👍 inside the tray, so the button everyone uses
 * read as dead), a cell of the foot's tray counts `ui.foot.tray` (its hidden keyboard trigger was all it counted, so it
 * read 0), a cell of a message's tray counts `ui.msg.react`, and Reply, the open questions and the reply's Attach a
 * file each count their own.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. happy-dom has no `isTrusted`, so the
 * listener is given its own `trusted` (usageMarks.test.tsx checks the page's own).
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxListRow, InboxMessageWire, InboxProject, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { UsageWindowFact } from '@plannotator/core/usage-metrics';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { ReactionTray } = (hasDom ? await import('./components/ReactionTray') : {}) as typeof import('./components/ReactionTray');
const marks = (hasDom ? await import('./usageMarks') : {}) as typeof import('./usageMarks');
const { HOLD_MS } = await import('./holdPress');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-10-20T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const ROOT = 'msg_F1';
const QUESTION = ':::question\nUse the spring tide table?\n\n- [ ] Yes\n- [ ] No\n:::\n';

function message(id: string, minute: number, body = `Update ${minute}.`): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: id === ROOT ? null : ROOT,
    author: AGENT,
    subject: id === ROOT ? 'Tide tables for the pilot boats' : null,
    subject_question: null,
    body,
    created_at: `2026-10-20T18:${String(minute).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
  };
}

/** The questions the store reads out of a body (as a thread read carries them), each open. */
function questionsOf(messageId: string, body: string): InboxQuestion[] {
  return parseInboxQuestionBlocks(body).map((q) => ({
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
    asked_by_agent_id: 'ses_a',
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
  }));
}

function thread(last: string): InboxThread {
  const questions = questionsOf('msg_F2', last);
  return { thread_id: ROOT, project: PROJECT, subject: 'Tide tables for the pilot boats', thread_name: null, resolved_at: null, messages: [message(ROOT, 10), { ...message('msg_F2', 11, last), ...(questions.length > 0 ? { questions } : {}) }] };
}
const ROW = { section: 'quiet', unseen: 0, answered_not_sent: false, resolved_at: null, read_at: null, agent_after_archive: false, unread: false, sent: null, snoozed: null } as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
let stop: (() => void) | null = null;
let counted: UsageWindowFact[] = [];
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  marks.resetUsageMarksForTests();
  counted = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => (String(input).includes('/attachments') ? Response.json({ serverSession: 's', attachments: [], annotations: [] }) : Response.json({}))) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  stop?.();
  stop = null;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  document.body.innerHTML = '';
});

async function settle(ms = 0) {
  for (let i = 0; i < 3; i++) await act(async () => void (await new Promise((done) => setTimeout(done, ms))));
}

async function until(check: () => boolean, what: string) {
  const end = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => void (await new Promise((done) => setTimeout(done, 10))));
  }
}

async function press(el: Element) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    (el as HTMLElement).click();
  });
  await settle(20);
}

async function mount(node: React.ReactNode, ready: string) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  await settle();
  await until(() => !!document.querySelector(ready), ready);
  stop = marks.installUsageMarks(document, (f) => counted.push(f), { trusted: () => true });
  // Only the presses: the window's own facts are usageMarks.test.tsx's.
  counted = [];
}

const pane = (last: string) => (
  <ThreadPane thread={thread(last)} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} row={ROW} drawn="quiet" onAck={() => {}} onArtifacts={() => {}} />
);

/** The foot's tray, opened the keyboard's way ("More reactions" after the 👍, which counts nothing by itself). */
async function openFootTray() {
  const more = document.querySelector<HTMLElement>('[data-react-more]')!;
  await act(async () => {
    more.focus();
    more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle(20);
  if (!document.querySelector('[data-reaction-tray]')) await press(more);
  await until(() => !!document.querySelector('[data-reaction-tray]'), 'the tray');
}

test.skipIf(!hasDom)("the foot's 👍 Looks good button, its tray's cells and Reply: each counts its own fact", async () => {
  await mount(pane('Done: the tables are in.'), '.ib-pfoot [data-ack]');
  await openFootTray();
  expect(counted).toEqual([]);
  expect(document.querySelector('[data-reaction-tray]')!.getAttribute('data-tray-for')).toBe('foot');
  await press(document.querySelector('[data-reaction-tray] [data-reaction="any"]')!);
  expect(counted).toEqual(['ui.foot.tray']);
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle(20);
  await press(document.querySelector('.ib-pfoot [data-ack]')!);
  expect(counted).toEqual(['ui.foot.tray', 'ui.foot.looks_good']);
  await press(document.querySelector('.ib-pfoot [data-reply-button]')!);
  expect(counted).toEqual(['ui.foot.tray', 'ui.foot.looks_good', 'ui.foot.reply']);
});

test.skipIf(!hasDom)("the 👍 inside the foot's tray is Looks good, not the tray", async () => {
  await mount(pane('Done: the tables are in.'), '.ib-pfoot [data-ack]');
  await openFootTray();
  await press(document.querySelector('[data-reaction-tray] [data-reaction="looks-good"]')!);
  expect(counted).toEqual(['ui.foot.looks_good']);
});

test.skipIf(!hasDom)("a question waits: the open questions button counts, and the reply's Attach a file counts", async () => {
  await mount(pane(QUESTION), '[data-open-questions]');
  await press(document.querySelector('[data-open-questions]')!);
  expect(counted).toEqual(['ui.foot.open_questions']);
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle(20);
  await press(document.querySelector('[data-reply-button]')!);
  await until(() => !!document.querySelector('[data-reply-plus]'), 'the reply box');
  await press(document.querySelector('[data-reply-plus]')!);
  await until(() => !!document.querySelector('[data-reply-plus-item="attach"]'), 'the + menu');
  counted = [];
  await press(document.querySelector('[data-reply-plus-item="attach"]')!);
  expect(counted).toEqual(['ui.compose.attach']);
});

const touch = (type: string) => new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerType: 'touch', clientX: 20, clientY: 20 });

/** A finger on `selector` for `ms` (fake time), lifted where it went down: the browser's click follows. */
function finger(selector: string, ms: number) {
  const el = document.querySelector<HTMLElement>(selector)!;
  act(() => void el.dispatchEvent(touch('pointerdown')));
  act(() => void jest.advanceTimersByTime(ms));
  act(() => {
    el.dispatchEvent(touch('pointerup'));
    el.click();
  });
  act(() => void jest.advanceTimersByTime(60));
}

test.skipIf(!hasDom)("a phone: a hold on the 👍 or on Reply opens the tray and counts nothing; a tap on each counts", async () => {
  await mount(
    <ThreadPane thread={thread('Done: the tables are in.')} sent={null} phone onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} row={ROW} drawn="quiet" onAck={() => {}} onArtifacts={() => {}} />,
    '.ib-pfoot [data-reply-hold]',
  );
  jest.useFakeTimers();
  try {
    finger('.ib-pfoot [data-ack]', HOLD_MS + 50);
    expect(document.querySelector('[data-reaction-tray]')).not.toBeNull();
    finger('.ib-pfoot [data-reply-button]', HOLD_MS + 50);
    expect(document.querySelector('.ib-rbox')).toBeNull();
    expect(counted).toEqual([]);
    // Taps: each is its own fact.
    finger('.ib-pfoot [data-ack]', 30);
    expect(counted).toEqual(['ui.foot.looks_good']);
    finger('.ib-pfoot [data-reply-button]', 30);
    expect(counted).toEqual(['ui.foot.looks_good', 'ui.foot.reply']);
  } finally {
    jest.useRealTimers();
  }
});

function MessageTray() {
  const face = useRef<HTMLButtonElement>(null);
  return (
    <div className="ib-msg">
      <button type="button" ref={face}>face</button>
      <ReactionTray messageId="msg_F2" agent="Claude Code" on={false} current={null} phone={false} anchor={face} openRequest={1} onAck={() => {}} />
    </div>
  );
}

test.skipIf(!hasDom)("a message's tray (opened from its face): its cells count as a reaction on a message, never the foot's", async () => {
  await mount(<MessageTray />, '[data-reaction-tray]');
  expect(document.querySelector('[data-reaction-tray]')!.getAttribute('data-tray-for')).toBe('message');
  await press(document.querySelector('[data-reaction-tray] [data-reaction="looks-good"]')!);
  expect(counted).toEqual(['ui.msg.react']);
});
