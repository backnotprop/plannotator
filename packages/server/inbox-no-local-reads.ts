/**
 * A call that works from content alone (`noLocalReads`): a paired cloud agent's, through the agent door
 * (inbox-agent-door.ts). Its files are bytes it sent; a picture in what it writes shows only from those bytes; it names
 * projects the Inbox already has; and nothing it writes makes the Inbox open a path, check a link or a local address,
 * or run git on a folder. An agent on this computer, and one on a linked computer, are not affected.
 */

import { InboxError } from "@plannotator/shared/inbox/schema";

export interface InboxNoLocalReadsContext {
  /** Set by the agent door for every paired cloud agent. Absent: an agent on this computer. */
  noLocalReads?: boolean;
}

/** A file given by a path, not sent as bytes: the refusal a linked computer's send gets (inbox-far-send.ts). */
export function notSentFileRefusal(index: number): InboxError {
  return new InboxError("validation_error", `attachments[${index}]: not a file sent to this computer.`, { field: `attachments[${index}]` });
}

/** The first path in a list of attachments (a string; bytes and uploads are objects), or -1. */
export function firstPathIn(value: unknown): number {
  return Array.isArray(value) ? value.findIndex((item) => typeof item === "string") : -1;
}
