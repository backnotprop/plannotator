/**
 * Fallen behind (owner-approved 2026-11-30, design M1 "One screen, one switch"; by a press, and by "Nudge on its own"): which
 * threads look unfinished and have stopped moving, the one signal to show for each, how long it has been, and what
 * the person can do about it (Nudge its live agent, or Resume a session that ended).
 *
 * What counts (the owner's marked-up list):
 * - a pull request is stuck: a draft or open PR whose checks fail, that has a conflict, whose review asks for changes
 *   with no push since that request, or with no push for a day (green and unmerged, or not). Only on what the
 *   thread-PR reader knows now: a PR it has no current answer for (no read yet, a failed read) is never stuck, and a
 *   fact the forge did not give (GitLab and Bitbucket give no push time, conflict or review time) is no reason;
 * - the checklist is unfinished ("two out of seven") and the agent has been idle on it for 2 hours (the Checklist
 *   switch off: no checklist is read at all);
 * - nothing has moved for a day while work is plainly unfinished (covered by the two above: an open PR or an
 *   unfinished checklist, quiet that long, is always one of them);
 * - the work is done but the thread is still open: every PR merged or closed and every step done, a day on, and the
 *   person has read the agent's newest message (listed is what the agent owes, never what the person has not read:
 *   the owner, 2026-11-30; an agent closes a finished thread with resolve_message).
 * Never: an archived or snoozed thread, one that waits on the person in any way the list knows (an open question or
 * action item, a step marked waiting, a session stopped on a permission prompt), one whose session is working now,
 * one whose open PR's checks are running or not known, one the agent moved in the last 2 hours. "The person wrote
 * last" is no reason by itself. A thread nudged 3 times with no movement since says so ("Nudged 3×"); a person's
 * press can still nudge it, "Nudge on its own" never does (`behindAutoDue`). A thread whose session ended offers
 * Resume when the Inbox can bring that session back (only the person's press; never on its own):
 * the same nudge note, which starts it again.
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
/**
 * "Nudge on its own" (piece 2; the card: "At most 3 nudges per thread: after 2 quiet hours, then 8 hours later, then a day after that."): how long after the
 * nudge before it each next one waits. The first goes as soon as the thread is listed (every listed thread's agent has
 * been idle 2 hours at least), the second 8 hours after the first, the third a day after the second; then none
 * ("Nudged 3×", it waits for the person, for good). Only the stuck thing really moving (a push, a new request for
 * changes, a checklist step marked done; never a note, a step reworded or added, or another status) starts it over; where the stuck thing has no time of its own, only the person writing in
 * the thread does (`judge`). No time window: the count never runs out by itself.
 */
export const BEHIND_AUTO_GAPS_MS: readonly number[] = [0, 8 * BEHIND_HOUR, BEHIND_DAY];
/**
 * How old a PR read "Nudge on its own" may act on. Older is not known: an open PR read that long ago may have its checks
 * running, so the thread is passed over for every reason (`behindNever`) until a current read. The clock's own list read
 * asks the PR reader for a new read each tick (30 minutes), so the read the last tick asked for still counts; a read a
 * closed window left hours ago does not.
 */
export const BEHIND_AUTO_READ_MS = 40 * BEHIND_MIN;
/** The idempotency key every "Nudge on its own" note starts with (inbox-behind-auto.ts): how its nudges are told apart. */
export const BEHIND_AUTO_KEY_PREFIX = "auto-";

/**
 * A nudge note "Nudge on its own" sent (its clock, or the switch turning on): the launch's respawn never starts a
 * stopped session for it (inbox-launch.ts `maybeRespawn`). Only the person's press, Resume or reply starts one.
 */
export function isBehindAutoNote(note: { tidy?: { id: string } | null; idempotency_key?: string | null }): boolean {
  return typeof note.tidy?.id === "string" && note.tidy.id.startsWith("ndg_") && typeof note.idempotency_key === "string" && note.idempotency_key.startsWith(BEHIND_AUTO_KEY_PREFIX);
}

export interface BehindPullIn {
  /** `#212` (or the key when the number is not known). */
  label: string;
  state: "open" | "draft" | "merged" | "closed" | "unknown";
  /** The reader has a current answer for this PR (read, not failed). Without one its checks may be running. */
  known: boolean;
  checks: "passing" | "failing" | "running" | null;
  /** From the reader's current answer (GitHub only); null when not known. Unknown never lists. */
  conflict?: boolean | null;
  /** The head commit's time, ms: the last push. */
  pushedAt?: number | null;
  /** The review asks for changes now (`reviewDecision`), and when that latest request was made, ms; null otherwise. */
  changesRequestedAt?: number | null;
  /**
   * "Nudge on its own" only: the reader's answer is older than `BEHIND_AUTO_READ_MS`. Counted as not known: an open or
   * draft PR read that long ago bars the whole thread (`behindNever`), as one with no read does.
   */
  stale?: boolean;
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
  /** The session is working now: a launched session's run line says starting or working, or its connection polls busy. */
  running: boolean;
  /** Its session can be nudged now (Tidy's reach), has ended, or nothing owns the thread. */
  session: "live" | "ended" | "none";
  /** An ended session the Inbox can bring back in this thread. */
  resumable: boolean;
  /** The agent's last move here: a message or a checklist change. */
  agentMovedAt: number | null;
  /** Anything that moved here: the agent, the person, a PR's state. */
  movedAt: number;
  /**
   * `at`: when a step was last marked done, ms (what its nudges are counted from), or null with none done. Never the
   * list's own change time: a note rewritten, a step reworded or added, or another status is not the checklist moving.
   */
  steps: { done: number; total: number; at?: number | null } | null;
  pulls: readonly BehindPullIn[];
  /** When each nudge was sent (a press or "Nudge on its own"), oldest first. */
  nudges: readonly number[];
  /**
   * The person's last message here (the Inbox's notes read past), or null when they never wrote: what a thread with no
   * anchor counts its nudges from. A function is read only for a thread that needs it.
   */
  personMovedAt?: number | null | (() => number | null);
  /**
   * The newest message is the agent's and the person has not read it (`last_author` agent, `unseen` above 0): what
   * is left is the person's reading, not the agent's work, so finished work left open is not listed for it.
   */
  unreadAgentLast?: boolean;
}

export type BehindSignal =
  /** `quiet`: no push for a day; `green`: checks pass, unmerged, no push for a day; `changes`: changes requested, no push since. */
  | { kind: "pr"; state: "open" | "draft"; label: string; why: "failing" | "conflict" | "changes" | "green" | "quiet" }
  | { kind: "steps"; done: number; total: number }
  /** `state`: the shown PR's own (merged, or closed unmerged), null with no PR. */
  | { kind: "done"; label: string | null; state: "merged" | "closed" | null; done: number; total: number };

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
  /** Nudges since the stuck thing last moved (a PR's push or review request, a checklist step marked done; else the person's last message, else the thread's start). */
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
    if (signal.why === "conflict") return `PR ${signal.label} has a conflict`;
    if (signal.why === "changes") return `changes were requested on PR ${signal.label}`;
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

/** A PR's facts as the card names them: a conflict, changes requested with no push since, no push for a day (green or not). */
function pullWhy(pull: BehindPullIn, now: number): Extract<BehindSignal, { kind: "pr" }>["why"] | null {
  // An old read ("Nudge on its own"): what it said may no longer be true.
  if (pull.stale) return null;
  if (pull.checks === "failing") return "failing";
  if (pull.conflict === true) return "conflict";
  const pushedAt = pull.pushedAt ?? null;
  // Unknown push time: neither "changes requested" (was it answered?) nor "no push for a day" can be told.
  if (pushedAt === null) return null;
  if (pull.changesRequestedAt != null && pushedAt < pull.changesRequestedAt) return "changes";
  if (now - pushedAt >= BEHIND_QUIET_MS) return pull.checks === "passing" ? "green" : "quiet";
  return null;
}

/** Each reason in the order it leads: checks failed, a conflict, changes requested, then quiet (green first). */
const PULL_WHY_ORDER = ["failing", "conflict", "changes", "green", "quiet"] as const;

/**
 * The one signal that makes the thread behind and when that began (what the age counts from), or null when nothing
 * does. PRs lead, then the checklist, then done-not-closed. `moved`: when the stuck thing itself last moved, which
 * nudges are counted from (a PR's last push; for changes requested, the request; the last checklist step marked done), or null
 * when it has none (`judge` then counts from the person's last message, never an agent's). So an agent that answers each
 * nudge without moving it reaches "Nudged 3×".
 */
function signalOf(t: BehindThreadIn, now: number): { signal: BehindSignal; since: number; moved: number | null } | null {
  const quiet = now - t.movedAt;
  const agentQuiet = now - (t.agentMovedAt ?? t.movedAt);
  // `behindNever` already left out a thread with an open PR the reader does not know: every one here is known.
  const stuck = t.pulls.flatMap((pull) => {
    const why = inPlay(pull) ? pullWhy(pull, now) : null;
    return why ? [{ pull, why }] : [];
  });
  stuck.sort((a, b) => PULL_WHY_ORDER.indexOf(a.why) - PULL_WHY_ORDER.indexOf(b.why));
  const lead = stuck[0];
  if (lead) {
    const signal: BehindSignal = { kind: "pr", state: lead.pull.state as "open" | "draft", label: lead.pull.label, why: lead.why };
    // A quiet PR counts from its last push; the others from the thread's last movement.
    const since = (lead.why === "quiet" || lead.why === "green") && lead.pull.pushedAt != null ? lead.pull.pushedAt : t.movedAt;
    const moved = lead.why === "changes" ? (lead.pull.changesRequestedAt ?? null) : (lead.pull.pushedAt ?? null);
    return { signal, since, moved };
  }
  const steps = t.steps && t.steps.total > 0 ? t.steps : null;
  if (steps && steps.done < steps.total && agentQuiet >= BEHIND_IDLE_MS) return { signal: { kind: "steps", done: steps.done, total: steps.total }, since: t.agentMovedAt ?? t.movedAt, moved: steps.at ?? null };
  const pullsDone = t.pulls.length > 0 && t.pulls.every((pull) => pull.state === "merged" || pull.state === "closed");
  const stepsDone = steps ? steps.done >= steps.total : true;
  // Done but open, with the agent's newest message not read yet: the agent owes nothing; the person has reading left.
  if ((pullsDone || steps) && (t.pulls.length === 0 || pullsDone) && stepsDone && quiet >= BEHIND_QUIET_MS && !t.unreadAgentLast) {
    const shown = t.pulls.find((pull) => pull.state === "merged") ?? t.pulls[0] ?? null;
    const state = shown ? (shown.state as "merged" | "closed") : null;
    return { signal: { kind: "done", label: shown?.label ?? null, state, done: steps?.done ?? 0, total: steps?.total ?? 0 }, since: t.movedAt, moved: null };
  }
  return null;
}

/**
 * Whether the thread is on the never-list: archived, snoozed, waiting on the person, its session working, an open PR
 * whose checks run or are not known (unknown never counts as stuck), or moved just now.
 */
export function behindNever(t: BehindThreadIn, now: number): boolean {
  if (t.archived || t.snoozed || t.waitsOnPerson || t.running) return true;
  if (t.session === "none" || !t.agent) return true;
  // A PR whose state is unknown (gh missing or signed out since it was added) may be open with checks running: unknown
  // never counts, so no other rule (the checklist, done-not-closed) may list the thread meanwhile.
  // An old read ("Nudge on its own") is not known either: its checks may be running now.
  if (t.pulls.some((pull) => pull.state === "unknown" || (inPlay(pull) && (pull.stale || !pull.known || pull.checks === "running")))) return true;
  return t.agentMovedAt !== null && now - t.agentMovedAt < BEHIND_IDLE_MS;
}

/** One thread's verdict, or null when it has not fallen behind. */
export function behindOf(t: BehindThreadIn, now: number): BehindVerdict | null {
  return judge(t, now)?.verdict ?? null;
}

/**
 * "Nudge on its own" passes this thread over (the owner, 2026-11-30): the agent wrote last and the person has not read
 * it yet, so the agent may be waiting on them (a question asked in prose is no structured question). The same unread
 * mark keeps finished work left open off the list. The dialog still lists the thread, and the person's press still goes.
 */
export function behindAutoWaitsOnPerson(t: BehindThreadIn): boolean {
  return t.unreadAgentLast === true;
}

/**
 * Whether "Nudge on its own" sends this thread a nudge now: its row offers Nudge (a live session, not just nudged, not
 * nudged 3 times; never an ended session) and the schedule's wait since its last nudge is over (`BEHIND_AUTO_GAPS_MS`).
 * The nudges are the record, so a restart or a computer that slept sends at most the one that is due. Never a 4th
 * until the stuck thing really moves or the person writes in the thread (`judge` reads that thread as "Nudged 3×").
 */
export function behindAutoDue(t: BehindThreadIn, now: number): boolean {
  if (behindAutoWaitsOnPerson(t)) return false;
  const judged = judge(t, now);
  if (!judged || judged.verdict.action !== "nudge") return false;
  const { after } = judged;
  if (after.length >= BEHIND_AUTO_GAPS_MS.length) return false;
  return after.length === 0 || now - after[after.length - 1]! >= BEHIND_AUTO_GAPS_MS[after.length]!;
}

function judge(t: BehindThreadIn, now: number): { verdict: BehindVerdict; after: number[] } | null {
  if (behindNever(t, now)) return null;
  const found = signalOf(t, now);
  if (!found) return null;
  const { signal } = found;
  const quietMs = Math.max(0, now - found.since);
  // Nothing of its own to count from: the person's last message, else the thread's start, with no time window. An
  // agent's reply never starts the count over, so one that answers each nudge in words reaches "Nudged 3×" and stays.
  const person = typeof t.personMovedAt === "function" ? (found.moved === null ? t.personMovedAt() : null) : t.personMovedAt;
  const since = found.moved ?? person ?? 0;
  const after = t.nudges.filter((at) => at > since);
  const last = after.length > 0 ? after[after.length - 1]! : null;
  const ended = t.session === "ended";
  const justNudged = last !== null && now - last < BEHIND_NUDGED_HOLD_MS;
  // Resumed a moment ago (its note waits, the session is starting): "Nudged", never a second Resume meanwhile.
  const action: BehindAction = ended
    ? !t.resumable
      ? "none"
      : justNudged
        ? "nudged"
        : "resume"
    : justNudged
      ? "nudged"
      : after.length >= BEHIND_NUDGES_MAX
        ? "stuck"
        : "nudge";
  return { verdict: { id: t.id, name: t.name, agent: t.agent, signal, quietMs, age: behindAge(quietMs), action, ended, nudged: after.length, reason: behindReason(signal, quietMs) }, after };
}

/** The rule's order: the live ones by how long they have been quiet (longest first), the ended ones last. */
export function behindOrder(a: BehindVerdict, b: BehindVerdict): number {
  return Number(a.ended) - Number(b.ended) || b.quietMs - a.quietMs || a.id.localeCompare(b.id);
}

/** Every thread that fell behind, in the rule's order (`behindOrder`). */
export function behindList(threads: readonly BehindThreadIn[], now: number): BehindVerdict[] {
  return threads.flatMap((t) => behindOf(t, now) ?? []).sort(behindOrder);
}

/**
 * What the person can act on (the pill's count, design M1 "It counts what still needs the person"): every listed
 * thread except the ones just nudged and an ended session the Inbox cannot bring back (no button: it stays in the
 * dialog under the others, but never holds the pill up by itself). `auto`: "Nudge on its own" is on, so a row that
 * offers Nudge is the system's to nudge: only a thread nudged 3 times and an ended session to Resume count.
 */
export function behindCount(list: readonly BehindVerdict[], auto = false): number {
  return list.filter((v) => (auto ? v.action === "stuck" || v.action === "resume" : v.action !== "nudged" && v.action !== "none")).length;
}

/** Which button was pressed: Nudge (one row) or Nudge all, or one row's Resume; `auto`: "Nudge on its own". */
export type BehindPress = "nudge" | "resume" | "auto";

/**
 * Whether this press may send the thread its note now. A Nudge (or Nudge all) reaches only a live session (a stuck one
 * too: 3× stops only nudging on its own), never an ended one: a note to an ended session starts it again, a paid agent
 * session, and only that row's own Resume may do that. "Nudge on its own" sends only to a row that offers Nudge: never
 * a stuck one (3×: it waits for the person) and never an ended one (only the person's Resume restarts a session).
 */
export function behindPressable(action: BehindAction, press: BehindPress): boolean {
  if (press === "auto") return action === "nudge";
  return press === "resume" ? action === "resume" : action === "nudge" || action === "stuck";
}
