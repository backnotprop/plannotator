/**
 * The page's Reload (the stale page notice's, the "Reconnecting…" line's) never loses comment words written in a file
 * (fileCommentsUnsaved.ts): a comment box open with words or with only a picture, or words set aside as a closed file's
 * draft, live in the page's memory only, so they stop the reload (stalePage.ts `flushBeforeReload`) and the toast offers
 * Reload anyway. A file's own row (files, a drawing) and a changed edit box: commentRowFiles.test.tsx and
 * fileCloseKeepsDraft.test.tsx.
 *
 * What regresses if this fails: Reload pressed with a comment half written on a file reloads and the words are gone.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Annotation } from '@plannotator/ui/types';
import { clearFileDrafts, fileDraftKey, keepFileDrafts } from './fileCommentDrafts';
import { flushBeforeReload, reloadOntoInbox } from './stalePage';

const hasDom = typeof document !== 'undefined';
let box: HTMLElement | null = null;
afterEach(() => {
  box?.remove();
  box = null;
  clearFileDrafts();
});

/** A comment box drawn on the page (CommentPopover's `data-comment-popover`), holding `words`. */
function openBox(words: string): HTMLTextAreaElement {
  box = document.createElement('div');
  box.setAttribute('data-comment-popover', '');
  const area = document.createElement('textarea');
  area.value = words;
  box.appendChild(area);
  document.body.appendChild(box);
  return area;
}

/** Reload with the Inbox out of reach, as during an outage: true when the page would reload. */
async function reloaded(): Promise<boolean> {
  let went = false;
  await reloadOntoInbox({
    readHealth: () => Promise.reject(new TypeError('Load failed')),
    selfId: () => null,
    session: { get: () => 's', set: () => {} },
    flush: () => flushBeforeReload(),
    reload: () => void (went = true),
  });
  return went;
}

test.skipIf(!hasDom)('nothing written: Reload goes', async () => {
  expect(await reloaded()).toBe(true);
});

test.skipIf(!hasDom)('a comment box open on a file with words stops Reload; an empty one does not', async () => {
  const area = openBox('This retry cap is too low.');
  expect(await reloaded()).toBe(false);
  area.value = '   ';
  expect(await reloaded()).toBe(true);
});

test.skipIf(!hasDom)('a picture added to an open comment box with no words stops Reload', async () => {
  const { CommentPopover } = await import('@plannotator/ui/components/CommentPopover');
  const { CommentUploadContext } = await import('@plannotator/ui/utils/upload');
  const realFetch = globalThis.fetch;
  const [realCreate, realRevoke] = [URL.createObjectURL, URL.revokeObjectURL];
  // The picture screen reads the picked file back from its blob URL.
  URL.createObjectURL = () => 'blob:picked';
  URL.revokeObjectURL = () => {};
  globalThis.fetch = (async () => new Response(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }))) as unknown as typeof fetch;
  box = document.createElement('div');
  document.body.appendChild(box);
  const root = createRoot(box);
  try {
    const popover = createElement(CommentPopover, { anchorRect: { top: 120, bottom: 140, left: 300, right: 420, width: 120 } as DOMRect, contextText: 'retry cap', isGlobal: false, draftKey: 'reload-picture', onSubmit: () => {}, onClose: () => {} });
    const upload = { upload: async (file: File) => ({ path: `upl_1/${file.name}`, originalName: file.name }) };
    await act(async () => root.render(createElement(CommentUploadContext.Provider, { value: upload }, popover)));
    expect(await reloaded()).toBe(true);
    // The paperclip, a PNG picked, kept as it is (the picture screen's Save with nothing drawn).
    await act(async () => document.querySelector<HTMLButtonElement>('[data-comment-popover] button[aria-label="Attachments"]')!.click());
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([new Uint8Array([137, 80, 78, 71])], 'retry-chart.png', { type: 'image/png' })] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    await act(async () => document.querySelector('[data-pn-image-annotator-stage] img')!.dispatchEvent(new Event('load')));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-pn-image-annotator-toolbar] button[title^="Save"]')!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea')?.value).toBe('');
    expect(await reloaded()).toBe(false);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  }
});

test.skipIf(!hasDom)("a closed file's comment draft waiting in the page stops Reload", async () => {
  const annotation = { id: 'ann-1', type: 'COMMENT', originalText: 'retry', text: 'Cap it at 30 s.' } as unknown as Annotation;
  keepFileDrafts(fileDraftKey('att_1', 'current'), [{ kind: 'comment', annotation }]);
  expect(await reloaded()).toBe(false);
  clearFileDrafts();
  expect(await reloaded()).toBe(true);
});
