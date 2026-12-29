/**
 * A picture's comments on their way to the thread's computer (unsavedComments.ts), in the real lightbox. What regresses:
 * one picture shown twice draws every comment twice; a save that fails loses the person's words, or trying again makes a
 * second comment; an edit or a removal made while the comment saves is dropped; a comment held for a linked computer is
 * not on the picture when it is opened again.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxApi, type OutboxView } from './api';
import { failedCommentWrite, watchCommentWrites } from './commentSaves';
import { clearHeldComments, forgetHeldCommentsInMemory } from './heldComments';
import { keepNotSaved, keepWhileSaving, notRemoved, ownWrites, removeUnsaved, saveAgain, saveComment, saveFirst, saveMessageComment, sendCutOff, unsavedOf } from './unsavedComments';
import { waitPageSessionOn } from './data/pageSessionWait';
import { newPageForTests } from './pageAlive';
import { takeClosedTabs } from './tabKept';
import { rememberMachine, resetMachineRoutes, setLinkedMachines } from './inboxUrl';
import { publishWindowOutbox } from './windowOutbox';

const hasDom = typeof document !== 'undefined';
const { PicturesLightbox } = (hasDom ? await import('./choicePictures') : {}) as typeof import('./choicePictures');

const THREAD = 'msg_01KUNSAVED00000000000001';
const LAPTOP = `ibx_01K${'0'.repeat(22)}S`;
const FILE = { id: 'att_01KUNSAVED00000000000IMG', message_id: THREAD, path: '/work/shop/new.png', named_path: null, name: 'new.png', kind: 'image', sent_sha256: 'a'.repeat(64), size: 9, sent_at: '2026-12-20T10:00:00.000Z', sent_mtime: '2026-12-20T10:00:00.000Z', media_type: 'image/png', current: { sha256: 'a'.repeat(64), size: 9, mtime: '2026-12-20T10:00:00.000Z' }, changed_since_sent: false, unavailable: null };
const file = { id: FILE.id, name: FILE.name, ref: 'new.png', threadId: THREAD };
const shownTwice = [{ name: 'A · Left', src: '/new.png', file }, { name: 'B · Right', src: '/new.png', file: { ...file } }];

type Answer = 'saved' | 'changed since' | 'sent already' | 'lost' | 'landed, no answer' | 'held';
type Save = { annotation: { id: string; text: string; imageRegion: object }; key?: string; was?: string | null; answer: (how: Answer) => Promise<void> };
let saves: Save[] = [];
/** The linked computer is away: a removal is held too. */
let away = false;
/** No removal gets an answer (`silent`), or each is refused by an Inbox restarted under the page. */
let silent: boolean | 'restarted' = false;
let removals = 0;
let removed: { was?: string | null }[] = [];
/** The removals waiting to be tried again, run by hand. */
let due: (() => void)[] = [];
const realTimeout = globalThis.setTimeout;
let store = new Map<string, Save['annotation']>();
let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;

const record = (annotation: Save['annotation']) => ({ id: annotation.id, project_id: 'prj_a', thread_id: THREAD, message_id: THREAD, attachment_id: FILE.id, path: FILE.path, version: 'current', annotation, created_at: FILE.sent_at, updated_at: FILE.sent_at, removed_at: null, sent_reply_id: null });
const entry = (save: Save, state: OutboxView['state']) =>
  ({ key: save.key ?? 'k', machine: LAPTOP, route: 'annotations', thread: THREAD, state, queued_at: FILE.sent_at, settled_at: null, status: null, answer: state === 'refused' ? { error: 'That file is gone on Laptop.' } : null, notice: state === 'refused' ? { kind: 'refused', at: FILE.sent_at } : null, dismissed: false }) as unknown as OutboxView;

beforeEach(() => {
  if (!hasDom) return;
  saves = [];
  away = false;
  silent = false;
  removals = 0;
  removed = [];
  due = [];
  setLinkedMachines([]);
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => (ms === 5_000 ? (due.push(run), 0) : realTimeout(run, ms, ...rest))) as typeof setTimeout;
  store = new Map();
  clearHeldComments();
  resetMachineRoutes();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url.includes('/remove')) {
      removals += 1;
      removed.push(JSON.parse(String(init.body)));
      if (silent === 'restarted') return Response.json({ error: 'The Inbox restarted.', code: 'session_mismatch' }, { status: 409 });
      if (silent) throw new TypeError('Failed to fetch');
      if (away) return Response.json({ outbox: { ...entry({} as Save, 'queued'), key: 'removal' }, machine: { id: LAPTOP, name: 'Laptop', state: 'offline' } }, { status: 202 });
      const id = decodeURIComponent(url.split('/annotations/')[1]!.split('/')[0]!);
      const gone = store.get(id);
      if (!gone) return Response.json({ error: 'No annotation.', code: 'annotation_not_found' }, { status: 404 });
      store.delete(id);
      return Response.json({ annotation: { ...record(gone), removed_at: FILE.sent_at } });
    }
    if (init?.method === 'POST' && url.split('?')[0]!.endsWith('/annotations')) {
      const body = JSON.parse(String(init.body)) as { annotation: Save['annotation']; idempotency_key?: string; was?: string | null };
      return new Promise<Response>((resolve, reject) => {
        const save: Save = {
          annotation: body.annotation,
          key: body.idempotency_key,
          ...('was' in body ? { was: body.was } : {}),
          answer: async (how) => {
            if (how === 'saved' || how === 'landed, no answer') store.set(body.annotation.id, body.annotation);
            if (how === 'saved') resolve(Response.json({ annotation: record(body.annotation) }));
            else if (how === 'changed since') resolve(Response.json({ error: 'This comment was changed since.', code: 'annotation_changed' }, { status: 409 }));
            else if (how === 'sent already') resolve(Response.json({ error: 'This annotation was already sent or removed.', code: 'annotation_closed' }, { status: 409 }));
            else if (how === 'held') resolve(Response.json({ outbox: entry(save, 'queued'), machine: { id: LAPTOP, name: 'Laptop', state: 'online' } }, { status: 202, headers: { 'X-Plannotator-Outbox': 'queued' } }));
            else reject(new TypeError('Failed to fetch'));
            await settle();
          },
        };
        saves.push(save);
      });
    }
    if (url.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], inline_images: [FILE], annotations: [...store.values()].map(record) });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  await close();
  publishWindowOutbox(undefined);
  clearHeldComments();
  for (const run of due) run();
  globalThis.setTimeout = realTimeout;
  resetMachineRoutes();
  globalThis.fetch = realFetch;
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 25))));
const one = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const click = async (target: HTMLElement) => {
  await act(async () => target.click());
  await settle();
};
async function close() {
  await act(async () => root?.unmount());
  host?.remove();
  root = host = null;
}
/** The lightbox on the picture, its Comment tool on. happy-dom lays nothing out: the stage's box and the picture's size are given. */
async function open(pictures = shownTwice.slice(0, 1)) {
  host = document.body.appendChild(document.createElement('div'));
  await act(async () => (root = createRoot(host!)).render(<PicturesLightbox pictures={pictures} index={0} onClose={() => {}} />));
  await settle();
  const stage = one('[data-lightbox-stage]');
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const img = one<HTMLImageElement>('[data-lightbox-image]');
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 2000 });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 1000 });
  await act(async () => void img.dispatchEvent(new Event('load')));
  await click(one('[data-region-tool]'));
}
async function write(area: HTMLTextAreaElement, words: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, words);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  area.focus();
  await act(async () => void area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true })));
  await settle();
}
async function pin(x: number, y: number, words: string) {
  for (const type of ['pointerdown', 'pointerup']) await act(async () => void one('[data-lightbox-stage]').dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'mouse', bubbles: true, cancelable: true })));
  await settle();
  await write(one('[data-comment-popover] textarea'), words);
}
const markers = () => [...document.querySelectorAll('[data-region-box]')].map((el) => el.textContent);
const drawer = async () => {
  if (!document.querySelector('[data-region-drawer]')) await click(one('[data-region-count]'));
  return one('[data-region-drawer]');
};
const card = async (words: string) => [...(await drawer()).querySelectorAll<HTMLElement>('[data-annotation-id]')].find((el) => el.textContent!.includes(words))!;

test.skipIf(!hasDom)('one picture shown for two choices draws each of its comments once', async () => {
  await open(shownTwice);
  await pin(200, 200, 'First');
  await saves[0]!.answer('saved');
  await pin(400, 300, 'Second');
  await saves[1]!.answer('saved');
  expect(markers()).toEqual(['1', '2']);
});

test.skipIf(!hasDom)('two saves that fail keep both comments where they were; trying again is the same comment, one that had landed too', async () => {
  await open();
  await pin(200, 200, 'First');
  await pin(400, 300, 'Second');
  await saves[0]!.answer('landed, no answer');
  await close();
  await saves[1]!.answer('lost');
  await open();
  expect(markers()).toEqual(['1', '2']);
  expect((await card('Second')).textContent).toContain('Not saved');
  await click((await card('Second')).querySelector<HTMLElement>('[data-comment-try-again]')!);
  expect(saves[2]!.annotation).toEqual(saves[1]!.annotation);
  await saves[2]!.answer('saved');
  expect(markers()).toEqual(['1', '2']);
  expect([...store.values()].map((a) => a.text).sort()).toEqual(['First', 'Second']);
  expect(document.querySelector('[data-comment-not-saved]')).toBeNull();
});

test.skipIf(!hasDom)('a comment a linked computer refuses keeps its words, on the picture', async () => {
  rememberMachine([THREAD, FILE.id], LAPTOP);
  await open();
  await pin(200, 200, 'First');
  await saves[0]!.answer('held');
  await act(async () => publishWindowOutbox(new Map([[saves[0]!.key!, entry(saves[0]!, 'refused')]])));
  await settle();
  expect(markers()).toEqual(['1']);
  expect((await card('First')).textContent).toContain('Not saved');
});

test.skipIf(!hasDom)('an edit and a removal made while the comment saves are applied once it lands', async () => {
  await open();
  await pin(200, 200, 'First');
  await pin(400, 300, 'Second');
  await click((await card('First')).querySelector<HTMLElement>('button[title*="Edit" i], button[aria-label*="Edit" i]')!);
  await write((await card('First')).querySelector('textarea') ?? one('[data-region-drawer] textarea'), 'First, changed');
  await click((await card('Second')).querySelector<HTMLElement>('button[title*="Delete" i], button[aria-label*="Delete" i]')!);
  expect(markers()).toEqual(['1']);
  await saves[1]!.answer('saved');
  await saves[0]!.answer('saved');
  await saves[2]?.answer('saved');
  expect([...store.values()].map((a) => a.text)).toEqual(['First, changed']);
  expect(markers()).toEqual(['1']);
});

test.skipIf(!hasDom)('a comment held for a linked computer is on the picture when it is opened again', async () => {
  rememberMachine([THREAD, FILE.id], LAPTOP);
  await open();
  await pin(200, 200, 'First');
  await saves[0]!.answer('held');
  await close();
  await open();
  expect(markers()).toEqual(['1']);
});

test.skipIf(!hasDom)('a removal held for a linked computer that is away answers at once', async () => {
  rememberMachine([THREAD, FILE.id], LAPTOP);
  away = true;
  await open();
  await pin(200, 200, 'First');
  await saves[0]!.answer('held');
  let gone: boolean | null = null;
  void removeUnsaved(saves[0]!.annotation.id)!.then((answer) => (gone = answer));
  await settle();
  expect(gone as boolean | null).toBe(true);
  expect(markers()).toEqual([]);
});

test.skipIf(!hasDom)('a comment another window sent meanwhile is finished; words changed since stay, said to be sent already', async () => {
  await open();
  await pin(200, 200, 'First');
  await pin(400, 300, 'Second');
  await saves[0]!.answer('lost');
  await saves[1]!.answer('lost');
  await click((await card('First')).querySelector<HTMLElement>('[data-comment-try-again]')!);
  await saves[2]!.answer('sent already');
  expect(markers()).toEqual(['1']);
  await click((await card('Second')).querySelector<HTMLElement>('button[title*="Edit" i], button[aria-label*="Edit" i]')!);
  await write((await card('Second')).querySelector('textarea') ?? one('[data-region-drawer] textarea'), 'Second, changed');
  await saves[3]!.answer('sent already');
  expect((await card('Second, changed')).textContent).toContain('Already sent');
  await click((await card('Second, changed')).querySelector<HTMLElement>('[data-comment-save-as-new]')!);
  const { id, ...again } = saves[4]!.annotation;
  const { id: sentId, ...was } = saves[3]!.annotation;
  expect(id).not.toBe(sentId);
  expect(again).toEqual(was);
  await saves[4]!.answer('saved');
  expect(markers()).toEqual(['1']);
  expect(document.querySelector('[data-comment-not-saved]')).toBeNull();
});

test.skipIf(!hasDom)('a comment changed here and already sent on its linked computer can be saved as new too', async () => {
  rememberMachine([THREAD, FILE.id], LAPTOP);
  await open();
  await pin(200, 200, 'First');
  await saves[0]!.answer('lost');
  await click((await card('First')).querySelector<HTMLElement>('button[title*="Edit" i], button[aria-label*="Edit" i]')!);
  await write((await card('First')).querySelector('textarea') ?? one('[data-region-drawer] textarea'), 'First, changed');
  await saves[1]!.answer('held');
  await act(async () => publishWindowOutbox(new Map([[saves[1]!.key!, { ...entry(saves[1]!, 'refused'), answer: { code: 'annotation_closed', error: 'This annotation was already sent or removed.' } }]])));
  await settle();
  await click((await card('First, changed')).querySelector<HTMLElement>('[data-comment-save-as-new]')!);
  expect(saves[2]!.annotation.text).toBe('First, changed');
  expect(saves[2]!.annotation.id).not.toBe(saves[0]!.annotation.id);
  await saves[2]!.answer('saved');
});

test.skipIf(!hasDom)("a saved pin's edit that fails elsewhere stops the Send it was on its way for; a save made here never does so by itself", async () => {
  await open();
  const writes = watchCommentWrites();
  await pin(200, 200, 'First');
  await saves[0]!.answer('lost');
  const stops = async () => failedCommentWrite(ownWrites(await writes.settled(), THREAD), new Set([THREAD, FILE.id]))?.id ?? null;
  expect(await stops()).toBeNull();
  await click((await card('First')).querySelector<HTMLElement>('[data-comment-try-again]')!);
  await saves[1]!.answer('saved');
  // The comments list and the file viewer save an edit themselves.
  const edit = inboxApi.saveAnnotation(FILE.id, 'current', { ...saves[1]!.annotation, text: 'First, changed' }).catch(() => null);
  await saves[2]!.answer('lost');
  await edit;
  expect(await stops()).toBe(saves[1]!.annotation.id);
  writes.stop();
});

test.skipIf(!hasDom)('a comment removed while no answer comes stays gone, goes with no Send, and is removed after a reload', async () => {
  await open();
  await pin(200, 200, 'First');
  await saves[0]!.answer('landed, no answer');
  silent = true;
  await click((await card('First')).querySelector<HTMLElement>('button[title*="Delete" i], button[aria-label*="Delete" i]')!);
  expect(markers()).toEqual([]);
  expect(notRemoved([...store.values()])).toEqual([]);
  for (const next of ['restarted', false] as const) {
    await close();
    forgetHeldCommentsInMemory();
    silent = next;
    await open();
    await settle();
    expect(markers()).toEqual([]);
  }
  expect([...store.values()]).toEqual([]);
  expect(markers()).toEqual([]);
});

test.skipIf(!hasDom)("a message's comment held for a linked computer still waits here, so a Send can say so", async () => {
  rememberMachine([THREAD], LAPTOP);
  const saving = saveMessageComment(THREAD, { id: THREAD, created_at: FILE.sent_at }, { id: 'ann_held', text: 'Why?', type: 'COMMENT' } as never);
  await settle();
  await saves[0]!.answer('held');
  expect((await saving)?.kept?.id).toBe('ann_held');
  expect(unsavedOf(THREAD).map((one) => one.unsaved)).toEqual(['held']);
});

test.skipIf(!hasDom)('two comments removed while no answer comes are each asked for once a round, however many rounds', async () => {
  await open();
  await pin(200, 200, 'First');
  await pin(400, 300, 'Second');
  await saves[0]!.answer('landed, no answer');
  await saves[1]!.answer('landed, no answer');
  silent = true;
  for (const words of ['First', 'Second']) await click((await card(words)).querySelector<HTMLElement>('button[title*="Delete" i], button[aria-label*="Delete" i]')!);
  for (let round = 0; round < 3; round++) {
    const now = due;
    due = [];
    removals = 0;
    for (const run of now) {
      await act(async () => run());
      await settle();
    }
    expect(removals).toBe(2);
  }
});

{
  const place = { thread: THREAD, attachment: FILE.id, version: 'current', path: FILE.path, message: THREAD };
  const said = (id: string) => ({ id, blockId: 'video', text: 'Too fast here.', type: 'COMMENT', originalText: '', createdA: 1, startOffset: 0, endOffset: 0, inboxVideo: { time: 4 } }) as never;
  const frame = { path: '/kept/frame.png', name: 'frame at 0:04' };
  const imagesOf = (save: Save) => (save.annotation as unknown as { images?: unknown }).images;

  // Regresses: the film's frame is dropped when its save fails, so the agent gets the words without the picture.
  test.skipIf(!hasDom)('a film comment goes with its frame, and tries for it again after a failed save', async () => {
    let ask = 0;
    saveComment(place, said('ann_film_1'), null, async () => {
      if (++ask === 1) throw new TypeError('Failed to fetch');
      return [frame];
    });
    await settle();
    expect(saves).toHaveLength(1);
    expect(imagesOf(saves[0]!)).toBeUndefined();
    await saves[0]!.answer('lost');
    saveAgain('ann_film_1');
    await settle();
    expect(imagesOf(saves[1]!)).toEqual([frame]);
    await saves[1]!.answer('saved');
  });

  // Regresses: a comment removed while its frame is read comes back when the read ends.
  test.skipIf(!hasDom)('a film comment removed while its frame is read is never saved', async () => {
    let read!: (images: (typeof frame)[]) => void;
    saveComment(place, said('ann_film_2'), null, () => new Promise((resolve) => (read = resolve)));
    void removeUnsaved('ann_film_2');
    read([frame]);
    await settle();
    expect(saves).toHaveLength(0);
  });
}

const PLACE = { thread: THREAD, attachment: FILE.id, version: 'current', path: FILE.path, message: THREAD };
const typed = (id: string) => ({ id, type: 'COMMENT', text: id }) as unknown as Parameters<typeof keepWhileSaving>[1];
/** The page goes while the file viewer's save is on its way; the next one takes over what it kept. */
async function goneWhileSaving(id: string, was: string | null = null): Promise<string> {
  const save = keepWhileSaving(PLACE, typed(id), was);
  expect(unsavedOf(THREAD).some((one) => one.id === id)).toBe(false);
  const kept = Object.entries(localStorage);
  save.ended();
  for (const [key, value] of kept) if (!key.startsWith('plannotator-inbox-reply-kept-alive:')) localStorage.setItem(key, value);
  for (const key of Object.keys(localStorage)) if (key.startsWith('plannotator-inbox-reply-kept-alive:')) localStorage.removeItem(key);
  newPageForTests();
  sessionStorage.clear();
  forgetHeldCommentsInMemory();
  waitPageSessionOn(Promise.resolve());
  await takeClosedTabs();
  await settle();
  return save.key;
}

test.skipIf(!hasDom)('a comment whose page went before its save was answered goes again by itself, once, as the same write', async () => {
  rememberMachine([THREAD, FILE.id], LAPTOP);
  const key = await goneWhileSaving('cut');
  expect(saves.map((save) => [save.annotation.id, save.key])).toEqual([['cut', key]]);
  await saves[0]!.answer('lost');
  await takeClosedTabs();
  await settle();
  expect(saves).toHaveLength(1);
  expect(unsavedOf(THREAD).map((one) => one.unsaved)).toEqual(['failed']);
});

test.skipIf(!hasDom)('a new comment that landed and was changed since is left as it is', async () => {
  await goneWhileSaving('landed');
  expect(saves[0]!.was).toBeNull();
  await saves[0]!.answer('changed since');
  expect(unsavedOf(THREAD)).toEqual([]);
});

test.skipIf(!hasDom)('an edit whose page went is never sent over a newer one: its words stay, not saved, and only a press sends them', async () => {
  await goneWhileSaving('mine', FILE.sent_at);
  expect(saves[0]!.was).toBe(FILE.sent_at);
  await saves[0]!.answer('changed since');
  const kept = () => unsavedOf(THREAD).map((one) => [one.annotation.text, one.unsaved]);
  expect(kept()).toEqual([['mine', 'failed']]);
  expect((await saveFirst(THREAD, (records) => records))?.id).toBe('mine');
  forgetHeldCommentsInMemory();
  await takeClosedTabs();
  await settle();
  expect(saves).toHaveLength(1);
  expect(kept()).toEqual([['mine', 'failed']]);
  saveAgain('mine');
  await settle();
  expect('was' in saves[1]!).toBe(false);
});

test.skipIf(!hasDom)('a linked computer that cannot compare is looked at first: an edit goes only over what it was made on', async () => {
  rememberMachine([THREAD, FILE.id], LAPTOP);
  store.set('changed', { ...typed('changed'), text: 'Theirs' } as unknown as Save['annotation']);
  await goneWhileSaving('changed', '2026-12-19T10:00:00.000Z');
  expect(saves).toHaveLength(0);
  expect(unsavedOf(THREAD).map((one) => [one.annotation.text, one.unsaved])).toEqual([['changed', 'failed']]);
  store.set('same', { ...typed('same'), text: 'Before' } as unknown as Save['annotation']);
  await goneWhileSaving('same', FILE.sent_at);
  expect(saves.map((save) => [save.annotation.id, 'was' in save])).toEqual([['same', false]]);
});

test.skipIf(!hasDom)('a removal tried again by itself says what it removes', async () => {
  await open();
  await pin(200, 200, 'First');
  await saves[0]!.answer('landed, no answer');
  silent = true;
  await click((await card('First')).querySelector<HTMLElement>('button[title*="Delete" i], button[aria-label*="Delete" i]')!);
  expect('was' in removed[0]!).toBe(false);
  for (const run of due.splice(0)) await act(async () => run());
  await settle();
  expect(removed.at(-1)).toMatchObject({ was: null, annotation: { text: 'First' } });
});

test.skipIf(!hasDom)('one the linked computer refused goes only when the person presses, as a new write', async () => {
  rememberMachine([THREAD, FILE.id], LAPTOP);
  keepNotSaved(PLACE, typed('refused'), { code: 'attachment_not_found', message: 'That file is gone.' });
  await sendCutOff(THREAD);
  await settle();
  expect(saves).toEqual([]);
  expect(unsavedOf(THREAD).map((one) => one.unsaved)).toEqual(['failed']);
});

test.skipIf(!hasDom)('a Send first saves a comment kept as not saved, as the same write', async () => {
  rememberMachine([THREAD, FILE.id], LAPTOP);
  keepNotSaved(PLACE, typed('kept'), new TypeError('Failed to fetch'), null, 'its-key');
  const sent = saveFirst(THREAD, (records) => records);
  await settle();
  expect(saves.map((save) => [save.annotation.id, save.key])).toEqual([['kept', 'its-key']]);
  await saves[0]!.answer('saved');
  expect(await sent).toBeNull();
  expect(unsavedOf(THREAD)).toEqual([]);
});
