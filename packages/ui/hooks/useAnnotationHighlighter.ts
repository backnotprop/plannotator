/**
 * useAnnotationHighlighter — annotation infrastructure for Viewer.
 *
 * Manages: web-highlighter lifecycle, toolbar/popover/quicklabel state,
 * annotation creation, text-based restoration (drafts/shares), scroll-to-selected.
 */

import { useEffect, useRef, useState, useCallback, type RefObject } from 'react';
import Highlighter from '@plannotator/web-highlighter';
import type { Annotation, EditorMode, HostDraft, ImageAttachment } from '../types';
import { metaWithBelowTitle, metaWithoutBelowTitle, snapRangeOutOfBelowTitle } from '../utils/belowTitleSlot';
import { AnnotationType } from '../types';
import { caretAtPoint, type CaretPosition } from '../utils/caretAtPoint';
import type { QuickLabel } from '../utils/quickLabels';
import {
  dropEmptyNodes,
  trimWhitespaceOnlyBoundaryNodes,
  type SelectedNodeLike,
} from '../utils/selectionBoundary';
import { getIdentity } from '../utils/identity';
import { annotationOwnsHighlight } from '../utils/annotationOwnsHighlight';
import { transformPlainText } from '../utils/inlineTransforms';
import { quoteVariantsAsRendered } from '../utils/footnotes';
import { richCopySourceFromRange, type RichCopySource } from '../utils/richClipboard';
import { useHighlightCopy } from '../utils/highlightCopy';
import { TOUCH_PRIMARY_QUERY, TOUCH_SELECTION_OFFER_SELECTOR, TOUCH_SELECTION_SETTLE_MS } from '../utils/touchSelection';
import type { ShelvedCommentDraft } from '../utils/commentDraftShelf';
import { unionToolbarRect, type ToolbarRect } from '../utils/touchToolbarPlacement';

// --- Exported state types ---

export interface ToolbarState {
  element: HTMLElement;
  source: any;
  selectionText: string;
  /** Builds the selection's rich-text copy when the toolbar button is pressed
   *  (synchronous in the markdown Viewer, a bridge round trip on HTML surfaces). */
  getRichCopy?: () => RichCopySource | Promise<RichCopySource>;
  /** The whole selection's rect when `element` is only its start (several
   *  marks; a 1px anchor over an HTML frame). The touch toolbar goes below it
   *  (`AnnotationToolbar` `touchAnchorRect`). Absent: `element`'s rect. */
  getAnchorRect?: () => ToolbarRect | null;
}

export interface CommentPopoverState {
  anchorEl: HTMLElement;
  contextText: string;
  selectedText?: string;
  initialText?: string;
  source?: any;
  draftKey: string;
  /** `data-block-id`s of the blocks the pending selection covers, in
   *  document order (a host maps them to source lines for Ask AI). */
  blockIds?: string[];
  /** Where the selection starts in its first block's text. Set only when
   *  that block marks its text as its source (`data-content-start-line`, a
   *  whole-file code document), so a repeated line names the copy that was
   *  selected. */
  startOffset?: number;
}

export interface QuickLabelPickerState {
  anchorEl: HTMLElement;
  cursorHint?: { x: number; y: number };
  source?: any;
}

/**
 * A text selection made with a finger that has come to rest, waiting for the
 * person to act on it (see `UseAnnotationHighlighterReturn.touchSelectionOffer`):
 * what `AnnotationToolbar` needs for a selection that is not painted. A button
 * takes the selection, then does what it does on a painted one.
 */
export interface TouchSelectionOffer {
  /** An element of the selection's start: it anchors host actions and keys. Nothing is painted. */
  element: HTMLElement;
  /** The selected words (Copy, a host's actions). */
  selectionText: string;
  /** The whole selection's rect, read live: it moves with the page. Null: nowhere to anchor. */
  getAnchorRect: () => ToolbarRect | null;
  /** The selection's rich-text copy, built from the live range when Copy is pressed. */
  getRichCopy: () => RichCopySource | Promise<RichCopySource>;
  /** The annotation mode: Comment mode offers Comment alone. */
  mode: EditorMode;
  onAnnotate: (type: AnnotationType) => void;
  onRequestComment: (initialChar?: string) => void;
  onQuickLabel: (label: QuickLabel) => void;
  /** Dismiss the offer; the page's selection is left alone. */
  onClose: () => void;
}

/** What the offer holds before the hook adds the mode and what its buttons do. */
type TouchOfferView = Pick<TouchSelectionOffer, 'element' | 'selectionText' | 'getAnchorRect' | 'getRichCopy'>;

type MathAnnotationSource = {
  kind: 'math';
  element: HTMLElement;
  text: string;
  blockId: string;
  displayMode: boolean;
};

const isMathAnnotationSource = (source: any): source is MathAnnotationSource =>
  source?.kind === 'math';

function commentDraftTargetKey(source: any, selectedText: string): string {
  if (isMathAnnotationSource(source)) {
    return `math:${source.blockId}:${source.text}`;
  }
  const start = source?.startMeta;
  const end = source?.endMeta;
  const startKey = start
    ? `${start.parentTagName}:${start.parentIndex}:${start.textOffset}`
    : 'unknown';
  const endKey = end
    ? `${end.parentTagName}:${end.parentIndex}:${end.textOffset}`
    : 'unknown';
  return `selection:${startKey}:${endKey}:${selectedText}`;
}

/** The blocks a pending selection covers: a math source names its own block;
 *  a text selection is read off the highlighter's pending marks, each mapped
 *  to its nearest `[data-block-id]` (the block its annotation would carry). */
function selectionBlockIds(highlighter: any, source: any): string[] {
  if (isMathAnnotationSource(source)) return [source.blockId];
  if (!highlighter || !source?.id) return [];
  let doms: unknown[] = [];
  try {
    doms = highlighter.getDoms(source.id) ?? [];
  } catch {
    return [];
  }
  const ids: string[] = [];
  for (const dom of doms) {
    if (!(dom instanceof HTMLElement)) continue;
    const id = dom.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

type MathAnnotationTarget = {
  element: HTMLElement;
  blockId: string;
  tex: string;
  displayMode: boolean;
};

const elementFromNode = (node: Node | null): HTMLElement | null => {
  if (!node) return null;
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement;
  return node.parentNode instanceof HTMLElement ? node.parentNode : null;
};

const closestMathElement = (node: Node | null, root: HTMLElement | null): HTMLElement | null => {
  const element = elementFromNode(node);
  const math = element?.closest<HTMLElement>('.math-annotatable[data-math-tex]');
  if (!math || !root?.contains(math)) return null;
  return math;
};

const mathElementFromSelection = (selection: Selection | null, root: HTMLElement | null): HTMLElement | null => {
  if (!selection || selection.rangeCount === 0) return null;
  return (
    closestMathElement(selection.anchorNode, root) ||
    closestMathElement(selection.focusNode, root) ||
    closestMathElement(selection.getRangeAt(0).commonAncestorContainer, root)
  );
};

const selectionContainsNode = (range: Range, node: Node): boolean => {
  try {
    return range.intersectsNode(node);
  } catch {
    return false;
  }
};

const mathSourceFromElement = (element: HTMLElement): MathAnnotationSource | null => {
  const text = element.dataset.mathTex;
  if (!text) return null;

  const block = element.closest<HTMLElement>('[data-block-id]');
  const blockId = block?.dataset.blockId;
  if (!blockId) return null;

  return {
    kind: 'math',
    element,
    text,
    blockId,
    displayMode: element.dataset.mathDisplay === 'true',
  };
};

const mathTargetsFromSelection = (
  selection: Selection | null,
  root: HTMLElement | null,
): MathAnnotationTarget[] => {
  if (!selection || selection.rangeCount === 0 || !root) return [];

  const seen = new Set<HTMLElement>();
  const targets: MathAnnotationTarget[] = [];
  const candidates = root.querySelectorAll<HTMLElement>('.math-annotatable[data-math-tex]');

  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    candidates.forEach(element => {
      if (seen.has(element) || !selectionContainsNode(range, element)) return;
      const source = mathSourceFromElement(element);
      if (!source) return;
      seen.add(element);
      targets.push({
        element,
        blockId: source.blockId,
        tex: source.text,
        displayMode: source.displayMode,
      });
    });
  }

  return targets;
};

const selectionHasNonMathContent = (
  selection: Selection | null,
  root: HTMLElement | null,
): boolean => {
  if (!selection || selection.rangeCount === 0 || !root) return false;

  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    if (!root.contains(range.commonAncestorContainer)) continue;

    // Whole selection sits inside a single formula (both endpoints within the
    // rendered KaTeX): a pure-math selection, not mixed content.
    if (closestMathElement(range.commonAncestorContainer, root)) continue;

    // Otherwise clone the selection, drop any whole math elements it covers,
    // and see if meaningful text is left. Leftover text = genuinely mixed
    // (prose + formula) and should fall through to the normal text path.
    // Nothing left = the selection only spans formulas — even when an endpoint
    // spills into an adjacent text node at offset 0, which the browser does on
    // nearly every drag-select of an inline formula.
    const fragment = range.cloneContents();
    fragment.querySelectorAll?.('.math-annotatable[data-math-tex]').forEach(element => {
      element.remove();
    });
    if (fragment.textContent?.trim()) return true;
  }

  return false;
};

const annotationId = (): string => {
  const cryptoRef = globalThis.crypto;
  if (cryptoRef && typeof cryptoRef.randomUUID === 'function') {
    return cryptoRef.randomUUID();
  }
  return `ann-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const escapeAttrValue = (value: string): string => {
  if (globalThis.CSS && typeof globalThis.CSS.escape === 'function') {
    return globalThis.CSS.escape(value);
  }
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
};

// web-highlighter 0.8.x accepts only class, ID, and tag exclusions.
const ANNOTATION_EXCLUDED_SELECTOR = '.annotation-exclude';

/** Everything the highlighter's painter skips (its `exceptSelectors`). */
const PAINT_SKIPPED_SELECTORS = [
  '.annotation-toolbar',
  'button',
  '.math-annotatable',
  '.katex',
  ANNOTATION_EXCLUDED_SELECTOR,
];
const PAINT_SKIPPED_SELECTOR = PAINT_SKIPPED_SELECTORS.join(',');

const isAnnotationExcludedTextNode = (node: Node): boolean =>
  Boolean(node.parentElement?.closest(ANNOTATION_EXCLUDED_SELECTOR));

/**
 * Content-only comparison: the painted highlight and the browser's selection
 * string legitimately differ in whitespace (`Selection.toString()` inserts a
 * blank line between block elements, the wrapper `<mark>`s concatenated with
 * no separator do not), so only the characters themselves are compared.
 *
 * Used by BOTH the quote repair below and the restore verification, which
 * compares `originalText` against the text the stored positions actually
 * painted. Whitespace must be REMOVED there rather than collapsed: a quote
 * spanning two blocks carries the browser's "\n\n" where the painted marks
 * carry nothing at all, so collapsing to a single space rejects every correct
 * cross-block restore. Content drift — the case that verification exists for
 * (#1509) — still differs once whitespace is gone.
 */
const compactText = (value: string): string => value.replace(/\s+/g, '');

/**
 * A quote with nothing but whitespace in it is not an annotation (#881).
 *
 * A double-click at a block boundary — just past the end of a heading, a
 * paragraph, a list item, a fence — leaves a non-collapsed selection whose
 * whole string is the break BETWEEN two blocks ("\n"). Acting on it produces
 * an invisible highlight and an `originalText: "\n"` annotation that no
 * reload can re-anchor, and which is still counted and exported.
 *
 * `compactText` rather than `trim`: it also removes the non-breaking spaces
 * and other Unicode whitespace a rendered document is full of.
 */
const isBlankQuote = (value: string | null | undefined): boolean =>
  compactText(value ?? '') === '';

/**
 * Whether web-highlighter can serialize a range boundary (#881).
 *
 * A non-text boundary is resolved by the library as `childNodes[offset]` and
 * that node is then serialized. The DOM lets `offset` equal `childNodes.length`
 * (one past the last child) and browsers really do report that for a
 * double-click at the end of the last block, which leaves the library holding
 * `undefined` and throwing `Cannot read properties of undefined (reading
 * 'parentNode')` out of its own pointer-end listener — an uncaught error, with
 * no annotation created either way.
 */
const boundaryResolves = (node: Node, offset: number): boolean => {
  // Text, CDATASection and Comment boundaries are offsets INTO the node.
  if (node.nodeType === 3 || node.nodeType === 4 || node.nodeType === 8) return true;
  return offset >= 0 && offset < node.childNodes.length && node.childNodes[offset] != null;
};

const isSerializableRange = (range: Range): boolean =>
  boundaryResolves(range.startContainer, range.startOffset)
  && boundaryResolves(range.endContainer, range.endOffset);

/**
 * Whether a range that reaches outside `container` carries words from there.
 *
 * web-highlighter does not check containment. A drag that starts in a panel
 * AFTER the document and ends in the document is, in document order, a range
 * from the release point to the panel: the painter never meets its end and
 * paints to the end of the document, and the quote ends with the panel's
 * words. One that starts BEFORE the document paints only its last text node.
 * Neither is a selection of the document.
 *
 * Not plain containment: a triple-click on the LAST block ends at offset 0 of
 * the element after the document, so its common ancestor is outside too, yet
 * every word in it is the document's and it highlights correctly.
 */
const carriesTextFromOutside = (container: HTMLElement, range: Range): boolean => {
  const inside = range.cloneRange();
  if (!container.contains(inside.startContainer)) inside.setStart(container, 0);
  if (!container.contains(inside.endContainer)) inside.setEnd(container, container.childNodes.length);
  return compactText(inside.toString()) !== compactText(range.toString());
};

/**
 * A triple-click on the LAST block ends the range at offset 0 of the element
 * after the document. When that element is empty (the Inbox's picture-button
 * layer after every message), the end is a boundary the library cannot
 * serialize, so the selection was dropped and a triple-click selected nothing.
 * A range that starts in `container`, ends past it and carries no words from
 * outside ends instead at the end of the last text it covers inside. Returns
 * whether the range moved.
 */
const endRangeInsideContainer = (container: HTMLElement, range: Range): boolean => {
  if (container.contains(range.endContainer) || !container.contains(range.startContainer)) return false;
  if (carriesTextFromOutside(container, range)) return false;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let last = walker.lastChild();
  while (last && !range.intersectsNode(last)) last = walker.previousNode();
  if (!last) return false;
  range.setEnd(last, (last as Text).length);
  return true;
};

/**
 * One line per page load: a highlighter failure is degraded UX (the selection
 * is ignored), not something to flood the console — or the user — over.
 */
let warnedHighlighterFailure = false;
const warnHighlighterFailure = (context: string, error: unknown): void => {
  if (warnedHighlighterFailure) return;
  warnedHighlighterFailure = true;
  console.warn(`[plannotator] highlighter ${context} failed; the selection was ignored`, error);
};

/**
 * The text a set of painted highlight wrappers shows the reader.
 *
 * Not `textContent`: a wrapper can legitimately contain `.annotation-exclude`
 * chrome (a list marker the selection crossed, an alert's visually hidden type
 * word), and that chrome is in neither the browser's selection string nor the
 * quote derived from it. Comparing raw `textContent` against `originalText`
 * therefore rejected correct restores over anything non-selectable.
 */
const paintedTextOf = (doms: readonly HTMLElement[]): string => {
  let painted = '';
  for (const dom of doms) {
    if (!dom) continue;
    if (dom.closest?.(ANNOTATION_EXCLUDED_SELECTOR)) continue;
    const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (isAnnotationExcludedTextNode(node)) continue;
      painted += node.textContent ?? '';
    }
  }
  return painted;
};

/** The block element a painted highlight sits in, found the way an
 *  annotation's `blockId` is found when it is created (walk up from the
 *  parent of the first highlighted node to the nearest `data-block-id`), so an
 *  unchanged document resolves every restore to the block it was made in. */
const blockElementOf = (dom: Node | null | undefined): HTMLElement | null => {
  let parent = dom?.parentElement ?? null;
  while (parent && !parent.dataset.blockId) parent = parent.parentElement;
  return parent;
};

/** Where a painted node starts in its block's text, measured from the DOM.
 *  Only a block that marks its text as its source (`data-content-start-line`,
 *  set by a whole-file code document) is measured, so its offset names the
 *  copy that was painted when the same line appears twice. `undefined` for
 *  every other block, which keeps the first-match offset it always stored. */
const sourceOffsetOf = (blockEl: HTMLElement | null, firstDom: Node | null | undefined): number | undefined => {
  if (!blockEl || !firstDom || blockEl.dataset.contentStartLine === undefined) return undefined;
  if (!blockEl.contains(firstDom)) return undefined;
  const code = blockEl.querySelector('code');
  const base = code && code.contains(firstDom) ? code : blockEl;
  try {
    const range = document.createRange();
    range.setStart(base, 0);
    range.setEndBefore(firstDom);
    return range.toString().length;
  } catch {
    return undefined;
  }
};

/** `sourceOffsetOf` for a pending selection: its first painted node. */
function selectionSourceOffset(highlighter: any, source: any): number | undefined {
  if (isMathAnnotationSource(source) || !highlighter || !source?.id) return undefined;
  let doms: unknown[] = [];
  try {
    doms = highlighter.getDoms(source.id) ?? [];
  } catch {
    return undefined;
  }
  const first = doms[0];
  return first instanceof HTMLElement ? sourceOffsetOf(blockElementOf(first), first) : undefined;
}

/** The popover's `startOffset` key, only when one was measured. */
const withStartOffset = (startOffset: number | undefined): { startOffset?: number } =>
  startOffset === undefined ? {} : { startOffset };

/** Where `quote` starts in `text`, matching whitespace-insensitively (the
 *  same comparison the restore verification uses: a quote that crossed a
 *  block boundary or a soft wrap carries different whitespace than the
 *  block's text). 0 when it is not there, as at creation. */
const quoteOffsetIn = (text: string, quote: string): number => {
  const exact = text.indexOf(quote);
  if (exact !== -1) return exact;
  const needle = compactText(quote);
  if (!needle) return 0;
  // Compact the text while remembering each kept character's original index.
  const positions: number[] = [];
  let compact = '';
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    compact += text[i];
    positions.push(i);
  }
  const at = compact.indexOf(needle);
  return at === -1 ? 0 : positions[at];
};

/**
 * Tags whose boxes a browser separates with a line break in a selection string.
 *
 * Read by {@link blockBoundaryOffsets} only; a computed-style check would be
 * more precise but is unavailable under the test DOM and would cost a layout
 * read per text node on every restore.
 */
const BLOCK_LEVEL_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'DD', 'DETAILS', 'DIALOG',
  'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR', 'LI', 'MAIN',
  'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD',
  'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

const nearestBlockAncestor = (node: Node): Element | null => {
  let element = node.parentElement;
  while (element) {
    if (BLOCK_LEVEL_TAGS.has(element.tagName)) return element;
    element = element.parentElement;
  }
  return null;
};

/**
 * Offsets in the concatenated text stream at which a new block box starts.
 *
 * The document's text nodes are joined with nothing between them, but the
 * browser's selection string puts a blank line between two block elements —
 * so a quote spanning two blocks carries whitespace the search stream does
 * not, and the whitespace-collapsing fallback could never match it. Every
 * cross-block annotation therefore lost its highlight the moment it had to
 * fall back to text search (which is every one of them after an Edit Mode
 * commit, where `applyEditedDocument` strips the stored positions of any
 * annotation whose quote is not contained in one block).
 *
 * Reported as offsets rather than inserted into the stream so the existing
 * offset-to-node mapping keeps working untouched.
 */
const blockBoundaryOffsets = (textNodes: readonly Text[]): Set<number> => {
  const boundaries = new Set<number>();
  let offset = 0;
  let previousBlock: Element | null = null;
  let seenAny = false;
  for (const node of textNodes) {
    const block = nearestBlockAncestor(node);
    if (seenAny && block !== previousBlock && offset > 0) boundaries.add(offset);
    previousBlock = block;
    seenAny = true;
    offset += node.textContent?.length ?? 0;
  }
  return boundaries;
};

/** The node a range's start boundary actually addresses: an element boundary
 *  addresses the child at its offset, which is where web-highlighter descends
 *  (`formatDomNode`). */
const startBoundaryNode = (range: Range): Node => {
  const { startContainer, startOffset } = range;
  if (startContainer.nodeType === Node.ELEMENT_NODE) {
    return startContainer.childNodes[startOffset] ?? startContainer;
  }
  return startContainer;
};

const excludedAncestor = (node: Node | null): HTMLElement | null => {
  if (!node) return null;
  const element = node.nodeType === Node.ELEMENT_NODE
    ? (node as HTMLElement)
    : node.parentElement;
  return element?.closest<HTMLElement>(ANNOTATION_EXCLUDED_SELECTOR) ?? null;
};

/**
 * The whole range sits inside one `.annotation-exclude` subtree of `container`
 * (an Inbox action item or question card under text comments, a diagram):
 * nothing in it can be annotated, so the selection is left to the person.
 * An excluded element around the container itself does not count.
 */
export const rangeInsideExcluded = (container: HTMLElement, range: Range): boolean => {
  const excluded = excludedAncestor(range.commonAncestorContainer);
  return excluded !== null && excluded !== container && container.contains(excluded);
};

/**
 * Move a range's start off any `.annotation-exclude` subtree it begins inside,
 * onto the first annotatable text position the range covers.
 *
 * web-highlighter never ENTERS an excluded subtree (`painter/dom.ts` skips it
 * before the "are we at the start node" check), so a range that starts inside
 * one never flips its in-selection flag: every intermediate run is dropped and
 * only the trailing text node is painted. A drag from a GitHub alert's icon —
 * where the visually hidden "Tip: " lives — through the alert body therefore
 * highlighted the body alone and left the title unpainted, while the quote
 * still carried the invisible word. Snapping fixes both at once: the painted
 * extent covers what the reviewer dragged over, and the quote (which web-
 * highlighter derives from this same range/selection) no longer contains the
 * hidden chrome.
 *
 * Snapping is by NODE IDENTITY, never by matching text. Returns whether the
 * range was changed.
 */
const snapRangeStartPastExcluded = (range: Range): boolean => {
  const excluded = excludedAncestor(startBoundaryNode(range));
  if (!excluded) return false;

  const scopeNode = range.commonAncestorContainer;
  const scope = scopeNode.nodeType === Node.ELEMENT_NODE
    ? (scopeNode as Element)
    : scopeNode.parentElement;
  // A range that lies entirely inside the excluded subtree has nothing to snap
  // to; leave it alone (it paints nothing, exactly as before).
  if (!scope || excluded.contains(scope)) return false;

  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node as Text;
    if (!text.length) continue;
    // Skip everything at or before the excluded subtree, and any other
    // excluded run that follows it.
    if (excluded.contains(text)) continue;
    const position = excluded.compareDocumentPosition(text);
    if (!(position & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (isAnnotationExcludedTextNode(text)) continue;
    // Never past the range's own end.
    if (text === range.endContainer) {
      if (range.endOffset === 0) return false;
      range.setStart(text, 0);
      return true;
    }
    const toEnd = text.compareDocumentPosition(range.endContainer);
    if (!(toEnd & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
    range.setStart(text, 0);
    return true;
  }
  return false;
};

/** The outermost element around `node`, inside `container`, that the painter skips. */
const paintSkippedAncestor = (container: Element, node: Node | null): Element | null => {
  let skipped: Element | null = null;
  let element = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement ?? null;
  while (element && element !== container && container.contains(element)) {
    if (element.matches(PAINT_SKIPPED_SELECTOR)) skipped = element;
    element = element.parentElement;
  }
  return skipped;
};

/**
 * Move a range's end off any element the painter skips, back onto the end of
 * the last text before it that can be painted. The end-side twin of
 * {@link snapRangeStartPastExcluded}.
 *
 * web-highlighter stops painting when its walk MEETS the end node, and the
 * walk never enters a skipped element (`painter/dom.ts` skips it before the
 * "are we at the end node" check). An end inside one (a release on a button in
 * the text, a code block's Copy button, a formula, an alert's hidden type
 * word) or right at one (an element boundary whose next child is skipped) is
 * therefore never met, and every text node from the start to the end of the
 * document is painted. Pulling the end back changes nothing that could have
 * been painted, and takes the half-selected chrome out of the quote.
 *
 * A range wholly inside one skipped element is left alone, and so is one with
 * no paintable text between its start and that element. Returns whether the
 * range was changed.
 */
const snapRangeEndBeforeSkipped = (container: Element, range: Range): boolean => {
  const { endContainer, endOffset } = range;
  // An element boundary addresses the child at its offset (`formatDomNode`).
  const endNode = endContainer.nodeType === Node.ELEMENT_NODE
    ? endContainer.childNodes[endOffset] ?? endContainer
    : endContainer;
  if (!container.contains(endNode)) return false;
  const skipped = paintSkippedAncestor(container, endNode);
  if (!skipped || skipped.contains(range.commonAncestorContainer)) return false;

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (skipped.contains(node)) break;
    if (!(skipped.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING)) break;
    const text = node as Text;
    if (!text.length || paintSkippedAncestor(container, text)) continue;
    last = text;
  }
  if (!last) return false;
  // Never before the range's own start.
  if (range.comparePoint(last, last.length) !== 0) return false;
  if (last === range.startContainer && range.startOffset >= last.length) return false;
  range.setEnd(last, last.length);
  return true;
};

/**
 * How much bigger than the last one a selection inside the document may be for
 * a release outside to still trust it: four times, plus a couple of thousand
 * characters. A real drag grows a selection by lines; a browser running it on
 * to the document's last words grows it by the document.
 */
const selectionRanAway = (length: number, last: number): boolean => length > last * 4 + 2000;

/** Pointer travel, in CSS px, under which a press and its release are a click, not a drag. */
const DRAG_SLOP_PX = 4;

/** How long after the lift of a press on the touch offer its click, and the selection change a tap can bring, may still follow. */
const TOUCH_OFFER_PRESS_MS = 600;

/** A press on these is theirs (a click, a native drag, typing), never the start of a text selection to repair. */
const NOT_A_TEXT_PRESS = 'a, button, input, textarea, select, label, summary, img, svg, canvas, video, [role="button"], [draggable="true"], [contenteditable]:not([contenteditable="false"])';

/** The text position under a point, when it is text of `container` that can be painted. */
const textCaretAt = (container: Element, x: number, y: number): CaretPosition | null => {
  const caret = caretAtPoint(x, y);
  if (!caret || caret.node.nodeType !== Node.TEXT_NODE || !container.contains(caret.node)) return null;
  if (paintSkippedAncestor(container, caret.node)) return null;
  return caret;
};

/** A press on an element's own scrollbar: its point lies outside the element's content box. */
const isScrollbarPress = (event: MouseEvent): boolean => {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (!target || target.clientWidth === 0) return false;
  if (target.scrollWidth <= target.clientWidth && target.scrollHeight <= target.clientHeight) return false;
  return event.offsetX >= target.clientWidth || event.offsetY >= target.clientHeight;
};

/** A resolved restore boundary: web-highlighter's own `DomNode` shape. */
interface RestoreBoundary {
  $node: Node;
  offset: number;
}

/** The nearest text node on one side of `node` that annotation painting can
 *  reach, skipping every `.annotation-exclude` run. */
const annotatableTextNeighbour = (
  root: Element,
  node: Node,
  direction: 1 | -1,
): Text | null => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const all: Text[] = [];
  let current: Node | null;
  while ((current = walker.nextNode())) all.push(current as Text);

  const index = all.indexOf(node as Text);
  if (index < 0) return null;
  for (let i = index + direction; i >= 0 && i < all.length; i += direction) {
    const text = all[i]!;
    if (!text.length) continue;
    if (isAnnotationExcludedTextNode(text)) continue;
    return text;
  }
  return null;
};

/**
 * Move a RESTORED boundary off any `.annotation-exclude` subtree it resolved
 * into, the same snap {@link snapRangeStartPastExcluded} applies to a live
 * selection.
 *
 * A stored `textOffset` counts every text node under the recorded parent,
 * excluded chrome included — and so does the resolver that reads it back
 * (`getTextChildByOffset`), which resolves a boundary sitting exactly at the
 * end of one text node onto THAT node rather than the start of the next. A
 * drag from a GitHub alert's icon therefore stores a start of 5, the length of
 * the hidden "Tip: ", and restores onto the hidden span — where painting never
 * enters, so every run before the last one was dropped, the verification
 * rejected what was left, and the text search could not bridge the title into
 * the body either. The annotation came back from its own draft unpainted.
 *
 * Normalizing the stored metas at creation time instead is not available: they
 * are only meaningful in the resolver's own coordinates, which count the
 * excluded text. Snapping on restore also covers every draft already on disk.
 */
const snapRestoredBoundary = (
  root: Element,
  boundary: RestoreBoundary,
  direction: 1 | -1,
): RestoreBoundary => {
  const node = boundary.$node;
  if (!node || node.nodeType !== Node.TEXT_NODE) return boundary;
  if (!isAnnotationExcludedTextNode(node)) return boundary;
  const neighbour = annotatableTextNeighbour(root, node, direction);
  if (!neighbour) return boundary;
  return { $node: neighbour, offset: direction === 1 ? 0 : neighbour.length };
};

/** Whether a snapped pair would describe a backwards range. */
const restoreBoundariesCross = (start: RestoreBoundary, end: RestoreBoundary): boolean => {
  if (start.$node === end.$node) return start.offset > end.offset;
  const position = start.$node.compareDocumentPosition(end.$node);
  return !(position & Node.DOCUMENT_POSITION_FOLLOWING);
};

/** One clipped text run of a range, and whether it is excluded chrome. */
interface RangeTextPiece {
  text: string;
  excluded: boolean;
  /** An excluded run that sits inside a sentence (a footnote reference's
   *  number): the white space after it is the sentence's own and stays. */
  inline?: boolean;
}

/**
 * The range's own text runs in document order, clipped to its boundaries.
 *
 * Read BEFORE the highlight is painted: painting splits and re-parents text
 * nodes, which leaves the range's boundaries stale. The runs are plain strings
 * and survive that.
 *
 * Returns null for a shape this cannot read (an element-node boundary, or an
 * end boundary the walk never reaches), so callers leave the quote alone.
 */
const rangeTextPieces = (range: Range): RangeTextPiece[] | null => {
  const { startContainer, endContainer, startOffset, endOffset } = range;
  if (startContainer?.nodeType !== Node.TEXT_NODE) return null;
  if (endContainer?.nodeType !== Node.TEXT_NODE) return null;

  const scopeNode = range.commonAncestorContainer;
  const scope = scopeNode?.nodeType === Node.ELEMENT_NODE
    ? (scopeNode as Element)
    : scopeNode?.parentElement;
  if (!scope) return null;

  const pieces: RangeTextPiece[] = [];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let started = false;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node as Text;
    if (!started) {
      if (text !== startContainer) continue;
      started = true;
    }
    const from = text === startContainer ? startOffset : 0;
    const to = text === endContainer ? endOffset : text.length;
    const slice = (text.textContent ?? '').slice(from, to);
    if (slice) {
      const excluded = isAnnotationExcludedTextNode(text);
      pieces.push(excluded && text.parentElement?.closest('[data-footnote-ref-mark]') ? { text: slice, excluded, inline: true } : { text: slice, excluded });
    }
    if (text === endContainer) return pieces;
  }
  return null;
};

/**
 * A range's words as the library quotes a selection it paints
 * (`getTextFromRange`: block breaks as newlines, where `innerText` exists),
 * for a selection that is not painted.
 */
const rangeQuote = (range: Range): string => {
  try {
    const holder = document.createElement('div');
    // Kept off screen but rendered: `innerText` of a hidden element is empty.
    holder.style.cssText = 'position:absolute;left:-9999px;top:-9999px;';
    holder.appendChild(range.cloneContents());
    document.body.appendChild(holder);
    const text = holder.innerText;
    holder.remove();
    if (text) return text;
  } catch {
    // Fall through to the range's own string.
  }
  return range.toString();
};

/**
 * Drop `.annotation-exclude` chrome from a new annotation's quote.
 *
 * Excluded nodes are never PAINTED (they are in the highlighter's
 * `exceptSelectors`) and never searched (the restore TreeWalker rejects
 * them), but the browser's selection string still contains them — a selection
 * that runs THROUGH a GitHub alert's title row picks up the visually hidden
 * "Tip: " that keeps the alert type in its accessible name (#1511). That
 * string becomes `originalText`: the quote in the panel, the quote handed to
 * the agent, and the only handle a share link has for re-finding the
 * highlight — which it then never can, because the search stream skips the
 * excluded text. (A selection that BEGINS inside such a node is handled
 * earlier, by {@link snapRangeStartPastExcluded}.)
 *
 * The removal is positional, driven by the range's own nodes rather than by
 * searching the quote for the chrome's text: the excluded runs are located in
 * the quote's whitespace-free coordinate space, where the selection string and
 * the concatenated runs agree character for character. Searching by text
 * removed the wrong occurrence whenever the body prose legitimately contained
 * the same words ("Tip: " as real copy), which then failed the final check and
 * silently kept the invisible word. The painted highlight remains the last
 * word on CONTENT: an unrecognized shape leaves the quote exactly as before.
 */
const quoteWithoutExcludedText = (
  pieces: RangeTextPiece[] | null,
  selectionText: string,
  paintedText: string,
): string => {
  if (!selectionText) return selectionText;
  if (compactText(selectionText) === compactText(paintedText)) return selectionText;
  if (!pieces || !pieces.some(piece => piece.excluded)) return selectionText;

  // Excluded spans in compacted (whitespace-free) coordinates.
  const spans: { start: number; end: number; inline?: boolean }[] = [];
  let compactLength = 0;
  for (const piece of pieces) {
    const length = compactText(piece.text).length;
    if (piece.excluded && length > 0) {
      spans.push({ start: compactLength, end: compactLength + length, ...(piece.inline ? { inline: true } : {}) });
    }
    compactLength += length;
  }
  if (spans.length === 0) return selectionText;
  // The selection string and the range's runs must describe the same
  // characters for positions to mean anything.
  if (compactText(selectionText).length !== compactLength) return selectionText;

  let cursor = 0;
  let quote = '';
  for (const char of selectionText) {
    if (/\s/.test(char)) {
      // Whitespace has no compacted position of its own: drop it only when it
      // sits inside an excluded run or immediately after one, so removing
      // "Tip:" takes the space that followed it with it.
      if (!spans.some(span => !span.inline && cursor > span.start && cursor <= span.end)) quote += char;
      continue;
    }
    if (!spans.some(span => cursor >= span.start && cursor < span.end)) quote += char;
    cursor += 1;
  }

  return compactText(quote) === compactText(paintedText) ? quote.trim() : selectionText;
};

const applyMathAnnotationClass = (
  element: HTMLElement,
  id: string,
  type: AnnotationType,
  displayMode: boolean,
) => {
  element.classList.add(
    'annotation-highlight',
    displayMode ? 'math-block-annotation' : 'math-inline-annotation',
  );
  element.classList.remove('deletion', 'comment');
  if (type === AnnotationType.DELETION) {
    element.classList.add('deletion');
  } else if (type === AnnotationType.COMMENT) {
    element.classList.add('comment');
  }
  element.dataset.bindId = id;
  element.dataset.mathAnnotation = 'true';
};

const applyMathTargets = (
  targets: MathAnnotationTarget[],
  id: string,
  type: AnnotationType,
) => {
  targets.forEach(target => {
    applyMathAnnotationClass(target.element, id, type, target.displayMode);
  });
};

const clearMathAnnotationClass = (element: Element) => {
  element.classList.remove(
    'annotation-highlight',
    'math-block-annotation',
    'math-inline-annotation',
    'deletion',
    'comment',
    'focused',
  );
  delete (element as HTMLElement).dataset.bindId;
  delete (element as HTMLElement).dataset.mathAnnotation;
};

// --- Hook options & return ---

export interface UseAnnotationHighlighterOptions {
  containerRef: RefObject<HTMLElement | null>;
  annotations: Annotation[];
  onAddAnnotation?: (ann: Annotation) => void;
  onSelectAnnotation?: (id: string | null) => void;
  selectedAnnotationId: string | null;
  mode: EditorMode;
  enabled?: boolean;
  /** Opt-in: after a meta-based restore (`fromStore`), verify the painted text
   *  matches the annotation's `originalText` (whitespace-normalized). On
   *  mismatch the wrong highlight is removed and the text-search fallback
   *  runs instead; if that also fails, `onRestoreMismatch` fires and nothing
   *  is painted. Default false — today's behavior (positions are trusted). */
  verifyRestoredContent?: boolean;
  /** Fires when a restore was rejected (content mismatch) and the text-search
   *  fallback could not re-anchor the annotation either. */
  onRestoreMismatch?: (annotation: Annotation, restoredText: string) => void;
  /** Fires once per `applyAnnotations` pass with what that pass tried and what
   *  it could not anchor, so a host can mark the leftovers in its panel. */
  onRestoreReport?: (report: AnnotationRestoreReport) => void;
  /**
   * The composer handed to the host (see `HostDraft`). Set: whenever a
   * selection's toolbar or composer would open, the host gets the draft
   * instead (and null when it closes); the host draws no toolbar or composer
   * from this hook's state. Absent: unchanged.
   */
  onHostDraft?: (draft: HostDraft | null) => void;
  /**
   * Opt-in (visible comment drafts): where a composer's words are kept. With a
   * shelf, a composer closed with words keeps the selection's highlight as a
   * draft mark (class `comment-draft`, listed in `commentDrafts`) instead of
   * removing it, and so does one left open as other words are selected. Each
   * composer opened on a selection is put on the shelf, and the drafts on it
   * whose words still wait are painted again as the highlighter starts (the
   * same document mounted again). Absent: a close removes the highlight, as
   * always.
   */
  commentDraftShelf?: CommentDraftShelf;
}

/** Visible comment drafts' store, as the hook uses it (the Viewer builds one over `utils/commentDraftShelf`). */
export interface CommentDraftShelf {
  /** Whether this composer's words wait (its draft store holds them). */
  keeps: (popover: CommentPopoverState) => boolean;
  /** Remember what a composer is on, so another mount can paint it again. */
  put: (draft: ShelvedCommentDraft) => void;
  /** The drafts whose words still wait, oldest first. */
  list: () => ShelvedCommentDraft[];
}

/** The outcome of one `applyAnnotations` pass. */
export interface AnnotationRestoreReport {
  /** Ids the pass considered — including ones already painted, which are
   *  anchored by definition. A host clears their unanchored marks. */
  attempted: string[];
  /** Of those, the ones left with no highlight: neither the stored positions
   *  (absent, unresolvable, or resolved onto the wrong text) nor a search for
   *  the quote found it in the document. */
  unanchored: string[];
  /** Annotations whose stored `blockId` no longer names where their text is,
   *  because the document changed since they were made (a draft restored
   *  after an edit, a plan revision). Each entry says where the text is NOW:
   *  `blockId` is the block the highlight landed in, or `''` when the text is
   *  gone (every unanchored id is listed here too). Annotations whose stored
   *  block still holds their text are never listed, so an unchanged document
   *  reports nothing here. A host that exports line numbers from `blockId`
   *  should write these back. Optional so older reporters (the diagram
   *  overlay) need not produce it. */
  moved?: RestoredAnchor[];
}

/** Where a restored annotation's text sits now (see `moved`). */
export interface RestoredAnchor {
  id: string;
  /** The block the highlight landed in; `''` when the text is gone. */
  blockId: string;
  /** Offset of the quote in that block's text (same rule as creation);
   *  absent when the text is gone. */
  startOffset?: number;
  /** The stored `startMeta`/`endMeta` did not lead to the text (unresolvable,
   *  or onto other text) and should be dropped so later restores search by
   *  text instead. False when the stored positions themselves were verified. */
  positionsStale: boolean;
}

/** Annotation UI state and mutation commands owned by one rendered document. */
export interface UseAnnotationHighlighterReturn {
  highlighterRef: RefObject<Highlighter | null>;

  toolbarState: ToolbarState | null;
  commentPopover: CommentPopoverState | null;
  quickLabelPicker: QuickLabelPickerState | null;

  handleAnnotate: (type: AnnotationType) => void;
  handleQuickLabel: (label: QuickLabel) => void;
  handleToolbarClose: () => void;
  handleRequestComment: (initialChar?: string) => void;
  /** The composer's submit. `mentions` arrives only from a `CommentPopover`
   *  the host gave a `mentionSource`; the ids ride onto the new annotation. */
  handleCommentSubmit: (
    text: string,
    images?: ImageAttachment[],
    mentions?: readonly string[],
  ) => void;
  handleCommentClose: () => void;
  handleFloatingQuickLabel: (label: QuickLabel) => void;
  handleQuickLabelPickerDismiss: () => void;
  /** Paint a caller-created DOM range through the same pipeline as pointer selection. */
  highlightRange: (range: Range, modeOverride?: EditorMode) => void;
  /** Annotate one rendered formula through the same path as a pointer click. */
  highlightMathElement: (element: HTMLElement, modeOverride?: EditorMode) => void;

  removeHighlight: (id: string) => void;
  clearAllHighlights: () => void;
  applyAnnotations: (annotations: Annotation[]) => void;
  /** For a host that composes on a touch screen: the page selection as a draft now (see `ViewerHandle.takeSelection`). */
  takeSelection?: () => boolean;
  /**
   * On a touch screen (the main pointer is a finger): a selection that has
   * come to rest, waiting for the person to act on it; null otherwise. Nothing
   * is painted for it, so the system selection, its handles and its edit menu
   * stay theirs until a button is tapped. It is what `AnnotationToolbar`
   * shows above the selection (`TouchSelectionToolbar` draws it): each button
   * takes the selection, then does what it does on a painted one. The offer is
   * gone while the selection moves and back when it rests again. A host that
   * composes (`onHostDraft`) never gets one: its own Comment action takes the
   * selection (`takeSelection`). Every other host renders
   * `<TouchSelectionToolbar offer={touchSelectionOffer} />`.
   */
  touchSelectionOffer: TouchSelectionOffer | null;
  /** Composers kept as draft marks (`commentDraftShelf`), oldest first. Empty without that option. */
  commentDrafts: CommentPopoverState[];
  /** Open the composer of a draft mark again (by its highlight id); an open composer closes first, as a close. */
  reopenCommentDraft: (id: string) => void;
  /**
   * Open the comment composer again on a text selection comment's quote,
   * holding its words (see `ViewerHandle.reopenComment`). Waits for the
   * highlighter when it does not exist yet. False while disabled.
   */
  reopenComment: (annotation: Annotation, onMissing?: () => void) => boolean;
  /**
   * The text selection comment being written, as the comment its submit
   * would add (its words empty), without adding it or closing anything (see
   * `ViewerHandle.peekComment`). Null when no such composer is open.
   */
  peekComment: () => Annotation | null;
}

/** The class a draft mark's highlight carries (`commentDraftShelf`). */
export const COMMENT_DRAFT_CLASS = 'comment-draft';

/**
 * Own pointer and caller-supplied range annotations for a Markdown container.
 *
 * Highlight restoration failures are reported through `onRestoreMismatch`
 * when verification is enabled; malformed or stale ranges are ignored.
 */
export function useAnnotationHighlighter({
  containerRef,
  annotations,
  onAddAnnotation,
  onSelectAnnotation,
  selectedAnnotationId,
  mode,
  enabled = true,
  verifyRestoredContent = false,
  onRestoreMismatch,
  onRestoreReport,
  onHostDraft,
  commentDraftShelf,
}: UseAnnotationHighlighterOptions): UseAnnotationHighlighterReturn {
  const highlighterRef = useRef<Highlighter | null>(null);
  const modeRef = useRef<EditorMode>(mode);
  const onAddAnnotationRef = useRef(onAddAnnotation);
  const onSelectAnnotationRef = useRef(onSelectAnnotation);
  const pendingSourceRef = useRef<any>(null);
  const pendingMathTargetsRef = useRef<MathAnnotationTarget[]>([]);
  const pendingMathElementRef = useRef<HTMLElement | null>(null);
  const pendingModeOverrideRef = useRef<EditorMode | null>(null);
  const justCreatedIdRef = useRef<string | null>(null);
  const lastMousePosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const mouseDownMathRef = useRef<HTMLElement | null>(null);
  /** The text runs of the range the highlight about to be created came from,
   *  captured before painting (which invalidates the range itself). The CREATE
   *  handler repairs the quote from them. */
  const pendingRangeRunsRef = useRef<RangeTextPiece[] | null>(null);

  const [toolbarState, setToolbarState] = useState<ToolbarState | null>(null);
  // The painted selection's toolbar, read from listeners (a touch offer closes it).
  const toolbarStateRef = useRef(toolbarState);
  toolbarStateRef.current = toolbarState;
  const [commentPopover, setCommentPopover] = useState<CommentPopoverState | null>(null);
  // The open composer, read from callbacks and listeners (visible drafts, `peekComment`).
  const commentPopoverRef = useRef(commentPopover);
  commentPopoverRef.current = commentPopover;
  const commentDraftShelfRef = useRef(commentDraftShelf);
  commentDraftShelfRef.current = commentDraftShelf;
  const [commentDrafts, setCommentDrafts] = useState<CommentPopoverState[]>([]);
  const commentDraftsRef = useRef(commentDrafts);
  commentDraftsRef.current = commentDrafts;
  /** Keep the open composer on highlight `id` as a draft mark when its words wait; false: nothing was kept. */
  const keepAsDraftMarkRef = useRef<(id: string) => boolean>(() => false);
  /** Paint the shelf's waiting drafts as draft marks (the highlighter has just started). */
  const paintShelvedDraftsRef = useRef<() => void>(() => {});
  const [quickLabelPicker, setQuickLabelPicker] = useState<QuickLabelPickerState | null>(null);
  // A selection made with a finger that has come to rest, offered and not painted (see the Mobile bridge below).
  const [touchOffer, setTouchOffer] = useState<TouchOfferView | null>(null);
  // The range offered (snapped as it is painted): what the offer's tap takes if the press cleared the page's selection.
  const offeredTouchRef = useRef<Range | null>(null);

  // Ctrl+C / Cmd+C while the highlight stands in for the selection: the
  // toolbar is up (web-highlighter cleared the selection on mouseup), or that
  // selection's composer is open (its textarea has the focus). The words go
  // into the copy event as plain text (`utils/highlightCopy`); the person's
  // own selection, in a field or in the page, copies natively. Every host of
  // this hook gets it (the Viewer, code review's markdown preview, PR
  // description and PR artifacts). A host that composes elsewhere
  // (`onHostDraft`) owns its composer, so only the toolbar stage copies there.
  useHighlightCopy(
    toolbarState?.selectionText
      || (commentPopover && onHostDraft === undefined ? commentPopover.selectedText : null),
  );

  // Keep refs in sync
  useEffect(() => { modeRef.current = mode; }, [mode]);
  useEffect(() => { onAddAnnotationRef.current = onAddAnnotation; }, [onAddAnnotation]);
  useEffect(() => { onSelectAnnotationRef.current = onSelectAnnotation; }, [onSelectAnnotation]);
  const onRestoreMismatchRef = useRef(onRestoreMismatch);
  useEffect(() => { onRestoreMismatchRef.current = onRestoreMismatch; }, [onRestoreMismatch]);
  const onRestoreReportRef = useRef(onRestoreReport);
  useEffect(() => { onRestoreReportRef.current = onRestoreReport; }, [onRestoreReport]);

  const clearPendingSelection = useCallback(() => {
    pendingSourceRef.current = null;
    pendingMathTargetsRef.current = [];
    // Strip the pre-submission preview highlight if the annotation was never
    // finalized (createAnnotationFromMathSource nulls this ref once committed).
    if (pendingMathElementRef.current) {
      clearMathAnnotationClass(pendingMathElementRef.current);
      pendingMathElementRef.current = null;
    }
  }, []);

  // Paint a preview highlight on a formula the moment its toolbar/popover opens,
  // so the target is visible before the user commits the annotation.
  const showPendingMathPreview = useCallback((source: MathAnnotationSource) => {
    applyMathAnnotationClass(source.element, 'pending-math', AnnotationType.COMMENT, source.displayMode);
    pendingMathElementRef.current = source.element;
  }, []);

  // A host that composes (onHostDraft) on a touch screen takes the selection
  // itself, from its own Comment action (`takeSelection`): painting it as it
  // settles would replace the system selection, and its edit menu with it.
  const hostComposesRef = useRef(false);
  hostComposesRef.current = onHostDraft !== undefined;
  const takeTouchSelectionRef = useRef<() => boolean>(() => false);
  const takeSelection = useCallback(() => takeTouchSelectionRef.current(), []);

  const hideTouchOffer = useCallback(() => {
    if (!offeredTouchRef.current) return;
    offeredTouchRef.current = null;
    setTouchOffer(null);
  }, []);

  // A button of the offer was tapped: take the selection as `action` (a mode:
  // comment opens the composer, redline deletes, selection paints it for the
  // toolbar's own handlers) and clear the system selection. False when nothing was taken.
  const takeTouchSelectionOffer = useCallback((action: EditorMode): boolean => {
    const offered = offeredTouchRef.current;
    offeredTouchRef.current = null;
    setTouchOffer(null);
    const selection = window.getSelection();
    if (!offered || !selection) return false;
    // A press on the toolbar can take the selection off the page (iOS does when
    // a press lands off its text): the words offered are the words meant.
    if (selection.isCollapsed || selection.rangeCount === 0) {
      selection.removeAllRanges();
      selection.addRange(offered.cloneRange());
    }
    pendingModeOverrideRef.current = action;
    let taken = false;
    try {
      taken = takeTouchSelectionRef.current();
    } finally {
      pendingModeOverrideRef.current = null;
    }
    // As the library does once it has painted a selection: the marks are the selection now.
    if (taken) selection.removeAllRanges();
    return taken;
  }, []);

  // `reopenComment`: the words a reopened comment's composer opens with (read
  // by the CREATE handler's comment branch while the range is painted), and
  // whether that branch opened it. Requests made before the highlighter
  // exists wait in the queue and run once it does.
  const reopenTextRef = useRef<string | null>(null);
  const reopenOpenedRef = useRef(false);
  const reopenQueueRef = useRef<Array<{ annotation: Annotation; onMissing?: () => void }>>([]);
  const reopenNowRef = useRef<(annotation: Annotation, onMissing?: () => void) => void>(() => {});

  // Track mouse position for quick label picker
  useEffect(() => {
    const track = (e: MouseEvent) => { lastMousePosRef.current = { x: e.clientX, y: e.clientY }; };
    document.addEventListener('mouseup', track, true);
    return () => document.removeEventListener('mouseup', track, true);
  }, [clearPendingSelection]);

  // --- Helpers ---

  /**
   * Where a quote is on the page, by its text. With `blockId` (the block the
   * comment was made in), that block is searched first: a sentence written
   * twice must come back to the copy the reviewer chose when the stored
   * positions no longer lead there (a footnote's paragraph moved to the end,
   * a character reference shortened the text before it, a new link
   * renumbered the links after it). Otherwise the whole document: when it
   * holds the quote more than once, the copy nearest the stored block's
   * place (its position in the page, or where its `block-N` number falls
   * when it is gone; a tie goes to the later copy, as text inserted above a
   * comment pushes its words down). With no block to go by, the first copy.
   */
  const findTextInDOM = useCallback((searchText: string, blockId?: string): Range | null => {
    if (!containerRef.current) return null;

    // Search for an exact substring match inside `root`'s text tree.
    // Falls back to a multi-text-node walk when the match spans siblings.
    // `all`: every copy (up to 100), not only the first.
    const searchOnce = (needle: string, root: Element, all = false): Range[] => {
      if (!needle) return [];

      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode: (node) => isAnnotationExcludedTextNode(node)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
        },
      );
      const textNodes: Text[] = [];
      let currentNode: Text | null;
      while ((currentNode = walker.nextNode() as Text | null)) {
        textNodes.push(currentNode);
      }

      const rangeFromTextOffsets = (startIndex: number, endIndex: number): Range | null => {
        let charCount = 0;
        let startNode: Text | null = null;
        let startOffset = 0;
        let endNode: Text | null = null;
        let endOffset = 0;
        for (const node of textNodes) {
          const nodeLength = node.textContent?.length || 0;

          if (!startNode && charCount + nodeLength > startIndex) {
            startNode = node;
            startOffset = startIndex - charCount;
          }

          if (startNode && charCount + nodeLength >= endIndex) {
            endNode = node;
            endOffset = endIndex - charCount;
            break;
          }

          charCount += nodeLength;
        }

        if (startNode && endNode) {
          const range = document.createRange();
          range.setStart(startNode, startOffset);
          range.setEnd(endNode, endOffset);
          return range;
        }

        return null;
      };

      // `boundaries` names offsets at which a new block box starts. They are
      // normalized as if a space stood there, because that is what the
      // browser's selection string carries at the same place — which is the
      // only way a cross-block quote can match this stream.
      const normalizeWithMap = (
        text: string,
        boundaries?: ReadonlySet<number>,
      ): { text: string; map: number[] } => {
        let normalized = '';
        const map: number[] = [];
        let inWhitespace = false;

        for (let i = 0; i < text.length; i++) {
          if (boundaries?.has(i) && !inWhitespace && normalized.length > 0) {
            normalized += ' ';
            map.push(i);
            inWhitespace = true;
          }
          const ch = text[i];
          if (/\s/.test(ch)) {
            if (!inWhitespace) {
              normalized += ' ';
              map.push(i);
              inWhitespace = true;
            }
          } else {
            normalized += ch;
            map.push(i);
            inWhitespace = false;
          }
        }

        let start = 0;
        let end = normalized.length;
        while (start < end && normalized[start] === ' ') start++;
        while (end > start && normalized[end - 1] === ' ') end--;

        return {
          text: normalized.slice(start, end),
          map: map.slice(start, end),
        };
      };

      if (!all) {
        for (const node of textNodes) {
          const text = node.textContent || '';
          const index = text.indexOf(needle);
          if (index !== -1) {
            const range = document.createRange();
            range.setStart(node, index);
            range.setEnd(node, index + needle.length);
            return [range];
          }
        }
      }

      const fullText = textNodes.map((node) => node.textContent ?? '').join('');
      const ranges: Range[] = [];
      for (let at = fullText.indexOf(needle); at !== -1 && ranges.length < 100; at = all ? fullText.indexOf(needle, at + 1) : -1) {
        const range = rangeFromTextOffsets(at, at + needle.length);
        if (range) ranges.push(range);
      }
      if (ranges.length > 0) return ranges;

      const haystack = normalizeWithMap(fullText, blockBoundaryOffsets(textNodes));
      const normalizedNeedle = normalizeWithMap(needle).text;
      if (!normalizedNeedle) return [];
      for (let at = haystack.text.indexOf(normalizedNeedle); at !== -1 && ranges.length < 100; at = all ? haystack.text.indexOf(normalizedNeedle, at + 1) : -1) {
        const originalStart = haystack.map[at];
        const originalEnd = haystack.map[at + normalizedNeedle.length - 1] + 1;
        const range = rangeFromTextOffsets(originalStart, originalEnd);
        if (range) ranges.push(range);
      }
      return ranges;
    };

    // The quote as saved; then with the transform the renderer applies to
    // plain text (emoji shortcodes, smart punctuation), so annotations made
    // before those transforms shipped re-bind; then as the page draws a quote
    // saved before footnote references and character references were drawn
    // (`claim.[^1]`, `&amp;`, a definition's `[^1]:` marker).
    const candidates: string[] = [];
    const add = (text: string) => {
      if (text && !candidates.includes(text)) candidates.push(text);
    };
    add(searchText);
    add(transformPlainText(searchText));
    for (const variant of quoteVariantsAsRendered(searchText, containerRef.current)) {
      add(variant);
      add(transformPlainText(variant));
    }

    const container = containerRef.current;
    const stored = blockId
      ? container.querySelector<HTMLElement>(`[data-block-id="${escapeAttrValue(blockId)}"]`)
      : null;
    if (stored) {
      for (const candidate of candidates) {
        const [found] = searchOnce(candidate, stored);
        if (found) return found;
      }
    }
    for (const candidate of candidates) {
      const copies = searchOnce(candidate, container, Boolean(blockId));
      if (copies.length === 0) continue;
      if (copies.length === 1 || !blockId) return copies[0]!;
      // Several copies: the one nearest the stored block's place.
      const order = Array.from(container.querySelectorAll<HTMLElement>('[data-block-id]'));
      const indexOf = new Map(order.map((el, i) => [el, i]));
      const numberOf = (id: string | undefined) => {
        const m = id ? /^block-(\d+)/.exec(id) : null;
        return m ? Number(m[1]) : null;
      };
      let place: number | null = stored ? indexOf.get(stored) ?? null : null;
      if (place === null) {
        const wanted = numberOf(blockId);
        if (wanted === null) return copies[0]!;
        const after = order.findIndex((el) => (numberOf(el.dataset.blockId) ?? -1) >= wanted);
        place = after === -1 ? order.length : after - 0.5;
      }
      let best = copies[0]!;
      let bestDistance = Infinity;
      let bestAt = -Infinity;
      for (const copy of copies) {
        const block = blockElementOf(copy.startContainer);
        const at = block ? indexOf.get(block) ?? -1 : -1;
        const distance = Math.abs(at - place);
        if (distance < bestDistance || (distance === bestDistance && at > bestAt)) {
          best = copy;
          bestDistance = distance;
          bestAt = at;
        }
      }
      return best;
    }
    return null;
  }, []);

  /** The annotation a selection's source makes, or null for a blank quote. No side effects. */
  const buildAnnotationFromSource = (
    highlighter: Highlighter,
    source: any,
    type: AnnotationType,
    text?: string,
    images?: ImageAttachment[],
    isQuickLabel?: boolean,
    quickLabelTip?: string,
    mentions?: readonly string[],
  ): Annotation | null => {
    // #881: the last line before an annotation exists. A quote of pure
    // whitespace cannot be re-anchored on the next load, so it would come back
    // as an invisible row that is still counted and still exported.
    if (isBlankQuote(source?.text)) return null;

    const doms = highlighter.getDoms(source.id);
    let blockId = '';
    let startOffset = 0;

    if (doms?.length > 0) {
      const el = doms[0] as HTMLElement;
      let parent = el.parentElement;
      while (parent && !parent.dataset.blockId) {
        parent = parent.parentElement;
      }
      if (parent?.dataset.blockId) {
        blockId = parent.dataset.blockId;
        const blockText = parent.textContent || '';
        const beforeText = blockText.split(source.text)[0];
        startOffset = sourceOffsetOf(parent, el) ?? (beforeText?.length || 0);
      }
    }

    const mathTargets = pendingMathTargetsRef.current;

    const newAnnotation: Annotation = {
      id: source.id,
      blockId,
      startOffset,
      endOffset: startOffset + source.text.length,
      type,
      text,
      originalText: source.text,
      createdA: Date.now(),
      author: getIdentity(),
      startMeta: source.startMeta,
      endMeta: source.endMeta,
      images,
      // Host capability: present only when a mentionSource was supplied AND a
      // token survived, so an annotation created without one is unchanged.
      ...(mentions && mentions.length > 0 ? { mentions } : {}),
      ...(mathTargets.length > 0 ? {
        mathTargets: mathTargets.map(target => ({
          blockId: target.blockId,
          tex: target.tex,
          displayMode: target.displayMode,
        })),
      } : {}),
      ...(isQuickLabel ? { isQuickLabel: true } : {}),
      ...(quickLabelTip ? { quickLabelTip } : {}),
    };
    return newAnnotation;
  };

  const createAnnotationFromSource = (
    highlighter: Highlighter,
    source: any,
    type: AnnotationType,
    text?: string,
    images?: ImageAttachment[],
    isQuickLabel?: boolean,
    quickLabelTip?: string,
    mentions?: readonly string[],
  ) => {
    const newAnnotation = buildAnnotationFromSource(highlighter, source, type, text, images, isQuickLabel, quickLabelTip, mentions);
    if (!newAnnotation) return;
    const mathTargets = pendingMathTargetsRef.current;

    if (type === AnnotationType.DELETION) {
      highlighter.addClass('deletion', source.id);
    } else if (type === AnnotationType.COMMENT) {
      highlighter.addClass('comment', source.id);
    }
    applyMathTargets(mathTargets, source.id, type);

    justCreatedIdRef.current = newAnnotation.id;
    onAddAnnotationRef.current?.(newAnnotation);
  };

  const createAnnotationFromMathSource = (
    source: MathAnnotationSource,
    type: AnnotationType,
    text?: string,
    images?: ImageAttachment[],
    isQuickLabel?: boolean,
    quickLabelTip?: string,
    mentions?: readonly string[],
  ) => {
    const id = annotationId();
    applyMathAnnotationClass(source.element, id, type, source.displayMode);
    // Committed — hand ownership of the highlight to the annotation so a later
    // clearPendingSelection() doesn't strip it.
    pendingMathElementRef.current = null;

    const newAnnotation: Annotation = {
      id,
      blockId: source.blockId,
      startOffset: 0,
      endOffset: source.text.length,
      type,
      text,
      originalText: source.text,
      createdA: Date.now(),
      author: getIdentity(),
      images,
      ...(mentions && mentions.length > 0 ? { mentions } : {}),
      ...(isQuickLabel ? { isQuickLabel: true } : {}),
      ...(quickLabelTip ? { quickLabelTip } : {}),
    };

    justCreatedIdRef.current = newAnnotation.id;
    onAddAnnotationRef.current?.(newAnnotation);
  };

  const findMathElementForAnnotation = useCallback((ann: Annotation): HTMLElement | null => {
    if (!containerRef.current || !ann.blockId || !ann.originalText) return null;

    const block = containerRef.current.querySelector<HTMLElement>(
      `[data-block-id="${escapeAttrValue(ann.blockId)}"]`
    );
    if (!block) return null;

    if (
      block.matches('.math-annotatable[data-math-tex]') &&
      block.dataset.mathTex === ann.originalText
    ) {
      return block;
    }

    const candidates = block.querySelectorAll<HTMLElement>('.math-annotatable[data-math-tex]');
    for (const candidate of Array.from(candidates)) {
      if (candidate.dataset.mathTex === ann.originalText) return candidate;
    }

    return null;
  }, []);

  const findMathElementsForAnnotation = useCallback((ann: Annotation): MathAnnotationTarget[] => {
    if (!containerRef.current) return [];

    if (ann.mathTargets?.length) {
      const targets: MathAnnotationTarget[] = [];
      const seen = new Set<HTMLElement>();

      ann.mathTargets.forEach(target => {
        const block = containerRef.current?.querySelector<HTMLElement>(
          `[data-block-id="${escapeAttrValue(target.blockId)}"]`
        );
        if (!block) return;

        const candidates = [
          ...(block.matches('.math-annotatable[data-math-tex]') ? [block] : []),
          ...Array.from(block.querySelectorAll<HTMLElement>('.math-annotatable[data-math-tex]')),
        ];
        const element = candidates.find(candidate => candidate.dataset.mathTex === target.tex);
        if (!element || seen.has(element)) return;

        seen.add(element);
        targets.push({
          element,
          blockId: target.blockId,
          tex: target.tex,
          displayMode: target.displayMode,
        });
      });

      return targets;
    }

    const mathElement = findMathElementForAnnotation(ann);
    if (!mathElement) return [];

    return [{
      element: mathElement,
      blockId: ann.blockId,
      tex: mathElement.dataset.mathTex ?? ann.originalText,
      displayMode: mathElement.dataset.mathDisplay === 'true',
    }];
  }, [findMathElementForAnnotation]);

  // --- Imperative methods ---

  const applyAnnotationsInternal = useCallback((anns: Annotation[]) => {
    const highlighter = highlighterRef.current;
    if (!highlighter || !containerRef.current) return;

    const attempted: string[] = [];
    const unanchored: string[] = [];
    const moved: RestoredAnchor[] = [];

    // Record where a restored annotation's text sits when its stored blockId
    // no longer names that place. Block ids are positional (`block-N`), so
    // after the document changed the stored id can name a different block,
    // and a line label read from it would point at the wrong line. Nothing is
    // recorded while the stored block still holds the quote — an unchanged
    // document, or a quote that also appears in the stored block — so the
    // stored id (and the export built from it) stays exactly as it was.
    const noteAnchor = (ann: Annotation, firstDom: Node | null | undefined, positionsStale: boolean) => {
      // No block: an annotation that came with none (a share link's, which
      // has no positions either) keeps none. One a restore left unanchored
      // keeps its saved positions (below); when its words come back and it
      // paints, it takes the block it painted in again, and its line label.
      if (!ann.blockId && !(ann.startMeta && ann.endMeta)) return;
      const blockEl = blockElementOf(firstDom);
      const blockId = blockEl?.dataset.blockId;
      if (!blockEl || !blockId || blockId === ann.blockId) return;
      const stored = containerRef.current?.querySelector(
        `[data-block-id="${escapeAttrValue(ann.blockId)}"]`,
      );
      const quote = compactText(ann.originalText);
      if (stored && quote && compactText(stored.textContent ?? '').includes(quote)) return;
      moved.push({
        id: ann.id,
        blockId,
        startOffset: sourceOffsetOf(blockEl, firstDom) ?? quoteOffsetIn(blockEl.textContent ?? '', ann.originalText),
        positionsStale,
      });
    };

    // Stored positions that paint the right words in a block other than the
    // comment's own, while its own block holds them too: they lead to the
    // other copy of a repeated sentence.
    //
    // Only on a page with a notes list: drawing a document's notes at its end
    // takes their paragraphs out of the flow and shifts every later `<p>`
    // count, while block ids stay. The same on a page with raw HTML the
    // sanitizer drops (`[data-html-dropped]`, HtmlBlock): such a line used to
    // print as a paragraph of text, so every later `<p>` count is one lower.
    // Anywhere else the positions win, as they always did: after an edit above
    // two copies, the stored block id names the wrong copy and the positions
    // the right one.
    const hasNotes = Boolean(containerRef.current?.querySelector('[data-footnotes], [data-html-dropped]'));
    const paintedOutsideStoredBlock = (ann: Annotation, firstDom: Node | null | undefined): boolean => {
      if (!hasNotes || !ann.blockId) return false;
      const painted = blockElementOf(firstDom)?.dataset.blockId;
      if (!painted || painted === ann.blockId) return false;
      const own = containerRef.current?.querySelector(`[data-block-id="${escapeAttrValue(ann.blockId)}"]`);
      const quote = compactText(ann.originalText);
      return Boolean(own && quote && compactText(own.textContent ?? '').includes(quote));
    };

    anns.forEach(ann => {
      if (ann.type === AnnotationType.GLOBAL_COMMENT) return;
      // Diff-view comments (`diff-block-N`, drawn by the diff view) and
      // checkbox toggles (raw-markdown quotes keyed by their block) are never
      // text highlights. Callers filter them out; skipping them here as well
      // keeps a stray one from being reported unanchored or moved, which would
      // rewrite its blockId.
      if (!annotationOwnsHighlight(ann)) return;
      // A comment on a rendered diagram part has no text anchor: the
      // diagram overlay restores it against its render and reports its own
      // verdict, so it is neither attempted nor unanchored here (the same
      // rule the raw-HTML pinpoints follow on their surface).
      if (ann.diagramAnchor) return;
      // A comment on an element of a live html block is restored inside that
      // block's own page, by the block (html-embed), which reports its own
      // verdict: neither attempted nor unanchored here.
      if (ann.htmlBlockAnchor != null) return;
      // A comment on part of an image has no text either: the image viewer
      // draws its box, and the Viewer reports it unanchored when its image is
      // gone from the document.
      if (ann.imageRegion != null) return;
      // An answer to a `:::question` block quotes the prompt but is not a
      // selection: the question block draws it from the annotation, so it is
      // never painted as a highlight (and never reported as unanchored here).
      if (ann.questionAnswer) return;
      // #881: a row whose quote is only whitespace has nothing to anchor to.
      // Older drafts carry such rows (a double-click at a block boundary used
      // to create one), and the stored positions still resolve, so restoring
      // it paints an invisible mark on a spot the reviewer never chose. Skip
      // it outright — neither attempted nor unanchored, the same treatment a
      // diagram row gets, so a legacy draft does not raise an "Unanchored"
      // chip and a toast on every load.
      if (isBlankQuote(ann.originalText)) return;
      attempted.push(ann.id);

      // Skip if already highlighted
      try {
        const existingDoms = highlighter.getDoms(ann.id);
        if (existingDoms && existingDoms.length > 0) return;
      } catch {}
      const existingManual = containerRef.current?.querySelector(`[data-bind-id="${ann.id}"]`);
      if (existingManual) return;

      const mathTargets = findMathElementsForAnnotation(ann);
      const paintedMath = mathTargets.length > 0;
      if (paintedMath) {
        applyMathTargets(mathTargets, ann.id, ann.type);
        if (!ann.startMeta && !ann.endMeta && !ann.mathTargets?.length) {
          return;
        }
      }

      // When a meta-based restore paints text that no longer matches the
      // anchor's originalText (document drift), remember what it painted so
      // the mismatch can be reported if the text fallback also fails.
      let rejectedRestoreText: string | null = null;

      if (ann.startMeta && ann.endMeta) {
        try {
          highlighter.fromStore(
            metaWithBelowTitle(containerRef.current, ann.startMeta),
            metaWithBelowTitle(containerRef.current, ann.endMeta),
            ann.originalText,
            ann.id,
          );
          const restoredDoms = highlighter.getDoms(ann.id);
          if (restoredDoms && restoredDoms.length > 0) {
            const restoredText = paintedTextOf(restoredDoms as HTMLElement[]);
            if (
              verifyRestoredContent &&
              (compactText(restoredText) !== compactText(ann.originalText) ||
                paintedOutsideStoredBlock(ann, restoredDoms[0] as Node))
            ) {
              // Positions resolved, but onto the WRONG text (or onto the same
              // words in another block, while the comment's own block still
              // holds them: a sentence written twice) — remove the bad
              // highlight and fall through to the text-search fallback.
              try { highlighter.remove(ann.id); } catch {}
              rejectedRestoreText = restoredText;
            } else {
              if (ann.type === AnnotationType.DELETION) {
                highlighter.addClass('deletion', ann.id);
              } else if (ann.type === AnnotationType.COMMENT) {
                highlighter.addClass('comment', ann.id);
              }
              if (!paintedMath) noteAnchor(ann, restoredDoms[0] as Node, false);
              return;
            }
          }
        } catch {}
      }

      const range = findTextInDOM(ann.originalText, ann.blockId || undefined);
      if (!range) {
        if (rejectedRestoreText !== null) {
          onRestoreMismatchRef.current?.(ann, rejectedRestoreText);
        }
        // Nothing painted it: not the stored positions (absent, unresolvable,
        // or onto other text) and not the search. A formula the math path
        // painted above is anchored, whatever its quote search says.
        if (!paintedMath) {
          unanchored.push(ann.id);
          // No block (so the export prints no line label for it) but its
          // words and stored positions stay, for a later restore to try again
          // (the positions are verified before they paint).
          moved.push({ id: ann.id, blockId: '', positionsStale: !(ann.startMeta && ann.endMeta) });
        }
        console.warn(`Could not find text for annotation ${ann.id}: "${ann.originalText.slice(0, 50)}..."`);
        return;
      }

      try {
        const textNodes: { node: Text; start: number; end: number }[] = [];
        // Excluded chrome is rejected by the search that produced this range,
        // so a run of it inside the range is not part of the quote; wrapping it
        // anyway would paint a list marker the reviewer never selected (and,
        // on the next reload, make the painted text disagree with the quote).
        const walker = document.createTreeWalker(
          range.commonAncestorContainer.nodeType === Node.TEXT_NODE
            ? range.commonAncestorContainer.parentNode!
            : range.commonAncestorContainer,
          NodeFilter.SHOW_TEXT,
          {
            acceptNode: (node) => isAnnotationExcludedTextNode(node)
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_ACCEPT,
          },
        );

        let node: Text | null;
        let inRange = false;

        while ((node = walker.nextNode() as Text | null)) {
          if (node === range.startContainer) {
            inRange = true;
            const start = range.startOffset;
            const end = node === range.endContainer ? range.endOffset : node.length;
            if (end > start) {
              textNodes.push({ node, start, end });
            }
            if (node === range.endContainer) break;
            continue;
          }

          if (node === range.endContainer) {
            if (inRange) {
              const end = range.endOffset;
              if (end > 0) {
                textNodes.push({ node, start: 0, end });
              }
            }
            break;
          }

          if (inRange && node.length > 0) {
            textNodes.push({ node, start: 0, end: node.length });
          }
        }

        if (textNodes.length === 0) {
          console.warn(`No text nodes found for annotation ${ann.id}`);
          return;
        }

        if (!paintedMath) noteAnchor(ann, textNodes[0].node, true);

        textNodes.reverse().forEach(({ node, start, end }) => {
          try {
            const nodeRange = document.createRange();
            nodeRange.setStart(node, start);
            nodeRange.setEnd(node, end);

            const mark = document.createElement('mark');
            mark.className = 'annotation-highlight';
            mark.dataset.bindId = ann.id;

            if (ann.type === AnnotationType.DELETION) {
              mark.classList.add('deletion');
            } else if (ann.type === AnnotationType.COMMENT) {
              mark.classList.add('comment');
            }

            nodeRange.surroundContents(mark);

            mark.addEventListener('click', () => {
              onSelectAnnotationRef.current?.(ann.id);
            });
          } catch (e) {
            console.warn(`Failed to wrap text node for annotation ${ann.id}:`, e);
          }
        });
      } catch (e) {
        console.warn(`Failed to apply highlight for annotation ${ann.id}:`, e);
      }
    });

    if (attempted.length > 0) {
      onRestoreReportRef.current?.({ attempted, unanchored, ...(moved.length > 0 ? { moved } : {}) });
    }
  }, [findMathElementsForAnnotation, findTextInDOM, verifyRestoredContent]);

  const removeHighlight = useCallback((id: string) => {
    highlighterRef.current?.remove(id);

    const mathHighlights = containerRef.current?.querySelectorAll(
      `[data-bind-id="${id}"][data-math-annotation="true"]`
    );
    mathHighlights?.forEach(clearMathAnnotationClass);

    const manualHighlights = containerRef.current?.querySelectorAll(`[data-bind-id="${id}"]`);
    manualHighlights?.forEach(el => {
      if ((el as HTMLElement).dataset.mathAnnotation === 'true') return;
      const parent = el.parentNode;
      while (el.firstChild) {
        parent?.insertBefore(el.firstChild, el);
      }
      el.remove();
    });
  }, []);

  const clearAllHighlights = useCallback(() => {
    const mathHighlights = containerRef.current?.querySelectorAll('[data-math-annotation="true"]');
    mathHighlights?.forEach(clearMathAnnotationClass);

    const manualHighlights = containerRef.current?.querySelectorAll('[data-bind-id]');
    manualHighlights?.forEach(el => {
      if ((el as HTMLElement).dataset.mathAnnotation === 'true') return;
      const parent = el.parentNode;
      while (el.firstChild) {
        parent?.insertBefore(el.firstChild, el);
      }
      el.remove();
    });

    const webHighlights = containerRef.current?.querySelectorAll('.annotation-highlight');
    webHighlights?.forEach(el => {
      if ((el as HTMLElement).dataset.mathAnnotation === 'true') return;
      const parent = el.parentNode;
      while (el.firstChild) {
        parent?.insertBefore(el.firstChild, el);
      }
      el.remove();
    });
  }, []);

  // --- Effects ---

  // Initialize web-highlighter (no callback deps — reads from refs)
  useEffect(() => {
    if (!containerRef.current || !enabled) return;

    const highlighter = new Highlighter({
      $root: containerRef.current,
      exceptSelectors: PAINT_SKIPPED_SELECTORS,
      wrapTag: 'mark',
      style: { className: 'annotation-highlight' },
    });

    // Chromium can extend a triple-clicked line into empty or indentation nodes of the next block.
    // Trim only boundary whitespace so spacing inside genuine multi-node selections stays highlighted.
    // Empty text nodes go wherever they are: a selection over a highlight inside a highlight takes the
    // empty halves the library's own splits left in the inner wrapper, and wrapping them throws.
    // The hook's callback type is `(...args: unknown[]) => SelectedNode[]`; a SelectedNode
    // structurally satisfies SelectedNodeLike, so the trimmed subset goes back through the
    // hook's own callback type rather than importing SelectedNode from the package's dist/.
    type SelectedNodesTap = Parameters<typeof highlighter.hooks.Render.SelectedNodes.tap>[0];
    highlighter.hooks.Render.SelectedNodes.tap(((...args: unknown[]) =>
      trimWhitespaceOnlyBoundaryNodes(dropEmptyNodes(args[1] as SelectedNodeLike[]))) as SelectedNodesTap);

    highlighterRef.current = highlighter;
    // Whether the library's pointer-end handler is attached (`run()`), and whether this effect was cleaned up.
    let listening = false;
    let disposed = false;

    // Stored positions can resolve into chrome the reviewer could never have
    // selected; painting never enters such a subtree, so a boundary left there
    // silently loses every run up to it. Snap both ends onto annotatable text
    // before the range is built.
    highlighter.hooks.Serialize.Restore.tap((...args: unknown[]) => {
      const [, storedStart, storedEnd] = args as [unknown, RestoreBoundary, RestoreBoundary];
      const root = containerRef.current;
      if (!root || !storedStart || !storedEnd) return [storedStart, storedEnd];
      const start = snapRestoredBoundary(root, storedStart, 1);
      const end = snapRestoredBoundary(root, storedEnd, -1);
      if (start === storedStart && end === storedEnd) return [storedStart, storedEnd];
      if (restoreBoundariesCross(start, end)) return [storedStart, storedEnd];
      return [start, end];
    });

    /** The selection string of a drag let go outside the document, while its highlight is made. */
    let releasedOutsideQuote: string | null = null;

    highlighter.on(Highlighter.event.CREATE, ({ sources, type }: { sources: any[]; type?: string }) => {
      if (type === 'from-store') return;
      // Store positions as if a host's `belowTitle` slot were not there, so
      // its contents never renumber a comment's parent element (identity
      // when the document has no slot). See utils/belowTitleSlot.
      for (const created of sources) {
        const startMeta = metaWithoutBelowTitle(containerRef.current, created.startMeta, 'start');
        const endMeta = metaWithoutBelowTitle(containerRef.current, created.endMeta, 'end');
        if (startMeta !== created.startMeta) created.startMeta = startMeta;
        if (endMeta !== created.endMeta) created.endMeta = endMeta;
      }
      if (sources.length > 0) {
        const source = sources[0];
        const doms = highlighter.getDoms(source.id);
        if (doms?.length > 0) {
          // Repair the quote before anything reads it: the popover preview,
          // the comment draft key, and the annotation's own `originalText` all
          // come from `source.text`.
          // A selection let go outside the document was painted from its
          // range; its quote is the selection's own string, as for one let go
          // inside.
          if (releasedOutsideQuote !== null) source.text = releasedOutsideQuote;
          source.text = quoteWithoutExcludedText(
            pendingRangeRunsRef.current,
            source.text,
            doms.map((dom: HTMLElement) => dom.textContent ?? '').join(''),
          );
          // #881, belt to the capture-phase guard's braces: every producer of
          // a selection highlight lands here (the library's own pointer-end
          // listener, the touch selectionchange bridge, vim and pinpoint
          // ranges), and the quote repair above can itself leave nothing but
          // whitespace. A blank quote opens no toolbar, no composer and
          // creates no annotation; the painted-but-invisible highlight goes
          // with it, and the pending selection already on screen is untouched.
          if (isBlankQuote(source.text)) {
            try { highlighter.remove(source.id); } catch (error) {
              warnHighlighterFailure('cleanup of a blank selection', error);
            }
            pendingRangeRunsRef.current = null;
            window.getSelection()?.removeAllRanges();
            return;
          }
          // Clean up previous pending. Visible drafts: a composer with words left open as other words are
          // selected stays, as a draft mark with its badge.
          if (pendingSourceRef.current && !keepAsDraftMarkRef.current(pendingSourceRef.current.id)) {
            highlighter.remove(pendingSourceRef.current.id);
          }
          clearPendingSelection();
          pendingMathTargetsRef.current = mathTargetsFromSelection(window.getSelection(), containerRef.current);
          setCommentPopover(null);
          setQuickLabelPicker(null);

          const effectiveMode = pendingModeOverrideRef.current ?? modeRef.current;
          pendingModeOverrideRef.current = null;

          if (effectiveMode === 'redline') {
            createAnnotationFromSource(highlighter, source, AnnotationType.DELETION);
            window.getSelection()?.removeAllRanges();
          } else if (effectiveMode === 'comment') {
            pendingSourceRef.current = source;
            // A comment reopened by its host (`reopenComment`) comes back with its words.
            const reopened = reopenTextRef.current;
            if (reopened !== null) reopenOpenedRef.current = true;
            setCommentPopover({
              anchorEl: doms[0] as HTMLElement,
              contextText: source.text.slice(0, 80),
              selectedText: source.text,
              ...(reopened !== null ? { initialText: reopened } : {}),
              source,
              draftKey: commentDraftTargetKey(source, source.text),
              blockIds: selectionBlockIds(highlighter, source),
              ...withStartOffset(selectionSourceOffset(highlighter, source)),
            });
          } else if (effectiveMode === 'quickLabel') {
            pendingSourceRef.current = source;
            setQuickLabelPicker({
              anchorEl: doms[0] as HTMLElement,
              cursorHint: lastMousePosRef.current,
              source,
            });
          } else {
            // Selection mode — show toolbar
            pendingSourceRef.current = source;
            const marks = [...doms] as HTMLElement[];
            const selectionText = source.text;
            setToolbarState({
              element: doms[0] as HTMLElement,
              source,
              selectionText,
              // Built only when Copy (rich text) is pressed: the pending
              // highlight's marks still bound the selected words, and the
              // sanitizer drops the marks themselves.
              getRichCopy: () => {
                const first = marks[0];
                const last = marks[marks.length - 1];
                if (!first?.isConnected || !last?.isConnected) return null;
                const range = document.createRange();
                range.setStartBefore(first);
                range.setEndAfter(last);
                return richCopySourceFromRange(range, selectionText);
              },
              // The marks split at every text node: the touch toolbar goes
              // below all of them, not under the first.
              getAnchorRect: () => unionToolbarRect(
                marks.filter((m) => m.isConnected).flatMap((m) => Array.from(m.getClientRects())),
              ),
            });
          }
        }
      }
    });

    highlighter.on(Highlighter.event.CLICK, ({ id }: { id: string }) => {
      // A draft mark (visible drafts) opens its composer again; it is no annotation yet.
      if (commentDraftsRef.current.some((d) => d.source?.id === id)) {
        reopenCommentDraftRef.current(id);
        return;
      }
      onSelectAnnotationRef.current?.(id);
    });

    // web-highlighter's own pointer-end handler reads the LIVE selection, so
    // the range it paints and quotes has to be corrected before that handler
    // runs: registered on the capture phase of the same element, and before
    // `run()` so registration order settles the at-target case too.
    const handlePointerEndCapture = () => {
      const container = containerRef.current;
      const selection = window.getSelection();
      if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        pendingRangeRunsRef.current = null;
        return;
      }
      const range = selection.getRangeAt(0).cloneRange();
      // #881: fail closed on a selection there is nothing to annotate in, and
      // on one the library cannot serialize. Collapsing it HERE — on the
      // capture phase, before the library's own pointer-end listener reads the
      // live selection — is what makes its handler a no-op: it bails on a
      // collapsed selection rather than painting an empty highlight or
      // throwing out of an event listener we do not own.
      //
      // Ahead of the containment check on purpose: the library's handler does
      // not check containment either. A double-click past the end of the LAST
      // block leaves a selection whose common ancestor is the scroll container
      // AROUND the document and whose end boundary is an empty <div> — the
      // exact shape that throws — so a containment bail here would hand that
      // selection straight to the serializer.
      if (rangeInsideExcluded(container, range)) {
        // Nothing here can be annotated (an Inbox action item or question
        // card under text comments, a diagram): the selection is the
        // person's to copy. The library's own pointer-end handler paints
        // nothing for it and then removes the DOM selection anyway, so it
        // sits this one event out (a listener removed during dispatch never
        // runs) and listens again on the next task.
        pendingRangeRunsRef.current = null;
        if (listening) {
          highlighter.stop();
          listening = false;
          window.setTimeout(() => {
            if (disposed) return;
            highlighter.run();
            listening = true;
          }, 0);
        }
        return;
      }
      // A triple-click on the last block: its range runs past the document (endRangeInsideContainer).
      if (endRangeInsideContainer(container, range)) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      if (isBlankQuote(selection.toString()) || !isSerializableRange(range)) {
        pendingRangeRunsRef.current = null;
        selection.removeAllRanges();
        return;
      }
      if (!container.contains(range.commonAncestorContainer)) {
        pendingRangeRunsRef.current = null;
        // Collapsed for the same reason as the blank quote above: the
        // library's handler paints whatever selection it finds, and then
        // removes it either way.
        if (carriesTextFromOutside(container, range)) selection.removeAllRanges();
        return;
      }
      const snappedOutOfSlot = snapRangeOutOfBelowTitle(container, range);
      const snappedPastExcluded = snapRangeStartPastExcluded(range);
      const snappedBeforeSkipped = snapRangeEndBeforeSkipped(container, range);
      if (snappedOutOfSlot || snappedPastExcluded || snappedBeforeSkipped) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      pendingRangeRunsRef.current = rangeTextPieces(range);
    };

    const container = containerRef.current;
    container.addEventListener('mouseup', handlePointerEndCapture, true);
    container.addEventListener('touchend', handlePointerEndCapture, true);

    // A drag that starts in the document and is let go OUTSIDE it (left of the
    // text, below the card, over a panel, outside the window). The library
    // hears a release on its root only, so the selection used to stay on
    // screen with no highlight. A press in the document is followed to its
    // release anywhere; a release inside is the library's, as always, and one
    // outside commits a selection here: the same checks and snaps as the
    // guard above, then the library's `fromRange` (the same CREATE event), then
    // the selection removed as the library's own handler does.
    //
    // WHICH selection: never more than the person saw selected in the document.
    // With the pointer over something else on the page (a panel after the
    // document or before it, off the side of the window) the browser runs its
    // selection on to the END or the START of the document and into that other
    // thing. Committing that highlighted, or in redline deleted, the rest of
    // the document in one drag. So every selection that lies wholly inside the
    // document during the press is remembered (`seenInside`); a release
    // outside commits the browser's selection only while it too lies wholly
    // inside and has not suddenly grown many times over, and otherwise the
    // last one remembered. With none remembered, nothing is made and the
    // selection is left as it is.
    // The press itself: where it started and whether the pointer ever went a drag's distance from there.
    let pressed: { x: number; y: number; moved: boolean; plain: boolean } | null = null;
    //
    // Off to the SIDE of the document (left or right of its box) even a
    // selection wholly inside it is not trusted: with nothing selectable
    // beside the document the browser's runaway selection ends on the
    // document's own first or last words. There the highlight is what was
    // selected while the pointer was still over the document
    // (`seenUnderPointer`), stretched at most to the edge of the line the
    // pointer is level with (a caret looked up just inside the document's box),
    // and in redline not stretched at all. Above or below the document the
    // browser's selection grows as the page scrolls, and is trusted as said.
    type SeenSelection = { anchorNode: Node; anchorOffset: number; focusNode: Node; focusOffset: number; length: number };
    let seenInside: SeenSelection | null = null;
    let seenUnderPointer: SeenSelection | null = null;
    let pointerOverDocument = true;
    /** Where the pointer last was with the button down, for a release the page never hears. */
    let lastPressPoint: { x: number; y: number } | null = null;
    const stillThere = (seen: SeenSelection) =>
      seen.anchorNode.isConnected && seen.focusNode.isConnected
      && seen.anchorOffset <= (seen.anchorNode.nodeValue?.length ?? seen.anchorNode.childNodes.length)
      && seen.focusOffset <= (seen.focusNode.nodeValue?.length ?? seen.focusNode.childNodes.length);
    const noteSelectionInside = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
      const { anchorNode, focusNode } = selection;
      if (!anchorNode || !focusNode || !container.contains(anchorNode) || !container.contains(focusNode)) return;
      const length = selection.getRangeAt(0).toString().length;
      if (seenInside && selectionRanAway(length, seenInside.length)) return;
      const seen = { anchorNode, anchorOffset: selection.anchorOffset, focusNode, focusOffset: selection.focusOffset, length };
      seenInside = seen;
      if (pointerOverDocument) seenUnderPointer = seen;
    };
    /** At most this many characters past what was selected under the pointer: the rest of a line or two. */
    const LINE_EDGE_STRETCH = 400;
    const commitReleasedOutside = (seen: SeenSelection | null, underPointer: SeenSelection | null, at: { x: number; y: number } | null) => {
      const selection = window.getSelection();
      if (disposed || !listening || !selection || selection.isCollapsed || selection.rangeCount === 0) return;
      const box = container.getBoundingClientRect();
      if (at && (at.x < box.left || at.x > box.right)) {
        // Off to the side.
        if (!underPointer || !stillThere(underPointer)) return;
        const { anchorNode, anchorOffset, focusNode, focusOffset, length } = underPointer;
        const edge = (pendingModeOverrideRef.current ?? modeRef.current) === 'redline' ? null : textCaretAt(
          container,
          Math.min(Math.max(at.x, box.left + 1), box.right - 1),
          Math.min(Math.max(at.y, Math.max(box.top, 0) + 1), Math.min(box.bottom, window.innerHeight) - 1),
        );
        if (edge) {
          selection.setBaseAndExtent(anchorNode, anchorOffset, edge.node, edge.offset);
          const stretched = selection.rangeCount > 0 ? selection.getRangeAt(0).toString().length : 0;
          if (stretched < length || stretched > length + LINE_EDGE_STRETCH) selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
        } else {
          selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
        }
        if (selection.isCollapsed || selection.rangeCount === 0) return;
      } else {
        const live = selection.getRangeAt(0);
        const liveInside = container.contains(live.startContainer) && container.contains(live.endContainer);
        if (!liveInside || (seen && selectionRanAway(live.toString().length, seen.length))) {
          if (!seen || !stillThere(seen)) return;
          selection.setBaseAndExtent(seen.anchorNode, seen.anchorOffset, seen.focusNode, seen.focusOffset);
          if (selection.isCollapsed || selection.rangeCount === 0) return;
        }
      }
      const range = selection.getRangeAt(0).cloneRange();
      if (rangeInsideExcluded(container, range)) return;
      snapRangeOutOfBelowTitle(container, range);
      snapRangeStartPastExcluded(range);
      snapRangeEndBeforeSkipped(container, range);
      // Nothing to quote, or a shape the library cannot serialize (#881): the
      // selection stays the person's, as before.
      if (range.collapsed || isBlankQuote(range.toString()) || !isSerializableRange(range)) return;
      selection.removeAllRanges();
      selection.addRange(range.cloneRange());
      releasedOutsideQuote = selection.toString() || null;
      pendingRangeRunsRef.current = rangeTextPieces(range);
      try {
        if (highlighter.fromRange(range)) window.getSelection()?.removeAllRanges();
      } catch (error) {
        pendingRangeRunsRef.current = null;
        warnHighlighterFailure('painting a selection released outside the document', error);
      } finally {
        releasedOutsideQuote = null;
      }
    };

    // The same press, for a drag the browser leaves as a moving caret.
    // Chromium does that after a press at some fractional x positions (a
    // trackpad, a Retina screen): the caret follows the pointer, nothing is
    // selected, and the release finds nothing to highlight. Once a real drag
    // (past DRAG_SLOP_PX) has shown a collapsed selection on two moves in a
    // row while the pointer is over other text than the press, the selection
    // is set from the press to the pointer here, and the browser's own move
    // handling is cancelled so it does not put its caret back. A drag the
    // browser IS selecting is never touched, and a click never becomes one.
    let caretDrag: {
      x0: number;
      y0: number;
      anchor: CaretPosition;
      moved: boolean;
      caretMoves: number;
      driving: boolean;
    } | null = null;
    const driveCaretDrag = (x: number, y: number) => {
      const selection = window.getSelection();
      const focus = textCaretAt(container, x, y);
      if (!caretDrag || !selection || !focus || !caretDrag.anchor.node.isConnected) return;
      selection.setBaseAndExtent(caretDrag.anchor.node, caretDrag.anchor.offset, focus.node, focus.offset);
    };
    const followCaretDrag = (event: MouseEvent) => {
      const drag = caretDrag;
      if (!drag || !listening) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.x0, event.clientY - drag.y0) >= DRAG_SLOP_PX) drag.moved = true;
      if (!drag.moved) return;
      if (!drag.driving) {
        // The selection read here is the one the browser made of the move before.
        const selection = window.getSelection();
        const collapsed = !selection || selection.rangeCount === 0 || selection.isCollapsed;
        const focus = textCaretAt(container, event.clientX, event.clientY);
        const elsewhere = !!focus && (focus.node !== drag.anchor.node || focus.offset !== drag.anchor.offset);
        drag.caretMoves = collapsed && elsewhere ? drag.caretMoves + 1 : 0;
        if (drag.caretMoves < 2) return;
        drag.driving = true;
      }
      driveCaretDrag(event.clientX, event.clientY);
      event.preventDefault();
    };

    const endPress = () => {
      caretDrag = null;
      seenInside = null;
      seenUnderPointer = null;
      pointerOverDocument = true;
      lastPressPoint = null;
      pressed = null;
      document.removeEventListener('mouseup', handlePressRelease, true);
      document.removeEventListener('mousemove', handlePressMove, true);
      document.removeEventListener('selectionchange', noteSelectionInside);
    };
    const handlePressRelease = (event: MouseEvent) => {
      if (event.button !== 0) return;
      // Once more, where the pointer was let go, before anything reads the selection.
      if (caretDrag?.driving && listening) driveCaretDrag(event.clientX, event.clientY);
      noteSelectionInside();
      const seen = seenInside;
      const underPointer = seenUnderPointer;
      const at = { x: event.clientX, y: event.clientY };
      const press = pressed;
      endPress();
      // A click with a wobble is not a drag: the pointer never went a drag's
      // distance from the press, and the browser selected a letter or two.
      // Collapsed here, before the library's handler reads it, it makes
      // nothing (it used to make a one-letter highlight, often with no toolbar).
      const selection = window.getSelection();
      if (press?.plain && !press.moved && selection && !selection.isCollapsed && selection.toString().length <= 2
        && container.contains(selection.anchorNode) && container.contains(selection.focusNode)) {
        selection.removeAllRanges();
        return;
      }
      if (event.target instanceof Node && container.contains(event.target)) return;
      // After every other listener of this release, like the library's own
      // handler for a release inside: as the event ends its way up, or on the
      // next task when something stopped it.
      let done = false;
      const commit = () => {
        if (done) return;
        done = true;
        window.removeEventListener('mouseup', commit);
        commitReleasedOutside(seen, underPointer, at);
      };
      window.addEventListener('mouseup', commit);
      window.setTimeout(commit, 0);
    };
    // A release the page never hears (over a frame): the first move with the
    // button up ends the drag.
    const handlePressMove = (event: MouseEvent) => {
      if (event.buttons & 1) {
        if (pressed && !pressed.moved && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) >= DRAG_SLOP_PX) pressed.moved = true;
        // The selection read at this move is the one the browser made of the move before.
        noteSelectionInside();
        pointerOverDocument = event.target instanceof Node && container.contains(event.target);
        lastPressPoint = { x: event.clientX, y: event.clientY };
        followCaretDrag(event);
        return;
      }
      noteSelectionInside();
      const seen = seenInside;
      const underPointer = seenUnderPointer;
      const at = lastPressPoint;
      endPress();
      commitReleasedOutside(seen, underPointer, at);
    };
    const handlePressStart = (event: MouseEvent) => {
      // The main button only; Ctrl+click is the context menu on a Mac.
      if (event.button !== 0 || event.ctrlKey) return;
      endPress();
      document.addEventListener('mouseup', handlePressRelease, true);
      document.addEventListener('mousemove', handlePressMove, true);
      document.addEventListener('selectionchange', noteSelectionInside);
      // Multi-clicks and Shift+click select without moving: only a single plain press can be a wobbling click.
      pressed = { x: event.clientX, y: event.clientY, moved: false, plain: event.detail <= 1 && !event.shiftKey };
      // A single plain press on text: multi-clicks, modified presses, controls,
      // links and scrollbars keep the browser's own handling.
      const target = event.target instanceof Element ? event.target : null;
      if (event.detail > 1 || event.shiftKey || event.altKey || event.metaKey) return;
      if (!target || target.closest(NOT_A_TEXT_PRESS) || isScrollbarPress(event)) return;
      const anchor = textCaretAt(container, event.clientX, event.clientY);
      if (anchor) caretDrag = { x0: event.clientX, y0: event.clientY, anchor, moved: false, caretMoves: 0, driving: false };
    };
    container.addEventListener('mousedown', handlePressStart, true);

    // On a touch screen the selection is the system's until the person takes
    // it: with the offer's Comment button (`touchSelectionOffer`), or a host's
    // own Comment action (`takeSelection`). The library painting it at
    // touchend would end the system selection, its handles and its edit menu
    // first, so its pointer-end listener stays off (`run()` binds only that:
    // a tap on a highlight is still heard).
    const isTouchPrimary = window.matchMedia(TOUCH_PRIMARY_QUERY).matches;
    if (!isTouchPrimary) {
      highlighter.run();
      listening = true;
    }

    const handleMathMouseDown = (event: MouseEvent) => {
      mouseDownMathRef.current = closestMathElement(event.target as Node, containerRef.current);
      if (mouseDownMathRef.current) {
        event.stopPropagation();
      }
    };

    const handleMathMouseUp = (event: MouseEvent) => {
      if (!containerRef.current) return;

      const selection = window.getSelection();
      const mathElement =
        closestMathElement(event.target as Node, containerRef.current) ||
        mouseDownMathRef.current ||
        mathElementFromSelection(selection, containerRef.current);
      mouseDownMathRef.current = null;

      if (!mathElement) return;

      const existingId = mathElement.dataset.bindId;
      const selectedText = selection?.toString().trim() ?? '';
      if (!selectedText && existingId && modeRef.current !== 'redline') {
        event.preventDefault();
        event.stopPropagation();
        onSelectAnnotationRef.current?.(existingId);
        return;
      }
      if (selectionHasNonMathContent(selection, containerRef.current)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const source = mathSourceFromElement(mathElement);
      if (!source) return;

      // Visible drafts: a composer with words left open stays as a draft mark, as for other words selected.
      if (
        pendingSourceRef.current &&
        !isMathAnnotationSource(pendingSourceRef.current) &&
        !keepAsDraftMarkRef.current(pendingSourceRef.current.id)
      ) {
        highlighter.remove(pendingSourceRef.current.id);
      }
      clearPendingSelection();
      setToolbarState(null);
      setCommentPopover(null);
      setQuickLabelPicker(null);

      if (modeRef.current === 'redline') {
        createAnnotationFromMathSource(source, AnnotationType.DELETION);
        selection?.removeAllRanges();
        return;
      }

      if (modeRef.current === 'comment') {
        pendingSourceRef.current = source;
        showPendingMathPreview(source);
        setCommentPopover({
          anchorEl: source.element,
          contextText: source.text.slice(0, 80),
          selectedText: source.text,
          source,
          draftKey: commentDraftTargetKey(source, source.text),
          blockIds: [source.blockId],
        });
        return;
      }

      if (modeRef.current === 'quickLabel') {
        pendingSourceRef.current = source;
        showPendingMathPreview(source);
        setQuickLabelPicker({
          anchorEl: source.element,
          cursorHint: lastMousePosRef.current,
          source,
        });
        return;
      }

      pendingSourceRef.current = source;
      showPendingMathPreview(source);
      setToolbarState({
        element: source.element,
        source,
        selectionText: source.text,
      });
    };

    containerRef.current.addEventListener('mousedown', handleMathMouseDown, true);
    containerRef.current.addEventListener('mouseup', handleMathMouseUp, true);

    // Mobile bridge: a selection made with a finger is read from
    // `selectionchange` once it rests, and offered (`touchSelectionOffer`), not
    // painted: painting it would end the system selection before the person
    // could reach for a handle. Taking it is their tap on the offer.
    let selectionTimer: ReturnType<typeof setTimeout>;
    // The page's selection as the range to paint, snapped as the pointer-end
    // guard snaps it; null where there is nothing to annotate in it.
    const readTouchSelection = (): Range | null => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      if (!containerRef.current?.contains(sel.anchorNode)) return null;
      const range = sel.getRangeAt(0).cloneRange();
      // Nothing to annotate there: the system selection and its copy menu stay the person's.
      if (rangeInsideExcluded(containerRef.current, range)) return null;
      // Same fail-closed rule as the pointer-end guard (#881): touch
      // selections settle on block boundaries just as often.
      if (isBlankQuote(sel.toString()) || !isSerializableRange(range)) return null;
      snapRangeOutOfBelowTitle(containerRef.current, range);
      snapRangeStartPastExcluded(range);
      snapRangeEndBeforeSkipped(containerRef.current, range);
      // Snapped off everything it held.
      if (range.collapsed || isBlankQuote(range.toString())) return null;
      return range;
    };
    // The page's selection, painted as a pending highlight; false when there is none to take.
    const takeTouchSelection = (): boolean => {
      const range = readTouchSelection();
      if (!range) return false;
      pendingRangeRunsRef.current = rangeTextPieces(range);
      try {
        highlighter.fromRange(range);
        return true;
      } catch (error) {
        pendingRangeRunsRef.current = null;
        warnHighlighterFailure('painting a touch selection', error);
        return false;
      }
    };
    takeTouchSelectionRef.current = takeTouchSelection;
    // A press on the offer is not the person changing the selection, even when
    // it takes the selection away (iOS can). From its pointerdown, and for a
    // moment after its lift (the click, and what a tap does to the selection,
    // come after it), nothing hides or replaces the offer. If the selection
    // moved meanwhile, it is read again once the press is over (a press that
    // took nothing, a new selection made at once); if it did not, the offer
    // stands as it is, and a toolbar dismissed by that press stays dismissed.
    let offerPressed = false;
    let selectionMovedWhilePressed = false;
    let offerPressEnd: ReturnType<typeof setTimeout>;
    // A selection that rests becomes the offer; the rect it anchors to is read
    // from the range each time, so it follows the page as it scrolls.
    const offerTouchSelection = () => {
      if (offerPressed) return;
      let range = readTouchSelection();
      if (!range) {
        hideTouchOffer();
        return;
      }
      // One selection toolbar at a time: the toolbar of a painted selection still
      // open (a pinpoint tap) closes, with its highlight, as when another
      // selection is made. The page's selection is not touched. Its marks go
      // first, so the range is read after them.
      const painted = toolbarStateRef.current;
      if (painted) {
        if (painted.source && !isMathAnnotationSource(painted.source)) highlighter.remove(painted.source.id);
        clearPendingSelection();
        setToolbarState(null);
        range = readTouchSelection();
        if (!range) {
          hideTouchOffer();
          return;
        }
      }
      offeredTouchRef.current = range;
      const start = range.startContainer;
      const element = (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement) as HTMLElement | null;
      // As the painted toolbar's: the quote without text the highlighter skips
      // (#1511). The repair checks itself against the text a painted highlight
      // would hold, which is the range's text outside the skipped runs.
      const pieces = rangeTextPieces(range);
      const paintedText = (pieces ?? []).filter((piece) => !piece.excluded).map((piece) => piece.text).join('');
      const selectionText = quoteWithoutExcludedText(pieces, rangeQuote(range), paintedText);
      setTouchOffer({
        element: element ?? container,
        selectionText,
        getAnchorRect: () => unionToolbarRect(Array.from(range.getClientRects())),
        getRichCopy: () => richCopySourceFromRange(range.cloneRange(), selectionText),
      });
    };
    const endOfferPress = () => {
      clearTimeout(offerPressEnd);
      offerPressed = false;
      if (!selectionMovedWhilePressed) return;
      selectionMovedWhilePressed = false;
      offerTouchSelection();
    };
    const noteOfferPress = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(TOUCH_SELECTION_OFFER_SELECTOR)) return;
      clearTimeout(offerPressEnd);
      offerPressed = true;
      selectionMovedWhilePressed = false;
    };
    const liftOfferPress = () => {
      if (!offerPressed) return;
      clearTimeout(offerPressEnd);
      offerPressEnd = setTimeout(endOfferPress, TOUCH_OFFER_PRESS_MS);
    };
    const cancelOfferPress = () => {
      if (offerPressed) endOfferPress();
    };
    const handleSelectionChange = isTouchPrimary
      ? () => {
          clearTimeout(selectionTimer);
          if (hostComposesRef.current) return;
          // The selection is moving (a handle dragged, a tap elsewhere): no offer until it rests.
          if (offerPressed) selectionMovedWhilePressed = true;
          else hideTouchOffer();
          selectionTimer = setTimeout(offerTouchSelection, TOUCH_SELECTION_SETTLE_MS);
        }
      : null;

    if (handleSelectionChange) {
      document.addEventListener('selectionchange', handleSelectionChange);
      document.addEventListener('pointerdown', noteOfferPress, true);
      document.addEventListener('pointerup', liftOfferPress, true);
      document.addEventListener('pointercancel', cancelOfferPress, true);
    }

    // Visible drafts waiting from another mount of this document come back as draft marks.
    paintShelvedDraftsRef.current();
    // Comments a host asked to reopen before this highlighter existed.
    const queued = reopenQueueRef.current;
    reopenQueueRef.current = [];
    for (const request of queued) reopenNowRef.current(request.annotation, request.onMissing);

    return () => {
      if (handleSelectionChange) {
        clearTimeout(selectionTimer);
        clearTimeout(offerPressEnd);
        document.removeEventListener('selectionchange', handleSelectionChange);
        document.removeEventListener('pointerdown', noteOfferPress, true);
        document.removeEventListener('pointerup', liftOfferPress, true);
        document.removeEventListener('pointercancel', cancelOfferPress, true);
      }
      hideTouchOffer();
      containerRef.current?.removeEventListener('mousedown', handleMathMouseDown, true);
      containerRef.current?.removeEventListener('mouseup', handleMathMouseUp, true);
      container.removeEventListener('mouseup', handlePointerEndCapture, true);
      container.removeEventListener('touchend', handlePointerEndCapture, true);
      container.removeEventListener('mousedown', handlePressStart, true);
      endPress();
      disposed = true;
      highlighter.dispose();
    };
  }, [clearPendingSelection, enabled]);

  const highlightRange = useCallback((range: Range, modeOverride?: EditorMode) => {
    const highlighter = highlighterRef.current;
    const container = containerRef.current;
    if (!highlighter || !container || range.collapsed) return;
    if (!container.contains(range.commonAncestorContainer)) return;
    // A caller-built range (vim, pinpoint) can name a boundary the library
    // cannot serialize just as a pointer selection can (#881); refuse it
    // rather than let the serializer throw through this call.
    if (!isSerializableRange(range)) return;

    // Pinpoint clicks and vim visual selections anchor on the first
    // annotatable text node of a block, which for a titled GitHub alert is the
    // visually hidden type word; snap off it before painting (the caller's own
    // range is left untouched).
    const painted = range.cloneRange();
    snapRangeOutOfBelowTitle(container, painted);
    snapRangeStartPastExcluded(painted);
    snapRangeEndBeforeSkipped(container, painted);
    pendingRangeRunsRef.current = rangeTextPieces(painted);

    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(painted.cloneRange());
    pendingModeOverrideRef.current = modeOverride ?? null;

    try {
      highlighter.fromRange(painted);
    } catch (error) {
      pendingRangeRunsRef.current = null;
      warnHighlighterFailure('painting a range', error);
    } finally {
      pendingModeOverrideRef.current = null;
      selection?.removeAllRanges();
    }
  }, [containerRef]);

  const highlightMathElement = useCallback((
    element: HTMLElement,
    modeOverride?: EditorMode,
  ) => {
    const container = containerRef.current;
    const mathElement = closestMathElement(element, container);
    if (!container || !mathElement) return;

    const effectiveMode = modeOverride ?? modeRef.current;
    const existingId = mathElement.dataset.bindId;
    if (existingId && effectiveMode !== 'redline') {
      onSelectAnnotationRef.current?.(existingId);
      return;
    }

    const source = mathSourceFromElement(mathElement);
    if (!source) return;

    const highlighter = highlighterRef.current;
    if (
      pendingSourceRef.current &&
      highlighter &&
      !isMathAnnotationSource(pendingSourceRef.current) &&
      !keepAsDraftMarkRef.current(pendingSourceRef.current.id)
    ) {
      highlighter.remove(pendingSourceRef.current.id);
    }
    clearPendingSelection();
    setToolbarState(null);
    setCommentPopover(null);
    setQuickLabelPicker(null);

    if (effectiveMode === 'redline') {
      createAnnotationFromMathSource(source, AnnotationType.DELETION);
      return;
    }

    pendingSourceRef.current = source;
    showPendingMathPreview(source);

    if (effectiveMode === 'comment') {
      setCommentPopover({
        anchorEl: source.element,
        contextText: source.text.slice(0, 80),
        selectedText: source.text,
        source,
        draftKey: commentDraftTargetKey(source, source.text),
        blockIds: [source.blockId],
      });
      return;
    }

    if (effectiveMode === 'quickLabel') {
      setQuickLabelPicker({
        anchorEl: source.element,
        cursorHint: lastMousePosRef.current,
        source,
      });
      return;
    }

    setToolbarState({
      element: source.element,
      source,
      selectionText: source.text,
    });
  }, [clearPendingSelection, containerRef, showPendingMathPreview]);

  // Apply CSS classes to existing annotations
  useEffect(() => {
    const highlighter = highlighterRef.current;
    if (!highlighter) return;

    annotations.forEach(ann => {
      try {
        const doms = highlighter.getDoms(ann.id);
        if (doms && doms.length > 0) {
          if (ann.type === AnnotationType.DELETION) {
            highlighter.addClass('deletion', ann.id);
          } else if (ann.type === AnnotationType.COMMENT) {
            highlighter.addClass('comment', ann.id);
          }
        }
      } catch {}
    });
  }, [annotations]);

  // Scroll to selected annotation
  useEffect(() => {
    if (!containerRef.current) return;

    // Clear all previously focused highlights
    containerRef.current.querySelectorAll('.annotation-highlight.focused').forEach(el => {
      el.classList.remove('focused');
    });

    if (!selectedAnnotationId) return;

    // Skip scroll if we just created this annotation
    if (justCreatedIdRef.current === selectedAnnotationId) {
      justCreatedIdRef.current = null;
      return;
    }

    const highlighter = highlighterRef.current;
    let targetElements: Element[] = [];

    if (highlighter) {
      try {
        const doms = highlighter.getDoms(selectedAnnotationId);
        if (doms && doms.length > 0) targetElements = Array.from(doms);
      } catch {}
    }

    if (targetElements.length === 0) {
      const manualMarks = containerRef.current.querySelectorAll(
        `[data-bind-id="${selectedAnnotationId}"]`
      );
      if (manualMarks.length > 0) targetElements = Array.from(manualMarks);
    }

    if (targetElements.length === 0) return;

    targetElements.forEach(el => el.classList.add('focused'));
    targetElements[0].scrollIntoView({ behavior: 'smooth', block: 'center' });

    const timer = setTimeout(() => {
      targetElements.forEach(el => el.classList.remove('focused'));
    }, 2000);
    return () => clearTimeout(timer);
  }, [selectedAnnotationId]);

  // --- Handlers ---

  const handleAnnotate = (type: AnnotationType) => {
    const highlighter = highlighterRef.current;
    if (!toolbarState) return;
    if (isMathAnnotationSource(toolbarState.source)) {
      createAnnotationFromMathSource(toolbarState.source, type);
      clearPendingSelection();
      setToolbarState(null);
      window.getSelection()?.removeAllRanges();
      return;
    }
    if (!highlighter) return;
    createAnnotationFromSource(highlighter, toolbarState.source, type);
    clearPendingSelection();
    setToolbarState(null);
    window.getSelection()?.removeAllRanges();
  };

  const handleQuickLabel = (label: QuickLabel) => {
    const highlighter = highlighterRef.current;
    if (!toolbarState) return;
    if (isMathAnnotationSource(toolbarState.source)) {
      createAnnotationFromMathSource(
        toolbarState.source, AnnotationType.COMMENT,
        `${label.emoji} ${label.text}`, undefined, true, label.tip
      );
      clearPendingSelection();
      setToolbarState(null);
      window.getSelection()?.removeAllRanges();
      return;
    }
    if (!highlighter) return;
    createAnnotationFromSource(
      highlighter, toolbarState.source, AnnotationType.COMMENT,
      `${label.emoji} ${label.text}`, undefined, true, label.tip
    );
    clearPendingSelection();
    setToolbarState(null);
    window.getSelection()?.removeAllRanges();
  };

  const handleToolbarClose = () => {
    if (toolbarState && highlighterRef.current && !isMathAnnotationSource(toolbarState.source)) {
      highlighterRef.current.remove(toolbarState.source.id);
    }
    clearPendingSelection();
    setToolbarState(null);
    window.getSelection()?.removeAllRanges();
  };

  const handleRequestComment = (initialChar?: string) => {
    if (!toolbarState) return;
    setCommentPopover({
      anchorEl: toolbarState.element,
      contextText: toolbarState.selectionText.slice(0, 80),
      selectedText: toolbarState.selectionText,
      initialText: initialChar,
      source: toolbarState.source,
      draftKey: commentDraftTargetKey(toolbarState.source, toolbarState.selectionText),
      blockIds: selectionBlockIds(highlighterRef.current, toolbarState.source),
      ...withStartOffset(selectionSourceOffset(highlighterRef.current, toolbarState.source)),
    });
    setToolbarState(null);
  };

  const handleCommentSubmit = (
    text: string,
    images?: ImageAttachment[],
    mentions?: readonly string[],
  ) => {
    if (!commentPopover) return;
    if (isMathAnnotationSource(commentPopover.source)) {
      createAnnotationFromMathSource(
        commentPopover.source,
        AnnotationType.COMMENT,
        text,
        images,
        undefined,
        undefined,
        mentions,
      );
      clearPendingSelection();
      window.getSelection()?.removeAllRanges();
      setCommentPopover(null);
      return;
    }
    if (commentPopover.source && highlighterRef.current) {
      createAnnotationFromSource(
        highlighterRef.current, commentPopover.source,
        AnnotationType.COMMENT, text, images, undefined, undefined, mentions
      );
      clearPendingSelection();
      window.getSelection()?.removeAllRanges();
    }
    setCommentPopover(null);
  };

  const handleCommentClose = useCallback(() => {
    if (!commentDraftShelfRef.current) {
      setCommentPopover(prev => {
        if (prev?.source && highlighterRef.current && !isMathAnnotationSource(prev.source)) {
          highlighterRef.current.remove(prev.source.id);
        }
        return null;
      });
      clearPendingSelection();
      window.getSelection()?.removeAllRanges();
      return;
    }
    // Visible drafts: words left in the composer keep their highlight, as a draft mark, so they can be found again.
    const prev = commentPopoverRef.current;
    const highlighter = highlighterRef.current;
    if (prev?.source && highlighter && !isMathAnnotationSource(prev.source)) {
      const id: string = prev.source.id;
      if (!keepAsDraftMarkRef.current(id)) {
        highlighter.remove(id);
        setCommentDrafts((list) => list.filter((d) => d.source?.id !== id));
      }
    }
    setCommentPopover(null);
    clearPendingSelection();
    window.getSelection()?.removeAllRanges();
  }, [clearPendingSelection]);

  keepAsDraftMarkRef.current = (id: string) => {
    const shelf = commentDraftShelfRef.current;
    const open = commentPopoverRef.current;
    const highlighter = highlighterRef.current;
    if (!shelf || !highlighter || !open?.source || open.source.id !== id || isMathAnnotationSource(open.source)) return false;
    if (!shelf.keeps(open)) return false;
    highlighter.addClass(COMMENT_DRAFT_CLASS, id);
    setCommentDrafts((list) => [...list.filter((d) => d.source?.id !== id), open]);
    return true;
  };

  // Visible drafts: each composer opened on a selection goes on the shelf (what it is on), so its words come back
  // as a draft mark on another mount; a draft mark on the same words (picked again by hand) gives way to it.
  useEffect(() => {
    const shelf = commentDraftShelfRef.current;
    const open = commentPopover;
    if (!shelf || !open?.source || isMathAnnotationSource(open.source)) return;
    const { startMeta, endMeta } = open.source;
    if (startMeta && endMeta) shelf.put({ draftKey: open.draftKey, startMeta, endMeta, text: open.source.text ?? open.selectedText });
    const twins = commentDraftsRef.current.filter((d) => d.draftKey === open.draftKey && d.source?.id !== open.source.id);
    if (twins.length === 0) return;
    for (const twin of twins) {
      try { highlighterRef.current?.remove(twin.source.id); } catch (error) {
        warnHighlighterFailure('removal of a draft mark picked again', error);
      }
    }
    setCommentDrafts((list) => list.filter((d) => !twins.includes(d)));
  }, [commentPopover]);

  paintShelvedDraftsRef.current = () => {
    const shelf = commentDraftShelfRef.current;
    const highlighter = highlighterRef.current;
    const root = containerRef.current;
    if (!shelf || !highlighter || !root) return;
    const openKey = commentPopoverRef.current?.draftKey;
    const painted: CommentPopoverState[] = [];
    for (const draft of shelf.list()) {
      if (draft.draftKey === openKey) continue;
      const id = annotationId();
      let doms: HTMLElement[] = [];
      try {
        highlighter.fromStore(metaWithBelowTitle(root, draft.startMeta), metaWithBelowTitle(root, draft.endMeta), draft.text, id);
        doms = (highlighter.getDoms(id) ?? []) as HTMLElement[];
      } catch {}
      // The words moved or are gone (the document changed): no mark; the words still wait for the same selection.
      if (doms.length === 0 || compactText(paintedTextOf(doms)) !== compactText(draft.text)) {
        if (doms.length > 0) {
          try { highlighter.remove(id); } catch {}
        }
        continue;
      }
      highlighter.addClass(COMMENT_DRAFT_CLASS, id);
      const source = { id, startMeta: draft.startMeta, endMeta: draft.endMeta, text: draft.text };
      painted.push({
        anchorEl: doms[0],
        contextText: draft.text.slice(0, 80),
        selectedText: draft.text,
        source,
        draftKey: draft.draftKey,
        blockIds: selectionBlockIds(highlighter, source),
        ...withStartOffset(selectionSourceOffset(highlighter, source)),
      });
    }
    if (painted.length > 0 || commentDraftsRef.current.length > 0) setCommentDrafts(painted);
  };

  const reopenCommentDraft = useCallback((id: string) => {
    const draft = commentDraftsRef.current.find((d) => d.source?.id === id);
    const highlighter = highlighterRef.current;
    if (!draft || !highlighter) return;
    if (commentPopoverRef.current) handleCommentClose();
    setToolbarState((open) => {
      if (open?.source && !isMathAnnotationSource(open.source) && open.source.id !== id) highlighter.remove(open.source.id);
      return null;
    });
    highlighter.removeClass(COMMENT_DRAFT_CLASS, id);
    const doms = highlighter.getDoms(id) as HTMLElement[] | undefined;
    const anchorEl = doms?.find((el) => el.isConnected) ?? draft.anchorEl;
    pendingSourceRef.current = draft.source;
    setCommentDrafts((list) => list.filter((d) => d.source?.id !== id));
    setCommentPopover({ ...draft, anchorEl, initialText: undefined });
  }, [handleCommentClose]);
  const reopenCommentDraftRef = useRef(reopenCommentDraft);
  reopenCommentDraftRef.current = reopenCommentDraft;

  const handleFloatingQuickLabel = useCallback((label: QuickLabel) => {
    if (!quickLabelPicker?.source) return;
    if (isMathAnnotationSource(quickLabelPicker.source)) {
      createAnnotationFromMathSource(
        quickLabelPicker.source,
        AnnotationType.COMMENT,
        `${label.emoji} ${label.text}`,
        undefined,
        true,
        label.tip,
      );
      clearPendingSelection();
      setQuickLabelPicker(null);
      window.getSelection()?.removeAllRanges();
      return;
    }
    if (!highlighterRef.current) return;
    createAnnotationFromSource(
      highlighterRef.current, quickLabelPicker.source, AnnotationType.COMMENT,
      `${label.emoji} ${label.text}`, undefined, true, label.tip
    );
    clearPendingSelection();
    setQuickLabelPicker(null);
    window.getSelection()?.removeAllRanges();
  }, [clearPendingSelection, quickLabelPicker]);

  const handleQuickLabelPickerDismiss = useCallback(() => {
    if (
      quickLabelPicker?.source &&
      highlighterRef.current &&
      !isMathAnnotationSource(quickLabelPicker.source)
    ) {
      highlighterRef.current.remove(quickLabelPicker.source.id);
    }
    clearPendingSelection();
    setQuickLabelPicker(null);
    window.getSelection()?.removeAllRanges();
  }, [clearPendingSelection, quickLabelPicker]);

  // --- A comment reopened by its host (ViewerHandle.reopenComment) ---
  // Its pending highlight is painted from the stored positions when they
  // still lead to its quote, else from a search for the quote (the creation
  // pipeline then opens the composer), and the composer opens holding the
  // words. Nothing is saved: the composer's own submit and close act on it.
  reopenNowRef.current = (annotation, onMissing) => {
    const highlighter = highlighterRef.current;
    const root = containerRef.current;
    if (!highlighter || !root) {
      onMissing?.();
      return;
    }
    const words = annotation.text ?? '';
    const previous = pendingSourceRef.current;
    if (previous && !isMathAnnotationSource(previous)) {
      try { highlighter.remove(previous.id); } catch {}
    }
    clearPendingSelection();
    setToolbarState(null);
    setQuickLabelPicker(null);
    setCommentPopover(null);
    if (isBlankQuote(annotation.originalText)) {
      onMissing?.();
      return;
    }
    if (annotation.startMeta && annotation.endMeta) {
      const id = annotationId();
      let doms: HTMLElement[] = [];
      try {
        highlighter.fromStore(
          metaWithBelowTitle(root, annotation.startMeta),
          metaWithBelowTitle(root, annotation.endMeta),
          annotation.originalText,
          id,
        );
        doms = (highlighter.getDoms(id) ?? []) as HTMLElement[];
      } catch {}
      if (doms.length > 0 && compactText(paintedTextOf(doms)) === compactText(annotation.originalText)) {
        const source = { id, startMeta: annotation.startMeta, endMeta: annotation.endMeta, text: annotation.originalText };
        pendingSourceRef.current = source;
        setCommentPopover({
          anchorEl: doms[0],
          contextText: source.text.slice(0, 80),
          selectedText: source.text,
          initialText: words,
          source,
          draftKey: commentDraftTargetKey(source, source.text),
          blockIds: selectionBlockIds(highlighter, source),
          ...withStartOffset(selectionSourceOffset(highlighter, source)),
        });
        return;
      }
      if (doms.length > 0) {
        try { highlighter.remove(id); } catch {}
      }
    }
    const range = findTextInDOM(annotation.originalText, annotation.blockId || undefined);
    if (!range) {
      onMissing?.();
      return;
    }
    reopenTextRef.current = words;
    reopenOpenedRef.current = false;
    try {
      highlightRange(range, 'comment');
    } finally {
      reopenTextRef.current = null;
    }
    if (!reopenOpenedRef.current) onMissing?.();
    reopenOpenedRef.current = false;
  };
  const reopenComment = useCallback((annotation: Annotation, onMissing?: () => void): boolean => {
    if (!enabled) return false;
    if (!highlighterRef.current || !containerRef.current) {
      reopenQueueRef.current.push({ annotation, onMissing });
      return true;
    }
    reopenNowRef.current(annotation, onMissing);
    return true;
  }, [containerRef, enabled]);

  // --- The comment being written, read without touching it (ViewerHandle.peekComment) ---
  const buildAnnotationRef = useRef(buildAnnotationFromSource);
  buildAnnotationRef.current = buildAnnotationFromSource;
  const peekComment = useCallback((): Annotation | null => {
    const open = commentPopoverRef.current;
    const highlighter = highlighterRef.current;
    if (!open?.source || !highlighter || isMathAnnotationSource(open.source)) return null;
    try {
      return buildAnnotationRef.current(highlighter, open.source, AnnotationType.COMMENT, '');
    } catch {
      return null;
    }
  }, []);

  // --- The composer handed to the host (onHostDraft) ---
  // The toolbar and composer states still drive everything here; the host is
  // told about them instead of seeing them drawn. A math source has no id of
  // its own until it is committed, so its draft id is minted once per source.
  const onHostDraftRef = useRef(onHostDraft);
  onHostDraftRef.current = onHostDraft;
  const hostDraftIdsRef = useRef(new WeakMap<object, string>());
  const hostDraftOn = onHostDraft !== undefined;
  useEffect(() => {
    const report = onHostDraftRef.current;
    if (!report) return;
    const open = commentPopover ?? toolbarState;
    const source = open?.source;
    const highlighter = highlighterRef.current;
    if (!source || !highlighter) {
      report(null);
      return;
    }
    let annotation: Annotation | null;
    if (isMathAnnotationSource(source)) {
      let id = hostDraftIdsRef.current.get(source);
      if (!id) {
        id = annotationId();
        hostDraftIdsRef.current.set(source, id);
      }
      annotation = {
        id,
        blockId: source.blockId,
        startOffset: 0,
        endOffset: source.text.length,
        type: AnnotationType.COMMENT,
        text: '',
        originalText: source.text,
        createdA: Date.now(),
        author: getIdentity(),
      };
    } else {
      annotation = buildAnnotationFromSource(highlighter, source, AnnotationType.COMMENT, '');
    }
    if (!annotation) {
      report(null);
      return;
    }
    report({
      annotation,
      intent: commentPopover ? 'compose' : 'selection',
      cancel: () => {
        // A newer selection owns the pending state now: leave it alone.
        if (pendingSourceRef.current !== source) return;
        if (!isMathAnnotationSource(source)) highlighterRef.current?.remove(source.id);
        clearPendingSelection();
        setToolbarState(null);
        setCommentPopover(null);
        window.getSelection()?.removeAllRanges();
      },
    });
    // buildAnnotationFromSource reads refs only; the states are the inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentPopover, toolbarState, hostDraftOn, clearPendingSelection]);

  // The touch offer's toolbar: its buttons take the selection, then do what
  // they do on a painted one (a painted selection's handlers read the toolbar
  // state of a render that has not happened yet, so they are not called here).
  const touchSelectionOffer: TouchSelectionOffer | null = touchOffer && {
    ...touchOffer,
    mode,
    onAnnotate: (type) => { takeTouchSelectionOffer(type === AnnotationType.DELETION ? 'redline' : 'comment'); },
    onRequestComment: (initialChar) => {
      if (!takeTouchSelectionOffer('comment') || !initialChar) return;
      setCommentPopover((open) => (open ? { ...open, initialText: initialChar } : open));
    },
    onQuickLabel: (label) => {
      const highlighter = highlighterRef.current;
      const before = pendingSourceRef.current;
      if (!highlighter || !takeTouchSelectionOffer('selection')) return;
      const source = pendingSourceRef.current;
      // Nothing was made of the selection (a blank quote): there is nothing to label.
      if (!source || source === before) return;
      createAnnotationFromSource(
        highlighter, source, AnnotationType.COMMENT,
        `${label.emoji} ${label.text}`, undefined, true, label.tip,
      );
      clearPendingSelection();
      setToolbarState(null);
      window.getSelection()?.removeAllRanges();
    },
    onClose: hideTouchOffer,
  };

  return {
    highlighterRef,
    toolbarState,
    commentPopover,
    quickLabelPicker,
    handleAnnotate,
    handleQuickLabel,
    handleToolbarClose,
    handleRequestComment,
    handleCommentSubmit,
    handleCommentClose,
    handleFloatingQuickLabel,
    handleQuickLabelPickerDismiss,
    highlightRange,
    highlightMathElement,
    removeHighlight,
    clearAllHighlights,
    applyAnnotations: applyAnnotationsInternal,
    takeSelection,
    touchSelectionOffer,
    commentDrafts,
    reopenCommentDraft,
    reopenComment,
    peekComment,
  };
}
