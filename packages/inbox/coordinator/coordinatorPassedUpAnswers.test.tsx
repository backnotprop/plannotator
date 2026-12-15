/**
 * The person's answers to passed-up questions in a coordinator's chat, over a real store: a pick is saved as it is made
 * (a reload never loses it), the chat's own Send delivers every one to the agent that asked, and the count of what
 * waits is right after a reload and after an answer given somewhere else.
 *
 * The bug this guards (the person, 2026-12-14: "My answers were lost"): nine picks lived only on their cards, the chat's
 * Send left them behind without a word, and the next reload wiped them.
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
async function world(workers: number, options: { readMs?: (index: number) => number; chatAsks?: boolean; later?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-passed-up-answers-'));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: 'ledger', root: '/work/ledger' });
  const agent = (session: string) => ({ kind: 'agent' as const, host: 'codex', session, name: null });
  const send = (session: string, subject: string, body: string) => store.sendMessage({ project_id: project.id, author: agent(session), subject, body }).message;
  const asked = Array.from({ length: workers }, (_, i) => send(`ses_w${i}`, `Job ${i}`, ask(`Ship job ${i}?`, 'Yes', 'No')));
  const chat = send('ses_co', 'Release week', options.chatAsks === false ? 'Questions from the team.' : ask('Which width?', 'Narrow', 'Wide'));
  const say = (body: string) => store.sendMessage({ project_id: project.id, author: agent('ses_co'), body, reply_to: chat.id }).message;
  // A long chat: the messages after the one the cards hang under, which folds it and its cards away.
  const under = options.later ? say('Those are yours.') : chat;
  for (let i = 0; i < (options.later ?? 0); i++) say(`Update ${i}.`);
  if (options.later) store.sendReply(store.windowThread(chat.thread_id)!.messages.at(-1)!.id, { idempotency_key: 'seen', words: 'Thanks.', questions: [] });
  const idOf = (i: number) => `${asked[i]!.id}/${store.questionsOf(asked[i]!.id)[0]!.key}`;
  const at = new Date().toISOString();
  const coordinator: InboxCoordinator = {
    id: 'coo_01KBZ0000000000000000000AB', thread_id: chat.thread_id, name: 'Release week', created_at: at,
    managed: asked.map((m, i) => ({
      thread_id: m.thread_id, how: 'started' as const, from_message_id: under.id, added_at: at,
      passed_up: [{ id: idOf(i), kind: 'question' as const, why: null, prompt: `Ship job ${i}?`, from_message_id: under.id, at }],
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
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const write = /\/api\/inbox\/messages\/([^/]+)\/(reply|picks)/.exec(url);
    if (write && init?.method === 'POST') {
      const messageId = write[1]!;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      try {
        if (write[2] === 'picks') return Response.json({ questions: store.savePicks(messageId, body.questions as never, { unsentOnly: body.unsent_only === true, skipNow: body.skip_now === true }) });
        replies.push({ messageId, body });
        if (refuse.has(messageId)) return new Response('{}', { status: 502 });
        const result = store.sendReply(messageId, body as never);
        return Response.json({ reply: result.reply, questions: result.questions, replayed: result.replayed, thread_read: model(result.reply!.thread_id) });
      } catch (cause) {
        const error = cause as { code?: string; message: string };
        return Response.json({ error: error.code ?? 'error', message: error.message }, { status: 409 });
      }
    }
    const read = /\/api\/inbox\/threads\/([^/?]+)(?:\?|$)/.exec(url);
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
  const card = (i: number) => document.querySelector<HTMLElement>(`[data-co-passed-up-question="${idOf(i)}"]`);
  const choice = (i: number, option: number) => card(i)?.querySelectorAll<HTMLInputElement>('input[data-question-control]')[option] ?? null;
  /** The first worker's agent asks to run a command. */
  const prompt = () => store.sendMessage({ project_id: project.id, author: { ...agent(inboxPermissionSession('ses_w0')) }, body: ':::question\nCodex wants to run a command\n\n- [ ] Allow once\n- [ ] Deny\n:::', reply_to: asked[0]!.id, permission: true }).message;
  return {
    store, asked, chat, replies, refuse, open, card, choice, prompt,
    /** A question of the first worker's that the coordinator did not bring up. */
    unasked: () => store.sendMessage({ project_id: project.id, author: agent('ses_w0'), body: ask('Which colour?', 'Red', 'Blue'), reply_to: asked[0]!.id }).message,
    get client() { return client; },
    pick: async (i: number, option: number) => {
      await until(() => choice(i, option));
      await act(async () => choice(i, option)!.click());
    },
    count: () => document.querySelector('[data-questions-only-switch]')?.getAttribute('aria-label') ?? null,
    /** The foot's Send, there only while something waits for it. */
    send: () => [...document.querySelectorAll<HTMLButtonElement>('.ib-pfoot [data-foot-buttons] button')].find((b) => b.textContent?.trim() === 'Send')!,
    state: (i: number) => store.questionsOf(asked[i]!.id)[0]!,
  };
}

test.skipIf(!hasDom)("the chat's Send delivers the picks on passed-up questions, each to the agent that asked, with the chat's own answer", async () => {
  const w = await world(2);
  await w.open();
  await w.pick(0, 0);
  await w.pick(1, 1);
  const own = document.querySelector<HTMLInputElement>(`article[data-message-article="${w.chat.id}"] fieldset input[data-question-control]`)!;
  await act(async () => own.click());
  await until(() => w.store.questionsOf(w.chat.id)[0]!.state === 'picked' && w.state(0).state === 'picked' && w.state(1).state === 'picked');
  expect(w.send()?.disabled).toBe(false);
  await act(async () => w.send().click());
  await until(() => w.store.questionsOf(w.chat.id)[0]!.state === 'sent' && w.state(0).state === 'sent' && w.state(1).state === 'sent');

  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['Yes'] } });
  expect(w.state(1)).toMatchObject({ state: 'sent', answer: { selected: ['No'] } });
  expect(w.store.questionsOf(w.chat.id)[0]).toMatchObject({ state: 'sent' });
  expect(w.replies.map((r) => r.messageId).sort()).toEqual([w.asked[0]!.id, w.asked[1]!.id, w.chat.id].sort());
  await until(() => w.count() === null);
  expect(w.count()).toBeNull();
});

test.skipIf(!hasDom)('a pick on a passed-up question outlives a reload, and the Send then delivers it once', async () => {
  const w = await world(1, { chatAsks: false });
  await w.open();
  await w.pick(0, 1);
  await until(() => w.state(0).state === 'picked');
  // Picked, as the chat's own question: out of the count, beside the Send until it goes.
  await until(() => w.count() === null);
  expect(w.count()).toBeNull();
  await w.open();
  await until(() => w.choice(0, 1));
  expect(w.count()).toBeNull();
  expect(w.choice(0, 1)!.checked).toBe(true);
  expect(w.replies).toEqual([]);
  await until(() => w.send()?.disabled === false);
  await act(async () => w.send().click());
  await until(() => w.state(0).state === 'sent');
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['No'] } });
  expect(w.replies).toHaveLength(1);
});

test.skipIf(!hasDom)('an answer that did not go is said at the Send, stays picked, and goes on the next Send; the others went', async () => {
  const w = await world(2, { chatAsks: false });
  await w.open();
  await w.pick(0, 0);
  await w.pick(1, 0);
  await until(() => w.state(0).state === 'picked' && w.state(1).state === 'picked');
  w.refuse.add(w.asked[1]!.id);
  await until(() => w.send()?.disabled === false);
  await act(async () => w.send().click());
  await until(() => document.querySelector('[role="alert"]') && w.state(0).state === 'sent');
  expect(w.state(0).state).toBe('sent');
  expect(w.state(1).state).toBe('picked');
  expect(document.querySelector('.ib-pfoot [role="alert"], .ib-error')?.textContent).toContain('1 answer wasn’t sent');
  w.refuse.clear();
  await until(() => w.send()?.disabled === false);
  await act(async () => w.send().click());
  await until(() => w.state(1).state === 'sent');
  expect(w.state(1).state).toBe('sent');
  expect(w.replies.filter((r) => r.messageId === w.asked[0]!.id)).toHaveLength(1);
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
  // Its answers arm a moment after it appears (PermissionCard).
  await until(() => card()!.querySelector('[data-perm-armed]'));
  await act(async () => card()!.querySelector<HTMLButtonElement>('[data-perm="once"]')!.click());
  await until(() => w.store.questionsOf(prompt.id)[0]!.state === 'sent' && w.count() === 'Only questions, 1 open' && card()?.dataset.coPassedUpState === 'folded');
  expect(w.store.questionsOf(prompt.id)[0]).toMatchObject({ state: 'sent', answer: { selected: ['Allow once'] } });
  expect(w.count()).toBe('Only questions, 1 open');
  expect(card()!.textContent).toContain('Allow once');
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

test.skipIf(!hasDom)('Skip closes a passed-up question at once, as on any card: out of the count, nothing for the Send, and Undo opens it again', async () => {
  const w = await world(2, { chatAsks: false });
  await w.open();
  await until(() => w.card(0) && w.count() === 'Only questions, 2 open');
  const skip = [...w.card(0)!.querySelectorAll('button')].find((b) => b.textContent === 'Skip')!;
  await act(async () => (skip.focus(), skip.click()));
  await until(() => w.state(0).state === 'sent' && w.count() === 'Only questions, 1 open');
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { skipped: true }, sent_reply_id: null });
  expect(w.count()).toBe('Only questions, 1 open');
  expect(w.card(0)).toBeNull();
  expect((document.activeElement as HTMLElement).dataset.coPassedUpFold).toBeTruthy();
  expect(w.send()).toBeUndefined();
  expect(w.replies).toEqual([]);

  const undo = document.querySelector<HTMLButtonElement>('[data-co-passed-up-undo]')!;
  await act(async () => (undo.focus(), undo.click()));
  await until(() => w.state(0).state === 'open' && w.card(0) && w.count() === 'Only questions, 2 open');
  expect(w.state(0)).toMatchObject({ state: 'open', answer: null });
  expect(w.card(0)!.contains(document.activeElement)).toBe(true);
  expect(w.count()).toBe('Only questions, 2 open');
  await w.pick(0, 1);
  await until(() => w.state(0).state === 'picked' && w.send()?.disabled === false);
  await act(async () => w.send().click());
  await until(() => w.state(0).state === 'sent');
  expect(w.state(0)).toMatchObject({ state: 'sent', answer: { selected: ['No'] } });
});
