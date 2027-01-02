/**
 * Nudge on a thread of the Inbox list (the picks' Nudge, the owner's ask 2026-12-01: "nudge should work within the
 * thread list as well"): which rows a nudge goes to, and the press it is. Grid's own Nudge is a stale line's
 * (grid.ts `staleOf`); the list has no Stale and no wait ("nudge whatever I select", the owner), but its stretch is
 * Grid's: where the thread's computer says it began (`grid_nudge.quiet_from`, grid.ts `gridStretch`).
 *
 * A row takes a nudge when its thread names where a reply goes and to whom (`grid_nudge`, worked out on the thread's
 * own computer, packages/server/inbox-grid-nudge.ts) and carries `quiet_from` (an older Inbox refuses the list's mark),
 * that agent is live and not working, the thread is not archived and nothing of it waits on the person, no nudge for
 * it waits in the outbox, it has been quiet a minute at least, and none went in this stretch (three quiet hours on, one
 * may go again, as on Grid). The press has Grid's key parts (grid-nudge-key.ts), so a press from the list and one from
 * Grid in the same stretch are one write. Pure.
 */
import { inboxRowArchived, inboxWordsMessage, inboxWordsRecipient, isPersonAuthor, type InboxGridNudgeRow, type InboxListRow, type InboxMessage } from "@plannotator/core/inbox-types";
import { GRID_MIN, GRID_STALE_MS, type GridAction } from "./grid";

export type GridNudgePress = Extract<GridAction, { kind: "nudge" }>;

/** A row that can never be stale: something of it waits on the person (Grid's Needs you). */
export function gridNudgeNeverStale(row: Pick<InboxListRow, "waiting_since" | "section" | "questions" | "plan_waiting">): boolean {
  return !!row.waiting_since || (row.questions?.open ?? 0) > 0 || row.plan_waiting === true || row.section === "stopped" || row.section === "holding";
}

export interface RowNudgeFacts {
  /** The agent the nudge goes to, as the Agents data names it on the thread's computer; null when not listed there. */
  agent: { name: string; live: boolean; working: boolean } | null;
  /** A nudge for this thread waits in this Inbox's outbox for its computer. */
  held: boolean;
  /** The thread's computer's clock against this one's (ms ahead; 0 for this computer's threads). */
  clock: number;
  now: number;
}

/**
 * The nudge a list row takes now (`quietFrom` on this computer's clock, as Grid's action has it), or null. Its words
 * are `gridNudgeWords` with the row's name and `quietFrom` (grid-nudge.ts).
 */
export function rowNudgeOf(row: InboxListRow, facts: RowNudgeFacts): GridNudgePress | null {
  const nudge = row.grid_nudge;
  const agent = facts.agent;
  if (!nudge?.agent || !agent?.live || agent.working || facts.held || gridNudgeNeverStale(row) || inboxRowArchived(row)) return null;
  if (row.run === "working" || row.run === "starting") return null;
  const local = (iso: string | null | undefined) => (iso ? Date.parse(iso) - facts.clock : Number.NaN);
  // The stretch as the thread's computer reads it (Grid's rule); absent from an Inbox that takes no list nudge.
  const quietFrom = local(nudge.quiet_from);
  // Under a minute quiet (or a clock read wrong) says no true "quiet for": no nudge.
  if (!Number.isFinite(quietFrom) || facts.now - quietFrom < GRID_MIN) return null;
  const lastAt = local(nudge.last?.at);
  if (Number.isFinite(lastAt) && lastAt >= quietFrom && facts.now - lastAt < GRID_STALE_MS) return null;
  const turn = Math.max(0, Math.floor((facts.now - quietFrom) / GRID_STALE_MS));
  return { kind: "nudge", thread: row.thread_id, to: nudge.to, seq: nudge.seq, quietFrom, turn, taken: nudge.taken ?? 0, agent: agent.name };
}

/** One thread's `grid_nudge`, read from all its messages. */
export function gridNudgeOfThread(store: { threadMessageIds(threadId: string): readonly string[]; message(id: string): InboxMessage | null; messageCursor(id: string): number | null }, threadId: string): InboxGridNudgeRow | undefined {
  const ids = store.threadMessageIds(threadId);
  if (ids.length === 0) return undefined;
  const all = ids.flatMap((id) => store.message(id) ?? []);
  const messages = all.filter((message) => !message.taken_back_at);
  const target = inboxWordsMessage(messages, () => false);
  if (!target) return undefined;
  let last: InboxGridNudgeRow["last"] = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (!isPersonAuthor(message.author) || !message.nudge) continue;
    const answer = messages.slice(i + 1).find((later) => later.author.kind === "agent");
    last = { at: message.created_at, quiet_from: message.nudge.quiet_from, answered_at: answer?.created_at ?? null };
    break;
  }
  const taken = all.filter((message) => message.nudge && message.taken_back_at).length;
  // What the person saw of the thread when the row was read: a nudge carries it (`seen_through_seq`), so one the agent
  // has moved past since is refused (409 thread_moved_on), here and on a linked computer (Rule 11).
  const seq = store.messageCursor(ids.at(-1)!) ?? 0;
  return { to: target.id, seq, agent: inboxWordsRecipient(target), taken, last };
}
