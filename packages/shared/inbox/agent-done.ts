/**
 * Plannotator Inbox: an agent's Done (its `resolve_message`), one per thread, beside the person's (done-marks.ts).
 *
 *   inbox/agent-done.json   { v: 1, marks: [{ thread_id, at, session, host }] }, 0600, written whole
 *
 * Kept apart from the person's: theirs also reads the thread and sets its questions aside, an agent's changes nothing
 * but where the thread is listed. A deleted thread's mark is dropped at the next load.
 */
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isInboxId, type InboxAgentDone } from "@plannotator/core/inbox-types";

export const INBOX_AGENT_DONE_FILE = "agent-done.json";

const text = (value: unknown) => value === null || typeof value === "string";
const isRecord = (value: unknown): value is InboxAgentDone & { thread_id: string } => {
  const mark = value as Partial<InboxAgentDone> & { thread_id?: unknown };
  return !!mark && typeof mark === "object" && isInboxId("msg", mark.thread_id) && typeof mark.at === "string" && !Number.isNaN(Date.parse(mark.at)) && text(mark.session) && text(mark.host);
};

/** The marks on disk, by thread. A file that does not parse, or a newer version's, reads as none. */
export function readInboxAgentDone(dir: string): Map<string, InboxAgentDone> {
  try {
    const file = JSON.parse(readFileSync(join(dir, INBOX_AGENT_DONE_FILE), "utf8")) as { v?: unknown; marks?: unknown };
    if (file?.v !== 1 || !Array.isArray(file.marks)) return new Map();
    return new Map(file.marks.filter(isRecord).map(({ thread_id, at, session, host }) => [thread_id, { at, session, host }]));
  } catch {
    return new Map();
  }
}

export function writeInboxAgentDone(dir: string, marks: ReadonlyMap<string, InboxAgentDone>): void {
  const path = join(dir, INBOX_AGENT_DONE_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, marks: [...marks].map(([thread_id, mark]) => ({ thread_id, ...mark })) })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}
