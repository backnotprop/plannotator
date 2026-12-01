/**
 * Nudge on a thread of the Inbox list (the picks' Nudge, the owner's ask 2026-12-01: "nudge should work within the
 * thread list as well"): which rows a nudge goes to, and the press it is. Grid's own Nudge is a stale line's
 * (grid.ts `staleOf`); the list has no Stale, so a row's quiet stretch is the time since its agent last wrote.
 *
 * A row takes a nudge when its thread names where a reply goes and to whom (`grid_nudge`, worked out on the thread's
 * own computer, packages/server/inbox-grid-nudge.ts), that agent is live and not working, nothing of the thread waits
 * on the person, no nudge for it waits in the outbox, and none went since the agent last wrote (three quiet hours on,
 * one may go again, as on Grid). The press has Grid's key parts (grid-nudge-key.ts), so a press from the list and one
 * from Grid in the same stretch are one write. Pure.
 */
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { GRID_STALE_MS, type GridAction } from "./grid";

export type GridNudgePress = Extract<GridAction, { kind: "nudge" }>;

/** A row that can never be stale: something of it waits on the person (Grid's Needs you). */
export function gridNudgeNeverStale(row: Pick<InboxListRow, "waiting_since" | "section" | "questions">): boolean {
  return !!row.waiting_since || (row.questions?.open ?? 0) > 0 || row.section === "stopped" || row.section === "holding";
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
  if (!nudge?.agent || !agent?.live || agent.working || facts.held || gridNudgeNeverStale(row)) return null;
  if (row.run === "working" || row.run === "starting") return null;
  const local = (iso: string | null | undefined) => (iso ? Date.parse(iso) - facts.clock : Number.NaN);
  const quietFrom = local(row.last_agent_at ?? row.created_at);
  if (!Number.isFinite(quietFrom)) return null;
  const lastAt = local(nudge.last?.at);
  if (Number.isFinite(lastAt) && lastAt >= quietFrom && facts.now - lastAt < GRID_STALE_MS) return null;
  const turn = Math.max(0, Math.floor((facts.now - quietFrom) / GRID_STALE_MS));
  return { kind: "nudge", thread: row.thread_id, to: nudge.to, seq: nudge.seq, quietFrom, turn, taken: nudge.taken ?? 0, agent: agent.name };
}
