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

export function tableRowLineRangeForMarks(marks: readonly HTMLElement[], blockId: string) {
  if (!blockId || marks.length === 0) return undefined;
  let first = Infinity;
  let last = -Infinity;
  for (const mark of marks) {
    const offset = mark.closest<HTMLElement>('tr[data-table-line-offset]')?.dataset.tableLineOffset;
    if (offset === undefined || mark.closest<HTMLElement>('[data-block-id]')?.dataset.blockId !== blockId) return undefined;
    first = Math.min(first, Number(offset));
    last = Math.max(last, Number(offset));
  }
  return { first, last };
}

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

/**
 * Wraps the cell's words from `start` to `end` in copies of `mark`, one per text node, as the highlighter does.
 * Only when those are the mark's own words: a cell whose two drawings differ (a header drawn otherwise, any drift)
 * gets no copy rather than one on other letters.
 */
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
  const words = pieces.map(([t, from, to]) => t.data.slice(from, to)).join('');
  if (words !== textNodes(mark).map((t) => t.data).join('')) return false;
  // Last first: splitting a later text node leaves the earlier ones' offsets as they were.
  for (const [t, from, to] of pieces.reverse()) {
    const range = cell.ownerDocument.createRange();
    range.setStart(t, from);
    range.setEnd(t, to);
    const copy = mark.cloneNode(false) as HTMLElement;
    // A selected comment's marks are `focused` for two seconds, and only the marks that were there lose it.
    copy.classList.remove('focused');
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
  // By highlight and cell: a highlight across two rows is drawn again in a row that comes back (a filter cleared)
  // while its other row kept its copy.
  const there = new Set<string>();
  for (const m of to.querySelectorAll(MARK)) {
    const id = idOf(m);
    const cell = m.closest<HTMLTableCellElement>('th, td');
    const key = cell && cell.closest('table') === to ? cellKey(cell, toOpened) : null;
    if (id && key) there.add(`${id}\n${key}`);
  }
  const cells = cellsOf(to, toOpened);
  let copied = 0;
  for (const mark of from.querySelectorAll(MARK)) {
    const id = idOf(mark);
    const cell = mark.closest<HTMLTableCellElement>('th, td');
    if (!id || !cell || cell.closest('table') !== from) continue;
    const key = cellKey(cell, !toOpened);
    if (!key || there.has(`${id}\n${key}`)) continue;
    const target = cells.get(key);
    const span = target ? spanIn(cell, mark) : null;
    if (target && span && wrap(target, span[0], span[1], mark, onSelect)) copied++;
  }
  return copied;
}

const attr = (value: string) => value.replace(/["\\]/g, '\\$&');

/** The table `blockId`'s two drawings in `root`: the opened one (inside `[data-popout]`) and the inline one. */
function drawingsOf(root: Element, blockId: string): { opened: HTMLTableElement | null; inline: HTMLTableElement | null } {
  let opened: HTMLTableElement | null = null;
  let inline: HTMLTableElement | null = null;
  for (const el of root.querySelectorAll(`[data-block-id="${attr(blockId)}"]`)) {
    const table = el.querySelector('table');
    if (!table) continue;
    if (el.closest('[data-popout]')) opened ??= table;
    else inline ??= table;
  }
  return { opened, inline };
}

/** web-highlighter's stored position: the parent element (its tag, its index among every element of that tag under
 *  the root) and the text offset inside it. */
interface TextMeta {
  parentTagName: string;
  parentIndex: number;
  textOffset: number;
}

/** The element in the inline table that holds what `el` (inside the opened table) holds, or null. */
function inlineTwin(root: Element, popout: Element, el: Element): Element | null {
  const cell = el.closest<HTMLTableCellElement>('th, td');
  const opened = cell?.closest('table');
  const blockId = opened?.closest('[data-block-id]')?.getAttribute('data-block-id');
  if (!cell || !opened || !blockId || !popout.contains(opened)) return null;
  const { inline } = drawingsOf(root, blockId);
  const key = cellKey(cell, true);
  const twin = inline && key ? cellsOf(inline, false).get(key) : undefined;
  if (!twin) return null;
  // A header's words sit in a wrapper beside its sort arrows; a body cell's straight in the cell.
  const content = cell.querySelector('[data-cell-text]') ?? cell;
  if (el === cell || el === content) return twin;
  if (!content.contains(el)) return null;
  const at = Array.from(content.getElementsByTagName(el.tagName)).indexOf(el);
  return twin.getElementsByTagName(el.tagName)[at] ?? null;
}

/**
 * A selection's end inside the opened table, as the same words of the inline table: the opened table is gone after
 * Close and after a reload, so a position stored inside it restores onto the first match of its words anywhere in
 * the table (another row of a column of "pass"). The same cell (`data-row` and column, as the copies use), the
 * same element in it, the same text offset; the index counts no element of the opened table. The opened table is
 * portaled to the end of the root, so an element before it keeps the index it has live.
 */
export function metaOutOfTablePopout<M extends TextMeta>(root: Element | null, meta: M): M;
export function metaOutOfTablePopout<M extends TextMeta>(root: Element | null, meta: M | undefined): M | undefined;
export function metaOutOfTablePopout<M extends TextMeta>(root: Element | null, meta: M | undefined): M | undefined {
  if (!root || !meta || !Number.isInteger(meta.parentIndex) || meta.parentIndex < 0) return meta;  const popout = root.querySelector('[data-popout]');
  if (!popout) return meta;
  const live = root.getElementsByTagName(meta.parentTagName)[meta.parentIndex];
  if (!live || !popout.contains(live)) return meta;
  const twin = inlineTwin(root, popout, live);
  if (!twin) return meta;
  const index = Array.from(root.getElementsByTagName(twin.tagName)).filter((e) => !popout.contains(e)).indexOf(twin);
  return index < 0 ? meta : { ...meta, parentTagName: twin.tagName, parentIndex: index };
}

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
      const { opened, inline } = drawingsOf(root, blockId);
      // Every keystroke in the filter is a mutation: a table with no highlight in either drawing costs a lookup.
      if (!opened || !inline || !(opened.querySelector(MARK) || inline.querySelector(MARK))) return;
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
