/**
 * A pane's files are the open thread's (files.ts `useThreadAttachments`). What regresses: the person goes A, B, back to A
 * while B's read is still out; B's read answers last and the pane draws B's files on A (A's tiles and its header count
 * lose their "changed", until the next read). attachmentsHeader.test.tsx timed out on exactly that, 2026-12-14.
 * DOM-gated (DOM_TESTS=1).
 */
import { expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AttachmentsModel } from '../../api';

const hasDom = typeof document !== 'undefined';
const { inboxApi } = (hasDom ? await import('../../api') : {}) as typeof import('../../api');
const { useThreadAttachments } = (hasDom ? await import('./files') : {}) as typeof import('./files');

const filesOf = (threadId: string) => ({ serverSession: 's', attachments: [{ id: `att-${threadId}`, message_id: `msg-${threadId}` }], annotations: [] }) as never as AttachmentsModel;

test.skipIf(!hasDom)("a read for the thread the pane showed before never replaces the open thread's files", async () => {
  const reads: Array<{ threadId: string; answer: (model: AttachmentsModel) => void }> = [];
  const saved = inboxApi.attachments;
  inboxApi.attachments = (threadId: string) => new Promise<AttachmentsModel>((answer) => reads.push({ threadId, answer }));
  let shown: AttachmentsModel | null = null;
  let open: (threadId: string) => void = () => {};
  function Pane() {
    const [threadId, setThreadId] = useState('A');
    open = setThreadId;
    shown = useThreadAttachments(threadId, null, 0).model;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    act(() => root.render(<Pane />));
    act(() => open('B'));
    act(() => open('A'));
    expect(reads.map((r) => r.threadId)).toEqual(['A', 'B', 'A']);
    // A's reads answer first, then B's, asked before the pane went back to A.
    await act(async () => {
      reads[0]!.answer(filesOf('A'));
      reads[2]!.answer(filesOf('A'));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(shown!.attachments.map((a) => a.message_id)).toEqual(['msg-A']);
    await act(async () => {
      reads[1]!.answer(filesOf('B'));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(shown!.attachments.map((a) => a.message_id)).toEqual(['msg-A']);
  } finally {
    act(() => root.unmount());
    inboxApi.attachments = saved;
  }
});
