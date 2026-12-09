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
function serve(files: readonly InboxAttachmentState[] = [NOTES]) {
  const held = new Promise<void>((done) => (answerFiles = done));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/artifact-pins')) return Response.json({ pins: [] });
    if (url.includes(NOTES.id) && url.includes('/view')) return Response.json({ attachment: NOTES, version: 'current', text: '# Notes\n\nFive attempts, a one second start.\n', html: null });
    if (url.includes('/attachments')) {
      await held;
      return Response.json({ serverSession: 's', attachments: files, annotations: [] });
    }
    return Response.json({});
  }) as typeof fetch;
}

/** `view`: the view the address names; a tile on the Artifacts page names none. */
async function mount(fileId: string, named: 'side' | 'full' | 'none' = 'side', onOpenFile: (target: unknown) => void = () => {}) {
  const view = named === 'none' ? undefined : named;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={THREAD} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={{ id: fileId, version: 'current', focus: null, view }} onOpenFile={onOpenFile} onOpenGuide={() => {}} />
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

const PICTURE = { ...NOTES, id: 'att_01K7PENDINGPANEPICTUREPI02', name: 'choice-2.png', path: '/work/harbor/choice-2.png', kind: 'image', ref: 'choice-2.png' };

test.skipIf(!hasDom)('a full screen file waits as the viewer, not a blank window: the bar with a working way out, the grey stage, its controls inert', async () => {
  // A blank white window for seconds read as broken: the held place draws full screen's own bar and the image stage.
  (MESSAGE as unknown as { inline_images: unknown[] }).inline_images = [PICTURE];
  const opened: unknown[] = [];
  try {
    serve();
    await mount(PICTURE.id, 'none', (target) => opened.push(target));
    await until(() => message() !== null, 'the message');
    const held = document.querySelector<HTMLElement>('[data-file-pending]')!;
    expect(held.classList.contains('ib-fullview')).toBe(true);
    expect(held.getAttribute('aria-label')).toBe('choice-2.png');
    // Full screen's own toolbar (FullViewBar) and the image viewer's stage.
    const bar = held.querySelector<HTMLElement>('[data-full-view-bar]');
    expect(bar).not.toBeNull();
    expect(held.querySelector('.ib-imgview > .ib-imgstage')).not.toBeNull();
    // What needs the file waits: inert, so nothing is pressed before the file is known.
    expect(held.querySelector('[data-full-view-comments]')!.hasAttribute('inert')).toBe(true);
    expect(held.querySelector('[data-full-view-hide]')!.hasAttribute('inert')).toBe(true);
    // The way out answers at once: × closes the file (opened on its own, it goes back where it came from).
    const exit = held.querySelector<HTMLButtonElement>('[data-full-view-close]')!;
    expect(exit.closest('[inert]')).toBeNull();
    await act(async () => exit.click());
    expect(opened).toEqual([null]);
  } finally {
    delete (MESSAGE as unknown as { inline_images?: unknown[] }).inline_images;
  }
});

test.skipIf(!hasDom)('a file beside the thread waits under the pane head: its name, the view switch and a working ×, as the pane will draw them', async () => {
  const opened: unknown[] = [];
  serve();
  await mount(NOTES.id, 'side', (target) => opened.push(target));
  await until(() => message() !== null, 'the message');
  const held = document.querySelector<HTMLElement>('[data-file-pending]')!;
  const head = held.querySelector<HTMLElement>('.ib-vhead')!;
  expect(head.querySelector('[data-header-name]')?.textContent).toBe('notes.md');
  expect(head.querySelector('[data-view-switch]')).not.toBeNull();
  const shape = (h: Element) => [...h.children].filter((c) => !c.hasAttribute('inert') && c.tagName !== 'SPAN').map((c) => c.getAttribute('data-view-switch') !== null ? 'switch' : c.getAttribute('aria-label'));
  const waiting = shape(head);
  // × closes the file while it is still read.
  const close = head.querySelector<HTMLButtonElement>('button[aria-label="Close notes.md"]')!;
  expect(close.closest('[inert]')).toBeNull();
  await act(async () => close.click());
  expect(opened).toEqual([null]);

  // The pane, once the file comes, draws the same head: the view switch and × where they waited.
  await act(async () => answerFiles!());
  await until(() => document.querySelector('[data-attachment-pane]') !== null, 'the file pane');
  const loaded = document.querySelector<HTMLElement>('[data-attachment-pane] .ib-vhead')!;
  expect(loaded.querySelector('[data-header-name]')?.textContent).toBe('notes.md');
  expect(shape(loaded).slice(-2)).toEqual(waiting.slice(-2));
});

const SHOT = { ...NOTES, id: 'att_01K7PENDINGPANESHOTSHOTS01', name: 'shot.png', path: '/work/harbor/shot.png', kind: 'image' } as InboxAttachmentState;

/** The thread carries the notes and a picture (two files: the step strip, a full screen bar's N/M). */
async function withTwoFiles(run: () => Promise<void>) {
  const msg = MESSAGE as unknown as { attachments: unknown[] };
  msg.attachments = [NOTES, SHOT];
  try {
    serve([NOTES, SHOT]);
    await run();
  } finally {
    msg.attachments = [NOTES];
  }
}

/** The comment row's parts in order (its field, Mark up, the clip, the bin's place, Comment), as classes. */
const rowParts = (scope: Element) => [...scope.querySelector('[data-image-composer] .ib-ccard')!.children].map((c) => [...c.classList].filter((n) => n.startsWith('ib-')).join('.'));
/** A head's controls in order, by name: inert (waiting) or not. */
const headControls = (head: Element) => [...head.querySelectorAll('button, a')].map((c) => c.getAttribute('aria-label') ?? c.textContent?.trim());

test.skipIf(!hasDom)('a picture in full screen waits with its comment row in the composer, as the pane draws it, so a phone toolbar on it never moves', async () => {
  // A phone's toolbar sits on the comment row (`--ib-fvfoot`): a row that came only with the file raised the toolbar ~146 px.
  await withTwoFiles(async () => {
    await mount(SHOT.id, 'full');
    await until(() => message() !== null, 'the message');
    const held = document.querySelector<HTMLElement>('[data-file-pending]')!;
    expect(held.classList.contains('ib-fullview')).toBe(true);
    const card = held.querySelector<HTMLElement>('[data-fcomp]');
    expect(card).not.toBeNull();
    // Inert until the file is known: nothing in the row is pressed or typed into before.
    expect(card!.closest('[inert]')).not.toBeNull();
    // The toolbar's footing is measured on the held place too.
    expect(held.style.getPropertyValue('--ib-fvfoot')).not.toBe('');
    const waitingRow = rowParts(held);
    const waitingTabs = [...card!.querySelectorAll('[data-fcomp-mode]')].map((t) => t.getAttribute('data-fcomp-mode'));

    await act(async () => answerFiles!());
    await until(() => document.querySelector('[data-attachment-pane]') !== null, 'the file pane');
    const pane = document.querySelector<HTMLElement>('[data-attachment-pane]')!;
    expect(rowParts(pane)).toEqual(waitingRow);
    expect([...pane.querySelectorAll('[data-fcomp] [data-fcomp-mode]')].map((t) => t.getAttribute('data-fcomp-mode'))).toEqual(waitingTabs);
  });
});

test.skipIf(!hasDom)('beside the thread, a file of several waits with the step strip under it and its own controls in their head places', async () => {
  // The strip came with the file (the content shrank 59 px), and pin, reuse, Open in and Download appeared in a gap.
  await withTwoFiles(async () => {
    await mount(NOTES.id, 'side');
    await until(() => message() !== null, 'the message');
    const held = document.querySelector<HTMLElement>('[data-file-pending]')!;
    const strip = held.querySelector<HTMLElement>('.ib-vfoot [data-step-label]');
    expect(strip?.closest('[inert]')).not.toBeNull();
    const waitingStrip = strip!.getAttribute('aria-label');
    const waitingHead = headControls(held.querySelector('.ib-vhead')!);

    await act(async () => answerFiles!());
    await until(() => document.querySelector('[data-attachment-pane]') !== null, 'the file pane');
    const pane = document.querySelector<HTMLElement>('[data-attachment-pane]')!;
    expect(pane.querySelector('.ib-vfoot [data-step-label]')!.getAttribute('aria-label')).toBe(waitingStrip);
    expect(headControls(pane.querySelector('.ib-vhead')!)).toEqual(waitingHead);
  });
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
