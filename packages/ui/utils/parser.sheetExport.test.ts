/**
 * A comment on spreadsheet cells in the feedback export and in a share link. What regresses if these fail:
 * - the agent reads `Feedback on: "Revenue!C7 = 1,350,000"` with no line naming the sheet, the cell, its row and
 *   column labels and its formula (its way to find the cell), or a range reads as one cell;
 * - a malformed anchor from another writer throws or prints, instead of exporting as a plain comment;
 * - a share link carries the anchor (it names cells of a file the link's recipient does not have).
 */
import { describe, expect, test } from 'bun:test';
import { AnnotationType, type Annotation } from '../types';
import { exportAnnotationEntry, exportAnnotations } from './parser';
import { fromShareable, toShareable } from './sharing';

const SHEET_COMMENT: Annotation = {
  id: 's1',
  blockId: 'sheet',
  startOffset: 0,
  endOffset: 0,
  type: AnnotationType.COMMENT,
  text: 'Exclude the one-off Acme deal from this total.',
  originalText: 'Revenue!C7 = 1,350,000',
  createdA: 1,
  sheetAnchor: { v: 1, sheet: 'Revenue', range: 'C7', fingerprint: '1,350,000', headers: { row: 'EMEA', col: 'Q3' }, formula: '=SUM(C2:C6)' },
};

describe('export: sheet comments', () => {
  test('a cell comment prints the sheet location line under its heading', () => {
    expect(exportAnnotations([], [SHEET_COMMENT])).toContain(
      [
        '## 1. Feedback on: `Revenue!C7 = 1,350,000`',
        'Sheet Revenue, cell C7 (row `EMEA`, column `Q3`), formula `=SUM(C2:C6)`',
        '> Exclude the one-off Acme deal from this total.',
      ].join('\n'),
    );
  });

  test('a range says cells, also in a standalone entry', () => {
    const range: Annotation = {
      ...SHEET_COMMENT,
      originalText: "'Q1 Data'!B4:D4 = North, South, West",
      sheetAnchor: { v: 1, sheet: 'Q1 Data', range: 'B4:D4', fingerprint: 'North' },
    };
    expect(exportAnnotationEntry(range)).toContain(
      "Feedback on: `'Q1 Data'!B4:D4 = North, South, West`\nSheet Q1 Data, cells B4:D4\n> Exclude",
    );
  });

  test('values and the formula are inline code, so `$` and `*` survive a Markdown reader', () => {
    const prepay: Annotation = {
      ...SHEET_COMMENT,
      originalText: 'Plan!B32:E32 = ($49,980), ($61,683)',
      sheetAnchor: { v: 1, sheet: 'Plan', range: 'B32:E32', fingerprint: '($49,980)', formula: '=-ROUND(B30*B31*Assumptions!$B$11,0)' },
    };
    expect(exportAnnotations([], [prepay])).toContain(
      ['Feedback on: `Plan!B32:E32 = ($49,980), ($61,683)`', 'Sheet Plan, cells B32:E32, formula `=-ROUND(B30*B31*Assumptions!$B$11,0)`'].join('\n'),
    );
  });

  test('a malformed anchor exports as a plain comment', () => {
    const junk = { ...SHEET_COMMENT, sheetAnchor: { v: 1, sheet: 'Revenue', range: 'A:A' } } as unknown as Annotation;
    const out = exportAnnotations([], [junk]);
    expect(out).toContain('Feedback on: "Revenue!C7 = 1,350,000"\n> Exclude');
    expect(out).not.toContain('Sheet Revenue');
  });
});

describe('share link: sheet comments', () => {
  test('the comment shares, the anchor does not', () => {
    const shareable = toShareable([SHEET_COMMENT]);
    expect(JSON.stringify(shareable)).not.toContain('fingerprint');
    const restored = fromShareable(shareable);
    expect(restored[0]!.sheetAnchor).toBeUndefined();
    expect(restored[0]!.originalText).toBe('Revenue!C7 = 1,350,000');
  });
});
