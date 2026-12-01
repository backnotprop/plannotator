/**
 * Where the text goes on after the white space and whole `<!-- … -->` comments
 * at `from`: each comment ends at its first `-->`. An unclosed comment is not
 * skipped (the returned position is its `<!--`).
 *
 * One forward scan: time grows with the text's length.
 */
export function afterLeadingComments(text: string, from = 0): number {
  let at = from;
  for (;;) {
    while (at < text.length && /\s/.test(text[at]!)) at++;
    if (!text.startsWith("<!--", at)) return at;
    const end = text.indexOf("-->", at + 4);
    if (end < 0) return at;
    at = end + 3;
  }
}
