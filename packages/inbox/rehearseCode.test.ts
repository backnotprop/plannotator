/**
 * The first code file of a language draws without first building the language's colouring (about 140 ms between the
 * click and the code): a window showing a code file runs it once while idle. What regresses: that work back in the
 * click, all of it in one idle slot (a stall while the person types), or done again for every file. Real Pierre.
 */
import { expect, test } from 'bun:test';
import { getHighlighterIfLoaded, getSharedHighlighter } from '@pierre/diffs';
import { DEFAULT_SYNTAX_THEME } from '@plannotator/ui/utils/syntaxTheme';
import { rehearseCode } from './threadDrawReady';

test('a language is run through once, a line per idle slot, and never for plain text', async () => {
  await getSharedHighlighter({ langs: ['typescript'], themes: [DEFAULT_SYNTAX_THEME.dark, DEFAULT_SYNTAX_THEME.light] });
  const highlighter = getHighlighterIfLoaded()!;
  const real = highlighter.codeToTokens.bind(highlighter);
  let lines = 0;
  highlighter.codeToTokens = ((...args: Parameters<typeof real>) => (lines++, real(...args))) as typeof real;
  try {
    const slots: (() => void)[] = [];
    const idle = (run: () => void) => void slots.push(run);
    rehearseCode('notes.txt', idle);
    expect(slots).toHaveLength(0);
    rehearseCode('cache-keys.ts', idle);
    expect(lines).toBe(0);
    let ran = 0;
    while (slots.length > 0) {
      slots.shift()!();
      ran++;
      expect(lines).toBeLessThanOrEqual(ran);
    }
    expect(lines).toBeGreaterThan(1);
    const once = lines;
    rehearseCode('other.ts', idle);
    expect(slots).toHaveLength(0);
    expect(lines).toBe(once);
  } finally {
    delete (highlighter as Partial<typeof highlighter>).codeToTokens;
  }
});
