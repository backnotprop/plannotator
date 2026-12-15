/**
 * The coordinator chat's Threads panel has Plannotator's resize edge on its left side (CoordinatorDockEdge.tsx over
 * the shared useResizablePanel, CollapsibleEdge and ResizeHandle; the owner: "the dragable plannotator sidebar. no
 * click to collapse though"). What this catches: no separator on the panel; a drag or an arrow key not changing its
 * width, or moving it the wrong way (the panel is on the right: leftward widens it); the width not kept for the next
 * time; a click or Enter on the edge closing or hiding the panel; the edge drawn on a phone or the narrow layout.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorPlaceOf } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { expectFocusOn } from '../../../tests/helpers/focus';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';

const hasDom = typeof document !== 'undefined';
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');
const KEY = 'plannotator-inbox-coordinator-threads-width';
// The width persists through Plannotator's storage (cookies in the app); a map stands in for them here.
const stored = new Map<string, string>();
// The room the dock's parent reports: happy-dom lays nothing out.
const ROOM = 1400;
const clientWidthOf = hasDom ? Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth') : undefined;

let root: Root | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  if (!hasDom) return;
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('ib-main') ? ROOM : 0; } });
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetStorageBackend();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  if (clientWidthOf) Object.defineProperty(Element.prototype, 'clientWidth', clientWidthOf);
});

const NOW = Date.now();
const iso = (ago: number) => new Date(NOW - ago).toISOString();
function line(id: string, name: string): CoordinatorLine {
  const thread: GridThreadIn = {
    id, name, machine: null, agent: { key: `a_${id}`, name: 'Codex', host: 'codex' }, agentState: 'working', agentHere: true, agentEndedAt: null,
    terminal: null, running: true, created_at: iso(3_600_000), last_agent_at: null, section: 'quiet', waiting_since: null, prompt: null,
    open: 0, actions: 0, sent: null, session_ended: false, pulls: [], rowPull: null, steps: null, seen: null, nudge: null, hidden: false,
  };
  const row = { thread_id: id, thread_name: name, subject: name, last_at: iso(60_000), project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', questions: { open: 0 } } as unknown as InboxListRow;
  return { id, row, thread, machine: null, place: coordinatorPlaceOf(thread, NOW), entry: { thread_id: id, how: 'started', from_message_id: null, added_at: iso(3_600_000) } };
}
const WORKER = line('msg_page', 'Pagination for the list endpoint');
const LINES: CoordinatorLines = { lines: [WORKER], byId: new Map([[WORKER.id, WORKER]]), groups: [{ group: 'working', lines: [WORKER] }] };
const COORDINATOR: InboxCoordinator = { id: 'coo_01KBZ0000000000000000000AB', thread_id: 'msg_chat', name: 'Release week', created_at: iso(0), managed: [WORKER.entry] };
const CHAT = { thread_id: 'msg_chat', messages: [] } as unknown as InboxThread;

async function render({ phone = false, compact = false } = {}) {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient();
  await act(async () => root!.render(
    <QueryClientProvider client={client}>
      <main className="ib-main">
        <div data-co-chat="" />
        <CoordinatorTabs coordinator={COORDINATOR} thread={CHAT} phone={phone} compact={compact} visible lines={LINES} target={null} show={() => {}}
          onBack={() => {}} onCompact={() => {}} onWorkerFocus={() => {}} workerFocus={false} openOutside={() => {}} />
      </main>
    </QueryClientProvider>,
  ));
}
const dock = () => document.querySelector<HTMLElement>('.ib-co-dock')!;
const separator = () => dock().querySelector<HTMLElement>('[role="separator"]');
const drawn = () => dock().style.getPropertyValue('--co-threads-w');
const threadsShown = () => !dock().hidden && !document.querySelector<HTMLElement>('.ib-co-panel:not(.ib-co-worker)')!.hidden && !!document.querySelector(`[data-co-row="${WORKER.id}"]`);
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
/** A pointer gesture on the edge's hit area: down, a move by `dx` (a frame drawn), up. */
async function gesture(dx: number) {
  const hit = dock().querySelector<HTMLElement>('.ib-handle-hit')!;
  const x = 900;
  act(() => void hit.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: x, bubbles: true, cancelable: true })));
  if (dx) {
    act(() => void window.dispatchEvent(new PointerEvent('pointermove', { clientX: x + dx, bubbles: true })));
    await act(frame);
  }
  act(() => void window.dispatchEvent(new PointerEvent('pointerup', { clientX: x + dx, bubbles: true })));
  if (!dx) act(() => void hit.click());
}
const press = (key: string) => act(() => void separator()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));

test.skipIf(!hasDom)('the Threads panel resizes from its left edge, keeps its width, and a click on the edge never closes it', async () => {
  await render();
  const sep = separator();
  expect(sep).not.toBeNull();
  expect(sep!.getAttribute('aria-orientation')).toBe('vertical');
  expect(sep!.getAttribute('aria-controls')).toBe(dock().id);
  // Its default leaves typical titles whole; the floor is the width it had; the chat keeps 480 px.
  expect([sep!.getAttribute('aria-valuenow'), sep!.getAttribute('aria-valuemin'), sep!.getAttribute('aria-valuemax')]).toEqual(['480', '360', String(Math.min(960, ROOM - 480))]);
  expect(drawn()).toBe('480px');

  // A drag to the left widens it (the panel is on the right); kept for next time.
  await gesture(-120);
  expect(drawn()).toBe('600px');
  expect(separator()!.getAttribute('aria-valuenow')).toBe('600');
  expect(stored.get(KEY)).toBe('600');
  // The keys move the edge: ArrowLeft widens, ArrowRight narrows, Home is the floor; each kept.
  act(() => sep!.focus());
  press('ArrowLeft');
  expect([drawn(), stored.get(KEY)]).toEqual(['610px', '610']);
  press('ArrowRight');
  press('ArrowRight');
  expect([drawn(), stored.get(KEY)]).toEqual(['590px', '590']);
  expectFocusOn(separator(), 'the Threads separator');

  // A click, or Enter, on the edge changes nothing: the panel stays, at its width.
  await gesture(0);
  press('Enter');
  press(' ');
  expect(threadsShown()).toBe(true);
  expect([drawn(), stored.get(KEY)]).toEqual(['590px', '590']);

  // The next time the chat opens, the panel comes back at the width kept.
  act(() => root!.unmount());
  host!.remove();
  await render();
  expect(drawn()).toBe('590px');
  expect(separator()!.getAttribute('aria-valuenow')).toBe('590');
});

test.skipIf(!hasDom)('a phone and the narrow layout draw no edge: the panel is a sheet or the whole pane there', async () => {
  stored.set(KEY, '700');
  await render({ phone: true, compact: true });
  expect(separator()).toBeNull();
  expect(drawn()).toBe('');
  act(() => root!.unmount());
  host!.remove();
  await render({ compact: true });
  expect(separator()).toBeNull();
  expect(drawn()).toBe('');
});
