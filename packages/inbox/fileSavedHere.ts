/**
 * A comment the file pane saved (AttachmentPane's `save`, moved here to keep that big file at its ceiling): its words
 * are a comment, not a draft too, when the file closes (`savedHere`), and a set-aside draft on what it was written
 * again on is spent.
 */
import type { Annotation } from '@plannotator/ui/types';
import { anchorKeyOf, type FileCommentDraft } from './fileCommentDrafts';

export function markSavedHere<R extends { draft: FileCommentDraft }>(
  annotation: Annotation,
  savedHere: { current: { at: string; id: string; text: string }[] },
  waiting: { current: FileCommentDraft[] },
  reopening: { current: R[] },
): void {
  savedHere.current.push({ at: anchorKeyOf(annotation), id: annotation.id, text: (annotation.text ?? '').trim() });
  // Written again on what a set-aside draft was on: that draft is spent.
  if (waiting.current.length > 0 || reopening.current.length > 0) {
    const at = anchorKeyOf(annotation);
    const spent = (d: FileCommentDraft) => (d.kind === 'comment' && anchorKeyOf(d.annotation) === at) || (d.kind === 'edit' && d.id === annotation.id);
    waiting.current = waiting.current.filter((d) => !spent(d));
    reopening.current = reopening.current.filter((entry) => !spent(entry.draft));
  }
}
