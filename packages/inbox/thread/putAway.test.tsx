/**
 * Messages far above the view put away their content (putAway.ts), on a small layout: every message as tall as its
 * content says, or as its pinned height. DOM-gated: DOM_TESTS=1. Real browsers and real scrolling: not covered here.
 */
import { expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { moveMessageFocus } from './helpers';
import { AWAY_AFTER_MS, AWAY_BATCH, KEEP_NEWEST } from './putAway';
import { awayCount, draw, isAway, layOutByHand, leaveAlone, pass, patch, readAtEnd, row, rows, TALL, tellFar, thread, topOf, VIEW, w } from './putAway.fixtures';

layOutByHand();
const dom = test.skipIf(typeof document === 'undefined');
const COUNT = 80;
dom('puts away what is far above and untouched, moves nothing, and leaves one light node with the words', async () => {
  await thread(COUNT);
  await readAtEnd();
  const before = rows().map((el) => el.getBoundingClientRect().top);
  const at = w.scrollTop;
  await pass(AWAY_AFTER_MS - 100);
  expect(awayCount()).toBe(0);
  await pass(5000);
  // 5 messages in view, 15 more within three views: all but those 20 are far.
  expect(rows().map((_, i) => i).filter(isAway)).toEqual(Array.from({ length: COUNT - 20 }, (_, i) => i));
  expect(rows().map((el) => el.getBoundingClientRect().top)).toEqual(before);
  expect(w.scrollTop).toBe(at);
  expect(row(3).querySelectorAll('*').length).toBe(1);
  expect(row(3).textContent).toContain('Agent, 9:03');
  expect(row(3).textContent).toContain('Words of message 3');
});

dom('a margin that sticks out of a message is kept, going and coming back', async () => {
  w.margin = 12;
  await thread(COUNT);
  await readAtEnd();
  const before = rows().map((el) => el.getBoundingClientRect().top);
  await leaveAlone();
  expect(isAway(3)).toBe(true);
  rows().forEach((el, i) => expect(el.getBoundingClientRect().top).toBeCloseTo(before[i]!, 5));
  await act(async () => void w.arms.back('m30'));
  await pass(1000);
  rows().forEach((el, i) => expect(el.getBoundingClientRect().top).toBeCloseTo(before[i]!, 5));
});

dom('the newest messages stay, however tall the ones above', async () => {
  await thread(COUNT);
  for (let i = 0; i < COUNT; i++) w.heights[`m${i}`] = 2000;
  await readAtEnd();
  await leaveAlone();
  expect(isAway(COUNT - KEEP_NEWEST - 1)).toBe(true);
  expect(rows().slice(-KEEP_NEWEST).some((el) => el.querySelector('[data-put-away]'))).toBe(false);
});

dom('scrolling up: far off, the two nearest small ones after each paint; within one screen, at once', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  expect(isAway(59)).toBe(true);
  const scrollTo = async (top: number) => {
    w.body.scrollTop = top;
    await act(async () => void w.body.dispatchEvent(new Event('scroll')));
  };
  const away = () => [55, 56, 57, 58, 59].filter(isAway);
  const at = 60 * TALL + 1.5 * VIEW;
  await scrollTo(at);
  await tellFar();
  expect(away()).toEqual([55, 56, 57, 58, 59]);
  await scrollTo(at - 0.9 * VIEW);
  expect(away()).toEqual([55, 56, 57]);
  await pass(1);
  expect(away()).toEqual([55]);
  await pass(1000);
  expect(away()).toEqual([]);
  await scrollTo(52 * TALL);
  await tellFar();
  await pass(1000);
  expect(isAway(41)).toBe(false);
  expect(isAway(20)).toBe(true);
});

const STAYING: [string, (i: number) => ReactNode][] = [
  ['an open question', () => <div data-question-key="q1" />],
  ['an action item', () => <div data-action-card="a1" />],
  ['a run card', () => <div data-run-card="r1" />],
  ['a secret card', () => <div data-secret-card="s1" />],
  ['a video', () => <video />],
  ['a sound', () => <audio />],
  ['an embedded page', () => <iframe title="page" />],
  ['a comment open on its words, its box elsewhere', () => <article data-comment-open="" />],
  ['a comment box', () => <textarea defaultValue="half a comment" />],
  ['an editable field', () => <div contentEditable suppressContentEditableWarning />],
  ['a diagram', () => <div data-diagram-block="" />],
  ['details opened', () => <details open />],
  ['an open menu', () => <button type="button" data-popup-open="" />],
  ['a picture whose size nobody recorded', () => <img data-ib-unsized="" alt="" />],
  ['a coordinator’s card under it', () => <div data-co-under="m2" />],
];
for (const [what, part] of STAYING) {
  dom(`never puts away a message with ${what}`, async () => {
    await thread(COUNT, (i) => (i === 2 ? part(i) : null));
    await readAtEnd();
    await leaveAlone();
    expect([isAway(1), isAway(2), isAway(3)]).toEqual([true, false, true]);
  });
}

dom('never puts away one clicked, typed in, holding the focus or selected, one being sent, nor one not seen', async () => {
  await thread(COUNT, () => null, (i) => (i === 6 ? { 'data-arrival': '' } : i === 7 ? { 'data-arrival': '', 'data-sighted': '' } : i === 8 ? { 'data-sending': '' } : {}));
  await readAtEnd();
  await act(async () => {
    row(2).querySelector('p')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    row(3).querySelector('p')!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    row(4).querySelector('button')!.focus();
  });
  w.selected = (el) => el === row(5);
  await leaveAlone();
  expect([1, 2, 3, 4, 5, 6, 7, 8, 9].filter(isAway)).toEqual([1, 7, 9]);
});

dom('nothing below the reader is put away', async () => {
  await thread(COUNT);
  await tellFar();
  await leaveAlone();
  expect(awayCount()).toBe(0);
});

dom('each message has its own five minutes: one read again meanwhile starts over', async () => {
  await thread(COUNT);
  await readAtEnd();
  await pass(AWAY_AFTER_MS - 60_000);
  await act(async () => {
    w.far!([{ target: row(2), isIntersecting: true }]);
    w.far!([{ target: row(2), isIntersecting: false }]);
  });
  await pass(65_000);
  expect([1, 2, 3].map(isAway)).toEqual([true, false, true]);
  await pass(AWAY_AFTER_MS);
  expect(isAway(2)).toBe(true);
});

dom('a finger that only scrolls the thread touches no message', async () => {
  await thread(COUNT);
  await readAtEnd();
  row(2).dispatchEvent(new Event('pointerdown', { bubbles: true }));
  await leaveAlone();
  expect(isAway(2)).toBe(true);
});

dom('a message that changed while away is drawn at its own height at once, and the reader’s place holds', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  expect(isAway(50)).toBe(true);
  w.heights.m50 = 160;
  w.scrollTop = 58 * TALL;
  const reading = topOf(58);
  await act(async () => w.body.dispatchEvent(new Event('scroll')));
  await tellFar();
  await pass(100);
  expect(isAway(50)).toBe(false);
  expect(row(50).style.height).toBe('');
  expect(topOf(58)).toBeCloseTo(reading, 5);
});

dom('another text size draws every message again, none left at its old height', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  for (let i = 0; i < COUNT; i++) w.heights[`m${i}`] = 130;
  const reading = topOf(COUNT - 1);
  await act(async () => w.arms.refit());
  for (let i = 0; i < 100 && awayCount() > 0; i++) {
    await pass(1);
    expect(rows().filter((el) => el.style.height !== '').length).toBe(awayCount());
  }
  expect(awayCount()).toBe(0);
  expect(topOf(COUNT - 1)).toBeCloseTo(reading, 5);
});

dom('Shift+K and Shift+J step onto the next message, also one put away', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  const draw = (id: string) => flushSync(() => void w.arms.back(id));
  const at = () => document.activeElement?.closest<HTMLElement>('[data-message-article]')?.dataset.messageArticle;
  const near = COUNT - 21;
  expect([near, near + 1].map(isAway)).toEqual([true, false]);
  row(near + 1).querySelector('button')!.focus();
  await act(async () => moveMessageFocus(w.body, -1, draw));
  expect(at()).toBe(`m${near}`);
  row(0).tabIndex = -1;
  await act(async () => void w.arms.back('m0'));
  row(0).querySelector('button')!.focus();
  for (let i = 1; i < 12; i++) {
    await act(async () => moveMessageFocus(w.body, 1, draw));
    expect(at()).toBe(`m${i}`);
  }
});

dom('a message with a part scrolled inside it stays; the thread’s own scroll keeps none', async () => {
  await thread(COUNT, (i) => (i === 2 ? <pre>wide</pre> : null));
  await readAtEnd();
  row(2).querySelector('pre')!.dispatchEvent(new Event('scroll'));
  await leaveAlone();
  expect([1, 2, 3].map(isAway)).toEqual([true, false, true]);
});

dom('a thread of fewer open messages than the limit puts nothing away', async () => {
  await thread(60, undefined, undefined, true, 61);
  await readAtEnd();
  await leaveAlone();
  expect(awayCount()).toBe(0);
});

dom('a jump draws the message and what will be in view with it, at once', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  let was = false;
  await act(async () => void (was = w.arms.back('m30')));
  expect(was).toBe(true);
  expect([25, 30, 35].map(isAway)).toEqual([false, false, false]);
  expect(isAway(0)).toBe(true);
  expect(w.arms.back('m30')).toBe(false);
});

dom('a leap of the scroll draws what it lands on in the same event', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  w.scrollTop = 0;
  await act(async () => w.body.dispatchEvent(new Event('scroll')));
  expect([0, 1, 2, 3, 4].some(isAway)).toBe(false);
});

dom('Select all brings everything back in batches, none in the key’s own task, with no idle moment', async () => {
  const count = 300;
  await thread(count);
  await readAtEnd();
  await leaveAlone();
  await pass(1000);
  const put = awayCount();
  expect(put).toBeGreaterThan(count - 40);
  const top = topOf(count - 3);
  patch(globalThis, 'requestIdleCallback', () => 0);
  w.selected = () => true;
  let most = 0;
  let left = put;
  await act(async () => document.dispatchEvent(new Event('selectionchange')));
  expect(awayCount()).toBe(put);
  for (let i = 0; i < 1000 && awayCount() > 0; i += 1) {
    await pass(1);
    most = Math.max(most, left - awayCount());
    left = awayCount();
  }
  expect(awayCount()).toBe(0);
  expect(most).toBeLessThanOrEqual(AWAY_BATCH);
  await pass(1000);
  expect(rows().some((el) => el.style.height !== '')).toBe(false);
  expect(topOf(count - 3)).toBeCloseTo(top, 5);
});

dom('a copy pressed right after Select all has every selected message back before the browser reads it', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  expect(isAway(2)).toBe(true);
  w.selected = (el) => el !== row(1);
  await act(async () => {
    document.dispatchEvent(new Event('selectionchange'));
    let left = -1;
    document.addEventListener('copy', () => (left = awayCount()), { once: true });
    document.dispatchEvent(new Event('copy', { bubbles: true }));
    expect(left).toBe(1);
  });
  expect(isAway(1)).toBe(true);
});

dom('a copy pressed while Select all still brings messages back has them all too', async () => {
  const count = 300;
  await thread(count);
  await readAtEnd();
  await leaveAlone();
  await pass(1000);
  const put = awayCount();
  w.selected = () => true;
  await act(async () => document.dispatchEvent(new Event('selectionchange')));
  for (let i = 0; i < 100 && awayCount() === put; i += 1) await pass(1);
  expect(awayCount()).toBeLessThan(put);
  expect(awayCount()).toBeGreaterThan(AWAY_BATCH);
  let left = -1;
  document.addEventListener('copy', () => (left = awayCount()), { once: true });
  await act(async () => void document.dispatchEvent(new Event('copy', { bubbles: true })));
  expect(left).toBe(0);
});

dom('another width brings them back; printing brings all back at once, but not in a thread off the screen', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  w.width = 500;
  await act(async () => w.resize!());
  await pass(1000);
  expect(awayCount()).toBe(0);
  await leaveAlone();
  expect(awayCount()).toBeGreaterThan(0);
  Object.defineProperty(w.body, 'clientHeight', { configurable: true, get: () => 0 });
  const kept = awayCount();
  await act(async () => void window.dispatchEvent(new Event('beforeprint')));
  expect(awayCount()).toBe(kept);
  Object.defineProperty(w.body, 'clientHeight', { configurable: true, get: () => VIEW });
  await act(async () => void window.dispatchEvent(new Event('beforeprint')));
  expect(awayCount()).toBe(0);
  expect(rows().some((el) => el.style.height !== '')).toBe(false);
});

dom('a message drawn as something else (folded) is let go of, with no height left on it', async () => {
  await thread(COUNT);
  await readAtEnd();
  await leaveAlone();
  expect(isAway(2)).toBe(true);
  await draw(COUNT, () => null, () => ({}), false);
  await pass(500);
  expect(awayCount()).toBe(0);
  expect(row(2).style.height).toBe('');
});
