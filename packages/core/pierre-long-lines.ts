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

/** Pierre's default `tokenizeMaxLineLength`: an unpatched 1.7.2 cuts a longer line. */
export const PIERRE_CUT_LENGTH = 1000;

/**
 * Whether `text` has a line an unpatched Pierre 1.7.2 would cut (longer than
 * PIERRE_CUT_LENGTH, line break not counted). Pi's server prerenders with the
 * unpatched npm copy, so it skips the prerender for such a file and lets the
 * page (patched) draw it.
 */
export function hasLineLongerThanPierreCut(text: string): boolean {
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    const length = end > start && text.charCodeAt(end - 1) === 13 ? end - start - 1 : end - start;
    if (length > PIERRE_CUT_LENGTH) return true;
    start = end + 1;
  }
  return false;
}

/**
 * Whether a prerender holds a cut line: Pierre marks its "Show full line"
 * button with the attribute `data-expand-line` (every prerender's CSS names
 * `[data-expand-line]` too, so the attribute on an element is matched). An
 * unpatched Pierre (a host that cannot apply our patch, such as the Pi
 * server's npm copy) ignores `cutLongLines` and cuts; Pierre's hydrate keeps a
 * prerendered `<pre>` as it is, so a page must not use such a prerender and
 * should draw the file itself.
 */
export function prerenderHasCutLine(html: string | undefined): boolean {
  return html != null && CUT_BUTTON_ATTRIBUTE.test(html);
}

const CUT_BUTTON_ATTRIBUTE = /\sdata-expand-line[\s=>/]/;
