import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Annotation, CodeAnnotation, GuideProseAnchor } from '@plannotator/ui/types';
import { AnnotationType } from '@plannotator/ui/types';
import { CommentPopover } from '@plannotator/ui/components/CommentPopover';
import { useAnnotationHighlighter } from '@plannotator/ui/hooks/useAnnotationHighlighter';
import type { GuideHostValue, GuideProseWhere } from '@plannotator/guide-viewer/host';
import type { GuideProseComment } from '../../reviewDecision';

type AddProseComment = (text: string, prose: GuideProseComment) => boolean | void;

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

/** What a selection's comment points at, as `CodeAnnotation.guideProse` stores it. */
function proseAnchor(ann: Annotation, chapter: string | undefined): GuideProseAnchor {
  return {
    originalText: ann.originalText,
    ...(chapter !== undefined ? { chapter } : {}),
    ...(ann.startMeta && ann.endMeta ? { startMeta: ann.startMeta, endMeta: ann.endMeta } : {}),
  };
}

/** Hands a selection's comment to `onAdd`; false when it was not added (no words, or refused). */
function addProseComment(ann: Annotation, chapter: string | undefined, onAdd: AddProseComment | undefined): boolean {
  if (!onAdd || !ann.text?.trim()) return false;
  return onAdd(ann.text, { id: ann.id, guideProse: proseAnchor(ann, chapter) }) !== false;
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
  /** Commit a comment; false or absent drops it (a decision is in flight or went). */
  onAdd?: AddProseComment;
  onSelect?: (id: string | null) => void;
  selectedId: string | null;
  children: React.ReactNode;
}> = ({ where, annotations, onAdd, onSelect, selectedId, children }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const chapter = where.kind === 'chapter' ? where.title : undefined;
  const highlighterAnnotations = useMemo(
    () => annotations.flatMap((ann) => (ann.guideProse && ann.guideProse.chapter === chapter ? [toHighlighterAnnotation(ann, ann.guideProse)] : [])),
    [annotations, chapter],
  );

  // The highlighter paints the mark before it hands the comment over; a comment not added takes its mark with it.
  const removeHighlightRef = useRef<(id: string) => void>(() => {});
  const handleAdd = useCallback(
    (ann: Annotation) => {
      if (!addProseComment(ann, chapter, onAdd)) removeHighlightRef.current(ann.id);
    },
    [onAdd, chapter],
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
  return (
    <div ref={containerRef} className="contents" data-guide-prose-comments={where.kind === 'chapter' ? where.index : 'overview'}>
      {children}
      {popover &&
        createPortal(
          <CommentPopover
            anchorEl={popover.anchorEl}
            contextText={popover.contextText}
            initialText={popover.initialText}
            isGlobal={false}
            allowImages={false}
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
  return useCallback(
    (prose: React.ReactNode, where: GuideProseWhere) => (
      <GuideProseComments where={where} annotations={annotations} onAdd={onAdd} onSelect={onSelect} selectedId={selectedId}>
        {prose}
      </GuideProseComments>
    ),
    [annotations, onAdd, onSelect, selectedId],
  );
}
