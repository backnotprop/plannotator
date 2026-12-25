/**
 * Messages far above the view put away their content (putAway.ts), on a small layout: every message as tall as its
 * content says, or as its pinned height. DOM-gated: DOM_TESTS=1. Real browsers and real scrolling: not covered here.
 */
import { expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { AWAY_AFTER_MS, AWAY_BATCH, KEEP_NEWEST } from './putAway';
import { awayCount, draw, isAway, layOutByHand, leaveAlone, pass, patch, readAtEnd, row, rows, TALL, tellFar, thread, topOf, w } from './putAway.fixtures';

layOutByHand();
const dom = test.skipIf(typeof document === 'undefined');
dom('puts away what is far above and untouched, moves nothing, and leaves one light node with the words', async () => {
  await thread(80);
  await readAtEnd();
  const before = rows().map((el) => el.getBoundingClientRect().top);
  const at = w.scrollTop;
  await pass(AWAY_AFTER_MS - 100);
  expect(awayCount()).toBe(0);
  await pass(5000);
  // 5 messages in view, 15 more within three views: the first 60 are w.far.
  expect(rows().map((_, i) => i).filter(isAway)).toEqual(Array.from({ length: 60 }, (_, i) => i));
  expect(rows().map((el) => el.getBoundingClientRect().top)).toEqual(before);
  expect(w.scrollTop).toBe(at);
  expect(row(3).querySelectorAll('*').length).toBe(1);
  expect(row(3).textContent).toContain('Agent, 9:03');
  expect(row(3).textContent).toContain('Words of message 3');
});

dom('a margin that sticks out of a message is kept, going and coming back', async () => {
  w.margin = 12;
  await thread(80);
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
  await thread(40);
  for (let i = 0; i < 40; i++) w.heights[`m${i}`] = 2000;
  await readAtEnd();
  await leaveAlone();
  expect(isAway(40 - KEEP_NEWEST - 1)).toBe(true);
  expect(rows().slice(-KEEP_NEWEST).some((el) => el.querySelector('[data-put-away]'))).toBe(false);
});

const STAYING: [string, (i: number) => ReactNode][] = [
  ['an open question', () => <div data-question-key="q1" />],
  ['an action item', () => <div data-action-card="a1" />],
  ['a run card', () => <div data-run-card="r1" />],
  ['a secret card', () => <div data-secret-card="s1" />],
  ['a video', () => <video />],
  ['a sound', () => <audio />],
  ['an embedded page', () => <iframe title="page" />],
  ['a comment box', () => <textarea defaultValue="half a comment" />],
  ['an editable field', () => <div contentEditable suppressContentEditableWarning />],
  ['a diagram', () => <div data-diagram-block="" />],
  ['details opened', () => <details open />],
  ['an open menu', () => <button type="button" data-popup-open="" />],
  ['a coordinator’s card under it', () => <div data-co-under="m2" />],
];
for (const [what, part] of STAYING) {
  dom(`never puts away a message with ${what}`, async () => {
    await thread(60, (i) => (i === 2 ? part(i) : null));
    await readAtEnd();
    await leaveAlone();
    expect([isAway(1), isAway(2), isAway(3)]).toEqual([true, false, true]);
  });
}

dom('never puts away one clicked, typed in, holding the focus or selected, one being sent, nor one not seen', async () => {
  await thread(60, () => null, (i) => (i === 6 ? { 'data-arrival': '' } : i === 7 ? { 'data-arrival': '', 'data-sighted': '' } : i === 8 ? { 'data-sending': '' } : {}));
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
  await thread(80);
  await tellFar();
  await leaveAlone();
  expect(awayCount()).toBe(0);
});

dom('each message has its own five minutes: one read again meanwhile starts over', async () => {
  await thread(60);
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
  await thread(60);
  await readAtEnd();
  row(2).dispatchEvent(new Event('pointerdown', { bubbles: true }));
  await leaveAlone();
  expect(isAway(2)).toBe(true);
});

dom('scrolled back, a message is drawn at its height and the place holds when its own height has changed', async () => {
  await thread(80);
  await readAtEnd();
  await leaveAlone();
  w.heights.m50 = 160;
  w.scrollTop = 58 * TALL;
  await act(async () => w.body.dispatchEvent(new Event('scroll')));
  await tellFar();
  expect(isAway(50)).toBe(false);
  const reading = topOf(58);
  expect(row(50).style.height).toBe(`${TALL}px`);
  await act(async () => w.body.dispatchEvent(new Event('scroll')));
  await pass(100);
  expect(row(50).style.height).toBe(`${TALL}px`);
  await pass(400);
  expect(row(50).style.height).toBe('');
  expect(topOf(58)).toBeCloseTo(reading, 5);
});

dom('no height is let go while a finger is down', async () => {
  await thread(80);
  await readAtEnd();
  await leaveAlone();
  const finger = (type: string, count: number) => w.body.dispatchEvent(Object.assign(new Event(type), { touches: { length: count } }));
  finger('touchstart', 1);
  await act(async () => void w.arms.back('m30'));
  await pass(2000);
  expect(row(30).style.height).not.toBe('');
  finger('touchend', 0);
  await pass(400);
  expect(row(30).style.height).toBe('');
});

dom('a jump draws the message and what will be in view with it, at once', async () => {
  await thread(120);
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
  await thread(120);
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
    if (awayCount() > 0) expect(row(0).style.height).not.toBe('');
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
  await thread(100);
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

dom('another width brings them back; printing brings all back at once, at their own height', async () => {
  await thread(80);
  await readAtEnd();
  await leaveAlone();
  w.width = 500;
  await act(async () => w.resize!());
  await pass(1000);
  expect(awayCount()).toBe(0);
  await leaveAlone();
  expect(awayCount()).toBeGreaterThan(0);
  await act(async () => void window.dispatchEvent(new Event('beforeprint')));
  expect(awayCount()).toBe(0);
  expect(rows().some((el) => el.style.height !== '')).toBe(false);
});

dom('a message drawn as something else (folded) is let go of, with no height left on it', async () => {
  await thread(60);
  await readAtEnd();
  await leaveAlone();
  expect(isAway(2)).toBe(true);
  await draw(60, () => null, () => ({}), false);
  await pass(500);
  expect(awayCount()).toBe(0);
  expect(row(2).style.height).toBe('');
});
