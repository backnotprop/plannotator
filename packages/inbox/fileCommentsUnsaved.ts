/**
 * Comment work in a file that the page's Reload would lose (stalePage.ts `flushBeforeReload`): a comment box open
 * with words (a selection's, a pin's, code lines', a diagram part's, an image's or a page's own row), a saved comment's
 * edit box changed, a drawing not commented yet, files or pictures added to a comment box with no words, or any of
 * these set aside as a closed file's draft (fileCommentDrafts.ts). None is a
 * draft on the Inbox; the tab's own reload keeps them (fileCommentDrafts.ts) but for an upload still on its way, so
 * they stop this one instead, and the toast says so.
 *
 * Each open file's pane (components/AttachmentPane.tsx) says what it holds here: its composers as
 * components/unsavedComposers.ts reads them (saved words compared, so an edit box opened and not changed holds
 * nothing), and its own comment row (words, a drawing, files).
 */
import { fileDraftsWaiting } from './fileCommentDrafts';

export interface OpenFilePane {
  /** A comment box with words, an edit box changed, or a drawing not commented yet (unsavedComposers.ts). */
  unsaved: () => boolean;
  /** The file's own comment row holds words, a drawing or files. */
  rowHolds: () => boolean;
}

const openPanes = new Set<OpenFilePane>();

/** An open file's pane, for its life; returns its removal. */
export function registerOpenFilePane(pane: OpenFilePane): () => void {
  openPanes.add(pane);
  return () => void openPanes.delete(pane);
}

/** Whether a file open now holds a comment not saved yet (saved words compared: an edit not changed is not unsaved). */
export function openPaneUnsaved(): boolean {
  return [...openPanes].some((pane) => pane.unsaved());
}

/** Comment boxes open anywhere on the page (a popover draws in a portal, outside any pane). */
const OPEN_BOXES = '[data-comment-popover] textarea, [data-diagram-composer] textarea, [data-image-composer] textarea';
/** Pictures added to an open comment popover: its Attachments button shows them as thumbnails. */
const BOX_PICTURES = '[data-comment-popover] button[aria-label="Attachments"] img';

export function fileCommentsUnsaved(): boolean {
  if (fileDraftsWaiting()) return true;
  if ([...openPanes].some((pane) => pane.unsaved() || pane.rowHolds())) return true;
  if (typeof document === 'undefined') return false;
  if (document.querySelector(BOX_PICTURES)) return true;
  return [...document.querySelectorAll<HTMLTextAreaElement>(OPEN_BOXES)].some((area) => area.value.trim() !== '');
}
