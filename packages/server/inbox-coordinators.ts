/**
 * The `coordinator` experimental switch's record (docs/agent-guides/inbox-coordinator.md), this computer only:
 *
 *   inbox/coordinators.json             { v: 1, coordinators: InboxCoordinator[] }
 *   inbox/coordinator-ask-details.json  { v: 1, details: { <coordinator id>: { <ask key>: { text, at } } } }
 *
 * Not a store record kind: nothing of it streams to a linked computer. Read once, lazily; nothing is written until a
 * coordinator is made, so a switch that stays off leaves no file. Written whole to a temp file, then renamed, 0600. A
 * file that cannot be read counts as empty and is moved aside (`.unreadable-<ms>`), never written over. A read-only
 * folder keeps the change in memory. The rules (one coordinator per thread) are packages/shared/inbox/coordinator.ts's;
 * a refusal throws an `InboxError` with the rule's code. Every text is cleaned and capped as
 * packages/shared/inbox/coordinator-fields.ts says, on write and again on read; fields this build does not know are
 * kept as they are on every write.
 *
 * The asks' details are a file of their own: they may be long, the record is copied on every read and written on every
 * look of the watch, and neither should carry them. An ask says only when its details last changed (`details_at`).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxLaunchedSession } from "@plannotator/core/inbox-run-line";
import type { InboxLookListed } from "@plannotator/core/inbox-looks";
import { ulid, type InboxAgent, type InboxListRow } from "@plannotator/core/inbox-types";
import { COORDINATOR_EVENTS, isPanelPart } from "@plannotator/shared/inbox/coordinator-types";
import type {
  InboxCoordinatorFile,
  CoordinatorEvent,
  CoordinatorWakeStreak,
  CoordinatorWoke,
  InboxCoordinator,
  InboxCoordinatorAsk,
  InboxCoordinatorHidden,
  InboxCoordinatorGoalKeep,
  InboxCoordinatorAskDetails,
  InboxCoordinatorAskSource,
  InboxCoordinatorActivity,
  InboxCoordinatorOpened,
  InboxCoordinatorOpenedWhat,
  InboxCoordinatorPassedUp,
  InboxCoordinatorReminder,
  InboxCoordinatorSettings,
  InboxCoordinatorThread,
} from "@plannotator/shared/inbox/coordinator-types";
import { addRefusal, isLiveEntry, makeRefusal, type CoordinatorRefusal } from "@plannotator/shared/inbox/coordinator";
import { cleanLine, cleanLines, COORDINATOR_ACTIVITY_KINDS, COORDINATOR_CAPS, COORDINATOR_DEFAULT_SETTINGS, coordinatorInstructionsOf, isFieldRefusal, passOf, settingsOf } from "@plannotator/shared/inbox/coordinator-fields";
import { askDetailsText, coordinatorAsksOf } from "@plannotator/shared/inbox/coordinator-asks";
import { coordinatorThreadIds, goalLinkKey, goalSourcesOf } from "@plannotator/shared/inbox/coordinator-goal-links";
import { boundedReview, coordinatorReviewOf } from "@plannotator/shared/inbox/coordinator-review";
import { goalKeptWith } from "@plannotator/shared/inbox/coordinator-goal-flags";
import { isCoordinatorFacePick, PICTURE_FACE_PICK, type CoordinatorFacePick } from "@plannotator/shared/inbox/coordinator-tot";
import { boundedCleared, clearedOf, clearedStillIn, withCleared } from "@plannotator/shared/inbox/coordinator-cleared";
import { workerOnly, workerSessions } from "@plannotator/shared/inbox/coordinator-agent-scope";
import { coordinatorToldStarted } from "@plannotator/shared/inbox/coordinator-watch";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";

export const INBOX_COORDINATORS_FILE = "coordinators.json";
export const INBOX_ASK_DETAILS_FILE = "coordinator-ask-details.json";

export interface InboxCoordinatorStore {
  /** Every coordinator, ended ones too, oldest first. */
  list(): InboxCoordinator[];
  /**
   * What `read` works out from the records as they stand, uncopied: `list()` copies every thread each ever held. `read`
   * edits nothing, keeps none of them and does not wait. An ask here has no `details_at`.
   */
  readNow<T>(read: (records: readonly InboxCoordinator[]) => T): T;
  /** A switch checks the chats after every record. It needs none of their worker history. */
  switchChats(): (Pick<InboxCoordinator, "id" | "thread_id" | "created_at" | "ended_at"> & { switchedId?: string })[];
  /** Chat and unreleased worker ids, including done threads shown in history. */
  agentThreads(): ReadonlySet<string>;
  /** The same threads apart: the live chats, the chats whose first launch is still their agent, and the threads held. */
  panelThreads(): { chats: ReadonlySet<string>; launches: ReadonlySet<string>; held: ReadonlySet<string> };
  /**
   * The threads the coordinators not ended name (`coordinatorThreadIds`), and those held on a linked computer with that
   * computer. Kept until the record changes: every list read asks, and `list()` copies the whole record.
   */
  namedThreads(): { all: ReadonlySet<string>; there: ReadonlyMap<string, string> };
  workerSessions(store: Pick<InboxStore, "message" | "threadOwner">): ReadonlySet<string>;
  get(id: string): InboxCoordinator | null;
  /** A new coordinator for chat `thread_id`. Refused: `already_coordinator`, `thread_held`. */
  make(input: { thread_id: string; name: string | null; settings?: Partial<InboxCoordinatorSettings>; instructions?: string | null; welcome?: InboxCoordinator["welcome"] }, now?: Date): InboxCoordinator;
  /** Coordinator `id` holds `thread_id` from now (again, after a release or done). Holding it already changes nothing. */
  add(id: string, input: { thread_id: string; how: InboxCoordinatorThread["how"]; from_message_id: string | null; machine?: string }, now?: Date): InboxCoordinatorThread;
  /** Coordinator `id` lets go of `thread_id`, or marks it done; null when it did not hold it live. */
  release(id: string, threadId: string, now?: Date): InboxCoordinatorThread | null;
  done(id: string, threadId: string, now?: Date, activityText?: string): InboxCoordinatorThread | null;
  /** What `run` writes is the coordinator's own, whoever's command set it going (a linked start found later). */
  asItself<T>(run: () => T): T;
  /** Runs a command on coordinator `id` for another agent: each activity line it writes there says `by`. `logged`: how many it wrote. */
  actAs<T>(id: string, by: string, run: () => Promise<T>): Promise<{ result: T; logged: number }>;
  /** Ends it, letting go of every thread it still held. Ending an ended one changes nothing. Null: no such coordinator. */
  end(id: string, now?: Date): InboxCoordinator | null;
  /** Called after every change; answers the unsubscribe. */
  subscribe(listener: () => void): () => void;

  // The person's parts (the window's routes). Refused for an ended coordinator (`coordinator_ended`).
  /** The person's instructions; null or blank clears them. The text is cleaned; past `COORDINATOR_CAPS.instructions` it is refused (`validation_error`). */
  setInstructions(id: string, text: string | null, now?: Date): InboxCoordinator;
  /** The person's name for it (Rename coordinator…). Checked by the caller; never an agent's. */
  setName(id: string, name: string): InboxCoordinator;
  /** The live coordinator whose chat is this thread: its id and own name. Nothing is copied, so every thread write may ask. */
  chat(threadId: string): { id: string; name: string | null } | null;
  /** Changes the named settings (checked by the caller: `settingsPatchOf`); answers them whole. */
  setSettings(id: string, patch: Partial<InboxCoordinatorSettings>, change?: { instructions?: string | null; welcome?: "done" }): InboxCoordinator;
  /** The Tot the person picked for its face, or its agent's own icon; null goes back to the automatic one. Checked by the caller (`isCoordinatorFacePick`). */
  setTot(id: string, tot: CoordinatorFacePick | null): InboxCoordinator;
  setPicture(id: string, picture: { type: string; at: string } | null): InboxCoordinator;
  /** The person's Context files: `add` appended, `remove` (ids) taken out. Answers the files taken out, for their folders to go. */
  setFiles(id: string, change: { add?: readonly InboxCoordinatorFile[]; remove?: readonly string[] }): { coordinator: InboxCoordinator; removed: InboxCoordinatorFile[] };
  /** Summary lines the person cleared (each cleaned; one already cleared is cleared again, now). Bounded as coordinator-cleared.ts says. */
  clearLines(id: string, lines: readonly string[], now?: Date): InboxCoordinator;
  /** The person hides a thread or goal in its panel, or shows it again. Their view only. */
  setHidden(id: string, what: InboxCoordinatorHidden, hidden: boolean): InboxCoordinator;

  // The coordinator's parts: its commands' route (inbox-coordinator-agent.ts) calls these.
  /** A held thread's status line; null clears it. Null answer: it does not hold the thread (live or done). Cut at its cap. */
  setQuiet(id: string, threadId: string, quiet: boolean, now?: Date): InboxCoordinatorThread | null;
  /** The coordinator's correction of how a live thread reads (`correct`); null takes it back. Null answer: it does not hold the thread live. */
  setCorrected(id: string, threadId: string, corrected: NonNullable<InboxCoordinatorThread["corrected"]> | null): InboxCoordinatorThread | null;
  setStatusLine(id: string, threadId: string, text: string | null, now?: Date): InboxCoordinatorThread | null;
  /** Record a request or update its state and short name, preserving its position and source. `details`: replaces them; null or blank clears them; absent, they stay. `from`: the messages they name, already read. */
  setAsk(id: string, ask: InboxCoordinatorAsk, details?: string | null, now?: Date, from?: InboxCoordinatorAskSource[]): InboxCoordinatorAsk;
  /** The details of these asks, whole, by key; one with none is left out. */
  askDetails(id: string, keys: readonly string[]): Record<string, InboxCoordinatorAskDetails>;
  /** `ask <key> --remove`: takes the ask off its list; the one removed, or null when it has no ask by that key. */
  removeAsk(id: string, key: string): InboxCoordinatorAsk | null;
  /** Its choice about these versions of Review's items; null: none. `instead`: the versions of every choice about those items until now, which it takes the place of. */
  setReview(id: string, items: readonly Pick<InboxLookListed, "item" | "version">[], instead: ReadonlySet<string>, choice: Pick<InboxLookListed, "choice" | "why" | "holds"> | null, now?: Date): void;
  /** `ask <key> --keep`: one more flag it keeps the goal open through (coordinator-goal-flags.ts); null: no such ask. */
  keepAsk(id: string, key: string, keep: InboxCoordinatorGoalKeep): InboxCoordinatorAsk | null;
  /**
   * `ask <from> --into <into>`: `into` takes `from`'s threads and links, and `block` added under its description (`sources`: the messages both name), `from` leaves the
   * list, and the fold is kept on `into` whole (`folded`), so `unfoldAsk` puts both back. Null: either is not there.
   */
  foldAsk(id: string, from: string, into: string, block: string, now?: Date, sources?: InboxCoordinatorAskSource[]): InboxCoordinatorAsk | null;
  /** `ask <key> --unfold`: the last fold on it undone; null: none to undo. The caller checks the folded goal's key is free. */
  unfoldAsk(id: string, key: string, now?: Date): { into: InboxCoordinatorAsk; back: InboxCoordinatorAsk } | null;
  /** `ask <key> --pause "<why>"` (a why) or any `--state` after it (null): null when it has no ask by that key. */
  pauseAsk(id: string, key: string, why: string | null, now?: Date): InboxCoordinatorAsk | null;
  /** A batch named these goals for these flags: one more time for the same flag, else the first. */
  nameAsks(id: string, named: readonly { key: string; fact: string }[], now?: Date): void;
  /** The summary; null clears it. Cut at its caps. */
  setSummary(id: string, text: string | null, now?: Date): InboxCoordinator;
  /** An item already passed up keeps its first words and time. Null: it does not hold the thread. */
  passUp(id: string, threadId: string, items: readonly Omit<InboxCoordinatorPassedUp, "at">[], now?: Date): { added: InboxCoordinatorPassedUp[]; already: InboxCoordinatorPassedUp[] } | null;
  takeBack(id: string, threadId: string, ids: readonly string[]): string[];
  /** Appends one activity line; the oldest fall off past the cap. */
  log(id: string, input: { kind: InboxCoordinatorActivity["kind"]; thread_id: string | null; text: string }, now?: Date): InboxCoordinatorActivity;
  /** Points the person at a thread it holds (null: at none). Null answer: it does not hold the thread. */
  point(id: string, threadId: string | null, now?: Date): InboxCoordinator | null;
  /** What it opened in a tab beside its chat (`open`); the caller checks it is its own. */
  open(id: string, what: InboxCoordinatorOpenedWhat, name: string, now?: Date): InboxCoordinatorOpened;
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
  setWatched(id: string, watched: { wake_at?: string; digest_at?: string; reports_from?: string; asks_to?: string; slips_to?: string; checklist_at?: string; pace?: { full: number; early: number }; woke?: CoordinatorWoke | null; streak?: CoordinatorWakeStreak | null }): void;
  /** Its chat went to another agent (inbox-coordinator-switch.ts): the note that moved it and a line of activity; what was the former agent's (its wakes of an ended session, a pass under way) goes. */
  setSwitched(id: string, switched: { message_id: string; text: string }, now?: Date): void;
  /** The folders its ticked projects open by. Nothing for an ended coordinator. */
  setFolders(id: string, folders: readonly string[]): void;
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

function reminderOf(value: unknown): InboxCoordinatorReminder | null {
  const r = value as Partial<InboxCoordinatorReminder> | null;
  if (!r || typeof r !== "object" || !isText(r.id) || !isText(r.created_at) || (r.kind !== "at" && r.kind !== "event" && r.kind !== "quiet")) return null;
  if (r.kind === "at" ? !isText(r.at) : !isText(r.thread_id)) return null;
  if (r.kind === "event" && !COORDINATOR_EVENTS.includes(r.on as CoordinatorEvent)) return null;
  if (r.kind === "quiet" && !(typeof r.quiet_ms === "number" && r.quiet_ms > 0)) return null;
  if (r.threads !== undefined && !(Array.isArray(r.threads) && r.threads.every(isText))) return null;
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

/** The pace of its batches (`watched.pace`); null when it is not one. */
const paceOf = (v: unknown): { full: number; early: number } | null => {
  const { full, early } = (v ?? {}) as { full?: unknown; early?: unknown };
  return Number.isSafeInteger(full) && Number.isSafeInteger(early) ? { full: Math.max(0, full as number), early: Math.max(0, early as number) } : null;
};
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

/** Fields this build does not know are kept. */
function passedUpOf(value: unknown): InboxCoordinatorPassedUp | null {
  const p = value as Partial<InboxCoordinatorPassedUp> | null;
  if (!p || typeof p !== "object" || !isText(p.id) || !isText(p.at) || (p.kind !== "question" && p.kind !== "plan")) return null;
  // Never cut (the owner, 2026-12-14: "no limits anywhere").
  const prompt = cleanLine(p.prompt, Number.POSITIVE_INFINITY);
  if (!prompt) return null;
  return {
    ...p,
    id: p.id,
    kind: p.kind,
    why: cleanLine(p.why, Number.POSITIVE_INFINITY),
    prompt,
    from_message_id: isText(p.from_message_id) ? p.from_message_id : null,
    ...(isText(p.as) ? { as: p.as } : {}),
    at: p.at,
  };
}

/**
 * A flag an older build wrote, still waiting on the person, read as the passed-up question that replaced flags (the
 * person, 2026-12-14). One the person dismissed or kept is dropped.
 */
function flagAsPassedUp(value: unknown): InboxCoordinatorPassedUp | null {
  const f = value as { question_id?: unknown; why?: unknown; question?: unknown; from_message_id?: unknown; at?: unknown; decision?: unknown } | null;
  if (!f || typeof f !== "object" || !isText(f.question_id) || !f.question_id.includes("/") || f.decision === "dismissed" || f.decision === "kept") return null;
  return passedUpOf({ id: f.question_id, kind: "question", why: f.why, prompt: isText(f.question) ? f.question : f.question_id, from_message_id: f.from_message_id, at: f.at });
}

/** Characters kept of the name of the agent that acted on a coordinator from outside. */
export const COORDINATOR_ACTOR_MAX = 120;
const activityCap = (kind: unknown) => (kind === "answered" ? COORDINATOR_CAPS.activity_answered : COORDINATOR_CAPS.activity_text);

function activityOf(value: unknown): InboxCoordinatorActivity | null {
  const a = value as Partial<InboxCoordinatorActivity> | null;
  if (!a || typeof a !== "object" || !COORDINATOR_ACTIVITY_KINDS.includes(a.kind as InboxCoordinatorActivity["kind"]) || !isText(a.at)) return null;
  const text = cleanLine(a.text, activityCap(a.kind));
  if (!text) return null;
  const { by: rawBy, ...rest } = a;
  const by = cleanLine(rawBy, COORDINATOR_ACTOR_MAX);
  return { ...rest, kind: a.kind!, thread_id: isText(a.thread_id) ? a.thread_id : null, text, at: a.at, ...(by ? { by } : {}) };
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
  const e = value as (Partial<InboxCoordinatorThread> & { flagged?: unknown }) | null;
  if (!e || typeof e !== "object" || !isText(e.thread_id) || (e.how !== "started" && e.how !== "sent" && e.how !== "adopted") || !isText(e.added_at)) return null;
  if (!isOptionalText(e.from_message_id) || !isOptionalText(e.done_at) || !isOptionalText(e.released_at)) return null;
  const { told: rawTold, done_at, released_at, quiet_at, corrected: rawCorrected, status_line, flagged, passed_up, ...rest } = e;
  const told =
    rawTold && typeof rawTold === "object" && isText(rawTold.state) && isText(rawTold.at)
      ? { state: rawTold.state, at: rawTold.at, ...(typeof rawTold.key === "string" ? { key: rawTold.key.slice(0, 200) } : {}), ...(isText(rawTold.person) ? { person: rawTold.person.slice(0, 100) } : {}), ...(typeof rawTold.seen === "string" ? { seen: rawTold.seen.slice(0, 600) } : {}), ...(isText(rawTold.finished) ? { finished: rawTold.finished.slice(0, 200) } : {}), ...toldLastsOf(rawTold), ...(endedOf(rawTold.ended) ? { ended: endedOf(rawTold.ended)! } : {}) }
      : null;
  const line = stampedOf(status_line, (t) => cleanLine(t, COORDINATOR_CAPS.status_line));
  const corrected = rawCorrected && typeof rawCorrected === "object" && (rawCorrected.as === "waiting" || rawCorrected.as === "working") && isText(rawCorrected.at) && Number.isFinite(Date.parse(rawCorrected.at))
    ? { as: rawCorrected.as, at: rawCorrected.at, ...(cleanLine(rawCorrected.why, COORDINATOR_CAPS.status_line) ? { why: cleanLine(rawCorrected.why, COORDINATOR_CAPS.status_line)! } : {}), ...(isText(rawCorrected.stuck) ? { stuck: rawCorrected.stuck.slice(0, 400) } : {}) }
    : null;
  // A file written by hand, or by two writers, may hold the same id twice: the first is kept.
  const passed = [...(Array.isArray(passed_up) ? passed_up.map(passedUpOf) : []), ...(Array.isArray(flagged) ? flagged.map(flagAsPassedUp) : [])]
    .filter((p, i, all): p is InboxCoordinatorPassedUp => p !== null && all.findIndex((q) => q?.id === p.id) === i);
  return {
    ...rest,
    thread_id: e.thread_id,
    how: e.how,
    from_message_id: e.from_message_id ?? null,
    added_at: e.added_at,
    ...(done_at ? { done_at } : {}),
    ...(isText(quiet_at) && Number.isFinite(Date.parse(quiet_at)) ? { quiet_at } : {}),
    ...(corrected ? { corrected } : {}),
    ...(released_at ? { released_at } : {}),
    ...(told ? { told } : {}),
    ...(line ? { status_line: line } : {}),
    ...(passed.length ? { passed_up: passed } : {}),
  };
}

function openedOf(value: unknown): InboxCoordinatorOpened | null {
  const o = value as Partial<InboxCoordinatorOpened> | null;
  const w = o?.what as Record<string, unknown> | undefined;
  const name = cleanLine(o?.name, COORDINATOR_CAPS.status_line);
  if (!o || typeof o !== "object" || !w || typeof w !== "object" || !name || !isText(o.at)) return null;
  const what: InboxCoordinatorOpenedWhat | null =
    w.kind === "thread" && isText(w.thread_id) ? { kind: "thread", thread_id: w.thread_id }
    : w.kind === "file" && isText(w.thread_id) && isText(w.attachment_id) ? { kind: "file", thread_id: w.thread_id, attachment_id: w.attachment_id }
    : w.kind === "path" && isText(w.path) && isText(w.message_id) ? { kind: "path", path: w.path, message_id: w.message_id }
    : null;
  return what ? { what, name, at: o.at } : null;
}

/** What the person hid: each thread or goal once. */
function hiddenOf(value: unknown): InboxCoordinatorHidden[] {
  const all = Array.isArray(value) ? (value as Partial<InboxCoordinatorHidden>[]) : [];
  return all.filter((h, i): h is InboxCoordinatorHidden => (h?.kind === "thread" || h?.kind === "ask" || (h?.kind === "part" && isPanelPart(h.id))) && isText(h.id) && all.findIndex((o) => o?.kind === h.kind && o?.id === h.id) === i);
}

function filesOf(value: unknown): InboxCoordinatorFile[] {
  const all = Array.isArray(value) ? (value as Partial<InboxCoordinatorFile>[]) : [];
  return all.filter((f): f is InboxCoordinatorFile => isText(f?.id) && isText(f.name) && isText(f.path) && typeof f.size === "number" && isText(f.at));
}

function coordinatorOf(value: unknown): InboxCoordinator | null {
  const c = value as Partial<InboxCoordinator> | null;
  if (!c || typeof c !== "object" || !isText(c.id) || !isText(c.thread_id) || !isText(c.created_at) || !Array.isArray(c.managed)) return null;
  if (!isOptionalText(c.name) || !isOptionalText(c.ended_at)) return null;
  const { ended_at, welcome, asks: rawAsks, review: rawReview, summary: rawSummary, cleared: rawCleared, instructions: rawInstructions, settings: rawSettings, activity: rawActivity, pointed: rawPointed, opened: rawOpened, pass: rawPass, reminders: rawReminders, watched: rawWatched, folders: rawFolders, tot: rawTot, picture: rawPicture, hidden: rawHidden, files: rawFiles, ...rest } = c;
  const woke = rawWatched && typeof rawWatched === "object" ? wokeOf(rawWatched.woke) : null;
  const streak = rawWatched && typeof rawWatched === "object" ? streakOf(rawWatched.streak) : null;
  const watched = rawWatched && typeof rawWatched === "object" ? { ...(isText(rawWatched.wake_at) ? { wake_at: rawWatched.wake_at } : {}), ...(isText(rawWatched.digest_at) ? { digest_at: rawWatched.digest_at } : {}), ...(isText(rawWatched.reports_from) ? { reports_from: rawWatched.reports_from } : {}), ...(isText(rawWatched.asks_to) ? { asks_to: rawWatched.asks_to } : {}), ...(isText(rawWatched.slips_to) ? { slips_to: rawWatched.slips_to } : {}), ...(isText(rawWatched.checklist_at) ? { checklist_at: rawWatched.checklist_at } : {}), ...(paceOf(rawWatched.pace) ? { pace: paceOf(rawWatched.pace)! } : {}), ...(woke ? { woke } : {}), ...(streak ? { streak } : {}) } : {};
  const reminders =Array.isArray(rawReminders) ? rawReminders.map(reminderOf).filter((r): r is InboxCoordinatorReminder => r !== null) : [];
  const pass = passOf(rawPass);
  const asks = coordinatorAsksOf(rawAsks);
  const review = coordinatorReviewOf(rawReview);
  const summary = stampedOf(rawSummary, (t) => cleanLines(t, COORDINATOR_CAPS.summary, COORDINATOR_CAPS.summary_lines));
  const cleared = clearedOf(rawCleared, summary);
  const instructions = stampedOf(rawInstructions, (t) => cleanLines(t, COORDINATOR_CAPS.instructions));
  const activity = Array.isArray(rawActivity) ? rawActivity.map(activityOf).filter((a): a is InboxCoordinatorActivity => a !== null).slice(-COORDINATOR_CAPS.activity) : [];
  const hidden = hiddenOf(rawHidden);
  const files = filesOf(rawFiles);
  const pointed = rawPointed && typeof rawPointed === "object" && isText(rawPointed.thread_id) && isText(rawPointed.at) ? { thread_id: rawPointed.thread_id, at: rawPointed.at } : null;
  const opened = openedOf(rawOpened);
  // Older files can contain Done → re-adopt → release. An old Done entry must never undo that release.
  const managed = c.managed.map(entryOf).filter((e): e is InboxCoordinatorThread => e !== null);
  const latest = new Map(managed.map((m, i) => [m.thread_id, i]));
  return {
    ...rest,
    id: c.id,
    thread_id: c.thread_id,
    name: c.name ?? null,
    // A crew member this build does not know (a newer one's) reads as no pick: the automatic Tot.
    ...(isCoordinatorFacePick(rawTot) ? { tot: rawTot } : {}),
    ...(rawPicture && typeof rawPicture === "object" && isText(rawPicture.type) && isText(rawPicture.at) ? { picture: { type: rawPicture.type, at: rawPicture.at } } : {}),
    managed: managed.filter((m, i) => !m.done_at || latest.get(m.thread_id) === i),
    created_at: c.created_at,
    ...(ended_at ? { ended_at } : {}),
    ...(asks.length ? { asks } : {}),
    ...(review.length ? { review } : {}),
    ...(summary ? { summary } : {}),
    ...(cleared.length ? { cleared } : {}),
    ...(hidden.length ? { hidden } : {}),
    ...(instructions ? { instructions } : {}),
    ...(welcome === "pending" || welcome === "done" ? { welcome } : {}),
    ...(rawSettings !== undefined ? { settings: settingsOf(rawSettings) } : {}),
    ...(files.length ? { files } : {}),
    ...(activity.length ? { activity } : {}),
    ...(pointed ? { pointed } : {}),
    ...(opened ? { opened } : {}),
    ...(pass ? { pass } : {}),
    ...(reminders.length ? { reminders } : {}),
    ...(Object.keys(watched).length ? { watched } : {}),
    ...(Array.isArray(rawFolders) ? { folders: rawFolders.filter(isText) } : {}),
  };
}

/** Apply a whole setup before saving or notifying listeners. An invalid instruction leaves every field alone. */
function applySetup(c: InboxCoordinator, patch: Partial<InboxCoordinatorSettings>, change: { instructions?: string | null; welcome?: InboxCoordinator["welcome"] }, now: Date) {
  if (change.instructions !== undefined) {
    const text = coordinatorInstructionsOf(change.instructions);
    if (isFieldRefusal(text)) throw new InboxError("validation_error", text.message, { field: text.field });
    if (!text) delete c.instructions;
    else if (text !== c.instructions?.text) c.instructions = { text, at: now.toISOString() };
  }
  if (change.welcome) c.welcome = change.welcome;
  if (Object.keys(patch).length) {
    c.settings = { ...coordinatorSettings(c), ...structuredClone(patch) };
    if (!c.settings.workers) delete c.settings.workers;
    if (!c.settings.cloud) delete c.settings.cloud;
  }
}

const refused = (refusal: CoordinatorRefusal): never => {
  const { code, message, ...details } = refusal;
  throw new InboxError(code, message, details);
};

/** Each coordinator's asks' details by key, from the file; what is not one is passed over. */
function detailsOf(value: unknown): Map<string, Map<string, InboxCoordinatorAskDetails>> {
  const out = new Map<string, Map<string, InboxCoordinatorAskDetails>>();
  for (const [id, asks] of Object.entries(value as Record<string, unknown>)) {
    if (!asks || typeof asks !== "object") continue;
    const kept = new Map<string, InboxCoordinatorAskDetails>();
    for (const [key, entry] of Object.entries(asks)) {
      const details = stampedOf(entry, askDetailsText);
      const from = goalSourcesOf((entry as { from?: unknown } | null)?.from);
      if (details) kept.set(key, { ...details, ...(from.length ? { from } : {}) });
    }
    if (kept.size) out.set(id, kept);
  }
  return out;
}

export function createInboxCoordinators(dataDir: string): InboxCoordinatorStore {
  const dir = inboxDir(dataDir);
  const file = join(dir, INBOX_COORDINATORS_FILE);
  const detailsFile = join(dir, INBOX_ASK_DETAILS_FILE);
  let held: InboxCoordinator[] | null = null;
  let heldDetails: ReturnType<typeof detailsOf> | null = null;
  const listeners = new Set<() => void>();
  /** The agent whose command runs now on a coordinator that is not it (`actAs`); `on` is null once it is done, for what it set going. */
  const actors = new AsyncLocalStorage<{ on: string | null; by: string; logged: number }>();

  /** What `path` holds as `of` reads it; `none` when there is no file, or one that cannot be read (moved aside). */
  const readFile = <T>(path: string, of: (parsed: { v?: unknown; coordinators?: unknown; details?: unknown }) => T, none: T): T => {
    if (!existsSync(path)) return none;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      if (parsed?.v !== 1) throw new Error("not this build's file");
      return of(parsed);
    } catch {
      try {
        renameSync(path, `${path}.unreadable-${Date.now()}`);
      } catch {
        // Left where it is; the next write replaces it only by a rename of a whole file.
      }
      return none;
    }
  };
  const writeFile = (path: string, value: unknown) => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${path}.${process.pid}.${ulid()}.tmp`;
      writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, path);
    } catch {
      // A read-only folder: the change stays in memory.
    }
  };

  const load = (): InboxCoordinator[] =>
    (held ??= readFile(
      file,
      (parsed) => {
        if (!Array.isArray(parsed.coordinators)) throw new Error("not a coordinators file");
        return parsed.coordinators.map(coordinatorOf).filter((c): c is InboxCoordinator => c !== null);
      },
      [],
    ));
  const loadDetails = () =>
    (heldDetails ??= readFile(
      detailsFile,
      (parsed) => {
        if (!parsed.details || typeof parsed.details !== "object") throw new Error("not a details file");
        return detailsOf(parsed.details);
      },
      new Map(),
    ));

  /** Keeps `text` as the ask's details (null: none); whether that changed anything. Told to no one: the caller does. */
  const keepDetails = (id: string, key: string, text: string | null, now: Date, from: InboxCoordinatorAskSource[] = []): boolean => {
    const all = loadDetails();
    const was = all.get(id)?.get(key);
    if ((was?.text ?? null) === text) return false;
    const mine = all.get(id) ?? new Map<string, InboxCoordinatorAskDetails>();
    // A window keeps the text it read by this time: a change always moves it, a clock set back included.
    if (text) mine.set(key, { text, at: new Date(Math.max(now.getTime(), was ? Date.parse(was.at) + 1 || 0 : 0)).toISOString(), ...(from.length ? { from } : {}) });
    else mine.delete(key);
    if (mine.size) all.set(id, mine);
    else all.delete(id);
    writeFile(detailsFile, { v: 1, details: Object.fromEntries([...all].map(([c, asks]) => [c, Object.fromEntries(asks)])) });
    return true;
  };

  let agentThreads: Set<string> | undefined;
  let panelThreads: ReturnType<InboxCoordinatorStore["panelThreads"]> | undefined;
  let namedThreads: ReturnType<InboxCoordinatorStore["namedThreads"]> | undefined;
  const save = () => {
    agentThreads = undefined;
    panelThreads = undefined;
    namedThreads = undefined;
    writeFile(file, { v: 1, coordinators: load() });
    tell();
  };
  const tell = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // One listener's failure never stops the others.
      }
    }
  };

  /** An ask as every read gives it: whether it has details, never their text. */
  const askOf = (id: string, ask: InboxCoordinatorAsk): InboxCoordinatorAsk => {
    const at = loadDetails().get(id)?.get(ask.key)?.at;
    return { ...ask, ...(ask.answer ? { answer: { ...ask.answer } } : {}), ...(ask.threads ? { threads: [...ask.threads] } : {}), ...(ask.links ? { links: structuredClone(ask.links) } : {}), ...(at ? { details_at: at } : {}) };
  };
  const copy = (c: InboxCoordinator): InboxCoordinator => {
    const { asks, ...rest } = c;
    return { ...structuredClone(rest), ...(asks ? { asks: asks.map((ask) => askOf(c.id, ask)) } : {}) };
  };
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

  const appendActivity = (c: InboxCoordinator, input: Parameters<InboxCoordinatorStore["log"]>[1], at: string) => {
    const text = cleanLine(input.text, activityCap(input.kind));
    if (!COORDINATOR_ACTIVITY_KINDS.includes(input.kind) || !text) throw new InboxError("validation_error", "activity: a kind and some text.", { field: "activity" });
    const acting = actors.getStore();
    const by = acting?.on === c.id ? acting.by : null;
    if (by) acting!.logged += 1;
    const line: InboxCoordinatorActivity = { kind: input.kind, thread_id: isText(input.thread_id) ? input.thread_id : null, text, at, ...(by ? { by } : {}) };
    c.activity = [...(c.activity ?? []), line].slice(-COORDINATOR_CAPS.activity);
    return line;
  };

  const letGo = (id: string, threadId: string, field: "done_at" | "released_at", now: Date, activityText?: string): InboxCoordinatorThread | null => {
    const coordinator = activityText === undefined ? find(id) : live(id);
    const entry = coordinator?.managed.find((m) => m.thread_id === threadId && isLiveEntry(m));
    if (!coordinator || !entry) return null;
    const at = now.toISOString();
    // Validate the command's activity before changing the worker. Listeners see both together.
    if (activityText !== undefined) appendActivity(coordinator, { kind: "done", thread_id: threadId, text: activityText }, at);
    entry[field] = at;
    save();
    return { ...entry };
  };

  return {
    list: () => load().map(copy),
    readNow: (read) => read(load()),
    switchChats: () => load().map(({ id, thread_id, created_at, ended_at, switched }) => ({ id, thread_id, created_at, ended_at, switchedId: switched?.message_id })),
    agentThreads() {
      return agentThreads ??= new Set(load().flatMap(c => c.ended_at ? [] : [c.thread_id, ...c.managed.filter(m => !m.released_at).map(m => m.thread_id)]));
    },
    panelThreads() {
      if (panelThreads) return panelThreads;
      const live = load().filter((c) => !c.ended_at);
      return (panelThreads = {
        chats: new Set(live.map((c) => c.thread_id)),
        launches: new Set(live.filter((c) => !c.switched).map((c) => c.thread_id)),
        held: new Set(live.flatMap((c) => c.managed.filter((m) => !m.released_at).map((m) => m.thread_id))),
      });
    },
    namedThreads() {
      if (namedThreads) return namedThreads;
      const all = new Set<string>();
      const there = new Map<string, string>();
      for (const c of load()) {
        if (c.ended_at) continue;
        const named = new Set(coordinatorThreadIds(c));
        for (const id of named) all.add(id);
        for (const m of c.managed) if (m.machine && named.has(m.thread_id)) there.set(m.thread_id, m.machine);
      }
      return (namedThreads = { all, there });
    },
    workerSessions(store) {
      const workers = new Set<string>();
      const chats = load();
      for (const c of chats) {
        for (const entry of c.managed) {
          const root = store.message(entry.thread_id);
          // Re-adopting a Done thread replaces its managed entry, but the start stays on its root.
          if (!root || (entry.how !== "started" && root.coordinator_note?.kind !== "start")) continue;
          const session = inboxLaunchedSession(root);
          if (session) workers.add(session);
        }
      }
      for (const c of chats) {
        if (!workers.size) break;
        if (c.ended_at) continue;
        const owner = store.threadOwner(c.thread_id)?.session;
        if (owner) workers.delete(owner);
      }
      return workers;
    },
    get: (id) => {
      const c = find(id);
      return c ? copy(c) : null;
    },
    make(input, now = new Date()) {
      const refusal = makeRefusal(load(), input.thread_id);
      if (refusal) refused(refusal);
      const coordinator: InboxCoordinator = { id: `coo_${ulid(now.getTime())}`, thread_id: input.thread_id, name: input.name, managed: [], created_at: now.toISOString() };
      applySetup(coordinator, input.settings ?? {}, input, now);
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
      const entry: InboxCoordinatorThread = { thread_id: input.thread_id, how: input.how, from_message_id: input.from_message_id, ...(input.machine ? { machine: input.machine } : {}), added_at: now.toISOString() };
      // Re-adoption supersedes that thread's old Done entry. A later release must not resurrect it.
      coordinator.managed = coordinator.managed.filter((m) => m.thread_id !== input.thread_id || !m.done_at);
      coordinator.managed.push(entry);
      save();
      return { ...entry };
    },
    release: (id, threadId, now = new Date()) => letGo(id, threadId, "released_at", now),
    done: (id, threadId, now = new Date(), activityText) => letGo(id, threadId, "done_at", now, activityText),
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
    chat(threadId) {
      const c = load().find((one) => !one.ended_at && one.thread_id === threadId);
      return c ? { id: c.id, name: c.name } : null;
    },
    setName(id, name) {
      const c = live(id);
      c.name = name;
      save();
      return copy(c);
    },
    setInstructions(id, text, now = new Date()) {
      const c = live(id);
      applySetup(c, {}, { instructions: text }, now);
      save();
      return copy(c);
    },
    setSettings(id, patch, change = {}) {
      const c = live(id);
      applySetup(c, patch, change, new Date());
      save();
      return copy(c);
    },
    setFiles(id, { add = [], remove = [] }) {
      const c = live(id);
      const gone = new Set(remove);
      const removed = (c.files ?? []).filter((f) => gone.has(f.id));
      const files = [...(c.files ?? []).filter((f) => !gone.has(f.id)), ...add];
      if (files.length) c.files = files;
      else delete c.files;
      save();
      return { coordinator: copy(c), removed };
    },
    setTot(id, tot) {
      const c = live(id);
      if (tot === PICTURE_FACE_PICK && !c.picture) throw new InboxError("validation_error", "tot: it has no picture of its own; upload one.", { field: "tot" });
      if (tot) c.tot = tot;
      else delete c.tot;
      save();
      return copy(c);
    },
    setPicture(id, picture) {
      const c = live(id);
      if (picture) {
        c.picture = { type: picture.type, at: picture.at };
        c.tot = PICTURE_FACE_PICK;
      } else {
        delete c.picture;
        if (c.tot === PICTURE_FACE_PICK) delete c.tot;
      }
      save();
      return copy(c);
    },
    setHidden(id, what, hidden) {
      const c = live(id);
      const others = (c.hidden ?? []).filter((h) => h.kind !== what.kind || h.id !== what.id);
      // Newest last, as the panel lists them.
      c.hidden = hidden ? [...others, { kind: what.kind, id: what.id }] : others;
      if (!c.hidden.length) delete c.hidden;
      save();
      return copy(c);
    },
    clearLines(id, lines, now = new Date()) {
      const c = live(id);
      const cleared = withCleared(c.cleared, lines, now.toISOString(), c.summary);
      if (cleared.length) c.cleared = cleared;
      else delete c.cleared;
      save();
      return copy(c);
    },
    setQuiet(id, threadId, quiet, now = new Date()) {
      const entry = heldEntry(live(id), threadId);
      if (!entry) return null;
      if (!!entry.quiet_at !== quiet) {
        if (quiet) entry.quiet_at = now.toISOString();
        else delete entry.quiet_at;
        save();
      }
      return { ...entry };
    },
    setCorrected(id, threadId, corrected) {
      const entry = heldEntry(live(id), threadId);
      if (!entry) return null;
      if (corrected) entry.corrected = { ...corrected };
      else if (entry.corrected === undefined) return structuredClone(entry);
      else delete entry.corrected;
      save();
      return structuredClone(entry);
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
    setAsk(id, { details_at: _read, ...ask }, details, now = new Date(), from) {
      const c = live(id);
      const asks = c.asks ??= [];
      const current = asks.find((item) => item.key === ask.key);
      if (current) {
        if (current.message_id !== ask.message_id) throw new InboxError("validation_error", "This key already points to another message. Use a different key.");
        const threads = ask.threads ?? current.threads ?? [];
        const told = details !== undefined && keepDetails(id, ask.key, askDetailsText(details), now, from);
        // Given, each replaces what was there; undefined or none takes it away. Not given, it stays.
        const given = { ...current };
        if ("now" in ask) given.now = ask.now?.text === current.now?.text ? current.now : ask.now;
        if ("quote" in ask) given.quote = ask.quote;
        if ("links" in ask) given.links = ask.links?.length ? ask.links : undefined;
        if ("pictures" in ask) given.pictures = ask.pictures?.length ? ask.pictures : undefined;
        if ("answer" in ask) given.answer = ask.answer;
        const changed =
          (ask.result && (ask.result.text !== current.result?.text || ask.result.media.join() !== current.result.media.join())) ||
          given.now !== current.now || given.quote !== current.quote || JSON.stringify([given.links, given.pictures, given.answer]) !== JSON.stringify([current.links, current.pictures, current.answer]);
        if (!changed && current.name === ask.name && current.state === ask.state && threads.join() === (current.threads ?? []).join()) {
          if (told) tell();
          return askOf(id, current);
        }
        if (ask.result) current.result = ask.result;
        for (const field of ["now", "quote", "links", "pictures", "answer"] as const) {
          if (given[field] === undefined) delete current[field];
          else Object.assign(current, { [field]: structuredClone(given[field]) });
        }
        // Reopened: what it came to no longer holds (a completion by mistake).
        if (!ask.result && current.state === "complete" && ask.state !== "complete") delete current.result;
        if (ask.state === "complete" && current.state !== "complete") {
          current.completed_at = now.toISOString();
          delete current.paused;
        } else if (ask.state !== "complete") delete current.completed_at;
        current.name = ask.name;
        current.state = ask.state;
        if (threads.length) current.threads = [...threads];
        else delete current.threads;
        save();
        return askOf(id, current);
      }
      const { threads, now: stands, quote, links, pictures, answer, ...rest } = ask;
      const added = { ...rest, ...(answer ? { answer: { ...answer } } : {}), ...(stands ? { now: stands } : {}), ...(quote ? { quote } : {}), ...(links?.length ? { links: structuredClone(links) } : {}), ...(pictures?.length ? { pictures: structuredClone(pictures) } : {}), ...(threads?.length ? { threads: [...threads] } : {}), ...(rest.state === "complete" ? { completed_at: now.toISOString() } : {}) };
      asks.push(added);
      // None given: what an ask once removed under this key left behind is not this one's.
      keepDetails(id, ask.key, askDetailsText(details), now, from);
      save();
      return askOf(id, added);
    },
    askDetails(id, keys) {
      const mine = loadDetails().get(id);
      return Object.fromEntries(keys.flatMap((key) => (mine?.has(key) ? [[key, { ...mine.get(key)! }]] : [])));
    },
    removeAsk(id, key) {
      const c = live(id);
      const at = c.asks?.findIndex((item) => item.key === key) ?? -1;
      if (at < 0) return null;
      const [removed] = c.asks!.splice(at, 1);
      if (!c.asks!.length) delete c.asks;
      // A later goal under the same key is a new one: it shows.
      if (c.hidden) c.hidden = c.hidden.filter((h) => h.kind !== "ask" || h.id !== key);
      keepDetails(id, key, null, new Date());
      save();
      return { ...removed! };
    },
    setReview(id, items, instead, choice, now = new Date()) {
      const c = live(id);
      const rest = (c.review ?? []).filter((r) => !instead.has(r.version) && !items.some((i) => i.version === r.version));
      const added = choice ? items.map(({ item, version }) => ({ item, version, ...choice, at: now.toISOString() })) : [];
      const review = boundedReview([...rest, ...added], now.toISOString(), (thread) => c.managed.some((m) => m.thread_id === thread && !m.released_at));
      if (review.length) c.review = review;
      else delete c.review;
      save();
    },
    keepAsk(id, key, keep) {
      const item = live(id).asks?.find((one) => one.key === key);
      if (!item) return null;
      item.kept = goalKeptWith(item.kept, keep);
      save();
      return askOf(id, item);
    },
    pauseAsk(id, key, why, now = new Date()) {
      const c = live(id);
      const ask = c.asks?.find((a) => a.key === key);
      if (!ask) return null;
      if (why === null) {
        if (!ask.paused) return askOf(id, ask);
        delete ask.paused;
      } else ask.paused = { why, at: now.toISOString() };
      save();
      return askOf(id, ask);
    },
    foldAsk(id, fromKey, intoKey, block, now = new Date(), sources = []) {
      const c = live(id);
      const asks = c.asks ?? [];
      const from = asks.find((a) => a.key === fromKey);
      const into = asks.find((a) => a.key === intoKey);
      if (!from || !into || from === into) return null;
      const kept = loadDetails().get(id);
      const { details_at: _read, ...goal } = structuredClone(from);
      const own = kept?.get(intoKey)?.text ?? null;
      const added = askDetailsText(block) ?? "";
      const own_links = new Set((into.links ?? []).map(goalLinkKey));
      const links = (from.links ?? []).filter((link) => !own_links.has(goalLinkKey(link)));
      if (links.length) into.links = [...(into.links ?? []), ...structuredClone(links)];
      const fold = { goal, details: kept?.get(fromKey)?.text ?? null, threads: [...(into.threads ?? [])], own_details: own, at: now.toISOString(), index: asks.indexOf(from), after: asks[asks.indexOf(from) - 1]?.key ?? null, block: added, ...(links.length ? { links: links.map(goalLinkKey) } : {}) };
      const threads = [...new Set([...(into.threads ?? []), ...(from.threads ?? [])])];
      if (threads.length) into.threads = threads;
      // Every fold stays undoable: no limit drops an old one (ops, 2026-12-16: no silent limits).
      into.folded = [...(into.folded ?? []), fold];
      asks.splice(asks.indexOf(from), 1);
      keepDetails(id, intoKey, [own, added].filter(Boolean).join("\n\n") || null, now, sources);
      keepDetails(id, fromKey, null, now);
      save();
      return askOf(id, into);
    },
    unfoldAsk(id, key, now = new Date()) {
      const c = live(id);
      const into = c.asks?.find((a) => a.key === key);
      const fold = into?.folded?.at(-1);
      if (!into || !fold) return null;
      into.folded!.pop();
      if (!into.folded!.length) delete into.folded;
      // Only what the fold added goes: the threads that came with the folded goal and its block in the description. A
      // thread or words added after the fold stay (ops, 2026-12-16: undoing must never lose what changed since).
      const came = (fold.goal.threads ?? []).filter((t) => !fold.threads.includes(t));
      const threads = (into.threads ?? []).filter((t) => !came.includes(t));
      if (threads.length) into.threads = threads;
      else delete into.threads;
      const links = (into.links ?? []).filter((link) => !fold.links?.includes(goalLinkKey(link)));
      if (links.length) into.links = links;
      else delete into.links;
      const back = structuredClone(fold.goal);
      // Back after the goal it followed, wherever that is now; first if it was first; by number only when that goal is gone.
      const list = c.asks!;
      const neighbour = fold.after ? list.findIndex((a) => a.key === fold.after) : -1;
      const at = fold.after === null ? 0 : neighbour >= 0 ? neighbour + 1 : Math.min(fold.index ?? list.length, list.length);
      list.splice(at, 0, back);
      // The fold's block comes out wherever it now stands; a description rewritten since, without it, stays as it is.
      const kept = loadDetails().get(id)?.get(key);
      const text = kept?.text;
      const named = (words: string | null) => (kept?.from ?? []).filter((source: InboxCoordinatorAskSource) => words?.includes(source.message_id));
      if (text && fold.block && text.includes(fold.block)) {
        const left = (text.includes(`\n\n${fold.block}`) ? text.replace(`\n\n${fold.block}`, "") : text.replace(fold.block, "")).trim();
        keepDetails(id, key, left || null, now, named(left));
      }
      keepDetails(id, back.key, fold.details, now, named(fold.details));
      save();
      return { into: askOf(id, into), back: askOf(id, back) };
    },
    nameAsks(id, named, now = new Date()) {
      const c = live(id);
      let changed = false;
      for (const one of named) {
        const item = c.asks?.find((a) => a.key === one.key);
        if (!item) continue;
        item.named = { fact: one.fact, times: item.named?.fact === one.fact ? item.named.times + 1 : 1, at: now.toISOString() };
        changed = true;
      }
      if (changed) save();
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
    passUp(id, threadId, items, now = new Date()) {
      const entry = heldEntry(live(id), threadId);
      if (!entry) return null;
      const at = now.toISOString();
      const list = entry.passed_up ?? [];
      const added: InboxCoordinatorPassedUp[] = [];
      const already: InboxCoordinatorPassedUp[] = [];
      let moved = false;
      for (const input of items) {
        const there = list.find((p) => p.id === input.id);
        if (there) {
          if (input.as && there.as !== input.as) {
            Object.assign(there, { as: input.as, from_message_id: input.from_message_id ?? there.from_message_id });
            moved = true;
          }
          already.push({ ...there });
          continue;
        }
        const item = passedUpOf({ ...input, at });
        if (!item) continue;
        list.push(item);
        added.push({ ...item });
      }
      if (added.length || moved) {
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
    asItself: (run) => actors.exit(run),
    async actAs(id, by, run) {
      const acting = { on: id as string | null, by: cleanLine(by, COORDINATOR_ACTOR_MAX) ?? "Another agent", logged: 0 };
      try {
        return { result: await actors.run(acting, run), logged: acting.logged };
      } finally {
        acting.on = null;
      }
    },
    log(id, input, now = new Date()) {
      const c = live(id);
      const line = appendActivity(c, input, now.toISOString());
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
    open(id, what, name, now = new Date()) {
      const c = live(id);
      const opened = openedOf({ what, name, at: now.toISOString() });
      if (!opened) throw new InboxError("validation_error", "open: a thread, a file or a path, and its name.", { field: "open" });
      c.opened = opened;
      save();
      return { ...opened, what: { ...opened.what } };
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
    setFolders(id, folders) {
      const c = find(id);
      if (!c || c.ended_at || JSON.stringify(c.folders) === JSON.stringify(folders)) return;
      c.folders = [...folders];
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
      c.reminders = [...(c.reminders ?? []), reminder];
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

/** A list read needs the current owners, even after a handoff or a store reload.
 * Ownership without a live-session predicate depends only on the thread's messages. */
export function coordinatorOwners(coordinators: Pick<InboxCoordinatorStore, "agentThreads">, store: Pick<InboxStore, "threadVersion" | "threadOwner">) {
  const owners = new Map<string, { version: string; session?: string }>();
  let previous: ReadonlySet<string> | undefined;
  return () => {
    const threads = coordinators.agentThreads();
    if (threads !== previous) {
      for (const id of owners.keys()) if (!threads.has(id)) owners.delete(id);
      previous = threads;
    }
    const sessions = new Set<string>();
    for (const id of threads) {
      const version = store.threadVersion(id);
      let held = owners.get(id);
      if (held?.version !== version) {
        held = { version, session: store.threadOwner(id)?.session };
        owners.set(id, held);
      }
      if (held.session) sessions.add(held.session);
    }
    return { sessions, threads, sessionOf: (id: string) => owners.get(id)?.session };
  };
}

/** The incoming launch is still a separate agent until it accepts the handover.
 * Starting or cancelling it changes the chat log without changing the coordinator record. */
export function pendingCoordinatorLaunch(store: Pick<InboxStore, "coordinatorSwitchWaiting">, threadId: string) {
  const note = store.coordinatorSwitchWaiting(threadId);
  return note?.launch && !note.launch.deleted_at ? { note, launch: note.launch } : null;
}

/**
 * Which agents a coordinator's panel draws, apart from the sidebar's budget. Two decisions: `keep` (the panel draws it)
 * stands on who owns the chats and the held threads, which is kept between reads; `apart` (it takes no sidebar slot)
 * also on every other thread the agent has, so it is worked out from this read's rows. Owning an ordinary thread still
 * wins for a worker. Undefined: no coordinator is live.
 */
export function coordinatorPanel(coordinators: Pick<InboxCoordinatorStore, "agentThreads" | "panelThreads">, store: Pick<InboxStore, "threadVersion" | "threadOwner" | "coordinatorSwitchWaiting">) {
  const heldOwners = coordinatorOwners(coordinators, store);
  return (rows: readonly InboxListRow[], self: string | null) => {
    const { chats, launches, held } = coordinators.panelThreads();
    if (!chats.size) return;
    const { sessions, threads, sessionOf } = heldOwners();
    const owners = new Set([...chats].flatMap((id) => sessionOf(id) ?? []));
    const index = workerSessions(rows, held, self);
    const chat = (agent: InboxAgent) =>
      owners.has(agent.session) || agent.continues?.some((s) => owners.has(s)) === true ||
      (!!agent.launch && launches.has(agent.launch.thread_id) && !pendingCoordinatorLaunch(store, agent.launch.thread_id));
    return {
      keep: (agent: InboxAgent) => sessions.has(agent.session) || agent.continues?.some((s) => sessions.has(s)) === true || (!!agent.launch && threads.has(agent.launch.thread_id)),
      apart: (agent: InboxAgent, listed: ReadonlySet<string>) => chat(agent) || workerOnly(agent, self, index, listed),
    };
  };
}

/** Resolve on the owning machine immediately before the Send, including a linked window's queued reply. */
export function coordinatorGoalReply(store: Pick<InboxCoordinatorStore, "list">, thread: string | undefined, key: unknown, words: unknown) {
  const chat = store.list().find(c => !c.ended_at && c.thread_id === thread);
  const ask = chat?.asks?.find(a => a.key === key);
  if (!chat || !ask || typeof words !== "string" || !words.trim()) {
    throw new InboxError("validation_error", "Choose a goal in this chat and write a reply.");
  }
  return { id: chat.id, ask };
}
