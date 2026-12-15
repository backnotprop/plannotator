/**
 * A pick on another machine's question while that machine sleeps (linked machines, rule 12): it is held in
 * this Inbox's outbox, the card stays picked and a toast says it waits; a refusal there unpicks it with a
 * toast; and a second pick on the same question, held behind the first, goes with the next revision, so the
 * queued picks apply there in order.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { resetLoneInboxQueryClientForTests } from './data/client';
import { TYPED_ANSWER_SAVE_MS } from './typedAnswers';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAuthor, InboxProject, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView } from './api';
import type { InboxToastModel } from './components/Toast';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const MAC = `ibx_01K${'0'.repeat(22)}M`;
const PROJECT: InboxProject = { id: 'prj_far', key: 'billing-abcdef', name: 'billing-svc', root: '/work/billing-svc', created_at: '2026-10-30T09:00:00.000Z' };
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const M1 = 'msg_01KHELDPICK000000000000001';
const ASK = ['Where should the retry live?', '', ':::question', 'Where should the retry live?', '', '- [ ] Pin it', '- [ ] Loosen it', ':::'].join('\n');
const MACBOOK: MachineView = {
  id: MAC,
  name: 'MacBook',
  self: false,
  state: 'offline',
  since: '2026-10-30T10:42:00.000Z',
  reason: null,
  version: '0.28.39',
  address: null,
  both_ways: true,
  waiting: 0,
};

function questions(): InboxQuestion[] {
  return parseInboxQuestionBlocks(ASK).map((q) => ({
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
    asked_by_agent_id: AGENT.session,
    orphaned: false,
    state: 'open',
    answer: null,
    revision: 3,
    sent_revision: 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: null,
    message_id: M1,
    superseded_by: null,
  }));
}

function thread(): InboxThread {
  return {
    thread_id: M1,
    project: PROJECT,
    subject: 'Retry',
    thread_name: null,
    resolved_at: null,
    messages: [
      {
        id: M1,
        project_id: PROJECT.id,
        thread_id: M1,
        reply_to: null,
        author: AGENT,
        subject: 'Retry',
        body: ASK,
        created_at: '2026-10-30T10:15:00.000Z',
        resolved_at: null,
        idempotency_key: null,
        seq: 1,
        questions: questions(),
      },
    ],
  };
}

const held = (key: string, state: OutboxView['state'] = 'queued', refusal: unknown = { error: 'The question changed.' }): OutboxView => ({
  key,
  machine: MAC,
  route: `messages/${M1}/picks`,
  state,
  queued_at: '2026-10-30T10:50:00.000Z',
  settled_at: state === 'queued' ? null : '2026-10-30T11:00:00.000Z',
  status: state === 'refused' ? 409 : null,
  answer: state === 'refused' ? refusal : null,
  notice: state === 'refused' ? { kind: 'refused', at: '2026-10-30T11:00:00.000Z' } : null,
  dismissed: false,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let picks: { url: string; body: { questions: { key: string; revision: number; answer: { other?: string } | null }[] } }[] = [];
let toasts: Omit<InboxToastModel, 'id'>[] = [];
/** Set: each pick waits here until the test releases it, the POST already seen. */
let gate: (() => void)[] | null = null;
let replies = 0;
/** The key of the last reply's request: the Inbox holds a reply under it (inbox-machines.ts). */
let replyKey = '';
let changed: () => Promise<void> = async () => {};

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  // The question's message is MacBook's: its picks go through MacBook's forward.
  rememberMachine([M1], MAC);
  picks = [];
  toasts = [];
  gate = null;
  replies = 0;
  changed = async () => {};
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.endsWith('/reply') && init?.method === 'POST') {
      replies += 1;
      replyKey = (JSON.parse(String(init.body)) as { idempotency_key: string }).idempotency_key;
      return Response.json({ reply: { id: 'msg_reply', thread_id: M1, author: { kind: 'person' } }, questions: [], replayed: false });
    }
    if (path.endsWith('/picks') && init?.method === 'POST') {
      picks.push({ url: path, body: JSON.parse(String(init.body)) });
      const number = picks.length;
      const waiting = gate;
      if (waiting) await new Promise<void>((resolve) => waiting.push(resolve));
      // MacBook sleeps: this Inbox holds the pick and says so (202).
      return Response.json({ outbox: held(`k${number}`), machine: MACBOOK }, { status: 202 });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  resetLoneInboxQueryClientForTests();
  resetMachineRoutes();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 60; i += 1) {
    if (check()) return;
    await settle();
  }
  throw new Error(`timed out waiting for ${what}`);
}

const model = thread();

function draw(outbox: OutboxView[]) {
  root!.render(
    <ThreadPane
      thread={model}
      machine={MACBOOK}
      outbox={outbox}
      sent={null}
      onQuestions={() => {}}
      onChanged={() => changed()}
      onClose={() => {}}
      file={null}
      onOpenFile={() => {}}
      onOpenGuide={() => {}}
      onToast={(toast) => {
        toasts.push(toast);
      }}
    />,
  );
}

async function render(outbox: OutboxView[] = []) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    draw(outbox);
  });
  await settle();
  return host;
}

const option = (el: HTMLElement, words: string) =>
  [...el.querySelectorAll<HTMLElement>('[data-question-option]')].find((row) => row.textContent?.includes(words))!.querySelector<HTMLInputElement>('input')!;

async function choose(el: HTMLElement, words: string) {
  await act(async () => {
    option(el, words).click();
  });
  await settle();
}

test.skipIf(!hasDom)('a held pick stays picked and says it waits; a refusal there unpicks it and says so', async () => {
  const el = await render();
  await choose(el, 'Pin it');
  await until(() => picks.length === 1 && toasts.length === 1, 'the held pick');
  expect(picks[0]!.url).toBe(`/api/inbox/m/${MAC}/messages/${M1}/picks`);
  expect(toasts[0]!.icon).toBe('clock');
  expect(toasts[0]!.lead).toBe('Waiting for MacBook: this applies when MacBook is back.');
  await settle();
  expect(option(el, 'Pin it').checked).toBe(true);

  // Still waiting: nothing changes.
  act(() => draw([held('k1')]));
  await settle();
  expect(option(el, 'Pin it').checked).toBe(true);
  expect(toasts).toHaveLength(1);

  // MacBook woke and refused it.
  act(() => draw([held('k1', 'refused')]));
  await until(() => !option(el, 'Pin it').checked, 'the pick undone');
  expect(toasts).toHaveLength(2);
  expect(toasts[1]!.icon).toBe('warn');
  expect(toasts[1]!.lead.startsWith('Pick not saved.')).toBe(true);
});

test.skipIf(!hasDom)("a held pick refused there because its question changed: the owner's line, never the refusal's key or revision", async () => {
  const el = await render();
  await choose(el, 'Pin it');
  await until(() => picks.length === 1 && toasts.length === 1, 'the held pick');
  const key = picks[0]!.body.questions[0]!.key;
  // MacBook's refusal, by its code (packages/shared/inbox/store.ts).
  const refusal = { error: `Question ${key} changed since you read it (revision 4).`, code: 'question_revision_conflict', key, current_revision: 4 };
  act(() => draw([held('k1', 'refused', refusal)]));
  await until(() => toasts.length === 2, 'the refusal told');
  // The owner's approved words (2026-11-28) for this refusal.
  expect(toasts[1]!.lead).toBe('Not sent. This question changed after you opened it.');
  expect(toasts[1]!.lead).not.toContain(key);
});

test.skipIf(!hasDom)('a second pick on the same question while the first waits goes with the next revision', async () => {
  const el = await render();
  await choose(el, 'Pin it');
  await until(() => picks.length === 1, 'the first pick');
  await choose(el, 'Loosen it');
  await until(() => picks.length === 2, 'the second pick');
  expect(picks.map((pick) => pick.body.questions[0]!.revision)).toEqual([3, 4]);
  await settle();
  expect(option(el, 'Loosen it').checked).toBe(true);
});

test.skipIf(!hasDom)('a held pick counts as saved: a Send of the words goes, never stopped by it', async () => {
  const el = await render();
  await choose(el, 'Pin it');
  await until(() => picks.length === 1, 'the held pick');
  const reply = [...el.querySelectorAll('section.ib-pane .ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement;
  await act(async () => reply.click());
  await settle();
  // The reply's field, not a question card's Other field (a textarea too).
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, 'Pin it, as held.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  const send = [...el.querySelectorAll('section.ib-pane button')].find((b) => b.textContent?.trim() === 'Send') as HTMLButtonElement;
  await act(async () => send.click());
  await until(() => replies === 1, 'the reply');
});

test.skipIf(!hasDom)('an answer typed behind a held pick: only its newest words are held next, and a refusal of them unpicks them', async () => {
  const el = await render();
  const field = el.querySelector<HTMLTextAreaElement>('textarea[aria-label^="Other answer"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  const type = (words: string) =>
    act(() => {
      setter.call(field, words);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  gate = [];
  await choose(el, 'Pin it');
  await until(() => picks.length === 1, 'the first pick');
  for (const words of ['l', 'lo', 'loo', 'loose']) type(words);
  const release = gate[0]!;
  gate = null;
  await act(async () => release());
  // The first letter changes the answer from a choice to words: it goes at once. The rest wait for the typing to
  // pause (typedAnswers.ts), then only the newest words go.
  await until(() => picks.length === 2, 'the first letter');
  await new Promise((resolve) => setTimeout(resolve, TYPED_ANSWER_SAVE_MS + 50));
  await until(() => picks.length === 3, 'the newest words');
  await settle();
  expect(picks).toHaveLength(3);
  expect(picks[1]!.body.questions[0]!.answer?.other).toBe('l');
  // Held behind the ones before, each goes with the revision the one before will make there.
  expect(picks[1]!.body.questions[0]!.revision).toBe(4);
  expect(picks[2]!.body.questions[0]!.revision).toBe(5);
  expect(picks[2]!.body.questions[0]!.answer?.other).toBe('loose');
  expect(field.value).toBe('loose');

  act(() => draw([held('k1'), held('k2'), held('k3', 'refused')]));
  await until(() => field.value === '', 'the words undone');
  expect(toasts.at(-1)!.lead.startsWith('Pick not saved.')).toBe(true);
});

test.skipIf(!hasDom)('a Send held for a sleeping machine shows once: the held reply, not also the Send on its way', async () => {
  let release = () => {};
  changed = () => new Promise<void>((done) => (release = done));
  const el = await render();
  const reply = [...el.querySelectorAll('section.ib-pane .ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement;
  await act(async () => reply.click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, 'Ship the ledger fix.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  const send = [...el.querySelectorAll('section.ib-pane button')].find((b) => b.textContent?.trim() === 'Send') as HTMLButtonElement;
  await act(async () => send.click());
  await until(() => replies === 1, 'the reply');
  act(() => draw([{ ...held(replyKey), route: `messages/${M1}/reply`, words: 'Ship the ledger fix.', thread: M1 }]));
  await settle();
  const mine = [...el.querySelectorAll('article[data-author="person"]')].filter((a) => a.textContent?.includes('Ship the ledger fix.'));
  expect(mine).toHaveLength(1);
  expect(mine[0]!.textContent).toContain('Will send when MacBook is back');
  await act(async () => release());
});

/** A reply written and sent, its answer held back, as the Inbox holds it for MacBook: its key is `replyKey`. */
async function replyHeld(words: string) {
  const el = await render();
  const reply = [...el.querySelectorAll('section.ib-pane .ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement;
  await act(async () => reply.click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  await act(async () => ([...el.querySelectorAll('section.ib-pane button')].find((b) => b.textContent?.trim() === 'Send') as HTMLButtonElement).click());
  await until(() => replies === 1, 'the reply');
  return el;
}

test.skipIf(!hasDom)('a held reply in "Only the questions" says what it waits for; gone from the held writes, it no longer says so', async () => {
  changed = () => new Promise<void>(() => {});
  const words = 'Ship the ledger fix.';
  const el = await replyHeld(words);
  const entry = { ...held(replyKey), route: `messages/${M1}/reply`, words, thread: M1 };
  act(() => draw([entry]));
  await settle();
  const times = (what: string) => el.querySelector('section.ib-pane')!.textContent!.split(what).length - 1;
  await act(async () => el.querySelector<HTMLButtonElement>('[data-questions-only-switch]')!.click());
  await settle();
  expect([times('Will send when MacBook is back'), times('Sending…')]).toEqual([1, 0]);
  await act(async () => el.querySelector<HTMLButtonElement>('[data-questions-only-switch]')!.click());
  await settle();
  expect([times(words), times('Will send when MacBook is back')]).toEqual([1, 1]);
  // Delivered, and the held writes read again before the thread is: the words stay, the old line does not.
  act(() => draw([]));
  await settle();
  expect([times(words), times('Will send when MacBook is back')]).toEqual([1, 0]);
});

/** The thread closed, and opened again. */
async function closeAndOpen(outbox: OutboxView[]) {
  act(() => root?.unmount());
  host?.remove();
  return render(outbox);
}

test.skipIf(!hasDom)('a held reply refused and dismissed elsewhere while its thread was closed does not stay looking sent', async () => {
  changed = () => new Promise<void>(() => {});
  const words = 'Ship the ledger fix.';
  await replyHeld(words);
  act(() => draw([{ ...held(replyKey), route: `messages/${M1}/reply`, words, thread: M1 }]));
  await settle();
  const el = await closeAndOpen([]);
  for (let i = 0; i < 70 && el.querySelector('article[data-sending]'); i += 1) await act(async () => void (await new Promise((done) => setTimeout(done, 100))));
  expect(el.querySelectorAll('article[data-sending]').length).toBe(0);
}, 10_000);

test.skipIf(!hasDom)('a held reply this thread never saw in the held writes, refused and dismissed while it was closed, goes too', async () => {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await inner(input, init);
    if (!String(input).endsWith('/reply')) return response;
    return Response.json({ outbox: { ...held(replyKey), route: `messages/${M1}/reply`, thread: M1 }, machine: MACBOOK }, { status: 202 });
  }) as typeof fetch;
  await replyHeld('Ship the ledger fix.');
  await settle();
  const el = await closeAndOpen([]);
  for (let i = 0; i < 70 && el.querySelector('article[data-sending]'); i += 1) await act(async () => void (await new Promise((done) => setTimeout(done, 100))));
  expect(el.querySelectorAll('article[data-sending]').length).toBe(0);
}, 10_000);

test.skipIf(!hasDom)('a reply to a computer that sleeps says, as its held line, that it goes when the computer is back; a screen reader hears it', async () => {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await inner(input, init);
    if (!String(input).endsWith('/reply')) return response;
    return Response.json({ outbox: { ...held(replyKey), route: `messages/${M1}/reply`, thread: M1 }, machine: MACBOOK }, { status: 202 });
  }) as typeof fetch;
  await replyHeld('Ship the ledger fix.');
  await settle();
  const line = document.querySelector('article[data-sending] [data-outbox-line]');
  expect([line?.textContent, line?.querySelector('svg') !== null]).toEqual(['Will send when MacBook is back', true]);
  await act(async () => void (await new Promise((done) => setTimeout(done, 60))));
  expect(document.querySelector('[data-fold-live]')?.textContent).toBe('Will send when MacBook is back');
});

test.skipIf(!hasDom)('a delivered reply stays visible when the linked thread takes longer than five seconds to arrive', async () => {
  const inner = globalThis.fetch;
  const words = 'Send the release notes.';
  const entry = () => ({ ...held(replyKey), route: `messages/${M1}/reply`, thread: M1, words });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (replyKey && String(input).endsWith('/outbox/' + replyKey)) {
      return Response.json({ entry: { ...entry(), state: 'delivered', answer: { reply: { id: 'msg_reply' } } } });
    }
    const response = await inner(input, init);
    if (!String(input).endsWith('/reply')) return response;
    return Response.json({ outbox: entry(), machine: MACBOOK }, { status: 202 });
  }) as typeof fetch;
  const el = await replyHeld(words);
  act(() => draw([entry()]));
  await settle();
  // The stream's outbox frame arrived first. The whole list now has no waiting
  // writes or notices. The read of the linked thread is still on the wire.
  act(() => draw([]));
  await act(async () => void (await new Promise(done => setTimeout(done, 5500))));
  expect(el.querySelector('article[data-sending] .ib-body')?.textContent).toContain(words);
}, 12_000);

test.skipIf(!hasDom)('back in a linked computer\'s thread while it still answers the Send: the Send is on its way there too, so it cannot go twice', async () => {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = inner(input, init);
    if (String(input).endsWith('/reply')) await new Promise(() => {});
    return response;
  }) as typeof fetch;
  const words = 'Ship the ledger fix.';
  await replyHeld(words);
  // The held writes list it as soon as it is asked for, before its answer.
  const entry = { ...held(replyKey, 'sending'), route: `messages/${M1}/reply`, words, thread: M1 };
  act(() => draw([entry]));
  await settle();
  const el = await closeAndOpen([entry]);
  await act(async () => ([...el.querySelectorAll('section.ib-pane .ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement | undefined)?.click());
  await settle();
  const field = el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea');
  // Reply now opens a fresh editor during a Send. Pressing it empty must
  // never submit the words the earlier Send already carries.
  expect(field?.value).toBe('');
  await act(async () => el.querySelector<HTMLButtonElement>('[data-reply-send]')?.click());
  await settle();
  expect(el.querySelectorAll('article[data-sending]')).toHaveLength(1);
  expect(replies).toBe(1);
});
