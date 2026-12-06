import { describe, expect, test } from 'bun:test';
import { patchHasIndexLine } from './patchIndexLine';

const filePatch = (headers: string[], line: string) =>
  ['diff --git a/src/a.ts b/src/a.ts', ...headers, '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-old', `+${line}`, ''].join('\n');

describe('a patch reads its whole file by blob only with its own index line', () => {
  test('an ordinary patch, LF or CRLF, as before', () => {
    for (const toPatch of [(p: string) => p, (p: string) => p.replace(/\n/g, '\r\n')]) {
      expect(patchHasIndexLine(toPatch(filePatch(['index 1111111..2222222 100644'], 'new')))).toBe(true);
      expect(patchHasIndexLine(toPatch(filePatch([], 'new')))).toBe(false);
    }
  });

  for (const [name, separator] of [['a lone CR', '\r'], ['U+2028', String.fromCharCode(0x2028)], ['U+2029', String.fromCharCode(0x2029)]] as const) {
    test(`after ${name}: a changed line's index is content`, () => {
      expect(patchHasIndexLine(filePatch([], `x${separator}index aaaaaaa..bbbbbbb 100644`))).toBe(false);
    });
  }
});
