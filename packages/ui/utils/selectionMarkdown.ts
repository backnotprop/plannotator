import { useEffect, type RefObject } from 'react';
import { richCopySourceFromRange, selectionRangeToHtml, type RichCopySource } from './richClipboard';

/**
 * A selection of rendered Markdown as Markdown. Blocks the selection covers
 * whole are sliced from the source their root registered (`setMarkdownSource`,
 * lines from `data-doc-source-line`), so they are exact. A block cut by the
 * selection, or one with no source, is converted from the DOM: marks, links,
 * list markers, quotes, tables, fences and math, with no escaping added. A
 * selection inside one code block is its code alone.
 */

const sources = new WeakMap<Element, string>();

export function setMarkdownSource(root: Element | null, markdown: string): void {
  if (root) sources.set(root, markdown);
}

const SKIP = 'button, svg, input, textarea, select, style, script, img, video, iframe, .annotation-exclude, [aria-hidden="true"], [data-print-hide]';
const BLOCK = '[data-block-id]';

const toElement = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

function skipped(node: Node, within: Element): boolean {
  const hit = toElement(node)?.closest(SKIP);
  return !!hit && hit !== within && within.contains(hit);
}

interface TextEnds { first: Text; fi: number; last: Text; li: number; head: string }

function textEnds(el: Element): TextEnds | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let first: Text | null = null;
  let last: Text | null = null;
  let fi = 0;
  let li = 0;
  let head = '';
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const at = n.data.search(/\S/);
    if (at < 0 || skipped(n, el)) continue;
    if (!first) { first = n; fi = at; }
    last = n;
    li = n.data.trimEnd().length - 1;
    if (head.length < 6) head += alnum(n.data);
  }
  return first && last ? { first, fi, last, li, head: head.slice(0, 6) } : null;
}

const alnum = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '');

function headOf(el: Element): string {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let head = '';
  for (let n = walker.nextNode(); n && head.length < 6; n = walker.nextNode()) {
    if (!skipped(n, el)) head += alnum((n as Text).data);
  }
  return head.slice(0, 6);
}

function clip(range: Range, el: Element): Range {
  const r = document.createRange();
  r.selectNodeContents(el);
  if (range.compareBoundaryPoints(Range.START_TO_START, r) > 0) r.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, r) < 0) r.setEnd(range.endContainer, range.endOffset);
  return r;
}

function lineSpan(el: Element): [number, number] | null {
  const m = /^(\d+)(?:–(\d+))?$/.exec(el.getAttribute('data-doc-source-line') ?? '');
  return m ? [Number(m[1]), Number(m[2] ?? m[1])] : null;
}

/** The top-level blocks of the nearest document (`scope`) that the range touches. */
function outermostBlocks(ca: Element, range: Range, scope: Element | null): Element[] {
  const parentBlock = (el: Element) => {
    const up = el.parentElement?.closest(BLOCK);
    return up && (!scope || scope.contains(up)) ? up : null;
  };
  const inner = ca.closest(BLOCK);
  if (inner && (!scope || scope.contains(inner))) {
    let top = inner;
    for (let up = parentBlock(top); up; up = parentBlock(up)) top = up;
    return [top];
  }
  return Array.from(ca.querySelectorAll(BLOCK)).filter((el) => {
    const up = parentBlock(el);
    return !(up && ca.contains(up)) && range.intersectsNode(el);
  });
}

function sourceRoot(node: Node): { el: Element; source: string } | null {
  for (let el = toElement(node); el; el = el.parentElement) {
    const source = sources.get(el);
    if (source !== undefined) return { el, source };
  }
  return null;
}

const SEP_BLOCK = '\u0001';
const SEP_LINE = '\u0002';

function resolve(text: string): string {
  return text
    .replace(/[\u0001\u0002]+/g, (run) => (run.includes(SEP_BLOCK) ? '\n\n' : '\n'))
    .replace(/^\n+|\n+$/g, '');
}

function wrap(mark: string, inner: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
  return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : inner;
}

let markerWidths: number[] = [];

function listPrefix(el: Element): string {
  const level = Number(el.getAttribute('data-rich-list-level')) || 0;
  const index = el.getAttribute('data-rich-list-index');
  const checked = el.getAttribute('data-rich-list-checked');
  const marker = el.getAttribute('data-rich-list-kind') === 'ol' && index ? `${index}. ` : '- ';
  const box = checked === 'true' ? '[x] ' : checked === 'false' ? '[ ] ' : '';
  let indent = '';
  for (let i = 0; i < level; i++) indent += ' '.repeat(markerWidths[i] ?? 2);
  markerWidths = markerWidths.slice(0, level);
  markerWidths[level] = marker.length;
  return indent + marker + box;
}

const longestRun = (text: string, ch: string) => Math.max(0, ...(text.match(new RegExp(`${ch}+`, 'g')) ?? []).map((r) => r.length));

function codeSpan(text: string): string {
  if (!text) return text;
  const ticks = '`'.repeat(longestRun(text, '`') + 1);
  const pad = /^`|`$/.test(text) || (/^ [\s\S]* $/.test(text) && text.trim()) ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

function linkDest(href: string): string {
  let depth = 0;
  for (const ch of href) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (depth < 0) break;
  }
  return depth !== 0 || /[\s<>]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href;
}

function link(inner: string, href: string): string {
  const shown = inner.trim();
  if (shown === href || `mailto:${shown}` === href) return inner;
  return `[${inner}](${linkDest(href)})`;
}

function blockPrefix(el: Element): string {
  if (el.hasAttribute('data-rich-list-level')) return listPrefix(el);
  const heading = /^H([1-6])$/.exec(el.tagName);
  return heading ? `${'#'.repeat(Number(heading[1]))} ` : '';
}

function fence(code: string, lang: string): string {
  const ticks = '`'.repeat(Math.max(3, longestRun(code, '`') + 1));
  return `${ticks}${lang}\n${code.replace(/\n$/, '')}\n${ticks}`;
}

function codeLang(el: Element): string {
  return /(?:^|\s)language-([\w+#.-]+)/.exec(el.querySelector('code')?.className ?? '')?.[1] ?? '';
}

function quoteLines(text: string): string {
  return text.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
}

function table(el: Element): string {
  const rows = Array.from(el.querySelectorAll('tr'));
  const grid = rows.map((row) => Array.from(row.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH'));
  if (grid.length === 1 && grid[0].length === 1) return resolve(kids(grid[0][0]));
  const out: string[] = [];
  rows.forEach((row, i) => {
    const cells = grid[i];
    if (!cells.length) return;
    out.push(`| ${cells.map((c) => resolve(kids(c)).replace(/\n+/g, ' ').replace(/\|/g, '\\|')).join(' | ')} |`);
    if (i === 0 && (row.parentElement?.tagName === 'THEAD' || cells.every((c) => c.tagName === 'TH'))) {
      out.push(`| ${cells.map(() => '---').join(' | ')} |`);
    }
  });
  return out.join('\n');
}

function kids(node: Node): string {
  let out = '';
  node.childNodes.forEach((child) => { out += md(child); });
  return out;
}

function md(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data;
  if (!(node instanceof Element)) return node instanceof DocumentFragment ? kids(node) : '';
  const tex = node.getAttribute('data-math-tex');
  if (tex !== null) {
    return node.getAttribute('data-math-display') === 'true' ? `${SEP_BLOCK}$$\n${tex}\n$$${SEP_BLOCK}` : `$${tex}$`;
  }
  if (node.tagName === 'IMG' && node.hasAttribute('data-image-src')) {
    return `![${node.getAttribute('alt') ?? ''}](${linkDest(node.getAttribute('data-image-src')!)})`;
  }
  if (node.matches(SKIP)) return '';
  if (node.hasAttribute('data-rich-list-level')) return `${SEP_LINE}${listPrefix(node)}${kids(node).trim()}${SEP_LINE}`;
  const tag = node.tagName;
  switch (tag) {
    case 'STRONG': case 'B': return wrap('**', kids(node));
    case 'EM': case 'I': return wrap('*', kids(node));
    case 'DEL': case 'S': return wrap('~~', kids(node));
    case 'CODE': return node.closest('pre') ? node.textContent ?? '' : codeSpan(node.textContent ?? '');
    case 'A': {
      const inner = kids(node);
      const href = node.getAttribute('href');
      return href && inner.trim() && !/^\s*javascript:/i.test(href) ? link(inner, href) : inner;
    }
    case 'BR': return '\n';
    case 'HR': return `${SEP_BLOCK}---${SEP_BLOCK}`;
    case 'PRE': return `${SEP_BLOCK}${fence(node.textContent ?? '', codeLang(node))}${SEP_BLOCK}`;
    case 'TABLE': return `${SEP_BLOCK}${table(node)}${SEP_BLOCK}`;
    case 'BLOCKQUOTE': return `${SEP_BLOCK}${quoteLines(resolve(kids(node)))}${SEP_BLOCK}`;
    case 'LI': {
      const parent = node.parentElement;
      const n = parent?.tagName === 'OL' ? `${Number(parent.getAttribute('start') ?? 1) + Array.from(parent.children).indexOf(node)}. ` : '- ';
      return `${SEP_LINE}${n}${kids(node).trim()}${SEP_LINE}`;
    }
    case 'P': case 'UL': case 'OL': case 'DIV': case 'SECTION':
      return node.matches(`${BLOCK}, [data-block-type], p, ul, ol`) ? `${SEP_BLOCK}${kids(node)}${SEP_BLOCK}` : kids(node);
    default: {
      const h = /^H([1-6])$/.exec(tag);
      return h ? `${SEP_BLOCK}${'#'.repeat(Number(h[1]))} ${kids(node).trim()}${SEP_BLOCK}` : kids(node);
    }
  }
}

const INLINE_MARKS: Record<string, string> = { STRONG: '**', B: '**', EM: '*', I: '*', DEL: '~~', S: '~~' };

/** The clipped part of one block (or of no block) as Markdown. */
function convert(part: Range, block: Element | null, fromStart: boolean, source?: string, lines?: [number, number] | null): string {
  const pre = block?.tagName === 'PRE' ? block : block?.querySelector(':scope > pre');
  if (block && pre) {
    const lang = (source && lines ? /^\s*(?:`{3,}|~{3,})\s*([^\s`]*)/.exec(source.split('\n')[lines[0] - 1] ?? '')?.[1] : undefined) ?? codeLang(block);
    return fence(clip(part, pre).toString(), lang);
  }
  let body = resolve(kids(part.cloneContents()));
  const stop = block ?? document.body;
  for (let el = toElement(part.commonAncestorContainer); el && el !== stop && stop.contains(el); el = el.parentElement) {
    if (el.tagName === 'A' && el.getAttribute('href') && !/^\s*javascript:/i.test(el.getAttribute('href')!)) body = link(body, el.getAttribute('href')!);
    else if (el.tagName === 'CODE') body = codeSpan(body);
    else if (INLINE_MARKS[el.tagName]) body = wrap(INLINE_MARKS[el.tagName], body);
  }
  if (!block) return body;
  if (block.tagName === 'BLOCKQUOTE') {
    const [head, ...rest] = body.split('\n');
    return [fromStart ? `> ${head}` : head, ...rest.map((l) => (l ? `> ${l}` : '>'))].join('\n');
  }
  if (!fromStart) return body;
  const line = source && lines ? source.split('\n', lines[0])[lines[0] - 1] : undefined;
  const prefix = line !== undefined
    ? /^(\s*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?)/.exec(line)?.[1] ?? ''
    : blockPrefix(block);
  return prefix + body;
}

interface Piece { text: string; lines: [number, number] | null; list: boolean; whole: boolean }

/** Markdown for a range of rendered Markdown, or null when it holds no text. */
export function rangeToMarkdown(range: Range): string | null {
  if (range.collapsed) return null;
  markerWidths = [];
  const startEl = toElement(range.startContainer);
  const pre = startEl?.closest('pre');
  if (pre && pre.contains(range.endContainer)) return range.toString() || null;
  const ca = toElement(range.commonAncestorContainer);
  if (!ca) return null;
  const root = sourceRoot(ca);
  const source = root?.source;
  const blocks = outermostBlocks(ca, range, root?.el ?? null);
  if (!blocks.length) return resolve(convert(range, null, false)) || null;

  const all = source?.split('\n');
  const edges = new Map<Element, { fromStart: boolean; toEnd: boolean; head: string }>();
  for (const el of new Set([blocks[0], blocks[blocks.length - 1]])) {
    const ends = textEnds(el);
    if (!ends) {
      edges.set(el, { fromStart: range.comparePoint(el, 0) !== -1, toEnd: range.comparePoint(el, el.childNodes.length) !== 1, head: '' });
      continue;
    }
    if (range.comparePoint(ends.last, ends.li) === -1 || range.comparePoint(ends.first, ends.fi + 1) === 1) {
      edges.set(el, { fromStart: false, toEnd: false, head: 'none' });
      continue;
    }
    edges.set(el, { fromStart: range.comparePoint(ends.first, ends.fi) !== -1, toEnd: range.comparePoint(ends.last, ends.li + 1) !== 1, head: ends.head });
  }
  const selected = blocks.filter((el) => edges.get(el)?.head !== 'none');
  if (!selected.length) return null;

  const slice = (lines: [number, number]) => all!.slice(lines[0] - 1, lines[1]).join('\n');
  let trusted = false;
  if (all) {
    trusted = true;
    let checked = 0;
    for (const el of selected) {
      const lines = lineSpan(el);
      if (!lines) continue;
      if (lines[1] > all.length) { trusted = false; break; }
      const head = edges.get(el)?.head ?? headOf(el);
      if (!head) continue;
      checked++;
      if (!alnum(slice(lines)).includes(head)) { trusted = false; break; }
    }
    if (!checked) trusted = false;
  }

  const pieces: Piece[] = selected.map((el) => {
    const edge = edges.get(el) ?? { fromStart: true, toEnd: true };
    const lines = lineSpan(el);
    const list = el.hasAttribute('data-rich-list-level');
    const whole = edge.fromStart && edge.toEnd;
    if (whole && trusted && lines) return { text: slice(lines), lines, list, whole };
    return { text: convert(clip(range, el), el, edge.fromStart, trusted ? source : undefined, lines), lines, list, whole: false };
  });

  let out = '';
  let prev: Piece | null = null;
  for (const piece of pieces) {
    if (!piece.text) continue;
    if (prev) {
      if (prev.whole && piece.whole && prev.lines && piece.lines && trusted) {
        out += '\n' + all!.slice(prev.lines[1], piece.lines[1]).join('\n');
        prev = { ...piece, lines: [prev.lines[0], piece.lines[1]] };
        continue;
      }
      const gap = prev.lines && piece.lines ? piece.lines[0] - prev.lines[1] : 0;
      out += gap > 0 && trusted ? '\n'.repeat(Math.min(gap, 2)) : prev.list && piece.list ? '\n' : '\n\n';
    }
    out += piece.text;
    prev = piece;
  }
  return out || null;
}

/** Text and HTML for a copy of `range`: Markdown as the plain text, the rendered HTML beside it. */
export function markdownCopy(range: Range): { text: string; html: string | null } | null {
  try {
    const text = rangeToMarkdown(range);
    return text ? { text, html: selectionRangeToHtml(range) || null } : null;
  } catch {
    return null;
  }
}

/** The toolbar Copy's source: the rendered HTML with Markdown as its plain text. */
export function markdownCopySourceFromRange(range: Range, fallbackText: string): RichCopySource {
  let text = fallbackText;
  try {
    text = rangeToMarkdown(range) || fallbackText;
  } catch {
    // the rendered words still copy
  }
  return richCopySourceFromRange(range, text);
}

/** The range spanning a pending highlight's marks. */
export function rangeOverMarks(marks: readonly Element[] | null | undefined): Range | null {
  const first = marks?.[0];
  const last = marks?.[marks.length - 1];
  if (!first?.isConnected || !last?.isConnected) return null;
  const range = document.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  return range;
}

function isField(node: Node | null): boolean {
  const el = node ? toElement(node) : null;
  return !!el && (!!el.closest('input, textarea, select') || (el as HTMLElement).isContentEditable);
}

/**
 * Ctrl+C / Cmd+C of the person's own selection inside `containerRef`: Markdown
 * as the plain text, rendered HTML beside it. A selection that reaches outside
 * the container, ends in a field or excluded UI (a host card, a button), or an
 * event another handler took keeps the browser's copy.
 */
export function useSelectionMarkdownCopy(containerRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onCopy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData || isField(event.target as Node | null)) return;
      const selection = container.ownerDocument.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
      const range = selection.getRangeAt(0);
      if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return;
      if (isField(range.startContainer) || isField(range.endContainer)) return;
      if (skipped(range.startContainer, container) || skipped(range.endContainer, container)) return;
      const copy = markdownCopy(range);
      if (!copy) return;
      event.preventDefault();
      event.clipboardData.setData('text/plain', copy.text);
      if (copy.html) event.clipboardData.setData('text/html', copy.html);
    };
    container.addEventListener('copy', onCopy);
    return () => container.removeEventListener('copy', onCopy);
  });
}
