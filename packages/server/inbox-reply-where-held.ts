/**
 * The person's reply (POST /api/inbox/messages/:id/reply), written in the Inbox holding its message right before the
 * write (multiple Inboxes). The route awaits before it writes (a far tag's read, a new session's preparation, the
 * files' copy), and the person may move the thread meanwhile: the holder is read again then, and the reply's files are
 * copied again into its folder, up to three times, as an agent's send does (inbox-mcp.ts).
 *
 * With one Inbox (or no move) this answers null at once: nothing is awaited and the route writes where it read.
 */
import type { InboxAttachment } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import { removeInboxAttachmentFiles } from "@plannotator/shared/inbox/uploads";

export function replyMovedSince(
  stores: InboxRouter,
  messageId: string,
  own: InboxStore,
  attachments: InboxAttachment[],
  /** The reply's files copied into a store's folder (none: an empty list). */
  copy: (into: InboxStore) => Promise<InboxAttachment[]>,
): Promise<{ own: InboxStore; attachments: InboxAttachment[] }> | null {
  if (stores.forMessage(messageId) === own) return null;
  return (async () => {
    let at = own;
    let files = attachments;
    for (let tries = 0; tries < 3; tries++) {
      const now = stores.forMessage(messageId);
      if (now === at) break;
      // The copies in the folder the thread left name no message: they go, and the new holder gets its own.
      removeInboxAttachmentFiles(at.dir, files);
      at = now;
      files = await copy(at);
    }
    return { own: at, attachments: files };
  })();
}
