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
import { expectFocusOn } from '../../tests/helpers/focus';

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

/** The Inbox, with the thread's files read held until `answerFiles()`: a slow link. `fails`: that read fails. */
function serve(files: readonly InboxAttachmentState[] = [NOTES], { inline = [], fails = false }: { inline?: readonly unknown[]; fails?: boolean } = {}) {
  const held = new Promise<void>((done) => (answerFiles = done));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/artifact-pins')) return Response.json({ pins: [] });
    if (url.includes(NOTES.id) && url.includes('/view')) return Response.json({ attachment: NOTES, version: 'current', text: '# Notes\n\nFive attempts, a one second start.\n', html: null });
    if (url.includes('/attachments')) {
      await held;
      if (fails) return Response.json({ error: 'The store could not be read.' }, { status: 500 });
      return Response.json({ serverSession: 's', attachments: files, inline_images: inline, annotations: [] });
    }
    return Response.json({});
  }) as typeof fetch;
}

/** `view`: the view the address names; a tile on the Artifacts page names none. `set`: the address's `set=`. */
async function mount(fileId: string, named: 'side' | 'full' | 'none' = 'side', onOpenFile: (target: unknown) => void = () => {}, set: string | null = null) {
  const view = named === 'none' ? undefined : named;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={THREAD} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={{ id: fileId, version: 'current', focus: null, view, set }} onOpenFile={onOpenFile} onOpenGuide={() => {}} />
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

const CLIP = { ...NOTES, id: 'att_01K7PENDINGPANECLIPCLIPCL01', name: 'clip.mp4', path: '/work/harbor/clip.mp4', kind: 'video', width: 640, height: 360, duration_ms: 3000 } as InboxAttachmentState;

test.skipIf(!hasDom)('a film in full screen waits with its comment row laid out as the film\'s own, on the player\'s dark box, so a phone toolbar on it never moves', async () => {
  // The film's Mark up is the row's own part (no wrapper), which full screen's composer sets on a line of its own: the
  // held row had it wrapped like a picture's, one line shorter, and a phone's toolbar rose 44 px when the film came.
  const msg = MESSAGE as unknown as { attachments: unknown[] };
  msg.attachments = [CLIP];
  try {
    serve([CLIP]);
    await mount(CLIP.id, 'full');
    await until(() => message() !== null, 'the message');
    const held = document.querySelector<HTMLElement>('[data-file-pending]')!;
    // The stage holds the player's own dark box, not an empty light stage.
    expect(held.querySelector('.ib-vidstage > .ib-vidbox > .ib-video')).not.toBeNull();
    const waitingRow = rowParts(held);

    await act(async () => answerFiles!());
    await until(() => document.querySelector('[data-attachment-pane]') !== null, 'the file pane');
    expect(rowParts(document.querySelector('[data-attachment-pane]')!)).toEqual(waitingRow);
  } finally {
    msg.attachments = [NOTES];
  }
});

/** Every section of the file pane (held or loaded) measures `width` wide: a window where the pane folds. */
function paneWidth(width: number) {
  const real = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this.matches('section.ib-view') ? ({ x: 0, y: 0, top: 0, left: 0, right: width, bottom: 600, width, height: 600, toJSON: () => ({}) } as DOMRect) : real.call(this);
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = real;
  };
}

test.skipIf(!hasDom)('a pane too narrow for its comments column waits folded, as it will be: the Comments button in the head, no column', async () => {
  // At 1000-1229 px the held pane was drawn unfolded (worded switch, a comments column) and the pane that came folded:
  // the head's controls moved, a Comments button appeared, and the file grew 300 px wider as the column went.
  const restore = paneWidth(360);
  try {
    serve();
    await mount(NOTES.id, 'side');
    await until(() => message() !== null, 'the message');
    const held = document.querySelector<HTMLElement>('[data-file-pending]')!;
    expect(held.classList.contains('ib-fold')).toBe(true);
    expect(held.querySelector('.ib-apanel')).toBeNull();
    const waitingHead = headControls(held.querySelector('.ib-vhead')!);
    // The from line too: in a tight head its width squeezes the controls, so the held one is the pane's own words.
    const waitingFrom = held.querySelector('[data-header-from]')!.textContent;
    expect(waitingFrom).not.toBe('');

    await act(async () => answerFiles!());
    await until(() => document.querySelector('[data-attachment-pane]') !== null, 'the file pane');
    const pane = document.querySelector<HTMLElement>('[data-attachment-pane]')!;
    expect(pane.classList.contains('ib-fold')).toBe(true);
    expect(headControls(pane.querySelector('.ib-vhead')!)).toEqual(waitingHead);
    expect(pane.querySelector('[data-header-from]')!.textContent).toBe(waitingFrom);
    const comments = pane.querySelector<HTMLButtonElement>('[data-annotations-sheet]')!;
    expect(comments.getAttribute('aria-expanded')).toBe('false');
    await act(async () => comments.click());
    expect(comments.getAttribute('aria-expanded')).toBe('true');
    await act(async () => pane.querySelector<HTMLButtonElement>('[aria-label="Close the comments"]')!.click());
    expect(comments.getAttribute('aria-expanded')).toBe('false');
    expect(pane.querySelector('.ib-vhead [data-attachment-download]')).toBeNull();
    await act(async () => pane.querySelector<HTMLButtonElement>('.ib-vhead [data-full-view-more]')!.click());
    const download = document.querySelector<HTMLAnchorElement>('[data-full-view-menu] [data-attachment-download]');
    expect(download?.href).toContain(NOTES.id);
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('a picture opened over a question\'s choices counts the choices while the files are read, as the pane will', async () => {
  // Cold, the held bar counted every file of the thread ("2 of 3") and then the set ("2 of 2"): a wrong number, then a change.
  const pictureA = { ...NOTES, id: 'att_01K7PENDINGPANECHOICEA0001', name: 'choice-a.png', path: '/work/harbor/choice-a.png', kind: 'image', ref: 'shots/choice-a.png' };
  const pictureB = { ...NOTES, id: 'att_01K7PENDINGPANECHOICEB0001', name: 'choice-b.png', path: '/work/harbor/choice-b.png', kind: 'image', ref: 'shots/choice-b.png' };
  const choice = (label: string, src: string) => ({ label, description: null, recommended: false, settled: false, image: { alt: label, src } });
  const msg = MESSAGE as unknown as { inline_images?: unknown[]; questions: unknown[] };
  msg.inline_images = [pictureA, pictureB];
  msg.questions = [{ key: 'look', prompt: 'Which look ships?', choices: [choice('Tabs', pictureA.ref), choice('Cards', pictureB.ref)] }];
  try {
    serve([NOTES], { inline: [pictureA, pictureB] });
    await mount(pictureB.id, 'full', () => {}, `${ROOT}:look@1`);
    await until(() => message() !== null, 'the message');
    const held = document.querySelector<HTMLElement>('[data-file-pending] [data-full-view-position]')!;
    const waiting = held.getAttribute('aria-label');
    expect(waiting).toStartWith('2 of 2,');

    await act(async () => answerFiles!());
    await until(() => document.querySelector('[data-attachment-pane]') !== null, 'the file pane');
    expect(document.querySelector('[data-attachment-pane] [data-full-view-position]')!.getAttribute('aria-label')).toBe(waiting);
  } finally {
    delete msg.inline_images;
    msg.questions = [];
  }
});

test.skipIf(!hasDom)('the held place ends when the files are read: a file the read does not list, or a read that fails, leaves the thread as before', async () => {
  // Pending stayed forever: an aria-busy pane with nothing in it, the thread squeezed beside it.
  serve([]);
  await mount(NOTES.id, 'side');
  await until(() => message() !== null, 'the message');
  expect(document.querySelector('[data-file-pending]')).not.toBeNull();
  await act(async () => answerFiles!());
  await until(() => document.querySelector('[data-file-pending]') === null, 'the held place to end (file not listed)');
  expect(threadSection()!.classList.contains('ib-withfile')).toBe(false);
  await act(async () => root?.unmount());
  root = null;
  host?.remove();

  serve([NOTES], { fails: true });
  await mount(NOTES.id, 'side');
  await until(() => message() !== null, 'the message');
  expect(document.querySelector('[data-file-pending]')).not.toBeNull();
  await act(async () => answerFiles!());
  await until(() => document.querySelector('[data-file-pending]') === null, 'the held place to end (read failed)');
  expect(threadSection()!.classList.contains('ib-withfile')).toBe(false);
});

test.skipIf(!hasDom)('a keyboard user on the held × keeps focus on the pane\'s × when it comes, and Escape while waiting closes the file', async () => {
  const opened: unknown[] = [];
  serve();
  await mount(NOTES.id, 'side', (target) => opened.push(target));
  await until(() => message() !== null, 'the message');
  const close = document.querySelector<HTMLButtonElement>('[data-file-pending] button[aria-label="Close notes.md"]')!;
  close.focus();
  expectFocusOn(close, 'the held ×');
  await act(async () => answerFiles!());
  await until(() => document.querySelector('[data-attachment-pane]') !== null, 'the file pane');
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  // Not dropped to the page: the pane's own × has it.
  expectFocusOn(document.querySelector('[data-attachment-pane] button[aria-label="Close notes.md"]'), 'the pane\'s ×');
  await act(async () => root?.unmount());
  root = null;
  host?.remove();

  // Escape while the file is still read does what it does on the pane beside the thread: the file closes.
  serve();
  await mount(NOTES.id, 'side', (target) => opened.push(target));
  await until(() => document.querySelector('[data-file-pending]') !== null, 'the held place');
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(opened).toEqual([null]);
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
