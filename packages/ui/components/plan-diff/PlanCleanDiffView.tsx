/**
 * PlanCleanDiffView — Rendered/clean diff mode
 *
 * Shows the new plan content rendered as markdown, with colored left borders
 * indicating what changed. Annotation uses block-level hover (like code block
 * hover in Viewer) — no text selection, no web-highlighter.
 */

import React, { useEffect, useRef, useState, useCallback, createContext, useContext, useMemo } from "react";
import { parseMarkdownToBlocks, computeListIndices } from "../../utils/parser";
import { applyHighlight, codeBlockClassName, codeBlockStyle, ensureHighlight, highlightToRuns, type HighlightRun } from "../../utils/codeHighlight";
import { chunkSegments, codeSegmentsToHtml, wordDiffSegments } from "../../utils/codeDiffSegments";
import { useFenceTheme } from "../../hooks/useFenceTheme";
import { ListItemBody } from "../ListItemBody";
import { SourceLikeInlineContext } from "../InlineMarkdown";
import { BlockquoteBlock, BLOCKQUOTE_CLASS_NAME } from "../blocks/BlockquoteBlock";
import { MathBlock } from "../blocks/MathBlock";
import { parseTableContent } from "../blocks/TableBlock";
import { normalizeMathTex, renderMathToHtml } from "../../utils/math";
import { useMathRenderer } from "../../hooks/useMathRenderer";
import type { Block, Annotation, EditorMode, ImageAttachment } from "../../types";
import { AnnotationType } from "../../types";
import {
  computeCodeInlineDiff,
  foldUnchangedPlanDiff,
  type PlanDiffBlock,
  type PlanDiffBlockParser,
  type PlanDiffFold,
  type InlineDiffToken,
  type InlineDiffWrap,
} from "../../utils/planDiffEngine";
import type { QuickLabel } from "../../utils/quickLabels";
import { AnnotationToolbar } from "../AnnotationToolbar";
import { CommentPopover } from "../CommentPopover";
import { FloatingQuickLabelPicker } from "../FloatingQuickLabelPicker";
import { getIdentity } from "../../utils/identity";
import { UNAVAILABLE_IMAGE_CLASS, useImageResolver } from "../ImageResolverContext";
import { getImageSrc } from "../ImageThumbnail";
import { isMermaidLanguage } from "../diagramLanguages";
import { useLocalLinkMatch, useLocalLinkResolver } from "../LocalLinkContext";
import { useHighlightCopy } from "../../utils/highlightCopy";
import { inlineScan } from "../../utils/inlineScan";
import { splitLinkDestination } from "../../utils/linkDestination";

/**
 * Which version a rendered chunk comes from: 'old' for a removed block and
 * the old half of a modified block, 'new' for everything else.
 */
export type PlanDiffSide = "old" | "new";

/** Host renderer for one parsed markdown block (see `renderBlock`). */
export type PlanDiffBlockRenderer = (
  block: Block,
  orderedIndex: number | null,
  side: PlanDiffSide,
) => React.ReactNode;

/** Provided only when a host passes `renderBlock`; absent, chunks render as always. */
const RenderBlockContext = createContext<PlanDiffBlockRenderer | null>(null);

/** A config or data file diffed as its own text: see `codeDocument`. */
export interface PlanDiffCodeDocument {
  /** Shiki grammar for the chunks, or undefined for plain monospace text. */
  language?: string;
}

/** Provided only when a host passes `codeDocument`; absent, chunks parse as markdown. */
const CodeDocumentContext = createContext<PlanDiffCodeDocument | null>(null);

/** Block parser for diff chunks (defaults to markdown). */
const ParseBlocksContext = createContext<PlanDiffBlockParser>(parseMarkdownToBlocks);

const ImageBaseDirContext = createContext<string | undefined>(undefined);

/**
 * Draws an unchanged mermaid fence in the Rendered mode (PlanDiffViewer gives
 * it). Absent, the fence shows as code: code review's page must not reach a
 * diagram engine (tests/entry-assets.test.ts).
 */
export const PlanDiffDiagramContext = createContext<((block: Block) => React.ReactNode) | null>(null);

interface PlanCleanDiffViewProps {
  blocks: PlanDiffBlock[];
  annotations?: Annotation[];
  onAddAnnotation?: (ann: Annotation) => void;
  onSelectAnnotation?: (id: string | null) => void;
  selectedAnnotationId?: string | null;
  mode?: EditorMode;
  /**
   * When true (default), modified blocks that passed the qualification gate
   * render with inline word-level highlights. When false, every modified
   * block falls back to the stacked old-struck / new-green layout — the
   * "Classic" diff view exposed in the mode switcher.
   */
  wordLevel?: boolean;
  /**
   * Optional: render each parsed markdown block (headings, paragraphs, code,
   * tables, …) with the host's renderer instead of the view's built-in
   * simple one. Not used for inline word-level modified blocks. Absent, the
   * view renders exactly as before.
   */
  renderBlock?: PlanDiffBlockRenderer;
  /**
   * Optional: a left gutter on every block naming its source lines
   * ("11–12", "old 15–16"; a modified block shows both). Needs the line
   * ranges `computePlanDiff` fills. Absent, no gutter.
   */
  lineGutter?: boolean;
  /**
   * Optional: fold long runs of unchanged sections behind a "N unchanged
   * sections" row that expands in place (see `foldUnchangedPlanDiff`).
   */
  foldUnchanged?: boolean;
  /**
   * Optional: classes for unchanged blocks, replacing the default dimming
   * (`opacity-60 hover:opacity-100 transition-opacity`).
   */
  unchangedClassName?: string;
  /**
   * Optional: the document is a config or data file (`renderAs: "code"`).
   * Every chunk renders as its own monospace text in `language` instead of
   * being parsed as markdown, so a `#` comment stays a comment, and a
   * modified block word-diffs the raw text. `renderBlock` is not used.
   * Absent, the view renders exactly as before.
   */
  codeDocument?: PlanDiffCodeDocument;
  /**
   * Optional: block parser for chunks and unchanged-section folding (defaults
   * to `parseMarkdownToBlocks`). Used for LaTeX / AsciiDoc rendered diffs.
   */
  parseBlocks?: PlanDiffBlockParser;
  /** The document's folder, for a relative image path (as Viewer's `imageBaseDir`). */
  imageBaseDir?: string;
}

const DEFAULT_UNCHANGED_CLASS = "opacity-60 hover:opacity-100 transition-opacity";

/**
 * The strike on a removed block. A config file's chunks strike their own text
 * instead (see `chunkSegments`), so a removed line's indentation stays unstruck.
 */
const STRIKE_CLASS = "line-through decoration-destructive/30";

/**
 * The diff is a view of the source: `[^1]`, character references and bare
 * `www.` / e-mail addresses stay as written in every block it draws (its own
 * inline renderer, the shared quote and list pieces, a host's `renderBlock`).
 */
export const PlanCleanDiffView: React.FC<PlanCleanDiffViewProps> = (props) => (
  <SourceLikeInlineContext.Provider value={true}>
    <ImageBaseDirContext.Provider value={props.imageBaseDir}>
      <PlanCleanDiffViewBody {...props} />
    </ImageBaseDirContext.Provider>
  </SourceLikeInlineContext.Provider>
);

const PlanCleanDiffViewBody: React.FC<PlanCleanDiffViewProps> = ({
  blocks,
  annotations = [],
  onAddAnnotation,
  selectedAnnotationId = null,
  mode = "selection",
  wordLevel = true,
  renderBlock,
  lineGutter = false,
  foldUnchanged = false,
  unchangedClassName,
  codeDocument,
  parseBlocks,
}) => {
  const modeRef = useRef<EditorMode>(mode);
  const onAddAnnotationRef = useRef(onAddAnnotation);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [hoveredBlock, setHoveredBlock] = useState<{
    element: HTMLElement;
    block: PlanDiffBlock;
    index: number;
    diffContext: Annotation['diffContext'];
  } | null>(null);
  const [isExiting, setIsExiting] = useState(false);

  const [commentPopover, setCommentPopover] = useState<{
    anchorEl: HTMLElement;
    contextText: string;
    initialText?: string;
    block: PlanDiffBlock;
    index: number;
    diffContext: Annotation['diffContext'];
    /** The words dragged over when the composer opened: Ctrl+C copies them. */
    selectedWords?: string;
  } | null>(null);

  // A click on a block opens its composer, whose textarea then takes the
  // focus and with it the person's selection, so Ctrl+C would copy nothing.
  // Keep the words they dragged over inside that block.
  useHighlightCopy(commentPopover?.selectedWords);

  const [quickLabelPicker, setQuickLabelPicker] = useState<{
    anchorEl: HTMLElement;
    block: PlanDiffBlock;
    index: number;
    diffContext: Annotation['diffContext'];
  } | null>(null);

  useEffect(() => { modeRef.current = mode; }, [mode]);
  useEffect(() => { onAddAnnotationRef.current = onAddAnnotation; }, [onAddAnnotation]);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    };
  }, []);

  // Scroll to selected annotation's diff block
  // Only depends on selectedAnnotationId — annotations ref is read but not a trigger
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;

  useEffect(() => {
    if (!selectedAnnotationId) return;

    const ann = annotationsRef.current.find(a => a.id === selectedAnnotationId);
    if (!ann?.blockId?.startsWith('diff-block-')) return;

    const idx = ann.blockId.replace('diff-block-', '');
    const el = document.querySelector(`[data-diff-block-index="${idx}"]`);
    if (!el) return;

    el.classList.add('annotation-highlight', 'focused');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });

    const timer = setTimeout(() => {
      el.classList.remove('annotation-highlight', 'focused');
    }, 2000);
    return () => clearTimeout(timer);
  }, [selectedAnnotationId]);

  // Build set of annotated block IDs for highlight rings
  const annotatedBlockIds = React.useMemo(() => {
    const set = new Set<string>();
    annotations.forEach(ann => {
      if (ann.diffContext && ann.blockId) {
        set.add(ann.blockId);
      }
    });
    return set;
  }, [annotations]);

  /**
   * Resolve content for a diff block section (handles modified blocks with
   * old/new sides). For inline-diff modified blocks — one clickable target
   * with diffContext 'modified' — we capture BOTH sides in git-diff shape
   * so comments about a struck-through deleted word preserve that word in
   * the exported feedback, instead of sending only the new content.
   */
  const getBlockContent = useCallback((block: PlanDiffBlock, diffContext: Annotation['diffContext']) => {
    if (block.type === 'modified') {
      if (diffContext === 'removed') return block.oldContent || block.content;
      if (
        diffContext === 'modified' &&
        block.oldContent &&
        block.oldContent !== block.content
      ) {
        return `- ${block.oldContent.trimEnd()}\n+ ${block.content.trimEnd()}`;
      }
    }
    return block.content;
  }, []);

  const createDiffAnnotation = useCallback((
    block: PlanDiffBlock,
    index: number,
    diffContext: Annotation['diffContext'],
    type: AnnotationType,
    text?: string,
    images?: ImageAttachment[],
    isQuickLabel?: boolean,
    quickLabelTip?: string,
  ) => {
    const content = getBlockContent(block, diffContext);
    const now = Date.now();

    const newAnnotation: Annotation = {
      id: `diff-${now}-${index}`,
      blockId: `diff-block-${index}`,
      startOffset: 0,
      endOffset: content.length,
      type,
      text,
      originalText: content,
      createdA: now,
      author: getIdentity(),
      images,
      diffContext,
      ...(isQuickLabel ? { isQuickLabel: true } : {}),
      ...(quickLabelTip ? { quickLabelTip } : {}),
    };

    onAddAnnotationRef.current?.(newAnnotation);
  }, [getBlockContent]);

  // Hover handlers
  const handleHover = useCallback((element: HTMLElement, block: PlanDiffBlock, index: number, diffContext: Annotation['diffContext']) => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    setIsExiting(false);
    if (!commentPopover && !quickLabelPicker) {
      setHoveredBlock({ element, block, index, diffContext });
    }
  }, [commentPopover, quickLabelPicker]);

  const handleLeave = useCallback(() => {
    hoverTimeoutRef.current = setTimeout(() => {
      setIsExiting(true);
      exitTimerRef.current = setTimeout(() => {
        setHoveredBlock(null);
        setIsExiting(false);
        exitTimerRef.current = null;
      }, 150);
    }, 100);
  }, []);

  // Toolbar handlers
  const handleAnnotate = (type: AnnotationType) => {
    if (!hoveredBlock) return;
    createDiffAnnotation(hoveredBlock.block, hoveredBlock.index, hoveredBlock.diffContext, type);
    setHoveredBlock(null);
    setIsExiting(false);
  };

  const handleQuickLabel = (label: QuickLabel) => {
    if (!hoveredBlock) return;
    createDiffAnnotation(
      hoveredBlock.block, hoveredBlock.index, hoveredBlock.diffContext,
      AnnotationType.COMMENT, `${label.emoji} ${label.text}`, undefined, true, label.tip
    );
    setHoveredBlock(null);
    setIsExiting(false);
  };

  const handleToolbarClose = () => {
    setHoveredBlock(null);
    setIsExiting(false);
  };

  const handleRequestComment = (initialChar?: string) => {
    if (!hoveredBlock) return;
    const content = getBlockContent(hoveredBlock.block, hoveredBlock.diffContext);
    setCommentPopover({
      anchorEl: hoveredBlock.element,
      contextText: content.slice(0, 80),
      initialText: initialChar,
      block: hoveredBlock.block,
      index: hoveredBlock.index,
      diffContext: hoveredBlock.diffContext,
      selectedWords: selectedWordsIn(hoveredBlock.element),
    });
    setHoveredBlock(null);
  };

  const handleCommentSubmit = (text: string, images?: ImageAttachment[]) => {
    if (!commentPopover) return;
    createDiffAnnotation(
      commentPopover.block, commentPopover.index, commentPopover.diffContext,
      AnnotationType.COMMENT, text, images
    );
    setCommentPopover(null);
  };

  const handleCommentClose = useCallback(() => {
    setCommentPopover(null);
  }, []);

  const handleFloatingQuickLabel = useCallback((label: QuickLabel) => {
    if (!quickLabelPicker) return;
    createDiffAnnotation(
      quickLabelPicker.block, quickLabelPicker.index, quickLabelPicker.diffContext,
      AnnotationType.COMMENT, `${label.emoji} ${label.text}`, undefined, true, label.tip
    );
    setQuickLabelPicker(null);
  }, [quickLabelPicker, createDiffAnnotation]);

  const handleQuickLabelPickerDismiss = useCallback(() => {
    setQuickLabelPicker(null);
  }, []);

  // Mode-aware click on hovered block
  const handleBlockClick = useCallback((block: PlanDiffBlock, index: number, element: HTMLElement, diffContext: Annotation['diffContext']) => {
    if (modeRef.current === 'redline') {
      createDiffAnnotation(block, index, diffContext, AnnotationType.DELETION);
    } else if (modeRef.current === 'quickLabel') {
      setQuickLabelPicker({ anchorEl: element, block, index, diffContext });
    } else {
      // selection or comment → open the comment popover directly on click
      const content = getBlockContent(block, diffContext);
      setCommentPopover({
        anchorEl: element,
        contextText: content.slice(0, 80),
        block,
        index,
        diffContext,
        selectedWords: selectedWordsIn(element),
      });
    }
  }, [createDiffAnnotation, getBlockContent]);

  // Check if a block index has been annotated (for highlight ring)
  const isBlockAnnotated = (index: number) => annotatedBlockIds.has(`diff-block-${index}`);

  // Fold state per fold key (expanded folds render their pieces in place).
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = useCallback((key: string) => {
    setExpandedFolds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const segments = useMemo(
    () => (foldUnchanged ? foldUnchangedPlanDiff(blocks, { parseBlocks }) : null),
    [blocks, foldUnchanged, parseBlocks],
  );

  const renderDiffBlock = (block: PlanDiffBlock, index: number, key: React.Key) => {
    const rendered = (
      <DiffBlockRenderer
        key={lineGutter ? undefined : key}
        block={block}
        index={index}
        hoveredIndex={hoveredBlock?.index ?? null}
        hoveredDiffContext={hoveredBlock?.diffContext}
        isBlockAnnotated={isBlockAnnotated}
        wordLevel={wordLevel}
        unchangedClassName={unchangedClassName}
        onHover={onAddAnnotation ? (el, diffContext) => handleHover(el, block, index, diffContext) : undefined}
        onLeave={onAddAnnotation ? handleLeave : undefined}
        onClick={onAddAnnotation ? (el, diffContext) => handleBlockClick(block, index, el, diffContext) : undefined}
      />
    );
    if (!lineGutter) return rendered;
    return (
      <GutterRow key={key} labels={blockGutterLabels(block)}>
        {rendered}
      </GutterRow>
    );
  };

  const renderFold = (fold: PlanDiffFold, index: number) => {
    const expanded = expandedFolds.has(fold.key);
    const noun = fold.sectionCount === 1 ? "section" : "sections";
    const row = expanded ? (
      <button
        type="button"
        data-plan-diff-fold=""
        aria-expanded
        onClick={() => toggleFold(fold.key)}
        className="annotation-exclude flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      >
        <FoldChevron expanded />
        Hide {fold.sectionCount} unchanged {noun}
      </button>
    ) : (
      <button
        type="button"
        data-plan-diff-fold=""
        aria-expanded={false}
        onClick={() => toggleFold(fold.key)}
        className="annotation-exclude flex w-full min-w-0 items-center gap-2 rounded-md bg-muted/40 px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      >
        <FoldChevron expanded={false} />
        <span className="flex-none">{fold.sectionCount} unchanged {noun}</span>
        {fold.headings.length > 0 && (
          <span className="min-w-0 truncate text-muted-foreground/70">
            · {fold.headings.join(" · ")}
          </span>
        )}
        <span className="ml-auto flex-none pl-2">Show</span>
      </button>
    );
    return (
      <React.Fragment key={fold.key}>
        {lineGutter ? (
          <GutterRow labels={expanded ? [] : [rangeLabel(fold.newStart, fold.newEnd) ?? ""]}>{row}</GutterRow>
        ) : (
          row
        )}
        {expanded && fold.pieces.map((piece, i) => renderDiffBlock(piece, index, `${fold.key}-${i}`))}
      </React.Fragment>
    );
  };

  const body = segments
    ? segments.map((segment, i) =>
        segment.kind === "fold"
          ? renderFold(segment, i)
          : renderDiffBlock(segment.block, segment.index, `seg-${i}`),
      )
    : blocks.map((block, index) => renderDiffBlock(block, index, index));

  const activeParseBlocks = parseBlocks ?? parseMarkdownToBlocks;

  return (
    <div className="space-y-1">
      <ParseBlocksContext.Provider value={activeParseBlocks}>
        {codeDocument ? (
          <CodeDocumentContext.Provider value={codeDocument}>{body}</CodeDocumentContext.Provider>
        ) : renderBlock ? (
          <RenderBlockContext.Provider value={renderBlock}>{body}</RenderBlockContext.Provider>
        ) : (
          body
        )}
      </ParseBlocksContext.Provider>

      {/* Block hover toolbar (selection mode) */}
      {hoveredBlock && !commentPopover && !quickLabelPicker && (
        <AnnotationToolbar
          element={hoveredBlock.element}
          positionMode="top-right"
          onAnnotate={handleAnnotate}
          onClose={handleToolbarClose}
          onRequestComment={handleRequestComment}
          onQuickLabel={handleQuickLabel}
          isExiting={isExiting}
          onMouseEnter={() => {
            if (hoverTimeoutRef.current) {
              clearTimeout(hoverTimeoutRef.current);
              hoverTimeoutRef.current = null;
            }
            setIsExiting(false);
          }}
          onMouseLeave={handleLeave}
        />
      )}

      {/* Comment popover */}
      {commentPopover && (
        <CommentPopover
          anchorEl={commentPopover.anchorEl}
          contextText={commentPopover.contextText}
          isGlobal={false}
          initialText={commentPopover.initialText}
          draftKey={`plan-diff:${commentPopover.index}:${commentPopover.diffContext}:${commentPopover.contextText}`}
          onSubmit={handleCommentSubmit}
          onClose={handleCommentClose}
          skillReferences
        />
      )}

      {/* Quick label picker */}
      {quickLabelPicker && (
        <FloatingQuickLabelPicker
          anchorEl={quickLabelPicker.anchorEl}
          onSelect={handleFloatingQuickLabel}
          onDismiss={handleQuickLabelPickerDismiss}
        />
      )}
    </div>
  );
};

// --- Line gutter + fold row (optional seams) ---

/** The words the person has selected inside `element`, for Ctrl+C once its
 *  composer has the focus; undefined when the selection is elsewhere or empty. */
function selectedWordsIn(element: HTMLElement): string | undefined {
  const live = window.getSelection();
  if (!live || live.isCollapsed || live.rangeCount === 0) return undefined;
  if (!element.contains(live.getRangeAt(0).commonAncestorContainer)) return undefined;
  const text = live.toString();
  return text.trim() ? text : undefined;
}

/** "11–12", or "14" for one line; null when the side has no lines. */
function rangeLabel(start?: number, end?: number): string | null {
  if (start === undefined) return null;
  return end !== undefined && end !== start ? `${start}–${end}` : `${start}`;
}

/** The gutter lines for one rendered diff block. */
function blockGutterLabels(block: PlanDiffBlock): string[] {
  const newLabel = rangeLabel(block.newStart, block.newEnd);
  const oldLabel = rangeLabel(block.oldStart, block.oldEnd);
  switch (block.type) {
    case "removed":
      return oldLabel ? [`old ${oldLabel}`] : [];
    case "modified":
      return [newLabel, oldLabel ? `old ${oldLabel}` : null].filter((l): l is string => !!l);
    default:
      return newLabel ? [newLabel] : [];
  }
}

/** A block beside its source-line gutter. The gutter is never selectable or part of a quote. */
// Baseline alignment puts the label beside the first line of text, past a
// heading's top margin.
const GutterRow: React.FC<{ labels: string[]; children: React.ReactNode }> = ({ labels, children }) => (
  <div className="flex items-baseline gap-3">
    <div
      data-plan-diff-gutter=""
      aria-hidden="true"
      className="annotation-exclude w-[4.5rem] flex-none select-none text-right font-mono text-[11px] leading-4 tabular-nums text-muted-foreground/70"
    >
      {labels.map((label, i) => (
        <div key={i}>{label}</div>
      ))}
    </div>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);

const FoldChevron: React.FC<{ expanded: boolean }> = ({ expanded }) => (
  <svg
    aria-hidden="true"
    className={`h-3 w-3 flex-none transition-transform ${expanded ? "rotate-90" : ""}`}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.5}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M9 6l6 6-6 6" />
  </svg>
);

// --- DiffBlockRenderer with hover support ---

interface DiffBlockRendererProps {
  block: PlanDiffBlock;
  index: number;
  hoveredIndex: number | null;
  hoveredDiffContext?: Annotation['diffContext'];
  isBlockAnnotated: (index: number) => boolean;
  /** When false, force block-level fallback even if inlineTokens is populated. */
  wordLevel: boolean;
  /** Replaces the default unchanged-block dimming classes when set. */
  unchangedClassName?: string;
  onHover?: (element: HTMLElement, diffContext: Annotation['diffContext']) => void;
  onLeave?: () => void;
  onClick?: (element: HTMLElement, diffContext: Annotation['diffContext']) => void;
}

const DiffBlockRenderer: React.FC<DiffBlockRendererProps> = ({
  block, index, hoveredIndex, hoveredDiffContext, isBlockAnnotated, wordLevel, unchangedClassName, onHover, onLeave, onClick,
}) => {
  const codeDocument = useContext(CodeDocumentContext);
  const hoverProps = (diffContext: Annotation['diffContext']) => onHover ? {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => onHover(e.currentTarget, diffContext),
    onMouseLeave: () => onLeave?.(),
    onClick: onClick ? (e: React.MouseEvent<HTMLElement>) => onClick(e.currentTarget, diffContext) : undefined,
    style: { cursor: 'pointer' } as React.CSSProperties,
  } : {};

  const isHovered = (diffContext: Annotation['diffContext']) =>
    hoveredIndex === index && hoveredDiffContext === diffContext;

  const ringClass = (diffContext: Annotation['diffContext']) => {
    if (isHovered(diffContext)) return 'ring-1 ring-primary/30 rounded';
    if (isBlockAnnotated(index)) return 'ring-2 ring-accent rounded outline-offset-2';
    return '';
  };

  switch (block.type) {
    case "unchanged":
      return (
        <div
          className={`plan-diff-unchanged ${unchangedClassName ?? DEFAULT_UNCHANGED_CLASS}`}
          data-doc-text=""
          // A config file reads by its columns: line its unchanged chunks up
          // with the changed ones, which sit past a 3px border and 0.75rem.
          style={codeDocument ? { paddingLeft: "calc(3px + 0.75rem)" } : undefined}
        >
          <MarkdownChunk content={block.content} diagrams={wordLevel} />
        </div>
      );

    case "added":
      return (
        <div
          className={`plan-diff-added transition-shadow ${ringClass('added')}`}
          data-diff-block-index={index}
          {...hoverProps('added')}
        >
          <MarkdownChunk content={block.content} />
        </div>
      );

    case "removed":
      return (
        <div
          className={`plan-diff-removed ${codeDocument ? "" : `${STRIKE_CLASS} `}opacity-70 transition-shadow ${ringClass('removed')}`}
          data-diff-block-index={index}
          {...hoverProps('removed')}
        >
          <MarkdownChunk content={block.content} side="old" />
        </div>
      );

    case "modified": {
      // A config file word-diffs its raw text; the engine's tokens come from
      // the markdown parse, which drops a comment's `#` and reads `- ` as a list.
      const codeTokens = codeDocument && wordLevel ? computeCodeInlineDiff(block.oldContent ?? "", block.content) : null;
      if (codeDocument && codeTokens) {
        const { style: hoverStyle, ...hoverRest } = hoverProps('modified');
        return (
          <div
            data-diff-block-index={index}
            className={`plan-diff-modified transition-shadow ${ringClass('modified')}`}
            style={hoverStyle}
            {...hoverRest}
          >
            <CodeWordDiff
              oldText={block.oldContent ?? ""}
              newText={block.content}
              tokens={codeTokens}
              language={codeDocument.language}
            />
          </div>
        );
      }
      // When the engine populated inlineTokens, we render a single in-context
      // block with <ins>/<del> spans inside the structural wrapper. Falls
      // back to the stacked strike-through rendering when tokens are absent
      // (gate rejected: code/table/structural mismatch/inline-code hazard).
      if (!codeDocument && wordLevel && block.inlineTokens && block.inlineWrap) {
        return (
          <InlineModifiedBlock
            tokens={block.inlineTokens}
            wrap={block.inlineWrap}
            index={index}
            ringClass={ringClass('modified')}
            hoverProps={hoverProps('modified')}
          />
        );
      }
      return (
        <div data-diff-block-index={index}>
          <div
            className={`plan-diff-removed ${codeDocument ? "" : `${STRIKE_CLASS} `}opacity-60 transition-shadow ${ringClass('removed')}`}
            {...hoverProps('removed')}
          >
            <MarkdownChunk content={block.oldContent!} side="old" />
          </div>
          <div
            className={`plan-diff-added transition-shadow ${ringClass('modified')}`}
            {...hoverProps('modified')}
          >
            <MarkdownChunk content={block.content} />
          </div>
        </div>
      );
    }

    default:
      return null;
  }
};

// --- Shared block-rendering style helpers ---
// Kept as module-scope constants so InlineModifiedBlock and SimpleBlockRenderer
// share a single source of truth for heading/paragraph/list-item styling.

const HEADING_STYLE_BY_LEVEL: Record<number, string> = {
  1: "text-2xl font-bold mb-4 mt-6 first:mt-0 tracking-tight",
  2: "text-xl font-semibold mb-3 mt-8 text-foreground/90",
  3: "text-base font-semibold mb-2 mt-6 text-foreground/80",
};
const HEADING_STYLE_FALLBACK = "text-base font-semibold mb-2 mt-4";
const headingStyleFor = (level: number): string =>
  HEADING_STYLE_BY_LEVEL[level] || HEADING_STYLE_FALLBACK;

const PARAGRAPH_CLASS = "mb-4 leading-relaxed text-foreground/90 text-[15px]";
const LIST_ITEM_ROW_CLASS = "flex items-start gap-3 my-1.5";
const listItemIndentRem = (level: number): string => `${level * 1.25}rem`;
const listItemTextClass = (isCheckbox: boolean, checked?: boolean): string =>
  `text-sm leading-relaxed ${isCheckbox && checked ? "text-muted-foreground line-through" : "text-foreground/90"}`;

// --- Inline word-diff renderer for modified blocks ---

interface InlineModifiedBlockProps {
  tokens: InlineDiffToken[];
  wrap: InlineDiffWrap;
  index: number;
  ringClass: string;
  hoverProps: {
    onMouseEnter?: (e: React.MouseEvent<HTMLElement>) => void;
    onMouseLeave?: () => void;
    onClick?: (e: React.MouseEvent<HTMLElement>) => void;
    style?: React.CSSProperties;
  };
}

/**
 * Renders a 'modified' diff block in-context: one structural wrapper
 * (h1-h6, p, or list-item div) containing a single InlineMarkdown parse
 * over a unified string with <ins>/<del> tags wrapping changed tokens.
 * Preserves markdown AST context across token boundaries (bold pairs,
 * links) which per-token rendering would break.
 */
const InlineModifiedBlock: React.FC<InlineModifiedBlockProps> = ({
  tokens,
  wrap,
  index,
  ringClass,
  hoverProps,
}) => {
  const unified = tokens
    .map((t) => {
      if (t.type === "added") return `<ins>${t.value}</ins>`;
      if (t.type === "removed") return `<del>${t.value}</del>`;
      return t.value;
    })
    .join("");

  // Modified blocks rendered inline carry BOTH additions and deletions, so
  // their border/background uses the amber "modified" class — not the green
  // "added" one. Inline <ins>/<del> word highlights render on top unchanged.
  const wrapperBase = `plan-diff-modified transition-shadow ${ringClass}`;
  const { style: hoverStyle, ...hoverRest } = hoverProps;

  if (wrap.type === "heading") {
    const level = wrap.level || 1;
    const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
    return (
      <Tag
        data-diff-block-index={index}
        className={`${headingStyleFor(level)} ${wrapperBase}`}
        style={hoverStyle}
        {...hoverRest}
      >
        <InlineMarkdown text={unified} />
      </Tag>
    );
  }

  if (wrap.type === "list-item") {
    const listLevel = wrap.listLevel || 0;
    const isCheckbox = wrap.checked !== undefined;
    return (
      <div
        data-diff-block-index={index}
        className={`${LIST_ITEM_ROW_CLASS} ${wrapperBase}`}
        style={{ marginLeft: listItemIndentRem(listLevel), ...hoverStyle }}
        {...hoverRest}
      >
        <ListItemBody
          level={listLevel}
          ordered={wrap.ordered}
          orderedIndex={wrap.orderedStart ?? 1}
          checked={wrap.checked}
          textClassName={listItemTextClass(isCheckbox, wrap.checked)}
          content={unified}
          renderInline={(text) => <InlineMarkdown text={text} />}
        />
      </div>
    );
  }

  // paragraph
  return (
    <p
      data-diff-block-index={index}
      className={`${PARAGRAPH_CLASS} ${wrapperBase}`}
      style={hoverStyle}
      {...hoverRest}
    >
      <InlineMarkdown text={unified} />
    </p>
  );
};

// --- Rendering components (unchanged from main) ---

/**
 * One chunk of a config or data file: its own lines in monospace, highlighted
 * in the file's language. Chunks sit flush so the diff reads as one file; the
 * `pn-code` fence styling (padding, its own background) would box each one.
 */
const CODE_CHUNK_CLASS = "font-mono text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] px-2 py-0.5 m-0 bg-transparent";

/** A chunk ends with its last line's newline, which is not another line. */
const chunkText = (content: string) => content.replace(/\n$/, "");

/**
 * Shiki's runs for `text` in `language`, or null while the grammar attaches
 * (the chunk shows plain, then re-renders once it is ready) or without one.
 */
function useHighlightRuns(text: string, language: string | undefined): HighlightRun[] | null {
  const fenceTheme = useFenceTheme();
  const [attached, setAttached] = useState(0);
  const runs = useMemo(
    () => (language ? highlightToRuns(text, language, fenceTheme) : null),
    // `attached` re-reads the runs once ensureHighlight below lands.
    [text, language, fenceTheme, attached],
  );
  const waiting = Boolean(language) && runs === null;
  useEffect(() => {
    if (!waiting || !language) return;
    let live = true;
    void ensureHighlight(language, fenceTheme).then((ok) => {
      if (ok && live) setAttached((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, [waiting, language, fenceTheme]);
  return runs;
}

const CodeChunk: React.FC<{ content: string; language?: string; side: PlanDiffSide }> = ({ content, language, side }) => {
  const text = chunkText(content);
  const runs = useHighlightRuns(text, language);
  const html = useMemo(() => codeSegmentsToHtml(chunkSegments(text, runs, side === "old")), [text, runs, side]);
  return (
    <pre className={CODE_CHUNK_CLASS} data-plan-diff-code="">
      <code
        className={`font-mono${language ? ` language-${language}` : ""}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </pre>
  );
};

/** A modified block's word diff, each side's words in that side's colours. */
const CodeWordDiff: React.FC<{
  oldText: string;
  newText: string;
  tokens: InlineDiffToken[];
  language?: string;
}> = ({ oldText, newText, tokens, language }) => {
  const oldPlain = chunkText(oldText);
  const newPlain = chunkText(newText);
  const oldRuns = useHighlightRuns(oldPlain, language);
  const newRuns = useHighlightRuns(newPlain, language);
  const html = useMemo(
    () => codeSegmentsToHtml(wordDiffSegments(oldPlain, newPlain, tokens, oldRuns, newRuns)),
    [oldPlain, newPlain, tokens, oldRuns, newRuns],
  );
  return (
    <pre className={CODE_CHUNK_CLASS} data-plan-diff-code="">
      <code
        className={`font-mono${language ? ` language-${language}` : ""}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </pre>
  );
};

/** `diagrams`: draw a mermaid fence as its diagram (an unchanged chunk in the Rendered mode). */
const MarkdownChunk: React.FC<{ content: string; side?: PlanDiffSide; diagrams?: boolean }> = ({ content, side = "new", diagrams = false }) => {
  const codeDocument = useContext(CodeDocumentContext);
  if (codeDocument) return <CodeChunk content={content} language={codeDocument.language} side={side} />;
  return <ParsedMarkdownChunk content={content} side={side} diagrams={diagrams} />;
};

const ParsedMarkdownChunk: React.FC<{ content: string; side: PlanDiffSide; diagrams: boolean }> = ({ content, side, diagrams }) => {
  const renderBlock = useContext(RenderBlockContext);
  const parseBlocks = useContext(ParseBlocksContext);
  const blocks = React.useMemo(
    () => parseBlocks(content),
    [parseBlocks, content]
  );
  // Compute ordered-list display indices across the entire chunk so every
  // list-item gets the right numeral even though we don't group here.
  // Non-list blocks pass through as `null` and act as streak-breaks — same
  // behavior as the main Viewer's per-group counter.
  const orderedIndices = React.useMemo(
    () => computeListIndices(blocks),
    [blocks]
  );

  if (renderBlock) {
    return (
      <>
        {blocks.map((block, i) => (
          <React.Fragment key={block.id}>{renderBlock(block, orderedIndices[i], side)}</React.Fragment>
        ))}
      </>
    );
  }

  return (
    <>
      {blocks.map((block, i) => (
        <SimpleBlockRenderer
          key={block.id}
          block={block}
          orderedIndex={orderedIndices[i]}
          diagrams={diagrams}
        />
      ))}
    </>
  );
};

const SimpleBlockRenderer: React.FC<{ block: Block; orderedIndex?: number | null; diagrams?: boolean }> = ({ block, orderedIndex, diagrams }) => {
  const drawDiagram = useContext(PlanDiffDiagramContext);
  switch (block.type) {
    case "heading": {
      const level = block.level || 1;
      const Tag = `h${level}` as keyof React.JSX.IntrinsicElements;
      return (
        <Tag className={headingStyleFor(level)}>
          <InlineMarkdown text={block.content} />
        </Tag>
      );
    }

    case "blockquote": {
      // The document's quote renderer, without a block id (the diff view
      // keeps none): a prose quote renders as it always has, and a quote
      // with a code fence, a list or a nested quote renders them inside one
      // quote. Alerts keep the plain quote look they have always had here.
      if (block.alertKind) {
        const paragraphs = block.content.split(/\n\n+/);
        return (
          <blockquote className={BLOCKQUOTE_CLASS_NAME} dir="auto">
            {paragraphs.map((para, i) => (
              <p key={i} className={i > 0 ? "mt-2" : ""}>
                <InlineMarkdown text={para} />
              </p>
            ))}
          </blockquote>
        );
      }
      return <BlockquoteBlock block={{ ...block, id: undefined as unknown as string }} />;
    }

    case "list-item": {
      const listLevel = block.level || 0;
      const isCheckbox = block.checked !== undefined;
      return (
        <div
          className={LIST_ITEM_ROW_CLASS}
          style={{ marginLeft: listItemIndentRem(listLevel) }}
        >
          <ListItemBody
            level={listLevel}
            ordered={block.ordered}
            orderedIndex={orderedIndex}
            checked={block.checked}
            textClassName={listItemTextClass(isCheckbox, block.checked)}
            content={block.content}
            renderInline={(text) => <InlineMarkdown text={text} />}
          />
        </div>
      );
    }

    case "code":
      if (diagrams && drawDiagram && isMermaidLanguage(block.language)) return <>{drawDiagram(block)}</>;
      return <SimpleCodeBlock block={block} />;

    case "hr":
      return <hr className="border-border/30 my-8" />;

    case "math":
      return <MathBlock block={block} />;

    case "table": {
      const { headers, rows } = parseTableContent(block.content);
      if (headers.length === 0) return null;
      return (
        <div className="my-4 overflow-x-auto">
          <table className="min-w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border">
                {headers.map((header, i) => (
                  <th key={i} className="px-3 py-2 text-left font-semibold text-foreground/90 bg-muted/30">
                    <InlineMarkdown text={header} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIdx) => (
                <tr key={rowIdx} className="border-b border-border/50">
                  {row.map((cell, cellIdx) => (
                    <td key={cellIdx} className="px-3 py-2 text-foreground/80">
                      <InlineMarkdown text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    default:
      return (
        <p className={PARAGRAPH_CLASS}>
          <InlineMarkdown text={block.content} />
        </p>
      );
  }
};

const SimpleCodeBlock: React.FC<{ block: Block }> = ({ block }) => {
  const codeRef = useRef<HTMLElement>(null);
  const fenceTheme = useFenceTheme();
  const codeStyle = useMemo(() => codeBlockStyle(block.content), [block.content]);

  useEffect(() => {
    if (codeRef.current) {
      codeRef.current.className = codeBlockClassName(block.language);
      // Language-less fences stay plain (#1212) — applyHighlight never guesses.
      applyHighlight(codeRef.current, block.content, block.language, fenceTheme);
    }
  }, [block.content, block.language, fenceTheme]);

  return (
    <div className="relative group my-5">
      <pre className="bg-muted/50 border border-border/30 rounded-lg overflow-x-auto">
        <code
          ref={codeRef}
          className={codeBlockClassName(block.language)}
          style={codeStyle}
        >
          {block.content}
        </code>
      </pre>
      {block.language && (
        <span className="absolute top-2 right-2 text-[9px] font-mono text-muted-foreground/50">
          {block.language}
        </span>
      )}
    </div>
  );
};

/**
 * Block dangerous link protocols (javascript:, data:, vbscript:, file:) from
 * rendering as clickable anchors in the diff view. Plan content is attacker-
 * influenced (Claude pulls from source comments, READMEs, fetched URLs), so
 * a malicious `[click me](javascript:...)` link embedded in a plan must not
 * render as a live <a>. Mirrors the same guard in Viewer.tsx; returns null
 * for blocked schemes so the caller can render the anchor text as plain
 * text instead of a clickable link.
 */
const DANGEROUS_PROTOCOL = /^\s*(javascript|data|vbscript|file)\s*:/i;
function sanitizeLinkUrl(url: string): string | null {
  if (DANGEROUS_PROTOCOL.test(url)) return null;
  return url;
}

const PlanDiffInlineMath: React.FC<{ tex: string }> = ({ tex }) => {
  const normalizedTex = normalizeMathTex(tex);
  const renderer = useMathRenderer();
  const html = useMemo(() => renderMathToHtml(normalizedTex, false, renderer), [normalizedTex, renderer]);

  if (html === null) {
    return (
      <span
        className="math-inline math-annotatable text-foreground"
        data-math-tex={normalizedTex}
        data-math-display="false"
        aria-label={normalizedTex}
      >
        {normalizedTex}
      </span>
    );
  }

  return (
    <span
      className="math-inline math-annotatable text-foreground"
      data-math-tex={normalizedTex}
      data-math-display="false"
      aria-label={normalizedTex}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

function canRenderSpacedDollarMath(tex: string): boolean {
  const trimmed = normalizeMathTex(tex);
  if (!trimmed) return false;
  if (!/^\s|\s$/.test(tex)) return true;
  if (/^\s/.test(tex) !== /\s$/.test(tex)) return false;
  return (
    /\\[a-zA-Z]+/.test(trimmed) ||
    /[=^_{}+\-*/<>|]/.test(trimmed) ||
    /^[a-zA-Z]$/.test(trimmed)
  );
}

const InlineMarkdown: React.FC<{ text: string }> = ({ text }) => {
  // A host's image and link rules (ImageResolverContext, LocalLinkContext and
  // LocalLinkMatchContext), as the document view applies them. With no
  // provider, every image and link renders exactly as before.
  const resolveImage = useImageResolver();
  const imageBaseDir = useContext(ImageBaseDirContext);
  const resolveLocalLink = useLocalLinkResolver();
  const matchLocalLink = useLocalLinkMatch();
  const parts: React.ReactNode[] = [];
  const scan = inlineScan(text);
  let remaining = text;
  let key = 0;
  let previousChar = "";

  while (remaining.length > 0) {
    // Plan-diff word markers: <ins>...</ins> and <del>...</del>. These are
    // emitted by PlanCleanDiffView's modified-block renderer when the
    // diff engine populates `inlineTokens`. Content is recursively parsed
    // so inline formatting inside a diff token (e.g., **bold** on an
    // added word) still renders.
    let match = remaining.match(/^<(ins|del)>([\s\S]+?)<\/\1>/);
    if (match) {
      const tag = match[1] as "ins" | "del";
      const className =
        (tag === "ins" ? "plan-diff-word-added" : "plan-diff-word-removed") +
        (/^\s*!\[[^\]]*\]\([^)]+\)\s*$/.test(match[2]) ? " plan-diff-word-image" : "");
      if (tag === "ins") {
        parts.push(
          <ins key={key++} className={className}>
            <InlineMarkdown text={match[2]} />
          </ins>
        );
      } else {
        parts.push(
          <del key={key++} className={className}>
            <InlineMarkdown text={match[2]} />
          </del>
        );
      }
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Inline math: \( ... \)
    if (remaining.startsWith('\\(')) {
      let end = -1;
      for (let i = 2; i < remaining.length - 1; i++) {
        if (remaining[i] === '\\' && remaining[i + 1] === ')') {
          if (i > 0 && remaining[i - 1] === '\\') continue;
          end = i;
          break;
        }
      }
      if (end > 1) {
        const tex = remaining.slice(2, end);
        if (tex.trim()) {
          parts.push(<PlanDiffInlineMath key={key++} tex={tex} />);
          remaining = remaining.slice(end + 2);
          previousChar = ')';
          continue;
        }
      }
    }

    // Backslash escaping: \. \* \_ \` \[ \~ \$ etc. — emit literal char, hide backslash
    match = remaining.match(/^\\([\\*_`\[\]~!.()\-#>+|{}&$])/);
    if (match) {
      parts.push(match[1]);
      remaining = remaining.slice(2);
      previousChar = match[1];
      continue;
    }

    // Inline math: $...$ — require non-space content and avoid $$ display fences.
    if (remaining.startsWith('$') && previousChar !== '$' && !remaining.startsWith('$$')) {
      let end = -1;
      for (let i = 1; i < remaining.length; i++) {
        if (remaining[i] === '\\') {
          i++;
          continue;
        }
        if (remaining[i] === '$') {
          end = i;
          break;
        }
      }
      if (end > 1) {
        const tex = remaining.slice(1, end);
        const afterClose = remaining[end + 1];
        const looksLikeMoney = /^\s*\d/.test(tex) && afterClose !== undefined && /\d/.test(afterClose);
        if (!looksLikeMoney && canRenderSpacedDollarMath(tex)) {
          parts.push(<PlanDiffInlineMath key={key++} tex={tex} />);
          remaining = remaining.slice(end + 1);
          previousChar = '$';
          continue;
        }
      }
    }

    // Bold: **text** ([\s\S]+? allows matching across hard line breaks)
    match = remaining.match(/^\*\*([\s\S]+?)\*\*/);
    if (match) {
      parts.push(
        <strong key={key++} className="font-semibold">
          <InlineMarkdown text={match[1]} />
        </strong>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Italic: *text* or _text_ (avoid intraword underscores). Asterisks pair
    // as in the plan (opening before a non-space, closing after one, never in
    // a code span), so globs (`build/*`) and products (`a * b`) stay literal.
    match = scan.asteriskItalic(text.length - remaining.length);
    if (match) {
      parts.push(<em key={key++}><InlineMarkdown text={match[1]} /></em>);
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    match = !/\w/.test(previousChar)
      ? remaining.match(/^_([^_\s](?:[\s\S]*?[^_\s])?)_(?!\w)/)
      : null;
    if (match) {
      parts.push(<em key={key++}><InlineMarkdown text={match[1]} /></em>);
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    match = remaining.match(/^`([^`]+)`/);
    if (match) {
      parts.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 rounded bg-muted text-sm font-mono"
        >
          {match[1]}
        </code>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Images resolve as the document view's do: a host resolver first
    // (a placeholder for `unavailable`), then the image URL seam.
    match = scan.image(text.length - remaining.length);
    if (match) {
      const { url, title } = splitLinkDestination(match[2]);
      const resolvedImage = resolveImage?.(url) ?? null;
      const src = resolvedImage?.kind === "src" ? resolvedImage.src
        : /^(https?:\/\/|data:|blob:)/i.test(url) ? url
        : getImageSrc(url, imageBaseDir);
      parts.push(
        resolvedImage?.kind === "unavailable" ? (
          <span key={key++} className={UNAVAILABLE_IMAGE_CLASS} title={resolvedImage.title} data-image-unavailable="">
            {match[1] || "Image"}
          </span>
        ) : (
          <img key={key++} src={src} alt={match[1]} title={title} width={resolvedImage?.width} className="max-w-full rounded my-2" loading="lazy" />
        ),
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Links as the document view reads them: brackets and the url's parentheses nest.
    const linkAt = text.length - remaining.length;
    const link = scan.link(linkAt);
    const linkText = link ? text.slice(linkAt + 1, link.textEnd) : "";
    const { url: linkUrl, title: linkTitle } = splitLinkDestination(link ? text.slice(link.textEnd + 2, link.urlEnd) : "");
    const isLink = link !== null && linkText !== "" && linkUrl !== "";
    const localLink = isLink && resolveLocalLink && matchLocalLink(linkUrl) ? resolveLocalLink(linkUrl) : null;
    if (isLink && localLink) {
      // A host's answer for this link: inert text with its tooltip, or a link
      // whose click the host handles (the browser never follows it).
      const label = <InlineMarkdown text={linkText} />;
      if (localLink.kind === "unavailable") {
        const inert = (
          <span className="text-muted-foreground underline decoration-dotted underline-offset-2" data-local-link="unavailable">
            {label}
          </span>
        );
        parts.push(
          localLink.wrap ? (
            <React.Fragment key={key++}>{localLink.wrap(inert)}</React.Fragment>
          ) : (
            <span key={key++} title={localLink.title}>{inert}</span>
          ),
        );
        if (localLink.after) parts.push(<React.Fragment key={key++}>{localLink.after}</React.Fragment>);
      } else {
        const anchor = (
          <a
            href={localLink.href ?? linkUrl}
            title={localLink.wrap ? undefined : localLink.title}
            onClick={(event) => {
              event.preventDefault();
              localLink.open();
            }}
            className="text-primary underline underline-offset-2 hover:text-primary/80"
          >
            {label}
          </a>
        );
        parts.push(<React.Fragment key={key++}>{localLink.wrap ? localLink.wrap(anchor) : anchor}</React.Fragment>);
      }
      remaining = text.slice(link.urlEnd + 1);
      previousChar = ")";
      continue;
    }
    if (isLink) {
      // Recursively parse the anchor text so <ins>/<del> diff tags (and
      // other inline markdown) inside the link render correctly instead of
      // showing up as literal HTML tag text. Sanitize the href: dangerous
      // schemes (javascript:, data:, vbscript:, file:) are rendered as
      // plain text instead of a live anchor to block XSS via plan content.
      const safeHref = sanitizeLinkUrl(linkUrl);
      if (safeHref === null) {
        parts.push(
          <span key={key++}>
            <InlineMarkdown text={linkText} />
          </span>
        );
      } else {
        parts.push(
          <a
            key={key++}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            title={linkTitle}
            className="text-primary underline underline-offset-2 hover:text-primary/80"
          >
            <InlineMarkdown text={linkText} />
          </a>
        );
      }
      remaining = text.slice(link.urlEnd + 1);
      previousChar = ")";
      continue;
    }

    // Hard line break: two+ trailing spaces + newline, or backslash + newline
    match = remaining.match(/ {2,}\n|\\\n/);
    if (match && match.index !== undefined) {
      const before = remaining.slice(0, match.index);
      if (before) {
        parts.push(<InlineMarkdown key={key++} text={before} />);
      }
      parts.push(<br key={key++} />);
      remaining = remaining.slice(match.index + match[0].length);
      previousChar = "\n";
      continue;
    }

    // Include '<' so the loop re-enters when an <ins>/<del> tag is next,
    // rather than swallowing it as plain text.
    const nextSpecial = remaining.slice(1).search(/[\*_`\[!<\\$]/);
    if (nextSpecial === -1) {
      parts.push(remaining);
      previousChar = remaining[remaining.length - 1] || previousChar;
      break;
    } else {
      const plainText = remaining.slice(0, nextSpecial + 1);
      parts.push(plainText);
      remaining = remaining.slice(nextSpecial + 1);
      previousChar = plainText[plainText.length - 1] || previousChar;
    }
  }

  return <>{parts}</>;
};
