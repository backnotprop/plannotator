import { PIERRE_LONG_LINE_OPTIONS } from '@plannotator/core/pierre-long-lines';
import { EXPAND_COLOUR_WAIT_MS, MAX_LINE_DIFF_LENGTH } from './diffChromeMetrics';

export interface CodeViewLineOptionsInput {
  diffStyle: 'split' | 'unified';
  overflow?: 'scroll' | 'wrap';
  diffIndicators?: 'bars' | 'classic' | 'none';
  lineDiffType?: 'word-alt' | 'word' | 'char' | 'none';
}

/**
 * The options that decide how code review's CodeView (AllFilesCodeView) draws
 * each line: its layout, change marks and long lines. AllFilesCodeView spreads
 * them into the options it passes CodeView, and longLineDrawnWhole.test.ts
 * draws through CodeView with them.
 */
export function codeViewLineOptions({ diffStyle, overflow, diffIndicators, lineDiffType }: CodeViewLineOptionsInput) {
  return {
    diffStyle,
    overflow,
    diffIndicators,
    lineDiffType,
    maxLineDiffLength: MAX_LINE_DIFF_LENGTH,
    // Long lines drawn whole, never cut (pierre-long-lines.ts).
    ...PIERRE_LONG_LINE_OPTIONS,
    expandColourWaitMs: EXPAND_COLOUR_WAIT_MS,
  };
}
