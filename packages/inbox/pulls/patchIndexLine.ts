import { patchHeaderLines } from '@plannotator/core/diff-paths';

/**
 * True when a file's patch has an `index` header line of its own. Header lines
 * only: a changed line holding a lone CR, U+2028 or U+2029 before `index ` is
 * content, so a forge-rebuilt patch (no `index` line) still reads its whole
 * file at the diff's head.
 */
export function patchHasIndexLine(patch: string): boolean {
  return patchHeaderLines(patch).some((line) => line.startsWith('index '));
}
