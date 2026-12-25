/**
 * The words of a comment box closed with Escape or a click beside it wait in ui's own memory (`utils/commentDraftStore`),
 * under the file or message they are on; so do those of a box still open on a message's words, and those of the media
 * viewer's box, open or closed, with its spot or moment. A reload or a closed tab keeps them, as it keeps the file's
 * drafts (tabKept.ts).
 */
import { draftsWaitOn, hasDraft, joinWords, keptCommentDrafts, moveCommentDrafts, onCommentDraftSpent, putBackCommentDrafts, type KeptCommentDrafts } from '@plannotator/ui/utils/commentDraftStore';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentView } from './api';
import { draftHasWords, draftMoves, fileDraftKey, moveFileDrafts, peekFileDrafts, readRowWords, SCOPE, withoutSpent } from './fileCommentDrafts';
import { mediaBoxPlace } from '@plannotator/ui/utils/commentDraftShelf';
import './heldComments';
import { onTabHidden } from './pageLeave';
import { changeClosedTabs, keepOverClosing, onTakenOver, readKept, writeKept } from './tabKept';

const MESSAGE = 'inbox-message:';
const STORED = 'plannotator-inbox-box-drafts';

const scopeOf = (id: string, version: string) => `${SCOPE}${fileDraftKey(id, version)}`;

/** The bytes each scope last showed: what the words set aside in it are on. */
const shaOf = new Map<string, string>();

/** The file and version on screen, as `draftScope`. */
export function boxDraftScope({ attachment, version, content_sha256 }: AttachmentView): string {
  const scope = scopeOf(attachment.id, version);
  if (content_sha256) shaOf.set(scope, content_sha256);
  return scope;
}

/** Before a file opens at `shown`: every draft goes to the version it was written on. True: some wait on the version sent, not the one shown. */
export function settleDrafts(file: InboxAttachmentState, shown: 'current' | 'sent'): boolean {
  const moves = draftMoves(file, shown);
  if (!moves) return false;
  const { from, to, mine } = moves;
  const older = from !== 'current';
  moveFileDrafts(fileDraftKey(file.id, from), fileDraftKey(file.id, to), mine, older);
  if (mine(shaOf.get(scopeOf(file.id, from)))) moveCommentDrafts(scopeOf(file.id, from), scopeOf(file.id, to), older);
  if (shown === 'sent' || !file.changed_since_sent) return false;
  const sent = fileDraftKey(file.id, file.sent_sha256);
  return peekFileDrafts(sent).some(draftHasWords) || readRowWords(sent) !== null || draftsWaitOn(scopeOf(file.id, file.sent_sha256));
}

/** A picture or a film in the media viewer, whatever its version (`MediaBoxPlace.version` has it), as `LightboxImage.draftScope`. */
export const mediaDraftScope = (id: string): string => scopeOf(id, 'current');

/** Whether the comment half-written on it in the media viewer is on the version `sha`. */
export const mediaDraftOn = (id: string, sha: string): boolean =>
  ['image-region', 'film-comment'].some((kind) => mediaBoxPlace(`${kind}:${mediaDraftScope(id)}`)?.version === sha);

/** A message, as `draftScope`. */
export const messageDraftScope = (id: string): string => `${MESSAGE}${id}`;

/** The pictures of an open box with these words. */
export const boxImages = (text: string) => keptCommentDrafts(SCOPE).boxes.find(([, draft]) => draft.text === text)?.[1].images ?? [];

/** `open`: the words of the boxes still open, which AttachmentPane stores itself for a file (never the media viewer's). */
function store(open: ReadonlySet<string>): void {
  try {
    const { boxes, marks, places = [] } = keptCommentDrafts(SCOPE);
    const inViewer = (key: string) => places.some(([scope]) => key.startsWith(scope));
    const messages = keptCommentDrafts(MESSAGE);
    const onMessages = messages.boxes.filter(([key]) => key.startsWith(`plan:${MESSAGE}`));
    const kept = {
      marks: [...marks, ...messages.marks],
      places,
      on: [...shaOf].filter(([scope]) => draftsWaitOn(scope)),
      boxes: [...boxes.filter(([key, draft]) => inViewer(key) || !open.has(draft.text)), ...onMessages],
    };
    writeKept(STORED, kept.boxes.length > 0 ? JSON.stringify(kept) : null);
  } catch {
    // Full, or none.
  }
}

/** In a box with words here too, both: this page's first. */
function putBack(text: string): boolean {
  try {
    const { on = [], boxes, ...rest } = JSON.parse(text) as KeptCommentDrafts & { on?: [string, string][] };
    const here = new Map([SCOPE, MESSAGE].flatMap((scope) => keptCommentDrafts(scope).boxes));
    putBackCommentDrafts({
      ...rest,
      boxes: boxes.map(([key, draft]) => {
        const own = here.get(key);
        return [key, own ? { text: joinWords(own.text, draft.text), images: [...own.images, ...draft.images] } : draft];
      }),
    });
    for (const [scope, sha] of on) if (!shaOf.has(scope)) shaOf.set(scope, sha);
  } catch {
    // Not of this shape: nothing to put back.
  }
  return true;
}
// An open box writes its own words over its draft at the next key: a closed tab's wait until it closes.
onTakenOver(STORED, (_, text) => !document.querySelector('[data-comment-popover] textarea') && putBack(text));

/** Sent or thrown away here: a closed tab's copies of those words on the same thing go too. Any other words of its stay. */
onCommentDraftSpent((box, words) =>
  changeClosedTabs((name, text) => {
    if (name !== STORED) return withoutSpent(name, text, box, words);
    const kept = JSON.parse(text) as KeptCommentDrafts;
    const boxes = kept.boxes.filter(([key, draft]) => key !== box || !words.some((sent) => hasDraft(sent, draft)));
    return boxes.length === kept.boxes.length ? text : boxes.length > 0 ? JSON.stringify({ ...kept, boxes }) : null;
  }),
);

/** Once, as the window loads. */
export function keepBoxDraftsOverReload(): void {
  try {
    const kept = readKept(STORED);
    writeKept(STORED, null);
    if (kept) putBack(kept);
  } catch {
    // No storage here.
  }
  keepOverClosing();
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
        writeKept(STORED, null);
      } catch {
        // No storage here.
      }
    },
  );
}
