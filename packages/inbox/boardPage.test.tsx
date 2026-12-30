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
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxCardWire, InboxListRow, InboxStepStatus, InboxStepsWire } from '@plannotator/core/inbox-types';
import type { BoardMove, BoardPageProps } from './board/BoardPage';
import { sized, tooltipOf, unhover } from './testing/tooltip';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { BoardPage } = (hasDom ? await import('./board/BoardPage') : {}) as typeof import('./board/BoardPage');
const { setInboxAgents, setInboxAgentsRead } = (hasDom ? await import('./agentsList') : {}) as typeof import('./agentsList');
const { machinesModel } = (hasDom ? await import('./machines') : {}) as typeof import('./machines');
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

/** Cards waiting on the person, for the "Needs you: …" way in: sent in a thread, linked to two threads, linked to none. */
const YOU_CARDS: InboxCardWire[] = [
  card('crd_sent', { title: 'Fixed address', column: 'in_review', you: 'Pick a dialog', threads: ['msg_new', 'msg_sent'], sent: { at: OLD, to: CLAUDE, thread_id: 'msg_sent' } }),
  card('crd_two', { title: 'Caret anywhere', column: 'in_review', you: 'Merge #15', threads: ['msg_new', 'msg_old'] }),
  card('crd_none', { title: 'Settings search', column: 'in_review', you: 'Choose fuzzy or prefix' }),
];
const LINE_CARDS: InboxCardWire[] = [
  card('crd_said', { title: 'Hero scene timers', column: 'in_progress', said: 'Option 3 of 6 rendered' }),
  card('crd_owe', { title: 'Pricing page', column: 'in_review', you: 'Read the copy, then say go', said: 'Copy drafted' }),
  card('crd_wait', { title: 'Auto-update', column: 'in_progress', agent: CODEX, sent: { at: NEW, to: CODEX, thread_id: 'msg_wait' }, moved_at: NEW, moved_by: PERSON, heard_by: PERSON, heard_at: NEW }),
  card('crd_nobody', { title: 'Footer', column: 'in_progress', agent: null, created_by: PERSON, heard_by: PERSON }),
  card('crd_todo', { title: 'Later', column: 'todo' }),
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
    if (one && method === 'POST') return json({ card: { ...[...CARDS, ...YOU_CARDS].find((c) => c.id === one[1])!, sent: body?.op === 'send' ? { at: NEW, to: CLAUDE, thread_id: body.thread_id } : null, ...(body?.op === 'route' ? { route: { key: 'k1', at: NEW, to: (body.route as { to: unknown }).to } } : {}) } });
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
  expect(cardEl('crd_price')!.querySelector('.ib-bc-line')!.textContent).toBe('Needs you: Read the copy, then say go');
  // The marks and the age sit in the title row, in this order; a card with nothing owed or pending is that row alone.
  expect([...cardEl('crd_vite')!.querySelectorAll('.ib-bc-top .ib-bc-meta > *')].map((el) => el.className.split(' ')[0])).toEqual(['ib-bc-mark', 'ib-bc-who', 'ib-bc-age']);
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

test.if(hasDom)('a card says in one line how it stands, and In progress puts first what waits on the person', async () => {
  scriptFetch();
  draw({ model: { serverSession: 's', cursor: 1, cards: LINE_CARDS, dropped_unseen: 0, seen_seq: LOOK } });
  await settle();
  const line = (id: string) => cardEl(id)!.querySelector('.ib-bc-line')?.textContent ?? null;
  expect(line('crd_owe')).toBe('Needs you: Read the copy, then say go');
  expect(line('crd_wait')).toBe('Not picked up yet');
  expect(line('crd_said')).toBe('Option 3 of 6 rendered');
  expect(line('crd_nobody')).toBe('No agentGive to…');
  expect(line('crd_todo')).toBeNull();
  expect($$('[data-lane="in_progress"] [data-card-id]').map((el) => el.dataset.cardId)[0]).toBe('crd_nobody');
  expect($$('[data-lane="in_progress"] .ib-lane-n').map((el) => el.textContent)).toEqual(['3']);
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

test.if(hasDom)('"Needs you: …" opens the thread where the person makes the call, a target apart from opening the card', async () => {
  scriptFetch();
  const threads: { card: string; thread: string }[] = [];
  const drawn = draw({
    model: { serverSession: 's', cursor: 1, cards: YOU_CARDS, dropped_unseen: 0, seen_seq: LOOK },
    rowOf: youRow,
    onOpenThread: (target, thread) => threads.push({ card: target.id, thread }),
  });
  await settle();
  const link = (id: string) => cardEl(id)!.querySelector<HTMLButtonElement>('[data-card-needs]')!;
  // Two buttons on each card: the title opens the card, "Needs you: …" its thread.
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
  // No thread linked: "Needs you: …" is plain words, no second tab stop; a click on them opens the card.
  expect(cardEl('crd_none')!.querySelector('[data-card-needs]')).toBeNull();
  expect(cardEl('crd_none')!.querySelectorAll('button').length).toBe(1);
  act(() => cardEl('crd_none')!.querySelector<HTMLElement>('.ib-bc-youw')!.click());
  expect(drawn.opened).toEqual(['crd_none']);
  // The title, and anywhere else on the card, open the card, never a thread.
  act(() => cardEl('crd_two')!.querySelector<HTMLButtonElement>('[data-card-open]')!.click());
  act(() => cardEl('crd_sent')!.querySelector<HTMLElement>('.ib-bc-age')!.click());
  expect(drawn.opened).toEqual(['crd_none', 'crd_two', 'crd_sent']);
  expect(threads.length).toBe(2);
});

test.if(hasDom)('the opened card: Answer and Open thread go where the person makes the call; a card with no thread has neither', async () => {
  scriptFetch();
  const threads: string[] = [];
  const drawn = draw({ model: { serverSession: 's', cursor: 1, cards: YOU_CARDS, dropped_unseen: 0, seen_seq: LOOK }, rowOf: youRow, openCard: 'crd_two', onOpenThread: (_card, thread) => threads.push(thread) });
  await settle();
  act(() => $('[data-card-panel] [data-card-answer]')!.click());
  act(() => $('[data-card-panel] [data-card-open-thread]')!.click());
  expect(threads).toEqual(['msg_new', 'msg_new']);
  drawn.rerender({ openCard: 'crd_none' });
  await settle();
  expect($('[data-card-panel] [data-card-needs-you]')!.textContent).toContain('Choose fuzzy or prefix');
  expect($('[data-card-answer]')).toBeNull();
  expect($('[data-card-open-thread]')).toBeNull();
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
  expect(calls.find((c) => c.path === '/api/inbox/cards' && c.method === 'POST')!.body).toMatchObject({ id: expect.stringMatching(/^crd_/), project: 'prj_1', title: 'A roadmap page', notes: 'One page of what is next.', column: 'backlog' });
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

test.if(hasDom)('"Needs you": a card before In review whose thread waits on the person says so and opens it; it never moves', async () => {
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
  expect(second('crd_q')).toBe('Needs you: Page numbers in pager');
  // In review says what the card itself asks; nothing waiting, or done: no line.
  expect(second('crd_r')).toBe('Needs you: Merge #42');
  expect(second('crd_n')).toBeNull();
  expect(second('crd_s')).toBeNull();
  // The card stays in its lane; the header counts nothing.
  expect($('[data-board-summary]')).toBeNull();
  expect(cardEl('crd_q')!.closest('[data-lane]')!.getAttribute('data-lane')).toBe('in_progress');
  const link = cardEl('crd_q')!.querySelector<HTMLButtonElement>('[data-card-needs]')!;
  expect(link.getAttribute('aria-label')!.startsWith(link.textContent!)).toBe(true);
  act(() => link.click());
  expect(threads).toEqual([{ card: 'crd_q', thread: 'msg_ask' }]);
  expect(drawn.opened).toEqual([]);
  expect(drawn.moves).toEqual([]);
});

/** The list and the machines as the server sends them while no computer is linked: both name this one. */
const HERE = { id: 'ibx_here', name: 'Here', self: true, state: 'online', since: OLD, reason: null, version: null, address: null, both_ways: true };
const LAUNCH = { id: 'lch_1', thread_id: 'msg_1', started: true, run: null, scratch: null };
const TAKEN = { column: 'in_progress', agent: CODEX, sent: { at: OLD, to: CODEX, thread_id: 'msg_1' }, threads: ['msg_1'], picked_up: true } as Partial<InboxCardWire>;
const LIVE = { state: 'idle', launch: LAUNCH };
const WORKS = { state: 'working', launch: { ...LAUNCH, run: 'working' } };
/** The card's line, its sign, whether Give to… stands on it, and how many cards count as working. */
const ONE_COMPUTER: [string, Partial<InboxCardWire>, object | null, [string | null, string | null, boolean, number]][] = [
  ['not picked up', { ...TAKEN, picked_up: false }, LIVE, ['Not picked up yet', null, false, 0]],
  ['working', TAKEN, WORKS, ['Picked up', 'working', false, 1]],
  ['its turn over', { ...TAKEN, said: 'Halfway' }, LIVE, ['Halfway', 'resting', false, 0]],
  ['a session that reports no turns', TAKEN, { state: 'idle', turns_unknown: true }, ['Picked up', 'resting', false, 0]],
  ['idle after a restart', TAKEN, { state: 'idle', launch: { ...LAUNCH, run: 'stopped' } }, ['Picked up', 'resting', false, 0]],
  ['stopped by the person', TAKEN, { state: 'idle', launch: { ...LAUNCH, run: 'stopped', stopped: 'you' } }, ['You stopped Codex', null, true, 0]],
  ['stopped by another', TAKEN, { state: 'idle', launch: { ...LAUNCH, run: 'stopped', stopped: 'other' } }, ['Codex stopped', null, true, 0]],
  ['ended, no word', TAKEN, { state: 'ended' }, ['Its agent ended', 'resting', true, 0]],
  ['ended after its last word', { ...TAKEN, said: 'Merged' }, null, ['Merged', 'resting', false, 0]],
  ['heard only through its tools, no word', TAKEN, { state: 'ended', session: 'ses_codex', unheard: true }, ['Picked up', 'resting', false, 0]],
  ['could not be sent', { ...TAKEN, sent: null, column: 'todo', unsent: { why: null } } as never, LIVE, ['Could not be sent', null, false, 0]],
  ['no agent', { column: 'in_progress', agent: null, created_by: PERSON }, null, ['No agent', 'none', true, 0]],
  ['asks, its agent gone', { ...TAKEN, column: 'in_review', you: 'Merge it' }, null, ['Needs you: Merge it', null, false, 0]],
  ['done, its agent gone', { ...TAKEN, column: 'done', said: 'Shipped', moved_at: new Date().toISOString() }, null, [null, null, false, 0]],
];
const listed = (agent: object | null) => {
  const agents = agent ? [{ id: 'lch_1', session: 'ses_codex', host: 'codex', waiting: 0, live: true, ...agent }] : [];
  const of = agent as { state?: string; unheard?: boolean } | null;
  const ended = of && (of.state !== 'ended' || of.unheard) ? [] : ['ses_codex'];
  act(() => setInboxAgentsRead({ agents: [{ machine: HERE.id, total: agents.length, ended_today: 0, agents, cards_ended: ended }] } as unknown as Parameters<typeof setInboxAgentsRead>[0]));
};
const onOneComputer = (cards: InboxCardWire[], view: BoardPageProps['view'] = 'lanes') =>
  draw({ view, machines: machinesModel([HERE] as unknown as Parameters<typeof machinesModel>[0]), model: { serverSession: 's', cursor: 1, cards, dropped_unseen: 0, seen_seq: LOOK } });
const standing = () => {
  const el = document.querySelector('.ib-bcard')!;
  return [el.querySelector('.ib-bc-line')?.querySelector('.ib-cst-t')?.textContent ?? el.querySelector('.ib-bc-line')?.textContent ?? null, el.querySelector<HTMLElement>('.ib-cst-dot')?.dataset.dot ?? null, !!el.querySelector('[data-card-give-to]'), Number(document.querySelector<HTMLElement>('[data-lane-working]')?.dataset.laneWorking ?? 0)];
};
for (const [name, over, agent, shows] of ONE_COMPUTER) {
  test.skipIf(!hasDom)(`no computer linked: ${name}`, () => {
    scriptFetch();
    listed(agent);
    try {
      onOneComputer([card('crd_1', over)]);
      expect(standing()).toEqual(shows);
    } finally {
      act(() => setInboxAgents(null));
    }
  });
}

test.skipIf(!hasDom)('an ended agent: its card keeps its icon, its dot and its name say it ended, and it is itself again once the agent is back', () => {
  scriptFetch();
  listed(WORKS);
  try {
    onOneComputer([card('crd_1', { ...TAKEN, said: 'Merged' })]);
    const name = () => document.querySelector('.ib-bcard [data-card-open]')!.getAttribute('aria-label')!;
    const sign = () => document.querySelector('.ib-bcard [role="img"][aria-label="Its agent ended"]');
    expect([standing(), !!sign()]).toEqual([['Merged', 'working', false, 1], false]);
    listed(null);
    expect([standing(), !!sign()]).toEqual([['Merged', 'resting', false, 0], true]);
    expect(name()).toContain('Merged. Its agent ended');
    expect(document.querySelector('.ib-bcard .ib-bc-who')).not.toBeNull();
    listed(WORKS);
    expect([standing(), !!sign()]).toEqual([['Merged', 'working', false, 1], false]);
    expect(name()).not.toContain('ended');
    listed({ state: 'ended', unheard: true });
    expect([standing(), !!sign()]).toEqual([['Merged', 'resting', false, 0], false]);
    expect(name()).not.toContain('ended');
  } finally {
    act(() => setInboxAgents(null));
  }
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
