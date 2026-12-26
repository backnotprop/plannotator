import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxMessageWire, InboxProject, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import type { RecipientConnection } from './deliveryLine';
import { setLinkedMachines } from './inboxUrl';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { replyDraftUnsaved } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-10-16T10:00:00.000Z' };
const ASKED = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';
const REPLY = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMC';

function thread(options: { wakes?: boolean; asked?: Partial<InboxMessageWire>; reply?: Partial<InboxMessageWire> } = {}): InboxThread {
  const asked: InboxMessageWire = {
    id: ASKED,
    project_id: PROJECT.id,
    thread_id: ASKED,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', name: 'Claude Code', session: 'ses_a' },
    subject: 'Shipped the migration',
    subject_question: null,
    body: 'Shipped the migration. Anything else?',
    created_at: '2026-10-16T17:00:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    ...(options.wakes === false ? {} : { wakes: true }),
    ...options.asked,
  };
  const reply: InboxMessageWire = {
    id: REPLY,
    project_id: PROJECT.id,
    thread_id: ASKED,
    reply_to: ASKED,
    author: { kind: 'person' },
    subject: null,
    body: 'Yes: also bump the version.',
    created_at: '2026-10-16T17:05:00.000Z',
    resolved_at: null,
    idempotency_key: 'k1',
    ...options.reply,
  };
  return { thread_id: ASKED, project: PROJECT, subject: asked.subject, thread_name: null, resolved_at: null, messages: [asked, reply] };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let connection: RecipientConnection | null | undefined;
let takeBackAnswer: () => Response = () => Response.json({});
let replyHeld: Promise<void> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  connection = undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      if (path.endsWith('/take-back')) return takeBackAnswer();
      if (path.endsWith('/draft')) {
        const body = String(JSON.parse(String(init.body)).body ?? '');
        return Response.json({ draft: { ...DRAFT, body, updated_at: new Date().toISOString() } });
      }
      if (path.endsWith('/reply') && replyHeld) {
        await replyHeld;
        return Response.json({ error: 'Not taken for the test.', code: 'refused' }, { status: 409 });
      }
      return Response.json({ message: {} });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) {
      const asked = new URL(path, 'http://inbox.test').searchParams.get('asker');
      return Response.json({
        serverSession: 's',
        home: '/home/me',
        project: PROJECT,
        sessions: [],
        ...(asked ? { asker: { session: asked, live: true, ...(connection === undefined ? {} : { connection }) } } : {}),
      });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  // The box's last save (sent as it unmounts) is answered by this test's fetch: one failing on the real fetch would
  // be kept for the thread as not saved and show in the next test's box.
  for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const left = replyDraftUnsaved();
  globalThis.fetch = savedFetch;
  if (left) throw new Error('the test left a reply draft save on its way, or words not saved');
});

async function settle() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const SENT = { at: '2026-10-16T17:05:00.000Z', checked_at: null };
const pane = (value: InboxThread, sent: { at: string; checked_at: string | null } | null, onChanged: () => Promise<void> = async () => {}) => (
  <div className="pn-inbox">
    <ThreadPane
      thread={value}
      sent={sent}
      onQuestions={() => {}}
      onChanged={onChanged}
      onClose={() => {}}
      file={null}
      onOpenFile={() => {}}
      onOpenGuide={() => {}}
    />
  </div>
);

async function render(value: InboxThread, sent: { at: string; checked_at: string | null } | null = SENT, onChanged?: () => Promise<void>) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(pane(value, sent, onChanged));
  });
  await settle();
  return host;
}

async function redraw(value: InboxThread) {
  act(() => root!.render(pane(value, SENT)));
  await settle();
}

const DRAFT = { v: 1, thread_id: ASKED, body: 'Yes: also bump the version.', created_at: '2026-10-16T17:08:00.000Z', updated_at: '2026-10-16T17:08:00.000Z' };
const working = (): RecipientConnection => ({ busy: true, idle_since: null, send_now: true, waits: { [REPLY]: { since: new Date(Date.now() - 4 * 60_000).toISOString(), auto_since: null } } });
const press = async (el: HTMLElement) => {
  await act(async () => (el.querySelector('[data-take-back]') as HTMLButtonElement).click());
  await settle();
};

test.skipIf(!hasDom)('Take back beside Send now: its words come back into the reply box, with the line that the agent never got it', async () => {
  connection = working();
  takeBackAnswer = () => Response.json({ message: {}, draft: DRAFT, compose: null });
  const el = await render(thread());
  await press(el);
  expect(posted.map((p) => p.path)).toContain(`/api/inbox/messages/${REPLY}/take-back`);
  expect((el.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Yes: also bump the version.');
  expect(el.querySelector('[data-take-back-note]')?.textContent).toBe("Taken back. Claude Code never got it. Send it again when it's ready.");
});

test.skipIf(!hasDom)('too late: one quiet line, the message stays, the box stays shut', async () => {
  connection = working();
  takeBackAnswer = () => Response.json({ error: 'The agent already has this message.', code: 'agent_has_it', by: 'delivered' }, { status: 409 });
  const el = await render(thread());
  await press(el);
  expect(el.querySelector('[data-take-back-line]')?.textContent).toBe("Claude Code already has this message, so it can't be taken back. Reply below to change it.");
  expect(el.querySelector('textarea')).toBeNull();
});

// The owner's report (2026-12-10): after "the agent already has it", the line under the reply still said Sending. The
// refusal says it was delivered, so the thread is read again (the list row and the line then say Delivered).
test.skipIf(!hasDom)('refused because the agent has it, or it was delivered: the thread is read again; any other refusal is not', async () => {
  for (const [answer, reads] of [
    [{ error: 'The agent already has this message.', code: 'agent_has_it', by: 'delivered' }, 1],
    [{ error: 'This message was already delivered.', code: 'already_delivered' }, 1],
    [{ error: 'Only a message of words and files can be taken back.', code: 'cannot_take_back' }, 0],
  ] as const) {
    connection = working();
    takeBackAnswer = () => Response.json(answer, { status: answer.code === 'cannot_take_back' ? 422 : 409 });
    let changed = 0;
    const el = await render(thread(), undefined, async () => void (changed += 1));
    const before = changed;
    await press(el);
    expect(changed - before).toBe(reads);
    act(() => root?.unmount());
    host?.remove();
  }
});

// QA of 0.29.57: the red line stayed under the reply after that computer was back, and after the reply was delivered.
test.skipIf(!hasDom)('refused because the agent\'s computer is away: the line goes once that computer is back, or the reply is delivered or taken back', async () => {
  const LAPTOP = `ibx_01K${'0'.repeat(22)}Q`;
  // Another computer with the same name.
  const TWIN = `ibx_01K${'0'.repeat(22)}R`;
  const facts = (id: string, state: string) => ({ id, name: 'Laptop', state, marks: [], list_cursor: 1 });
  const hear = async (laptop: string, twin = 'online') => {
    await act(async () => setLinkedMachines([facts(LAPTOP, laptop), facts(TWIN, twin)]));
    await settle();
  };
  const line = () => host?.querySelector('[data-take-back-line]')?.textContent ?? null;
  const words = 'Laptop cannot be reached now.';
  const refused = async (state: string, machine = LAPTOP) => {
    if (root) act(() => root?.unmount());
    host?.remove();
    connection = working();
    takeBackAnswer = () => Response.json({ error: words, code: 'cannot_take_back', ...(machine ? { machine } : {}) }, { status: 422 });
    await hear(state);
    await press(await render(thread()));
    expect(line()).toBe(words);
  };
  try {
    await refused('offline');
    await hear('connecting', 'offline');
    await hear('connecting', 'online');
    expect(line()).toBe(words);
    await hear('online');
    expect(line()).toBeNull();
    expect(host!.querySelector<HTMLButtonElement>('[data-take-back]')!.disabled).toBe(false);

    // Refused before this window heard that the computer went away.
    await refused('online');
    await hear('offline');
    expect(line()).toBe(words);
    await hear('online');
    expect(line()).toBeNull();

    for (const reply of [
      { delivery: { state: 'delivered', host: 'claude-code', session: 'ses_a', at: '2026-10-16T17:07:00.000Z' } },
      { taken_back_at: '2026-10-16T17:07:00.000Z' },
    ] as Partial<InboxMessageWire>[]) {
      // An Inbox that does not name the computer: only the reply's own change ends the line.
      await refused('offline', reply.delivery ? LAPTOP : '');
      if (!reply.delivery) await hear('online');
      expect(line()).toBe(words);
      await redraw(thread({ reply }));
      expect(line()).toBeNull();
    }
  } finally {
    setLinkedMachines([]);
  }
});

test.skipIf(!hasDom)('not offered once the agent has it: delivered, or handed to its queue', async () => {
  connection = { ...working(), handed: [REPLY] };
  let el = await render(thread());
  expect(el.querySelector('[data-take-back]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  connection = working();
  el = await render(thread({ reply: { delivery: { state: 'delivered', host: 'claude-code', session: 'ses_a', at: '2026-10-16T17:07:00.000Z' } } }), { at: '2026-10-16T17:05:00.000Z', checked_at: '2026-10-16T17:07:00.000Z' });
  expect(el.querySelector('[data-take-back]')).toBeNull();
});

test.skipIf(!hasDom)('no Take back while a Send of this thread is on its way: what it drew is not a message yet', async () => {
  connection = working();
  const el = await render(thread());
  expect(el.querySelector('[data-take-back]')).not.toBeNull();
  let release = () => {};
  replyHeld = new Promise<void>((done) => (release = done));
  const reply = [...el.querySelectorAll('.ib-pfoot button')].find((b) => /^(Reply|Edit draft)$/.test(b.textContent?.trim() ?? '')) as HTMLButtonElement;
  await act(async () => reply.click());
  await settle();
  const box = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(box, 'One more thing.');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  await act(async () => (el.querySelector('[data-reply-send]') as HTMLButtonElement).click());
  for (let i = 0; i < 40 && !posted.some((p) => p.path.endsWith('/reply')); i++) await settle();
  expect(posted.some((p) => p.path.endsWith('/reply'))).toBe(true);
  expect(el.querySelector('[data-take-back]')).toBeNull();
  release();
  replyHeld = null;
  for (let i = 0; i < 40 && el.querySelector('[data-take-back]') === null; i++) await settle();
  expect(el.querySelector('[data-take-back]')).not.toBeNull();
});

const ASK = ':::question\nShip it today?\n\n- [ ] Yes\n- [ ] No\n:::';
const answeredBy = (reply: string): Partial<InboxMessageWire> => ({
  body: ASK,
  questions: parseInboxQuestionBlocks(ASK).map(
    (q) =>
      ({
        key: q.key, position: q.position, kind: q.kind, prompt: q.prompt, context: q.parsed.context, choices: q.parsed.choices, recommendation: q.parsed.recommendation,
        suggested_text: q.parsed.suggested_text, stopped: q.stopped, holds_up: q.holds_up, asked_by_agent_id: 'ses_a', orphaned: false, state: 'sent',
        answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['Yes'] }, revision: 1, sent_revision: 1, picked_by: null, picked_at: null,
        sent_reply_id: reply, message_id: ASKED, superseded_by: null,
      }) as InboxQuestion,
  ),
});

/** Base UI opens a menu on the pointer's press, as a person's click does. */
async function pressMenu(button: HTMLElement) {
  await act(async () => {
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    button.click();
  });
  await settle();
}

test.skipIf(!hasDom)('offered on a reply that sent answers, no agent has it yet: beside Send now and in its ⋯ menu', async () => {
  connection = working();
  takeBackAnswer = () => Response.json({ message: {}, draft: DRAFT, compose: null });
  const el = await render(thread({ asked: answeredBy(REPLY) }));
  expect(el.querySelectorAll('[data-take-back]').length).toBe(1);
  await pressMenu(document.querySelector<HTMLElement>(`[data-message-more="${REPLY}"]`)!);
  for (let i = 0; i < 20 && !document.querySelector('[data-take-back-item]'); i++) await settle();
  expect(document.querySelector('[data-take-back-item]')).not.toBeNull();
  await press(el);
  expect(posted.map((p) => p.path)).toContain(`/api/inbox/messages/${REPLY}/take-back`);
});

test.skipIf(!hasDom)('a reply that sent comments on files is still not offered', async () => {
  connection = working();
  const el = await render(thread({ reply: { sent_annotations: 1 } }));
  expect(el.querySelectorAll('[data-take-back]').length).toBe(0);
});

test.skipIf(!hasDom)('a refused Take back keeps the words typed in the reply box', async () => {
  connection = working();
  takeBackAnswer = () => Response.json({ error: 'Only a message of words and files can be taken back.', code: 'cannot_take_back' }, { status: 422 });
  const el = await render(thread());
  const reply = [...el.querySelectorAll('.ib-pfoot button')].find((b) => /^(Reply|Edit draft)$/.test(b.textContent?.trim() ?? '')) as HTMLButtonElement;
  await act(async () => reply.click());
  await settle();
  const box = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'One more thing.');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  await press(el);
  expect(posted.map((p) => p.path)).toContain(`/api/inbox/messages/${REPLY}/take-back`);
  expect(el.querySelector('[data-take-back-line]')?.textContent).toBe('Only a message of words and files can be taken back.');
  expect((el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement).value).toBe('One more thing.');
});
