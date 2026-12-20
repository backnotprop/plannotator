/**
 * The coordinator's Threads panel has the Inbox sidebar's resize edge (CoordinatorDockEdge.tsx over the shared
 * useResizablePanel, CollapsibleEdge and ResizeHandle; the person, 2026-12-14: "this sidebar needs to be the dragable
 * plannotator sidebar. no click to collapse though"). What this catches: the edge missing beside the chat, the default
 * width or floor slipping back to the old narrow panel, the chat losing its 480 px, a drag or a key not resizing (a
 * right panel widens leftward), the width not persisting, a click or Enter closing the panel, and an edge drawn where
 * the panel is full width (narrow window, phone, full screen).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { CoordinatorLines } from './useCoordinatorLines';
import type { ChatFileTabs } from './CoordinatorScreen';

const hasDom = typeof document !== 'undefined';
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');
const { COORDINATOR_DOCK_WIDTH_KEY, COORDINATOR_DOCK_DEFAULT, COORDINATOR_DOCK_MIN, COORDINATOR_CHAT_MIN } = await import('./CoordinatorDockEdge');

const stored = new Map<string, string>();
/** The room `.ib-main` reports: happy-dom lays nothing out. */
const ROOM = 1400;

let root: Root | null = null;
let host: HTMLElement | null = null;
const clientWidthOf = hasDom ? Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth') : undefined;
const realFetch = globalThis.fetch;

beforeEach(() => {
  if (!hasDom) return;
  stored.clear();
  setStorageBackend({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value),
    removeItem: (key) => void stored.delete(key),
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('ib-main') ? ROOM : 0;
    },
  });
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  client?.clear();
  client = undefined;
  resetStorageBackend();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  if (clientWidthOf) Object.defineProperty(Element.prototype, 'clientWidth', clientWidthOf);
  globalThis.fetch = realFetch;
});

const coordinator: InboxCoordinator = { id: 'coo_01KBZ0000000000000000000AB', thread_id: 'msg_chat', name: 'Release week', created_at: '2026-12-14T10:00:00.000Z', managed: [] };
const chat = { thread_id: 'msg_chat', messages: [] } as unknown as InboxThread;
const lines: CoordinatorLines = { lines: [], byId: new Map(), groups: [] };

let client: import('@tanstack/react-query').QueryClient | undefined;
type Over = { compact?: boolean; wide?: boolean; file?: boolean; worker?: string };
async function render(over: Over = {}) {
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  client ??= new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const calls: string[] = [];
  if (!root) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.append(host);
    root = createRoot(host);
  }
  const chatFile = over.file ? { tab: { name: 'notes.md' }, open: true, show: () => {}, remove: () => {} } as unknown as ChatFileTabs : undefined;
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client!}><main className="ib-main">
        <CoordinatorTabs coordinator={coordinator} thread={chat} lines={lines} phone={false} compact={over.compact ?? false} wide={over.wide ?? false} visible
          target={over.worker ? { id: over.worker } : null} show={() => calls.push('show')} onBack={() => calls.push('back')} onWide={() => calls.push('wide')} onCompact={() => {}}
          onWorkerFocus={() => {}} workerFocus={false} openOutside={() => calls.push('outside')} chatFile={chatFile} />
      </main></QueryClientProvider>,
    ),
  );
  return calls;
}

const dock = () => document.querySelector<HTMLElement>('.ib-co-dock')!;
const edge = () => document.querySelector<HTMLElement>('[role="separator"][aria-label="Threads width"]');
const drawn = () => dock().style.getPropertyValue('--co-dock-user-w');
const key = (k: string) => act(async () => edge()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const frame = () => act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));

test.skipIf(!hasDom)('beside the chat the Threads panel has the sidebar\'s resize edge, wider than before by default, and keys resize it', async () => {
  await render();
  const separator = edge();
  expect(separator).not.toBeNull();
  expect(separator!.getAttribute('aria-controls')).toBe(dock().id);
  // Wide enough for titles by default; never narrower than the old 360 px pane; the chat keeps its 480 px.
  expect(COORDINATOR_DOCK_DEFAULT).toBeGreaterThan(452);
  expect(separator!.getAttribute('aria-valuenow')).toBe(String(COORDINATOR_DOCK_DEFAULT));
  expect(separator!.getAttribute('aria-valuemin')).toBe(String(COORDINATOR_DOCK_MIN));
  expect(separator!.getAttribute('aria-valuemax')).toBe(String(ROOM - COORDINATOR_CHAT_MIN));
  expect(drawn()).toBe(`${COORDINATOR_DOCK_DEFAULT}px`);
  // A panel on the right widens leftward.
  await key('ArrowLeft');
  expect(drawn()).toBe(`${COORDINATOR_DOCK_DEFAULT + 10}px`);
  expect(stored.get(COORDINATOR_DOCK_WIDTH_KEY)).toBe(String(COORDINATOR_DOCK_DEFAULT + 10));
  await key('ArrowRight');
  expect(drawn()).toBe(`${COORDINATOR_DOCK_DEFAULT}px`);
  await key('Home');
  expect(drawn()).toBe(`${COORDINATOR_DOCK_MIN}px`);
  await key('End');
  expect(drawn()).toBe(`${ROOM - COORDINATOR_CHAT_MIN}px`);
});

test.skipIf(!hasDom)('a drag resizes the panel and is remembered; a click, Enter or Space never closes it', async () => {
  const calls = await render();
  const hit = document.querySelector<HTMLElement>('.ib-co-dockedge .ib-handle-hit')!;
  // A click on the edge: nothing collapses, nothing closes, the width stays.
  await act(async () => hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 900 })));
  await act(async () => window.dispatchEvent(new PointerEvent('pointerup', { clientX: 900 })));
  await key('Enter');
  await key(' ');
  expect(calls).toEqual([]);
  expect(dock().hidden).toBe(false);
  expect(edge()).not.toBeNull();
  expect(drawn()).toBe(`${COORDINATOR_DOCK_DEFAULT}px`);
  // A drag 100 px to the left widens it by 100 px.
  await act(async () => hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 900 })));
  await act(async () => window.dispatchEvent(new PointerEvent('pointermove', { clientX: 800 })));
  await frame();
  await act(async () => window.dispatchEvent(new PointerEvent('pointerup', { clientX: 800 })));
  expect(drawn()).toBe(`${COORDINATOR_DOCK_DEFAULT + 100}px`);
  expect(stored.get(COORDINATOR_DOCK_WIDTH_KEY)).toBe(String(COORDINATOR_DOCK_DEFAULT + 100));
  expect(calls).toEqual([]);
  // The next time the panel opens it has that width.
  act(() => root!.unmount());
  host!.remove();
  root = null;
  await render();
  expect(edge()!.getAttribute('aria-valuenow')).toBe(String(COORDINATOR_DOCK_DEFAULT + 100));
  expect(drawn()).toBe(`${COORDINATOR_DOCK_DEFAULT + 100}px`);
});

test.skipIf(!hasDom)('no edge where the panel is full width: a narrow window or a phone, and full screen', async () => {
  await render({ compact: true });
  expect(edge()).toBeNull();
  expect(drawn()).toBe('');
  act(() => root!.unmount());
  host!.remove();
  root = null;
  await render({ wide: true });
  expect(edge()).toBeNull();
  expect(drawn()).toBe('');
});

test.skipIf(!hasDom)('a drag released before the next animation frame still saves its final width', async () => {
  await render();
  const hit = document.querySelector<HTMLElement>('.ib-co-dockedge .ib-handle-hit')!;
  await act(async () => {
    hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 900 }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 800 }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: 800 }));
  });
  await frame();
  expect(drawn()).toBe('580px');
  expect(stored.get(COORDINATOR_DOCK_WIDTH_KEY)).toBe('580');
});

test.skipIf(!hasDom)('a second touch cannot resize or end an ongoing Threads drag', async () => {
  await render();
  const hit = document.querySelector<HTMLElement>('.ib-co-dockedge .ib-handle-hit')!;
  const touch = (type: string, pointerId: number, clientX: number) =>
    new PointerEvent(type, { bubbles: true, button: 0, pointerType: 'touch', pointerId, clientX });
  await act(async () => hit.dispatchEvent(touch('pointerdown', 1, 900)));
  // The second finger lands on the edge itself: it starts no drag of its own.
  await act(async () => hit.dispatchEvent(touch('pointerdown', 2, 400)));
  await act(async () => window.dispatchEvent(touch('pointermove', 2, 350)));
  await frame();
  await act(async () => window.dispatchEvent(touch('pointerup', 2, 350)));
  await act(async () => window.dispatchEvent(touch('pointermove', 1, 800)));
  await frame();
  await act(async () => window.dispatchEvent(touch('pointerup', 1, 800)));
  expect(drawn()).toBe('580px');
  expect(stored.get(COORDINATOR_DOCK_WIDTH_KEY)).toBe('580');
});

test.skipIf(!hasDom)('trying to widen at the limit preserves the saved width when the room returns', async () => {
  stored.set(COORDINATOR_DOCK_WIDTH_KEY, '1100');
  await render();
  expect(edge()!.getAttribute('aria-valuenow')).toBe('920');
  const hit = document.querySelector<HTMLElement>('.ib-co-dockedge .ib-handle-hit')!;
  await act(async () => hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 480 })));
  await act(async () => window.dispatchEvent(new PointerEvent('pointermove', { clientX: 450 })));
  await frame();
  await act(async () => window.dispatchEvent(new PointerEvent('pointerup', { clientX: 450 })));
  Object.defineProperty(dock().parentElement!, 'clientWidth', { configurable: true, value: 1700 });
  await act(async () => window.dispatchEvent(new Event('resize')));
  expect(stored.get(COORDINATOR_DOCK_WIDTH_KEY)).toBe('1100');
  expect(edge()!.getAttribute('aria-valuenow')).toBe('1100');
  expect(drawn()).toBe('1100px');
});

// The person, 2026-12-16: "I love the smaller width when I'm looking at the threads, but when I open a document or video I
// need to make the panel wider. Then I close it and the remaining tab is Threads ... I don't want the width to change every
// time I change a thread."
test.skipIf(!hasDom)('Threads keeps its own width: widening for an open file does not stay once only Threads is left', async () => {
  stored.set(COORDINATOR_DOCK_WIDTH_KEY, '400');
  await render();
  expect(drawn()).toBe('400px');
  // A file opens: it starts from Threads' width (no jump), and the person widens it for the file.
  await render({ file: true });
  expect(drawn()).toBe('400px');
  await key('End');
  expect(drawn()).toBe(`${ROOM - COORDINATOR_CHAT_MIN}px`);
  // The file closes: back to Threads' own width, which the widening never touched.
  await render();
  expect(drawn()).toBe('400px');
  expect(stored.get(COORDINATOR_DOCK_WIDTH_KEY)).toBe('400');
  // A thread opened from the list keeps Threads' width.
  await render({ worker: 'msg_worker' });
  expect(drawn()).toBe('400px');
  // The next file opens at the file width the person chose, and a reload keeps both.
  await render({ file: true });
  expect(drawn()).toBe(`${ROOM - COORDINATOR_CHAT_MIN}px`);
  act(() => root!.unmount());
  host!.remove();
  root = null;
  await render();
  expect(drawn()).toBe('400px');
  // Dragging while Threads shows sets Threads' width only.
  await key('ArrowRight');
  expect(drawn()).toBe('390px');
  await render({ file: true });
  expect(drawn()).toBe(`${ROOM - COORDINATOR_CHAT_MIN}px`);
});

test.skipIf(!hasDom)('switching between Threads and a file never drops the width for a moment (the panel would flash to the default)', async () => {
  stored.set(COORDINATOR_DOCK_WIDTH_KEY, '360');
  await render();
  const seen: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const r of records) seen.push(/--co-dock-user-w/.test(r.oldValue ?? '') ? 'set' : 'missing');
  });
  observer.observe(dock(), { attributes: true, attributeFilter: ['style'], attributeOldValue: true });
  await render({ file: true });
  await render();
  await act(async () => new Promise<void>((r) => queueMicrotask(r)));
  observer.disconnect();
  expect(seen).not.toContain('missing');
  expect(drawn()).toBe('360px');
});
