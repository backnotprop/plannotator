/**
 * The list at rest (app/listAtRest.ts; feedback row 93): news goes straight into a list nobody is using, and waits
 * behind "N new · Show" otherwise. What regresses: news moving rows under a pointer, a reader's focus, a scrolled
 * list, picks, an open menu or thread, or a pull; or the window's return (or a pointer leaving) bringing in what
 * is held while someone is using the list.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { listAtRest, readListRest, useTakeHeldOnReturn, type ListRest } from './listAtRest';
import type { Route } from './route';

const hasDom = typeof document !== 'undefined';

const LIST: Route = { page: 'inbox', project: null, thread: null };
const REST: ListRest = { listMain: true, scrollTop: 0, pointerOver: false, picking: false, layer: false, focusInRows: false, pulling: false };

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
});

/** The list column as InboxList draws it: a header, then the rows' scroll box with two rows. */
function drawList(): { column: HTMLElement; body: HTMLElement; row: HTMLButtonElement } {
  const column = document.createElement('section');
  column.className = 'ib-listcol';
  column.innerHTML = '<div class="ib-lhead"><button type="button" data-list-filter>Filter</button></div><div class="ib-lbody"><button type="button" data-thread-id="t1">One</button><button type="button" data-thread-id="t2">Two</button></div>';
  document.body.append(column);
  return { column, body: column.querySelector<HTMLElement>('.ib-lbody')!, row: column.querySelector<HTMLButtonElement>('[data-thread-id="t1"]')! };
}

test('at rest, the news goes in; any one sign of use alone holds it', () => {
  expect(listAtRest(REST)).toBe(true);
  const used: Partial<ListRest>[] = [{ listMain: false }, { scrollTop: 40 }, { pointerOver: true }, { picking: true }, { layer: true }, { focusInRows: true }, { pulling: true }];
  for (const one of used) expect({ one, rest: listAtRest({ ...REST, ...one }) }).toEqual({ one, rest: false });
});

test.skipIf(!hasDom)('read from the page: an untouched list at the top is at rest', () => {
  drawList();
  expect(readListRest(LIST)).toEqual(REST);
  expect(listAtRest(readListRest(LIST))).toBe(true);
});

test.skipIf(!hasDom)('read from the page: a thread or file open, another page, or Reviews is not the list at rest', () => {
  drawList();
  const notMain: Route[] = [
    { ...LIST, thread: 'msg_open' },
    { ...LIST, file: { id: 'f1', version: 'current', focus: null } },
    { page: 'settings', project: null, thread: null },
    { ...LIST, reviews: { project: null, view: 'all' } as Route['reviews'] },
  ];
  for (const route of notMain) expect(listAtRest(readListRest(route))).toBe(false);
});

test.skipIf(!hasDom)('read from the page: focus in the rows, picks or a pull hold the news; focus in the header does not', () => {
  const { column, row } = drawList();
  row.focus();
  expect(listAtRest(readListRest(LIST))).toBe(false);
  column.querySelector<HTMLButtonElement>('[data-list-filter]')!.focus();
  expect(listAtRest(readListRest(LIST))).toBe(true);
  column.setAttribute('data-picking', '');
  expect(listAtRest(readListRest(LIST))).toBe(false);
  column.removeAttribute('data-picking');
  const pull = document.createElement('div');
  pull.setAttribute('data-pull-indicator', '');
  column.prepend(pull);
  expect(listAtRest(readListRest(LIST))).toBe(true);
  pull.dataset.state = 'pull';
  expect(listAtRest(readListRest(LIST))).toBe(false);
});

test.skipIf(!hasDom)('read from the page: an open menu holds the news; a Settings preview of the list is never read as the list', () => {
  const { body } = drawList();
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  document.body.append(menu);
  expect(readListRest(LIST).layer).toBe(true);
  menu.remove();
  const preview = document.createElement('section');
  preview.className = 'ib-listcol';
  preview.setAttribute('aria-hidden', 'true');
  preview.innerHTML = '<div class="ib-lbody"></div>';
  document.body.prepend(preview);
  body.querySelector<HTMLButtonElement>('[data-thread-id]')!.focus();
  expect(readListRest(LIST).focusInRows).toBe(true);
});

/** The hook on a page whose list holds news (`held`), counting the times it takes it in. */
function mountReturn(held: boolean): { takes: () => number } {
  let n = 0;
  function Host() {
    useTakeHeldOnReturn(held, LIST, () => (n += 1));
    return null;
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<Host />));
  return { takes: () => n };
}

const comeBack = () => {
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
};

test.skipIf(!hasDom)('back to the window with the list at rest: what was held comes in', () => {
  drawList();
  const page = mountReturn(true);
  expect(page.takes()).toBe(0);
  comeBack();
  expect(page.takes()).toBeGreaterThan(0);
});

test.skipIf(!hasDom)('back to the window while the list is in use: what was held stays held', () => {
  const { row, column } = drawList();
  const page = mountReturn(true);
  row.focus();
  comeBack();
  column.setAttribute('data-picking', '');
  row.blur();
  comeBack();
  expect(page.takes()).toBe(0);
});

test.skipIf(!hasDom)('nothing held: the return takes nothing in', () => {
  drawList();
  const page = mountReturn(false);
  comeBack();
  expect(page.takes()).toBe(0);
});

test.skipIf(!hasDom)('a pointer leaving the list, or focus leaving the rows, never brings in what is held', () => {
  const { column, row } = drawList();
  const page = mountReturn(true);
  row.focus();
  for (const type of ['pointerleave', 'pointerout', 'mouseleave', 'mouseout']) column.dispatchEvent(new Event(type, { bubbles: true }));
  row.blur();
  document.body.dispatchEvent(new Event('focusin', { bubbles: true }));
  expect(page.takes()).toBe(0);
});
