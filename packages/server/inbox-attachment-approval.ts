/**
 * A file the agent asked the person to approve (send_message's `approval`; `InboxAttachment.needs_approval`).
 *
 * - `withApprovalPath` / `markApproval`: the send's one `approval` path, added to `attachments` when missing, and the
 *   record it became marked `needs_approval`.
 * - `checkedAttachmentVerdict`: before the person's verdict is written, the bytes they read are checked against the
 *   file (the sent version or the file now; never a newer digest put in their place). The check comes from #4434's
 *   `checkedAttachmentApproval`. A file that changed since the window drew it is refused with
 *   `attachment_version_changed` (409), and nothing is written.
 * - `withApprovalStates`: the thread's attachment states as the window reads them, each gated file with where it
 *   stands (`approval`).
 * - `approvalSendLine` / `approvalReadLines`: what the agent reads about it.
 */
import { folderHeld } from "@plannotator/shared/inbox/folder-asks";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { InboxAttachment, InboxAttachmentState } from "@plannotator/core/inbox-types";
import { INBOX_APPROVAL_CHANGED_TEXT, inboxApprovalEarlierSendLine, inboxApprovalReadLine, inboxApprovalWaits, inboxApprovalWithdrawnLine, inboxAttachmentApprovalOf } from "@plannotator/core/inbox-review";
import { inboxAttachmentCurrentInfo } from "@plannotator/shared/inbox/attachments";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** What the person reads when the file changed after they opened it (WORDS iii; core, so the store refuses with it too). */
export { INBOX_APPROVAL_CHANGED_TEXT };

/** The refusal for a verdict that is not the person's own press (an agent's call, a bare local request). */
export const INBOX_APPROVAL_WINDOW_ONLY_TEXT = "Only the person approves a file, in the Inbox window.";

/**
 * The send's attachment list with `approval` in it (added at the end when missing), and its place there. `base`: the
 * folder relative paths resolve against, so `./spec.md` and `spec.md` are one file (attached once).
 */
export function withApprovalPath(attachments: readonly string[] | undefined, approval: unknown, base?: string): { attachments: string[] | undefined; index: number | null } {
  if (approval === undefined || approval === null) return { attachments: attachments ? [...attachments] : undefined, index: null };
  if (typeof approval !== "string" || approval.trim() === "") throw new InboxError("validation_error", "approval: one file path, as in attachments.", { field: "approval" });
  const list = [...(attachments ?? [])];
  const where = (path: string) => (base && isAbsolute(base) ? resolve(base, path.trim()) : path.trim());
  const at = list.findIndex((path) => typeof path === "string" && where(path) === where(approval));
  if (at >= 0) return { attachments: list, index: at };
  list.push(approval);
  return { attachments: list, index: list.length - 1 };
}

/** A refusal of the approval's own entry reads as the `approval` field's, so the agent knows which path it was. */
export function approvalRefusal(error: unknown, index: number | null, added: boolean): unknown {
  if (index === null || !(error instanceof InboxError)) return error;
  const field = `attachments[${index}]`;
  if (!added || !error.message.startsWith(`${field}: `)) return error;
  return new InboxError(error.code, `approval: ${error.message.slice(field.length + 2)}`, { field: "approval" });
}

/** The recorded attachments with the approval's own marked. */
export function markApproval(attachments: InboxAttachment[] | undefined, index: number | null): InboxAttachment[] | undefined {
  if (!attachments || index === null || !attachments[index]) return attachments;
  return attachments.map((attachment, at) => (at === index ? { ...attachment, needs_approval: true as const } : attachment));
}

/**
 * The person's verdict, checked against the bytes on this computer (the one that owns the message): the digest the
 * window sent is the sent version's or the file's now, else the file changed since they read it.
 */
export async function checkedAttachmentVerdict(store: InboxStore, messageId: string, raw: unknown): Promise<void> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InboxError("validation_error", "attachment_verdict: { attachment_id, sha256, verdict }.", { field: "attachment_verdict" });
  const { attachment_id: id, sha256 } = raw as Record<string, unknown>;
  const file = store.message(messageId)?.attachments?.find((attachment) => attachment.id === id && attachment.needs_approval === true);
  if (!file) throw new InboxError("validation_error", "attachment_verdict: this message asks no approval of that file.", { field: "attachment_verdict" });
  if (sha256 === file.sent_sha256) return;
  const now = await inboxAttachmentCurrentInfo(file, { hash: "always" });
  if (!now.ok || now.sha256 !== sha256) throw new InboxError("attachment_version_changed", INBOX_APPROVAL_CHANGED_TEXT);
}

/** The thread's attachment states, each gated file with where it stands. */
export function withApprovalStates(store: InboxStore, threadId: string, states: InboxAttachmentState[]): InboxAttachmentState[] {
  const facts = store.approvalFacts(threadId);
  if (facts.length === 0) return states;
  return states.map((state) => {
    const fact = facts.find((f) => f.attachment_id === state.id);
    if (!fact) return state;
    if (!inboxApprovalWaits(fact)) {
      const approval = inboxAttachmentApprovalOf(fact, state.current?.sha256 ?? null);
      return approval ? { ...state, approval } : state;
    }
    // Closed by the archive, or in the trash: it no longer reads as waiting.
    if (!store.messageAnswerable(fact.message_id) || store.approvalTrashed(fact)) return state;
    // Set aside by a Mark read: the tile reads as any file's, the header still takes a verdict (store `approvalOpen`).
    return store.approvalOpen(fact) ? { ...state, approval: "waiting" } : { ...state, approval: "waiting", approval_set_aside: true };
  });
}

/**
 * How a thread's listing hashes a file: in full for one the agent asked to approve, because the person's verdict
 * names its digest (a changed file over 8 MB is otherwise judged by its stat, which no verdict could ever match).
 */
export function listingHash(attachment: InboxAttachment): "always" | "small" {
  return attachment.needs_approval ? "always" : "small";
}

/** The send result's lines: the approvals this message took back, and a newer version of a file the person approved an earlier version of. */
export function approvalSendLine(store: InboxStore, messageId: string): string {
  const message = store.message(messageId);
  if (!message) return "";
  const facts = store.approvalFacts(message.thread_id);
  const withdrawn = facts.filter((fact) => fact.withdrawn_by === messageId && fact.verdict === null && !fact.newer).map((fact) => `\n${inboxApprovalWithdrawnLine(fact.name)}`).join("");
  const file = message.attachments?.find((attachment) => attachment.needs_approval === true);
  if (!file) return withdrawn;
  const approvedBefore = facts.some((fact) => fact.message_id !== messageId && fact.path === file.path && fact.verdict?.verdict === "approved");
  return approvedBefore ? `${withdrawn}\n${inboxApprovalEarlierSendLine(file.name)}` : withdrawn;
}

/** The approved bytes are not the file's now (a file over 8 MB, or one that cannot be read, is not judged). Synchronous: read_thread's far door answers at once. */
function changedSinceApproved(file: InboxAttachment, sha256: string): boolean {
  if (folderHeld(file.path)) return false;
  try {
    if (statSync(file.path).size > APPROVED_HASH_MAX_BYTES) return false;
    return createHash("sha256").update(readFileSync(file.path)).digest("hex") !== sha256;
  } catch {
    return false;
  }
}
const APPROVED_HASH_MAX_BYTES = 8 * 1024 * 1024;

/**
 * read_thread's lines: each gated file that waits (a Mark read after it set it aside: no line, store `approvalOpen`),
 * and each latest version whose approval is out of date.
 */
export function approvalReadLines(store: InboxStore, threadId: string): string[] {
  const lines: string[] = [];
  for (const fact of store.approvalFacts(threadId)) {
    if (fact.newer) continue;
    const message = store.message(fact.message_id);
    if (!message || !store.messageAnswerable(message.id)) continue;
    if (inboxApprovalWaits(fact)) {
      if (store.approvalOpen(fact)) lines.push(inboxApprovalReadLine(fact.name, "waiting", fact.message_id));
      continue;
    }
    if (fact.verdict?.verdict !== "approved") continue;
    const file = message.attachments?.find((attachment) => attachment.id === fact.attachment_id);
    if (file && changedSinceApproved(file, fact.verdict.sha256)) lines.push(inboxApprovalReadLine(fact.name, "approved_earlier", fact.message_id));
  }
  return lines;
}
