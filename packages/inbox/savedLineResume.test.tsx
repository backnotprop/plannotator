/**
 * The saved line's Resume (approval "resume-on-reply", option B, 2026-11-28), as the thread pane draws it: a person's
 * reply saved for a session that ended, where that session's agent on the thread's machine resumes a session it never
 * started (`adopts` in its launch block; OpenCode on a real machine), is a card with "Resume <agent>" beside Send to
 * another session. Held writes for a linked computer: heldControls.test.tsx. The server: inbox-resume-saved.test.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No Inbox server: fetch is stubbed.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-10-11T10:00:00.000Z' };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const R1 = 'msg_01M4H8QK2V7D9C1X5RZ3N0AB4T';
const SAVED_AT = { at: '2026-10-11T10:52:00.000Z', checked_at: null };

/** The ended session's question: it came through a waking connection, so it can be known to have ended. */
function asking(): InboxMessageWire {
  return {
    id: M1,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_asker', name: null },
    subject: 'Retry policy for the nightly ledger sync',
    body: 'How should the nightly sync retry?',
    created_at: '2026-10-11T10:41:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
}

function personReply(extra: Partial<InboxMessageWire> = {}): InboxMessageWire {
  return { id: R1, project_id: PROJECT.id, thread_id: M1, reply_to: M1, author: { kind: 'person' }, subject: null, body: 'Retry 3 times with backoff.', created_at: '2026-10-11T10:52:00.000Z', resolved_at: null, idempotency_key: 'k', ...extra };
}

const threadOf = (...messages: InboxMessageWire[]): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'Retry policy for the nightly ledger sync', thread_name: null, resolved_at: null, messages });

const CAN_START = {
  agents: [
    { agent: 'pi', name: 'Pi' },
    { agent: 'claude-code', name: 'Claude Code' },
  ],
  projects: [{ id: PROJECT.id, name: 'ledger', root: PROJECT.root, exists: true }],
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let sessions: { sessions: unknown[]; asker?: { session: string; live: boolean } } = { sessions: [] };
/** The machine's launch block (`GET /api/inbox/sessions`): whether its agent resumes the session. */
let launchBlock: Record<string, unknown> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  sessions = { sessions: [], asker: { session: 'ses_asker', live: false } };
  launchBlock = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      if (path.endsWith('/reply')) return Response.json({ reply: {}, questions: [], replayed: false });
      return Response.json({ questions: [] });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) {
      const launch = launchBlock && path.startsWith('/api/inbox/sessions') ? { launch: launchBlock } : {};
      return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, ...sessions, ...launch });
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

async function render(thread: InboxThread, sent: { at: string; checked_at: string | null } | null = null) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={thread} sent={sent} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
  await settle();
  return host;
}

function button(el: HTMLElement, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found as HTMLButtonElement;
}

async function writeReply(el: HTMLElement) {
  act(() => button(el, 'Reply').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, 'Retry 3 times with backoff.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const pillRows = (el: HTMLElement) => [...el.querySelectorAll('[data-recipient-row]')].map((r) => r.getAttribute('data-recipient-row'));

// The failures these catch: a Resume where it can't
// work, a second start from a second press, a busy button that never ends or a line that stays after it came back, a
// failure that loses the reply or its buttons, and the reply box's Resume row (option A, not chosen) coming back.
const ADOPTS = { ...CAN_START, agents: CAN_START.agents.map((a) => (a.agent === 'claude-code' ? { ...a, adopts: true } : a)) };
const SAVED_WORDS = "Saved for Claude Code. That session has ended; it gets this only if it's resumed.";
const resumeLaunch = (extra: Record<string, unknown> = {}) => ({ id: 'lch_r1', agent: 'claude-code', folder: PROJECT.root, started_at: '2026-10-11T10:53:00.000Z', adopted_session: 'ses_asker', ...extra }) as never;
const resumeButton = (el: HTMLElement) => el.querySelector('[data-resume-saved]') as HTMLButtonElement | null;
const savedCard = (el: HTMLElement) => el.querySelector('[data-saved-ended]');
async function again(thread: InboxThread) {
  act(() => root?.unmount());
  host?.remove();
  return render(thread, SAVED_AT);
}

test.skipIf(!hasDom)('the saved line, its agent resumes there: one card, the same words, "Resume Claude Code" beside Send to another session; the reply list has no Resume row', async () => {
  launchBlock = ADOPTS;
  const el = await render(threadOf(asking(), personReply()), SAVED_AT);
  const card = savedCard(el)!;
  expect(card.getAttribute('data-saved-look')).toBe('card');
  expect(card.classList.contains('ib-undl')).toBe(true);
  expect([...el.querySelectorAll('[data-delivery] .ib-dl-text')].map((t) => t.textContent)).toEqual([SAVED_WORDS]);
  expect(card.querySelector('[data-resume-saved]')?.textContent?.trim()).toBe('Resume Claude Code');
  expect(!!card.querySelector('[data-readdress-open]')).toBe(true);
  expect(resumeButton(el)!.disabled).toBe(false);
  // Before a reply: the list offers the ended session and a new one, never "Resume this … session".
  const fresh = await again(threadOf(asking()));
  await writeReply(fresh);
  act(() => button(fresh, 'Send').click());
  await settle();
  expect(pillRows(fresh)).toEqual(['ses_asker', 'new:claude-code']);
});

test.skipIf(!hasDom)('no Resume where it can\'t work: an agent that doesn\'t resume from outside, no launch block, a delivered reply, a session still there; the line is as before', async () => {
  const today = (el: HTMLElement) => ({
    resume: !!resumeButton(el),
    card: !!savedCard(el),
    words: el.querySelector('.ib-delivered:not(.ib-undl) .ib-dl-text')?.textContent ?? null,
    move: !!el.querySelector('[data-readdress-open]'),
  });
  launchBlock = CAN_START;
  expect(today(await render(threadOf(asking(), personReply()), SAVED_AT))).toEqual({ resume: false, card: false, words: SAVED_WORDS, move: true });
  launchBlock = null;
  expect(today(await again(threadOf(asking(), personReply())))).toEqual({ resume: false, card: false, words: SAVED_WORDS, move: true });
  launchBlock = ADOPTS;
  const delivered = personReply({ delivery: { host: 'claude-code', session: 'ses_asker', state: 'delivered', at: '2026-10-11T10:53:00.000Z' } } as Partial<InboxMessageWire>);
  expect(today(await again(threadOf(asking(), delivered)))).toMatchObject({ resume: false, card: false, move: false });
  sessions = { sessions: [], asker: { session: 'ses_asker', live: true } };
  expect(today(await again(threadOf(asking(), personReply())))).toMatchObject({ resume: false, card: false, move: false });
});

test.skipIf(!hasDom)('one press: busy at once, a second press sends nothing, busy while it starts, and once the session took it the saved line goes', async () => {
  launchBlock = ADOPTS;
  let answer!: () => void;
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/resume')) {
      posted.push({ path: String(input), body: JSON.parse(String(init!.body)) });
      await new Promise<void>((done) => (answer = done));
      return Response.json({ message: {} });
    }
    return base(input, init);
  }) as typeof fetch;
  const el = await render(threadOf(asking(), personReply()), SAVED_AT);
  act(() => resumeButton(el)!.click());
  expect(resumeButton(el)!.disabled).toBe(true);
  expect(resumeButton(el)!.getAttribute('aria-busy')).toBe('true');
  act(() => resumeButton(el)!.click());
  await settle();
  expect(posted.filter((p) => p.path.endsWith(`/messages/${R1}/resume`))).toHaveLength(1);
  answer();
  await settle();
  // The read after the press: the reply carries the launch, not taken yet: still busy, the words unchanged.
  const starting = await again(threadOf(asking(), personReply({ launch: resumeLaunch() })));
  expect(resumeButton(starting)!.disabled).toBe(true);
  expect(savedCard(starting)!.querySelector('.ib-dl-text')?.textContent).toBe(SAVED_WORDS);
  expect(starting.querySelector('[data-run]')).toBeNull();
  // It came back and took it: no saved line, no Resume, no Send to another session.
  const took = personReply({
    to: { host: 'claude-code', session: 'ses_asker' },
    launch: resumeLaunch({ session: 'ses_asker', session_ref: 'ses_asker' }),
    delivery: { host: 'claude-code', session: 'ses_asker', state: 'delivered', at: '2026-10-11T10:54:00.000Z' },
  } as Partial<InboxMessageWire>);
  const back = await again(threadOf(asking(), took));
  expect(!!savedCard(back)).toBe(false);
  expect(!!resumeButton(back)).toBe(false);
  expect(!!back.querySelector('[data-readdress-open]')).toBe(false);
  expect(back.textContent?.includes(SAVED_WORDS)).toBe(false);
});

test.skipIf(!hasDom)('a start that failed: the run line\'s words for it under the buttons, the reply still saved, and both buttons work again', async () => {
  launchBlock = ADOPTS;
  const failed = personReply({ launch: resumeLaunch({ error: { code: 'failed', text: "opencode2 is not on the Inbox's PATH.", at: '2026-10-11T10:53:30.000Z' } }) });
  const el = await render(threadOf(asking(), failed), SAVED_AT);
  expect(savedCard(el)!.querySelector('.ib-dl-text')?.textContent).toBe(SAVED_WORDS);
  expect(el.querySelector('[data-resume-error]')?.textContent).toBe("Claude Code didn't start. opencode2 is not on the Inbox's PATH. Your message is kept.");
  expect(resumeButton(el)!.disabled).toBe(false);
  expect((el.querySelector('[data-readdress-open]') as HTMLButtonElement).disabled).toBe(false);
  act(() => resumeButton(el)!.click());
  await settle();
  expect(posted.filter((p) => p.path.endsWith(`/messages/${R1}/resume`))).toHaveLength(1);
  // Refused at the press (here: the agent is not installed any more): the server's words, and Resume again.
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith('/resume') ? Response.json({ code: 'agent_unavailable', error: "opencode can't be started here. Nothing was sent." }, { status: 409 }) : base(input, init)) as typeof fetch;
  const plain = await again(threadOf(asking(), personReply()));
  act(() => resumeButton(plain)!.click());
  await settle();
  await settle();
  expect(plain.querySelector('[data-resume-error]')?.textContent).toBe("opencode can't be started here. Nothing was sent.");
  expect(resumeButton(plain)!.disabled).toBe(false);
  expect(savedCard(plain)!.querySelector('.ib-dl-text')?.textContent).toBe(SAVED_WORDS);
});
