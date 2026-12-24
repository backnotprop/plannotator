/**
 * The words of a comment box closed with Escape or a click beside it wait in ui's own memory (`utils/commentDraftStore`),
 * under the file they are on. A reload of this tab keeps them there, as it keeps the file's drafts (fileCommentDrafts.ts).
 */
import { keptCommentDrafts, putBackCommentDrafts, type KeptCommentDrafts } from '@plannotator/ui/utils/commentDraftStore';
import type { AttachmentView } from './api';
import { fileDraftKey } from './fileCommentDrafts';
import { onTabHidden } from './pageLeave';

const SCOPE = 'inbox-file:';
const STORED = 'plannotator-inbox-box-drafts';

/** The file and version on screen, as `draftScope`. */
export const boxDraftScope = ({ attachment, version }: AttachmentView): string => `${SCOPE}${fileDraftKey(attachment.id, version)}`;

/** The pictures of an open box with these words. */
export const boxImages = (text: string) => keptCommentDrafts(SCOPE).boxes.find(([, draft]) => draft.text === text)?.[1].images ?? [];

/** `open`: the words of the boxes still open, which AttachmentPane stores itself. */
function store(open: ReadonlySet<string>): void {
  try {
    const { boxes, marks } = keptCommentDrafts(SCOPE);
    window.sessionStorage.setItem(STORED, JSON.stringify({ marks, boxes: boxes.filter(([, draft]) => !open.has(draft.text)) }));
  } catch {
    // Full, or none.
  }
}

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
  let gone = false;
  window.addEventListener('pagehide', () => {
    gone = true;
    store(new Set());
  });
  onTabHidden(
    () => {
      if (!gone) store(new Set([...document.querySelectorAll<HTMLTextAreaElement>('[data-comment-popover] textarea')].map((area) => area.value)));
    },
    () => {
      gone = false;
      try {
        window.sessionStorage.removeItem(STORED);
      } catch {
        // No storage here.
      }
    },
  );
}
