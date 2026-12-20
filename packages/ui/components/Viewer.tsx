import { generateId } from '../utils/generateId';
import { countToolbarAction } from '../utils/usageCount';
import React, { useRef, useState, useEffect, useLayoutEffect, useMemo, forwardRef, useImperativeHandle, useCallback, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { collectDocumentImages, ImageLightbox, type LightboxImage, type LightboxRegionComments } from './ImageLightbox';
import { imageReferenceIndex, imageSourceLine, regionOf } from './ImageRegions';
import { AnnotationType, type Block, type Annotation, type EditorMode, type InputMethod, type ImageAttachment, type ActionsLabelMode, type HostDraft } from '../types';
import { applyHighlight, codeBlockClassName, onCodeHighlightSwap } from '../utils/codeHighlight';
import { paintCodeBlockMark } from '../utils/codeBlockMark';
import { documentOpenInLine } from '../utils/openInLine';
import { useFenceTheme } from '../hooks/useFenceTheme';
import { computeListIndices, extractFrontmatter, groupBlocks, selectionSourceLines, type Frontmatter, type FrontmatterValue } from '../utils/parser';
import { buildHeadingSlugMap } from '../utils/slugify';
import { copyTextToClipboard } from '../utils/clipboard';
import { setMarkdownSource } from '../utils/selectionMarkdown';
import { getRichCopyEnabled } from '../utils/richCopyPolicy';
import { BlockRenderer } from './BlockRenderer';
import { FootnoteList, FootnoteProvider, useFootnotes } from './footnotes/Footnotes';
import { sourceLineAttrs } from '../utils/sourceLineAttrs';
import { BELOW_TITLE_SLOT_MARKER } from '../utils/belowTitleSlot';
import { indexQuestionBlocks, isQuestionDirectiveKind, type IndexedQuestion, type ParsedQuestion, type QuestionAnswer } from '@plannotator/core/question-block';
import { diagramTargetText, type DiagramAnchor } from '@plannotator/core/diagram-anchor';
import type { QuestionAcceptBehavior, QuestionBlockProps } from './blocks/QuestionBlock';
import { resolveQuestionAnswers } from '../utils/questionAnswers';
import { CodeBlock } from './blocks/CodeBlock';
import { TableBlock } from './blocks/TableBlock';
import { TableToolbar } from './blocks/TableToolbar';
import { TablePopout } from './blocks/TablePopout';
import { useTablePopoutMarks } from './blocks/tablePopoutMarks';
import { CodePathValidationContext } from './CodePathValidationContext';
import { LocalLinkContext, type LocalLinkResolver } from './LocalLinkContext';
import { RefUserLinksContext } from './InlineMarkdown';
import { useValidatedCodePaths } from '../hooks/useValidatedCodePaths';
import { AnnotationToolbar } from './AnnotationToolbar';
import { TouchSelectionToolbar } from './TouchSelectionToolbar';
import { FloatingQuickLabelPicker } from './FloatingQuickLabelPicker';

/**
 * The diagram engine — the renderer slot, the canvas, the comment overlay,
 * the popout, and (through the viewer) CodeMirror — is loaded by the first
 * diagram fence in the document and by nothing else. A markdown document
 * with no diagram never reaches for it; a chunked host that statically
 * imports this Viewer pays none of it on a plain document read.
 *
 * The Suspense fallback is the SAME pending state the block itself shows
 * while its engine loads (`DiagramPending`), inside the same boxes, so the
 * source fence paints once and the two waits read as one.
 */
const MermaidBlock = lazy(async () => ({ default: (await import('./MermaidBlock')).MermaidBlock }));
const GraphvizBlock = lazy(async () => ({ default: (await import('./GraphvizBlock')).GraphvizBlock }));
/** A whole `.excalidraw` file, drawn only where a host registered its drawing (`utils/excalidraw`). */
const ExcalidrawBlock = lazy(async () => ({ default: (await import('./ExcalidrawBlock')).ExcalidrawBlock }));
/** ```html and ```svg fences drawn, for a host that opts in (`htmlEmbeds`); loaded only then. */
const HtmlEmbedBlock = lazy(async () => ({ default: (await import('./html-embed/HtmlEmbedBlock')).HtmlEmbedBlock }));
const SvgFenceBlock = lazy(async () => ({ default: (await import('./html-embed/SvgFenceBlock')).SvgFenceBlock }));
/**
 * Each lazy block sits in a `LazyBlockBoundary`: when its chunk cannot load,
 * the block shows its source and a Reload notice, and the document stays.
 */
const embedFallback = (block: Block) => (notice: React.ReactNode) => (
  <div className="my-5 [&>[data-block-id]]:my-0">
    {notice}
    <CodeBlock block={block} isHovered={false} />
  </div>
);

// Debug error boundary to catch silent toolbar crashes
class ToolbarErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('AnnotationToolbar crashed:', error); }
  render() {
    if (this.state.error) {
      return <div style={{ position: 'fixed', top: 10, left: 10, zIndex: 9999, background: 'red', color: 'white', padding: '8px 12px', borderRadius: 6, fontSize: 12 }}>
        Toolbar error: {this.state.error.message}
      </div>;
    }
    return this.props.children;
  }
}

import { CommentPopover, hasCommentDraft, type CommentAskAIHandler } from './CommentPopover';
import { TaterSittingSlot } from './TaterSpriteSlots';
import { AttachmentsButton } from './AttachmentsButton';
import { MessagesIcon } from './icons/MessagesIcon';
import { DiagramAnchorClaims, DiagramAnchorClaimsContext } from './diagram/anchorClaims';
import { DiagramBlockPending } from './diagram/DiagramPending';
import type { DiagramReopenRequest } from './diagram/reopen';
import { LazyBlockBoundary } from './LazyBlockBoundary';
import { NativeDiagramBlockContext } from './diagram/nativeDiagramEnabled';
import type { NativeDiagramFileReference } from './diagram/nativeDiagramDrawing';
import type { NativeDiagramBlockPartAction } from './diagram/NativeDiagramBlock';
import { nativeDiagramSpecId, type NativeDiagramFence } from './diagram/nativeDiagramSpecId';
import { isExcalidrawLanguage, isGraphvizLanguage, isMermaidLanguage, isNativeDiagramLanguage } from './diagramLanguages';
import { excalidrawDrawingsOn } from '../utils/excalidraw';
import { isHtmlEmbedLanguage, isSvgFenceLanguage } from './html-embed/languages';
import type { HtmlEmbedHost } from './html-embed/HtmlEmbedBlock';
import { QuestionFences } from './blocks/QuestionFences';
import { getIdentity } from '../utils/identity';
import { type QuickLabel } from '../utils/quickLabels';
import type { SelectionAction, SelectionActionContext } from '../utils/selectionActions';
import type { MentionSource } from '../utils/mentions';
import { DocBadges, type DocBadgesProps, type LinkedDocBadgeInfo } from './DocBadges';
import { legacyBadgesMaxWidth } from './docBadgesWidth';
import { PinpointOverlay } from './PinpointOverlay';
import { usePinpoint } from '../hooks/usePinpoint';
import { useClickWord } from '../hooks/useClickWord';
import { getClickAWord } from '../utils/clickAWordPolicy';
import { type AnnotationRestoreReport, type CommentDraftShelf } from '../hooks/useAnnotationHighlighter';
import { pickAnnotationHighlighter } from '../hooks/pickAnnotationHighlighter';
import { getVisibleCommentDrafts } from '../utils/commentCardPolicy';
import { shelveCommentDraft, shelvedCommentDrafts } from '../utils/commentDraftShelf';
import { CommentDraftBadges } from './CommentDraftBadges';
import { CommentDraftScopeContext } from '../utils/commentDraftScope';
import { useVimSelection } from '../hooks/useVimSelection';
import {
  getScrollViewportIntersectionRoot,
  getScrollViewportRect,
  getScrollViewportTop,
  scrollViewportTo,
  useScrollViewport,
} from '../hooks/useScrollViewport';
import { decodeAnchorHash } from '../utils/anchors';
import { VimModeOverlay } from './VimModeOverlay';
import { AnnotationToolstrip } from './AnnotationToolstrip';
import { globalCommentLabel, hasGlobalCommentLabel } from '../utils/globalCommentLabels';
import {
  resolveCompactHeaderGeometry,
  snapCompactHeaderWidth,
} from './compactHeaderLayout';

const asksQuestion = (block: Block): boolean => block.type === 'directive' && isQuestionDirectiveKind(block.directiveKind || 'note');

/** Typed controls required for Viewer's opt-in, in-flow annotation header. */
export interface ViewerAnnotationHeaderConfig {
  /** Persist and apply a Select or Pinpoint input-method change. */
  readonly onInputMethodChange: (method: InputMethod) => void;
  /** Persist and apply an annotation-mode change. */
  readonly onModeChange: (mode: EditorMode) => void;
  /** Omit Quick Label without changing or coercing the current mode. */
  readonly hideQuickLabel?: boolean;
}

/** Public properties for the Markdown document Viewer. */
export interface ViewerProps {
  /**
   * Opt-in host capability, passed straight through to the selection
   * toolbars: the host's own commands for the current selection, rendered as
   * one wand button that opens the package's dropdown. Absent → unchanged.
   */
  selectionActions?: SelectionAction[];
  /** Opt-in host capability: the glyph on the `selectionActions` button on
   *  both toolbars. Absent → the package's own wand. */
  selectionActionsIcon?: React.ReactNode;
  /**
   * Opt-in host capability, passed to the text-selection toolbar only: its
   * "Side" button, which hands the host the selected text and its context
   * (AnnotationToolbar `onSide`). Absent → no button: unchanged.
   */
  onSide?: (text: string, context: SelectionActionContext) => void;
  /**
   * Opt-in host capability: how that button is drawn (AnnotationToolbar
   * `sideButton`: an icon-only button with the host's glyph and tooltip).
   * Absent → the two bubbles and the word "Side": unchanged.
   */
  sideButton?: { icon?: React.ReactNode; label: string; off?: string; offAction?: { label: string; onPress: () => void } };
  /**
   * Whether the package's quick labels are offered on the selection toolbars
   * (default true). `false` hides the Zap picker and the Alt+digit label
   * shortcuts; the 👍 button is unaffected.
   */
  quickLabels?: boolean;
  /**
   * Opt-in host capability, forwarded to BOTH comment composers this viewer
   * mounts (the text-selection composer and the global / code-block one): the
   * `@` mention source for the composer's picker. The picked ids ride onto the
   * created annotation as `Annotation.mentions`. Absent → unchanged.
   */
  mentionSource?: MentionSource;
  blocks: Block[];
  markdown: string;
  frontmatter?: Frontmatter | null;
  annotations: Annotation[];
  onAddAnnotation: (ann: Annotation) => void;
  onSelectAnnotation: (id: string | null) => void;
  selectedAnnotationId: string | null;
  mode: EditorMode;
  inputMethod?: InputMethod;
  /**
   * Click a word (Select input method): one click on a word highlights it.
   * Absent: `configurePlannotatorUI({ clickAWord })`, default on. This prop
   * wins over that.
   */
  clickAWord?: boolean;
  taterMode: boolean;
  globalAttachments?: ImageAttachment[];
  onAddGlobalAttachment?: (image: ImageAttachment) => void;
  onRemoveGlobalAttachment?: (path: string) => void;
  repoInfo?: { display: string; branch?: string; host?: string } | null;
  /**
   * The repository bare `#123` / `@user` refs link into, WITHOUT the repo
   * badge `repoInfo` also draws (a host that renders many small documents,
   * such as the Inbox's messages). Wins over `repoInfo` for links only;
   * `null` and absent both fall back to `repoInfo`, as before.
   * `users: false` leaves every `@name` unlinked (drawn as with no repo
   * known) while `#123`, `!45` and `owner/repo#7` still link; absent or
   * true, `@name` links to the host's user page as before.
   */
  refRepo?: { display: string; host?: string; users?: boolean } | null;
  /**
   * How each bare `@name` links, decided by the host, repo or not: the link, or null for none (drawn as with no repo
   * known). Wins over `refRepo.users`. Absent: as `refRepo.users` says. The Inbox's messages pass one per author.
   */
  refUserLink?: ((handle: string) => string | null) | null;
  stickyActions?: boolean;
  /**
   * Render compact annotation controls and the existing document actions in
   * one measured, in-flow header owned by Viewer. The header reserves its
   * responsive height before document content and follows `stickyActions`.
   * Omit this prop to retain the legacy floating action bar exactly. Read-only
   * viewers suppress the annotation header rather than expose dead controls.
   */
  annotationHeader?: ViewerAnnotationHeaderConfig;
  /** Render the plan as a floating card on a grid background (shadow/border/padding). Default false. */
  gridEnabled?: boolean;
  /**
   * Grow the document card to the full height the parent gives the Viewer, so
   * a short document's card still runs to the bottom of the view instead of
   * stopping halfway down the grid paper. The parent must give the Viewer a
   * height (a stretched flex item does). Default false: the card sizes to its
   * content.
   */
  fillHeight?: boolean;
  onOpenLinkedDoc?: (path: string) => void;
  onOpenCodeFile?: (path: string) => void;
  /** A host with a diagram-specific question action, such as an Inbox thread's Side. */
  onAskDiagramAI?: CommentAskAIHandler;
  /**
   * Opt-in: a host's own actions on a native diagram's part, in its card after Comment (an Inbox thread's Reply that
   * quotes the part). With them the document's Ask AI is not offered on the diagram; `onAskDiagramAI` still is.
   */
  diagramPartActions?: readonly NativeDiagramBlockPartAction[];
  /**
   * Opt-in: a native diagram on the page is a poster, one clean picture that opens the drawing large on a press,
   * where all of its work happens (`NativeDiagramBlock`'s `poster`). Absent: the interactive frame, as before.
   */
  nativeDiagramPoster?: boolean;
  /** Opt-in: a native diagram part's card is a small popover (`NativeDiagramBlock`'s `compactCard`). Absent: as before. */
  nativeDiagramCompactCard?: boolean;
  /** Opt-out: `false` keeps the page still when a Mermaid or Graphviz diagram's comment is selected (`DiagramBlock`'s `scrollOnSelect`). Absent: it scrolls into view, as before. */
  diagramScrollOnSelect?: boolean;
  /** Opens a diagram's repository-relative source reference in this document's host. */
  expandedDiagramEdition?: React.ReactNode;
  renderExpandedDiagramFile?: (ref: NativeDiagramFileReference, close: () => void) => React.ReactNode;
  onOpenDiagramFile?: (ref: NativeDiagramFileReference) => void;
  /**
   * Opt-in, native diagram review (`NativeDiagramProvider`): who shows comments on a `plannotator-diagram` fence.
   * `'frame'` (absent): a saved comment's note, with Edit, and the comment editor open inside the drawing.
   * `'host'`: no note and no comment editor ever opens in the drawing. A pin press selects the comment
   * (`onSelectAnnotation(id)`), and a `selectedAnnotationId` lights its pin and part and pans to it. A new
   * comment goes to `onHostDraft`, else `onNativeDiagramHostDraft` (a part's Comment; without either there is no
   * Comment); the part stays
   * lit until the host calls the draft's `cancel` or the drafted annotation arrives in `annotations`.
   */
  nativeDiagramNotes?: 'frame' | 'host';
  /**
   * Opt-in, native diagram review: called at most once an animation frame after a fence's comment pins move
   * (pan, zoom, a fit, the drawing laid out again, a resize, a pin added or gone), with the fence's block id and
   * which drawing: `'inline'` on the page, `'popout'` opened large. Also `'inline'` when the pop-out closes.
   * Find a comment's pin with `nativeDiagramPinInContainer`.
   */
  onNativeDiagramPinsMove?: (blockId: string, view: 'inline' | 'popout') => void;
  /**
   * Opt-in, native diagram review: which fence a native diagram comment belongs to. Called once per comment whose
   * `diagramAnchor.family` is `'plannotator-diagram'`, with the comment, its stored anchor and `blockId`, and the
   * page's native fences in document order (`specId`: the JSON's `id`, undefined when it does not parse). Return
   * a `blockId` from that list, or undefined for none: such a comment is drawn nowhere and reported unanchored
   * through `onRestoreReport`. One answer per comment, so a comment is never on two fences. Absent: the fence
   * whose id is the comment's `blockId`.
   */
  nativeDiagramMatch?: (
    comment: { annotation: Annotation; anchor: DiagramAnchor; blockId: string },
    blocks: readonly NativeDiagramFence[],
  ) => string | undefined;
  /** Opt-in, native diagram review: where a fence's pop-out portals (a host theme scoped to an ancestor). Absent: `document.body`. */
  nativeDiagramPopoutContainer?: HTMLElement | null;
  /**
   * Opt-in, native diagram review: the host's own column beside the drawing in a fence's pop-out (right of the
   * canvas, under it in a narrow window, with its own scroll), for example its comment cards with
   * `nativeDiagramNotes: 'host'`. `close` closes the pop-out. Absent, or null returned: the pop-out as before.
   */
  renderNativeDiagramAside?: (ctx: { blockId: string; specId?: string; close: () => void }) => React.ReactNode;
  /**
   * Opt-in, native diagram review with `nativeDiagramNotes: 'host'`: host drafts for native diagram parts only.
   * A part offers Comment and hands its draft here (the draft `onHostDraft` would get), while the Viewer's own
   * comment box and every other path stay as with no `onHostDraft`. Ignored when `onHostDraft` is set (that one
   * gets every draft, as before), with `'frame'` notes, and when authoring is off (`commentsReadOnly` included).
   */
  onNativeDiagramHostDraft?: (draft: HostDraft | null) => void;
  /**
   * Opt-in host capability: decide what a link to a local path does
   * (`[the mock](mock.html)`, markdown and raw-HTML `<a href>` alike; never
   * `#anchors`, `//host` or a URL with a scheme). Return `{ kind: 'open' }`
   * to open it yourself, `{ kind: 'unavailable', title }` to draw it as
   * inert text, or null for the default. Absent → unchanged.
   */
  resolveLocalLink?: LocalLinkResolver;
  imageBaseDir?: string;
  /**
   * A click on an image in the document. Given: the host handles it (the
   * Inbox opens a message's image in its own viewer) and no lightbox opens.
   * Absent: the lightbox, as always.
   */
  onImageClick?: (src: string, alt: string) => void;
  /**
   * The lightbox steps through every image the document shows (← →, the
   * peek; approval "inbox-image-viewer": plan review and annotate's light
   * version). Absent or false: the single image overlay, as always.
   */
  imageLightboxStepping?: boolean;
  /**
   * Comments on part of an image (#2100, approval "image-region-comments"):
   * the lightbox gets a Move | Region switch over each markdown image, a
   * drag in Region mode draws a box, and Save adds an ordinary COMMENT through
   * `onAddAnnotation` carrying `imageRegion`. Selecting such a comment from
   * outside (the document's annotations panel) opens the lightbox zoomed to
   * its box. Absent or false: the lightbox is unchanged.
   */
  imageRegionComments?: boolean;
  /** With `imageRegionComments`: false turns off making picture comments
   *  alone (no Move | Region switch, a drag on the picture draws nothing);
   *  the boxes and the drawer's list still show and can be picked, and the
   *  rest of the page (marks on words, the selection toolbar, Copy, the
   *  header) is unchanged. It never turns creating on under `readOnly` or
   *  `answerOnly`. Absent or true: as before (`!readOnly && !answerOnly`). */
  imageRegionCreate?: boolean;
  /** Delete and edit from the lightbox's drawer of region comments (with
   *  `imageRegionComments`). Absent: the drawer's cards are read-only. */
  onDeleteAnnotation?: (id: string) => void | boolean | Promise<void | boolean>;
  onEditAnnotation?: (id: string, updates: Partial<Annotation>) => void;
  /** Directory the active document lives in — used by the code-path validator
   *  so out-of-tree relative references (e.g. `../foo.ts` in a linked doc)
   *  resolve against the doc's own directory rather than only cwd. */
  codePathBaseDir?: string;
  /** Opt out of `/api/doc/exists` code-path validation (host without that
   *  endpoint). Default undefined for Plannotator => validation stays on. */
  disableCodePathValidation?: boolean;
  linkedDocInfo?: LinkedDocBadgeInfo | null;
  // Plan diff props
  planDiffStats?: { additions: number; deletions: number; modifications: number } | null;
  isPlanDiffActive?: boolean;
  onPlanDiffToggle?: () => void;
  hasPreviousVersion?: boolean;
  /** Baseline suffix + tooltip for the plan-diff badge (see DocBadges) —
   *  annotate/folder sessions pass "since last review"; plan review omits. */
  planDiffBaselineLabel?: string;
  planDiffBaselineTooltip?: string;
  /** Show amber "Demo" badge (portal mode, no shared content loaded) */
  showDemoBadge?: boolean;
  /** Max width in px for the plan card; null removes the cap entirely. */
  maxWidth?: number | null;
  /** Label for the copy button (default: "Copy plan") */
  copyLabel?: string;
  /**
   * Compactness of the action button labels. See ActionsLabelMode in
   * types.ts. Defaults to 'full' to preserve the original look for
   * callers that don't measure plan-area width.
   */
  actionsLabelMode?: ActionsLabelMode;
  /** Opt-in: leave out the Global comment and Copy buttons, for a host that
   *  offers its own (`ViewerHandle.openGlobalComment` / `copyDocument` still
   *  work). Nothing else changes. Absent → unchanged. */
  hideDocumentActions?: boolean;
  archiveInfo?: { status: 'approved' | 'denied' | 'unknown'; timestamp: string; title: string } | null;
  /** Source attribution for HTML/URL annotations (e.g. URL or filename) */
  sourceInfo?: string;
  /** Absolute path of the annotated source file for the Open-in-app control. */
  openInAppPath?: string | null;
  /**
   * Message picker affordance — annotate-last mode only. Shown as a button in
   * the sticky-top action bar so the user can switch to a different recent
   * assistant message. Clicking opens the full picker in the left sidebar's
   * Messages tab.
   */
  messagePickerInfo?: { current: number; total: number; onOpen: () => void };
  // Checkbox toggle props
  onToggleCheckbox?: (blockId: string, checked: boolean) => void;
  checkboxOverrides?: Map<string, boolean>;
  /** Answer handler for `:::question` blocks. The Viewer draws each answer
   *  from the `annotations` row carrying `questionAnswer` for that question's
   *  key; a change calls this with the next answer, or null when it became
   *  empty, and the host upserts or removes that annotation (see
   *  `upsertQuestionAnswerAnnotation` in `utils/questionAnswers`). Absent (or
   *  `readOnly`), question blocks render read-only. */
  onAnswerQuestion?: (blockId: string, answer: QuestionAnswer | null, key: string) => void;
  /** Host-kept answers, keyed by the question's (de-duplicated) key from
   *  `indexQuestionBlocks` / `findQuestionBlocks`. When given, the cards read
   *  their answers from here and never from `annotations`; entries that fail
   *  `parseQuestionAnswer` are ignored. Absent: answers come from the
   *  annotations carrying `questionAnswer` (Plannotator's own path). */
  questionAnswers?: ReadonlyMap<string, QuestionAnswer> | Readonly<Record<string, QuestionAnswer>>;
  /** Draw only the question card with this key (the Inbox's decision mode): its key and number are still read from
   *  the whole document, every other block is left out. Absent: the whole document. */
  onlyQuestionKey?: string;
  /** Explicit save mode for question cards: edits stay a draft in the card,
   *  which shows Save answer and Cancel (and no Skip); Save calls this with
   *  the question's key and the answer, or null when the draft is empty. Return
   *  a promise to keep the draft until it settles (a rejection keeps it for a
   *  retry). Takes precedence over `onAnswerQuestion`. Ignored when
   *  `readOnly`. */
  onSaveQuestionAnswer?: (key: string, answer: QuestionAnswer | null) => void | Promise<unknown>;
  /** Label of the explicit-save-mode Save button, or a function of the
   *  question returning it. Default "Save answer"; never derived from
   *  `decisionOnAnswer` (only the host knows whether saving records one). */
  saveQuestionAnswerLabel?: string | ((question: ParsedQuestion) => string);
  /** Host actions at the right of a question card's footer (e.g. "Mark as
   *  decision"), given the indexed question and its saved answer. Rendered in
   *  read-only cards too; return null for none. */
  renderQuestionFooter?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => React.ReactNode;
  /** Whether answering a question records a decision, per question. On a
   *  `Decision: when answered` question: false draws its "Records a
   *  decision" tag dimmed with a dotted outline and hides the "Answering this
   *  records a decision" row; true or undefined keeps today's card. On a
   *  question with no decision line it is ignored unless
   *  `questionDecisionScope` is `'any'`; then a boolean adds the tag in that
   *  state (true also shows the row) and undefined adds nothing. Has no
   *  effect on a question whose decision is already recorded. */
  questionDecisionRecording?: (question: IndexedQuestion) => boolean | undefined;
  /** Which questions can carry the "Records a decision" tag (ui 0.52.1).
   *  `'when-answered'` (default, the 0.52.0 behaviour): only questions with
   *  `Decision: when answered`. `'any'`: also a question with no decision
   *  line, when `questionDecisionRecording` returns a boolean for it. */
  questionDecisionScope?: 'when-answered' | 'any';
  /** Whether `:::question` cards read `Decision:` lines (default true). False
   *  (a host that records no decisions, such as the Plannotator Inbox): a
   *  `Decision:` line is shown as context and no question carries a decision
   *  tag or row from it. The prompt, key and numbering are unchanged. */
  questionDecisionLines?: boolean;
  /** Whether `:::question` cards read the contract lines (`Stakes:`,
   *  `Shows:`, `Why:`, `Reversible:`) into the card's Stakes line, Shows
   *  chip, Why line and "Can't be undone" tag. Default false: the lines show
   *  as context (plain text), as plan review and annotate draw them. The
   *  Plannotator Inbox passes true. The prompt, key, choices and numbering
   *  are the same either way. */
  questionContractLines?: boolean;
  /** Whether `:::question` cards read option lines (core
   *  `ParseQuestionBlockOptions.optionLines`): `Pros:`, `Cons:` and
   *  `Prototype:` indented under a `- [ ]` choice, and a question's own
   *  `Prototype:` line. A card whose choices have Pros or Cons then draws a
   *  closed "Trade-offs" line under Why that opens into a table (see
   *  `QuestionBlock`). Default false: each line shows as text, as before
   *  (today's card). The Plannotator Inbox passes true. */
  questionOptionLines?: boolean;
  /** Whether `:::question` cards read change lines (core
   *  `ParseQuestionBlockOptions.changeLines`): `Where:`, `Before:`, `After:`
   *  and `Source:` at the block's indent, and `Before:` / `After:` under a
   *  `- [ ]` choice. The card then draws the Where with a pin, each place's
   *  Now / After, and each choice's own version (see `QuestionChange`).
   *  Default false: each line shows as text, as before (today's card). The
   *  Plannotator Inbox passes true. */
  questionChangeLines?: boolean;
  /** Host content right after a question's choices (the Plannotator Inbox's
   *  "Try prototype" tab; see `QuestionBlock` `renderAfterChoices`). Absent:
   *  today's card. */
  renderQuestionAfterChoices?: (question: IndexedQuestion) => React.ReactNode;
  /** Whether picture choices (`- [ ] Label — ![alt](path)`) draw as picture
   *  tiles (default true; see `QuestionBlock` `pictureChoices`). False: text
   *  rows. */
  questionPictureChoices?: boolean;
  /** A small label over each picture tile's picture (see `QuestionBlock`
   *  `pictureBadge`); absent: none. */
  questionPictureBadge?: (choice: { label: string; image: { alt: string; src: string } }) => string | null;
  /** A picture tile's zoom, told its question's key and the choice's index (see
   *  `QuestionBlock` `onZoomChoice`). Absent: the zoom opens the picture
   *  through `onImageClick`, as before. */
  onQuestionPictureZoom?: (key: string, index: number, url: string, alt: string) => void;
  /** A picture tile's second opener, on its hover (see `QuestionBlock` `onViewChoice`). Absent: none. */
  onQuestionPictureView?: (key: string, index: number, url: string, alt: string) => void;
  /** A picture choice's size in pixels, given the URL its picture loads from,
   *  when the host knows it before the picture loads (see `QuestionBlock`
   *  `pictureSize`). Absent: unknown, and nothing changes. */
  questionPictureSize?: (url: string) => { width: number; height: number } | null;
  /** Accept recommended, gentler: steps aside while a card field has focus, keeps
   *  Other… words, tells the host so it can offer Undo (see `QuestionBlock`
   *  `acceptBehavior`). Absent: today's button. */
  questionAcceptBehavior?: QuestionAcceptBehavior;
  /** The Inbox's flat fact rows and recommendation under the choice. */
  questionLayout?: QuestionBlockProps['layout'];
  /** The one-tap question card (see `QuestionBlock` `compact`). Absent: today's card. */
  questionCompact?: QuestionBlockProps['compact'];
  /** Makes a question's "Records a decision" tag a toggle button
   *  (`aria-pressed`); a click calls this with the question's key and the
   *  next state, which the host stores and returns from
   *  `questionDecisionRecording`. Ignored when `readOnly`. */
  onToggleQuestionDecisionRecording?: (key: string, next: boolean) => void;
  /** Opens the host's decision card (ui 0.52.1): the tag splits into a
   *  diamond switch (the toggle above) and the words "Records a decision" as
   *  a button that calls this with the question's key and the words' element
   *  (anchor your popover to it). Offered on and off. Ignored when
   *  `readOnly`. */
  onOpenQuestionDecision?: (key: string, anchor: HTMLElement) => void;
  /** Per question, true draws its decision tag as a plain tag: no switch and
   *  no opener, as under `readOnly`, while the other questions keep theirs
   *  (a host whose message holds one sent and one open question). Absent:
   *  every question follows `readOnly`. */
  questionDecisionLocked?: (question: IndexedQuestion) => boolean;
  /** Per question, true draws that card read-only, as under `readOnly` (no
   *  picks, no Other, no note, no Skip, no Accept recommended, and its
   *  decision tag a plain tag), while the other questions stay answerable (a
   *  host whose message holds one sent and one open question). Absent: every
   *  question follows `readOnly`. */
  questionReadOnly?: (question: IndexedQuestion) => boolean;
  /** `'none'` hides each question card's own status tag (Open / Answered /
   *  Settled / Skipped) so the host can draw its own; the decision tags stay.
   *  Default `'card'`. */
  questionStatusTag?: 'card' | 'none';
  /** The host's own words for a question's status tag (ui seam, see
   *  `QuestionBlock` `statusLabel`): the Plannotator Inbox says "Not sent" for
   *  a saved, unsent pick. Absent: the card's own tags. */
  questionStatusLabel?: QuestionBlockProps['statusLabel'];
  /** A host's own card in place of a question's (ui seam for a question the
   *  host no longer lets anyone answer, such as the Plannotator Inbox's
   *  replaced questions). Called per question; a returned node is drawn
   *  instead of the answer card, inside a wrapper carrying the block's
   *  `data-block-id`; `undefined` keeps the answer card. Absent: every
   *  question draws its answer card (today's behaviour). */
  renderQuestionCard?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => React.ReactNode | undefined;
  /** Host content right under a question card's prompt, per question (e.g.
   *  "Replaces <an earlier question>"); null for none. Absent: nothing there. */
  renderQuestionBelowPrompt?: (question: IndexedQuestion) => React.ReactNode;
  /** A host's own drawing of a directive block that is not a question (ui
   *  seam for a host's own directives, such as the Plannotator Inbox's
   *  `:::action` action item card). Called per `:::kind` block; a returned node is
   *  drawn in place of the block's callout, inside a wrapper carrying the
   *  block's `data-block-id`; `undefined` keeps the callout. Absent: every
   *  such block draws as today. */
  renderDirectiveBlock?: (block: Block) => React.ReactNode | undefined;
  /** With `textComments`: a host's directive card whose words take comments like any other words (the Inbox's plan
   *  card, whose steps the person comments on). True keeps its wrapper out of `annotation-exclude`; the card marks its
   *  own chrome `annotation-exclude`. Absent: every host card is excluded, as before. */
  directiveBlockTextComments?: (block: Block) => boolean;
  onAskAI?: CommentAskAIHandler;
  /** Whether comment popovers offer image attachments. Hosts without an
   *  uploadTransport pass false so the attach affordance never dead-ends.
   *  Default true — today's behavior. */
  allowImages?: boolean;
  /** View-only mode: suppresses every annotation-creation entry point
   *  (selection toolbar, comment popovers, quick labels, pinpoint, global
   *  comment, attachments, checkbox toggles). Existing annotations still
   *  render and remain selectable. Default false — today's behavior. */
  readOnly?: boolean;
  /**
   * Opt-in host capability: the document is read, not annotated. Every
   * annotation affordance is off exactly as under `readOnly` (selection and
   * code-block toolbars, comment composers, pinpoint, the annotation header,
   * global comment and attachments, Vim), the document actions (Global
   * comment, Copy) are not drawn, but question cards and checkboxes keep their
   * handlers. For a host that shows a message with answerable `:::question`
   * blocks and no comments on its text. Absent → unchanged.
   */
  answerOnly?: boolean;
  /**
   * Opt-in host capability: the reader may read the document and its
   * comments but may not comment. Every way to start a comment is off (the
   * selection toolbar's Comment, Delete and labels, click-a-word, pinpoint,
   * code-block toolbars, the global comment and attachments, picture
   * regions, diagram parts, an html block's pen, Vim, the annotation header),
   * and the package's own cards (the picture drawer's, a native diagram's
   * note) offer no Edit or Delete. Kept: the marks of existing comments and
   * their click-to-select, text selection with a Copy-only toolbar, Copy,
   * question cards and checkboxes (they follow `readOnly` only), links and
   * the large picture view. `readOnly` still wins. Absent → unchanged.
   */
  commentsReadOnly?: boolean;
  /**
   * Opt-in host capability (approval "inbox-inline-html"): a host that serves
   * embed documents (see `HtmlEmbedHost`, @plannotator/core/html-embed) draws
   * a ```html fence as a live, sandboxed page and a ```svg fence as an
   * image, each with a Code button for the source. Absent → both stay code,
   * unchanged (plan review, annotate and code review pass nothing).
   */
  htmlEmbeds?: HtmlEmbedHost;
  /**
   * Opt-in host capability, with `answerOnly`: the reader may comment on the
   * text. A text selection opens the selection toolbar, comment-only
   * (Comment and the one-click 👍; no Delete, no label picker), and its
   * comment composer; `annotations` are drawn as highlights. A rendered
   * diagram takes comments on its parts the same way (`onAddAnnotation` gets
   * a row with `diagramAnchor`). Question cards are left out of selection
   * (their text is not commented on), and nothing else of authoring comes
   * back (no pinpoint, code-block toolbar, Global comment or Copy, no Vim).
   * For a host that shows a message whose words can be commented on (the
   * Plannotator Inbox's agent messages). Ignored without `answerOnly` and
   * under `readOnly`. Absent → unchanged.
   */
  textComments?: boolean;
  /**
   * Opt-in, with `textComments`: the comment-only selection toolbar also
   * offers Delete (a DELETION on the words selected, as everywhere else).
   * The label picker stays off. Absent → unchanged.
   */
  textDeletions?: boolean;
  /**
   * Opt-in, with `textComments`: question cards take comments too, as they do
   * in plan review: the prompt, its context, and each choice's label and
   * description are ordinary text for the selection toolbar and the
   * highlights; the card's own controls (the radios and checkboxes,
   * "Other…", the footer, a picture choice's picture) stay out. A click on a
   * choice still picks it at once; a drag across its words, or a double-click
   * on one, selects them and never picks (the card's own guard). For a host
   * whose reader comments on a whole message, questions included (the
   * Plannotator Inbox). A host's own card (`renderQuestionCard`) stays out.
   * Absent → unchanged (cards are left out of selection).
   */
  questionTextComments?: boolean;
  /**
   * Opt-in: words a text-selection comment box opens with, for the selected
   * text (a host's suggested comment, kept with one press or written over).
   * Returning undefined opens an empty box. Absent → unchanged.
   */
  suggestComment?: (selectedText: string) => string | undefined;
  /** Opt-in Vim-style keyboard selection. Default false for compatibility. */
  vimModeEnabled?: boolean;
  /** Replace the compact Vim badge with the live video-style key HUD. */
  vimHudEnabled?: boolean;
  /** Show the bottom-right key panel without affecting the HUD reticle. */
  vimHudKeyPanelEnabled?: boolean;
  /** Persist a user request to hide the bottom-right key panel. */
  onVimHudKeyPanelChange?: (enabled: boolean) => void;
  /** Fires once per highlight-restore pass with what it tried and what it could
   *  not anchor, so a host can mark the leftovers in its annotation panel. */
  onRestoreReport?: (report: AnnotationRestoreReport) => void;
  /**
   * Opt-in host capability: the composer handed to the host (see
   * `HostDraft`). A selection settling, a pinpoint tap or Comment mode reports
   * a draft here instead of opening the toolbar or a composer (a pinpoint tap
   * reports `intent: 'compose'`), and null when it closes. The document
   * actions (Global comment, Copy) and the code-block and table hover
   * toolbars are not drawn, and a pinpoint tap on a code block does nothing.
   * The host saves the comment and draws it through `annotations` /
   * `applySharedAnnotations`. Ignored when authoring is off. Absent →
   * unchanged.
   */
  onHostDraft?: (draft: HostDraft | null) => void;
  /**
   * Host content drawn right under the document's title (e.g. a host's
   * references rows). The title is the body's first block when that is a
   * level-1 heading; the node is drawn right after that heading. With no
   * leading `# heading` it is drawn at the top of the body, before the first
   * block (after the frontmatter card). The heading itself is unchanged.
   *
   * The wrapper (`[data-viewer-below-title]`, `data-placement` `below-title`
   * or `top`) sits outside everything that addresses the document's text: it
   * is `annotation-exclude` (no comment starts in it and its text is never
   * searched or quoted), `data-pinpoint-ignore` (pinpoint and Vim skip it),
   * `data-print-hide`, and has no `data-block-id`. Stored comment positions
   * are kept as if it were not there, so its contents never renumber a
   * comment's parent element. `null`, `undefined` and booleans count as
   * absent: no wrapper is drawn and the DOM is exactly as without the prop.
   */
  belowTitle?: React.ReactNode;
  /**
   * Opt-in: the box both comment composers stay inside (a host's pane):
   * `CommentPopover` `within`, placed and clamped by its edges rather than the
   * window's. Absent → the window, as always.
   */
  commentWithin?: HTMLElement | null;
}

export interface ViewerHandle {
  removeHighlight: (id: string) => void;
  clearAllHighlights: () => void;
  applySharedAnnotations: (annotations: Annotation[]) => void;
  /** Markdown `Viewer` only: scroll a heading anchor (`#id`) into view.
   *  Returns false when it is not in this document. */
  scrollToAnchor?: (hash: string) => boolean;
  /** Raw-HTML `HtmlViewer` only: print the document itself so its page breaks
   *  paginate instead of being flattened inside the host's iframe. */
  print?: () => void;
  /** `HtmlViewer` only: move a pinned draft to the element around it
   *  (`'parent'`) or back in (`'child'`), for a host that composes
   *  (`onHostDraft`). The markdown `Viewer` does not implement it. */
  stepPin?: (direction: 'parent' | 'child') => void;
  /** `HtmlViewer` only: scroll the pinned draft into the middle of the
   *  frame, for a host whose panel covers part of it. `clearBottom`: the
   *  panel floats over the frame's last pixels instead of shrinking it, so the
   *  pin goes into the part left, and stays put if it is already there. */
  revealPin?: (options?: { clearBottom?: number }) => void;
  /** Markdown `Viewer` only, for a host that composes (`onHostDraft`) on a
   *  touch screen: make the page's text selection a draft now (the host's own
   *  Comment action), reported through `onHostDraft` as `'selection'`.
   *  Returns false when nothing in the document is selected. */
  takeSelection?: () => boolean;
  /**
   * Opt-in, for a host that keeps a comment being written when its file
   * closes: open the comment composer again on what `annotation` is on (its
   * anchor, found the way `annotations` are drawn), holding `annotation.text`
   * as words not saved yet. Nothing is saved until the person saves it; the
   * composer's own close and Escape act as for any comment. May be called
   * right after mount: it opens once the document is drawn. Returns false
   * when this viewer cannot reopen that kind of comment. `onMissing` runs
   * (once, possibly later) when the anchor is not found in the document, so
   * the host can keep the words some other way. Markdown `Viewer`: a text
   * selection, a global comment, a diagram part. `HtmlViewer`: a pin or a
   * text selection (with `onHostDraft`, the draft is handed to the host,
   * which keeps the words itself). `globalAnchor`: where a global comment's
   * box opens, for a host that hides the Viewer's own Global comment button
   * and offers its own (absent: that button, as before).
   */
  reopenComment?: (annotation: Annotation, onMissing?: () => void, globalAnchor?: HTMLElement | null) => boolean;
  /**
   * The comment being written in the viewer's own composer, as the comment
   * its submit would add, with empty words (the host reads them from the
   * box), or null when none is open. Reads only: nothing is added, closed or
   * focused, so a host can call it at any time, also while it is being taken
   * away (the Inbox keeps the comment as the file's draft then). Markdown
   * `Viewer`: a text selection's comment, the global comment, a code block's,
   * a diagram part's (`diagramAnchor`). `HtmlViewer`: a pin's or a text
   * selection's comment.
   */
  peekComment?: () => Annotation | null;
  /**
   * Markdown `Viewer` only, for a host that offers the document actions from
   * its own controls (a menu) and hides the Viewer's own: open the global
   * comment box at `anchor`, as the Global comment button does. Returns false
   * when authoring is off. The DOM is unchanged.
   */
  openGlobalComment?: (anchor: HTMLElement) => boolean;
  /** Markdown `Viewer` only: copy the document's Markdown, as Copy does. Resolves false when the clipboard refused. */
  copyDocument?: () => Promise<boolean>;
}

interface CodeBlockToolbarTarget {
  readonly block: Block;
  readonly element: HTMLElement;
  readonly activation: 'pointer' | 'keyboard';
}

// Named type guard so both taken and fallthrough branches narrow.
function isFrontmatterMap(value: FrontmatterValue): value is { [key: string]: FrontmatterValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Renders a single frontmatter field or recursive sub-structure.
 */
const FrontmatterRow: React.FC<{ field: string; value: FrontmatterValue }> = ({ field, value }) => {
  if (isFrontmatterMap(value)) {
    const subEntries = Object.entries(value);
    return (
      <div className="flex flex-col gap-1.5">
        <span className="font-medium text-muted-foreground">{field}:</span>
        <div className="pl-4 grid gap-1.5">
          {subEntries.map(([k, v]) => (
            <FrontmatterRow key={k} field={k} value={v} />
          ))}
        </div>
      </div>
    );
  }

  if (Array.isArray(value)) {
    const isArrayOfMaps = value.some((v) => typeof v === 'object' && v !== null);
    if (isArrayOfMaps) {
      return (
        <div className="flex flex-col gap-1.5">
          <span className="font-medium text-muted-foreground">{field}:</span>
          <div className="pl-4 grid gap-2">
            {value.map((item, i) => (
              <div key={i} className="p-2 bg-muted/40 border border-border/40 rounded grid gap-1.5">
                {isFrontmatterMap(item) ? (
                  Object.entries(item).map(([k, v]) => (
                    <FrontmatterRow key={k} field={k} value={v} />
                  ))
                ) : (
                  <span className="text-foreground">{typeof item === 'string' ? item : String(item)}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      );
    }

    return (
      <div className="flex gap-2">
        <span className="font-medium text-muted-foreground min-w-[80px]">{field}:</span>
        <span className="text-foreground">
          <span className="flex flex-wrap gap-1">
            {value.map((v, i) => (
              <span key={i} className="px-1.5 py-0.5 bg-primary/10 text-primary rounded text-xs">
                {typeof v === 'string' ? v : String(v)}
              </span>
            ))}
          </span>
        </span>
      </div>
    );
  }

  return (
    <div className="flex gap-2">
      <span className="font-medium text-muted-foreground min-w-[80px]">{field}:</span>
      <span className="text-foreground">{value}</span>
    </div>
  );
};

/**
 * Renders YAML frontmatter as a styled metadata card.
 */
const FrontmatterCard: React.FC<{ frontmatter: Frontmatter; markdown: string }> = ({ frontmatter, markdown }) => {
  const entries = Object.entries(frontmatter);
  if (entries.length === 0) return null;
  const { contentStartLine } = extractFrontmatter(markdown);
  const end = Math.max(1, contentStartLine - 1);

  return (
    <div className="relative mt-4 mb-6 p-4 bg-muted/30 border border-border/50 rounded-lg" data-doc-text="" {...sourceLineAttrs(undefined, { startLine: 1, endLine: end })}>
      <div className="grid gap-2 text-sm">
        {entries.map(([key, value]) => (
          <FrontmatterRow key={key} field={key} value={value} />
        ))}
      </div>
    </div>
  );
};

/** Viewport offset (px) the legacy action cluster pins to while stuck (`top-3`). */
const STICKY_ACTIONS_TOP_PX = 12;

interface StickyActionsBox {
  readonly width: number;
  readonly height: number;
  readonly marginTop: number;
  readonly marginRight: number;
}

/**
 * Legacy top-right action cluster, pinned while the document scrolls.
 *
 * The cluster must not be a sticky float: when float-avoiding siblings (the
 * `overflow-x-auto` table and code wrappers) reflow, Firefox lays them out
 * around the float's *stuck* position, so annotating a long table while
 * scrolled squeezed it to a sliver. A static float spacer reserves the title's
 * wrap space instead, and the cluster sticks inside a zero-height lane. Both
 * copy the cluster's measured box and margins, so host CSS that restyles
 * `[data-sticky-actions]` keeps its effect.
 */
const StickyActionsLane: React.FC<{ className: string; children: React.ReactNode }> = ({ className, children }) => {
  const actionsRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<StickyActionsBox | null>(null);

  useLayoutEffect(() => {
    const el = actionsRef.current;
    if (!el) return;
    const measure = () => {
      const style = window.getComputedStyle(el);
      const next: StickyActionsBox = {
        width: el.offsetWidth,
        height: el.offsetHeight,
        marginTop: Number.parseFloat(style.marginTop) || 0,
        marginRight: Number.parseFloat(style.marginRight) || 0,
      };
      setBox((prev) =>
        prev
        && prev.width === next.width
        && prev.height === next.height
        && prev.marginTop === next.marginTop
        && prev.marginRight === next.marginRight
          ? prev
          : next);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    // Breakpoint-only margin changes (lg/xl) don't resize the cluster.
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  return (
    <>
      <div
        data-print-hide
        data-sticky-actions-lane
        className="sticky z-30 flex h-0 items-start justify-end"
        // The lane carries no margin, so offset it by the cluster's own top
        // margin to pin the cluster's border box exactly where the float did.
        style={{ top: STICKY_ACTIONS_TOP_PX - (box?.marginTop ?? 0) }}
      >
        <div ref={actionsRef} data-print-hide data-sticky-actions className={className}>
          {children}
        </div>
      </div>
      {/* After the lane: the lane is a flex box, so a float placed before it would narrow it. */}
      <div
        data-print-hide
        data-sticky-actions-spacer
        aria-hidden="true"
        className="float-right"
        style={box ? { width: box.width, height: box.height, marginTop: box.marginTop, marginRight: box.marginRight } : undefined}
      />
    </>
  );
};

interface ViewerDocumentHeaderProps {
  readonly config: ViewerAnnotationHeaderConfig;
  readonly inputMethod: InputMethod;
  readonly mode: EditorMode;
  readonly taterMode: boolean;
  readonly sticky: boolean;
  readonly stuck: boolean;
  readonly sentinelRef: React.RefObject<HTMLDivElement | null>;
  readonly badges: Omit<DocBadgesProps, 'layout'>;
  readonly actions: React.ReactNode;
}

/** Viewer-owned header that keeps leading controls and trailing actions in one flow. */
const ViewerDocumentHeader: React.FC<ViewerDocumentHeaderProps> = ({
  config,
  inputMethod,
  mode,
  taterMode,
  sticky,
  stuck,
  sentinelRef,
  badges,
  actions,
}) => {
  const headerRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [headerWidth, setHeaderWidth] = useState(0);
  const [actionsWidth, setActionsWidth] = useState(0);

  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = snapCompactHeaderWidth(entry.contentRect.width);
      setHeaderWidth((current) => current === next ? current : next);
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const actionCluster = actionsRef.current;
    if (!actionCluster) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = snapCompactHeaderWidth(entry.contentRect.width);
      setActionsWidth((current) => current === next ? current : next);
    });
    observer.observe(actionCluster);
    return () => observer.disconnect();
  }, []);

  const geometry = resolveCompactHeaderGeometry({
    containerWidth: headerWidth,
    trailingWidth: actionsWidth,
    leadingInset: 0,
  });
  const narrow = geometry.layout === 'narrow';
  const iconOnly = geometry.layout !== 'wide';

  return (
    <>
      {sticky && <div ref={sentinelRef} className="h-0 w-0" aria-hidden="true" />}
      <div
        ref={headerRef}
        data-annotation-exclude
        data-print-hide
        data-viewer-document-header
        data-header-layout={geometry.layout}
        className={`annotation-exclude ${sticky ? 'sticky top-3' : 'relative'} z-40 mb-3 md:mb-4 rounded-lg transition-colors duration-150 ${
          stuck ? 'bg-card/95 backdrop-blur-sm shadow-sm' : ''
        }`}
      >
        <div className={`flex min-w-0 ${
          narrow
            ? 'flex-col items-stretch gap-2'
            : 'flex-row items-start justify-between gap-4'
        }`}>
          <div
            data-viewer-annotation-controls
            className={`inline-flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1 md:py-2 ${
              narrow ? 'w-full' : 'flex-1'
            }`}
          >
            <div className="flex-shrink-0">
              <AnnotationToolstrip
                inputMethod={inputMethod}
                onInputMethodChange={config.onInputMethodChange}
                mode={mode}
                onModeChange={config.onModeChange}
                taterMode={taterMode}
                hideQuickLabel={config.hideQuickLabel}
                compact
                iconOnly={iconOnly}
              />
            </div>
            <DocBadges layout="header" {...badges} />
          </div>
          <div
            ref={actionsRef}
            data-sticky-actions
            className={`flex flex-shrink-0 items-start gap-1 rounded-lg p-1 md:gap-2 md:p-2 ${
              narrow ? 'self-end' : ''
            }`}
          >
            {actions}
          </div>
        </div>
      </div>
    </>
  );
};

/**
 * Render and annotate a parsed Markdown document.
 *
 * Pointer and opt-in keyboard annotations share the same highlight callbacks;
 * the imperative handle mutates only highlights owned by this viewer.
 */
export const Viewer = forwardRef<ViewerHandle, ViewerProps>(({
  blocks,
  markdown,
  frontmatter,
  annotations,
  onAddAnnotation,
  onSelectAnnotation,
  selectedAnnotationId,
  mode,
  inputMethod = 'drag',
  clickAWord: clickAWordProp,
  taterMode,
  selectionActions,
  selectionActionsIcon,
  onSide,
  sideButton,
  quickLabels,
  mentionSource,
  globalAttachments = [],
  onAddGlobalAttachment,
  onRemoveGlobalAttachment,
  repoInfo,
  refRepo,
  refUserLink,
  stickyActions = true,
  annotationHeader,
  gridEnabled = false,
  fillHeight = false,
  planDiffStats,
  isPlanDiffActive,
  onPlanDiffToggle,
  hasPreviousVersion,
  planDiffBaselineLabel,
  planDiffBaselineTooltip,
  showDemoBadge,
  maxWidth,
  onOpenLinkedDoc,
  onOpenCodeFile,
  onOpenDiagramFile, renderExpandedDiagramFile, expandedDiagramEdition, onAskDiagramAI, diagramPartActions, nativeDiagramPoster, nativeDiagramCompactCard, diagramScrollOnSelect,
  nativeDiagramNotes, onNativeDiagramPinsMove, nativeDiagramMatch, nativeDiagramPopoutContainer, renderNativeDiagramAside,
  onNativeDiagramHostDraft,
  resolveLocalLink,
  linkedDocInfo,
  imageBaseDir,
  onImageClick: hostImageClick,
  imageLightboxStepping = false,
  imageRegionComments = false,
  imageRegionCreate = true,
  onDeleteAnnotation,
  onEditAnnotation,
  codePathBaseDir,
  disableCodePathValidation,
  onRestoreReport,
  copyLabel,
  actionsLabelMode = 'full',
  hideDocumentActions = false,
  archiveInfo,
  sourceInfo,
  openInAppPath,
  messagePickerInfo,
  onToggleCheckbox,
  checkboxOverrides,
  onAnswerQuestion,
  questionAnswers: hostQuestionAnswers,
  onlyQuestionKey,
  onSaveQuestionAnswer,
  saveQuestionAnswerLabel,
  renderQuestionFooter,
  questionDecisionRecording,
  questionDecisionScope,
  questionDecisionLines = true,
  questionContractLines = false,
  questionOptionLines = false,
  questionChangeLines = false,
  renderQuestionAfterChoices,
  questionPictureChoices = true,
  questionPictureBadge,
  onQuestionPictureZoom,
  onQuestionPictureView,
  questionPictureSize,
  questionAcceptBehavior,
  questionLayout,
  questionCompact,
  onToggleQuestionDecisionRecording,
  onOpenQuestionDecision,
  questionDecisionLocked,
  questionReadOnly,
  questionStatusTag,
  questionStatusLabel,
  renderQuestionCard,
  renderDirectiveBlock,
  directiveBlockTextComments,
  renderQuestionBelowPrompt,
  onAskAI,
  allowImages = true,
  readOnly = false,
  answerOnly = false,
  commentsReadOnly = false,
  htmlEmbeds,
  textComments = false,
  textDeletions = false,
  questionTextComments = false,
  suggestComment,
  vimModeEnabled = false,
  vimHudEnabled = false,
  vimHudKeyPanelEnabled = true,
  onVimHudKeyPanelChange,
  onHostDraft,
  belowTitle,
  commentWithin,
}, ref) => {
  // Annotation authoring is off when read-only, and when the host only wants
  // answers (`answerOnly`); question cards and checkboxes follow `readOnly`.
  // `commentsReadOnly` turns authoring off as well (nothing new, nothing
  // changed), but keeps the highlighter: `commentsLocked` below.
  const authoringOff = readOnly || answerOnly || commentsReadOnly;
  // `textComments`: an answer-only document whose words still take comments
  // (the selection toolbar, comment-only, and its composer); everything else
  // of authoring stays off. Without it this is exactly `!authoringOff`.
  const textCommentsOnly = answerOnly && textComments && !readOnly;
  const NativeDiagramBlock = React.useContext(NativeDiagramBlockContext);
  const selectionCommentsOn = (!authoringOff || textCommentsOnly) && !commentsReadOnly;
  // `commentsReadOnly`: the marks of existing comments, their click-to-select
  // and a Copy-only selection toolbar stay; `readOnly` still wins. Without the
  // prop this is false and `selectionMarksOn` is exactly `selectionCommentsOn`.
  const commentsLocked = commentsReadOnly && !readOnly;
  const selectionMarksOn = selectionCommentsOn || commentsLocked;
  const hostComposes = onHostDraft !== undefined && !authoringOff;
  // A native diagram part's draft: the page's host composer, else the host's native-diagram-only one.
  const nativeHostDraft = hostComposes ? onHostDraft
    : !authoringOff && nativeDiagramNotes === 'host' ? onNativeDiagramHostDraft : undefined;
  const viewerAnnotationHeader = authoringOff ? undefined : annotationHeader;
  const hasViewerAnnotationHeader = viewerAnnotationHeader !== undefined;
  // Where `#123` / `@user` link: `refRepo` when the host gave one, else `repoInfo`.
  const linkRepo = refRepo ?? repoInfo;
  const [copied, setCopied] = useState(false);
  const [lightbox, setLightboxState] = useState<{ src: string; alt: string; images?: LightboxImage[]; focusId?: string | null } | null>(null);
  // The document's images for the lightbox: with region comments each knows
  // its src as written, block and line.
  const documentImages = (): LightboxImage[] =>
    collectDocumentImages(containerRef.current).map((image) => {
      if (!imageRegionComments || !image.writtenSrc || !image.blockId) return image;
      const block = blocks.find((b) => b.id === image.blockId);
      return { ...image, line: block ? imageSourceLine(block, image.writtenSrc) : null };
    });
  // A host that handles image clicks (the Inbox) gets them; otherwise the lightbox opens, stepping through
  // the document's images when the host asked for it (and with region comments, always with the list).
  const setLightbox = (image: { src: string; alt: string }) => {
    if (hostImageClick) {
      hostImageClick(image.src, image.alt);
      return;
    }
    setLightboxState(imageLightboxStepping || imageRegionComments ? { ...image, images: documentImages() } : image);
  };
  const setLightboxRef = useRef(setLightbox);
  setLightboxRef.current = setLightbox;
  const onBlockImageClick = useCallback((src: string, alt: string) => setLightboxRef.current({ src, alt }), []);
  // Region comments made in the lightbox are selected by the host as they are
  // added; that selection must not reopen or refocus the lightbox.
  const regionCreatedHere = useRef(new Set<string>());
  const [locationHash, setLocationHash] = useState(() => window.location.hash);
  const globalCommentButtonRef = useRef<HTMLButtonElement>(null);
  // Read through a ref: only the imperative removeHighlight path below needs
  // it, and CodeBlock re-highlights itself on palette change.
  const fenceTheme = useFenceTheme();
  const fenceThemeRef = useRef(fenceTheme);
  fenceThemeRef.current = fenceTheme;

  const handleCopyPlan = async (): Promise<boolean> => {
    if (await copyTextToClipboard(markdown)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      return true;
    }
    console.error('Failed to copy');
    return false;
  };
  // The handle's Copy reads the text on screen now, so a new text does not make the handle again.
  const copyPlanRef = useRef(handleCopyPlan);
  copyPlanRef.current = handleCopyPlan;
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => setMarkdownSource(containerRef.current, markdown), [markdown]);
  // "Open in" opens the document's file at the picked comment's line, else the
  // selected text's, read at the click (documentOpenInLine). A plan diff view's
  // blocks are not the file's lines, so it sends none.
  const openInLineRef = useRef({ blocks, annotations, selectedAnnotationId, isPlanDiffActive });
  openInLineRef.current = { blocks, annotations, selectedAnnotationId, isPlanDiffActive };
  const openInAppLine = useCallback((): number | undefined => {
    const now = openInLineRef.current;
    if (now.isPlanDiffActive) return undefined;
    const selection = typeof window === 'undefined' ? null : window.getSelection();
    return documentOpenInLine(containerRef.current, now.blocks, now.annotations, now.selectedAnnotationId, selection);
  }, []);
  // The element that actually scrolls; shared by the Vim scroll math, the
  // sticky-header observer, and the reticle geometry.
  const scrollViewport = useScrollViewport();
  // The badge cluster (repo chips / diff badge) is absolutely positioned in the
  // card's top padding. One row fits; a second row (diff badge) or mobile
  // wrapping outgrows the padding and lands on the document's first heading.
  // Measure the cluster and insert exactly the clearance it needs (0 when it fits).
  // The cluster also stops where the action cluster starts on the same row, so
  // a long file name truncates at the buttons instead of running under them;
  // with no buttons on its row (the phone layout) it stops inside the card.
  const docBadgesRef = useRef<HTMLDivElement | null>(null);
  const [badgeClearance, setBadgeClearance] = useState(0);
  const [badgeMaxWidth, setBadgeMaxWidth] = useState<number | null>(null);
  useEffect(() => {
    if (hasViewerAnnotationHeader) {
      setBadgeClearance(0);
      setBadgeMaxWidth(null);
      return;
    }
    const el = docBadgesRef.current;
    const article = containerRef.current;
    if (!el || !article) { setBadgeClearance(0); setBadgeMaxWidth(null); return; }
    // The static float that holds the actions' place: the sticky lane's spacer
    // (the lane itself moves while stuck), or the plain float without one.
    const actions = article.querySelector<HTMLElement>('[data-sticky-actions-spacer]')
      ?? article.querySelector<HTMLElement>('[data-sticky-actions]');
    const measure = () => {
      const pad = parseFloat(getComputedStyle(article).paddingTop) || 0;
      const overflow = el.offsetTop + el.offsetHeight - pad;
      setBadgeClearance(overflow > 1 ? overflow + 4 : 0);
      setBadgeMaxWidth(legacyBadgesMaxWidth(el.getBoundingClientRect(), actions?.getBoundingClientRect() ?? null, article.getBoundingClientRect()));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // The card too: when it narrows (the sidebar opens, the layout settles after
    // first paint) the actions float moves without changing size.
    ro.observe(article);
    if (actions) ro.observe(actions);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [hasViewerAnnotationHeader, stickyActions, repoInfo, hasPreviousVersion, showDemoBadge, linkedDocInfo, archiveInfo, sourceInfo, planDiffStats, openInAppPath]);

  // Per-doc heading slug map with dedup — computed once per blocks array so
  // anchor ids stay stable across re-renders and duplicate heading texts get
  // `-1`/`-2`/... suffixes rather than colliding on the same id.
  const headingSlugMap = useMemo(() => buildHeadingSlugMap(blocks), [blocks]);
  // GFM footnotes: null for a document that defines none (then nothing below changes).
  const footnotes = useFootnotes(blocks);
  // `:::question` blocks: numbered in document order, answers drawn from the
  // annotations that carry `questionAnswer` (matched by question key, so an
  // answer follows its question across re-parses).
  const questionIndex = useMemo(() => {
    const list = indexQuestionBlocks(blocks, {
      decisionLines: questionDecisionLines,
      contractLines: questionContractLines,
      ...(questionOptionLines ? { optionLines: true } : {}),
      ...(questionChangeLines ? { changeLines: true } : {}),
    });
    return { byBlock: new Map(list.map((q) => [q.blockId, q])), total: list.length };
  }, [blocks, questionDecisionLines, questionContractLines, questionOptionLines, questionChangeLines]);
  // A host that keeps answers itself (`questionAnswers`) replaces the
  // annotation-derived map; each entry is validated like any other reader.
  const answersByKey = useMemo(
    () => resolveQuestionAnswers(annotations, hostQuestionAnswers),
    [annotations, hostQuestionAnswers],
  );
  const isTouchDevice = useMemo(() => window.matchMedia('(pointer: coarse)').matches, []);
  const [codeBlockToolbar, setCodeBlockToolbar] =
    useState<CodeBlockToolbarTarget | null>(null);
  const [isCodeBlockToolbarExiting, setIsCodeBlockToolbarExiting] = useState(false);
  const [hoveredTable, setHoveredTable] = useState<{ block: Block; element: HTMLElement } | null>(null);
  const [isTableToolbarExiting, setIsTableToolbarExiting] = useState(false);
  const tableHoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [popoutTable, setPopoutTable] = useState<Block | null>(null);
  // The opened table and the inline one show the same highlights: one made in either shows in both.
  useTablePopoutMarks(containerRef, popoutTable?.id ?? null, onSelectAnnotation);
  // Viewer-specific comment popover state (global comments + code blocks)
  const [viewerCommentPopover, setViewerCommentPopover] = useState<{
    anchorEl: HTMLElement;
    contextText: string;
    selectedText?: string;
    initialText?: string;
    isGlobal: boolean;
    codeBlock?: { block: Block; element: HTMLElement };
  } | null>(null);
  const viewerCommentPopoverRef = useRef(viewerCommentPopover);
  viewerCommentPopoverRef.current = viewerCommentPopover;
  /** The part each diagram's composer is on while it is open (DiagramBlock's onComposerAnchor), for `peekComment`. */
  const diagramComposers = useRef(new Map<string, { blockId: string; anchor: DiagramAnchor }>());
  const onDiagramComposer = useCallback((blockId: string, where: 'inline' | 'popout', anchor: DiagramAnchor | null) => {
    const key = `${blockId}:${where}`;
    if (anchor) diagramComposers.current.set(key, { blockId, anchor });
    else diagramComposers.current.delete(key);
  }, []);
  // Viewer-specific quick label state (code blocks)
  const [codeBlockQuickLabelPicker, setCodeBlockQuickLabelPicker] = useState<{
    anchorEl: HTMLElement;
    codeBlock: { block: Block; element: HTMLElement };
  } | null>(null);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readOnlyRef = useRef(authoringOff);
  readOnlyRef.current = authoringOff;
  const stickySentinelRef = useRef<HTMLDivElement>(null);
  const lastAutoScrolledHashRef = useRef<string | null>(null);
  const [isStuck, setIsStuck] = useState(false);

  // Reported only when the text-search rescue could not re-anchor either, so
  // the annotation is listed in the panel with no highlight in the document.
  const handleRestoreMismatch = useCallback((annotation: Annotation, restoredText: string) => {
    console.warn(
      `Annotation ${annotation.id} could not be re-anchored: stored positions resolved onto ` +
      `"${restoredText.slice(0, 50)}" and its text "${annotation.originalText.slice(0, 50)}" is no longer in the document.`,
    );
  }, []);

  // Visible comment drafts (opt-in, `configurePlannotatorUI({ visibleCommentDrafts })`): a selection's comment closed
  // with words keeps its highlight and a "Draft" badge (CommentDraftBadges). The draft's key is the popover's below;
  // the shelf (utils/commentDraftShelf) keeps what each is on, per document, so they come back on the next mount.
  const [visibleDrafts] = useState(getVisibleCommentDrafts);
  const draftScopeRef = useRef('');
  const commentDraftShelf = useMemo<CommentDraftShelf>(() => {
    const waits = (draftKey: string) => hasCommentDraft(`plan:${draftScopeRef.current}:${draftKey}`);
    return {
      keeps: (popover) => waits(popover.draftKey),
      put: (draft) => shelveCommentDraft(draftScopeRef.current, draft),
      list: () => shelvedCommentDrafts(draftScopeRef.current, waits),
    };
  }, []);

  // Shared annotation infrastructure via hook. Today's `useAnnotationHighlighter`
  // unless the hidden touch-select switch picked the second way for this page
  // (hooks/pickAnnotationHighlighter: decided once, never changes between renders).
  const useHighlighter = pickAnnotationHighlighter();
  const {
    toolbarState,
    commentPopover: hookCommentPopover,
    quickLabelPicker: hookQuickLabelPicker,
    handleAnnotate,
    handleQuickLabel,
    handleToolbarClose,
    handleRequestComment,
    handleCommentSubmit: hookCommentSubmit,
    handleCommentClose: hookCommentClose,
    handleFloatingQuickLabel: hookFloatingQuickLabel,
    handleQuickLabelPickerDismiss: hookQuickLabelPickerDismiss,
    highlightRange,
    highlightMathElement,
    removeHighlight: hookRemoveHighlight,
    clearAllHighlights,
    applyAnnotations,
    takeSelection,
    highlighterRef,
    commentDrafts,
    reopenCommentDraft,
    reopenComment: hookReopenComment,
    peekComment: peekSelectionComment,
    touchSelectionOffer,
  } = useHighlighter({
    containerRef,
    annotations,
    // `commentsReadOnly`: a selection only ever opens the Copy-only toolbar
    // (Select's path), never a Redline deletion, a composer or a label picker.
    onAddAnnotation: commentsLocked ? undefined : onAddAnnotation,
    onSelectAnnotation,
    selectedAnnotationId,
    mode: commentsLocked ? 'selection' : mode,
    enabled: selectionMarksOn,
    // Markdown documents drift between the moment a draft/share is written and
    // the moment it is restored (a plan revision, a re-rendered block, a
    // renderer change that adds or drops elements — #1509 hoisted an alert's
    // bold first line onto the icon row, which renumbers every later
    // `parentIndex`). web-highlighter's stored metas are positional, so a
    // drifted anchor resolves onto the WRONG text and paints silently. Verify
    // the painted text against the annotation's own quote so a bad resolve is
    // dropped and the text-search rescue runs instead of a wrong highlight.
    verifyRestoredContent: true,
    onRestoreMismatch: handleRestoreMismatch,
    onRestoreReport,
    onHostDraft: hostComposes ? onHostDraft : undefined,
    commentDraftShelf: visibleDrafts && !hostComposes && !commentsLocked ? commentDraftShelf : undefined,
  });

  // Refs for code block annotation path
  const onAddAnnotationRef = useRef(onAddAnnotation);
  useEffect(() => { onAddAnnotationRef.current = onAddAnnotation; }, [onAddAnnotation]);
  const modeRef = useRef<EditorMode>(mode);
  useEffect(() => { modeRef.current = mode; }, [mode]);

  const applyCodeBlockAnnotation = useCallback((
    blockId: string,
    codeEl: Element,
    type: AnnotationType,
    text?: string,
    images?: ImageAttachment[],
    isQuickLabel?: boolean,
    quickLabelTip?: string,
    mentions?: readonly string[],
  ) => {
    if (readOnlyRef.current) return;

    const id = `codeblock-${Date.now()}`;
    const codeText = codeEl.textContent || '';

    paintCodeBlockMark(codeEl, id, type);

    const newAnnotation: Annotation = {
      id,
      blockId,
      startOffset: 0,
      endOffset: codeText.length,
      type,
      text,
      originalText: codeText,
      createdA: Date.now(),
      author: getIdentity(),
      images,
      // Host capability: present only when a mentionSource was supplied AND a
      // token survived, so a code-block comment without one is unchanged.
      ...(mentions && mentions.length > 0 ? { mentions } : {}),
      ...(isQuickLabel ? { isQuickLabel: true } : {}),
      ...(quickLabelTip ? { quickLabelTip } : {}),
    };

    onAddAnnotationRef.current(newAnnotation);
    window.getSelection()?.removeAllRanges();
  }, []);

  // Live annotation list for the imperative DOM paths below, which run outside
  // React's render (highlight swaps, the imperative handle).
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;

  // `removeHighlight` runs BEFORE the host drops the annotation from state and
  // re-highlights the block on the way out, so for one tick `annotationsRef`
  // still lists an annotation whose mark is deliberately gone. Remember those
  // ids so the swap listener below never paints a removed annotation back in,
  // whichever tick that block's re-highlight lands in.
  const removedAnnotationIdsRef = useRef<Set<string>>(new Set());
  // Retire a tombstone as soon as the host's list agrees the annotation is
  // gone: the window it guards is only the tick between removeHighlight and
  // the state update, and keeping it would block a later restore that brings
  // the same annotation (same id) back from a draft.
  for (const id of removedAnnotationIdsRef.current) {
    if (!annotations.some((a) => a.id === id)) removedAnnotationIdsRef.current.delete(id);
  }

  // A highlight swap replaces a `<code>` element's children — that is how the
  // palette/mode change repaints tokens, and how the first async grammar
  // attach lands after load. It also destroys any annotation mark inside the
  // fence. Re-paint it here, SYNCHRONOUSLY after the write, so the block ends
  // up with both the new theme's tokens and its mark.
  //
  // Being driven by the swap is also what makes the restore race safe without
  // timing: a share/draft restore that painted before the swap is
  // re-established in the same task the swap ran in, and one that runs after
  // it finds the mark already present and leaves it alone.
  useEffect(() => onCodeHighlightSwap((codeEl) => {
    const container = containerRef.current;
    if (!container || !container.contains(codeEl)) return;
    // The swap always clears the element, so a surviving mark means this write
    // was not the one that owns this block's contents.
    if (codeEl.querySelector('[data-bind-id]')) return;

    const codeText = codeEl.textContent ?? '';
    if (!codeText) return;
    const blockId = codeEl.closest('[data-block-id]')?.getAttribute('data-block-id') ?? '';

    // Fenced code is annotated all-or-nothing, so this block's annotations are
    // exactly the ones whose originalText is its full text. Share-restored
    // annotations arrive with an empty blockId (it is filled in during restore),
    // so an unset blockId still counts. The last one wins, matching what
    // annotating the same block twice does.
    const owner = annotationsRef.current.filter((a) =>
      a.type !== AnnotationType.GLOBAL_COMMENT
      && !a.diffContext
      && a.originalText === codeText
      && (a.blockId === blockId || !a.blockId)
      && !removedAnnotationIdsRef.current.has(a.id)
      && !container.querySelector(`[data-bind-id="${a.id}"], [data-highlight-id="${a.id}"]`)
    ).at(-1);

    if (owner) paintCodeBlockMark(codeEl, owner.id, owner.type);
  }), []);

  // Pinpoint mode: hover + click to select elements
  const handlePinpointCodeBlockClick = useCallback((blockId: string, element: HTMLElement) => {
    if (readOnlyRef.current) return;

    const block = blocks.find((candidate) => candidate.id === blockId);
    const codeEl = element.querySelector('code');
    if (!block || !codeEl) return;
    // In pinpoint mode, apply code block annotation based on current editor mode
    if (modeRef.current === 'redline') {
      applyCodeBlockAnnotation(blockId, codeEl, AnnotationType.DELETION);
    } else if (modeRef.current === 'quickLabel') {
      setCodeBlockQuickLabelPicker({
        anchorEl: element,
        codeBlock: { block, element },
      });
    } else {
      // Show comment popover anchored to the code block
      setViewerCommentPopover({
        anchorEl: element,
        contextText: (codeEl.textContent || '').slice(0, 80),
        selectedText: codeEl.textContent || '',
        isGlobal: false,
        codeBlock: { block, element },
      });
    }
  }, [applyCodeBlockAnnotation, blocks]);

  const handleKeyboardCodeBlockAction = useCallback((
    blockId: string,
    element: HTMLElement,
    modeOverride?: EditorMode,
  ) => {
    if (readOnlyRef.current) return;

    const block = blocks.find((candidate) => candidate.id === blockId);
    const codeEl = element.querySelector('code');
    if (!block || !codeEl) return;

    const effectiveMode = modeOverride ?? modeRef.current;
    if (effectiveMode === 'redline') {
      applyCodeBlockAnnotation(blockId, codeEl, AnnotationType.DELETION);
      return;
    }
    if (effectiveMode === 'quickLabel') {
      setCodeBlockQuickLabelPicker({
        anchorEl: element,
        codeBlock: { block, element },
      });
      return;
    }
    if (effectiveMode === 'selection') {
      if (hoverTimeoutRef.current) {
        clearTimeout(hoverTimeoutRef.current);
        hoverTimeoutRef.current = null;
      }
      setCodeBlockToolbar({ block, element, activation: 'keyboard' });
      return;
    }
    setViewerCommentPopover({
      anchorEl: element,
      contextText: (codeEl.textContent || '').slice(0, 80),
      selectedText: codeEl.textContent || '',
      isGlobal: false,
      codeBlock: { block, element },
    });
  }, [applyCodeBlockAnnotation, blocks]);

  const vimModeActive = vimModeEnabled && !authoringOff;
  const keyboardCodeBlockToolbarOpen = codeBlockToolbar?.activation === 'keyboard';
  const vimBlocked = !!toolbarState
    || !!hookCommentPopover
    || !!viewerCommentPopover
    || !!hookQuickLabelPicker
    || !!codeBlockQuickLabelPicker
    || keyboardCodeBlockToolbarOpen
    || !!isPlanDiffActive
    || !!popoutTable
    || !!lightbox;
  const clearPinpointHoverRef = useRef<() => void>(() => {});
  const handleVimCommand = useCallback(() => {
    clearPinpointHoverRef.current();
  }, []);
  const vim = useVimSelection({
    containerRef,
    scrollViewport,
    enabled: vimModeActive,
    hudEnabled: vimHudEnabled,
    blocked: vimBlocked,
    activeMode: mode,
    contentVersion: blocks,
    onHighlightRange: highlightRange,
    onCodeBlockAction: handleKeyboardCodeBlockAction,
    onMathAction: highlightMathElement,
    onHandledCommand: handleVimCommand,
  });

  // With the composer handed to the host, a pinpoint tap opens it at once.
  const hostPinpointRange = useCallback((range: Range) => highlightRange(range, 'comment'), [highlightRange]);
  const noHostCodeBlockClick = useCallback(() => {}, []);
  const { hoverTarget, clearHover: clearPinpointHover } = usePinpoint({
    containerRef,
    inputMethod,
    // A host composer's draft stays open while the host composes; the next tap replaces it.
    enabled: !authoringOff && (hostComposes || (!toolbarState && !hookCommentPopover)) && !viewerCommentPopover && !hookQuickLabelPicker && !codeBlockQuickLabelPicker && !(isPlanDiffActive ?? false) && !vim.helpOpen,
    onSelectRange: hostComposes ? hostPinpointRange : highlightRange,
    onCodeBlockClick: hostComposes ? noHostCodeBlockClick : handlePinpointCodeBlockClick,
  });
  clearPinpointHoverRef.current = clearPinpointHover;
  // Click a word, part of Select: one click on a word highlights it; a drag is the browser's own
  // selection, as always. Off with the `clickAWord` prop, else `configurePlannotatorUI({ clickAWord })`.
  // Redline makes nothing of a click: a stray click must not delete a word. Pinpoint owns its
  // clicks; off under read-only, a plan diff and vim focus.
  const [clickAWordDefault] = useState(getClickAWord);
  useClickWord({
    containerRef,
    enabled: (clickAWordProp ?? clickAWordDefault) && inputMethod !== 'pinpoint' && selectionCommentsOn && !(isPlanDiffActive ?? false) && !(vimModeActive && vim.focused),
    clicksEnabled: mode !== 'redline',
    snapDrags: false,
    annotationUiOpen: !!(toolbarState || hookCommentPopover || viewerCommentPopover || hookQuickLabelPicker || codeBlockQuickLabelPicker),
    onSelectRange: hostComposes ? hostPinpointRange : highlightRange,
  });
  const vimOwnsHudTarget = vimHudEnabled
    && vim.state.phase !== 'inactive'
    && (vim.focused || vim.state.phase === 'action');
  const vimOwnsDocumentNavigation = vimModeActive
    && vim.focused
    && vim.state.phase !== 'inactive'
    && vim.state.phase !== 'action';
  const legacyVimTarget = !vimHudEnabled
    && (vim.focused || vim.state.phase === 'action')
    ? vim.activeTarget
    : null;
  const pinpointOverlayTarget = vimOwnsHudTarget
    ? null
    : (inputMethod === 'pinpoint' ? hoverTarget : null) ?? legacyVimTarget;

  useEffect(() => {
    if (!authoringOff) return;
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    setCodeBlockToolbar(null);
    setIsCodeBlockToolbarExiting(false);
    setViewerCommentPopover(null);
    setCodeBlockQuickLabelPicker(null);
  }, [authoringOff]);

  useEffect(() => {
    if (!vimOwnsDocumentNavigation) return;
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    setCodeBlockToolbar((current) => (
      current?.activation === 'pointer' ? null : current
    ));
    setIsCodeBlockToolbarExiting(false);
  }, [vimOwnsDocumentNavigation]);

  // Suppress native context menu on touch devices (prevents cut/copy/paste overlay on mobile)
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !isTouchDevice) return;

    const handleContextMenu = (e: Event) => {
      e.preventDefault();
    };

    container.addEventListener('contextmenu', handleContextMenu);
    return () => container.removeEventListener('contextmenu', handleContextMenu);
  }, []);

  // Detect when sticky action bar is "stuck" to show card background.
  // The IntersectionObserver root must be the actual scroll element — the
  // OverlayScrollArea viewport — not the <main> host, which doesn't scroll.
  useEffect(() => {
    if (!stickyActions) {
      setIsStuck(false);
      return;
    }
    if (!stickySentinelRef.current || !scrollViewport) return;
    const observer = new IntersectionObserver(
      ([entry]) => setIsStuck(!entry.isIntersecting),
      { root: getScrollViewportIntersectionRoot(scrollViewport), threshold: 0 }
    );
    observer.observe(stickySentinelRef.current);
    return () => observer.disconnect();
  }, [hasViewerAnnotationHeader, stickyActions, scrollViewport]);

  useEffect(() => {
    const handleHashChange = () => {
      lastAutoScrolledHashRef.current = null;
      setLocationHash(window.location.hash);
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const scrollToAnchor = useCallback((hash: string) => {
    const anchor = decodeAnchorHash(hash);
    if (!anchor) return false;

    const container = containerRef.current;
    if (!container || !scrollViewport) return false;

    const target = container.querySelector<HTMLElement>(`#${CSS.escape(anchor)}`);
    if (!target) return false;

    const documentHeader = stickyActions
      ? container.querySelector<HTMLElement>('[data-viewer-document-header]')
        ?? container.querySelector<HTMLElement>('[data-sticky-actions]')
      : null;
    // The legacy cluster sticks via its lane, so its own `top` is `auto`.
    const stickyTop = documentHeader
      ? documentHeader.hasAttribute('data-viewer-document-header')
        ? Number.parseFloat(window.getComputedStyle(documentHeader).top || '0') || 0
        : STICKY_ACTIONS_TOP_PX
      : 0;
    const headerOffset = documentHeader
      ? documentHeader.getBoundingClientRect().height + stickyTop
      : 0;
    const containerRect = getScrollViewportRect(scrollViewport);
    const targetRect = target.getBoundingClientRect();
    const relativeTop = targetRect.top - containerRect.top;
    const offsetPosition = getScrollViewportTop(scrollViewport) + relativeTop - headerOffset;

    scrollViewportTo(scrollViewport, {
      top: Math.max(0, offsetPosition),
      behavior: 'smooth',
    });
    return true;
  }, [scrollViewport, stickyActions]);

  useEffect(() => {
    if (!scrollViewport || !locationHash || lastAutoScrolledHashRef.current === locationHash) return;
    const timer = window.setTimeout(() => {
      if (scrollToAnchor(locationHash)) {
        lastAutoScrolledHashRef.current = locationHash;
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [blocks, locationHash, scrollToAnchor, scrollViewport]);

  // Ctrl+C / Cmd+C with the toolbar up or the selection's composer open is
  // `useAnnotationHighlighter`'s (`utils/highlightCopy`): the native copy
  // event, so the clipboard write stays synchronous inside the key press.

  // `ViewerHandle.reopenComment`: a comment being written that the host kept
  // when its file closed, back in its composer. A global comment opens the
  // global composer (anchored on its button), a fenced code block's opens on
  // that block, a diagram part's in its diagram (once drawn), a text
  // selection's through the highlighter. Kinds with no composer here say no.
  const [diagramReopen, setDiagramReopen] = useState<{ blockId: string; request: DiagramReopenRequest } | null>(null);
  const reopenComment = useCallback((annotation: Annotation, onMissing?: () => void, globalAnchor?: HTMLElement | null): boolean => {
    const words = annotation.text ?? '';
    if (annotation.imageRegion != null || annotation.questionAnswer || annotation.mathTargets?.length) return false;
    if (annotation.type !== AnnotationType.COMMENT && annotation.type !== AnnotationType.GLOBAL_COMMENT) return false;
    let missed = false;
    const missing = () => {
      if (missed) return;
      missed = true;
      onMissing?.();
    };
    if (annotation.type === AnnotationType.GLOBAL_COMMENT) {
      if (readOnlyRef.current) return false;
      const anchorEl = globalAnchor ?? globalCommentButtonRef.current;
      if (!anchorEl) return false;
      setViewerCommentPopover({ anchorEl, contextText: '', isGlobal: true, initialText: words });
      return true;
    }
    if (annotation.diagramAnchor != null) {
      if (!selectionCommentsOn) return false;
      const block = blocks.find((candidate) => candidate.id === annotation.blockId);
      if (!block || block.type !== 'code') {
        missing();
        return true;
      }
      setDiagramReopen({ blockId: block.id, request: { anchor: annotation.diagramAnchor, text: words, onMissing: missing } });
      return true;
    }
    if (!annotation.startMeta && annotation.blockId && annotation.id.startsWith('codeblock-')) {
      if (readOnlyRef.current) return false;
      const block = blocks.find((candidate) => candidate.id === annotation.blockId);
      const element = containerRef.current?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(annotation.blockId)}"]`);
      const codeText = element?.querySelector('code')?.textContent ?? null;
      if (!block || !element || codeText === null || codeText !== annotation.originalText) {
        missing();
        return true;
      }
      setViewerCommentPopover({
        anchorEl: element,
        contextText: codeText.slice(0, 80),
        selectedText: codeText,
        initialText: words,
        isGlobal: false,
        codeBlock: { block, element },
      });
      return true;
    }
    if (!annotation.originalText) return false;
    // The highlighter also runs under `commentsReadOnly`, which reopens nothing.
    if (!selectionCommentsOn) return false;
    return hookReopenComment(annotation, missing);
  }, [blocks, hookReopenComment, selectionCommentsOn]);

  // `ViewerHandle.peekComment`: the comment being written, as its submit would add it, with empty words. Reads only.
  const peekComment = useCallback((): Annotation | null => {
    const selection = peekSelectionComment();
    if (selection) return selection;
    const base = { startOffset: 0, endOffset: 0, text: '', createdA: Date.now(), author: getIdentity() };
    const open = viewerCommentPopoverRef.current;
    if (open?.isGlobal) return { ...base, id: 'global-kept', blockId: '', type: AnnotationType.GLOBAL_COMMENT, originalText: '' };
    if (open?.codeBlock) {
      const codeText = open.codeBlock.element.querySelector('code')?.textContent ?? '';
      return { ...base, id: 'codeblock-kept', blockId: open.codeBlock.block.id, endOffset: codeText.length, type: AnnotationType.COMMENT, originalText: codeText };
    }
    const part = [...diagramComposers.current.values()].at(-1);
    if (part) return { ...base, id: 'diagram-kept', blockId: part.blockId, type: AnnotationType.COMMENT, originalText: diagramTargetText(part.anchor), diagramAnchor: part.anchor };
    return null;
  }, [peekSelectionComment]);

  // Imperative handle — delegates to hook, extends removeHighlight for code blocks
  useImperativeHandle(ref, () => ({
    scrollToAnchor,
    removeHighlight: (id: string) => {
      // The re-highlight below notifies the swap listener, which would happily
      // paint this annotation's mark straight back in — the host has not
      // dropped it from state yet. Tombstone the id first.
      removedAnnotationIdsRef.current.add(id);
      // Code block annotations need syntax re-highlighting after removal.
      // Must run BEFORE hookRemoveHighlight, which removes the <mark> elements.
      const manualHighlights = containerRef.current?.querySelectorAll(`[data-bind-id="${id}"]`);
      manualHighlights?.forEach(el => {
        const parent = el.parentNode;
        if (parent && parent.nodeName === 'CODE') {
          const codeEl = parent as HTMLElement;
          const plainText = el.textContent || '';
          el.remove();
          codeEl.textContent = plainText;
          const block = blocks.find(b => b.id === codeEl.closest('[data-block-id]')?.getAttribute('data-block-id'));
          codeEl.className = codeBlockClassName(block?.language);
          // Language-less fences stay plain (#1212) — applyHighlight never guesses.
          applyHighlight(codeEl, plainText, block?.language, fenceThemeRef.current);
        }
      });

      hookRemoveHighlight(id);
    },
    clearAllHighlights,
    applySharedAnnotations: applyAnnotations,
    takeSelection,
    reopenComment,
    peekComment,
    openGlobalComment: (anchorEl: HTMLElement) => {
      if (authoringOff) return false;
      setViewerCommentPopover({ anchorEl, contextText: '', isGlobal: true });
      return true;
    },
    copyDocument: () => copyPlanRef.current(),
  }), [hookRemoveHighlight, clearAllHighlights, applyAnnotations, blocks, takeSelection, scrollToAnchor, reopenComment, peekComment, authoringOff]);

  // --- Viewer-specific: code block annotation ---

  const handleCodeBlockAnnotate = (type: AnnotationType) => {
    if (readOnlyRef.current || !codeBlockToolbar) return;
    const codeEl = codeBlockToolbar.element.querySelector('code');
    if (!codeEl) return;
    applyCodeBlockAnnotation(codeBlockToolbar.block.id, codeEl, type);
    setCodeBlockToolbar(null);
  };

  const handleCodeBlockQuickLabel = (label: QuickLabel) => {
    if (readOnlyRef.current || !codeBlockToolbar) return;
    const codeEl = codeBlockToolbar.element.querySelector('code');
    if (!codeEl) return;
    applyCodeBlockAnnotation(
      codeBlockToolbar.block.id, codeEl, AnnotationType.COMMENT,
      `${label.emoji} ${label.text}`, undefined, true, label.tip
    );
    setCodeBlockToolbar(null);
  };

  const handleCodeBlockToolbarClose = () => {
    setCodeBlockToolbar(null);
  };

  // Viewer-specific comment popover handlers (code blocks + global comments)

  const handleCodeBlockRequestComment = (initialChar?: string) => {
    if (readOnlyRef.current || !codeBlockToolbar) return;
    const codeText = codeBlockToolbar.element.querySelector('code')?.textContent || '';
    setViewerCommentPopover({
      anchorEl: codeBlockToolbar.element,
      contextText: codeText.slice(0, 80),
      selectedText: codeText,
      initialText: initialChar,
      isGlobal: false,
      codeBlock: codeBlockToolbar,
    });
    setCodeBlockToolbar(null);
  };

  const handleViewerCommentSubmit = (
    text: string,
    images?: ImageAttachment[],
    mentions?: readonly string[],
  ) => {
    if (readOnlyRef.current || !viewerCommentPopover) return;
    countToolbarAction(viewerCommentPopover.isGlobal ? 'global_comment' : 'comment');

    if (viewerCommentPopover.isGlobal) {
      const newAnnotation: Annotation = {
        // randomUUID, not Date.now(): two comments minted in the same
        // millisecond (paste + submit, or a concurrent external write)
        // would collide on a timestamp id.
        id: generateId('global'),
        blockId: '',
        startOffset: 0,
        endOffset: 0,
        type: AnnotationType.GLOBAL_COMMENT,
        text: text.trim(),
        originalText: '',
        createdA: Date.now(),
        author: getIdentity(),
        images,
        ...(mentions && mentions.length > 0 ? { mentions } : {}),
      };
      onAddAnnotation(newAnnotation);
    } else if (viewerCommentPopover.codeBlock) {
      const codeEl = viewerCommentPopover.codeBlock.element.querySelector('code');
      if (codeEl) {
        applyCodeBlockAnnotation(
          viewerCommentPopover.codeBlock.block.id,
          codeEl,
          AnnotationType.COMMENT,
          text,
          images,
          undefined,
          undefined,
          mentions,
        );
      }
    }

    setViewerCommentPopover(null);
  };

  const handleViewerCommentClose = useCallback(() => {
    setViewerCommentPopover(null);
  }, []);

  const commentDraftScope = linkedDocInfo?.filepath ?? sourceInfo ?? markdown.slice(0, 120);
  draftScopeRef.current = commentDraftScope;

  const codePathValidation = useValidatedCodePaths(markdown, codePathBaseDir, disableCodePathValidation);

  const documentActions = (
    <>
      {messagePickerInfo && (
        <button
          onClick={messagePickerInfo.onOpen}
          className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/50 hover:bg-muted rounded-md transition-colors"
          title="Pick a different message to annotate"
        >
          <MessagesIcon />
          {actionsLabelMode === 'full' && (
            <span>Message {messagePickerInfo.current} of {messagePickerInfo.total}</span>
          )}
          {actionsLabelMode === 'short' && (
            <span>{messagePickerInfo.current}/{messagePickerInfo.total}</span>
          )}
        </button>
      )}

      {!authoringOff && onAddGlobalAttachment && onRemoveGlobalAttachment && (
        <AttachmentsButton
          images={globalAttachments}
          onAdd={onAddGlobalAttachment}
          onRemove={onRemoveGlobalAttachment}
          variant="toolbar"
          hideLabel={actionsLabelMode === 'icon'}
        />
      )}

      {!authoringOff && !hideDocumentActions && (
        <button
          ref={globalCommentButtonRef}
          onClick={() => {
            const anchorEl = globalCommentButtonRef.current;
            if (!anchorEl) return;
            setViewerCommentPopover({
              anchorEl,
              contextText: '',
              isGlobal: true,
            });
          }}
          className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/50 hover:bg-muted rounded-md transition-colors"
          title={globalCommentLabel('addTitle', 'Add global comment')}
          // print.css hides this button by today's title; a host's title keeps it hidden through this mark.
          data-print-hide={hasGlobalCommentLabel('addTitle') ? '' : undefined}
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9.004 9.004 0 008.716-6.747M12 21a9.004 9.004 0 01-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 017.843 4.582M12 3a8.997 8.997 0 00-7.843 4.582m15.686 0A11.953 11.953 0 0112 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0121 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0112 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 013 12c0-1.605.42-3.113 1.157-4.418" />
          </svg>
          {actionsLabelMode === 'full' && <span>{globalCommentLabel('label', 'Global comment')}</span>}
          {actionsLabelMode === 'short' && <span>Comment</span>}
        </button>
      )}

      {!hideDocumentActions && <button
        onClick={handleCopyPlan}
        className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/50 hover:bg-muted rounded-md transition-colors"
        title={copied ? 'Copied!' : copyLabel || (linkedDocInfo ? 'Copy file' : 'Copy plan')}
      >
        {copied ? (
          <>
            <svg className="w-3.5 h-3.5 text-success" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
            Copied!
          </>
        ) : (
          <>
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            {actionsLabelMode === 'full' && <span>{copyLabel || (linkedDocInfo ? 'Copy file' : 'Copy plan')}</span>}
            {actionsLabelMode === 'short' && <span>Copy</span>}
          </>
        )}
      </button>}
    </>
  );
  // With the two buttons hidden, an empty actions lane is not drawn at all.
  const actionsLaneEmpty = hideDocumentActions && !messagePickerInfo && (authoringOff || !onAddGlobalAttachment || !onRemoveGlobalAttachment);

  // --- Comments on part of an image (#2100) ---------------------------------
  const regionHost = useMemo<LightboxRegionComments | undefined>(() => {
    if (!imageRegionComments) return undefined;
    return {
      annotations,
      canCreate: !authoringOff && imageRegionCreate,
      onAdd: (annotation) => {
        regionCreatedHere.current.add(annotation.id);
        onAddAnnotation(annotation);
      },
      onDelete: authoringOff ? undefined : onDeleteAnnotation,
      onEdit: authoringOff ? undefined : onEditAnnotation,
      focusId: lightbox?.focusId ?? null,
      onAskAI: authoringOff ? undefined : onAskAI,
      mentionSource,
    };
  }, [annotations, authoringOff, imageRegionComments, imageRegionCreate, lightbox?.focusId, mentionSource, onAddAnnotation, onAskAI, onDeleteAnnotation, onEditAnnotation]);

  const closeLightbox = () => {
    // Closing the viewer lets go of the region comment selected while it was
    // open (one it was opened on, or one just made in it), so the same card
    // in the panel opens it again.
    const selected = selectedAnnotationId ? annotations.find((a) => a.id === selectedAnnotationId) : undefined;
    if (selected && regionOf(selected)) onSelectAnnotation(null);
    regionCreatedHere.current.clear();
    setLightboxState(null);
  };

  // A region comment selected from outside (its card in the annotations
  // panel) opens the lightbox on its image, zoomed to its box.
  useEffect(() => {
    if (!imageRegionComments || !selectedAnnotationId || hostImageClick) return;
    // The host selects what the viewer just added: skip that one selection.
    if (regionCreatedHere.current.delete(selectedAnnotationId)) return;
    const ann = annotations.find((a) => a.id === selectedAnnotationId);
    const region = ann ? regionOf(ann) : null;
    if (!region) return;
    if (lightbox) {
      setLightboxState((lb) => (lb ? { ...lb, focusId: selectedAnnotationId } : lb));
      return;
    }
    const images = documentImages();
    const target = images.find((image) => image.writtenSrc === region.src);
    if (!target) return;
    setLightboxState({ src: target.src, alt: target.alt, images, focusId: selectedAnnotationId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAnnotationId]);

  // The highlighter skips region comments; one whose image is no longer in
  // the document (or whose region is malformed) is unanchored, and says so.
  // The host's callback is read through a ref (as the highlighter and the
  // diagram blocks read it): a host passing a new function each render that
  // stores the report as state would otherwise re-run this without end.
  const onRestoreReportRef = useRef(onRestoreReport);
  onRestoreReportRef.current = onRestoreReport;
  const reportsRestore = onRestoreReport !== undefined;
  useEffect(() => {
    const onRestoreReport = onRestoreReportRef.current;
    if (onRestoreReport === undefined) return;
    const rows = annotations.filter((ann) => ann.imageRegion != null);
    if (rows.length === 0) return;
    const text = blocks.map((b) => b.content).join('\n');
    const unanchored = rows
      .filter((ann) => {
        const region = regionOf(ann);
        return region === null || imageReferenceIndex(text, region.src) < 0;
      })
      .map((ann) => ann.id);
    onRestoreReport({ attempted: rows.map((ann) => ann.id), unanchored });
  }, [annotations, blocks, reportsRestore]);

  // The document's diagram blocks, in order: a diagram comment that names
  // none of them (an external POST, a deleted fence) is resolved by anchor
  // against each, first resolver wins (see diagram/anchorClaims).
  const diagramBlockKey = blocks
    .filter((b) => b.type === 'code' && (isMermaidLanguage(b.language) || isGraphvizLanguage(b.language)))
    .map((b) => b.id)
    .join('\n');
  const diagramClaims = useMemo(
    () => new DiagramAnchorClaims(diagramBlockKey === '' ? [] : diagramBlockKey.split('\n')),
    [diagramBlockKey],
  );
  // `nativeDiagramMatch` (opt-in): each native diagram comment's one fence,
  // as the host's function names it. Absent → null, and a comment belongs to
  // the fence whose id is its `blockId`, as before. The fence list (each spec
  // parsed once) is made only when the blocks change.
  const matchesNativeFences = nativeDiagramMatch !== undefined && NativeDiagramBlock !== null;
  const nativeFences = useMemo((): readonly NativeDiagramFence[] | null => {
    if (!matchesNativeFences) return null;
    return blocks
      .filter((b) => b.type === 'code' && isNativeDiagramLanguage(b.language))
      .map((b) => ({ blockId: b.id, specId: nativeDiagramSpecId(b.content) }));
  }, [blocks, matchesNativeFences]);
  // The last answer, kept while the answers stay the same: a host that writes
  // its function inline hands a new one every render, and a new map each time
  // would re-run the restore report below, and anything the host does there.
  const lastNativeFenceOf = useRef<Map<string, string> | null>(null);
  const nativeFenceOf = useMemo(() => {
    if (!nativeDiagramMatch || !nativeFences) return null;
    const ids = new Set(nativeFences.map((f) => f.blockId));
    const owner = new Map<string, string>();
    for (const ann of annotations) {
      const anchor = ann.diagramAnchor;
      if (anchor?.family !== 'plannotator-diagram') continue;
      const blockId = nativeDiagramMatch({ annotation: ann, anchor, blockId: ann.blockId }, nativeFences);
      if (blockId !== undefined && ids.has(blockId)) owner.set(ann.id, blockId);
    }
    const last = lastNativeFenceOf.current;
    if (last && last.size === owner.size && [...owner].every(([id, blockId]) => last.get(id) === blockId)) return last;
    lastNativeFenceOf.current = owner;
    return owner;
  }, [annotations, nativeFences, nativeDiagramMatch]);
  const nativeFenceMatch = useMemo(
    () => nativeFenceOf && ((ann: Annotation, block: Block) => nativeFenceOf.get(ann.id) === block.id),
    [nativeFenceOf],
  );

  // With no diagram in the document nobody can resolve a diagram comment:
  // it is unanchored, and the highlighter (which skips it) will not say so.
  // The host's callback through the ref above, for the same reason.
  useEffect(() => {
    const onRestoreReport = onRestoreReportRef.current;
    if (onRestoreReport === undefined) return;
    // `!= null`, not `!== undefined`: a nullish anchor is no anchor at all —
    // the highlighter restores such a row by text, so it must not be counted
    // here as a diagram comment nothing could resolve.
    const nativeBlocks = new Set(blocks.filter((b) => NativeDiagramBlock && b.type === 'code' && isNativeDiagramLanguage(b.language)).map((b) => b.id));
    const ids = annotations.filter((ann) => ann.diagramAnchor != null && (
      ann.diagramAnchor.family === 'plannotator-diagram'
        ? nativeFenceOf ? !nativeFenceOf.has(ann.id) : !nativeBlocks.has(ann.blockId)
        : diagramBlockKey === ''
    )).map((ann) => ann.id);
    if (ids.length > 0) onRestoreReport({ attempted: ids, unanchored: ids });
  }, [annotations, blocks, diagramBlockKey, NativeDiagramBlock, reportsRestore, nativeFenceOf]);

  // The host's `belowTitle` slot (see the prop). Absent → the block list is
  // returned as is, so the DOM is the one without the prop. The wrapper's
  // attribute carries utils/belowTitleSlot's per-load marker, which is how
  // the highlighter tells it from raw HTML an author wrote, to keep stored
  // positions slot-free.
  const belowTitleSlot = belowTitle == null || typeof belowTitle === 'boolean' ? null : belowTitle;
  const titleLeads = blocks[0]?.type === 'heading' && blocks[0].level === 1;
  const withBelowTitle = (rendered: React.ReactNode[]): React.ReactNode[] => {
    if (belowTitleSlot === null) return rendered;
    const slot = (
      <div
        key="viewer-below-title"
        data-viewer-below-title={BELOW_TITLE_SLOT_MARKER}
        data-placement={titleLeads ? 'below-title' : 'top'}
        data-pinpoint-ignore=""
        data-print-hide=""
        className="annotation-exclude"
      >
        {belowTitleSlot}
      </div>
    );
    return titleLeads ? [rendered[0], slot, ...rendered.slice(1)] : [slot, ...rendered];
  };

  return (
    <CodePathValidationContext.Provider value={codePathValidation}>
    <LocalLinkContext.Provider value={resolveLocalLink ?? null}>
    <DiagramAnchorClaimsContext.Provider value={diagramClaims}>
    <CommentDraftScopeContext.Provider value={commentDraftScope}>
    <RefUserLinksContext.Provider value={refUserLink ?? refRepo?.users !== false}>
    <FootnoteProvider index={footnotes}>
    <QuestionFences htmlEmbeds={htmlEmbeds} nativeDiagramPoster={nativeDiagramPoster} nativeDiagramCompactCard={nativeDiagramCompactCard}
      onOpenDiagramFile={onOpenDiagramFile} renderExpandedDiagramFile={renderExpandedDiagramFile}>
    <div
      className={`relative z-50 w-full${fillHeight ? ' flex flex-col print:block' : ''}`}
      data-viewer-fill-height={fillHeight ? '' : undefined}
      style={maxWidth === null ? undefined : { maxWidth: maxWidth ?? 832 }}
    >
      {taterMode && <TaterSittingSlot />}
      <article
        ref={containerRef}
        data-print-region="article"
        data-doc-text-root=""
        data-doc-source-root={gridEnabled ? 'grid' : 'clean'}
        data-vim-mode={vimModeActive ? 'enabled' : undefined}
        data-vim-phase={vimModeActive ? vim.state.phase : undefined}
        data-vim-focused={vimModeActive ? String(vim.focused) : undefined}
        data-vim-blocked={vimModeActive ? String(vimBlocked) : undefined}
        data-vim-target-key={vimModeActive ? vim.activeTarget?.key : undefined}
        tabIndex={vimModeActive ? 0 : undefined}
        onFocus={vim.onFocus}
        onBlur={vim.onBlur}
        onMouseDown={vim.onMouseDown}
        className={`w-full bg-card rounded-xl py-5 md:py-8 lg:py-10 xl:py-12 relative ${fillHeight ? 'flex-1 ' : ''}${gridEnabled ? 'px-5 md:px-8 lg:px-10 xl:px-12 shadow-xl border border-border/50' : ''} ${inputMethod === 'pinpoint' ? 'cursor-pointer' : ''}`}
        style={{
          WebkitTouchCallout: 'none',
          ...(vimModeActive ? { outline: 'none' } : {}),
        } as React.CSSProperties}
      >
        {!viewerAnnotationHeader && (repoInfo || hasPreviousVersion || showDemoBadge || linkedDocInfo || archiveInfo || sourceInfo || openInAppPath) && (
          <div
            ref={docBadgesRef}
            data-print-hide
            className={`absolute top-3 md:top-4 ${gridEnabled ? 'left-3 md:left-5' : 'left-0'}`}
            style={badgeMaxWidth !== null ? { maxWidth: badgeMaxWidth } : undefined}
          >
            <DocBadges
              layout="column"
              repoInfo={repoInfo}
              planDiffStats={planDiffStats}
              isPlanDiffActive={isPlanDiffActive}
              hasPreviousVersion={hasPreviousVersion}
              onPlanDiffToggle={onPlanDiffToggle}
              planDiffBaselineLabel={planDiffBaselineLabel}
              planDiffBaselineTooltip={planDiffBaselineTooltip}
              showDemoBadge={showDemoBadge}
              archiveInfo={archiveInfo}
              linkedDocInfo={linkedDocInfo}
              sourceInfo={sourceInfo}
              openInAppPath={openInAppPath}
              openInAppLine={openInAppLine}
            />
          </div>
        )}

        {viewerAnnotationHeader ? (
          <ViewerDocumentHeader
            config={viewerAnnotationHeader}
            inputMethod={inputMethod}
            mode={mode}
            taterMode={taterMode}
            sticky={stickyActions}
            stuck={isStuck}
            sentinelRef={stickySentinelRef}
            badges={{
              repoInfo,
              planDiffStats,
              isPlanDiffActive,
              hasPreviousVersion,
              onPlanDiffToggle,
              planDiffBaselineLabel,
              planDiffBaselineTooltip,
              showDemoBadge,
              archiveInfo,
              linkedDocInfo,
              sourceInfo,
              openInAppPath,
              openInAppLine,
            }}
            actions={documentActions}
          />
        ) : (
          <>
            {badgeClearance > 0 && <div data-print-hide style={{ height: badgeClearance }} aria-hidden="true" />}
            {stickyActions && <div ref={stickySentinelRef} className="h-0 w-0 float-right" aria-hidden="true" />}
            {answerOnly || hostComposes || actionsLaneEmpty ? null : stickyActions ? (
              <StickyActionsLane className={`flex items-start gap-1 md:gap-2 rounded-lg p-1 md:p-2 transition-colors duration-150 ${isStuck ? 'bg-card/95 backdrop-blur-sm shadow-sm' : ''} ${gridEnabled ? '-mr-3 md:-mr-5 lg:-mr-7 xl:-mr-9' : '-mr-1 md:-mr-2'} mt-6 md:-mt-5 lg:-mt-7 xl:-mt-9`}>
                {documentActions}
              </StickyActionsLane>
            ) : (
              <div data-print-hide data-sticky-actions className={`relative z-30 float-right flex items-start gap-1 md:gap-2 rounded-lg p-1 md:p-2 transition-colors duration-150 ${gridEnabled ? '-mr-3 md:-mr-5 lg:-mr-7 xl:-mr-9' : '-mr-1 md:-mr-2'} mt-6 md:-mt-5 lg:-mt-7 xl:-mt-9`}>
                {documentActions}
              </div>
            )}
          </>
        )}
        {frontmatter && <><div className="clear-right md:hidden" /><FrontmatterCard frontmatter={frontmatter} markdown={markdown} /></>}
        {!frontmatter && blocks.length > 0 && blocks[0].type !== 'heading' && <div className="mt-4" />}
        {withBelowTitle(groupBlocks(footnotes ? footnotes.bodyBlocks : blocks).filter((group) => onlyQuestionKey === undefined || (group.type !== 'list-group' && questionIndex.byBlock.get(group.block.id)?.question.key === onlyQuestionKey)).map(group =>
          group.type === 'list-group' ? (
            (() => {
              const indices = computeListIndices(group.blocks);
              return (
                <div key={group.key} data-pinpoint-group="list" className="py-1 -mx-2 px-2">
                  {group.blocks.map((block, i) => (
                    <BlockRenderer
                      imageBaseDir={imageBaseDir}
                      onImageClick={onBlockImageClick}
                      key={block.id}
                      block={block}
                      orderedIndex={indices[i]}
                      onOpenLinkedDoc={onOpenLinkedDoc}
                      onOpenCodeFile={onOpenCodeFile}
                      onToggleCheckbox={readOnly ? undefined : onToggleCheckbox}
                      checkboxOverrides={checkboxOverrides}
                      githubRepo={linkRepo?.display}
                      repoHost={linkRepo?.host}
                      headingAnchorId={headingSlugMap.get(block.id)}
                      onNavigateAnchor={scrollToAnchor}
                    />
                  ))}
                </div>
              );
            })()
          ) : htmlEmbeds && group.block.type === 'code' && isHtmlEmbedLanguage(group.block.language) ? (
            <LazyBlockBoundary key={group.block.id} fallback={embedFallback(group.block)}>
              <Suspense fallback={<CodeBlock block={group.block} isHovered={false} />}>
                <HtmlEmbedBlock block={group.block} host={htmlEmbeds} commentsReadOnly={commentsReadOnly || undefined} />
              </Suspense>
            </LazyBlockBoundary>
          ) : htmlEmbeds && group.block.type === 'code' && isSvgFenceLanguage(group.block.language) ? (
            <LazyBlockBoundary key={group.block.id} fallback={embedFallback(group.block)}>
              <Suspense fallback={<CodeBlock block={group.block} isHovered={false} />}>
                <SvgFenceBlock block={group.block} />
              </Suspense>
            </LazyBlockBoundary>
          ) : group.block.type === 'code' && NativeDiagramBlock && isNativeDiagramLanguage(group.block.language) ? (
            <LazyBlockBoundary key={group.block.id} fallback={embedFallback(group.block)}>
              <Suspense fallback={<CodeBlock block={group.block} isHovered={false} />}>
                <NativeDiagramBlock block={group.block} annotations={annotations}
                  selectedAnnotationId={selectedAnnotationId} onSelectAnnotation={onSelectAnnotation}
                  onAddAnnotation={selectionCommentsOn ? onAddAnnotation : undefined}
                  onEditAnnotation={selectionCommentsOn ? onEditAnnotation : undefined}
                  onDeleteAnnotation={selectionCommentsOn ? onDeleteAnnotation : undefined}
                  onRestoreReport={onRestoreReport} onOpenFile={onOpenDiagramFile} renderExpandedFile={renderExpandedDiagramFile} latestEdition={expandedDiagramEdition}
                  onHostDraft={nativeHostDraft}
                  onAskAI={onAskDiagramAI ?? (selectionCommentsOn && !diagramPartActions ? onAskAI : undefined)} partActions={diagramPartActions}
                  poster={nativeDiagramPoster} compactCard={nativeDiagramCompactCard}
                  sourcePath={linkedDocInfo?.filepath ?? sourceInfo}
                  match={nativeFenceMatch ?? undefined} notes={nativeDiagramNotes} popoutContainer={nativeDiagramPopoutContainer}
                  onPinsMove={onNativeDiagramPinsMove && ((view) => onNativeDiagramPinsMove(group.block.id, view))}
                  renderExpandedAside={renderNativeDiagramAside && ((close) => renderNativeDiagramAside({
                    blockId: group.block.id, specId: nativeDiagramSpecId(group.block.content), close,
                  }))} />
              </Suspense>
            </LazyBlockBoundary>
          ) : group.block.type === 'code' && isMermaidLanguage(group.block.language) ? (
            <LazyBlockBoundary key={group.block.id} fallback={(notice) => <DiagramBlockPending block={group.block} kind="mermaid" notice={notice} />}>
              <Suspense fallback={<DiagramBlockPending block={group.block} kind="mermaid" />}>
                <MermaidBlock
                  block={group.block}
                  annotations={annotations}
                  reopenComment={diagramReopen?.blockId === group.block.id ? diagramReopen.request : undefined}
                  onComposerAnchor={onDiagramComposer}
                  scrollOnSelect={diagramScrollOnSelect}
                  selectedAnnotationId={selectedAnnotationId}
                  onSelectAnnotation={onSelectAnnotation}
                  onAddAnnotation={selectionCommentsOn ? onAddAnnotation : undefined}
                  readOnly={!selectionCommentsOn}
                  onRestoreReport={onRestoreReport}
                  onAskAI={selectionCommentsOn ? onAskAI : undefined}
                  askAISourcePath={linkedDocInfo?.filepath ?? sourceInfo}
                />
              </Suspense>
            </LazyBlockBoundary>
          ) : group.block.type === 'code' && isExcalidrawLanguage(group.block.language) && group.block.diagramSourceLineOffset === 0 && excalidrawDrawingsOn() ? (
            <LazyBlockBoundary key={group.block.id} fallback={(notice) => <DiagramBlockPending block={group.block} kind="excalidraw" notice={notice} />}>
              <Suspense fallback={<DiagramBlockPending block={group.block} kind="excalidraw" />}>
                <ExcalidrawBlock
                  block={group.block}
                  annotations={annotations}
                  reopenComment={diagramReopen?.blockId === group.block.id ? diagramReopen.request : undefined}
                  onComposerAnchor={onDiagramComposer}
                  scrollOnSelect={diagramScrollOnSelect}
                  selectedAnnotationId={selectedAnnotationId}
                  onSelectAnnotation={onSelectAnnotation}
                  onAddAnnotation={selectionCommentsOn ? onAddAnnotation : undefined}
                  readOnly={!selectionCommentsOn}
                  onRestoreReport={onRestoreReport}
                  onAskAI={selectionCommentsOn ? onAskAI : undefined}
                  askAISourcePath={linkedDocInfo?.filepath ?? sourceInfo}
                />
              </Suspense>
            </LazyBlockBoundary>
          ) : group.block.type === 'code' && isGraphvizLanguage(group.block.language) ? (
            <LazyBlockBoundary key={group.block.id} fallback={(notice) => <DiagramBlockPending block={group.block} kind="graphviz" notice={notice} />}>
              <Suspense fallback={<DiagramBlockPending block={group.block} kind="graphviz" />}>
                <GraphvizBlock
                  block={group.block}
                  annotations={annotations}
                  reopenComment={diagramReopen?.blockId === group.block.id ? diagramReopen.request : undefined}
                  onComposerAnchor={onDiagramComposer}
                  scrollOnSelect={diagramScrollOnSelect}
                  selectedAnnotationId={selectedAnnotationId}
                  onSelectAnnotation={onSelectAnnotation}
                  onAddAnnotation={selectionCommentsOn ? onAddAnnotation : undefined}
                  readOnly={!selectionCommentsOn}
                  onRestoreReport={onRestoreReport}
                  onAskAI={selectionCommentsOn ? onAskAI : undefined}
                  askAISourcePath={linkedDocInfo?.filepath ?? sourceInfo}
                />
              </Suspense>
            </LazyBlockBoundary>
          ) : group.block.type === 'table' ? (
            <TableBlock
              key={group.block.id}
              block={group.block}
              imageBaseDir={imageBaseDir}
              onImageClick={onBlockImageClick}
              onOpenLinkedDoc={onOpenLinkedDoc}
              onOpenCodeFile={onOpenCodeFile}
              githubRepo={linkRepo?.display}
              repoHost={linkRepo?.host}
              onNavigateAnchor={scrollToAnchor}
              onExpand={() => setPopoutTable(group.block)}
              onHover={(element) => {
                if (tableHoverTimeoutRef.current) {
                  clearTimeout(tableHoverTimeoutRef.current);
                  tableHoverTimeoutRef.current = null;
                }
                setIsTableToolbarExiting(false);
                if (!toolbarState && !hostComposes) {
                  setHoveredTable({ block: group.block, element });
                }
              }}
              onLeave={() => {
                tableHoverTimeoutRef.current = setTimeout(() => {
                  setIsTableToolbarExiting(true);
                  setTimeout(() => {
                    setHoveredTable(null);
                    setIsTableToolbarExiting(false);
                  }, 150);
                }, 100);
              }}
            />
          ) : group.block.type === 'code' ? (
            <CodeBlock
              key={group.block.id}
              block={group.block}
              onHover={authoringOff || hostComposes || inputMethod === 'pinpoint' ? undefined : (element) => {
                // Clear any pending leave timeout
                if (hoverTimeoutRef.current) {
                  clearTimeout(hoverTimeoutRef.current);
                  hoverTimeoutRef.current = null;
                }
                // Cancel exit animation if re-entering
                setIsCodeBlockToolbarExiting(false);
                // Only show hover toolbar if no selection toolbar is active
                if (
                  !toolbarState
                  && !vimOwnsDocumentNavigation
                  && !keyboardCodeBlockToolbarOpen
                ) {
                  setCodeBlockToolbar({
                    block: group.block,
                    element,
                    activation: 'pointer',
                  });
                }
              }}
              onLeave={authoringOff || hostComposes || inputMethod === 'pinpoint' ? undefined : () => {
                if (keyboardCodeBlockToolbarOpen) return;
                // Delay then start exit animation
                hoverTimeoutRef.current = setTimeout(() => {
                  setIsCodeBlockToolbarExiting(true);
                  // After exit animation, unmount
                  setTimeout(() => {
                    setCodeBlockToolbar(null);
                    setIsCodeBlockToolbarExiting(false);
                  }, 150);
                }, 100);
              }}
              isHovered={
                !authoringOff
                && inputMethod !== 'pinpoint'
                && !vimOwnsDocumentNavigation
                && codeBlockToolbar?.block.id === group.block.id
              }
            />
          ) : (
            (() => {
              const question = questionIndex.byBlock.get(group.block.id);
              const hostCard = question && renderQuestionCard
                ? renderQuestionCard(question, answersByKey.get(question.question.key))
                : !question && group.block.type === 'directive' && renderDirectiveBlock
                  ? renderDirectiveBlock(group.block)
                  : undefined;
              if (hostCard !== undefined) {
                return (
                  <div key={group.block.id} data-block-id={group.block.id} data-block-type="directive" className={textCommentsOnly && !directiveBlockTextComments?.(group.block) ? 'relative annotation-exclude' : 'relative'} {...sourceLineAttrs(group.block)}>
                    {hostCard}
                  </div>
                );
              }
              const rendered = (
                <BlockRenderer
                  imageBaseDir={imageBaseDir}
                  onImageClick={onBlockImageClick}
                  key={group.block.id}
                  block={group.block}
                  onOpenLinkedDoc={onOpenLinkedDoc}
                  onOpenCodeFile={onOpenCodeFile}
                  onNavigateAnchor={scrollToAnchor}
                  onToggleCheckbox={readOnly ? undefined : onToggleCheckbox}
                  checkboxOverrides={checkboxOverrides}
                  githubRepo={linkRepo?.display}
                  repoHost={linkRepo?.host}
                  headingAnchorId={headingSlugMap.get(group.block.id)}
                  question={question}
                  questionTotal={questionIndex.total}
                  questionAnswer={question ? answersByKey.get(question.question.key) : undefined}
                  onAnswerQuestion={readOnly || (question && questionReadOnly?.(question)) ? undefined : onAnswerQuestion}
                  onSaveQuestionAnswer={readOnly || (question && questionReadOnly?.(question)) ? undefined : onSaveQuestionAnswer}
                  saveQuestionAnswerLabel={saveQuestionAnswerLabel}
                  renderQuestionFooter={asksQuestion(group.block) ? renderQuestionFooter : undefined}
                  questionDecisionRecording={question ? questionDecisionRecording?.(question) : undefined}
                  questionDecisionScope={questionDecisionScope}
                  onToggleQuestionDecisionRecording={readOnly || (question && (questionDecisionLocked?.(question) || questionReadOnly?.(question))) ? undefined : onToggleQuestionDecisionRecording}
                  onOpenQuestionDecision={readOnly || (question && (questionDecisionLocked?.(question) || questionReadOnly?.(question))) ? undefined : onOpenQuestionDecision}
                  questionStatusTag={questionStatusTag}
                  questionStatusLabel={questionStatusLabel}
                  renderQuestionBelowPrompt={renderQuestionBelowPrompt}
                  renderQuestionAfterChoices={renderQuestionAfterChoices}
                  questionContractLines={questionContractLines}
                  questionPictureChoices={questionPictureChoices}
                  questionPictureBadge={questionPictureBadge}
                  onQuestionPictureZoom={onQuestionPictureZoom}
                  onQuestionPictureView={onQuestionPictureView}
                  questionPictureSize={questionPictureSize}
                  questionAcceptBehavior={questionAcceptBehavior}
                  questionLayout={questionLayout}
                  questionCompact={questionCompact}
                />
              );
              // `textComments`: a question card's words are not commented on
              // (its own controls already are excluded) unless the host asks
              // for them (`questionTextComments`); a box-less wrapper keeps
              // its layout.
              if (question && textCommentsOnly && !questionTextComments) {
                return (
                  <div key={group.block.id} className="annotation-exclude" style={{ display: 'contents' }}>
                    {rendered}
                  </div>
                );
              }
              return rendered;
            })()
          )
        ))}

        {footnotes && (
          <FootnoteList
            index={footnotes}
            imageBaseDir={imageBaseDir}
            onImageClick={onBlockImageClick}
            onOpenLinkedDoc={onOpenLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            githubRepo={linkRepo?.display}
            repoHost={linkRepo?.host}
            onNavigateAnchor={scrollToAnchor}
          />
        )}

        {/* Text selection toolbar */}
        {selectionMarksOn && !hostComposes && toolbarState && (
          <ToolbarErrorBoundary>
            <AnnotationToolbar
              element={toolbarState.element}
              positionMode="center-above"
              commentsReadOnly={commentsLocked || undefined}
              commentOnly={textCommentsOnly || undefined}
              showDelete={textCommentsOnly && textDeletions ? true : undefined}
              onAnnotate={handleAnnotate}
              onClose={handleToolbarClose}
              onRequestComment={handleRequestComment}
              onQuickLabel={handleQuickLabel}
              selectionActions={selectionActions}
              selectionActionsIcon={selectionActionsIcon}
              onSide={onSide}
              sideButton={sideButton}
              quickLabels={quickLabels}
              copyText={toolbarState.selectionText}
              getRichCopy={getRichCopyEnabled() ? toolbarState.getRichCopy : undefined}
              touchAnchorRect={toolbarState.getAnchorRect}
              touchSide={toolbarState.touchSide}
              // Copy-only (`commentsReadOnly`): the Copy button is the toolbar.
              hideCopyButton={!isTouchDevice && !commentsLocked}
              closeOnScrollOut
            />
          </ToolbarErrorBoundary>
        )}

        {/* The second way to select with a finger (off by default): the same toolbar, above the selection while it is still the system's */}
        {selectionMarksOn && !hostComposes && touchSelectionOffer && (
          <ToolbarErrorBoundary>
            <TouchSelectionToolbar
              offer={touchSelectionOffer}
              commentsReadOnly={commentsLocked || undefined}
              commentOnly={textCommentsOnly || undefined}
              showDelete={textCommentsOnly && textDeletions ? true : undefined}
              selectionActions={selectionActions}
              selectionActionsIcon={selectionActionsIcon}
              onSide={onSide}
              sideButton={sideButton}
              quickLabels={quickLabels}
            />
          </ToolbarErrorBoundary>
        )}

        {/* Table hover toolbar */}
        {hoveredTable && !toolbarState && (
          <TableToolbar
            element={hoveredTable.element}
            markdown={hoveredTable.block.content}
            isExiting={isTableToolbarExiting}
            onExpand={() => {
              setPopoutTable(hoveredTable.block);
              setHoveredTable(null);
              setIsTableToolbarExiting(false);
              if (tableHoverTimeoutRef.current) {
                clearTimeout(tableHoverTimeoutRef.current);
                tableHoverTimeoutRef.current = null;
              }
            }}
            onMouseEnter={() => {
              if (tableHoverTimeoutRef.current) {
                clearTimeout(tableHoverTimeoutRef.current);
                tableHoverTimeoutRef.current = null;
              }
              setIsTableToolbarExiting(false);
            }}
            onMouseLeave={() => {
              tableHoverTimeoutRef.current = setTimeout(() => {
                setIsTableToolbarExiting(true);
                setTimeout(() => {
                  setHoveredTable(null);
                  setIsTableToolbarExiting(false);
                }, 150);
              }, 100);
            }}
          />
        )}

        {/* Code block hover toolbar */}
        {!authoringOff
          && codeBlockToolbar
          && !toolbarState
          && !(vimOwnsDocumentNavigation && codeBlockToolbar.activation === 'pointer')
          && (
            <ToolbarErrorBoundary>
              <AnnotationToolbar
                element={codeBlockToolbar.element}
                positionMode="top-right"
                onAnnotate={handleCodeBlockAnnotate}
                onClose={handleCodeBlockToolbarClose}
                onRequestComment={handleCodeBlockRequestComment}
                onQuickLabel={handleCodeBlockQuickLabel}
                selectionActions={selectionActions}
                selectionActionsIcon={selectionActionsIcon}
                quickLabels={quickLabels}
                isExiting={isCodeBlockToolbarExiting}
                onMouseEnter={() => {
                  if (hoverTimeoutRef.current) {
                    clearTimeout(hoverTimeoutRef.current);
                    hoverTimeoutRef.current = null;
                  }
                  setIsCodeBlockToolbarExiting(false);
                }}
                onMouseLeave={() => {
                  if (codeBlockToolbar.activation === 'keyboard') return;
                  hoverTimeoutRef.current = setTimeout(() => {
                    setIsCodeBlockToolbarExiting(true);
                    setTimeout(() => {
                      setCodeBlockToolbar(null);
                      setIsCodeBlockToolbarExiting(false);
                    }, 150);
                  }, 100);
                }}
              />
            </ToolbarErrorBoundary>
          )}

        {/* Table popout dialog — portaled into containerRef so annotations */}
        {/* can walk into its text nodes the same way they do the inline table. */}
        {popoutTable && (
          <TablePopout
            block={popoutTable}
            open={!!popoutTable}
            onClose={() => setPopoutTable(null)}
            container={containerRef.current}
            imageBaseDir={imageBaseDir}
            onImageClick={onBlockImageClick}
            onOpenLinkedDoc={onOpenLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            githubRepo={linkRepo?.display}
            repoHost={linkRepo?.host}
            onNavigateAnchor={scrollToAnchor}
          />
        )}

        {/* Pinpoint hover overlay */}
        {(inputMethod === 'pinpoint' || vim.activeTarget) && (
          <PinpointOverlay
            target={pinpointOverlayTarget}
            containerRef={containerRef}
          />
        )}
        {vimModeActive && (
          <VimModeOverlay
            containerRef={containerRef}
            inputMethod={inputMethod}
            state={vim.state}
            focused={vim.focused}
            hudEnabled={vimHudEnabled}
            keyPanelEnabled={vimHudKeyPanelEnabled}
            hudCommand={vim.hudCommand}
            activeTarget={vim.activeTarget}
            helpOpen={vim.helpOpen}
            onHelpOpenChange={vim.onHelpOpenChange}
            onKeyPanelHide={
              onVimHudKeyPanelChange
                ? () => onVimHudKeyPanelChange(false)
                : undefined
            }
            onHudFocusLeave={vim.onHudFocusLeave}
          />
        )}

        {/* Comment popover — hook handles text selection, Viewer handles global + code block */}
        {selectionCommentsOn && !hostComposes && hookCommentPopover && (
            <CommentPopover
              anchorEl={hookCommentPopover.anchorEl}
              contextText={hookCommentPopover.contextText}
              isGlobal={false}
              initialText={hookCommentPopover.initialText || suggestComment?.(hookCommentPopover.selectedText ?? hookCommentPopover.contextText) || undefined}
              draftKey={`plan:${commentDraftScope}:${hookCommentPopover.draftKey}`}
              onSubmit={hookCommentSubmit}
              onClose={hookCommentClose}
              within={commentWithin}
              mentionSource={mentionSource}
              allowImages={allowImages}
              skillReferences
              onAskAI={onAskAI}
              askAIContext={{
                kind: 'selection',
                label: 'Selected text',
                text: hookCommentPopover.selectedText ?? hookCommentPopover.contextText,
                sourcePath: linkedDocInfo?.filepath ?? sourceInfo,
                ...selectionSourceLines(
                  blocks,
                  hookCommentPopover.blockIds ?? [],
                  hookCommentPopover.selectedText,
                  hookCommentPopover.startOffset,
                ),
              }}
            />
          )}
        {!authoringOff && viewerCommentPopover && (
          <CommentPopover
            anchorEl={viewerCommentPopover.anchorEl}
            contextText={viewerCommentPopover.contextText}
            isGlobal={viewerCommentPopover.isGlobal}
            initialText={viewerCommentPopover.initialText}
            draftKey={`plan:${commentDraftScope}:${
              viewerCommentPopover.isGlobal
                ? 'global'
                : `code-block:${viewerCommentPopover.codeBlock?.block.id ?? viewerCommentPopover.contextText}`
            }`}
            onSubmit={handleViewerCommentSubmit}
            onClose={handleViewerCommentClose}
            within={commentWithin}
            mentionSource={mentionSource}
            allowImages={allowImages}
            skillReferences
            onAskAI={onAskAI}
            askAIContext={{
              kind: viewerCommentPopover.isGlobal ? 'general' : 'selection',
              label: viewerCommentPopover.isGlobal ? 'Document' : 'Code block',
              text: viewerCommentPopover.selectedText,
              sourcePath: linkedDocInfo?.filepath ?? sourceInfo,
              ...(!viewerCommentPopover.isGlobal && viewerCommentPopover.codeBlock
                ? selectionSourceLines(blocks, [viewerCommentPopover.codeBlock.block.id])
                : null),
            }}
          />
        )}

        {/* Quick Label floating picker — hook handles text selection, Viewer handles code blocks */}
        {selectionCommentsOn && !hostComposes && hookQuickLabelPicker && (
          <FloatingQuickLabelPicker
            anchorEl={hookQuickLabelPicker.anchorEl}
            cursorHint={hookQuickLabelPicker.cursorHint}
            onSelect={hookFloatingQuickLabel}
            onDismiss={hookQuickLabelPickerDismiss}
          />
        )}
        {!authoringOff && codeBlockQuickLabelPicker && (
          <FloatingQuickLabelPicker
            anchorEl={codeBlockQuickLabelPicker.anchorEl}
            onSelect={(label: QuickLabel) => {
              const codeEl = codeBlockQuickLabelPicker.codeBlock.element.querySelector('code');
              if (codeEl) {
                applyCodeBlockAnnotation(
                  codeBlockQuickLabelPicker.codeBlock.block.id, codeEl, AnnotationType.COMMENT,
                  `${label.emoji} ${label.text}`, undefined, true, label.tip
                );
              }
              setCodeBlockQuickLabelPicker(null);
              window.getSelection()?.removeAllRanges();
            }}
            onDismiss={() => {
              setCodeBlockQuickLabelPicker(null);
              window.getSelection()?.removeAllRanges();
            }}
          />
        )}
        {/* Mounted while drafts are on, so a badge that opened its comment gets focus back as it closes. */}
        {visibleDrafts && (
          <CommentDraftBadges drafts={commentDrafts} highlighterRef={highlighterRef} containerRef={containerRef} onOpen={reopenCommentDraft} />
        )}
      </article>

      {/* Image lightbox */}
      {lightbox && createPortal(
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          images={lightbox.images}
          regions={regionHost}
          onClose={closeLightbox}
        />,
        document.body
      )}
    </div>
    </QuestionFences>
    </FootnoteProvider>
    </RefUserLinksContext.Provider>
    </CommentDraftScopeContext.Provider>
    </DiagramAnchorClaimsContext.Provider>
    </LocalLinkContext.Provider>
    </CodePathValidationContext.Provider>
  );
});
