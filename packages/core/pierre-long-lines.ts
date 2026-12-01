/**
 * Long lines in every Pierre (`@pierre/diffs`) viewer we draw: code review,
 * guided reviews (in the app, the Inbox, guides.show and VS Code), code files
 * and their server-side prerender.
 *
 * Pierre 1.7.2 draws a line longer than `tokenizeMaxLineLength` (1,000 by
 * default) only up to that length, behind a "Show full line" button
 * (`rows/LineCuts.js`). Before 1.7.2 such a line was drawn whole. Pierre has
 * no separate limit for the cut: it is the tokenize limit, so lines up to
 * LONG_LINE_LENGTH are drawn whole and also syntax-coloured. With a worker
 * pool the pool's value wins over a viewer's, so a pool and its viewers both
 * take these.
 *
 * Code review also marks changed characters on lines up to the same length
 * (`maxLineDiffLength`), so a file opens with a far-right change in view.
 */
export const LONG_LINE_LENGTH = 10_000;

/** For a viewer of a whole file (`File`, `preloadFile`) or a pool that keeps its own change-mark limit. */
export const FILE_LONG_LINE_OPTIONS = {
  tokenizeMaxLineLength: LONG_LINE_LENGTH,
} as const;

/** For code review's diffs and worker pool: lines drawn whole and their changes marked. */
export const DIFF_LONG_LINE_OPTIONS = {
  ...FILE_LONG_LINE_OPTIONS,
  maxLineDiffLength: LONG_LINE_LENGTH,
} as const;
