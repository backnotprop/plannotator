/**
 * Plannotator Inbox: Mark done and Not done (core inbox-done.ts `InboxDoneMark`), one per thread.
 *
 *   inbox/done-marks.json   { v: 1, marks: [{ thread_id, done, at, by }] }, 0600, written whole (temp, then rename)
 *
 * A file outside the store's JSONL, like Priority: the list's Done pile reads it, nothing that routes or answers an
 * agent does. A deleted thread's mark is dropped at the next load.
 */

import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isInboxId, type InboxDoneMark } from "@plannotator/core/inbox-types";

export const INBOX_DONE_MARKS_FILE = "done-marks.json";

/** A mark as sent or stored: `{ done, at, by }`, else null. */
export function doneMarkOf(value: unknown): InboxDoneMark | null {
  const mark = value as { done?: unknown; at?: unknown; by?: unknown } | null;
  if (!mark || typeof mark !== "object" || typeof mark.done !== "boolean" || typeof mark.at !== "string" || Number.isNaN(Date.parse(mark.at))) return null;
  if (mark.by !== "person" && mark.by !== "agent") return null;
  return { done: mark.done, at: new Date(mark.at).toISOString(), by: mark.by };
}

/** The marks on disk, by thread. A file that does not parse, or a newer version's, reads as none. */
export function readInboxDoneMarks(inboxDirPath: string): Map<string, InboxDoneMark> {
  const out = new Map<string, InboxDoneMark>();
  let file: { v?: unknown; marks?: unknown } | null;
  try {
    file = JSON.parse(readFileSync(join(inboxDirPath, INBOX_DONE_MARKS_FILE), "utf8"));
  } catch {
    return out;
  }
  if (!file || file.v !== 1 || !Array.isArray(file.marks)) return out;
  for (const entry of file.marks as { thread_id?: unknown }[]) {
    const mark = doneMarkOf(entry);
    if (mark && isInboxId("msg", entry?.thread_id)) out.set(entry.thread_id, mark);
  }
  return out;
}

/** Write the marks whole (temp, then rename), 0600. */
export function writeInboxDoneMarks(inboxDirPath: string, marks: ReadonlyMap<string, InboxDoneMark>): void {
  const path = join(inboxDirPath, INBOX_DONE_MARKS_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  const wire = [...marks].map(([thread_id, mark]) => ({ thread_id, ...mark }));
  writeFileSync(temp, `${JSON.stringify({ v: 1, marks: wire })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}
