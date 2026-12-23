/**
 * A test workbook built with the spreadsheet library's own writer, so no binary fixture is checked in.
 * Used by the sheet reader's and the sheet viewer's tests.
 */
import { workbookToBytes } from '@office-kit/xlsx/io';
import { addWorksheet, createWorkbook, setSheetState, type Workbook } from '@office-kit/xlsx/workbook';
import { hideColumn, hideRow, mergeCells, setCell, setColumnWidth, setFreezePanes, setHyperlink, setRowHeight } from '@office-kit/xlsx/worksheet';
import { makeFormula } from '@office-kit/xlsx/cell';
import {
  centerCell,
  indentCell,
  setBold,
  setCellBackgroundColor,
  setCellBorderAll,
  setCellNumberFormat,
  setFontColor,
  setFontSize,
  wrapCellText,
} from '@office-kit/xlsx/styles';

/** The Revenue workbook the tests and the brief talk about. */
export async function revenueWorkbook(extra?: (wb: Workbook) => void): Promise<Uint8Array> {
  const wb = createWorkbook();
  const ws = addWorksheet(wb, 'Revenue');
  setCell(ws, 1, 1, 'Region');
  setCell(ws, 1, 3, 'Q3');
  setCell(ws, 2, 3, 1_000_000);
  setCell(ws, 3, 3, 350_000);
  setCell(ws, 7, 1, 'EMEA');
  setCellNumberFormat(wb, setCell(ws, 7, 3, makeFormula('SUM(C2:C6)', { cachedValue: 1_350_000 })), '#,##0');
  setCellNumberFormat(wb, setCell(ws, 8, 3, 0.5), '0.0%');
  // A cache that disagrees with the formula: only a reader that calculates would show 2.
  setCell(ws, 9, 3, makeFormula('1+1', { cachedValue: 99 }));
  setCell(ws, 10, 1, 'Merged note');
  mergeCells(ws, 'A10:B11');
  setCell(ws, 12, 1, 'Pricing page');
  setHyperlink(ws, 'A12', { target: 'https://example.com/pricing' });
  setCell(addWorksheet(wb, 'Scratch'), 1, 1, 'hidden');
  setCell(addWorksheet(wb, 'Config'), 1, 1, 'very hidden');
  setSheetState(wb, 'Scratch', 'hidden');
  setSheetState(wb, 'Config', 'veryHidden');
  extra?.(wb);
  return workbookToBytes(wb);
}

/**
 * Two sheets, Deals (a name in column B, a short date, built-in format 14, in column C) and Costs. `inserted`: a new
 * row 2, so every deal is one row lower; `added`: a new last row, so none moved; `removed`: Beta's row is gone.
 */
export async function dealsWorkbook(change: { inserted?: boolean; added?: boolean; removed?: boolean } = {}): Promise<Uint8Array> {
  const wb = createWorkbook();
  const deals = addWorksheet(wb, 'Deals');
  setCell(deals, 1, 2, 'Deal');
  setCell(deals, 1, 3, 'Closes');
  setColumnWidth(deals, 3, 20);
  const names = [...(change.inserted ? ['Zenith'] : []), 'Acme', ...(change.removed ? [] : ['Beta']), 'Core', ...(change.added ? ['Delta'] : [])];
  names.forEach((name, i) => {
    setCell(deals, i + 2, 2, name);
    setCellNumberFormat(wb, setCell(deals, i + 2, 3, 46_000), 'mm-dd-yy');
  });
  const costs = addWorksheet(wb, 'Costs');
  [['Item', 'Cost'], ['Rent', 1_200], ['Travel', 800]].forEach((row, r) => row.forEach((value, c) => setCell(costs, r + 1, c + 1, value)));
  return workbookToBytes(wb);
}

/** One sheet, Pipeline, of `rows` as they are. */
export async function pipelineWorkbook(rows: readonly (readonly (string | number)[])[]): Promise<Uint8Array> {
  const wb = createWorkbook();
  const ws = addWorksheet(wb, 'Pipeline');
  rows.forEach((row, r) => row.forEach((value, c) => value !== '' && setCell(ws, r + 1, c + 1, value)));
  return workbookToBytes(wb);
}

/** A theme part whose accent1 is not the Office theme's, to show the file's own theme is read. */
export const TEST_THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Test"><a:themeElements><a:clrScheme name="Test">
<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
<a:accent1><a:srgbClr val="2E8B57"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>
<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>
<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
</a:clrScheme></a:themeElements></a:theme>`;

/**
 * A workbook laid out and styled as Excel would show it: column A 30 characters wide, row 2 45 pt high, row 3 and
 * column D hidden, the pane frozen at B2, a bold 14 pt header on a yellow fill with thin borders, theme colours with a
 * tint, wrapped and centred text, an indent, a `[Red]` negative, a locale date (built-in format 14), and a long text
 * that runs over its empty neighbours.
 */
export async function styledWorkbook(options: { theme?: boolean } = {}): Promise<Uint8Array> {
  const wb = createWorkbook();
  const ws = addWorksheet(wb, 'Styled');
  const a1 = setCell(ws, 1, 1, 'Header');
  setBold(wb, a1);
  setFontSize(wb, a1, 14);
  setFontColor(wb, a1, 'FF0000FF');
  setCellBackgroundColor(wb, a1, 'FFFFFF00');
  setCellBorderAll(wb, a1, { style: 'thin' });
  const b1 = setCell(ws, 1, 2, 'Theme');
  setFontColor(wb, b1, { theme: 4, tint: 0.4 });
  setCellBackgroundColor(wb, b1, { theme: 5, tint: -0.25 });
  const a2 = setCell(ws, 2, 1, 'A long text that wraps and is centred');
  wrapCellText(wb, a2);
  centerCell(wb, a2);
  indentCell(wb, setCell(ws, 2, 2, 'indented'), 2);
  setCell(ws, 3, 1, 'in a hidden row');
  setCellNumberFormat(wb, setCell(ws, 4, 1, -1234.5), '#,##0.00;[Red]-#,##0.00');
  setCellNumberFormat(wb, setCell(ws, 4, 2, 1234.5), '#,##0.00;[Red]-#,##0.00');
  setCellNumberFormat(wb, setCell(ws, 4, 3, 46000), 'mm-dd-yy');
  setCell(ws, 4, 4, 'in a hidden column');
  setCell(ws, 5, 2, 'A long note that runs over the empty cells to its right');
  setCell(ws, 5, 1, true);
  for (let r = 6; r <= 80; r += 1) setCell(ws, r, 1, r);
  setColumnWidth(ws, 1, 30);
  setRowHeight(ws, 2, 45);
  hideRow(ws, 3);
  hideColumn(ws, 4);
  setFreezePanes(ws, 'B2');
  if (options.theme) (wb as unknown as { themeXml?: Uint8Array }).themeXml = new TextEncoder().encode(TEST_THEME_XML);
  return workbookToBytes(wb);
}
