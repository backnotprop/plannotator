/**
 * A picture pasted into a question card's fields (questionFiles.tsx through ui's QuestionFilesContext): it goes
 * with that question's answer and never to the reply box around the card. What regresses if this fails: a paste
 * into Other or the note reaching the reply box, a text paste no longer pasting as text, a picture not landing in
 * the answer the pick saves, × not taking it out, or a card in a host without the seam changing.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, useState, type ClipboardEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks, type QuestionAnswer } from '@plannotator/core/question-block';
import type { InboxUpload } from '@plannotator/core/inbox-types';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { QuestionBlock } from '@plannotator/ui/components/blocks/QuestionBlock';
import { QuestionFilesContext } from '@plannotator/ui/components/blocks/questionAnswerFiles';
import { CommentFilesContext, type CommentFilesHost } from './commentFiles';
import { QuestionAnswerFiles } from './questionFiles';
import { QuestionMessageContext, questionUploading } from './questionUploads';
import { inboxApi } from './api';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const DOC = ':::question\nWhich hero image for the landing page?\n\n- [ ] Dunes\n- [ ] Harbor at dusk\n:::\n';

let uploaded: InboxUpload[] = [];
/** While set, uploads wait for it (a big screenshot still on its way). */
let gate: Promise<void> | null = null;
const host_: CommentFilesHost = {
  machine: null,
  uploader: {
    upload: async (file, { signal }) => {
      if (gate) await Promise.race([gate, new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError'))))]);
      const upload: InboxUpload = { upload_id: `upl_01JD2Q9V8Y6K3M4N5P7R8S9T0${uploaded.length}`, name: file.name, size: file.size, kind: 'image', sha256: 'a'.repeat(64), created_at: '2026-12-14T10:00:00.000Z' };
      uploaded.push(upload);
      return upload;
    },
    readText: async () => '',
  },
};

let answer: QuestionAnswer | null = null;
let replyPastes = 0;

function Card({ initial }: { initial?: QuestionAnswer }) {
  const indexed = indexQuestionBlocks(parseMarkdownToBlocks(DOC))[0]!;
  const [value, setValue] = useState<QuestionAnswer | undefined>(initial);
  return (
    // The reply box's own paste, as if it sat around the card.
    <div onPaste={(_event: ClipboardEvent) => void (replyPastes += 1)}>
      <QuestionBlock blockId={indexed.blockId} indexed={indexed} total={1} answer={value} onAnswer={(_id, next) => { answer = next; setValue(next ?? undefined); }} />
    </div>
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const THREAD = 'thr_01JD2Q9V8Y6K3M4N5P7R8S9T0A';
const MESSAGE = 'msg_01JD2Q9V8Y6K3M4N5P7R8S9T0B';
const PLACE = { id: MESSAGE, thread_id: THREAD };

/** The Inbox's copy of the answer, read and saved through the window's API as a pick save is (no card shown). */
function serverAnswers() {
  const { question } = indexQuestionBlocks(parseMarkdownToBlocks(DOC))[0]!;
  let stored: QuestionAnswer | null = null;
  let revision = 0;
  const wire = () => ({ message_id: MESSAGE, key: question.key, kind: question.kind, prompt: question.prompt, revision, answer: stored });
  const real = { thread: inboxApi.thread, pick: inboxApi.pick };
  Object.assign(inboxApi, {
    thread: async () => ({ thread: { messages: [{ id: MESSAGE, questions: [wire()] }] } }),
    pick: async (_message: string, _key: string, at: number, answer: QuestionAnswer | null) => {
      if (at !== revision) throw new Error('stale');
      stored = answer;
      revision += 1;
      return { questions: [wire()] };
    },
  });
  return { answer: () => stored, restore: () => Object.assign(inboxApi, real) };
}

function tree(seam: boolean, shown: boolean, initial?: QuestionAnswer, inMessage = true) {
  const card = shown ? <Card initial={initial} /> : null;
  return seam ? (
    <CommentFilesContext.Provider value={host_}>
      <QuestionFilesContext.Provider value={QuestionAnswerFiles}>
        <QuestionMessageContext.Provider value={inMessage ? PLACE : null}>{card}</QuestionMessageContext.Provider>
      </QuestionFilesContext.Provider>
    </CommentFilesContext.Provider>
  ) : card;
}

async function mount(seam = true, initial?: QuestionAnswer) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(tree(seam, true, initial)));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  answer = null;
  uploaded = [];
  replyPastes = 0;
  gate = null;
});

/** Uploads wait until the returned function is called. */
function holdUploads(): () => Promise<void> {
  let open = () => {};
  gate = new Promise<void>((resolve) => (open = resolve));
  return async () => {
    open();
    gate = null;
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };
}

/** A paste on `target` carrying `files` and/or text, as the reply box's paste test makes one. Whether it was prevented. */
async function paste(target: HTMLElement, content: { files?: File[]; text?: string }): Promise<boolean> {
  const files = content.files ?? [];
  const items = [...(content.text !== undefined ? [{ kind: 'string', type: 'text/plain', getAsFile: () => null }] : []), ...files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file }))];
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files, items, types: items.map((i) => i.type), getData: (type: string) => (type === 'text/plain' ? (content.text ?? '') : '') } });
  await act(async () => {
    target.focus();
    target.dispatchEvent(event);
  });
  // The upload settles, then the answer takes it.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return event.defaultPrevented;
}

const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'hero.png', { type: 'image/png' });
const other = () => host!.querySelector<HTMLTextAreaElement>('textarea[data-question-other]')!;
const tiles = () => host!.querySelectorAll('[data-question-files] [data-compose-file]');

describe.skipIf(!hasDom)('a picture pasted into a question card', () => {
  test('into Other: it goes with that answer, shows on the card, and never reaches the reply box', async () => {
    await mount();
    await paste(other(), { files: [png()] });
    expect(replyPastes).toBe(0);
    expect(uploaded).toHaveLength(1);
    expect(answer?.images).toEqual([{ path: `${uploaded[0]!.upload_id}/${uploaded[0]!.name}`, name: uploaded[0]!.name.replace(/\.png$/, '') }]);
    expect(tiles()).toHaveLength(1);
    expectFocusOn(other());
  });

  test('into the note, beside words: the words paste as text and the picture joins the answer', async () => {
    await mount();
    await act(async () => Array.from(host!.querySelectorAll('button')).find((b) => b.textContent === 'Add note')!.click());
    const note = host!.querySelector<HTMLTextAreaElement>('textarea[aria-labelledby^="q-note-"]')!;
    const prevented = await paste(note, { files: [png()], text: 'the dusk one' });
    expect(prevented).toBe(false);
    expect(replyPastes).toBe(0);
    expect(answer?.images).toHaveLength(1);
  });

  test('× takes it out: focus goes to the next tile, then back to the field; the last one sends `images: []`', async () => {
    const { question } = indexQuestionBlocks(parseMarkdownToBlocks(DOC))[0]!;
    await mount(true, { v: 1, key: question.key, kind: 'single', prompt: question.prompt, selected: [], other: 'Brighter' });
    await paste(other(), { files: [png(), new File([new Uint8Array([137, 80, 78, 71])], 'dusk.png', { type: 'image/png' })] });
    expect(answer?.images).toHaveLength(2);
    const removes = () => host!.querySelectorAll<HTMLButtonElement>('[data-question-files] .ib-cp-fx');
    await act(async () => removes()[0]!.click());
    expect(answer?.images?.map((f) => f.name)).toEqual(['dusk']);
    expectFocusOn(removes()[0]!);
    await act(async () => removes()[0]!.click());
    expect(answer?.images).toEqual([]);
    expect(answer?.other).toBe('Brighter');
    expect(tiles()).toHaveLength(0);
    expectFocusOn(other());
  });

  test('Skip drops the pictures on the card from that answer', async () => {
    await mount();
    await paste(other(), { files: [png()] });
    await act(async () => Array.from(host!.querySelectorAll('button')).find((b) => b.textContent === 'Skip')!.click());
    expect(answer?.skipped).toBe(true);
    expect(answer?.images).toEqual([]);
    expect(tiles()).toHaveLength(0);
  });

  test('a card at rest holds no uploader: the first paste starts it', async () => {
    const added: string[] = [];
    const real = document.addEventListener;
    document.addEventListener = function (this: Document, type: string, ...rest: unknown[]) {
      added.push(type);
      return (real as (...args: unknown[]) => void).apply(this, [type, ...rest]);
    } as typeof document.addEventListener;
    try {
      await mount();
      expect(added.filter((type) => type === 'beforeinput')).toHaveLength(0);
      await paste(other(), { files: [png()] });
      expect(answer?.images).toHaveLength(1);
    } finally {
      document.addEventListener = real;
    }
  });

  test('the Send waits while a picture uploads; the tile stays put as it moves into the answer', async () => {
    await mount();
    const open = holdUploads();
    await paste(other(), { files: [png()] });
    expect(questionUploading(THREAD)).toBe(true);
    const tile = tiles()[0];
    await open();
    expect(questionUploading(THREAD)).toBe(false);
    expect(answer?.images).toHaveLength(1);
    expect(tiles()).toHaveLength(1);
    expect(tiles()[0]).toBe(tile!);
  });

  test('Skip while a picture uploads: the upload stops and the Send no longer waits', async () => {
    const saved = serverAnswers();
    try {
      await mount();
      const open = holdUploads();
      await paste(other(), { files: [png()] });
      expect(questionUploading(THREAD)).toBe(true);
      await act(async () => Array.from(host!.querySelectorAll('button')).find((b) => b.textContent === 'Skip')!.click());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(questionUploading(THREAD)).toBe(false);
      expect(tiles()).toHaveLength(0);
      await open();
      expect(answer?.skipped).toBe(true);
      expect(answer?.images ?? []).toEqual([]);
      expect(saved.answer()).toBeNull();
    } finally {
      saved.restore();
    }
  });

  test('a card closed mid-upload whose question is then skipped elsewhere: no save over the skip, and the Send no longer waits', async () => {
    const saved = serverAnswers();
    try {
      await mount();
      const open = holdUploads();
      await paste(other(), { files: [png()] });
      await act(async () => root!.render(tree(true, false)));
      const { question } = indexQuestionBlocks(parseMarkdownToBlocks(DOC))[0]!;
      await inboxApi.pick(MESSAGE, question.key, 0, { v: 1, key: question.key, kind: 'single', prompt: question.prompt, selected: [], skipped: true });
      let picks = 0;
      const pick = inboxApi.pick;
      inboxApi.pick = (async (...args: Parameters<typeof pick>) => (picks += 1, pick(...args))) as typeof pick;
      await open();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(questionUploading(THREAD)).toBe(false);
      expect(picks).toBe(0);
      expect(saved.answer()?.images).toBeUndefined();
    } finally {
      saved.restore();
    }
  });

  test('a card that closes mid-upload: the picture still lands in the answer the Inbox holds, and the card shows it when it opens again', async () => {
    const saved = serverAnswers();
    try {
      await mount();
      const open = holdUploads();
      await paste(other(), { files: [png()] });
      await act(async () => root!.render(tree(true, false)));
      expect(questionUploading(THREAD)).toBe(true);
      await open();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(questionUploading(THREAD)).toBe(false);
      expect(saved.answer()?.images).toEqual([{ path: `${uploaded[0]!.upload_id}/hero.png`, name: 'hero' }]);
      await act(async () => root!.render(tree(true, true, saved.answer()!)));
      expect(tiles()).toHaveLength(1);
    } finally {
      saved.restore();
    }
  });

  test('opened again while it still uploads, the card shows that upload with ×, and × stops it', async () => {
    const saved = serverAnswers();
    try {
      await mount();
      const open = holdUploads();
      await paste(other(), { files: [png()] });
      await act(async () => root!.render(tree(true, false)));
      await act(async () => root!.render(tree(true, true)));
      expect(tiles()).toHaveLength(1);
      expect(tiles()[0]!.getAttribute('data-compose-file')).toBe('uploading');
      await act(async () => host!.querySelector<HTMLButtonElement>('[data-question-files] .ib-cp-fx')!.click());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(questionUploading(THREAD)).toBe(false);
      expect(tiles()).toHaveLength(0);
      await open();
      expect(saved.answer()).toBeNull();
    } finally {
      saved.restore();
    }
  });

  test('text alone pastes as today: nothing uploaded, the paste goes on as it always did', async () => {
    await mount();
    const prevented = await paste(other(), { text: 'Harbor, but brighter' });
    expect(prevented).toBe(false);
    expect(uploaded).toHaveLength(0);
    expect(replyPastes).toBe(1);
  });

  test('a card outside a message (a question in a file): no Send waits for its files, so it takes none', async () => {
    await mount();
    await act(async () => root!.render(tree(true, true, undefined, false)));
    await paste(other(), { files: [png()] });
    expect(replyPastes).toBe(1);
    expect(uploaded).toHaveLength(0);
  });

  test('a host without the seam: the card leaves every paste alone', async () => {
    await mount(false);
    await paste(other(), { files: [png()] });
    expect(replyPastes).toBe(1);
    expect(answer).toBeNull();
    expect(host!.querySelector('[data-question-files]')).toBeNull();
  });
});
