/**
 * The words of a comment box closed with Escape or a click beside it wait in ui's own memory (`utils/commentDraftStore`),
 * under the file they are on. A reload of this tab keeps them there, as it keeps the file's drafts (fileCommentDrafts.ts).
 */
import { keptCommentDrafts, putBackCommentDrafts, type KeptCommentDrafts } from '@plannotator/ui/utils/commentDraftStore';
import type { AttachmentView } from './api';
import { fileDraftKey } from './fileCommentDrafts';

const SCOPE = 'inbox-file:';
const STORED = 'plannotator-inbox-box-drafts';

/** The file and version on screen, as `draftScope`. */
export const boxDraftScope = ({ attachment, version }: AttachmentView): string => `${SCOPE}${fileDraftKey(attachment.id, version)}`;

/** Once, as the window loads. */
export function keepBoxDraftsOverReload(): void {
  try {
    const kept = window.sessionStorage.getItem(STORED);
    window.sessionStorage.removeItem(STORED);
    if (kept) putBackCommentDrafts(JSON.parse(kept) as KeptCommentDrafts);
  } catch {
    // No storage here, or not of this shape: nothing to put back.
  }
  // After AttachmentPane's own (capture), which takes the words of the boxes still open.
  window.addEventListener('pagehide', () => {
    try {
      window.sessionStorage.setItem(STORED, JSON.stringify(keptCommentDrafts(SCOPE)));
    } catch {
      // Full, or none.
    }
  });
}
