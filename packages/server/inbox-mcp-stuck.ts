/**
 * `session_stuck` (core inbox-session-stuck.ts) as agents read it: on read_thread's list rows (`stuck`) and on a
 * thread read by another session than the stuck one, with the words the person reads, so a coordinator's script can
 * act on `kind` and show `text`. A thread on a linked computer is read there (inbox-far-read.ts) and carries it back.
 */
import { inboxHostName } from "@plannotator/core/inbox-types";
import { inboxStuckWords, type InboxSessionStuck } from "@plannotator/core/inbox-session-stuck";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { shortTime } from "./inbox-mcp-read";

export interface InboxAgentStuck {
  kind: InboxSessionStuck["kind"];
  message_id: string;
  host: string;
  session: string;
  since: string;
  text: string;
  hint: string;
}

export function agentStuck(stuck: InboxSessionStuck | undefined, nameOf?: (session: string) => string | null): InboxAgentStuck | undefined {
  if (!stuck) return undefined;
  const words = inboxStuckWords(nameOf?.(stuck.session) ?? inboxHostName(stuck.host));
  return { ...stuck, text: words.text, hint: words.hint };
}

/** A thread read's `stuck` and its line, for a reader other than the stuck session; nothing otherwise. */
export function threadStuckRead(store: InboxStore, threadId: string, reader: string | null, nameOf?: (session: string) => string | null): { stuck: InboxAgentStuck; line: string } | null {
  const stuck = agentStuck(store.listRow(threadId)?.session_stuck, nameOf);
  if (!stuck || stuck.session === reader) return null;
  return { stuck, line: `Not answering: ${stuck.text} ${stuck.hint} (${stuck.kind}, session ${stuck.session}, since ${shortTime(stuck.since)})` };
}
