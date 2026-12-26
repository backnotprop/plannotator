/**
 * A comment the file pane saved (AttachmentPane's `save`, moved here to keep that big file at its ceiling): its words
 * are a comment, not a draft too, when the file closes (`savedHere`), and a set-aside draft on what it was written
 * again on is spent when the comment has its words.
 */
import type { Annotation } from '@plannotator/ui/types';
import { commentBoxOf, hasDraft, withoutSpending } from '@plannotator/ui/utils/commentDraftStore';
import { isSpentDraft } from './spentDrafts';
import { anchorKeyOf, type FileCommentDraft } from './fileCommentDrafts';

/** Press the composer of `area`, whose words then land in `caught` (AttachmentPane's `capturing`), with the box they were in. */
export function takeWords(area: HTMLTextAreaElement, caught: readonly FileCommentDraft[]): void {
  const box = commentBoxOf(area);
  const before = caught.length;
  withoutSpending(() => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true, composed: true })));
  for (const one of caught.slice(before)) if (one.kind === 'comment' && box) Object.assign(one, { box: box.key, mark: box.mark });
}

export function markSavedHere<R extends { draft: FileCommentDraft }>(
  annotation: Annotation,
  savedHere: { current: { at: string; id: string; text: string }[] },
  waiting: { current: FileCommentDraft[] },
  reopening: { current: R[] },
): void {
  savedHere.current.push({ at: anchorKeyOf(annotation), id: annotation.id, text: (annotation.text ?? '').trim() });
  if (waiting.current.length > 0 || reopening.current.length > 0) {
    const at = anchorKeyOf(annotation);
    const words = (a: Annotation) => ({ text: a.text ?? '', images: a.images ?? [] });
    const on = (d: FileCommentDraft) => (d.kind === 'comment' && anchorKeyOf(d.annotation) === at) || (d.kind === 'edit' && d.id === annotation.id);
    // One still waiting was not in the box: only the very words saved are spent. One being put back is what the box shows.
    waiting.current = waiting.current.filter((d) => !on(d) || (d.kind === 'comment' && !isSpentDraft(d.mark) && ((d.files?.length ?? 0) > 0 || !hasDraft(words(annotation), words(d.annotation)))));
    reopening.current = reopening.current.filter((entry) => !on(entry.draft));
  }
}
