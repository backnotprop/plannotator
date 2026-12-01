// The annotation card's parts, shared by the annotation panel's card
// (AnnotationPanel.tsx) and the contents rail's mark card
// (MarkdownContentsRail.tsx), so both read the same: the type word in its
// colour, "author · time", the quoted text and the comment. Moved out of
// AnnotationPanel.tsx unchanged; AnnotationPanel re-exports them.
import React from 'react';
import { AnnotationType, type Annotation, type CodeAnnotation } from '../types';
import { getCommentCardLayout, type BylineWho } from '../utils/commentCardPolicy';
import { HostTitle } from './HostTitle';
import { globalCommentLabel } from '../utils/globalCommentLabels';

// Card type-word colors. Deletion uses `destructive` (reliably red on every
// theme, matching the in-document .deletion highlight). Comment uses the
// `annotation-comment` token, which defaults to each theme's --accent-text: the
// accent (the colour of the .comment highlight) unless the theme sets a legible
// accent text, as Neutral (both modes) and Quantum Rose light do. "simple"
// overrides it directly to a legible blue.
// Global has no in-document highlight, so it uses a fixed legible purple.
export const ANNOTATION_TYPE_COLOR: Record<AnnotationType, string> = {
  [AnnotationType.DELETION]: 'text-destructive',
  [AnnotationType.COMMENT]: 'text-annotation-comment',
  [AnnotationType.GLOBAL_COMMENT]: 'text-purple-500',
};

export const ANNOTATION_TYPE_LABEL: Record<AnnotationType, string> = {
  [AnnotationType.DELETION]: 'Deletion',
  [AnnotationType.COMMENT]: 'Comment',
  [AnnotationType.GLOBAL_COMMENT]: 'Global',
};

/** A card's type word: `ANNOTATION_TYPE_LABEL`'s, or the host's `globalCommentLabels.type` on a global comment. */
export function annotationTypeLabel(type: AnnotationType): string | undefined {
  const word = ANNOTATION_TYPE_LABEL[type];
  return type === AnnotationType.GLOBAL_COMMENT ? globalCommentLabel('type', word) : word;
}

/** The card's quoted text: mono, muted, two lines at most. Wrap the words in quotes. */
export const ANNOTATION_QUOTE_CLASS =
  'mb-1.5 line-clamp-2 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[11px] leading-relaxed text-muted-foreground/80';

/** The card's comment text. */
export const ANNOTATION_TEXT_CLASS =
  'whitespace-pre-wrap [overflow-wrap:anywhere] text-[13px] leading-relaxed text-foreground/90';

export function formatAnnotationTime(ts: number): string {
  const now = Date.now();
  const diff = now - ts;
  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (seconds < 60) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (hours < 24) return `${hours}h`;
  if (days < 7) return `${days}d`;

  // An older date names its year: "Oct 20" alone reads as this October.
  const date = new Date(ts);
  const thisYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(
    undefined,
    thisYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
  );
}

/**
 * A card's "author · time" line. The author truncates (its full name in the
 * title) while the time never shrinks, so a long name cannot push the time
 * out; `<bdi>` keeps a right-to-left name from reordering the time around it.
 * The text reads exactly as before: "Alice (me) · 5m".
 *
 * A mark before the name (an agent's icon, say): `lead`, or else the host's
 * `configurePlannotatorUI({ commentCard: { bylineMark } })`, drawn in a fixed
 * 12 x 12 px box so the line's height never changes. With neither, no box at
 * all: the markup is exactly as before.
 */
export const AnnotationCardByline: React.FC<{
  author?: string;
  isMe: boolean;
  timestamp: number;
  /** A mark before the name, for a line the host draws itself (its own reply rows); wins over `bylineMark`. */
  lead?: React.ReactNode;
  /** The comment or reply the line is on, handed to `bylineMark`. */
  annotation?: Annotation;
  /** The code annotation the line is on, handed to `bylineMark`. */
  codeAnnotation?: CodeAnnotation;
}> = ({ author, isMe, timestamp, lead, annotation, codeAnnotation }) => {
  // Only beside a name: a line with the time alone gets no mark (and the host's function is not asked).
  const mark = author ? bylineLead(lead, { author, isMe, annotation, codeAnnotation }) : null;
  return (
  <span data-annotation-byline="true" className="flex min-w-0 items-center text-[10px] text-muted-foreground/50">
    {mark !== null ? (
      // -my-1: the 12 px box takes 4 px of the line's height, so it never makes a 10 px line taller; the row
      // centres every child, so the words sit where they did without it.
      <span data-annotation-byline-mark="true" aria-hidden="true" className="-my-1 mr-1 flex size-3 flex-none items-center justify-center overflow-hidden">
        {mark}
      </span>
    ) : null}
    {author ? (
      <>
        <HostTitle title={author} cut>
          <span data-annotation-author="true" className="min-w-0 truncate">
            <bdi>{author}</bdi>
          </span>
        </HostTitle>
        {isMe ? <span data-annotation-me="true" className="shrink-0 whitespace-pre"> (me)</span> : null}
        <span className="shrink-0 whitespace-pre"> · </span>
      </>
    ) : null}
    <span data-annotation-time="true" className="shrink-0">{formatAnnotationTime(timestamp)}</span>
  </span>
  );
};

/** Nothing to draw: React draws nothing for these either. */
function blank(node: React.ReactNode): boolean {
  return node === null || node === undefined || node === false || node === true || node === '';
}

/** The mark before the name: `lead` when given, else the host's `bylineMark`; null for none (or a host's throw). */
function bylineLead(lead: React.ReactNode, who: BylineWho): React.ReactNode | null {
  if (!blank(lead)) return lead;
  const draw = getCommentCardLayout().bylineMark;
  if (typeof draw !== 'function') return null;
  try {
    const node = draw(who);
    return blank(node) ? null : node;
  } catch {
    return null;
  }
}
