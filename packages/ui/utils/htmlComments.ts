/** A code span, or an HTML comment; one that never closes runs to the end, so the text is read once. */
const CODE_OR_COMMENT_RE = /`[^`]+`|<!-{2}[\s\S]*?(?:-{2}>|$)/g;

/**
 * `text` without its HTML comments (a bot's marker, a PR template's notes),
 * for code that reads or draws it other than through `InlineMarkdown`, which
 * skips them itself. A comment shown in a code span stays, and so does one
 * that never closes.
 */
export const withoutHtmlComments = (text: string): string =>
  text.replace(CODE_OR_COMMENT_RE, (match) => (match.startsWith('<') && match.endsWith('-->') ? '' : match));
