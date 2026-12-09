/**
 * How a table block's markdown splits into header cells and body cells.
 *
 * What regresses if this fails: a table indented under a list item renders its
 * header row one column right of its body (the header gains an empty first
 * cell), so every header sits over the wrong values.
 */
import { describe, expect, test } from 'bun:test';
import { buildCsv, buildCsvFromRows, parseTableContent } from './TableBlock';
import { parseMarkdownToBlocks } from '../../utils/parser';

describe('parseTableContent', () => {
  const markdown = [
    '| Name | Value |',
    '| :--- | ---: |',
    '| - | - |',
    '| | |',
    '| alpha | 1 |',
  ].join('\n');

  test('keeps separator-like body rows in a Markdown table block', () => {
    const table = parseMarkdownToBlocks(markdown).find((block) => block.type === 'table');
    expect(table).toBeDefined();
    expect(parseTableContent(table!.content)).toEqual({
      headers: ['Name', 'Value'],
      rows: [['-', '-'], ['', ''], ['alpha', '1']],
    });
  });

  test('copies separator-like body rows to CSV from Markdown and parsed rows', () => {
    const table = parseMarkdownToBlocks(markdown).find((block) => block.type === 'table');
    expect(table).toBeDefined();
    const { headers, rows } = parseTableContent(table!.content);
    const csv = 'Name,Value\n-,-\n,\nalpha,1';
    expect([buildCsv(table!.content), buildCsvFromRows(headers, rows)]).toEqual([csv, csv]);
  });

  test('ignores body cells beyond the last header', () => {
    const markdown = [
      '| Name | Value |',
      '| --- | --- |',
      '| alpha | 1 |',
      '| beta | 2 | extra |',
    ].join('\n');
    const table = parseMarkdownToBlocks(markdown).find((block) => block.type === 'table');
    expect(table).toBeDefined();
    expect(parseTableContent(table!.content)).toEqual({
      headers: ['Name', 'Value'],
      rows: [['alpha', '1'], ['beta', '2']],
    });
    expect(buildCsv(table!.content)).toBe('Name,Value\nalpha,1\nbeta,2');
  });

  test('fills missing body cells in a Markdown table and its CSV', () => {
    const markdown = [
      '| Name | Value |',
      '| --- | --- |',
      '| alpha |',
      '| beta | 2 |',
    ].join('\n');
    const table = parseMarkdownToBlocks(markdown).find((block) => block.type === 'table');
    expect(table).toBeDefined();
    expect(parseTableContent(table!.content).rows).toEqual([['alpha', ''], ['beta', '2']]);
    expect(buildCsv(table!.content)).toBe('Name,Value\nalpha,\nbeta,2');
  });

  test('keeps row widths in pipe-delimited blocks without a table delimiter row', () => {
    const { rows } = parseTableContent('| Name | Value |\n| alpha |\n| beta | 2 | extra |');
    expect(rows).toEqual([['alpha'], ['beta', '2', 'extra']]);
  });

  test('keeps a literal pipe at the end of a header or body row without a closing delimiter', () => {
    const markdown = [
      String.raw`| Name | Value\|`,
      '| --- | ---',
      String.raw`| alpha | A\|`,
      String.raw`| beta | B\| |`,
    ].join('\n');
    const table = parseMarkdownToBlocks(markdown).find((block) => block.type === 'table');
    expect(table).toBeDefined();
    expect(parseTableContent(table!.content)).toEqual({
      headers: ['Name', 'Value|'],
      rows: [['alpha', 'A|'], ['beta', 'B|']],
    });
    expect(buildCsv(table!.content)).toBe('Name,Value|\nalpha,A|\nbeta,B|');
  });

  // GitHub (cmark-gfm) reads any `|` right after a backslash as an escaped pipe,
  // however many backslashes come before it, in the middle of a row and at its end.
  // A cell's `\|` becomes `|`, so `A\\|x` keeps `A\|x` and renders "A|x".
  test('a pipe after a backslash at the very end of a row stays in its cell, as in the middle', () => {
    const markdown = [
      '| Name | Value |',
      '| --- | --- |',
      String.raw`| alpha | B\\|`,
      '| beta | plain |',
      String.raw`| gamma | C\|`,
      String.raw`| A\\|x | y |`,
    ].join('\n');
    const table = parseMarkdownToBlocks(markdown).find((block) => block.type === 'table');
    expect(table).toBeDefined();
    expect(parseTableContent(table!.content)).toEqual({
      headers: ['Name', 'Value'],
      rows: [
        ['alpha', String.raw`B\|`],
        ['beta', 'plain'],
        ['gamma', 'C|'],
        [String.raw`A\|x`, 'y'],
      ],
    });
  });

  test('an indented table keeps its header cells over their columns', () => {
    const { headers, rows } = parseTableContent(
      ['  | Name | Value |', '  | --- | --- |', '  | alpha | 1 |'].join('\n'),
    );
    expect(headers).toEqual(['Name', 'Value']);
    expect(rows).toEqual([['alpha', '1']]);
  });

  test('trailing whitespace after the closing pipe adds no empty header cell', () => {
    const { headers } = parseTableContent(['| Name | Value |  ', '| --- | --- |'].join('\n'));
    expect(headers).toEqual(['Name', 'Value']);
  });

  test('a table nested under a list item parses to aligned headers and rows', () => {
    const markdown = [
      '- Results:',
      '',
      '  | Name | Value |',
      '  | --- | --- |',
      '  | alpha | 1 |',
      '  | beta | 2 |',
    ].join('\n');
    const table = parseMarkdownToBlocks(markdown).find((block) => block.type === 'table');
    expect(table).toBeDefined();
    const { headers, rows } = parseTableContent(table!.content);
    expect(headers).toEqual(['Name', 'Value']);
    expect(rows).toEqual([
      ['alpha', '1'],
      ['beta', '2'],
    ]);
  });
});
