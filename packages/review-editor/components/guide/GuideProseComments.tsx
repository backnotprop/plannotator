import React, { useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { GuideAwayContext } from './guideAway';
import { createPortal } from 'react-dom';
import type { Annotation, CodeAnnotation, GuideProseAnchor, ImageAttachment } from '@plannotator/ui/types';
import { AnnotationType } from '@plannotator/ui/types';
import { CommentPopover, restoreCommentDraft } from '@plannotator/ui/components/CommentPopover';
import { useAnnotationHighlighter } from '@plannotator/ui/hooks/useAnnotationHighlighter';
import type { GuideHostValue, GuideProseWhere } from '@plannotator/guide-viewer/host';
import type { GuideProseComment } from '../../reviewDecision';

type AddProseComment = (text: string, prose: GuideProseComment, images?: ImageAttachment[]) => boolean | void;

/** A comment on the guide's prose, as the text highlighter sees it. */
function toHighlighterAnnotation(ann: CodeAnnotation, anchor: GuideProseAnchor): Annotation {
  return {
    id: ann.id,
    blockId: '',
    startOffset: 0,
    endOffset: 0,
    type: AnnotationType.COMMENT,
    text: ann.text,
    originalText: anchor.originalText,
    createdA: ann.createdAt,
    author: ann.author,
    ...(anchor.startMeta && anchor.endMeta ? { startMeta: anchor.startMeta, endMeta: anchor.endMeta } : {}),
  };
}

/** True when `anchor` points into the block of prose at `where` (chapters by place, never by title: two may share one). */
function isAt(anchor: GuideProseAnchor, where: GuideProseWhere): boolean {
  return where.kind === 'overview' ? anchor.chapterIndex === undefined : anchor.chapterIndex === where.index;
}

/** What a selection's comment points at, as `CodeAnnotation.guideProse` stores it. */
function proseAnchor(ann: Annotation, where: GuideProseWhere): GuideProseAnchor {
  return {
    originalText: ann.originalText,
    ...(where.kind === 'chapter' ? { chapterIndex: where.index, chapter: where.title } : {}),
    ...(ann.startMeta && ann.endMeta ? { startMeta: ann.startMeta, endMeta: ann.endMeta } : {}),
  };
}

/**
 * One block of the guide's prose (the overview's text, a chapter's text),
 * made commentable: selecting words opens the comment box, as on the PR
 * description (`AnnotatableDescription`). A comment is a global comment that
 * carries the quote and its chapter (`CodeAnnotation.guideProse`), so the
 * guide's Global comments list shows it, drafts keep it, undo covers it, and
 * the export quotes it under the chapter.
 *
 * The wrapper draws no box of its own (`display: contents`), so the prose
 * keeps the layout the guide gave it. Marks are painted again whenever the
 * block mounts (a chapter opened again) or its comments change.
 */
const GuideProseComments: React.FC<{
  where: GuideProseWhere;
  /** The review's comments on the guide's prose, every block's; this block shows its own. */
  annotations: readonly CodeAnnotation[];
  /** Commit a comment; false drops it. */
  onAdd: AddProseComment;
  onSelect?: (id: string | null) => void;
  selectedId: string | null;
  children: React.ReactNode;
}> = ({ where, annotations, onAdd, onSelect, selectedId, children }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  // Left for a file outside the review: the open box is not drawn over the file; it and its words come back with the guide.
  const away = useContext(GuideAwayContext);
  const whereKey = where.kind === 'chapter' ? where.index : 'overview';
  const highlighterAnnotations = useMemo(
    () => annotations.flatMap((ann) => (ann.guideProse && isAt(ann.guideProse, where) ? [toHighlighterAnnotation(ann, ann.guideProse)] : [])),
    [annotations, whereKey], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // The highlighter paints the mark before it hands the comment over; a comment not added takes its mark with it.
  const removeHighlightRef = useRef<(id: string) => void>(() => {});
  const whereRef = useRef(where);
  whereRef.current = where;
  // The open composer's draft key: the highlighter closes the composer before it hands the comment over.
  const draftKeyRef = useRef<string | null>(null);
  const handleAdd = useCallback(
    (ann: Annotation) => {
      const text = ann.text ?? '';
      const added = (!!text.trim() || !!ann.images?.length) && onAdd(text, { id: ann.id, guideProse: proseAnchor(ann, whereRef.current) }, ann.images) !== false;
      if (added) return;
      removeHighlightRef.current(ann.id);
      // A refused add puts the words back as the draft, so the composer on those words shows them again.
      if (draftKeyRef.current) restoreCommentDraft(draftKeyRef.current, text, ann.images);
    },
    [onAdd],
  );

  const hook = useAnnotationHighlighter({
    containerRef,
    annotations: highlighterAnnotations,
    onAddAnnotation: handleAdd,
    onSelectAnnotation: onSelect,
    selectedAnnotationId: selectedId,
    mode: 'comment',
    verifyRestoredContent: true,
  });
  removeHighlightRef.current = hook.removeHighlight;

  // Reconcile marks off the store, as AnnotatableDescription does: paint new
  // ones (idempotent) and remove the marks of deleted comments.
  const prevIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const ids = new Set(highlighterAnnotations.map((ann) => ann.id));
    for (const id of prevIdsRef.current) {
      if (!ids.has(id)) hook.removeHighlight(id);
    }
    hook.applyAnnotations(highlighterAnnotations);
    prevIdsRef.current = ids;
  }, [highlighterAnnotations]); // eslint-disable-line react-hooks/exhaustive-deps

  const popover = hook.commentPopover;
  // The words typed survive a close (Escape, a click outside, the chapter folded) until they are saved. The
  // highlighter's key places the words inside this block, so the block's place is part of the key.
  const draftKey = popover ? `guide-prose:${whereKey}:${popover.draftKey}` : null;
  draftKeyRef.current = draftKey;
  return (
    <div ref={containerRef} className="contents" data-guide-prose-comments={whereKey}>
      {children}
      {popover && !away &&
        createPortal(
          <CommentPopover
            anchorEl={popover.anchorEl}
            contextText={popover.contextText}
            initialText={popover.initialText}
            draftKey={draftKey ?? undefined}
            isGlobal={false}
            onSubmit={hook.handleCommentSubmit}
            onClose={hook.handleCommentClose}
          />,
          document.body,
        )}
    </div>
  );
};

/**
 * The guide host's `renderProse` for the review app: every block of the
 * guide's prose takes select-to-comment (`GuideProseComments`).
 * `generalAnnotations` are the review's `scope: 'general'` comments.
 *
 * Without `onAdd` (a decision is in flight or went) there is no hook at all:
 * the prose is drawn as it is, with nothing to select into, so no composer
 * opens only to drop the words on Save.
 */
export function useGuideProseRenderer(
  generalAnnotations: readonly CodeAnnotation[],
  onAdd: AddProseComment | undefined,
  onShow: ((id: string) => void) | undefined,
  selectedId: string | null,
): GuideHostValue['renderProse'] {
  const annotations = useMemo(() => generalAnnotations.filter((a) => a.guideProse), [generalAnnotations]);
  const onSelect = useCallback((id: string | null) => {
    if (id) onShow?.(id);
  }, [onShow]);
  return useMemo(
    () =>
      onAdd
        ? (prose: React.ReactNode, where: GuideProseWhere) => (
            <GuideProseComments where={where} annotations={annotations} onAdd={onAdd} onSelect={onSelect} selectedId={selectedId}>
              {prose}
            </GuideProseComments>
          )
        : undefined,
    [annotations, onAdd, onSelect, selectedId],
  );
}
