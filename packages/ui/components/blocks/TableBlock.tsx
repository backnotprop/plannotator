import React, { useMemo, useRef } from 'react';
import { parseTableContent } from '@plannotator/core/markdown-blocks';
import type { Block } from '../../types';
import { LONG_ROWS, tableShape } from './tableShape';
import { tableLook } from './tableLook';
import { OpenTableButton, useGridEdges, useScrollEdges } from './TableScroll';
import { TABLE_QUERY, useMediaQuery, useTableView } from './useTableView';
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
  /** Opens the table full screen (the Viewer's TablePopout): "Open table" under a phone's scrolled table. */
  onExpand?: () => void;
}

// The table's cells come from core (a phone client parses the same way);
// re-exported so every importer of this file keeps its import.
export { parseTableContent };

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
  onExpand,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const { headers, rows } = useMemo(() => parseTableContent(block.content), [block.content]);
  const shape = useMemo(() => tableShape(headers, rows), [headers, rows]);
  // On a phone the table takes the view its shape calls for (tableShape.ts); everywhere else, the grid.
  const view = useTableView(containerRef, tableRef, shape, block.content);
  const scrolled = useScrollEdges(view === 'scroll', containerRef, scrollerRef);
  // A wide window's grid wider than its column scrolls in its own scroller, with the fade while there is more.
  const wide = !useMediaQuery(TABLE_QUERY);
  const gridEdges = useGridEdges(view === 'grid' && wide, scrollerRef, tableRef);
  const edges = view === 'grid' ? gridEdges : scrolled;
  // One tree for every view, the same elements and the same text in the same order: only classes and roles
  // change, so a comment's highlight (stored by element and text offset) lands on the same words in each view.
  const look = tableLook(view, headers, shape, rows.length > LONG_ROWS, edges);

  const handleMouseEnter = () => {
    if (containerRef.current && onHover) onHover(containerRef.current);
  };

  return (
    <div
      ref={containerRef}
      className={view === 'scroll' && onExpand ? `${look.frame} [--pn-table-foot:34px]` : look.frame}
      data-block-id={block.id}
      data-block-type="table"
      data-table-view={view === 'grid' ? undefined : view}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={onLeave}
      {...sourceLineAttrs(block)}
    >
      <div ref={scrollerRef} {...look.scroller} onScroll={view === 'scroll' || (view === 'grid' && wide) ? edges.read : undefined}>
      <table ref={tableRef} {...look.table}>
        <thead {...look.thead}>
          <tr {...look.headRow} data-table-line-offset={block.tableRowLineOffsets?.[0]}>
            {headers.map((header, i) => (
              // Each cell reads in its own direction (Hebrew or Arabic from the right); the columns keep their order.
              <th key={i} dir="auto" {...look.th(i)}>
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
        <tbody {...look.tbody}>
          {rows.map((row, rowIdx) => (
            <tr key={rowIdx} {...look.row} data-table-line-offset={block.tableRowLineOffsets?.[rowIdx + 1]}>
              {row.map((cell, cellIdx) => (
                <td key={cellIdx} dir="auto" {...look.td(cellIdx, cell)}>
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
      {view === 'scroll' && onExpand && <OpenTableButton onOpen={onExpand} />}
    </div>
  );
};
