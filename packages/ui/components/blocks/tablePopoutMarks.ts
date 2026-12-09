import { useEffect, useRef, type RefObject } from 'react';

/**
 * One table, two drawings: the inline table and its opened copy (TablePopout), both inside the Viewer's article,
 * so the highlighter paints whichever one a selection is in. A comment's highlight lives in the drawing it was
 * painted in; this keeps the two the same while the table is open. A highlight in one is drawn into the other at
 * the same words of the same cell: a comment made in the opened table shows on the inline table after Close, and
 * the table's earlier comments show in the opened one.
 *
 * The copy is the highlight's own element (its id and classes), so the highlighter treats it as its own: a click
 * on it selects the same comment, a class it sets lands on both, and removing the comment (web-highlighter's
 * remove, the Viewer's removeHighlight) unwraps every element with that id in the page, both drawings at once.
 */

/** A highlight the highlighter paints (web-highlighter's `data-highlight-id`) or draws itself (`data-bind-id`). */
const MARK = 'mark[data-highlight-id], mark.annotation-highlight[data-bind-id]';

const idOf = (mark: Element): string | null => mark.getAttribute('data-highlight-id') ?? mark.getAttribute('data-bind-id');

/**
 * Where a cell sits: the header's column, or a body row's source row and column. The opened table's rows carry
 * their source row (`data-row`) because a sort or a filter reorders them; the inline table's rows are in source
 * order.
 */
function cellKey(cell: HTMLTableCellElement, opened: boolean): string | null {
  const tr = cell.parentElement as HTMLTableRowElement | null;
  const section = tr?.parentElement?.tagName;
  if (!tr || !section) return null;
  if (section === 'THEAD') return `h:${cell.cellIndex}`;
  if (section !== 'TBODY') return null;
  const row = opened ? tr.getAttribute('data-row') : String(tr.sectionRowIndex);
  return row == null ? null : `b:${row}:${cell.cellIndex}`;
}

function cellsOf(table: HTMLTableElement, opened: boolean): Map<string, HTMLTableCellElement> {
  const out = new Map<string, HTMLTableCellElement>();
  for (const cell of table.querySelectorAll<HTMLTableCellElement>('th, td')) {
    if (cell.closest('table') !== table) continue;
    const key = cellKey(cell, opened);
    if (key) out.set(key, cell);
  }
  return out;
}

function textNodes(el: Element): Text[] {
  const out: Text[] = [];
  const walk = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) out.push(n as Text);
  return out;
}

/** The mark's words as offsets into its cell's text. */
function spanIn(cell: Element, mark: Element): [number, number] | null {
  const inMark = textNodes(mark);
  if (inMark.length === 0) return null;
  let pos = 0;
  for (const t of textNodes(cell)) {
    if (t === inMark[0]) {
      const length = inMark.reduce((sum, n) => sum + n.length, 0);
      return length > 0 ? [pos, pos + length] : null;
    }
    pos += t.length;
  }
  return null;
}

/** Wraps the cell's words from `start` to `end` in copies of `mark`, one per text node, as the highlighter does. */
function wrap(cell: Element, start: number, end: number, mark: Element, onSelect?: (id: string) => void): boolean {
  const pieces: [Text, number, number][] = [];
  let pos = 0;
  for (const t of textNodes(cell)) {
    const from = Math.max(start, pos);
    const to = Math.min(end, pos + t.length);
    if (to > from) pieces.push([t, from - pos, to - pos]);
    pos += t.length;
    if (pos >= end) break;
  }
  if (pos < end) return false;
  // Last first: splitting a later text node leaves the earlier ones' offsets as they were.
  for (const [t, from, to] of pieces.reverse()) {
    const range = cell.ownerDocument.createRange();
    range.setStart(t, from);
    range.setEnd(t, to);
    const copy = mark.cloneNode(false) as HTMLElement;
    // The highlighter's own marks are clicked through its listener on the article; one it drew itself has its
    // listener on the element, which a copy does not take.
    const id = copy.getAttribute('data-bind-id');
    if (id && !copy.hasAttribute('data-highlight-id') && onSelect) copy.addEventListener('click', () => onSelect(id));
    range.surroundContents(copy);
  }
  return pieces.length > 0;
}

/**
 * Draws into `to` every highlight `from` has that `to` has none of, at the same words of the same cell.
 * `toOpened`: whether `to` is the opened table. Returns how many marks were copied.
 */
export function copyTableMarks(from: HTMLTableElement, to: HTMLTableElement, toOpened: boolean, onSelect?: (id: string) => void): number {
  const there = new Set<string>();
  for (const m of to.querySelectorAll(MARK)) {
    const id = idOf(m);
    if (id) there.add(id);
  }
  const cells = cellsOf(to, toOpened);
  let copied = 0;
  for (const mark of from.querySelectorAll(MARK)) {
    const id = idOf(mark);
    if (!id || there.has(id)) continue;
    const cell = mark.closest<HTMLTableCellElement>('th, td');
    if (!cell || cell.closest('table') !== from) continue;
    const key = cellKey(cell, !toOpened);
    const target = key ? cells.get(key) : undefined;
    const span = target ? spanIn(cell, mark) : null;
    if (target && span && wrap(target, span[0], span[1], mark, onSelect)) copied++;
  }
  return copied;
}

const attr = (value: string) => value.replace(/["\\]/g, '\\$&');

/**
 * While the table `blockId` is open, keeps its two drawings' highlights the same, both ways, for as long as it is
 * open: when it opens, as the opened table draws, and whenever a highlight is painted in either.
 */
export function useTablePopoutMarks(
  containerRef: RefObject<HTMLElement | null>,
  blockId: string | null,
  onSelect?: (id: string) => void,
): void {
  const select = useRef(onSelect);
  select.current = onSelect;
  useEffect(() => {
    const root = containerRef.current;
    if (!root || !blockId || typeof MutationObserver !== 'function') return;
    const sync = () => {
      const blocks = root.querySelectorAll(`[data-block-id="${attr(blockId)}"]`);
      let opened: HTMLTableElement | null = null;
      let inline: HTMLTableElement | null = null;
      for (const el of blocks) {
        const table = el.querySelector('table');
        if (!table) continue;
        if (el.closest('[data-popout]')) opened ??= table;
        else inline ??= table;
      }
      if (!opened || !inline) return;
      const onClick = (id: string) => select.current?.(id);
      copyTableMarks(inline, opened, true, onClick);
      copyTableMarks(opened, inline, false, onClick);
    };
    // Its own copies wake it once more, and find nothing left to copy.
    const observer = new MutationObserver(sync);
    observer.observe(root, { childList: true, subtree: true });
    sync();
    return () => observer.disconnect();
  }, [containerRef, blockId]);
}
