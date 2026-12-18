/**
 * A coordinator's chat waits for what is drawn in it (chatReady.ts), but never for good. What regresses: a linked
 * computer that never answers its agents read leaving "Opening coordinator…" on screen forever; and a chat whose read
 * lands before the coordinators' record drawing as an ordinary thread, its first message coming a moment later.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, mock, test } from 'bun:test';
import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;

const never = new Promise<never>(() => {});
type CoRecord = { on: boolean; coordinator: { id: string; machine?: string; welcome?: string } | null };
let record: CoRecord = { on: true, coordinator: { id: 'co_1', machine: 'ibx_mini', welcome: 'pending' } };
const listeners = new Set<() => void>();
const publish = (next: CoRecord) => {
  record = next;
  for (const fn of listeners) fn();
};
if (hasDom) {
  mock.module('./coordinator/coordinatorStore', () => ({
    useCoordinators: () => useSyncExternalStore((fn) => (listeners.add(fn), () => listeners.delete(fn)), () => record),
    coordinatorOfChat: (list: typeof record) => list.coordinator,
  }));
  mock.module('./coordinator/coordinatorComputers', () => ({ heldComputers: () => undefined, readComputers: () => never }));
  mock.module('./coordinator/cloudLinked', () => ({ cloudReachable: () => false, cloudLinkedUrl: () => null, heldCloudLinked: () => undefined, readCloudLinked: () => never }));
  mock.module('./cloud/cloudAgentsOn', () => ({ useCloudAgentsOn: () => false }));
  mock.module('./data/queries/files', () => ({ heldThreadFiles: () => [], readThreadFiles: () => never }));
  const part = { isLoaded: () => true, preload: async () => undefined };
  mock.module('./coordinator/coordinatorLazy', () => ({ CoordinatorFirstPart: part, CoordinatorHeadPart: part, CoordinatorNoticePart: part, CoordinatorSidePart: part }));
}
const { HOLD_MS, useCoordinatorChatReady } = (hasDom ? await import('./coordinator/chatReady') : {}) as typeof import('./coordinator/chatReady');

afterEach(() => act(() => root?.unmount()));

test.skipIf(!hasDom)('a read that never answers holds the chat for HOLD_MS at most', async () => {
  const Probe = () => <p>{useCoordinatorChatReady('msg_1') ? 'drawn' : 'waiting'}</p>;
  const container = document.createElement('div');
  root = createRoot(container);
  act(() => root!.render(<Probe />));
  expect(container.textContent).toBe('waiting');
  await act(() => new Promise((done) => setTimeout(done, HOLD_MS + 200)));
  expect(container.textContent).toBe('drawn');
});

test.skipIf(!hasDom)('a chat its read marks as a coordinator chat waits for the record; an unmarked thread does not', async () => {
  publish({ on: false, coordinator: null });
  const Probe = ({ marked }: { marked: boolean }) => <p>{useCoordinatorChatReady('msg_1', marked) ? 'drawn' : 'waiting'}</p>;
  const container = document.createElement('div');
  root = createRoot(container);
  act(() => root!.render(<Probe marked={false} />));
  expect(container.textContent).toBe('drawn');
  act(() => root!.unmount());
  root = createRoot(container);
  act(() => root!.render(<Probe marked />));
  expect(container.textContent).toBe('waiting');
  await act(async () => publish({ on: true, coordinator: { id: 'co_1' } }));
  expect(container.textContent).toBe('drawn');
});

test.skipIf(!hasDom)('a marked chat its pane already drew does not wait again for the record', () => {
  publish({ on: false, coordinator: null });
  // ThreadSlot asks with no thread once the chat is drawn: waiting again took the pane down and lost a link's landing.
  const Probe = () => <p>{useCoordinatorChatReady(null, true) ? 'drawn' : 'waiting'}</p>;
  const container = document.createElement('div');
  root = createRoot(container);
  act(() => root!.render(<Probe />));
  expect(container.textContent).toBe('drawn');
});
