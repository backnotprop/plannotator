/** Put-away messages come back a few at a time as the reader nears them (drawNear.ts). DOM-gated: DOM_TESTS=1. */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { isAway, layOutByHand, leaveAlone, pass, readAtEnd, TALL, tellFar, thread, VIEW, w } from './putAway.fixtures';

layOutByHand();
const dom = test.skipIf(typeof document === 'undefined');
const COUNT = 80;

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
