/**
 * The rolling lines under "<agent> is working" (owner, 2026-12-14: "Yes, for every agent the Inbox runs"): the step an
 * agent is on, the one it just finished, a detail under it, and how many steps the turn has taken. Each launch host
 * turns its own events into these steps (packages/server/inbox-run-steps.ts keeps them); nothing here is stored on disk.
 *
 * A step moves only when the agent does something, so a still line is itself the news that it has gone quiet.
 */

/** One step of a turn. */
export interface InboxRunStep {
  /** Counts up from 1 within the turn: the window keys its rows by it. */
  n: number;
  /** What it did, in a few words: "Read projectTicks.ts", "Ran bun test", "Thinking". */
  label: string;
  /** A line under it: the thinking's words, a result, or the lines changed. */
  detail?: string;
  /** When it began and, once it is over, ended (ms since the epoch). */
  at: number;
  end?: number;
  /** It ended in an error (a command that failed, a tool the agent got an error from). */
  failed?: true;
}

/** A launch's current or last turn, as the window reads it. */
export interface InboxRunSteps {
  launch_id: string;
  /** When the turn began (ms). */
  turn_at: number;
  /** Steps in the turn so far; `steps` may hold only the newest of them. */
  count: number;
  /** Oldest first, newest last. */
  steps: InboxRunStep[];
  /** The last time the agent did anything at all (ms): words, a step, a step's end. */
  heard_at: number;
  /** The turn ended (ms): the window shows "worked for … · N steps". */
  ended_at?: number;
}

/** No sign of the agent for this long, and no tool of its running: the reel says it has gone quiet. */
export const INBOX_RUN_QUIET_MS = 2 * 60_000;

/**
 * Whether the turn has gone quiet at `now`: nothing heard for INBOX_RUN_QUIET_MS while it was not inside a tool
 * (a long command or test run is busy, not quiet; its own clock counts up instead).
 */
export function inboxRunQuiet(turn: InboxRunSteps, now: number): boolean {
  if (turn.ended_at !== undefined || now - turn.heard_at < INBOX_RUN_QUIET_MS) return false;
  const newest = turn.steps[turn.steps.length - 1];
  return !newest || newest.end !== undefined || newest.label === "Thinking" || newest.label === "Writing";
}

/** How many steps the store keeps per launch (the window's open list). */
export const INBOX_RUN_STEPS_KEPT = 40;
/** How many the event stream sends: enough that a burst between two frames still reaches an open list whole. */
export const INBOX_RUN_STEPS_SENT = 8;
const LABEL_MAX = 120;
const DETAIL_MAX = 160;

/** One line, no control characters, at most `max` characters (an ellipsis when cut). */
export function inboxStepText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const one = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

export const inboxStepLabel = (value: unknown): string => inboxStepText(value, LABEL_MAX);
export const inboxStepDetail = (value: unknown): string => inboxStepText(value, DETAIL_MAX);

/** The frame's data as steps, or null when it is not a usable one (a newer or broken server). */
export function readInboxRunSteps(data: unknown): InboxRunSteps | null {
  const value = data as Partial<InboxRunSteps> | null;
  if (!value || typeof value.launch_id !== "string" || typeof value.turn_at !== "number" || typeof value.count !== "number" || !Array.isArray(value.steps)) return null;
  const steps = value.steps.filter((step): step is InboxRunStep => !!step && typeof step.n === "number" && typeof step.label === "string" && typeof step.at === "number");
  const heard = typeof value.heard_at === "number" ? value.heard_at : (steps[steps.length - 1]?.at ?? value.turn_at);
  return { launch_id: value.launch_id, turn_at: value.turn_at, count: value.count, steps, heard_at: heard, ...(typeof value.ended_at === "number" ? { ended_at: value.ended_at } : {}) };
}

/** What the event stream sends of a turn: its newest INBOX_RUN_STEPS_SENT steps (the window merges them by `n`). */
export function inboxRunStepsSent(turn: InboxRunSteps): InboxRunSteps {
  return turn.steps.length > INBOX_RUN_STEPS_SENT ? { ...turn, steps: turn.steps.slice(-INBOX_RUN_STEPS_SENT) } : turn;
}
