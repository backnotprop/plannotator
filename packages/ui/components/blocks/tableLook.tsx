import type React from 'react';
import { FIRST_COLUMN_WRAP_CHARS, visibleText, type TableShape, type TableView } from './tableShape';

/** Which edges of a scrolled table have more beyond them. */
export interface TableEdges {
  start: boolean;
  end: boolean;
  bottom: boolean;
}

type Attrs = {
  className?: string;
  style?: React.CSSProperties;
  role?: string;
  tabIndex?: number;
  'aria-label'?: string;
  'data-label'?: string;
};

export interface TableLook {
  frame: string;
  scroller: Attrs;
  table: Attrs;
  thead: Attrs;
  headRow: Attrs;
  th: (j: number) => Attrs;
  tbody: Attrs;
  row: Attrs;
  td: (j: number, cell: string) => Attrs;
}

/** The grid: what every table drew before, and what a wide window still draws, class for class. */
const GRID: TableLook = {
  frame: 'relative my-4',
  scroller: { className: 'overflow-x-auto' },
  table: { className: 'min-w-full border-collapse text-sm [overflow-wrap:normal]' },
  thead: {},
  headRow: { className: 'border-b border-border' },
  th: () => ({ className: 'px-3 py-2 text-start font-semibold text-foreground/90 bg-muted/30' }),
  tbody: {},
  row: { className: 'border-b border-border/50 hover:bg-muted/20' },
  td: () => ({ className: 'px-3 py-2 text-foreground/80' }),
};

/** The hint that a table has more to its right: a soft shade on the frame's right edge, shown while there is. */
const END_FADE = "after:pointer-events-none after:absolute after:top-0 after:right-0 after:bottom-[var(--pn-table-foot,0px)] after:z-[5] after:w-7 after:bg-gradient-to-l after:from-foreground/[0.10] after:to-transparent after:transition-opacity after:duration-150 after:content-['']";

/**
 * The grid wider than its column (a wide window; useGridEdges): it scrolls in its own scroller, and the frame
 * takes the scrolled table's fade while more of it is off to the right. A grid that fits is GRID itself.
 */
function gridLook(edges: TableEdges): TableLook {
  if (!edges.start && !edges.end) return GRID;
  return { ...GRID, frame: `${GRID.frame} ${END_FADE} ${edges.end ? 'after:opacity-100' : 'after:opacity-0'}` };
}

const DASH = /^(—|–|-)$/;

const tableName = (headers: string[]) => {
  const named = headers.map(visibleText).filter(Boolean);
  return `Table: ${named.slice(0, 3).join(', ')}${named.length > 3 ? ', …' : ''}`;
};

/**
 * Blocks: one block per row, the first cell its title, every other cell on its own line after its header's words.
 * The header's words are drawn from `data-label` (CSS), not written into the cell, so the cell's text is what the
 * author wrote. `display: block` drops a table's own roles, so they are given back: a screen reader still has a
 * table whose rows are named by their first cell, with the real column headers in a header row it alone reads.
 */
function blocksLook(headers: string[]): TableLook {
  const labels = headers.map((h) => visibleText(h));
  return {
    frame: 'relative my-4',
    scroller: {},
    table: { className: 'block w-full text-sm [overflow-wrap:anywhere]', role: 'table', 'aria-label': tableName(headers) },
    thead: { className: 'sr-only', role: 'rowgroup' },
    headRow: { role: 'row' },
    th: () => ({ role: 'columnheader' }),
    tbody: { className: 'block border-y border-border/60', role: 'rowgroup' },
    row: { className: 'block border-t border-border/60 py-2.5 first:border-t-0', role: 'row' },
    td: (j, cell) => {
      if (j === 0) return { className: 'block font-semibold text-foreground', role: 'rowheader' };
      const text = cell.trim();
      // Not drawn, but still read: a cell hidden from the accessibility tree would shift every later cell of the
      // row under the previous column's header.
      if (!text || DASH.test(text)) return { className: 'sr-only', role: 'cell' };
      const label = labels[j];
      return label
        ? {
            className: 'mt-1 block text-foreground/90 before:font-medium before:text-muted-foreground before:content-[attr(data-label)]',
            role: 'cell',
            'data-label': `${label}: `,
          }
        : { className: 'mt-1 block text-foreground/90', role: 'cell' };
    },
  };
}

/**
 * Scroll: the grid keeps its width and scrolls sideways. The first column stays pinned (an opaque fill, the
 * page's own colour from --pn-table-bg), with a shadow once something is under it; number columns sit right in
 * tabular figures; a long table keeps its header in view. Short cells keep one line; a long first column wraps.
 * Widths are inline so a host's own cell minimum (the Inbox's 6em phone rule) does not win.
 */
function scrollLook(headers: string[], shape: TableShape, long: boolean, edges: TableEdges): TableLook {
  const numeric = new Set(shape.numericColumns);
  const wrapFirst = (shape.colMax[0] ?? 0) > FIRST_COLUMN_WRAP_CHARS;
  const size = (j: number): Attrs =>
    j === 0 && wrapFirst
      ? // A long token (a path in inline code) breaks inside the pinned cell rather than running under the next one.
        { className: '[overflow-wrap:anywhere]', style: { minWidth: '8em', maxWidth: '10em' } }
      : { className: 'whitespace-nowrap', style: { minWidth: 0 } };
  // A cell aligns to its own starting side (`dir="auto"` per cell: the right for Hebrew or Arabic). The columns keep
  // their order, so the pinned first column stays on the left (`left-0`, not `start-0`, which an RTL cell would
  // pin to the right).
  const align = (j: number) => (numeric.has(j) ? 'text-right tabular-nums' : 'text-start');
  const pinned = `sticky left-0 ${edges.start ? 'shadow-[8px_0_8px_-8px_rgba(0,0,0,0.28)]' : ''}`;
  const cls = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');
  // The fades sit on the frame (not in the scroller, where they would scroll away), clear of "Open table" below it.
  const fade = END_FADE;
  const bottomFade = "before:pointer-events-none before:absolute before:inset-x-0 before:bottom-[var(--pn-table-foot,0px)] before:z-[5] before:h-8 before:bg-gradient-to-t before:from-[var(--pn-table-bg,var(--background))] before:to-transparent before:transition-opacity before:duration-150 before:content-['']";
  return {
    frame: cls('relative my-4', fade, edges.end ? 'after:opacity-100' : 'after:opacity-0', long && bottomFade, long && (edges.bottom ? 'before:opacity-100' : 'before:opacity-0')),
    scroller: {
      className: cls('overflow-x-auto overscroll-x-contain rounded-[2px] focus-visible:outline-2 focus-visible:outline-primary/60', long && 'max-h-[min(70svh,560px)] overflow-y-auto'),
      role: 'region',
      tabIndex: 0,
      'aria-label': tableName(headers),
    },
    table: { className: 'min-w-full border-separate border-spacing-0 text-sm [overflow-wrap:normal]' },
    thead: {},
    headRow: {},
    th: (j) => {
      const s = size(j);
      return {
        className: cls(
          'border-b border-border px-3 py-2 align-bottom font-semibold text-foreground/90 whitespace-nowrap [background:color-mix(in_oklab,var(--muted)_30%,var(--pn-table-bg,var(--background)))]',
          align(j),
          long && (j === 0 ? 'top-0' : 'sticky top-0 z-[2]'),
          j === 0 && `${pinned} z-[3]`,
        ),
        style: s.style,
      };
    },
    tbody: {},
    row: {},
    td: (j) => {
      const s = size(j);
      return {
        className: cls(
          'border-b border-border/50 px-3 py-2 align-top text-foreground/80',
          align(j),
          s.className,
          j === 0 && `${pinned} z-[1] [background:var(--pn-table-bg,var(--background))]`,
        ),
        style: s.style,
      };
    },
  };
}

export function tableLook(view: TableView, headers: string[], shape: TableShape, long: boolean, edges: TableEdges): TableLook {
  if (view === 'blocks') return blocksLook(headers);
  if (view === 'scroll') return scrollLook(headers, shape, long, edges);
  return gridLook(edges);
}
