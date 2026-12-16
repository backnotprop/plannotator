/**
 * What the person approved of a routine (`approved_sha256`, core inbox-scheduled-types.ts), and whether a run reads
 * its files. Server only; used by inbox-scheduled.ts.
 */

import { createHash } from "node:crypto";
import { isInboxCloudAuthor } from "@plannotator/core/inbox-cloud";
import type { InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import { INBOX_HOST_NAMES, type InboxMessage } from "@plannotator/core/inbox-types";

type Content = Pick<InboxScheduledThread, "prompt" | "attachments" | "folder" | "agent" | "model" | "effort" | "schedule">;

/** The SHA-256 of what a run does: its prompt, files, folder, agent, model, effort and schedule. */
export function inboxScheduledContentSha(record: Content): string {
  const content = [record.prompt, record.attachments, record.folder, record.agent, record.model ?? null, record.effort ?? null, record.schedule];
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

/**
 * Whether a run reads the routine's files. Yes, unless they may be a cloud agent's and the person has not approved
 * the routine since: a cloud agent made it, or one of its change lines (`lines`: every line about this routine) made
 * or changed the files. Such files are left out of the run, read from nowhere.
 */
export function inboxScheduledFilesRead(record: Content & Pick<InboxScheduledThread, "made_by">, approved: boolean, lines: () => readonly InboxMessage[]): boolean {
  if (record.attachments.length === 0 || approved) return true;
  if (record.made_by && isInboxCloudAuthor({ kind: "agent", host: record.made_by.host, session: record.made_by.session })) return false;
  return !lines().some((line) => isInboxCloudAuthor(line.author) && (line.scheduled_change?.op === "create" || !!line.scheduled_change?.fields?.includes("attachments")));
}

/** The cloud agent that last wrote a change line about a routine (`lines`), by the name the Inbox shows; else its host's. */
export function inboxScheduledCloudName(record: Pick<InboxScheduledThread, "made_by">, lines: readonly InboxMessage[]): string {
  const line = [...lines].reverse().find((one) => isInboxCloudAuthor(one.author) && !!one.scheduled_change);
  const name = line?.author.kind === "agent" ? line.author.name?.trim() : undefined;
  return name || (record.made_by && INBOX_HOST_NAMES[record.made_by.host]) || "A cloud agent";
}

/**
 * Whether a routine that is on goes back to the person, at start: it carries no record of what they approved (it was
 * made or last turned on before approvals were kept, or made on by an agent), and a cloud agent made it or wrote any
 * change line about it (`lines`: every line about this routine). It is then off until the person turns it on again.
 */
export function inboxScheduledBackToPerson(record: Pick<InboxScheduledThread, "enabled" | "approved_sha256" | "made_by">, lines: () => readonly InboxMessage[]): boolean {
  if (!record.enabled || record.approved_sha256 !== undefined) return false;
  if (record.made_by && isInboxCloudAuthor({ kind: "agent", host: record.made_by.host, session: record.made_by.session })) return true;
  return lines().some((line) => isInboxCloudAuthor(line.author) && !!line.scheduled_change);
}
