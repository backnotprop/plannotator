/**
 * The window's toasts: their words and what they stand clear of (pure, always run), and under DOM_TESTS=1 (happy-dom,
 * from tests/dom-test-list.txt) their shape, actions, swipe and stack. When one comes and goes: app/windowToast.test.ts;
 * how it looks: tests/e2e/inbox-toast-fit.spec.ts.
 */
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { markReadToast } from './markRead';
import { expectFocusOn } from '../../tests/helpers/focus';
import { InboxToast, splitFirst, toastShape, toastSpeech, type InboxToastModel } from './components/Toast';
import { floorOver, toastFloor } from './toastFloor';
import { setKeyHints } from './shortcuts/prefs';
import { toastWindow } from './toastWindow.fixtures';

const hasDom = typeof document !== 'undefined';

type Before = Parameters<typeof markReadToast>[0];
const author = { kind: 'agent', name: 'Claude Code', host: 'claude-code' } as InboxListRow['author'];
const questions = (over: Partial<InboxListRow['questions']> = {}) => ({ open: 1, picked: 0, stopped: false, holds_up: [], prompt: null, ...over }) as unknown as InboxListRow['questions'];
const row = (over: Partial<Before> = {}): Before => ({ subject: 'Invoice list layout', author, questions: questions(), resolved_at: null, ...over });

describe('markReadToast: the approved words', () => {
  test('the open thread: Marked read (Read on a phone), and where an archived one goes', () => {
    expect(markReadToast(row(), 'open')).toEqual({ lead: 'Marked read', phoneLead: 'Read', name: 'Invoice list layout', warn: false });
    expect(markReadToast(row({ resolved_at: '2026-10-14T00:00:00Z' }), 'open')).toEqual({ lead: 'Marked read', phoneLead: 'Read', detail: 'Goes back to Archived', warn: false });
  });

  test('a row while another thread is open: the subject, never words that read as the open thread', () => {
    expect(markReadToast(row(), 'held')).toEqual({ lead: 'Marked read', phoneLead: 'Read', name: 'Invoice list layout', warn: false });
    expect(markReadToast(row({ resolved_at: '2026-10-14T00:00:00Z' }), 'held')).toEqual({ lead: 'Marked read', phoneLead: 'Read', name: 'Invoice list layout', warn: false });
    // Still a warning (its icon and Reply), named by its subject.
    expect(markReadToast(row({ questions: questions({ stopped: true }) }), 'held')).toEqual({ lead: 'Marked read', phoneLead: 'Read', name: 'Invoice list layout', warn: true });
  });

  test('a long agent name is cut to 40 in the toast, and said whole', () => {
    const long = { ...author, name: 'Claude Code (worktree agent-a0316994da8440ab5)' } as InboxListRow['author'];
    expect(markReadToast(row({ author: long, questions: questions({ stopped: true }) }), 'open')).toEqual({
      lead: 'Marked read',
      phoneLead: 'Read',
      detail: 'Claude Code (worktree agent-a0316994da8… was stopped',
      warn: true,
      speech: 'Marked read. Claude Code (worktree agent-a0316994da8440ab5) was stopped.',
    });
  });

  test('an agent stopped or held up on it: a warning, in the open thread or from a row', () => {
    for (const place of ['open'] as const) {
      expect(markReadToast(row({ questions: questions({ stopped: true }) }), place)).toEqual({ lead: 'Marked read', phoneLead: 'Read', detail: 'Claude Code was stopped', warn: true });
      const held = markReadToast(row({ questions: questions({ holds_up: ['the deploy', 'the release'] }) }), place);
      expect(held).toEqual({ lead: 'Marked read', phoneLead: 'Read', detail: 'Held up 2 things', warn: true });
    }
  });
});

test('toastSpeech: the live region reads the lead and the detail as sentences, and says how to undo', () => {
  expect(toastSpeech({ lead: 'Marked read', detail: 'Goes back to Archived' })).toBe('Marked read. Goes back to Archived.');
  expect(toastSpeech({ lead: 'Marked read', name: 'Invoice list layout' })).toBe('Marked read. “Invoice list layout”');
  expect(toastSpeech({ lead: 'Archived' })).toBe('Archived.');
  // An error's own message keeps its punctuation.
  expect(toastSpeech({ lead: 'The thread did not change.' })).toBe('The thread did not change.');
  const undo = () => {};
  expect(toastSpeech({ lead: 'Marked read', detail: 'Goes back to Archived', onUndo: undo })).toBe('Marked read. Goes back to Archived. Press Z to undo.');
  expect(toastSpeech({ lead: 'Archived', onUndo: undo }, true)).toBe('Archived. Undo is available.');
  expect(toastSpeech({ lead: 'Closed 2', onUndo: undo, noKey: true })).toBe('Closed 2. Undo is available.');
  expect(toastSpeech({ lead: 'Sent to Pi', action: { label: 'Take back', back: true, onPress: undo } })).toBe('Sent to Pi. Press Z to take back.');
  expect(toastSpeech({ lead: 'Draft saved', action: { label: 'Reopen', onPress: undo } })).toBe('Draft saved.');
  // A toast kept short for one line can say more to a screen reader.
  expect(toastSpeech({ lead: 'Sent to Pi', name: 'in ledger', speech: 'Sent to Pi in ledger. It takes it as its next turn.' })).toBe('Sent to Pi in ledger. It takes it as its next turn.');
});

let root: Root | null = null;
let host: HTMLElement | null = null;
const realMatchMedia = hasDom ? window.matchMedia : undefined;

/** The window as a phone: a narrow one (the phone layout), and with `touch` a touch screen with no hover. */
function phoneWindow(touch: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width: 767px') || (touch && query.includes('pointer: coarse')),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  if (hasDom) setKeyHints(false);
  if (hasDom) window.matchMedia = realMatchMedia!;
  if (hasDom) delete (document.documentElement as { clientWidth?: number }).clientWidth;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

/** A fixed box for an element (happy-dom lays nothing out). */
function boxAt(el: Element, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
}

function show(toast: Omit<InboxToastModel, 'id'>, phone = false, into?: HTMLElement, onDismiss?: () => void, onHold?: (why: string, held: boolean) => void): HTMLElement {
  const target = into ?? (() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    return host;
  })();
  const mount = document.createElement('div');
  target.appendChild(mount);
  root = createRoot(mount);
  act(() => root!.render(<InboxToast toast={{ id: 1, ...toast }} phone={phone} onDismiss={onDismiss} onHold={onHold} />));
  return target.querySelector('[data-inbox-toast]') as HTMLElement;
}

const buttons = (toast: HTMLElement) => [...toast.querySelectorAll('button')].map((b) => b.textContent);

test.skipIf(!hasDom)('desktop warning: one line (icon, lead, detail), Reply and Undo with its Z hint, then the × at the end', () => {
  let undone = 0;
  let replied = 0;
  let dismissed = 0;
  const { warn, ...copy } = markReadToast(row({ questions: questions({ stopped: true }) }), 'open');
  expect(warn).toBe(true);
  setKeyHints(true); // Show keys on buttons (off by default)
  const toast = show({ ...copy, icon: 'warn', onUndo: () => undone++, onReply: () => replied++ }, false, undefined, () => dismissed++);
  expect(toast.dataset).toMatchObject({ tone: 'warn', shape: 'line' });
  expect(toast.querySelector('[data-toast-lead]')?.textContent).toBe('Marked read');
  expect(toast.querySelector('[data-toast-detail]')?.textContent).toBe('Claude Code was stopped');
  // Reply, Undo, and the × last (owner, 2026-10-20: a toast can be closed early).
  expect(buttons(toast)).toEqual(['Reply', 'Undo', '']);
  expect(toast.querySelector('[data-toast-undo] kbd')?.getAttribute('data-keycap')).toBe('Z');
  expect([...toast.querySelectorAll('button')].at(-1)?.getAttribute('aria-label')).toBe('Dismiss');
  // The Z hint is for the eye; the button's name stays "Undo" and it says its key.
  const undo = toast.querySelector('[data-toast-undo]') as HTMLButtonElement;
  expect(undo.querySelector('kbd')?.getAttribute('aria-hidden')).toBe('true');
  expect(undo.getAttribute('aria-keyshortcuts')).toBe('Z');
  act(() => undo.click());
  act(() => (toast.querySelector('[data-toast-reply]') as HTMLButtonElement).click());
  expect([undone, replied, dismissed]).toEqual([1, 1, 0]);
  // The × dismisses, and never undoes.
  act(() => (toast.querySelector('[data-toast-dismiss]') as HTMLButtonElement).click());
  expect([undone, replied, dismissed]).toEqual([1, 1, 1]);
});

/** A touch pointer event at (x, y) at time `t` (happy-dom ignores a `timeStamp` init, so it is set on the event). */
function pointer(type: string, x: number, y: number, pointerId: number, t: number): PointerEvent {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(event, 'timeStamp', { value: t });
  return event;
}

/** A pointer at (x, y) on `el`: down, the moves, then up (or a cancel, as when the page takes a vertical pan). */
function drag(el: HTMLElement, path: [number, number][], end: 'pointerup' | 'pointercancel' = 'pointerup', start = el) {
  const at = (type: string, [x, y]: [number, number], target: Element, t: number) => target.dispatchEvent(pointer(type, x, y, 7, 1000 + t));
  act(() => {
    at('pointerdown', path[0], start, 0);
  });
  path.slice(1).forEach((point, i) =>
    act(() => {
      at('pointermove', point, el, (i + 1) * 40);
    }),
  );
  act(() => {
    at(end, path.at(-1)!, el, path.length * 40);
  });
}

describe.skipIf(!hasDom)('swipe a toast away (owner, 2026-10-20)', () => {
  const swipeable = (phone = false) => {
    let dismissed = 0;
    let undone = 0;
    const holds: boolean[] = [];
    const toast = show({ icon: 'check', lead: 'Marked read', detail: 'Goes back to Archived', onUndo: () => undone++ }, phone, undefined, () => dismissed++, (why, held) => why === 'swipe' && holds.push(held));
    boxAt(toast, 460, 840, 400, 40);
    return { toast, holds, count: () => ({ dismissed, undone }) };
  };

  for (const phone of [false, true]) {
    const where = phone ? 'a phone' : 'a desktop';
    test(`${where}: a drag past 40% of the width dismisses it, and never undoes; its timer was held from the drag's start`, () => {
      const { toast, holds, count } = swipeable(phone);
      // Slow (no flick), 200 px of a 400 px toast: half its width.
      drag(toast, [[600, 860], [610, 861], [680, 862], [740, 862], [800, 862]]);
      expect(count()).toEqual({ dismissed: 1, undone: 0 });
      expect(holds[0]).toBe(true);
    });

    test(`${where}: a short drag springs back and keeps it; its timer resumes, and the entrance does not replay`, () => {
      const { toast, holds, count } = swipeable(phone);
      drag(toast, [[600, 860], [610, 860], [625, 860], [640, 860], [655, 860], [670, 860]]);
      expect(count()).toEqual({ dismissed: 0, undone: 0 });
      // Held while dragged, resumed on the spring-back.
      expect(holds).toEqual([true, false]);
      // Back where it was: nothing left on it from the drag.
      expect(toast.style.translate).toBe('');
      expect(toast.style.opacity).toBe('');
      expect(toast.hasAttribute('data-drag')).toBe(false);
    });
  }

  test('a fast flick dismisses it from a shorter drag', () => {
    const { toast, count } = swipeable();
    // 90 px in 80 ms: about 1.1 px per ms, well past the flick speed, though short of 40%.
    const at = (type: string, x: number, t: number) =>
      act(() => {
        toast.dispatchEvent(pointer(type, x, 860, 3, 1000 + t));
      });
    at('pointerdown', 600, 0);
    at('pointermove', 620, 20);
    at('pointermove', 660, 50);
    at('pointermove', 690, 80);
    at('pointerup', 690, 90);
    expect(count().dismissed).toBe(1);
  });

  test('a vertical drag is the page\'s, a cancelled drag springs back, and a drag that starts on a button is the button\'s', () => {
    const { toast, holds, count } = swipeable(true);
    drag(toast, [[600, 860], [602, 840], [604, 760], [700, 700]]);
    expect(count().dismissed).toBe(0);
    expect(holds).toEqual([]);
    drag(toast, [[600, 860], [620, 860], [800, 860]], 'pointercancel');
    expect(count().dismissed).toBe(0);
    expect(holds).toEqual([true, false]);
    drag(toast, [[600, 860], [620, 860], [800, 860]], 'pointerup', toast.querySelector('[data-toast-undo]') as HTMLElement);
    expect(count()).toEqual({ dismissed: 0, undone: 0 });
  });
});

test.skipIf(!hasDom)('a phone: "Read" for "Marked read", its news whole beside it, no Reply, no × and no Z hint, Undo undoes', () => {
  phoneWindow(true);
  let undone = 0;
  const { warn, ...copy } = markReadToast(row({ questions: questions({ stopped: true }) }), 'open');
  const toast = show({ ...copy, icon: warn ? 'warn' : 'check', onUndo: () => undone++, onReply: () => {} }, true, undefined, () => {});
  expect(toast.querySelector('[data-toast-lead]')?.textContent).toBe('Read');
  expect(toast.querySelector('[data-toast-detail]')?.textContent).toBe('Claude Code was stopped');
  expect(toast.dataset.shape).toBe('line');
  expect(buttons(toast)).toEqual(['Undo']);
  expect(toast.querySelector('[data-toast-dismiss]')).toBeNull();
  expect(toast.querySelector('kbd')).toBeNull();
  act(() => (toast.querySelector('[data-toast-undo]') as HTMLButtonElement).click());
  expect(undone).toBe(1);
});

// A browser can drop the click of a tap that comes right after a flick (a row's swipe): one tap on Undo still undoes,
// from the touch itself, and the click that may follow it undoes nothing more. A finger that slides off is no tap.
test.skipIf(!hasDom)('a phone: one tap of a finger on Undo undoes, with or without its click', () => {
  phoneWindow(true);
  let undone = 0;
  const toast = show({ icon: 'check', lead: 'Marked read', phoneLead: 'Read', onUndo: () => undone++ }, true, undefined, () => {});
  const undo = toast.querySelector('[data-toast-undo]') as HTMLButtonElement;
  const finger = (type: string, x: number, y: number) => {
    const point = { identifier: 1, clientX: x, clientY: y, pageX: x, pageY: y, target: undo };
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point] });
    Object.defineProperty(event, 'changedTouches', { value: [point] });
    act(() => void undo.dispatchEvent(event));
    return event;
  };
  finger('touchstart', 20, 10);
  const lift = finger('touchend', 22, 11);
  expect(undone).toBe(1);
  expect(lift.defaultPrevented).toBe(true);
  act(() => undo.click());
  expect(undone).toBe(1);
  finger('touchstart', 20, 10);
  finger('touchmove', 60, 10);
  finger('touchend', 60, 10);
  expect(undone).toBe(1);
});

test.skipIf(!hasDom)('a narrow desktop window (the phone layout, a mouse) keeps Reply and Undo\'s Z: no foot holds Reply there, and the keys work', () => {
  phoneWindow(false);
  setKeyHints(true); // Show keys on buttons (off by default)
  let replied = 0;
  const toast = show({ icon: 'check', lead: 'Marked read', phoneLead: 'Read', detail: 'Goes back to Archived', onUndo: () => {}, onReply: () => replied++ }, true, undefined, () => {});
  expect(buttons(toast)).toEqual(['Reply', 'Undo', '']);
  const undo = toast.querySelector('[data-toast-undo]')!;
  expect(undo.querySelector('kbd')?.getAttribute('data-keycap')).toBe('Z');
  expect(undo.getAttribute('aria-keyshortcuts')).toBe('Z');
  act(() => ([...toast.querySelectorAll('button')].find((b) => b.textContent === 'Reply') as HTMLButtonElement).click());
  expect(replied).toBe(1);
});

describe.skipIf(!hasDom)('what the toast stands clear of', () => {
  const part = (left: number, top: number, width: number, height: number, className = '') => {
    const el = document.createElement('div');
    el.className = className;
    boxAt(el, left, top, width, height);
    document.body.appendChild(el);
    const off = toastFloor(el)!;
    return () => (off(), el.remove());
  };
  const box = (left: number, width: number, height = 44) => ({ left, right: left + width, width, height }) as DOMRect;

  test('it rests where nothing is under it, and goes just over what is, one over the other', () => {
    const gone = [part(620, 840, 780, 60), part(620, 790, 780, 40)];
    // Beside the thread's foot, not over it.
    expect(floorOver(box(100, 400), 900, 16)).toBe(16);
    // Over the foot, then over the bar that stands on the foot.
    expect(floorOver(box(500, 400), 900, 16)).toBe(900 - 790 + 8);
    gone[1]!();
    expect(floorOver(box(500, 400), 900, 16)).toBe(900 - 840 + 8);
    gone[0]!();
    expect(floorOver(box(500, 400), 900, 16)).toBe(16);
  });

  test('a card gathered into the corner is not there, and one taller than the window never sends it past the top', () => {
    const view = document.createElement('div');
    view.setAttribute('data-tools', 'tucked');
    document.body.appendChild(view);
    const card = document.createElement('div');
    card.className = 'ib-fcomp';
    boxAt(card, 8, 644, 377, 200);
    view.appendChild(card);
    const off = toastFloor(card)!;
    expect(floorOver(box(12, 366), 852, 20)).toBe(20);
    view.setAttribute('data-tools', 'shown');
    expect(floorOver(box(12, 366), 852, 20)).toBe(852 - 644 + 8);
    boxAt(card, 8, -40, 377, 890);
    expect(floorOver(box(12, 366), 852, 20)).toBe(852 - 44 - 8);
    off();
    view.remove();
  });
});

test.skipIf(!hasDom)('the toasts under the top one are drawn, two in sight, and only the top one can be read, focused or pressed', () => {
  const { toasts, stop } = toastWindow();
  try {
    const undone: string[] = [];
    act(() => {
      for (const name of ['a', 'b', 'c', 'd', 'e']) toasts.show({ icon: 'archive', lead: 'Archived', name, onUndo: () => void undone.push(name) });
    });
    const cards = () => [...document.querySelectorAll<HTMLElement>('.ib-tell:not([data-leaving])')].map((card) => ({ name: card.querySelector('[data-toast-name]')!.textContent, sight: card.dataset.behind !== '3', reach: !card.inert && !card.hasAttribute('aria-hidden') && card.hasAttribute('data-inbox-toast') }));
    const under = ['a', 'b'].map((name) => ({ name, sight: false, reach: false }));
    expect(cards()).toEqual([...under, ...['c', 'd'].map((name) => ({ name, sight: true, reach: false })), { name: 'e', sight: true, reach: true }]);
    act(() => document.querySelector<HTMLElement>('[data-inbox-toast] [data-toast-undo]')!.click());
    expect(undone).toEqual(['e']);
    expect(cards()).toEqual([under[0]!, ...['b', 'c'].map((name) => ({ name, sight: true, reach: false })), { name: 'd', sight: true, reach: true }]);
  } finally {
    stop();
  }
});

test.skipIf(!hasDom)('a pointer that moves on a stack opens it: each toast can be read and pressed, until the pointer has left', () => {
  const { toasts, stop } = toastWindow();
  try {
    const undone: string[] = [];
    act(() => {
      toasts.show({ icon: 'check', lead: 'Link copied', name: 'news' });
      for (const name of ['a', 'b', 'c']) toasts.show({ icon: 'archive', lead: 'Archived', name, onUndo: () => void undone.push(name) });
    });
    const reach = () => [...document.querySelectorAll<HTMLElement>('.ib-tell:not([data-leaving])')].filter((card) => !card.inert).map((card) => card.querySelector('[data-toast-name]')!.textContent);
    const point = (type: 'pointerover' | 'pointermove' | 'pointerout', pointerType = 'mouse', relatedTarget: Element = document.body) => act(() => void document.querySelector('[data-toast-place="undo"] [data-inbox-toast]')!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, relatedTarget })));
    expect(reach()).toEqual(['news', 'c']);
    // It came up under a pointer that rests there (the click that raised it): nothing opens.
    point('pointerover');
    expect(reach()).toEqual(['news', 'c']);
    point('pointermove');
    expect(reach()).toEqual(['news', 'a', 'b', 'c']);
    // `Z` takes the newest, so only that one names it.
    expect([...document.querySelectorAll('[data-toast-undo]')].map((undo) => undo.getAttribute('aria-keyshortcuts'))).toEqual([null, null, 'Z']);
    act(() => document.querySelectorAll<HTMLElement>('[data-toast-place="undo"] [data-toast-undo]')[1]!.click());
    expect([undone, reach()]).toEqual([['b'], ['news', 'a', 'c']]);
    // On to the toast above: were the list to close, that toast would drop from under the pointer.
    point('pointerout', 'mouse', document.querySelector('[data-toast-place="news"] [data-inbox-toast]')!);
    expect(reach()).toEqual(['news', 'a', 'c']);
    point('pointerout');
    expect(reach()).toEqual(['news', 'c']);
    // Gone without a word (the toast under it was closed).
    point('pointermove');
    act(() => void document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })));
    expect(reach()).toEqual(['news', 'c']);
    // A finger that swipes a toast opens nothing: its tap does.
    point('pointermove', 'touch');
    expect(reach()).toEqual(['news', 'c']);
  } finally {
    stop();
  }
});

test.skipIf(!hasDom)('a tap on a stack, by a finger or a pen, opens it, on a computer with a mouse too, and it stays until a tap outside the toasts', () => {
  jest.useFakeTimers();
  const { toasts, stop } = toastWindow();
  try {
    act(() => {
      toasts.show({ icon: 'check', lead: 'Link copied', name: 'news' }, 90_000);
      for (const name of ['a', 'b']) toasts.show({ icon: 'archive', lead: 'Archived', name, onUndo: () => {} });
    });
    const reach = () => [...document.querySelectorAll<HTMLElement>('.ib-tell:not([data-leaving])')].filter((card) => !card.inert).map((card) => card.querySelector('[data-toast-name]')!.textContent);
    const tap = (at: Element, pointerType = 'touch') =>
      act(() => {
        for (const type of ['pointerdown', 'pointerup']) at.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, isPrimary: true }));
        at.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    const words = (place: string) => document.querySelector(`[data-toast-place="${place}"] [data-inbox-toast] [data-toast-name]`)!;
    tap(words('undo'), 'mouse');
    expect(reach()).toEqual(['news', 'b']);
    tap(words('undo'));
    expect(reach()).toEqual(['news', 'a', 'b']);
    tap(words('news'));
    act(() => jest.advanceTimersByTime(60_000));
    expect(reach()).toEqual(['news', 'a', 'b']);
    tap(document.body);
    expect(reach()).toEqual(['news', 'b']);
    tap(words('undo'), 'pen');
    expect(reach()).toEqual(['news', 'a', 'b']);
    // The pen lifts.
    act(() => document.querySelector('[data-toast-place="undo"]')!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'pen' })));
    expect(reach()).toEqual(['news', 'a', 'b']);
    tap(document.body, 'pen');
    expect(reach()).toEqual(['news', 'b']);
    act(() => jest.advanceTimersByTime(8_000));
    expect(reach()).toEqual(['news']);
  } finally {
    stop();
    jest.useRealTimers();
  }
});

test.skipIf(!hasDom)('a finger that starts to swipe a toast as it leaves stops no other toast’s clock', () => {
  jest.useFakeTimers();
  const { toasts, stop } = toastWindow();
  try {
    act(() => void toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {} }));
    const toast = document.querySelector('[data-inbox-toast]')!;
    act(() => void toast.dispatchEvent(pointer('pointerdown', 100, 10, 5, 0)));
    act(() => jest.advanceTimersByTime(7_000));
    act(() => void toast.dispatchEvent(pointer('pointermove', 120, 10, 5, 7_010)));
    act(() => jest.advanceTimersByTime(300));
    act(() => void toasts.show({ icon: 'check', lead: 'Link copied' }));
    act(() => jest.advanceTimersByTime(7_100));
    expect(toasts.get().news).toEqual([]);
  } finally {
    stop();
    jest.useRealTimers();
  }
});

test.skipIf(!hasDom)('focus that went from toast to toast goes back to where it was before the first', () => {
  const field = document.createElement('input');
  document.body.appendChild(field);
  const { toasts, stop } = toastWindow();
  try {
    act(() => {
      toasts.show({ icon: 'warn', lead: 'The Inbox did not answer.' });
      toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {} });
    });
    const close = (place: string) => document.querySelector<HTMLElement>(`[data-toast-place="${place}"] [data-inbox-toast] [data-toast-dismiss]`)!;
    act(() => field.focus());
    act(() => close('error').focus());
    act(() => close('undo').focus());
    act(() => close('undo').click());
    expectFocusOn(field, 'the field the person came from');
    // The person left the field since: what is typed next is not for it.
    act(() => field.blur());
    act(() => void toasts.show({ icon: 'archive', lead: 'Archived', onUndo: () => {} }));
    act(() => close('undo').focus());
    act(() => close('undo').click());
    expect(document.activeElement).not.toBe(field);
  } finally {
    stop();
    field.remove();
  }
});

test('splitFirst: what happened, then the rest; a dot in a file name or inside a quoted name ends nothing', () => {
  expect(splitFirst('The disk is full. Free some space and try again.')).toEqual({ first: 'The disk is full', end: '.', rest: 'Free some space and try again.' });
  expect(splitFirst('Could not open notes.v2.md')).toEqual({ first: 'Could not open notes.v2.md', end: '', rest: '' });
  expect(splitFirst('“Dr. Who. The return” did not move. Try again.').first).toBe('“Dr. Who. The return” did not move');
});

test('toastShape: what was done is one line, whatever its name; words too long for a line, and a phone’s problems, are a card', () => {
  const name = 'Fix flaky tests '.repeat(12);
  const onUndo = () => {};
  for (const phone of [false, true]) {
    expect(toastShape({ icon: 'archive', lead: 'Archived', name, onUndo }, phone)).toBe('named');
    expect(toastShape({ icon: 'warn', lead: 'The Inbox did not answer. Try again in a moment.', wrap: true }, phone)).toBe(phone ? 'card' : 'line');
    expect(toastShape({ icon: 'warn', lead: 'Studio needs an update to delete words. Update Plannotator there, then delete them again.', wrap: true }, phone)).toBe('card');
    expect(toastShape({ icon: 'check', lead: 'Already has a thread', detail: 'It is open now, with your words in its reply box, not sent.' }, phone)).toBe('card');
  }
});

test.skipIf(!hasDom)('a problem keeps its message whole for a screen reader and a copy, with only its × to press, on a phone too', () => {
  const message = 'The thread did not change. The Inbox could not be reached.';
  for (const touch of [false, true]) {
    phoneWindow(touch);
    const toast = show({ icon: 'warn', lead: message, wrap: true }, touch, undefined, () => {});
    expect(toast.querySelector('.ib-tell-say')?.textContent).toBe(message);
    expect([...toast.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Dismiss']);
    act(() => root?.unmount());
    host?.remove();
    root = null;
  }
});

test.skipIf(!hasDom)('a toast leaving with focus inside and nowhere to return it gives focus to the open pane\'s visible header, never the body', () => {
  // A phone with a thread open: the list's heading is hidden, so the thread's ‹ Inbox takes focus.
  const page = document.createElement('div');
  page.className = 'pn-inbox';
  const main = document.createElement('main');
  main.className = 'ib-main';
  const heading = document.createElement('h1');
  heading.textContent = 'Inbox';
  heading.style.display = 'none';
  main.appendChild(heading);
  const pane = document.createElement('section');
  pane.className = 'ib-pane';
  pane.innerHTML = '<div class="ib-phead"><button type="button" class="ib-pback">Inbox</button></div><h2 class="ib-subject" tabindex="-1">Invoice list</h2>';
  main.appendChild(pane);
  page.appendChild(main);
  document.body.appendChild(page);
  try {
    const toast = show({ icon: 'check', lead: 'Archived', onUndo: () => {} }, true, page, () => {});
    // Focus arrives from nowhere (the body), then the toast goes.
    act(() => (toast.querySelector('[data-toast-dismiss]') as HTMLButtonElement).focus());
    act(() => root?.unmount());
    root = null;
    expectFocusOn(pane.querySelector('.ib-pback'), 'the thread\'s ‹ Inbox button');
  } finally {
    page.remove();
  }
});
