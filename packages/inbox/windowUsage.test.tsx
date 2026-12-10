/**
 * The window's daily usage moments (windowUsage.ts `useWindowUsageCounted`), mounted in happy-dom.
 *
 * What this catches: a person counted while the window is hidden, or shown without focus (a screen unlocked with the
 * window on it); a person counted more than once a UTC day, or not again on the next day the window takes focus; the
 * list's view not counted while the window is shown; listeners left behind after the window's list unmounts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: the counts are read from the
 * window's waiting batch (usageApi.ts), never sent.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { act, createElement } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { useWindowUsageCounted, resetWindowUsageForTests } = await import('./windowUsage');
const { resetListUsageForTests } = await import('./listUsage');
const { resetUsageCountsForTests, usageCountsWaitingForTests } = await import('./usageApi');

const DAY = new Date('2026-12-08T10:00:00Z');
const NEXT_DAY = new Date('2026-12-09T08:00:00Z');

let visibility: 'visible' | 'hidden' = 'visible';
let focused = true;
let ownHasFocus: PropertyDescriptor | undefined;
let ownVisibility: PropertyDescriptor | undefined;

function Probe() {
  useWindowUsageCounted('list');
  return null;
}

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(createElement(Probe)));
  return () => {
    act(() => root.unmount());
    host.remove();
  };
}

const person = () => usageCountsWaitingForTests()['inbox.person.used'] ?? 0;
const view = () => usageCountsWaitingForTests()['inbox.list.view_simple'] ?? 0;
const becomeVisible = () => {
  visibility = 'visible';
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
};
const takeFocus = () => {
  focused = true;
  act(() => void window.dispatchEvent(new Event('focus')));
};

describe.if(hasDom)('useWindowUsageCounted', () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    setSystemTime(DAY);
    visibility = 'visible';
    focused = true;
    ownVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    ownHasFocus = Object.getOwnPropertyDescriptor(document, 'hasFocus');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => focused });
    resetWindowUsageForTests();
    resetListUsageForTests();
    resetUsageCountsForTests();
  });

  afterEach(() => {
    if (ownVisibility) Object.defineProperty(document, 'visibilityState', ownVisibility);
    else delete (document as { visibilityState?: unknown }).visibilityState;
    if (ownHasFocus) Object.defineProperty(document, 'hasFocus', ownHasFocus);
    else delete (document as { hasFocus?: unknown }).hasFocus;
    setSystemTime();
    resetWindowUsageForTests();
    resetListUsageForTests();
    // The batch must not go out later, into another file's fake fetch.
    resetUsageCountsForTests();
  });

  test('shown and focused: a person and the view count once a UTC day, and again on the next day', () => {
    const unmount = mount();
    expect([person(), view()]).toEqual([1, 1]);
    takeFocus();
    becomeVisible();
    expect([person(), view()]).toEqual([1, 1]);
    setSystemTime(NEXT_DAY);
    takeFocus();
    expect([person(), view()]).toEqual([2, 2]);
    unmount();
  });

  test('hidden counts nothing; shown without focus counts the view but not a person, until the window takes focus', () => {
    visibility = 'hidden';
    focused = false;
    const unmount = mount();
    expect([person(), view()]).toEqual([0, 0]);
    becomeVisible();
    expect([person(), view()]).toEqual([0, 1]);
    takeFocus();
    expect([person(), view()]).toEqual([1, 1]);
    unmount();
  });

  test('after the list unmounts, showing or focusing the window counts nothing', () => {
    focused = false;
    const unmount = mount();
    expect([person(), view()]).toEqual([0, 1]);
    unmount();
    setSystemTime(NEXT_DAY);
    becomeVisible();
    takeFocus();
    expect([person(), view()]).toEqual([0, 1]);
  });
});
