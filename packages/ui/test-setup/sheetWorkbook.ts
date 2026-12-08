/**
 * A test workbook built with the spreadsheet library's own writer, so no binary fixture is checked in.
 * Used by the sheet reader's and the sheet viewer's tests.
 */
import { workbookToBytes } from '@office-kit/xlsx/io';
import { addWorksheet, createWorkbook, setSheetState, type Workbook } from '@office-kit/xlsx/workbook';
import { mergeCells, setCell, setHyperlink } from '@office-kit/xlsx/worksheet';
import { makeFormula } from '@office-kit/xlsx/cell';
import { setCellNumberFormat } from '@office-kit/xlsx/styles';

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
