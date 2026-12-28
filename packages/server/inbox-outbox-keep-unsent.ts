/**
 * The person's write to another computer that ended because one of its files kept failing to go (the file lane gave
 * up after the outbox's tries, `filesFailed`): its words and its files go back in this Inbox's Drafts, as a held
 * Send cancelled from its toast puts them (compose/heldLaunch.ts), so the person can send them again. The write's
 * notice still says why it was not sent.
 */

import { inboxThreadMentionsTakenBack } from "@plannotator/core/inbox-thread-mention";
import { inboxId, type InboxDraft } from "@plannotator/core/inbox-types";
import { withoutInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { saveInboxDraft } from "@plannotator/shared/inbox/drafts";
import { readInboxUpload } from "@plannotator/shared/inbox/uploads";
import type { OutboxEntry } from "./inbox-outbox";

/** The words the person typed: a reply's `words`, a new message's `body` without the skills block compose added at Send. */
const wordsOf = (entry: OutboxEntry): string => {
  const { body } = entry;
  if (typeof body.words === "string") return body.words;
  return typeof body.body === "string" ? withoutInboxSkillsBlock(body.body) : "";
};

/**
 * Save `entry`'s words and its files still held here as a new draft (no To, no project: chosen again, as after a
 * cancelled held Send). Null when it holds neither, it is this Inbox's own write, or the draft could not be saved.
 */
export function keepUnsentInDrafts(storeDir: string, entry: OutboxEntry, at: string): InboxDraft | null {
  if (entry.auto) return null;
  const words = wordsOf(entry);
  const files = [...new Set((entry.files ?? []).map((file) => file.upload))].filter((id) => readInboxUpload(storeDir, id) !== null);
  if (words.trim() === "" && files.length === 0) return null;
  // A name the person typed goes back on the chip; compose's own suggestion is made again from the words.
  const named = entry.route === "messages" && typeof entry.body.thread_name === "string" && entry.body.thread_name_auto !== true ? entry.body.thread_name : null;
  try {
    return saveInboxDraft(storeDir, inboxId("drf"), { ...inboxThreadMentionsTakenBack(words), to: null, project: null, files, base: null, ...(named ? { thread_name: named } : {}) }, at);
  } catch (error) {
    console.error(`Plannotator Inbox: a message whose file could not be sent was not put back in Drafts (${error instanceof Error ? error.message : String(error)}).`);
    return null;
  }
}
