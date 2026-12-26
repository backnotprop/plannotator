/**
 * Replying when the session that asked has ended (design record "replying
 * when the asking agent's session has ended", not in this repo), as the
 * window draws it: the quiet notice before replying, the recipient pill doing
 * the old choice's job at Send (approval "inbox-reply-recipient": its list
 * opens once, Esc, the race), Send at once when nothing is live, and the
 * delivered line's "(another session)". The route choice's own parts stay
 * tested below (Re-ask still opens it).
 * The failure this catches: a reply sent to a session that is gone without
 * the person knowing, or sent somewhere they did not pick.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAnnotationRecord, InboxMessageWire, InboxProject, InboxQuestion, InboxRun, InboxThread } from '@plannotator/core/inbox-types';
import { whenTime } from './format';
import { INBOX_OFF_REPLY_TEXT } from '@plannotator/core/inbox-delivery-line';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { resetReplyDraftPageForTests } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-10-11T10:00:00.000Z' };
const ASKER = { kind: 'agent' as const, host: 'claude-code', session: 'ses_asker', name: null };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const R1 = 'msg_01M4H8QK2V7D9C1X5RZ3N0AB4T';
const BODY = ["I'm stopped on the retry policy.", '', ':::question', 'How should the nightly sync retry?', '', '- [ ] Retry 3 times with backoff', '- [ ] Retry once', ':::'].join('\n');
const WORDS = 'Go with backoff, but cap the total wait at 10 minutes.';

const live = (session: string, host: string, extra: Record<string, unknown> = {}) => ({
  session,
  host,
  started_at: '2026-10-11T10:31:00.000Z',
  last_seen_at: '2026-10-11T10:50:00.000Z',
  busy: false,
  idle_since: '2026-10-11T10:48:00.000Z',
  wrote_thread: false,
  ...extra,
});

function questions(picked: boolean, messageId = M1): InboxQuestion[] {
  return parseInboxQuestionBlocks(BODY).map((q) => ({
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
    asked_by_agent_id: 'ses_asker',
    orphaned: false,
    state: picked ? 'picked' : 'open',
    answer: picked ? { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['Retry 3 times with backoff'] } : null,
    revision: picked ? 1 : 0,
    sent_revision: 0,
    picked_by: null,
    picked_at: picked ? '2026-10-11T10:51:00.000Z' : null,
    sent_reply_id: null,
    message_id: messageId,
    superseded_by: null,
  }));
}

/** The asking message; sent through a waking connection (`wakes`) unless said otherwise. */
function asking(picked = false, wakes = true): InboxMessageWire {
  return {
    id: M1,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: null,
    author: ASKER,
    subject: 'Retry policy for the nightly ledger sync',
    body: BODY,
    created_at: '2026-10-11T10:41:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    questions: questions(picked),
    ...(wakes ? { wakes: true } : {}),
  };
}

function threadOf(...messages: InboxMessageWire[]): InboxThread {
  return { thread_id: M1, project: PROJECT, subject: 'Retry policy for the nightly ledger sync', thread_name: null, resolved_at: null, messages };
}

function personReply(extra: Partial<InboxMessageWire> = {}): InboxMessageWire {
  return {
    id: R1,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: M1,
    author: { kind: 'person' },
    subject: null,
    body: `Answered 1 question.\n\n${WORDS}`,
    created_at: '2026-10-11T10:52:00.000Z',
    resolved_at: null,
    idempotency_key: 'k',
    ...extra,
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let sessions: { sessions: ReturnType<typeof live>[]; asker?: { session: string; live: boolean; stuck?: string[]; connection?: Record<string, unknown> } } = { sessions: [] };
let replyAnswer: () => Response = () => new Response('{}');
let annotations: InboxAnnotationRecord[] = [];
/** Which sessions are still there, by id (answers `?asker=` for any session); null: `sessions.asker` as set. */
let liveness: Record<string, boolean> | null = null;
/** What `/to` refuses with, when it does. */
let moveRefusal: string | null = null;
/**
 * A session whose `?asker=` reads wait (a slow /sessions round trip): each read waits on its own, in order, until
 * `held[i]` is called; null: none waits.
 */
let holdAsker: { session: string; held: (() => void)[] } | null = null;
/** The machine's launch block on New message's read (`GET /api/inbox/sessions`): what the reply's start row offers. */
let launchBlock: Record<string, unknown> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  // Reusing an id must not reopen the previous case's unsent reply.
  resetReplyDraftPageForTests();
  localStorage.clear();
  savedFetch = globalThis.fetch;
  posted = [];
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  liveness = null;
  moveRefusal = null;
  holdAsker = null;
  launchBlock = null;
  annotations = [];
  replyAnswer = () => Response.json({ reply: {}, questions: [], replayed: false });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      if (moveRefusal && path.endsWith('/to')) return Response.json({ code: moveRefusal, error: 'Refused.' }, { status: 422 });
      if (path.endsWith('/reply')) return replyAnswer();
      return Response.json({ questions: [] });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations });
    if (path.includes('/sessions')) {
      // With `liveness`, `?asker=` is answered for whichever session the window asks about.
      const asked = new URL(path, 'http://inbox.test').searchParams.get('asker');
      if (holdAsker && asked === holdAsker.session) {
        const held = holdAsker.held;
        await new Promise<void>((resolve) => held.push(resolve));
      }
      const asker = liveness && asked ? { session: asked, live: liveness[asked] ?? false } : sessions.asker;
      const launch = launchBlock && path.startsWith('/api/inbox/sessions') ? { launch: launchBlock } : {};
      return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, ...sessions, ...(asker ? { asker } : {}), ...launch });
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
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(thread: InboxThread, sent: { at: string; checked_at: string | null; read_by?: string } | null = null, run?: InboxRun | null, options: { phone?: boolean } = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane
          thread={thread}
          sent={sent}
          {...(run === undefined ? {} : { run })}
          phone={options.phone === true}
          onQuestions={() => {}}
          onChanged={async () => {}}
          onClose={() => {}}
          file={null}
          onOpenFile={() => {}}
          onOpenGuide={() => {}}
        />
      </div>,
    );
  });
  await settle();
  await settle();
  return host;
}

function button(el: HTMLElement, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}" in ${[...el.querySelectorAll('button')].map((b) => b.textContent?.trim()).join(' | ')}`);
  return found as HTMLButtonElement;
}

async function writeReply(el: HTMLElement, words = WORDS) {
  act(() => button(el, 'Reply').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return text;
}

const replies = () => posted.filter((p) => p.path.endsWith('/reply'));
const key = (target: Element, init: KeyboardEventInit) => act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));
/** The recipient pill under the box (approval "inbox-reply-recipient"), its list, and the list's rows in order. */
const pill = (el: HTMLElement) => el.querySelector('[data-recipient]') as HTMLButtonElement | null;
const pillList = (el: HTMLElement) => el.querySelector('[data-recipient-list]');
const pillRows = (el: HTMLElement) => [...el.querySelectorAll('[data-recipient-row]')].map((r) => [r.getAttribute('data-recipient-row'), r.querySelector('.ib-rpick-l')?.textContent, r.querySelector('.ib-rpick-q')?.textContent ?? null]);
const pickOnly = (el: HTMLElement, session: string) => act(() => (el.querySelector(`[data-recipient-row="${session}"] .ib-rpick-name`) as HTMLButtonElement).click());

test.skipIf(!hasDom)('ended, live sessions exist: "session ended" on the asking message, the note above the closed reply, and with the box open the pill says "ended" in its place', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking()));
  expect(el.querySelector(`[data-message-article="${M1}"] .ib-to`)?.textContent).toBe('to you · session ended');
  const note = el.querySelector('[data-asker-ended]') as HTMLElement;
  expect(note.getAttribute('data-asker-ended')).toBe('live');
  expect(note.querySelector('b')?.textContent).toBe('This Claude Code session has ended.');
  // The note lives in one always-mounted status region.
  const region = el.querySelector('[data-asker-note]') as HTMLElement;
  expect(region.getAttribute('role')).toBe('status');
  expect(region.contains(note)).toBe(true);
  // The box open: the pill under it names the asker, ended (approval "inbox-reply-recipient"), and the note goes.
  await writeReply(el);
  expect(el.querySelector('[data-asker-ended]')).toBeNull();
  expect(pill(el)?.hasAttribute('data-ended')).toBe(true);
  expect(pill(el)?.getAttribute('aria-label')).toBe('To Claude Code, ended. Change who gets this reply');
});

test.skipIf(!hasDom)('an unnamed ended Pi asker: the pill names the agent, never the thread its agent got first (this thread, the one being read)', async () => {
  const { setInboxAgents } = await import('./agentsList');
  const piAsker = { ...ASKER, host: 'pi' };
  act(() =>
    setInboxAgents([
      {
        agents: [
          { id: 'ses_asker', session: 'ses_asker', host: 'pi', project: { id: PROJECT.id, name: PROJECT.name }, state: 'ended', waiting: 0, live: false, started_at: null, last_seen_at: null, first_thread: { id: M1, name: 'Retry policy for the nightly ledger sync' } },
          { id: 'ses_other', session: 'ses_other', host: 'pi', project: { id: PROJECT.id, name: PROJECT.name }, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null, first_thread: { id: 'msg_other', name: 'Queue timeouts' } },
        ],
        total: 2,
        ended_today: 1,
      },
    ]),
  );
  try {
    sessions = { sessions: [live('ses_other', 'pi')], asker: { session: 'ses_asker', live: false } };
    const el = await render(threadOf({ ...asking(), author: piAsker }));
    await writeReply(el);
    expect(pill(el)?.getAttribute('aria-label')).toBe('To Pi, ended. Change who gets this reply');
  } finally {
    act(() => setInboxAgents(null));
  }
});

test.skipIf(!hasDom)('a session with no evidence it wakes (MCP-only, OpenCode 1) is never "ended": no mark, no note, Send sends to it with no choice', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking(false, false)));
  expect(el.querySelector('[data-session-ended]')).toBeNull();
  await writeReply(el);
  expect(el.querySelector('[data-asker-ended]')).toBeNull();
  // The status region stays mounted, empty.
  expect(el.querySelector('[data-asker-note]')?.textContent).toBe('');
  act(() => button(el, 'Send').click());
  await settle();
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)('the session that asked is live: no note, no mark, and Send sends to it with no choice', async () => {
  sessions = { sessions: [live('ses_asker', 'claude-code', { wrote_thread: true }), live('ses_other', 'pi')], asker: { session: 'ses_asker', live: true } };
  const el = await render(threadOf(asking()));
  expect(el.querySelector('[data-session-ended]')).toBeNull();
  await writeReply(el);
  expect(el.querySelector('[data-asker-ended]')).toBeNull();
  act(() => button(el, 'Send').click());
  await settle();
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)('the pill does the old choice\'s job: Send opens its list once (live first, the asker ended last), nothing goes; a name picked, Send sends `to` that session', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code'), live('ses_pi', 'pi', { busy: true, idle_since: null })], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking()));
  const text = await writeReply(el);
  expect(pillList(el)).toBeNull();
  // The chip scrolls with the words: Send brings it into view before its list opens against it.
  const scrolled: { node: Element; how: unknown }[] = [];
  const scrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element, how?: boolean | ScrollIntoViewOptions) {
    scrolled.push({ node: this, how });
  };
  try {
    act(() => button(el, 'Send').click());
    await settle();
  } finally {
    Element.prototype.scrollIntoView = scrollIntoView;
  }
  expect(scrolled.filter((s) => s.node === pill(el)).map((s) => s.how)).toEqual([{ block: 'nearest', inline: 'nearest' }]);
  expect(replies()).toEqual([]);
  // "Where should this reply go?" is gone (approval "inbox-reply-recipient").
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(pillList(el)).not.toBeNull();
  expect(pillRows(el)).toEqual([
    ['ses_other', 'Claude Code 2', null],
    ['ses_pi', 'Pi', null],
    ['ses_asker', 'Claude Code', 'ended'],
  ]);
  // An ended agent can't be a second recipient; a live one can.
  expect((el.querySelector('[data-recipient-tick="ses_pi"]') as HTMLButtonElement).disabled).toBe(false);
  expect(text.value).toBe(WORDS);
  pickOnly(el, 'ses_pi');
  await settle();
  expect(pill(el)?.querySelector('.ib-rto-full')?.textContent).toBe('Pi');
  expect(pill(el)?.hasAttribute('data-ended')).toBe(false);
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body).toMatchObject({ words: WORDS, to: { host: 'pi', session: 'ses_pi' } });
  expect(replies()[0]!.body.tags).toBeUndefined();
});

test.skipIf(!hasDom)('Esc closes the pill\'s list with the words kept; Send pressed again leaves the reply for the asker, with no `to`', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking()));
  const text = await writeReply(el);
  key(text, { key: 'Enter', metaKey: true });
  await settle();
  expect(pillList(el)).not.toBeNull();
  expect(replies()).toEqual([]);
  // Escape closes the list before anything else hears it (the window's own Esc closes the thread otherwise).
  const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => void text.dispatchEvent(esc));
  await settle();
  expect(esc.defaultPrevented).toBe(true);
  expect(pillList(el)).toBeNull();
  expect((el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement).value).toBe(WORDS);
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(pillList(el)).toBeNull();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)('the race: the session picked ended before the reply went; nothing sent, the list opens with it ended and its circle off, the error says so', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code'), live('ses_pi', 'pi')], asker: { session: 'ses_asker', live: false } };
  replyAnswer = () => {
    // The server's live list no longer has it either (the 409 came from that list).
    sessions = { ...sessions, sessions: sessions.sessions.filter((s) => s.session !== 'ses_other') };
    return Response.json({ error: 'That session is not live any more.', code: 'session_not_live' }, { status: 409 });
  };
  const el = await render(threadOf(asking()));
  await writeReply(el);
  act(() => button(el, 'Send').click());
  await settle();
  pickOnly(el, 'ses_other');
  await settle();
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toEqual({ host: 'claude-code', session: 'ses_other' });
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(pillList(el)).not.toBeNull();
  expect(pillRows(el).find((r) => r[0] === 'ses_other')?.[2]).toBe('ended');
  expect((el.querySelector('[data-recipient-tick="ses_asker"]') as HTMLButtonElement).disabled).toBe(true);
  expect(el.textContent).toContain('That Claude Code session ended before your reply went. Nothing was sent.');
  // Pi picked: it goes there.
  pickOnly(el, 'ses_pi');
  await settle();
  replyAnswer = () => Response.json({ reply: {}, questions: [], replayed: false });
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(replies().at(-1)!.body.to).toEqual({ host: 'pi', session: 'ses_pi' });
});

test.skipIf(!hasDom)('picks with no text: Send from the foot opens the box with the pill\'s list, and nothing goes', async () => {
  sessions = { sessions: [live('ses_pi', 'pi')], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking(true)));
  expect(el.querySelector('[data-asker-ended]')?.getAttribute('data-asker-ended')).toBe('live');
  act(() => button(el.querySelector('.ib-pfoot') as HTMLElement, 'Send').click());
  await settle();
  await settle();
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(el.querySelector('textarea:not([data-question-other])')).not.toBeNull();
  expect(pillList(el)).not.toBeNull();
  expect(replies()).toEqual([]);
  // The asker's answer follows the agent picked.
  pickOnly(el, 'ses_pi');
  await settle();
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toEqual({ host: 'pi', session: 'ses_pi' });
});

test.skipIf(!hasDom)('none live: the note says the reply will wait, Send sends at once with no `to`, and the saved line says the asker ended', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking()));
  await writeReply(el);
  const note = el.querySelector('[data-asker-ended]') as HTMLElement;
  expect(note.getAttribute('data-asker-ended')).toBe('none-live');
  expect(note.textContent).toContain('A reply waits here until that session is resumed.');
  act(() => button(el, 'Send').click());
  await settle();
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toBeUndefined();

  act(() => root?.unmount());
  host?.remove();
  const after = await render(threadOf(asking(), personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(after.querySelector('[data-delivery] .ib-dl-text')?.textContent).toBe(
    "Saved for Claude Code. That session has ended; it gets this only if it's resumed.",
  );
  // The note is for before replying: once the reply is the last message, its own line says where it went.
  expect(after.querySelector('[data-asker-ended]')).toBeNull();
});

test.skipIf(!hasDom)('while the choice is open: a session that ends greys ("Ended just now."), and the asking session coming back goes to the top, selected', async () => {
  const { mergeRouteRows, CLOSED_ROUTE } = await import('./components/ReplyRoute');
  const asker = { message: asking(), session: 'ses_asker', host: 'claude-code', name: 'Claude Code' };
  const model = (list: ReturnType<typeof live>[]) => ({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: list });
  const open = mergeRouteRows({ ...CLOSED_ROUTE, open: true }, asker, model([live('ses_other', 'claude-code'), live('ses_pi', 'pi')]));
  expect(open.selected).toBe('ses_other');
  const ended = mergeRouteRows(open, asker, model([live('ses_pi', 'pi')]));
  expect(ended.rows.map((r) => [r.live.session, r.ended])).toEqual([['ses_other', true], ['ses_pi', false]]);
  expect(ended.selected).toBe('ses_pi');
  const back = mergeRouteRows(ended, asker, model([live('ses_pi', 'pi'), live('ses_asker', 'claude-code', { wrote_thread: true })]));
  expect(back.rows[0]).toMatchObject({ asker: true, ended: false, live: { session: 'ses_asker' } });
  expect(back.selected).toBe('ses_asker');
});

test.skipIf(!hasDom)('delivered to another session: "(another session)" only when the host is the asker\'s own', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  const at = '2026-10-11T10:52:00.000Z';
  const same = await render(
    threadOf(asking(), personReply({ to: { host: 'claude-code', session: 'ses_other' }, delivery: { state: 'delivered', host: 'claude-code', session: 'ses_other', at } })),
    { at, checked_at: at },
  );
  // The day too when it is not today (format.ts whenTime).
  const time = whenTime(at);
  expect(same.querySelector(`[data-message-article="${R1}"] .ib-to`)?.textContent).toBe('to Claude Code (another session)');
  expect(same.querySelector('[data-delivery]')?.textContent).toBe(`Delivered to Claude Code (another session), ${time}`);

  act(() => root?.unmount());
  host?.remove();
  const other = await render(
    threadOf(asking(), personReply({ to: { host: 'pi', session: 'ses_pi' }, delivery: { state: 'delivered', host: 'pi', session: 'ses_pi', at } })),
    { at, checked_at: at },
  );
  expect(other.querySelector(`[data-message-article="${R1}"] .ib-to`)?.textContent).toBe('to Pi');
  expect(other.querySelector('[data-delivery]')?.textContent).toBe(`Delivered to Pi, ${time}`);
});

test.skipIf(!hasDom)('a Send answering two sessions: `to` rides only the ended asker\'s message; when it is refused after the other went, the error says what went', async () => {
  const M0 = 'msg_01M4H5AAAAAAAAAAAAAAAAAAAA';
  const other: InboxMessageWire = {
    ...asking(true),
    id: M0,
    author: { kind: 'agent', host: 'pi', session: 'ses_pi_asker', name: null },
    created_at: '2026-10-11T10:30:00.000Z',
    questions: questions(true, M0),
  };
  const mine: InboxMessageWire = { ...asking(true), reply_to: M0 };
  sessions = { sessions: [live('ses_other', 'claude-code'), live('ses_pi', 'pi')], asker: { session: 'ses_asker', live: false } };
  replyAnswer = () =>
    posted.at(-1)!.path.includes(M1)
      ? Response.json({ error: 'That session is not live any more.', code: 'session_not_live' }, { status: 409 })
      : Response.json({ reply: {}, questions: [], replayed: false });
  const el = await render({ ...threadOf(other, mine), thread_id: M0 });
  // The pill names the ended asker (it wrote last): Send opens its list, and a live session is picked there.
  act(() => button(el.querySelector('.ib-pfoot') as HTMLElement, 'Send').click());
  await settle();
  await settle();
  expect(replies()).toEqual([]);
  pickOnly(el, 'ses_other');
  await settle();
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(replies().map((r) => [r.path.includes(M0) ? 'other' : 'asker', r.body.to ?? null])).toEqual([
    ['other', null],
    ['asker', { host: 'claude-code', session: 'ses_other' }],
  ]);
  expect(el.textContent).toContain('That Claude Code session ended before all of your reply went. 1 of 2 agents got their reply; the rest did not.');
  expect(pillList(el)).not.toBeNull();
});

test.skipIf(!hasDom)('"Show N more": a selected row past the first five shows in its place, and stays there when the rest opens', async () => {
  const { RouteChoice, CLOSED_ROUTE } = await import('./components/ReplyRoute');
  const rows = Array.from({ length: 8 }, (_, i) => ({ live: live(`ses_${i}`, 'pi'), ended: false, asker: false }));
  const state = { ...CLOSED_ROUTE, open: true, rows, selected: 'ses_6' };
  const asker = { message: asking(), session: 'ses_asker', host: 'claude-code', name: 'Claude Code' };
  host = document.createElement('div');
  document.body.appendChild(host);
  const draw = (showAll: boolean) =>
    act(() => {
      root ??= createRoot(host!);
      root.render(
        <RouteChoice name="route-t" asking={asker} project="ledger" state={{ ...state, showAll }} sending={false} onSelect={() => {}} onSubmit={() => {}} onBack={() => {}} onShowAll={() => {}} />,
      );
    });
  const order = () => [...host!.querySelectorAll('[data-route-session]')].map((n) => n.getAttribute('data-route-session'));
  draw(false);
  expect(order()).toEqual(['ses_0', 'ses_1', 'ses_2', 'ses_3', 'ses_4', 'ses_5', 'ses_6', 'leave']);
  expect(button(host!, 'Show 1 more')).toBeTruthy();
  draw(true);
  expect(order()).toEqual(['ses_0', 'ses_1', 'ses_2', 'ses_3', 'ses_4', 'ses_5', 'ses_6', 'ses_7', 'leave']);
});

// Two sessions in one thread: A asked (its question picked), then B posted a
// later update with no question. A Send of picks only answers A alone, so the
// asker the window watches (and offers a choice for) is A, never B.
const B = 'msg_01M4HB2W6Q8X0P5T7R9V3K1N4D';
function laterUpdate(): InboxMessageWire {
  return {
    id: B,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: M1,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_b', name: null },
    subject: null,
    body: 'Update: the nightly sync ran clean last night.',
    created_at: '2026-10-11T10:45:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
}

test.skipIf(!hasDom)("picks only on A's older question, the latest message from B, B ended: no choice opens, A gets the answer, B gets nothing", async () => {
  liveness = { ses_asker: true, ses_b: false };
  sessions = { sessions: [live('ses_asker', 'claude-code', { wrote_thread: true }), live('ses_other', 'pi')] };
  const el = await render(threadOf(asking(true), laterUpdate()));
  expect(el.querySelector('[data-asker-ended]')).toBeNull();
  act(() => button(el.querySelector('.ib-pfoot') as HTMLElement, 'Send').click());
  await settle();
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(replies().map((r) => r.path)).toEqual([`/api/inbox/messages/${M1}/reply`]);
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)("picks only on A's older question, the latest message from B, A ended: A's answers go to B, the live agent the pill names, with no choice", async () => {
  liveness = { ses_asker: false, ses_b: true };
  sessions = { sessions: [live('ses_b', 'claude-code', { wrote_thread: true }), live('ses_other', 'pi')] };
  const el = await render(threadOf(asking(true), laterUpdate()));
  act(() => button(el.querySelector('.ib-pfoot') as HTMLElement, 'Send').click());
  await settle();
  await settle();
  // The pill takes the route choice's place (approval "inbox-reply-recipient"): its agent, B, gets the ended asker's answer.
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(replies().map((r) => [r.path.includes(M1) ? 'A' : 'B', r.body.to ?? null])).toEqual([['A', { host: 'claude-code', session: 'ses_b' }]]);
});

// Handoff "multi-agent-thread-model", failure 2: a pick on ended A's question while the words go to live B.
// The words' session is live, so A's answer used to go to A, which had ended, and sat there undelivered with no
// line. Every session a Send reaches is checked now: A's answer follows the live agent the pill names.
test.skipIf(!hasDom)("a pick on ended A's question and words for live B: A's answer follows the agent the pill names (B), B gets the words", async () => {
  liveness = { ses_asker: false, ses_b: true };
  sessions = { sessions: [live('ses_b', 'claude-code', { wrote_thread: true }), live('ses_other', 'pi')] };
  const el = await render(threadOf(asking(true), laterUpdate()));
  // The pick waits in the draft: the foot opens it with Edit draft.
  act(() => button(el, 'Edit draft').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'And keep the logs bucket.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  expect(pill(el)?.hasAttribute('data-ended')).toBe(false);
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(replies().map((r) => [r.path.includes(M1) ? 'A' : 'B', r.body.words, r.body.to ?? null])).toEqual([
    ['A', '', { host: 'claude-code', session: 'ses_b' }],
    ['B', 'And keep the logs bucket.', null],
  ]);
});

// The same Send pressed before the read of A lands (the words moved the Send's sessions from A alone to B and A):
// "not read yet" used to read as "not ended", so A's answer went to A, ended.
test.skipIf(!hasDom)("a pick on ended A's question, words for live B, Send before A's read lands: Send waits for it, then A's answer follows B", async () => {
  liveness = { ses_asker: false, ses_b: true };
  sessions = { sessions: [live('ses_b', 'claude-code', { wrote_thread: true }), live('ses_other', 'pi')] };
  const el = await render(threadOf(asking(true), laterUpdate()));
  holdAsker = { session: 'ses_asker', held: [] };
  const release = () => holdAsker!.held.splice(0).forEach((go) => go());
  act(() => button(el, 'Edit draft').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'And keep the logs bucket.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  act(() => button(el, 'Send').click());
  await settle();
  // A's read has not landed: nothing goes yet.
  expect(replies()).toEqual([]);
  await act(async () => {
    release();
  });
  await settle();
  await settle();
  // "Not read yet" never sends A's answer to A: it follows B, the pill's agent.
  expect(replies().map((r) => [r.path.includes(M1) ? 'A' : 'B', r.body.to ?? null])).toEqual([
    ['A', { host: 'claude-code', session: 'ses_b' }],
    ['B', null],
  ]);
});

// The same Send pressed twice while the first waits for A's read: the second press must not send too, or the first,
// when its read lands, posts every reply again with new keys.
test.skipIf(!hasDom)("a pick on A's question, words for B, both live, Send pressed twice before A's read lands: the replies go once", async () => {
  liveness = { ses_asker: true, ses_b: true };
  sessions = { sessions: [live('ses_asker', 'claude-code', { wrote_thread: true }), live('ses_b', 'claude-code', { wrote_thread: true }), live('ses_other', 'pi')] };
  const el = await render(threadOf(asking(true), laterUpdate()));
  holdAsker = { session: 'ses_asker', held: [] };
  act(() => button(el, 'Edit draft').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'And keep the logs bucket.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  // The effect's read of A waits; the first Send waits on its own read of A.
  act(() => button(el, 'Send').click());
  await settle();
  expect(holdAsker.held.length).toBe(2);
  // The effect's read lands (A is read now), and Send is pressed again while the first still waits.
  await act(async () => {
    holdAsker!.held.shift()!();
  });
  await settle();
  act(() => button(el, 'Send').click());
  await settle();
  await act(async () => {
    holdAsker!.held.splice(0).forEach((go) => go());
  });
  await settle();
  await settle();
  expect(replies().map((r) => (r.path.includes(M1) ? 'A' : 'B'))).toEqual(['A', 'B']);
});

// A Send that waited for the ended check went on with what the press saw. Both cases below hold A's read, as above.
async function typeInBox(el: HTMLElement, words: string) {
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

async function waitingSend(words: string) {
  liveness = { ses_asker: true, ses_b: true };
  sessions = { sessions: [live('ses_asker', 'claude-code', { wrote_thread: true }), live('ses_b', 'claude-code', { wrote_thread: true }), live('ses_other', 'pi')] };
  const el = await render(threadOf(asking(true), laterUpdate()));
  holdAsker = { session: 'ses_asker', held: [] };
  act(() => button(el, 'Edit draft').click());
  await settle();
  await typeInBox(el, words);
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toEqual([]);
  return el;
}

async function releaseHeld() {
  await act(async () => {
    holdAsker!.held.splice(0).forEach((go) => go());
  });
  await settle();
  await settle();
}

test.skipIf(!hasDom)('a Send waiting for the ended check, and the person opens another thread: nothing of the first thread goes to the other', async () => {
  await waitingSend('Words for thread one.');
  const T2 = 'msg_01M4HC9Z8Y7X6W5V4T3S2R1Q0P';
  const other: InboxThread = {
    thread_id: T2,
    project: PROJECT,
    subject: 'Another thread',
    thread_name: null,
    resolved_at: null,
    messages: [{ ...laterUpdate(), id: T2, thread_id: T2, reply_to: null, author: { kind: 'agent', host: 'pi', session: 'ses_other', name: null }, subject: 'Another thread', body: 'Shall I bump the cache?' }],
  };
  // The pane stays mounted (no key per thread): the same ThreadPane draws the other thread.
  act(() =>
    root!.render(
      <div className="pn-inbox">
        <ThreadPane thread={other} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    ),
  );
  await settle();
  await releaseHeld();
  expect(replies()).toEqual([]);
});

test.skipIf(!hasDom)('a Send waiting for the ended check, and the person types more: the words in the box when it goes are the ones sent', async () => {
  const el = await waitingSend('First part.');
  await typeInBox(el, 'First part. And the rest.');
  await releaseHeld();
  expect(replies().map((r) => [r.path.includes(M1) ? 'A' : 'B', r.body.words])).toEqual([
    ['A', ''],
    ['B', 'First part. And the rest.'],
  ]);
});

test.skipIf(!hasDom)('a comment only, Send from the foot with the list of comments open: the box opens with the pill\'s list, the comments list goes, nothing is sent', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  annotations = [{ id: 'ann_1', project_id: PROJECT.id, thread_id: M1, message_id: M1, attachment_id: '', path: M1, version: 'current', message: { at: '2026-10-11T10:41:00.000Z' }, annotation: { id: 'ann_1', type: 'COMMENT', text: 'Why three?', originalText: 'retry policy' }, created_at: '2026-10-11T10:50:00.000Z', updated_at: '2026-10-11T10:50:00.000Z', removed_at: null, sent_reply_id: null }];
  const el = await render(threadOf(asking()));
  const list = () => el.querySelector('[data-comments-list]');
  act(() => (el.querySelector('[data-comments-link]') as HTMLElement).click());
  expect(list()).not.toBeNull();
  act(() => button(el.querySelector('.ib-pfoot') as HTMLElement, 'Send').click());
  await settle();
  await settle();
  expect(replies()).toEqual([]);
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(pillList(el)).not.toBeNull();
  expect(list()).toBeNull();
});

const inFoot = (el: HTMLElement, text: string) => [...el.querySelectorAll('[data-foot-buttons] button')].some((b) => b.textContent?.trim() === text);

test.skipIf(!hasDom)('ended, another live: Send to another session and Archive sit with Reply; the first opens the box with the list, the second archives', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking()));
  expect(inFoot(el, 'Reply')).toBe(true);
  expect(inFoot(el, 'Send to another session')).toBe(true);
  expect(inFoot(el, 'Archive')).toBe(true);
  // What is open sits right after Reply, in its group (the owner, 2026-11-08: "I want them next to the button";
  // "Uniform A"); the ended pair is the next group.
  const order = [...el.querySelectorAll('[data-foot-buttons] button')];
  const replyAt = order.findIndex((b) => b.hasAttribute('data-reply-button'));
  expect(order.findIndex((b) => b.hasAttribute('data-open-questions'))).toBe(replyAt + 1);
  expect(el.querySelector('[data-foot-buttons] > [data-open-questions]')!.nextElementSibling!.hasAttribute('data-foot-ended')).toBe(true);

  act(() => button(el, 'Send to another session').click());
  await settle();
  expect(el.querySelector('textarea:not([data-question-other])')).not.toBeNull();
  expect(pillList(el)).not.toBeNull();
  expect(pillRows(el).map((r) => r[0])).toContain('ses_other');

  act(() => root?.unmount());
  host?.remove();
  const again = await render(threadOf(asking()));
  act(() => button(again, 'Archive').click());
  await settle();
  expect(posted.some((p) => p.path.endsWith(`/messages/${M1}/resolve`) && p.body.resolved === true)).toBe(true);
});

// A phone keeps the pair on the row's one line, as a computer does (phoneFootOneRow.test.tsx: no second row of
// buttons): after Reply and the open questions, in the markup too, so Tab goes in the order on screen.
test.skipIf(!hasDom)('ended, on a phone: Send to another session and Archive sit after Reply and the open questions; the first opens the box with the sheet of who gets the reply', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking()), null, undefined, { phone: true });
  const parts = [...el.querySelector('[data-foot-buttons]')!.children];
  const at = (sel: string) => parts.findIndex((p) => p.matches(sel));
  expect(at('[data-reply-button]')).toBeGreaterThanOrEqual(0);
  expect(at('[data-open-questions]')).toBeGreaterThan(at('[data-reply-button]'));
  expect(at('[data-foot-ended]')).toBe(at('[data-open-questions]') + 1);
  const pair = [...parts[at('[data-foot-ended]')]!.querySelectorAll('button')].map((b) => b.textContent?.trim());
  expect(pair).toEqual(['Send to another session', 'Archive']);
  // The first opens the box with who gets the reply open: on a phone that is the bottom sheet (approval
  // "inbox-phone-composer-picker"), the live session first and the asker, ended, last.
  act(() => button(el, 'Send to another session').click());
  await settle();
  await settle();
  const sheet = pillList(el) as HTMLElement;
  expect(sheet.getAttribute('role')).toBe('dialog');
  expect(pill(el)?.closest('[data-reply-row]') != null).toBe(true);
  expect(pill(el)?.getAttribute('aria-expanded')).toBe('true');
  expect(pill(el)?.getAttribute('aria-label')).toBe('Reply goes to Claude Code, ended. Change');
  expect([...sheet.querySelectorAll('[data-recipient-row]')].map((r) => [r.getAttribute('data-recipient-row'), r.querySelector('.ib-sheet-t')?.textContent, r.querySelector('.ib-sheet-d')?.textContent ?? null])).toEqual([
    ['ses_other', 'Claude Code 2', 'ledger'],
    ['ses_asker', 'Claude Code', 'ended'],
  ]);
  // A row: that session only. The sheet closes and the control names it, not ended.
  await act(async () => (sheet.querySelector('[data-recipient-row="ses_other"]') as HTMLElement).click());
  await settle();
  expect(pill(el)?.getAttribute('aria-expanded')).toBe('false');
  expect(pill(el)?.getAttribute('data-recipient-chosen')).toBe('ses_other');
  expect(pill(el)?.getAttribute('aria-label')).toBe('Reply goes to Claude Code 2. Change');
});

test.skipIf(!hasDom)('ended, nothing live: only Archive, since nothing could take the reply', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking()));
  expect(inFoot(el, 'Send to another session')).toBe(false);
  expect(inFoot(el, 'Archive')).toBe(true);
});

test.skipIf(!hasDom)('the session is live, or the host cannot tell: no note and neither button', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: true } };
  const alive = await render(threadOf(asking()));
  expect(alive.querySelector('[data-foot-ended]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const noSignal = await render(threadOf(asking(false, false)));
  expect(noSignal.querySelector('[data-foot-ended]')).toBeNull();
  expect(noSignal.querySelector('[data-asker-ended]')).toBeNull();
});

test.skipIf(!hasDom)('a reply saved for a session that ended can move: the plain reply posts to its own `/to`', async () => {
  sessions = { sessions: [live('ses_other', 'pi')], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking(), personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  act(() => (el.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  act(() => (el.querySelector('[data-readdress-send]') as HTMLButtonElement).click());
  await settle();
  expect(posted.find((p) => p.path.endsWith(`/messages/${R1}/to`))?.body.to).toEqual({ host: 'pi', session: 'ses_other' });
});

test.skipIf(!hasDom)('a reply its live session took and will never deliver (`asker.stuck`): the line stops saying it is on its way, and it can move', async () => {
  // Without the claim: the live session gets it, so nothing offers the move.
  sessions = { sessions: [live('ses_asker', 'claude-code'), live('ses_other', 'pi')], asker: { session: 'ses_asker', live: true } };
  const waiting = await render(threadOf(asking(), personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(waiting.querySelector('[data-delivery]')?.getAttribute('data-delivery')).not.toBe('undelivered');
  expect(!!waiting.querySelector('[data-readdress-open]')).toBe(false);
  act(() => root?.unmount());
  host?.remove();
  sessions = { sessions: [live('ses_asker', 'claude-code'), live('ses_other', 'pi')], asker: { session: 'ses_asker', live: true, stuck: [R1] } };
  const el = await render(threadOf(asking(), personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  const line = el.querySelector('[data-delivery]');
  expect(line?.getAttribute('data-delivery')).toBe('undelivered');
  expect(line?.textContent).not.toContain('gets this');
  expect(line?.textContent).not.toContain('still gets it');
  act(() => (el.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  expect([...el.querySelectorAll('[data-readdress-session]')].map((row) => row.getAttribute('data-readdress-session'))).toEqual(['ses_other']);
  act(() => (el.querySelector('[data-readdress-send]') as HTMLButtonElement).click());
  await settle();
  expect(posted.find((p) => p.path.endsWith(`/messages/${R1}/to`))?.body.to).toEqual({ host: 'pi', session: 'ses_other' });
});

test.skipIf(!hasDom)('a reply to a session with its Inbox turned off: the line says it goes in when turned back on, and it can move', async () => {
  const connection = { busy: false, idle_since: '2026-10-11T10:48:00.000Z', send_now: false, inbox_off: true };
  sessions = { sessions: [live('ses_asker', 'claude-code', { inbox_off: true }), live('ses_other', 'pi')], asker: { session: 'ses_asker', live: true, connection } };
  const el = await render(threadOf(asking(), personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(el.querySelector('[data-delivery]')?.textContent).toContain(INBOX_OFF_REPLY_TEXT);
  act(() => (el.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  expect([...el.querySelectorAll('[data-readdress-session]')].map((row) => row.getAttribute('data-readdress-session'))).toEqual(['ses_other']);
  act(() => (el.querySelector('[data-readdress-send]') as HTMLButtonElement).click());
  await settle();
  expect(posted.find((p) => p.path.endsWith(`/messages/${R1}/to`))?.body.to).toEqual({ host: 'pi', session: 'ses_other' });
});

test.skipIf(!hasDom)('a reply to a session with its Inbox off and no other session running: the move says it goes in once that session turns it back on', async () => {
  const connection = { busy: false, idle_since: '2026-10-11T10:48:00.000Z', send_now: false, inbox_off: true };
  sessions = { sessions: [live('ses_asker', 'claude-code', { inbox_off: true })], asker: { session: 'ses_asker', live: true, connection } };
  const el = await render(threadOf(asking(), personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  act(() => (el.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  expect(el.querySelector('.ib-route .ib-why')?.textContent).toBe('No other session is running in ledger. It waits here and goes in when the Inbox is turned back on in that session.');
});

test.skipIf(!hasDom)('a session the reply already tags is not offered; with no other, neither is the move', async () => {
  sessions = { sessions: [live('ses_b', 'pi'), live('ses_c', 'pi')], asker: { session: 'ses_asker', live: false } };
  const tagged = () => personReply({ tags: [{ host: 'pi', session: 'ses_b', wakes: true, delivery: { host: 'pi', session: 'ses_b', state: 'delivered', at: '2026-10-11T10:51:00.000Z' } }] });
  const both = await render(threadOf(asking(), tagged()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  act(() => (both.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  expect([...both.querySelectorAll('[data-readdress-session]')].map((row) => row.getAttribute('data-readdress-session'))).toEqual(['ses_c']);
  act(() => root?.unmount());
  host?.remove();
  sessions = { sessions: [live('ses_b', 'pi')], asker: { session: 'ses_asker', live: false } };
  const only = await render(threadOf(asking(), tagged()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(!!only.querySelector('[data-readdress-open]')).toBe(false);
});

test.skipIf(!hasDom)('a tag not delivered yet, or a session the reply was handed away from, is still offered', async () => {
  sessions = { sessions: [live('ses_b', 'pi'), live('ses_c', 'pi')], asker: { session: 'ses_asker', live: false } };
  const at = '2026-10-11T10:51:00.000Z';
  const reply = personReply({
    tags: [
      { host: 'pi', session: 'ses_b', wakes: true },
      { host: 'pi', session: 'ses_c', wakes: true, handed_away: true, delivery: { host: 'pi', session: 'ses_c', state: 'delivered', at } },
    ],
  });
  const el = await render(threadOf(asking(), reply), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  act(() => (el.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  expect([...el.querySelectorAll('[data-readdress-session]')].map((row) => row.getAttribute('data-readdress-session'))).toEqual(['ses_b', 'ses_c']);
});

test.skipIf(!hasDom)('a reply the session itself already read is not offered', async () => {
  sessions = { sessions: [live('ses_other', 'pi')], asker: { session: 'ses_asker', live: false } };
  const opened = asking();
  const el = await render(threadOf({ ...opened, agent_checked_seq: 9 }, personReply({ seq: 2 })), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(!!el.querySelector('[data-delivery]')).toBe(true);
  expect(!!el.querySelector('[data-readdress-open]')).toBe(false);
});

test.skipIf(!hasDom)('the session came back as the person moved the reply: the form closes, with no refusal to read', async () => {
  sessions = { sessions: [live('ses_other', 'pi')], asker: { session: 'ses_asker', live: false } };
  moveRefusal = 'session_still_live';
  const el = await render(threadOf(asking(), personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  act(() => (el.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  act(() => (el.querySelector('[data-readdress-send]') as HTMLButtonElement).click());
  await settle();
  expect(!!el.querySelector('[data-readdress-choice]')).toBe(false);
  expect(!!el.querySelector('.ib-route-error')).toBe(false);
});

test.skipIf(!hasDom)('an older linked machine refuses a plain move: the form stays open and says so', async () => {
  sessions = { sessions: [live('ses_other', 'pi')], asker: { session: 'ses_asker', live: false } };
  moveRefusal = 'not_addressed';
  const el = await render(threadOf(asking(), personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  act(() => (el.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  act(() => (el.querySelector('[data-readdress-send]') as HTMLButtonElement).click());
  await settle();
  expect(!!el.querySelector('[data-readdress-choice]')).toBe(true);
  expect(el.querySelector('.ib-route-error')?.textContent).toBe('Refused.');
});

test.skipIf(!hasDom)('after a move: the next reply answers the moved one, and it is to the new session', async () => {
  // The session that asked reads as ended, as it does in the window.
  sessions = { sessions: [live('ses_other', 'pi')] };
  liveness = { ses_asker: false, ses_other: true };
  const moved = personReply({ to: { host: 'pi', session: 'ses_other' }, took_over: true, delivery: { host: 'pi', session: 'ses_other', state: 'delivered', at: '2026-10-11T10:53:00.000Z' } });
  const el = await render(threadOf(asking(), moved), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  await writeReply(el);
  expect(pill(el)?.getAttribute('aria-label')).toContain('To Pi');
  expect(pill(el)?.getAttribute('aria-label')).not.toContain('ended');
  act(() => button(el, 'Send').click());
  await settle();
  expect(pillList(el)).toBeNull();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${R1}/reply`);
});

// A launched agent that stopped is not "ended": a reply starts it again. Only that session: another agent in the same
// thread that ended is gone as it is anywhere, and a stopped launched session never reads as ended because of whom the
// words go to.
const LAUNCHED_ROOT = 'msg_01M4H6G73M9H3Z32T859E72L00';
const LAUNCHED_ASKER = { kind: 'agent' as const, host: 'claude-code', session: 'ses_launched', name: null };
const TAGGED_AGENT = { kind: 'agent' as const, host: 'claude-code', session: 'ses_tagged', name: null };
const stoppedRun = { state: 'stopped', launch_id: 'lch_a', agent: 'claude-code', project: 'ledger', folder: '/work/ledger', since: '2026-10-11T10:50:00.000Z', again: false, stopped_by_person: true, cause: null, untrusted: false, attach_command: null } as InboxRun;

/** A thread the person launched (its root names the session), its agent's question, then a tagged agent's message. */
function launchedThread(picked: boolean): InboxThread {
  const inThread = { project_id: PROJECT.id, thread_id: LAUNCHED_ROOT, subject: null, resolved_at: null, idempotency_key: null };
  return {
    thread_id: LAUNCHED_ROOT,
    project: PROJECT,
    subject: 'Fix the sync',
    thread_name: null,
    resolved_at: null,
    messages: [
      {
        ...inThread,
        id: LAUNCHED_ROOT,
        reply_to: null,
        author: { kind: 'person' },
        started_by_person: true,
        to: { host: 'claude-code', session: 'ses_launched' },
        subject: 'Fix the sync',
        body: 'Fix the sync.',
        created_at: '2026-10-11T10:40:00.000Z',
        idempotency_key: 'k-root',
        launch: { id: 'lch_a', agent: 'claude-code', session_ref: 'sa', folder: '/work/ledger', scratch: false, started_at: '2026-10-11T10:40:00.000Z' },
      } as InboxMessageWire,
      { ...inThread, id: M1, reply_to: LAUNCHED_ROOT, author: LAUNCHED_ASKER, body: BODY, created_at: '2026-10-11T10:41:00.000Z', questions: questions(picked).map((q) => ({ ...q, asked_by_agent_id: 'ses_launched' })), wakes: true },
      { ...inThread, id: R1, reply_to: M1, author: TAGGED_AGENT, body: 'Tagged in: the bucket is yours to choose.', created_at: '2026-10-11T10:45:00.000Z', wakes: true },
    ],
  };
}

test.skipIf(!hasDom)('a launched thread, its stopped agent the only one: never "ended", and the reply goes to it, which starts it again', async () => {
  liveness = { ses_launched: false };
  sessions = { sessions: [live('ses_other', 'pi')] };
  const thread = launchedThread(false);
  const el = await render({ ...thread, messages: thread.messages.slice(0, 2) }, null, stoppedRun);
  expect(el.querySelector('[data-session-ended]')).toBeNull();
  expect(el.querySelector('[data-asker-ended]')).toBeNull();
  await writeReply(el);
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(replies().map((r) => [r.path, r.body.to ?? null])).toEqual([[`/api/inbox/messages/${M1}/reply`, null]]);
});

const SAVED_REPLY = 'msg_01M4H6G73M9H3Z32T859E72L09';
const savedIn = (asked: InboxMessageWire, replyTo: string, to?: { host: string; session: string }) =>
  ({ ...asked, id: SAVED_REPLY, reply_to: replyTo, author: { kind: 'person' }, questions: undefined, wakes: undefined, ...(to ? { to } : {}), body: 'Carry on.', created_at: '2026-10-11T10:50:00.000Z', idempotency_key: 'k-saved' }) as InboxMessageWire;
const SAVED_AT = { at: '2026-10-11T10:52:00.000Z', checked_at: null };

test.skipIf(!hasDom)('a launched thread, a plain reply for its own agent: stopped, the reply starts it, so no move; gone, the line offers the move', async () => {
  liveness = { ses_launched: false };
  sessions = { sessions: [live('ses_other', 'pi')] };
  const thread = launchedThread(false);
  const [rootMessage, asked] = thread.messages as [InboxMessageWire, InboxMessageWire];
  const withSaved = { ...thread, messages: [rootMessage, asked, savedIn(asked, M1)] };
  const stopped = await render(withSaved, SAVED_AT, stoppedRun);
  expect(stopped.querySelector('[data-run]')?.getAttribute('data-run')).toBe('stopped');
  expect(!!stopped.querySelector('[data-readdress-open]')).toBe(false);
  act(() => root?.unmount());
  host?.remove();
  const gone = await render(withSaved, SAVED_AT, { ...stoppedRun, state: 'missing' });
  expect(gone.querySelector('[data-run]')?.textContent).toContain('or send the reply to another session');
  act(() => (gone.querySelector('[data-readdress-open]') as HTMLButtonElement).click());
  await settle();
  act(() => (gone.querySelector('[data-readdress-send]') as HTMLButtonElement).click());
  await settle();
  expect(posted.find((p) => p.path.endsWith(`/messages/${SAVED_REPLY}/to`))?.body.to).toEqual({ host: 'pi', session: 'ses_other' });
});

test.skipIf(!hasDom)('a launched thread, its agent gone: the words and the form only while the reply can move', async () => {
  liveness = { ses_launched: false };
  sessions = { sessions: [live('ses_other', 'pi')] };
  const thread = launchedThread(false);
  const [rootMessage, asked] = thread.messages as [InboxMessageWire, InboxMessageWire];
  const gone = { ...stoppedRun, state: 'missing' } as typeof stoppedRun;
  const OFFER = 'or send the reply to another session';
  const read = async (t: InboxThread) => {
    const el = await render(t, SAVED_AT, gone);
    const seen = { words: !!el.querySelector('[data-run]')?.textContent?.includes(OFFER), form: !!el.querySelector('[data-readdress-open]') };
    act(() => root?.unmount());
    host?.remove();
    return seen;
  };
  const saved = savedIn(asked, M1);
  const withSaved = { ...thread, messages: [rootMessage, asked, saved] };
  expect(await read(withSaved)).toEqual({ words: true, form: true });
  // Taken already, by delivery or by a read that settled it: refused as already delivered.
  const taken = { ...saved, delivery: { host: 'claude-code', session: 'ses_launched', state: 'delivered', at: '2026-10-11T10:51:00.000Z' } } as InboxMessageWire;
  expect(await read({ ...thread, messages: [rootMessage, asked, taken] })).toEqual({ words: false, form: false });
  const read9 = { ...rootMessage, agent_checked_seq: 9 } as InboxMessageWire;
  expect(await read({ ...thread, messages: [read9, asked, { ...saved, seq: 2 } as InboxMessageWire] })).toEqual({ words: false, form: false });
  // Archived: refused as resolved.
  const at = '2026-10-11T11:00:00.000Z';
  expect(await read({ ...thread, resolved_at: at, messages: [{ ...rootMessage, resolved_at: at }, asked, saved] })).toEqual({ words: false, form: false });
  // Every other live session took it through a tag: nowhere to send it, and no form.
  const tagged = { ...saved, tags: [{ host: 'pi', session: 'ses_other', wakes: true, delivery: { host: 'pi', session: 'ses_other', state: 'delivered', at: '2026-10-11T10:51:00.000Z' } }] } as InboxMessageWire;
  expect(await read({ ...thread, messages: [rootMessage, asked, tagged] })).toEqual({ words: false, form: false });
  // No other session running: the words say nothing of it; the form stays, since opening it reads the sessions again.
  sessions = { sessions: [] };
  expect((await read(withSaved)).words).toBe(false);
});

test.skipIf(!hasDom)('a launched thread, a plain reply for a tagged agent that ended: a move, and no line saying the reply starts the launched agent', async () => {
  liveness = { ses_launched: false, ses_tagged: false };
  sessions = { sessions: [live('ses_other', 'pi')] };
  const thread = launchedThread(false);
  const [rootMessage, asked, tagged] = thread.messages as [InboxMessageWire, InboxMessageWire, InboxMessageWire];
  const el = await render({ ...thread, messages: [rootMessage, asked, tagged, savedIn(asked, R1)] }, SAVED_AT, stoppedRun);
  expect(!!el.querySelector('[data-readdress-open]')).toBe(true);
  expect(!!el.querySelector('[data-run]')).toBe(false);
});

test.skipIf(!hasDom)('a launched thread, its agent stopped, a reply aimed at a session that ended: a move, and no line saying the reply starts the launched agent', async () => {
  liveness = { ses_launched: false, ses_c: false };
  sessions = { sessions: [live('ses_other', 'pi')] };
  const thread = launchedThread(false);
  const [rootMessage, asked] = thread.messages as [InboxMessageWire, InboxMessageWire];
  const el = await render({ ...thread, messages: [rootMessage, asked, savedIn(asked, M1, { host: 'pi', session: 'ses_c' })] }, SAVED_AT, stoppedRun);
  expect(!!el.querySelector('[data-run]')).toBe(false);
  expect(!!el.querySelector('[data-readdress-open]')).toBe(true);
});

test.skipIf(!hasDom)('a launched root moved before it started, a reply on the session it moved to: no "isn\'t on this computer" line and no move', async () => {
  liveness = { ses_c: true };
  sessions = { sessions: [live('ses_c', 'pi'), live('ses_other', 'pi')] };
  const thread = launchedThread(false);
  const [rootMessage, asked] = thread.messages as [InboxMessageWire, InboxMessageWire];
  const moved = { ...rootMessage, to: { host: 'pi', session: 'ses_c' }, launch: { ...rootMessage.launch!, session_ref: null } } as InboxMessageWire;
  const el = await render({ ...thread, messages: [moved, savedIn(asked, LAUNCHED_ROOT, { host: 'pi', session: 'ses_c' })] }, SAVED_AT, { ...stoppedRun, state: 'missing' });
  expect(!!el.querySelector('[data-run]')).toBe(false);
  expect(!!el.querySelector('[data-readdress-open]')).toBe(false);
});

test.skipIf(!hasDom)('a launched root moved to another session that then ended: that session reads as ended, though the launched agent would start again', async () => {
  liveness = { ses_launched: false, ses_c: false };
  sessions = { sessions: [live('ses_other', 'pi')] };
  const thread = launchedThread(false);
  const [rootMessage, asked] = thread.messages as [InboxMessageWire, InboxMessageWire];
  const moved = { ...rootMessage, to: { host: 'pi', session: 'ses_c' }, launch: { ...rootMessage.launch!, session: 'ses_launched' } } as InboxMessageWire;
  const answered = { ...asked, reply_to: LAUNCHED_ROOT, author: { kind: 'agent', host: 'pi', session: 'ses_c', name: null }, questions: undefined, wakes: true } as InboxMessageWire;
  const el = await render({ ...thread, messages: [moved, answered] }, null, stoppedRun);
  expect(el.querySelector(`[data-message-article="${M1}"] [data-session-ended]`)).not.toBeNull();
});

test.skipIf(!hasDom)('a launched thread, the words going to a tagged agent that ended: the ended note shows, so the reply does not wait on it unsaid', async () => {
  liveness = { ses_launched: true, ses_tagged: false };
  sessions = { sessions: [live('ses_launched', 'claude-code', { wrote_thread: true })] };
  const el = await render(launchedThread(false), null, null);
  expect(el.querySelector(`[data-message-article="${R1}"] [data-session-ended]`)).not.toBeNull();
  expect(el.querySelector('[data-asker-ended]')).not.toBeNull();
});

test.skipIf(!hasDom)("a launched thread: a pick on the stopped launched session's question, the words for a live agent: no ended choice, the answer goes to the launched session, which it starts again", async () => {
  liveness = { ses_launched: false, ses_tagged: true };
  sessions = { sessions: [live('ses_tagged', 'claude-code', { wrote_thread: true })] };
  const el = await render(launchedThread(true), null, stoppedRun);
  act(() => button(el, 'Edit draft').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'And keep the logs bucket.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  await settle();
  expect(el.querySelector(`[data-message-article="${M1}"] [data-session-ended]`)).toBeNull();
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(el.querySelector('[data-route-choice]')).toBeNull();
  expect(pillList(el)).toBeNull();
  expect(replies().map((r) => [r.path.includes(M1) ? 'launched' : 'tagged', r.body.words, r.body.to ?? null])).toEqual([
    ['launched', '', null],
    ['tagged', 'And keep the logs bucket.', null],
  ]);
});

test.skipIf(!hasDom)('a reply no connection wakes, settled by another agent\'s read: the line says who read it; with no record, Delivered', async () => {
  const at = '2026-10-11T18:25:00.000Z';
  const noWake = threadOf({ ...asking(false, false), author: { ...ASKER, host: 'cursor', session: 'cursor-1' } }, personReply());
  const read = await render(noWake, { at: '2026-10-11T10:52:00.000Z', checked_at: at, read_by: 'claude-code' });
  expect(read.querySelector('[data-delivery]')?.textContent).toBe(`Read by Claude Code, ${whenTime(at)}`);
  act(() => root?.unmount());
  host?.remove();
  const old = await render(noWake, { at: '2026-10-11T10:52:00.000Z', checked_at: at });
  expect(old.querySelector('[data-delivery]')?.textContent).toBe(`Delivered to Cursor, ${whenTime(at)}`);
});

// A brand-new session for the reply (approval "reply to a brand-new session", option A "A row in the list"): when the
// session asked has ended and its machine can start an agent, the list gets one start row. The failures this catches: an
// agent started without the person picking it (the ended session must stay the default), a row offered where nothing
// can start, a Send that starts two, and the new session not taking the next reply.
const CAN_START = {
  agents: [
    { agent: 'pi', name: 'Pi' },
    { agent: 'claude-code', name: 'Claude Code', choices: { models: ['opus'], efforts: ['high'], effort_word: 'Effort', last: { model: 'opus' } } },
  ],
  projects: [{ id: PROJECT.id, name: 'ledger', root: PROJECT.root, exists: true }],
};
const startRow = (el: HTMLElement) => el.querySelector('[data-recipient-start]');

test.skipIf(!hasDom)('nothing live, the machine can start Claude Code: the list offers "New Claude Code session in ledger" last, the ended session stays the default, and nothing starts unpicked', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  launchBlock = CAN_START;
  const el = await render(threadOf(asking()));
  // Before replying: the note's "send it to another session" words, and the foot's Send to another session.
  expect(el.querySelector('[data-asker-ended]')?.getAttribute('data-asker-ended')).toBe('live');
  expect(inFoot(el, 'Send to another session')).toBe(true);
  await writeReply(el);
  expect(pill(el)?.getAttribute('aria-label')).toBe('To Claude Code, ended. Change who gets this reply');
  // Send stops once to show the list: the start row last, the ended session ticked.
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(0);
  expect(pillRows(el)).toEqual([
    ['ses_asker', 'Claude Code', 'ended'],
    ['new:claude-code', 'New Claude Code session', null],
  ]);
  const start = startRow(el)!;
  expect(start.querySelector('.ib-rpick-name')?.getAttribute('aria-label')).toBe('New Claude Code session in ledger');
  expect(start.querySelector('.ib-cp-stin')?.textContent).toBe('in ledger');
  expect(start.hasAttribute('data-on')).toBe(false);
  // Pressed again, unpicked: the reply waits for the ended session, as before; nothing starts.
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)('picked: the pill reads "to New Claude Code session", and Send posts one reply that starts it, with the folder and the machine\'s last model; a second press sends nothing more', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  launchBlock = CAN_START;
  let answer: () => void = () => {};
  const el = await render(threadOf(asking()));
  await writeReply(el);
  act(() => pill(el)!.click());
  pickOnly(el, 'new:claude-code');
  await settle();
  expect(pill(el)?.getAttribute('aria-label')).toBe('To New Claude Code session. Change who gets this reply');
  expect(pill(el)?.querySelector('.ib-rto-full')?.textContent).toBe('New Claude Code session');
  // The first Send's post waits: a second press meanwhile sends nothing more.
  const held = new Promise<void>((resolve) => (answer = resolve));
  const slow = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/reply')) await held;
    return slow(input, init);
  }) as typeof fetch;
  act(() => button(el, 'Send').click());
  act(() => button(el, 'Send').click());
  answer();
  await settle();
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${M1}/reply`);
  expect(replies()[0]!.body.to).toEqual({ launch: { agent: 'claude-code', project_id: PROJECT.id, model: 'opus' } });
});

// A reply that starts a session on a connection that died without a word (a phone between networks): Send still ends,
// at the start's longer limit, and Send again is the same reply under the same key, which the Inbox answers again and
// starts nothing (inbox-reply-launch.ts `prepare`: a key it holds starts no launch). The failure this catches: Send
// held for good (every other thread saying a reply is still sending), or a second agent started for one reply.
test.skipIf(!hasDom)('picked, the start\'s POST never answers: Send ends with the line that it may not have gone, and Send again posts the same key, so no second session starts', async () => {
  const { setWriteIdleForTests } = await import('./apiWrite');
  const { sendErrors, unconfirmed } = await import('./data/actions/sendLanded');
  setWriteIdleForTests(40);
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  launchBlock = CAN_START;
  const thread = threadOf(asking());
  const base = globalThis.fetch;
  let hang = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // A thread's first read may ask for its owner (`?machines=1`): matched by pathname.
    const path = String(input).replace('?machines=1', '');
    // The read back by key: the thread as the Inbox holds it (the hung reply not in it).
    if (!init?.method && path.endsWith(`/threads/${M1}`)) return Response.json({ serverSession: 's', thread });
    if (path.endsWith('/reply') && hang) {
      posted.push({ path, body: JSON.parse(String(init!.body)) });
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
    }
    return base(input, init);
  }) as typeof fetch;
  try {
    const el = await render(thread);
    await writeReply(el);
    act(() => pill(el)!.click());
    pickOnly(el, 'new:claude-code');
    await settle();
    act(() => button(el, 'Send').click());
    const line = () => el.querySelector('.ib-pfoot .ib-error[role="alert"]')?.textContent ?? '';
    for (let i = 0; i < 100 && !line().includes('may not have gone'); i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(line()).toContain('The reply may not have gone.');
    expect(replies()).toHaveLength(1);
    // Now the Inbox answers: it holds the key, so it answers that reply again (`replayed`) and starts nothing.
    hang = false;
    replyAnswer = () => Response.json({ reply: {}, questions: [], replayed: true });
    act(() => button(el, 'Send').click());
    for (let i = 0; i < 100 && replies().length < 2; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    await settle();
    expect(replies()).toHaveLength(2);
    expect(replies()[1]!.body.to).toEqual({ launch: { agent: 'claude-code', project_id: PROJECT.id, model: 'opus' } });
    expect(replies()[1]!.body.idempotency_key).toBe(replies()[0]!.body.idempotency_key as string);
  } finally {
    setWriteIdleForTests(null);
    unconfirmed.clear();
    sendErrors.clear();
  }
});

test.skipIf(!hasDom)('the asking agent cannot be started there: the first agent that can; none can, or starting is off: no row, and Send saves at once as before', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  launchBlock = { ...CAN_START, agents: [{ agent: 'pi', name: 'Pi' }] };
  const el = await render(threadOf(asking()));
  await writeReply(el);
  act(() => button(el, 'Send').click());
  await settle();
  expect(pillRows(el).at(-1)).toEqual(['new:pi', 'New Pi session', null]);

  for (const block of [{ ...CAN_START, agents: [] }, null]) {
    act(() => root?.unmount());
    host?.remove();
    posted = [];
    launchBlock = block;
    const none = await render(threadOf(asking()));
    expect(inFoot(none, 'Send to another session')).toBe(false);
    await writeReply(none);
    expect(pill(none)).toBeNull();
    act(() => button(none, 'Send').click());
    await settle();
    expect(replies()).toHaveLength(1);
    expect(replies()[0]!.body.to).toBeUndefined();
  }
});

test.skipIf(!hasDom)('after the Send: the reply reads "to Claude Code (another session)" with the starting line under it, and the next reply goes to the new session with no ended note', async () => {
  sessions = { sessions: [] };
  liveness = { ses_asker: false };
  launchBlock = CAN_START;
  const launch = { id: 'lch_r', agent: 'claude-code', session_ref: null, folder: '/work/ledger', scratch: false, started_at: '2026-10-11T10:52:00.000Z' };
  const started = personReply({ to: { host: 'claude-code', session: 'launch:lch_r' }, took_over: true, launch } as Partial<InboxMessageWire>);
  const run = { state: 'starting', launch_id: 'lch_r', agent: 'claude-code', project: 'ledger', folder: '/work/ledger', since: '2026-10-11T10:52:00.000Z', again: false, stopped_by_person: false, cause: null, untrusted: false, attach_command: null } as InboxRun;
  const el = await render(threadOf(asking(), started), { at: '2026-10-11T10:52:00.000Z', checked_at: null }, run);
  expect(el.querySelector(`[data-message-article="${R1}"] .ib-to`)?.textContent).toBe('to Claude Code (another session)');
  expect(el.querySelector('[data-run]')?.textContent).toContain('Starting Claude Code in ledger');
  expect(el.querySelector('[data-asker-ended]')).toBeNull();
  await writeReply(el, 'And alert after the third try.');
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${R1}/reply`);
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)('on a phone: the sheet ends with the start row, "in ledger" on the line under; picked, the control shows the "+" with the mark and Send starts it', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  launchBlock = CAN_START;
  const el = await render(threadOf(asking()), null, undefined, { phone: true });
  act(() => button(el, 'Send to another session').click());
  await settle();
  await settle();
  const sheet = pillList(el) as HTMLElement;
  const rows = [...sheet.querySelectorAll('[data-recipient-row]')];
  expect(rows.map((r) => [r.getAttribute('data-recipient-row'), r.querySelector('.ib-sheet-t')?.textContent, r.querySelector('.ib-sheet-d')?.textContent ?? null])).toEqual([
    ['ses_asker', 'Claude Code', 'ended'],
    ['new:claude-code', 'New Claude Code session', 'in ledger'],
  ]);
  expect(rows[1]!.getAttribute('aria-label')).toBe('New Claude Code session in ledger');
  await act(async () => (rows[1] as HTMLElement).click());
  await settle();
  expect(pill(el)?.querySelector('.ib-cp-plus')).not.toBeNull();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, WORDS);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies().map((r) => r.body.to)).toEqual([{ launch: { agent: 'claude-code', project_id: PROJECT.id, model: 'opus' } }]);
});

/** A post from `plannotator inbox call` in a shell that names no session (a script): no session, no host, no wake. */
const SCRIPT_ID = 'msg_01M4H7SCR1PT0000000000000S';
function scripted(extra: Partial<InboxMessageWire> = {}): InboxMessageWire {
  return {
    id: SCRIPT_ID,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: M1,
    author: { kind: 'agent', host: null, session: null, name: null },
    subject: null,
    body: 'Disk at 91% on node 3.',
    created_at: '2026-10-11T10:45:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    ...extra,
  };
}

test.skipIf(!hasDom)('a script posts after the session that wrote: the plain reply answers that session\'s message, named, with no `to` and no "another session"', async () => {
  sessions = { sessions: [live('ses_asker', 'claude-code', { wrote_thread: true })], asker: { session: 'ses_asker', live: true } };
  const el = await render(threadOf(asking(), scripted()));
  await writeReply(el);
  expect(el.querySelector('[data-asker-ended]')).toBeNull();
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${M1}/reply`);
  expect(replies()[0]!.body.to).toBeUndefined();

  act(() => root?.unmount());
  host?.remove();
  const at = '2026-10-11T10:52:00.000Z';
  const after = await render(threadOf(asking(), scripted(), personReply({ delivery: { state: 'delivered', host: 'claude-code', session: 'ses_asker', at } })), { at, checked_at: at });
  expect(after.querySelector('[data-delivery]')?.textContent).toBe(`Delivered to Claude Code, ${whenTime(at)}`);
  expect(after.textContent).not.toContain('another');
});

test.skipIf(!hasDom)('a script posts after a session that has ended: the ended note and flow are that session\'s, as for a reply to its own message', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  const el = await render(threadOf(asking(), scripted()));
  await writeReply(el);
  const note = el.querySelector('[data-asker-ended]') as HTMLElement;
  expect(note.getAttribute('data-asker-ended')).toBe('none-live');
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${M1}/reply`);
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)('the person answers the script\'s own question: that reply, words and all, is the script\'s, as before', async () => {
  sessions = { sessions: [live('ses_asker', 'claude-code', { wrote_thread: true })], asker: { session: 'ses_asker', live: true } };
  const el = await render(threadOf(asking(), scripted({ body: BODY, questions: questions(true, SCRIPT_ID) })));
  // A saved pick: the box opens from the foot's Edit draft.
  act(() => button(el, 'Edit draft').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, WORDS);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${SCRIPT_ID}/reply`);
  expect(replies()[0]!.body.words).toBe(WORDS);
});

test.skipIf(!hasDom)('a thread only a script wrote in: the reply is the script\'s, and its line names it Script', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const only = scripted({ id: M1, reply_to: null, subject: 'Disk alert' });
  const el = await render(threadOf(only));
  await writeReply(el);
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${M1}/reply`);
  expect(replies()[0]!.body.to).toBeUndefined();

  act(() => root?.unmount());
  host?.remove();
  const after = await render(threadOf(only, personReply({ body: WORDS })), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(after.querySelector('[data-delivery] .ib-dl-text')?.textContent).toBe('Saved for Script. It sees it when it next reads this thread.');
});

test.skipIf(!hasDom)('the script\'s own question answered after the session that wrote ended: the sent line is the script\'s, never "That session has ended"', async () => {
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  liveness = { ses_asker: false };
  const answered = scripted({ body: BODY, questions: questions(false, SCRIPT_ID).map((q) => ({ ...q, state: 'sent' as const, revision: 1, sent_revision: 1 })) });
  const el = await render(threadOf(asking(), answered, personReply({ reply_to: SCRIPT_ID })), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(el.querySelector('[data-delivery] .ib-dl-text')?.textContent).toBe('Saved for Script. It sees it when it next reads this thread.');
});

// A super thread's event: no session wrote it, so without an agent nobody gets the reply. The failures these catch: no
// way to start one, one started unpicked, and the line claiming the feed will read the reply.
const FEED_EVENT = {
  ...asking(false, false),
  author: { kind: 'agent', host: 'github', session: null, name: 'GitHub' },
  body: 'mira asked you to review this pull request.',
  questions: [],
  super_event: { super_id: 'sch_1', source: 'github', key: 'gh:acme/ledger#42', grouping: 'per_item' },
} as unknown as InboxMessageWire;
const FEED_CAN_START = { ...CAN_START, agents: [CAN_START.agents[1]!], repos: { 'github.com/acme/ledger': [PROJECT.id] } };

test.skipIf(!hasDom)("a super thread's event: the start row is offered, unpicked; Send without it starts nothing; picked, the reply starts it, and picked again it is taken off", async () => {
  sessions = { sessions: [] };
  launchBlock = FEED_CAN_START;
  let el = await render(threadOf(FEED_EVENT));
  await writeReply(el);
  expect(pill(el)?.getAttribute('aria-label')).toBe('To no agent. Change who gets this reply');
  act(() => pill(el)!.click());
  expect(startRow(el)?.querySelector('.ib-rpick-name')?.getAttribute('aria-label')).toBe('New Claude Code session in ledger');
  expect(startRow(el)?.hasAttribute('data-on')).toBe(false);
  pickOnly(el, 'new:claude-code');
  await settle();
  expect(pill(el)?.getAttribute('aria-label')).toBe('To New Claude Code session. Change who gets this reply');
  if (!pillList(el)) act(() => pill(el)!.click());
  pickOnly(el, 'new:claude-code');
  await settle();
  expect(pill(el)?.getAttribute('aria-label')).toBe('To no agent. Change who gets this reply');
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toBeUndefined();

  act(() => root?.unmount());
  host?.remove();
  posted = [];
  resetReplyDraftPageForTests();
  localStorage.clear();
  el = await render(threadOf(FEED_EVENT));
  await writeReply(el);
  act(() => pill(el)!.click());
  pickOnly(el, 'new:claude-code');
  await settle();
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${M1}/reply`);
  expect(replies()[0]!.body.to).toEqual({ launch: { agent: 'claude-code', project_id: PROJECT.id, model: 'opus' } });
});

test.skipIf(!hasDom)("a super thread's event with starting agents off: no recipient to pick, and the sent line does not say the feed will read it", async () => {
  sessions = { sessions: [] };
  const el = await render(threadOf(FEED_EVENT, personReply()), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(el.querySelector('[data-delivery]')?.textContent).toStartWith('Saved in this thread. No agent gets it.');
  await writeReply(el);
  expect(pill(el)).toBeNull();
});
