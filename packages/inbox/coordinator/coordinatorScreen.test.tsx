/**
 * The coordinator screen's pieces (packages/inbox/coordinator/), rendered on their own, no server: the record is set as
 * a read would leave it and the window's writes answered by a stand-in fetch. What this catches: the list's groups out
 * of order or miscounted, a quiet second line on a thread that neither needs the person nor is stuck, the hover link
 * not stepping both sides, the page's instructions not editable in place (or focus lost on the way), and the
 * coordinator's point not scrolling and filling a fresh row (or moving a stale one).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorThread } from '../../shared/inbox/coordinator-types';
import { panelGroups } from './useCoordinatorLines';
import { coordinatorPlaceOf } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { expectFocusOn } from '../../../tests/helpers/focus';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';

const hasDom = typeof document !== 'undefined';
const NOW = Date.now();
const iso = (ago: number) => new Date(NOW - ago).toISOString();
const MIN = 60_000;

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
  root = null;
  host = null;
  globalThis.fetch = realFetch;
});

let provide: (node: ReactNode) => ReactNode = (node) => node;
async function render(node: ReactNode) {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const client = new QueryClient();
  provide = (inner) => <QueryClientProvider client={client}>{inner}</QueryClientProvider>;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(provide(node)));
}
const rerender = (node: ReactNode) => act(async () => root!.render(provide(node)));

function line(id: string, name: string, over: Partial<GridThreadIn>, entry: Partial<InboxCoordinatorThread> = {}): CoordinatorLine {
  const thread: GridThreadIn = {
    id, name, machine: null, agent: { key: `a_${id}`, name: 'Claude Code', host: 'claude-code' }, agentState: 'working', agentHere: true, agentEndedAt: null,
    terminal: null, running: false, created_at: iso(60 * MIN), last_agent_at: iso(2 * MIN), section: 'quiet', waiting_since: null, prompt: null,
    open: 0, actions: 0, sent: null, session_ended: false, pulls: [], rowPull: null, steps: null, seen: null, nudge: null, hidden: false, ...over,
  };
  const row = { thread_id: id, thread_name: name, subject: name, last_at: iso(MIN), project: { id: 'prj_fern', name: 'fern-api' }, project_id: 'prj_fern', questions: { open: 0 } } as unknown as InboxListRow;
  return { id, row, thread, machine: null, place: coordinatorPlaceOf(thread, NOW), entry: { thread_id: id, how: 'started', from_message_id: 'msg_say', added_at: iso(60 * MIN), ...entry } };
}

const LINES = [
  line('msg_retry', 'Retry policy for the API client', { open: 1, prompt: 'Retry on 429, or return the error?' }, { status_line: { text: 'waiting on you 2 h', at: iso(MIN) } }),
  line('msg_ledger', 'Ledger rounding bug', { pulls: [{ key: 'gh:o/r#9', label: '#9', state: 'open', added_at: iso(30 * MIN), read_at: null, checks: 'failing', review: null }] }, { status_line: { text: 'tests red since 08:50', at: iso(MIN) } }),
  line('msg_export', 'Export times out', { running: true, steps: { done: 2, total: 6, doing: null, at: iso(MIN) } }),
  line('msg_flaky', 'Flaky checkout test', { agentState: 'ended', pulls: [{ key: 'gh:o/r#3', label: '#3', state: 'merged', added_at: iso(50 * MIN), read_at: iso(10 * MIN), checks: 'passing', review: null }] }),
  line('msg_page', 'Pagination', { agentState: 'idle', last_agent_at: iso(30 * MIN) }),
];
const linesOf = (lines: CoordinatorLine[]): CoordinatorLines => {
  return { lines, byId: new Map(lines.map((l) => [l.id, l])), groups: panelGroups(lines) };
};

const coordinator = (over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({
  id: 'coo_01KBZ0000000000000000000AB', thread_id: 'msg_chat', name: 'Coordinator', created_at: iso(3 * 24 * 60 * MIN),
  managed: LINES.map((l) => l.entry), ...over,
});

/** The window's writes, answered as the route answers: the coordinator after the change. */
function answerWrites(after: (body: Record<string, unknown>, path: string) => InboxCoordinator) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (init?.method === 'POST') sent.push({ path, body });
    return Response.json({ serverSession: 's', ok: true, coordinator: after(body, path) });
  }) as typeof fetch;
  return sent;
}

test.skipIf(!hasDom)('Asks follows worker groups and keeps completed links and separate requests for one source', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const jumped: string[] = [];
  const worker = line('msg_worker', 'Worker', {});
  const show = (asks?: InboxCoordinator['asks']) => <CoordinatorList coordinator={coordinator({ managed: [worker.entry], asks })}
    lines={linesOf([worker])} onOpen={() => { throw new Error('opened a worker'); }} onJumpToAsk={(id) => jumped.push(id)} />;
  await render(show());
  expect(document.querySelector('[aria-label="Asks"]')).toBeNull();
  const asks: InboxCoordinator['asks'] = [
    { key: 'verify', name: 'Verify', state: 'complete', message_id: 'msg_first' },
    { key: 'hold', name: 'Hold', state: 'open', message_id: 'msg_last' },
    { key: 'test', name: 'Test', state: 'in-progress', message_id: 'msg_first' },
  ];
  await rerender(show(asks));
  const panel = document.querySelector('[aria-label="Asks"]')!;
  expect(panel.previousElementSibling?.hasAttribute('data-co-group-of')).toBe(true);
  const rows = () => [...panel.querySelectorAll<HTMLButtonElement>('button')];
  expect(rows().map((r) => r.dataset.coAsk)).toEqual(['test', 'hold', 'verify']);
  for (const row of rows()) await act(async () => row.click());
  expect(jumped).toEqual(['msg_first', 'msg_last', 'msg_first']);
  await rerender(show(asks.map((a) => a.key === 'test' ? { ...a, state: 'complete' } : a)));
  expect(rows().map((r) => r.dataset.coAsk)).toEqual(['hold', 'verify', 'test']);
});

test.skipIf(!hasDom)('the list: groups in order with counts; a quiet second line only for needs you and stuck; project and time in the tooltip', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(LINES)} onOpen={() => {}} />);
  const groups = [...document.querySelectorAll('[data-co-group-of]')].map((g) => [g.getAttribute('data-co-group-of'), g.querySelector('.ib-co-gh')!.textContent]);
  expect(groups).toEqual([['needs_you', 'Needs you 1'], ['stuck', 'Stuck 1'], ['working', 'Working 2'], ['done', 'Done 1']]);
  const row = (id: string) => document.querySelector(`[data-co-row="${id}"]`)!;
  expect(row('msg_retry').querySelector('.ib-co-l2')?.textContent).toBe('Retry on 429, or return the error?');
  expect(row('msg_ledger').querySelector('.ib-co-l2')?.textContent).toBe('tests failing');
  expect(row('msg_export').querySelector('.ib-co-l2')).toBeNull();
  expect(row('msg_export').querySelector('.ib-co-steps')?.textContent).toBe('2/6');
  expect(row('msg_retry').querySelector('.ib-co-status')?.textContent).toBe('waiting on you 2 h');
  // Needs you wears the Inbox's animated question bubble; working its live ring.
  expect(row('msg_retry').querySelector('[data-co-mark="question"] .ib-rxm')).not.toBeNull();
  expect(row('msg_export').querySelector('[data-co-mark="working"] .ib-co-ring')).not.toBeNull();
  expect(row('msg_retry').getAttribute('title')).toStartWith('fern-api · ');
  expect(document.querySelector('[data-coordinator-list] h2')?.textContent).toBe('Threads');
});

test.skipIf(!hasDom)('the list holding no thread says what will show there; one thread held, and the line goes', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const empty = () => document.querySelector('[data-coordinator-list] [data-co-empty]');
  await render(<CoordinatorList coordinator={coordinator({ managed: [] })} lines={linesOf([])} onOpen={() => {}} />);
  expect(empty()?.textContent).toBe('Threads this coordinator starts or takes on show here.');
  // A thread let go of is not held: the line stays.
  const released = { ...LINES[0]!.entry, released_at: iso(MIN) };
  await rerender(<CoordinatorList coordinator={coordinator({ managed: [released] })} lines={linesOf([])} onOpen={() => {}} />);
  expect(empty()).not.toBeNull();
  // Held, even while the list's read of it has not come (no line drawn yet): no empty words.
  const adopted = line('msg_adopt', 'Docs build', {}, { how: 'adopted', from_message_id: null });
  await rerender(<CoordinatorList coordinator={coordinator({ managed: [adopted.entry] })} lines={linesOf([])} onOpen={() => {}} />);
  expect(empty()).toBeNull();
  await rerender(<CoordinatorList coordinator={coordinator({ managed: [adopted.entry] })} lines={linesOf([adopted])} onOpen={() => {}} />);
  expect(empty()).toBeNull();
  expect(document.querySelector('[data-co-row="msg_adopt"]')).not.toBeNull();
});

test.skipIf(!hasDom)('the hover link: pointing at a thread in the chat steps its row in the list, and the other way', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const { CoordinatorUnder } = await import('./CoordinatorChat');
  const pane = document.createElement('section');
  pane.className = 'ib-pane';
  pane.setAttribute('data-thread-id', 'msg_chat');
  pane.innerHTML = '<article data-message-article="msg_say"></article>';
  document.body.appendChild(pane);
  const c = coordinator();
  const lines = linesOf(LINES);
  await render(
    <>
      <CoordinatorUnder coordinator={c} lines={lines} messageIds={new Set(['msg_say'])} onOpen={() => {}} />
      <CoordinatorList coordinator={c} lines={lines} onOpen={() => {}} />
    </>,
  );
  const listRowSteps = () => document.querySelector('[data-co-row="msg_export"] .ib-co-steps')?.textContent;
  expect(listRowSteps()).toBe('2/6');
  const chatLine = pane.querySelector<HTMLElement>('[data-co-line="msg_ledger"]')!;
  const listRow = document.querySelector<HTMLElement>('[data-co-row="msg_ledger"]')!;
  expect(chatLine).not.toBeNull();
  // The linked row already carries the count. Leave space for the name and state in chat.
  expect(pane.querySelector('[data-co-line="msg_export"]')?.textContent).not.toContain(listRowSteps()!);
  await act(async () => chatLine.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  expect(listRow.hasAttribute('data-co-hover')).toBe(true);
  expect(document.querySelector('[data-co-row="msg_retry"]')!.hasAttribute('data-co-hover')).toBe(false);
  await act(async () => chatLine.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })));
  expect(listRow.hasAttribute('data-co-hover')).toBe(false);
  await act(async () => listRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  expect(chatLine.hasAttribute('data-co-hover')).toBe(true);
  // Keyboard focus links the same way.
  await act(async () => listRow.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })));
  await act(async () => document.querySelector<HTMLElement>('[data-co-row="msg_export"]')!.focus());
  expect(pane.querySelector('[data-co-line="msg_export"]')!.hasAttribute('data-co-hover')).toBe(true);
});

test.skipIf(!hasDom)('the page: Edit opens the instructions in place with focus there; Save sends them and focus comes back to Edit; Cancel keeps the old words', async () => {
  const { CoordinatorPage } = await import('./CoordinatorPage');
  const { setCoordinatorsForTest, useCoordinators } = await import('./coordinatorStore');
  const before = coordinator({ instructions: { text: 'Propose before you start anything in ledger.', at: iso(MIN) } });
  setCoordinatorsForTest(true, [before]);
  const sent = answerWrites((body) => ({ ...before, instructions: { text: String(body.instructions), at: iso(0) } }));
  function Live() {
    const live = useCoordinators().live[0];
    return live ? <CoordinatorPage coordinator={live} name="Coordinator" agent="claude-code" lines={linesOf(LINES)} onOpen={() => {}} /> : null;
  }
  await render(<Live />);
  expect(document.querySelector('.ib-co-instr')?.textContent).toBe('Propose before you start anything in ledger.');
  const edit = () => document.querySelector<HTMLButtonElement>('[data-co-edit]')!;
  await act(async () => edit().click());
  const area = document.querySelector<HTMLTextAreaElement>('textarea.ib-co-area')!;
  expectFocusOn(area, 'the instructions being edited');
  expect(area.value).toBe('Propose before you start anything in ledger.');
  await act(async () => document.querySelector<HTMLButtonElement>('[data-co-cancel]')!.click());
  expect(document.querySelector('textarea')).toBeNull();
  expect(sent).toEqual([]);
  expectFocusOn(edit(), 'Edit, after Cancel');

  await act(async () => edit().click());
  const typed = document.querySelector<HTMLTextAreaElement>('textarea.ib-co-area')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(typed, 'At most two threads at a time.');
    typed.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLButtonElement>('[data-co-save]')!.click());
  expect(sent).toEqual([{ path: '/api/inbox/coordinators/coo_01KBZ0000000000000000000AB/instructions', body: expect.objectContaining({ instructions: 'At most two threads at a time.' }) }]);
  expect(document.querySelector('.ib-co-instr')?.textContent).toBe('At most two threads at a time.');
  expectFocusOn(edit(), 'Edit, after Save');
});

test.skipIf(!hasDom)('the page: How it runs picks only the agent, the agent new threads start with, and the projects; no limit on open threads', async () => {
  const { CoordinatorPage } = await import('./CoordinatorPage');
  await render(<CoordinatorPage coordinator={coordinator({ settings: { starts_with: 'codex', looks_after: 'all', opens: [] } })} name="Coordinator" agent="claude-code" lines={linesOf(LINES)} onOpen={() => {}} />);
  const runs = document.querySelector('[aria-labelledby="ib-co-runs-h"]')!;
  const picks = [...runs.querySelectorAll('.ib-co-pick')].map((p) => p.getAttribute('aria-label')!.split(':')[0]);
  expect(picks).toEqual(['Agent', 'Starts new threads with', 'Looks after']);
});

test.skipIf(!hasDom)('the coordinator points at a thread: a fresh point scrolls its row into view and fills it briefly; a stale one does nothing', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const scrolled: string[] = [];
  const realScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.getAttribute('data-co-row') ?? '?');
  };
  try {
    const stale = coordinator({ pointed: { thread_id: 'msg_flaky', at: iso(60_000) } });
    await render(<CoordinatorList coordinator={stale} lines={linesOf(LINES)} onOpen={() => {}} />);
    expect(scrolled).toEqual([]);
    expect(document.querySelector('[data-co-point]')).toBeNull();

    const fresh = coordinator({ pointed: { thread_id: 'msg_flaky', at: new Date(Date.now() - 2_000).toISOString() } });
    await rerender(<CoordinatorList coordinator={fresh} lines={linesOf(LINES)} onOpen={() => {}} />);
    expect(scrolled).toEqual(['msg_flaky']);
    expect(document.querySelector('[data-co-row="msg_flaky"]')?.getAttribute('data-co-point')).toMatch(/^[ab]$/);
    expect(document.querySelectorAll('[data-co-point]').length).toBe(1);
    // Then it returns to normal.
    await act(async () => new Promise((done) => setTimeout(done, 1_700)));
    expect(document.querySelector('[data-co-point]')).toBeNull();
  } finally {
    HTMLElement.prototype.scrollIntoView = realScroll;
  }
});

test("the list's steps: while a coordinator screen shows, the list reads ask for Grid's fields (where steps come), and stop once no screen shows", async () => {
  const { gridAskedByCoordinator } = await import('../grid/gridOn');
  const { listGridAsked } = await import('../listRead');
  expect(listGridAsked()).toBe(false);
  gridAskedByCoordinator(true);
  expect(listGridAsked()).toBe(true);
  // A remount overlaps its unmount: the ask holds until the last screen goes.
  gridAskedByCoordinator(true);
  gridAskedByCoordinator(false);
  expect(listGridAsked()).toBe(true);
  gridAskedByCoordinator(false);
  expect(listGridAsked()).toBe(false);
});

for (const phone of [false, true]) {
  test.skipIf(!hasDom)(`Asks opens a folded original message from ${phone ? 'the phone Threads screen' : 'Artifacts'}`, async () => {
    const { withCoordinator } = await import('./CoordinatorScreen');
    const { CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } = await import('./coordinatorLazy');
    await Promise.all([CoordinatorHeadPart.preload(), CoordinatorNoticePart.preload(), CoordinatorSidePart.preload()]);
    const { ThreadPane } = await import('../components/Thread');
    const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
    const { useState } = await import('react');
    const c = coordinator({ managed: [], asks: [{ key: 'mac', name: 'Clean install', state: 'open', message_id: 'msg_2' }] });
    const thread = {
      thread_id: c.thread_id, subject: 'Release checks', thread_name: null, resolved_at: null,
      project: { id: 'prj_1', key: 'release', name: 'Release', root: '/release', created_at: iso(MIN) },
      messages: Array.from({ length: 8 }, (_, i) => ({
        id: i ? 'msg_' + i : c.thread_id, thread_id: c.thread_id, project_id: 'prj_1', seq: i + 1,
        reply_to: i ? c.thread_id : null, subject: null, idempotency_key: null, resolved_at: null,
        body: i === 2 ? 'Try a clean install on a Mac.' : 'Message ' + i,
        author: i % 2 ? { kind: 'agent', host: 'codex', session: 'ses_a', name: null } : { kind: 'person' },
        created_at: iso((10 - i) * MIN), person_seen_seq: 8,
      })),
    } as import('@plannotator/core/inbox-types').InboxThread;
    globalThis.fetch = Object.assign(async () => Response.json({ files: [], questions: [] }), { preconnect: realFetch.preconnect });
    const frame = () => act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
    function Chat() {
      const [artifacts, setArtifacts] = useState(!phone);
      return withCoordinator({ thread, phone, open: () => {} },
        <ThreadPane thread={thread} sent={null} phone={phone} artifacts={artifacts} onArtifacts={setArtifacts}
          onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
    }
    try {
      setCoordinatorsForTest(true, [c]);
      await render(<div className="pn-inbox"><Chat /></div>);
      if (phone) await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-phone-toggle]')!.click());
      else expect(host!.querySelector('[data-artifacts-view]')).not.toBeNull();
      const original = () => host!.querySelector<HTMLElement>('[data-message-id="msg_2"]');
      expect(original()).toBeNull();
      await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-ask="mac"]')!.click());
      for (let i = 0; i < 12 && !original()?.closest('.ib-q-target'); i++) await frame();
      expect(host!.querySelector('[data-artifacts-view]')).toBeNull();
      if (phone) expect(host!.querySelector('.ib-co-dock')!.hasAttribute('hidden')).toBe(true);
      expect(original()?.textContent).toContain('Try a clean install');
      expectFocusOn(original()!.closest<HTMLElement>('[data-message-article]')!, 'the message the person originally wrote');
    } finally {
      await act(async () => resetCoordinatorsForTest());
    }
  });
}

test.skipIf(!hasDom)('a quiet worker resurfaces above both folds for a question, and an archived worker opens from Done', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const opened: string[] = [];
  globalThis.fetch = Object.assign(async () => Response.json({ on: true, steps: [] }), { preconnect: realFetch.preconnect });
  const waiting = line('msg_wait', 'Build number', {}, { quiet_at: iso(2 * MIN) });
  const archived = line('msg_last', 'Windows upgrade', {});
  archived.place = { ...archived.place, group: 'done', mark: 'archived' };
  const list = (target: CoordinatorLine) => <CoordinatorList coordinator={coordinator({ managed: [target.entry, archived.entry] })}
    lines={linesOf([target, archived])} onOpen={(id) => opened.push(id)} />;
  await render(list(waiting));
  const header = (group: string) => host!.querySelector<HTMLButtonElement>(`[data-co-group-of="${group}"] button`)!;
  expect(header('quiet').getAttribute('aria-expanded')).toBe('false');
  expect(header('done').getAttribute('aria-expanded')).toBe('false');
  expect(host!.querySelector('[data-co-row]')).toBeNull();
  await act(async () => header('done').click());
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-row="msg_last"]')!.click());
  expect(opened).toEqual([]);
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-peek="msg_last"] .ib-co-open-thread')!.click());
  expect(opened).toEqual(['msg_last']);
  const ask = line(waiting.id, 'Build number', { open: 1, prompt: 'Which build?' }, waiting.entry);
  await rerender(list(ask));
  expect(host!.querySelector('[data-co-group-of="needs_you"]')?.textContent).toContain('Which build?');
  expect(header('quiet')).toBeNull();
  await rerender(list(waiting));
  expect(header('quiet').getAttribute('aria-expanded')).toBe('false');
  expect(header('done').getAttribute('aria-expanded')).toBe('true');
});

test.skipIf(!hasDom)('main Inbox keeps a pending question clickable while the coordinator and its Quiet group are folded', async () => {
  const { CoordinatorInbox } = await import('./CoordinatorInbox');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { putList } = await import('../data/queries/list');
  const client = new QueryClient();
  const opened: string[] = [];
  const workers = ['waiting', 'active'].map((name) => line('msg_' + name, name, {}, { quiet_at: name === 'waiting' ? iso(MIN) : undefined }));
  const c = coordinator({ managed: workers.map((w) => w.entry) });
  const update = (open: boolean) => putList(client, { sections: [{ id: 'quiet', threads: workers.map(({ row }, i) => ({
    ...row, section: 'quiet', created_at: iso(MIN), resolved_at: null, participants: [], sent: null, waiting_since: null,
    author: { kind: 'agent', host: 'codex', session: 'ses_worker' },
    questions: { open: open && i === 0 ? 1 : 0, prompt: open && i === 0 ? 'Which build?' : null },
  })) }] } as unknown as Parameters<typeof putList>[1]);
  update(false);
  await render(<QueryClientProvider client={client}><CoordinatorInbox live={[c]} onOpen={(row) => opened.push(row.thread_id)} /></QueryClientProvider>);
  expect(host!.querySelector('[data-co-child]')).toBeNull();
  await act(async () => update(true));
  const child = () => host!.querySelector<HTMLButtonElement>('[data-co-child="msg_waiting"]');
  expect(child()?.textContent).toContain('Which build?');
  await act(async () => child()!.click());
  expect(opened).toEqual(['msg_waiting']);
  await act(async () => update(false));
  expect(child()).toBeNull();
  await act(async () => host!.querySelector<HTMLButtonElement>('.ib-co-inbox-head [aria-expanded]')!.click());
  expect(host!.querySelector('[data-co-child="msg_active"]')).not.toBeNull();
  expect(child()).toBeNull();
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-group-of="quiet"] button')!.click());
  expect(child()).not.toBeNull();
});

for (const phone of [false, true]) {
  test.skipIf(!hasDom)(`the coordinator's open: ${phone ? 'a phone stays in the chat with "… is open · View"' : 'a desktop opens it in a tab at once'}`, async () => {
    const { withCoordinator } = await import('./CoordinatorScreen');
    const { CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } = await import('./coordinatorLazy');
    await Promise.all([CoordinatorHeadPart.preload(), CoordinatorNoticePart.preload(), CoordinatorSidePart.preload()]);
    const { ThreadPane } = await import('../components/Thread');
    const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
    const { useState } = await import('react');
    type Ref = import('../components/ReferencedFilePane').OpenFileRef;
    const opened = { what: { kind: 'path' as const, path: '/work/site/design/landing.png', message_id: 'msg_chat' }, name: 'landing.png', at: new Date(Date.now() - (phone ? 1_000 : 2_000)).toISOString() };
    const c = coordinator({ managed: [], opened });
    const thread = {
      thread_id: c.thread_id, subject: 'Release checks', thread_name: null, resolved_at: null,
      project: { id: 'prj_1', key: 'release', name: 'Release', root: '/release', created_at: iso(MIN) },
      messages: [{ id: c.thread_id, thread_id: c.thread_id, project_id: 'prj_1', seq: 1, reply_to: null, subject: null, idempotency_key: null, resolved_at: null, body: 'What does the landing page look like?', author: { kind: 'person' }, created_at: iso(MIN), person_seen_seq: 1 }],
    } as unknown as import('@plannotator/core/inbox-types').InboxThread;
    globalThis.fetch = Object.assign(async () => Response.json({ files: [], questions: [] }), { preconnect: realFetch.preconnect });
    const asked: (Ref | null)[] = [];
    function Chat() {
      const [ref, setRef] = useState<Ref | null>(null);
      return withCoordinator({ thread, phone, open: () => {} },
        <ThreadPane thread={thread} sent={null} phone={phone} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}}
          namedFile={ref} onOpenNamedFile={(next) => { asked.push(next); setRef(next); }} />);
    }
    const tab = () => [...host!.querySelectorAll<HTMLElement>('.ib-co-tabs [role="tab"]')].find((t) => t.textContent?.includes('landing.png'));
    const line = () => host!.querySelector<HTMLElement>('[data-co-opened]');
    try {
      setCoordinatorsForTest(true, [c]);
      await render(<div className="pn-inbox"><Chat /></div>);
      if (phone) {
        expect(asked).toEqual([]);
        expect(line()?.textContent).toBe('landing.png is open · View');
        await act(async () => line()!.querySelector('button')!.click());
        expect(line()).toBeNull();
      }
      expect(asked).toEqual([{ path: '/work/site/design/landing.png', messageId: 'msg_chat' }]);
      expect(tab()?.getAttribute('aria-selected')).toBe('true');
      expect(host!.querySelector('.ib-co-dock')!.getAttribute('data-co-file')).toBe('chat');
      expect(host!.querySelector('.ib-refview')).not.toBeNull();
      // Leaving the chat and coming back with the same `at` still on the record: nothing opens twice.
      await rerender(<div className="pn-inbox" />);
      await rerender(<div className="pn-inbox"><Chat /></div>);
      expect(asked.length).toBe(1);
    } finally {
      await act(async () => resetCoordinatorsForTest());
    }
  });
}

test.skipIf(!hasDom)('the page: where it starts agents shows once boat or Conductor is linked, with the rules this coordinator saved', async () => {
  const { CoordinatorPage } = await import('./CoordinatorPage');
  const c = coordinator({ chat_agent: { session: 'ses_chat', host: 'claude-code' } });
  const saved = {
    'Keep long test runs off this Mac.': { text: 'Keep long test runs off this Mac.', session: 'ses_before', host: 'claude-code', at: iso(2 * MIN), coordinator: c.id },
    'Codex reviews can run here.': { text: 'Codex reviews can run here.', session: 'ses_chat', host: 'claude-code', at: iso(MIN) },
    'Another agent saved this.': { text: 'Another agent saved this.', session: 'ses_other', host: 'codex', at: iso(MIN) },
    'Taken out since.': { text: 'Taken out since.', session: 'ses_chat', host: 'claude-code', at: iso(MIN) },
  };
  for (const linked of [[], [{ provider: 'boat', account: 'dana-reyes' }]]) {
    const asked: string[] = [];
    const posted: unknown[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        asked.push(path);
        if (init?.method === 'POST') posted.push(JSON.parse(String(init.body)));
        if (path.startsWith('/api/inbox/settings')) return Response.json({ prompts: { rules: { shared: 'Keep long test runs off this Mac.\nCodex reviews can run here.\nAnother agent saved this.', saved_by: saved } } });
        return Response.json({ linked });
      },
      { preconnect: realFetch.preconnect },
    );
    await render(<CoordinatorPage coordinator={c} name="Coordinator" agent="claude-code" lines={linesOf(LINES)} onOpen={() => {}} />);
    await act(async () => new Promise<void>((r) => setTimeout(r, 0)));
    const section = document.querySelector('[data-co-where]');
    if (linked.length === 0) {
      expect(asked).toEqual(['/api/inbox/cloud-accounts/linked']);
      expect(section).toBeNull();
    } else {
      expect([...section!.querySelectorAll('[data-co-where-account]')].map((row) => row.textContent)).toEqual(['boatLinked · dana-reyes', 'ConductorLink in Settings → Cloud agents']);
      const rules = () => [...section!.querySelectorAll('[data-co-learned] .ib-co-rulet')].map((r) => r.textContent);
      expect(rules()).toEqual(['Codex reviews can run here.', 'Keep long test runs off this Mac.']);
      await act(async () => section!.querySelector<HTMLButtonElement>('[aria-label="Delete the rule: Codex reviews can run here."]')!.click());
      expect(posted).toEqual([{ prompts: { inbox: { remove_rule: 'Codex reviews can run here.' } } }]);
    }
    act(() => root?.unmount());
    root = null;
  }
});
