/// <reference types="bun-types" />
/**
 * A patch saved with CRLF endings whose blank context row lost its leading
 * space (the row is just "\r\n") used to come up a row short in code review:
 * the renderer's parser logs `Invalid firstChar`, skips the row, and every
 * later line is numbered one too low, so a line comment lands on the wrong
 * line. Both copies of the renderer we ship (stock `@pierre/diffs`, and the
 * `@pierre/diffs-sem` fork the review app aliases it to) are fed the patch
 * through withBlankContextPrefixes; this checks what they read from it.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as stock from '@pierre/diffs';
import * as sem from '@pierre/diffs-sem';
import { withBlankContextPrefixes } from '@plannotator/core/diff-files';
import { extractLinesFromPatch } from './patchParser';

const HEAD = ['diff --git a/src/pier.ts b/src/pier.ts', 'index 1111111..2222222 100644', '--- a/src/pier.ts', '+++ b/src/pier.ts', '@@ -1,5 +1,5 @@'];
const BODY = [' export const PIER = "north";', '', '-export const DEPTH = 7;', '+export const DEPTH = 8;', ' export const LIGHTS = 4;', ' export const CRANES = 2;', ''];
const BARE_CRLF = [...HEAD, ...BODY].join('\r\n');
const LF = [...HEAD, ...BODY.map((row) => (row === '' ? ' ' : row))].join('\n').replace(/ $/, '');

let errors: string[] = [];
const realError = console.error;
beforeEach(() => {
  errors = [];
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(' '));
});
afterEach(() => {
  console.error = realError;
});

/** Each row of the parsed patch as `kind old/new`, in order (a change row names only its own side). */
function rowsOf(diff: ReturnType<typeof stock.getSingularPatch>): string[] {
  const rows: string[] = [];
  for (const hunk of diff.hunks) {
    let oldLine = hunk.deletionStart;
    let newLine = hunk.additionStart;
    for (const part of hunk.hunkContent) {
      if (part.type === 'context') {
        for (let i = 0; i < part.lines; i += 1) rows.push(`context ${oldLine++}/${newLine++}`);
      } else {
        for (let i = 0; i < part.deletions; i += 1) rows.push(`del ${oldLine++}`);
        for (let i = 0; i < part.additions; i += 1) rows.push(`add ${newLine++}`);
      }
    }
  }
  return rows;
}

describe.each([['@pierre/diffs', stock], ['@pierre/diffs-sem', sem]] as const)('%s reads a CRLF patch with a bare blank row', (_name, lib) => {
  test('five rows a side, the change on line 3, and nothing logged', () => {
    const diff = lib.getSingularPatch(withBlankContextPrefixes(BARE_CRLF));
    expect(rowsOf(diff)).toEqual(['context 1/1', 'context 2/2', 'del 3', 'add 3', 'context 4/4', 'context 5/5']);
    expect(diff.deletionLines).toEqual(['export const PIER = "north";\r\n', '\r\n', 'export const DEPTH = 7;\r\n', 'export const LIGHTS = 4;\r\n', 'export const CRANES = 2;\r\n']);
    expect(errors).toEqual([]);
  });

  test('the same with full file contents, as a review with the files behind it draws', () => {
    const lines = (depth: number) => ['export const PIER = "north";', '', `export const DEPTH = ${depth};`, 'export const LIGHTS = 4;', 'export const CRANES = 2;', ''].join('\r\n');
    const diff = lib.processFile(withBlankContextPrefixes(BARE_CRLF), { oldFile: { name: 'src/pier.ts', contents: lines(7) }, newFile: { name: 'src/pier.ts', contents: lines(8) } });
    expect(diff && rowsOf(diff)).toEqual(['context 1/1', 'context 2/2', 'del 3', 'add 3', 'context 4/4', 'context 5/5']);
    expect(errors).toEqual([]);
  });

  test('the code quoted for a line number is the line the renderer draws at that number', () => {
    const diff = lib.getSingularPatch(withBlankContextPrefixes(BARE_CRLF));
    const drawn: [side: 'old' | 'new', line: number, text: string][] = [];
    for (const hunk of diff.hunks) {
      let oldLine = hunk.deletionStart;
      let newLine = hunk.additionStart;
      for (const part of hunk.hunkContent) {
        if (part.type === 'context') {
          for (let i = 0; i < part.lines; i += 1) {
            drawn.push(['old', oldLine++, diff.deletionLines[part.deletionLineIndex + i]]);
            drawn.push(['new', newLine++, diff.additionLines[part.additionLineIndex + i]]);
          }
        } else {
          for (let i = 0; i < part.deletions; i += 1) drawn.push(['old', oldLine++, diff.deletionLines[part.deletionLineIndex + i]]);
          for (let i = 0; i < part.additions; i += 1) drawn.push(['new', newLine++, diff.additionLines[part.additionLineIndex + i]]);
        }
      }
    }
    expect(drawn).toHaveLength(10);
    for (const [side, line, text] of drawn) {
      expect([side, line, extractLinesFromPatch(BARE_CRLF, line, line, side)]).toEqual([side, line, text.replace(/\n$/, '')]);
    }
  });

  test('an LF patch whose blank row has its space reads the same as before', () => {
    expect(withBlankContextPrefixes(LF)).toBe(LF);
    expect(rowsOf(lib.getSingularPatch(withBlankContextPrefixes(LF)))).toEqual(rowsOf(lib.getSingularPatch(LF)));
    expect(errors).toEqual([]);
  });
});
