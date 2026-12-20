/**
 * The thread a page loaded with (loadLook.ts): its opening look waits for the person. What regresses: a restored or
 * addressed thread counted as read the moment it opened; a look that never comes after the person acts in it or
 * keeps it on screen; time counted while the page is hidden; a thread left before either still read; a thread the
 * person opens later held as if it had loaded with the page.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createLoadLook } from './loadLook';

const hasDom = typeof document !== 'undefined';
const SHOWN = 300;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const made: ReturnType<typeof createLoadLook>[] = [];
const panes: HTMLElement[] = [];
/** The thread in the address, as the window reads it. */
let address: string | null = null;

function world(thread = 'thr_a', shownMs = SHOWN) {
  address = thread;
  const loads = createLoadLook({ shownMs, route: () => address });
  made.push(loads);
  const looks: string[] = [];
  const sights: number[] = [];
  const open = (id: string) => loads.open(id, () => void looks.push(id), (through) => void sights.push(through));
  return { loads, looks, sights, open };
}

function pane(threadId: string): HTMLElement {
  const section = document.createElement('section');
  section.className = 'ib-pane';
  section.setAttribute('data-thread-id', threadId);
  section.innerHTML = '<div class="body"><textarea></textarea></div>';
  document.body.appendChild(section);
  panes.push(section);
  return section;
}

function visibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

async function moveTo(thread: string) {
  address = thread;
  window.dispatchEvent(new Event('hashchange'));
  await wait(0);
}

afterEach(() => {
  for (const one of made.splice(0)) one.dispose();
  for (const el of panes.splice(0)) el.remove();
  visibility('visible');
  address = null;
});

describe.skipIf(!hasDom)('the thread the page loaded with', () => {
  test('is not read for opening; a click, a key or a wheel in its pane reads it at once', async () => {
    for (const input of ['pointerdown', 'click', 'keydown', 'wheel'] as const) {
      const w = world('thr_a', 60_000);
      const el = pane('thr_a');
      w.open('thr_a');
      expect(w.looks).toEqual([]);
      // Outside the thread (the list, say) is not acting in it.
      document.body.dispatchEvent(new Event(input, { bubbles: true }));
      await wait(300);
      expect(w.looks).toEqual([]);
      el.querySelector('textarea')!.dispatchEvent(new Event(input, { bubbles: true }));
      await wait(300);
      expect(w.looks).toEqual(['thr_a']);
      made.pop()!.dispose();
      el.remove();
    }
  });

  test('a press inside it that takes the person away (its close, Escape, a link) leaves it new', async () => {
    const w = world('thr_a', 60_000);
    const el = pane('thr_a');
    w.open('thr_a');
    el.dispatchEvent(new Event('keydown', { bubbles: true }));
    address = null;
    window.dispatchEvent(new Event('hashchange'));
    await wait(300);
    expect(w.looks).toEqual([]);
    expect(w.loads.waiting('thr_a')).toBe(false);
  });

  test('is read once the page has been shown with it for the time, counted only while shown', async () => {
    const w = world();
    pane('thr_a');
    w.open('thr_a');
    await wait(SHOWN / 2);
    visibility('hidden');
    await wait(SHOWN);
    expect(w.looks).toEqual([]);
    visibility('visible');
    await wait(SHOWN / 4);
    expect(w.looks).toEqual([]);
    await wait(SHOWN / 2);
    expect(w.looks).toEqual(['thr_a']);
  });

  test('the two loads, then another thread before the time: never read', async () => {
    const first = world();
    first.open('thr_a');
    await wait(SHOWN * 0.2);
    made.pop()!.dispose();
    const second = world();
    second.open('thr_a');
    await wait(SHOWN * 0.5);
    await moveTo('thr_b');
    second.open('thr_b');
    await wait(SHOWN);
    expect(first.looks).toEqual([]);
    expect(second.looks).toEqual(['thr_b']);
  });

  test('a message seen on sight meanwhile starts the time again and joins the look', async () => {
    const w = world();
    w.open('thr_a');
    await wait(SHOWN * 0.7);
    expect(w.loads.held('thr_a', 7)).toBe(true);
    await wait(SHOWN * 0.7);
    expect(w.looks).toEqual([]);
    await wait(SHOWN * 0.5);
    expect(w.looks).toEqual(['thr_a']);
    expect(w.sights).toEqual([7]);
    expect(w.loads.held('thr_a', 9)).toBe(false);
  });

  test('a thread opened after the page moved is read at once, as before', async () => {
    const w = world();
    await moveTo('thr_b');
    w.open('thr_b');
    expect(w.looks).toEqual(['thr_b']);
    await moveTo('thr_a');
    w.open('thr_a');
    expect(w.looks).toEqual(['thr_b', 'thr_a']);
  });
});
