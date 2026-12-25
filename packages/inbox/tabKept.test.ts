/**
 * Comments not sent, over a closed tab (tabKept.ts). What regresses: another tab takes the words of one still open, or
 * writes over them; two tabs both have a closed one's; a sent comment is back; words older than the limit are; a full or
 * refused storage loses what a reload kept before.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Annotation } from '@plannotator/ui/types';
import { clearFileDrafts, keepFileDrafts, peekFileDrafts, takeFileDrafts } from './fileCommentDrafts';
import { clearHeldComments, forgetHeldCommentsInMemory, heldComments, keepHeldComment, settleHeldComment, type HeldComment } from './heldComments';
import { newPageForTests } from './pageAlive';
import { commentBoxDrafts } from '@plannotator/ui/utils/commentDraftStore';
import './boxDraftsReload';
import { clearKept, takeClosedTabs, writeKept } from './tabKept';

const hasDom = typeof document !== 'undefined';
const DAY = 24 * 3600_000;
const THREAD = 'thread:msg_01KTABKEPT0000000000001';
const FILE = 'att_01KTABKEPT\u0000current';
const words = (id: string): HeldComment => ({ annotation: { id, text: id } as Annotation, key: id, row: { text: id, markup: null, files: [] }, at: Date.now(), boxed: false, way: { state: 'failed', thread: THREAD.slice(7), attachment: '', version: 'current', path: '', message: 'm' } });
const row = (text: string) => ({ kind: 'row' as const, text, markup: null });
const held = () => heldComments(THREAD).map((one) => one.key);
const drafts = () => peekFileDrafts(FILE).map((one) => (one.kind === 'row' ? one.text : one.kind));

/** The next page, in a new tab (the one before it still open, unless `closed`). */
function newTab(closed: boolean): void {
  if (closed) for (const key of Object.keys(localStorage)) if (key.startsWith('plannotator-inbox-reply-kept-alive:')) localStorage.removeItem(key);
  newPageForTests();
  sessionStorage.clear();
  clearFileDrafts();
  forgetHeldCommentsInMemory();
}

const realSet = hasDom ? Storage.prototype.setItem : undefined;
const realNow = Date.now;
beforeEach(() => {
  if (hasDom) newTab(true);
});
afterEach(() => {
  if (!hasDom) return;
  Storage.prototype.setItem = realSet!;
  Date.now = realNow;
  clearFileDrafts();
  clearHeldComments();
  clearKept('');
});

test.skipIf(!hasDom)("a closed tab's comment is the next one's, once; an open tab's stays its own", async () => {
  keepHeldComment(THREAD, words('first'));
  newTab(false);
  await takeClosedTabs();
  expect(held()).toEqual([]);
  keepHeldComment(THREAD, words('second'));
  newTab(true);
  await takeClosedTabs();
  expect(held().sort()).toEqual(['first', 'second']);
  newTab(false);
  await takeClosedTabs();
  expect(held()).toEqual([]);
});

test.skipIf(!hasDom)('one that was saved or sent is not back', async () => {
  keepHeldComment(THREAD, words('sent'));
  settleHeldComment(THREAD, 'sent', false);
  newTab(true);
  await takeClosedTabs();
  expect(held()).toEqual([]);
});

test.skipIf(!hasDom)("a file open here keeps its own words, and has a closed tab's too once it is closed", async () => {
  keepFileDrafts(FILE, [row('theirs')], 'sha');
  newTab(true);
  takeFileDrafts(FILE);
  await takeClosedTabs();
  keepFileDrafts(FILE, [row('mine')], 'sha');
  expect(drafts()).toEqual(['mine']);
  await takeClosedTabs();
  expect(drafts()).toEqual(['mine', 'theirs']);
});

test.skipIf(!hasDom)("a comment box open here writes over none of a closed tab's words for it", async () => {
  const BOX = 'plan:inbox-file:att_01KTABKEPT\u0000current:global';
  writeKept('plannotator-inbox-box-drafts', JSON.stringify({ boxes: [[BOX, { text: 'theirs', images: [] }]], marks: [] }));
  newTab(true);
  const box = document.createElement('div');
  box.dataset.commentPopover = 'true';
  box.append(document.createElement('textarea'));
  document.body.append(box);
  await takeClosedTabs();
  commentBoxDrafts.set(BOX, { text: 'mine', images: [] });
  box.remove();
  await takeClosedTabs();
  const kept = commentBoxDrafts.get(BOX)?.text;
  commentBoxDrafts.delete(BOX);
  expect(kept).toBe('mine\n\ntheirs');
});

test.skipIf(!hasDom)('words not changed for two weeks go, however often a tab took them over', async () => {
  keepFileDrafts(FILE, [row('old')], 'sha');
  const at = (days: number) => (Date.now = () => realNow() + days * DAY);
  const names = () => Object.keys(localStorage).filter((key) => key.includes('file-drafts'));
  const value = () => JSON.parse(localStorage.getItem(names()[0]!)!) as { at: number };
  const first = value().at;
  at(10);
  newTab(true);
  await takeClosedTabs();
  expect(value().at).toBe(first);
  at(20);
  newTab(true);
  await takeClosedTabs();
  expect(names()).toEqual([]);
});

test.skipIf(!hasDom)('with localStorage full, a reload still has the words', () => {
  Storage.prototype.setItem = function (key: string, value: string) {
    if (this === localStorage) throw new DOMException('full', 'QuotaExceededError');
    realSet!.call(this, key, value);
  };
  keepHeldComment(THREAD, words('kept'));
  forgetHeldCommentsInMemory();
  expect(held()).toEqual(['kept']);
});
