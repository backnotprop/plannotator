/**
 * The phone composer and its picker sheet (approval "inbox-phone-composer-picker"): on a phone the reply box's row
 * holds who gets the reply in a thread with several agents (the mark and a name, or the first mark and a count with
 * several recipients; a one-agent thread has no control, as on a computer), New message's To is a pill in the foot's
 * row, and both open a bottom sheet. The failures this catches: a reply that goes to another agent than the control names, a sheet that
 * leaves focus nowhere (so the keyboard never comes back), the phone parts leaking onto a computer, and the typing
 * area's cap or the phone query drifting from phone.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { TaggableSession } from './api';
import { PHONE_QUERY } from './phone';
import { setSessionLabels } from './sessionLabels';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const { BottomSheet, BOTTOM_SHEET_MS } = (hasDom ? await import('./components/BottomSheet') : {}) as typeof import('./components/BottomSheet');
const { replyDraftUnsaved } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');

const PROJECT: InboxProject = { id: 'prj_1', key: 'acme-web-abcdef', name: 'acme-web', root: '/work/acme-web', created_at: '2026-11-01T10:00:00.000Z' };
const CLAUDE = { kind: 'agent' as const, host: 'claude-code', session: 'ses_claude', name: null };
const PI = { kind: 'agent' as const, host: 'pi', session: 'ses_pi', name: null };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const M2 = 'msg_01M4H7AAAAAAAAAAAAAAAAAAAA';

function agentMessage(id: string, author: InboxMessageWire['author'], minute: number): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: id === M1 ? null : M1,
    author,
    subject: id === M1 ? 'Checkout page' : null,
    body: `Message ${id.slice(-4)}.`,
    created_at: `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
}
const threadOf = (...messages: InboxMessageWire[]): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'Checkout page', thread_name: null, resolved_at: null, messages });
const ONE_AGENT = () => threadOf(agentMessage(M1, CLAUDE, 41));
const TWO_AGENTS = () => threadOf(agentMessage(M1, CLAUDE, 41), agentMessage(M2, PI, 45));

function tagged(session: string, host: string): TaggableSession {
  return { session, host, kind: 'live', name: null, project: PROJECT, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: true };
}
const LIVE = [tagged('ses_claude', 'claude-code'), tagged('ses_pi', 'pi')];
const CAN_START: InboxComposeLaunch = {
  agents: [{ agent: 'claude-code', name: 'Claude Code' }],
  projects: [{ id: 'prj_web', name: 'web-app', root: '/Users/me/code/web-app', exists: true }],
  scratch: { root: '/Users/me/scratch' },
};
const COMPOSE_SESSIONS = {
  serverSession: 's',
  home: '/Users/me',
  projects: [{ project: { id: 'prj_1', name: 'acme-web', root: '/work/acme-web' }, sessions: [{ session: 'ses_claude', host: 'claude-code', started_at: '2026-11-01T10:54:00.000Z', last_seen_at: '2026-11-01T10:55:00.000Z', busy: false, idle_since: null, last_thread: null }] }],
  launch: CAN_START,
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  setSessionLabels({});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      posted.push({ path, body });
      if (path.endsWith('/draft')) return Response.json({ draft: { thread_id: M1, body: body.body, updated_at: new Date(Date.now() + posted.length).toISOString(), ...(body.recipients ? { recipients: body.recipients } : {}) } });
      if (path.endsWith('/reply')) return Response.json({ reply: {}, questions: [], replayed: false });
      return Response.json({ questions: [] });
    }
    if (path.endsWith('/draft')) return Response.json({ draft: null });
    if (path.includes('/taggable')) return Response.json({ serverSession: 's', owner: null, sessions: LIVE });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.startsWith('/api/inbox/sessions')) return Response.json(COMPOSE_SESSIONS);
    if (path.includes('/sessions')) {
      const sessions = LIVE.map((t) => ({ session: t.session, host: t.host, started_at: t.last_at, last_seen_at: t.last_at, busy: false, idle_since: null, wrote_thread: true }));
      return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions });
    }
    if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  // The box's words the pane saves as it goes land on this stub before the real fetch is back: a save that did not
  // land is kept for its thread (the next test's box would show it).
  for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const left = replyDraftUnsaved();
  globalThis.fetch = savedFetch;
  setSessionLabels({});
  if (left) throw new Error('the test left a reply draft save on its way, or words not saved');
});

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await settle(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function mount(node: React.ReactNode) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}

/** The thread with its reply box open and words in it. */
async function openReply(thread: InboxThread, phone: boolean) {
  mount(<ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={phone} />);
  await settle();
  await settle();
  const reply = [...host!.querySelectorAll('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement;
  act(() => reply.click());
  await settle();
  const text = host!.querySelector('textarea') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Ship it.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  act(() => text.focus());
  return text;
}

const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const control = () => q<HTMLButtonElement>('[data-reply-row] [data-recipient]');
const sheet = () => q('[data-sheet][data-shown]');
const click = async (el: Element | null) => {
  if (!el) throw new Error('nothing to click');
  act(() => (el as HTMLElement).click());
  await settle();
};
const sheetGone = () => until(() => q('[data-sheet]') === null, 'the sheet to leave the DOM');
const replies = () => posted.filter((p) => p.path.endsWith('/reply'));

// ── the reply row, by state ──

test.skipIf(!hasDom)('a phone, one agent: no agent control in the row (the paperclip, Skills, then Send), as on a computer; Send is the arrow', async () => {
  await openReply(ONE_AGENT(), true);
  const row = q('[data-reply-row][data-phone]')!;
  const order = [...row.querySelectorAll('[data-reply-attach], [data-reply-skills], [data-recipient], [data-reply-send]')].map((el) => [...el.attributes].find((a) => /^data-(reply-attach|reply-skills|recipient|reply-send)$/.test(a.name))!.name);
  expect(order).toEqual(['data-reply-attach', 'data-reply-skills', 'data-reply-send']);
  expect(q('[data-recipient], [data-agent-mark], [data-agent-pill], [data-sheet]')).toBeNull();
  // Send is the arrow; its word stays as its name.
  expect(q('[data-reply-send]')!.textContent).toBe('Send');
  expect(q('[data-reply-send] svg')).not.toBeNull();
});

test.skipIf(!hasDom)('a phone, several agents of different kinds: the mark and a chevron alone, in the row after Skills; its name still says who, with the session\'s title', async () => {
  await openReply(TWO_AGENTS(), true);
  const row = q('[data-reply-row][data-phone]')!;
  expect([...row.querySelectorAll('[data-reply-skills], [data-recipient], [data-reply-send]')].map((el) => (el.hasAttribute('data-recipient') ? 'recipient' : el.hasAttribute('data-reply-send') ? 'send' : 'skills'))).toEqual(['skills', 'recipient', 'send']);
  const pill = control()!;
  expect(pill.hasAttribute('data-agent-pill')).toBe(true);
  expect(pill.getAttribute('data-recipient-chosen')).toBe('ses_pi');
  // The mark says who: no name beside it.
  expect(pill.querySelector('.ib-apill-n')).toBeNull();
  expect(pill.textContent).toBe('');
  expect(pill.getAttribute('aria-label')).toBe('Reply goes to Pi. Change');
  act(() => setSessionLabels({ ses_pi: 'Copy pass on the order summary' }));
  await settle();
  expect(control()!.querySelector('.ib-apill-n')).toBeNull();
  expect(control()!.getAttribute('aria-label')).toBe('Reply goes to Pi · Copy pass on the order summary. Change');
});

test.skipIf(!hasDom)('a phone, two agents of one kind: still the mark and a chevron alone; the accessible name and the sheet tell them apart', async () => {
  const SECOND = { kind: 'agent' as const, host: 'claude-code', session: 'ses_pi', name: null };
  await openReply(threadOf(agentMessage(M1, CLAUDE, 41), agentMessage(M2, SECOND, 45)), true);
  act(() => setSessionLabels({ ses_pi: 'Invoice PDF fonts' }));
  await settle();
  const pill = control()!;
  expect(pill.hasAttribute('data-agent-pill')).toBe(true);
  expect(pill.querySelector('.ib-apill-n')).toBeNull();
  expect(pill.textContent).toBe('');
  expect(pill.getAttribute('aria-label')).toBe('Reply goes to Claude Code · Invoice PDF fonts. Change');
  await click(pill);
  await until(() => sheet() !== null, 'the sheet');
  expect(q('[data-recipient-row="ses_pi"] .ib-sheet-t')!.textContent).toBe('Invoice PDF fonts');
  expect(q('[data-recipient-row="ses_pi"]')!.getAttribute('aria-selected')).toBe('true');
  expect(q('[data-recipient-row="ses_claude"]')!.getAttribute('aria-selected')).toBe('false');
});

test.skipIf(!hasDom)('a phone: a tap on another agent sends to it alone, closes the sheet and puts focus back in the reply; Send goes to the agent the control names', async () => {
  const text = await openReply(TWO_AGENTS(), true);
  await click(control());
  await until(() => sheet() !== null, 'the sheet');
  // The sheet takes focus (the keyboard goes down) and is a dialog named by its title.
  expect(sheet()!.getAttribute('role')).toBe('dialog');
  expect(sheet()!.getAttribute('aria-label')).toBe('Who gets this reply');
  expectFocusOn(sheet(), 'the recipient sheet');
  expect(q('[data-recipient-row="ses_pi"]')!.getAttribute('aria-selected')).toBe('true');
  await click(q('[data-recipient-row="ses_claude"]'));
  expect(sheet()).toBeNull();
  expectFocusOn(text, 'the reply box');
  expect(control()!.getAttribute('data-recipient-chosen')).toBe('ses_claude');
  expect(control()!.getAttribute('aria-label')).toBe('Reply goes to Claude Code. Change');
  await sheetGone();
  await click(q('[data-reply-send]'));
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toContain(M1);
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)('a phone, several recipients: the circle adds one and the sheet stays; the control is the first mark with how many; Escape closes and focus returns', async () => {
  const text = await openReply(TWO_AGENTS(), true);
  await click(control());
  await until(() => sheet() !== null, 'the sheet');
  await click(q('[data-recipient-tick="ses_claude"]'));
  // A tick does not complete the choice: the sheet is still up.
  expect(sheet()).not.toBeNull();
  expect(q('[data-recipient-tick="ses_claude"]')!.getAttribute('aria-checked')).toBe('true');
  const mark = control()!;
  expect(mark.hasAttribute('data-agent-mark')).toBe(true);
  expect(mark.querySelector('[data-agent-count]')!.textContent).toBe('2');
  expect(mark.getAttribute('aria-label')).toBe('Reply goes to Pi and Claude Code. Change');
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await settle();
  expect(sheet()).toBeNull();
  expectFocusOn(text, 'the reply box');
  // Escape was the sheet's alone: the reply box is still open with its words.
  expect(text.isConnected).toBe(true);
  expect(text.value).toBe('Ship it.');
});

test.skipIf(!hasDom)('a phone: a tap outside the sheet closes it', async () => {
  await openReply(TWO_AGENTS(), true);
  await click(control());
  await until(() => sheet() !== null, 'the sheet');
  await click(q('[data-sheet-scrim]'));
  expect(sheet()).toBeNull();
});

test.skipIf(!hasDom)('a computer: a one-agent thread has no recipient control, several agents get the chip and its list, and nothing of the phone is drawn', async () => {
  await openReply(ONE_AGENT(), false);
  expect(q('[data-recipient]')).toBeNull();
  expect(q('[data-agent-mark], [data-agent-pill], [data-sheet]')).toBeNull();
  expect(q('[data-reply-row]')!.hasAttribute('data-phone')).toBe(false);
  expect(q('[data-reply-send] svg')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  await openReply(TWO_AGENTS(), false);
  const pill = q<HTMLButtonElement>('[data-recipient]')!;
  expect(pill.className).toBe('ib-rto-chip');
  await click(pill);
  expect(q('[data-recipient-list]')!.className).toContain('ib-rpick');
  expect(q('[data-agent-mark], [data-agent-pill], [data-sheet], [data-sheet-scrim]')).toBeNull();
});

test.skipIf(!hasDom)('a phone: while the sheet is open focus stays in it, and what asked for focus gets it when the sheet closes', async () => {
  const text = await openReply(TWO_AGENTS(), true);
  await click(control());
  await until(() => sheet() !== null, 'the sheet');
  const close = q<HTMLButtonElement>('[data-reply-close]')!;
  // Something outside takes focus (a box that opens with the sheet focuses its field; a Tab past the sheet's end).
  act(() => close.focus());
  expectFocusOn(sheet(), 'the recipient sheet');
  await click(q('[data-sheet-scrim]'));
  expectFocusOn(close, 'the reply close button');
  expect(text.isConnected).toBe(true);
});

test.skipIf(!hasDom)('a phone: "Tag another agent" closes the sheet and leaves the caret in the reply, where the @ is typed', async () => {
  const text = await openReply(TWO_AGENTS(), true);
  await click(control());
  await until(() => sheet() !== null, 'the sheet');
  // happy-dom has no execCommand: the typing itself is the browser's.
  const typed: string[] = [];
  (document as unknown as { execCommand: (command: string, ui: boolean, value: string) => boolean }).execCommand = (_command, _ui, value) => {
    typed.push(`${document.activeElement === text ? 'reply' : 'elsewhere'}:${value}`);
    return true;
  };
  await click(q('[data-recipient-tag]'));
  delete (document as unknown as { execCommand?: unknown }).execCommand;
  expect(typed).toEqual(['reply: @']);
  expect(sheet()).toBeNull();
  // The action's own focus is not taken back by the sheet: the reply has it at once.
  expectFocusOn(text, 'the reply box');
});

// ── New message ──

async function openCompose(phone: boolean) {
  mount(<ComposeDialog request={{}} phone={phone} current={null} lastSent={null} home="/Users/me" launchTip={null} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  await until(() => q('dialog[data-compose] [data-compose-to]:not([data-loading])') !== null, 'To');
}
const to = () => q<HTMLButtonElement>('dialog[data-compose] [data-compose-to]')!;

test.skipIf(!hasDom)('a phone: To is a pill in the foot\'s row with no To line at the top; it opens the sheet, and a pick names the agent and goes to the message', async () => {
  await openCompose(true);
  expect(q('dialog[data-compose] .ib-cp-to')).toBeNull();
  expect(to().closest('.ib-cp-foot')).not.toBeNull();
  expect(to().hasAttribute('data-agent-pill')).toBe(true);
  // To starts empty: the pill asks, and Send says why it cannot go.
  expect(to().getAttribute('data-compose-to')).toBe('choose');
  expect(to().textContent).toBe('Choose an agent');
  expect(to().getAttribute('aria-label')).toBe('To: choose an agent');
  await click(to());
  await until(() => q('[data-compose-to-sheet][data-shown]') !== null, 'the To sheet');
  // The list has the screen: the filter does not take focus (the keyboard stays down).
  expectFocusOn(q('[data-compose-to-sheet]'), 'the To sheet');
  const row = q('[data-compose-session="ses_claude"]')!;
  expect(row.querySelector('.ib-sheet-t')!.textContent).toBe('Claude Code');
  expect(row.querySelector('.ib-sheet-d')!.textContent).toContain('acme-web');
  // The running sessions (they scroll), then a foot that stays put: "New session in <project>" over the agents' buttons.
  const caps = [...document.querySelectorAll('[data-compose-to-sheet] .ib-sheet-cap')].map((cap) => cap.textContent);
  expect(caps[0]).toBe('Running sessions');
  expect(caps.at(-1)).toMatch(/^New session in \S/);
  expect(q('[data-compose-to-sheet] .ib-sheet-list [data-compose-start]')).toBeNull();
  expect(q('[data-compose-to-sheet] .ib-sheet-list + [data-compose-to-foot] [data-compose-start="claude-code"]')!.textContent).toBe('Claude Code');
  await click(row);
  expect(q('[data-compose-to-sheet][data-shown]')).toBeNull();
  expect(to().getAttribute('data-compose-to')).toBe('ses_claude');
  expect(to().querySelector('.ib-apill-n')!.textContent).toBe('Claude Code');
  expect(to().getAttribute('aria-label')).toBe('To: Claude Code in acme-web. Change');
  expectFocusOn(q('dialog[data-compose] textarea'), 'the message box');
});

test.skipIf(!hasDom)('a phone: a new session shows where it starts on a line over the row, and that line opens the folder menu', async () => {
  await openCompose(true);
  await click(to());
  await until(() => q('[data-compose-start="claude-code"]') !== null, 'the start row');
  await click(q('[data-compose-start="claude-code"]'));
  expect(to().getAttribute('data-compose-to')).toBe('start');
  expect(to().querySelector('.ib-apill-n')!.textContent).toBe('Claude Code');
  const line = q('[data-compose-start-line]')!;
  // Its first words are the field that names the session (compose/StartName.tsx), today's words as its placeholder.
  expect(line.querySelector<HTMLInputElement>('input[data-compose-start-name]')!.placeholder).toBe('New Claude Code session');
  // The line reads as it did, in that order: "New Claude Code session in [web-app ⌄]".
  const parts = [...line.children].map((el) => (el.querySelector('input[data-compose-start-name]') ? 'field' : el.matches('[data-compose-folder]') ? 'folder' : el.textContent));
  expect(parts.slice(0, 3)).toEqual(['field', 'in', 'folder']);
  const folder = line.querySelector<HTMLButtonElement>('[data-compose-folder]')!;
  expect(folder.textContent).toContain('web-app');
  expect(folder.getAttribute('aria-expanded')).toBe('false');
  await click(folder);
  expect(folder.getAttribute('aria-expanded')).toBe('true');
});

test.skipIf(!hasDom)('a phone, New message\'s row: what gives way when the row runs short is built to go in order, the saved check, then Send\'s sides, then To\'s chevron, and each keeps its name', async () => {
  // phoneComposer.css's flex priorities act on these parts, so this is the structure they need (the widths are the
  // arithmetic test's): the saved mark is a row item of its own whose check leads; Send's words are one span with no
  // parts, so only its sides shrink; To's mark leads the pill (taken out of the flow) and the chevron ends it, after
  // the name, so the chevron wraps away before the name is cut.
  const launch = COMPOSE_SESSIONS.launch;
  COMPOSE_SESSIONS.launch = { ...CAN_START, agents: [{ ...CAN_START.agents[0]!, untrusted: { prj_web: { folder: '/Users/me/code/web-app' } } }] };
  try {
    const at = '2026-11-01T10:50:00.000Z';
    mount(<ComposeDialog request={{ draft: { v: 1, id: 'drf_1', created_at: at, updated_at: at, body: 'Tidy the notes.', to: null, project: null, files: [], status: 'none' } }} phone current={null} lastSent={null} home="/Users/me" launchTip={null} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
    await until(() => q('dialog[data-compose] [data-compose-to]:not([data-loading])') !== null, 'To');
    const foot = to().closest<HTMLElement>('.ib-cp-foot')!;
    const saved = q('[data-compose-saved]')!;
    expect(saved.parentElement).toBe(foot);
    expect(saved.firstElementChild!.getAttribute('data-icon')).toBe('check');
    // Out of sight it still says it: a named image, not removed.
    expect(saved.getAttribute('role')).toBe('img');
    expect(saved.getAttribute('aria-label')).toMatch(/^Saved as a draft /);
    const items: Element[] = [...foot.children];
    expect(items.indexOf(to())).toBeLessThan(items.indexOf(saved));
    expect(items.indexOf(saved)).toBeLessThan(items.indexOf(foot.querySelector(':scope > .ib-sp')!));

    await click(to());
    await until(() => q('[data-compose-start="claude-code"]') !== null, 'the start row');
    await click(q('[data-compose-start="claude-code"]'));
    const send = q<HTMLButtonElement>('[data-compose-send]')!;
    expect(send.textContent).toBe('Trust and start');
    expect(send.hasAttribute('data-send-words')).toBe(true);
    const words = send.querySelector('.ib-cp-sendl')!;
    expect(words.parentElement).toBe(send);
    expect(words.children.length).toBe(0);
    expect(words.textContent).toBe('Trust and start');
    expect(foot.lastElementChild).toBe(send);

    const pill = to();
    expect(pill.tagName).toBe('BUTTON');
    const parts = [...pill.children];
    expect(parts[0]!.className).toBe('ib-apill-m');
    expect(parts.at(-2)!.className).toBe('ib-apill-n');
    expect(parts.at(-2)!.textContent).toBe('Claude Code');
    expect(parts.at(-1)!.getAttribute('class')).toBe('ib-apill-c');
    expect(parts.at(-1)!.getAttribute('aria-hidden')).toBe('true');
    // Its name is its own label, so the chevron out of sight leaves it the same.
    expect(pill.getAttribute('aria-label')).toContain('Claude Code');
  } finally {
    COMPOSE_SESSIONS.launch = launch;
  }
});

test.skipIf(!hasDom)('a phone, New message\'s row: an ended session\'s pill never wraps its "ended" out of sight; a live one\'s chevron still wraps away before the name is cut', async () => {
  const { AgentPill } = await import('./components/AgentPill');
  mount(
    <div className="pn-inbox">
      <dialog className="ib-cp" data-phone="">
        <div className="ib-cp-foot">
          <AgentPill host="claude-code" agent="ses_live" label="Claude Code" open={false} onClick={() => {}} ariaLabel="To: Claude Code" attrs={{ 'data-pill': 'live' }} />
          <AgentPill host="claude-code" agent="ses_gone" label="Claude Code" detail="ended" struck open={false} onClick={() => {}} ariaLabel="To: Claude Code, ended" attrs={{ 'data-pill': 'ended' }} />
        </div>
      </dialog>
    </div>,
  );
  const live = q('[data-pill="live"]')!;
  const ended = q('[data-pill="ended"]')!;
  expect(ended.querySelector('.ib-apill-d')!.textContent).toBe('ended');
  // Every phone rule that lets the pill's parts wrap onto a clipped line, and its parts' rules that go with it.
  const phone = CSS.slice(CSS.indexOf(`@media ${PHONE_QUERY}`));
  const wrapping = [...phone.matchAll(/^\s*([^{}\n]*\.ib-apill[^{}\n]*) \{[^}]*flex-wrap: wrap-reverse/gm)].map((m) => m[1]!.trim());
  expect(wrapping.length).toBeGreaterThan(0);
  for (const selector of wrapping) {
    expect(live.matches(selector)).toBe(true);
    expect(ended.matches(selector)).toBe(false);
    for (const part of [...phone.matchAll(/^\s*([^{}\n]+) \{/gm)].map((m) => m[1]!.trim()).filter((s) => s.startsWith(`${selector} > `))) {
      const child = part.slice(selector.length + 3);
      expect(live.querySelector(`:scope > ${child}`)!.matches(part)).toBe(true);
      expect(ended.querySelector(`:scope > ${child}`)!.matches(part)).toBe(false);
    }
  }
});

test.skipIf(!hasDom)('a computer\'s New message keeps the To line at the top, its list the who panel in the dialog: no pill, no card, no sheet', async () => {
  await openCompose(false);
  expect(to().className).toBe('ib-cp-tobtn');
  expect(to().closest('.ib-cp-to')).not.toBeNull();
  expect(q('dialog[data-compose] [data-compose-pcard], dialog[data-compose] [data-agent-pill], dialog[data-compose] [data-compose-skills]')).toBeNull();
  await click(to());
  expect(q('[data-sheet], [data-sheet-scrim]')).toBeNull();
  expect(q('dialog[data-compose] [data-compose-panel="who"] [data-compose-session="ses_claude"]')!.className).toContain('ib-pnl-row');
});

// ── the sheet itself ──

function pointer(target: Element, type: string, clientY: number, timeStamp: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientY, pointerId: 1 });
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  act(() => void target.dispatchEvent(event));
}

test.skipIf(!hasDom)('the sheet: a long drag down on its head closes it, a short one settles back; closed, it leaves the DOM after its way out', async () => {
  let closes = 0;
  const draw = (open: boolean) => (
    <BottomSheet open={open} onClose={() => closes++} title="To" host={null}>
      <div>rows</div>
    </BottomSheet>
  );
  mount(draw(true));
  await until(() => sheet() !== null, 'the sheet');
  const head = q('[data-sheet-head]')!;
  Object.defineProperty(q('[data-sheet]'), 'offsetHeight', { configurable: true, value: 300 });
  // 40 px in 800 ms: neither far enough nor a flick.
  pointer(head, 'pointerdown', 100, 1000);
  pointer(head, 'pointermove', 140, 1400);
  expect(q('[data-sheet]')!.hasAttribute('data-dragging')).toBe(true);
  pointer(head, 'pointerup', 140, 1800);
  expect(closes).toBe(0);
  expect(q('[data-sheet]')!.hasAttribute('data-dragging')).toBe(false);
  // 140 px of a 300 px sheet: past a third.
  pointer(head, 'pointerdown', 100, 3000);
  pointer(head, 'pointermove', 240, 3400);
  pointer(head, 'pointerup', 240, 3800);
  expect(closes).toBe(1);
  act(() => root!.render(draw(false)));
  await settle();
  // Still there for the way out, but no longer shown or pressable.
  expect(q('[data-sheet]')).not.toBeNull();
  expect(sheet()).toBeNull();
  await settle(BOTTOM_SHEET_MS + 40);
  expect(q('[data-sheet], [data-sheet-scrim]')).toBeNull();
});

// ── the sheet's rules that only CSS holds ──

const CSS = readFileSync(join(import.meta.dir, 'phoneComposer.css'), 'utf8');

test('phoneComposer.css restyles the shared parts only inside phone.ts\'s own query', () => {
  const queries = [...CSS.matchAll(/^@media ([^{]+) \{$/gm)].map((m) => m[1]!.trim());
  expect(queries).toContain(PHONE_QUERY);
  // Outside that block there is no rule on something a computer also draws (the reply box, compose's dialog).
  const outside = CSS.slice(0, CSS.indexOf(`@media ${PHONE_QUERY}`));
  expect(outside).not.toMatch(/\.ib-(pfoot|rbox|rrow|rscroll|rsend|rtext|rclose|rline|cp-foot|cp-body|cp-head|cp-send)\b/);
  expect(outside).not.toMatch(/dialog\.ib-cp/);
});

test('the reply\'s typing area on a phone: a line taller than the 64 px it was, and capped at 40% of what the keyboard leaves in every keyboard state', () => {
  const rule = (selector: string) => {
    const at = CSS.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    return CSS.slice(at, CSS.indexOf('}', at));
  };
  const text = rule('.pn-inbox .ib-pfoot .ib-rscroll :is(.ib-rtext, .ib-rmirror)');
  const min = Number(/min-height: min\((\d+)px, calc\(var\(--ib-vvh, 100dvh\) \* 0\.4\)\)/.exec(text)![1]);
  // One 16 px line at the field's 1.5 line height is 24 px.
  expect(min).toBeGreaterThanOrEqual(64 + 24);
  expect(text).toContain('max-height: none');
  // 16 px, or iOS zooms the page when the field takes focus.
  expect(text).toContain('font-size: 16px');
  const cap = rule('.pn-inbox .ib-pfoot .ib-rbox .ib-rscroll, :root[data-ib-keyboard-pin] .pn-inbox .ib-pfoot .ib-rbox .ib-rscroll');
  expect(cap).toContain('max-height: calc(var(--ib-vvh, 100dvh) * 0.4)');
});

test('New message\'s row on a phone: "✓ Saved" gives way before To\'s pill, down to the check alone, so the agent\'s name is cut last', () => {
  const ruleIn = (css: string, selector: string) => {
    const at = css.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    return css.slice(at, css.indexOf('}', at));
  };
  const phone = CSS.slice(CSS.indexOf(`@media ${PHONE_QUERY}`));
  // The pill shrinks at the ordinary rate (a 20 px saved mark beside a 140 px pill took the pill to "C…").
  expect(ruleIn(CSS, '.ib-apill')).toMatch(/flex: 0 1 auto/);
  const saved = ruleIn(phone, '.pn-inbox dialog.ib-cp[data-phone] .ib-cp-foot > .ib-cp-savedline');
  expect(Number(/flex-shrink: (\d+)/.exec(saved)?.[1] ?? 1)).toBeGreaterThanOrEqual(10000);
  // What it gives: its parts wrap out of sight whole and the check stays (inbox.css's phone row).
  const shared = ruleIn(readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8'), '.ib-cp-foot > .ib-cp-savedline');
  expect(shared).toContain('flex-wrap: wrap');
  expect(shared).toContain('overflow: hidden');
  expect(shared).toContain('min-width: 14px');
});

test('New message\'s row on a 390 px phone leaves To\'s pill the room for "Claude Code" whole beside "Trust and start", and beside the round Send', () => {
  // The row cut it to "Claude …" (8 px gaps, a spacer adding a gap of its own, the saved check's 6 px margin, Send's
  // 16 px padding). The text widths were measured in Chromium in the Inbox's own font (Inter Variable): "Claude Code"
  // at the pill's 14 px / 500, 86.4 px; "Trust and start" at Send's, 106.2 px. Rounded up.
  const NAME = 87;
  const TRUST = 107;
  const CHEVRON = 11; // AgentPill.tsx's chevron
  const ruleIn = (css: string, selector: string) => {
    const at = css.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    return css.slice(at, css.indexOf('}', at));
  };
  const px = (rule: string, prop: string) => {
    const m = new RegExp(`(?:^|[;{\\s])${prop}: ([^;]+)`).exec(rule);
    if (!m) throw new Error(`no ${prop} in ${rule.slice(0, 80)}`);
    // A variable counts as its fallback ("var(--ib-mark-20, 20px)" is 20).
    const value = m[1]!.trim().replace(/var\(--[\w-]+,\s*([^)]+)\)/g, '$1');
    return value.split(/\s+/).map((v) => (v === '0' ? 0 : Number(/^(-?[\d.]+)px$/.exec(v)?.[1] ?? NaN)));
  };
  const phone = CSS.slice(CSS.indexOf(`@media ${PHONE_QUERY}`));
  const P = '.pn-inbox dialog.ib-cp[data-phone] .ib-cp-foot';
  const card = ruleIn(phone, 'dialog.ib-cp[data-phone] .ib-cp-pcard');
  const [, cardSide] = px(card, 'margin');
  const [border] = px(card, 'border');
  const foot = ruleIn(phone, P);
  const [gap] = px(foot, 'gap');
  const [, footRight, , footLeft = footRight] = px(foot, 'padding');
  const [spacer] = px(ruleIn(phone, `${P} > .ib-sp`), 'margin-left');
  const savedRule = ruleIn(phone, `${P} > .ib-cp-savedline`);
  const [savedMargin] = px(savedRule, 'margin-left');
  const [savedLead] = px(ruleIn(phone, `${P} > .ib-cp-savedline::before`), 'width');
  const [savedLeadBack] = px(ruleIn(phone, `${P} > .ib-cp-savedline::before`), 'margin-right');
  const shared = ruleIn(readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8'), '.ib-cp-foot > .ib-cp-savedline');
  const [savedGap] = px(shared, 'column-gap');
  const CHECK = 14; // ComposeDialog's check icon
  // The saved mark with its check showing (the check wraps out of sight whole below this), and with it gone.
  const savedShown = savedMargin! + savedLead! + savedLeadBack! + savedGap! + CHECK;
  const savedGone = savedMargin! + px(savedRule, 'min-width')[0]!;
  const [, sendX] = px(ruleIn(phone, `${P} .ib-cp-send`), 'padding');
  const [clip] = px(ruleIn(phone, `${P} :is(.ib-cp-clip, .ib-vmic)`), 'width');
  const pill = ruleIn(CSS, '.ib-apill');
  const [pillGap] = px(pill, 'gap');
  const [mark] = px(ruleIn(CSS, '.ib-apill-m .ib-mk, .ib-apill-m .ib-mk > :is(svg, img)'), 'width');
  // The row's pill: the mark out of the flow in the left padding, the name, the chevron (its margin taken back by the padding).
  const rowPill = `${P} .ib-apill:has(> .ib-apill-m):not(:has(> .ib-apill-d))`;
  const [, pillRight, , pillLeft] = px(ruleIn(phone, rowPill), 'padding');
  const [markLeft] = px(ruleIn(phone, `${rowPill} > .ib-apill-m`), 'left');
  expect(markLeft! + mark! + pillGap!).toBeLessThanOrEqual(pillLeft!);
  const [chevronBack] = px(ruleIn(phone, `${rowPill} > .ib-apill-c`), 'margin-right');
  const inner = 390 - 2 * (cardSide! + border!) - footLeft! - footRight!;
  const needs = pillLeft! + NAME + pillGap! + CHEVRON + chevronBack! + pillRight!;
  const needsNoChevron = pillLeft! + NAME + pillRight!;
  // Trust and start: the paperclip, To, the saved check, the spacer, Send with its words (Skills gives its room to them).
  const besideTrust = inner - clip! - savedShown - (2 * sendX! + TRUST) - 4 * gap! - spacer!;
  expect(besideTrust).toBeGreaterThanOrEqual(needs);
  // Plain Send: the round arrow, Skills back in the row.
  const besideSend = inner - clip! - clip! - savedShown - clip! - 5 * gap! - spacer!;
  expect(besideSend).toBeGreaterThanOrEqual(needs);
  // The mic too (voice on), beside "Trust and start": short of the whole name with the check and the chevron. It gives
  // way in order: the saved check, Send's side padding (by the words' two shrinking 6 px sides, 8 px kept), the chevron.
  const sendRule = ruleIn(phone, `${P} .ib-cp-send[data-send-words]`);
  const [, sendMinX] = px(sendRule, 'padding');
  // The sides are the words' grid's: 6 px at full width, nothing at the least (a flex-basis counted for nothing, so Send
  // lost its sides with room to spare; a fixed width never gave way). Send's least is its words, not the arrow's 36 px
  // (which let Send shrink under "Trust and start" while the pill kept its room).
  const sides = /grid-template-columns: minmax\(0, (\d+)px\) auto minmax\(0, (\d+)px\)/.exec(ruleIn(phone, `${P} .ib-cp-send[data-send-words] .ib-cp-sendl`));
  const sendSide = Number(sides?.[1]);
  expect(Number(sides?.[2])).toBe(sendSide);
  expect(sendMinX! + sendSide).toBe(sendX!);
  expect(sendRule).toContain('min-width: auto');
  expect(sendX! - sendMinX!).toBeLessThanOrEqual(6);
  const withMic = besideTrust - clip! - gap!;
  expect(withMic).toBeLessThan(needs);
  const afterSaved = withMic + savedShown - savedGone;
  const afterSend = afterSaved + 2 * (sendX! - sendMinX!);
  expect(afterSend).toBeGreaterThanOrEqual(needsNoChevron);
  // The order is the shrink factors': the saved mark far above Send, Send far above the pill (1), so a step is taken
  // only once the one before it is used up.
  const shrink = (rule: string) => Number(/flex(?:-shrink)?: (?:\d+ )?(\d+)/.exec(rule)?.[1]);
  const savedShrink = shrink(savedRule);
  const sendShrink = shrink(sendRule);
  expect(savedShrink / sendShrink).toBeGreaterThanOrEqual(1000);
  expect(sendShrink).toBeGreaterThanOrEqual(1000);
  expect(ruleIn(CSS, '.ib-apill')).toMatch(/flex: 0 1 auto/);
  // Send stays 36 px tall (44 px to the touch, below) and its words never shrink: only the sides do.
  expect(ruleIn(phone, `${P} .ib-cp-send[data-send-words] .ib-cp-sendl`)).toContain('flex: 0 1 auto');
  // The touch areas stay 44 px tall (36 px controls, 4 px more each way), and side by side they meet without
  // overlapping (clip and Skills, the mic and Send): each reaches at most half the gap toward its neighbour.
  expect(px(ruleIn(phone, `${P} .ib-cp-send`), 'height')[0]).toBe(36);
  for (const area of [`${P} .ib-cp-send::after`, `${P} :is(.ib-cp-clip, .ib-vmic, .ib-pchip)::after`]) {
    const [vertical, horizontal = vertical] = px(ruleIn(phone, area), 'inset');
    expect(36 - 2 * vertical!).toBeGreaterThanOrEqual(44);
    expect(-2 * horizontal!).toBeLessThanOrEqual(gap!);
  }
});
