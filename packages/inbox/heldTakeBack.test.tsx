/**
 * Take back and a hand-off's Undo on a linked computer's thread, held for it (`202`, "Sending to Laptop: this applies
 * once Laptop confirms."). Before, a held Take back said "It was not taken back. Try again." for a write that had not
 * failed.
 *
 * Failures to catch: the held sentence drawn red; Take back or Undo pressable again while it is on its way (a second
 * write); once Laptop took it, the reply not taken back (or the hand-off not undone), or done twice; a Take back that
 * lands late replacing words the person typed in the reply box meanwhile, or files they attached there; one landing
 * in the same frame as another thread is shown filling that thread's box; a refusal there not said, or the button
 * left busy after it.
 *
 * Driven through ThreadPane (the thread on Laptop, with the window's outbox); fetch is stubbed, no Inbox server.
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView } from './api';
import type { RecipientConnection } from './deliveryLine';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { threadOutbox } from './machines';
import { lateTakenBack } from './takeBack';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { replyDraftUnsaved, resetReplyDraftPageForTests } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}Q`;
const PROJECT: InboxProject = { id: 'prj_far', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-11-20T09:00:00.000Z' };
const ASKED = 'msg_01KHELDTAKEBACK000000001';
const REPLY = 'msg_01KHELDTAKEBACK000000002';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const REFUSED = 'Not delivered: That is gone on Laptop.';
const TAKEN = 'Yes: also bump the version.';
const LAPTOP = { id: LAPTOP_ID, name: 'Laptop', self: false, state: 'online', since: '2026-11-20T10:00:00.000Z', reason: null, version: '0.29.7', address: null, both_ways: true, waiting: 0, message_deletions: true, marks: ['take-back'] } as unknown as MachineView;

function threadOf(reply: Partial<InboxMessageWire> = {}): InboxThread {
  const asked: InboxMessageWire = { id: ASKED, project_id: PROJECT.id, thread_id: ASKED, reply_to: null, author: { kind: 'agent', host: 'claude-code', name: 'Claude Code', session: 'ses_a' }, subject: 'Harbor client', body: 'Moved the retry into the harbor client. Anything else?', created_at: '2026-11-20T10:15:00.000Z', resolved_at: null, idempotency_key: null, wakes: true };
  const answer: InboxMessageWire = { id: REPLY, project_id: PROJECT.id, thread_id: ASKED, reply_to: ASKED, author: { kind: 'person' }, subject: null, body: TAKEN, created_at: '2026-11-20T10:20:00.000Z', resolved_at: null, idempotency_key: 'k0', ...reply };
  return { thread_id: ASKED, project: PROJECT, subject: asked.subject, thread_name: null, resolved_at: null, messages: [asked, answer] };
}

const entry = (key: string, state: OutboxView['state'], route: string, answer: unknown = {}): OutboxView => ({
  key, machine: LAPTOP_ID, route, thread: ASKED, state,
  queued_at: '2026-11-20T10:50:00.000Z',
  settled_at: state === 'queued' ? null : '2026-11-20T11:00:00.000Z',
  status: state === 'refused' ? 409 : state === 'delivered' ? 200 : null,
  answer: state === 'refused' ? { error: 'That is gone on Laptop.' } : state === 'delivered' ? answer : null,
  notice: state === 'refused' ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
  dismissed: false,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: string[] = [];
let heldRoutes = new Map<string, string>();
/** Routes answered with a real failure: the end of the path, and the server's words. */
let failRoutes = new Map<string, string>();
/** What a Send's reply answers with (a hand-off's reply, for its toast), when set. */
let replyAnswer: InboxMessageWire | null = null;
let toasts: { onUndo?: () => void }[] = [];
let connection: RecipientConnection | undefined;
/** The reply box's draft saves answered "cannot be reached" (its changes stay this window's). */
let draftDown = false;
/** What a read of the reply draft answers (the draft Laptop holds once it took the take-back), when set. */
let farDraft: typeof DRAFT | null = null;
const DRAFT = { v: 1, thread_id: ASKED, body: TAKEN, created_at: '2026-11-20T10:30:00.000Z', updated_at: '2026-11-20T10:30:00.000Z' };

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  rememberMachine([ASKED, REPLY], LAPTOP_ID);
  posts = [];
  heldRoutes = new Map();
  failRoutes = new Map();
  replyAnswer = null;
  draftDown = false;
  farDraft = null;
  toasts = [];
  connection = { busy: true, idle_since: null, send_now: true, waits: { [REPLY]: { since: new Date(Date.now() - 4 * 60_000).toISOString(), auto_since: null } } } as RecipientConnection;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posts.push(path);
      if (draftDown && path.endsWith('/draft')) return Response.json({ error: 'Laptop cannot be reached now.', code: 'machine_offline' }, { status: 503 });
      for (const [end, words] of failRoutes) if (path.endsWith(end)) return Response.json({ error: words, code: 'conflict' }, { status: 409 });
      if (replyAnswer && path.endsWith('/reply')) return Response.json({ reply: replyAnswer });
      for (const [end, key] of heldRoutes) if (path.endsWith(end)) return Response.json({ outbox: entry(key, 'queued', end.replace(/^\//, '')), machine: LAPTOP }, { status: 202 });
      if (path.endsWith('/draft')) return Response.json({ draft: { ...DRAFT, body: String(JSON.parse(String(init.body)).body ?? ''), updated_at: new Date().toISOString() } });
      return Response.json({ message: {} });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) {
      const asked = new URL(path, 'http://inbox.test').searchParams.get('asker');
      return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [], ...(asked ? { asker: { session: asked, live: true, ...(connection ? { connection } : {}) } } : {}) });
    }
    if (farDraft && new URL(path, 'http://inbox.test').pathname.endsWith('/draft')) return Response.json({ draft: farDraft });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  // A box whose saves never landed (draftDown) leaves its changes in the page's draft store: not the next test's.
  if (draftDown) resetReplyDraftPageForTests();
  document.body.replaceChildren();
  globalThis.fetch = savedFetch;
  resetMachineRoutes();
});

const settle = (ms = 20) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

let thread = threadOf();
let outbox: ReadonlyMap<string, OutboxView> = new Map();
let changed = 0;
/** The thread's re-read fails (the list read is refused). */
let changedFails = false;
const draw = () => (
  <div className="pn-inbox">
    <ThreadPane thread={thread} machine={LAPTOP} outbox={threadOutbox(outbox, thread)} outboxAll={outbox} sent={{ at: '2026-11-20T10:20:00.000Z', checked_at: null }} onQuestions={() => {}} onChanged={async () => { changed += 1; if (changedFails) throw new Error('offline'); }} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} onToast={(next) => void (next && toasts.push(next))} />
  </div>
);
async function mount(value = threadOf()) {
  thread = value;
  outbox = new Map();
  changed = 0;
  changedFails = false;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(draw());
  });
  await settle();
  await settle();
}
const redraw = async () => {
  await act(async () => root!.render(draw()));
  await settle();
  await settle();
};
const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  await settle();
  await settle();
};
const having = (selector: string, words: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent?.includes(words));
const errorWith = (words: string) => having('.ib-error, [role="alert"]', words).length;
const statusWith = (words: string) => having('.ib-delivered[data-outbox-line]', words).filter((el) => !el.closest('.ib-error, [role="alert"]')).length;
const postsTo = (end: string) => posts.filter((p) => p.endsWith(end)).length;
const box = () => document.querySelector<HTMLTextAreaElement>('textarea:not([data-question-other])');
async function typeInBox(words: string) {
  if (!box()) {
    const open = [...document.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => /^(Reply|Edit draft)$/.test(b.textContent?.trim() ?? ''))!;
    await act(async () => open.click());
    await settle();
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box()!, words);
    box()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

// ---- Take back -----------------------------------------------------------------------------------------------------

test.skipIf(!hasDom)('Take back, held: a status (not "It was not taken back"), Take back busy so a second press sends nothing; once Laptop took it, taken back once', async () => {
  heldRoutes.set('/take-back', 'kt');
  await mount();
  await click('[data-take-back]');
  expect(postsTo('/take-back')).toBe(1);
  expect(!!document.querySelector('[data-take-back-line]')).toBe(false);
  expect(errorWith(SENDING)).toBe(0);
  expect(errorWith('It was not taken back')).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(document.querySelector<HTMLButtonElement>('[data-take-back]')!.disabled).toBe(true);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-take-back]')!.click());
  await settle();
  expect(postsTo('/take-back')).toBe(1);

  const before = changed;
  outbox = new Map([['kt', entry('kt', 'delivered', `messages/${REPLY}/take-back`, { message: {}, draft: DRAFT, compose: null })]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(box()?.value).toBe(TAKEN);
  expect(document.querySelector('[data-take-back-note]')?.textContent).toContain('Taken back.');
  expect(changed).toBe(before + 1);
  outbox = new Map(outbox);
  await redraw();
  expect(changed).toBe(before + 1);
});

test.skipIf(!hasDom)('a held Take back that lands after the person typed in the reply box: their words stay, after the taken-back ones', async () => {
  heldRoutes.set('/take-back', 'kt');
  await mount();
  await click('[data-take-back]');
  expect(statusWith(SENDING)).toBe(1);
  await typeInBox('Also the changelog.');
  outbox = new Map([['kt', entry('kt', 'delivered', `messages/${REPLY}/take-back`, { message: {}, draft: DRAFT, compose: null })]]);
  await redraw();
  expect(box()?.value).toBe(`${TAKEN}\n\nAlso the changelog.`);
});

test.skipIf(!hasDom)("a held Take back that lands after the box's save reached Laptop first: Laptop's draft already holds the words typed meanwhile, shown once", async () => {
  heldRoutes.set('/take-back', 'kt');
  await mount();
  await click('[data-take-back]');
  await typeInBox('Also the README.');
  // Laptop joined the taken-back words with the draft it held (inbox-take-back.ts), which had the words typed since.
  farDraft = { ...DRAFT, body: `${TAKEN}\n\nAlso the README.`, updated_at: '2026-11-20T11:00:00.000Z' };
  outbox = new Map([['kt', entry('kt', 'delivered', `messages/${REPLY}/take-back`, { message: {}, draft: farDraft, compose: null })]]);
  await redraw();
  expect(box()?.value).toBe(`${TAKEN}\n\nAlso the README.`);
});

test.skipIf(!hasDom)('a held Take back that lands first, words in the box at the press that Laptop never got and nothing typed since: those words stay, after the taken-back ones', async () => {
  heldRoutes.set('/take-back', 'kt');
  await mount();
  await typeInBox('Draft words.');
  await click('[data-take-back]');
  expect(statusWith(SENDING)).toBe(1);
  farDraft = { ...DRAFT, updated_at: '2026-11-20T11:00:00.000Z' };
  outbox = new Map([['kt', entry('kt', 'delivered', `messages/${REPLY}/take-back`, { message: {}, draft: farDraft, compose: null })]]);
  await redraw();
  expect(box()?.value).toBe(`${TAKEN}\n\nDraft words.`);
});

test('lateTakenBack: the taken-back words and the box\'s words once each, whichever reached Laptop first', () => {
  const T = 'Yes: also bump the version.';
  // Laptop held no draft: the taken-back words, then the box's.
  expect(lateTakenBack(T, '', 'A')).toBe(`${T}\n\nA`);
  expect(lateTakenBack(T, 'A', 'A')).toBe(`${T}\n\nA`);
  // Laptop held the box's words of the press: they are not repeated, and what was typed since replaces them.
  expect(lateTakenBack(`${T}\n\nA`, 'A', 'A')).toBe(`${T}\n\nA`);
  expect(lateTakenBack(`${T}\n\nA`, 'A', 'A, B')).toBe(`${T}\n\nA, B`);
  expect(lateTakenBack(`${T}\n\nAbc`, 'Abc', 'Xyz')).toBe(`${T}\n\nXyz`);
  // Laptop held the words typed since (their save landed first), or the start of them (the person typed on).
  expect(lateTakenBack(`${T}\n\nA`, '', 'A')).toBe(`${T}\n\nA`);
  expect(lateTakenBack(`${T}\n\nA\n`, 'B', 'A\n')).toBe(`${T}\n\nA\n`);
  expect(lateTakenBack(`${T}\n\nA`, '', 'A\n')).toBe(`${T}\n\nA\n`);
  expect(lateTakenBack(`${T}\n\nA\n`, '', 'A')).toBe(`${T}\n\nA`);
  expect(lateTakenBack(`${T}\n\nAlso`, '', 'Also the changelog.')).toBe(`${T}\n\nAlso the changelog.`);
  expect(lateTakenBack(`P1\n\nP2\n\nA`, '', 'A')).toBe('P1\n\nP2\n\nA');
  // Only the server's join counts: words that merely end the same are both kept.
  expect(lateTakenBack('Ship BA', '', 'A')).toBe('Ship BA\n\nA');
  expect(lateTakenBack('Ship BA', 'A', 'A')).toBe('Ship BA\n\nA');
  expect(lateTakenBack('Ship BA', 'A', 'AC')).toBe('Ship BA\n\nAC');
  expect(lateTakenBack('Ship BA', 'BA', 'Xyz')).toBe('Ship BA\n\nXyz');
  // Nothing in the box: the draft as Laptop has it.
  expect(lateTakenBack(T, '', '')).toBe(T);
  expect(lateTakenBack(`${T}\n\nA`, 'A', '  ')).toBe(`${T}\n\nA`);
  // No taken-back words of its own (Laptop's draft is the kept one alone).
  expect(lateTakenBack('', '', 'A')).toBe('A');
  expect(lateTakenBack('A', 'A', 'A, B')).toBe('A, B');
  expect(lateTakenBack('A', '', 'A')).toBe('A');
  // The box holds the whole draft Laptop has: once.
  expect(lateTakenBack(`${T}\n\nA`, '', `${T}\n\nA`)).toBe(`${T}\n\nA`);
});

test.skipIf(!hasDom)('Take back refused on Laptop: said once (by the thread line for it), the reply stays, Take back usable again', async () => {
  heldRoutes.set('/take-back', 'kt');
  await mount();
  await click('[data-take-back]');
  outbox = new Map([['kt', entry('kt', 'refused', `messages/${REPLY}/take-back`)]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
  expect(errorWith('It was not taken back')).toBe(0);
  // Said once, by the thread's own "Not delivered … · Dismiss" line for that write (as Send now's refusal is).
  expect(having('.ib-error, .ib-delivered', REFUSED).length).toBe(1);
  expect(document.querySelector('[data-outbox="kt"][data-outbox-state="refused"]')?.textContent).toContain(REFUSED);
  expect(!!document.querySelector('[data-take-back-note]')).toBe(false);
  expect(document.querySelector<HTMLButtonElement>('[data-take-back]')!.disabled).toBe(false);
});

// The owner's report (2026-12-10): Laptop's agent already had the reply. The window said "Not delivered: The agent
// already has this message." in red and kept its old "Sending…" line. Now: no failure, the reply's own line says why,
// and the thread is read again so its delivery line settles.
test.skipIf(!hasDom)('Take back refused on Laptop because its agent already has the reply: never "Not delivered", the thread read again', async () => {
  heldRoutes.set('/take-back', 'kt');
  await mount();
  await click('[data-take-back]');
  const before = changed;
  const refused = entry('kt', 'refused', `messages/${REPLY}/take-back`);
  outbox = new Map([['kt', { ...refused, answer: { error: 'The agent already has this message.', code: 'agent_has_it', by: 'delivered' } }]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(having('.ib-error, .ib-delivered, [role="alert"]', 'Not delivered').length).toBe(0);
  expect(document.querySelector('[data-take-back-line]')?.textContent).toBe("Claude Code already has this message, so it can't be taken back. Reply below to change it.");
  expect(changed).toBe(before + 1);
  expect(document.querySelector<HTMLButtonElement>('[data-take-back]')!.disabled).toBe(false);
});

test.skipIf(!hasDom)('Take back, Laptop never answers: the status stays and the reply box still opens for words; the pane gone before the answer acts on nothing', async () => {
  heldRoutes.set('/take-back', 'kt');
  await mount();
  await click('[data-take-back]');
  outbox = new Map([['kt', entry('kt', 'queued', `messages/${REPLY}/take-back`)]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(1);
  await typeInBox('Still here.');
  expect(box()?.value).toBe('Still here.');
  await act(async () => root!.render(<div className="pn-inbox" />));
  outbox = new Map([['kt', entry('kt', 'delivered', `messages/${REPLY}/take-back`, { message: {}, draft: DRAFT, compose: null })]]);
  await act(async () => root!.render(<div className="pn-inbox" />));
  await settle();
  expect(postsTo('/take-back')).toBe(1);
});

/** An upload as XHR sends it (api.ts uploadFile): answered at once with the file as an upload. */
class FakeXhr {
  status = 0;
  responseText = '';
  upload: { onprogress?: (event: ProgressEvent) => void } = {};
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open() {}
  setRequestHeader() {}
  abort() {}
  send(file: File) {
    setTimeout(() => {
      this.status = 200;
      this.responseText = JSON.stringify({ upload: { upload_id: 'upl_chart', name: file.name, size: file.size, kind: 'image', sha256: 'c'.repeat(64), created_at: '2026-11-20T10:40:00.000Z', media_type: 'image/png' } });
      this.onload?.();
    }, 5);
  }
}
const tiles = () => [...document.querySelectorAll<HTMLElement>('.ib-rbox [data-reply-files] [data-compose-file]')].map((t) => t.getAttribute('data-compose-file-name'));

test.skipIf(!hasDom)('a held Take back that lands after the person attached a file to the reply box: the file stays, beside the taken-back words', async () => {
  const savedXhr = (globalThis as Record<string, unknown>).XMLHttpRequest;
  (globalThis as Record<string, unknown>).XMLHttpRequest = FakeXhr;
  try {
    heldRoutes.set('/take-back', 'kt');
    await mount();
    await click('[data-take-back]');
    expect(statusWith(SENDING)).toBe(1);
    // The box's own saves do not land meanwhile (its change is still this window's, as on a computer that sleeps).
    draftDown = true;
    await typeInBox('');
    const input = document.querySelector<HTMLInputElement>('.ib-rbox input[type="file"][data-reply-attach]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([Uint8Array.from([137, 80, 78, 71])], 'chart.png', { type: 'image/png' })] });
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })));
    await settle(80);
    await settle();
    expect(tiles()).toEqual(['chart.png']);
    // The taken-back reply carried a file of its own: both are in the box, once each.
    const notes = { upload_id: 'upl_notes', name: 'notes.txt', size: 4, kind: 'text', sha256: 'd'.repeat(64), created_at: '2026-11-20T10:20:00.000Z' };
    outbox = new Map([['kt', entry('kt', 'delivered', `messages/${REPLY}/take-back`, { message: {}, draft: { ...DRAFT, files: [notes] }, compose: null })]]);
    await redraw();
    expect(box()?.value).toBe(TAKEN);
    expect(tiles().sort()).toEqual(['chart.png', 'notes.txt']);
  } finally {
    (globalThis as Record<string, unknown>).XMLHttpRequest = savedXhr;
  }
});

test.skipIf(!hasDom)("another thread shown in the same frame as a held Take back lands: the last thread's draft is not put in this thread's reply box", async () => {
  const OTHER = 'msg_01KHELDTAKEBACK0000000B1';
  const other: InboxThread = { ...threadOf(), thread_id: OTHER, messages: threadOf().messages.map((m, at) => ({ ...m, id: `${m.id.slice(0, -2)}B${at}`, thread_id: OTHER, reply_to: m.reply_to ? OTHER : null })) };
  rememberMachine([OTHER, ...other.messages.map((m) => m.id)], LAPTOP_ID);
  heldRoutes.set('/take-back', 'kt');
  await mount();
  await click('[data-take-back]');
  expect(statusWith(SENDING)).toBe(1);
  // One render: the pane shows the other thread, and the window's outbox says Laptop took the take-back.
  const before = changed;
  thread = other;
  outbox = new Map([['kt', entry('kt', 'delivered', `messages/${REPLY}/take-back`, { message: {}, draft: DRAFT, compose: null })]]);
  await redraw();
  await settle(60);
  expect(box()?.value ?? '').not.toContain(TAKEN);
  expect(!!document.querySelector('[data-take-back-note]')).toBe(false);
  expect(changed).toBe(before);
});

const disabled = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.disabled;

test.skipIf(!hasDom)("a reply's Take back held: its Send now busy too (a press sends nothing), both usable again once Laptop took it", async () => {
  heldRoutes.set('/take-back', 'kt');
  await mount();
  expect(disabled('[data-send-now]')).toBe(false);
  await click('[data-take-back]');
  expect(statusWith(SENDING)).toBe(1);
  expect(disabled('[data-send-now]')).toBe(true);
  await click('[data-send-now]');
  expect(postsTo('/send-now')).toBe(0);
  outbox = new Map([['kt', entry('kt', 'delivered', `messages/${REPLY}/take-back`, { message: {}, draft: DRAFT, compose: null })]]);
  await redraw();
  expect(disabled('[data-send-now]')).toBe(false);
  expect(disabled('[data-take-back]')).toBe(false);
});

test.skipIf(!hasDom)("a reply's Send now held: its Take back busy too (a press sends nothing), both usable again once Laptop took it", async () => {
  heldRoutes.set('/send-now', 'ks');
  await mount();
  await click('[data-send-now]');
  expect(postsTo('/send-now')).toBe(1);
  expect(disabled('[data-take-back]')).toBe(true);
  expect(disabled('[data-send-now]')).toBe(true);
  await click('[data-take-back]');
  expect(postsTo('/take-back')).toBe(0);
  outbox = new Map([['ks', entry('ks', 'delivered', `messages/${REPLY}/send-now`, {})]]);
  await redraw();
  expect(disabled('[data-take-back]')).toBe(false);
  expect(disabled('[data-send-now]')).toBe(false);
});

// A held Send now that Laptop refused because its session already took the reply: no "Not delivered", the thread read
// again; when that read fails too, the refusal's own words, never nothing.
test.skipIf(!hasDom)('Send now refused on Laptop because it was already delivered: read again; that read failing, its words', async () => {
  for (const fails of [false, true]) {
    heldRoutes.set('/send-now', 'ks');
    await mount();
    changedFails = fails;
    await click('[data-send-now]');
    const before = changed;
    const refused = entry('ks', 'refused', `messages/${REPLY}/send-now`);
    outbox = new Map([['ks', { ...refused, answer: { error: 'That session already took this.', code: 'already_delivered' } }]]);
    await redraw();
    expect(changed).toBe(before + 1);
    expect(having('.ib-error, .ib-delivered, [role="alert"]', 'Not delivered').length).toBe(0);
    expect(errorWith('That session already took this')).toBe(fails ? 1 : 0);
    act(() => root?.unmount());
    host?.remove();
  }
});

// ---- A hand-off's Undo ---------------------------------------------------------------------------------------------

const handedOff = () => threadOf({ to: { host: 'claude-code', session: 'ses_b' }, handoff: { from: { host: 'claude-code', session: 'ses_a' }, label: 'Harbor worker', at: '2026-11-20T10:20:00.000Z', settled_at: null } } as Partial<InboxMessageWire>);

test.skipIf(!hasDom)("a hand-off's Undo, held: a status in its line (not red), Undo busy so a second press sends nothing; once Laptop took it, undone once", async () => {
  heldRoutes.set('/handoff/undo', 'ku');
  connection = undefined;
  await mount(handedOff());
  expect(!!document.querySelector('[data-handoff-undo]')).toBe(true);
  await click('[data-handoff-undo]');
  expect(postsTo('/handoff/undo')).toBe(1);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(document.querySelector<HTMLButtonElement>('[data-handoff-undo]')!.disabled).toBe(true);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-handoff-undo]')!.click());
  await settle();
  expect(postsTo('/handoff/undo')).toBe(1);

  const before = changed;
  outbox = new Map([['ku', entry('ku', 'delivered', `messages/${REPLY}/handoff/undo`, { message: {} })]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(changed).toBe(before + 1);
  expect(document.querySelector('[role="status"]:not([data-held-live])')?.textContent ?? '').not.toContain(SENDING);
  outbox = new Map(outbox);
  await redraw();
  expect(changed).toBe(before + 1);
});

test.skipIf(!hasDom)("a hand-off's Undo refused on Laptop: said once (by the thread line for it), Undo usable again", async () => {
  heldRoutes.set('/handoff/undo', 'ku');
  connection = undefined;
  await mount(handedOff());
  await click('[data-handoff-undo]');
  outbox = new Map([['ku', entry('ku', 'refused', `messages/${REPLY}/handoff/undo`)]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
  expect(having('.ib-error, .ib-delivered', REFUSED).length).toBe(1);
  expect(document.querySelector('[data-outbox="ku"][data-outbox-state="refused"]')?.textContent).toContain(REFUSED);
  expect(document.querySelector<HTMLButtonElement>('[data-handoff-undo]')!.disabled).toBe(false);
});

test.skipIf(!hasDom)("a hand-off's Undo that fails for real: its words in red, as before, and Undo usable again", async () => {
  failRoutes.set('/handoff/undo', 'The hand-off can no longer be taken back.');
  connection = undefined;
  await mount(handedOff());
  await click('[data-handoff-undo]');
  expect(statusWith('The hand-off can no longer')).toBe(0);
  expect(errorWith('The hand-off can no longer be taken back.')).toBe(1);
  expect(document.querySelector<HTMLButtonElement>('[data-handoff-undo]')!.disabled).toBe(false);
});

test.skipIf(!hasDom)("a hand-off's Undo held, then the pane gone: Laptop's answer later acts on nothing and throws nothing", async () => {
  heldRoutes.set('/handoff/undo', 'ku');
  connection = undefined;
  await mount(handedOff());
  await click('[data-handoff-undo]');
  const before = changed;
  await act(async () => root!.render(<div className="pn-inbox" />));
  outbox = new Map([['ku', entry('ku', 'delivered', `messages/${REPLY}/handoff/undo`, { message: {} })]]);
  await act(async () => root!.render(<div className="pn-inbox" />));
  await settle();
  expect(changed).toBe(before);
  expect(postsTo('/handoff/undo')).toBe(1);
});

test.skipIf(!hasDom)("the hand-off toast's Undo, held: one take-back however often it is pressed, its status in the hand-off's line, undone once Laptop took it", async () => {
  connection = undefined;
  await mount();
  replyAnswer = handedOff().messages[1]!;
  await typeInBox('Over to the harbor worker.');
  await click('.ib-rbox [data-reply-send]');
  const toast = toasts.find((one) => one.onUndo);
  expect(!!toast).toBe(true);
  heldRoutes.set('/handoff/undo', 'ku');
  thread = handedOff();
  await redraw();
  await act(async () => toast!.onUndo!());
  await settle();
  await act(async () => toast!.onUndo!());
  await settle();
  expect(postsTo('/handoff/undo')).toBe(1);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(document.querySelector<HTMLButtonElement>('[data-handoff-undo]')!.disabled).toBe(true);
  const before = changed;
  outbox = new Map([['ku', entry('ku', 'delivered', `messages/${REPLY}/handoff/undo`, { message: {} })]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(changed).toBe(before + 1);
  expect(postsTo('/handoff/undo')).toBe(1);
});
