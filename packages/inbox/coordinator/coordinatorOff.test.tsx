/**
 * The `coordinator` switch off is off, and the page's way back (packages/inbox/coordinator/). What this catches: a window
 * with the switch off asking the server for the coordinators' record (a 404 in every window's console), a read that
 * does not come once the switch turns on, a static import that loads the clear rules with every window, an ordinary thread pane drawn again by the coordinator's store or clock, the
 * page hiding every pane of a split view or closing when another pane opens a thread, and focus dropped on <body> when
 * the page closes.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { act, Profiler, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const realFetch = globalThis.fetch;
const realSetInterval = globalThis.setInterval;
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  globalThis.setInterval = realSetInterval;
  (await import('./coordinatorStore')).resetCoordinatorsForTest();
});

async function render(node: ReactElement) {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const client = new QueryClient();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
}

/** Every request the window makes; the record's route answers an empty record. */
function watchRequests() {
  const paths: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    paths.push(path);
    return Response.json({ serverSession: 's', coordinators: [] });
  }) as typeof fetch;
  return paths;
}
const recordReads = (paths: string[]) => paths.filter((p) => /\/api\/inbox\/coordinators(\?|$)/.test(p));
const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));
const nextFrame = () => act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));

const coordinator = (over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({
  id: 'coo_01KBZ0000000000000000000AB', thread_id: 'msg_chat', name: 'Coordinator', created_at: new Date().toISOString(), managed: [], ...over,
});
const thread = (id: string) => ({ thread_id: id, messages: [{ id, launch: { agent: 'claude-code' } }], thread_name: id, subject: id }) as unknown as InboxThread;

test.skipIf(!hasDom)('off: no window piece asks for the record, not on a record frame either; on: it is read once', async () => {
  const { resetCoordinatorsForTest, setCoordinatorSwitch } = await import('./coordinatorStore');
  const { coordinatorEvents } = await import('./coordinatorEvents');
  const { CoordinatorNav } = await import('./CoordinatorNav');
  const { withCoordinator } = await import('./CoordinatorScreen');
  const lazy = await import('./coordinatorLazy');
  resetCoordinatorsForTest();
  const paths = watchRequests();
  const paneProps: Record<string, unknown>[] = [];
  function Pane(props: Record<string, unknown>) {
    paneProps.push(props);
    return <section className="ib-pane" data-thread-id="msg_chat" />;
  }
  await render(
    <>
      <CoordinatorNav wrap={(fn) => fn} header={null} labelId="label" bodyId="body" closed={false} />
      {withCoordinator({ thread: thread('msg_chat'), phone: false, open: () => {} }, <Pane notice={null} />)}
    </>,
  );
  await act(async () => coordinatorEvents.emit());
  await flush();
  expect(recordReads(paths)).toEqual([]);
  // Nor any thread's steps (a Threads row's peek reads them only when opened).
  expect(paths.filter((p) => p.includes('/steps'))).toEqual([]);
  // No coordinator path at all is asked (the record, nor a clear of its summary lines), and no × or "Clear" is drawn.
  expect(paths.filter((p) => p.includes('/api/inbox/coordinators'))).toEqual([]);
  expect(host!.querySelector('.ib-co-x, .ib-co-clearall')).toBeNull();
  // Off: nothing drawn in either sidebar place, the pane as it was given (no header part, no names), and the
  // coordinator's chunk never asked for.
  expect(host!.querySelector('[data-coordinator-nav], [data-coordinator-group], [data-co-presence], [data-co-head]')).toBeNull();
  expect(paneProps.every((p) => !('sketchHeader' in p) && !('speakerNames' in p))).toBe(true);
  for (const part of [lazy.CoordinatorNavPart, lazy.CoordinatorNoticePart, lazy.CoordinatorHeadPart, lazy.CoordinatorSidePart]) expect(part.isLoaded()).toBe(false);

  await act(async () => setCoordinatorSwitch(true));
  await flush();
  expect(recordReads(paths)).toHaveLength(1);
  expect(paths.filter((p) => p.includes('/steps'))).toEqual([]);

  // Off again: nothing more, whatever frame comes.
  await act(async () => setCoordinatorSwitch(false));
  await act(async () => coordinatorEvents.emit());
  await flush();
  expect(recordReads(paths)).toHaveLength(1);
  expect(paths.filter((p) => p.includes('/api/inbox/coordinators/'))).toEqual([]);
});

/**
 * The window's static graph, read as a bundler would (value imports, relative and `@plannotator/*`; `import()` is late
 * and not followed): what loads with every window whatever the switch says.
 */
function windowGraph(entry: string): Map<string, string[]> {
  const packages = resolve(import.meta.dir, '../..');
  const file = (base: string) => [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find((c) => /\.tsx?$/.test(c) && existsSync(c)) ?? null;
  const target = (from: string, spec: string) => {
    if (spec.startsWith('.')) return file(resolve(dirname(from), spec));
    const own = /^@plannotator\/(core|ui|shared)(?:\/(.*))?$/.exec(spec);
    return own ? file(join(packages, own[1]!, own[2] ?? 'index')) : null;
  };
  const statement = /(?:^|\n)\s*(?:import|export)\s+([^;]*?)\s+from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;
  const seen = new Map<string, string[]>([[entry, [entry]]]);
  const queue = [entry];
  while (queue.length > 0) {
    const at = queue.shift()!;
    for (const m of readFileSync(at, 'utf8').matchAll(statement)) {
      const clause = (m[1] ?? '').trim();
      const named = /^\{([\s\S]*)\}$/.exec(clause);
      if (/^type\b/.test(clause) || (named && named[1]!.split(',').every((p) => !p.trim() || /^type\s/.test(p.trim())))) continue;
      const next = target(at, m[2] ?? m[3]!);
      if (!next || seen.has(next)) continue;
      seen.set(next, [...seen.get(at)!, next]);
      queue.push(next);
    }
  }
  return seen;
}

test('the window loads no clear rules: the store takes them from the presence, which loads only when a coordinator draws', () => {
  const root = resolve(import.meta.dir, '../../..');
  const graph = windowGraph(resolve(import.meta.dir, '../App.tsx'));
  const reached = ['packages/shared/inbox/coordinator-cleared.ts', 'packages/shared/inbox/coordinator-fields.ts']
    .map((f) => graph.get(join(root, f)))
    .filter((chain) => chain)
    .map((chain) => chain!.map((f) => relative(root, f)).join(' -> '));
  expect(reached).toEqual([]);
  // The walk is real: the store and the sidebar's entry load with the window; the presence that clears does not.
  expect(graph.has(join(import.meta.dir, 'coordinatorStore.ts'))).toBe(true);
  expect(graph.has(join(import.meta.dir, 'CoordinatorNav.tsx'))).toBe(true);
  expect(graph.has(join(import.meta.dir, 'PresenceLines.tsx'))).toBe(false);
});

test.skipIf(!hasDom)('an ordinary thread pane is drawn once: no coordinator clock, and a record change elsewhere does not draw it again', async () => {
  const { resetCoordinatorsForTest, setCoordinatorsForTest } = await import('./coordinatorStore');
  const { withCoordinator } = await import('./CoordinatorScreen');
  resetCoordinatorsForTest();
  watchRequests();
  const intervals: number[] = [];
  globalThis.setInterval = ((fn: () => void, ms?: number) => {
    intervals.push(ms ?? 0);
    return realSetInterval(fn, ms);
  }) as typeof setInterval;
  let draws = 0;
  function Pane() {
    draws++;
    return <section className="ib-pane" data-thread-id="msg_plain" />;
  }
  for (const on of [false, true]) {
    draws = 0;
    if (on) setCoordinatorsForTest(true, []);
    await render(withCoordinator({ thread: thread('msg_plain'), phone: false, open: () => {} }, <Pane />));
    expect(draws).toBe(1);
    // Another chat becomes a coordinator's: this pane is not drawn again.
    await act(async () => setCoordinatorsForTest(true, [coordinator()]));
    expect(draws).toBe(1);
    act(() => root?.unmount());
    root = null;
  }
  expect(intervals).not.toContain(60_000);
});

test.skipIf(!hasDom)('the page hides its own chat only; another chat closing its page leaves it; Back to chat and Stop put focus on the chat\'s "…"', async () => {
  const { setCoordinatorsForTest, useCoordinators } = await import('./coordinatorStore');
  const { CoordinatorPage } = await import('./CoordinatorPage');
  const { closeCoordinatorPage, openCoordinatorPage, useCoordinatorPageOpen } = await import('./coordinatorPageOpen');
  const lines = { lines: [], groups: [], byId: new Map() };
  const panes = document.createElement('div');
  panes.className = 'pn-inbox';
  panes.innerHTML =
    '<section class="ib-pane" data-thread-id="msg_chat"><button data-thread-more>…</button></section><section class="ib-pane" data-thread-id="msg_other"><button data-thread-more>…</button></section>';
  document.body.appendChild(panes);
  const more = panes.querySelector<HTMLButtonElement>('[data-thread-id="msg_chat"] [data-thread-more]')!;
  const c = coordinator();
  setCoordinatorsForTest(true, [c]);
  globalThis.fetch = (async (_input: RequestInfo | URL) => Response.json({ serverSession: 's', ok: true, coordinator: { ...c, ended_at: new Date().toISOString() } })) as typeof fetch;
  function Live() {
    const live = useCoordinators().live[0];
    const open = useCoordinatorPageOpen('msg_chat');
    return live && open ? <CoordinatorPage coordinator={live} name="Coordinator" agent="claude-code" lines={lines} onOpen={() => {}} /> : null;
  }
  openCoordinatorPage('msg_chat');
  await render(<Live />);
  const rule = document.querySelector('[data-coordinator-page] style')!.textContent!;
  const selector = rule.slice(0, rule.indexOf('{'));
  expect(panes.querySelector('[data-thread-id="msg_chat"]')!.matches(selector)).toBe(true);
  expect(panes.querySelector('[data-thread-id="msg_other"]')!.matches(selector)).toBe(false);
  await act(async () => closeCoordinatorPage('msg_other'));
  expect(document.querySelector('[data-coordinator-page]')).not.toBeNull();

  await act(async () => document.querySelector<HTMLButtonElement>('[data-co-back]')!.click());
  await nextFrame();
  expect(document.querySelector('[data-coordinator-page]')).toBeNull();
  expectFocusOn(more, 'the chat\'s "…", after Back to chat');

  more.blur();
  await act(async () => openCoordinatorPage('msg_chat'));
  await act(async () => document.querySelector<HTMLButtonElement>('[data-co-stop]')!.click());
  await flush();
  await nextFrame();
  expect(document.querySelector('[data-coordinator-page]')).toBeNull();
  expectFocusOn(more, 'the chat\'s "…", after Stop coordinator');
});

test.skipIf(!hasDom)("an ordinary thread's real pane is not drawn again when a coordinator's record changes", async () => {
  const { resetCoordinatorsForTest, setCoordinatorsForTest } = await import('./coordinatorStore');
  const { ThreadPane } = await import('../components/Thread');
  resetCoordinatorsForTest();
  watchRequests();
  setCoordinatorsForTest(true, [coordinator()]);
  const plain: InboxThread = {
    thread_id: 'msg_plain', subject: 'Release notes', thread_name: 'Notes', resolved_at: null,
    project: { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-11-01T10:00:00.000Z' },
    messages: [{ id: 'msg_plain', project_id: 'prj_1', thread_id: 'msg_plain', reply_to: null, author: { kind: 'agent', host: 'claude-code', session: 'ses_plain', name: null }, subject: 'Release notes', body: 'The notes are ready.', created_at: '2026-11-01T10:10:00.000Z', resolved_at: null, idempotency_key: null, wakes: true }],
  };
  let draws = 0;
  await render(
    <Profiler id="pane" onRender={() => void draws++}>
      <ThreadPane thread={plain} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
    </Profiler>,
  );
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
  const before = draws;
  expect(before).toBeGreaterThan(0);
  await act(async () => setCoordinatorsForTest(true, [{ ...coordinator(), name: 'Night desk' }]));
  expect(draws).toBe(before);
  act(() => root?.unmount());
  root = null;
  resetCoordinatorsForTest();
});
