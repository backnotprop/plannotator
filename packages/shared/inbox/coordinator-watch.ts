/**
 * The Inbox's watch over the threads a coordinator holds (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md), pure: what each thread is now, from what the Inbox already keeps (its list
 * row, messages, checklist, agent and its launch's run line), and whether that is news the coordinator was not told.
 * No tokens: the coordinator is woken (server inbox-coordinator-watch.ts) only when one of these is news:
 *
 * - `needs_person`: it waits on the person (an open question or action item, a prompt in its terminal);
 * - `failed`: its launch failed (its start, its clone, or a turn that ended in an error);
 * - `finished`: its agent's turn ended with nothing running and nothing waiting on the person;
 * - `stale`: nothing moved in it for three hours (Grid's `GRID_STALE_MS`) while not finished and not waiting.
 *
 * `stopped` (its agent stopped, by the person or the coordinator), `running` and `unknown` are never news. Each state
 * has a `key`, what made it so (the newest question still waiting, the newest agent message, the failure's time, the last
 * movement), so one state is told once and a new one (a new question, a new turn ended) is told again. A coordinator's
 * own words in a thread (a `tell`, an Inbox note) are not movement.
 */
import { INBOX_HOST_NAMES, isInboxNote, type InboxRun } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "./coordinator-types";
import { doingOf, listLineOf, questionId, stateOf, threadName, type CoordinatorThreadIn } from "./coordinator-view";
import type { CoordinatorRecapState, CoordinatorWatchChange, CoordinatorWatchThread } from "./coordinator-watch-words";
import { GRID_STALE_MS } from "./grid";

export type CoordinatorWatchEvent = "needs_person" | "failed" | "finished" | "stale";
export type CoordinatorWatchState = CoordinatorWatchEvent | "stopped" | "running" | "unknown";

export interface CoordinatorWatchRead {
  state: CoordinatorWatchState;
  key: string;
  /** For news: what the note says of it. */
  change: CoordinatorWatchChange | null;
  /** When anything last moved in it (ms). */
  moved_at: number;
}

const EVENTS: ReadonlySet<string> = new Set<CoordinatorWatchEvent>(["needs_person", "failed", "finished", "stale"]);
/** Run line states in which the agent runs or is on its way to. */
const RUNNING: ReadonlySet<string> = new Set(["starting", "cloning", "working"]);
const WAITING: ReadonlySet<string> = new Set(["waiting_answer", "waiting_terminal"]);
const FAILED: ReadonlySet<string> = new Set(["failed", "clone_failed"]);

const ms = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};

/** When anything last moved in the thread: a message (not an Inbox note, so not a coordinator's tell), a step, its agent. */
export function coordinatorMovedAt(t: CoordinatorThreadIn): number {
  let at = ms(t.entry.added_at);
  for (const m of t.thread?.messages ?? []) if (!isInboxNote(m)) at = Math.max(at, ms(m.created_at));
  for (const s of t.steps?.steps ?? []) at = Math.max(at, ms(s.at));
  return Math.max(at, ms(t.row?.last_agent_at));
}

/** The thread as a note names it. */
export function coordinatorWatchThread(t: CoordinatorThreadIn, now: number): CoordinatorWatchThread {
  const line = listLineOf(t, now);
  const host = line.agent;
  const steps = t.row?.steps_progress;
  return {
    id: t.entry.thread_id,
    name: threadName(t),
    agent: host && Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : null,
    project: line.project,
    steps: steps && steps.total > 0 ? { done: steps.done, total: steps.total } : null,
  };
}

/** The thread's state as a recap counts it (`list --state`). */
export const coordinatorRecapState = (t: CoordinatorThreadIn, now: number): CoordinatorRecapState => stateOf(t, now);

/** What the thread is now. `run`: its newest launch's run line (null: none, or live and idle). */
export function coordinatorWatchRead(t: CoordinatorThreadIn, run: InboxRun | null, now: number): CoordinatorWatchRead {
  const moved_at = coordinatorMovedAt(t);
  const read = (state: CoordinatorWatchState, key: string, change: CoordinatorWatchChange | null = null): CoordinatorWatchRead => ({ state, key, change, moved_at });
  if (!t.row && !t.thread) return read("unknown", "");
  if (run && FAILED.has(run.state)) return read("failed", `${run.launch_id}@${run.since ?? ""}`, { kind: "failed", why: run.cause });
  if (t.stopped || run?.state === "stopped" || run?.state === "clone_cancelled") return read("stopped", run?.since ?? "");
  const line = listLineOf(t, now);
  if (line.state === "needs_person" || (run && WAITING.has(run.state))) {
    // Its newest question still waiting: the person answering an older one is not news; a new one is.
    const newest = (t.thread?.messages ?? []).flatMap((m) => m.questions ?? []).filter((q) => q.state === "open" || q.state === "picked").at(-1);
    return read("needs_person", newest ? questionId(newest) : (t.row?.waiting_since ?? run?.since ?? ""), { kind: "needs_person", asks: line.question });
  }
  const { doing } = doingOf(t);
  if (!(run && RUNNING.has(run.state)) && doing !== "working" && (doing === "idle" || doing === "ended" || t.row?.session_ended === true)) {
    const newest = [...(t.thread?.messages ?? [])].reverse().find((m) => m.author.kind === "agent" && !isInboxNote(m));
    return read("finished", newest?.id ?? String(moved_at), { kind: "finished" });
  }
  if (now - moved_at >= GRID_STALE_MS) return read("stale", String(moved_at), { kind: "stale", hours: Math.floor((now - moved_at) / 3_600_000) });
  return read(line.state === "unknown" ? "unknown" : "running", "");
}

/**
 * Whether `read` is news to the coordinator, given what the watch last told it of the thread. A thread it started and
 * was never told of: any news. A thread that finished and has not moved since is not stale news (its agent's line only
 * left the Agents list).
 */
export function coordinatorWatchNews(read: CoordinatorWatchRead, told: InboxCoordinatorThread["told"]): boolean {
  if (!EVENTS.has(read.state)) return false;
  if (!told) return true;
  if (told.state === read.state && (told.key ?? "") === read.key) return false;
  if (read.state === "stale" && told.state === "finished" && read.moved_at <= ms(told.at)) return false;
  return true;
}
