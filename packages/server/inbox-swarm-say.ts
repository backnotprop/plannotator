/**
 * The person's words and files to a swarm's agents, from the ghost pane (`POST threads/:id/swarm` `{ say }`,
 * inbox-swarm-route.ts), and the files its ghost messages name in an agent's `swarm join` text.
 *
 * The files are pending uploads of this computer, copied into the store as a reply's are (inbox-reply-files.ts). A Send
 * whose answer was lost comes again with its key, after its uploads are gone: it is answered, and written once.
 */
import { isInboxCloudAuthor } from "@plannotator/core/inbox-cloud";
import type { InboxMessageWire } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { ghostThreadOf, saySwarm, type SwarmCaller } from "@plannotator/shared/inbox/swarm";
import { removeInboxAttachmentFiles, removeInboxUploads } from "@plannotator/shared/inbox/uploads";
import { farWakeBody } from "./inbox-far-read";
import { replyAttachments } from "./inbox-reply-files";
import { computerName as thisComputerName } from "./computer-name";

export async function sayAsPerson(store: InboxStore, threadId: string, value: unknown, idempotencyKey: unknown): Promise<void> {
  const say = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (typeof say.text !== "string" || (say.to !== undefined && say.to !== null && typeof say.to !== "string")) throw new InboxError("validation_error", "say: { text, uploads?, to? }.");
  const key = typeof idempotencyKey === "string" ? idempotencyKey.trim().slice(0, 200) : "";
  const ghost = ghostThreadOf(store, threadId);
  const { attachments, uploads } = await replyAttachments(store, ghost, { uploads: say.uploads, idempotency_key: key }, new Date().toISOString());
  try {
    if (store.replyByKey(ghost, key)) return removeInboxAttachmentFiles(store.dir, attachments);
    saySwarm(store, threadId, null, say.text, say.to as string | null | undefined, key || null, attachments);
  } catch (error) {
    removeInboxAttachmentFiles(store.dir, attachments);
    throw error;
  }
  if (attachments.length > 0) removeInboxUploads(store.dir, uploads);
}

/** `swarm join`'s text for an agent on another computer: this computer's paths become commands that fetch the file. */
export function swarmJoinTextFor(store: InboxStore, text: string, ghostId: string | null | undefined, caller: SwarmCaller): string {
  if (!ghostId || (!caller.machine && !isInboxCloudAuthor({ kind: "agent", host: caller.host ?? undefined, session: caller.session }))) return text;
  return store.ghostMessages(ghostId).reduce((words, message) => (message.attachments?.length ? farWakeBody(store.dir, message as InboxMessageWire, words, thisComputerName()) : words), text);
}
