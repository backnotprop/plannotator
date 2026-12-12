/**
 * How a table block's Markdown splits into header cells and body cells. Pure
 * (no React, DOM or Node), so the window and a phone client draw the same
 * cells. `@plannotator/core/markdown-blocks` re-exports `parseTableContent`
 * beside `parseMarkdownToBlocks`, and `@plannotator/ui`'s
 * `components/blocks/TableBlock` re-exports it under the name it always had.
 */

// Parse pipe-delimited markdown table content into headers + rows.
export const parseTableContent = (content: string): { headers: string[]; rows: string[][] } => {
  const lines = content.split('\n').filter((line) => line.trim());
  if (lines.length === 0) return { headers: [], rows: [] };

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

  const headers = parseRow(lines[0]);
  const separator = lines[1] ? parseRow(lines[1]) : [];
  // Loose pipe blocks can have no GFM delimiter; keep all their cells.
  const hasTableDelimiter = separator.length === headers.length &&
    separator.every((cell) => /^:?-+:?$/.test(cell));
  const rows: string[][] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (i === 1 && /^[\|\-:\s]+$/.test(line)) continue; // separator row
    const cells = parseRow(line);
    if (hasTableDelimiter) {
      if (cells.length > headers.length) cells.length = headers.length;
      while (cells.length < headers.length) cells.push('');
    }
    rows.push(cells);
  }
  return { headers, rows };
};
