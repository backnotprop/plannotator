/**
 * The Board page (approval "inbox-board", step 2) as the window draws it,
 * over a scripted fetch (no server): the lanes (columns v2) and a card's two
 * lines, bold while unread, no "on you" pill on a lane; the agents' drops above the
 * lanes with "Got it"; the opened card beside the lanes with its history,
 * its links read only once it opens, and Mark done, Cancel with a reason;
 * Start on an agent's Todo card telling that agent in the card's thread
 * and marking the card sent; New card into Backlog; the empty Board's line;
 * the phone's stacked list with Done and Cancelled folded. What regresses: a
 * lane out of order, "You: …" in an agent's lane, a card fetching its links
 * before it is opened, a Start that moves the card, a drop that never asks
 * for its reason, a phone that lays the lanes side by side.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxCardPriority, InboxCardWire, InboxListRow, InboxStepStatus, InboxStepsWire } from '@plannotator/core/inbox-types';
import type { BoardMove, BoardPageProps } from './board/BoardPage';
import { sized, tooltipOf, unhover } from './testing/tooltip';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';

const { BoardPage } = (hasDom ? await import('./board/BoardPage') : {}) as typeof import('./board/BoardPage');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');

const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: 'Claude Code' };
const CODEX: InboxAuthor = { kind: 'agent', host: 'codex', session: 'ses_codex', name: 'Codex' };
const PERSON: InboxAuthor = { kind: 'person' };
const LOOK = 10;
const OLD = '2026-10-20T09:00:00.000Z';
const NEW = '2026-10-21T09:00:00.000Z';

function card(id: string, over: Partial<InboxCardWire> = {}): InboxCardWire {
  return {
    id,
    project_id: 'prj_1',
    title: id,
    column: 'backlog',
    you: null,
    said: null,
    threads: [],
    prs: [],
    refs: [],
    agent: CLAUDE,
    created_at: OLD,
    created_by: CLAUDE,
    moved_at: OLD,
    heard_at: OLD,
    heard_by: CLAUDE,
    heard_seq: 5,
    dropped: null,
    aside_from: null,
    idempotency_key: null,
    notes: null,
    sent: null,
    ...over,
  } as InboxCardWire;
}

const CARDS: InboxCardWire[] = [
  card('crd_auto', { title: 'Auto-update for users', column: 'todo', said: 'Pick it up: read the issue first', heard_at: NEW, heard_seq: 12, threads: ['msg_auto'] }),
  card('crd_hero', { title: 'Hero scene timers', column: 'in_progress', said: 'Option 3 of 6 rendered' }),
  card('crd_price', { title: 'Pricing page', column: 'in_review', you: 'Read the copy, then say go', said: 'Copy drafted', heard_at: NEW, heard_seq: 12 }),
  card('crd_vite', { title: 'vite 8 and electron-forge', column: 'in_progress', said: 'vite 8 merged', agent: CODEX, refs: [{ kind: 'pr', source: 'github', ref: 'acme/widgets#12', url: 'https://github.com/acme/widgets/pull/12' }] }),
  card('crd_ticks', { title: 'Delivery ticks on list rows', column: 'in_review', you: 'Merge #14' }),
  card('crd_tab', { title: 'Unread count on the tab', column: 'done' }),
  card('crd_poly', { title: 'Polylane plan evaluation', column: 'backlog', agent: null, created_by: PERSON, heard_by: PERSON }),
  card('crd_sqlite', { title: 'Spike: SQLite for the store', column: 'dropped', aside_from: 'in_progress', dropped: { at: NEW, by: CODEX, reason: 'Superseded by the JSONL store', seen_at: null } }),
];

/** Cards waiting on the person, for the "You: …" way in: sent in a thread, linked to two threads, linked to none. */
const YOU_CARDS: InboxCardWire[] = [
  card('crd_sent', { title: 'Fixed address', column: 'in_review', you: 'Pick a dialog', threads: ['msg_new', 'msg_sent'], sent: { at: OLD, to: CLAUDE, thread_id: 'msg_sent' } }),
  card('crd_two', { title: 'Caret anywhere', column: 'in_review', you: 'Merge #15', threads: ['msg_new', 'msg_old'] }),
  card('crd_none', { title: 'Settings search', column: 'in_review', you: 'Choose fuzzy or prefix' }),
];
// The lane card's second line (approval board-lane-card, r1): only "You: …" or a pending "Sent to …", never the agent's last word.
const LINE_CARDS: InboxCardWire[] = [
  card('crd_said', { title: 'Hero scene timers', column: 'in_progress', said: 'Option 3 of 6 rendered' }),
  card('crd_owe', { title: 'Pricing page', column: 'in_review', you: 'Read the copy, then say go', said: 'Copy drafted' }),
  card('crd_wait', { title: 'Auto-update', column: 'todo', agent: null, said: 'Not started', sent: { at: NEW, to: CODEX, thread_id: 'msg_wait' } }),
];
const YOU_LAST: Record<string, string> = { msg_new: '2026-10-21T09:00:00.000Z', msg_old: '2026-10-20T09:00:00.000Z', msg_sent: '2026-10-19T09:00:00.000Z' };
const youRow = (id: string) => (YOU_LAST[id] ? ({ thread_id: id, subject: id, project: { id: 'prj_1', name: 'web' }, last_at: YOU_LAST[id] } as unknown as InboxListRow) : null);

let root: Root | null = null;
let calls: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
const restorers: Array<() => void> = [];

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  calls = [];
  while (restorers.length > 0) restorers.pop()!();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A scripted Inbox: the routes the Board reads and writes, every call recorded. */
function scriptFetch(sessions: unknown[] = []) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:1');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method, path: url.pathname, body });
    if (url.pathname === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/ada', projects: sessions });
    if (url.pathname === '/api/inbox/board/intro') return json({ show: false });
    if (url.pathname === '/api/inbox/cards/marks') {
      const ids = (body?.cards as string[]) ?? [];
      const marks = Object.fromEntries(ids.filter((id) => id === 'crd_vite').map((id) => [id, { kind: 'pr', ref: 'acme/widgets#12', url: 'https://github.com/acme/widgets/pull/12', state: 'merged', title: 'vite 8 for the review app' }]));
      return json({ serverSession: 's', marks });
    }
    const refs = url.pathname.match(/^\/api\/inbox\/cards\/([^/]+)\/refs$/);
    if (refs) return json({ refs: [] });
    const one = url.pathname.match(/^\/api\/inbox\/cards\/([^/]+)$/);
    if (one && method === 'GET') {
      const found = [...CARDS, ...YOU_CARDS, ...LINE_CARDS].find((c) => c.id === one[1]);
      // The agent's last word is in the opened card's history.
      return json({ card: found, history: [...(found?.said ? [{ kind: 'said', at: NEW, by: CLAUDE, text: found.said }] : []), { kind: 'created', at: OLD, by: CLAUDE }] });
    }
    if (one && method === 'POST') return json({ card: { ...[...CARDS, ...YOU_CARDS].find((c) => c.id === one[1])!, sent: body?.op === 'send' ? { at: NEW, to: CLAUDE, thread_id: body.thread_id } : null } });
    if (url.pathname === '/api/inbox/cards') return json({ card: card('crd_new', { title: String(body?.title), agent: null, notes: (body?.notes as string) ?? null }) });
    if (/^\/api\/inbox\/threads\/[^/]+\/message$/.test(url.pathname)) return json({ message: { id: 'msg_start' }, replayed: false });
    return json({ error: 'not scripted' }, 404);
  }) as typeof fetch;
  restorers.push(() => {
    globalThis.fetch = original;
  });
}

interface Drawn {
  moves: { id: string; move: BoardMove }[];
  opened: (string | null)[];
  seen: number;
  changed: number;
  rerender: (over: Partial<BoardPageProps>) => void;
}

function draw(over: Partial<BoardPageProps> = {}): Drawn {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const drawn: Drawn = { moves: [], opened: [], seen: 0, changed: 0, rerender: () => {} };
  let props: BoardPageProps = {
    view: 'lanes',
    mcpCommand: ['/Users/ada/.local/bin/plannotator', 'inbox', 'mcp'],
    claimIntro: false,
    model: { serverSession: 's', cursor: 1, cards: CARDS, dropped_unseen: 1, seen_seq: LOOK },
    error: null,
    visitLook: LOOK,
    handled: new Set(),
    projects: [{ id: 'prj_1', key: 'web', name: 'web', root: '/Users/ada/src/web', created_at: OLD, threads: 1, unread: 0 }] as BoardPageProps['projects'],
    defaultProject: 'prj_1',
    home: '/Users/ada',
    phone: false,
    openCard: null,
    onOpenCard: (id) => drawn.opened.push(id),
    rowOf: (id) => (id === 'msg_auto' ? ({ thread_id: 'msg_auto', subject: 'Auto-update', project: { id: 'prj_1', name: 'web' } } as unknown as InboxListRow) : null),
    onView: () => {},
    onMove: async (target, move) => {
      drawn.moves.push({ id: target.id, move });
      return { ...target, column: move.op === 'move' ? move.column : move.op === 'drop' ? 'dropped' : (target.aside_from ?? 'backlog') };
    },
    onChanged: () => {
      drawn.changed += 1;
    },
    onSeeDrops: () => {
      drawn.seen += 1;
    },
    onOpenThread: () => {},
    onCreateThread: () => {},
    ...over,
  };
  const render = () => act(() => root!.render(<SidebarProvider><BoardPage {...props} /></SidebarProvider>));
  drawn.rerender = (next) => {
    props = { ...props, ...next };
    render();
  };
  render();
  return drawn;
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0));
  });
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const cardEl = (id: string) => $(`.ib-bcard[data-card-id="${id}"]`);

test.if(hasDom)('the lanes in order, the title row, bold while unread, no "on you" pill', async () => {
  scriptFetch();
  draw();
  await settle();
  expect($$('.ib-blanes [data-lane]').map((lane) => lane.dataset.lane)).toEqual(['backlog', 'todo', 'in_progress', 'in_review', 'done']);
  // No counts in the header (owner, 2026-11-02): its two links alone.
  expect($('[data-board-summary]')).toBeNull();
  expect($('.ib-bhead')!.textContent).not.toContain('in flight');
  expect($('[data-board-link="done"]')!.textContent).toBe('All done');
  expect($('[data-board-link="cancelled"]')!.textContent).toBe('Cancelled 1');
  expect($('[data-board-link="icebox"]')).toBeNull();
  expect(cardEl('crd_price')!.querySelector('.ib-bc-line')!.textContent).toBe('You: Read the copy, then say go');
  // The marks and the age sit in the title row, in this order; a card with nothing owed or pending is that row alone.
  expect([...cardEl('crd_vite')!.querySelectorAll('.ib-bc-top .ib-bc-meta > *')].map((el) => el.className.split(' ')[0])).toEqual(['ib-bc-mark', 'ib-bc-who', 'ib-bc-age']);
  expect(cardEl('crd_vite')!.querySelector('.ib-bc-bot')).toBeNull();
  // Heard after the look: bold. Before it: not.
  expect(cardEl('crd_auto')!.hasAttribute('data-unread')).toBe(true);
  expect(cardEl('crd_hero')!.hasAttribute('data-unread')).toBe(false);
  expect(cardEl('crd_tab')).toBeNull();
  expect($('.ib-onyou')).toBeNull();
  // A card is a button that opens it, named with its state.
  const open = cardEl('crd_auto')!.querySelector<HTMLButtonElement>('[data-card-open]')!;
  expect(open.getAttribute('aria-label')).toContain('Auto-update for users');
  act(() => open.click());
  expect(calls.some((c) => c.path.startsWith('/api/inbox/cards/'))).toBe(false);
});

test.if(hasDom)('a second line only when the person owes something or a send is pending; the agent’s last word only in the opened card', async () => {
  scriptFetch();
  draw({ model: { serverSession: 's', cursor: 1, cards: LINE_CARDS, dropped_unseen: 0, seen_seq: LOOK }, openCard: 'crd_said' });
  await settle();
  const second = (id: string) => cardEl(id)!.querySelector('.ib-bc-bot .ib-bc-line')?.textContent ?? null;
  expect(second('crd_owe')).toBe('You: Read the copy, then say go');
  expect(second('crd_wait')).toBe('Sent to Codex');
  expect(second('crd_said')).toBeNull();
  // Never the agent's word on a lane card, whether or not it has a second line.
  for (const c of LINE_CARDS) expect(cardEl(c.id)!.textContent).not.toContain(c.said!);
  // The opened card has it.
  await settle();
  expect($('[data-card-panel="crd_said"]')!.textContent).toContain('Option 3 of 6 rendered');
});

// Review of #2248: the title is inline, so its own box never reads as cut; the clamp is on the title button.
// What regresses: a title cut at three lines (or a long word cut at the edge) with no way to read it whole.
test.if(hasDom)('a lane card title cut by its clamp opens the full title in a tooltip; one that fits opens none', async () => {
  scriptFetch();
  draw({ model: { serverSession: 's', cursor: 1, cards: LINE_CARDS, dropped_unseen: 0, seen_seq: LOOK } });
  await settle();
  const title = (id: string) => cardEl(id)!.querySelector<HTMLElement>('.ib-bc-t')!;
  const main = (id: string) => cardEl(id)!.querySelector<HTMLElement>('.ib-bc-main')!;
  // Clamped: the button's content is taller than the button.
  Object.defineProperty(main('crd_said'), 'scrollHeight', { configurable: true, get: () => 66 });
  Object.defineProperty(main('crd_said'), 'clientHeight', { configurable: true, get: () => 59 });
  expect(await tooltipOf(title('crd_said'))).toBe('Hero scene timers');
  unhover(title('crd_said'));
  await settle();
  sized(main('crd_owe'), 180, 180);
  expect(await tooltipOf(title('crd_owe'))).toBeNull();
});

test.if(hasDom)('"You: …" opens the thread where the person makes the call, a target apart from opening the card', async () => {
  scriptFetch();
  const threads: { card: string; thread: string }[] = [];
  const drawn = draw({
    model: { serverSession: 's', cursor: 1, cards: YOU_CARDS, dropped_unseen: 0, seen_seq: LOOK },
    rowOf: youRow,
    onOpenThread: (target, thread) => threads.push({ card: target.id, thread }),
  });
  await settle();
  const link = (id: string) => cardEl(id)!.querySelector<HTMLButtonElement>('[data-card-you-link]')!;
  // Two buttons on each card: the title opens the card, "You: …" its thread.
  expect(cardEl('crd_two')!.querySelectorAll('button').length).toBe(2);
  // Its name holds the words it shows (WCAG 2.5.3), so a voice user can say what they see.
  for (const id of ['crd_two', 'crd_sent']) expect(link(id).getAttribute('aria-label')!.startsWith(link(id).textContent!)).toBe(true);
  // The sent thread first; else the linked thread that spoke last.
  act(() => link('crd_sent').click());
  act(() => link('crd_two').click());
  expect(threads).toEqual([
    { card: 'crd_sent', thread: 'msg_sent' },
    { card: 'crd_two', thread: 'msg_new' },
  ]);
  expect(drawn.opened).toEqual([]);
  // No thread linked: "You: …" is plain words, no second tab stop; a click on them opens the card.
  expect(cardEl('crd_none')!.querySelector('[data-card-you-link]')).toBeNull();
  expect(cardEl('crd_none')!.querySelectorAll('button').length).toBe(1);
  act(() => cardEl('crd_none')!.querySelector<HTMLElement>('.ib-bc-youw')!.click());
  expect(drawn.opened).toEqual(['crd_none']);
  // The title, and anywhere else on the card, open the card, never a thread.
  act(() => cardEl('crd_two')!.querySelector<HTMLButtonElement>('[data-card-open]')!.click());
  act(() => cardEl('crd_sent')!.querySelector<HTMLElement>('.ib-bc-age')!.click());
  expect(drawn.opened).toEqual(['crd_none', 'crd_two', 'crd_sent']);
  expect(threads.length).toBe(2);
});

test.if(hasDom)('the opened card: New thread under Threads and Create thread both open compose to the card’s live agent', async () => {
  scriptFetch([{ project: { id: 'prj_1', name: 'web', root: '/Users/ada/src/web' }, sessions: [{ session: 'ses_claude', host: 'claude-code', started_at: OLD, last_seen_at: NEW, busy: false, idle_since: NEW, last_thread: null }] }]);
  const threads: { card: string; thread: string }[] = [];
  const created: { card: string; session: string | null }[] = [];
  const drawn = draw({
    model: { serverSession: 's', cursor: 1, cards: YOU_CARDS, dropped_unseen: 0, seen_seq: LOOK },
    rowOf: youRow,
    openCard: 'crd_two',
    onOpenThread: (target, thread) => threads.push({ card: target.id, thread }),
    onCreateThread: (target, session) => created.push({ card: target.id, session }),
  });
  await settle();
  const newThread = $('[data-card-panel] [data-card-new-thread]') as HTMLButtonElement;
  expect(newThread.textContent).toBe('New thread');
  act(() => newThread.click());
  expect(created).toEqual([{ card: 'crd_two', session: 'ses_claude' }]);
  const open = $('[data-card-panel] .ib-crdp-top [data-card-open-thread]') as HTMLButtonElement;
  // Named by its own words (no aria-label to drift from them), described by what the person owes.
  expect(open.hasAttribute('aria-label')).toBe(false);
  expect(document.getElementById(open.getAttribute('aria-describedby')!)!.textContent).toContain('Merge #15');
  expect($('[data-card-create-thread]')).toBeNull();
  act(() => open.click());
  expect(threads).toEqual([{ card: 'crd_two', thread: 'msg_new' }]);
  // Ask for an update: by History, never beside the agent.
  expect($('[data-card-panel] .ib-crdp-hhead [data-card-ask]')!.textContent).toBe('Ask for an update');
  expect($('[data-card-panel] .ib-crdp-who [data-card-ask]')).toBeNull();
  // No thread linked: no Open thread; Create thread goes to the card’s live agent.
  drawn.rerender({ openCard: 'crd_none' });
  await settle();
  expect($('[data-card-open-thread]')).toBeNull();
  // No thread: Create thread covers it, so no New thread and no empty Threads section.
  expect($('[data-card-panel] [data-card-new-thread]')).toBeNull();
  expect($('[data-card-panel] section[aria-label="Threads"]')).toBeNull();
  const create = $('[data-card-panel] .ib-crdp-top [data-card-create-thread]') as HTMLButtonElement;
  expect(create.textContent).toBe('Create thread');
  expect(create.disabled).toBe(false);
  act(() => create.click());
  expect(created).toEqual([
    { card: 'crd_two', session: 'ses_claude' },
    { card: 'crd_none', session: 'ses_claude' },
  ]);
  expect(threads.length).toBe(1);
});

test.if(hasDom)('the agents’ drops show above the lanes with their reason; Got it says the person looked', async () => {
  scriptFetch();
  const drawn = draw();
  await settle();
  const notice = $('[data-dropped-notice]')!;
  expect(notice.getAttribute('data-dropped-notice')).toBe('1');
  expect(notice.textContent).toContain('Spike: SQLite for the store');
  expect(notice.textContent).toContain('Superseded by the JSONL store');
  act(() => $('[data-dropped-seen]')!.click());
  expect(drawn.seen).toBe(1);
  act(() => $('[data-card-restore="crd_sqlite"]')!.click());
  await settle();
  expect(drawn.moves).toEqual([{ id: 'crd_sqlite', move: { op: 'restore' } }]);
});

test.if(hasDom)('the opened card: its history and links read now, then Mark done, and Cancel with a reason', async () => {
  scriptFetch();
  const drawn = draw({ openCard: 'crd_vite' });
  await settle();
  const panel = $('[data-card-panel="crd_vite"]')!;
  expect(panel).not.toBeNull();
  expect(cardEl('crd_vite')!.hasAttribute('data-open')).toBe(true);
  expect(calls.map((c) => `${c.method} ${c.path}`)).toContain('GET /api/inbox/cards/crd_vite/refs');
  expect(calls.map((c) => `${c.method} ${c.path}`)).toContain('GET /api/inbox/cards/crd_vite');
  expect(panel.querySelector('section[aria-label="History"]')!.textContent).toContain('Created');
  act(() => panel.querySelector<HTMLButtonElement>('[data-card-ship]')!.click());
  expect(panel.querySelector('[data-card-icebox]')).toBeNull();
  act(() => panel.querySelector<HTMLButtonElement>('[data-card-drop]')!.click());
  const reason = panel.querySelector<HTMLInputElement>('[data-drop-reason]')!;
  expect(reason).not.toBeNull();
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(reason, 'Folded into the plan');
    reason.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => panel.querySelector<HTMLButtonElement>('[data-drop-confirm]')!.click());
  await settle();
  expect(drawn.moves).toEqual([
    { id: 'crd_vite', move: { op: 'move', column: 'done' } },
    { id: 'crd_vite', move: { op: 'drop', reason: 'Folded into the plan' } },
  ]);
  // Escape closes it.
  act(() => panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(drawn.opened).toContain(null);
});

test.if(hasDom)('Start on an agent’s Todo card tells its live agent in the card’s thread and marks the card sent; it never moves it', async () => {
  scriptFetch([{ project: { id: 'prj_1', name: 'web', root: '/Users/ada/src/web' }, sessions: [{ session: 'ses_claude', host: 'claude-code', started_at: OLD, last_seen_at: NEW, busy: false, idle_since: NEW, last_thread: null }] }]);
  const drawn = draw({ openCard: 'crd_auto' });
  await settle();
  const start = $('[data-card-start]') as HTMLButtonElement;
  expect(start).not.toBeNull();
  expect(start.disabled).toBe(false);
  await act(async () => start.click());
  await settle();
  const message = calls.find((c) => c.path === '/api/inbox/threads/msg_auto/message')!;
  expect(message.body).toMatchObject({ session: 'ses_claude' });
  expect(String(message.body!.body)).toContain('Auto-update for users');
  expect(calls.find((c) => c.path === '/api/inbox/cards/crd_auto' && c.method === 'POST')!.body).toMatchObject({ op: 'send', thread_id: 'msg_start' });
  expect(drawn.moves).toEqual([]);
  expect(drawn.changed).toBe(1);
});

test.if(hasDom)('a card the person made gets Send to an agent, not Start; no live agent leaves Start off', async () => {
  scriptFetch();
  draw({ openCard: 'crd_auto' });
  await settle();
  expect(($('[data-card-start]') as HTMLButtonElement).disabled).toBe(true);
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  draw({ openCard: 'crd_poly' });
  await settle();
  // The person's own Backlog idea: Send to an agent, no Start.
  expect($('[data-card-start]')).toBeNull();
  expect($('[data-card-panel="crd_poly"] [data-card-send]')).not.toBeNull();
});

test.if(hasDom)('New card into Backlog with its notes', async () => {
  scriptFetch();
  const drawn = draw();
  await settle();
  act(() => $('[data-board-new]')!.click());
  await settle();
  const title = $('[data-new-card-title]') as HTMLInputElement;
  const notes = $('[data-new-card-notes]') as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'A roadmap page');
    title.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, 'One page of what is next.');
    notes.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const add = $$('[data-new-card-add]').at(-1)!;
  expect(add.textContent).toContain('Add to Backlog');
  await act(async () => add.click());
  await settle();
  expect(calls.find((c) => c.path === '/api/inbox/cards' && c.method === 'POST')!.body).toMatchObject({ project: 'prj_1', title: 'A roadmap page', notes: 'One page of what is next.', column: 'backlog' });
  expect(drawn.changed).toBe(1);
  expect($('[data-board-live]')!.textContent).toBe('Added “A roadmap page” to Backlog.');
});

test.if(hasDom)('an empty Board says "No cards yet" with Copy prompt', async () => {
  scriptFetch();
  draw({ model: { serverSession: 's', cursor: 1, cards: [], dropped_unseen: 0, seen_seq: null } });
  await settle();
  expect($('[data-board-empty]')!.textContent).toContain('No cards yet');
});

test.if(hasDom)('a phone: one stacked list, Done and Cancelled folded at the end', async () => {
  scriptFetch();
  draw({ phone: true });
  await settle();
  expect($('[data-board-view="phone"]')).not.toBeNull();
  expect($('.ib-blanes')).toBeNull();
  const folds = $$('[data-board-fold]');
  expect(folds.map((b) => [b.dataset.boardFold, b.getAttribute('aria-expanded')]).slice(-2)).toEqual([
    ['done', 'false'],
    ['dropped', 'false'],
  ]);
  // A folded group keeps its body (aria-controls names it), hidden. Booleans, so a failure
  // prints one word, never the React node.
  const shown = () => {
    const el = cardEl('crd_tab');
    return el === null ? 'absent' : el.closest('[hidden]') ? 'hidden' : 'shown';
  };
  // Done long ago: not in the fold's last seven days; All done shows it, and takes focus to it (the button leaves).
  expect(shown()).toBe('absent');
  act(() => $('[data-board-fold="done"]')!.click());
  expect(shown()).toBe('absent');
  act(() => ($('[data-board-done-all]') as HTMLButtonElement).click());
  expect(shown()).toBe('shown');
  expect($('[data-board-done-all]')).toBeNull();
  expectFocusOn(cardEl('crd_tab')!.querySelector('[data-card-open]'), 'the card All done showed');
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

test.if(hasDom)('the Done lane: cards done in the last seven days, the rest behind All done; a lane card can be dragged out of it', async () => {
  scriptFetch();
  const cards = [
    card('crd_fresh', { title: 'Done this week', column: 'done', moved_at: daysAgo(2) }),
    card('crd_stale', { title: 'Done last month', column: 'done', moved_at: daysAgo(30) }),
    card('crd_work', { title: 'Still going', column: 'in_progress' }),
  ];
  const drawn = draw({ model: { serverSession: 's', cursor: 1, cards, dropped_unseen: 0, seen_seq: LOOK } });
  await settle();
  const lane = (column: string) => $(`.ib-blanes [data-lane="${column}"]`)!;
  expect([...lane('done').querySelectorAll<HTMLElement>('[data-card-id]')].map((el) => el.dataset.cardId)).toEqual(['crd_fresh']);
  expect(lane('done').querySelector('.ib-lane-n')!.textContent).toBe('1');
  expect(cardEl('crd_stale')).toBeNull();
  // A Board whose only lane cards were done this week is not empty.
  expect($('[data-board-empty]')).toBeNull();
  // The person moves a done card back as any other: drag it to a lane.
  const transfer = { effectAllowed: '', dropEffect: '', setData() {} };
  act(() => {
    cardEl('crd_fresh')!.dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer: transfer }));
  });
  act(() => {
    lane('in_progress').dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: transfer }));
  });
  expect(drawn.moves).toEqual([{ id: 'crd_fresh', move: { op: 'move', column: 'in_progress' } }]);
});

test.if(hasDom)('"Waiting on you": a card before In review whose thread waits on the person says so and opens it; it never moves', async () => {
  scriptFetch();
  const threads: { card: string; thread: string }[] = [];
  const cards = [
    card('crd_q', { title: 'Pager fix', column: 'in_progress', threads: ['msg_quiet', 'msg_ask'] }),
    card('crd_r', { title: 'Ready PR', column: 'in_review', you: 'Merge #42', threads: ['msg_ask2'] }),
    card('crd_n', { title: 'Nothing asked', column: 'todo', threads: ['msg_quiet'] }),
    card('crd_s', { title: 'Finished', column: 'done', moved_at: daysAgo(1), threads: ['msg_ask3'] }),
  ];
  const rows: Record<string, { section: string; subject: string }> = {
    msg_quiet: { section: 'quiet', subject: 'Old chat' },
    msg_ask: { section: 'waiting', subject: 'Page numbers in pager' },
    msg_ask2: { section: 'stopped', subject: 'Merge?' },
    msg_ask3: { section: 'holding', subject: 'Follow-up' },
  };
  const drawn = draw({
    model: { serverSession: 's', cursor: 1, cards, dropped_unseen: 0, seen_seq: LOOK },
    rowOf: (id) => (rows[id] ? ({ thread_id: id, project: { id: 'prj_1', name: 'web' }, ...rows[id] } as unknown as InboxListRow) : null),
    onOpenThread: (target, thread) => threads.push({ card: target.id, thread }),
  });
  await settle();
  const second = (id: string) => cardEl(id)!.querySelector('.ib-bc-bot .ib-bc-line')?.textContent ?? null;
  expect(second('crd_q')).toBe('Waiting on you: Page numbers in pager');
  // In review keeps its own "You: …"; nothing waiting, or done: no line.
  expect(second('crd_r')).toBe('You: Merge #42');
  expect(second('crd_n')).toBeNull();
  expect(second('crd_s')).toBeNull();
  // The card stays in its lane; the header counts nothing.
  expect($('[data-board-summary]')).toBeNull();
  expect(cardEl('crd_q')!.closest('[data-lane]')!.getAttribute('data-lane')).toBe('in_progress');
  const link = cardEl('crd_q')!.querySelector<HTMLButtonElement>('[data-card-waiting]')!;
  expect(link.getAttribute('aria-label')!.startsWith(link.textContent!)).toBe(true);
  act(() => link.click());
  expect(threads).toEqual([{ card: 'crd_q', thread: 'msg_ask' }]);
  expect(drawn.opened).toEqual([]);
  expect(drawn.moves).toEqual([]);
});

/** An IntersectionObserver that sees every card it is given (happy-dom never scrolls). */
function seeEveryCard() {
  const saved = globalThis.IntersectionObserver;
  class Seen {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target, isIntersecting: true } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  globalThis.IntersectionObserver = Seen as unknown as typeof IntersectionObserver;
  restorers.push(() => {
    globalThis.IntersectionObserver = saved;
  });
}

test.if(hasDom)('a lane card shows its linked PR as a mark: quiet until read, then its state, in its name and tooltip', async () => {
  scriptFetch();
  seeEveryCard();
  draw({ marks: true });
  // Before the answer: the neutral mark, named without a state.
  const neutral = $('.ib-bcard[data-card-id="crd_vite"] [data-card-mark]');
  expect(neutral?.dataset.cardMark).toBe('unknown');
  expect($('.ib-bcard[data-card-id="crd_vite"] [data-card-open]')!.getAttribute('aria-label')).toEndWith('. Pull request #12');
  // Cards with no link carry no mark.
  expect($('.ib-bcard[data-card-id="crd_hero"] [data-card-mark]')).toBeNull();
  await act(async () => {
    await new Promise((done) => setTimeout(done, 300));
  });
  await settle();
  const asked = calls.filter((c) => c.path === '/api/inbox/cards/marks');
  // One request for the cards in view, naming only those that link something.
  expect(asked).toHaveLength(1);
  expect(asked[0]!.body!.cards).toEqual(['crd_vite']);
  const mark = $('.ib-bcard[data-card-id="crd_vite"] [data-card-mark]')!;
  expect(mark.dataset.cardMark).toBe('merged');
  expect(mark.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  expect($('.ib-bcard[data-card-id="crd_vite"] [data-card-open]')!.getAttribute('aria-label')).toEndWith('. Pull request #12, merged');
  // A component tooltip, never a native title.
  expect(document.querySelector('.ib-bcard [title]')).toBeNull();
  // Moving the card, or a re-render, asks nothing more while the mark is fresh.
  await act(async () => {
    await new Promise((done) => setTimeout(done, 300));
  });
  expect(calls.filter((c) => c.path === '/api/inbox/cards/marks')).toHaveLength(1);
});

test.if(hasDom)('a page that may not read marks (over the tailnet) asks nothing and keeps the quiet mark', async () => {
  scriptFetch();
  seeEveryCard();
  draw({ marks: false });
  await act(async () => {
    await new Promise((done) => setTimeout(done, 300));
  });
  expect(calls.filter((c) => c.path === '/api/inbox/cards/marks')).toHaveLength(0);
  expect($('.ib-bcard[data-card-id="crd_vite"] [data-card-mark]')!.dataset.cardMark).toBe('unknown');
});

// Columns v2: Backlog is not in flight, yet a Board of Backlog ideas only must still draw its lanes.
test.if(hasDom)('a Board holding only Backlog ideas draws them, never the empty Board line', async () => {
  scriptFetch();
  draw({ model: { serverSession: 's', cursor: 1, cards: [card('crd_idea', { title: 'Themes for the Board', agent: null, created_by: PERSON, heard_by: PERSON })], dropped_unseen: 0, seen_seq: LOOK } });
  await settle();
  expect($('[data-board-empty]')).toBeNull();
  expect(cardEl('crd_idea')).not.toBeNull();
});

test.if(hasDom)('a card linking only a Jira issue (a link only) draws no lane mark and is never asked about; beside a PR, the PR keeps the mark', async () => {
  scriptFetch();
  seeEveryCard();
  const jira = { kind: 'issue', source: 'jira', ref: 'DEMO-123', url: 'https://example.atlassian.net/browse/DEMO-123' };
  const cards = [
    card('crd_jira', { title: 'Payment retries', column: 'in_progress', refs: [jira] }),
    card('crd_both', { title: 'vite 8 and Jira', column: 'in_progress', refs: [{ kind: 'pr', source: 'github', ref: 'acme/widgets#12', url: 'https://github.com/acme/widgets/pull/12' }, jira] }),
  ];
  draw({ marks: true, model: { serverSession: 's', cursor: 1, cards, dropped_unseen: 0, seen_seq: LOOK } });
  expect($('.ib-bcard[data-card-id="crd_jira"] [data-card-mark]')).toBeNull();
  expect($('.ib-bcard[data-card-id="crd_jira"] [data-card-open]')!.getAttribute('aria-label')).not.toContain('DEMO-123');
  expect($('.ib-bcard[data-card-id="crd_both"] [data-card-mark]')!.dataset.cardMarkKind).toBe('pr');
  await act(async () => {
    await new Promise((done) => setTimeout(done, 300));
  });
  await settle();
  const asked = calls.filter((c) => c.path === '/api/inbox/cards/marks');
  expect(asked.flatMap((c) => c.body!.cards as string[])).toEqual(['crd_both']);
});

// The checklist lives only in its thread (owner, 2026-11-09: "This feature should have nothing to do with anywhere
// else in the app"): neither the lane card nor the opened card shows one, even while the cards read carries the
// thread's lists and the thread's row says a step waits on the person (`steps_waiting`).
function checklist(steps: { step: string; status: InboxStepStatus }[]): InboxStepsWire {
  return { id: 'stp_auto', project_id: 'prj_1', thread_id: 'msg_auto', agent: CLAUDE as Extract<InboxAuthor, { kind: 'agent' }>, updated_at: NEW, presence: 'working', steps: steps.map((s) => ({ ...s, note: null, at: NEW })) };
}

test.if(hasDom)('a Board card never shows a checklist, on the lane or opened, even while a step waits on the person', async () => {
  scriptFetch();
  const steps = { msg_auto: [checklist([{ step: 'Read the issue', status: 'done' }, { step: 'Pick the updater', status: 'waiting' }, { step: 'Wire the menu', status: 'doing' }])] };
  const waitingRow = (id: string) => (id === 'msg_auto' ? ({ thread_id: 'msg_auto', subject: 'Auto-update', project: { id: 'prj_1', name: 'web' }, steps_waiting: true } as unknown as InboxListRow) : null);
  draw({ rowOf: waitingRow, model: { serverSession: 's', cursor: 1, cards: CARDS, dropped_unseen: 0, seen_seq: LOOK, steps }, openCard: 'crd_auto' });
  await settle();
  const lane = cardEl('crd_auto')!;
  const panel = $('[data-card-panel="crd_auto"]')!;
  expect(panel).not.toBeNull();
  for (const el of [lane, panel]) {
    expect(el.querySelector('[data-step-mark], [data-card-steps], [data-card-checklist], [data-steps-head], [class*="ib-stg"]')).toBeNull();
    expect(el.textContent).not.toMatch(/checklist|Pick the updater|1\/3/i);
  }
  expect(lane.querySelector('[data-card-open]')!.getAttribute('aria-label')).not.toMatch(/checklist|waiting on you/i);
});

// One Board across linked machines: a linked machine's card on this Board.
const SELF_ID = `ibx_01K${'0'.repeat(22)}S`;
const MINI = `ibx_01K${'0'.repeat(22)}M`;

test.if(hasDom)("a linked machine's card: its project names the machine, bold by that machine's look, opened and moved there; a held move is no failure", async () => {
  const { rememberMachine, resetMachineRoutes, setSelfMachine } = await import('./inboxUrl');
  const { machinesModel } = await import('./machines');
  setSelfMachine(SELF_ID);
  restorers.push(() => resetMachineRoutes());
  const own = card('crd_own', { title: 'Release notes', column: 'todo', heard_seq: 50 });
  const far = card('crd_far', { title: 'Refund webhook', column: 'in_progress', project_id: 'prj_far', heard_seq: 50, machine: MINI });
  rememberMachine([far.id, far.project_id], MINI);
  scriptFetch();
  const drawn = draw({
    model: { serverSession: 's', cursor: 1, cards: [own, far], dropped_unseen: 0, seen_seq: LOOK },
    machineLooks: { [MINI]: 100 },
    projects: [
      { id: 'prj_1', key: 'web', name: 'web', root: '/Users/ada/src/web', created_at: OLD, threads: 1, unread: 0 },
      { id: 'prj_far', key: 'web', name: 'web', root: '/srv/web', created_at: OLD, threads: 1, unread: 0, machine: MINI },
    ] as BoardPageProps['projects'],
    machines: machinesModel([
      { id: SELF_ID, name: 'Studio', self: true, state: 'online', since: OLD, reason: null, version: '1', address: null, both_ways: true, waiting: 0 },
      { id: MINI, name: 'Mac-mini', self: false, state: 'online', since: OLD, reason: null, version: '1', address: null, both_ways: true, waiting: 0, marks: ['cards'] },
    ] as Parameters<typeof machinesModel>[0]),
    onMove: async (target, move) => {
      drawn.moves.push({ id: target.id, move });
      return 'held';
    },
  });
  await settle();
  // Its machine the quiet way a list row has it; this Inbox's own card as before.
  expect(cardEl('crd_far')!.textContent).toContain('web · Mac-mini');
  expect(cardEl('crd_own')!.textContent).not.toContain('Mac-mini');
  // Heard at 50: unread by this Inbox's look (10), read by Mac-mini's own (100).
  expect(cardEl('crd_own')!.hasAttribute('data-unread')).toBe(true);
  expect(cardEl('crd_far')!.hasAttribute('data-unread')).toBe(false);

  // Opened: its history and its agents are read on Mac-mini, through the forward.
  drawn.rerender({ openCard: 'crd_far' });
  await settle();
  const paths = calls.map((c) => `${c.method} ${c.path}`);
  expect(paths).toContain(`GET /api/inbox/m/${MINI}/cards/crd_far`);
  expect(paths).toContain(`GET /api/inbox/m/${MINI}/sessions`);
  expect(paths).not.toContain('GET /api/inbox/cards/crd_far');

  // Mac-mini asleep: Mark done waits for it, and the Board says no failure.
  act(() => $('[data-card-panel="crd_far"]')!.querySelector<HTMLButtonElement>('[data-card-ship]')!.click());
  await settle();
  expect(drawn.moves).toEqual([{ id: 'crd_far', move: { op: 'move', column: 'done' } }]);
  expect($('.ib-bfail')).toBeNull();
});

/**
 * New card's tries (issue #4153): the Inbox answers each create in turn from `answers` (a status and its error; then
 * the card). A refusal made nothing, so the next Add sends what the dialog says now; a try whose answer may have
 * made the card is replayed under its key.
 */
async function newCardTries(answers: { status: number; error: string }[]) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:1');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method, path: url.pathname, body });
    if (url.pathname === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/ada', projects: [] });
    if (url.pathname === '/api/inbox/board/intro') return json({ show: false });
    if (url.pathname === '/api/inbox/cards' && method === 'POST') {
      const refused = answers.shift();
      if (refused) return json({ code: 'validation_error', error: refused.error }, refused.status);
      return json({ card: card('crd_new', { title: String(body?.title), agent: null, notes: null, refs: [] }) });
    }
    if (url.pathname === '/api/inbox/cards/crd_new' && method === 'POST') return json({ card: card('crd_new', { title: String(body?.title), agent: null, notes: null }) });
    return json({ error: 'not scripted' }, 404);
  }) as typeof fetch;
  restorers.push(() => {
    globalThis.fetch = original;
  });
  const drawn = draw();
  await settle();
  act(() => $('[data-board-new]')!.click());
  await settle();
  const type = async (selector: string, value: string) => {
    const field = $(selector) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const add = async () => {
    await act(async () => $$('[data-new-card-add]').at(-1)!.click());
    await settle();
  };
  const creates = () => calls.filter((c) => c.path === '/api/inbox/cards' && c.method === 'POST').map((c) => c.body!);
  return { drawn, type, add, creates };
}

const BAD_LINK = 'Not a link to an issue or PR: "harbor#".';

test.if(hasDom)('New card refused for a bad link: with the link taken out, Add makes the card without it', async () => {
  const { drawn, type, add, creates } = await newCardTries([{ status: 400, error: BAD_LINK }]);
  await type('[data-new-card-title]', 'Check refs');
  await type('[data-new-card-links]', 'harbor#');
  await add();
  expect($('[data-new-card-error]')!.textContent).toBe(BAD_LINK);
  await type('[data-new-card-links]', '');
  await add();
  expect(creates().map((c) => [c.title, c.refs])).toEqual([['Check refs', ['harbor#']], ['Check refs', []]]);
  expect($('[data-new-card-error]')).toBeNull();
  expect(drawn.changed).toBe(1);
  expect($('[data-board-live]')!.textContent).toBe('Added “Check refs” to Backlog.');
});

test.if(hasDom)('New card: a lost answer (a 503) is replayed under its key; that replay refused, the fixed link goes next', async () => {
  const { drawn, type, add, creates } = await newCardTries([{ status: 503, error: 'The Inbox is busy.' }, { status: 400, error: BAD_LINK }]);
  await type('[data-new-card-title]', 'Check refs');
  await type('[data-new-card-links]', 'harbor#');
  await add();
  // The first try may have made the card: the next Add replays it as it was, even with the link taken out.
  await type('[data-new-card-links]', '');
  await add();
  expect($('[data-new-card-error]')!.textContent).toBe(BAD_LINK);
  await add();
  const [first, replay, fixed] = creates();
  expect(replay).toEqual(first!);
  expect(fixed).toMatchObject({ title: 'Check refs', refs: [] });
  expect(drawn.changed).toBe(1);
});

test.if(hasDom)('the opened card: a person’s card with a thread and no live session still shows New thread, disabled', async () => {
  scriptFetch();
  const cards = [card('crd_mine', { title: 'My idea', column: 'todo', agent: null, created_by: PERSON, heard_by: PERSON, threads: ['msg_new'] })];
  draw({ openCard: 'crd_mine', model: { serverSession: 's', cursor: 1, cards, dropped_unseen: 0, seen_seq: LOOK } });
  await settle();
  const newThread = $('[data-card-panel] [data-card-new-thread]') as HTMLButtonElement;
  expect(newThread).not.toBeNull();
  expect(newThread.disabled).toBe(true);
});

/**
 * New card's priority: a scripted Inbox that keeps the one card the dialog
 * makes, applies its priority writes, and can lose a create answer or refuse a
 * write. Every create and priority write is in `calls`.
 */
function scriptNewCard(opts: {
  sessions?: unknown[];
  /** 'lose': the answer is lost after the server made the card; 'hold': it never arrives. A Response: refused/failed, nothing made. */
  create?: (body: Record<string, unknown>, attempt: number) => 'lose' | 'hold' | Response | null;
  /** 'fail': the write is refused. 'lose': the write lands but the answer is lost. */
  priority?: (body: Record<string, unknown>, card: InboxCardWire, attempt: number) => 'fail' | 'lose' | null;
  /** How many of the first thread starts fail (the send after the card exists). */
  messageFailures?: number;
} = {}) {
  const original = globalThis.fetch;
  let made: InboxCardWire | null = null;
  let creates = 0;
  let priorityWrites = 0;
  let messageFailures = opts.messageFailures ?? 0;
  /** A create held ('hold') answers when the test says so. */
  let answerHeld: ((how: 'made' | 'lose') => void) | null = null;
  const makeCard = (body: Record<string, unknown>) => {
    const thread = typeof body.thread_id === 'string' ? body.thread_id : null;
    return card('crd_new', {
      title: String(body.title),
      agent: thread ? CLAUDE : null,
      notes: (body.notes as string | null) ?? null,
      refs: [],
      column: thread ? 'todo' : 'backlog',
      idempotency_key: (body.idempotency_key as string) ?? null,
      ...(body.priority === undefined ? {} : { priority: body.priority as InboxCardPriority | null }),
      ...(thread ? { sent: { at: NEW, to: CLAUDE, thread_id: thread } } : {}),
    });
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:1');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method, path: url.pathname, body });
    if (url.pathname === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/ada', projects: opts.sessions ?? [] });
    if (url.pathname === '/api/inbox/board/intro') return json({ show: false });
    if (url.pathname === '/api/inbox/cards/marks') return json({ marks: {} });
    if (url.pathname === '/api/inbox/cards' && method === 'GET') return json({ serverSession: 's', cursor: 1, cards: made ? [made] : [], dropped_unseen: 0, seen_seq: LOOK });
    if (url.pathname === '/api/inbox/cards' && method === 'POST') {
      creates += 1;
      const answer = opts.create?.(body!, creates);
      // A refused Response made nothing; a lost answer (the server made the card) replays as the same card.
      if (answer instanceof Response) return answer;
      if (!made || made.idempotency_key !== body!.idempotency_key) made = makeCard(body!);
      if (answer === 'hold') {
        return new Promise<Response>((resolve, reject) => {
          answerHeld = (how) => {
            answerHeld = null;
            if (how === 'lose') reject(new TypeError('Failed to fetch'));
            else resolve(json({ card: made, replayed: false }));
          };
        });
      }
      if (answer === 'lose') throw new TypeError('Failed to fetch');
      return json({ card: made, replayed: false });
    }
    if (url.pathname === '/api/inbox/cards/crd_new' && method === 'GET') return json({ card: made, history: [] });
    if (url.pathname === '/api/inbox/cards/crd_new' && method === 'POST') {
      if (body?.op === 'priority') {
        priorityWrites += 1;
        const result = opts.priority?.(body, made!, priorityWrites);
        if (result === 'fail') return json({ code: 'server_error', error: 'The disk is full.' }, 500);
        made = { ...made!, priority: body.priority as InboxCardPriority | null, priority_at: NEW };
        if (result === 'lose') throw new TypeError('Failed to fetch');
        return json({ card: made });
      }
      if (body?.op === 'edit') {
        made = { ...made!, title: String(body.title ?? made!.title), notes: (body.notes as string | null) ?? null };
        return json({ card: made });
      }
      if (body?.op === 'send') {
        made = { ...made!, sent: { at: NEW, to: CLAUDE, thread_id: String(body.thread_id) } };
        return json({ card: made });
      }
      if (body?.op === 'move') {
        made = { ...made!, column: 'backlog' };
        return json({ card: made });
      }
      return json({ card: made });
    }
    if (url.pathname === '/api/inbox/messages' && method === 'POST') {
      if (messageFailures > 0) {
        messageFailures -= 1;
        return json({ code: 'server_error', error: 'The Inbox is busy.' }, 503);
      }
      return json({ thread_id: 'msg_new', message: { id: 'msg_new' }, replayed: false });
    }
    return json({ error: 'not scripted' }, 404);
  }) as typeof fetch;
  restorers.push(() => {
    globalThis.fetch = original;
  });
  // A held create's answer, when the test lets it land: the card the server made, or a lost answer.
  return {
    answer: (how: 'made' | 'lose' = 'made') => answerHeld?.(how),
  };
}

const liveSession = (session: string, project: { id: string | null; name: string; root: string }) => ({
  project,
  sessions: [{ session, host: 'claude-code', started_at: OLD, last_seen_at: NEW, busy: false, idle_since: NEW, last_thread: null }],
});

async function openNewCard() {
  act(() => $('[data-board-new]')!.click());
  await settle();
}

async function typeField(selector: string, value: string) {
  const field = $(selector) as HTMLInputElement | HTMLTextAreaElement;
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pickPriority(value: string) {
  act(() => $('[data-new-card-priority]')!.click());
  await settle();
  act(() => $(`[data-card-priority-option="${value}"]`)!.click());
  await settle();
}

const addNewCard = async () => {
  await act(async () => $$('[data-new-card-add]').at(-1)!.click());
  await settle();
};

const priorityWrites = () => calls.filter((c) => c.path === '/api/inbox/cards/crd_new' && c.method === 'POST' && c.body?.op === 'priority');
const creates = () => calls.filter((c) => c.path === '/api/inbox/cards' && c.method === 'POST');

test.if(hasDom)('New card: No priority by default, beside the two places, with the card priority menu', async () => {
  scriptNewCard();
  draw();
  await settle();
  await openNewCard();
  const trigger = $('[data-new-card-priority]')!;
  expect(trigger).not.toBeNull();
  expect(trigger.getAttribute('aria-label')).toBe('Priority: No priority. Change');
  expect(trigger.textContent).toContain('No priority');
  // Outside the radio group: two places, no third radio.
  expect($('[role="radiogroup"][aria-label="Where it goes"]')!.contains(trigger)).toBe(false);
  expect($$('[data-new-card-mode]').length).toBe(2);
  await pickPriority('high');
  expect($('[data-new-card-priority]')!.getAttribute('aria-label')).toBe('Priority: High. Change');
  // The same choices, glyphs and words as a card's Priority menu.
  act(() => $('[data-new-card-priority]')!.click());
  await settle();
  const menu = $('[data-new-card-priority-menu]')!;
  expect(menu.getAttribute('aria-label')).toBe('Priority');
  expect($$('[data-card-priority-option]').map((el) => [el.getAttribute('data-card-priority-option'), el.textContent])).toEqual([
    ['urgent', 'Urgent'],
    ['high', 'High'],
    ['medium', 'Medium'],
    ['low', 'Low'],
    ['none', 'No priority'],
  ]);
  expect($('[data-card-priority-option="high"]')!.getAttribute('aria-checked')).toBe('true');
  act(() => $('[data-card-priority-option="high"]')!.click());
  // Both modes show it; neither adds a radio.
  act(() => ($('[data-new-card-mode="send"] input') as HTMLInputElement).click());
  await settle();
  expect($('[data-new-card-priority]')).not.toBeNull();
  expect($$('[data-new-card-mode]').length).toBe(2);
});

test.if(hasDom)('New card: No priority is null in the create; High is part of the create, not a second write', async () => {
  scriptNewCard();
  const changed: InboxCardWire[] = [];
  draw({ onChanged: (card) => changed.push(card as InboxCardWire) });
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'A plain card');
  await addNewCard();
  expect(creates().length).toBe(1);
  expect(creates()[0]!.body).toMatchObject({ priority: null });
  expect(priorityWrites()).toEqual([]);
  expect($('[data-board-live]')!.textContent).toBe('Added “A plain card” to Backlog.');

  await openNewCard();
  await typeField('[data-new-card-title]', 'A high card');
  await pickPriority('high');
  await addNewCard();
  expect(creates().length).toBe(2);
  expect(creates()[1]!.body).toMatchObject({ priority: 'high' });
  expect(priorityWrites()).toEqual([]);
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', priority: 'high' });
  expect($('[data-board-live]')!.textContent).toBe('Added “A high card” to Backlog.');
});

test.if(hasDom)('New card: Send to an agent applies the priority too, in the project path and the new-folder thread path', async () => {
  const sessions = [
    liveSession('ses_claude', { id: 'prj_1', name: 'web', root: '/Users/ada/src/web' }),
    liveSession('ses_new', { id: null, name: 'fresh', root: '/Users/ada/src/fresh' }),
  ];
  scriptNewCard({ sessions });
  const changed: InboxCardWire[] = [];
  draw({ onChanged: (card) => changed.push(card as InboxCardWire) });
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Sent with priority');
  await pickPriority('urgent');
  act(() => ($('[data-new-card-mode="send"] input') as HTMLInputElement).click());
  await settle();
  const options = $$('[role="option"]');
  expect(options.length).toBe(2);
  act(() => options[0]!.click());
  await settle();
  await addNewCard();
  const sentCreate = creates().at(-1)!;
  expect(sentCreate.body).toMatchObject({ project: 'prj_1', title: 'Sent with priority', column: 'backlog', priority: 'urgent' });
  expect(sentCreate.body).not.toHaveProperty('thread_id');
  expect(priorityWrites()).toEqual([]);
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', priority: 'urgent', sent: { thread_id: 'msg_new' } });

  // A folder the Inbox has no project for: the thread first, then the card with thread_id.
  await openNewCard();
  await typeField('[data-new-card-title]', 'Sent from a new folder');
  await pickPriority('low');
  act(() => ($('[data-new-card-mode="send"] input') as HTMLInputElement).click());
  await settle();
  const fresh = $$('[role="option"]').find((el) => el.textContent?.includes('fresh'))!;
  act(() => fresh.click());
  await settle();
  await addNewCard();
  const threadCreate = creates().at(-1)!;
  expect(threadCreate.body).toMatchObject({ title: 'Sent from a new folder', thread_id: 'msg_new', priority: 'low' });
  expect(priorityWrites()).toEqual([]);
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', priority: 'low', sent: { thread_id: 'msg_new' } });
});

test.if(hasDom)('the existing-card Send dialog has no priority choice', async () => {
  scriptNewCard();
  draw({ openCard: 'crd_poly' });
  await settle();
  act(() => $('[data-card-panel="crd_poly"] [data-card-send]')!.click());
  await settle();
  expect($('[data-new-card-title]')).not.toBeNull();
  expect($('[data-new-card-priority]')).toBeNull();
  expect($$('[data-new-card-mode]').length).toBe(0);
});

test.if(hasDom)('New card: a lost create answer is replayed under its key; a changed priority is reconciled, never a second card', async () => {
  scriptNewCard({ create: (_body, attempt) => (attempt === 1 ? 'lose' : null) });
  const changed: InboxCardWire[] = [];
  draw({ onChanged: (card) => changed.push(card as InboxCardWire) });
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Retry with priority');
  await pickPriority('high');
  await addNewCard();
  expect($('[data-new-card-error]')).not.toBeNull();
  expect(creates().length).toBe(1);
  expect(priorityWrites()).toEqual([]);
  // The person changes their mind before the retry: the replay is brought to Low, not High.
  await pickPriority('low');
  await addNewCard();
  expect(creates().length).toBe(2);
  expect(creates()[1]!.body!.idempotency_key).toBe(creates()[0]!.body!.idempotency_key);
  expect(priorityWrites().map((c) => c.body)).toEqual([{ op: 'priority', priority: 'low' }]);
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', priority: 'low' });
  expect($('[data-new-card-title]')).toBeNull();
});

test.if(hasDom)('New card: a priority set before a failed send is cleared when the person picks No priority on retry', async () => {
  scriptNewCard({
    sessions: [liveSession('ses_claude', { id: 'prj_1', name: 'web', root: '/Users/ada/src/web' })],
    messageFailures: 1,
  });
  const changed: InboxCardWire[] = [];
  draw({ onChanged: (card) => changed.push(card as InboxCardWire) });
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Send, then clear');
  await pickPriority('high');
  act(() => ($('[data-new-card-mode="send"] input') as HTMLInputElement).click());
  await settle();
  act(() => $('[role="option"]')!.click());
  await settle();
  await addNewCard();
  expect($('[data-new-card-error]')!.textContent).toContain('The Inbox is busy.');
  expect(creates().length).toBe(1);
  expect(creates()[0]!.body).toMatchObject({ priority: 'high' });
  expect(priorityWrites()).toEqual([]);
  // The card exists (refreshed, not lost) and keeps its priority until the retry.
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', priority: 'high' });
  await pickPriority('none');
  await addNewCard();
  expect(creates().length).toBe(1);
  expect(priorityWrites().map((c) => c.body)).toEqual([{ op: 'priority', priority: null }]);
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', priority: null, sent: { thread_id: 'msg_new' } });
  expect($('[data-new-card-title]')).toBeNull();
});

test.if(hasDom)('New card: a failed priority write keeps the made card, says so, and retries without a second card', async () => {
  scriptNewCard({
    create: (_body, attempt) => (attempt === 1 ? 'lose' : null),
    priority: (_body, _card, attempt) => (attempt === 1 ? 'fail' : null),
  });
  const changed: InboxCardWire[] = [];
  draw({ onChanged: (card) => changed.push(card as InboxCardWire) });
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Made, priority later');
  await pickPriority('medium');
  await addNewCard();
  // The create's answer was lost; the card exists with Medium on the server.
  expect($('[data-new-card-error]')!.textContent).toContain('Failed to fetch');
  expect(creates().length).toBe(1);
  await pickPriority('high');
  await addNewCard();
  expect($('[data-new-card-error]')!.textContent).toContain('The card was made, but its priority could not be confirmed.');
  expect($('[data-new-card-error]')!.textContent).toContain('The disk is full.');
  // The created card is handed to the Board (not lost), and the dialog stays for a retry.
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', title: 'Made, priority later', priority: 'medium' });
  expect($('[data-new-card-title]')).not.toBeNull();
  await addNewCard();
  expect(creates().length).toBe(2);
  expect(creates()[1]!.body!.idempotency_key).toBe(creates()[0]!.body!.idempotency_key);
  expect(priorityWrites().map((c) => c.body)).toEqual([
    { op: 'priority', priority: 'high' },
    { op: 'priority', priority: 'high' },
  ]);
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', priority: 'high' });
  expect($('[data-new-card-title]')).toBeNull();
});

test.if(hasDom)('New card: Escape with a save held, then New card again, finishes that card instead of making a second', async () => {
  scriptNewCard({ create: (_body, attempt) => (attempt === 1 ? 'lose' : null) });
  draw();
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Held answer');
  await addNewCard();
  expect($('[data-new-card-error]')).not.toBeNull();
  expect(creates().length).toBe(1);
  // The person dismisses the dialog while its answer is not known, then opens New card again.
  act(() => $('[data-dialog="new-card"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await settle();
  expect($('[data-new-card-title]')).toBeNull();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Held answer, retried');
  await addNewCard();
  expect(creates().length).toBe(2);
  expect(creates()[1]!.body!.idempotency_key).toBe(creates()[0]!.body!.idempotency_key);
  expect($('[data-new-card-title]')).toBeNull();
  expect($('[data-board-live]')!.textContent).toBe('Added “Held answer, retried” to Backlog.');
});

test.if(hasDom)('New card: a dialog reopened while its answer is held says it is already on its way, and only its priority changes', async () => {
  scriptNewCard({
    sessions: [liveSession('ses_new', { id: null, name: 'fresh', root: '/Users/ada/src/fresh' })],
    create: (_body, attempt) => (attempt === 1 ? 'hold' : null),
  });
  draw();
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Held send');
  act(() => ($('[data-new-card-mode="send"] input') as HTMLInputElement).click());
  await settle();
  act(() => $$('[role="option"]')[0]!.click());
  await settle();
  // Add makes the thread and the card; the create's answer never arrives.
  await addNewCard();
  expect($('[data-new-card-error]')).toBeNull();
  expect(creates().length).toBe(1);
  act(() => $('[data-dialog="new-card"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await settle();
  expect($('[data-new-card-title]')).toBeNull();
  await openNewCard();
  // The dialog shows the card it is making and can still save its priority: the attempt finishes that write first.
  expect($('[data-new-card-add]')!.hasAttribute('disabled')).toBe(false);
  expect($('[data-new-card-locked]')!.textContent).toContain('Claude Code');
  const title = $('[data-new-card-title]') as HTMLInputElement;
  expect(title.value).toBe('Held send');
  expect(title.readOnly).toBe(true);
  expect($$('[data-new-card-mode]').length).toBe(0);
  await pickPriority('high');
  expect($('[data-new-card-priority]')!.getAttribute('aria-label')).toBe('Priority: High. Change');
  expect(creates().length).toBe(1);
});

test.if(hasDom)('New card: a reopened dialog saves the priority of the card its held send made, once', async () => {
  const inbox = scriptNewCard({
    sessions: [liveSession('ses_new', { id: null, name: 'fresh', root: '/Users/ada/src/fresh' })],
    create: (_body, attempt) => (attempt === 1 ? 'hold' : null),
  });
  const changed: InboxCardWire[] = [];
  draw({ onChanged: (card) => changed.push(card as InboxCardWire) });
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Held send');
  await typeField('[data-new-card-notes]', 'Do the thing');
  act(() => ($('[data-new-card-mode="send"] input') as HTMLInputElement).click());
  await settle();
  act(() => $$('[role="option"]')[0]!.click());
  await settle();
  // The thread is started and the card made; the create's answer never arrives.
  await addNewCard();
  expect(creates().length).toBe(1);
  act(() => $('[data-dialog="new-card"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await settle();
  await openNewCard();
  // The card's own words are shown, read-only, and Save priority is not held back by the answer it waits for.
  const title = $('[data-new-card-title]') as HTMLInputElement;
  expect(title.value).toBe('Held send');
  expect(title.readOnly).toBe(true);
  expect(($('[data-new-card-notes]') as HTMLTextAreaElement).value).toBe('Do the thing');
  expect($('[data-new-card-locked]')!.textContent).toContain('Only its priority changes now.');
  expect($('[data-new-card-add]')!.hasAttribute('disabled')).toBe(false);
  await pickPriority('high');
  await addNewCard();
  expect(creates().length).toBe(1);
  expect(priorityWrites()).toEqual([]);
  // The held answer lands: the save goes through on that same card, and the dialog closes.
  inbox.answer();
  await settle();
  expect($('[data-new-card-title]')).toBeNull();
  // One card, one thread, one send (the create that carried it) and one priority write.
  expect(creates().length).toBe(1);
  expect(calls.filter((c) => c.path === '/api/inbox/messages' && c.method === 'POST')).toHaveLength(1);
  expect(calls.filter((c) => c.path === '/api/inbox/cards/crd_new' && c.method === 'POST' && c.body?.op === 'send')).toEqual([]);
  expect(priorityWrites().map((c) => c.body)).toEqual([{ op: 'priority', priority: 'high' }]);
  expect(changed.at(-1)).toMatchObject({ id: 'crd_new', title: 'Held send', priority: 'high', sent: { thread_id: 'msg_new' } });
  expect($('[data-board-live]')!.textContent).toBe('Sent “Held send” to Claude Code.');
});

test.if(hasDom)('New card: two submits in one go make one card, and the dialog closes once', async () => {
  scriptNewCard();
  const changed: InboxCardWire[] = [];
  draw({ onChanged: (card) => changed.push(card as InboxCardWire) });
  await settle();
  await openNewCard();
  await typeField('[data-new-card-title]', 'Two clicks');
  const add = $$('[data-new-card-add]').at(-1)!;
  await act(async () => {
    add.click();
    add.click();
  });
  await settle();
  await settle();
  expect(creates().length).toBe(1);
  expect($('[data-new-card-title]')).toBeNull();
  expect(changed.every((card) => card.id === 'crd_new')).toBe(true);
});

test.if(hasDom)('New card on a phone: the priority menu is the touch-sized sheet, and Escape closes it before the dialog and gives the trigger focus back', async () => {
  scriptNewCard();
  draw({ phone: true });
  await settle();
  await openNewCard();
  act(() => $('[data-new-card-priority]')!.click());
  await settle();
  const menu = $('[data-new-card-priority-menu]')!;
  expect(menu).not.toBeNull();
  expect(menu.closest('.ib-pm-pos')!.hasAttribute('data-phone')).toBe(true);
  // The shared phone sheet rule gives each row a 48px target.
  const css = readFileSync(new URL('./inbox.css', import.meta.url), 'utf8');
  expect(css).toContain('.ib-pm-pos[data-phone] .ib-pmi { height: 48px;');
  const option = $('[data-card-priority-option="high"]')!;
  act(() => option.focus());
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await settle();
  expect($('[data-new-card-priority-menu]')).toBeNull();
  // The menu closed, not the dialog.
  expect($('[data-new-card-title]')).not.toBeNull();
  expectFocusOn($('[data-new-card-priority]'), 'the priority trigger');
});
