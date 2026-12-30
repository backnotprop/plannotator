/**
 * Comments not sent, over a closed tab (tabKept.ts). What regresses: another tab takes the words of one still open, or
 * writes over them; two tabs both have a closed one's; a sent comment is back; words older than the limit are; a full or
 * refused storage loses what a reload kept before.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Annotation } from '@plannotator/ui/types';
import { clearFileDrafts, keepFileDrafts, onLateDrafts, peekFileDrafts, takeFileDrafts } from './fileCommentDrafts';
import { clearHeldComments, forgetHeldCommentsInMemory, heldComments, keepHeldComment, settleHeldComment, type HeldComment } from './heldComments';
import { newPageForTests } from './pageAlive';
import { commentBoxDrafts, draftWriting, joinWords, spendCommentDraft, type DraftMark } from '@plannotator/ui/utils/commentDraftStore';
import './boxDraftsReload';
import { markSavedHere } from './fileSavedHere';
import type { FileCommentDraft } from './fileCommentDrafts';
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

const SPOT = 'plan:inbox-file:att_01KTABKEPT\u0000current:spot';
const BOXES = 'plannotator-inbox-box-drafts';
const mark = (id: string, over: string[] = [], change = 1): DraftMark => ({ ids: [`${id}.${change}`], over: over.map((one) => `${one}.1`) });
const comment = (text: string, made?: DraftMark, box = SPOT): FileCommentDraft => ({ kind: 'comment', annotation: { id: `${box}${text}`, type: 'COMMENT', originalText: 'spot', text } as unknown as Annotation, box, mark: made });
const boxCopy = (text: string, made: DraftMark, box = SPOT) => writeKept(BOXES, JSON.stringify({ boxes: [[box, { text, images: [], mark: made }]], marks: [] }));
const texts = () => peekFileDrafts(FILE).map((one) => (one.kind === 'comment' ? one.annotation.text : one.kind === 'edit' ? one.text : ''));

test.skipIf(!hasDom)("words sent, also once changed, go from both of a closed tab's copies, whichever tab has them; other words that read the same stay", async () => {
  for (const changed of [false, true]) {
    const [id, same] = [`theirs${changed}`, `same${changed}`];
    keepFileDrafts(FILE, [comment('theirs', mark(id)), comment('theirs', mark(same), `${SPOT} two`)], 'sha');
    boxCopy('theirs', mark(id));
    newTab(true);
    // The file is open here: only the box's copy comes.
    takeFileDrafts(FILE);
    await takeClosedTabs();
    expect(commentBoxDrafts.get(SPOT)?.mark?.ids).toEqual([`${id}.1`]);
    spendCommentDraft(SPOT, changed ? mark('now', [id]) : mark(id));
    newTab(true);
    await takeClosedTabs();
    expect(texts()).toEqual(['theirs']);
    expect(peekFileDrafts(FILE)[0]).toMatchObject({ mark: { ids: [`${same}.1`] } });
    expect(commentBoxDrafts.get(SPOT)).toBeUndefined();
    clearFileDrafts();
    clearKept('');
  }
});

test.skipIf(!hasDom)("words added in a tab after another sent, or changed, what it had taken from it are kept", async () => {
  spendCommentDraft(SPOT, mark('asleep'));
  keepFileDrafts(FILE, [comment('Move the button, and more', mark('asleep', [], 2))], 'sha');
  expect(texts()).toEqual(['Move the button, and more']);
  newTab(true);
  keepFileDrafts(FILE, [comment('Move this button', mark('other', ['asleep']))], 'sha');
  await takeClosedTabs();
  expect(texts()).toEqual(['Move this button\n\nMove the button, and more']);
});

test('an id is of one text: each change in a box has the next', () => {
  const now = draftWriting({ text: 'theirs', images: [], mark: mark('theirs') });
  const at = (text: string) => now({ text, images: [] });
  expect(at('theirs')).toEqual(mark('theirs'));
  const [one, again, two] = [at('theirs a'), at('theirs a'), at('theirs ab')];
  expect(again).toEqual(one);
  expect(two.ids).not.toEqual(one.ids);
  expect(two.over).toEqual(['theirs.1']);
});

test.skipIf(!hasDom)("an open file is given a closed tab's words once, without those sent; what it refuses is there once it closes", async () => {
  for (const takes of [true, false]) {
    spendCommentDraft(SPOT, mark(`gone${takes}`));
    keepFileDrafts(FILE, [comment('sent', mark(`gone${takes}`)), comment('theirs', mark(`late${takes}`), `${SPOT} two`)], 'sha');
    newTab(true);
    takeFileDrafts(FILE);
    const given: FileCommentDraft[][] = [];
    const stop = onLateDrafts(FILE, (drafts) => (given.push(drafts), takes));
    await takeClosedTabs();
    if (takes) await takeClosedTabs();
    expect(given.map((drafts) => drafts.map((one) => one.kind === 'comment' && one.annotation.text))).toEqual([['theirs']]);
    stop();
    await takeClosedTabs();
    expect(texts()).toEqual(takes ? [] : ['theirs']);
    newTab(true);
    clearKept('');
  }
});

test.skipIf(!hasDom)('words changed after they came from a closed tab are not joined with their old wording', async () => {
  keepFileDrafts(FILE, [comment('Move the buton', mark('old'))], 'sha');
  newTab(true);
  keepFileDrafts(FILE, [comment('Move the button', mark('new', ['old']))], 'sha');
  await takeClosedTabs();
  expect(texts()).toEqual(['Move the button']);
});

test.skipIf(!hasDom)("what two tabs left on one thing is one draft with both's words; on another thing, or another version, its own", async () => {
  keepFileDrafts(FILE, [comment('Second tab', mark('b')), comment('elsewhere', mark('c'), `${SPOT} two`), { kind: 'edit', id: 'saved', text: 'their edit' }], 'sha');
  newTab(true);
  keepFileDrafts(FILE, [comment('First tab more', mark('a')), { kind: 'edit', id: 'saved', text: 'my edit' }], 'sha');
  await takeClosedTabs();
  await takeClosedTabs();
  const both = ['First tab more\n\nSecond tab', 'my edit\n\ntheir edit', 'elsewhere'];
  expect(texts()).toEqual(both);
  keepFileDrafts(FILE, [...peekFileDrafts(FILE), { ...comment('older', mark('d')), sha: 'other' }], 'sha');
  expect(texts()).toEqual([...both, 'older']);
});

test('joining two comments loses no line they share: only one that is whole in the other is not repeated', () => {
  const [a, b] = ['Name:\n\nYes\n\nColor:\n\nNo', 'Size:\n\nNo\n\nPlace:\n\nYes'];
  expect(joinWords(a, b)).toBe(`${a}\n\n${b}`);
  const [c, d] = ['Do this:\n\n```\na()\n\nend()\n```', 'Or this:\n\n```\nb()\n\nend()\n```'];
  expect(joinWords(c, d)).toBe(`${c}\n\n${d}`);
  expect(joinWords(a, 'Yes\n\nColor:')).toBe(a);
});

test.skipIf(!hasDom)("a comment sent spends the same words waiting on its thing, and never another tab's other words there", () => {
  const waiting = { current: [comment('sent'), comment('another thought')] };
  markSavedHere({ id: 'new', type: 'COMMENT', originalText: 'spot', text: 'sent' } as unknown as Annotation, { current: [] }, waiting, { current: [] });
  expect(waiting.current.map((one) => one.kind === 'comment' && one.annotation.text)).toEqual(['another thought']);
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
