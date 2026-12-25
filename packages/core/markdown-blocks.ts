/**
 * The document's blocks: the Markdown splitter every Plannotator surface draws
 * from (`parseMarkdownToBlocks`), its `Block` type and the list helpers. Pure
 * (no React, DOM or Node), so the window, the server and a phone client run
 * the same split. `@plannotator/ui/utils/parser` and `@plannotator/ui/types`
 * re-export everything here under the names they always had.
 */
import type { DiagramRenderKind } from './annotatable';
import {
  DIRECTIVE_OPEN_RE,
  HTML_BLOCK_TAGS,
  codeFenceCloseIndex,
  directiveCloseIndex,
  htmlBlockEndAt,
  htmlCommentEndAt,
  resolveReferenceLinks,
  scanDisplayMath,
  splitFrontmatter,
  type TagCloseIndex,
} from './markdown-structure';
import { FOOTNOTE_DEF_RE, FOOTNOTE_INDENTED_RE, footnoteKey, referencedDefinitionLabels } from './markdown-footnotes';
import { isTableDelimiterRow, splitTableRow, tableContentRows } from './markdown-table';

// A table block's cells, importable beside the splitter that makes the block.
export { parseTableContent } from './markdown-table';

export type AlertKind = 'note' | 'tip' | 'warning' | 'caution' | 'important';

export interface Block {
  id: string;
  type: 'paragraph' | 'heading' | 'blockquote' | 'list-item' | 'code' | 'hr' | 'table' | 'html' | 'directive' | 'math';
  content: string; // Plain text, or raw (unsanitized) HTML for type === 'html'
  level?: number; // For headings (1-6) or list indentation
  language?: string; // For code blocks (e.g., 'rust', 'typescript')
  checked?: boolean; // For checkbox list items (true = checked, false = unchecked, undefined = not a checkbox)
  ordered?: boolean; // For list items: true when source marker was \d+.
  orderedStart?: number; // For ordered list items: integer parsed from the marker (e.g. 5 for "5.")
  alertKind?: AlertKind; // For blockquotes starting with [!NOTE] / [!TIP] / etc.
  directiveKind?: string; // For directive containers (e.g. ':::note' → 'note')
  /**
   * Set on a GFM footnote definition (`[^label]: …`, with its indented
   * continuation lines): the label as written. The block is a 'paragraph'
   * whose `content` is the definition's source, marker included, so a surface
   * that does not draw footnotes shows it as written. Footnote-aware surfaces
   * (`@plannotator/ui/utils/footnotes`) draw it in the notes list at the end instead.
   */
  footnoteLabel?: string;
  order: number; // Sorting order
  startLine: number; // 1-based line number in source
  blankLinesBefore?: number; // Paragraph only, with parse option keepBlankLines: the blank lines (2+) typed before it
  sourceLineCount?: number; // Number of source lines consumed when it differs from content lines
  tableRowLineOffsets?: number[]; // Table only: each drawn row's line offset from startLine (header, then body)
  /**
   * Line offset a diagram comment's `sourceLine` is measured from, when it
   * differs from `startLine`. A ```mermaid fence in a document has its opening
   * line ABOVE the diagram's first line, so `startLine` is the right offset
   * there and this stays unset. A whole-file diagram source (.mmd/.dot) has no
   * fence: its first line IS document line 1, so it sets 0 here while
   * `startLine` keeps naming the block's own first line for the export's
   * `(lines a–b)` label.
   */
  diagramSourceLineOffset?: number;
  /**
   * Set on a whole-file code document (`renderAs: "code"`, see
   * `codeDocumentBlocks`): the document line of `content`'s first character.
   * The file is ONE block, so a comment's line label is counted from its
   * position inside `content`, not the block's span (which would name every
   * line). Unset everywhere else, so other labels stay as they were.
   */
  contentStartLine?: number;
}

/**
 * Whether line `j` opens a block that spans lines on its own (a fence,
 * display math with its close, a directive, a raw HTML block, a quote or a
 * table run). A footnote's indented continuation stops before such a line,
 * so the line is drawn exactly where it was before footnotes were drawn, and
 * `findQuestionBlocks` (core), which knows nothing of footnotes, still sees
 * every fence, directive and HTML block this parser sees.
 */
function opensMultiLineBlock(lines: string[], j: number, htmlCloseCache: Map<string, TagCloseIndex>): boolean {
  const t = lines[j].trim();
  if (t.startsWith('```') || t.startsWith('>') || t.startsWith('|') || DIRECTIVE_OPEN_RE.test(t)) return true;
  const math = t.startsWith('$$') ? '$$' : t.startsWith('\\[') ? '\\[' : null;
  if (math && scanDisplayMath(lines, j, math)) return true;
  return htmlBlockEndAt(lines, j, htmlCloseCache) !== -1;
}

/** A `|` that is not escaped with a backslash: a cell boundary in a table row. */
const UNESCAPED_PIPE_RE = /(?<!\\)\|/;

/** A line that starts a heading, quote, fence, list item or HTML comment: it ends a table even when it holds a `|`. */
const OPENS_OTHER_BLOCK_RE = /^(?:#{1,6}(?:\s|$)|>|```|~~~|[-*+]\s|\d{1,9}[.)]\s|<!-{2})/;

// The structural helpers moved to `@plannotator/core/markdown-structure` so
// `findQuestionBlocks` (core) splits a document exactly as this parser does.
export { HTML_BLOCK_TAGS, resolveReferenceLinks };

/**
 * Parsed YAML frontmatter value: scalar string, array, or nested map.
 */
export type FrontmatterValue =
  | string
  | FrontmatterValue[]
  | { [key: string]: FrontmatterValue };

/**
 * Parsed YAML frontmatter as key-value pairs.
 */
export interface Frontmatter {
  [key: string]: FrontmatterValue;
}

/** Number of leading whitespace characters on a line. */
function indentWidth(line: string): number {
  return line.length - line.trimStart().length;
}

/** Strip the common leading indentation shared by all non-empty lines. */
function dedentLines(lines: string[]): string[] {
  const indents = lines.filter((l) => l !== '').map(indentWidth);
  const minIndent = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => (l === '' ? '' : l.slice(minIndent)));
}

/**
 * Fold YAML `>`-style scalar lines: adjacent non-empty lines join with a
 * single space, and a run of N blank lines between paragraphs folds to N
 * newlines.
 */
function foldScalarLines(lines: string[]): string {
  let text = '';
  let started = false;
  let blanks = 0;
  for (const l of lines) {
    if (l === '') {
      blanks++;
      continue;
    }
    if (!started) {
      text = l;
      started = true;
    } else {
      text += blanks > 0 ? '\n'.repeat(blanks) : ' ';
      text += l;
    }
    blanks = 0;
  }
  return text;
}

/**
 * Parse a YAML block scalar (`|` literal keeps newlines / `>` folded joins
 * with spaces) whose body is the run of lines below `bodyStart` indented
 * deeper than `keyIndent`. Trailing blank lines are dropped and chomping
 * indicators are treated as strip. Returns the value and the index of the
 * last line the scalar consumed.
 */
function parseBlockScalar(
  lines: string[],
  bodyStart: number,
  keyIndent: number,
  folded: boolean,
): { value: string; endIndex: number } {
  const body: string[] = [];
  let j = bodyStart;
  for (; j < lines.length; j++) {
    // CRLF sources split on '\n' leave a trailing '\r' that would otherwise
    // survive into the folded value (every other parser path trims lines).
    const bodyLine = lines[j].replace(/\r$/, '');
    if (bodyLine.trim() === '') {
      body.push('');
      continue;
    }
    if (indentWidth(bodyLine) <= keyIndent) break; // dedent ends the block
    body.push(bodyLine);
  }
  const dedented = dedentLines(body);
  while (dedented.length && dedented[dedented.length - 1] === '') dedented.pop();
  const value = (folded ? foldScalarLines(dedented) : dedented.join('\n')).trim();
  return { value, endIndex: j - 1 };
}

/**
 * Parse a simple `key: value` pair from a line. Returns null if the line
 * is not a valid YAML mapping entry (e.g. scalar URLs or quoted strings).
 */
function parseKeyValue(str: string): { key: string; value: string } | null {
  // A QUOTED KEY is still a mapping entry: `"title": "Doc"` must yield
  // { title: "Doc" }, not nothing. Only a line that is nothing but a quoted
  // scalar (`"just a string"`) is not an entry — which is the case the char
  // after the closing quote distinguishes.
  const quote = str[0];
  if (quote === '"' || quote === "'") {
    const closing = str.indexOf(quote, 1);
    if (closing === -1) return null;
    if (str[closing + 1] !== ':') return null;
    // Same rule the unquoted branch applies: `key:value` is a scalar, not a
    // mapping entry. A colon at end of line (empty value) is fine.
    const afterColon = str[closing + 2];
    if (afterColon !== undefined && afterColon !== ' ' && afterColon !== '\t') {
      return null;
    }
    return { key: str.slice(1, closing), value: str.slice(closing + 2).trim() };
  }
  const colonIndex = str.indexOf(':');
  if (colonIndex <= 0) return null;
  if (colonIndex < str.length - 1 && str[colonIndex + 1] !== ' ' && str[colonIndex + 1] !== '\t') {
    return null;
  }
  const key = str.slice(0, colonIndex).trim();
  const value = str.slice(colonIndex + 1).trim();
  return { key, value };
}

/**
 * Extract YAML frontmatter from markdown if present.
 * Returns the parsed frontmatter, the remaining markdown, and the 1-based
 * line number where content begins in the original file (so downstream
 * line references stay accurate).
 */
export function extractFrontmatter(markdown: string): { frontmatter: Frontmatter | null; content: string; contentStartLine: number } {
  const { raw: frontmatterRaw, content: afterFrontmatter, contentStartLine } = splitFrontmatter(markdown);
  if (frontmatterRaw === null) {
    return { frontmatter: null, content: markdown, contentStartLine: 1 };
  }

  // Parse simple YAML (key: value pairs, indentation-aware)
  const frontmatter: Frontmatter = {};
  const mapStack: { indent: number; map: { [key: string]: FrontmatterValue } }[] = [
    { indent: -1, map: frontmatter },
  ];
  const arrayStack: { indent: number; array: FrontmatterValue[] }[] = [];
  let pendingKey: {
    key: string;
    indent: number;
    parentMap: { [key: string]: FrontmatterValue };
  } | null = null;

  const lines = frontmatterRaw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].replace(/\r$/, '');
    const trimmedLine = rawLine.trim();

    if (!trimmedLine) continue;

    const lineIndent = indentWidth(rawLine);

    // Array item (- value or - key: value)
    if (trimmedLine.startsWith('- ')) {
      const afterDash = trimmedLine.slice(2).trim();
      const kv = parseKeyValue(afterDash);

      if (pendingKey && lineIndent >= pendingKey.indent) {
        const newArray: FrontmatterValue[] = [];
        pendingKey.parentMap[pendingKey.key] = newArray;
        arrayStack.push({ indent: lineIndent, array: newArray });
        pendingKey = null;
      } else {
        pendingKey = null;
        while (arrayStack.length > 0 && arrayStack[arrayStack.length - 1].indent > lineIndent) {
          arrayStack.pop();
        }
      }

      while (mapStack.length > 1 && mapStack[mapStack.length - 1].indent >= lineIndent) {
        mapStack.pop();
      }

      const targetArray = arrayStack.length > 0 ? arrayStack[arrayStack.length - 1].array : null;

      if (kv) {
        const blockScalar = kv.value.match(/^([|>])[+-]?$/);
        let scalarVal = kv.value;
        if (blockScalar) {
          const { value: parsedScalar, endIndex } = parseBlockScalar(
            lines,
            i + 1,
            lineIndent,
            blockScalar[1] === '>',
          );
          scalarVal = parsedScalar;
          i = endIndex;
        }

        const mapElem: { [key: string]: FrontmatterValue } = {};
        if (scalarVal) {
          mapElem[kv.key] = scalarVal;
        } else {
          // The key sits two columns right of the dash (`- meta:`), so that —
          // not the dash's own indent — is the indent its nested block must be
          // measured against. Recording `lineIndent` here made the nested map
          // swallow the item's later sibling keys, because a sibling indented
          // to the key's column never dedented past the dash.
          pendingKey = { key: kv.key, indent: lineIndent + 2, parentMap: mapElem };
        }

        if (targetArray) {
          targetArray.push(mapElem);
        }
        mapStack.push({ indent: lineIndent, map: mapElem });
      } else {
        if (targetArray) {
          targetArray.push(afterDash);
        }
      }
      continue;
    }

    // Key: value pair
    const kv = parseKeyValue(trimmedLine);
    if (kv) {
      if (pendingKey) {
        if (lineIndent > pendingKey.indent) {
          const newMap: { [key: string]: FrontmatterValue } = {};
          pendingKey.parentMap[pendingKey.key] = newMap;
          mapStack.push({ indent: pendingKey.indent, map: newMap });
        }
        pendingKey = null;
      }

      while (arrayStack.length > 0 && arrayStack[arrayStack.length - 1].indent >= lineIndent) {
        arrayStack.pop();
      }
      while (mapStack.length > 1 && mapStack[mapStack.length - 1].indent >= lineIndent) {
        mapStack.pop();
      }

      const parentMap = mapStack[mapStack.length - 1].map;

      // Block scalar: `|` or `>`
      const blockScalar = kv.value.match(/^([|>])[+-]?$/);
      if (blockScalar) {
        const { value: scalarValue, endIndex } = parseBlockScalar(
          lines,
          i + 1,
          lineIndent,
          blockScalar[1] === '>',
        );
        parentMap[kv.key] = scalarValue;
        i = endIndex;
        continue;
      }

      if (kv.value) {
        parentMap[kv.key] = kv.value;
      } else {
        pendingKey = { key: kv.key, indent: lineIndent, parentMap };
      }
    }
  }

  return { frontmatter, content: afterFrontmatter, contentStartLine };
}


/** The most blank lines `keepBlankLines` keeps before a paragraph: a paste of hundreds does not push the text off screen. */
const MAX_KEPT_BLANK_LINES = 10;

/** A setext heading underline: up to three spaces, then only `=` or only `-`. */
const SETEXT_UNDERLINE_RE = /^ {0,3}(=+|-+)[ \t]*$/;

/** A line that ends like a sentence (`.` `!` `?` `:` `;` `,`, also before a closing quote, bracket or emphasis mark). */
const SENTENCE_END_RE = /[.!?:;,]["'\u2019\u201d\u00bb)\]}*_~]*$/;

/**
 * Whether paragraph lines over a setext underline become a heading. `===`
 * always does. `---` does only under one short title line: a sentence, a
 * paragraph of several lines, a line holding `|` or an HTML comment stays a
 * paragraph over a divider, as plans written with `---` between sections
 * expect.
 */
const isSetextHeading = (buffer: string[], underline: string): boolean =>
  underline[0] === '=' ||
  (buffer.length === 1 && !buffer[0].includes('|') && !buffer[0].trimStart().startsWith('<!--') && !SENTENCE_END_RE.test(buffer[0].trimEnd()));

export interface ParseMarkdownOptions {
  /**
   * Strip a leading `--- ... ---` pair as frontmatter (default true).
   * Pass false for non-markdown plain-text sources (.yaml/.json/.txt/…)
   * where the delimiters are real content — a multi-document YAML starts
   * with them (see shouldStripFrontmatter in @plannotator/core/annotatable).
   */
  frontmatter?: boolean;
  /**
   * Person-typed text (Inbox): a paragraph that follows 2+ blank lines records
   * the run as `blankLinesBefore`, so the renderer can keep the empty lines
   * the person typed (as Slack does) instead of folding them into one gap.
   */
  keepBlankLines?: boolean;
}


/**
 * The block list for a whole-file diagram source (`plannotator annotate
 * flow.mmd`): ONE code block carrying the file's raw text, which `Viewer`
 * hands to the same `DiagramBlock` a ```mermaid fence in a plan produces.
 * Everything downstream — diagram comments, the annotations rail, the export's
 * `Diagram node <label> (<id>), line <n>` location line, drafts, restore — is
 * the fence path unchanged.
 *
 * `diagramSourceLineOffset: 0` is the load-bearing part. `DiagramBlock` passes
 * it as the viewer's `sourceLineOffset` and the codec adds it to the 1-based
 * line WITHIN the diagram source; for a fence that offset is the fence's own
 * opening line, which sits one line above the diagram's first line. A diagram
 * FILE has no fence, so its first line is document line 1 and the offset is 0
 * — the 1 a synthesized ```mermaid wrapper would produce puts every exported
 * diagram line one too high. `startLine`/`sourceLineCount` still describe the
 * block itself, so the export's `(lines a–b)` label names the file's real
 * span.
 */
export const diagramDocumentBlocks = (text: string, kind: DiagramRenderKind): Block[] => [
  {
    id: 'block-0',
    type: 'code',
    content: text,
    // `dot` is what isGraphvizLanguage reads for the Graphviz engine.
    language: kind === 'graphviz' ? 'dot' : kind,
    order: 1,
    startLine: 1,
    // A trailing newline ends the last line, it does not start another.
    sourceLineCount: text === '' ? 0 : text.replace(/\n$/, '').split('\n').length,
    diagramSourceLineOffset: 0,
  },
];

/**
 * Largest code document highlighted in its language. A whole file is one
 * Shiki pass on the main thread, and a big log or JSON dump would stall the
 * page, so past this it shows as plain monospace text, still annotatable.
 */
export const CODE_DOCUMENT_HIGHLIGHT_LIMIT = 128 * 1024;

/**
 * Blocks for a whole-file config or data source (`renderAs: "code"`): ONE code
 * block over the raw text, in `language` (see `codeDocumentLanguage`), so a
 * TOML or YAML comment stays a comment instead of becoming a markdown heading.
 * The file's first line is document line 1, as for a diagram file.
 */
export const codeDocumentBlocks = (text: string, language: string | undefined): Block[] => [
  {
    id: 'block-0',
    type: 'code',
    content: text,
    language: language && text.length <= CODE_DOCUMENT_HIGHLIGHT_LIMIT ? language : undefined,
    order: 1,
    startLine: 1,
    // A comment names the lines it sits on, not the whole file.
    contentStartLine: 1,
    // A trailing newline ends the last line, it does not start another.
    sourceLineCount: text === '' ? 0 : text.replace(/\n$/, '').split('\n').length,
  },
];

/**
 * A simplified markdown parser that splits content into linear blocks.
 * For a production app, we would use a robust AST walker (remark),
 * but for this demo, we want predictable text-anchoring.
 */
export const parseMarkdownToBlocks = (markdown: string, options?: ParseMarkdownOptions): Block[] => {
  const blocks = parseBlocks(markdown, options, null);
  // GFM footnotes (utils/footnotes.ts): a `[^label]:` line is a note only when
  // the document also cites `[^label]` outside code. Any other document (most
  // of them, and every one written before footnotes were drawn) is the parse
  // above, unchanged.
  const notes = referencedDefinitionLabels(blocks);
  if (!notes) return blocks;
  return keepBlockIds(blocks, parseBlocks(markdown, options, notes));
};

/**
 * Give the parse with notes the block ids the parse without them had. Ids
 * are positional (`block-N`), and comments, ticked checkboxes and attached
 * files' line labels are stored by them, so every block that is not a note
 * keeps the id it had before footnotes were drawn: it starts on the same
 * line as a block of the plain parse. A note that started a paragraph there
 * takes that paragraph's id; a note that interrupts a paragraph or follows
 * another note gets an id derived from the block before it
 * (`block-4-fn1`, `block-4-fn2`), which takes no number from the count. A
 * block the plain parse had inside a note's lines (an indented paragraph)
 * leaves its number unused.
 */
function keepBlockIds(plain: Block[], withNotes: Block[]): Block[] {
  // Blocks by start line, in order: display math closing mid-line
  // (`$$x$$ more`) starts two blocks on one line, matched in turn.
  const byLine = new Map<number, Block[]>();
  for (const block of plain) {
    const onLine = byLine.get(block.startLine);
    if (onLine) onLine.push(block);
    else byLine.set(block.startLine, [block]);
  }
  let prev: Block | null = null;
  let derived = 0;
  for (const block of withNotes) {
    const same = byLine.get(block.startLine)?.shift();
    if (same) {
      block.id = same.id;
      block.order = same.order;
      prev = same;
      derived = 0;
    } else {
      derived++;
      block.id = `${prev ? prev.id : 'block'}-fn${derived}`;
      block.order = prev ? prev.order : 0;
    }
  }
  return withNotes;
}

/** The block splitter. `notes`: the footnote labels (`footnoteKey`) that are notes in this document, or null for none. */
const parseBlocks = (markdown: string, options: ParseMarkdownOptions | undefined, notes: ReadonlySet<string> | null): Block[] => {
  const { content: rawContent, contentStartLine } =
    options?.frontmatter === false
      ? { content: markdown, contentStartLine: 1 }
      : extractFrontmatter(markdown);
  // Resolve link reference definitions into inline links before splitting. This
  // blanks definition lines in place, so line count (and every block's
  // startLine) is preserved.
  const cleanMarkdown = resolveReferenceLinks(rawContent);
  const lines = cleanMarkdown.split('\n');
  const blocks: Block[] = [];
  let currentId = 0;
  // Cache for findHtmlBlockEnd's per-tag-name prefix-sum index — scoped per
  // parse call (per document) and shared across every HTML-block opener
  // encountered below, so a document with many consecutive openers of the
  // same tag only pays its one-time O(N) build cost once.
  const htmlCloseCache = new Map<string, TagCloseIndex>();

  let buffer: string[] = [];
  let currentType: Block['type'] = 'paragraph';
  let currentLevel = 0;
  let bufferStartLine = contentStartLine;
  let lastLineWasBlank = false;
  let bufferBlankRun = 0;

  // An open footnote definition (`notes` only): its lines as written.
  let note: { label: string; startLine: number; lines: string[] } | null = null;
  const closeNote = () => {
    if (!note) return;
    blocks.push({
      id: `block-${currentId++}`,
      type: 'paragraph',
      content: note.lines.map((l) => l.trimEnd()).join('\n'),
      footnoteLabel: note.label,
      order: currentId,
      startLine: note.startLine,
    });
    note = null;
  };

  // Every block start below flushes first, which also ends an open note: the
  // one rule for where a note's lazy text stops is this loop's own.
  const flush = () => {
    closeNote();
    if (buffer.length > 0) {
      const content = buffer.join('\n');
      blocks.push({
        ...(currentType === 'paragraph' && bufferBlankRun > 1 ? { blankLinesBefore: bufferBlankRun } : {}),
        id: `block-${currentId++}`,
        type: currentType,
        content: content,
        level: currentLevel,
        order: currentId,
        startLine: bufferStartLine
      });
      buffer = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const currentLineNum = i + contentStartLine;
    // A comment over several lines is read as one line of text, so no line in
    // it starts or ends a block and the renderer skips it whole, as it skips
    // any comment. A blank line in it gets a space: a list item's content is
    // split into paragraphs at blank lines, which would cut the comment.
    const commentEnd = htmlCommentEndAt(lines, i);
    if (commentEnd > i) {
      lines[commentEnd] = lines.slice(i, commentEnd + 1).map((l) => (l.trim() === '' ? ' ' : l)).join('\n');
      i = commentEnd;
    }
    const line = lines[i];
    const trimmed = line.trim();
    const prevLineWasBlank = lastLineWasBlank;
    lastLineWasBlank = false;

    // An open footnote holds lines indented four spaces (or a tab), and after
    // a blank line only those: blank lines followed by one stay in the note
    // (a second paragraph, a list); a blank line followed by anything else
    // ends it. A line that opens a multi-line block never joins a note.
    if (note) {
      if (trimmed === '') {
        let k = i + 1;
        while (k < lines.length && lines[k].trim() === '') k++;
        if (k < lines.length && FOOTNOTE_INDENTED_RE.test(lines[k]) && !opensMultiLineBlock(lines, k, htmlCloseCache)) {
          note.lines.push(...lines.slice(i, k));
          i = k - 1;
          continue;
        }
        closeNote();
      } else if (FOOTNOTE_INDENTED_RE.test(line) && !opensMultiLineBlock(lines, i, htmlCloseCache)) {
        note.lines.push(line);
        continue;
      }
    }

    // Setext headings: a line of only `=` (level 1) or only `-` (level 2)
    // right under paragraph text makes that text a heading (`isSetextHeading`
    // says when `-` does). It comes before the rule check so `Title\n---` is
    // a heading, not text and a rule; with no text above it, `---` is still a
    // rule.
    const setext = buffer.length > 0 && !note ? SETEXT_UNDERLINE_RE.exec(line) : null;
    if (setext && isSetextHeading(buffer, setext[1])) {
      blocks.push({
        id: `block-${currentId++}`,
        type: 'heading',
        content: buffer.map((text) => text.trim()).join('\n'),
        level: setext[1][0] === '=' ? 1 : 2,
        order: currentId,
        startLine: bufferStartLine
      });
      buffer = [];
      continue;
    }

    // Headings: one to six `#` followed by a space or the end of the line
    // (CommonMark ATX). `#123 fixed`, `#hashtag` and `#!/bin/sh` are text,
    // so an issue ref that starts a line keeps its link.
    const headingMatch = trimmed.match(/^(#{1,6})(?:\s|$)/);
    if (headingMatch) {
      flush();
      const level = headingMatch[1].length;
      blocks.push({
        id: `block-${currentId++}`,
        type: 'heading',
        // An optional closing run of `#` after a space is not part of the
        // text (CommonMark ATX), so `## Title ##` reads `Title` as on GitHub.
        content: trimmed.replace(/^#+\s*/, '').replace(/(?:^|[ \t]+)#+$/, ''),
        level,
        order: currentId,
        startLine: currentLineNum
      });
      continue;
    }

    // Horizontal rule (CommonMark thematic break): three or more of the same
    // `-`, `*` or `_`, with spaces or tabs between them allowed, so `___`,
    // `* * *` and `- - -` draw a rule as they do on GitHub.
    if (/^([-*_])(?:[ \t]*\1){2,}$/.test(trimmed)) {
      flush();
      blocks.push({
        id: `block-${currentId++}`,
        type: 'hr',
        content: '',
        order: currentId,
        startLine: currentLineNum
      });
      continue;
    }

    // List Items (Simple detection). CommonMark bullets are `-`, `*` and `+`,
    // and an ordered marker ends in `.` or `)`, so `+ item` and `1) step`
    // draw as a list, as they do on GitHub.
    const listMatch = trimmed.match(/^([-*+]|(\d+)[.)])\s/);
    if (listMatch) {
      flush(); // Treat each list item as a separate block for easier annotation
      // Calculate indentation level from leading whitespace
      const leadingWhitespace = line.match(/^(\s*)/)?.[1] || '';
      // Count spaces (2 spaces = 1 level) or tabs (1 tab = 1 level)
      const spaceCount = leadingWhitespace.replace(/\t/g, '  ').length;
      const listLevel = Math.floor(spaceCount / 2);

      // Distinguish numeric markers (\d+.) from bullet markers (* / -)
      const ordered = listMatch[2] !== undefined;
      const orderedStart = ordered ? parseInt(listMatch[2]!, 10) : undefined;

      // Remove list marker
      let content = trimmed.slice(listMatch[0].length);

      // Check for checkbox syntax: [ ] or [x] or [X]
      let checked: boolean | undefined = undefined;
      const checkboxMatch = content.match(/^\[([ xX])\]\s*/);
      if (checkboxMatch) {
        checked = checkboxMatch[1].toLowerCase() === 'x';
        content = content.replace(/^\[([ xX])\]\s*/, '');
      }

      blocks.push({
        id: `block-${currentId++}`,
        type: 'list-item',
        content,
        level: listLevel,
        checked,
        ordered: ordered || undefined,
        orderedStart,
        order: currentId,
        startLine: currentLineNum
      });
      continue;
    }

    // Blockquotes: a run of consecutive `>` lines (blank `>` lines included)
    // is ONE quote block, the way GitHub renders it: one quote, one bar. A
    // truly blank line ends the run, so the next `>` starts a fresh quote; a
    // line without `>` is not a lazy continuation (it starts a paragraph).
    //
    // `content` is the quote's own markdown: each line with its `>` marker and
    // one following space or tab removed (deeper indentation is kept, so a
    // fenced code block or a nested list inside the quote keeps its shape) and
    // trailing whitespace trimmed, one content line per source line. Blank
    // lines at the quote's edges are dropped (`startLine` moves past leading
    // ones), so the block's line span is the quote's text. The renderer
    // (`BlockquoteBlock`) parses `content` again with this function and draws
    // the inner blocks (paragraphs, code fences, lists, nested quotes) inside
    // the one quote, while the quote stays a single annotatable block with a
    // single `data-block-id`.
    //
    // GitHub alerts (`> [!KIND]` as the run's first line): the marker line tags
    // the block, and the body is every later line with its `>` marker and one
    // following space or tab removed and trailing whitespace trimmed, as a
    // quote's content is (so a fence nested under a list item keeps its
    // indentation), empty leading lines skipped. AlertBlock renders it.
    if (trimmed.startsWith('>')) {
      flush();
      let runEnd = i;
      while (runEnd + 1 < lines.length && lines[runEnd + 1].trim().startsWith('>')) runEnd++;
      const run = lines.slice(i, runEnd + 1);
      const quoteStartLine = currentLineNum;
      i = runEnd;
      const alertMatch = trimmed
        .replace(/^>\s*/, '')
        .match(/^\[!(NOTE|TIP|WARNING|CAUTION|IMPORTANT)\]\s*$/i);
      if (alertMatch) {
        const body = run.slice(1).reduce((acc, raw) => {
          const stripped = raw.replace(/^\s*>[ \t]?/, '').trimEnd();
          return acc ? acc + '\n' + stripped : stripped;
        }, '');
        blocks.push({
          id: `block-${currentId++}`,
          type: 'blockquote',
          content: body,
          alertKind: alertMatch[1].toLowerCase() as 'note' | 'tip' | 'warning' | 'caution' | 'important',
          order: currentId,
          startLine: quoteStartLine,
        });
        continue;
      }
      const inner = run.map((raw) => raw.replace(/^\s*>[ \t]?/, '').trimEnd());
      let first = 0;
      while (first < inner.length - 1 && inner[first] === '') first++;
      let last = inner.length - 1;
      while (last > first && inner[last] === '') last--;
      blocks.push({
        id: `block-${currentId++}`,
        type: 'blockquote',
        content: inner.slice(first, last + 1).join('\n'),
        order: currentId,
        startLine: quoteStartLine + first,
      });
      continue;
    }
    
    // Code blocks (naive). Count backticks in the opening fence to support
    // nested fences (e.g. ```` wrapping ```); the extent is shared with core.
    if (trimmed.startsWith('```')) {
      flush();
      const codeStartLine = currentLineNum;
      const fenceLen = trimmed.match(/^`+/)?.[0].length ?? 3;
      // Extract language from fence (e.g., ```rust → "rust")
      const language = trimmed.slice(fenceLen).trim() || undefined;
      const close = codeFenceCloseIndex(lines, i);
      const codeContent = lines.slice(i + 1, close);
      i = close;
      blocks.push({
        id: `block-${currentId++}`,
        type: 'code',
        content: codeContent.join('\n'),
        language,
        order: currentId,
        startLine: codeStartLine
      });
      continue;
    }

    // Display math: $$ ... $$ or \[ ... \] — only when the close actually
    // exists. An unclosed opener (a stray delimiter, informal money like
    // "$$100k for infra", a `\[deprecated\]`-style line) must NOT swallow the
    // rest of the document: scanDisplayMath scans ahead without committing
    // and answers null, and the line falls through as ordinary text.
    const mathDelimiter = trimmed.startsWith('$$') ? '$$' : trimmed.startsWith('\\[') ? '\\[' : null;
    const math = mathDelimiter ? scanDisplayMath(lines, i, mathDelimiter) : null;
    if (math) {
      flush();
      const mathStartLine = currentLineNum;
      i = math.closeLine;
      blocks.push({
        id: `block-${currentId++}`,
        type: 'math',
        content: math.body.join('\n'),
        order: currentId,
        startLine: mathStartLine,
        sourceLineCount: i + contentStartLine - mathStartLine + 1,
      });
      // Trailing text after the close isn't math — reprocess it as its own
      // line so it renders normally instead of being swallowed into the block.
      if (math.remainder) {
        lines[i] = math.remainder;
        i--;
      }
      continue;
    }

    // Tables. A line that starts with `|` opens one, as does any line with an
    // unescaped `|` whose next line is a matching GFM delimiter row
    // (`a | b` over `--- | ---`), so a table written without outer pipes is
    // drawn as one, as on GitHub. Prose with pipes has no delimiter row under
    // it and stays a paragraph.
    const pipelessTable = !trimmed.startsWith('|') && UNESCAPED_PIPE_RE.test(trimmed) &&
      i + 1 < lines.length && isTableDelimiterRow(lines[i + 1], splitTableRow(line).length);
    if (trimmed.startsWith('|') || pipelessTable) {
      flush();
      const tableStartLine = currentLineNum;
      const tableLines: string[] = [line];
      // With a delimiter row the table is a GFM table: its delimiter row and
      // body rows may leave out the outer pipes. Without one (a loose pipe
      // block) only lines that start with `|` continue it, as before.
      const delimited = pipelessTable ||
        (i + 1 < lines.length && isTableDelimiterRow(lines[i + 1], splitTableRow(line).length));
      if (delimited) {
        i++;
        tableLines.push(lines[i]);
      }

      // Collect all consecutive table lines
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1].trim();
        if (nextLine.startsWith('|') || (delimited && UNESCAPED_PIPE_RE.test(nextLine) && !OPENS_OTHER_BLOCK_RE.test(nextLine))) {
          i++;
          tableLines.push(lines[i]);
        } else {
          break;
        }
      }

      blocks.push({
        id: `block-${currentId++}`,
        type: 'table',
        content: tableLines.join('\n'),
        order: currentId,
        startLine: tableStartLine,
        tableRowLineOffsets: tableContentRows(tableLines).map(({ offset }) => offset),
      });
      continue;
    }

    // Directive container: `:::kind` opens, `:::` closes. Inline kind is
    // restricted to simple identifiers (letters, digits, hyphens). Body is
    // accumulated verbatim and rendered with inline markdown.
    const directiveOpen = trimmed.match(DIRECTIVE_OPEN_RE);
    if (directiveOpen) {
      flush();
      const directiveStartLine = currentLineNum;
      const kind = directiveOpen[1].toLowerCase();
      const close = directiveCloseIndex(lines, i);
      const bodyLines = lines.slice(i + 1, close);
      i = close;
      blocks.push({
        id: `block-${currentId++}`,
        type: 'directive',
        content: bodyLines.join('\n'),
        directiveKind: kind,
        order: currentId,
        startLine: directiveStartLine,
      });
      continue;
    }

    // Raw HTML blocks. A line starting with a known block-level HTML tag
    // opens an HTML block. For opening tags we accumulate until the matching
    // close tag is balanced (so `<details>…blank line…</details>` renders as
    // one unit, matching GitHub's flavored behavior rather than strict
    // CommonMark §4.6 Type 6 blank-line termination). For a line that starts
    // with a close tag, we fall back to blank-line termination. Content is
    // sanitized at render time, not here.
    const htmlEnd = htmlBlockEndAt(lines, i, htmlCloseCache);
    if (htmlEnd !== -1) {
      flush();
      const htmlStartLine = currentLineNum;
      const htmlLines = lines.slice(i, htmlEnd + 1);
      i = htmlEnd;
      blocks.push({
        id: `block-${currentId++}`,
        type: 'html',
        content: htmlLines.join('\n'),
        order: currentId,
        startLine: htmlStartLine,
      });
      continue;
    }

    // Empty lines separate paragraphs
    if (trimmed === '') {
      flush();
      currentType = 'paragraph';
      lastLineWasBlank = true;
      continue;
    }
    // List continuation: indented line after a list item merges into it.
    // Tight (no blank line): 1+ whitespace, joined with \n (same paragraph).
    // Loose (after blank line): 2+ spaces, joined with \n\n (new paragraph within the item).
    if (
      !note &&
      buffer.length === 0 &&
      blocks.length > 0 &&
      blocks[blocks.length - 1].type === 'list-item' &&
      (prevLineWasBlank ? /^\s{2,}/ : /^\s+/).test(line)
    ) {
      const sep = prevLineWasBlank ? '\n\n' : '\n';
      blocks[blocks.length - 1].content += sep + trimmed;
      continue;
    }

    // GFM footnote definition (`[^label]: …`) of a note this document cites:
    // one block holding the definition as written, with its lazy lines (any
    // line the loop would add to a paragraph) and its indented lines (above).
    // Like a heading, it may interrupt a paragraph.
    const footnoteDef = notes && (line.startsWith('[^') || line.startsWith(' ')) ? FOOTNOTE_DEF_RE.exec(line) : null;
    if (footnoteDef && notes!.has(footnoteKey(footnoteDef[1]))) {
      flush();
      note = { label: footnoteDef[1], startLine: currentLineNum, lines: [line] };
      continue;
    }
    // Any other line the loop would add to a paragraph is the note's lazy
    // text, except a `[^x]:` line nobody cites: that ends the note and stays
    // an ordinary paragraph where it is written (its text never moves to the
    // notes list). It was part of the note's paragraph before, so it has no
    // id of its own there: `keepBlockIds` derives one (`block-k-fn2`).
    if (note) {
      if (!FOOTNOTE_DEF_RE.test(line)) {
        note.lines.push(line);
        continue;
      }
      closeNote();
    }

    // Accumulate paragraph text
    if (buffer.length === 0) {
      bufferStartLine = currentLineNum;
      bufferBlankRun = 0;
      if (options?.keepBlankLines && blocks.length > 0) {
        for (let j = currentLineNum - contentStartLine - 1; j >= 0 && lines[j].trim() === '' && bufferBlankRun < MAX_KEPT_BLANK_LINES; j--) bufferBlankRun++;
      }
    }
    buffer.push(line);
  }
  
  flush(); // Final flush

  return blocks;
};

/**
 * Compute the display index for each list item in a contiguous list group.
 *
 * Returns a parallel array where each entry is either:
 *   - a positive integer (the numeral to render for an ordered item), or
 *   - null (the item is unordered, render a bullet symbol).
 *
 * Semantics:
 *   - A run of consecutive ordered items at the same level increments
 *     sequentially. The first item in a run uses its `orderedStart` (the
 *     number from the source markdown); subsequent items renumber from there
 *     so `1. / 2. / 5.` renders as 1, 2, 3 (matches CommonMark).
 *   - An unordered item at level L breaks the ordered streak at L. The next
 *     ordered item at L restarts from its own `orderedStart`.
 *   - Visiting a level shallower than the current one truncates deeper-level
 *     state, so re-entering that depth later starts fresh. Top-level numbering
 *     continues across nested children of any kind.
 */
export const computeListIndices = (blocks: Block[]): (number | null)[] => {
  const counters: number[] = [];
  const lastOrderedAtLevel: boolean[] = [];

  return blocks.map(block => {
    const lvl = block.level || 0;
    // Sibling change at any deeper level resets those levels.
    counters.length = lvl + 1;
    lastOrderedAtLevel.length = lvl + 1;

    if (!block.ordered) {
      lastOrderedAtLevel[lvl] = false;
      return null;
    }

    if (lastOrderedAtLevel[lvl]) {
      counters[lvl] = (counters[lvl] ?? 0) + 1;
    } else {
      counters[lvl] = block.orderedStart ?? 1;
    }
    lastOrderedAtLevel[lvl] = true;
    return counters[lvl];
  });
};

/** A run of blocks to render: a single block, or consecutive list items grouped
 *  together so list numbering/indent can be computed across the run. */
export type RenderGroup =
  | { type: 'single'; block: Block }
  | { type: 'list-group'; blocks: Block[]; key: string };

/** Groups consecutive list-item blocks so a list renders as one unit. */
export function groupBlocks(blocks: Block[]): RenderGroup[] {
  const groups: RenderGroup[] = [];
  let i = 0;
  while (i < blocks.length) {
    if (blocks[i].type === 'list-item') {
      const listBlocks: Block[] = [];
      while (i < blocks.length && blocks[i].type === 'list-item') {
        listBlocks.push(blocks[i]);
        i++;
      }
      groups.push({ type: 'list-group', blocks: listBlocks, key: `list-${listBlocks[0].id}` });
    } else {
      groups.push({ type: 'single', block: blocks[i] });
      i++;
    }
  }
  return groups;
}

