/**
 * A Reviewed chapter starts folded in a thread's guided review; picking it in the top bar's chapter menu unfolds it,
 * also when the chapter shows no file (words only), where there is no file to reveal.
 *
 * Real ReviewPane and GuideReader, with the network answered here (no Inbox).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { plugin } from 'bun';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { resolve } from 'node:path';
import { buildGuideSnapshot } from '@plannotator/core/guide-format';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

// The window's tsconfig points `#guide-reader` at the reader's type shape (reader-module.d.ts), which Bun
// would load as the module; the real reader is package.json's `imports` entry (as guideExpandContext.test.tsx).
plugin({
  name: 'inbox-guide-reader',
  setup(build) {
    build.onLoad({ filter: /guide\/reader-module\.d\.ts$/ }, () => ({
      contents: `export { default } from ${JSON.stringify(resolve(import.meta.dir, 'guide/GuideReader.tsx'))};`,
      loader: 'ts',
    }));
  },
});
// The review app's worker pool imports Vite's `?worker&inline`, which Bun cannot load.
mock.module(resolve(import.meta.dir, '../review-editor/workerPool.tsx'), () => ({
  ReviewWorkerPoolProvider: ({ children }: { children: unknown }) => children,
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const hasDom = typeof document !== 'undefined';
const { ReviewPane } = (hasDom ? await import('./components/ReviewPane') : {}) as typeof import('./components/ReviewPane');

const PATCH = 'diff --git a/src/worker.ts b/src/worker.ts\nindex 1111111..2222222 100644\n--- a/src/worker.ts\n+++ b/src/worker.ts\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n';

// The second chapter is Reviewed and names a file the change does not hold: it shows no file.
const snapshot = buildGuideSnapshot({
  guide: {
    title: 'T',
    intent: 'I',
    sections: [
      { title: 'Park paused jobs', overview: 'O', diffs: [{ file: 'src/worker.ts', summary: 's' }] },
      { title: 'Why it is safe', overview: 'Only words here.', diffs: [{ file: 'src/gone.ts', summary: 's' }] },
    ],
  },
  reviewed: [false, true],
  review: { rawPatch: PATCH, gitRef: 'main...HEAD', source: { kind: 'local' } },
  exportedAt: '2026-10-11T10:40:00.000Z',
});

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-10-11T10:00:00.000Z' };
const MESSAGE = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const message = {
  id: MESSAGE,
  project_id: PROJECT.id,
  thread_id: MESSAGE,
  reply_to: null,
  author: { kind: 'agent', host: 'claude-code', session: 'ses_review', name: null },
  subject: 'T',
  body: 'A guide.',
  created_at: '2026-10-11T10:41:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  wakes: true,
  guide: { sha256: 'a', input_sha256: 'b', bytes: 1, title: 'T', sections: 2, files: 1, additions: 1, deletions: 1, chapters: ['Park paused jobs', 'Why it is safe'] },
} as unknown as InboxMessageWire;
const thread = { thread_id: MESSAGE, project: PROJECT, subject: 'T', thread_name: null, resolved_at: null, messages: [message], labels: [] } as unknown as InboxThread;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/guide/file')) return Response.json({ oldContent: null, newContent: null });
    if (path.includes('/guide')) return Response.json({ message_id: MESSAGE, guide: message.guide, snapshot });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

async function settle(times = 20) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 15));
    });
  }
}

const isOpen = (index: number) => !!host!.querySelector(`[data-guide-section="${index}"] [data-guide-section-grid]`);
const drawn = (index: number) => host!.querySelector(`[data-guide-section="${index}"]`) !== null;

test.skipIf(!hasDom)('a Reviewed chapter with no file, picked in the chapter menu, unfolds', async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ReviewPane thread={thread} message={message} codeReview={false} onBack={() => {}} onClose={() => {}} onSent={() => {}} />
      </div>,
    );
  });
  await settle();
  expect([drawn(1), isOpen(0), isOpen(1)]).toEqual([true, true, false]);

  await act(async () => {
    host!.querySelector<HTMLElement>('[data-review-jump]')!.click();
    await new Promise((done) => setTimeout(done, 20));
  });
  await act(async () => {
    document.querySelector<HTMLElement>('[data-review-jump-menu] [data-review-jump-row="1"]')!.click();
    await new Promise((done) => setTimeout(done, 20));
  });
  await settle(5);
  expect(isOpen(1)).toBe(true);
}, 30_000);
