/**
 * A comment on a table shows in both of its drawings: the inline table and the opened one (TablePopout), with the
 * highlighter (web-highlighter, as the Viewer runs it) painting into the article that holds both.
 *
 * What regresses if this fails: a comment made in the opened table has no highlight on the inline table after
 * Close; the table's earlier comments are not drawn in the opened table; a click on the highlight in one drawing
 * does not select the comment; or removing the comment leaves its highlight in the other drawing.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { useRef, useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Block } from '../../types';
import { TableBlock } from './TableBlock';
import { TablePopout } from './TablePopout';
import { copyTableMarks, useTablePopoutMarks } from './tablePopoutMarks';

const hasDom = typeof document !== 'undefined';
// web-highlighter reads `window` when it loads.
const Highlighter = hasDom ? (await import('@plannotator/web-highlighter')).default : null;

const TABLE = [
  '| File | Change | **Owner** |',
  '| --- | --- | --- |',
  '| `apps/hook/server/config/defaults.ts` | Reads the part size | Charlie Dunn |',
  '| `packages/server/upload-handler.ts` | **Adds** the 50 MB cap | Bob Tully |',
].join('\n');
const BLOCK = { id: 'block-7', type: 'table', content: TABLE, order: 7, startLine: 1 } as Block;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let setOpen: (open: boolean) => void = () => {};
let article: HTMLElement | null = null;

function Host({ onSelect }: { onSelect: (id: string) => void }) {
  const ref = useRef<HTMLElement | null>(null);
  const [open, set] = useState(false);
  const [el, setEl] = useState<HTMLElement | null>(null);
  setOpen = set;
  useTablePopoutMarks(ref, open ? BLOCK.id : null, onSelect);
  return (
    <article ref={(n) => { ref.current = n; article = n; setEl(n); }}>
      <TableBlock block={BLOCK} />
      {open && el && <TablePopout block={BLOCK} open onClose={() => set(false)} container={el} />}
    </article>
  );
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  article = null;
});

async function mount(onSelect: (id: string) => void = () => {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Host onSelect={onSelect} />));
  const highlighter = new Highlighter!({ $root: article!, wrapTag: 'mark', style: { className: 'annotation-highlight' } });
  return highlighter;
}

const inlineTable = () => article!.querySelector(':scope > [data-block-id] table') as HTMLTableElement;
const openedTable = () => article!.querySelector('[data-popout] table') as HTMLTableElement | null;
const toggle = async (open: boolean) => {
  await act(async () => setOpen(open));
  await act(async () => { await Promise.resolve(); });
};
/** Paints a highlight over `words` in the cell holding them, as a selection there would. */
function paint(highlighter: InstanceType<NonNullable<typeof Highlighter>>, table: HTMLTableElement, words: string): string {
  const walk = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const at = n.nodeValue!.indexOf(words);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(n, at);
    range.setEnd(n, at + words.length);
    return highlighter.fromRange(range).id;
  }
  throw new Error(`no "${words}"`);
}
/** Each drawn highlight of `id` in `table`: its cell's row and column, and its words. */
const marks = (table: HTMLTableElement | null, id: string) =>
  table ? [...table.querySelectorAll(`mark[data-highlight-id="${id}"]`)].map((m) => {
    const cell = m.closest('th, td') as HTMLTableCellElement;
    return `${(cell.parentElement as HTMLTableRowElement).rowIndex}:${cell.cellIndex}:${m.textContent}`;
  }) : [];

describe.skipIf(!hasDom)('a comment on a table shows in both drawings', () => {
  test('one made in the opened table shows on the inline table, at the same words, and stays after Close', async () => {
    const highlighter = await mount();
    await toggle(true);
    const id = paint(highlighter, openedTable()!, 'the 50 MB');
    await act(async () => { await Promise.resolve(); });
    expect(marks(openedTable(), id)).toEqual(['2:1:the 50 MB']);
    expect(marks(inlineTable(), id)).toEqual(['2:1:the 50 MB']);
    await toggle(false);
    expect(openedTable()).toBeNull();
    expect(marks(inlineTable(), id)).toEqual(['2:1:the 50 MB']);
  });

  test('earlier highlights are drawn in the opened table when it opens, in the source row after a sort', async () => {
    const highlighter = await mount();
    const id = paint(highlighter, inlineTable(), 'Bob');
    const code = paint(highlighter, inlineTable(), 'server/config');
    await toggle(true);
    expect(marks(openedTable(), id)).toEqual(['2:2:Bob']);
    expect(marks(openedTable(), code)).toEqual(['1:0:server/config']);
    // Close and open again: drawn again, once.
    await toggle(false);
    await toggle(true);
    expect(marks(openedTable(), id)).toEqual(['2:2:Bob']);
    expect(marks(inlineTable(), id)).toEqual(['2:2:Bob']);
    // Sorted by Owner, Bob Tully's row is drawn first; a comment there lands on his row of the inline table.
    await act(async () => (openedTable()!.querySelectorAll('th')[2] as HTMLElement).click());
    expect(openedTable()!.querySelector('tbody tr')!.textContent).toContain('Bob Tully');
    const adds = paint(highlighter, openedTable()!, 'Adds');
    await act(async () => { await Promise.resolve(); });
    expect(marks(openedTable(), adds)).toEqual(['1:1:Adds']);
    expect(marks(inlineTable(), adds)).toEqual(['2:1:Adds']);
  });

  test('a click on either drawing selects the same comment; removing it removes both', async () => {
    const selected: string[] = [];
    const highlighter = await mount();
    highlighter.on(Highlighter!.event.CLICK, ({ id }: { id: string }) => selected.push(id));
    await toggle(true);
    const id = paint(highlighter, openedTable()!, 'Charlie Dunn');
    await act(async () => { await Promise.resolve(); });
    // The opened one first: a press outside the dialog (the inline table, here without the scrim) closes it.
    await act(async () => (openedTable()!.querySelector(`mark[data-highlight-id="${id}"]`) as HTMLElement).click());
    await act(async () => (inlineTable().querySelector(`mark[data-highlight-id="${id}"]`) as HTMLElement).click());
    expect(selected).toEqual([id, id]);
    await toggle(true);
    await act(async () => { highlighter.remove(id); });
    await act(async () => { await Promise.resolve(); });
    expect(marks(inlineTable(), id)).toEqual([]);
    expect(marks(openedTable(), id)).toEqual([]);
    expect(inlineTable().textContent).toContain('Charlie Dunn');
  });

  test('a header written in bold: its highlight lands on the same word in the opened table, not on "**Own"', async () => {
    const highlighter = await mount();
    const id = paint(highlighter, inlineTable(), 'Owner');
    await toggle(true);
    expect(marks(openedTable(), id)).toEqual(['0:2:Owner']);
  });

  test('a cell whose words differ between the two drawings gets no copy on other letters', () => {
    const doc = document.createElement('div');
    doc.innerHTML = '<table><thead><tr><th>Ready</th></tr></thead></table><table><thead><tr><th>**Ready**</th></tr></thead></table>';
    const [from, to] = [...doc.querySelectorAll('table')] as HTMLTableElement[];
    const th = from!.querySelector('th')!;
    th.innerHTML = '<mark data-highlight-id="h1">Ready</mark>';
    expect(copyTableMarks(from!, to!, true)).toBe(0);
    expect(to!.querySelector('mark')).toBeNull();
  });

  test('a highlight across two rows is drawn again in a row that comes back when the filter is cleared', async () => {
    const highlighter = await mount();
    const cells = [...inlineTable().querySelectorAll('tbody td')];
    const range = document.createRange();
    const owner = document.createTreeWalker(cells[2]!, NodeFilter.SHOW_TEXT).nextNode()!;
    const path = document.createTreeWalker(cells[3]!, NodeFilter.SHOW_TEXT).nextNode()!;
    range.setStart(owner, owner.nodeValue!.indexOf('Dunn'));
    range.setEnd(path, 'packages'.length);
    const id = highlighter.fromRange(range).id;
    await toggle(true);
    expect(marks(openedTable(), id)).toEqual(['1:2:Dunn', '2:0:packages']);
    const filter = article!.querySelector('[data-popout] input') as HTMLInputElement;
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, value);
        filter.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => { await Promise.resolve(); });
    };
    await type('Bob');
    expect(marks(openedTable(), id)).toEqual(['1:0:packages']);
    await type('');
    expect(marks(openedTable(), id)).toEqual(['1:2:Dunn', '2:0:packages']);
  });

  test('a copy made while the comment is selected does not keep the two-second "focused" look', async () => {
    const highlighter = await mount();
    const id = paint(highlighter, inlineTable(), 'Bob');
    inlineTable().querySelector(`mark[data-highlight-id="${id}"]`)!.classList.add('focused');
    await toggle(true);
    const copy = openedTable()!.querySelector(`mark[data-highlight-id="${id}"]`)!;
    expect(copy.textContent).toBe('Bob');
    expect(copy.classList.contains('focused')).toBe(false);
  });

  test('a highlight the Viewer draws itself (a restore by its words) is copied too, and its copy selects it', async () => {
    const selected: string[] = [];
    await mount((id) => selected.push(id));
    const cell = inlineTable().querySelector('tbody tr td:nth-child(2)')!;
    const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const text = walk.nextNode()!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 5);
    const mark = document.createElement('mark');
    mark.className = 'annotation-highlight comment';
    mark.dataset.bindId = 'ann-restored';
    range.surroundContents(mark);
    await toggle(true);
    const copy = openedTable()!.querySelector('mark[data-bind-id="ann-restored"]') as HTMLElement;
    expect(copy.textContent).toBe('Reads');
    expect(copy.className).toBe('annotation-highlight comment');
    copy.click();
    expect(selected).toEqual(['ann-restored']);
  });
});
