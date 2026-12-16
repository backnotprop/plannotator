/**
 * How a table block's markdown copies to CSV. The header/row split itself is
 * core's (packages/core/markdown-table.test.ts); this file re-exports it.
 *
 * What regresses if this fails: "Copy as CSV" drops separator-like body rows,
 * keeps cells beyond the last header, leaves short rows ragged, or splits a
 * cell at an escaped pipe.
 */
import { describe, expect, test } from 'bun:test';
import { buildCsv, buildCsvFromRows, parseTableContent } from './TableBlock';
import { parseMarkdownToBlocks } from '../../utils/parser';

const tableOf = (markdown: string): string => {
  const table = parseMarkdownToBlocks(markdown).find((block) => block.type === 'table');
  expect(table).toBeDefined();
  return table!.content;
};

describe('table CSV', () => {
  test('copies separator-like body rows to CSV from Markdown and parsed rows', () => {
    const content = tableOf(['| Name | Value |', '| :--- | ---: |', '| - | - |', '| | |', '| alpha | 1 |'].join('\n'));
    const { headers, rows } = parseTableContent(content);
    const csv = 'Name,Value\n-,-\n,\nalpha,1';
    expect([buildCsv(content), buildCsvFromRows(headers, rows)]).toEqual([csv, csv]);
  });

  test('ignores body cells beyond the last header', () => {
    const content = tableOf(['| Name | Value |', '| --- | --- |', '| alpha | 1 |', '| beta | 2 | extra |'].join('\n'));
    expect(buildCsv(content)).toBe('Name,Value\nalpha,1\nbeta,2');
  });

  test('fills missing body cells', () => {
    const content = tableOf(['| Name | Value |', '| --- | --- |', '| alpha |', '| beta | 2 |'].join('\n'));
    expect(buildCsv(content)).toBe('Name,Value\nalpha,\nbeta,2');
  });

  test('keeps a literal pipe at the end of a header or body row without a closing delimiter', () => {
    const content = tableOf([
      String.raw`| Name | Value\|`,
      '| --- | ---',
      String.raw`| alpha | A\|`,
      String.raw`| beta | B\| |`,
    ].join('\n'));
    expect(buildCsv(content)).toBe('Name,Value|\nalpha,A|\nbeta,B|');
  });
});
