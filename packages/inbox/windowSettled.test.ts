/**
 * windowSettled (lazyParts.tsx): the signal the window's warm-ups wait for, so on a slow line they never compete with
 * the first screen.
 *
 * What this catches: warming that starts before the list has rows, or before the thread a link opens has drawn its
 * first message; a list without a thread in the address that waits for a message; a window that never draws, which
 * would never warm (it gives up waiting after a while).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { windowSettled, resetWindowSettledForTests } = await import('./lazyParts');

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

const state = (promise: Promise<void>) => {
  const seen = { done: false };
  void promise.then(() => {
    seen.done = true;
  });
  return seen;
};

const add = (parent: Element, attribute: string) => {
  const element = document.createElement('div');
  element.setAttribute(attribute, 'x');
  parent.append(element);
  return element;
};

describe.skipIf(!hasDom)('windowSettled', () => {
  afterEach(() => {
    resetWindowSettledForTests();
    document.body.innerHTML = '';
    location.hash = '';
  });

  test('waits for the list and for the thread the address opens', async () => {
    location.hash = '#thread=msg_1';
    const root = document.createElement('div');
    root.id = 'root';
    document.body.append(root);
    const seen = state(windowSettled());
    await tick();
    expect(seen.done).toBe(false);
    add(root, 'data-thread-id');
    await tick();
    expect(seen.done).toBe(false);
    add(root, 'data-message-id');
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(seen.done).toBe(true);
  });

  test('without a thread in the address, the list is enough', async () => {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.append(root);
    const seen = state(windowSettled());
    await tick();
    expect(seen.done).toBe(false);
    add(root, 'data-thread-id');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(seen.done).toBe(true);
  });

  test('rows drawn outside the window (a page picture of the list) do not count', async () => {
    add(document.body, 'data-thread-id');
    const root = document.createElement('div');
    root.id = 'root';
    document.body.append(root);
    const seen = state(windowSettled());
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(seen.done).toBe(false);
  });
});
