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
import { $, $$, click, draw, hasDom, net, useBoardHarness, wait } from './boardSelect.fixtures';

useBoardHarness();

const TIDY: TidyController = { surface: 'board', scope: null, plan: null, run: null, start: async () => null, refresh: () => {} };
const rows = () => $$('[data-column-row]').map((row) => (row.querySelector('[data-column-name]') as HTMLInputElement).value);
const saved = () => net.columnWrites.filter((w) => w.route === '/board/columns').map((w) => w.body);
const lastNames = () => (saved().at(-1)!.columns as { name: string }[]).map((c) => c.name);

async function openEditor() {
  const drawn = draw({ tidy: TIDY });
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
  click($('dialog[data-dialog="board-columns"] [data-toast-undo]')!);
  await wait(20);
  expect(lastNames()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done', 'New column']);
  // Restore: the five, every placement cleared; its Undo sends the columns and placements as they were.
  await rename(id, 'Staging');
  click($('[data-columns-restore]')!);
  await wait(20);
  expect(saved().at(-1)).toEqual({ columns: defaultInboxBoardColumns(), placed: {} });
  expect(rows()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  click($('dialog[data-dialog="board-columns"] [data-toast-undo]')!);
  await wait(20);
  expect(lastNames().at(-1)).toBe('Staging');
});

test.if(hasDom)('Done closes it and focus goes back to the ⋮; closed with Undo up, the window’s toast takes the Undo over', async () => {
  const { more, drawn } = await openEditor();
  click($('[data-column-new]')!);
  await wait(20);
  const id = (saved().at(-1)!.columns as { id: string }[]).at(-1)!.id;
  click($(`[data-column-row="${id}"] [data-column-delete]`)!);
  await wait(20);
  click($('[data-columns-done]')!);
  await wait(20);
  expect($('dialog[data-dialog="board-columns"]')).toBeNull();
  expectFocusOn(more);
  const toast = drawn.toasts.at(-1)!;
  expect([toast.lead, toast.detail]).toEqual(['Column deleted', '“New column”']);
  await act(async () => toast.onUndo!());
  expect(lastNames().at(-1)).toBe('New column');
});
