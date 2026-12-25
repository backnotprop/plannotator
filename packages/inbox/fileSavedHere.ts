/**
 * A comment the file pane saved (AttachmentPane's `save`, moved here to keep that big file at its ceiling): its words
 * are a comment, not a draft too, when the file closes (`savedHere`), and a set-aside draft on what it was written
 * again on is spent (a comment box's only when the comment has its words: another tab may have left others there).
 */
import type { Annotation } from '@plannotator/ui/types';
import { boxDraftKeyOf, hasDraft } from '@plannotator/ui/utils/commentDraftStore';
import { anchorKeyOf, type FileCommentDraft } from './fileCommentDrafts';

/** Press the composer of `area`, whose words then land in `caught` (AttachmentPane's `capturing`), with the box they were in. */
export function takeWords(area: HTMLTextAreaElement, caught: readonly FileCommentDraft[]): void {
  const box = boxDraftKeyOf(area);
  const before = caught.length;
  area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true, composed: true }));
  for (const one of caught.slice(before)) if (one.kind === 'comment' && box) one.box = box;
}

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
    const words = (a: Annotation) => ({ text: a.text ?? '', images: a.images ?? [] });
    const spent = (d: FileCommentDraft) => (d.kind === 'comment' && anchorKeyOf(d.annotation) === at && (!d.box || hasDraft(words(annotation), words(d.annotation)))) || (d.kind === 'edit' && d.id === annotation.id);
    waiting.current = waiting.current.filter((d) => !spent(d));
    reopening.current = reopening.current.filter((entry) => !spent(entry.draft));
  }
}
