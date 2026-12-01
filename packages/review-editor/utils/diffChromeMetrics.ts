export const REVIEW_HEADER_HEIGHT = 40;
export const COMPACT_REVIEW_HEADER_HEIGHT = 52;
export const FILE_HEADER_HEIGHT = 32;
/** A phone's file header is as slim as a desktop's; its controls' hit areas are its full height and at least 44 px wide (theme.css). */
export const COMPACT_FILE_HEADER_HEIGHT = 32;
export const HUNK_SEPARATOR_HEIGHT = 20;
export const MAX_LINE_DIFF_LENGTH = 10_000;
/**
 * Long lines in code review: changed characters are marked on lines up to
 * MAX_LINE_DIFF_LENGTH, and a file opens with its first change in view
 * (revealFirstChange). Pierre (1.7.2) draws a line longer than
 * `tokenizeMaxLineLength` (1,000 by default) only up to that length, behind a
 * "Show full line" button, so a change past it would be neither drawn nor
 * marked. Lines up to the same length are drawn whole (and, as the one option
 * sets both, syntax-coloured: before 1.7.2 such a line was drawn plain, in
 * full). With a worker pool the
 * pool's value wins over a viewer's, so the pool and every viewer take these.
 */
export const REVIEW_LONG_LINE_OPTIONS = {
  maxLineDiffLength: MAX_LINE_DIFF_LENGTH,
  tokenizeMaxLineLength: MAX_LINE_DIFF_LENGTH,
} as const;
export const EXPAND_COLOUR_WAIT_MS = 80;
export const COMPACT_HUNK_SEPARATOR_HEIGHT = 24;

export function firstCodeLineOffset(compact: boolean): number {
  return compact
    ? COMPACT_REVIEW_HEADER_HEIGHT + COMPACT_FILE_HEADER_HEIGHT + COMPACT_HUNK_SEPARATOR_HEIGHT
    : REVIEW_HEADER_HEIGHT + FILE_HEADER_HEIGHT + HUNK_SEPARATOR_HEIGHT;
}
