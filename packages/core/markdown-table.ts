/**
 * How a table block's Markdown splits into header cells and body cells. Pure
 * (no React, DOM or Node), so the window and a phone client draw the same
 * cells. `@plannotator/core/markdown-blocks` re-exports `parseTableContent`
 * beside `parseMarkdownToBlocks`, and `@plannotator/ui`'s
 * `components/blocks/TableBlock` re-exports it under the name it always had.
 */

// One row's cells. Trim first: a table nested under a list item arrives
// indented, and the outer pipes must be stripped from every row alike, header
// included. As on GitHub, a `|` right after a backslash is an escaped pipe, at
// the end of a row as in the middle, so `| B\\|` is one cell that renders "B|".
export const splitTableRow = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '') // Strip only an unescaped closing pipe.
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));

// Whether `line` is a GFM delimiter row (`--- | :---:`) for a header with
// `headerCells` cells: one `-` run per cell, each with optional colons.
export const isTableDelimiterRow = (line: string, headerCells: number): boolean => {
  const cells = splitTableRow(line);
  return cells.length === headerCells && cells.every((cell) => /^:?-+:?$/.test(cell));
};

// A table block's header and body rows, in the order they are drawn, each
// with its line offset from the block's first line. The delimiter row
// (`| --- |` or `--- | ---`) is left out.
export const tableContentRows = (lines: string[]): { line: string; offset: number }[] =>
  lines
    .map((line, offset) => ({ line: line.trim(), offset }))
    .filter(({ line }) => line)
    .filter(({ line }, index) => index !== 1 || !/^[|\-:\s]+$/.test(line));

// Parse pipe-delimited markdown table content into headers + rows.
export const parseTableContent = (content: string): { headers: string[]; rows: string[][] } => {
  const lines = content.split('\n').filter((line) => line.trim());
  if (lines.length === 0) return { headers: [], rows: [] };

  const headers = splitTableRow(lines[0]);
  // Loose pipe blocks can have no GFM delimiter; keep all their cells.
  const hasTableDelimiter = lines.length > 1 && isTableDelimiterRow(lines[1], headers.length);
  const rows: string[][] = [];
  for (const { line } of tableContentRows(lines).slice(1)) {
    const cells = splitTableRow(line);
    if (hasTableDelimiter) {
      if (cells.length > headers.length) cells.length = headers.length;
      while (cells.length < headers.length) cells.push('');
    }
    rows.push(cells);
  }
  return { headers, rows };
};
