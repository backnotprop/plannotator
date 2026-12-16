import { describe, expect, test } from 'bun:test';
import { extractLinesFromPatch, isLineRangeInPatch } from './patchParser';

const PATCH = [
  '@@ -10,4 +20,5 @@',
  ' context',
  '-old',
  '+new',
  '+added',
  ' context',
  '@@ -40 +50 @@',
  '-before',
  '+after',
].join('\n');

describe('isLineRangeInPatch', () => {
  test('accepts complete ranges represented by one hunk on the requested side', () => {
    expect(isLineRangeInPatch(PATCH, 20, 24, 'new')).toBe(true);
    expect(isLineRangeInPatch(PATCH, 10, 13, 'old')).toBe(true);
    expect(isLineRangeInPatch(PATCH, 50, 50, 'new')).toBe(true);
  });

  test('rejects out-of-hunk, cross-hunk, and side-mismatched ranges', () => {
    expect(isLineRangeInPatch(PATCH, 19, 20, 'new')).toBe(false);
    expect(isLineRangeInPatch(PATCH, 24, 50, 'new')).toBe(false);
    expect(isLineRangeInPatch(PATCH, 14, 14, 'old')).toBe(false);
  });

  test('rejects empty hunk sides and invalid ranges', () => {
    const addition = '@@ -0,0 +1,2 @@\n+one\n+two';
    expect(isLineRangeInPatch(addition, 1, 1, 'old')).toBe(false);
    expect(isLineRangeInPatch(addition, 1, 2, 'new')).toBe(true);
    expect(isLineRangeInPatch(PATCH, 4, 3, 'new')).toBe(false);
  });
});

describe('extractLinesFromPatch', () => {
  const SQL_PATCH = [
    'diff --git a/q.sql b/q.sql',
    'index 1111111..2222222 100644',
    '--- a/q.sql',
    '+++ b/q.sql',
    '@@ -1,4 +1,3 @@',
    ' SELECT 1;',
    '--- a removed SQL comment',
    '--- another removed comment',
    '+-- an added SQL comment',
    ' SELECT 2;',
  ].join('\n');

  test('keeps removed lines whose content starts like a diff header', () => {
    expect(extractLinesFromPatch(SQL_PATCH, 2, 3, 'old')).toBe(
      '-- a removed SQL comment\n-- another removed comment',
    );
  });

  test('still skips the file header before the first hunk', () => {
    expect(extractLinesFromPatch(SQL_PATCH, 1, 1, 'old')).toBe('SELECT 1;');
  });

  // A CRLF patch whose blank context row lost its leading space (the row is just "\r").
  const HEAD = ['diff --git a/src/pier.ts b/src/pier.ts', 'index 1111111..2222222 100644', '--- a/src/pier.ts', '+++ b/src/pier.ts', '@@ -1,5 +1,5 @@'];
  const BODY = [' export const PIER = "north";', '', '-export const DEPTH = 7;', '+export const DEPTH = 8;', ' export const LIGHTS = 4;', ' export const CRANES = 2;', ''];
  const BARE_CRLF = [...HEAD, ...BODY].join('\r\n');

  test('counts a bare blank row in a CRLF patch, so each number quotes its own line', () => {
    expect(extractLinesFromPatch(BARE_CRLF, 2, 2, 'new')).toBe('\r');
    expect(extractLinesFromPatch(BARE_CRLF, 3, 3, 'new')).toBe('export const DEPTH = 8;\r');
    expect(extractLinesFromPatch(BARE_CRLF, 5, 5, 'new')).toBe('export const CRANES = 2;\r');
    expect(extractLinesFromPatch(BARE_CRLF, 2, 2, 'old')).toBe('\r');
    expect(extractLinesFromPatch(BARE_CRLF, 3, 3, 'old')).toBe('export const DEPTH = 7;\r');
    expect(extractLinesFromPatch(BARE_CRLF, 5, 5, 'old')).toBe('export const CRANES = 2;\r');
  });

  test('counts a bare "" blank row in an LF patch the same way', () => {
    const bareLf = [...HEAD, ...BODY].join('\n');
    expect(extractLinesFromPatch(bareLf, 3, 4, 'new')).toBe('export const DEPTH = 8;\nexport const LIGHTS = 4;');
  });

  test('an LF patch whose blank row keeps its space quotes the same lines', () => {
    const lf = [...HEAD, ...BODY.slice(0, -1).map((row) => (row === '' ? ' ' : row))].join('\n');
    expect(extractLinesFromPatch(lf, 1, 5, 'new')).toBe(
      'export const PIER = "north";\n\nexport const DEPTH = 8;\nexport const LIGHTS = 4;\nexport const CRANES = 2;',
    );
    expect(extractLinesFromPatch(lf, 3, 3, 'old')).toBe('export const DEPTH = 7;');
  });
});
