/**
 * The Inbox's watch over the threads each coordinator holds, its reminders and its waits (experimental switch
 * `coordinator`, docs/agent-guides/inbox-coordinator.md). Bun only (the Inbox). Keeping watch costs no tokens: the
 * Inbox reads what it already keeps (packages/shared/inbox/coordinator-watch.ts); no agent takes part in a look.
 *
 * Pace, from the last of the Inbox's own wakes of the coordinator (change notes and digests together). A thread that
 * now needs the person or failed goes in a change note (§3a), which also names any other news, a minute after it at the
 * latest (`COORDINATOR_SELF_GAP_MS`): on 2026-12-14 crashed workers waited out the 15 minutes unheard. What looks off
 * (an agent stopped, finished, reported and is idle, or went silent) goes 5 minutes after it (`COORDINATOR_CHECK_GAP_MS`),
 * in a digest (§3b). When only something else a digest shows changed, the digest waits `COORDINATOR_WATCH_GAP_MS`
 * (15 min, the plan's pace). Nothing changed: nothing goes. The last wake and the last digest are kept in the record
 * (`watched`), so an Inbox restart cannot wake it again inside the gap. Its own wakes (a reminder, a `wait` return)
 * share another clock: at most one a minute (v2 §E), so what comes due within the minute reaches it together.
 *
 * `wait`: a coordinator's waits read from one place per filter (its thread and events, or `--any`): one watch loop is
 * one filter, so each loop gets every event its filter matches once, oldest first, whatever other loops do: the events
 * one return held back (its `more`) and those between one return and the loop's next `wait` come with its next
 * returns. A filter's place is forgotten once no wait of it has been open for `COORDINATOR_WAIT_KEEP_MS` (2 min): a
 * loop that stopped does not hand old news to a later `wait`. What a wait returned is taken off the Inbox's own notes
 * and digests, and what a note told is taken off every filter's waits (v2 §E: nobody hears an event twice). A wait
 * whose caller went away is dropped at once; every open wait of a filter gets its event (one a gone caller left open
 * never starves the loop's next). A `wait` looks at once; a look within a second of the last, with no change since,
 * reuses its list model (`COORDINATOR_LOOK_REUSE_MS`). A pending wait is itself proof
 * its session lives: its waits end (`ended`, exit 3) only on a definite end (the coordinator ended, the switch off, its
 * chat's run stopped or its session ended), never on a failed turn, a gap in its presence or an agent missing from the
 * list. The Inbox shutting down ends them `interrupted` (exit 4): a watch loop runs them again.
 *
 * Quiet: nothing while the switch is off (no timer runs, nothing is written). While the coordinator's chat agent is
 * not live (its session ended, or the person stopped it) a note would start it again: only urgent news and due
 * reminders are written then, to wake it (`wake`, packages/shared/inbox/coordinator-wake.ts), never past the person's
 * own Stop; what cannot wake it is said to the window (`notRunning`); the rest waits until it runs. Nothing for a thread the person took over, a thread it
 * let go of or marked done, or once it ended. An adopted thread first read without a `told` is read silently; one it
 * started or sent counts as told "at work" (`COORDINATOR_TOLD_NEW`), so a failure before the first look is news. A look that throws is logged and the next goes on; a note that cannot be written waits for
 * the next gap; a note written whose `told` could not be saved is remembered here, so it is not told again.
 *
 * The recap (`recap`): under the newest of the person's own words in a coordinator's chat, its threads counted.
 */
import { isInboxActionReport, isInboxNote, type InboxRun } from "@plannotator/core/inbox-types";
import type { CoordinatorEvent, InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { coordinatorOfChat, isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_ASK_GRACE_MS, coordinatorAskCheck } from "@plannotator/shared/inbox/coordinator-asks";
import { ageWords, chatPersonOf, listLineOf, personOf, showOf, stateOf, type CoordinatorChatIn, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { COORDINATOR_OFF, COORDINATOR_TOLD_NEW, COORDINATOR_URGENT, coordinatorCrashed, coordinatorCrashRepeats, coordinatorDigestChange, coordinatorEndKey, coordinatorEventsSince, coordinatorMovedAt, coordinatorPersonReplied, coordinatorToldAfterWait, coordinatorToldOf, coordinatorToldStarted, coordinatorWatchNews, coordinatorWatchRead, coordinatorWatchThread, type CoordinatorEventHit } from "@plannotator/shared/inbox/coordinator-watch";
import { COORDINATOR_WATCH_NOTE_LINES, coordinatorAsksLine, coordinatorDigest, coordinatorDurationWords, coordinatorIsoSeconds, coordinatorRecap, coordinatorReminderLine, coordinatorWatchLine, coordinatorWatchNote, type CoordinatorDigestThread } from "@plannotator/shared/inbox/coordinator-watch-words";
import { coordinatorChatWake, coordinatorNotWokenWhy, coordinatorWakeStep, coordinatorWakeUrgent, type CoordinatorNotRunning } from "@plannotator/shared/inbox/coordinator-wake";
import type { CoordinatorTold, InboxCoordinatorStore } from "./inbox-coordinators";
import type { CoordinatorItem, CoordinatorItemInput, CoordinatorItemKind } from "@plannotator/shared/inbox/coordinator-items";
import { coordinatorItemSettled, coordinatorItemsOf } from "@plannotator/shared/inbox/coordinator-item-read";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";
import { coordinatorStartsOf } from "./inbox-coordinator-run";

export const COORDINATOR_WATCH_MS = 2 * 60_000;
export const COORDINATOR_WATCH_SETTLE_MS = 15_000;
export const COORDINATOR_WATCH_GAP_MS = 15 * 60_000;
/** News that looks off (an agent stopped, finished, reported and is idle, or went silent) goes at most this long after the last wake. */
export const COORDINATOR_CHECK_GAP_MS = 5 * 60_000;
/** Urgent news (it needs the person, it failed), reminders and waits: one wake a minute at most. */
export const COORDINATOR_SELF_GAP_MS = 60_000;
/**
 * How long after the Inbox started an agent's session may take to poll it again (its retries back off to a minute):
 * until then its run line reads stopped though it only rests, so no stop is told.
 */
export const COORDINATOR_RECONNECT_MS = 2 * 60_000;
/** A wait filter's read position is forgotten once none of its waits has been open for this long. */
export const COORDINATOR_WAIT_KEEP_MS = 2 * 60_000;
/** A look this soon after the last, with nothing changed since, reuses its list model: back-to-back waits build it once. */
export const COORDINATOR_LOOK_REUSE_MS = 1000;

/** `L`: what one look reads once and shares between a coordinator's threads and its chat (the Inbox's list model). */
export interface CoordinatorWatchDeps<L = unknown> {
  /** The experimental switch, read on every look. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** Each coordinator's own inbox: what its threads did is kept there, so nothing a note leaves out is lost. Absent: none is kept. */
  items?: CoordinatorItemStore;
  /** Read once per look (and per recap), handed to `threads` and `chatLive`. */
  look: () => L;
  /** The threads a coordinator holds live, read as its commands read them. */
  threads: (c: InboxCoordinator, look: L) => CoordinatorThreadIn[];
  /** A thread's newest launch's run line (`launch.threadRun`): null when the Inbox runs none there, or it is live and idle. */
  run: (threadId: string) => InboxRun | null;
  /** The launch record says the coordinator stopped the thread's agent (`stopped_by_coordinator_at`). Absent: never. */
  ownStop?: (threadId: string) => boolean;
  /** A thread on a linked computer: when this one heard of something dated `at` there (inbox-coordinator-linked.ts). Null: its own date. */
  heardAt?: (threadId: string, at: number) => number | null;
  /** The person took the thread over with a session of their own (`launch.rootRun(…).taken_over`). */
  takenOver: (threadId: string) => boolean;
  /** The session that owns a thread now (`store.threadOwner`). */
  owner: (threadId: string) => { host: string | null; session: string } | null;
  /** The chat's agent session is live and not stopped: a note would never start it again. */
  chatLive: (c: InboxCoordinator, look: L) => boolean;
  /**
   * The chat's agent session ended for good: its run stopped, or its agent's state is ended. Not a failed turn, a gap
   * in its presence or an agent missing from the list (a pending `wait` proves it lives). Absent: never.
   */
  chatEnded?: (c: InboxCoordinator, look: L) => boolean;
  /** The chat as the commands read it (the person's view). */
  chat: (c: InboxCoordinator) => CoordinatorChatIn;
  /**
   * When the person last sent in the chat (store.personLastSentAt), in ms, or null. A cheap read: the watch reads their
   * words (`personWords`) only when they wrote since its last check. Absent: never.
   */
  personWroteAt?: (c: InboxCoordinator) => number | null;
  /**
   * The person's own words in the chat (`isCoordinatorPersonWords`) written in (from, to] ms, oldest first
   * (store.coordinatorPersonWords): the asks check's only read of the chat, never the whole of it. Absent: none.
   */
  personWords?: (c: InboxCoordinator, from: number, to: number) => readonly string[];
  /** When a message of the chat was written, in ms, or null (store.messageWrittenAt): an open ask's age. Absent: unknown. */
  messageAt?: (c: InboxCoordinator, messageId: string) => number | null;
  /** Writes the note in the chat to its agent; false when it could not. */
  note: (c: InboxCoordinator, to: { host: string; session: string }, body: string) => boolean;
  /**
   * The chat's own run line (`launch.threadRun` of its chat), read only while its agent is not live: whether a wake may
   * start it again (coordinator-wake.ts). Absent: never woken, nothing said (its news waits, as before).
   */
  chatRun?: (c: InboxCoordinator) => InboxRun | null;
  /**
   * The chat's root carries a launch (the Inbox started its agent and can start it again). False: a session already
   * running or an agent's own thread: never woken by a note; ended with urgent news, it reads `agent_ended`, and its
   * news waits until the same session is live again. Absent: every chat reads as launched.
   */
  launched?: (c: InboxCoordinator) => boolean;
  /** A watch note to the chat's session still waits untaken (a wake that did not start it). Absent: never. */
  wakePending?: (c: InboxCoordinator, session: string) => boolean;
  /** What a coordinator's `notRunning` says changed: the windows read the record again. */
  onNotRunning?: () => void;
  /** Its setup page in words (coordinator-setup-words.ts), under the recap. Absent: the recap alone. */
  setup?: (c: InboxCoordinator) => string;
  log: (line: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** The time a digest names ("09:15"; with its date when that is not `today`'s). */
  clock?: (ms: number, today: number) => string;
}

export type CoordinatorWaitResult =
  | { event: CoordinatorEvent; thread: string; name: string; detail: string; at: string; more: number }
  | { event: "timeout"; waited: string }
  | { ended: true }
  /** The Inbox is shutting down (an update, a restart): run the same wait again. */
  | { interrupted: true };

export interface CoordinatorWatch {
  /** Something changed in the store, a run line or the switch: look again soon. */
  changed(): void;
  /** Look now; answers how many notes it wrote. */
  check(): number;
  /** The recap for a message the person wrote, or null (not a coordinator's chat, not the newest of their words, the switch off). */
  recap(message: { id: string; thread_id: string; author: { kind: string }; ack_of?: string | null; action_report?: readonly string[] | null; coordinator_note?: unknown }): string | null;
  /**
   * `wait`: resolves on its filter's oldest event not yet its (what its loop's last return held back first), on its
   * timeout, once the coordinator or its chat's session ended for good, when newer waits push it out, or `interrupted`
   * when the Inbox shuts down. `signal`: its request; once aborted, the wait is dropped.
   */
  wait(coordinatorId: string, filter: { thread: string | null; on: readonly CoordinatorEvent[] | null }, timeoutMs: number, signal?: AbortSignal): Promise<CoordinatorWaitResult>;
  /** Its session is not running and urgent news waits that it was not (or could not be) woken for; null otherwise. */
  notRunning(coordinatorId: string): CoordinatorNotRunning | null;
  /**
   * The person's Restart (the window's route): its news goes now, whatever the pace or their earlier Stop (their press
   * is their choice), or a digest when it has none; the note starts its session again. False: the switch is off, it
   * is not a live coordinator, its chat has no session to write to, or the note could not be written.
   */
  restart(coordinatorId: string): boolean;
  /** Its session was started another way (the person's Try again of a failed start): nothing to warn of, and a new count of wakes. */
  started(coordinatorId: string): void;
  /**
   * A thread's agent began starting, by any path (the launch engine's `onStart`: the run line's Try again, a reply's
   * respawn, a first start): when it is a coordinator's chat, its "not running" goes at once, not at the next look,
   * which says it again if the start fails. Its count of wakes stays: the watch's own wakes start it this way too.
   * When a coordinator holds the thread, a crash told before is over: the next one is news.
   */
  agentStarted(threadId: string): void;
  /** Its session ran a command now, one that only reads too: it takes its wakes (`COORDINATOR_WAKE_CAP` is for one that does not). */
  acted(coordinatorId: string): void;
  /** Its chat went to another agent (inbox-coordinator-switch.ts): the former one's waits end (`wait` exits 3) and what each had read is forgotten, so the new agent's start fresh. */
  switched(coordinatorId: string): void;
  close(): void;
}

type WaitFilter = { thread: string | null; on: readonly CoordinatorEvent[] | null };
/** A thread's events after `since` in this look (`coordinatorEventsSince` with its run, own stop and first-seen end). */
type EventsOf = (t: CoordinatorThreadIn, since: number, quietMs?: number) => CoordinatorEventHit[];

interface Waiter {
  c: string;
  filter: WaitFilter;
  /** Its filter's place (`filterKey`). */
  key: string;
  timer: unknown;
  resolve: (result: CoordinatorWaitResult) => void;
  signal?: AbortSignal;
}

/** Per coordinator and wait filter, where its waits read from. */
interface WaitPlace {
  filter: WaitFilter;
  /** Events after this (ms) that it has not returned are its to return. */
  from: number;
  /** Events after `from` it returned, or a note told (`thread event at` → at): never returned again. */
  returned: Map<string, number>;
  /** When its last wait ended; null while one is open. */
  idle: number | null;
}

/** One line of news in a look. `urgent`: a live coordinator's at-once note; `wake`: starts one whose session ended. */
type News = { thread_id: string; line: string; /** Its place in a note: a question first, then a failure, then the rest. */ rank: number; urgent: boolean; wake: boolean; /** How long after the last wake it goes. */ gap: number; /** A crash with nothing done since the last one told. */ repeat: boolean; told: CoordinatorTold; events: CoordinatorEvent[] };
/** An asks check's window of the person's messages, (from, to] at the look's time `at`, and those in it no ask points at. */
interface AskWindow {
  at: number;
  from: number;
  to: number;
  unlogged: string[];
}

/** What one look of a coordinator read, for its note, its digest or its wake. */
interface LookParts {
  threads: CoordinatorThreadIn[];
  news: News[];
  due: { id: string; line: string }[];
  changes: Map<string, string>;
  wases: Map<string, CoordinatorThreadIn["entry"]["told"]>;
  readOf: (t: CoordinatorThreadIn) => ReturnType<typeof coordinatorWatchRead>;
  eventsOf: EventsOf;
}
/**
 * A note's lines: what waits on the person first, then what failed, then the rest, each in the order read. A note shows
 * at most `COORDINATOR_WATCH_NOTE_LINES`, so with many threads a question is never left to "And N more".
 */
const NOTE_RANK: Partial<Record<string, number>> = { needs_person: 0, failed: 1 };
const inOrder = (news: readonly News[]) => news.map((n, i) => ({ n, i })).sort((a, b) => a.n.rank - b.n.rank || a.i - b.i).map(({ n }) => n);
const noteLines = (news: readonly News[]) => inOrder(news).map((n) => n.line);
/** The threads of the lines a note has room for. */
const shownIn = (news: readonly News[]) => inOrder(news).slice(0, COORDINATOR_WATCH_NOTE_LINES).map((n) => n.thread_id);
/** The held threads whose news wakes an ended coordinator. */
const urgentThreads = (news: readonly News[]) => [...new Set(news.filter((n) => n.wake).map((n) => n.thread_id))];

/** All that wakes it is workers that crash each time they are started again. */
const onlyRepeats = (news: readonly News[], due: number) => due === 0 && news.some((n) => n.wake) && news.every((n) => !n.wake || n.repeat);

/** One watch loop is one filter: its thread and events, or every event. */
const filterKey = (f: WaitFilter) => (f.thread ? `${f.thread} ${[...(f.on ?? [])].sort().join(",")}` : f.on ? `* ${[...f.on].sort().join(",")}` : "*");
const matches = (f: WaitFilter, thread: string, hit: CoordinatorEventHit) => (!f.thread || f.thread === thread) && (f.on ? f.on.includes(hit.event) : hit.event !== "quiet");
/** The events a note's line tells, by the state it names (`replied`: the person's words). */
const NOTE_EVENTS: Record<string, CoordinatorEvent> = { needs_person: "asked", failed: "failed", stopped: "stopped", finished: "finished", replied: "person_wrote" };

/** The items one line of a note or a digest shows, by the state it names. */
const SHOWN_ITEMS: Partial<Record<string, readonly CoordinatorItemKind[]>> = { needs_person: ["question", "blocked"], failed: ["failed"], stopped: ["stopped"], finished: ["finished", "merged"], reported: ["report"], silent: ["silent"], stale: ["stale"] };
const EVENT_ITEMS: Partial<Record<CoordinatorEvent, readonly CoordinatorItemKind[]>> = { asked: ["question", "blocked"], answered: ["answered"], person_wrote: ["person"], pr_opened: ["opened"], pr_merged: ["merged"], checks_done: ["checks", "passing"], failed: ["failed"], stopped: ["stopped"], finished: ["finished", "merged"] };

const pad = (n: number) => String(n).padStart(2, "0");
/** "09:15" today, else "2026-12-03 09:15" (local time). */
export const coordinatorSinceWords = (ms: number, today: number) => {
  const d = new Date(ms);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date(today).toDateString() ? time : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
};
const firstSentence = (text: string | undefined) => (text ? (text.match(/^.*?[.?!](?=\s|$)/)?.[0] ?? text) : null);
const eventId = (thread: string, hit: CoordinatorEventHit) => `${thread} ${hit.event} ${hit.at}`;

export function createCoordinatorWatch<L>(deps: CoordinatorWatchDeps<L>): CoordinatorWatch {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const clock = deps.clock ?? coordinatorSinceWords;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const handle = setTimeout(fn, ms);
      (handle as { unref?: () => void }).unref?.();
      return handle;
    });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  /** Per coordinator: where the asks line reads the person's messages from (the end of the last window told, or found all logged). */
  const asksTold = new Map<string, number>();
  /** The last asks check of each coordinator record a look read (`askCheckOf`), with the look's time and window start. */
  const askChecks = new WeakMap<InboxCoordinator, AskWindow>();
  /** Per coordinator: its last Inbox wake and its last digest (also in the record, `watched`), its last self-wake, where each of its wait filters reads from. */
  const lastWake = new Map<string, number>();
  const lastDigest = new Map<string, number>();
  const lastSelf = new Map<string, number>();
  const places = new Map<string, Map<string, WaitPlace>>();
  const waiters = new Set<Waiter>();
  /** What the watch told per coordinator and thread, kept here too: a `told` the record could not save is not told again. */
  const toldHere = new Map<string, Map<string, { told: NonNullable<CoordinatorThreadIn["entry"]["told"]>; at: number }>>();
  /** When the watch first saw a thread's current stop, finish or failure, kept here too (the record's `told.ended` may not save). */
  const endsHere = new Map<string, Map<string, { key: string; at: string }>>();
  /** Per coordinator, what the window is told while its session is not running (`notRunning`); absent: nothing. */
  const notRunningOf = new Map<string, CoordinatorNotRunning>();
  const setNotRunning = (id: string, value: CoordinatorNotRunning | null) => {
    const was = notRunningOf.get(id) ?? null;
    if (JSON.stringify(was) === JSON.stringify(value)) return;
    if (value) notRunningOf.set(id, value);
    else notRunningOf.delete(id);
    deps.onNotRunning?.();
  };
  /** The Inbox's last wake of its ended session, from the record. */
  const wokeOf = (c: InboxCoordinator) => c.watched?.woke ?? null;
  /** When its session last ran a command, one that only reads too (`acted`; those the record keeps are read there). */
  const actedHere = new Map<string, number>();
  /** When its session last did something itself: a command, or its own words in its chat (not a failed turn's note). */
  const actedAt = (c: InboxCoordinator, chat: CoordinatorChatIn): number =>
    Math.max(
      actedHere.get(c.id) ?? 0,
      ...[c.activity?.at(-1)?.at, c.summary?.at, c.pass?.started_at, c.pass?.ended_at, [...(chat.thread?.messages ?? [])].reverse().find((m) => m.author.kind === "agent" && !m.launch_note)?.created_at].map((at) => Date.parse(at ?? "") || 0),
    );
  /**
   * Its wakes in a row that each ended again (`COORDINATOR_WAKE_CAP`); none once the person wrote in its chat since the
   * first, or once its session did something since: it takes its wakes, and the cap is for one that cannot.
   * `repeats`: all it would hear is workers that crash each time they are started again (`coordinatorCrashRepeats`):
   * starting them again is not work done, so the cap ends that round too. The count also ends once it kept running
   * for `COORDINATOR_WATCH_GAP_MS` (`runningSince`).
   */
  const streakOf = (c: InboxCoordinator, repeats: boolean): number => {
    const streak = c.watched?.streak;
    if (!streak) return 0;
    const chat = deps.chat(c);
    const wrote = chatPersonOf(chat).last_wrote;
    if (wrote && Date.parse(wrote) > Date.parse(streak.since)) return 0;
    return !repeats && actedAt(c, chat) > Date.parse(streak.since) ? 0 : streak.count;
  };
  /** The last list model built and when. A look within `COORDINATOR_LOOK_REUSE_MS` of it with no change since reads it again. */
  let lastLook: { at: number; look: L } | null = null;
  const lookNow = (at: number): L => {
    if (lastLook && at >= lastLook.at && at - lastLook.at < COORDINATOR_LOOK_REUSE_MS) return lastLook.look;
    lastLook = { at, look: deps.look() };
    return lastLook.look;
  };
  /** Since when each look saw its session running (in memory: an Inbox restart counts anew). */
  const runningSince = new Map<string, number>();
  let soon: unknown = null;
  let soonAt = Number.POSITIVE_INFINITY;
  let tick: unknown = null;
  let closed = false;

  /** Its filter's place, unless no wait of it has been open for `COORDINATOR_WAIT_KEEP_MS`: then a new one from `at`. */
  const placeOf = (c: string, filter: WaitFilter, at: number) => {
    const mine = places.get(c) ?? new Map<string, WaitPlace>();
    places.set(c, mine);
    const key = filterKey(filter);
    let p = mine.get(key);
    if (!p || (p.idle !== null && at - p.idle > COORDINATOR_WAIT_KEEP_MS)) mine.set(key, (p = { filter, from: at, returned: new Map(), idle: null }));
    return p;
  };
  /** Moves a place's floor up to `to`; what it returned at or before it is no longer kept. */
  const raise = (p: WaitPlace, to: number) => {
    if (to <= p.from) return;
    p.from = to;
    for (const [id, at] of p.returned) if (at <= to) p.returned.delete(id);
  };
  const kept = (c: InboxCoordinator, ms: number | undefined, field: "wake_at" | "digest_at") => ms ?? (Date.parse(c.watched?.[field] ?? "") || undefined);

  /** Agents' words at or before this are no report (`watched.reports_from`), kept here too. */
  const reportsHere = new Map<string, number>();
  /**
   * Set at the first look of a build that tells reports: its making for a new coordinator; that look for one whose
   * threads an earlier build already watched, so an update tells no report written before it.
   */
  const reportsFrom = (c: InboxCoordinator, at: number): number => {
    const known = reportsHere.get(c.id) ?? (Date.parse(c.watched?.reports_from ?? "") || undefined);
    if (known !== undefined) return known;
    const from = c.managed.some((m) => m.told) ? at : Date.parse(c.created_at) || at;
    reportsHere.set(c.id, from);
    setWatched(c, { reports_from: new Date(from).toISOString() });
    return from;
  };

  /** What the watch last told of `t`: the record's, or the one kept here when that is newer (the record could not save it). */
  const wasOf = (c: InboxCoordinator, t: CoordinatorThreadIn) => {
    const was = t.entry.told ?? null;
    const here = toldHere.get(c.id)?.get(t.entry.thread_id);
    if (here && here.at >= Date.parse(t.entry.added_at) && (!was || here.at >= Date.parse(was.at))) return here.told;
    // A thread it started or sent, never looked at: what went wrong there since is news (an adopted one is read silently).
    return was ?? (t.entry.how === "adopted" ? null : COORDINATOR_TOLD_NEW);
  };
  const setTold = (c: InboxCoordinator, told: readonly CoordinatorTold[], at: number) => {
    if (told.length === 0) return;
    const mine = toldHere.get(c.id) ?? new Map();
    toldHere.set(c.id, mine);
    for (const one of told) mine.set(one.thread_id, { told: { ...one, person: one.person ?? undefined, at: new Date(at).toISOString() }, at });
    try {
      deps.coordinators.setTold(c.id, told, new Date(at));
    } catch (error) {
      deps.log(`[coordinator watch] what was told to ${c.id} could not be saved; kept until the Inbox restarts: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const setWatched = (c: InboxCoordinator, watched: Parameters<InboxCoordinatorStore["setWatched"]>[1]) => {
    try {
      deps.coordinators.setWatched(c.id, watched);
    } catch (error) {
      deps.log(`[coordinator watch] the watch's times for ${c.id} could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /** A held thread's agent started again: what was told of its crash is over, here and in the record. */
  const startedAgain = (id: string, threadId: string) => {
    endsHere.get(id)?.delete(threadId);
    const here = toldHere.get(id)?.get(threadId);
    const over = coordinatorToldStarted(here?.told);
    if (here && over) here.told = over;
    try {
      deps.coordinators.agentStarted(id, threadId);
    } catch (error) {
      deps.log(`[coordinator watch] that ${threadId}'s agent started again could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // Every store line asks whether to arm the watch. The managed threads change only
  // on a coordinator save. Time, chat activity and waiters are still checked each time.
  let snapshot: InboxCoordinator[] | undefined;
  const live = () => deps.coordinators.list().filter(isLiveCoordinator);
  /**
   * Where a check's window of the person's messages starts (`coordinatorAskCheck`): the last check, `COORDINATOR_ASK_GRACE_MS`
   * back as its end was, or later where a note already named them or a look found them all logged.
   */
  const asksFrom = (c: InboxCoordinator) =>
    Math.max((kept(c, lastDigest.get(c.id), "digest_at") ?? (Date.parse(c.created_at) || 0)) - COORDINATOR_ASK_GRACE_MS, asksTold.get(c.id) ?? Number.NEGATIVE_INFINITY, Date.parse(c.watched?.asks_to ?? "") || Number.NEGATIVE_INFINITY);
  /** The person wrote in the chat since its last check: their words may hold a request it has not logged. */
  const wroteSince = (c: InboxCoordinator) => (deps.personWroteAt?.(c) ?? Number.NEGATIVE_INFINITY) > asksFrom(c);
  const watched = (c: InboxCoordinator) => c.managed.some(isLiveEntry) || (c.reminders?.length ?? 0) > 0 || [...waiters].some((w) => w.c === c.id) || wroteSince(c);
  const isActive = () => !closed && deps.on() && (snapshot ??= live()).some(watched);

  const lookIn = (ms: number) => {
    if (closed) return;
    const at = now() + ms;
    if (soon !== null && soonAt <= at) return;
    if (soon !== null) clearTimer(soon);
    soonAt = at;
    soon = setTimer(() => {
      soon = null;
      soonAt = Number.POSITIVE_INFINITY;
      check();
    }, ms);
  };
  /** The tick runs only while the switch is on and something is watched. */
  const arm = () => {
    const active = isActive();
    if (active && tick === null) {
      tick = setTimer(() => {
        tick = null;
        check();
        arm();
      }, COORDINATOR_WATCH_MS);
    } else if (!active && tick !== null) {
      clearTimer(tick);
      tick = null;
    }
    return active;
  };

  /**
   * When the watch first saw `t`'s current stop, finish or failure (`read`), kept with `told` (`ended`), or `at` when this look
   * is the first; null in any other state. One stop or finish is one event, at one time.
   */
  const endOf = (c: InboxCoordinator, t: CoordinatorThreadIn, read: ReturnType<typeof coordinatorWatchRead>, at: number) => {
    const key = coordinatorEndKey(read);
    if (!key) return null;
    const kept = [wasOf(c, t)?.ended, endsHere.get(c.id)?.get(t.entry.thread_id)].find((e) => e?.key === key);
    return kept ?? { key, at: new Date(at).toISOString() };
  };
  const told = (c: InboxCoordinator, t: CoordinatorThreadIn, read: ReturnType<typeof coordinatorWatchRead>, was: CoordinatorThreadIn["entry"]["told"], at: number): CoordinatorTold => {
    const ended = endOf(c, t, read, at);
    return { thread_id: t.entry.thread_id, ...coordinatorToldOf(read, was, at), ...(ended ? { ended } : {}) };
  };

  const digestThread = (t: CoordinatorThreadIn, chat: CoordinatorChatIn, changed: string | null, at: number): CoordinatorDigestThread => {
    const line = listLineOf(t, at);
    const question = showOf(t, at).questions.at(-1);
    return {
      thread: coordinatorWatchThread(t),
      state: line.state,
      pr: line.pr,
      question: question ? { id: question.id, prompt: question.prompt, age: question.age, steps_since: question.since_asked.steps_done } : null,
      last_word: line.last_activity?.replace(/ ago$/, "") ?? null,
      line: line.line ? { text: line.line, age: line.line_age } : null,
      changed,
      wonder: firstSentence(personOf(t, chat, at).would_wonder[0]),
    };
  };

  /**
   * The check's window at `at`: the person's messages from `asksFrom` to `at` less the grace that no ask points at. Reads
   * their words in that window only when they wrote since (`wroteSince`), never the whole chat, so a look costs the same
   * however long the chat or big the Inbox; the open asks are dated only for a note that goes (`asksLineOf`).
   */
  const askCheckOf = (c: InboxCoordinator, at: number) => {
    const to = at - COORDINATOR_ASK_GRACE_MS;
    const from = asksFrom(c);
    // One read a look: its reminder and digest reuse the look's check while nothing was told in between.
    const kept = askChecks.get(c);
    if (kept && kept.at === at && kept.from === from) return kept;
    const words = to > from && wroteSince(c) ? (deps.personWords?.(c, from, to) ?? []) : [];
    const logged = new Set((c.asks ?? []).map((ask) => ask.message_id));
    const made = { at, from, to, unlogged: words.filter((id) => !logged.has(id)) };
    askChecks.set(c, made);
    return made;
  };
  /** The asks line of a note about to go: the check's messages with no ask, and the open asks dated by their messages (read only now). */
  const asksLineOf = (c: InboxCoordinator, asks: AskWindow) =>
    coordinatorAsksLine(coordinatorAskCheck({ words: asks.unlogged, asks: c.asks ?? [], askedAt: (id) => deps.messageAt?.(c, id) ?? null, at: asks.at }), ageWords);
  /** A note that carried the asks line was written: the messages it named are told, so the next check starts after them. */
  const toldAsks = (c: InboxCoordinator, asks: AskWindow) => {
    if (asks.unlogged.length > 0 && asks.to > asksFrom(c)) {
      asksTold.set(c.id, asks.to);
      // Kept with the record too, so an Inbox restart never names the same message twice.
      setWatched(c, { asks_to: new Date(asks.to).toISOString() });
    }
  };
  /** Due reminders' lines, then the asks line when there is one. */
  const reminderNote = (due: readonly { line: string }[], line: string | null) => [...due.map((d) => d.line), ...(line ? [line] : [])].join("\n");

  /** The reminders of `c` due now, each with what fired it; one on a thread it no longer holds says it was dropped. */
  const dueReminders = (c: InboxCoordinator, threads: CoordinatorThreadIn[], at: number, eventsOf: EventsOf) => {
    const due: { id: string; line: string }[] = [];
    for (const r of c.reminders ?? []) {
      if (r.kind === "at") {
        if (Date.parse(r.at ?? "") <= at) due.push({ id: r.id, line: coordinatorReminderLine({ id: r.id, note: r.note, hit: null, at: r.at ?? null }) });
        continue;
      }
      const t = threads.find((x) => x.entry.thread_id === r.thread_id);
      if (!t) {
        due.push({ id: r.id, line: coordinatorReminderLine({ id: r.id, note: r.note, hit: null, at: null, dropped: r.thread_id ?? "its thread" }) });
        continue;
      }
      const want = r.kind === "quiet" ? "quiet" : r.on;
      const hit = eventsOf(t, Date.parse(r.created_at), r.quiet_ms ?? 0).find((h) => h.event === want);
      if (hit) due.push({ id: r.id, line: coordinatorReminderLine({ id: r.id, note: r.note, hit: { thread: coordinatorWatchThread(t), detail: hit.detail }, at: null }) });
    }
    return due;
  };

  /** A filter's events not yet returned to it, up to this look, oldest first. */
  const pendingOf = (place: WaitPlace, threads: CoordinatorThreadIn[], at: number, eventsOf: EventsOf) => {
    const hits: { hit: CoordinatorEventHit; t: CoordinatorThreadIn }[] = [];
    for (const t of threads) {
      const id = t.entry.thread_id;
      if (place.filter.thread && place.filter.thread !== id) continue;
      for (const hit of eventsOf(t, place.from)) if (hit.at <= at && matches(place.filter, id, hit) && !place.returned.has(eventId(id, hit))) hits.push({ hit, t });
    }
    return hits.sort((a, b) => a.hit.at - b.hit.at);
  };

  /**
   * Each filter with a wait open gets its oldest event not yet its; one return a minute for all of them, so what comes
   * in that minute waits for the next return together. A filter is one loop, so every wait of it open gets that same
   * event: the newest (the loop's live call) and any older one a caller left behind, so none is starved.
   */
  const resolveWaits = (c: InboxCoordinator, threads: CoordinatorThreadIn[], at: number, eventsOf: EventsOf, readOf: (t: CoordinatorThreadIn) => ReturnType<typeof coordinatorWatchRead>) => {
    for (const w of [...waiters]) if (w.c === c.id && w.signal?.aborted) dropWait(w);
    const mine = places.get(c.id);
    const open = [...waiters].filter((x) => x.c === c.id);
    if (!mine || open.length === 0) return;
    const due: { place: WaitPlace; ws: Waiter[]; hits: ReturnType<typeof pendingOf> }[] = [];
    for (const [key, place] of mine) {
      const ws = open.filter((x) => x.key === key);
      if (ws.length === 0) continue;
      const hits = pendingOf(place, threads, at, eventsOf);
      // Nothing of its up to this look: later events are all it can still get.
      if (hits.length === 0) raise(place, at);
      else due.push({ place, ws, hits });
    }
    if (due.length === 0) return;
    const last = lastSelf.get(c.id);
    if (last !== undefined && at - last < COORDINATOR_SELF_GAP_MS) {
      // Held by the pace: each filter's events stay its own, for its next return.
      lookIn(COORDINATOR_SELF_GAP_MS - (at - last));
      return;
    }
    // The filter whose event is oldest returns now; the others in the minutes after.
    due.sort((a, b) => a.hits[0]!.hit.at - b.hits[0]!.hit.at);
    const { place, ws, hits } = due[0]!;
    if (due.length > 1) lookIn(COORDINATOR_SELF_GAP_MS);
    const first = hits[0]!;
    const thread = first.t.entry.thread_id;
    lastSelf.set(c.id, at);
    place.returned.set(eventId(thread, first.hit), first.hit.at);
    if (hits.length === 1) raise(place, at);
    // What it now heard from its wait is not told again in a note or a digest (v2 §E): exactly what was returned.
    const after = coordinatorToldAfterWait(readOf(first.t), wasOf(c, first.t), first.hit.event, at, first.hit.key);
    if (after) setTold(c, [{ thread_id: thread, ...after }], at);
    const kinds = EVENT_ITEMS[first.hit.event];
    if (deps.items && kinds) deps.items.mark(c.id, deps.items.find(c.id, { state: "new", thread }).filter((i) => kinds.includes(i.kind) && (first.hit.key ? i.key === first.hit.key : i.at === first.hit.at)).map((i) => i.n), "seen");
    const result = { event: first.hit.event, thread, name: coordinatorWatchThread(first.t).name, detail: first.hit.detail, at: coordinatorIsoSeconds(new Date(first.hit.at).toISOString()), more: hits.length - 1 };
    for (const w of ws) finishWait(w, result);
  };

  /** What a note told the coordinator (per thread, the events it covers, or all) is not returned by a wait after it. */
  const heard = (c: InboxCoordinator, threads: CoordinatorThreadIn[], told: Map<string, Set<CoordinatorEvent> | "all">, at: number, eventsOf: EventsOf) => {
    for (const place of places.get(c.id)?.values() ?? []) {
      for (const t of threads) {
        const id = t.entry.thread_id;
        const kinds = told.get(id);
        if (!kinds) continue;
        for (const hit of eventsOf(t, place.from)) if (hit.at <= at && (kinds === "all" || kinds.has(hit.event))) place.returned.set(eventId(id, hit), hit.at);
      }
    }
  };

  const finishWait = (w: Waiter, result: CoordinatorWaitResult) => {
    if (!waiters.delete(w)) return;
    clearTimer(w.timer);
    const place = places.get(w.c)?.get(w.key);
    if (place && ![...waiters].some((x) => x.c === w.c && x.key === w.key)) place.idle = now();
    w.resolve(result);
  };
  /** Its caller went away: gone at once, so it neither takes an event nor the minute's slot. */
  const dropWait = (w: Waiter) => finishWait(w, { ended: true });

  /**
   * Keeps what its threads did since the last look in its own inbox, whether or not a note goes, and closes the items
   * that settled themselves. A thread read silently (adopted, first seen) or watched before this build has its past kept
   * as already dealt with, a question that still waits as seen.
   */
  const keepItems = (c: InboxCoordinator, threads: readonly CoordinatorThreadIn[], at: number, readOf: (t: CoordinatorThreadIn) => ReturnType<typeof coordinatorWatchRead>, endAt: ReadonlyMap<string, number | undefined>) => {
    const items = deps.items;
    if (!items) return;
    const upgraded = !items.begun(c.id) && c.managed.some((m) => m.told);
    items.begin(c.id);
    const open = new Map<string, CoordinatorItem[]>();
    for (const item of items.find(c.id, { state: "open" })) open.set(item.thread, [...(open.get(item.thread) ?? []), item]);
    const held = new Set(c.managed.filter(isLiveEntry).map((m) => m.thread_id));
    const found: CoordinatorItemInput[] = [];
    const past = new Set<string>();
    const settled = [...open].filter(([id]) => !held.has(id)).flatMap(([, mine]) => mine.map((i) => i.n));
    for (const t of threads) {
      const id = t.entry.thread_id;
      const read = readOf(t);
      for (const item of open.get(id) ?? []) if (coordinatorItemSettled(item, t, read)) settled.push(item.n);
      if (deps.takenOver(id)) continue;
      if (upgraded || !wasOf(c, t)) past.add(id);
      found.push(...coordinatorItemsOf(t, { read, run: deps.run(id), now: at, endedAt: endAt.get(id), has: (kind, key) => items.has(c.id, id, kind, key), carried: (message) => items.carries(c.id, id, message) }));
    }
    items.add(c.id, found, (item) => (!past.has(item.thread) ? "new" : item.kind === "question" || item.kind === "blocked" ? "seen" : "handled"));
    items.mark(c.id, settled, "handled", at);
  };
  /** Marks the items a note's or a digest's lines showed: these threads', of the state each read as. */
  const shownItems = (c: InboxCoordinator, ids: readonly string[], threads: readonly CoordinatorThreadIn[], readOf: (t: CoordinatorThreadIn) => ReturnType<typeof coordinatorWatchRead>) => {
    if (!deps.items) return;
    const shown = new Set(ids);
    const ns: number[] = [];
    for (const t of threads) {
      if (!shown.has(t.entry.thread_id)) continue;
      const read = readOf(t);
      for (const item of deps.items.find(c.id, { state: "new", thread: t.entry.thread_id })) {
        // Only the question it quoted: an older one that waits too was not shown.
        if (item.kind === "person" ? item.key === read.person : SHOWN_ITEMS[read.state]?.includes(item.kind) && (read.state !== "needs_person" || item.key === read.key)) ns.push(item.n);
      }
    }
    deps.items.mark(c.id, ns, "seen");
    deps.items.read(c.id);
  };

  /** One coordinator's look; answers whether it wrote a note. */
  const lookAt = (c: InboxCoordinator, at: number, look: L, force = false): number => {
    const threads = deps.threads(c, look);
    const memo = <T>(fn: (id: string) => T) => {
      const seen = new Map<string, T>();
      return (id: string) => (seen.has(id) ? seen.get(id)! : (seen.set(id, fn(id)), seen.get(id)!));
    };
    const runOf = memo(deps.run);
    const ownStop = memo((id) => deps.ownStop?.(id) === true);
    const chatLive = deps.chatLive(c, look);
    const from = reportsFrom(c, at);
    // Its chat's session ended for good: its waits end too (`wait` exits 3), so a watch loop it left behind stops. A
    // failed turn, a gap in its presence or an agent missing from the list is not an end: a pending wait proves it lives.
    if (deps.chatEnded?.(c, look)) for (const w of [...waiters]) if (w.c === c.id) finishWait(w, { ended: true });
    const reads = new Map<string, ReturnType<typeof coordinatorWatchRead>>();
    const readOf = (t: CoordinatorThreadIn) => {
      const id = t.entry.thread_id;
      if (!reads.has(id)) reads.set(id, coordinatorWatchRead(t, runOf(id), at, ownStop(id), from));
      return reads.get(id)!;
    };
    // Just after the Inbox started, a stop (not the person's) is left for a later look; all else there goes on.
    const reconnect = startedAt + COORDINATOR_RECONNECT_MS - at;
    const held = new Set(reconnect > 0 ? threads.filter((t) => readOf(t).state === "stopped" && !runOf(t.entry.thread_id)?.stopped_by_person).map((t) => t.entry.thread_id) : []);
    if (held.size > 0) lookIn(reconnect);
    // A stop or finish is dated by when the watch first saw it (kept with `told`), so `--on stopped|finished` fire
    // after it and the same one is one event.
    const ended: { thread_id: string; ended: { key: string; at: string } }[] = [];
    const endAt = new Map<string, number | undefined>();
    for (const t of threads) {
      if (held.has(t.entry.thread_id)) continue;
      const end = endOf(c, t, readOf(t), at);
      endAt.set(t.entry.thread_id, end ? Date.parse(end.at) : undefined);
      if (end && wasOf(c, t)?.ended?.key !== end.key && endsHere.get(c.id)?.get(t.entry.thread_id)?.key !== end.key) ended.push({ thread_id: t.entry.thread_id, ended: end });
    }
    if (ended.length) {
      const mine = endsHere.get(c.id) ?? new Map();
      endsHere.set(c.id, mine);
      for (const one of ended) mine.set(one.thread_id, one.ended);
      try {
        deps.coordinators.setEnded(c.id, ended);
      } catch (error) {
        deps.log(`[coordinator watch] when ${c.id}'s threads ended could not be saved: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    try {
      keepItems(c, threads, at, readOf, endAt);
    } catch (error) {
      deps.log(`[coordinator watch] what ${c.id}'s threads did could not be kept in its inbox: ${error instanceof Error ? error.message : String(error)}`);
    }
    const datedEventsOf: EventsOf = (t, since, quietMs = 0) => coordinatorEventsSince(t, runOf(t.entry.thread_id), since, at, quietMs, ownStop(t.entry.thread_id), endAt.get(t.entry.thread_id), from).filter((hit) => hit.event !== "stopped" || !held.has(t.entry.thread_id));
    // One on a linked computer is dated by when it was heard of here; a stop or finish is already dated by this watch.
    const eventsOf: EventsOf = (t, since, quietMs = 0) => {
      if (!deps.heardAt || !t.entry.machine) return datedEventsOf(t, since, quietMs);
      const heardHere = (hit: CoordinatorEventHit) => hit.event !== "stopped" && hit.event !== "finished" && hit.event !== "quiet";
      const late = datedEventsOf(t, 0).filter(heardHere).map((hit) => ({ ...hit, at: deps.heardAt!(t.entry.thread_id, hit.at) ?? hit.at }));
      return [...late.filter((hit) => hit.at > since), ...datedEventsOf(t, since, quietMs).filter((hit) => !heardHere(hit))].sort((a, b) => a.at - b.at);
    };
    resolveWaits(c, threads, at, eventsOf, readOf);
    const to = deps.owner(c.thread_id);
    const seed: CoordinatorTold[] = [];
    const news: News[] = [];
    const changes = new Map<string, string>();
    const wases = new Map<string, CoordinatorThreadIn["entry"]["told"]>();
    for (const t of threads) {
      const id = t.entry.thread_id;
      const read = readOf(t);
      let was = wasOf(c, t);
      // Seen running after a crash told: that crash is over, whoever started it again (by hand in a terminal too).
      if (was && read.live && coordinatorCrashed(was.state)) {
        startedAgain(c.id, id);
        was = coordinatorToldStarted(was);
      }
      wases.set(id, was);
      if (held.has(id)) continue;
      // An adopted thread's first read, or a thread the person took over: read silently.
      if (!was || deps.takenOver(id)) {
        if (!was || was.seen !== read.fingerprint) seed.push(told(c, t, read, was, at));
        continue;
      }
      const thread = coordinatorWatchThread(t);
      const isNews = coordinatorWatchNews(read, was) && !!read.change;
      const lines = [...(isNews ? [{ line: coordinatorWatchLine(thread, read.change!), event: NOTE_EVENTS[read.state] }] : []), ...(coordinatorPersonReplied(read, was) ? [{ line: coordinatorWatchLine(thread, "replied"), event: NOTE_EVENTS.replied }] : [])];
      const events = lines.map((l) => l.event).filter((e): e is CoordinatorEvent => !!e);
      const fresh = coordinatorWatchNews(read, was);
      const repeat = fresh && coordinatorCrashRepeats(t, read, was);
      const gap = !fresh || repeat ? COORDINATOR_WATCH_GAP_MS : COORDINATOR_URGENT.has(read.state) ? COORDINATOR_SELF_GAP_MS : COORDINATOR_OFF.has(read.state) ? COORDINATOR_CHECK_GAP_MS : COORDINATOR_WATCH_GAP_MS;
      // `wake`: news that starts a coordinator whose session ended (coordinator-wake.ts), not only `urgent`'s at-once note.
      if (lines.length) news.push(...lines.map(({ line }, i) => ({ thread_id: id, line, rank: i === 0 && isNews ? (NOTE_RANK[read.state] ?? 2) : 2, urgent: fresh && COORDINATOR_URGENT.has(read.state), wake: fresh && coordinatorWakeUrgent(read.state, runOf(id)), gap, repeat, told: told(c, t, read, was, at), events })));
      // The first look at a thread it started, nothing wrong there: no change to tell.
      if (was === COORDINATOR_TOLD_NEW && lines.length === 0) {
        seed.push(told(c, t, read, null, at));
        continue;
      }
      const change = coordinatorDigestChange(read, was);
      if (change) changes.set(id, change);
    }
    setTold(c, seed, at);
    const target = to?.host ? { host: to.host, session: to.session } : null;
    const due = dueReminders(c, threads, at, eventsOf);
    // The person's words since the last check that no ask points at: a check goes for them alone (the person, 2026-12-15:
    // the coordinator should "get reminders if it needs them"). The chat is read only when they wrote since.
    const asked = wroteSince(c) ? askCheckOf(c, at) : null;
    if (asked && asked.unlogged.length === 0 && asked.to > asksFrom(c)) asksTold.set(c.id, asked.to);
    // Messages with no ask that no note has named yet: a reminder that carried them told them, so no digest goes for them.
    const asksOwed = () => !!asked && asked.unlogged.length > 0 && asked.to > asksFrom(c);
    const parts: LookParts = { threads, news, due, changes, wases, readOf, eventsOf };
    // The person's Restart: everything that waits goes now.
    if (force) return target ? wake(c, at, target, parts, true) : 0;
    if (!chatLive) {
      runningSince.delete(c.id);
      // Its session ended: urgent news starts it again (coordinator-wake.ts); anything else waits for it, as before.
      const run = deps.chatRun ? deps.chatRun(c) : null;
      const woke = wokeOf(c);
      const last = kept(c, lastWake.get(c.id), "wake_at");
      const streak = streakOf(c, onlyRepeats(news, due.length));
      // The pace of what waits, as while it runs (a due reminder: a minute); 15 minutes once a wake was followed by
      // another end, so one that keeps ending does not spend its wakes (`COORDINATOR_WAKE_CAP`) within minutes.
      const gap = streak > 0 ? COORDINATOR_WATCH_GAP_MS : due.length ? COORDINATOR_SELF_GAP_MS : Math.min(COORDINATOR_WATCH_GAP_MS, ...news.filter((n) => n.wake).map((n) => n.gap));
      const gapLeft = last === undefined ? 0 : Math.max(0, gap - (at - last));
      const step = coordinatorWakeStep({
        chat: deps.launched?.(c) === false ? "agent_ended" : deps.chatRun ? coordinatorChatWake(run) : "unknown",
        run,
        urgent: urgentThreads(news),
        due: due.length,
        woke,
        wokePending: !!woke && !!target && deps.wakePending?.(c, target.session) === true,
        gapLeft,
        target: !!target,
        waiting: [...waiters].some((w) => w.c === c.id),
        streak,
      });
      if (step.wake) return wake(c, at, target!, parts, false);
      setNotRunning(c.id, step.not_running);
      if (step.forget) setWatched(c, { woke: null });
      // The pace held it: the wake goes once the gap allows.
      if (!step.wake && step.later) lookIn(gapLeft);
      return 0;
    }
    setNotRunning(c.id, null);
    // Running again: its last wake is done with.
    if (wokeOf(c)) setWatched(c, { woke: null });
    // It kept running past the pace of its wakes: it does not keep ending, so the next end starts a new count. Not
    // while a worker crashes each time it is started again: that round goes on.
    if (news.some((n) => n.repeat)) runningSince.set(c.id, at);
    const since = runningSince.get(c.id) ?? at;
    runningSince.set(c.id, since);
    if (c.watched?.streak && at - since >= COORDINATOR_WATCH_GAP_MS) setWatched(c, { streak: null });
    if (!target) return 0;
    let written = 0;
    // Its reminders: their own clock, one wake a minute at most for all that are due.
    if (due.length) {
      const last = lastSelf.get(c.id);
      if (last !== undefined && at - last < COORDINATOR_SELF_GAP_MS) lookIn(COORDINATOR_SELF_GAP_MS - (at - last));
      else {
        lastSelf.set(c.id, at);
        const asks = askCheckOf(c, at);
        if (deps.note(c, target, reminderNote(due, asksLineOf(c, asks)))) {
          deps.coordinators.forgetReminders(c.id, due.map((d) => d.id));
          toldAsks(c, asks);
          written += 1;
        } else deps.log(`[coordinator watch] a reminder for ${c.id} could not be written; tried again in a minute`);
      }
    }
    if (news.length === 0 && changes.size === 0 && !asksOwed()) return written;
    const last = kept(c, lastWake.get(c.id), "wake_at");
    const gap = Math.min(COORDINATOR_WATCH_GAP_MS, ...news.map((n) => n.gap));
    // A digest shows every thread, so it waits for those not back yet.
    if (held.size > 0 && !news.some((n) => n.urgent)) return written;
    if (last !== undefined && at - last < gap) {
      lookIn(gap - (at - last));
      return written;
    }
    lastWake.set(c.id, at);
    setWatched(c, { wake_at: new Date(at).toISOString() });
    if (news.some((n) => n.urgent)) {
      if (!deps.note(c, target, coordinatorWatchNote(noteLines(news)))) {
        deps.log(`[coordinator watch] a note for ${c.id} could not be written; tried again in ${gap / 60_000} min`);
        return written;
      }
      const named = new Map(news.map((n) => [n.thread_id, n.told]));
      setTold(c, [...named.values()], at);
      shownItems(c, shownIn(news), threads, readOf);
      // What the note told, a wait does not return again (one held back by the pace included).
      heard(c, threads, new Map(news.map((n) => [n.thread_id, new Set(n.events)])), at, eventsOf);
      return written + 1;
    }
    return written + (digest(c, at, target, parts) ? 1 : 0);
  };

  /** The digest (§3b) of `c`'s threads, written to `target`; false when it could not be written. */
  const digest = (c: InboxCoordinator, at: number, target: { host: string; session: string }, { threads, changes, wases, readOf, eventsOf }: LookParts): boolean => {
    const chat = deps.chat(c);
    const lastHere = Date.parse(chatPersonOf(chat).last_here ?? "");
    const asks = askCheckOf(c, at);
    const body = coordinatorDigest({
      threads: threads.map((t) => digestThread(t, chat, changes.get(t.entry.thread_id) ?? null, at)),
      since: clock(kept(c, lastDigest.get(c.id), "digest_at") ?? (Date.parse(c.created_at) || at), at),
      last_here: Number.isFinite(lastHere) ? ageWords(at - lastHere) : null,
      // The changed threads that moved since the person was last in the chat.
      unseen: Number.isFinite(lastHere) ? threads.filter((t) => changes.has(t.entry.thread_id) && coordinatorMovedAt(t) > lastHere).length : 0,
      asks: asksLineOf(c, asks),
    });
    if (!deps.note(c, target, body)) {
      deps.log(`[coordinator watch] a digest for ${c.id} could not be written; tried again at its next time`);
      return false;
    }
    toldAsks(c, asks);
    lastDigest.set(c.id, at);
    setWatched(c, { digest_at: new Date(at).toISOString() });
    shownItems(c, threads.filter((t) => changes.has(t.entry.thread_id)).slice(0, COORDINATOR_WATCH_NOTE_LINES).map((t) => t.entry.thread_id), threads, readOf);
    const toldNow = threads.filter((t) => !deps.takenOver(t.entry.thread_id));
    setTold(c, toldNow.map((t) => told(c, t, readOf(t), wases.get(t.entry.thread_id) ?? null, at)), at);
    // A digest tells each changed thread whole: a wait does not return what happened there again.
    heard(c, threads, new Map([...changes.keys()].map((id) => [id, "all" as const])), at, eventsOf);
    return true;
  };

  /**
   * Writes what waits for a coordinator whose session is not running (coordinator-wake.ts): its news in one change note
   * (every line of it, as the at-once note does), then its due reminders. A note to a session that is not live starts
   * it again: the launch engine's respawn, as the person's reply does (`personPending` counts it). What it delivered is
   * `told`, so the same news never wakes it twice, and the wake is kept (`watched.woke`) until its session took it or
   * ran again. `forced` (the person's Restart): with nothing waiting, a digest goes, so the session has a note to start on.
   */
  const wake = (c: InboxCoordinator, at: number, target: { host: string; session: string }, parts: LookParts, forced: boolean): number => {
    const { threads, news, due, eventsOf, readOf } = parts;
    lastWake.set(c.id, at);
    setWatched(c, { wake_at: new Date(at).toISOString() });
    let written = 0;
    if (news.length) {
      if (deps.note(c, target, coordinatorWatchNote(noteLines(news)))) {
        setTold(c, [...new Map(news.map((n) => [n.thread_id, n.told])).values()], at);
        shownItems(c, shownIn(news), threads, readOf);
        heard(c, threads, new Map(news.map((n) => [n.thread_id, new Set(n.events)])), at, eventsOf);
        written += 1;
      } else deps.log(`[coordinator watch] the note to wake ${c.id} could not be written`);
    }
    if (due.length) {
      lastSelf.set(c.id, at);
      const asks = askCheckOf(c, at);
      if (deps.note(c, target, reminderNote(due, asksLineOf(c, asks)))) {
        deps.coordinators.forgetReminders(c.id, due.map((d) => d.id));
        toldAsks(c, asks);
        written += 1;
      } else deps.log(`[coordinator watch] the reminder to wake ${c.id} could not be written`);
    }
    if (forced && news.length === 0 && due.length === 0 && digest(c, at, target, parts)) written += 1;
    const urgent = urgentThreads(news);
    if (written > 0) {
      // The person's Restart starts a new count; the Inbox's own wake adds one (a fresh count once they wrote there).
      const count = forced ? 0 : streakOf(c, onlyRepeats(news, due.length));
      const streak = forced ? null : { count: count + 1, since: count > 0 ? c.watched!.streak!.since : new Date(at).toISOString() };
      setWatched(c, { woke: { at: new Date(at).toISOString(), threads: urgent, reminders: due.length }, streak });
      setNotRunning(c.id, null);
    } else {
      const run = deps.chatRun?.(c) ?? null;
      const why = coordinatorNotWokenWhy(run);
      setNotRunning(c.id, { why, threads: urgent.length, reminders: due.length, cause: why === "failed" || why === "cannot" ? (run?.cause ?? null) : null, agent: run?.agent ?? null });
    }
    return written;
  };

  function check(): number {
    if (closed) return 0;
    let written = 0;
    try {
      if (!deps.on()) {
        for (const w of [...waiters]) finishWait(w, { ended: true });
        for (const id of [...notRunningOf.keys()]) setNotRunning(id, null);
        arm();
        return 0;
      }
      const at = now();
      const coordinators = live();
      for (const w of [...waiters]) if (!coordinators.some((c) => c.id === w.c)) finishWait(w, { ended: true });
      // A filter none of whose waits has been open for a while is forgotten (a loop that stopped).
      for (const [c, mine] of places) {
        for (const [key, p] of mine) if (p.idle !== null && at - p.idle > COORDINATOR_WAIT_KEEP_MS) mine.delete(key);
        if (mine.size === 0) places.delete(c);
      }
      const watching = coordinators.filter(watched);
      // Ended, or holding nothing and owed nothing: nothing to wake it for.
      for (const id of [...notRunningOf.keys()]) if (!watching.some((c) => c.id === id)) setNotRunning(id, null);
      // The Inbox's list model, read once for every coordinator of this look.
      const look = watching.length ? lookNow(at) : (null as L);
      for (const c of watching) {
        try {
          written += lookAt(c, at, look);
        } catch (error) {
          deps.log(`[coordinator watch] a look at ${c.id} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      deps.log(`[coordinator watch] a look failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return written;
  }

  const unsubscribe = deps.coordinators.subscribe(() => {
    snapshot = undefined;
    if (!closed) arm();
  });
  // A look soon after the Inbox starts: news that came while it was down is told then.
  if (arm()) lookIn(COORDINATOR_WATCH_SETTLE_MS);

  return {
    changed() {
      lastLook = null;
      if (arm()) lookIn(COORDINATOR_WATCH_SETTLE_MS);
      else if (waiters.size > 0) check();
    },
    check,
    recap(message) {
      if (!deps.on()) return null;
      const c = coordinatorOfChat(deps.coordinators.list(), message.thread_id);
      if (!c) return null;
      if (message.author.kind !== "person" || message.ack_of || message.coordinator_note || isInboxNote(message as Parameters<typeof isInboxNote>[0]) || isInboxActionReport(message)) return null;
      // One recap per wake: only under the newest of the person's own words in the chat.
      const newest = [...(deps.chat(c).thread?.messages ?? [])].reverse().find((m) => m.author.kind === "person" && !isInboxNote(m) && !m.coordinator_note && !m.ack_of && !isInboxActionReport(m));
      if (newest && newest.id !== message.id) return null;
      const at = now();
      const recap = coordinatorRecap({ states: deps.threads(c, deps.look()).map((t) => stateOf(t, at)), started: coordinatorStartsOf(c), reminders: c.reminders?.length ?? 0 });
      const setup = deps.setup?.(c);
      return setup ? `${recap}\n\n${setup}` : recap;
    },
    wait(coordinatorId, filter, timeoutMs, signal) {
      return new Promise((resolve) => {
        if (closed) return resolve({ interrupted: true });
        if (!deps.on() || signal?.aborted) return resolve({ ended: true });
        const at = now();
        // Its filter's place: what its loop's last return held back, and what came since, come first; a new filter
        // (or one whose loop stopped a while ago) starts now.
        const place = placeOf(coordinatorId, filter, at);
        place.idle = null;
        const w: Waiter = { c: coordinatorId, filter, key: filterKey(filter), timer: null, resolve, signal };
        w.timer = setTimer(() => finishWait(w, { event: "timeout", waited: coordinatorDurationWords(timeoutMs) }), timeoutMs);
        signal?.addEventListener("abort", () => dropWait(w), { once: true });
        waiters.add(w);
        arm();
        lookIn(0);
      });
    },
    notRunning(coordinatorId) {
      return deps.on() ? (notRunningOf.get(coordinatorId) ?? null) : null;
    },
    started(coordinatorId) {
      if (closed) return;
      const c = live().find((x) => x.id === coordinatorId);
      if (c?.watched?.streak) setWatched(c, { streak: null });
      setNotRunning(coordinatorId, null);
    },
    acted(coordinatorId) {
      actedHere.set(coordinatorId, now());
    },
    agentStarted(threadId) {
      if (closed) return;
      const c = coordinatorOfChat(deps.coordinators.list(), threadId);
      if (c) setNotRunning(c.id, null);
      // A worker: a crash told before is over, so the next one is news.
      if (deps.on()) for (const one of live()) if (one.managed.some((m) => m.thread_id === threadId && isLiveEntry(m))) startedAgain(one.id, threadId);
    },
    switched(coordinatorId) {
      for (const w of [...waiters]) if (w.c === coordinatorId) finishWait(w, { ended: true });
      places.delete(coordinatorId);
      lastSelf.delete(coordinatorId);
      actedHere.delete(coordinatorId);
      runningSince.delete(coordinatorId);
      setNotRunning(coordinatorId, null);
    },
    restart(coordinatorId) {
      if (closed || !deps.on()) return false;
      const c = live().find((x) => x.id === coordinatorId);
      if (!c) return false;
      try {
        const look = deps.look();
        // Already running and nothing said (two windows, a stale one, a double press): nothing to do, and no note past the pace.
        if (!notRunningOf.has(c.id) && (deps.chatLive(c, look) || (!!deps.chatRun && coordinatorChatWake(deps.chatRun(c)) === "running"))) return true;
        return lookAt(c, now(), look, true) > 0;
      } catch (error) {
        deps.log(`[coordinator watch] the restart of ${c.id} failed: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    },
    close() {
      closed = true;
      unsubscribe();
      // Shutting down (an update, a restart) is no end of the coordinator: its watch loops run their waits again.
      for (const w of [...waiters]) finishWait(w, { interrupted: true });
      if (soon !== null) clearTimer(soon);
      if (tick !== null) clearTimer(tick);
      soon = tick = null;
    },
  };
}
