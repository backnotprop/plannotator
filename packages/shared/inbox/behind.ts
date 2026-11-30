/**
 * Fallen behind (owner-approved 2026-11-30, design M1 "One screen, one switch"; piece 1, by a press only): which
 * threads look unfinished and have stopped moving, the one signal to show for each, how long it has been, and what
 * the person can do about it (Nudge its live agent, or Resume a session that ended).
 *
 * What counts (the owner's marked-up list):
 * - a pull request is stuck: a draft or open PR whose checks fail, with changes requested, or with no movement for a day;
 * - the checklist is unfinished ("two out of seven") and the agent has been idle on it for 2 hours;
 * - nothing has moved for a day while work is plainly unfinished (covered by the two above: an open PR or an
 *   unfinished checklist, quiet that long, is always one of them);
 * - the work is done but the thread is still open: every PR merged or closed and every step done, a day on.
 * Never: an archived or snoozed thread, one that waits on the person (an open question or action item, a step marked
 * waiting), one whose checks are running, one the agent moved in the last 2 hours. "The person wrote last" is no
 * reason by itself. A thread nudged 3 times with no movement since stays listed but is no longer nudged. A thread
 * whose session ended cannot be nudged: it offers Resume when the Inbox can bring that session back.
 *
 * Pure: no runtime APIs, so the server, the window and the tests share it. The server feeds it what the Inbox already
 * stores (packages/server/inbox-behind.ts).
 */

export const BEHIND_MIN = 60_000;
export const BEHIND_HOUR = 60 * BEHIND_MIN;
export const BEHIND_DAY = 24 * BEHIND_HOUR;
/** The agent moved this recently: never behind. Also how long a checklist waits on an idle agent. */
export const BEHIND_IDLE_MS = 2 * BEHIND_HOUR;
/** An open PR, or finished work left open, this long with no movement. */
export const BEHIND_QUIET_MS = BEHIND_DAY;
/** After this many nudges with no movement since, the thread is left to the person. */
export const BEHIND_NUDGES_MAX = 3;
/** A nudge stays "Nudged" (not pressed again) this long while nothing moves. */
export const BEHIND_NUDGED_HOLD_MS = BEHIND_IDLE_MS;

export interface BehindPullIn {
  /** `#212` (or the key when the number is not known). */
  label: string;
  state: "open" | "draft" | "merged" | "closed" | "unknown";
  checks: "passing" | "failing" | "running" | null;
  review: "approved" | "changes_requested" | "review_required" | null;
}

/** One thread as the rule reads it. Times are ms on the server's clock. */
export interface BehindThreadIn {
  id: string;
  name: string;
  /** The agent that owns the thread (host such as `pi`, its display name), or null when no agent session owns it. */
  agent: { host: string | null; name: string } | null;
  archived: boolean;
  snoozed: boolean;
  /** An open question or action item for the person, or a checklist step waiting on them. */
  waitsOnPerson: boolean;
  /** A launched session's run line says it is starting or working. */
  running: boolean;
  /** Its session can be nudged now (Tidy's reach), has ended, or nothing owns the thread. */
  session: "live" | "ended" | "none";
  /** An ended session the Inbox can bring back in this thread. */
  resumable: boolean;
  /** The agent's last move here: a message or a checklist change. */
  agentMovedAt: number | null;
  /** Anything that moved here: the agent, the person, a PR's state. */
  movedAt: number;
  steps: { done: number; total: number } | null;
  pulls: readonly BehindPullIn[];
  /** When each nudge was sent, oldest first. */
  nudges: readonly number[];
}

export type BehindSignal =
  | { kind: "pr"; state: "open" | "draft"; label: string; why: "failing" | "changes" | "quiet" }
  | { kind: "steps"; done: number; total: number }
  | { kind: "done"; label: string | null; done: number; total: number };

export type BehindAction = "nudge" | "nudged" | "stuck" | "resume" | "none";

export interface BehindVerdict {
  id: string;
  name: string;
  agent: BehindThreadIn["agent"];
  signal: BehindSignal;
  /** How long nothing moved, ms (what the age reads). */
  quietMs: number;
  /** "4d", "6h". */
  age: string;
  action: BehindAction;
  /** The session ended: the row sits last, on two lines. */
  ended: boolean;
  /** Nudges since the last movement. */
  nudged: number;
  /** The reason as the nudge says it (`behindReason`). */
  reason: string;
}

/** The age a row shows: whole days from a day on, else whole hours (2h at least, since nothing younger is listed). */
export function behindAge(quietMs: number): string {
  if (quietMs >= BEHIND_DAY) return `${Math.floor(quietMs / BEHIND_DAY)}d`;
  return `${Math.max(1, Math.floor(quietMs / BEHIND_HOUR))}h`;
}

const days = (ms: number) => {
  const n = Math.max(1, Math.floor(ms / BEHIND_DAY));
  return n === 1 ? "a day" : `${n} days`;
};

/**
 * The reason as the agent reads it, after "This thread looks unfinished: ". Every phrase lives here so it can be
 * re-worded in one place.
 */
export function behindReason(signal: BehindSignal, quietMs: number): string {
  if (signal.kind === "pr") {
    if (signal.why === "failing") return `the checks on PR ${signal.label} are failing`;
    if (signal.why === "changes") return `PR ${signal.label} has changes requested`;
    return `PR ${signal.label} has not moved for ${days(quietMs)}`;
  }
  if (signal.kind === "steps") return `its checklist is at ${signal.done} of ${signal.total}`;
  return "everything is done but it is still open";
}

/** The message a nudged agent receives (agent-facing words: the owner approves any change). */
export function behindNudgeText(reason: string): string {
  return `This thread looks unfinished: ${reason}. Pick it up, or say here where it stands.`;
}

const inPlay = (pull: BehindPullIn) => pull.state === "open" || pull.state === "draft";

/** The one signal that makes the thread behind, or null when nothing does. PRs lead, then the checklist, then done-not-closed. */
function signalOf(t: BehindThreadIn, now: number): BehindSignal | null {
  const quiet = now - t.movedAt;
  const agentQuiet = now - (t.agentMovedAt ?? t.movedAt);
  for (const pull of t.pulls) {
    if (!inPlay(pull)) continue;
    const state = pull.state as "open" | "draft";
    if (pull.checks === "failing") return { kind: "pr", state, label: pull.label, why: "failing" };
    if (pull.review === "changes_requested") return { kind: "pr", state, label: pull.label, why: "changes" };
  }
  const quietPull = t.pulls.find(inPlay);
  if (quietPull && quiet >= BEHIND_QUIET_MS) return { kind: "pr", state: quietPull.state as "open" | "draft", label: quietPull.label, why: "quiet" };
  const steps = t.steps && t.steps.total > 0 ? t.steps : null;
  if (steps && steps.done < steps.total && agentQuiet >= BEHIND_IDLE_MS) return { kind: "steps", done: steps.done, total: steps.total };
  const pullsDone = t.pulls.length > 0 && t.pulls.every((pull) => pull.state === "merged" || pull.state === "closed");
  const stepsDone = steps ? steps.done >= steps.total : true;
  if ((pullsDone || steps) && (t.pulls.length === 0 || pullsDone) && stepsDone && quiet >= BEHIND_QUIET_MS) {
    const merged = t.pulls.find((pull) => pull.state === "merged") ?? t.pulls[0] ?? null;
    return { kind: "done", label: merged?.label ?? null, done: steps?.done ?? 0, total: steps?.total ?? 0 };
  }
  return null;
}

/** Whether the thread is on the never-list: archived, snoozed, waiting on the person, checks running, or moved just now. */
export function behindNever(t: BehindThreadIn, now: number): boolean {
  if (t.archived || t.snoozed || t.waitsOnPerson || t.running) return true;
  if (t.session === "none" || !t.agent) return true;
  if (t.pulls.some((pull) => inPlay(pull) && pull.checks === "running")) return true;
  return t.agentMovedAt !== null && now - t.agentMovedAt < BEHIND_IDLE_MS;
}

/** One thread's verdict, or null when it has not fallen behind. */
export function behindOf(t: BehindThreadIn, now: number): BehindVerdict | null {
  if (behindNever(t, now)) return null;
  const signal = signalOf(t, now);
  if (!signal) return null;
  const quietMs = Math.max(0, now - (signal.kind === "steps" ? (t.agentMovedAt ?? t.movedAt) : t.movedAt));
  const since = Math.max(t.movedAt, t.agentMovedAt ?? 0);
  const after = t.nudges.filter((at) => at > since);
  const last = after.length > 0 ? after[after.length - 1]! : null;
  const ended = t.session === "ended";
  const action: BehindAction = ended
    ? t.resumable
      ? "resume"
      : "none"
    : after.length >= BEHIND_NUDGES_MAX
      ? "stuck"
      : last !== null && now - last < BEHIND_NUDGED_HOLD_MS
        ? "nudged"
        : "nudge";
  return { id: t.id, name: t.name, agent: t.agent, signal, quietMs, age: behindAge(quietMs), action, ended, nudged: after.length, reason: behindReason(signal, quietMs) };
}

/** Every thread that fell behind: the live ones by how long they have been quiet (longest first), the ended ones last. */
export function behindList(threads: readonly BehindThreadIn[], now: number): BehindVerdict[] {
  const out = threads.flatMap((t) => behindOf(t, now) ?? []);
  return out.sort((a, b) => Number(a.ended) - Number(b.ended) || b.quietMs - a.quietMs || a.id.localeCompare(b.id));
}

/** What still needs the person (the pill's count): every listed thread except the ones just nudged. */
export function behindCount(list: readonly BehindVerdict[]): number {
  return list.filter((v) => v.action !== "nudged").length;
}
