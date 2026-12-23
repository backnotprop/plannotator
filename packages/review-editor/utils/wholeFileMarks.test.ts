import { describe, expect, test } from 'bun:test';
import { removedOldLines } from './wholeFileMarks';

describe('removedOldLines', () => {
  test('a bare blank context row in a CRLF patch counts, so the removed line is marked at its own number', () => {
    const bare = ['--- a/a.ts', '+++ b/a.ts', '@@ -1,5 +1,5 @@', ' one', '', '-two', '+TWO', ' three', ' four', ''].join('\r\n');
    expect(removedOldLines(bare)).toEqual([3]);
  });
});
