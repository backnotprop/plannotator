/**
 * The words for an agent at rest that still waits on background work it started (`InboxListRow.waiting_on`): the
 * list row's ("Waiting on Run the boat tests · 8 min", short "Waiting · 8 min") and the coordinator's Threads panel's.
 * Pure, shared by the window and the phone contract.
 */
import type { InboxWaitingOn } from "./inbox-types";

/** The longest job description kept (a command can be long). */
export const INBOX_WAITING_WHAT_MAX = 120;

/** A job's description or command as one line, cut to INBOX_WAITING_WHAT_MAX. Empty when there is nothing to say. */
export function inboxWaitingWhat(text: unknown): string {
  if (typeof text !== "string") return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > INBOX_WAITING_WHAT_MAX ? `${flat.slice(0, INBOX_WAITING_WHAT_MAX - 1).trimEnd()}…` : flat;
}

/** Whole minutes since the job started; null under a minute, as the run line counts. */
function minutesSince(since: string, now: number): number | null {
  const min = Math.floor((now - Date.parse(since)) / 60_000);
  return Number.isFinite(min) && min >= 1 ? min : null;
}

/** "Waiting on <what>[ and N more][ · M min]" in full, "Waiting[ · M min]" short (the phone contract's templates). */
export function inboxWaitingLine(what: string, more: number, minutes: number | null): { short: string; long: string } {
  const tail = minutes !== null ? ` · ${minutes} min` : "";
  return { short: `Waiting${tail}`, long: `Waiting on ${what}${more ? ` and ${more} more` : ""}${tail}` };
}

export function inboxWaitingWords(waiting: InboxWaitingOn, now: number): { short: string; long: string; /** `long` in two: a narrow row cuts the first and keeps the time. */ what: string; time: string } {
  const minutes = minutesSince(waiting.since, now);
  const what = inboxWaitingLine(waiting.what, waiting.more, null).long;
  const line = inboxWaitingLine(waiting.what, waiting.more, minutes);
  return { ...line, what, time: line.long.slice(what.length) };
}
