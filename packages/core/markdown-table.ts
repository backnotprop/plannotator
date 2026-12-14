/**
 * How a table block's Markdown splits into header cells and body cells. Pure
 * (no React, DOM or Node), so the window and a phone client draw the same
 * cells. `@plannotator/core/markdown-blocks` re-exports `parseTableContent`
 * beside `parseMarkdownToBlocks`, and `@plannotator/ui`'s
 * `components/blocks/TableBlock` re-exports it under the name it always had.
 */

export function tableContentRows(lines: string[]): { line: string; offset: number }[] {
  return lines
    .map((line, offset) => ({ line: line.trim(), offset }))
    .filter(({ line }) => line)
    .filter(({ line }, index) => index !== 1 || !/^[|\-:\s]+$/.test(line));
}

// Parse pipe-delimited markdown table content into headers + rows.
export const parseTableContent = (content: string): { headers: string[]; rows: string[][] } => {
  const lines = content.split('\n');
  const [header, ...body] = tableContentRows(lines);
  if (!header) return { headers: [], rows: [] };

  // Trim first: a table nested under a list item arrives indented, and the
  // outer pipes must be stripped from every row alike, header included.
  // As on GitHub, a `|` right after a backslash is an escaped pipe, at the end
  // of a row as in the middle, so `| B\\|` is one cell that renders "B|".
  const parseRow = (line: string): string[] =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/(?<!\\)\|$/, '') // Strip only an unescaped closing pipe.
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replace(/\\\|/g, '|'));

  const headers = parseRow(header.line);
  const separator = parseRow(lines.slice(header.offset + 1).find(line => line.trim()) ?? '');
  // Loose pipe blocks can have no GFM delimiter; keep all their cells.
  const hasTableDelimiter = separator.length === headers.length &&
    separator.every((cell) => /^:?-+:?$/.test(cell));
  const rows: string[][] = [];
  for (const { line } of body) {
    const cells = parseRow(line);
    if (hasTableDelimiter) {
      if (cells.length > headers.length) cells.length = headers.length;
      while (cells.length < headers.length) cells.push('');
    }
    rows.push(cells);
  }
  return { headers, rows };
};
