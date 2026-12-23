/**
 * A Send takes its files along: in the press the words and the files are in the sent message and the box is empty,
 * uploaded or not, and they stay there until the Send ends. A Send that does not go brings both back.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { resetLoneInboxQueryClientForTests } from './data/client';
import {
  hasDom, inbox, leave, LIMIT, mount, OTHER_WORDS, otherPane, otherPosts, pressSend, replyPosts, settle, startInbox, state, stopInbox, stored, ThreadPane,
  threadNow, type, until, withOther, WORDS,
} from './sendAlwaysEnds.fixtures';

interface Upload { name: string; id: string; done: () => void; fail: () => void }
let uploads: Upload[] = [];
/** The uploads each reply carried, in the order they were posted, and by its key. */
let carried: (string[] | undefined)[] = [];
let filesOf = new Map<string, string[]>();
/** The files the draft holds. */
let draftFiles: string[] = [];
let answer: Promise<void> | null = null;
let count = 0;
let restore = () => {};

const fileOf = (id: string) => ({ upload_id: id, name: `${id}.png`, kind: 'image', size: 9, sha256: `sha-${id}`, created_at: '2026-12-15T10:21:00.000Z', width: 800, height: 500 });

beforeEach(() => {
  startInbox();
  if (!hasDom) return;
  resetLoneInboxQueryClientForTests();
  [uploads, carried, filesOf, draftFiles, answer] = [[], [], new Map(), [], null];
  const [xhr, create, revoke] = [globalThis.XMLHttpRequest, URL.createObjectURL, URL.revokeObjectURL];
  URL.createObjectURL = () => `blob:local-${(count += 1)}`;
  URL.revokeObjectURL = () => {};
  globalThis.XMLHttpRequest = class {
    status = 201;
    responseText = '';
    upload = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    open() {}
    setRequestHeader() {}
    abort() { this.onabort?.(); }
    send(file: File) {
      const id = `upl_${(count += 1)}`;
      uploads.push({ name: file.name, id, done: () => { this.responseText = JSON.stringify({ upload: { ...fileOf(id), name: file.name } }); this.onload?.(); }, fail: () => this.onerror?.() });
    }
  } as unknown as typeof XMLHttpRequest;
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0]!;
    const post = init?.method === 'POST';
    const body = post && init?.body ? JSON.parse(String(init.body)) : {};
    if (path.endsWith('/reply') && post) {
      carried.push(body.uploads);
      filesOf.set(body.idempotency_key, body.uploads ?? []);
      const answered = await inner(input, init);
      if (answered.ok) draftFiles = [];
      await answer;
      return answered;
    }
    if (path.endsWith('/draft') && !path.includes('0009')) {
      if (post) draftFiles = [...draftFiles.filter((id) => !(body.files_remove ?? []).includes(id)), ...(body.files_add ?? []).map((f: { upload_id: string }) => f.upload_id)];
      const { draft } = await (await inner(input, init)).json() as { draft: object | null };
      return Response.json({ serverSession: 's', draft: draft && { ...draft, files: draftFiles.map(fileOf) } });
    }
    return inner(input, init);
  }) as typeof fetch;
  restore = () => void ([globalThis.XMLHttpRequest, URL.createObjectURL, URL.revokeObjectURL] = [xhr, create, revoke]);
});
afterEach(async () => {
  await stopInbox();
  restore();
});

/** The thread as the Inbox holds it now, its replies with the files they carried. */
function threadWithFiles() {
  const thread = threadNow(false, 1);
  return {
    ...thread,
    messages: thread.messages.map((m) => m.author.kind !== 'person' ? m : {
      ...m, attachments: (filesOf.get(m.idempotency_key!) ?? []).map((id) => ({ ...fileOf(id), id: `att_${id}`, path: `${id}.png`, named_path: null, sent_sha256: `sha-${id}`, sent_mtime: '', sent_at: '' })),
    }),
  };
}
const draw = (chat: boolean) => act(() => inbox.root!.render(
  <div className="pn-inbox">
    <ThreadPane coordinatorChat={chat} thread={threadWithFiles() as never} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone />
  </div>,
));

/** Picks a picture in the box; it uploads until `done` or `fail`. */
function attach(el: HTMLElement, name = 'shot.png'): Upload {
  const input = el.querySelector<HTMLInputElement>('.ib-rbox input[type="file"][data-reply-attach]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], name, { type: 'image/png' })] });
  act(() => void input.dispatchEvent(new Event('change', { bubbles: true })));
  return uploads.at(-1)!;
}
const arrive = async (upload: Upload) => { await act(async () => upload.done()); await settle(2); };
/** What the person sees: the words and files in the box, and the pictures of the replies they sent. */
const seen = (el: HTMLElement) => {
  const box = el.querySelector('.ib-rbox:not([hidden])');
  return {
    words: box?.querySelector('textarea')?.value ?? '', files: box?.querySelectorAll('[data-compose-file]').length ?? 0,
    sent: [...el.querySelectorAll('article[data-author="person"]')].map((m) => m.querySelectorAll('[data-gallery-image]').length),
  };
};
const picture = (el: HTMLElement) => el.querySelector<HTMLImageElement>('article[data-author="person"] [data-gallery-image] img');
const hold = () => { let go!: () => void; answer = new Promise<void>((done) => (go = done)); return go; };

for (const chat of [true, false]) {
  const where = chat ? 'chat' : 'thread';

  test.skipIf(!hasDom)(`the thread's read brings the message before the Send is answered: its picture never comes back to the box (${where})`, async () => {
    const el = await mount(false, chat);
    await arrive(attach(el));
    const go = hold();
    await pressSend(el);
    expect(seen(el)).toEqual({ words: '', files: 0, sent: [1] });
    if (!chat) act(() => el.querySelector<HTMLButtonElement>('[data-reply-button]')!.click());
    await until(() => stored.size === 1, LIMIT * 6);
    draw(chat);
    expect(seen(el)).toEqual({ words: '', files: 0, sent: [1] });
    await settle(3);
    expect(seen(el)).toEqual({ words: '', files: 0, sent: [1] });
    // With the file back in the box, Send was live and took it a second time.
    expect(el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]')?.disabled).toBe(true);
    go();
    await settle(6);
    expect([seen(el).files, replyPosts.length]).toEqual([0, 1]);
  });

  test.skipIf(!hasDom)(`Send while the picture uploads: it is in the message at once, the reply leaves with it, and the same picture stays when the Inbox's message comes (${where})`, async () => {
    const el = await mount(false, chat);
    const upload = attach(el);
    await pressSend(el);
    expect(seen(el)).toEqual({ words: '', files: 0, sent: [1] });
    expect(state(el).line).toBe(null);
    const [img, src] = [picture(el)!, picture(el)!.getAttribute('src')];
    expect(src).toStartWith('blob:');
    await settle(4);
    expect(replyPosts).toHaveLength(0);
    await arrive(upload);
    await until(() => stored.size === 1, LIMIT * 6);
    draw(chat);
    await settle(3);
    expect(carried).toEqual([[upload.id]]);
    expect(seen(el)).toEqual({ words: '', files: 0, sent: [1] });
    expect([picture(el) === img, picture(el)!.getAttribute('src')]).toEqual([true, src]);
  });

  test.skipIf(!hasDom)(`an upload that fails after Send brings the words and the file's reason back, and nothing goes (${where})`, async () => {
    const el = await mount(false, chat);
    const upload = attach(el);
    await pressSend(el);
    await act(async () => upload.fail());
    await until(() => state(el).line !== null, LIMIT * 6);
    expect(state(el)).toEqual({ line: 'Not sent: shot.png could not be uploaded.', words: WORDS, sendable: true });
    expect(seen(el)).toEqual({ words: WORDS, files: 1, sent: [] });
    expect([replyPosts.length, inbox.draftNow]).toEqual([0, WORDS]);
  });

  test.skipIf(!hasDom)(`a refused Send brings the words and the files back, and Send again takes both (${where})`, async () => {
    inbox.replyModes = ['refuse-4xx'];
    const el = await mount(false, chat);
    const first = attach(el);
    await arrive(attach(el, 'second.png'));
    await pressSend(el);
    expect(seen(el)).toEqual({ words: '', files: 0, sent: [2] });
    await arrive(first);
    await until(() => state(el).line !== null, LIMIT * 6);
    expect(seen(el)).toEqual({ words: WORDS, files: 2, sent: [] });
    await pressSend(el);
    await until(() => stored.size === 1, LIMIT * 6);
    expect(carried[1]).toEqual(carried[0]);
    expect(carried[1]).toHaveLength(2);
  });

  test.skipIf(!hasDom)(`left while its picture uploads, the reply still goes once, with the picture, and leaves no draft (${where})`, async () => {
    const el = await mount(false, chat);
    const upload = attach(el);
    await pressSend(el);
    await settle(3);
    leave();
    await arrive(upload);
    await until(() => stored.size === 1, LIMIT * 6);
    await settle(8, 50);
    expect([carried, inbox.draftNow, draftFiles]).toEqual([[[upload.id]], null, []]);
  });
}

test.skipIf(!hasDom)('a second message right after keeps its own file, uploading too, and the replies leave in order', async () => {
  const el = await mount(false, true);
  const first = attach(el);
  await pressSend(el);
  const second = attach(el, 'second.png');
  expect(seen(el)).toEqual({ words: '', files: 1, sent: [1] });
  type(el, 'And this one.');
  await pressSend(el);
  expect(seen(el)).toEqual({ words: '', files: 0, sent: [1, 1] });
  await arrive(second);
  expect(replyPosts).toHaveLength(0);
  await arrive(first);
  await until(() => stored.size === 2, LIMIT * 8);
  expect([replyPosts.map((p) => p.words), carried]).toEqual([[WORDS, 'And this one.'], [[first.id], [second.id]]]);
});

test.skipIf(!hasDom)('a second message whose picture did not upload stays in its place, and Try again uploads it', async () => {
  const el = await mount(false, true);
  const go = hold();
  await pressSend(el);
  const upload = attach(el);
  type(el, 'And this one.');
  await pressSend(el);
  await act(async () => upload.fail());
  go();
  await until(() => !!el.querySelector('[data-send-failed]'), LIMIT * 8);
  expect(el.querySelector('[data-send-failed]')!.textContent).toContain('shot.png could not be uploaded');
  act(() => el.querySelector<HTMLButtonElement>('[data-send-failed] button')!.click());
  await settle(2);
  expect(uploads).toHaveLength(2);
  await arrive(uploads[1]!);
  await until(() => stored.size === 2, LIMIT * 8);
  expect(carried).toEqual([undefined, [uploads[1]!.id]]);
});

test.skipIf(!hasDom)("another thread's Send does not wait for this one's upload, and neither takes the other's words", async () => {
  const el = await mount(false, false);
  const upload = attach(el);
  await pressSend(el);
  await settle(3);
  withOther();
  act(() => inbox.root!.render(otherPane()));
  await settle(6);
  expect(state(el).words).toBe(OTHER_WORDS);
  await pressSend(el);
  await until(() => otherPosts === 1, LIMIT * 6);
  expect([otherPosts, replyPosts.length]).toEqual([1, 0]);
  await arrive(upload);
  await until(() => stored.size === 1, LIMIT * 6);
  expect([replyPosts.map((p) => p.words), carried]).toEqual([[WORDS], [[upload.id]]]);
});

test.skipIf(!hasDom)('an upload that stands still ends the Send: the words are back, with the reason', async () => {
  const el = await mount(false, false);
  attach(el);
  await pressSend(el);
  await until(() => state(el).line !== null, LIMIT * 8);
  expect([state(el).line, state(el).words, replyPosts.length]).toEqual(['Not sent: shot.png could not be uploaded.', WORDS, 0]);
});
