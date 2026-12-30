/**
 * When a pane reads its thread's files. What regresses: a file that changed on disk, or one an agent attached while the
 * window was in the background, is not there on return; or a thread with no files reads them at every focus and three
 * times a Send. DOM-gated (DOM_TESTS=1).
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AttachmentsModel } from '../../api';
import { createSignal } from '../../signal';

const hasDom = typeof document !== 'undefined';
const { inboxApi } = (hasDom ? await import('../../api') : {}) as typeof import('../../api');
const { useThreadAttachments, threadFilesCanMove } = (hasDom ? await import('./files') : {}) as typeof import('./files');

let root: Root | null = null;
let saved: typeof inboxApi.attachments;
let disk: { attachments: object[]; annotations: object[] };
let reads = 0;
let pane: ReturnType<typeof useThreadAttachments>;
const signal = createSignal();
const settle = (ms = 0) => act(async () => { jest.advanceTimersByTime(ms); for (let i = 0; i < 6; i++) await Promise.resolve(); });
const focus = async () => { act(() => void window.dispatchEvent(new Event('focus'))); await settle(); };

beforeEach(() => {
  if (!hasDom) return;
  jest.useFakeTimers();
  saved = inboxApi.attachments;
  reads = 0;
  disk = { attachments: [], annotations: [] };
  inboxApi.attachments = async () => (reads++, { serverSession: 's', ...disk } as never as AttachmentsModel);
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  jest.useRealTimers();
  inboxApi.attachments = saved;
});

async function open() {
  function Pane({ revision }: { revision: number }) {
    pane = useThreadAttachments('T', revision, 0, signal);
    return null;
  }
  root = createRoot(document.createElement('div'));
  const show = async (revision: number) => { act(() => root!.render(<Pane revision={revision} />)); await settle(); };
  await show(1);
  expect(reads).toBe(1);
  return show;
}

test.skipIf(!hasDom)('no files: focus reads nothing; one attached while the window was away is there, and its changes on disk show at focus', async () => {
  const show = await open();
  await focus();
  expect(reads).toBe(1);
  expect(threadFilesCanMove('T')).toBe(false);
  // The agent's message arrives with the window in the background: the thread's files changed.
  disk.attachments = [{ id: 'att_1', state: 'same' }];
  await show(2);
  expect([reads, pane.model!.attachments]).toEqual([2, [{ id: 'att_1', state: 'same' }] as never]);
  disk.attachments = [{ id: 'att_1', state: 'changed' }];
  await focus();
  expect([reads, pane.model!.attachments]).toEqual([3, [{ id: 'att_1', state: 'changed' }] as never]);
  expect(threadFilesCanMove('T')).toBe(true);
});

test.skipIf(!hasDom)('a Send with comments reads the files once, after it landed; one without reads none', async () => {
  disk.annotations = [{ id: 'ann_1' }];
  await open();
  // Its record, its answer, then the Send itself.
  act(() => signal.emit());
  act(() => signal.emit());
  disk.annotations = [];
  await act(async () => pane.loadSent());
  act(() => pane.dropRecord('ann_1'));
  await settle(200);
  expect([reads, pane.model!.annotations]).toEqual([2, []]);
  await act(async () => pane.loadSent());
  await settle(200);
  expect(reads).toBe(2);
});

test.skipIf(!hasDom)('an ask that comes after the last read went out is read', async () => {
  await open();
  disk.annotations = [{ id: 'ann_elsewhere' }];
  act(() => signal.emit());
  await settle(200);
  expect([reads, pane.model!.annotations.length]).toEqual([2, 1]);
});
