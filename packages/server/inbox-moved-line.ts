/**
 * Multiple Inboxes: the one line an agent is told when the person moved its thread to another Inbox (plan §4.2 step 5,
 * §4.5; the owner's approved words). On the send answer and on a read_thread answer for that thread, once per move.
 *
 * Who is told: each agent session that had seen the thread when it moved (`InboxMoveEntry.seen_by`, taken by
 * `moveThreadTelling`: a read, a delivery or its own message), so what it reads after the move (a thread list that
 * shows the row) never stands in for being told. Told once: each tell is kept in the first Inbox's folder
 * (`moves-told.jsonl`), so a restart never tells it again. Only a settled move counts (the journal's `done`; an undone
 * move has none), never a start-up placement. Moves that end where the agent last knew the thread say nothing. With
 * one Inbox nothing is read, written or told.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxStores } from "@plannotator/shared/inbox/stores";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import { readMoveLines, type InboxMoveOptions, type InboxMoveResult } from "@plannotator/shared/inbox/move";
import { appendLines, carrySessionReads, sessionsThatSawThread } from "./inbox-session-reads";

/** The tells already given, one line per (session, move), in the first Inbox's folder. */
export const INBOX_MOVES_TOLD_FILE = "moves-told.jsonl";

/** The approved sentence, with the destination Inbox's name. */
export function inboxMovedThreadSentence(name: string): string {
  return `The person moved this thread to their "${name}" Inbox. Nothing changes for you: keep replying here.`;
}

/** The person's Move to Inbox…: the move, with the sessions that had seen the thread (each is told once). */
export function moveThreadTelling(stores: InboxStores, threadId: string, to: string, options: InboxMoveOptions = {}): InboxMoveResult {
  const holder = stores.ofThread(threadId);
  const seenBy = holder && !options.placed ? sessionsThatSawThread(stores.everywhere("agent"), holder, threadId, stores.first.dir) : [];
  const moved = stores.moveThread(threadId, to, { ...options, ...(seenBy.length ? { seenBy } : {}) });
  // The sessions' reads of it go where it is read now (no "not read since" line on their next send there).
  const now = stores.ofThread(threadId);
  if (now) carrySessionReads(stores.everywhere("agent"), now, threadId);
  return moved;
}

function toldMoves(firstDir: string, session: string): Set<string> {
  const out = new Set<string>();
  let text = "";
  try {
    text = readFileSync(join(firstDir, INBOX_MOVES_TOLD_FILE), "utf8");
  } catch {
    return out;
  }
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const line = JSON.parse(raw) as { session?: unknown; move?: unknown };
      if (line.session === session && typeof line.move === "string") out.add(line.move);
    } catch {
      // A torn line: skipped.
    }
  }
  return out;
}

/** The sentence for `session` on thread `threadId`, or null; a sentence (or a round trip it swallows) is kept as told. */
export function movedThreadSentence(stores: InboxRouter | undefined, session: string | null | undefined, threadId: string): string | null {
  if (!stores || stores.everywhere("agent").length === 1) return null;
  const who = session?.trim();
  if (!who) return null;
  const moves = readMoveLines(stores.first.dir).filter((entry) => entry.thread === threadId && entry.phase === "done" && !entry.placed && entry.seen_by?.includes(who));
  if (moves.length === 0) return null;
  const told = toldMoves(stores.first.dir, who);
  const pending = moves.filter((entry) => !told.has(entry.move));
  if (pending.length === 0) return null;
  const at = new Date().toISOString();
  // Kept before it is said (a torn last line stays its own line); a tell that cannot be kept is not said now, so no
  // session is ever told twice, and the answer it rides on never fails for it.
  try {
    appendLines(join(stores.first.dir, INBOX_MOVES_TOLD_FILE), pending.map((entry) => ({ v: 1, session: who, move: entry.move, at })));
  } catch {
    return null;
  }
  const to = pending.at(-1)!.to;
  if (pending[0]!.from === to) return null;
  const name = stores.first.inboxes.list().find((def) => def.id === to)?.name;
  return name ? inboxMovedThreadSentence(name) : null;
}
