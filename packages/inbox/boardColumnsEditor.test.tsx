/**
 * Edit columns (board/EditColumnsDialog.tsx), from the Board's ⋮: every change saved at once as the whole list, the
 * only column of a state kept (a plain line, nothing sent), a delete and Restore default columns each with Undo, and
 * focus on the ⋮ when it closes. The failures these guard: an edit that is not saved, a list sent that leaves a state
 * with no column, an Undo that does not put the columns (and where cards were) back, focus dropped to the page.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { expectFocusOn } from '../../tests/helpers/focus';
import { defaultInboxBoardColumns } from '@plannotator/core/inbox-types';
import type { TidyController } from './components/Tidy';
import { $, $$, click, draw, hasDom, net, useBoardHarness, wait, windowToasts } from './boardSelect.fixtures';

useBoardHarness();

const TIDY: TidyController = { surface: 'board', scope: null, plan: null, run: null, start: async () => null, refresh: () => {} };
const rows = () => $$('[data-column-row]').map((row) => (row.querySelector('[data-column-name]') as HTMLInputElement).value);
const saved = () => net.columnWrites.filter((w) => w.route === '/board/columns').map((w) => w.body);
const lastNames = () => (saved().at(-1)!.columns as { name: string }[]).map((c) => c.name);

async function openEditor(over: Parameters<typeof draw>[0] = {}) {
  const drawn = draw({ tidy: TIDY, ...over });
  const more = $('[data-tidy-menu]')!;
  act(() => more.focus());
  act(() => void more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })));
  click(more);
  await wait(20);
  click($('[data-board-edit-columns]')!);
  await wait(20);
  return { more, drawn };
}

async function rename(row: string, name: string) {
  const field = $(`[data-column-row="${row}"] [data-column-name]`) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, name);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  await wait(20);
}

test.if(hasDom)('⋮ → Edit columns opens the five; a rename, a reorder and New column each save the whole list at once', async () => {
  await openEditor();
  expect($('dialog[data-dialog="board-columns"]')).not.toBeNull();
  expect(rows()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  expect($('[data-columns-restore]')!.hasAttribute('disabled')).toBe(true);
  await rename('todo', '  Approved  ');
  expect(lastNames()).toEqual(['Backlog', 'Approved', 'In progress', 'In review', 'Done']);
  click($('[data-column-row="backlog"] [data-column-move="down"]')!);
  await wait(20);
  expect(lastNames()).toEqual(['Approved', 'Backlog', 'In progress', 'In review', 'Done']);
  // Focus stays on the order button pressed, in the row's new place.
  expectFocusOn($('[data-column-row="backlog"] [data-column-move="down"]'));
  click($('[data-column-new]')!);
  await wait(20);
  expect(rows()).toEqual(['Approved', 'Backlog', 'In progress', 'In review', 'Done', 'New column']);
  const made = (saved().at(-1)!.columns as { id: string; counts_as: string; color: string }[]).at(-1)!;
  expect([made.id.startsWith('col_'), made.counts_as, made.color]).toEqual([true, 'in_progress', 'blue']);
  expectFocusOn($(`[data-column-row="${made.id}"] [data-column-name]`));
  expect($('[data-columns-restore]')!.hasAttribute('disabled')).toBe(false);
});

test.if(hasDom)('a new column goes at the end; its Move up, pressed twice, puts it after In progress, and the Board draws the editor’s order', async () => {
  await openEditor();
  click($('[data-column-new]')!);
  await wait(20);
  const id = (saved().at(-1)!.columns as { id: string }[]).at(-1)!.id;
  expect(rows()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done', 'New column']);
  await rename(id, 'Implementation');
  click($(`[data-column-row="${id}"] [data-column-move="up"]`)!);
  await wait(20);
  // Focus follows the row, so pressing again moves the same column (not Done, now last).
  expectFocusOn($(`[data-column-row="${id}"] [data-column-move="up"]`));
  click(document.activeElement as HTMLElement);
  await wait(20);
  const order = ['Backlog', 'Todo', 'In progress', 'Implementation', 'In review', 'Done'];
  expect([rows(), lastNames()]).toEqual([order, order]);
  click($('[data-columns-done]')!);
  await wait(20);
  expect($$('.ib-blanes .ib-lane-l').map((lane) => lane.textContent)).toEqual(order);
});

test.if(hasDom)('the only column of a state can neither go nor count as another: a plain line, nothing sent', async () => {
  await openEditor();
  click($('[data-column-row="done"] [data-column-delete]')!);
  await wait(20);
  expect(saved()).toEqual([]);
  expect($('[data-columns-note]')!.textContent).toBe('“Done” is the only column that counts as Done, so it stays.');
  expect($('[data-column-row="done"] [data-column-delete]')!.getAttribute('aria-disabled')).toBe('true');
  click($('[data-column-row="todo"] [data-column-counts-as]')!);
  await wait(20);
  expect($('[data-column-counts-as-menu]')).toBeNull();
  expect(saved()).toEqual([]);
});

test.if(hasDom)('a second column of a state is deleted at once, with Undo; Restore default columns puts the five back, with Undo', async () => {
  await openEditor();
  click($('[data-column-new]')!);
  await wait(20);
  const id = (saved().at(-1)!.columns as { id: string }[]).at(-1)!.id;
  click($(`[data-column-row="${id}"] [data-column-delete]`)!);
  await wait(20);
  expect(lastNames()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  // Focus goes to the row before's Delete (it was the last).
  expectFocusOn($('[data-column-row="done"] [data-column-delete]'));
  click($('dialog[data-dialog="board-columns"] [data-inbox-toast] [data-toast-undo]')!);
  await wait(20);
  expect(lastNames()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done', 'New column']);
  // Restore: the five, every placement cleared; its Undo sends the columns and placements as they were.
  await rename(id, 'Staging');
  click($('[data-columns-restore]')!);
  await wait(20);
  expect(saved().at(-1)).toEqual({ columns: defaultInboxBoardColumns(), placed: {}, rev: expect.any(Number) });
  expect(rows()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  click($('dialog[data-dialog="board-columns"] [data-inbox-toast] [data-toast-undo]')!);
  await wait(20);
  expect(lastNames().at(-1)).toBe('Staging');
});

test.if(hasDom)('Done closes it and focus goes back to the ⋮; the toast stays with its Undo, which sends the old columns once', async () => {
  const { more } = await openEditor();
  click($('[data-column-new]')!);
  await wait(20);
  const id = (saved().at(-1)!.columns as { id: string }[]).at(-1)!.id;
  click($(`[data-column-row="${id}"] [data-column-delete]`)!);
  await wait(20);
  click($('[data-columns-done]')!);
  await wait(20);
  expect($('dialog[data-dialog="board-columns"]')).toBeNull();
  expectFocusOn(more);
  const sent = saved().length;
  const undo = $('[data-inbox-toast] [data-toast-undo]')!;
  click(undo);
  click(undo);
  await wait(20);
  expect(lastNames().at(-1)).toBe('New column');
  expect(saved().length).toBe(sent + 1);
  expect($('[data-inbox-toast]')).toBeNull();
});

async function pick(trigger: string, item: string) {
  const button = $(trigger)!;
  act(() => button.focus());
  act(() => void button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })));
  click(button);
  await wait(20);
  click($(item)!);
  await wait(20);
}

test.if(hasDom)('a column’s colour follows its Counts as until the person picks one; then it stays', async () => {
  await openEditor();
  click($('[data-column-new]')!);
  await wait(20);
  const id = (saved().at(-1)!.columns as { id: string }[]).at(-1)!.id;
  const made = () => (saved().at(-1)!.columns as { id: string; color: string; counts_as: string }[]).find((c) => c.id === id)!;
  await pick(`[data-column-row="${id}"] [data-column-counts-as]`, '[data-column-counts-as-pick="in_review"]');
  expect([made().counts_as, made().color]).toEqual(['in_review', 'amber']);
  await pick(`[data-column-row="${id}"] [data-column-colour]`, '[data-column-colour-pick="red"]');
  await pick(`[data-column-row="${id}"] [data-column-counts-as]`, '[data-column-counts-as-pick="todo"]');
  expect([made().counts_as, made().color]).toEqual(['todo', 'red']);
  // The only column of a state keeps the arrow's room, so its Counts as lines up with the rows that have the arrow.
  expect($('[data-column-row="done"] [data-column-counts-as] [data-column-arrow-room]')).not.toBeNull();
});

test.if(hasDom)('a change made after another window’s: nothing saved, the columns as they are now and one plain line', async () => {
  await openEditor();
  // Another window renamed Todo since this editor opened.
  net.board = { rev: 4, columns: defaultInboxBoardColumns().map((c) => (c.id === 'todo' ? { ...c, name: 'Approved' } : c)), placed: {} };
  await rename('backlog', 'Ideas');
  expect(saved().at(-1)!.rev).toBe(0);
  expect(rows()).toEqual(['Backlog', 'Approved', 'In progress', 'In review', 'Done']);
  expect($('[data-columns-note]')!.textContent).toBe('The columns changed in another window, so your last change wasn’t saved. Here they are now.');
  expect($('dialog[data-dialog="board-columns"]')).not.toBeNull();
  // The next change carries the rev it now has, and saves.
  await rename('backlog', 'Ideas');
  expect([saved().at(-1)!.rev, lastNames()[0]]).toEqual([4, 'Ideas']);
});

test.if(hasDom)('a change queued behind one refused as stale is not sent: the other window’s columns stay, and Undo goes', async () => {
  await openEditor();
  click($('[data-column-new]')!);
  await wait(20);
  const id = (saved().at(-1)!.columns as { id: string }[]).at(-1)!.id;
  click($(`[data-column-row="${id}"] [data-column-delete]`)!);
  await wait(20);
  expect($('dialog[data-dialog="board-columns"] [data-inbox-toast] [data-toast-undo]')).not.toBeNull();
  // Another window renamed Todo; this editor makes two quick changes, the second queued behind the first.
  const theirs = { rev: 9, columns: defaultInboxBoardColumns().map((c) => (c.id === 'todo' ? { ...c, name: 'Approved' } : c)), placed: {} };
  net.board = theirs;
  const sent = saved().length;
  click($('[data-column-row="backlog"] [data-column-move="down"]')!);
  click($('[data-column-row="in_progress"] [data-column-move="down"]')!);
  await wait(40);
  expect(saved().length).toBe(sent + 1);
  expect(net.board).toEqual(theirs);
  expect(rows()).toEqual(['Backlog', 'Approved', 'In progress', 'In review', 'Done']);
  expect($('dialog[data-dialog="board-columns"] [data-inbox-toast] [data-toast-undo]')).toBeNull();
});

test.if(hasDom)('a stale save takes every Undo back, and leaves a problem that is up', async () => {
  await openEditor();
  for (let i = 0; i < 2; i++) {
    click($('[data-column-new]')!);
    await wait(20);
    const id = (saved().at(-1)!.columns as { id: string }[]).at(-1)!.id;
    click($(`[data-column-row="${id}"] [data-column-delete]`)!);
    await wait(20);
  }
  expect(windowToasts().get().undo).toHaveLength(2);
  act(() => void windowToasts().show({ icon: 'warn', lead: 'The thread did not change.' }));
  net.board = { rev: 9, columns: defaultInboxBoardColumns(), placed: {} };
  click($('[data-column-row="backlog"] [data-column-move="down"]')!);
  await wait(40);
  expect($$('[data-inbox-toast]').map((toast) => toast.textContent?.trim())).toEqual(['The thread did not change.']);
});

test.if(hasDom)('of two deletes the older undone first brings both back, and no Undo is left that would delete one again', async () => {
  await openEditor();
  for (let i = 0; i < 2; i++) {
    click($('[data-column-new]')!);
    await wait(20);
  }
  const before = saved().at(-1)!.columns as { id: string }[];
  for (const { id } of before.slice(-2)) {
    click($(`[data-column-row="${id}"] [data-column-delete]`)!);
    await wait(20);
  }
  expect(saved().at(-1)!.columns).toHaveLength(before.length - 2);
  act(() => windowToasts().undo(windowToasts().get().undo[1]!.toast.id));
  await wait(20);
  expect([saved().at(-1)!.columns, windowToasts().get().undo]).toEqual([before, []]);
});

test.if(hasDom)('columns a newer Plannotator wrote: the defaults, read-only, and one line saying to update', async () => {
  const model = { serverSession: 's', cursor: 1, cards: [], dropped_unseen: 0, seen_seq: 10, board_columns: { rev: 0, columns: defaultInboxBoardColumns(), placed: {}, newer: true as const } };
  await openEditor({ model });
  expect(rows()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  expect($('[data-columns-note]')!.textContent).toBe('A newer Plannotator changed the columns. Update Plannotator to edit them.');
  expect(($('dialog[data-dialog="board-columns"] fieldset') as HTMLFieldSetElement).disabled).toBe(true);
  // The colour menus open on pointer-down, which a disabled fieldset does not stop: each trigger is disabled itself.
  expect($$('[data-column-colour]').map((el) => el.hasAttribute('disabled'))).toEqual(Array(5).fill(true));
  expect($('[data-columns-restore]')!.hasAttribute('disabled')).toBe(true);
  expect($('[data-columns-note]')!.classList.contains('ib-error')).toBe(false);
});
