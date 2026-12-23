/**
 * A link's or image's `(…)` part, split into its destination and optional
 * title, as CommonMark reads `[x](url "title")`, `[x](url 'title')`,
 * `[x](url (title))` and `[x](<url with spaces>)`.
 *
 * Only that shape is split. Anything else after the destination (`[x](a b)`,
 * an unclosed quote, words after the title) keeps the old reading: the whole
 * text is the url, as `InlineMarkdown` drew it before.
 */
export function splitLinkDestination(raw: string): { url: string; title?: string } {
  const text = raw.trim();
  let url: string;
  let rest: string;
  if (text.startsWith('<')) {
    const close = angleClose(text);
    if (close < 0) return { url: raw };
    url = text.slice(1, close);
    rest = text.slice(close + 1);
  } else {
    const space = text.search(/\s/);
    if (space < 0) return { url: text };
    url = text.slice(0, space);
    rest = text.slice(space);
  }
  if (!rest.trim()) return { url };
  if (!/^\s/.test(rest)) return { url: raw };
  const title = readTitle(rest.trim());
  return title === null ? { url: raw } : { url, title };
}

/** The `>` closing a `<` destination: no line break, no unescaped `<` before it; -1 when there is none. */
function angleClose(text: string): number {
  for (let i = 1; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '>') return i;
    else if (c === '<' || c === '\n') return -1;
  }
  return -1;
}

const TITLE_CLOSE: Record<string, string> = { '"': '"', "'": "'", '(': ')' };

/** A whole `"…"`, `'…'` or `(…)` title, its escapes undone; null when `text` is anything else. */
function readTitle(text: string): string | null {
  const close = TITLE_CLOSE[text[0]];
  if (!close || text.length < 2) return null;
  let title = '';
  for (let i = 1; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length && /[!-/:-@[-`{-~]/.test(text[i + 1])) {
      title += text[++i];
    } else if (c === close) {
      return i === text.length - 1 ? title : null;
    } else if (close === ')' && c === '(') {
      return null;
    } else {
      title += c;
    }
  }
  return null;
}
