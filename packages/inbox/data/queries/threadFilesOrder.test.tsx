/**
 * Only a pane's latest files read draws (files.ts `useThreadAttachments`). What regresses: the person goes A, B, back to A
 * while B's read is still out; B's read answers last and the pane draws B's files on A (A's tiles and its header count
 * lose their "changed", until the next read: attachmentsHeader.test.tsx timed out on exactly that, 2026-12-14). Or an
 * earlier read of A answers after a newer one and puts A's older files back. DOM-gated (DOM_TESTS=1).
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AttachmentsModel } from '../../api';

const hasDom = typeof document !== 'undefined';
const { inboxApi } = (hasDom ? await import('../../api') : {}) as typeof import('../../api');
const { useThreadAttachments } = (hasDom ? await import('./files') : {}) as typeof import('./files');

const filesOf = (threadId: string, version = 'now') =>
  ({ serverSession: 's', attachments: [{ id: `att-${threadId}-${version}`, message_id: `msg-${threadId}` }], annotations: [] }) as never as AttachmentsModel;

let root: Root | null = null;
let saved: typeof inboxApi.attachments | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  if (saved) inboxApi.attachments = saved;
  saved = null;
});

/** A pane on thread A, moved to B and back to A; every read held until the test answers it. */
function paneAThenBThenA() {
  const reads: Array<{ threadId: string; answer: (model: AttachmentsModel) => Promise<void> }> = [];
  saved = inboxApi.attachments;
  inboxApi.attachments = (threadId: string) =>
    new Promise<AttachmentsModel>((resolve) =>
      reads.push({
        threadId,
        answer: (model) =>
          act(async () => {
            resolve(model);
            await new Promise((r) => setTimeout(r, 0));
          }),
      }),
    );
  const pane = { shown: null as AttachmentsModel | null };
  let open: (threadId: string) => void = () => {};
  function Pane() {
    const [threadId, setThreadId] = useState('A');
    open = setThreadId;
    pane.shown = useThreadAttachments(threadId, null, 0).model;
    return null;
  }
  root = createRoot(document.createElement('div'));
  act(() => root!.render(<Pane />));
  act(() => open('B'));
  act(() => open('A'));
  expect(reads.map((r) => r.threadId)).toEqual(['A', 'B', 'A']);
  return { reads, drawn: () => pane.shown!.attachments.map((a) => a.id) };
}

test.skipIf(!hasDom)("a read for the thread the pane showed before never replaces the open thread's files", async () => {
  const { reads, drawn } = paneAThenBThenA();
  await reads[0]!.answer(filesOf('A'));
  await reads[2]!.answer(filesOf('A'));
  expect(drawn()).toEqual(['att-A-now']);
  await reads[1]!.answer(filesOf('B'));
  expect(drawn()).toEqual(['att-A-now']);
});

test.skipIf(!hasDom)("an earlier read of the thread answering after a newer one never puts its older files back", async () => {
  const { reads, drawn } = paneAThenBThenA();
  await reads[2]!.answer(filesOf('A', 'now'));
  await reads[1]!.answer(filesOf('B'));
  await reads[0]!.answer(filesOf('A', 'before'));
  expect(drawn()).toEqual(['att-A-now']);
});

// The thread itself is drawn from its kept copy (threadMemory.ts); its files changed on disk or lost their "Approved" meanwhile.
test.skipIf(!hasDom)('a thread opened again shows no file state from its last visit, only what the read of this opening says', async () => {
  const { reads, drawn } = paneAThenBThenA();
  await reads[2]!.answer(filesOf('A', 'approved'));
  expect(drawn()).toEqual(['att-A-approved']);
  act(() => root!.unmount());
  const again = { shown: undefined as AttachmentsModel | null | undefined };
  function Again() {
    again.shown = useThreadAttachments('A', null, 0).model;
    return null;
  }
  root = createRoot(document.createElement('div'));
  act(() => root!.render(<Again />));
  expect(again.shown).toBeNull();
  expect(reads).toHaveLength(4);
  await reads[3]!.answer(filesOf('A', 'changed'));
  expect(again.shown!.attachments.map((a) => a.id)).toEqual(['att-A-changed']);
});
