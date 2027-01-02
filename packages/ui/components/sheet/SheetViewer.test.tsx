/**
 * The sheet viewer over a real workbook read by the real reader (registered in-thread through the host
 * slot, as a host registers its worker). What regresses if these fail:
 * - selecting a cell does not open the shared comment box (`CommentPopover`), or the comment it writes is not a sheet
 *   comment (its anchor: sheet, cell, the cell's text, its row and column labels, its formula; `originalText`
 *   `Revenue!C7 = 1,350,000`);
 * - words typed in the box are lost when it closes, when a save is refused, or when the host takes them as the file
 *   closes and opens them again (`SheetViewerHandle`);
 * - a written comment gets no badge on its cell;
 * - a drag selects the wrong range;
 * - a comment whose sheet was renamed, or whose cell's text changed, is not reported unanchored (the "Unanchored"
 *   chip), or one that still lands is;
 * - a hyperlink renders as a link, hidden sheets are not marked, or an `.xlsm` does not say it contains macros;
 * - the grid does not look as Excel draws it: a frozen header scrolls away, a hidden column is drawn (or leaves no
 *   mark), widths and heights are not the file's, a cell's font, fill, `[Red]` colour or alignment is lost, or long
 *   text does not run over its empty neighbours (also in a frozen row);
 * - a range over several columns is named by its first column alone (its anchor carries the last column's label);
 * - a comment's mark is drawn over the frozen pane once the sheet scrolls, or its badge sits outside its cells;
 * - a number or a date too wide for its column is cut instead of shown as "####";
 * - a sheet taller than a browser can size does not scroll to its last row, or places boxes at its full px (millions),
 *   past where Firefox stops placing them.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation } from '../../types';
import type { AnnotationRestoreReport } from '../../hooks/useAnnotationHighlighter';
import { setSheetParser } from '../../utils/sheet';
import { pipelineWorkbook, revenueWorkbook, styledWorkbook } from '../../test-setup/sheetWorkbook';
import { parseSheetWorkbook } from './sheetModel';
import { GRID_HEIGHT_MAX } from './sheetGrid';
import { makeFormula } from '@office-kit/xlsx/cell';
import { setCell, setColumnWidth, setFreezePanes } from '@office-kit/xlsx/worksheet';
import { resetCommentDrafts } from '../CommentPopover';
import { SHEET_NO_RESULT_NOTE, SheetViewer, type SheetViewerHandle } from './SheetViewer';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  setSheetParser(null);
  resetCommentDrafts();
  if (hasDom) document.body.replaceChildren();
});

async function mount(element: React.ReactElement): Promise<HTMLElement> {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  for (let i = 0; i < 50 && host.querySelector('[data-sheet-viewer]') === null; i += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  }
  return host;
}

const cell = (host: HTMLElement, name: string) => host.querySelector<HTMLElement>(`[data-sheet-cell="${name}"]`)!;

async function select(host: HTMLElement, from: string, to: string) {
  await act(async () => {
    cell(host, from).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    cell(host, to).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    cell(host, to).dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
}

/** The shared comment box (portalled to the page) and its words. */
const popover = () => document.querySelector<HTMLElement>('[data-comment-popover]');
const field = () => popover()!.querySelector<HTMLTextAreaElement>('textarea')!;

/** Save the box's words with Mod+Enter, as a person (or a host taking them as the file closes) does. */
async function send() {
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
  });
}

async function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe.if(hasDom)('SheetViewer', () => {
  test('another workbook in the same viewer never gets the words of the last one', async () => {
    const [one, two] = [await pipelineWorkbook([['Deal', 'Status'], ['Acme', 'Open']]), await pipelineWorkbook([['Deal', 'Status'], ['Acme', 'Open'], ['Beta', 'Won']])];
    const viewer = (data: Uint8Array, scope: string) => <SheetViewer data={data} draftScope={scope} onAddAnnotation={() => {}} />;
    const show = async (data: Uint8Array, scope: string, has: string) => {
      await act(async () => root!.render(viewer(data, scope)));
      for (let i = 0; i < 50 && (cell(host, 'A3') !== null) !== (has === 'A3'); i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    };
    const host = await mount(viewer(one, 'one'));
    await select(host, 'B2', 'B2');
    await type(field(), 'Signed on Friday');
    await show(two, 'two', 'A3');
    expect(popover()).toBeNull();
    await select(host, 'B2', 'B2');
    expect(field().value).toBe('');
    await show(one, 'one', '');
    await select(host, 'B2', 'B2');
    expect(field().value).toBe('Signed on Friday');
  });

  test('select a cell, the comment box opens, the comment is anchored and badged', async () => {
    const bytes = await revenueWorkbook();
    const added: Annotation[] = [];
    function Host() {
      const [annotations, setAnnotations] = useState<Annotation[]>([]);
      return (
        <SheetViewer
          data={bytes}
          annotations={annotations}
          onAddAnnotation={(ann) => {
            added.push(ann);
            setAnnotations((list) => [...list, ann]);
          }}
        />
      );
    }
    const host = await mount(<Host />);
    expect(cell(host, 'C7').textContent).toBe('1,350,000');
    expect(cell(host, 'C7').title).toBe('=SUM(C2:C6)');

    await select(host, 'C7', 'C7');
    expect(popover()).not.toBeNull();
    expect(popover()!.textContent).toContain('Revenue!C7 = 1,350,000');
    await type(field(), 'Exclude the one-off Acme deal from this total.');
    await send();

    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      blockId: 'sheet',
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.COMMENT,
      text: 'Exclude the one-off Acme deal from this total.',
      originalText: 'Revenue!C7 = 1,350,000',
      sheetAnchor: { v: 1, sheet: 'Revenue', range: 'C7', fingerprint: '1,350,000', headers: { row: 'EMEA', col: 'Q3' }, formula: '=SUM(C2:C6)' },
    });
    expect(popover()).toBeNull();
    expect(host.querySelector('[data-sheet-badge="1"]')).not.toBeNull();
  });

  test('a formula with no saved result shows its formula, dimmed, and says so on hover', async () => {
    const bytes = await revenueWorkbook((wb) => setCell(wb.sheets[0]!.sheet as Parameters<typeof setCell>[0], 6, 6, makeFormula('D6*E6')));
    const host = await mount(<SheetViewer data={bytes} />);
    const shown = cell(host, 'F6');
    expect(shown.querySelector('[data-sheet-no-result]')!.textContent).toBe('=D6*E6');
    expect(shown.title).toBe(`=D6*E6 (${SHEET_NO_RESULT_NOTE})`);
    expect(SHEET_NO_RESULT_NOTE).toBe('no saved result; formulas are not calculated');
  });

  test('words typed and closed come back on the same cells; a refused save puts them back in the box', async () => {
    let refuse = true;
    const added: Annotation[] = [];
    const host = await mount(
      <SheetViewer
        data={await revenueWorkbook()}
        draftScope="att_1:current"
        onAddAnnotation={async (ann) => {
          added.push(ann);
          return !refuse;
        }}
      />,
    );
    await select(host, 'C7', 'C7');
    await type(field(), 'Half a thought');
    // Escape closes the box; the words wait for these cells.
    await act(async () => {
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(popover()).toBeNull();
    await select(host, 'C2', 'C2');
    expect(field().value).toBe('');
    await act(async () => {
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await select(host, 'C7', 'C7');
    expect(field().value).toBe('Half a thought');
    // The host refuses the save (another computer too old for it): the box opens again on C7 with the words.
    await send();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(added).toHaveLength(1);
    expect(field().value).toBe('Half a thought');
    expect(popover()!.textContent).toContain('Revenue!C7');
    refuse = false;
    await send();
    expect(added).toHaveLength(2);
    expect(popover()).toBeNull();
  });

  test('a host keeping the file\'s comments reads the one being written and opens it again', async () => {
    const ref = React.createRef<SheetViewerHandle>();
    const added: Annotation[] = [];
    const ready: number[] = [];
    const host = await mount(
      <SheetViewer
        ref={ref}
        data={await revenueWorkbook()}
        onAddAnnotation={(ann) => {
          added.push(ann);
        }}
        onReady={() => ready.push(1)}
      />,
    );
    expect(ready.length).toBeGreaterThan(0);
    expect(ref.current!.peekComment()).toBeNull();
    await select(host, 'C2', 'C3');
    expect(ref.current!.peekComment()).toMatchObject({ text: '', sheetAnchor: { sheet: 'Revenue', range: 'C2:C3' } });
    // The file closed with words in the box: the host took them as a comment ...
    await type(field(), 'Check these two');
    await send();
    const kept = added.pop()!;
    expect(popover()).toBeNull();
    // ... and, the file open again, the box opens on the same cells with them.
    await act(async () => {
      expect(ref.current!.reopenComment(kept)).toBe('opened');
    });
    expect(field().value).toBe('Check these two');
    expect(popover()!.textContent).toContain('Revenue!C2:C3');
    // Another kept one never takes the box from under it: it waits.
    await act(async () => {
      expect(ref.current!.reopenComment({ ...kept, text: 'Another', sheetAnchor: { ...kept.sheetAnchor!, sheet: 'Gone' } })).toBe('kept');
    });
    expect(field().value).toBe('Check these two');
  });

  test('a drag selects the range it covers', async () => {
    const added: Annotation[] = [];
    const host = await mount(<SheetViewer data={await revenueWorkbook()} onAddAnnotation={(ann) => void added.push(ann)} />);
    await select(host, 'C3', 'C2');
    expect(popover()!.textContent).toContain('Revenue!C2:C3 = 1000000, 350000');
    await type(field(), 'Check these');
    await send();
    expect(added[0]!.sheetAnchor).toMatchObject({ range: 'C2:C3', fingerprint: '1000000' });
  });

  test('a renamed sheet or a changed cell leaves the comment unanchored', async () => {
    const comment = (id: string, anchor: Annotation['sheetAnchor']): Annotation => ({
      id, blockId: 'sheet', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text: 'x', originalText: 'x', createdA: 1, sheetAnchor: anchor,
    });
    const reports: AnnotationRestoreReport[] = [];
    const host = await mount(
      <SheetViewer
        data={await revenueWorkbook()}
        annotations={[
          comment('lands', { v: 1, sheet: 'Revenue', range: 'C7', fingerprint: '1,350,000' }),
          comment('renamed', { v: 1, sheet: 'Revenue 2025', range: 'C7', fingerprint: '1,350,000' }),
          comment('changed', { v: 1, sheet: 'Revenue', range: 'C7', fingerprint: '1,200,000' }),
        ]}
        onRestoreReport={(report) => reports.push(report)}
      />,
    );
    expect(reports.at(-1)).toEqual({ attempted: ['lands', 'renamed', 'changed'], unanchored: ['renamed', 'changed'] });
    expect(host.querySelectorAll('[data-sheet-badge]')).toHaveLength(1);
  });

  test('links are text, hidden sheets are marked, macros are noted in the formula bar', async () => {
    const bytes = await revenueWorkbook((wb) => {
      wb.vbaProject = new Uint8Array([1, 2, 3]);
      wb.fileFormat = 'xlsm';
    });
    const host = await mount(<SheetViewer data={bytes} />);
    expect(host.querySelector('a')).toBeNull();
    expect(cell(host, 'A12').textContent).toBe('Pricing page');
    expect(cell(host, 'A12').title).toBe('Link: https://example.com/pricing');
    expect(host.querySelector('[data-sheet-tab="Scratch"]')!.textContent).toBe('Scratch (hidden)');
    expect(host.querySelector('[data-sheet-tab="Config"]')!.textContent).toBe('Config (very hidden)');
    const macros = host.querySelector('[data-sheet-macros]')!;
    expect(macros.textContent).toBe('Contains macros (not run)');
    expect(macros.closest('[data-sheet-formula-bar]') ?? macros.parentElement?.querySelector('[data-sheet-formula-bar]')).not.toBeNull();
    expect(host.querySelector('[data-sheet-merged]')!.textContent).toBe('Merged note');
  });

  test('frozen panes stay, hidden rows and columns are left out and marked, cells look as in Excel', async () => {
    const host = await mount(<SheetViewer data={await styledWorkbook()} />);
    const scroller = host.querySelector<HTMLElement>('[data-sheet-viewer] .overflow-auto')!;
    const a1 = cell(host, 'A1');
    // Column A is 30 characters (210 px), row 2 is 45 pt (60 px); row 1, with no stored height, fits its 14 pt
    // header (26 px, Excel's autofit).
    expect(a1.style.width).toBe('210px');
    expect(cell(host, 'A2').style.height).toBe('60px');
    expect(cell(host, 'A2').style.top).toBe(`${20 + 26}px`);
    // Row 3 and column D are hidden: never drawn, and marked in the headings.
    expect(host.querySelector('[data-sheet-cell="A3"]')).toBeNull();
    expect(host.querySelector('[data-sheet-cell="D4"]')).toBeNull();
    expect(host.querySelector('[data-sheet-hidden-col="D"]')).not.toBeNull();
    expect(host.querySelector('[data-sheet-hidden-row="3"]')).not.toBeNull();
    // Row 4 follows row 2 directly; addresses stay the file's.
    expect(cell(host, 'A4').style.top).toBe(`${20 + 26 + 60}px`);
    // The header's look, the theme colour with its tint, the [Red] negative, Excel's default alignment.
    expect(a1.style.fontWeight).toBe('700');
    expect(a1.style.backgroundColor).toMatch(/#ffff00|rgb\(255, 255, 0\)/iu);
    expect(a1.style.borderTop).toContain('solid');
    expect(cell(host, 'B1').style.backgroundColor).toMatch(/#c55a11|rgb\(197, 90, 17\)/iu);
    expect(cell(host, 'A4').style.color).toMatch(/#ff0000|rgb\(255, 0, 0\)/iu);
    expect(cell(host, 'A4').style.textAlign).toBe('right');
    expect(cell(host, 'A5').style.textAlign).toBe('center');
    expect(cell(host, 'B5').style.textAlign).toBe('left');
    expect(cell(host, 'A2').style.whiteSpace).toBe('pre-wrap');
    // Long text runs over its empty neighbour.
    expect(cell(host, 'B5').querySelector('[data-sheet-spill]')).not.toBeNull();

    // Scrolled down and right: row 1 and column A (frozen at B2) stay in view.
    await act(async () => {
      scroller.scrollTop = 800;
      scroller.scrollLeft = 300;
      scroller.dispatchEvent(new Event('scroll'));
    });
    // The browser keeps them there: they are in the panes that stick to the top and the left, at their own place.
    const paneOf = (el: HTMLElement) => el.closest('[data-sheet-pane]')?.getAttribute('data-sheet-pane') ?? 'body';
    expect(['A1', 'B1', 'A50', 'B50'].map((name) => paneOf(cell(host, name)))).toEqual(['corner', 'rows', 'cols', 'body']);
    expect([cell(host, 'A1').style.top, cell(host, 'A1').style.left]).toEqual(['20px', '52px']);
    expect(host.querySelector('[data-sheet-hidden-col="D"]')).not.toBeNull();
    expect(host.querySelector('[data-sheet-cell="D4"]')).toBeNull();
    expect(paneOf(host.querySelector<HTMLElement>('[data-sheet-row-head="1"]')!)).toBe('corner');
    expect(paneOf(host.querySelector<HTMLElement>('[data-sheet-row-head="50"]')!)).toBe('cols');
  });
  test('a small scroll draws nothing again', async () => {
    const host = await mount(<SheetViewer data={await styledWorkbook()} />);
    const scroller = host.querySelector<HTMLElement>('[data-sheet-viewer] .overflow-auto')!;
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(scroller, { subtree: true, childList: true, attributes: true });
    await act(async () => {
      scroller.scrollTop = 10;
      scroller.dispatchEvent(new Event('scroll'));
    });
    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(changes).toHaveLength(0);
  });
  test('text that runs over from a frozen column goes on in the scrolling cells, not over them', async () => {
    const bytes = await revenueWorkbook((wb) => {
      const ws = wb.sheets[0]!.sheet as Parameters<typeof setCell>[0];
      setCell(ws, 4, 1, 'A note on the regions, longer than its column');
      setFreezePanes(ws, 'B1');
    });
    const host = await mount(<SheetViewer data={bytes} />);
    expect(cell(host, 'A4').querySelector<HTMLElement>('[data-sheet-spill]')!.style.right).toMatch(/^-?0(px)?$/u);
    expect(host.querySelector('[data-sheet-layer] [data-sheet-spill]')!.textContent).toBe('A note on the regions, longer than its column');
  });
  test('a range over several columns carries the label of its last column', async () => {
    const added: Annotation[] = [];
    const bytes = await revenueWorkbook((wb) => {
      const ws = wb.sheets[0]!.sheet as Parameters<typeof setCell>[0];
      setCell(ws, 1, 4, 'Q4');
      setCell(ws, 7, 4, 1_400_000);
    });
    const host = await mount(<SheetViewer data={bytes} onAddAnnotation={(ann) => void added.push(ann)} />);
    await select(host, 'C7', 'D7');
    await type(field(), 'Both quarters');
    await send();
    expect(added[0]!.sheetAnchor).toMatchObject({ range: 'C7:D7', headers: { row: 'EMEA', col: 'Q3', lastCol: 'Q4' } });
  });

  test('a mark passes under the frozen column as the sheet scrolls; its badge sits inside its cells, in view', async () => {
    const note: Annotation = {
      id: 'n1', blockId: 'sheet', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text: 'x', originalText: 'x', createdA: 1,
      sheetAnchor: { v: 1, sheet: 'Styled', range: 'B4', fingerprint: '1,234.50' },
    };
    const host = await mount(<SheetViewer data={await styledWorkbook()} annotations={[note]} />);
    const mark = host.querySelector<HTMLElement>('[data-sheet-mark="1"]')!;
    // B4 is in the scrolling pane, which passes under the frozen ones.
    expect(mark.closest('[data-sheet-pane]')).toBeNull();
    expect(mark.style.left).toBe(`${52 + 210}px`);
    const badge = host.querySelector<HTMLElement>('[data-sheet-badge="1"]')!;
    // Inside the mark, in the corner a right-aligned number leaves free; it sticks right of the frozen column.
    expect(badge.getAttribute('data-sheet-badge-at')).toBe('left');
    expect(badge.style.left).toBe(`${52 + 210}px`);
  });
  test('a mark over the frozen column and past it is cut at the edge, with one badge', async () => {
    const note: Annotation = {
      id: 'n1', blockId: 'sheet', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text: 'x', originalText: 'x', createdA: 1,
      sheetAnchor: { v: 1, sheet: 'Styled', range: 'A4:C4', fingerprint: '-1,234.50' },
    };
    const host = await mount(<SheetViewer data={await styledWorkbook()} annotations={[note]} />);
    const marks = [...host.querySelectorAll<HTMLElement>('[data-sheet-mark="1"]')];
    expect(marks.map((el) => [el.closest('[data-sheet-pane]')?.getAttribute('data-sheet-pane') ?? 'body', el.style.width])).toEqual([['body', '128px'], ['cols', '210px']]);
    expect(host.querySelectorAll('[data-sheet-badge]')).toHaveLength(1);
  });

  test('text in a frozen row runs over its empty neighbours, drawn above them', async () => {
    const bytes = await revenueWorkbook((wb) => {
      const ws = wb.sheets[0]!.sheet as Parameters<typeof setCell>[0];
      setCell(ws, 1, 1, 'Regional revenue by quarter');
      setFreezePanes(ws, 'A2');
    });
    const host = await mount(<SheetViewer data={bytes} />);
    const a1 = cell(host, 'A1');
    expect(a1.querySelector('[data-sheet-spill]')).not.toBeNull();
    // Same layer as B1 (both frozen, on paper): A1 must come later to stay on top.
    expect(a1.style.zIndex).toBe(cell(host, 'B1').style.zIndex);
    expect(cell(host, 'B1').compareDocumentPosition(a1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('a sheet taller than a browser sizes scrolls scaled to its last row, drawn near the view, never at its full px', async () => {
    // A cell at row 1,000,000: 20 million px of rows, past GRID_HEIGHT_MAX (and Firefox's ~17.9 million).
    const bytes = await revenueWorkbook((wb) => setCell(wb.sheets[0]!.sheet as Parameters<typeof setCell>[0], 1_000_000, 1, 'Last'));
    const host = await mount(<SheetViewer data={bytes} />);
    const scroller = host.querySelector<HTMLElement>('[data-sheet-viewer] .overflow-auto')!;
    const layer = host.querySelector<HTMLElement>('[data-sheet-layer]')!;
    expect(layer.parentElement!.style.height).toBe(`${GRID_HEIGHT_MAX}px`);
    await act(async () => {
      scroller.scrollTop = GRID_HEIGHT_MAX;
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(cell(host, 'A1000000').textContent).toBe('Last');
    const head = host.querySelector<HTMLElement>('[data-sheet-row-head="1000000"]')!;
    // Placed a few rows from the layer's top, and the layer at the scroller's own px: no box at millions of px.
    expect(parseFloat(head.style.top)).toBeLessThan(2_000);
    expect(parseFloat(cell(host, 'A1000000').style.top)).toBeLessThan(2_000);
    expect(parseFloat(layer.style.top)).toBeLessThanOrEqual(GRID_HEIGHT_MAX);
    // The column headings ride with the view, at the layer's top.
    expect(host.querySelector('[data-sheet-col-head="A"]')!.closest('[data-sheet-pane="rows"]')).not.toBeNull();
  });

  test('a number too wide for its column shows ####', async () => {
    const bytes = await revenueWorkbook((wb) => {
      const ws = wb.sheets[0]!.sheet as Parameters<typeof setCell>[0];
      setCell(ws, 2, 5, 1_234_567);
      setColumnWidth(ws, 5, 4);
    });
    const host = await mount(<SheetViewer data={bytes} />);
    expect(cell(host, 'E2').textContent).toMatch(/^#+$/u);
    expect(cell(host, 'C2').textContent).toBe('1000000');
  });
});
