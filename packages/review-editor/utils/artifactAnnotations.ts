import { inboxVideoMarkWords, readInboxVideoMark } from '@plannotator/core/inbox-attachments';
import type {
  Annotation,
  ArtifactAnnotationAnchor,
  ArtifactAnnotationMeta,
  CommentAnnotation,
} from '@plannotator/ui/types';
import { AnnotationType } from '@plannotator/ui/types';

/** Format a non-negative media timestamp as M:SS or H:MM:SS. */
/** "0:42", or a stretch, "0:42 to 0:51". */
export function formatVideoMoment({ timestamp, end }: { timestamp: number; end?: number }): string {
  const from = formatArtifactTimestamp(timestamp);
  return end === undefined ? from : `${from} to ${formatArtifactTimestamp(end)}`;
}

export function formatArtifactTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const two = (value: number): string => String(value).padStart(2, '0');
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(secs)}`
    : `${minutes}:${two(secs)}`;
}

/** Describe an artifact annotation anchor for review output and note chrome. */
export function artifactAnchorLabel(anchor: ArtifactAnnotationAnchor): string {
  switch (anchor.kind) {
    case 'document':
      return anchor.originalText ? 'Selected text' : 'Document note';
    case 'image':
      return `Pin at ${Math.round(anchor.x * 100)}%, ${Math.round(anchor.y * 100)}%`;
    case 'video':
      return `Video at ${formatVideoMoment(anchor)}`;
    case 'page':
      return 'Whole artifact';
  }
}

/** The same for an agent or a posted review, which cannot see the frame: a video's spot or area in words too. */
export function artifactAnchorWords(anchor: ArtifactAnnotationAnchor): string {
  const mark = anchor.kind === 'video' ? readInboxVideoMark(anchor.mark) : null;
  return `${artifactAnchorLabel(anchor)}${mark ? `, ${inboxVideoMarkWords(mark)}` : ''}`;
}

/** Preserve a document annotation's durable text offsets as an artifact anchor. */
export function documentAnchorFromAnnotation(annotation: Annotation): ArtifactAnnotationAnchor {
  return {
    kind: 'document',
    originalText: annotation.originalText,
    blockId: annotation.blockId,
    startOffset: annotation.startOffset,
    endOffset: annotation.endOffset,
    startMeta: annotation.startMeta,
    endMeta: annotation.endMeta,
  };
}

/** Project comment-backed artifact notes into the shared document highlighter shape. */
export function commentAnnotationAsDocument(annotation: CommentAnnotation): Annotation | null {
  const anchor = annotation.artifact?.anchor;
  if (anchor?.kind !== 'document') return null;
  return {
    id: annotation.id,
    blockId: anchor.blockId,
    startOffset: anchor.startOffset,
    endOffset: anchor.endOffset,
    type: AnnotationType.COMMENT,
    text: annotation.text,
    originalText: anchor.originalText,
    createdA: annotation.createdAt,
    author: annotation.commentAuthor,
    prUrl: annotation.prUrl,
    artifact: annotation.artifact,
    startMeta: anchor.startMeta,
    endMeta: anchor.endMeta,
  };
}

/** A note on a video as the media viewer reads a comment: at its moment, or on the whole video. */
export function videoNoteAsComment({ id, text, createdAt, author, anchor }: { id: string; text: string; createdAt: number; author?: string; anchor: ArtifactAnnotationAnchor }): Annotation {
  const video = anchor.kind === 'video'
    ? { inboxVideo: { time: anchor.timestamp, ...(anchor.end !== undefined ? { end: anchor.end } : {}), ...(anchor.mark ? { mark: anchor.mark } : {}) } }
    : {};
  return { id, blockId: 'video', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text, originalText: '', createdA: createdAt, author, ...video };
}

/** Return the most useful quoted context for an artifact annotation, when available. */
export function artifactAnnotationQuote(meta: ArtifactAnnotationMeta): string | undefined {
  if (meta.anchor.kind === 'document' && meta.anchor.originalText) return meta.anchor.originalText;
  const mark = meta.anchor.kind === 'video' ? readInboxVideoMark(meta.anchor.mark) : null;
  return `${artifactAnchorLabel(meta.anchor)}${mark ? `, on ${mark.shape === 'pin' ? 'a spot' : 'an area'}` : ''}`;
}
