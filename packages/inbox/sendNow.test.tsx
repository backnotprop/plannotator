/**
 * The line under the person's sent reply, and Send now, as the thread draws
 * them from the sessions route's `asker.connection` (the owner's request,
 * 2026-10-16: "It should say this message is queued up or something. And
 * then maybe an option just to send it immediately."). The failures this
 * catches: a reply to a working agent that reads as dropped, a Send now that
 * is offered where nothing can take it, and a press that posts nothing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { RecipientConnection } from './deliveryLine';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-10-16T10:00:00.000Z' };
const ASKED = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';
const REPLY = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMC';

function thread(options: { wakes?: boolean; reply?: Partial<InboxMessageWire> } = {}): InboxThread {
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
let sendNowAnswer: Response | null = null;
/** More of what the sessions route says of the asker (`no_turn`). */
let askerMore: Record<string, unknown> = {};

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  connection = undefined;
  sendNowAnswer = null;
  askerMore = {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      if (path.endsWith('/send-now') && sendNowAnswer) return sendNowAnswer;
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
        ...(asked ? { asker: { session: asked, live: true, ...(connection === undefined ? {} : { connection }), ...askerMore } } : {}),
      });
    }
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
});

async function settle() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function render(value: InboxThread, sent: { at: string; checked_at: string | null } | null = { at: '2026-10-16T17:05:00.000Z', checked_at: null }, onChanged: () => Promise<void> = async () => {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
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
      </div>,
    );
  });
  await settle();
  return host;
}

const line = (el: HTMLElement) => el.querySelector('[data-delivery]') as HTMLElement;

test.skipIf(!hasDom)('Claude Code at work: "Undelivered · … is working" (approval "inbox-busy-agent-reply"), and Send now posts the send-now route for the reply', async () => {
  // The server's clock for the reply on that busy session (`waits`): the line's minutes.
  connection = { busy: true, idle_since: null, send_now: true, waits: { [REPLY]: { since: new Date(Date.now() - 4 * 60_000).toISOString(), auto_since: null } } };
  let changed = 0;
  const el = await render(thread(), undefined, async () => {
    changed += 1;
  });
  expect(line(el).getAttribute('data-delivery')).toBe('queued');
  // How long it waited on the busy session and what happens next.
  expect(line(el).textContent).toMatch(/^Undelivered \d+ min · Claude Code is working · it gets this when its turn ends/);
  const button = el.querySelector('[data-send-now]') as HTMLButtonElement;
  expect(button.textContent).toBe('Send now');
  await act(async () => button.click());
  await settle();
  expect(posted.filter((p) => p.path.endsWith('/send-now')).map((p) => p.path)).toEqual([`/api/inbox/messages/${REPLY}/send-now`]);
  expect(changed).toBe(1);
});

test.skipIf(!hasDom)('a connection that cannot take it mid-turn: queued, no Send now', async () => {
  connection = { busy: true, idle_since: null, send_now: false };
  const el = await render(thread());
  expect(line(el).textContent).toContain('is working');
  expect(el.querySelector('[data-send-now]')).toBeNull();
});

test.skipIf(!hasDom)('idle: "Sending to Claude Code…"; after Send now: "Sending … now…"; delivered: unchanged', async () => {
  connection = { busy: false, idle_since: '2026-10-16T17:04:00.000Z', send_now: true };
  let el = await render(thread());
  expect(line(el).getAttribute('data-delivery')).toBe('sending');
  expect(line(el).querySelector('.ib-dl-text')?.textContent).toBe('Sending to Claude Code…');
  act(() => root?.unmount());
  host?.remove();

  connection = { busy: true, idle_since: null, send_now: true };
  el = await render(thread({ reply: { deliver_now_at: '2026-10-16T17:06:00.000Z' } }));
  expect(line(el).querySelector('.ib-dl-text')?.textContent).toBe('Sending to Claude Code now…');
  expect(el.querySelector('[data-send-now]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();

  el = await render(
    thread({ reply: { delivery: { state: 'delivered', host: 'claude-code', session: 'ses_a', at: '2026-10-16T17:07:00.000Z' } } }),
    { at: '2026-10-16T17:05:00.000Z', checked_at: '2026-10-16T17:07:00.000Z' },
  );
  expect(line(el).getAttribute('data-delivery')).toBe('delivered');
  expect(line(el).textContent).toStartWith('Delivered to Claude Code, ');
});

test.skipIf(!hasDom)('an agent that only reads the thread (no connection polls for it): the truthful wording, no Send now', async () => {
  connection = null;
  const el = await render(thread({ wakes: false }));
  expect(line(el).querySelector('.ib-dl-text')?.textContent).toBe('Saved for Claude Code. It sees it when it next reads this thread.');
  expect(el.querySelector('[data-send-now]')).toBeNull();
});

test.skipIf(!hasDom)('a message sent without the wake mark from a session whose connection polls (the shim inside Claude Code): queued, with Send now', async () => {
  connection = { busy: true, idle_since: null, send_now: true };
  const el = await render(thread({ wakes: false }));
  expect(line(el).getAttribute('data-delivery')).toBe('queued');
  expect(line(el).textContent).toContain('Claude Code is working');
  expect(el.querySelector('[data-send-now]')).not.toBeNull();
});

test.skipIf(!hasDom)("pressed, but the session cannot take it now (its own Ask question holds it): Queued, not Sending now", async () => {
  connection = { busy: true, idle_since: null, send_now: false };
  const el = await render(thread({ reply: { deliver_now_at: '2026-10-16T17:06:00.000Z' } }));
  expect(line(el).getAttribute('data-delivery')).toBe('queued');
  expect(line(el).textContent).toContain('Claude Code is working');
  expect(el.querySelector('[data-send-now]')).toBeNull();
});

test.skipIf(!hasDom)('Send now refused (the connection went away): the reason shows, and the line stays', async () => {
  connection = { busy: true, idle_since: null, send_now: true };
  sendNowAnswer = Response.json({ error: "That session is not connected now; it gets this when it is back.", code: 'send_now_unavailable' }, { status: 409 });
  const el = await render(thread());
  await act(async () => (el.querySelector('[data-send-now]') as HTMLButtonElement).click());
  await settle();
  expect(el.querySelector('[data-send-now-error]')?.textContent).toBe('That session is not connected now; it gets this when it is back.');
  expect(line(el).getAttribute('data-delivery')).toBe('queued');
});

// The owner's report (2026-12-10): an idle session did not take a reply for 36 minutes, and the line said "Sending to
// Claude Code…" the whole time. Past its first minute the line says how long and that the agent has not taken it.
test.skipIf(!hasDom)('an idle session that has not taken the reply for 10 minutes: Undelivered, not Sending; Take back stays; no Send now', async () => {
  const since = (ms: number) => ({ [REPLY]: { since: new Date(Date.now() - ms).toISOString(), auto_since: null } });
  connection = { busy: false, idle_since: '2026-10-16T17:04:00.000Z', send_now: true, waits: since(10 * 60_000) };
  let el = await render(thread());
  expect(line(el).getAttribute('data-delivery')).toBe('queued');
  expect(line(el).textContent).toStartWith('Undelivered 10 min · Claude Code has not taken it yet');
  expect(line(el).textContent).not.toContain('Sending');
  expect(line(el).textContent).not.toContain("can't go in sooner");
  expect(el.querySelector('[data-take-back]')).not.toBeNull();
  expect(el.querySelector('[data-send-now]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();

  // Its first seconds: Sending, as before.
  connection = { busy: false, idle_since: '2026-10-16T17:04:00.000Z', send_now: true, waits: since(20_000) };
  el = await render(thread());
  expect(line(el).getAttribute('data-delivery')).toBe('sending');
  expect(line(el).querySelector('.ib-dl-text')?.textContent).toBe('Sending to Claude Code…');
  expect(el.querySelector('[data-take-back]')).not.toBeNull();
});

// #5897: Claude Code took a reply and started no turn for it, so it went unanswered while it read as delivered.
test.skipIf(!hasDom)('taken with no turn started: "Not delivered", and Try again posts it to that session again', async () => {
  connection = { busy: false, idle_since: '2026-10-16T17:04:00.000Z', send_now: false };
  askerMore = { no_turn: [REPLY] };
  const el = await render(thread());
  expect(line(el).getAttribute('data-delivery')).toBe('undelivered');
  expect(line(el).textContent).toContain('Not delivered: Claude Code took it and no turn started');
  const button = el.querySelector('[data-try-again]') as HTMLButtonElement;
  expect(button.textContent).toBe('Try again');
  await act(async () => button.click());
  await settle();
  expect(posted.filter((p) => p.path.endsWith('/send-now')).map((p) => p.path)).toEqual([`/api/inbox/messages/${REPLY}/send-now`]);
});

/** The reply, never run, with `later` under it, as `GET /api/inbox/threads/:id` serves them: each with its `seq`. */
function lostThread(later: Partial<InboxMessageWire>[], reply: Partial<InboxMessageWire> = {}, lost: string[] | null = ['ses_a']): InboxThread {
  const value = thread({ reply });
  const [asked, sent] = value.messages as [InboxMessageWire, InboxMessageWire];
  const under = later.map((one, i) => ({ ...asked, id: `msg_01M4XXVG0ZCPSD10B1KPG7DPN${i}`, body: `Later ${i}.`, created_at: '2026-10-16T17:09:00.000Z', reply_to: ASKED, ...one }) as InboxMessageWire);
  const messages = [{ ...asked, person_seen_seq: 100 } as InboxMessageWire, { ...sent, ...(lost ? { no_turn: lost } : {}) }, ...under];
  return { ...value, messages: messages.map((m, i) => ({ ...m, seq: i + 1 })) };
}
const PERSON = { author: { kind: 'person' } } as Partial<InboxMessageWire>;
const WENT = { ...PERSON, delivery: { at: '2026-10-16T17:09:05.000Z', host: 'claude-code', session: 'ses_a', name: null } as never };

for (const [what, value, body] of [
  ['the agent wrote after it', () => lostThread([{}, {}, {}, {}]), {}],
  ['a later one went past it', () => lostThread([{}, {}, WENT]), {}],
  ['the last message waits for another session', () => lostThread([{}, { ...PERSON, to: { host: 'pi', session: 'ses_b' } as never }]), {}],
  ['its agent runs in T3 Code', () => { const t = lostThread([{}, {}]); return { ...t, messages: t.messages.map((m) => (m.author.kind === 'agent' ? { ...m, author: { ...m.author, host: 't3' } } : m)) as InboxMessageWire[] }; }, {}],
  ['it is a tagged agent\'s copy and the owner answered', () => lostThread([{}, {}], { ...WENT, tags: [{ host: 'claude-code', session: 'ses_b', name: null, wakes: true }] as never }, ['ses_b']), { session: 'ses_b' }],
] as const) {
  test.skipIf(!hasDom)(`a reply that never ran keeps its line and Try again when ${what}`, async () => {
    const el = await render(value());
    const buttons = [...el.querySelectorAll(`[data-message-article="${REPLY}"] [data-try-again]`)] as HTMLButtonElement[];
    expect(buttons).toHaveLength(1);
    await act(async () => buttons[0]!.click());
    await settle();
    const sent = posted.filter((p) => p.path.endsWith('/send-now'));
    expect(sent.map((p) => p.path)).toEqual([`/api/inbox/messages/${REPLY}/send-now`]);
    expect(sent[0]!.body).toMatchObject(body);
  });
}

test.skipIf(!hasDom)('a reply its session will never deliver keeps its line under a later delivered one, with Send to another session and no Try again', async () => {
  const value = lostThread([{}, {}, {}, WENT], {}, null);
  const el = await render({ ...value, messages: value.messages.map((m) => (m.id === REPLY ? { ...m, stuck: ['ses_a'] } : m)) });
  const own = el.querySelector(`[data-message-article="${REPLY}"]`) as HTMLElement;
  expect(own.querySelector('[data-delivery]')?.getAttribute('data-delivery')).toBe('undelivered');
  expect(own.textContent).toContain('Not delivered. Claude Code stopped while it was taking this, so it may not have it.');
  expect(own.querySelector('[data-try-again]')).toBeNull();
  expect(own.querySelectorAll('[data-readdress-open]')).toHaveLength(1);
});

test.skipIf(!hasDom)('a reply said not run while its thread is open: the row has the thread read again, and the folded reply opens with its line', async () => {
  const pane = (value: InboxThread, lost: string[] | null) => (
    <ThreadPane thread={value} sent={null} onQuestions={() => {}} onChanged={async () => void (reads += 1)} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}}
      row={{ thread_id: ASKED, delivery: lost && { reason: 'no_turn', message_id: REPLY, lost } } as never} />
  );
  let reads = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const four = [{}, {}, {}, {}];
  await act(async () => root!.render(pane(lostThread(four, {}, null), null)));
  await settle();
  expect(host.querySelector('[data-try-again]')).toBeNull();
  expect(reads).toBe(0);
  await act(async () => root!.render(pane(lostThread(four, {}, null), [`${REPLY} ses_a`])));
  await settle();
  expect(reads).toBe(1);
  await act(async () => root!.render(pane(lostThread(four), [`${REPLY} ses_a`])));
  await settle();
  expect(host.querySelectorAll(`[data-message-article="${REPLY}"] [data-try-again]`)).toHaveLength(1);
  expect(reads).toBe(1);
});

test.skipIf(!hasDom)('a reply that also tags an agent and never ran: the owner\'s line has Try again', async () => {
  connection = { busy: false, idle_since: '2026-10-16T17:04:00.000Z', send_now: false };
  askerMore = { no_turn: [REPLY] };
  const el = await render(thread({ reply: { tags: [{ host: 'pi', session: 'ses_b', name: null, wakes: true }] as never } }));
  const owner = el.querySelector('[data-tag-lines] [data-owner]') as HTMLElement;
  expect(owner.getAttribute('data-delivery')).toBe('undelivered');
  await act(async () => (owner.querySelector('[data-try-again]') as HTMLButtonElement).click());
  await settle();
  expect(posted.filter((p) => p.path.endsWith('/send-now')).map((p) => p.path)).toEqual([`/api/inbox/messages/${REPLY}/send-now`]);
});

// After the refusal that says it was delivered, the thread is read again so the line settles to Delivered.
test.skipIf(!hasDom)('Send now refused because it was already delivered: the thread is read again', async () => {
  connection = { busy: true, idle_since: null, send_now: true };
  sendNowAnswer = Response.json({ error: 'This message was already delivered.', code: 'already_delivered' }, { status: 409 });
  let changed = 0;
  const el = await render(thread(), undefined, async () => void (changed += 1));
  const before = changed;
  await act(async () => (el.querySelector('[data-send-now]') as HTMLButtonElement).click());
  await settle();
  expect(changed - before).toBe(1);
});

/** A thread whose last word is the agent's, marked 👍 and sent through to its waking session (`note_id`), not taken yet. */
function ackedThread(): InboxThread {
  const value = thread();
  const asked = value.messages[0]!;
  return { ...value, messages: [{ ...asked, ack: { label: 'Looks good', at: '2026-10-16T17:06:00.000Z', read_seq: 4, settled_seq: 5, note_id: 'msg_note' } }] };
}

const pill = (el: HTMLElement) => el.querySelector('[data-ack-pill]') as HTMLElement;

test.skipIf(!hasDom)('a 👍 sent through reads the same honest words as a reply: "Queued · … is working" while the session works, with no Send now', async () => {
  connection = { busy: true, idle_since: null, send_now: true };
  const el = await render(ackedThread(), null);
  await settle();
  expect(pill(el).getAttribute('data-ack-pill')).toBe('queued');
  expect(pill(el).textContent).toContain('Queued · Claude Code is working; it gets this when its turn ends.');
  // A 👍 asks nothing of the agent: it never goes into the running turn.
  expect([...el.querySelectorAll('button')].some((button) => /send now/i.test(button.textContent ?? ''))).toBe(false);
  expect(posted.some((entry) => entry.path.endsWith('/send-now'))).toBe(false);
});

test.skipIf(!hasDom)('a 👍 sent through to an idle session reads "Sending to …"; to a session that does not poll now, "when its session is back"', async () => {
  connection = { busy: false, idle_since: '2026-10-16T17:06:00.000Z', send_now: true };
  const idle = await render(ackedThread(), null);
  await settle();
  expect(pill(idle).getAttribute('data-ack-pill')).toBe('sending');
  expect(pill(idle).textContent).toContain('Sending to Claude Code…');
  act(() => root?.unmount());
  host?.remove();
  connection = null;
  const away = await render(ackedThread(), null);
  await settle();
  expect(pill(away).textContent).toContain('Queued for Claude Code; it gets this when its session is back.');
});

test.skipIf(!hasDom)('Send now answered "already took this" (a press from a stale view, or a retry after a lost answer to an older Inbox): no error, and the thread reads again', async () => {
  connection = { busy: true, idle_since: null, send_now: true };
  sendNowAnswer = Response.json({ error: 'That session already took this.', code: 'already_delivered' }, { status: 409 });
  let changed = 0;
  const el = await render(thread(), undefined, async () => {
    changed += 1;
  });
  await act(async () => (el.querySelector('[data-send-now]') as HTMLButtonElement).click());
  await settle();
  expect(el.querySelector('[data-send-now-error]')).toBeNull();
  expect(changed).toBe(1);
});

test.skipIf(!hasDom)('a slow sessions read that answers after a newer one never puts its older state back (an ended session that was resumed)', async () => {
  const { useLiveSessions } = await import('./components/NewMessage');
  const answers: { resolve: (live: boolean) => void }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).includes('/sessions')) return Response.json({});
    const live = await new Promise<boolean>((resolve) => answers.push({ resolve }));
    return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [], asker: { session: 'ses_a', live } });
  }) as typeof fetch;
  let seen: { model: ReturnType<typeof useLiveSessions>['model']; load: () => Promise<unknown> } | null = null;
  function Probe() {
    seen = useLiveSessions(ASKED, 'ses_a', true, 60_000);
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Probe />);
  });
  await settle();
  // The first read is still on its way (a flaky link); a second one starts and answers first: the session is back.
  const second = seen!.load();
  await settle();
  expect(answers).toHaveLength(2);
  await act(async () => {
    answers[1]!.resolve(true);
    await second;
  });
  expect(seen!.model?.asker?.live).toBe(true);
  // Then the older read lands, from before the session was resumed.
  await act(async () => {
    answers[0]!.resolve(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await settle();
  expect(seen!.model?.asker?.live).toBe(true);
});
