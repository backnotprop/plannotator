/**
 * The page's Reload (the stale page notice's, the "Reconnecting…" line's) never loses comment words written in a file
 * (fileCommentsUnsaved.ts): a comment box open with words, or words set aside as a closed file's draft, live in the
 * page's memory only, so they stop the reload (stalePage.ts `flushBeforeReload`) and the toast offers Reload anyway.
 *
 * What regresses if this fails: Reload pressed with a comment half written on a file reloads and the words are gone.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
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

test.skipIf(!hasDom)("a closed file's comment draft waiting in the page stops Reload", async () => {
  const annotation = { id: 'ann-1', type: 'COMMENT', originalText: 'retry', text: 'Cap it at 30 s.' } as unknown as Annotation;
  keepFileDrafts(fileDraftKey('att_1', 'current'), [{ kind: 'comment', annotation }]);
  expect(await reloaded()).toBe(false);
  clearFileDrafts();
  expect(await reloaded()).toBe(true);
});
