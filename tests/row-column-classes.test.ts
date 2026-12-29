/**
 * The wide row's column classes (InboxList.tsx `WideCells`) belong to the row. Another stylesheet that
 * styles one of these names outside a row is another surface reusing the name, and its look lands on every row:
 * #5570 named the coordinator's steps panel `ib-cw`, and every row's words column became a 460 px card.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = join(import.meta.dir, '..');
const ROW_COLUMNS = ['ib-w-proj', 'ib-w-head', 'ib-lend', 'ib-marks', 'ib-place-name', 'ib-row-steps'];
const ROW_SHEETS = ['inbox.css', 'look.css', 'rowTwoLines.css'].map((name) => `packages/inbox/${name}`);
const ROW_SCOPE = /\.ib-(row|nrow|lrow|listcol|lbody)(?![-\w])/;

function selectors(css: string): string[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim());
}

describe('the wide row column classes', () => {
  test("no stylesheet but the row's own styles them outside a row", () => {
    const files = [...new Bun.Glob('{packages,apps}/**/*.css').scanSync({ cwd: repo })].filter((f) => !/(^|\/)(node_modules|dist|build)\//.test(f) && !ROW_SHEETS.includes(f));
    expect(files).toContain('packages/inbox/parts/chatWork.css');
    const leaks = files.flatMap((file) =>
      selectors(readFileSync(join(repo, file), 'utf8'))
        .filter((sel) => ROW_COLUMNS.some((name) => new RegExp(`\\.${name}(?![-\\w])`).test(sel)) && !ROW_SCOPE.test(sel))
        .map((sel) => `${file}: ${sel}`),
    );
    expect(leaks).toEqual([]);
  });
});
