/**
 * The reply box takes the keyboard at once and again on the next frame. Let go of in between (R, then Escape at once),
 * it stays let go; a box drawn only by then, or one whose focus a closing menu took, still gets it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { focusReplyEnd } = (hasDom ? await import('./replyCaret') : {}) as typeof import('./replyCaret');
const frame = () => new Promise((done) => requestAnimationFrame(() => done(null)));
const add = <K extends 'textarea' | 'button'>(tag: K) => document.body.appendChild(document.createElement(tag));

afterEach(() => { if (hasDom) document.body.replaceChildren(); });

test.skipIf(!hasDom)('Escape before the next frame: the box does not take the keyboard back', async () => {
  const box = add('textarea');
  focusReplyEnd({ current: box });
  expect(document.activeElement).toBe(box);
  box.blur();
  await frame();
  expect(document.activeElement).toBe(document.body);
});

test.skipIf(!hasDom)('a box drawn by the next frame gets the keyboard, and one a closing menu took it from gets it back', async () => {
  const ref: { current: HTMLTextAreaElement | null } = { current: null };
  focusReplyEnd(ref);
  ref.current = add('textarea');
  await frame();
  expect(document.activeElement).toBe(ref.current);
  focusReplyEnd(ref);
  add('button').focus();
  await frame();
  expect(document.activeElement).toBe(ref.current);
});
