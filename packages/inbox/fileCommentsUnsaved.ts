/**
 * Comment words in a file that the page's Reload would lose (stalePage.ts `flushBeforeReload`): a comment box open
 * with words (a selection's, a pin's, code lines', a diagram part's, an image's or a page's own row), or words set
 * aside as a closed file's draft (fileCommentDrafts.ts). Both live in this window's memory only, never in a draft on
 * the Inbox or in the browser's storage, so a reload starts clean: they stop it instead, and the toast says so.
 */
import { fileDraftsWaiting } from './fileCommentDrafts';

const OPEN_BOXES = '[data-comment-popover] textarea, [data-diagram-composer] textarea, [data-image-composer] textarea';

export function fileCommentsUnsaved(): boolean {
  if (fileDraftsWaiting()) return true;
  if (typeof document === 'undefined') return false;
  return [...document.querySelectorAll<HTMLTextAreaElement>(OPEN_BOXES)].some((area) => area.value.trim() !== '');
}
