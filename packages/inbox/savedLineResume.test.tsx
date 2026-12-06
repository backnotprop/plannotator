/**
 * The saved line's Resume (approval "resume-on-reply", option B, 2026-11-28), as the thread pane draws it: a person's
 * reply saved for a session that ended is one card for every agent, Take back at the end of its words; where that
 * session's agent on the thread's machine resumes a session it never started (`adopts` in its launch block; OpenCode on
 * a real machine), "Resume <agent>" sits beside Send to another session. Held writes for a linked computer:
 * heldControls.test.tsx. The server: inbox-resume-saved.test.ts.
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
/** What a button says, its no-break space read as a space. */
const words = (el: Element | null | undefined) => el?.textContent?.replace(/ /g, ' ').trim() ?? null;
const takeBackButton = (el: HTMLElement) => el.querySelector('[data-take-back]') as HTMLButtonElement | null;
const sendButton = (el: HTMLElement) => el.querySelector('[data-readdress-open]') as HTMLButtonElement | null;
/** The thread's header says only what main's does: never "You resumed …". */
const saysResumed = (el: HTMLElement) => /You resumed/.test(el.textContent ?? '');
async function again(thread: InboxThread) {
  act(() => root?.unmount());
  host?.remove();
  return render(thread, SAVED_AT);
}

test.skipIf(!hasDom)('the saved line, its agent resumes there: one card, the same words, "Resume Claude Code" beside Send to another session; the reply list has no Resume row', async () => {
  launchBlock = ADOPTS;
  const el = await render(threadOf(asking(), personReply()), SAVED_AT);
  const card = savedCard(el)!;
  expect(card.classList.contains('ib-undl')).toBe(true);
  expect([...el.querySelectorAll('[data-delivery] .ib-dl-text')].map((t) => t.textContent)).toEqual([SAVED_WORDS]);
  expect(words(card.querySelector('[data-resume-saved]'))).toBe('Resume Claude Code');
  // Take back stays at the end of the words, as main has it; the row under them holds Resume and Send to another session only.
  expect(!!card.querySelector('.ib-saved-line [data-take-back]')).toBe(true);
  const row = card.querySelector('.ib-saved-acts')!;
  expect([!!row.querySelector('[data-resume-saved]'), !!row.querySelector('[data-readdress-open]'), !!row.querySelector('[data-take-back]')]).toEqual([true, true, false]);
  expect(resumeButton(el)!.disabled).toBe(false);
  // Before a reply: the list offers the ended session and a new one, never "Resume this … session".
  const fresh = await again(threadOf(asking()));
  await writeReply(fresh);
  act(() => button(fresh, 'Send').click());
  await settle();
  expect(pillRows(fresh)).toEqual(['ses_asker', 'new:claude-code']);
});

// The window's stylesheet: happy-dom computes the cascade, not the layout. The faults these catch (seen at 320 and
// 390 px, and at 1440 for Claude Code): the button row running off the card instead of wrapping inside it, the name
// never cut because Resume keeps its whole label's width, and Take back pushed under the words by a width cap.
async function withSheet(check: (card: HTMLElement, css: (sel: string) => CSSStyleDeclaration, el: HTMLElement) => void) {
  const style = document.createElement('style');
  style.textContent = await Bun.file(new URL('./inbox.css', import.meta.url)).text();
  document.head.appendChild(style);
  try {
    launchBlock = ADOPTS;
    const el = await render(threadOf(asking(), personReply()), SAVED_AT);
    const card = savedCard(el) as HTMLElement;
    check(card, (sel) => getComputedStyle(card.querySelector(sel)!), el);
  } finally {
    style.remove();
  }
}
const zero = (v: string) => (v === '0px' ? '0' : v); // happy-dom reads a 0 length back as "0"

test.skipIf(!hasDom)('the stylesheet: the button row wraps inside the card, only the name shrinks (full label on hover), Send never shrinks', async () => {
  await withSheet((_card, css, el) => {
    // The row wraps (never runs off the card), with Resume free to shrink to the card's width and Send never shrinking.
    expect(css('.ib-saved-acts').flexWrap).toBe('wrap');
    expect([zero(css('[data-resume-saved]').minWidth), css('[data-resume-saved]').maxWidth]).toEqual(['0', '100%']);
    expect(css('.ib-saved-acts > .ib-readdress').flexShrink).toBe('0');
    // Inside Resume only the name gives way, with "…"; the word Resume never shrinks; the full label is its title.
    expect(zero(css('.ib-resume-l').minWidth)).toBe('0');
    expect(css('.ib-resume-l > :first-child').flexShrink).toBe('0');
    const name = css('.ib-resume-name');
    expect([zero(name.minWidth), name.overflow, name.textOverflow]).toEqual(['0', 'hidden', 'ellipsis']);
    expect(resumeButton(el)!.title).toBe('Resume Claude Code');
  });
});

test.skipIf(!hasDom)("the stylesheet: Take back stays on the words' line where it fits, as main's plain line (no width cap on the card)", async () => {
  await withSheet((card, css, el) => {
    expect(getComputedStyle(card).maxWidth).toBe('100%');
    expect(card.querySelector('.ib-saved-line')!.contains(takeBackButton(el))).toBe(true);
    expect(css('.ib-saved-line').flexWrap).toBe('wrap');
  });
});

test.skipIf(!hasDom)('the same card for every agent, Resume only where it can work: not for an agent that doesn\'t resume from outside, nor before the launch block loads; none for a delivered reply or a session still there', async () => {
  const today = (el: HTMLElement) => ({
    resume: !!resumeButton(el),
    card: !!savedCard(el),
    words: savedCard(el)?.querySelector('.ib-dl-text')?.textContent ?? null,
    plain: !!el.querySelector('.ib-delivered:not(.ib-undl)'),
    move: !!el.querySelector('[data-readdress-open]'),
    takeBack: !!savedCard(el)?.querySelector('.ib-saved-line [data-take-back]'),
  });
  launchBlock = CAN_START;
  expect(today(await render(threadOf(asking(), personReply()), SAVED_AT))).toEqual({ resume: false, card: true, words: SAVED_WORDS, plain: false, move: true, takeBack: true });
  // No launch block (yet): the card already, so it never jumps from a plain line to the card.
  launchBlock = null;
  expect(today(await again(threadOf(asking(), personReply())))).toEqual({ resume: false, card: true, words: SAVED_WORDS, plain: false, move: true, takeBack: true });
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
  // One thing at a time: while it starts, Send to another session and Take back are busy; the header is main's.
  expect([sendButton(starting)!.disabled, takeBackButton(starting)!.disabled]).toEqual([true, true]);
  expect(saysResumed(starting)).toBe(false);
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

// The fault this catches: for the seconds a start takes, three greyed buttons and no sign anything is happening.
test.skipIf(!hasDom)('while Resume starts, the spinner turns in its icon\'s place with the words unchanged; refused, the icon is back', async () => {
  launchBlock = ADOPTS;
  let answer!: () => void;
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith('/resume')) return base(input, init);
    await new Promise<void>((done) => (answer = done));
    return Response.json({ code: 'agent_unavailable', error: "opencode can't be started here. Nothing was sent." }, { status: 409 });
  }) as typeof fetch;
  const busy = (el: HTMLElement) => ({ spin: !!resumeButton(el)!.querySelector(':scope > .ib-spin'), icon: !!resumeButton(el)!.querySelector(':scope > svg'), ariaBusy: resumeButton(el)!.getAttribute('aria-busy'), words: words(resumeButton(el)) });
  const el = await render(threadOf(asking(), personReply()), SAVED_AT);
  expect(busy(el)).toEqual({ spin: false, icon: true, ariaBusy: null, words: 'Resume Claude Code' });
  act(() => resumeButton(el)!.click());
  expect(busy(el)).toEqual({ spin: true, icon: false, ariaBusy: 'true', words: 'Resume Claude Code' });
  answer();
  await settle();
  await settle();
  expect(busy(el)).toEqual({ spin: false, icon: true, ariaBusy: null, words: 'Resume Claude Code' });
  // The read after a press that went through: the start under way turns it too.
  const starting = await again(threadOf(asking(), personReply({ launch: resumeLaunch() })));
  expect(busy(starting)).toEqual({ spin: true, icon: false, ariaBusy: 'true', words: 'Resume Claude Code' });
});

test.skipIf(!hasDom)('a start that failed: the run line\'s words for it under the buttons, the reply still saved, and both buttons work again', async () => {
  launchBlock = ADOPTS;
  const failed = personReply({ launch: resumeLaunch({ error: { code: 'failed', text: "opencode2 is not on the Inbox's PATH.", at: '2026-10-11T10:53:30.000Z' } }) });
  const el = await render(threadOf(asking(), failed), SAVED_AT);
  expect(savedCard(el)!.querySelector('.ib-dl-text')?.textContent).toBe(SAVED_WORDS);
  expect(el.querySelector('[data-resume-error]')?.textContent).toBe("Claude Code didn't start. opencode2 is not on the Inbox's PATH. Your message is kept.");
  expect(resumeButton(el)!.disabled).toBe(false);
  expect((el.querySelector('[data-readdress-open]') as HTMLButtonElement).disabled).toBe(false);
  // As it was before the press: Take back there and usable, and the header is main's (no "You resumed …").
  expect(takeBackButton(el)?.disabled).toBe(false);
  expect(saysResumed(el)).toBe(false);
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
