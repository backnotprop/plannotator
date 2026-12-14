/**
 * The `coordinator` experimental switch's record (docs/agent-guides/inbox-coordinator.md), this computer only:
 *
 *   inbox/coordinators.json   { v: 1, coordinators: InboxCoordinator[] }
 *
 * Not a store record kind: nothing of it streams to a linked computer. Read once, lazily; nothing is written until a
 * coordinator is made, so a switch that stays off leaves no file. Written whole to a temp file, then renamed, 0600. A
 * file that cannot be read counts as empty and is moved aside (`.unreadable-<ms>`), never written over. A read-only
 * folder keeps the change in memory. The rules (one coordinator per thread) are packages/shared/inbox/coordinator.ts's;
 * a refusal throws an `InboxError` with the rule's code. Every text is cleaned and capped as
 * packages/shared/inbox/coordinator-fields.ts says, on write and again on read; fields this build does not know are
 * kept as they are on every write.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ulid } from "@plannotator/core/inbox-types";
import { COORDINATOR_EVENTS } from "@plannotator/shared/inbox/coordinator-types";
import type {
  CoordinatorEvent,
  CoordinatorWakeStreak,
  CoordinatorWoke,
  InboxCoordinator,
  InboxCoordinatorAsk,
  InboxCoordinatorActivity,
  InboxCoordinatorFlag,
  InboxCoordinatorPassedUp,
  InboxCoordinatorReminder,
  InboxCoordinatorSettings,
  InboxCoordinatorThread,
} from "@plannotator/shared/inbox/coordinator-types";
import { addRefusal, isLiveEntry, makeRefusal, type CoordinatorRefusal } from "@plannotator/shared/inbox/coordinator";
import { cleanLine, cleanLines, COORDINATOR_ACTIVITY_KINDS, COORDINATOR_CAPS, COORDINATOR_DEFAULT_SETTINGS, passOf, settingsOf } from "@plannotator/shared/inbox/coordinator-fields";
import { coordinatorAsksOf } from "@plannotator/shared/inbox/coordinator-asks";
import { passedUpOf } from "@plannotator/shared/inbox/coordinator-pass-up";
import { boundedCleared, clearedOf, clearedStillIn, withCleared } from "@plannotator/shared/inbox/coordinator-cleared";
import { coordinatorToldStarted } from "@plannotator/shared/inbox/coordinator-watch";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";

export const INBOX_COORDINATORS_FILE = "coordinators.json";

export interface InboxCoordinatorStore {
  /** Every coordinator, ended ones too, oldest first. */
  list(): InboxCoordinator[];
  get(id: string): InboxCoordinator | null;
  /** A new coordinator for chat `thread_id`. Refused: `already_coordinator`, `thread_held`. */
  make(input: { thread_id: string; name: string | null }, now?: Date): InboxCoordinator;
  /** Coordinator `id` holds `thread_id` from now (again, after a release or done). Holding it already changes nothing. */
  add(id: string, input: { thread_id: string; how: InboxCoordinatorThread["how"]; from_message_id: string | null }, now?: Date): InboxCoordinatorThread;
  /** Coordinator `id` lets go of `thread_id`, or marks it done; null when it did not hold it live. */
  release(id: string, threadId: string, now?: Date): InboxCoordinatorThread | null;
  done(id: string, threadId: string, now?: Date): InboxCoordinatorThread | null;
  /** Ends it, letting go of every thread it still held. Ending an ended one changes nothing. Null: no such coordinator. */
  end(id: string, now?: Date): InboxCoordinator | null;
  /** Called after every change; answers the unsubscribe. */
  subscribe(listener: () => void): () => void;

  // The person's parts (the window's routes). Refused for an ended coordinator (`coordinator_ended`).
  /** The person's instructions; null or blank clears them. The text is cleaned; past `COORDINATOR_CAPS.instructions` it is refused (`validation_error`). */
  setInstructions(id: string, text: string | null, now?: Date): InboxCoordinator;
  /** Changes the named settings (checked by the caller: `settingsPatchOf`); answers them whole. */
  setSettings(id: string, patch: Partial<InboxCoordinatorSettings>): InboxCoordinator;
  /** The person's answer to a flag. Null: no such flag on a thread it holds. */
  decideFlag(id: string, threadId: string, questionId: string, decision: "dismissed" | "kept", now?: Date): InboxCoordinatorFlag | null;
  /** Summary lines the person cleared (each cleaned; one already cleared is cleared again, now). Bounded as coordinator-cleared.ts says. */
  clearLines(id: string, lines: readonly string[], now?: Date): InboxCoordinator;

  // The coordinator's parts: its commands' route (inbox-coordinator-agent.ts) calls these.
  /** A held thread's status line; null clears it. Null answer: it does not hold the thread (live or done). Cut at its cap. */
  setStatusLine(id: string, threadId: string, text: string | null, now?: Date): InboxCoordinatorThread | null;
  /** Record a request or update its state and short name, preserving its position and source. */
  setAsk(id: string, ask: InboxCoordinatorAsk): InboxCoordinatorAsk;
  /** The summary; null clears it. Cut at its caps. */
  setSummary(id: string, text: string | null, now?: Date): InboxCoordinator;
  /** Flags a question in a held thread (again: its words change and the person's answer is cleared). Past the cap of flags waiting on the person a new one is refused (`flags_full`); past the total, the oldest answered ones fall off, never a waiting one. */
  flag(id: string, threadId: string, input: { question_id: string; why: string; question?: string | null; from_message_id?: string | null }, now?: Date): InboxCoordinatorFlag | null;
  /** Takes a flag back. False: no such flag on a thread it holds. */
  unflag(id: string, threadId: string, questionId: string): boolean;
  /**
   * Passes questions or a plan of a held thread up to the person (`pass-up`). An item already passed up stays as it is
   * (its first words and time), so the same item twice is one. No count cap. Null: it does not hold the thread.
   */
  passUp(id: string, threadId: string, items: readonly Omit<InboxCoordinatorPassedUp, "at">[], now?: Date): { added: InboxCoordinatorPassedUp[]; already: InboxCoordinatorPassedUp[] } | null;
  /** Takes passed-up items back (`take-back`): the ids it took away. */
  takeBack(id: string, threadId: string, ids: readonly string[]): string[];
  /** Appends one activity line; the oldest fall off past the cap. */
  log(id: string, input: { kind: InboxCoordinatorActivity["kind"]; thread_id: string | null; text: string }, now?: Date): InboxCoordinatorActivity;
  /** Points the person at a thread it holds (null: at none). Null answer: it does not hold the thread. */
  point(id: string, threadId: string | null, now?: Date): InboxCoordinator | null;
  /**
   * Its pass over its threads: begun (with how many it looks at; the last one's end is kept as `last_ended_at`), or
   * ended (`false`; nothing when none was begun).
   */
  setPass(id: string, running: { threads: number } | false, now?: Date): InboxCoordinator;

  // The Inbox's own watch (inbox-coordinator-watch.ts).
  /** What the watch told of each of these threads it holds live, written once for all of them. Nothing for an ended coordinator. */
  setTold(id: string, told: readonly CoordinatorTold[], now?: Date): void;
  /** This held thread's agent started again: a failure or stop told of it is over (`coordinatorToldStarted`). */
  agentStarted(id: string, threadId: string): void;
  /** When the watch first saw each of these threads' current stop, finish or failure (`told.ended`), its `told` left as it is. Nothing for a thread never told. */
  setEnded(id: string, ended: readonly { thread_id: string; ended: { key: string; at: string } }[]): void;
  /** When the watch woke it (`wake_at`), when its last digest went (`digest_at`), its last wake of an ended session (`woke`, null: none), from when agents' words are reports to tell (`reports_from`). Nothing for an ended coordinator. */
  setWatched(id: string, watched: { wake_at?: string; digest_at?: string; reports_from?: string; woke?: CoordinatorWoke | null; streak?: CoordinatorWakeStreak | null }): void;
  /** Its chat went to another agent (inbox-coordinator-switch.ts): the note that moved it and a line of activity; what was the former agent's (its wakes of an ended session, a pass under way) goes. */
  setSwitched(id: string, switched: { message_id: string; text: string }, now?: Date): void;
  /** Its reminders (`remind`): adds one (the caller checks the caps); takes away the named ones (a fired one too). Nothing for an ended coordinator. */
  addReminder(id: string, reminder: Omit<InboxCoordinatorReminder, "id" | "created_at">, now?: Date): InboxCoordinatorReminder | null;
  forgetReminders(id: string, ids: readonly string[]): string[];
}

/** What the watch told of one thread (`InboxCoordinatorThread.told` without its time). */
export interface CoordinatorTold {
  thread_id: string;
  state: string;
  key: string;
  person?: string | null;
  seen?: string;
  finished?: string;
  reported?: string;
  silent?: string;
  asked?: string;
  crashed?: string;
  /** Absent: the one kept stays. */
  ended?: { key: string; at: string };
}

/** At most this many reminders a coordinator keeps (WORDS-DRAFT v2: 20). */
export const COORDINATOR_REMINDERS_MAX = 20;

function reminderOf(value: unknown): InboxCoordinatorReminder | null {
  const r = value as Partial<InboxCoordinatorReminder> | null;
  if (!r || typeof r !== "object" || !isText(r.id) || !isText(r.created_at) || (r.kind !== "at" && r.kind !== "event" && r.kind !== "quiet")) return null;
  if (r.kind === "at" ? !isText(r.at) : !isText(r.thread_id)) return null;
  if (r.kind === "event" && !COORDINATOR_EVENTS.includes(r.on as CoordinatorEvent)) return null;
  if (r.kind === "quiet" && !(typeof r.quiet_ms === "number" && r.quiet_ms > 0)) return null;
  return { ...r, id: r.id, kind: r.kind, note: cleanLine(r.note, COORDINATOR_CAPS.activity_text), created_at: r.created_at } as InboxCoordinatorReminder;
}

/** The settings a coordinator runs with: its own, else the defaults. */
export const coordinatorSettings = (c: InboxCoordinator): InboxCoordinatorSettings => c.settings ?? { ...COORDINATOR_DEFAULT_SETTINGS };

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isOptionalText = (value: unknown) => value === undefined || value === null || typeof value === "string";

/** The watch's last wake of an ended session (`watched.woke`); null when it is not one. At most 999 threads named. */
function wokeOf(value: unknown): CoordinatorWoke | null {
  const w = value as Partial<CoordinatorWoke> | null;
  if (!w || typeof w !== "object" || !isText(w.at) || !Array.isArray(w.threads)) return null;
  const reminders = typeof w.reminders === "number" && Number.isInteger(w.reminders) && w.reminders >= 0 ? Math.min(w.reminders, 999) : 0;
  return { at: w.at, threads: w.threads.filter(isText).slice(0, 999), reminders };
}

/** Its wakes in a row that ended again (`watched.streak`); null when it is not one. */
function streakOf(value: unknown): CoordinatorWakeStreak | null {
  const s = value as Partial<CoordinatorWakeStreak> | null;
  if (!s || typeof s !== "object" || !isText(s.since) || typeof s.count !== "number" || !Number.isInteger(s.count) || s.count < 1) return null;
  return { count: Math.min(s.count, 999), since: s.since };
}

/** A `{ text, at }` field, cleaned and cut as written; null when it is not one. */
function stampedOf(value: unknown, clean: (text: unknown) => string | null): { text: string; at: string } | null {
  const v = value as { text?: unknown; at?: unknown } | null;
  if (!v || typeof v !== "object" || !isText(v.at)) return null;
  const text = clean(v.text);
  return text ? { text, at: v.at } : null;
}

function flagOf(value: unknown): InboxCoordinatorFlag | null {
  const f = value as Partial<InboxCoordinatorFlag> | null;
  if (!f || typeof f !== "object" || !isText(f.question_id) || !isText(f.at)) return null;
  const why = cleanLine(f.why, COORDINATOR_CAPS.why);
  if (!why) return null;
  const decided = (f.decision === "dismissed" || f.decision === "kept") && isText(f.decided_at);
  return {
    ...f,
    question_id: f.question_id,
    why,
    question: cleanLine(f.question, COORDINATOR_CAPS.question),
    from_message_id: isText(f.from_message_id) ? f.from_message_id : null,
    at: f.at,
    decision: decided ? f.decision! : null,
    decided_at: decided ? f.decided_at! : null,
  };
}

/**
 * A thread's flags, bounded at `COORDINATOR_CAPS.flagged_total`: the ones the person answered longest ago fall off
 * first; a flag still waiting on them never does (the waiting cap keeps them well under the total; a file edited past it
 * by hand keeps its newest).
 */
function boundedFlags(flags: InboxCoordinatorFlag[]): InboxCoordinatorFlag[] {
  let over = flags.length - COORDINATOR_CAPS.flagged_total;
  if (over <= 0) return flags;
  const drop = new Set(
    flags
      .filter((f) => f.decision)
      .sort((a, b) => (a.decided_at ?? "").localeCompare(b.decided_at ?? ""))
      .slice(0, over),
  );
  over -= drop.size;
  const kept = flags.filter((f) => !drop.has(f));
  return over > 0 ? kept.slice(over) : kept;
}

function activityOf(value: unknown): InboxCoordinatorActivity | null {
  const a = value as Partial<InboxCoordinatorActivity> | null;
  if (!a || typeof a !== "object" || !COORDINATOR_ACTIVITY_KINDS.includes(a.kind as InboxCoordinatorActivity["kind"]) || !isText(a.at)) return null;
  const text = cleanLine(a.text, COORDINATOR_CAPS.activity_text);
  if (!text) return null;
  return { ...a, kind: a.kind!, thread_id: isText(a.thread_id) ? a.thread_id : null, text, at: a.at };
}

/** What `told` keeps of the last report, silence, question and crash told: short texts, or nothing. */
const toldLastsOf = (told: { reported?: unknown; silent?: unknown; asked?: unknown; crashed?: unknown }) => {
  const kept: { reported?: string; silent?: string; asked?: string; crashed?: string } = {};
  for (const name of ["reported", "silent", "asked", "crashed"] as const) {
    const value = told[name];
    if (isText(value)) kept[name] = value.slice(0, 200);
  }
  return kept;
};

/** `told.ended`: a short key and a time, or nothing. */
const endedOf = (value: unknown) => {
  const e = value as { key?: unknown; at?: unknown } | null | undefined;
  return e && typeof e === "object" && isText(e.key) && isText(e.at) ? { key: e.key.slice(0, 200), at: e.at } : null;
};

// Fields this build does not know are kept as they are, so a newer build's record survives an older build's write.
function entryOf(value: unknown): InboxCoordinatorThread | null {
  const e = value as Partial<InboxCoordinatorThread> | null;
  if (!e || typeof e !== "object" || !isText(e.thread_id) || (e.how !== "started" && e.how !== "sent" && e.how !== "adopted") || !isText(e.added_at)) return null;
  if (!isOptionalText(e.from_message_id) || !isOptionalText(e.done_at) || !isOptionalText(e.released_at)) return null;
  const { told: rawTold, done_at, released_at, status_line, flagged, passed_up, ...rest } = e;
  const told =
    rawTold && typeof rawTold === "object" && isText(rawTold.state) && isText(rawTold.at)
      ? { state: rawTold.state, at: rawTold.at, ...(typeof rawTold.key === "string" ? { key: rawTold.key.slice(0, 200) } : {}), ...(isText(rawTold.person) ? { person: rawTold.person.slice(0, 100) } : {}), ...(typeof rawTold.seen === "string" ? { seen: rawTold.seen.slice(0, 600) } : {}), ...(isText(rawTold.finished) ? { finished: rawTold.finished.slice(0, 200) } : {}), ...toldLastsOf(rawTold), ...(endedOf(rawTold.ended) ? { ended: endedOf(rawTold.ended)! } : {}) }
      : null;
  const line = stampedOf(status_line, (t) => cleanLine(t, COORDINATOR_CAPS.status_line));
  const flags = Array.isArray(flagged) ? boundedFlags(flagged.map(flagOf).filter((f): f is InboxCoordinatorFlag => f !== null)) : [];
  // One per item: a file written by hand (or by two writers) that holds the same id twice keeps the first.
  const passed = Array.isArray(passed_up)
    ? passed_up.map(passedUpOf).filter((p, i, all): p is InboxCoordinatorPassedUp => p !== null && all.findIndex((q) => q?.id === p.id) === i)
    : [];
  return {
    ...rest,
    thread_id: e.thread_id,
    how: e.how,
    from_message_id: e.from_message_id ?? null,
    added_at: e.added_at,
    ...(done_at ? { done_at } : {}),
    ...(released_at ? { released_at } : {}),
    ...(told ? { told } : {}),
    ...(line ? { status_line: line } : {}),
    ...(flags.length ? { flagged: flags } : {}),
    ...(passed.length ? { passed_up: passed } : {}),
  };
}

function coordinatorOf(value: unknown): InboxCoordinator | null {
  const c = value as Partial<InboxCoordinator> | null;
  if (!c || typeof c !== "object" || !isText(c.id) || !isText(c.thread_id) || !isText(c.created_at) || !Array.isArray(c.managed)) return null;
  if (!isOptionalText(c.name) || !isOptionalText(c.ended_at)) return null;
  const { ended_at, asks: rawAsks, summary: rawSummary, cleared: rawCleared, instructions: rawInstructions, settings: rawSettings, activity: rawActivity, pointed: rawPointed, pass: rawPass, reminders: rawReminders, watched: rawWatched, ...rest } = c;
  const woke = rawWatched && typeof rawWatched === "object" ? wokeOf(rawWatched.woke) : null;
  const streak = rawWatched && typeof rawWatched === "object" ? streakOf(rawWatched.streak) : null;
  const watched = rawWatched && typeof rawWatched === "object" ? { ...(isText(rawWatched.wake_at) ? { wake_at: rawWatched.wake_at } : {}), ...(isText(rawWatched.digest_at) ? { digest_at: rawWatched.digest_at } : {}), ...(isText(rawWatched.reports_from) ? { reports_from: rawWatched.reports_from } : {}), ...(woke ? { woke } : {}), ...(streak ? { streak } : {}) } : {};
  const reminders =Array.isArray(rawReminders) ? rawReminders.map(reminderOf).filter((r): r is InboxCoordinatorReminder => r !== null).slice(-COORDINATOR_REMINDERS_MAX) : [];
  const pass = passOf(rawPass);
  const asks = coordinatorAsksOf(rawAsks);
  const summary = stampedOf(rawSummary, (t) => cleanLines(t, COORDINATOR_CAPS.summary, COORDINATOR_CAPS.summary_lines));
  const cleared = clearedOf(rawCleared, summary);
  const instructions = stampedOf(rawInstructions, (t) => cleanLines(t, COORDINATOR_CAPS.instructions));
  const activity = Array.isArray(rawActivity) ? rawActivity.map(activityOf).filter((a): a is InboxCoordinatorActivity => a !== null).slice(-COORDINATOR_CAPS.activity) : [];
  const pointed = rawPointed && typeof rawPointed === "object" && isText(rawPointed.thread_id) && isText(rawPointed.at) ? { thread_id: rawPointed.thread_id, at: rawPointed.at } : null;
  return {
    ...rest,
    id: c.id,
    thread_id: c.thread_id,
    name: c.name ?? null,
    managed: c.managed.map(entryOf).filter((e): e is InboxCoordinatorThread => e !== null),
    created_at: c.created_at,
    ...(ended_at ? { ended_at } : {}),
    ...(asks.length ? { asks } : {}),
    ...(summary ? { summary } : {}),
    ...(cleared.length ? { cleared } : {}),
    ...(instructions ? { instructions } : {}),
    ...(rawSettings !== undefined ? { settings: settingsOf(rawSettings) } : {}),
    ...(activity.length ? { activity } : {}),
    ...(pointed ? { pointed } : {}),
    ...(pass ? { pass } : {}),
    ...(reminders.length ? { reminders } : {}),
    ...(Object.keys(watched).length ? { watched } : {}),
  };
}

const refused = (refusal: CoordinatorRefusal): never => {
  const { code, message, ...details } = refusal;
  throw new InboxError(code, message, details);
};

export function createInboxCoordinators(dataDir: string): InboxCoordinatorStore {
  const dir = inboxDir(dataDir);
  const file = join(dir, INBOX_COORDINATORS_FILE);
  let held: InboxCoordinator[] | null = null;
  const listeners = new Set<() => void>();

  const load = (): InboxCoordinator[] => {
    if (held) return held;
    held = [];
    if (!existsSync(file)) return held;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; coordinators?: unknown };
      if (parsed?.v !== 1 || !Array.isArray(parsed.coordinators)) throw new Error("not a coordinators file");
      held = parsed.coordinators.map(coordinatorOf).filter((c): c is InboxCoordinator => c !== null);
    } catch {
      try {
        renameSync(file, `${file}.unreadable-${Date.now()}`);
      } catch {
        // Left where it is; the next write replaces it only by a rename of a whole file.
      }
      held = [];
    }
    return held;
  };

  const save = () => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${file}.${process.pid}.${ulid()}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ v: 1, coordinators: load() })}\n`, { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, file);
    } catch {
      // A read-only folder: the change stays in memory.
    }
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // One listener's failure never stops the others.
      }
    }
  };

  const copy = (c: InboxCoordinator): InboxCoordinator => structuredClone(c);
  const find = (id: string) => load().find((c) => c.id === id) ?? null;
  /** Coordinator `id`, not ended: else the rule's refusal. */
  const live = (id: string): InboxCoordinator => {
    const c = find(id);
    if (!c) return refused({ code: "coordinator_not_found", message: "No such coordinator." });
    if (c.ended_at) return refused({ code: "coordinator_ended", message: "That coordinator has ended." });
    return c;
  };
  /** Its newest entry for the thread that it has not let go of (live or done). */
  const heldEntry = (c: InboxCoordinator, threadId: string): InboxCoordinatorThread | null =>
    c.managed.filter((m) => m.thread_id === threadId && !m.released_at).at(-1) ?? null;

  /** At most COORDINATOR_CAPS.released entries it let go of (released or done), the oldest let go first. */
  const pruneReleased = (c: InboxCoordinator) => {
    const goneAt = (m: InboxCoordinatorThread) => Date.parse(m.released_at ?? m.done_at ?? "") || 0;
    const released = c.managed.filter((m) => !isLiveEntry(m));
    const over = released.length - COORDINATOR_CAPS.released;
    if (over <= 0) return;
    const drop = new Set(released.sort((a, b) => goneAt(a) - goneAt(b)).slice(0, over));
    c.managed = c.managed.filter((m) => !drop.has(m));
  };

  const letGo = (id: string, threadId: string, field: "done_at" | "released_at", now: Date): InboxCoordinatorThread | null => {
    const coordinator = find(id);
    const entry = coordinator?.managed.find((m) => m.thread_id === threadId && isLiveEntry(m));
    if (!coordinator || !entry) return null;
    entry[field] = now.toISOString();
    pruneReleased(coordinator);
    save();
    return { ...entry };
  };

  return {
    list: () => load().map(copy),
    get: (id) => {
      const c = find(id);
      return c ? copy(c) : null;
    },
    make(input, now = new Date()) {
      const refusal = makeRefusal(load(), input.thread_id);
      if (refusal) refused(refusal);
      const coordinator: InboxCoordinator = { id: `coo_${ulid(now.getTime())}`, thread_id: input.thread_id, name: input.name, managed: [], created_at: now.toISOString() };
      load().push(coordinator);
      save();
      return copy(coordinator);
    },
    add(id, input, now = new Date()) {
      const refusal = addRefusal(load(), id, input.thread_id);
      if (refusal) refused(refusal);
      const coordinator = find(id)!;
      const there = coordinator.managed.find((m) => m.thread_id === input.thread_id && isLiveEntry(m));
      if (there) return { ...there };
      const entry: InboxCoordinatorThread = { thread_id: input.thread_id, how: input.how, from_message_id: input.from_message_id, added_at: now.toISOString() };
      coordinator.managed.push(entry);
      pruneReleased(coordinator);
      save();
      return { ...entry };
    },
    release: (id, threadId, now = new Date()) => letGo(id, threadId, "released_at", now),
    done: (id, threadId, now = new Date()) => letGo(id, threadId, "done_at", now),
    end(id, now = new Date()) {
      const coordinator = find(id);
      if (!coordinator) return null;
      if (coordinator.ended_at) return copy(coordinator);
      const at = now.toISOString();
      coordinator.ended_at = at;
      for (const entry of coordinator.managed) if (isLiveEntry(entry)) entry.released_at = at;
      save();
      return copy(coordinator);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setInstructions(id, text, now = new Date()) {
      const c = live(id);
      const clean = text === null ? null : cleanLines(text, COORDINATOR_CAPS.instructions + 1);
      if (clean && Array.from(clean).length > COORDINATOR_CAPS.instructions) {
        throw new InboxError("validation_error", `instructions: up to ${COORDINATOR_CAPS.instructions} characters.`, { field: "instructions" });
      }
      if (clean) c.instructions = { text: clean, at: now.toISOString() };
      else delete c.instructions;
      save();
      return copy(c);
    },
    setSettings(id, patch) {
      const c = live(id);
      c.settings = { ...coordinatorSettings(c), ...patch };
      save();
      return copy(c);
    },
    decideFlag(id, threadId, questionId, decision, now = new Date()) {
      const c = live(id);
      const flag = heldEntry(c, threadId)?.flagged?.find((f) => f.question_id === questionId);
      if (!flag) return null;
      flag.decision = decision;
      flag.decided_at = now.toISOString();
      save();
      return { ...flag };
    },
    clearLines(id, lines, now = new Date()) {
      const c = live(id);
      const cleared = withCleared(c.cleared, lines, now.toISOString(), c.summary);
      if (cleared.length) c.cleared = cleared;
      else delete c.cleared;
      save();
      return copy(c);
    },
    setStatusLine(id, threadId, text, now = new Date()) {
      const entry = heldEntry(live(id), threadId);
      if (!entry) return null;
      const clean = cleanLine(text, COORDINATOR_CAPS.status_line);
      if (clean) entry.status_line = { text: clean, at: now.toISOString() };
      else delete entry.status_line;
      save();
      return structuredClone(entry);
    },
    setAsk(id, ask) {
      const c = live(id);
      const asks = c.asks ??= [];
      const current = asks.find((item) => item.key === ask.key);
      if (current) {
        if (current.message_id !== ask.message_id) throw new InboxError("validation_error", "This key already points to another message. Use a different key.");
        if (current.name === ask.name && current.state === ask.state) return { ...current };
        current.name = ask.name;
        current.state = ask.state;
      } else asks.push({ ...ask });
      save();
      return { ...ask };
    },
    setSummary(id, text, now = new Date()) {
      const c = live(id);
      const clean = cleanLines(text, COORDINATOR_CAPS.summary, COORDINATOR_CAPS.summary_lines);
      if (clean) c.summary = { text: clean, at: now.toISOString() };
      else delete c.summary;
      // The person's clears of lines the new summary keeps stay (same words); the rest go with their lines.
      const cleared = boundedCleared(clearedStillIn(c.cleared ?? [], c.summary), c.summary);
      if (cleared.length) c.cleared = cleared;
      else delete c.cleared;
      save();
      return copy(c);
    },
    flag(id, threadId, input, now = new Date()) {
      const entry = heldEntry(live(id), threadId);
      const why = cleanLine(input.why, COORDINATOR_CAPS.why);
      if (!entry || !why || !isText(input.question_id)) return null;
      const flag: InboxCoordinatorFlag = {
        question_id: input.question_id,
        why,
        question: cleanLine(input.question, COORDINATOR_CAPS.question),
        from_message_id: isText(input.from_message_id) ? input.from_message_id : null,
        at: now.toISOString(),
        decision: null,
        decided_at: null,
      };
      const others = (entry.flagged ?? []).filter((f) => f.question_id !== input.question_id);
      // Only the flags still waiting on the person count: full is refused, so none of those falls off, and every one
      // counted can be taken back (unflag refuses an answered one). Answered ones fall off past the total, oldest first.
      if (others.filter((f) => !f.decision).length >= COORDINATOR_CAPS.flagged) {
        throw new InboxError("flags_full", `This thread already has ${COORDINATOR_CAPS.flagged} flags waiting on the person, the most it keeps. Take one back (unflag), or leave this question unflagged.`, { limit: COORDINATOR_CAPS.flagged });
      }
      entry.flagged = boundedFlags([...others, flag]);
      save();
      return { ...flag };
    },
    unflag(id, threadId, questionId) {
      const entry = heldEntry(live(id), threadId);
      if (!entry?.flagged?.some((f) => f.question_id === questionId)) return false;
      const rest = entry.flagged.filter((f) => f.question_id !== questionId);
      if (rest.length) entry.flagged = rest;
      else delete entry.flagged;
      save();
      return true;
    },
    passUp(id, threadId, items, now = new Date()) {
      const entry = heldEntry(live(id), threadId);
      if (!entry) return null;
      const at = now.toISOString();
      const list = entry.passed_up ?? [];
      const added: InboxCoordinatorPassedUp[] = [];
      const already: InboxCoordinatorPassedUp[] = [];
      for (const input of items) {
        const there = list.find((p) => p.id === input.id);
        if (there) {
          already.push({ ...there });
          continue;
        }
        const item = passedUpOf({ ...input, at });
        if (!item) continue;
        list.push(item);
        added.push({ ...item });
      }
      if (added.length) {
        entry.passed_up = list;
        save();
      }
      return { added, already };
    },
    takeBack(id, threadId, ids) {
      const entry = heldEntry(live(id), threadId);
      const gone = (entry?.passed_up ?? []).filter((p) => ids.includes(p.id)).map((p) => p.id);
      if (!entry || gone.length === 0) return [];
      const rest = entry.passed_up!.filter((p) => !gone.includes(p.id));
      if (rest.length) entry.passed_up = rest;
      else delete entry.passed_up;
      save();
      return gone;
    },
    log(id, input, now = new Date()) {
      const c = live(id);
      const text = cleanLine(input.text, COORDINATOR_CAPS.activity_text);
      if (!COORDINATOR_ACTIVITY_KINDS.includes(input.kind) || !text) throw new InboxError("validation_error", "activity: a kind and some text.", { field: "activity" });
      const line: InboxCoordinatorActivity = { kind: input.kind, thread_id: isText(input.thread_id) ? input.thread_id : null, text, at: now.toISOString() };
      c.activity = [...(c.activity ?? []), line].slice(-COORDINATOR_CAPS.activity);
      save();
      return { ...line };
    },
    point(id, threadId, now = new Date()) {
      const c = live(id);
      if (threadId !== null && !heldEntry(c, threadId)) return null;
      if (threadId === null) delete c.pointed;
      else c.pointed = { thread_id: threadId, at: now.toISOString() };
      save();
      return copy(c);
    },
    setPass(id, running, now = new Date()) {
      const c = live(id);
      // A new pass keeps when the last one ended, so a pass that never ends reads as that last look.
      if (running) c.pass = passOf({ started_at: now.toISOString(), threads: running.threads, ended_at: null, last_ended_at: c.pass?.ended_at ?? c.pass?.last_ended_at ?? null }, now.getTime());
      else if (c.pass && !c.pass.ended_at) c.pass = { ...c.pass, ended_at: now.toISOString() };
      else return copy(c);
      save();
      return copy(c);
    },
    setTold(id, told, now = new Date()) {
      const c = find(id);
      if (!c || c.ended_at) return;
      let changed = false;
      for (const one of told) {
        const entry = c.managed.find((m) => m.thread_id === one.thread_id && isLiveEntry(m));
        if (!entry) continue;
        const ended = endedOf(one.ended) ?? entry.told?.ended;
        entry.told = { state: one.state, at: now.toISOString(), key: one.key.slice(0, 200), ...(one.person ? { person: one.person } : {}), ...(one.seen !== undefined ? { seen: one.seen.slice(0, 600) } : {}), ...(one.finished ? { finished: one.finished.slice(0, 200) } : {}), ...toldLastsOf(one), ...(ended ? { ended } : {}) };
        changed = true;
      }
      if (changed) save();
    },
    agentStarted(id, threadId) {
      const c = find(id);
      const entry = c && !c.ended_at ? c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m)) : undefined;
      const told = coordinatorToldStarted(entry?.told);
      if (!entry || !told) return;
      entry.told = told;
      save();
    },
    setEnded(id, ends) {
      const c = find(id);
      if (!c || c.ended_at) return;
      let changed = false;
      for (const one of ends) {
        const entry = c.managed.find((m) => m.thread_id === one.thread_id && isLiveEntry(m));
        const ended = endedOf(one.ended);
        if (!entry?.told || !ended) continue;
        entry.told = { ...entry.told, ended };
        changed = true;
      }
      if (changed) save();
    },
    setWatched(id, watched) {
      const c = find(id);
      if (!c || c.ended_at) return;
      const next = { ...c.watched, ...watched };
      if (!next.woke) delete next.woke;
      if (!next.streak) delete next.streak;
      c.watched = next;
      save();
    },
    setSwitched(id, { message_id, text }, now = new Date()) {
      const c = live(id);
      const at = now.toISOString();
      c.switched = { message_id, at };
      if (c.watched) {
        const { woke: _woke, streak: _streak, ...watched } = c.watched;
        c.watched = watched;
      }
      if (c.pass && !c.pass.ended_at) c.pass = { ...c.pass, ended_at: c.pass.last_ended_at ?? at };
      c.activity = [...(c.activity ?? []), { kind: "switched" as const, thread_id: null, text: cleanLine(text, COORDINATOR_CAPS.activity_text) ?? text, at }].slice(-COORDINATOR_CAPS.activity);
      save();
    },
    addReminder(id, input, now = new Date()) {
      const c = find(id);
      if (!c || c.ended_at) return null;
      const reminder = { ...input, note: cleanLine(input.note, COORDINATOR_CAPS.activity_text), id: `rem_${ulid(now.getTime())}`, created_at: now.toISOString() } as InboxCoordinatorReminder;
      c.reminders = [...(c.reminders ?? []), reminder].slice(-COORDINATOR_REMINDERS_MAX);
      save();
      return { ...reminder };
    },
    forgetReminders(id, ids) {
      const c = find(id);
      if (!c || c.ended_at) return [];
      const gone = (c.reminders ?? []).filter((r) => ids.includes(r.id)).map((r) => r.id);
      if (gone.length === 0) return [];
      c.reminders = (c.reminders ?? []).filter((r) => !gone.includes(r.id));
      if (c.reminders.length === 0) delete c.reminders;
      save();
      return gone;
    },
  };
}
