import React, { useRef } from 'react';
import type { Block } from '../../types';
import { InlineMarkdown } from '../InlineMarkdown';
import { stripAuthorColor } from '../../utils/authorColor';
import { sourceLineAttrs } from '../../utils/sourceLineAttrs';

interface TableBlockProps {
  block: Block;
  onHover?: (element: HTMLElement) => void;
  onLeave?: () => void;
  onOpenLinkedDoc?: (path: string) => void;
  onOpenCodeFile?: (path: string) => void;
  onNavigateAnchor?: (hash: string) => void;
  imageBaseDir?: string;
  onImageClick?: (src: string, alt: string) => void;
  githubRepo?: string;
  repoHost?: string;
}

// Parse pipe-delimited markdown table content into headers + rows.
// Exported so TableToolbar can reuse it to build a CSV copy without
// needing a second parser.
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

// RFC 4180 CSV escaping: quote values that contain a comma, double-quote,
// CR, or LF; escape inner double-quotes by doubling them.
const csvEscape = (value: string): string => {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
};

// Build RFC 4180 CSV from pre-parsed headers + rows. The popout uses this
// directly with TanStack's visible (filter + sort applied) rows. A coloured
// cell copies as its words (utils/authorColor).
export const buildCsvFromRows = (headers: string[], rows: string[][]): string => {
  const lines = [headers, ...rows].map((row) => row.map((cell) => csvEscape(stripAuthorColor(cell))).join(','));
  return lines.join('\n');
};

// Rebuild a pipe-delimited markdown table from pre-parsed headers + rows.
// Inverse of parseTableContent. Whitespace normalized (one space per cell
// padding). The popout uses this for copy-as-markdown when filter or sort
// might change what the user sees.
// parseTableContent unescapes `\|` → `|`, so cells may hold literal pipes.
// Re-escape on the way out — otherwise the serialized table sprouts extra
// columns wherever a cell had a pipe.
const mdCellEscape = (value: string): string => stripAuthorColor(value).replace(/\|/g, '\\|');

export const buildMarkdownTable = (headers: string[], rows: string[][]): string => {
  const headerLine = `| ${headers.map(mdCellEscape).join(' | ')} |`;
  const separator = `| ${headers.map(() => '---').join(' | ')} |`;
  const bodyLines = rows.map((row) => `| ${row.map(mdCellEscape).join(' | ')} |`);
  return [headerLine, separator, ...bodyLines].join('\n');
};

// Convert the markdown table's pipe-delimited source into RFC 4180 CSV.
// The hover toolbar uses this on the raw block content (no filter state).
export const buildCsv = (markdown: string): string => {
  const { headers, rows } = parseTableContent(markdown);
  return buildCsvFromRows(headers, rows);
};

export const TableBlock: React.FC<TableBlockProps> = ({
  block,
  onHover,
  onLeave,
  onOpenLinkedDoc,
  onOpenCodeFile,
  onNavigateAnchor,
  imageBaseDir,
  onImageClick,
  githubRepo,
  repoHost,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const { headers, rows } = parseTableContent(block.content);

  const handleMouseEnter = () => {
    if (containerRef.current && onHover) onHover(containerRef.current);
  };

  return (
    <div
      ref={containerRef}
      className="relative my-4"
      data-block-id={block.id}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={onLeave}
      {...sourceLineAttrs(block)}
    >
      <div className="overflow-x-auto">
      <table className="min-w-full border-collapse text-sm [overflow-wrap:normal]">
        <thead>
          <tr className="border-b border-border">
            {headers.map((header, i) => (
              <th key={i} className="px-3 py-2 text-left font-semibold text-foreground/90 bg-muted/30">
                <InlineMarkdown
                  imageBaseDir={imageBaseDir}
                  onImageClick={onImageClick}
                  text={header}
                  onOpenLinkedDoc={onOpenLinkedDoc}
                  onOpenCodeFile={onOpenCodeFile}
                  onNavigateAnchor={onNavigateAnchor}
                  githubRepo={githubRepo}
                  repoHost={repoHost}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIdx) => (
            <tr key={rowIdx} className="border-b border-border/50 hover:bg-muted/20">
              {row.map((cell, cellIdx) => (
                <td key={cellIdx} className="px-3 py-2 text-foreground/80">
                  <InlineMarkdown
                    imageBaseDir={imageBaseDir}
                    onImageClick={onImageClick}
                    text={cell}
                    onOpenLinkedDoc={onOpenLinkedDoc}
                    onOpenCodeFile={onOpenCodeFile}
                    onNavigateAnchor={onNavigateAnchor}
                    githubRepo={githubRepo}
                    repoHost={repoHost}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
};
