import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { parseDiagramAnchor, type DiagramAnchor } from '@plannotator/core/diagram-anchor';
import { AnnotationType, type Annotation, type Block, type HostDraft } from '../../types';
import { generateId } from '../../utils/generateId';
import { getIdentity } from '../../utils/identity';
import { sourceLineAttrs } from '../../utils/sourceLineAttrs';
import type { CommentAskAIHandler } from '../CommentPopover';
import { PopoutDialog } from '../PopoutDialog';
import { NativeDiagramReview, type NativeDiagramAskContext, type NativeDiagramPartAction, type NativeDiagramPartContext } from './NativeDiagramReview';
import type { NativeDiagramAnchor, NativeDiagramFileReference } from './nativeDiagramDrawing';

/** A part as a question about it names it (`onAskAI`'s context), and the drawing it is in. */
export interface NativeDiagramPartScope extends NativeDiagramPartContext {
  label: string;
  text: string;
  diagramScope: string;
  detail: string;
  sourcePath?: string;
}

/** A host's own action on a part (`NativeDiagramReview`'s `partActions`), given the part as `onAskAI` would name it. */
export interface NativeDiagramBlockPartAction {
  label: string;
  icon: ReactNode;
  iconOnly?: boolean;
  /**
   * The selector of the surface the action opens over the drawing (a chat window): the card and the drawing opened
   * large stay, and a press in that surface does not close the pop-out. Absent: both close, for the host's own surface.
   */
  relatedSurface?: string;
  onPart: (scope: NativeDiagramPartScope) => void;
}

function diagramPartScope(context: Omit<NativeDiagramAskContext, 'question'>) {
  return {
    label: context.part ? `Diagram ${context.part.kind}` : 'Diagram',
    text: context.part?.title ?? context.title,
    diagramScope: [`Diagram: ${context.title.slice(0, 160)}`, context.assetId && `Asset: ${context.assetId.slice(0, 160)}`,
      context.part && `${context.part.kind}: ${context.part.title.slice(0, 160)} (${context.part.id.slice(0, 160)})`,
      context.part?.from && context.part.to && `Connection: ${context.part.from.slice(0, 160)} → ${context.part.to.slice(0, 160)}`,
    ].filter(Boolean).join('\n'),
    detail: [context.title, context.assetId && `Asset: ${context.assetId}`, context.part && JSON.stringify({
      kind: context.part.kind, id: context.part.id, title: context.part.title, from: context.part.from, to: context.part.to,
      refs: context.part.refs.slice(0, 12),
    }).slice(0, 6000), context.description.slice(0, 6000)].filter(Boolean).join('\n'),
  };
}

export function nativeReviewAnchor(part: NativeDiagramAnchor): DiagramAnchor {
  const kind = part.kind === 'link' ? 'edge' : part.kind === 'group' ? 'cluster' : 'node';
  return {
    v: 1, family: 'plannotator-diagram', kind, id: part.id, label: part.title,
    sourceLine: null, point: { kind: part.kind, x: part.x, y: part.y },
  };
}

interface NativeDiagramBlockProps {
  block: Block;
  annotations: readonly Annotation[];
  selectedAnnotationId?: string | null;
  onSelectAnnotation?: (id: string | null) => void;
  onAddAnnotation?: (annotation: Annotation) => void | boolean | Promise<void | boolean>;
  onDeleteAnnotation?: (id: string) => void | boolean | Promise<void | boolean>;
  onEditAnnotation?: (id: string, updates: Partial<Annotation>) => void | boolean | Promise<void | boolean>;
  onAskAI?: CommentAskAIHandler & { destination?: 'thread'; relatedSurface?: string };
  /** Opt-in: the host's own actions on a part, in its card after Comment (a thread's Reply that quotes it). */
  partActions?: readonly NativeDiagramBlockPartAction[];
  onOpenFile?: (ref: NativeDiagramFileReference) => void;
  /** Supplied by an Inbox message when a newer edition has been sent. */
  onOpenLatest?: () => void;
  latestEdition?: ReactNode;
  expandedOnly?: boolean;
  renderExpandedFile?: (ref: NativeDiagramFileReference, close: () => void) => ReactNode;
  sourcePath?: string;
  onHostDraft?: (draft: HostDraft | null) => void;
  onRestoreReport?: (report: { attempted: string[]; unanchored: string[] }) => void;
  /** Use the shorter, scroll-friendly canvas when a whole file is embedded in a message. */
  embedded?: boolean;
  /**
   * Opt-in: whether `annotation` is one of this fence's comments. Absent: `annotation.blockId === block.id`.
   * The block asks only about itself, so a function that says yes for two fences draws the comment on both;
   * `Viewer`'s `nativeDiagramMatch` names one fence per comment, so it never does.
   */
  match?: (annotation: Annotation, block: Block) => boolean;
  /**
   * Opt-in: `'host'` keeps every comment note and comment editor out of the frame (`NativeDiagramReview` `notes`).
   * A new comment's part stays lit while the host composes, until the host calls the draft's `cancel`, or the
   * drafted annotation (same id) arrives in `annotations`.
   */
  notes?: 'frame' | 'host';
  /**
   * Opt-in: a frame's pins moved (`NativeDiagramReview` `onPinsMove`): `'inline'` for the fence on the page,
   * `'popout'` for the drawing opened large. Also called with `'inline'` when the pop-out closes.
   */
  onPinsMove?: (view: 'inline' | 'popout') => void;
  /** Opt-in: where the pop-out portals, for a theme scoped to an ancestor. Absent: `document.body`. */
  popoutContainer?: HTMLElement | null;
  /**
   * Opt-in: the host's own column beside the drawing in the pop-out (right of the canvas; under it in a narrow
   * window), with its own scroll. `close` closes the pop-out. Absent: the pop-out is the drawing alone.
   */
  renderExpandedAside?: (close: () => void) => ReactNode;
  /**
   * Opt-in: on the page the drawing is a poster (`NativeDiagramReview`'s `poster`): one clean picture, one button that
   * opens the pop-out, where all of the drawing's work happens. Absent: the interactive frame, as before.
   */
  poster?: boolean;
  /** Opt-in: a part's card is a small popover (`NativeDiagramReview`'s `compactCard`), on the page and in the pop-out. */
  compactCard?: boolean;
}

export function NativeDiagramBlock({
  block, annotations, selectedAnnotationId, onSelectAnnotation, onAddAnnotation,
  onEditAnnotation, onDeleteAnnotation, onAskAI, partActions, onOpenFile, onOpenLatest, latestEdition, expandedOnly, renderExpandedFile, sourcePath, onRestoreReport, onHostDraft, embedded = false,
  match, notes, onPinsMove, popoutContainer, renderExpandedAside, poster, compactCard,
}: NativeDiagramBlockProps) {
  const [expanded, setExpanded] = useState(false);
  const [showLatest, setShowLatest] = useState(false);
  function closeExpanded() { setExpanded(false); setShowLatest(false); }
  const [part, setPart] = useState<NativeDiagramAnchor | null>(null);
  // `onPinsMove`: the inline pins are where the host aligns again once the pop-out closes.
  const pinsMove = useRef(onPinsMove);
  pinsMove.current = onPinsMove;
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    if (wasExpanded.current === expanded) return;
    wasExpanded.current = expanded;
    if (expanded || !pinsMove.current) return;
    const frame = requestAnimationFrame(() => pinsMove.current?.('inline'));
    return () => cancelAnimationFrame(frame);
  }, [expanded]);
  const inlinePinsMove = useCallback(() => pinsMove.current?.('inline'), []);
  const popoutPinsMove = useCallback(() => pinsMove.current?.('popout'), []);
  // Host-owned notes: the host's draft (by its annotation's id) ends when that annotation is added.
  const hostDraftId = useRef<string | null>(null);
  useEffect(() => {
    const id = hostDraftId.current;
    if (id === null || !annotations.some(a => a.id === id)) return;
    hostDraftId.current = null;
    setPart(null);
  }, [annotations]);
  const comments = useMemo(() => annotations.flatMap((a) => {
    if (match ? !match(a, block) : a.blockId !== block.id) return [];
    const anchor = parseDiagramAnchor(a.diagramAnchor);
    if (!anchor?.point || !anchor.id) return [];
    return [{ id: a.id, createdAt: a.createdA, text: a.text ?? '', anchor: { ...anchor.point, id: anchor.id, title: anchor.label } }];
  // Updating a saved Inbox row can move it to the end of the store's result. Keep its pin number.
  }).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)), [annotations, block.id, match && block, match]);

  const annotationFor = (anchor: NativeDiagramAnchor, text: string): Annotation => ({
    id: generateId(),
    blockId: block.id, startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT,
    originalText: anchor.title, text, diagramAnchor: nativeReviewAnchor(anchor), createdA: Date.now(), author: getIdentity(),
  });
  const pendingCreates = useRef(new Map<string, Annotation>());
  const create = onAddAnnotation && (async (anchor: NativeDiagramAnchor, text: string) => {
    const key = JSON.stringify([block.id, anchor.kind, anchor.id, anchor.x, anchor.y]);
    // Reuse the ID when a save reached the peer but its acknowledgment did not arrive.
    const next = pendingCreates.current.get(key) ?? annotationFor(anchor, text);
    pendingCreates.current.set(key, next);
    const saved = await onAddAnnotation({ ...next, text });
    if (saved !== false) pendingCreates.current.delete(key);
    return saved;
  });
  const request = onHostDraft && ((anchor: NativeDiagramAnchor) => {
    const annotation = annotationFor(anchor, '');
    if (notes !== 'host') {
      onHostDraft({ annotation, intent: 'compose', label: anchor.title, cancel: () => setPart(null) });
      return;
    }
    hostDraftId.current = annotation.id;
    onHostDraft({
      annotation, intent: 'compose', label: anchor.title,
      // A draft already replaced by a newer one ignores it (`HostDraft.cancel`).
      cancel: () => {
        if (hostDraftId.current !== annotation.id) return;
        hostDraftId.current = null;
        setPart(null);
      },
    });
  });
  // The part handed over was let go before a word was written (a double click zooms to it): the draft closes, as any
  // viewer's does (`onHostDraft(null)`); a host whose box already holds words keeps them.
  const cancelRequest = onHostDraft && (() => {
    hostDraftId.current = null;
    onHostDraft(null);
  });
  const ask = onAskAI && (async (context: NativeDiagramAskContext) => {
    const accepted = await onAskAI(context.question, { kind: 'selection', ...diagramPartScope(context), sourcePath });
    // A thread send stays on the drawing. A side chat can stay above it when the host supplies its selector.
    if (expanded && accepted !== false && !onAskAI.relatedSurface && onAskAI.destination !== 'thread') closeExpanded();
    return accepted;
  });
  // A host's part action takes the person to the host's own surface: the drawing opened large closes first, unless the
  // action opens its surface over the drawing.
  // Such an action puts the focus in the host's box: the pop-out's close leaves it there, not back on the drawing.
  const handedOff = useRef(false);
  const actions = partActions?.map((action): NativeDiagramPartAction => ({ label: action.label, icon: action.icon, iconOnly: action.iconOnly,
    stays: !!action.relatedSurface,
    onPart: (context) => {
      if (expanded && !action.relatedSurface) { handedOff.current = true; closeExpanded(); }
      action.onPart({ ...context, ...diagramPartScope(context), sourcePath });
    } }));
  const relatedSurface = onAskAI?.relatedSurface ?? partActions?.find(action => action.relatedSurface)?.relatedSurface;
  const resolved = useCallback((map: ReadonlyMap<string, boolean>) => {
    if (map.size) onRestoreReport?.({ attempted: [...map.keys()], unanchored: [...map].filter(([, found]) => !found).map(([id]) => id) });
  }, [onRestoreReport]);
  const viewer = {
    source: block.content, comments, onCreateComment: create, onRequestComment: request, onCancelRequest: cancelRequest,
    onDeleteComment: onDeleteAnnotation,
    onEditComment: onEditAnnotation && ((id: string, text: string) => onEditAnnotation(id, { text })),
    selectedCommentId: selectedAnnotationId, onSelectComment: onSelectAnnotation,
    selectedPart: part, onSelectPart: setPart, onAskAI: ask, askDestination: onAskAI?.destination, partActions: actions,
    onOpenFile: onOpenFile && ((ref: NativeDiagramFileReference) => {
      if (expanded && !renderExpandedFile) closeExpanded();
      onOpenFile(ref);
    }),
    onResolutionChange: resolved, onOpenLatest, notes, compactCard,
  };
  const inline = embedded || block.diagramSourceLineOffset !== 0;
  const expandedView = <ExpandedView viewer={viewer} renderFile={renderExpandedFile}
    onOpenLatest={latestEdition ? () => setShowLatest(true) : onOpenLatest}
    onPinsMove={onPinsMove && popoutPinsMove} aside={expanded || expandedOnly ? renderExpandedAside?.(closeExpanded) : undefined} />;
  if (expandedOnly) return expandedView;
  return (
    <div className="annotation-exclude my-5 relative" data-block-id={block.id} data-pinpoint-ignore="" data-diagram-block="plannotator-diagram" {...sourceLineAttrs(block)}>
      {/* The frame hugs the drawing at its width: in a message up to the old height, else up to the room left on screen. */}
      {poster
        ? <NativeDiagramReview {...viewer} inline={inline} poster={() => setExpanded(true)} />
        : <NativeDiagramReview {...viewer} inline={inline} frame={inline ? 'inline' : 'page'} className={inline ? "min-h-48 max-h-[min(65vh,32rem)]" : "min-h-48"} onPinsMove={onPinsMove && inlinePinsMove}
          onExpand={() => setExpanded(true)} />}
      {expanded && <PopoutDialog open title="Diagram" relatedSurface={relatedSurface} onClose={closeExpanded} container={popoutContainer}
        returnFocus={partActions ? () => { const back = !handedOff.current; handedOff.current = false; return back; } : undefined}
        className="h-[calc(var(--pn-viewport-height,100dvh)-2rem)] w-[calc(100vw-2rem)] max-w-none"
        dataAttributes={{ 'data-diagram-popout': '', 'data-block-id': block.id }}>
        {showLatest && latestEdition ? latestEdition : expandedView}
      </PopoutDialog>}
    </div>
  );
}

function ExpandedView({ viewer, renderFile, onOpenLatest, onPinsMove, aside }: {
  viewer: ComponentProps<typeof NativeDiagramReview>;
  renderFile?: NativeDiagramBlockProps['renderExpandedFile'];
  onOpenLatest?: () => void;
  onPinsMove?: () => void;
  /** The host's column (`renderExpandedAside`); `undefined` or `null`: none, and the markup is today's. */
  aside?: ReactNode;
}) {
  const [reference, setReference] = useState<NativeDiagramFileReference | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  function closeFile() {
    setReference(null);
    opener.current?.focus({ preventScroll: true });
  }
  const hasAside = aside !== undefined && aside !== null;
  return <div className={hasAside ? 'ndr-expanded ndr-expanded-with-aside' : 'ndr-expanded'}>
    <NativeDiagramReview {...viewer} onOpenLatest={onOpenLatest} onPinsMove={onPinsMove} className="flex-1 min-h-0 min-w-0"
      onOpenFile={renderFile && viewer.onOpenFile ? ref => {
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setReference(ref);
      } : viewer.onOpenFile} />
    {reference && renderFile && <aside className="ndr-expanded-file" aria-label={reference.path}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFile(); } }}>
      {renderFile(reference, closeFile)}
    </aside>}
    {hasAside && <div className="ndr-expanded-aside" data-native-aside="">{aside}</div>}
  </div>;
}
