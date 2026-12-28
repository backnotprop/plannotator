/**
 * Decision mode: a Send refused because a question changed after this window read it (`question_revision_conflict`).
 * The case: a thread lives on Laptop; the person answered a question there. Later, on Studio (which has not heard of
 * that answer: Laptop was away), they answer it differently and press Send. Laptop, back, refuses both the held pick
 * and the held reply. The owner's rules (2026-11-28): the red line says "Not sent. This question changed after you
 * opened it." (never the refusal's key or revision), and Try again sends nothing: it shows that question's card again
 * with the answer the thread holds now, so the person keeps it or picks another, and only their Send sends. The main
 * Send button does the same for that agent's answers (ruled out: sending what the thread holds without showing it),
 * and still sends every other agent's. (A group whose first reply went: decisionSendFailure.test.ts.)
 *
 * What regresses if this fails: the raw refusal ("Pick not saved. Not delivered: Question q-… changed since you read
 * it (revision 2).") is back on screen, or Try again or Send sends Laptop's answer straight away without showing it.
 *
 * DecisionMode over a stubbed fetch and a thread put in the query cache; no Inbox.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxDecision, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import type { OutboxView, ThreadModel } from '@plannotator/core/inbox-wire-models';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { clearHeldComments } from './heldComments';
import { keepNotSaved, removeUnsaved } from './unsavedComments';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { noteMachine, resetHeardForTests } from './data/heard';

const hasDom = typeof document !== 'undefined';
const { DecisionMode } = (hasDom ? await import('./decisions/DecisionMode') : {}) as typeof import('./decisions/DecisionMode');
const { createInboxQueryClient } = (hasDom ? await import('./data/client') : {}) as typeof import('./data/client');
const { putThread, readMark } = (hasDom ? await import('./data/queries/thread') : {}) as typeof import('./data/queries/thread');

const LAPTOP = 'ibx_01JDZ8Y3V7Q4K2N6P9R5T8W1XB';
const T = 'msg_01KQCHANGED00000000000000T';
const M = T;
const PLAIN = 'Ship the fern-api search index tonight?';
const CHANGE = 'Keep the result count next to the search box?';
const BODY = [
  'Two calls before the fern-api search index ships.',
  '',
  ':::question',
  PLAIN,
  '',
  '- [ ] Yes, tonight',
  '- [ ] No, wait for Monday',
  ':::',
  '',
  ':::question',
  CHANGE,
  '',
  '- [ ] Yes, keep it there',
  '- [ ] No, leave it under the filters',
  ':::',
].join('\n');
/** A second message in the thread, with one question (`other`): another agent's, or the same agent's later one. */
const M2 = 'msg_01KQCHANGED00000000000000U';
const OTHER = 'Run the fern-api reindex job this weekend?';
const BODY2 = ['One more call on the reindex.', '', ':::question', OTHER, '', '- [ ] Yes, this weekend', '- [ ] No, next month', ':::'].join('\n');
type Author = { kind: 'agent'; host: string; session: string; name: null };
const AUTHOR: Author = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const AUTHOR_B: Author = { kind: 'agent', host: 'claude-code', session: 'ses_b', name: null };
const LINE = 'Not sent. This question changed after you opened it.';
const chose = (q: InboxQuestion, label: string): QuestionAnswer => ({ v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: [label] });

function asked(body = BODY, message = M): InboxQuestion[] {
  return parseInboxQuestionBlocks(body).map(
    (q) =>
      ({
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
        asked_by_agent_id: null,
        orphaned: false,
        state: 'open',
        answer: null,
        revision: 1,
        sent_revision: 0,
        picked_by: null,
        picked_at: null,
        sent_reply_id: null,
        message_id: message,
        superseded_by: null,
      }) as InboxQuestion,
  );
}

/** The thread as the Inbox that holds it has it now (Laptop's, or this Inbox's for a local thread). */
let truth: InboxQuestion[] = [];
/** The second message's questions (another agent's), as that Inbox has them (none: the thread has one message). */
let other: InboxQuestion[] = [];
/** Laptop cannot be reached: its reads fail and every write is held in this Inbox's outbox. */
let away = false;
/** Each reply posted, in order, with the message it answers. */
let replies: { key: string; message: string; questions: { key: string; revision: number }[] }[] = [];
/** Each pick posted, in order. */
let picks = 0;
/** The thread's comments waiting for a Send, as its Inbox has them. */
let waiting: string[] = [];
/** The answer the next reply gets instead of landing (once), as the Inbox would refuse it. */
let refuseNextReply: (() => Response) | null = null;
let setOutbox: ((next: ReadonlyMap<string, OutboxView>) => void) | null = null;

const plainKey = () => truth[0]!.key;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const conflict = (revision: number) => ({ error: `Question ${plainKey()} changed since you read it (revision ${revision}).`, code: 'question_revision_conflict', key: plainKey(), current_revision: revision });

function heldEntry(key: string, route: string): OutboxView {
  return { key, machine: LAPTOP, route, state: 'queued', queued_at: '2026-11-28T06:00:00.000Z', settled_at: null, status: null, answer: null, notice: null, dismissed: false };
}
function refusedEntry(entry: OutboxView, answer: unknown): OutboxView {
  return { ...entry, state: 'refused', settled_at: '2026-11-28T06:10:00.000Z', status: 409, answer, notice: { kind: 'refused', at: '2026-11-28T06:10:00.000Z' } };
}

function decisionsOf(questions: InboxQuestion[], message: string, author: Author, at: string): InboxDecision[] {
  return questions.map(
    (question) =>
      ({
        id: `${message}/${question.key}`,
        question,
        message: { id: message, created_at: at, author, excerpt: null },
        pictures: { inline: [], attachments: [] },
        thread: { id: T, subject: 'Fern-api search index', thread_name: null, project: { id: 'prj_1', name: 'fern-api' }, section: 'waiting' },
        session: { key: `s:claude-code\u0000${author.session}`, host: 'claude-code', session: author.session, name: null, wakes: false },
      }) as unknown as InboxDecision,
  );
}
const decisions = (questions: InboxQuestion[]): InboxDecision[] => [...decisionsOf(questions, M, AUTHOR, '2026-11-28T06:00:00.000Z'), ...decisionsOf(other, M2, AUTHOR_B, '2026-11-28T06:01:00.000Z')];

function model(questions: InboxQuestion[], cursor = 1): ThreadModel {
  const message = { id: M, thread_id: T, project_id: 'prj_1', author: AUTHOR, subject: 'Fern-api search index', body: BODY, created_at: '2026-11-28T06:00:00.000Z', reply_to: null, seq: 1, questions, actions: [] } as unknown as InboxMessageWire;
  const second = { id: M2, thread_id: T, project_id: 'prj_1', author: AUTHOR_B, subject: null, body: BODY2, created_at: '2026-11-28T06:01:00.000Z', reply_to: null, seq: 2, questions: other, actions: [] } as unknown as InboxMessageWire;
  const messages = other.length > 0 ? [message, second] : [message];
  return { serverSession: 'srv', cursor, thread: { thread_id: T, subject: 'Fern-api search index', project: { id: 'prj_1', name: 'fern-api', root: '/work/fern-api' }, messages } } as unknown as ThreadModel;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let client: QueryClient | null = null;
let realFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  truth = asked();
  other = [];
  away = false;
  replies = [];
  picks = 0;
  waiting = [];
  refuseNextReply = null;
  setOutbox = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = new URL(url, 'http://inbox.test').pathname;
    const far = path.includes(`/m/${LAPTOP}/`);
    if (init?.method === 'POST' && path.endsWith('/picks')) {
      picks += 1;
      if (far && away) return json(202, { outbox: heldEntry(`pick-${picks}`, `messages/${M}/picks`), machine: { id: LAPTOP, name: 'Laptop', state: 'offline' } });
      const body = JSON.parse(String(init.body)) as { questions: { key: string; revision: number; answer: QuestionAnswer | null }[] };
      const second = path.includes(`/messages/${M2}/`);
      const list = second ? other : truth;
      for (const pick of body.questions) {
        const now = list.find((q) => q.key === pick.key)!;
        if (now.revision !== pick.revision) return json(409, { ...conflict(now.revision), key: pick.key });
      }
      const next = list.map((q) => {
        const pick = body.questions.find((p) => p.key === q.key);
        return pick ? ({ ...q, answer: pick.answer, state: pick.answer ? 'picked' : 'open', revision: q.revision + 1 } as InboxQuestion) : q;
      });
      if (second) other = next;
      else truth = next;
      return json(200, { questions: next });
    }
    if (init?.method === 'POST' && path.endsWith('/reply')) {
      const body = JSON.parse(String(init.body)) as { idempotency_key: string; questions: { key: string; revision: number }[] };
      const message = path.includes(`/messages/${M2}/`) ? M2 : M;
      replies.push({ key: body.idempotency_key, message, questions: body.questions });
      if (far && away) return json(202, { outbox: heldEntry(body.idempotency_key, `messages/${M}/reply`), machine: { id: LAPTOP, name: 'Laptop', state: 'offline' } });
      const refused = refuseNextReply;
      refuseNextReply = null;
      if (refused) return refused();
      return json(200, { reply: { id: `msg_reply_${replies.length}`, thread_id: T, author: { kind: 'person' }, created_at: '2026-11-28T06:20:00.000Z' }, questions: [], replayed: false });
    }
    if (far && away) return json(503, { error: 'Laptop is asleep.', code: 'machine_offline' });
    if (path.endsWith('/remove')) return json(409, { error: 'The Inbox restarted.', code: 'session_mismatch' });
    if (path.endsWith('/annotations')) return json(500, {});
    if (path.endsWith('/attachments')) return json(200, { serverSession: 'srv', attachments: [], inline_images: [], annotations: waiting.map((id) => ({ id, thread_id: T, message_id: M2, attachment_id: 'att_other', path: '/work/fern-api/old.png', version: 'current', annotation: { id, type: 'COMMENT', text: 'Too dark.' }, removed_at: null, sent_reply_id: null })) });
    if (path.endsWith(`/threads/${T}/draft`)) return json(200, { draft: null });
    if (path.endsWith(`/threads/${T}`)) return json(200, { ...model(truth, 2), ...(waiting.length > 0 ? { row: { unsent: { comments: waiting.length } } } : {}) });
    return new Promise<Response>(() => {});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  client = null;
  setOutbox = null;
  globalThis.fetch = realFetch;
  resetMachineRoutes();
  resetHeardForTests();
  clearHeldComments();
});

// Stable, as App's own `refreshDecisions` is.
const refresh = () => {};
const subscribe = () => () => {};

function Window({ questions }: { questions: InboxQuestion[] }) {
  const [outbox, set] = useState<ReadonlyMap<string, OutboxView>>(new Map());
  const [shown] = useState(() => decisions(questions));
  setOutbox = set;
  return (
    <QueryClientProvider client={client!}>
      <DecisionMode open decisions={shown} rows={new Map()} outbox={outbox} phone={false} refresh={refresh} subscribeQuestions={subscribe} onTuck={() => {}} onClose={() => {}} />
    </QueryClientProvider>
  );
}

const dialog = () => document.querySelector<HTMLElement>('[data-decision-mode]');
const card = () => dialog()?.querySelector<HTMLElement>('[data-decision-card]') ?? null;
const prompt = () => card()?.querySelector('[data-decision-question] [data-question-part="prompt"]')?.textContent?.trim() ?? null;
const option = (label: string) => [...(card()?.querySelectorAll<HTMLElement>('[data-question-option]') ?? [])].find((o) => o.textContent?.includes(label))?.querySelector<HTMLInputElement>('input') ?? null;
const redLine = () => dialog()?.querySelector('.ib-dm-error')?.textContent?.trim() ?? null;
const send = () => dialog()!.querySelector<HTMLButtonElement>('[data-decision-send]')!;
const tryAgain = () => [...document.querySelectorAll<HTMLButtonElement>('[data-decision-chip] button')].find((b) => b.textContent?.trim() === 'Try again') ?? null;
const sending = () => send().getAttribute('aria-busy') === 'true';
const told = () => dialog()?.querySelector('[data-decision-live]')?.textContent?.trim() ?? '';

async function wait(ms: number): Promise<void> {
  await act(async () => await new Promise((done) => setTimeout(done, ms)));
}

async function until(check: () => boolean, what: string, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await wait(20);
  }
  if (!check()) throw new Error(`timed out waiting for ${what} (card: ${prompt()}; checked: ${[...(card()?.querySelectorAll<HTMLInputElement>('[data-question-option] input') ?? [])].map((i) => i.checked)}; line: ${redLine()}; replies: ${replies.length})`);
}

async function render(questions: InboxQuestion[]): Promise<void> {
  client = createInboxQueryClient();
  noteMachine({ id: LAPTOP, state: 'online' });
  putThread(client, T, model(questions), readMark());
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Window questions={questions} />);
  });
  await until(() => prompt() === PLAIN && option('Yes, tonight') !== null, 'the first card');
}

test.skipIf(!hasDom)('Decide hides an old linked excerpt and sends only the permission the person presses', async () => {
  const body = ['```', 'echo inside-the-script', 'git push origin main', '```', '', 'Purpose: Publish the build', '', ':::question', 'Codex wants to run a command', '', '- [ ] Allow once', '- [ ] Deny', ':::'].join('\n');
  const author = { ...AUTHOR_B, host: 'codex', session: 'perm:ses_b' };
  other = asked(body, M2);
  rememberMachine([T, M, M2, 'prj_1'], LAPTOP);
  const thread = model(truth);
  Object.assign(thread.thread.messages[1]!, { author, body });
  const permission = decisionsOf(other, M2, author, '2026-11-28T06:01:00.000Z')[0]!;
  permission.machine = LAPTOP;
  permission.message.excerpt = 'raw excerpt from a linked computer';
  client = createInboxQueryClient();
  noteMachine({ id: LAPTOP, state: 'online' });
  putThread(client, T, thread, readMark());
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<QueryClientProvider client={client!}><DecisionMode open globalQueue decisions={[permission, ...decisionsOf(truth, M, AUTHOR, '2026-11-28T06:00:00.000Z')]} rows={new Map()} phone={false} refresh={refresh} subscribeQuestions={subscribe} onTuck={() => {}} onClose={() => {}} /></QueryClientProvider>);
  });
  await until(() => !!card()?.querySelector('[data-perm-armed]'), 'the permission prompt');
  expect(card()!.textContent).toContain('Publish the build');
  expect(card()!.textContent).toMatch(/push/i);
  expect(card()!.textContent).not.toContain('git push origin main');
  expect(card()!.textContent).not.toContain('raw excerpt from a linked computer');
  expect(card()!.textContent).toContain('inside-the-script');
  act(() => card()!.querySelector<HTMLButtonElement>('[data-perm-command]')!.click());
  expect(card()!.textContent).toContain('git push origin main');
  expect(send()).toBeNull();
  expect(picks).toBe(0);
  act(() => card()!.querySelector<HTMLButtonElement>('[data-perm="once"]')!.click());
  await until(() => replies.length === 1 && prompt() === PLAIN, 'the next question');
  expect(other[0]!.answer?.selected).toEqual(['Allow once']);
  expect(replies[0]).toMatchObject({ message: M2, questions: [{ key: permission.question.key, revision: 2 }] });
  expect(picks).toBe(1);
});

/** A click on a choice, as a pointer makes it (the queue moves on to the next card). */
function pick(label: string): void {
  const radio = option(label)!;
  act(() => {
    radio.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    radio.click();
  });
}

/**
 * Studio, with Laptop away, answers PLAIN "Yes, tonight" (Laptop already holds "No, wait for Monday" at revision 2,
 * which Studio never heard of) and presses Send; Laptop comes back and refuses the held pick with `pickAnswer`, and
 * the held reply with the same answer (the outbox refuses a reply with the held pick it relied on).
 */
async function heldSendRefused(pickAnswer: unknown): Promise<void> {
  rememberMachine([T, M, M2, 'prj_1'], LAPTOP);
  const studioSaw = asked();
  truth = truth.map((q) => (q.key === studioSaw[0]!.key ? ({ ...q, state: 'picked', answer: chose(q, 'No, wait for Monday'), revision: 2 } as InboxQuestion) : q));
  away = true;
  await render(studioSaw);
  pick('Yes, tonight');
  await until(() => picks === 1 && prompt() === CHANGE, 'the held pick, and the next card');
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => replies.length === 1, 'the held reply');
  const pickHeld = heldEntry('pick-1', `messages/${M}/picks`);
  const replyHeld = heldEntry(replies[0]!.key, `messages/${M}/reply`);
  act(() => setOutbox!(new Map([[pickHeld.key, pickHeld], [replyHeld.key, replyHeld]])));
  await until(() => !sending(), 'the chip waiting for Laptop');
  // Laptop is back, and refuses both.
  away = false;
  act(() => setOutbox!(new Map([[pickHeld.key, refusedEntry(pickHeld, pickAnswer)], [replyHeld.key, refusedEntry(replyHeld, pickAnswer)]])));
  await until(() => tryAgain() !== null, 'Not sent · Try again');
}

test.skipIf(!hasDom)('a held Send Laptop refused because the question changed: the plain line, no key or revision', async () => {
  await heldSendRefused(conflict(2));
  await until(() => redLine() !== null, 'the red line');
  expect(redLine()).toBe(LINE);
  expect(dialog()!.textContent).not.toContain(plainKey());
  expect(dialog()!.textContent).not.toContain('revision');
});

test.skipIf(!hasDom)('another refusal there keeps its own line, and its Try again still sends', async () => {
  await heldSendRefused({ error: 'Laptop refused it.', code: 'validation_error' });
  await until(() => redLine() !== null, 'the red line');
  expect(redLine()).toContain('Laptop refused it');
  act(() => tryAgain()!.click());
  await until(() => replies.length === 2, 'the reply sent again');
});

test.skipIf(!hasDom)('Try again after it sends nothing and shows that question with the answer Laptop holds now', async () => {
  await heldSendRefused(conflict(2));
  // The dialog moved on to the other card when the pick was made.
  expect(prompt()).toBe(CHANGE);
  act(() => tryAgain()!.click());
  await until(() => prompt() === PLAIN && option('No, wait for Monday')?.checked === true, "the question again, with Laptop's answer");
  expect(option('Yes, tonight')!.checked).toBe(false);
  expect(sending()).toBe(false);
  expect(replies.length).toBe(1);
  expect(picks).toBe(1);
  expect(redLine()).toBeNull();
});

test.skipIf(!hasDom)('Send after it, instead of Try again, also sends nothing of that question and shows it with the answer Laptop holds now', async () => {
  await heldSendRefused(conflict(2));
  expect(prompt()).toBe(CHANGE);
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => prompt() === PLAIN && option('No, wait for Monday')?.checked === true, "the question again, with Laptop's answer");
  expect(sending()).toBe(false);
  expect(replies.length).toBe(1);
  expect(redLine()).toBeNull();
});

test.skipIf(!hasDom)("Send after it still sends another agent's answers, once", async () => {
  other = asked(BODY2, M2);
  await heldSendRefused(conflict(2));
  // Laptop is back: the next answers save there at once. On to the other agent's card.
  pick('Yes, keep it there');
  await until(() => truth[1]!.state === 'picked' && prompt() === OTHER, "the other agent's card");
  pick('Yes, this weekend');
  await until(() => other[0]!.state === 'picked', 'its pick saved on Laptop');
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => replies.length >= 2 && told().startsWith('Sent') && prompt() === PLAIN, "the other agent's reply, and the changed question again");
  expect(replies.length).toBe(2);
  expect(replies[1]!.message).toBe(M2);
  expect(option('No, wait for Monday')!.checked).toBe(true);
});

test.skipIf(!hasDom)('a held pick Laptop refused before any Send: Send shows that question first and sends nothing of it', async () => {
  rememberMachine([T, M, 'prj_1'], LAPTOP);
  const studioSaw = asked();
  truth = truth.map((q) => (q.key === studioSaw[0]!.key ? ({ ...q, state: 'picked', answer: chose(q, 'No, wait for Monday'), revision: 2 } as InboxQuestion) : q));
  away = true;
  await render(studioSaw);
  pick('Yes, tonight');
  await until(() => picks === 1 && prompt() === CHANGE, 'the held pick, and the next card');
  const pickHeld = heldEntry('pick-1', `messages/${M}/picks`);
  act(() => setOutbox!(new Map([[pickHeld.key, pickHeld]])));
  away = false;
  act(() => setOutbox!(new Map([[pickHeld.key, refusedEntry(pickHeld, conflict(2))]])));
  await until(() => redLine() === LINE, 'the red line');
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => prompt() === PLAIN && option('No, wait for Monday')?.checked === true, "the question again, with Laptop's answer");
  expect(sending()).toBe(false);
  expect(replies.length).toBe(0);
});

test.skipIf(!hasDom)('Send again on the card it showed, keeping the answer: one reply, with the answer Laptop holds', async () => {
  await heldSendRefused(conflict(2));
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => prompt() === PLAIN && option('No, wait for Monday')?.checked === true, "the question again, with Laptop's answer");
  expect(replies.length).toBe(1);
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => replies.length === 2 && told().startsWith('Sent'), 'the reply, sent');
  expect(replies[1]!.questions).toEqual([expect.objectContaining({ key: plainKey(), revision: 2 })]);
  expect(truth[0]!.answer?.selected).toEqual(['No, wait for Monday']);
});

test.skipIf(!hasDom)('both questions of one message changed: each Send shows the next card, and only then one reply goes', async () => {
  rememberMachine([T, M, M2, 'prj_1'], LAPTOP);
  const studioSaw = asked();
  // Laptop already holds an answer to both, which Studio never heard of.
  truth = truth.map((q, i) => ({ ...q, state: 'picked', answer: chose(q, i === 0 ? 'No, wait for Monday' : 'Yes, keep it there'), revision: 2 }) as InboxQuestion);
  away = true;
  await render(studioSaw);
  pick('Yes, tonight');
  await until(() => picks === 1 && prompt() === CHANGE, 'the held pick, and the next card');
  pick('No, leave it under the filters');
  await until(() => picks === 2, 'the second held pick');
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => replies.length === 1, 'the held reply');
  const held = [heldEntry('pick-1', `messages/${M}/picks`), heldEntry('pick-2', `messages/${M}/picks`), heldEntry(replies[0]!.key, `messages/${M}/reply`)];
  act(() => setOutbox!(new Map(held.map((e) => [e.key, e]))));
  await until(() => !sending(), 'the chip waiting for Laptop');
  away = false;
  const refusals = [conflict(2), { ...conflict(2), key: truth[1]!.key }, conflict(2)];
  act(() => setOutbox!(new Map(held.map((e, i) => [e.key, refusedEntry(e, refusals[i])]))));
  await until(() => tryAgain() !== null, 'Not sent · Try again');

  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => prompt() === PLAIN && option('No, wait for Monday')?.checked === true, "the first question, with Laptop's answer");
  expect(sending()).toBe(false);
  expect(replies.length).toBe(1);

  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => prompt() === CHANGE && option('Yes, keep it there')?.checked === true, "the second question, with Laptop's answer");
  expect(sending()).toBe(false);
  expect(replies.length).toBe(1);

  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => replies.length === 2 && told().startsWith('Sent'), 'the reply, sent');
  expect(replies.length).toBe(2);
  expect(replies[1]!.questions).toEqual([expect.objectContaining({ key: truth[0]!.key, revision: 2 }), expect.objectContaining({ key: truth[1]!.key, revision: 2 })]);
  expect(truth.map((q) => q.answer?.selected[0])).toEqual(['No, wait for Monday', 'Yes, keep it there']);
});

test.skipIf(!hasDom)('a pick on the card Try again showed, then Send, sends one reply with that pick', async () => {
  await heldSendRefused(conflict(2));
  act(() => tryAgain()!.click());
  await until(() => prompt() === PLAIN && option('No, wait for Monday')?.checked === true, 'the question again');
  pick('Yes, tonight');
  await until(() => picks === 2 && truth[0]!.answer?.selected[0] === 'Yes, tonight', 'the pick saved on Laptop');
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => replies.length === 2 && told().startsWith('Sent'), 'the reply, sent');
  expect(replies.length).toBe(2);
  expect(replies[1]!.questions).toEqual([expect.objectContaining({ key: plainKey(), revision: truth[0]!.revision })]);
  expect(truth[0]!.answer?.selected).toEqual(['Yes, tonight']);
});

test.skipIf(!hasDom)("a local thread: another window's pick lands between Send's read and its reply: the same line, and Try again shows it", async () => {
  await render(asked());
  pick('Yes, tonight');
  await until(() => picks === 1 && truth[0]!.state === 'picked' && prompt() === CHANGE, 'the pick saved, and the next card');
  // Another window answers PLAIN after this Send read the thread, before its reply lands: the Inbox refuses the reply.
  refuseNextReply = () => {
    truth = truth.map((q, i) => (i === 0 ? ({ ...q, answer: chose(q, 'No, wait for Monday'), revision: q.revision + 1 } as InboxQuestion) : q));
    return json(409, conflict(truth[0]!.revision));
  };
  await until(() => !send().disabled, 'Send');
  act(() => send().click());
  await until(() => tryAgain() !== null, 'Not sent · Try again');
  expect(redLine()).toBe(LINE);
  act(() => tryAgain()!.click());
  await until(() => prompt() === PLAIN && option('No, wait for Monday')?.checked === true, "the question again, with the other window's answer");
  expect(sending()).toBe(false);
  expect(replies.length).toBe(1);
});

test.skipIf(!hasDom)('a comment that cannot be saved stops only the Send of the question it belongs to, and that Send says why', async () => {
  other = asked(BODY2, M2);
  const note = (id: string, message: string) =>
    keepNotSaved({ thread: T, attachment: 'att_01KQCHANGED0000000000000PC', version: 'current', path: '/work/fern-api/new.png', message }, { id, type: 'COMMENT', text: 'Too dark.', originalText: '', blockId: 'image', startOffset: 0, endOffset: 0, createdA: 1 } as never, null);
  note('elsewhere', M2);
  await render(truth);
  pick('Yes, tonight');
  await until(() => picks === 1 && !send().disabled, 'the saved pick');
  act(() => send().click());
  await until(() => replies.length === 1 && !sending(), 'the reply');
  expect(replies[0]!.message).toBe(M);

  await until(() => prompt() === CHANGE, 'the next card');
  act(() => note('here', M));
  pick('Yes, keep it there');
  await until(() => picks === 2 && !send().disabled, 'the second pick');
  act(() => send().click());
  await until(() => redLine() !== null, 'the red line');
  await wait(60);
  expect(replies).toHaveLength(1);
  expect(redLine()).toBe('The comment was not saved.');
  expect(dialog()!.textContent).not.toContain('draft reply');
});

test.skipIf(!hasDom)('a comment removed here that its Inbox still counts does not stop a Send; another one waiting there does', async () => {
  waiting = ['removed'];
  keepNotSaved({ thread: T, attachment: 'att_other', version: 'current', path: '/work/fern-api/old.png', message: M2 }, { id: 'removed', type: 'COMMENT', text: 'Too dark.', originalText: '', blockId: 'image', startOffset: 0, endOffset: 0, createdA: 1 } as never, null);
  expect(await removeUnsaved('removed')).toBe(true);
  await render(truth);
  pick('Yes, tonight');
  await until(() => picks === 1 && !send().disabled, 'the saved pick');
  act(() => send().click());
  await until(() => replies.length === 1 && !sending(), 'the reply');

  await until(() => prompt() === CHANGE, 'the next card');
  waiting = ['removed', 'kept'];
  pick('Yes, keep it there');
  await until(() => picks === 2 && !send().disabled, 'the second pick');
  act(() => send().click());
  await wait(300);
  expect(replies).toHaveLength(1);
});
