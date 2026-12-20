/**
 * The reply box's controller under a wired host (replyComposerWiring.ts: the Inbox's thread pane hands in its own
 * draft page, mentions, hook options and Send). Failures this catches: the host's Send called twice for one press,
 * or not inside the press (what the host set for the press lost); a second press reaching the host while its Send is
 * out; Discard or typing getting through while the host's Send is out, or a file refused then (the host's Send keeps
 * a file added meanwhile); the chord or Escape not reaching the host's own keys; the controller restoring or
 * saving a draft the host restores and saves itself; the host's draft and files options not reaching the hooks; the
 * host's line kept per thread (the pane has one line, whatever thread it shows).
 *
 * Assertions compare strings and numbers, never elements (a failed `expect(element)` can take bun down).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DraftFileUploader, ReplyDraftSaveInput, ReplyDraftStore } from '@plannotator/core/inbox-reply-draft';
import type { InboxReplyDraft, InboxUpload } from '@plannotator/core/inbox-types';
import type { ReplyComposerHandle, ReplyComposerWiredHandle } from './useReplyComposer';
import type { ReplyComposerWiredHost, ReplyComposerWiringView } from './replyComposerWiring';

const hasDom = typeof document !== 'undefined';
const { ReplyBox } = (hasDom ? await import('./ReplyBox') : {}) as typeof import('./ReplyBox');
const { useReplyComposer } = (hasDom ? await import('./useReplyComposer') : {}) as typeof import('./useReplyComposer');
const { createReplyDraftPage, REPLY_DRAFT_SAVE_MS } = (hasDom ? await import('../../replyDraft') : {}) as typeof import('../../replyDraft');
const { createThreadMentions } = (hasDom ? await import('../../threadMentions') : {}) as typeof import('../../threadMentions');

const THREAD = 'msg_01M6RF00000000000000000011';
const STAMP = '2026-11-02T10:10:00.000Z';
const upload = (id: string, name: string): InboxUpload => ({ upload_id: id, name, size: 9, kind: 'text', sha256: 'a'.repeat(64), created_at: STAMP });

function fakeStore(saved?: string) {
  const drafts = new Map<string, InboxReplyDraft>();
  if (saved !== undefined) drafts.set(THREAD, { v: 1, thread_id: THREAD, body: saved, created_at: STAMP, updated_at: STAMP });
  const saves: string[] = [];
  const store: ReplyDraftStore = {
    read: async (threadId) => drafts.get(threadId) ?? null,
    save: async (threadId, input: ReplyDraftSaveInput) => {
      saves.push(input.body);
      const draft: InboxReplyDraft = { v: 1, thread_id: threadId, body: input.body, created_at: STAMP, updated_at: STAMP };
      drafts.set(threadId, draft);
      return { draft };
    },
    discard: async (threadId) => void drafts.delete(threadId),
  };
  return { store, saves };
}

function fakeUploader() {
  const finish: ((upload: InboxUpload) => void)[] = [];
  const uploader: DraftFileUploader = { upload: () => new Promise<InboxUpload>((resolve) => finish.push(resolve)), readText: async () => '' };
  return { uploader, finish };
}

/** What the wired host saw: its Send's calls (with what it set for the press), its own handlers' calls. */
interface Seen {
  sends: string[];
  ends: (() => void)[];
  calls: string[];
  pasted: string[];
}

let setHostSending: (sending: boolean) => void = () => {};
let setRoute: (open: boolean) => void = () => {};
/** The host's `enterSends` (a coordinator's chat): undefined is every other box. */
let enterSends: (() => boolean) | undefined;
/** The host shows another thread under the same box (the Inbox's pane is reused across threads). */
let showThread: (id: string) => void = () => {};
const OTHER = 'msg_01M6RF00000000000000000012';

/** A wired host shaped as the Inbox's pane: its own words handler, keys, Discard and Send, drawn through `view()`. */
function WiredBox({ store, uploader, seen, out }: { store: ReplyDraftStore; uploader: DraftFileUploader; seen: Seen; out: { current: ReplyComposerWiredHandle } }) {
  const [page] = useState(() => createReplyDraftPage({ keepInBrowser: false }));
  const [mentions] = useState(() => createThreadMentions({ keepInBrowser: false }));
  const [hostSending, setSending] = useState(false);
  const [routeOpen, setRouteOpen] = useState(false);
  const [pressNote] = useState(() => ({ current: 'none' }));
  const [shown, setShown] = useState(THREAD);
  setHostSending = setSending;
  setRoute = setRouteOpen;
  showThread = setShown;
  const host: ReplyComposerWiredHost = {
    threadId: shown,
    send: () =>
      new Promise<void>((resolve) => {
        seen.sends.push(pressNote.current);
        seen.ends.push(resolve);
      }),
    wiring: {
      page,
      mentions,
      draft: { store },
      files: { uploader, onPasted: (names) => seen.pasted.push(...names), setText: (text) => composer.handle.replyText.set(text) },
      view: (): ReplyComposerWiringView => ({
        open: true,
        sending: hostSending,
        sendingWords: false,
        slots: { placeholder: 'Write to harbor', replyToNames: 'harbor' },
        errorLine: null,
        change: (text) => {
          seen.calls.push(`change ${text}`);
          composer.handle.replyText.set(text);
        },
        chord: () => {
          seen.calls.push('chord');
          if (routeOpen) return true;
          pressNote.current = 'by chord';
          return false;
        },
        enterSends,
        escape: () => seen.calls.push('escape'),
        close: () => seen.calls.push('close'),
        discard: () => {
          seen.calls.push('discard');
          composer.handle.replyText.set('');
        },
        attach: (list) => {
          seen.calls.push(`attach ${list.length}`);
          composer.handle.wired!.files.add(list);
        },
      }),
    },
  };
  const composer = useReplyComposer(host);
  out.current = composer.handle;
  pressNote.current = 'none';
  return (
    <div className="pn-inbox">
      <ReplyBox {...composer.box.props} />
    </div>
  );
}

let roots: { root: Root; el: HTMLElement }[] = [];
afterEach(() => {
  for (const { root, el } of roots) {
    act(() => root.unmount());
    el.remove();
  }
  roots = [];
  enterSends = undefined;
});

const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

function mount(saved?: string) {
  const { store, saves } = fakeStore(saved);
  const { uploader, finish } = fakeUploader();
  const seen: Seen = { sends: [], ends: [], calls: [], pasted: [] };
  const out = { current: null as unknown as ReplyComposerWiredHandle };
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => root.render(<WiredBox store={store} uploader={uploader} seen={seen} out={out} />));
  roots.push({ root, el });
  return { el, seen, saves, finish, handle: out };
}

const field = (el: HTMLElement) => el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
function typeIn(el: HTMLElement, words: string) {
  const text = field(el);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    text.focus();
    setter.call(text, words);
    text.setSelectionRange(words.length, words.length);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const key = (el: HTMLElement, init: KeyboardEventInit) => act(() => void field(el).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));
const pressSend = (el: HTMLElement) => act(() => el.querySelector<HTMLButtonElement>('[data-reply-send]')!.click());
const pressDiscard = (el: HTMLElement) => act(() => el.querySelector<HTMLButtonElement>('[data-reply-discard]')!.click());
const tiles = (el: HTMLElement) => el.querySelectorAll('[data-reply-files] [data-compose-file]').length;
const notes = (name: string) => new File(['the notes'], name, { type: 'text/plain' });
function attach(el: HTMLElement, file: File) {
  const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  act(() => void input.dispatchEvent(new Event('change', { bubbles: true })));
}

test.skipIf(!hasDom)('one press calls the host’s Send once, inside the press; a second press while it is out does nothing', async () => {
  const { el, seen, handle } = mount();
  typeIn(el, 'ship it');
  expect(seen.calls.join('|')).toBe('change ship it');
  key(el, { key: 'Enter', metaKey: true });
  // The chord went to the host first, and its Send ran in the same press (what the host set for it was still there).
  expect(seen.sends.join('|')).toBe('by chord');
  pressSend(el);
  key(el, { key: 'Enter', ctrlKey: true });
  await act(async () => void (await handle.current.send()));
  expect(seen.sends.length).toBe(1);
  await act(async () => seen.ends[0]!());
  pressSend(el);
  expect(seen.sends.join('|')).toBe('by chord|none');
});

test.skipIf(!hasDom)('the chord the host takes sends nothing; Escape is the host’s', async () => {
  const { el, seen } = mount();
  typeIn(el, 'words');
  act(() => setRoute(true));
  key(el, { key: 'Enter', metaKey: true });
  expect(seen.sends.length).toBe(0);
  key(el, { key: 'Escape' });
  expect(seen.calls.join('|')).toBe('change words|chord|escape');
});

/** A key in the field: whether the field keeps it (a new line), and whether the window's own keys could hear it. */
function enterIn(el: HTMLElement, init: KeyboardEventInit & { keyCode?: number } = {}) {
  let heard = false;
  const hear = () => (heard = true);
  window.addEventListener('keydown', hear);
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
  act(() => void field(el).dispatchEvent(event));
  window.removeEventListener('keydown', hear);
  return { newLine: !event.defaultPrevented, heard };
}

test.skipIf(!hasDom)('a box whose Enter does not send: Enter stays a new line', () => {
  const { el, seen } = mount();
  typeIn(el, 'ship it');
  expect(enterIn(el).newLine).toBe(true);
  expect(seen.sends.length).toBe(0);
});

test.skipIf(!hasDom)('where Enter sends: once, as the chord does; Shift, a composing input method and an open code block keep their Enter', () => {
  enterSends = () => true;
  const { el, seen } = mount();
  typeIn(el, '```\nls');
  expect(enterIn(el).newLine).toBe(true);
  typeIn(el, '- one');
  expect(enterIn(el, { shiftKey: true }).newLine).toBe(true);
  expect(enterIn(el, { isComposing: true }).newLine).toBe(true);
  expect(enterIn(el, { keyCode: 229 }).newLine).toBe(true);
  expect(seen.sends.length).toBe(0);
  expect(enterIn(el)).toEqual({ newLine: false, heard: false });
  expect(seen.sends.join('|')).toBe('by chord');
  // The second Enter, and the same one held: no second Send, no new line, nothing for the window's keys.
  expect(enterIn(el)).toEqual({ newLine: false, heard: false });
  expect(enterIn(el, { repeat: true })).toEqual({ newLine: false, heard: false });
  expect(seen.sends.length).toBe(1);
});

test.skipIf(!hasDom)('where Enter sends but Send cannot be pressed, or the key is held: the Enter does nothing at all', () => {
  let ready = false;
  enterSends = () => ready;
  const { el, seen } = mount();
  expect(enterIn(el)).toEqual({ newLine: false, heard: false });
  ready = true;
  expect(enterIn(el, { repeat: true })).toEqual({ newLine: false, heard: false });
  expect(seen.calls.length + seen.sends.length).toBe(0);
});

test.skipIf(!hasDom)('while the host’s Send holds the words, Discard and typing do nothing; files still come in, as the host’s Send keeps them', async () => {
  const { el, seen, finish, handle } = mount();
  typeIn(el, 'keep these words');
  attach(el, notes('a.txt'));
  expect(tiles(el)).toBe(1);
  await act(async () => finish[0]!(upload('upl_a', 'a.txt')));
  // A press of the box: the host's Send holds the words and says so (`view().sending`) until it ends.
  pressSend(el);
  expect(seen.sends.length).toBe(1);
  act(() => setHostSending(true));
  expect(field(el).readOnly).toBe(true);
  typeIn(el, 'typed meanwhile');
  pressDiscard(el);
  attach(el, notes('c.txt'));
  expect(seen.calls.join('|')).toBe('change keep these words|attach 1|attach 1');
  expect(handle.current.replyText.get()).toBe('keep these words');
  expect(tiles(el)).toBe(2);
  await act(async () => seen.ends[0]!());
  act(() => setHostSending(false));
  expect(field(el).readOnly).toBe(false);
  pressDiscard(el);
  expect(seen.calls.at(-1)).toBe('discard');
  expect(handle.current.replyText.get()).toBe('');
});

test.skipIf(!hasDom)('the host restores and saves its draft itself: the controller takes in no draft and saves no files on its own', async () => {
  const { el, saves, finish, seen } = mount('words another window kept');
  await wait(REPLY_DRAFT_SAVE_MS + 100);
  expect(field(el).value).toBe('');
  attach(el, notes('a.txt'));
  await act(async () => finish[0]!(upload('upl_a', 'a.txt')));
  await wait(REPLY_DRAFT_SAVE_MS + 100);
  expect(saves.length).toBe(0);
  // The host's files options reached the hook: its own uploader took the file.
  expect(finish.length).toBe(1);
  expect(tiles(el)).toBe(1);
  expect(seen.calls.join('|')).toBe('attach 1');
});

test.skipIf(!hasDom)('the line is one for the pane: another thread shows it as it was until the host sets it, and none is kept for a thread left', async () => {
  const { handle } = mount();
  act(() => handle.current.wired.setError('Not sent: the Inbox did not answer.'));
  expect(handle.current.wired.error).toBe('Not sent: the Inbox did not answer.');
  act(() => showThread(OTHER));
  expect(handle.current.wired.error).toBe('Not sent: the Inbox did not answer.');
  // The host's arrival sets the other thread's line; back on the first thread nothing of its own comes back.
  act(() => handle.current.wired.setError(null));
  act(() => showThread(THREAD));
  expect(handle.current.wired.error).toBe(null);
});

/**
 * Types only, never run: tsc over packages/inbox fails if a marked line compiles. A wired handle offers nothing that
 * passes by its host (`cancel` would release the pane's draft claim mid-Send; `open` / `close` and the draft's choices
 * are the pane's own), and a wired host takes no `browserStorage` / `sendClearsDraft` (the controller would ignore them).
 */
void ((handle: ReplyComposerWiredHandle, plain: ReplyComposerHandle, host: ReplyComposerWiredHost) => {
  // @ts-expect-error not on a wired handle: the pane's Send holds the draft's claim until it ends
  handle.cancel();
  // @ts-expect-error not on a wired handle: the box's open state is the pane's
  handle.open();
  // @ts-expect-error not on a wired handle: the box's open state is the pane's
  handle.close();
  // @ts-expect-error not on a wired handle: the pane's own conflict choice
  handle.draft.keepMine();
  // @ts-expect-error not on a wired handle: the pane's own conflict choice
  handle.draft.takeTheirs();
  // @ts-expect-error not on a wired handle: the pane reads the draft again itself
  void handle.draft.reload();
  // @ts-expect-error a wired host's page keeps what it keeps
  const stores: ReplyComposerWiredHost = { ...host, browserStorage: true };
  // @ts-expect-error a wired host's Send clears the draft itself
  const clears: ReplyComposerWiredHost = { ...host, sendClearsDraft: true };
  // A plain host's handle keeps them all, and has no wired reads.
  plain.cancel();
  plain.open();
  plain.close();
  plain.draft.keepMine();
  plain.draft.takeTheirs();
  void plain.draft.reload();
  // @ts-expect-error a plain host's handle has no wired reads
  void plain.wired;
  return [stores, clears];
});
