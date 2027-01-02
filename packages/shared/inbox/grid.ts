/**
 * Grid (approval "inbox-agent-grid", 2026-11-24, round 3; the bars taken out
 * 2026-11-29): one list of the pieces of work agents carry, grouped Needs you,
 * Moving, Not moving, Landed, Not started and Dropped, each with its PR's state
 * and how long it has been where it is ("Needs you 32 min", "Not moving 3 h").
 *
 * A piece of work is a thread with an agent, as the window's list already has
 * it (every linked computer's rows included), with the PRs put on it. A PR on
 * two threads is the work of the thread it was put on first, so it is one line
 * and counts once (packages/inbox/grid/gridInput.ts decides that). Nothing
 * here reads anything: the window passes what it holds (`GridThreadIn`) and
 * the time, and draws what comes back. No new agent field, tool or poll.
 *
 * What stays (the approval's decay rules):
 * - open work stays (Moving, Not moving after 20 quiet minutes, Not started);
 *   work that needs the person never leaves by age;
 * - landed work stays until the person has seen its line, and 3 h at least;
 *   unseen for more than 12 h it is only a count in the Since line (seen when
 *   that line is), never gone while unseen;
 * - nothing else leaves without first being in Dropped (every PR closed
 *   unmerged, the agent ended, 3 days with no movement);
 * - Dropped stays until seen, and 3 h at least; then Earlier, for 7 days.
 * "Seen" is the person's look at that line (`seen`, kept with the thread on
 * its own computer). An end older than 7 days that no look ever showed (work
 * that ended before Grid could show it) is not drawn.
 *
 * A line the person hid (`GridThreadIn.hidden`) is in none of the groups,
 * counts or the Since line: it is only in `hidden`, for good, until Unhide.
 *
 * Round 4 (approved 2026-11-24, built 2026-11-25; on the barless lines
 * 2026-12-01): Stale, between Not moving and Landed. Open work with nothing
 * happening for 3 hours (no step, push, test run or message) while its agent
 * is still there, or a plan not started 12 hours after it was made. Work that
 * needs the person is never stale; anything happening brings it back to
 * Moving. A stale line can be nudged (`GridAction` "nudge"): a reply from the
 * person in its thread (grid-nudge.ts has its words). A nudged stretch stays
 * in the line's pieces (the readout) as Stale after the work moves again.
 *
 * Pure: no runtime APIs, so the window and the tests share it.
 */
import type { InboxCloudProvider } from "@plannotator/core/inbox-cloud-accounts";
import type { InboxGridNudgeRow } from "@plannotator/core/inbox-types";

export type GridGroup = "you" | "move" | "quiet" | "stale" | "land" | "plan" | "drop";

/** The groups in page order, each with its heading. Landed's heading takes its word for when its work landed. */
export const GRID_GROUPS: readonly { id: GridGroup; heading: string; count: string }[] = [
  { id: "you", heading: "Needs you", count: "need you" },
  { id: "move", heading: "Moving", count: "moving" },
  { id: "quiet", heading: "Not moving", count: "not moving" },
  { id: "stale", heading: "Stale", count: "stale" },
  { id: "land", heading: "Landed", count: "landed" },
  { id: "plan", heading: "Not started", count: "not started" },
  { id: "drop", heading: "Dropped", count: "dropped" },
];

/** A piece of a line's life (the readout lists them with their times): where the work was, from when to when (ms). */
export type GridPieceKind = "work" | "pr" | "wait" | "idle" | "stale";
export interface GridPiece {
  kind: GridPieceKind;
  from: number;
  to: number;
}
export const GRID_PIECE_NAMES: Readonly<Record<GridPieceKind, string>> = { work: "Working", pr: "PR", wait: "Needs you", idle: "Not moving", stale: "Stale" };

/** A line's PR state, as the list's row mark draws it: the PR still in play, else merged or closed. */
export type GridPrState = "open" | "draft" | "merged" | "closed" | "unknown";

export type GridDropWhy = "PR closed" | "agent ended" | "quiet 3 days";

/**
 * What a line can do: open its thread; on a stale line whose thread names where a reply goes and whose agent there is
 * live, nudge that agent (`agent`: its name). A nudge is a reply on message `to` (on the thread's own computer); its
 * idempotency key (grid-nudge-key.ts) is made from `quietFrom` (on the thread's clock), `turn` (the three-hour turn of
 * the stretch) and `taken` (the thread's nudges taken back), so a second press, a second window or a held copy writes
 * it once, and a press after a Take back writes a new one.
 */
export type GridAction =
  | { kind: "open"; thread: string }
  | { kind: "nudge"; thread: string; to: string; seq: number; quietFrom: number; turn: number; taken: number; agent: string };

export const GRID_MIN = 60_000;
export const GRID_HOUR = 60 * GRID_MIN;
export const GRID_DAY = 24 * GRID_HOUR;
/** Open work with no movement this long is Not moving. */
export const GRID_QUIET_MS = 20 * GRID_MIN;
/** Open work with no movement this long is Stale (its agent still there); a nudge is offered again after as long. */
export const GRID_STALE_MS = 3 * GRID_HOUR;
/** A plan not started this long after it was made is Stale. */
export const GRID_PLAN_STALE_MS = 12 * GRID_HOUR;
/** Landed and Dropped stay at least this long, seen or not. */
export const GRID_KEEP_MS = 3 * GRID_HOUR;
/** Landed work unseen this long is only a count in the Since line. */
export const GRID_LANDED_MAX_MS = 12 * GRID_HOUR;
/** Open work quiet this long is Dropped. */
export const GRID_DROP_QUIET_MS = 3 * GRID_DAY;
/** How long Earlier keeps what left. */
export const GRID_EARLIER_MS = 7 * GRID_DAY;
/** An end this old that no look ever showed happened before Grid could show it: not drawn. */
export const GRID_FIRST_SIGHT_MS = 7 * GRID_DAY;

/** One PR of a line, as the list's summary has it. */
export interface GridPullIn {
  key: string;
  label: string | null;
  state: "open" | "draft" | "merged" | "closed" | "unknown";
  /** When it was put on the thread (where its PR piece starts); null from an Inbox before the summary's items. */
  added_at: string | null;
  /** For a merged or closed PR: when the Inbox saw that state. */
  read_at: string | null;
  checks: "passing" | "failing" | "running" | null;
  /**
   * When the thread's computer saw its checks change (a push starts a run, a run ends), within minutes; null when it
   * did not see it happen (no read close enough before it, or an older Inbox). Movement, as a step or a message is.
   */
  checks_at?: string | null;
  review: "approved" | "changes_requested" | "review_required" | null;
}

/**
 * Nudge on one thread (the row's `grid_nudge`, core `InboxGridNudgeRow`), with what the window knows besides: the agent
 * the nudge goes to (its name and whether its session is live: null when not known), a nudge for the thread held in
 * this Inbox's outbox while its computer is away (`held`: when it was pressed, and what the outbox says), and one its
 * computer refused when it got there (`refused`: the outbox's words, and the quiet stretch it was pressed in).
 */
export interface GridNudgeIn extends Omit<InboxGridNudgeRow, "agent"> {
  agent: { name: string; live: boolean | null } | null;
  held: { at: string; words: string } | null;
  refused: { words: string; quiet_from: number } | null;
}

/** A thread's checklist as Grid reads it (the row's `steps_progress`). */
export interface GridStepsIn {
  done: number;
  total: number;
  doing: string | null;
  at: string;
}

/** Where an agent runs when on no computer of the person's: their boat or Conductor account, or a cloud agent's own cloud. */
export type GridAgentCloud = InboxCloudProvider | "cloud";

/** One thread as Grid reads it (packages/inbox/grid/gridInput.ts makes it from a list row and its agent). Times on this computer's clock. */
export interface GridThreadIn {
  id: string;
  name: string;
  /** The computer whose thread it is (`ibx_…`) when another computer's; null for this one's. */
  machine: string | null;
  /** `app`: the app it runs in when not its host's own (Oh My Pi); `runsIn`: what it is known to run in ("Rex · Release / checks", "Herdr"); `inConductor`: that is the Conductor app. */
  agent: { key: string; name: string; host: string | null; cloud?: GridAgentCloud; boatLaunch?: true; app?: string; runsIn?: string; inConductor?: true } | null;
  /** Its computer's list has the agent, and its session is connected now. */
  agentLive?: boolean;
  /** The agent's state now (null: not known), and whether this thread is the one it last worked in. */
  agentState: "working" | "idle" | "ended" | "waiting" | null;
  agentHere: boolean;
  /** When the agent was last heard, for an ended one. */
  agentEndedAt: string | null;
  /** The agent waits in its own terminal (the agent's status mark): a permission prompt or a question. */
  terminal: "permission" | "question" | null;
  /** A launched session's run line says it works. */
  running: boolean;
  created_at: string;
  last_agent_at: string | null;
  /** The list's section (`stopped`, `holding`, `waiting`, `new`, `sent`, `quiet`). */
  section: string;
  waiting_since: string | null;
  /** The first open question's words, how many are open, and how many of them are action items. */
  prompt: string | null;
  open: number;
  actions: number;
  /** A plan waits for the person's Start (the row's `plan_waiting`). */
  plan?: boolean;
  /** The person's reply is the last message: when, and when the agent read it. */
  sent: { at: string; checked_at: string | null } | null;
  session_ended: boolean;
  /** The PRs that are this line's work, the one to name first. */
  pulls: readonly GridPullIn[];
  /**
   * The thread's own PR as the Inbox list's filter reads it (its summary's headline), even when that PR is another
   * line's work and so not in `pulls`; null: the thread has no PR. The filter's PR picks read this.
   */
  rowPull: GridPrState | null;
  steps: GridStepsIn | null;
  /** The person's last look at this line (`through`: its last landing or drop that look showed; `at`: when), ms. */
  seen: { through: number; at: number } | null;
  /** Nudge (`GridNudgeIn`). Null from an Inbox that carries none: no Nudge. */
  nudge: GridNudgeIn | null;
  /** The person hid this line from Grid (kept with the thread on its own computer). */
  hidden: boolean;
}

export interface GridLine {
  id: string;
  name: string;
  /** The PR's number as shown beside the name (`#88`). */
  pr: string | null;
  /** Its PRs as one mark: the state and how many (null: no PR). */
  pull: { state: GridPrState; count: number } | null;
  /** The thread's own PR state for the filter (`GridThreadIn.rowPull`). */
  rowPull: GridPrState | null;
  hidden: boolean;
  machine: string | null;
  agent: GridThreadIn["agent"];
  group: GridGroup;
  /** Landed and not seen yet: drawn bold. */
  fresh: boolean;
  /** Its landing or drop (`merged`, `dropped.at`) is not seen yet: counted in the Since line until a look shows it. */
  unseen: boolean;
  pieces: GridPiece[];
  merged: number | null;
  dropped: { at: number; why: GridDropWhy } | null;
  planned: number | null;
  /** What it asks the person, under the name. */
  ask: string | null;
  /**
   * After the last piece: the PR's checks or review, or draft (`pr`: the PR it is about; `since`: when failing tests
   * were seen to start failing, when known), or a stale plan's "not started".
   */
  detail: { words: string; bad: boolean; pr?: string | null; since?: number | null } | null;
  steps: GridStepsIn | null;
  /** A stale line: when its quiet stretch began (its last movement, or when its plan was made). */
  staleFrom: number | null;
  /**
   * The thread's last nudge: when, whether it was sent in the quiet stretch the line is in now ("Nudged 12 min ago"),
   * and, for one still held for its computer, what the outbox says ("Will send when Mac mini is back").
   */
  nudged: { at: number; now: boolean; held: string | null } | null;
  /** A held nudge its computer refused when it got there, pressed in the stretch the line is in now: the outbox's words. */
  refused: string | null;
  /** The agent a nudge goes to (it may not be the line's own agent after a hand-off), by name; null when not known. */
  nudgeTo: string | null;
  actions: GridAction[];
  /** The order within its group. */
  at: number;
}

export interface GridModel {
  groups: { id: GridGroup; lines: GridLine[] }[];
  counts: Record<GridGroup, number>;
  /** What landed or dropped that the person has not seen, since their last look; null with nothing to say (or no look yet). */
  since: { at: number; merged: number; dropped: number } | null;
  /** Landed lines too long unseen to draw: only counted in the Since line, and seen when it is. */
  counted: GridLine[];
  /** What left Grid in the last 7 days, newest first. */
  earlier: GridLine[];
  /**
   * The lines the person hid, newest first: open work for as long as it is open, and ended work (landed or dropped)
   * for 7 days after it ended, as Earlier keeps it. After that it is no longer listed, and still hidden.
   */
  hidden: GridLine[];
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
};

function askWords(t: GridThreadIn): string | null {
  if (t.waiting_since || t.open > 0 || t.section === "stopped" || t.section === "holding") {
    if (t.prompt) return t.prompt;
    if (t.actions > 0) return t.actions === 1 ? "1 action item" : `${t.actions} action items`;
    return t.open > 1 ? `${t.open} questions` : "A question";
  }
  if (t.plan) return "Approval needed";
  if (t.terminal && t.agentHere) return t.terminal === "permission" ? "Asks for permission in its terminal" : "Asks a question in its terminal";
  return null;
}

/** A PR still in play (open, a draft, or not read yet): only its checks changing is movement (a push starts a run). */
export const gridPullInPlay = (state: GridPullIn["state"]): boolean => state === "open" || state === "draft" || state === "unknown";
const inPlay = gridPullInPlay;

/**
 * The thread each PR is the work of: the one it was put on first (then the lower thread id), so a PR on two threads is
 * one line, counted once, and moves only that line. The window's Grid (gridInput.ts) and a nudge's refusal on the
 * server (inbox-grid-nudge.ts) read movement by it alike.
 */
export function gridPullOwners(couplings: Iterable<{ thread: string; key: string; added_at: string }>): Map<string, string> {
  const first = new Map<string, { thread: string; at: string }>();
  for (const { thread, key, added_at } of couplings) {
    const was = first.get(key);
    if (!was || added_at < was.at || (added_at === was.at && thread < was.thread)) first.set(key, { thread, at: added_at });
  }
  return new Map([...first].map(([key, v]) => [key, v.thread]));
}

/** What a thread's quiet stretch is read from (`gridStretch`): its own times, the PRs that are its work, its checklist's last step, its newest nudge. */
export interface GridStretchIn {
  created_at: string;
  last_agent_at: string | null;
  sent: { at: string; checked_at: string | null } | null;
  pulls: readonly Pick<GridPullIn, "added_at" | "state" | "checks_at">[];
  steps_at: string | null;
  nudge: { at: string; quiet_from: string } | null;
}

/**
 * When a thread last moved (`moved`: its start, an agent message, the agent reading the person's reply that is not a
 * nudge, its first PR put on, a step, a check run seen on a PR in play), and, for a plan no agent has read or answered,
 * the plan's time (`plan`). A nudge's quiet stretch starts at `plan ?? moved`. One rule for Grid's lines, the Inbox
 * list's Nudge (the thread's computer sends it as `grid_nudge.quiet_from`) and a nudge's refusal there.
 */
export function gridStretch(t: GridStretchIn, now: number): { moved: number; plan: number | null; sentIsNudge: boolean } {
  const start = ms(t.created_at) ?? now;
  const lastAt = ms(t.nudge?.at);
  // The nudge's own delivery is not movement: the agent being handed the person's nudge has done nothing yet.
  const sentIsNudge = lastAt !== null && t.sent !== null && ms(t.sent.at) === lastAt;
  const starts = t.pulls.flatMap((p) => ms(p.added_at) ?? []);
  const prAt = starts.length > 0 ? Math.min(...starts) : start;
  // A check run seen to start or end on an open PR is movement too (a push starts one).
  const checksAt = Math.max(start, ...t.pulls.flatMap((p) => (inPlay(p.state) ? (ms(p.checks_at) ?? []) : [])));
  const moved = Math.max(start, ms(t.last_agent_at) ?? start, (sentIsNudge ? null : ms(t.sent?.checked_at)) ?? start, prAt, ms(t.steps_at) ?? start, checksAt);
  const plan = !t.last_agent_at && t.sent && (!t.sent.checked_at || sentIsNudge) ? ((sentIsNudge ? ms(t.nudge?.quiet_from) : ms(t.sent.at)) ?? start) : null;
  return { moved, plan, sentIsNudge };
}

/** A line's PRs as one: open while any is; else merged (any merged) or closed, ended at the last end. */
function prsOf(pulls: readonly GridPullIn[]): { label: string | null; at: number | null; state: "open" | "merged" | "closed"; mark: GridPrState; end: number | null; detail: GridLine["detail"] } | null {
  if (pulls.length === 0) return null;
  const starts = pulls.flatMap((p) => ms(p.added_at) ?? []);
  const at = starts.length > 0 ? Math.min(...starts) : null;
  const open = pulls.filter((p) => inPlay(p.state));
  if (open.length > 0) return { label: open[0]!.label, at, state: "open", mark: open[0]!.state, end: null, detail: detailOf(open) };
  const merged = pulls.filter((p) => p.state === "merged");
  const ends = pulls.flatMap((p) => ms(p.read_at) ?? []);
  const state = merged.length > 0 ? "merged" : "closed";
  return { label: (merged.at(-1) ?? pulls.at(-1)!).label, at, state, mark: state, end: ends.length > 0 ? Math.max(...ends) : null, detail: null };
}

function detailOf(open: readonly GridPullIn[]): GridLine["detail"] {
  const failing = open.find((p) => p.checks === "failing");
  if (failing) return { words: "tests failing", bad: true, pr: failing.label, ...(failing.checks_at ? { since: ms(failing.checks_at) } : {}) };
  if (open.some((p) => p.checks === "running")) return { words: "tests running", bad: false };
  const first = open[0]!;
  if (first.review === "approved") return { words: "reviewed", bad: false };
  if (first.checks === "passing") return { words: "tests passing", bad: false };
  return first.state === "draft" ? { words: "draft", bad: false, pr: first.label } : null;
}

/** The line's pieces: Working from the start, PR from when it was put on, and over them a nudged stale stretch, then Needs you, Not moving or Stale to the end. */
function piecesOf(start: number, prAt: number | null, end: number, ...overs: (GridPiece | null)[]): GridPiece[] {
  let pieces: GridPiece[] = prAt !== null && prAt < end ? [{ kind: "work", from: start, to: prAt }, { kind: "pr", from: prAt, to: end }] : [{ kind: "work", from: start, to: end }];
  for (const over of overs) pieces = laid(pieces, over);
  return pieces.filter((p) => p.to > p.from);
}

/** `over` laid on the pieces: what it covers is its kind. */
function laid(pieces: GridPiece[], over: GridPiece | null): GridPiece[] {
  if (over && over.to > over.from) {
    const cut: GridPiece[] = [];
    for (const p of pieces) {
      if (over.to <= p.from || over.from >= p.to) cut.push(p);
      else {
        if (p.from < over.from) cut.push({ kind: p.kind, from: p.from, to: over.from });
        cut.push({ kind: over.kind, from: Math.max(over.from, p.from), to: Math.min(over.to, p.to) });
        if (p.to > over.to) cut.push({ kind: p.kind, from: over.to, to: p.to });
      }
    }
    // Two pieces of one kind that meet are one.
    const joined: GridPiece[] = [];
    for (const p of cut.filter((piece) => piece.to > piece.from)) {
      const was = joined.at(-1);
      if (was && was.kind === p.kind && was.to === p.from) joined[joined.length - 1] = { ...was, to: p.to };
      else joined.push(p);
    }
    return joined;
  }
  return pieces;
}

export type GridPlace = { line: GridLine; place: "shown" | "earlier" | "counted" };

/**
 * Whether a thread is a piece of work Grid shows at all. The one place that says it: today every thread with an
 * agent. What a thread with no PR carries to decide on: `steps` (a checklist, `done` of `total`, or null), `open` /
 * `prompt` / `waiting_since` (a question to the person), `running` and `agentState` with `agentHere` (its agent works
 * now, in this thread), `session_ended` and `agentState === "ended"` (its session ended), `last_agent_at`, `sent`.
 */
export function gridIsWork(t: GridThreadIn): boolean {
  return t.agent !== null;
}

/** Where one thread sits now: a shown line, a line in Earlier, a count in the Since line only, or nothing. */
export function gridPlace(t: GridThreadIn, now: number): GridPlace | null {
  return gridPlaceTimed(t, now).placed;
}

/**
 * `gridPlace`, and `until`: the first time after `now` its answer can change with the clock alone (its inputs the
 * same). An open line, whose length runs to now, changes each minute; a landed, dropped or not started one only when it crosses
 * one of its marks (3 h, 12 h, 3 days, a week); nothing drawn stays so.
 */
export function gridPlaceTimed(t: GridThreadIn, now: number): { placed: GridPlace | null; until: number } {
  const next = (...marks: number[]) => marks.reduce((first, mark) => (mark > now && mark < first ? mark : first), Infinity);
  const timed = (placed: GridPlace | null, until: number) => ({ placed, until });
  if (!gridIsWork(t)) return timed(null, Infinity);
  const start = ms(t.created_at) ?? now;
  const pr = prsOf(t.pulls);
  const prAt = pr?.at ?? null;
  const working = t.running || (t.agentState === "working" && t.agentHere);
  const lastNudge = t.nudge?.last ?? null;
  const lastAt = ms(lastNudge?.at);
  // A nudge held for the thread's computer is a nudge sent, in every window and after a reload: it counts as nudged now.
  const heldAt = ms(t.nudge?.held?.at);
  const nudgeAt = heldAt !== null && (lastAt === null || heldAt > lastAt) ? heldAt : lastAt;
  const stretch = gridStretch({ created_at: t.created_at, last_agent_at: t.last_agent_at, sent: t.sent, pulls: t.pulls, steps_at: t.steps?.at ?? null, nudge: lastNudge }, now);
  const { moved } = stretch;
  // A nudged stretch the work came back from stays on the bar as Stale: from its start to the agent's first answer.
  const nudgeFrom = ms(lastNudge?.quiet_from);
  const nudgedStretch: GridPiece | null =
    lastAt !== null && nudgeFrom !== null && moved > lastAt ? { kind: "stale", from: nudgeFrom, to: Math.min(ms(lastNudge?.answered_at) ?? moved, moved) } : null;
  const ask = askWords(t);
  const ended = t.session_ended || t.agentState === "ended";
  const unseen = (at: number) => t.seen === null || t.seen.through < at;
  // Seen and past its three hours: Earlier, for a week from the later of those.
  const afterSeen = (at: number, line: GridLine): GridPlace | null => (now - Math.max(at + GRID_KEEP_MS, t.seen?.at ?? 0) < GRID_EARLIER_MS ? { place: "earlier", line } : null);
  const base = {
    id: t.id,
    name: t.name,
    pr: pr?.label ?? null,
    pull: pr ? { state: pr.mark, count: t.pulls.length } : null,
    rowPull: t.rowPull,
    hidden: t.hidden,
    machine: t.machine,
    agent: t.agent,
    fresh: false,
    unseen: false,
    merged: null,
    dropped: null,
    planned: null,
    ask: null,
    detail: pr?.detail ?? null,
    steps: t.steps,
    staleFrom: null,
    nudged: nudgeAt !== null ? { at: nudgeAt, now: nudgeAt >= moved, held: nudgeAt === heldAt ? t.nudge!.held!.words : null } : null,
    refused: null,
    nudgeTo: t.nudge?.agent?.name ?? null,
    actions: [{ kind: "open", thread: t.id }] as GridAction[],
  } satisfies Partial<GridLine>;
  const idleOver = (end: number): GridPiece | null => (!working && end - moved >= GRID_QUIET_MS ? { kind: "idle", from: moved, to: end } : null);
  /**
   * A stale line: its refusal, and its actions. Nudge, while its thread names where a reply goes, the agent it goes to
   * is live (not known: no Nudge), none is held for its computer, none was refused in this stretch, and none went in
   * the last three quiet hours.
   */
  const staleOf = (quietFrom: number): Pick<GridLine, "refused" | "actions"> => {
    const nudge = t.nudge;
    // A refusal of a nudge pressed in this stretch (its start the same to within a minute: clocks are read again).
    const refused = nudge?.refused && Math.abs(nudge.refused.quiet_from - quietFrom) < GRID_MIN ? nudge.refused.words : null;
    const again = nudgeAt === null || nudgeAt < quietFrom || now - nudgeAt >= GRID_STALE_MS;
    if (!nudge || nudge.agent?.live !== true || nudge.held || refused || !again) return { refused, actions: base.actions };
    const turn = Math.floor((now - quietFrom) / GRID_STALE_MS);
    return { refused, actions: [...base.actions, { kind: "nudge", thread: t.id, to: nudge.to, seq: nudge.seq, quietFrom, turn, taken: nudge.taken, agent: nudge.agent.name }] };
  };

  // The marks an ended line crosses: first sight, its 3 hours, 12 hours unseen, Earlier's week.
  const endMarks = (at: number) => [at + GRID_FIRST_SIGHT_MS, at + GRID_KEEP_MS, at + GRID_LANDED_MAX_MS, Math.max(at + GRID_KEEP_MS, t.seen?.at ?? 0) + GRID_EARLIER_MS];
  const minute = now + GRID_MIN;

  if (ask) {
    const since = ms(t.waiting_since) ?? moved;
    return timed({ place: "shown", line: { ...base, group: "you", ask, pieces: piecesOf(start, prAt, now, nudgedStretch, { kind: "wait", from: since, to: now }), at: since } }, minute);
  }
  if (pr?.state === "merged") {
    const at = pr.end ?? moved;
    if (t.seen === null && now - at >= GRID_FIRST_SIGHT_MS) return timed(null, Infinity);
    const line: GridLine = { ...base, group: "land", fresh: unseen(at), unseen: unseen(at), merged: at, pieces: piecesOf(start, prAt, at, nudgedStretch), at };
    const until = next(...endMarks(at));
    if (unseen(at)) return timed({ place: now - at < GRID_LANDED_MAX_MS ? "shown" : "counted", line }, until);
    return timed(now - at < GRID_KEEP_MS ? { place: "shown", line } : afterSeen(at, line), until);
  }
  let dropped: GridLine["dropped"] = null;
  if (pr?.state === "closed") dropped = { at: pr.end ?? moved, why: "PR closed" };
  else if (ended && !working) dropped = { at: Math.max(moved, ms(t.agentEndedAt) ?? moved), why: "agent ended" };
  else if (!working && now - moved >= GRID_DROP_QUIET_MS) dropped = { at: moved + GRID_DROP_QUIET_MS, why: "quiet 3 days" };
  if (dropped) {
    if (t.seen === null && now - dropped.at >= GRID_FIRST_SIGHT_MS) return timed(null, Infinity);
    const line: GridLine = { ...base, group: "drop", detail: null, unseen: unseen(dropped.at), dropped, pieces: piecesOf(start, prAt, dropped.at, nudgedStretch, idleOver(dropped.at)), at: dropped.at };
    return timed(unseen(dropped.at) || now - dropped.at < GRID_KEEP_MS ? { place: "shown", line } : afterSeen(dropped.at, line), next(...endMarks(dropped.at)));
  }
  if (stretch.plan !== null && !working) {
    // A plan: the person's message no agent has read or answered (a nudge on it does not make it read). Its time is the
    // plan's, not the nudge's.
    const at = stretch.plan;
    if (now - at >= GRID_PLAN_STALE_MS) {
      // Not started twelve hours on: Stale, the whole wait drawn as its stretch.
      const line: GridLine = { ...base, group: "stale", planned: at, staleFrom: at, detail: { words: "not started", bad: false }, pieces: [{ kind: "stale", from: at, to: now }], ...staleOf(at), at };
      return timed({ place: "shown", line }, minute);
    }
    // Not started stays as it is until twelve hours make it Stale (or three quiet days drop it).
    return timed({ place: "shown", line: { ...base, group: "plan", planned: at, pieces: [], at } }, next(at + GRID_PLAN_STALE_MS, moved + GRID_DROP_QUIET_MS));
  }
  // Every other thread with an agent is open work: Moving, then Not moving after 20 quiet minutes, Stale after three
  // quiet hours (its agent still there: an ended one is Dropped above), then Dropped after three quiet days.
  const quiet = !working && now - moved >= GRID_QUIET_MS;
  const stale = !working && now - moved >= GRID_STALE_MS;
  if (stale) {
    const line: GridLine = { ...base, group: "stale", staleFrom: moved, pieces: piecesOf(start, prAt, now, nudgedStretch, { kind: "stale", from: moved, to: now }), ...staleOf(moved), at: moved };
    return timed({ place: "shown", line }, minute);
  }
  return timed(
    {
      place: "shown",
      line: { ...base, group: quiet ? "quiet" : "move", pieces: piecesOf(start, prAt, now, nudgedStretch, quiet ? idleOver(now) : null), at: quiet ? moved : start },
    },
    minute,
  );
}

/** Two of Grid's inputs for one thread are the same (field by field; no JSON): its place need not be worked out again. */
export function gridSameIn(a: GridThreadIn, b: GridThreadIn): boolean {
  if (a === b) return true;
  for (const key of Object.keys(a) as (keyof GridThreadIn)[]) {
    const x = a[key];
    const y = b[key];
    if (x === y) continue;
    if (key === "pulls") {
      const p = x as GridThreadIn["pulls"];
      const q = y as GridThreadIn["pulls"];
      if (p.length !== q.length || p.some((pull, i) => !sameFlat(pull, q[i]!))) return false;
    } else if (key === "nudge") {
      const p = x as GridThreadIn["nudge"];
      const q = y as GridThreadIn["nudge"];
      const same = <T extends object>(u: T | null, v: T | null) => u === v || (!!u && !!v && sameFlat(u, v));
      if (!p || !q || p.to !== q.to || p.seq !== q.seq || p.taken !== q.taken || !same(p.last, q.last) || !same(p.agent, q.agent) || !same(p.held, q.held) || !same(p.refused, q.refused)) return false;
    } else if (!x || !y || typeof x !== "object" || typeof y !== "object" || !sameFlat(x, y)) return false;
  }
  return Object.keys(a).length === Object.keys(b).length;
}

const sameFlat = (x: object, y: object): boolean => {
  const a = x as Record<string, unknown>;
  const b = y as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

const hasPr = (l: GridLine) => l.pieces.some((p) => p.kind === "pr");
const ORDER: Readonly<Record<GridGroup, (a: GridLine, b: GridLine) => number>> = {
  you: (a, b) => a.at - b.at,
  // PRs first, then the oldest start.
  move: (a, b) => Number(hasPr(b)) - Number(hasPr(a)) || a.at - b.at,
  quiet: (a, b) => a.at - b.at,
  // The longest quiet first.
  stale: (a, b) => a.at - b.at,
  land: (a, b) => b.at - a.at,
  plan: (a, b) => a.at - b.at,
  drop: (a, b) => b.at - a.at,
};

/** Moving keeps an agent's lines together, the agent with the most first, each kept in the order it had. O(n log n). */
function byAgent(lines: GridLine[]): GridLine[] {
  const key = (l: GridLine) => l.agent?.key ?? l.id;
  const count = new Map<string, number>();
  const first = new Map<string, number>();
  lines.forEach((l, i) => {
    const k = key(l);
    count.set(k, (count.get(k) ?? 0) + 1);
    if (!first.has(k)) first.set(k, i);
  });
  return lines
    .map((line, i) => ({ line, i, n: count.get(key(line))!, f: first.get(key(line))! }))
    .sort((a, b) => b.n - a.n || a.f - b.f || a.i - b.i)
    .map((x) => x.line);
}

/**
 * The page, kept between reads: each thread's place is worked out again only when what Grid reads of it, or the
 * minute, changed, and a line that comes out the same is the same object as before (so its drawing is kept). A read
 * costs O(n) to compare and O(n log n) to sort, n the threads.
 */
export function createGridModel(): (threads: readonly GridThreadIn[], now: number) => GridModel {
  type Held = { input: GridThreadIn; now: number; until: number; placed: GridPlace | null };
  let held = new Map<string, Held>();
  return (threads, now) => {
    const next = new Map<string, Held>();
    const placedAll: GridPlace[] = [];
    let look: number | null = null;
    for (const t of threads) {
      if (t.seen && (look === null || t.seen.at > look)) look = t.seen.at;
      const was = held.get(t.id);
      // Kept, the same object (a memoized line does not draw again), while its inputs are the same and the clock has
      // not reached a mark that changes it: a minute for an open line (its length runs to now), else 3 h, 12 h, 3 days or a week.
      let entry = was && now >= was.now && now < was.until && gridSameIn(was.input, t) ? was : null;
      if (!entry) {
        const { placed, until } = gridPlaceTimed(t, now);
        entry = { input: t, now, until, placed };
      }
      next.set(t.id, entry);
      if (entry.placed) placedAll.push(entry.placed);
    }
    held = next;
    return assemble(placedAll, look, now);
  };
}

function assemble(placed: readonly GridPlace[], look: number | null, now: number): GridModel {
  const shown = new Map<GridGroup, GridLine[]>(GRID_GROUPS.map((g) => [g.id, []]));
  const earlier: GridLine[] = [];
  const counted: GridLine[] = [];
  const hidden: GridLine[] = [];
  let mergedSince = 0;
  let droppedSince = 0;
  for (const { line, place } of placed) {
    // Hidden for good: in no group, count or Since line, only in Hidden (new messages do not bring it back). Ended
    // work leaves the Hidden list 7 days after it ended, as it leaves Earlier; it stays hidden.
    if (line.hidden) {
      const ended = line.merged ?? line.dropped?.at ?? null;
      if (ended === null || now - ended < GRID_EARLIER_MS) hidden.push(line);
      continue;
    }
    if (line.unseen && line.merged !== null) mergedSince++;
    if (line.unseen && line.dropped) droppedSince++;
    if (place === "shown") shown.get(line.group)!.push(line);
    else if (place === "earlier") earlier.push(line);
    else counted.push(line);
  }
  const groups = GRID_GROUPS.map(({ id }) => {
    const lines = shown.get(id)!.sort(ORDER[id]);
    return { id, lines: id === "move" ? byAgent(lines) : lines };
  });
  const counts = Object.fromEntries(groups.map((g) => [g.id, g.lines.length])) as Record<GridGroup, number>;
  return {
    groups: groups.filter((g) => g.lines.length > 0),
    counts,
    since: look !== null && mergedSince + droppedSince > 0 ? { at: look, merged: mergedSince, dropped: droppedSince } : null,
    counted,
    earlier: earlier.sort((a, b) => b.at - a.at),
    hidden: hidden.sort((a, b) => b.at - a.at),
  };
}

/** The whole page at `now`, once (the window keeps one `createGridModel` between reads). */
export function gridModel(threads: readonly GridThreadIn[], now: number): GridModel {
  return createGridModel()(threads, now);
}

/** A length as a line says it: minutes under an hour, then half hours, then days ("32 min", "1.5 h", "3 d"). */
export function gridRounded(length: number): string {
  const minutes = Math.max(1, Math.round(length / GRID_MIN));
  if (minutes < 60) return `${minutes} min`;
  if (minutes >= 2 * 24 * 60) return `${Math.floor(minutes / (24 * 60))} d`;
  if (minutes >= 24 * 60) return "1 d";
  return `${Math.round(minutes / 30) / 2} h`;
}

/**
 * A length as the readout says it: "40 min", "2 h 10 min" under three hours, then hours, then days. `exact` (a stale
 * line's readout and a nudge's words, round 4): to the minute and the hour all the way ("3 h 37 min", "1 d 6 h"), so a
 * nudge never says a looser time than the line it was sent from.
 */
export function gridExact(length: number, exact = false): string {
  const minutes = Math.max(1, Math.floor(length / GRID_MIN));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (exact) {
    if (h >= 24) return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  if (h >= 48) return `${Math.floor(h / 24)} d`;
  if (h >= 24) return "1 d";
  return h < 3 && m ? `${h} h ${m} min` : `${h} h`;
}

/** A length as a screen reader says it: the line's words with the units in full ("2 hours", "32 minutes"). */
export function gridSpoken(length: string): string {
  const units: Record<string, string> = { h: "hour", min: "minute", d: "day" };
  // The whole number, so "11 h" is "11 hours"; singular only for exactly 1 ("1.5 h" is "1.5 hours").
  return length.replace(/(\d+(?:\.\d+)?) (h|min|d)\b/g, (_, n: string, unit: string) => `${n} ${units[unit]}${n === "1" ? "" : "s"}`);
}

/** How long a line has been where it is: its word, the length, and whether that is "ago" (a landing, a drop, a plan). */
export interface GridWaited {
  word: string;
  length: string;
  ago: boolean;
}

/**
 * A line's one state in words: "Needs you 32 min" (since it began to wait), "Working 2 h" (since it began),
 * "Not moving 3 h" (since it last moved), "Stale 3 h" (since it last moved, or since its plan was made),
 * "Planned 2 h ago", "Merged 3 h ago", "Dropped 3 h ago".
 */
export function gridWaited(line: GridLine, now: number): GridWaited {
  const since = (at: number, word: string, ago = false): GridWaited => ({ word, length: gridRounded(Math.max(0, now - at)), ago });
  if (line.dropped) return since(line.dropped.at, "Dropped", true);
  if (line.merged !== null) return since(line.merged, "Merged", true);
  if (line.group === "stale") return since(line.staleFrom ?? line.at, GRID_PIECE_NAMES.stale);
  if (line.planned !== null) return since(line.planned, "Planned", true);
  if (line.group === "you") return since(line.at, GRID_PIECE_NAMES.wait);
  if (line.group === "quiet") return since(line.at, GRID_PIECE_NAMES.idle);
  return since(line.at, GRID_PIECE_NAMES.work);
}

/** `gridWaited` as one string ("Needs you 32 min", "Merged 3 h ago"). */
export const gridWaitedWords = (w: GridWaited): string => `${w.word} ${w.length}${w.ago ? " ago" : ""}`;

/**
 * Landed's word, from when its work landed (local time, `offset`: minutes east of UTC at `now`, as `-getTimezoneOffset()`):
 * "tonight" when all of it landed since 6 PM today, "overnight" when all of it landed between 6 PM yesterday and noon
 * and it is not noon yet, "today" when all of it landed today; else none ("4 landed").
 */
export function gridLandedWord(times: readonly number[], now: number, offset: number): string | null {
  if (times.length === 0) return null;
  const local = (at: number) => at + offset * GRID_MIN;
  const dayStart = Math.floor(local(now) / GRID_DAY) * GRID_DAY;
  const hours = (at: number) => (local(at) - dayStart) / GRID_HOUR;
  const first = Math.min(...times);
  if (hours(first) >= 18) return "tonight";
  if (hours(now) < 12 && hours(first) >= -6 && times.every((at) => hours(at) < 9)) return "overnight";
  if (hours(first) >= 0) return "today";
  return null;
}
