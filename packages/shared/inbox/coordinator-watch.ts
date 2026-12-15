/**
 * The Inbox's watch over the threads a coordinator holds (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md), pure: what each thread is now, from what the Inbox already keeps (its list
 * row, messages, checklist, agent and its launch's run line), and what is news the coordinator was not told. No tokens.
 * Plan (WORDS-DRAFT v1 §3a, kept by v2): it is woken when a thread asks the person something, fails, stops, finishes,
 * has not moved for 3 hours, or the person replied there. The owner, 2026-12-14, of the check every 5 minutes: "The
 * Inbox checks, and wakes it only if something looks off" (`reported`, `silent`).
 *
 * - `needs_person`: a question waiting on the person (not a permission prompt: the coordinator cannot act on one, and
 *   the plan names none), or an action item; key: the newest waiting question, which the note quotes.
 * - `failed`: its launch failed (its start, its clone, a turn that ended in an error, or its CLI gone); key: the failure.
 * - `stopped`: its agent stopped or its session ended (the person's Stop, the session exited or crashed, an Inbox
 *   restart ended it) with the work not finished; never the coordinator's own stop, which only the launch record's
 *   `stopped_by_coordinator_at` tells (`ownStop`). `finished`: nothing running or waiting, and all its steps done or a
 *   PR merged (what says so is the key, so one finish is told once: not every turn that ends, and not again after a
 *   later turn that ends on the same reason, unless its agent wrote after a coordinator's `tell`: then that tell is
 *   part of the key). `stale`: nothing moved for 3 hours (Grid's `GRID_STALE_MS`).
 * - `reported`: its agent is idle with the last word in the thread, for `COORDINATOR_REPORT_MS`: a report nobody took
 *   up; key: that message. `silent`: its agent reads as working and nothing moved for `COORDINATOR_SILENT_MS`; key:
 *   when it last moved. Working, reported and silent follow each other in ordinary work: each report and each silence
 *   is told once (`told.reported`, `told.silent`), however often they alternate.
 * - A stop or a failure whose run line has no time has the same key each time: what was told of it is forgotten when the
 *   agent starts again (`coordinatorToldStarted`), so the next one is news.
 * - `running` and `unknown` are never news. A coordinator's own words in a thread (an Inbox note) are not movement.
 * - The record keeps a short hash of each key and digest field (`coordinatorWatchHash`), never the text, so a long key
 *   compares the same after it is written.
 */
import { INBOX_HOST_NAMES, isInboxNote, type InboxMessageWire, type InboxRun } from "@plannotator/core/inbox-types";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { CoordinatorEvent, InboxCoordinatorThread } from "./coordinator-types";
import { activePulls, ageWords, answeredAt, doingOf, questionId, questionsOf, stateOf, threadName, waiting, type CoordinatorThreadIn } from "./coordinator-view";
import type { CoordinatorWatchChange, CoordinatorWatchThread } from "./coordinator-watch-words";
import { GRID_STALE_MS } from "./grid";

export type CoordinatorWatchState = "needs_person" | "failed" | "stopped" | "finished" | "reported" | "silent" | "stale" | "running" | "unknown";

const NEWS: ReadonlySet<string> = new Set(["needs_person", "failed", "stopped", "finished", "reported", "silent", "stale"]);
/** News told in a note of its own, at most a minute after the last wake. */
export const COORDINATOR_URGENT: ReadonlySet<string> = new Set(["needs_person", "failed"]);
/** News that looks off: told in a digest at most 5 minutes after the last wake. The rest waits for the next digest. */
export const COORDINATOR_OFF: ReadonlySet<string> = new Set(["stopped", "finished", "reported", "silent"]);
/** Its agent idle this long after its last words there: it is not about to go on or close its steps. */
export const COORDINATOR_REPORT_MS = 2 * 60_000;
/** An agent at work with nothing new in its thread for this long is silent. */
export const COORDINATOR_SILENT_MS = 30 * 60_000;
const RUNNING: ReadonlySet<string> = new Set(["starting", "cloning", "working", "waiting_answer", "waiting_terminal"]);
const FAILED: ReadonlySet<string> = new Set(["failed", "clone_failed", "missing"]);
/** Ordinary work, however its agent rests between turns: going from one to another is no change to tell. */
const AT_WORK: ReadonlySet<string> = new Set(["running", "reported", "silent"]);

/** The run line says the thread's agent failed: its start, its clone, its last turn, or its CLI is gone. */
export const coordinatorRunFailed = (run: Pick<InboxRun, "state"> | null | undefined) => !!run && FAILED.has(run.state);

const ms = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};

/** The person's own words in the thread: not an Inbox note, not a coordinator's message. */
const personWords = (m: InboxMessageWire) => m.author.kind === "person" && !isInboxNote(m) && !m.coordinator_note && !m.ack_of;
/** The agent's own words: not an Inbox note, not its permission prompt. */
const agentWords = (m: InboxMessageWire) => m.author.kind === "agent" && !isInboxNote(m) && !permissionPrompt(m);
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
  /** The coordinator stopped its agent itself: reads `running`, and is never called working again. */
  own_stop?: true;
  /** Its agent's session runs now, at work or not: a crash told before is over, whatever it came back to. */
  live?: true;
  /** What a digest shows of it, as words: state, key, steps ("3/5"), PRs ("#318 open, checks passing"), the person's newest message. */
  fields: readonly string[];
  /** What the record keeps of `fields` (state, then each other field hashed), to tell whether it changed since the last digest. */
  fingerprint: string;
}

const SEP = "\u001f";
const fnv = (text: string, seed: number) => {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
};
/** A short stable hash (two FNV-1a passes, 16 hex characters) of a key or a digest field; "" stays "". */
export const coordinatorWatchHash = (text: string) => (text ? `${fnv(text, 0x811c9dc5)}${fnv(text, 0x050c5d1f)}` : "");

/** A PR as a digest names it: "#318 open, checks passing". */
const pullWords = (p: { label: string; state: string; checks?: string | null }) => `${p.label} ${p.state}${p.checks ? `, checks ${p.checks}` : ""}`;

/**
 * What the thread is now. `run`: its newest launch's run line (null: none, or live and idle). `ownStop`: the launch
 * record says the coordinator stopped it (`stopped_by_coordinator_at`). `reportsFrom`: an agent's words at or before
 * this (ms) are neither a report nor an answer to a tell (`watched.reports_from`: written before this build watched).
 */
export function coordinatorWatchRead(t: CoordinatorThreadIn, run: InboxRun | null, now: number, ownStop = false, reportsFrom = 0): CoordinatorWatchRead {
  const messages = t.thread?.messages ?? [];
  const person = [...messages].reverse().find(personWords)?.id ?? null;
  const steps = t.row?.steps_progress;
  const prs = activePulls(t);
  const result = (state: CoordinatorWatchState, key = "", change: CoordinatorWatchChange | null = null): CoordinatorWatchRead => {
    const fields = [state, key, steps ? `${steps.done}/${steps.total}` : "", prs.map(pullWords).join("; "), person ?? ""];
    return { state, key, change, person, fields, fingerprint: [state, ...fields.slice(1).map(coordinatorWatchHash)].join(SEP) };
  };
  if (!t.row && !t.thread) return result("unknown");
  if (run && coordinatorRunFailed(run)) return result("failed", `${run.launch_id}@${run.since ?? ""}`, { kind: "failed", why: run.cause });
  const finishedBy = () => [steps && steps.total > 0 && steps.done >= steps.total ? `all ${steps.total} steps done` : null, ...prs.filter((p) => p.state === "merged").map((p) => `PR ${p.label} merged`)].filter((x): x is string => !!x).join(", ");
  const finished = (said: string) => {
    // The newest tell its agent answered: one sent since and not answered yet changes nothing.
    let answered = false;
    const tell = [...messages].reverse().find((m) => {
      if (agentWords(m) && ms(m.created_at) > reportsFrom) answered = true;
      return answered && m.coordinator_note?.kind === "tell";
    });
    return result("finished", tell ? `${said} after ${tell.id}` : said, { kind: "finished", said });
  };
  if (run?.state === "stopped" || run?.state === "clone_cancelled") {
    // The coordinator's own stop is not news to it. Any other end (the person's Stop, the session exited or crashed,
    // an Inbox restart) is: finished when the work is done, else stopped.
    if (!run.stopped_by_person && ownStop) return { ...result("running"), own_stop: true };
    const said = finishedBy();
    return said ? finished(said) : result("stopped", `stop@${run.since ?? ""}`, { kind: "stopped" });
  }
  // Not from `doingOf`: an open question reads as blocked there with no session at all.
  const live = (!!run && RUNNING.has(run.state)) || (!!t.agent?.live && t.agent.state !== "ended");
  const read = restingOrAtWork();
  return live && !coordinatorCrashed(read.state) ? { ...read, live } : read;

  function restingOrAtWork(): CoordinatorWatchRead {
    const asks = asking(t);
    const newest = asks.at(-1);
    if (newest) return result("needs_person", questionId(newest), { kind: "needs_person", asks: newest.prompt });
    if ((t.row?.questions.actions ?? 0) > 0) return result("needs_person", `actions@${t.row?.waiting_since ?? ""}`, { kind: "needs_person", asks: null });
    const { doing } = doingOf(t);
    const runs = (run && RUNNING.has(run.state)) || doing === "working" || doing === "blocked";
    if (!runs) {
      const said = finishedBy();
      if (said) return finished(said);
      if (doing === "ended" || t.row?.session_ended === true) return result("stopped", `ended@${t.agent?.last_seen_at ?? ""}`, { kind: "stopped" });
    }
    const moved = coordinatorMovedAt(t);
    if (now - moved >= GRID_STALE_MS) return result("stale", String(moved), { kind: "stale" });
    // At work here (not in another of its threads) by its run line or its agent, and not at a prompt it waits on.
    if (runs && t.agentHere && doing !== "blocked" && run?.state !== "waiting_answer" && run?.state !== "waiting_terminal" && now - moved >= COORDINATOR_SILENT_MS) return result("silent", String(moved), { kind: "silent" });
    if (!runs && doing === "idle") {
      const last = [...messages].reverse().find((m) => !isInboxNote(m) && !m.ack_of);
      const at = ms(last?.created_at);
      if (last && agentWords(last) && at > reportsFrom && now - at >= COORDINATOR_REPORT_MS) return result("reported", last.id, { kind: "reported" });
    }
    return result(stateOf(t, now) === "unknown" ? "unknown" : "running");
  }
}

/** What the watch last told of a thread, as the record keeps it (`InboxCoordinatorThread.told`). */
type Told = InboxCoordinatorThread["told"];

/** A finish already told (`told.finished`), and the thread now runs again or ended on that same reason. */
const sameFinish = (state: string, key: string, told: Told) => !!told?.finished && (state === "running" || (state === "finished" && key === told.finished));

/** This same report, silence or open question was told, whatever was told of the thread since. */
const sameRest = (state: string, key: string, told: Told) => !!key && ((state === "reported" && told?.reported === key) || (state === "silent" && told?.silent === key) || (state === "needs_person" && told?.asked === key));

/** What `told` keeps of the last report, silence, question and crash told, whatever was told since. */
const lastsOf = (told: Told) => ({ ...(told?.reported ? { reported: told.reported } : {}), ...(told?.silent ? { silent: told.silent } : {}), ...(told?.asked ? { asked: told.asked } : {}), ...(told?.crashed ? { crashed: told.crashed } : {}) });

/** A state a worker is started again from. */
export const coordinatorCrashed = (state: string) => state === "failed" || state === "stopped";

/**
 * It crashed again with nothing done since the last crash told (`told.crashed`): no words of its agent (a failed turn's
 * note is the Inbox's), no step, nothing from the person. Told at the digests' pace, so a coordinator that starts it
 * again each time is not woken every minute.
 */
export function coordinatorCrashRepeats(t: CoordinatorThreadIn, read: CoordinatorWatchRead, told: Told): boolean {
  if (!told?.crashed || !coordinatorCrashed(read.state)) return false;
  const since = ms(told.crashed);
  return !(t.thread?.messages ?? []).some((m) => ms(m.created_at) > since && (personWords(m) || (agentWords(m) && !m.launch_note))) && !(t.steps?.steps ?? []).some((s) => ms(s.at) > since);
}

/**
 * What the watch told of a thread, once its agent started again: a failure or a stop told before is over, so the next
 * one is news even when its run line is the same (it has no time). Null: nothing to change.
 */
export function coordinatorToldStarted(told: Told): NonNullable<Told> | null {
  if (!told || (!coordinatorCrashed(told.state) && (!told.ended || told.state === "finished"))) return null;
  const { ended: _over, ...kept } = told;
  if (!coordinatorCrashed(told.state)) return kept;
  const seen = (told.seen ?? "").split(SEP);
  if (seen.length > 1) seen[1] = "";
  return { ...kept, state: "running", key: "", seen: seen.join(SEP) };
}

/**
 * What a thread it started or sent counts as told when the watch first looks at it: at work, nothing else known. So an
 * agent that failed, asked or reported before that look is news, and one at work is not.
 */
export const COORDINATOR_TOLD_NEW = Object.freeze({ state: "running", key: "", seen: ["running", "", "", "", ""].join(SEP), at: "" }) as NonNullable<Told>;

/** Whether `read` is news to the coordinator, given what the watch last told it of the thread. */
export function coordinatorWatchNews(read: CoordinatorWatchRead, told: Told): boolean {
  if (!told || !NEWS.has(read.state)) return false;
  const key = coordinatorWatchHash(read.key);
  if (sameFinish(read.state, key, told) || sameRest(read.state, key, told)) return false;
  return told.state !== read.state || (told.key ?? "") !== key;
}

/** The person wrote in the thread since the watch last told of it. */
export const coordinatorPersonReplied = (read: CoordinatorWatchRead, told: Told) => !!told && !!read.person && (told.person ?? null) !== read.person;

/** What the record keeps once the watch told the coordinator of `read` at `at` (ms), and the last finish, report, silence, question and crash told. */
export const coordinatorToldOf = (read: CoordinatorWatchRead, was: Told, at: number) => {
  const key = coordinatorWatchHash(read.key);
  const finished = read.state === "finished" ? key : (was?.finished ?? null);
  return { state: read.state, key, person: read.person, seen: read.fingerprint, ...(finished ? { finished } : {}), ...lastsOf(was), ...lastOf(read.state, key, at) };
};

/** What `told` keeps of the state it tells now (`lastsOf`). */
const lastOf = (state: string, key: string, at: number) => (state === "reported" ? { reported: key } : state === "silent" ? { silent: key } : state === "needs_person" ? { asked: key } : coordinatorCrashed(state) ? { crashed: new Date(at).toISOString() } : {});

/** The news a `wait` event is, when the thread is in that state now. */
const WAIT_NEWS: Partial<Record<CoordinatorEvent, CoordinatorWatchState>> = { asked: "needs_person", failed: "failed", stopped: "stopped", finished: "finished" };

/**
 * What the record keeps once a `wait` returned `event` in the thread (v2 §E: the Inbox drops from its notes what a wait
 * already returned): the part of `told` that event covers, now as `read` has it. Null when nothing of it is news the
 * watch tells, or the thread was never read (it is read silently then anyway).
 */
export function coordinatorToldAfterWait(read: CoordinatorWatchRead, was: Told, event: CoordinatorEvent, at: number, hitKey?: string) {
  if (!was) return null;
  const seen = (was.seen ?? "").split(SEP);
  while (seen.length < 5) seen.push("");
  const now = read.fingerprint.split(SEP);
  let { state, key = "", person = null, finished = null } = was as { state: string; key?: string; person?: string | null; finished?: string | null };
  if (WAIT_NEWS[event] === read.state) {
    state = read.state;
    // Exactly what was returned: the question it named, not a newer one asked since (that one is still news).
    key = coordinatorWatchHash(hitKey ?? read.key);
    if (state === "finished") finished = key;
    seen[0] = now[0]!;
    seen[1] = key;
  } else if (event === "person_wrote" && read.person) {
    person = read.person;
    seen[4] = now[4]!;
  } else if (event === "pr_opened" || event === "pr_merged" || event === "checks_done") seen[3] = now[3]!;
  else return null;
  return { state, key, person, seen: seen.join(SEP), ...(finished ? { finished } : {}), ...lastsOf(was), ...(WAIT_NEWS[event] === read.state ? lastOf(state, key, at) : {}) };
}

const STATE_WORDS: Record<string, string> = { needs_person: "needs the person", failed: "failed", stopped: "stopped", finished: "finished", reported: "reported", silent: "silent", stale: "not moving", running: "working", unknown: "state not known" };

/** What changed in what a digest shows, in a few words; null when nothing did. */
export function coordinatorDigestChange(read: CoordinatorWatchRead, told: Told): string | null {
  const was = (told?.seen ?? "").split(SEP);
  const now = read.fingerprint.split(SEP);
  if (told?.seen === read.fingerprint) return null;
  const words: string[] = [];
  // A turn on a thread whose finish was told, that ran or ended on the same reason (a tell to it), is not a change.
  const settled = sameFinish(now[0]!, now[1]!, told) && sameFinish(was[0] ?? "", was[1] ?? "", told);
  const working = (AT_WORK.has(was[0] ?? "") && now[0] === "running") || sameRest(now[0]!, now[1]!, told);
  if (!settled && !working && !read.own_stop && (was[0] !== now[0] || was[1] !== now[1])) {
    const from = was[0] && was[0] !== now[0] ? `${STATE_WORDS[was[0]] ?? was[0]} → ` : "";
    words.push(read.change ? CHANGE_WORDS[read.change.kind] : read.state === "running" ? "working again" : `${from}${STATE_WORDS[read.state] ?? read.state}`);
  }
  if (was[2] !== now[2] && read.fields[2]) words.push(`steps ${read.fields[2]}`);
  if (was[3] !== now[3] && read.fields[3]) words.push(`${read.fields[3].includes("; ") ? "PRs" : "PR"} ${read.fields[3]}`);
  if (was[4] !== now[4] && read.fields[4]) words.push("the person replied there");
  return words.length ? words.join(", ") : null;
}
const CHANGE_WORDS: Record<CoordinatorWatchChange["kind"], string> = { needs_person: "now needs the person", failed: "failed", stopped: "stopped", finished: "finished", reported: "its agent wrote here and is idle", silent: "its agent reads as working, nothing new for 30 min", stale: "not moving for 3 h" };

/** One event in a thread after `since` (`remind --on`, `wait --on`). */
export interface CoordinatorEventHit {
  event: CoordinatorEvent;
  at: number;
  /** A few words on what happened (third-party text is quoted by the words file, not here). */
  detail: string;
  /** `asked`: the question's id (what the watch's `told.key` keeps for it). */
  key?: string;
}

/** What one stop, finish or failure is (`told.ended.key`): its state and what made it that, hashed. Null for any other state. */
export const coordinatorEndKey = (read: CoordinatorWatchRead) => (read.state === "stopped" || read.state === "finished" || read.state === "failed" ? coordinatorWatchHash(`${read.state} ${read.key}`) : null);

/**
 * The events in a held thread after `since` (ms), oldest first. `quiet`: nothing moved for `quietMs` after `since`.
 * `released` is never found: the Inbox keeps no release fact. `endAt`: when the watch first saw its current stop,
 * finish or failure (`told.ended`), which dates that event (else `now`; a failure's own time first, when its run line has one): not its last movement, which can be long before (a PR
 * merged on an idle thread) or come after (the person's "thanks" on a finished thread).
 */
export function coordinatorEventsSince(t: CoordinatorThreadIn, run: InboxRun | null, since: number, now: number, quietMs = 0, ownStop = false, endAt?: number, reportsFrom = 0): CoordinatorEventHit[] {
  const hits: CoordinatorEventHit[] = [];
  const messages = t.thread?.messages ?? [];
  const at = (id: string) => ms(messages.find((m) => m.id === id)?.created_at);
  for (const q of asking(t)) if (at(q.message_id) > since) hits.push({ event: "asked", at: at(q.message_id), detail: "asked the person something", key: questionId(q) });
  for (const q of questionsOf(t)) {
    const answered = ms(answeredAt(t, q));
    // A card's Skip closed with no reply is no answer.
    const cardSkip = q.answer?.skipped && q.sent_reply_id === null;
    if (((q.state === "sent" && !cardSkip) || q.state === "answered_in_reply") && answered > since) hits.push({ event: "answered", at: answered, detail: "had a question answered" });
  }
  for (const m of messages) if (personWords(m) && ms(m.created_at) > since) hits.push({ event: "person_wrote", at: ms(m.created_at), detail: "has new words from the person" });
  for (const p of activePulls(t)) {
    if (ms(p.added_at) > since) hits.push({ event: "pr_opened", at: ms(p.added_at), detail: `opened ${p.label}` });
    if (p.state === "merged" && ms(p.read_at) > since) hits.push({ event: "pr_merged", at: ms(p.read_at), detail: `had ${p.label} merged` });
    if ((p.checks === "passing" || p.checks === "failing") && ms(p.checks_at) > since) hits.push({ event: "checks_done", at: ms(p.checks_at), detail: `has checks ${p.checks} on ${p.label}` });
  }
  const read = coordinatorWatchRead(t, run, now, ownStop, reportsFrom);
  const moved = coordinatorMovedAt(t);
  const ended = endAt ?? now;
  const failed = read.state === "failed" ? ms(run?.since) || ended : 0;
  if (failed > since) hits.push({ event: "failed", at: failed, detail: "failed" });
  if (read.state === "stopped" && ended > since) hits.push({ event: "stopped", at: ended, detail: "stopped" });
  if (read.state === "finished" && ended > since) hits.push({ event: "finished", at: ended, detail: `finished: ${read.change?.kind === "finished" ? read.change.said : read.key}` });
  if (quietMs > 0 && now - Math.max(moved, since) >= quietMs) hits.push({ event: "quiet", at: Math.max(moved, since) + quietMs, detail: `has had nothing new for ${ageWords(quietMs)}` });
  return hits.sort((a, b) => a.at - b.at);
}
