/**
 * Long lines in every Pierre (`@pierre/diffs`) viewer we draw: code review,
 * guided reviews (in the app, the Inbox, guides.show and VS Code), code files
 * and their server-side prerender.
 *
 * Pierre 1.7.2 cuts a line longer than `tokenizeMaxLineLength` (1,000 by
 * default) at that length, behind a "Show full line" button
 * (`rows/LineCuts.js`). Before 1.7.2 such a line was drawn whole and only left
 * uncoloured. Both copies of the library we ship (the stock package, through
 * `patches/@pierre%2Fdiffs@1.7.2.patch`, and the vendored fork, through
 * `vendor/pierre-diffs/fork.patch`) add `cutLongLines`: false turns the cut
 * off and leaves `tokenizeMaxLineLength` (Pierre's default, untouched here)
 * to decide colouring only. So every line is drawn whole, no button is ever
 * shown, and lines over 1,000 characters stay uncoloured, as before 1.7.2.
 *
 * The switch is read from each viewer's own options (a worker pool does not
 * override it), so every viewer and every `preloadFile` call takes these.
 */
export const PIERRE_LONG_LINE_OPTIONS = {
  cutLongLines: false,
} as const;
