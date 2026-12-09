/**
 * A file opened from the Artifacts page (or a link, or Back) while its thread's files are still being read: the thread
 * takes its column beside the file from the first frame, and the file pane's place is held until the pane comes
 * (thread/filePending.tsx). On a slow link the thread drew full width for seconds, then jumped into its column when
 * the files arrived: the message moved, its head wrapped onto a second line, a question's picture tile was drawn again
 * (a layout shift of 0.18, the second tile opened on the Artifacts page).
 *
 * Failures to catch: the thread drawn without its beside-the-file column while the files are read (the jump), the
 * held place not given way to the file pane, the thread's own elements drawn again when the pane comes, and a file
 * this thread does not carry holding a column it will never fill. Only a browser measures the shift itself; this
 * guards its cause. The real ThreadPane and file view, fetch answering for the Inbox; no Inbox server.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState, InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { resetArtifactPinsForTest } = (hasDom ? await import('./artifactPins') : {}) as typeof import('./artifactPins');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-08T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const ROOT = 'msg_01K7PENDINGPANEPENDINGPA01';

const NOTES = {
  id: 'att_01K7PENDINGPANEPENDINGPA01',
  name: 'notes.md',
  path: '/work/harbor/notes.md',
  kind: 'markdown',
  named_path: null,
  sent_sha256: 'a'.repeat(64),
  size: 100,
  sent_at: '2026-12-08T10:00:00.000Z',
  sent_mtime: '2026-12-08T10:00:00.000Z',
  message_id: ROOT,
  changed_since_sent: false,
  unavailable: null,
  current: { sha256: 'a'.repeat(64), size: 100, mtime: '2026-12-08T10:00:00.000Z' },
} as InboxAttachmentState;

const MESSAGE = {
  id: ROOT,
  project_id: PROJECT.id,
  thread_id: ROOT,
  reply_to: null,
  author: AGENT,
  subject: 'Checkout notes',
  subject_question: null,
  body: 'The notes for Charlie Dunn are attached.',
  created_at: '2026-12-08T10:00:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  attachments: [NOTES],
  questions: [],
} as unknown as InboxMessageWire;

const THREAD = { thread_id: ROOT, project: PROJECT, subject: 'Checkout notes', thread_name: null, resolved_at: null, messages: [MESSAGE] } as unknown as InboxThread;

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
/** Answers the held attachments read. */
let answerFiles: (() => void) | null = null;

beforeAll(() => {
  if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  answerFiles = null;
  globalThis.fetch = realFetch;
  if (hasDom) {
    resetArtifactPinsForTest();
    document.body.replaceChildren();
    window.sessionStorage.clear();
  }
});

/** The Inbox, with the thread's files read held until `answerFiles()`: a slow link. */
function serve() {
  const held = new Promise<void>((done) => (answerFiles = done));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/artifact-pins')) return Response.json({ pins: [] });
    if (url.includes(NOTES.id) && url.includes('/view')) return Response.json({ attachment: NOTES, version: 'current', text: '# Notes\n\nFive attempts, a one second start.\n', html: null });
    if (url.includes('/attachments')) {
      await held;
      return Response.json({ serverSession: 's', attachments: [NOTES], annotations: [] });
    }
    return Response.json({});
  }) as typeof fetch;
}

/** `view`: the view the address names; a tile on the Artifacts page names none. */
async function mount(fileId: string, named: 'side' | 'none' = 'side') {
  const view = named === 'side' ? 'side' : undefined;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={THREAD} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={{ id: fileId, version: 'current', focus: null, view }} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
}

async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

const threadSection = () => document.querySelector<HTMLElement>('section.ib-pane');
const message = () => document.querySelector<HTMLElement>('[data-message-article]');

test.skipIf(!hasDom)('while the files are read, the thread already has its column beside the file, and the pane comes into the held place', async () => {
  serve();
  await mount(NOTES.id);
  await until(() => message() !== null, 'the message');
  // The read has not answered: the thread is drawn as it will be beside the file, with the pane's place held.
  expect(threadSection()!.classList.contains('ib-withfile')).toBe(true);
  expect(document.querySelectorAll('[data-file-pending]').length).toBe(1);
  expect(document.querySelector('[data-attachment-pane]')).toBeNull();
  const section = threadSection();
  const article = message();

  await act(async () => answerFiles!());
  await until(() => document.querySelector('[data-attachment-pane]') !== null, 'the file pane');
  expect(document.querySelector('[data-file-pending]')).toBeNull();
  // The same column, the same elements: nothing of the thread is drawn again when the pane comes.
  expect(threadSection()).toBe(section);
  expect(threadSection()!.classList.contains('ib-withfile')).toBe(true);
  expect(message()).toBe(article);
});

test.skipIf(!hasDom)('a picture the text shows opens full screen: its held place is the full-screen box from the first frame', async () => {
  // The kind the message carries says the view before the files are read (an image the text shows opens full screen).
  const picture = { ...NOTES, id: 'att_01K7PENDINGPANEPICTUREPI01', name: 'choice-1.png', path: '/work/harbor/choice-1.png', kind: 'image', ref: 'choice-1.png' };
  (MESSAGE as unknown as { inline_images: unknown[] }).inline_images = [picture];
  try {
    serve();
    await mount(picture.id, 'none');
    await until(() => message() !== null, 'the message');
    const held = document.querySelector('[data-file-pending]');
    expect(held?.classList.contains('ib-full')).toBe(true);
    expect(threadSection()!.classList.contains('ib-withfile')).toBe(true);
  } finally {
    delete (MESSAGE as unknown as { inline_images?: unknown[] }).inline_images;
  }
});

test.skipIf(!hasDom)('a file this thread does not carry holds no column: the thread stays as it was', async () => {
  serve();
  await mount('att_01K7NOTCARRIEDNOTCARRIEDN01');
  await until(() => message() !== null, 'the message');
  expect(document.querySelector('[data-file-pending]')).toBeNull();
  expect(threadSection()!.classList.contains('ib-withfile')).toBe(false);
  await act(async () => answerFiles!());
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(document.querySelector('[data-file-pending]')).toBeNull();
  expect(threadSection()!.classList.contains('ib-withfile')).toBe(false);
});
