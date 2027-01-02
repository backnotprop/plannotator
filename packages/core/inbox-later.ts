/**
 * Send later: a message the person wrote now that goes to its agent once, at the moment they picked. A reply in a
 * thread (a coordinator's chat too) or a New message. Until then it is not in the thread's messages at all: no agent
 * can read, search, count or be woken by it. At its time the Inbox sends the request the window would have sent,
 * with the idempotency key `later:<id>`, so a restart in the middle answers the message it already wrote.
 * Server: packages/server/inbox-later.ts. Guide: docs/agent-guides/inbox-later.md.
 */
import { SCHEDULED_LATE_MS } from "./inbox-scheduled";
import { INBOX_SNOOZE_MAX_DAYS, INBOX_WEEK_START, inboxSnoozeWhen } from "./inbox-snooze";
import type { InboxUpload } from "./inbox-types";

/** Past its time by more than this when it went (the computer slept, or the Inbox was closed): it says it was late. */
export const INBOX_LATER_LATE_MS = SCHEDULED_LATE_MS;

/** `waiting` until its time; `sending` while the Inbox sends it; `sent` once written; `failed` with the reason. */
export type InboxLaterState = "waiting" | "sending" | "sent" | "failed";

export interface InboxLater {
  id: string;
  /** `reply`: into `message_id`'s thread. `new`: New message, a thread of its own. */
  kind: "reply" | "new";
  /** The message the reply answers (its thread is `thread_id`). Absent on a New message. */
  message_id?: string;
  thread_id?: string;
  /** The request the window would have sent at Send (the reply's or New message's), without its key or session. */
  request: Record<string, unknown>;
  /** The moment it goes (an ISO instant: the same moment in every time zone). */
  send_at: string;
  created_at: string;
  updated_at: string;
  state: InboxLaterState;
  /** Who wrote its words: the person's window, or a command (an agent's) that waits for the person's OK. */
  by: { kind: "person" } | { kind: "command"; name: string };
  /** Words or a recipient a command set: it never goes until the person OKs it in the window. */
  needs_ok?: true;
  /** Once sent: the message it became, when, and whether it went late. */
  sent?: { message_id: string; thread_id: string; at: string; late?: true };
  /** Couldn't be sent: why, in words, and the refusal's code. */
  failed?: { reason: string; code: string; at: string };
  /** The person said send it anyway into an archived thread (Try again). */
  anyway?: true;
}

/** What windows and commands read: the record with its words and files lifted out for drawing. */
export interface InboxLaterRow extends Omit<InboxLater, "request"> {
  words: string;
  files: string[];
  /** New message's agent and folder, as the person picked them, for the row. */
  to_label?: string;
  /** New message's thread name, when it had one. */
  thread_name?: string;
  /** One New message read alone (its page): its files' facts, and To as New message showed it (agent, project, model). */
  uploads?: InboxUpload[];
  to?: { host: string | null; project: string; model?: string };
}

/** A scheduled message's id (`ltr_…`): a New message's row in the list stands under it until its time. */
export const isInboxLaterId = (id: string | null | undefined): id is string => !!id && /^ltr_[a-z0-9]+$/.test(id);

export function inboxLaterWords(request: Record<string, unknown>): string {
  return typeof request.words === "string" ? request.words : typeof request.body === "string" ? request.body : "";
}

export function inboxLaterRow(record: InboxLater): InboxLaterRow {
  const { request, ...rest } = record;
  const files = Array.isArray(request.uploads) ? request.uploads.filter((id): id is string => typeof id === "string") : [];
  return { ...rest, words: inboxLaterWords(request), files, ...(typeof request.thread_name === "string" ? { thread_name: request.thread_name } : {}) };
}

/** Why `send_at` is refused, or null: a moment, not past, within the snooze's year. */
export function inboxLaterRefusal(sendAt: unknown, now: Date = new Date()): string | null {
  if (typeof sendAt !== "string" || Number.isNaN(Date.parse(sendAt))) return "send_at: a moment, like 2026-12-18T09:00:00Z.";
  const at = Date.parse(sendAt);
  if (at <= now.getTime()) return "That time has already passed.";
  if (at > now.getTime() + INBOX_SNOOZE_MAX_DAYS * 86_400_000) return "Pick a time within a year.";
  return null;
}

export interface InboxLaterChoice {
  id: "hour" | "tomorrow" | "days" | "week";
  label: string;
  at: string;
}

const MORNING_HOUR = 8;
const morningOf = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, MORNING_HOUR);

/** Snooze's menu, for a message: In 1 hour, Tomorrow morning, In 2 days, Next week (`weekStart`, Monday, 8:00 AM). Same moments dropped. */
export function inboxLaterChoices(now: Date = new Date(), weekStart: number = INBOX_WEEK_START): InboxLaterChoice[] {
  const hour = new Date(now.getTime() + 3_600_000);
  hour.setSeconds(0, 0);
  const all: { id: InboxLaterChoice["id"]; label: string; when: Date }[] = [
    { id: "hour", label: "In 1 hour", when: hour },
    { id: "tomorrow", label: "Tomorrow morning", when: morningOf(now, 1) },
    { id: "days", label: "In 2 days", when: morningOf(now, 2) },
    { id: "week", label: "Next week", when: morningOf(now, (weekStart - now.getDay() + 7) % 7 || 7) },
  ];
  const seen = new Set<number>();
  return all.flatMap(({ id, label, when }) => (seen.has(when.getTime()) ? [] : (seen.add(when.getTime()), [{ id, label, at: when.toISOString() }])));
}

/** "Sends tomorrow 9:00 AM", "Sends Fri 8:00 AM", read in the reader's own zone. */
export function inboxLaterWhen(sendAt: string, now: Date = new Date()): string {
  const at = new Date(sendAt);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const when = inboxSnoozeWhen(sendAt, now);
  if (at.getFullYear() === tomorrow.getFullYear() && at.getMonth() === tomorrow.getMonth() && at.getDate() === tomorrow.getDate()) {
    return `tomorrow ${when.replace(/^\w{3} /, "")}`;
  }
  return /^\d/.test(when) ? `at ${when}` : when;
}

/** Its one line's words: waiting, sending, late, or couldn't be sent. */
export function inboxLaterLine(row: Pick<InboxLater, "state" | "send_at" | "sent" | "failed" | "needs_ok">, now: Date = new Date()): string {
  if (row.state === "failed") return `Couldn't be sent. ${row.failed?.reason ?? "It was refused."}`;
  if (row.state === "sent") return row.sent?.late ? "Sent late, your Mac was asleep" : "Sent";
  if (row.state === "sending") return "Sending…";
  if (row.needs_ok) return `An agent scheduled this. Sends ${inboxLaterWhen(row.send_at, now)} once you OK it`;
  return `Sends ${inboxLaterWhen(row.send_at, now)}`;
}
