/**
 * The person's answers to passed-up questions in a coordinator's chat, over a real store: a pick is saved as it is made
 * (a reload never loses it), its card's Send delivers it to the agent that asked and nothing else does, it counts as
 * open until then, and the count is right after a reload and after an answer given somewhere else.
 *
 * The bug this guards (the person, 2026-12-14: "My answers were lost"): nine picks lived only on their cards, the chat's
 * Send left them behind without a word, and the next reload wiped them. The chat's Send then took them along, so one
 * answer had two Sends, and words half written to the coordinator went out with it (2026-12-16).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxPermissionSession } from '@plannotator/core/inbox-permission';
import { InboxStore } from '../../shared/inbox/store';
import { createCoordinatorBrought } from '../../server/inbox-coordinator-brought';
import { coordinatorEvents } from './coordinatorEvents';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

const hasDom = typeof document !== 'undefined';
const LAPTOP = 'ibx_01KBZ0000000000000000000ZZ';
const ask = (prompt: string, ...labels: string[]) => [':::question', prompt, '', ...labels.map((l) => `- [ ] ${l}`), ':::'].join('\n');

let root: Root | null = null;
const dirs: string[] = [];
const stops: (() => void)[] = [];
const realFetch = globalThis.fetch;
afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  const { resetCoordinatorsForTest } = await import('./coordinatorStore');
  await act(async () => resetCoordinatorsForTest());
  for (const stop of stops.splice(0)) stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const settle = (ms = 10) => act(() => new Promise((r) => setTimeout(r, ms)));
const until = async (done: () => unknown, tries = 150) => {
  for (let i = 0; i < tries && !done(); i++) await settle();
};

/** A coordinator's chat that asks one question itself and passed up one question from each of `workers` threads. */
async function world(workers: number, options: { readMs?: (index: number) => number; chatAsks?: boolean; later?: number; picksMs?: (body: Record<string, unknown>) => number; /** Each worker asks two questions in its one message. */ two?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-passed-up-answers-'));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: 'ledger', root: '/work/ledger' });
  const agent = (session: string) => ({ kind: 'agent' as const, host: 'codex', session, name: null });
  const send = (session: string, subject: string, body: string) => store.sendMessage({ project_id: project.id, author: agent(session), subject, body }).message;
  const asked = Array.from({ length: workers }, (_, i) => send(`ses_w${i}`, `Job ${i}`, options.two ? `${ask(`Ship job ${i}?`, 'Yes', 'No')}\n\n${ask('Which colour?', 'Red', 'Blue')}` : ask(`Ship job ${i}?`, 'Yes', 'No')));
  const chat = send('ses_co', 'Release week', options.chatAsks === false ? 'Questions from the team.' : ask('Which width?', 'Narrow', 'Wide'));
  const say = (body: string) => store.sendMessage({ project_id: project.id, author: agent('ses_co'), body, reply_to: chat.id }).message;
  // A long chat: the messages after the one the cards hang under, which folds it and its cards away.
  const under = options.later ? say('Those are yours.') : chat;
  for (let i = 0; i < (options.later ?? 0); i++) say(`Update ${i}.`);
  if (options.later) store.sendReply(store.windowThread(chat.thread_id)!.messages.at(-1)!.id, { idempotency_key: 'seen', words: 'Thanks.', questions: [] });
  const idOf = (i: number, n = 0) => `${asked[i]!.id}/${store.questionsOf(asked[i]!.id)[n]!.key}`;
  const at = new Date().toISOString();
  const coordinator: InboxCoordinator = {
    id: 'coo_01KBZ0000000000000000000AB', thread_id: chat.thread_id, name: 'Release week', created_at: at,
    managed: asked.map((m, i) => ({
      thread_id: m.thread_id, how: 'started' as const, from_message_id: under.id, added_at: at,
      passed_up: (options.two ? [0, 1] : [0]).map((n) => ({ id: idOf(i, n), kind: 'question' as const, why: null, prompt: store.questionsOf(m.id)[n]!.prompt, from_message_id: under.id, at })),
    })),
  };
  // The Inbox's own state of each item, and the signal it sends the windows.
  const brought = createCoordinatorBrought({ on: () => true, store, settleMs: 1 });
  brought.subscribe(() => coordinatorEvents.emit());
  stops.push(() => brought.stop());
  let cursor = 1;
  const model = (threadId: string) => ({ serverSession: 's', cursor: ++cursor, thread: store.windowThread(threadId)! });
  const replies: { messageId: string; body: Record<string, unknown> }[] = [];
  const refuse = new Set<string>();
  /** Runs once, just before the next reply reaches the store. */
  const before: { reply: (() => unknown) | null } = { reply: null };
  const held = { on: false, bodies: [] as { kind: string; messageId: string; body: Record<string, unknown> }[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const write = /\/api\/inbox\/(?:m\/ibx_[0-9A-Z]+\/)?messages\/([^/]+)\/(reply|picks)/.exec(url);
    if (write && init?.method === 'POST') {
      const messageId = write[1]!;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      // A linked machine that is away: this Inbox holds the write in its outbox (202), and it applies there once back.
      if (held.on) {
        held.bodies.push({ kind: write[2]!, messageId, body });
        return Response.json({ outbox: { key: `ob_${held.bodies.length}`, machine: LAPTOP, route: `messages/${messageId}/${write[2]}`, state: 'queued', queued_at: new Date().toISOString(), settled_at: null, status: null, answer: null, notice: null, dismissed: false }, machine: { id: LAPTOP, name: 'Laptop', state: 'offline' } }, { status: 202 });
      }
      const wait = write[2] === 'picks' ? (options.picksMs?.(body) ?? 0) : 0;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      try {
        if (write[2] === 'picks') return Response.json({ questions: store.savePicks(messageId, body.questions as never, { unsentOnly: body.unsent_only === true, skipNow: body.skip_now === true }) });
        before.reply?.();
        before.reply = null;
        replies.push({ messageId, body });
        if (refuse.has(messageId)) return new Response('{}', { status: 502 });
        const result = store.sendReply(messageId, body as never);
        return Response.json({ reply: result.reply, questions: result.questions, replayed: result.replayed, thread_read: model(result.reply!.thread_id) });
      } catch (cause) {
        const error = cause as { code?: string; message: string };
        return Response.json({ code: error.code ?? 'error', error: error.message }, { status: 409 });
      }
    }
    const read = /\/api\/inbox\/(?:m\/ibx_[0-9A-Z]+\/)?threads\/([^/?]+)(?:\?|$)/.exec(url);
    if (read) {
      const index = asked.findIndex((m) => m.thread_id === read[1]);
      const wait = index >= 0 ? (options.readMs?.(index) ?? 0) : 0;
      if (wait) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, wait);
          init?.signal?.addEventListener('abort', () => (clearTimeout(timer), reject(new DOMException('aborted', 'AbortError'))));
        });
      }
      return Response.json(model(read[1]!));
    }
    if (url.includes('/api/inbox/coordinators')) return Response.json({ serverSession: 's', coordinators: [brought.withNow(coordinator)] });
    if (url.includes('/draft')) return Response.json({ draft: null });
    return Response.json({ files: [], questions: [], attachments: [], annotations: [], sessions: [] });
  }) as typeof fetch;

  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { withCoordinator } = await import('./CoordinatorScreen');
  const lazy = await import('./coordinatorLazy');
  await Promise.all([lazy.CoordinatorHeadPart.preload(), lazy.CoordinatorNoticePart.preload(), lazy.CoordinatorSidePart.preload(), lazy.CoordinatorPassedUpPart.preload()]);
  const { ThreadPane } = await import('../components/Thread');
  const { setCoordinatorsForTest } = await import('./coordinatorStore');
  let client = new QueryClient();
  let host: HTMLElement;
  function Chat() {
    const [thread, setThread] = useState(() => store.windowThread(chat.thread_id)!);
    const reread = async () => setThread(store.windowThread(chat.thread_id)!);
    return withCoordinator({ thread, phone: false, open: () => {} },
      <ThreadPane thread={thread} sent={null} phone={false} onQuestions={() => void reread()} onChanged={reread} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  }
  /** Opens the chat; again: a reload (nothing the window held is kept). */
  const open = async () => {
    if (root) act(() => root!.unmount());
    document.body.innerHTML = '';
    client = new QueryClient();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    setCoordinatorsForTest(true, [brought.withNow(coordinator)]);
    await act(async () => root!.render(<QueryClientProvider client={client}><div className="pn-inbox"><Chat /></div></QueryClientProvider>));
  };
  const card = (i: number, n = 0) => document.querySelector<HTMLElement>(`[data-co-passed-up-question="${idOf(i, n)}"]`);
  // One message's questions are one card, drawn whole as in its thread: a question is its fieldset there.
  const choice = (i: number, option: number, n = 0) => document.querySelector(`[data-co-passed-up-question^="${asked[i]!.id}/"] fieldset[data-question-key="${store.questionsOf(asked[i]!.id)[n]!.key}"]`)?.querySelectorAll<HTMLInputElement>('input[data-question-control]')[option] ?? null;
  /** The first worker's agent asks to run a command. */
  const prompt = () => store.sendMessage({ project_id: project.id, author: { ...agent(inboxPermissionSession('ses_w0')) }, body: '```\necho inside-the-script\ngit push origin main\n```\n\nPurpose: Publish the build\n\n:::question\nCodex wants to run a command\n\n- [ ] Allow once\n- [ ] Deny\n:::', reply_to: asked[0]!.id, permission: true }).message;
  return {
    store, asked, chat, coordinator, replies, refuse, held, before, open, card, choice, prompt,
    /** A question of the first worker's that the coordinator did not bring up. */
    unasked: () => store.sendMessage({ project_id: project.id, author: agent('ses_w0'), body: ask('Which colour?', 'Red', 'Blue'), reply_to: asked[0]!.id }).message,
    get client() { return client; },
    pick: async (i: number, option: number, n = 0) => {
      await until(() => choice(i, option, n));
      await act(async () => choice(i, option, n)!.click());
    },
    count: () => document.querySelector('[data-questions-only-switch]')?.getAttribute('aria-label') ?? null,
    /** The foot's Send, there only while something waits for it. */
    send: () => document.querySelector<HTMLButtonElement>('.ib-pfoot [data-chat-action="send"] [data-reply-send]')!,
    /** A passed-up card's own Send. */
    cardSend: (i: number, n = 0) => document.querySelector<HTMLButtonElement>(`[data-co-passed-up="${asked[i]!.id}/${store.questionsOf(asked[i]!.id)[n]!.key}"] [data-co-passed-up-send]`),
    press: async (i: number, n = 0) => {
      const button = () => document.querySelector<HTMLButtonElement>(`[data-co-passed-up="${asked[i]!.id}/${store.questionsOf(asked[i]!.id)[n]!.key}"] [data-co-passed-up-send]`);
      await until(() => button()?.disabled === false);
      await act(async () => button()!.click());
    },
    state: (i: number, n = 0) => store.questionsOf(asked[i]!.id)[n]!,
  };
}

// The person, 2026-12-16: "if I had answered some of the proxied questions down below, when I hit send, they get sent as well."
test.skipIf(!hasDom)("a card's Send takes its own answer alone; the chat's Send takes the chat's own and every card's pick, each once to its agent", async () => {
  const w = await world(3);
  await w.open();
  await w.pick(0, 0);
  await w.pick(1, 1);
  await until(() => w.state(0).state === 'picked' && w.state(1).state === 'picked');
  // Nothing of the chat's own is picked or written: its box has no Send yet.
  expect(w.send()).toBeNull();
  await w.press(0);
  await until(() => w.state(0).state === 'sent');
  await settle(60);
  expect(w.replies.map((r) => r.messageId)).toEqual([w.asked[0]!.id]);
  expect(w.state(1).state).toBe('picked');

  // The chat's own Send: its answer, and the pick still waiting on a card; the card nobody answered stays open.
  const own = document.querySelector<HTMLInputElement>(`article[data-message-article="${w.chat.id}"] fieldset input[data-question-control]`)!;
  await act(async () => own.click());
  await until(() => w.store.questionsOf(w.chat.id)[0]!.state === 'picked' && w.send()?.disabled === false);
  await act(async () => w.send().click());
  await until(() => w.store.questionsOf(w.chat.id)[0]!.state === 'sent' && w.state(1).state === 'sent');
  await settle(60);
  expect(w.state(1)).toMatchObject({ state: 'sent', answer: { selected: ['No'] } });
  expect(w.replies.map((r) => r.messageId).sort()).toEqual([w.asked[0]!.id, w.asked[1]!.id, w.chat.id].sort());
  expect(w.state(2).state).toBe('open');
  await until(() => w.count() === 'Only questions, 1 open');
  expect(w.count()).toBe('Only questions, 1 open');
});

test.skipIf(!hasDom)('a pick on a passed-up question outlives a reload, open until its Send delivers it once', async () => {
  const w = await world(1, { chatAsks: false });
  await w.open();
  await w.pick(0, 1);
  await until(() => w.state(0).state === 'picked');
  await settle(60);
  expect(w.count()).toBe('Only questions, 1 open');
  await w.open();
  await until(() => w.choice(0, 1) && w.count());
  expect(w.count()).toBe('Only questions, 1 open');
  expect(w.choice(0, 1)!.checked).toBe(true);
  expect(w.replies).toEqual([]);
  await w.press(0);
  await until(() => w.state(0).state === 'sent');
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['No'] } });
  expect(w.replies).toHaveLength(1);
});

test.skipIf(!hasDom)('an answer that did not go is said on its card, stays picked, and goes on the next Send', async () => {
  const w = await world(1, { chatAsks: false });
  await w.open();
  await w.pick(0, 0);
  await until(() => w.state(0).state === 'picked');
  w.refuse.add(w.asked[0]!.id);
  await w.press(0);
  await until(() => w.card(0)?.querySelector('.ib-co-pu-to')?.textContent?.includes('Couldn’t send'));
  expect(w.card(0)!.querySelector('.ib-co-pu-to')!.textContent).toBe('Couldn’t send. Try again.');
  expect(w.state(0).state).toBe('picked');
  w.refuse.clear();
  await w.press(0);
  await until(() => w.state(0).state === 'sent');
  expect(w.state(0).state).toBe('sent');
  // Pressed twice, one answer: both presses carry the same key, so it lands once.
  expect(w.replies).toHaveLength(2);
  expect(w.replies[1]!.body.idempotency_key).toBe(w.replies[0]!.body.idempotency_key);
});

test.skipIf(!hasDom)('the count is right after a reload when the worker threads load one after another, their cards folded away in a long chat', async () => {
  const w = await world(5, { chatAsks: false, readMs: (i) => 20 + i * 30, later: 60 });
  await w.open();
  expect(w.card(0)).toBeNull();
  await until(() => w.count() === 'Only questions, 5 open', 60);
  expect(w.count()).toBe('Only questions, 5 open');
});

test.skipIf(!hasDom)("a question answered somewhere else leaves the count, also when this window's copy of its thread went stale", async () => {
  const w = await world(2, { chatAsks: false });
  await w.open();
  await until(() => w.count() === 'Only questions, 2 open');
  // A gap in the stream (the laptop slept): every copy here is stale, and records no longer reach them.
  const { staleThreads } = await import('../data/queries/thread');
  const q = w.state(0);
  w.store.sendReply(w.asked[0]!.id, { idempotency_key: 'elsewhere', words: '', questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['Yes'] } }] });
  await act(async () => staleThreads(w.client));
  await until(() => w.count() === 'Only questions, 1 open');
  expect(w.count()).toBe('Only questions, 1 open');
});

test.skipIf(!hasDom)('a question the coordinator did not bring up is not counted; a permission prompt is, with its card in the chat, answered there', async () => {
  const w = await world(1, { chatAsks: false });
  await w.open();
  await until(() => w.count() === 'Only questions, 1 open');
  await act(async () => void w.unasked());
  await settle(30);
  expect(w.count()).toBe('Only questions, 1 open');

  const prompt = w.prompt();
  const card = () => document.querySelector<HTMLElement>(`[data-co-passed-up^="${prompt.id}/"]`);
  await until(() => w.count() === 'Only questions, 2 open' && card()?.querySelector('[data-perm="once"]'));
  expect(w.count()).toBe('Only questions, 2 open');
  expect(card()!.textContent).toContain('Publish the build');
  expect(card()!.textContent).toMatch(/push/i);
  expect(card()!.textContent).not.toContain('git push origin main');
  expect(card()!.textContent).toContain('inside-the-script');
  // Its answers arm a moment after it appears (PermissionCard).
  await until(() => card()!.querySelector('[data-perm-armed]'));
  await act(async () => card()!.querySelector<HTMLButtonElement>('[data-perm="once"]')!.click());
  await until(() => w.store.questionsOf(prompt.id)[0]!.state === 'sent' && w.count() === 'Only questions, 1 open' && card()?.dataset.coPassedUpState === 'folded');
  expect(w.store.questionsOf(prompt.id)[0]).toMatchObject({ state: 'sent', answer: { selected: ['Allow once'] } });
  expect(w.count()).toBe('Only questions, 1 open');
  expect(card()!.textContent).toMatch(/you approved/i);
  expect(card()!.textContent).toContain('inside-the-script');
  await act(async () => card()!.querySelector<HTMLButtonElement>('[data-perm-record] button')!.click());
  expect(card()!.textContent).toContain('git push origin main');
});

test.skipIf(!hasDom)('a confirmed answer removes the card Send even while the worker thread is still loading', async () => {
  let slow = false;
  const w = await world(1, { chatAsks: false, readMs: () => slow ? 5000 : 0 });
  await w.open();
  await w.pick(0, 0);
  await until(() => w.state(0).state === 'picked');
  await settle(60);
  slow = true;
  const { key, revision } = w.state(0);
  w.store.sendReply(w.asked[0]!.id, { idempotency_key: 'elsewhere', words: '', questions: [{ key, revision }] });
  await until(() => !w.card(0));
  expect(w.card(0)).toBeNull();
  expect(document.querySelector('[data-co-passed-up-fold] b')?.textContent).toBe('Yes');
});

test.skipIf(!hasDom)("a pick sent from another device folds the card here, though this window's copy went stale and the Send left the revision as it was", async () => {
  const w = await world(1, { chatAsks: false });
  await w.open();
  await w.pick(0, 0);
  await until(() => w.state(0).state === 'picked');
  await settle(60);
  const { staleThreads } = await import('../data/queries/thread');
  const q = w.state(0);
  w.store.sendReply(w.asked[0]!.id, { idempotency_key: 'elsewhere', words: '', questions: [{ key: q.key, revision: q.revision }] });
  expect(w.state(0)).toMatchObject({ state: 'sent', revision: q.revision });
  await act(async () => staleThreads(w.client));
  await until(() => w.count() === null && !w.card(0));
  expect(w.count()).toBeNull();
  expect(w.card(0)).toBeNull();
  expect(document.querySelector('[data-co-passed-up-fold] b')?.textContent).toBe('Yes');
});

const cardButton = (card: HTMLElement | null, words: string) => [...(card?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === words);
const typeNote = async (card: HTMLElement, words: string) => {
  await act(async () => cardButton(card, 'Add note')!.click());
  const field = card.querySelector<HTMLTextAreaElement>('textarea:not([data-question-other])')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

test.skipIf(!hasDom)('Skip takes a passed-up question out of the count and wakes no one; its card stays, and a note and its Send go to the agent', async () => {
  const w = await world(2, { chatAsks: false });
  await w.open();
  await until(() => w.card(0) && w.count() === 'Only questions, 2 open');
  const skip = cardButton(w.card(0), 'Skip')!;
  await act(async () => (skip.focus(), skip.click()));
  await until(() => w.state(0).state === 'sent' && w.count() === 'Only questions, 1 open');
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { skipped: true }, sent_reply_id: null });
  expect(w.count()).toBe('Only questions, 1 open');
  expect(w.send()).toBeNull();
  expect(w.replies).toEqual([]);
  expect(w.card(0)!.contains(document.activeElement)).toBe(true);

  await typeNote(w.card(0)!, 'Not before the release');
  await until(() => w.state(0).answer?.note === 'Not before the release');
  expect(w.state(0)).toMatchObject({ state: 'picked', answer: { skipped: true } });
  expect(w.replies).toEqual([]);
  await until(() => w.card(0)!.querySelector<HTMLButtonElement>('[data-co-passed-up-send]')!.disabled === false);
  await act(async () => w.card(0)!.querySelector<HTMLButtonElement>('[data-co-passed-up-send]')!.click());
  await until(() => w.state(0).state === 'sent' && !w.card(0));
  expect(w.replies).toHaveLength(1);
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { skipped: true, note: 'Not before the release' } });
  expect(w.state(0).sent_reply_id).toBeTruthy();
  expect(w.card(0)).toBeNull();
});

test.skipIf(!hasDom)("Send on a card just skipped tells its agent", async () => {
  const w = await world(1, { chatAsks: false });
  await w.open();
  await until(() => w.card(0));
  await act(async () => cardButton(w.card(0), 'Skip')!.click());
  await until(() => w.state(0).state === 'sent');
  expect(w.send()).toBeNull();
  await act(async () => w.card(0)!.querySelector<HTMLButtonElement>('[data-co-passed-up-send]')!.click());
  await until(() => w.state(0).sent_reply_id && !w.card(0));
  expect(w.replies).toHaveLength(1);
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { skipped: true } });
});

// The card stays at the press, so Unskip can come before the Skip's own save answered (a linked machine's round trip).
test.skipIf(!hasDom)('Unskip opens the question again, pressed after the Skip saved or while it is still saving', async () => {
  const w = await world(1, { chatAsks: false, picksMs: (body) => (body.skip_now === true ? 150 : 0) });
  await w.open();
  await until(() => w.card(0) && w.count() === 'Only questions, 1 open');
  await act(async () => cardButton(w.card(0), 'Skip')!.click());
  expect(w.state(0).state).toBe('open');
  await act(async () => cardButton(w.card(0), 'Unskip')!.click());
  await settle(400);
  expect(w.state(0)).toMatchObject({ state: 'open', answer: null });

  await act(async () => cardButton(w.card(0), 'Skip')!.click());
  await until(() => w.state(0).state === 'sent');
  await act(async () => cardButton(w.card(0), 'Unskip')!.click());
  await until(() => w.state(0).state === 'open' && w.count() === 'Only questions, 1 open');
  expect(w.state(0)).toMatchObject({ state: 'open', answer: null });
  await w.pick(0, 1);
  await until(() => w.state(0).state === 'picked');
  await w.press(0);
  await until(() => w.state(0).state === 'sent');
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['No'] } });
});

test.skipIf(!hasDom)('a question skipped before this window opened is still its card, as in its thread, whose Unskip opens it again', async () => {
  const w = await world(1, { chatAsks: false });
  const q = w.state(0);
  w.store.savePicks(w.asked[0]!.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: [], skipped: true } }], { skipNow: true });
  await w.open();
  await until(() => cardButton(w.card(0), 'Unskip'));
  expect(document.querySelector('[data-co-passed-up-fold]')).toBeNull();
  const undo = cardButton(w.card(0), 'Unskip')!;
  await act(async () => (undo.focus(), undo.click()));
  await until(() => w.state(0).state === 'open' && w.card(0));
  expect(w.state(0)).toMatchObject({ state: 'open', answer: null });
  expect(cardButton(w.card(0), 'Skip')).toBeTruthy();
});

const heldEntry = (key: string, route: string, state: string, more: Record<string, unknown> = {}) =>
  ({ key, machine: LAPTOP, route, state, queued_at: new Date().toISOString(), settled_at: null, status: null, answer: null, notice: null, dismissed: false, ...more }) as never;

/** One question on a linked machine that is away: picked here, its save held in the outbox. */
async function away() {
  const { rememberMachine, resetMachineRoutes } = await import('../inboxUrl');
  const { publishWindowOutbox } = await import('../windowOutbox');
  const w = await world(1, { chatAsks: false });
  stops.push(() => resetMachineRoutes(), () => act(() => publishWindowOutbox(undefined)));
  rememberMachine([w.asked[0]!.id, w.asked[0]!.thread_id], LAPTOP);
  await w.open();
  w.held.on = true;
  await w.pick(0, 0);
  await until(() => w.held.bodies.length === 1);
  const outbox = new Map<string, never>();
  return {
    w,
    foot: () => w.card(0)?.querySelector('.ib-co-pu-to')?.textContent ?? '',
    frame: (key: string, route: string, state: string, more?: Record<string, unknown>) => act(async () => publishWindowOutbox(new Map(outbox.set(key, heldEntry(key, route, state, more))))),
    /** What the laptop does with a held write once it is back. */
    apply: (i: number) => {
      const { kind, messageId, body } = w.held.bodies[i]!;
      if (kind === 'reply') w.store.sendReply(messageId, body as never);
      else w.store.savePicks(messageId, body.questions as never, { unsentOnly: true });
    },
    press: async () => {
      await w.press(0);
      await settle(60);
    },
  };
}

test.skipIf(!hasDom)('a pick held for a linked machine that was away goes with the Send once that machine applied it', async () => {
  const { w, frame, apply, press } = await away();
  w.held.on = false;
  apply(0);
  await frame('ob_1', `messages/${w.asked[0]!.id}/picks`, 'delivered');
  await until(() => w.state(0).state === 'picked');
  await press();
  expect(w.replies).toHaveLength(1);
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['Yes'] } });
});

test.skipIf(!hasDom)('a Send while the linked machine is away waits behind the pick, once, and both land when it is back', async () => {
  const { w, foot, frame, apply, press } = await away();
  await press();
  expect(w.held.bodies).toHaveLength(2);
  // Sent, waiting for that machine: nothing left for the Send, and the card says so.
  await frame('ob_2', `messages/${w.asked[0]!.id}/reply`, 'queued');
  expect(w.cardSend(0)?.disabled ?? true).toBe(true);
  expect(foot()).toContain('Sending to');
  w.held.on = false;
  apply(0);
  apply(1);
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['Yes'] } });
});

test.skipIf(!hasDom)('a held Send the linked machine refused comes back as a pick, says so, and goes on the next Send', async () => {
  const { w, foot, frame, apply, press } = await away();
  await press();
  w.held.on = false;
  apply(0);
  await frame('ob_1', `messages/${w.asked[0]!.id}/picks`, 'delivered');
  await frame('ob_2', `messages/${w.asked[0]!.id}/reply`, 'refused', { notice: { kind: 'refused' }, answer: { error: 'No room left' } });
  await until(() => w.cardSend(0)?.disabled === false);
  expect(foot()).toContain('Not delivered: No room left');
  await press();
  // A new key: the outbox answers the refused one again for the old one.
  expect(w.replies).toHaveLength(1);
  expect(w.replies[0]!.body.idempotency_key).not.toBe(w.held.bodies[1]!.body.idempotency_key);
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['Yes'] } });
});

test.skipIf(!hasDom)('two answers to one message, one of them sent elsewhere meanwhile: the other still goes, the first stays as it was sent', async () => {
  const w = await world(1, { chatAsks: false, two: true });
  await w.open();
  await w.pick(0, 0);
  await w.pick(0, 0, 1);
  await until(() => w.state(0, 1).state === 'picked');
  await settle(60);
  const first = w.state(0);
  // Sent from another device a moment before this Send: this window has not heard.
  w.before.reply = () => w.store.sendReply(w.asked[0]!.id, { idempotency_key: 'elsewhere', words: '', questions: [{ key: first.key, revision: first.revision }] });
  // One Send under their message sends both.
  await w.press(0);
  await until(() => w.state(0, 1).state === 'sent');
  expect(w.state(0, 1)).toMatchObject({ state: 'sent', answer: { selected: ['Red'] } });
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['Yes'] } });
});

test.skipIf(!hasDom)('one of two questions answered on another device: the card still drawn for the other shows that answer, its own words and note, also after a reload; nothing goes again, and a new version starts clean', async () => {
  const w = await world(1, { chatAsks: false, two: true });
  await w.open();
  await until(() => w.choice(0, 0));
  const [first, second] = [w.state(0), w.state(0, 1)];
  const answer = { v: 1 as const, key: first.key, kind: 'single' as const, prompt: first.prompt, selected: [], other: 'Only to the beta group', note: 'Tell support first' };
  w.store.sendReply(w.asked[0]!.id, { idempotency_key: 'elsewhere', words: '', questions: [{ key: first.key, revision: first.revision, answer }] });
  await act(async () => coordinatorEvents.emit());
  const fieldset = () => w.card(0, 1)?.querySelector<HTMLElement>(`fieldset[data-question-key="${first.key}"]`) ?? null;
  const reads = (el: HTMLElement | null) => (el ? [el.textContent, ...[...el.querySelectorAll('textarea')].map((field) => field.value)].join(' ') : '');
  const shown = async () => {
    await until(() => reads(fieldset()).includes('Sent'));
    await settle(60);
    expect(reads(fieldset())).toContain('Only to the beta group');
    expect(reads(fieldset())).toContain('Tell support first');
    expect([...fieldset()!.querySelectorAll<HTMLInputElement>('input[data-question-control]')].every((input) => input.disabled)).toBe(true);
  };
  await shown();
  await w.open();
  await shown();
  expect(w.cardSend(0, 1)).toBeNull();

  await w.pick(0, 1, 1);
  await until(() => w.state(0, 1).state === 'picked');
  await w.press(0, 1);
  await until(() => w.state(0, 1).state === 'sent');
  expect(w.replies.map((r) => (r.body.questions as { key: string }[]).map((q) => q.key))).toEqual([[second.key]]);
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { other: 'Only to the beta group' } });

  const again = w.store.sendMessage({ project_id: w.asked[0]!.project_id, author: w.asked[0]!.author as never, body: ask('Ship job 0?', 'Yes', 'No').replace('\n\n', `\n\nReplaces: ${w.asked[0]!.id}/${first.key}\n\n`), reply_to: w.asked[0]!.id }).message;
  const key = w.store.questionsOf(again.id)[0]!.key;
  w.coordinator.managed[0]!.passed_up!.push({ id: `${again.id}/${key}`, kind: 'question', why: null, prompt: 'Ship job 0?', from_message_id: w.chat.id, at: new Date().toISOString() });
  await w.open();
  const next = () => document.querySelector<HTMLElement>(`[data-co-passed-up-question="${again.id}/${key}"]`);
  await until(next);
  await settle(60);
  expect(next()!.querySelectorAll('input[data-question-control]:checked')).toHaveLength(0);
  expect(reads(next())).not.toContain('Only to the beta group');
  expect(reads(next())).not.toContain('Tell support first');
  expect(w.replies).toHaveLength(1);
});

test.skipIf(!hasDom)('on a linked machine that is away a pick stays in the count and its Send takes it out at the press', async () => {
  const { w, press } = await away();
  await settle(30);
  expect(w.count()).toBe('Only questions, 1 open');
  await press();
  await until(() => w.held.bodies.some((b) => b.kind === 'reply'));
  await settle(30);
  expect(w.count()).toBeNull();
});

test.skipIf(!hasDom)('"Only questions" stays while its last passed-up question is picked and not sent', async () => {
  const w = await world(1, { chatAsks: false });
  await w.open();
  await until(() => w.count()?.includes('1 open'));
  await act(async () => document.querySelector<HTMLButtonElement>('[data-questions-only-switch]')!.click());
  const card = () => document.querySelector<HTMLElement>('[data-questions-only] [data-co-passed-up-question]');
  await until(card);
  await act(async () => card()!.querySelectorAll<HTMLInputElement>('input[data-question-control]')[0]!.click());
  await until(() => w.state(0).state === 'picked');
  await settle(60);
  expect(card()).not.toBeNull();
  expect(document.querySelector('[data-qo-empty]')).toBeNull();
  await act(async () => card()!.querySelector<HTMLButtonElement>('[data-co-passed-up-send]')!.click());
  await until(() => w.state(0).state === 'sent');
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['Yes'] } });
});

test.skipIf(!hasDom)("a comment that cannot be saved stops only the card it belongs to, which says so until it is removed", async () => {
  const { clearHeldComments } = await import('../heldComments');
  const { keepNotSaved, removeUnsaved } = await import('../unsavedComments');
  clearHeldComments();
  stops.push(clearHeldComments);
  const w = await world(2, { chatAsks: false });
  const inner = globalThis.fetch;
  const picture = { id: 'att_01KBZ0000000000000000000PC', name: 'new.png', kind: 'image' };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST' && String(input).endsWith('/annotations')) return new Response('{}', { status: 500 });
    const answer = await inner(input, init);
    if (!/threads\/[^/?]+(\?|$)/.test(String(input))) return answer;
    // Each worker's thread showed a picture in a message before the question.
    const model = await answer.json();
    const first = model.thread.messages[0];
    model.thread.messages.unshift({ ...first, id: 'msg_01KBZ0000000000000000000PC', body: 'A picture.', questions: [], inline_images: [picture] });
    return Response.json(model);
  }) as typeof fetch;
  const note = (i: number, id: string, message: string) =>
    keepNotSaved({ thread: w.asked[i]!.thread_id, attachment: picture.id, version: 'current', path: '/work/ledger/new.png', message }, { id, type: 'COMMENT', text: 'Too dark.', originalText: '', blockId: 'image', startOffset: 0, endOffset: 0, createdA: 1 } as never, null);
  await act(async () => (note(0, 'elsewhere', 'msg_01KBZ0000000000000000000PC'), note(1, 'here', w.asked[1]!.id)));
  await w.open();
  await w.pick(0, 0);
  await w.pick(1, 0);
  await until(() => w.state(0).state === 'picked' && w.state(1).state === 'picked');
  await w.press(0);
  await until(() => w.state(0).state === 'sent');
  expect(w.state(0).state).toBe('sent');

  await w.press(1);
  await settle(80);
  expect(w.state(1).state).toBe('picked');
  const line = () => w.card(1)?.querySelector('.ib-co-pu-to')?.textContent ?? '';
  expect(line()).toBe('The comment was not saved.');
  await act(async () => void (await removeUnsaved('here')));
  await w.press(1);
  await until(() => w.state(1).state === 'sent');
  expect(w.state(1).state).toBe('sent');
});
