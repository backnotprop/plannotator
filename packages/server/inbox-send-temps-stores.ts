/**
 * A send a crash interrupted leaves a temp blob in the blobs folder of the Inbox it was written in; the next start
 * removes it once it is stale (shared/inbox/attachments.ts `sweepStaleInboxSendTemps`), in every Inbox (multiple
 * Inboxes, shared/inbox/stores.ts). One Inbox: the first store's folder alone, as before.
 */

import { sweepStaleInboxSendTemps } from "@plannotator/shared/inbox/attachments";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

export function sweepStaleSendTempsEverywhere(stores: InboxRouter, now?: number): void {
  for (const one of stores.everywhere("gc")) sweepStaleInboxSendTemps(one.dir, now);
}
