/**
 * The Inbox's watch over the threads a coordinator holds (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md), pure: what each thread is now, from what the Inbox already keeps (its list
 * row, messages, checklist, agent and its launch's run line), and what is news the coordinator was not told. No tokens.
 * Plan (WORDS-DRAFT v1 §3a, kept by v2): it is woken when a thread asks the person something, fails, stops, finishes,
 * has not moved for 3 hours, or the person replied there.
 *
 * - `needs_person`: a question waiting on the person (not a permission prompt: the coordinator cannot act on one, and
 *   the plan names none), or an action item; key: the newest waiting question, which the note quotes.
 * - `failed`: its launch failed (its start, its clone, or a turn that ended in an error); key: the failure.
 * - `stopped`: the person stopped its agent, or its session ended with the work not finished; never the coordinator's
 *   own stop. `finished`: nothing running or waiting, and all its steps done or a PR merged (what says so is the key,
 *   so one finish is told once, not every turn that ends). `stale`: nothing moved for 3 hours (Grid's `GRID_STALE_MS`).
 * - `running` and `unknown` are never news. A coordinator's own words in a thread (an Inbox note) are not movement.
 */
import { INBOX_HOST_NAMES, isInboxNote, type InboxMessageWire, type InboxRun } from "@plannotator/core/inbox-types";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { CoordinatorEvent, InboxCoordinatorThread } from "./coordinator-types";
import { activePulls, ageWords, answeredAt, doingOf, questionId, questionsOf, stateOf, threadName, waiting, type CoordinatorThreadIn } from "./coordinator-view";
import type { CoordinatorWatchChange, CoordinatorWatchThread } from "./coordinator-watch-words";
import { GRID_STALE_MS } from "./grid";

export type CoordinatorWatchState = "needs_person" | "failed" | "stopped" | "finished" | "stale" | "running" | "unknown";

const NEWS: ReadonlySet<string> = new Set(["needs_person", "failed", "stopped", "finished", "stale"]);
/** News that wakes the coordinator as soon as the pace allows; the rest waits for the next digest. */
export const COORDINATOR_URGENT: ReadonlySet<string> = new Set(["needs_person", "failed"]);
const RUNNING: ReadonlySet<string> = new Set(["starting", "cloning", "working", "waiting_answer", "waiting_terminal"]);
const FAILED: ReadonlySet<string> = new Set(["failed", "clone_failed"]);

const ms = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};

/** The person's own words in the thread: not an Inbox note, not a coordinator's message. */
const personWords = (m: InboxMessageWire) => m.author.kind === "person" && !isInboxNote(m) && !m.coordinator_note && !m.ack_of;
const permissionPrompt = (m: InboxMessageWire | undefined) => !!m && m.author.kind === "agent" && isInboxPermissionSession(m.author.session);

/** When anything last moved in the thread: a message (not an Inbox note), a step, its agent. */
export function coordinatorMovedAt(t: CoordinatorThreadIn): number {
  let at = ms(t.entry.added_at);
  for (const m of t.thread?.messages ?? []) if (!isInboxNote(m) && !m.coordinator_note) at = Math.max(at, ms(m.created_at));
  for (const s of t.steps?.steps ?? []) at = Math.max(at, ms(s.at));
  return Math.max(at, ms(t.row?.last_agent_at));
}

/** Its questions waiting on the person, oldest first, without permission prompts. */
function asking(t: CoordinatorThreadIn) {
  const messages = new Map((t.thread?.messages ?? []).map((m) => [m.id, m]));
  return questionsOf(t).filter((q) => waiting(q) && !permissionPrompt(messages.get(q.message_id)));
}

/** The thread as a note names it. */
export function coordinatorWatchThread(t: CoordinatorThreadIn): CoordinatorWatchThread {
  const host = t.agent?.host ?? t.owner?.host ?? null;
  const steps = t.row?.steps_progress;
  return {
    id: t.entry.thread_id,
    name: threadName(t),
    agent: host && Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : null,
    project: t.row?.project.name ?? t.thread?.project.name ?? null,
    steps: steps && steps.total > 0 ? { done: Math.min(steps.done, steps.total), total: steps.total } : null,
  };
}

export interface CoordinatorWatchRead {
  state: CoordinatorWatchState;
  key: string;
  /** For news: what the note says of it. */
  change: CoordinatorWatchChange | null;
  /** The person's newest words there (a message id), or null. */
  person: string | null;
  /** What a digest shows of it, to tell whether it changed since the last one. */
  fingerprint: string;
}

/** What the thread is now. `run`: its newest launch's run line (null: none, or live and idle). */
export function coordinatorWatchRead(t: CoordinatorThreadIn, run: InboxRun | null, now: number): CoordinatorWatchRead {
  const person = [...(t.thread?.messages ?? [])].reverse().find(personWords)?.id ?? null;
  const steps = t.row?.steps_progress;
  const prs = activePulls(t);
  const result = (state: CoordinatorWatchState, key = "", change: CoordinatorWatchChange | null = null): CoordinatorWatchRead => ({
    state,
    key,
    change,
    person,
    fingerprint: [state, key, steps ? `${steps.done}/${steps.total}` : "", prs.map((p) => `${p.label} ${p.state} ${p.checks ?? ""}`).join(","), person ?? ""].join("\u001f"),
  });
  if (!t.row && !t.thread) return result("unknown");
  if (run && FAILED.has(run.state)) return result("failed", `${run.launch_id}@${run.since ?? ""}`, { kind: "failed", why: run.cause });
  if (run?.state === "stopped" || run?.state === "clone_cancelled") {
    // The coordinator's own stop is not news to it.
    return run.stopped_by_person ? result("stopped", `stop@${run.since ?? ""}`, { kind: "stopped" }) : result("running");
  }
  const asks = asking(t);
  const newest = asks.at(-1);
  if (newest) return result("needs_person", questionId(newest), { kind: "needs_person", asks: newest.prompt });
  if ((t.row?.questions.actions ?? 0) > 0) return result("needs_person", `actions@${t.row?.waiting_since ?? ""}`, { kind: "needs_person", asks: null });
  const { doing } = doingOf(t);
  const runs = (run && RUNNING.has(run.state)) || doing === "working" || doing === "blocked";
  if (!runs) {
    const said = [steps && steps.total > 0 && steps.done >= steps.total ? `all ${steps.total} steps done` : null, ...prs.filter((p) => p.state === "merged").map((p) => `PR ${p.label} merged`)].filter((x): x is string => !!x);
    if (said.length) return result("finished", said.join(", "), { kind: "finished", said: said.join(", ") });
    if (doing === "ended" || t.row?.session_ended === true) return result("stopped", `ended@${t.agent?.last_seen_at ?? ""}`, { kind: "stopped" });
  }
  const moved = coordinatorMovedAt(t);
  if (now - moved >= GRID_STALE_MS) return result("stale", String(moved), { kind: "stale" });
  return result(stateOf(t, now) === "unknown" ? "unknown" : "running");
}

/** Whether `read` is news to the coordinator, given what the watch last told it of the thread. */
export function coordinatorWatchNews(read: CoordinatorWatchRead, told: InboxCoordinatorThread["told"]): boolean {
  if (!told || !NEWS.has(read.state)) return false;
  return told.state !== read.state || (told.key ?? "") !== read.key;
}

/** The person wrote in the thread since the watch last told of it. */
export const coordinatorPersonReplied = (read: CoordinatorWatchRead, told: InboxCoordinatorThread["told"]) => !!told && !!read.person && (told.person ?? null) !== read.person;

/** What changed in what a digest shows, in a few words; null when nothing did. */
export function coordinatorDigestChange(read: CoordinatorWatchRead, told: InboxCoordinatorThread["told"]): string | null {
  const was = (told?.seen ?? "").split("\u001f");
  const now = read.fingerprint.split("\u001f");
  if (told?.seen === read.fingerprint) return null;
  const words: string[] = [];
  if (was[0] !== now[0] || was[1] !== now[1]) words.push(read.change ? CHANGE_WORDS[read.change.kind] : read.state === "running" ? "working again" : "state changed");
  if (was[2] !== now[2] && now[2]) words.push(`steps ${now[2]}`);
  if (was[3] !== now[3] && now[3]) words.push(`PRs now ${now[3].split(",").map((p) => p.trim()).join(", ")}`);
  if (was[4] !== now[4] && now[4]) words.push("the person replied there");
  return words.length ? words.join(", ") : null;
}
const CHANGE_WORDS: Record<CoordinatorWatchChange["kind"], string> = { needs_person: "now needs the person", failed: "failed", stopped: "stopped", finished: "finished", stale: "not moving for 3 h" };

/** One event in a thread after `since` (`remind --on`, `wait --on`). */
export interface CoordinatorEventHit {
  event: CoordinatorEvent;
  at: number;
  /** A few words on what happened (third-party text is quoted by the words file, not here). */
  detail: string;
}

/**
 * The events in a held thread after `since` (ms), oldest first. `quiet`: nothing moved for `quietMs` after `since`.
 * `released` is never found: the Inbox keeps no release fact.
 */
export function coordinatorEventsSince(t: CoordinatorThreadIn, run: InboxRun | null, since: number, now: number, quietMs = 0): CoordinatorEventHit[] {
  const hits: CoordinatorEventHit[] = [];
  const messages = t.thread?.messages ?? [];
  const at = (id: string) => ms(messages.find((m) => m.id === id)?.created_at);
  for (const q of asking(t)) if (at(q.message_id) > since) hits.push({ event: "asked", at: at(q.message_id), detail: "asked the person something" });
  for (const q of questionsOf(t)) {
    const answered = ms(answeredAt(t, q));
    if ((q.state === "sent" || q.state === "answered_in_reply") && answered > since) hits.push({ event: "answered", at: answered, detail: "had a question answered" });
  }
  for (const m of messages) if (personWords(m) && ms(m.created_at) > since) hits.push({ event: "person_wrote", at: ms(m.created_at), detail: "has new words from the person" });
  for (const p of activePulls(t)) {
    if (ms(p.added_at) > since) hits.push({ event: "pr_opened", at: ms(p.added_at), detail: `opened ${p.label}` });
    if (p.state === "merged" && ms(p.read_at) > since) hits.push({ event: "pr_merged", at: ms(p.read_at), detail: `had ${p.label} merged` });
    if ((p.checks === "passing" || p.checks === "failing") && ms(p.checks_at) > since) hits.push({ event: "checks_done", at: ms(p.checks_at), detail: `has checks ${p.checks} on ${p.label}` });
  }
  if (run && FAILED.has(run.state) && ms(run.since) > since) hits.push({ event: "failed", at: ms(run.since), detail: "failed" });
  const read = coordinatorWatchRead(t, run, now);
  const moved = coordinatorMovedAt(t);
  if (read.state === "stopped" && Math.max(ms(run?.since), moved) > since) hits.push({ event: "stopped", at: Math.max(ms(run?.since), moved), detail: "stopped" });
  if (read.state === "finished" && moved > since) hits.push({ event: "finished", at: moved, detail: `finished: ${read.key}` });
  if (quietMs > 0 && now - Math.max(moved, since) >= quietMs) hits.push({ event: "quiet", at: Math.max(moved, since) + quietMs, detail: `has had nothing new for ${ageWords(quietMs)}` });
  return hits.sort((a, b) => a.at - b.at);
}
