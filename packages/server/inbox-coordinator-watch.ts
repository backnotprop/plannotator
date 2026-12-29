/**
 * The Inbox's watch over the threads each coordinator holds, its reminders and its waits (experimental switch
 * `coordinator`, docs/agent-guides/inbox-coordinator.md). Bun only (the Inbox). Keeping watch costs no tokens: the
 * Inbox reads what it already keeps (packages/shared/inbox/coordinator-watch.ts); no agent takes part in a look.
 *
 * The batch (packages/shared/inbox/coordinator-batch.ts): what its threads did is kept in the coordinator's own inbox
 * (`keepItems`), and one note says what came in since the last one: counts, a few threads, the rest counted. It goes 5
 * minutes after the last (10 while batches keep coming full), an agent that cannot go on at most a minute after it and
 * more slowly each time, a worker that crashes again with nothing done between every 15. Nothing new: nothing goes. Never
 * into a running turn (`chatWorking`), never while the last note waits untaken: it waits, and takes in what comes
 * meanwhile (a turn holds it 5 minutes at most: the agent's host hands it over when the turn ends). Its times are kept in the record (`watched`), so an Inbox restart cannot wake it again inside the gap. Its
 * own wakes (a reminder, a `wait` return) share another clock: at most one a minute (v2 §E), so what comes due within
 * the minute reaches it together.
 *
 * `wait`: a coordinator's waits read from one place per filter (its thread and events, or `--any`): one watch loop is
 * one filter, so each loop gets every event its filter matches once, oldest first, whatever other loops do: the events
 * one return held back (its `more`) and those between one return and the loop's next `wait` come with its next
 * returns. A filter's place is forgotten once no wait of it has been open for `COORDINATOR_WAIT_KEEP_MS` (2 min): a
 * loop that stopped does not hand old news to a later `wait`. What a wait returned is taken off the Inbox's own
 * batches, and what a batch showed is taken off every filter's waits (v2 §E: nobody hears an event twice). A wait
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
 * the next gap.
 *
 * The recap (`recap`): under the newest of the person's own words in a coordinator's chat, its threads counted.
 */
import { INBOX_STEPS_STALE_MS, isInboxActionReport, isInboxNote, type InboxRun, isPersonAuthor } from "@plannotator/core/inbox-types";
import type { CoordinatorEvent, InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { coordinatorOfChat, isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_ASK_GRACE_MS } from "@plannotator/shared/inbox/coordinator-asks";
import { activePulls, ageWords, chatPersonOf, stateOf, type CoordinatorChatIn, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { coordinatorGoalFlags, coordinatorGoalsPart, goalsOwe, type GoalFlag, type GoalQuestionFact, type GoalThreadFact } from "@plannotator/shared/inbox/coordinator-goal-flags";
import { batchCauses, batchDue, breaksBatchGap, COORDINATOR_BATCH_CHARS, COORDINATOR_BATCH_GAP_MS, COORDINATOR_BATCH_LINES, coordinatorBatch, nextBatchPace } from "@plannotator/shared/inbox/coordinator-batch";
import { heldSnoozes, isSilenced } from "@plannotator/shared/inbox/coordinator-inbox-prefs";
import { inItemOrder, rowLine } from "@plannotator/shared/inbox/coordinator-item-words";
import { itemRows } from "@plannotator/shared/inbox/coordinator-item-rows";
import { COORDINATOR_TOLD_NEW, coordinatorCrashed, coordinatorCrashRepeats, coordinatorEndKey, coordinatorEventsSince, coordinatorToldAfterWait, coordinatorToldOf, coordinatorToldStarted, coordinatorWatchRead, coordinatorWatchThread, type CoordinatorEventHit } from "@plannotator/shared/inbox/coordinator-watch";
import { COORDINATOR_SLIP_MS, coordinatorAsksLine, coordinatorSlipLine, coordinatorDurationWords, coordinatorIsoSeconds, coordinatorGroupReminderLine, coordinatorRecap, coordinatorReminderLine, coordinatorOldPluginLine } from "@plannotator/shared/inbox/coordinator-watch-words";
import { coordinatorChatWake, coordinatorNotWokenWhy, coordinatorWakeStep, type CoordinatorNotRunning } from "@plannotator/shared/inbox/coordinator-wake";
import type { CoordinatorTold, InboxCoordinatorStore } from "./inbox-coordinators";
import { COORDINATOR_ITEM_KEEP_MS, type CoordinatorItem, type CoordinatorItemInput, type CoordinatorItemKind } from "@plannotator/shared/inbox/coordinator-items";
import { coordinatorLimitNews } from "@plannotator/shared/inbox/coordinator-limits";
import { coordinatorHandedItem, coordinatorIdleItem, coordinatorItemSettled, coordinatorItemsOf, type CoordinatorSubagentEnd } from "@plannotator/shared/inbox/coordinator-item-read";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";
import { waitsOf } from "./inbox-coordinator-inbox";
import { coordinatorStartsOf } from "./inbox-coordinator-run";
import { syncSection } from "./inbox-perf";

export const COORDINATOR_WATCH_MS = 2 * 60_000;
export const COORDINATOR_WATCH_SETTLE_MS = 15_000;
/** Progress of an ended coordinator's wakes, and a worker that crashes again with nothing done between: every 15 minutes at most. */
export const COORDINATOR_WATCH_GAP_MS = 15 * 60_000;
/** A batch that waits for the coordinator's turn to end looks again this often. */
export const COORDINATOR_TURN_LOOK_MS = 15_000;
/** Reminders and waits: one wake a minute at most. */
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
/** How long a look reuses its reading of the goals to check while the goals themselves did not change. */
export const GOAL_LOOK_MS = 10 * 60_000;

/** `L`: what one look reads once and shares between a coordinator's threads and its chat (the Inbox's list model). */
export interface CoordinatorWatchDeps<L = unknown> {
  /** The experimental switch, read on every look. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** Each coordinator's own inbox: what its threads did is kept there, and its batches are read from there. */
  items: CoordinatorItemStore;
  /** Read once per look (and per recap), handed to `threads` and `chatLive`. */
  look: () => L;
  /** Runs one look, recap or restart inside a shared read pass (e.g. `launch.onePass` + per-pass thread/run memo). */
  onePass?: <T>(fn: () => T) => T;
  /** The threads a coordinator holds live, read as its commands read them. */
  threads: (c: InboxCoordinator, look: L) => CoordinatorThreadIn[];
  /** The same threads as its commands show them, for the recap's counts. Absent: `threads`. */
  shown?: (c: InboxCoordinator, look: L) => CoordinatorThreadIn[];
  /** A look at the coordinator is done: what the windows show of its threads may have moved with the clock alone. */
  looked?: (c: InboxCoordinator, look: L) => void;
  /** The threads it only follows, read the same way. Absent: none. */
  followed?: (c: InboxCoordinator, look: L) => CoordinatorThreadIn[];
  /** Its threads marked done whose agent still runs: read only for `idle`, the agent it should close. Absent: none. */
  done?: (c: InboxCoordinator, look: L) => CoordinatorThreadIn[];
  /** A thread's newest launch's run line (`launch.threadRun`): null when the Inbox runs none there, or it is live and idle. */
  run: (threadId: string) => InboxRun | null;
  /** The launch record says the coordinator stopped the thread's agent (`stopped_by_coordinator_at`). Absent: never. */
  ownStop?: (threadId: string) => boolean;
  /** A thread on a linked computer: when this one heard of something dated `at` there (inbox-coordinator-linked.ts). Null: its own date. */
  heardAt?: (threadId: string, at: number) => number | null;
  /** The subagents of the thread's agent that ended lately, here or on its linked computer (inbox-subagent-ends.ts). Absent: none. */
  subagentEnds?: (threadId: string) => readonly CoordinatorSubagentEnd[];
  /** The person took the thread over with a session of their own (`launch.rootRun(…).taken_over`). */
  takenOver: (threadId: string) => boolean;
  /** The session that owns a thread now (`store.threadOwner`). */
  owner: (threadId: string) => { host: string | null; session: string } | null;
  /** The chat's agent session is live and not stopped: a note would never start it again. */
  chatLive: (c: InboxCoordinator, look: L) => boolean;
  /** The chat's agent is in a turn: no note goes into it. Absent: never. */
  chatWorking?: (c: InboxCoordinator, look: L) => boolean;
  /** A linked computer's name. Absent: not known. */
  machineName?: (machine: string) => string | null;
  /** The computer a thread's agent runs on, when it is not this one. */
  computerOf?: (threadId: string) => string | null;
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
  /** The same messages with when the chat's agent first wrote after each (store.coordinatorPersonWaits). Absent: none. */
  personWaits?: (c: InboxCoordinator, from: number, to: number) => readonly { id: string; at: number; answered_at: number | null }[];
  /** What the chat's agent did with its own hands (`runSteps.work`), a changed file only when it is a project's. Absent, or no agent to hand work to: none. */
  ownWork?: (c: InboxCoordinator) => readonly ({ at: number; file: string } | { at: number; waited: number })[];
  staleChecklist?: (c: InboxCoordinator, session: string, at: number) => string | null;
  /** It has agents to hand work to (its setup page's workers). Absent: it has. */
  manages?: (c: InboxCoordinator) => boolean;
  /** When a message of the chat was written, in ms, or null (store.messageWrittenAt): an open ask's age. Absent: unknown. */
  messageAt?: (c: InboxCoordinator, messageId: string) => number | null;
  /** What the threads linked to its goals came to (inbox-coordinator-goal-facts.ts), reusing `look` when given. Absent: no goal is checked. */
  goalFacts?: (c: InboxCoordinator, look?: L) => (threadId: string) => GoalThreadFact | null;
  /** The question a kept goal waits on (`--waits-on`). Absent: none is known. */
  goalQuestion?: (c: InboxCoordinator, id: string) => GoalQuestionFact | null;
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
  /** The time a batch names ("09:15"; with its date when that is not `today`'s). */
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
   * is their choice), or a batch that says nothing is new; the note starts its session again. False: the switch is off, it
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

/** What came into a coordinator's inbox since its last note or its last read of it. */
interface News {
  /** The new events, those that make no batch go too. */
  items: CoordinatorItem[];
  /** New too, and silenced, unfollowed or snoozed by the coordinator: only counted. */
  silenced: CoordinatorItem[];
  /** Those that make one go. */
  causes: CoordinatorItem[];
  /** The threads that wake it when its session ended. */
  wake: string[];
  /** All of them are workers that crashed again with nothing done since. */
  repeat: boolean;
}
/** A reminder that is due: its line in the note, and the threads one for several brings the lines of. */
interface DueReminder {
  id: string;
  name: string;
  line: string;
  threads?: string[];
}
/** An asks check's window of the person's messages, (from, to] at the look's time `at`, and those in it no ask points at. */
interface AskWindow {
  at: number;
  from: number;
  to: number;
  unlogged: string[];
}

/** What one look of a coordinator read, for its batch or its wake. */
interface LookParts<L = unknown> {
  look: L;
  threads: CoordinatorThreadIn[];
  news: News;
  due: DueReminder[];
  readOf: (t: CoordinatorThreadIn) => ReturnType<typeof coordinatorWatchRead>;
  eventsOf: EventsOf;
}
/** What wakes an ended coordinator. The person's own Stop on a thread is theirs, not news that must wake anyone. */
const WAKES: ReadonlySet<CoordinatorItemKind> = new Set(["blocked", "question", "failed", "stopped", "finished", "report", "silent", "machine"]);

/** One watch loop is one filter: its thread and events, or every event. */
const filterKey = (f: WaitFilter) => (f.thread ? `${f.thread} ${[...(f.on ?? [])].sort().join(",")}` : f.on ? `* ${[...f.on].sort().join(",")}` : "*");
const matches = (f: WaitFilter, thread: string, hit: CoordinatorEventHit) => (!f.thread || f.thread === thread) && (f.on ? f.on.includes(hit.event) : hit.event !== "quiet");
const EVENT_ITEMS: Partial<Record<CoordinatorEvent, readonly CoordinatorItemKind[]>> = { asked: ["question", "blocked"], answered: ["answered"], person_wrote: ["person"], pr_opened: ["opened"], pr_merged: ["merged"], checks_done: ["checks", "passing"], failed: ["failed"], stopped: ["stopped"], finished: ["finished", "merged"] };

const pad = (n: number) => String(n).padStart(2, "0");
/** "09:15" today, else "2026-12-03 09:15" (local time). */
export const coordinatorSinceWords = (ms: number, today: number) => {
  const d = new Date(ms);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date(today).toDateString() ? time : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
};
const eventId = (thread: string, hit: CoordinatorEventHit) => `${thread} ${hit.event} ${hit.at}`;

export function createCoordinatorWatch<L>(deps: CoordinatorWatchDeps<L>): CoordinatorWatch {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  /** One that joined is the coordinator's whoever its agent is: the person said so after any take-over. */
  const takenOver = (entry: InboxCoordinatorThread) => !entry.handed_at && deps.takenOver(entry.thread_id);
  const clock = deps.clock ?? coordinatorSinceWords;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const handle = setTimeout(() => syncSection("timer:coordinator-watch", fn), ms);
      (handle as { unref?: () => void }).unref?.();
      return handle;
    });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  /** Per coordinator: where the asks line reads the person's messages from (the end of the last window told, or found all logged). */
  const asksTold = new Map<string, number>();
  /** The last asks check of each coordinator record a look read (`askCheckOf`), with the look's time and window start. */
  const askChecks = new WeakMap<InboxCoordinator, AskWindow>();
  /** Per coordinator: its last Inbox wake and its last batch (also in the record, `watched`), its last self-wake, where each of its wait filters reads from. */
  const lastWake = new Map<string, number>();
  const lastDigest = new Map<string, number>();
  const lastSelf = new Map<string, number>();
  /** Since when a note that is due waits for its turn to end. */
  const turnHeld = new Map<string, number>();
  const paces = new Map<string, { full: number; early: number }>();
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
    return was ?? (t.entry.how === "adopted" && !t.entry.handed_at ? null : COORDINATOR_TOLD_NEW);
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
  /** Another coordinator asked or answered it, and no note has said so yet: it is told, whatever else it holds. */
  const lettersWait = (c: InboxCoordinator) => batchCauses(deps.items.find(c.id, { kind: "coordinator", state: "new" })).some((i) => i.n > deps.items.known(c.id));
  const watched = (c: InboxCoordinator) => c.managed.some((m) => isLiveEntry(m) || (!!m.done_at && !m.released_at)) || deps.items.prefs(c.id).followed.length > 0 || (c.reminders?.length ?? 0) > 0 || [...waiters].some((w) => w.c === c.id) || wroteSince(c) || lettersWait(c);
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

  /**
   * The check's window at `at`: the person's messages from `asksFrom` to `at` less the grace that no ask points at. Reads
   * their words in that window only when they wrote since (`wroteSince`), never the whole chat, so a look costs the same
   * however long the chat or big the Inbox.
   */
  const askCheckOf = (c: InboxCoordinator, at: number) => {
    const to = at - COORDINATOR_ASK_GRACE_MS;
    const from = asksFrom(c);
    // One read a look: its reminder and batch reuse the look's check while nothing was told in between.
    const kept = askChecks.get(c);
    if (kept && kept.at === at && kept.from === from) return kept;
    const words = to > from && wroteSince(c) ? (deps.personWords?.(c, from, to) ?? []) : [];
    const logged = new Set((c.asks ?? []).map((ask) => ask.message_id));
    const made = { at, from, to, unlogged: words.filter((id) => !logged.has(id)) };
    askChecks.set(c, made);
    return made;
  };
  /**
   * The goals that look settled (coordinator-goal-flags.ts). Reading them reads the list, so a look reuses the last
   * reading for `GOAL_LOOK_MS`; a batch about to go reads them fresh.
   */
  const goalChecks = new Map<string, { at: number; asks: string; flags: GoalFlag[] }>();
  const goalFlagsOf = (c: InboxCoordinator, at: number, fresh: boolean, look: L): GoalFlag[] => {
    if (!deps.goalFacts || !c.asks?.some((a) => a.state !== "complete")) return [];
    // A goal completed, kept, folded or named since is read again at once.
    const asks = JSON.stringify(c.asks);
    const kept = goalChecks.get(c.id);
    if (!fresh && kept && kept.asks === asks && at - kept.at >= 0 && at - kept.at < GOAL_LOOK_MS) return kept.flags;
    try {
      const flags = coordinatorGoalFlags({ asks: c.asks, fact: deps.goalFacts(c, look), askedAt: (id) => deps.messageAt?.(c, id) ?? null, question: (id) => deps.goalQuestion?.(c, id) ?? null, at });
      goalChecks.set(c.id, { at, asks, flags });
      return flags;
    } catch (error) {
      deps.log(`[coordinator watch] ${c.id}'s goals could not be checked: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  };
  /** A batch that named them was written: each counts as named once more, and the next look reads them again. */
  const namedGoals = (c: InboxCoordinator, flags: readonly GoalFlag[], at: number) => {
    goalChecks.delete(c.id);
    if (!flags.length) return;
    try {
      deps.coordinators.nameAsks(c.id, flags.map((f) => ({ key: f.key, fact: f.fact })), new Date(at));
    } catch (error) {
      deps.log(`[coordinator watch] ${c.id}'s named goals could not be kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  /** The asks line of a note about to go: the check's messages with no ask. */
  const asksLineOf = (asks: AskWindow) => coordinatorAsksLine(asks);
  const slipsTold = new Map<string, number>();
  /**
   * Where it slipped since the last note (`coordinatorSlipLine`), read only for a note that goes: it never makes one go. A
   * wait counts from the moment it passed `COORDINATOR_SLIP_MS`, so each is in one window, and told once.
   */
  const slipLineOf = (c: InboxCoordinator, at: number): string | null => {
    const from = slipsTold.get(c.id) ?? (Date.parse(c.watched?.slips_to ?? "") || kept(c, lastDigest.get(c.id), "digest_at") || Date.parse(c.created_at) || at);
    const wrote = (deps.personWroteAt?.(c) ?? Number.NEGATIVE_INFINITY) > from - COORDINATOR_SLIP_MS;
    const waited = (wrote ? (deps.personWaits?.(c, from - COORDINATOR_SLIP_MS, at - COORDINATOR_SLIP_MS) ?? []) : []).map((m) => ({ id: m.id, ms: (m.answered_at ?? at) - m.at })).filter((m) => m.ms >= COORDINATOR_SLIP_MS);
    const work = (deps.ownWork?.(c) ?? []).filter((one) => one.at > from && one.at <= at);
    const commands = work.flatMap((one) => ("waited" in one && one.waited >= COORDINATOR_SLIP_MS ? [one.waited] : []));
    return coordinatorSlipLine({ waited, command_ms: commands.length ? Math.max(...commands) : null, files: [...new Set(work.flatMap((one) => ("file" in one ? [one.file.replace(/^.*[\\/]/, "")] : [])))] }, ageWords);
  };
  const toldSlips = (c: InboxCoordinator, at: number) => {
    slipsTold.set(c.id, at);
    setWatched(c, { slips_to: new Date(at).toISOString() });
  };
  const checklistTold = new Map<string, number>();
  const checklistLineOf = (c: InboxCoordinator, session: string, at: number): string | null => {
    const last = checklistTold.get(c.id) ?? (Date.parse(c.watched?.checklist_at ?? "") || Number.NEGATIVE_INFINITY);
    return at - last >= INBOX_STEPS_STALE_MS ? (deps.staleChecklist?.(c, session, at) ?? null) : null;
  };
  const toldChecklist = (c: InboxCoordinator, at: number) => {
    checklistTold.set(c.id, at);
    setWatched(c, { checklist_at: new Date(at).toISOString() });
  };
  /** A note that carried the asks line was written: the messages it named are told, so the next check starts after them. */
  const toldAsks = (c: InboxCoordinator, asks: AskWindow) => {
    if (asks.unlogged.length > 0 && asks.to > asksFrom(c)) {
      asksTold.set(c.id, asks.to);
      // Kept with the record too, so an Inbox restart never names the same message twice.
      setWatched(c, { asks_to: new Date(asks.to).toISOString() });
    }
  };
  /**
   * Due reminders' lines, then the asks line when there is one: at most `COORDINATOR_BATCH_LINES`, as a batch. The rest go
   * to its inbox before they are forgotten as reminders, so 200 due at once are one short note and none is lost. One
   * for several threads brings their lines too, in their agents' words.
   */
  const reminderNote = (c: InboxCoordinator, due: readonly DueReminder[], at: number, line: string | null): { body: string; written: () => void } => {
    const shown: DueReminder[] = [];
    let size = 0;
    for (const one of due) {
      if (shown.length >= COORDINATOR_BATCH_LINES || (shown.length > 0 && size + one.line.length > COORDINATOR_BATCH_CHARS)) break;
      shown.push(one);
      size += one.line.length + 1;
    }
    const rest = due.slice(shown.length);
    const threads = new Set(shown.flatMap((one) => one.threads ?? []));
    const rows = threads.size ? itemRows(deps.items.find(c.id, { state: "open" })).filter((row) => threads.has(row.thread)) : [];
    const lines: string[] = [];
    const seen: number[] = [];
    let room = COORDINATOR_BATCH_CHARS;
    for (const lead of inItemOrder(rows.map((row) => row.lead))) {
      const row = rows.find((one) => one.lead.n === lead.n)!;
      const text = rowLine(row, at, { place: deps.computerOf?.(row.thread) ?? null, waits: waitsOf(c, row.lead, at) });
      if (lines.length >= COORDINATOR_BATCH_LINES || (lines.length > 0 && text.length > room)) break;
      lines.push(text);
      seen.push(...row.events.map((i) => i.n));
      room -= text.length + 1;
    }
    const left = rows.length - lines.length;
    const inbox = "plannotator inbox coordinator inbox";
    return {
      body: [
        ...shown.map((one) => one.line),
        ...lines,
        ...(left > 0 ? [`${left} more of these threads: ${inbox} --state new`] : []),
        ...(rest.length ? [`${rest.length} more of your reminders are due: ${inbox} --kind reminder`] : []),
        ...(line ? [line] : []),
      ].join("\n"),
      written: () => {
        deps.items.add(c.id, rest.map((one) => ({ kind: "reminder" as const, at, thread: one.id, key: one.id, name: one.name, project: null, agent: null, detail: one.line })));
        deps.items.mark(c.id, seen, "seen", at);
        deps.coordinators.forgetReminders(c.id, due.map((one) => one.id));
      },
    };
  };

  /**
   * How far a reminder for several threads is. A finish and a merge are read as the thread is now, so one that was there
   * before the reminder counts, and one whose agent went on working does not; any other event counts once it happened.
   * A thread marked done has come to it; one let go of is waited for no longer.
   */
  const groupProgress = (c: InboxCoordinator, r: NonNullable<InboxCoordinator["reminders"]>[number], threads: CoordinatorThreadIn[], at: number, eventsOf: EventsOf, readOf: (t: CoordinatorThreadIn) => ReturnType<typeof coordinatorWatchRead>) => {
    const done: string[] = [];
    const open: string[] = [];
    const follows = new Set(deps.items.prefs(c.id).followed.map((f) => f.thread));
    for (const id of r.threads ?? []) {
      const t = threads.find((one) => one.entry.thread_id === id);
      // Held and not read now (its computer is away): not known, so it is still waited for.
      if (!t) (follows.has(id) || c.managed.some((m) => m.thread_id === id && isLiveEntry(m)) ? open : done).push(id);
      else {
        const pulls = activePulls(t);
        const there = r.on === "finished" ? readOf(t).state === "finished" : r.on === "pr_merged" ? pulls.some((p) => p.state === "merged") && !pulls.some((p) => p.state === "open" || p.state === "draft") : eventsOf(t, Date.parse(r.created_at)).some((h) => h.event === r.on);
        (there ? done : open).push(id);
      }
    }
    return { done, open };
  };

  /** The reminders of `c` due now, each with what fired it; one on a thread it no longer holds says it was dropped. */
  const dueReminders = (c: InboxCoordinator, threads: CoordinatorThreadIn[], at: number, eventsOf: EventsOf, readOf: (t: CoordinatorThreadIn) => ReturnType<typeof coordinatorWatchRead>) => {
    const due: DueReminder[] = [];
    for (const r of c.reminders ?? []) {
      if (r.threads) {
        const { done, open } = groupProgress(c, r, threads, at, eventsOf, readOf);
        if (open.length === 0) due.push({ id: r.id, name: r.note ?? `${done.length} threads`, line: coordinatorGroupReminderLine({ id: r.id, note: r.note, on: r.on!, count: done.length }), threads: r.threads });
        continue;
      }
      if (r.kind === "at") {
        if (Date.parse(r.at ?? "") <= at) due.push({ id: r.id, name: r.note ?? "the time you set", line: coordinatorReminderLine({ id: r.id, note: r.note, hit: null, at: r.at ?? null }) });
        continue;
      }
      const t = threads.find((x) => x.entry.thread_id === r.thread_id);
      if (!t) {
        due.push({ id: r.id, name: r.note ?? "a thread you let go of", line: coordinatorReminderLine({ id: r.id, note: r.note, hit: null, at: null, dropped: r.thread_id ?? "its thread" }) });
        continue;
      }
      const want = r.kind === "quiet" ? "quiet" : r.on;
      const hit = eventsOf(t, Date.parse(r.created_at), r.quiet_ms ?? 0).find((h) => h.event === want);
      if (hit) due.push({ id: r.id, name: coordinatorWatchThread(t).name, line: coordinatorReminderLine({ id: r.id, note: r.note, hit: { thread: coordinatorWatchThread(t), detail: hit.detail }, at: null }) });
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
    // What it now heard from its wait is not told again in a batch (v2 §E): exactly what was returned.
    const after = coordinatorToldAfterWait(readOf(first.t), wasOf(c, first.t), first.hit.event, at, first.hit.key);
    if (after) setTold(c, [{ thread_id: thread, ...after }], at);
    const kinds = EVENT_ITEMS[first.hit.event];
    if (kinds) deps.items.mark(c.id, deps.items.find(c.id, { state: "new", thread }).filter((i) => kinds.includes(i.kind) && (first.hit.key ? i.key === first.hit.key : i.at === first.hit.at)).map((i) => i.n), "seen");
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
  const keepItems = (c: InboxCoordinator, threads: readonly CoordinatorThreadIn[], done: readonly CoordinatorThreadIn[], at: number, readOf: (t: CoordinatorThreadIn) => ReturnType<typeof coordinatorWatchRead>, endAt: ReadonlyMap<string, number | undefined>) => {
    const { items } = deps;
    const prefs = items.prefs(c.id);
    const follows = new Map(prefs.followed.map((f) => [f.thread, f.at]));
    const upgraded = !items.begun(c.id) && c.managed.some((m) => m.told);
    items.begin(c.id);
    const open = new Map<string, CoordinatorItem[]>();
    for (const item of items.find(c.id, { state: "open" })) open.set(item.thread, [...(open.get(item.thread) ?? []), item]);
    const held = new Set([...c.managed.filter(isLiveEntry).map((m) => m.thread_id), ...follows.keys()]);
    const found: CoordinatorItemInput[] = [];
    const past = new Set<string>();
    const finished = new Set(done.map((t) => t.entry.thread_id));
    const settled = [...open].filter(([id]) => !held.has(id)).flatMap(([id, mine]) => mine.filter((i) => i.kind !== "reminder" && i.kind !== "limit" && (i.kind !== "idle" || !finished.has(id)) && (i.kind !== "coordinator" || (i.letter !== "question" && i.state === "seen"))).map((i) => i.n));
    for (const t of threads) {
      const id = t.entry.thread_id;
      const read = readOf(t);
      for (const item of open.get(id) ?? []) if (coordinatorItemSettled(item, t, read)) settled.push(item.n);
      const from = follows.get(id);
      if (from === undefined && takenOver(t.entry)) continue;
      if (from === undefined && (upgraded || !wasOf(c, t))) past.add(id);
      if (t.entry.handed_at && from === undefined && at - Date.parse(t.entry.handed_at) < COORDINATOR_ITEM_KEEP_MS && !items.has(c.id, id, "handed", t.entry.handed_at)) found.push(coordinatorHandedItem(t));
      found.push(...coordinatorItemsOf(t, { read, run: deps.run(id), now: at, endedAt: endAt.get(id), has: (kind, key) => items.has(c.id, id, kind, key), carried: (message) => items.carries(c.id, id, message), subagentEnds: deps.subagentEnds?.(id) }));
    }
    // Done, its agent still running: only whether that agent sits idle is news now.
    for (const t of done) {
      const id = t.entry.thread_id;
      if (held.has(id) || takenOver(t.entry)) continue;
      const read = readOf(t);
      for (const item of open.get(id) ?? []) if (item.kind === "idle" && coordinatorItemSettled(item, t, read)) settled.push(item.n);
      const idle = coordinatorIdleItem(t, at);
      if (idle && !items.has(c.id, id, "idle", idle.key)) found.push(idle);
    }
    // Its own answer is kept for the record, already handled: it is no news to the one who gave it.
    items.add(c.id, found, (item) => (item.by === "you" || item.at <= (follows.get(item.thread) ?? 0) ? "handled" : !past.has(item.thread) ? "new" : item.kind === "question" || item.kind === "blocked" ? "seen" : "handled"));
    const limits = coordinatorLimitNews(threads.filter((t) => !follows.has(t.entry.thread_id) && !takenOver(t.entry)), items.find(c.id, { kind: "limit" }), at, { told: (item) => item.state !== "new" || item.n <= items.known(c.id), nameOf: deps.machineName });
    items.add(c.id, limits.add);
    items.mark(c.id, [...settled, ...limits.settled], "handled", at);
    // A snooze whose time has come is an event of its own, so it comes with the next batch and is never lost.
    if (prefs.snoozed.length) {
      const all = items.find(c.id);
      const over = heldSnoozes(prefs, all).filter((s) => s.until !== null && s.until <= at && held.has(s.thread));
      items.add(c.id, over.map((s) => {
        const last = all.filter((i) => i.thread === s.thread).at(-1);
        return { kind: "back" as const, at, thread: s.thread, key: String(s.at), name: last?.name ?? s.thread, project: last?.project ?? null, agent: last?.agent ?? null, detail: `nothing new since you snoozed it ${ageWords(at - s.at)} ago${last ? `; it was ${last.kind}${last.detail ? `: ${last.detail}` : ""}` : ""}` };
      }));
      const left = heldSnoozes(prefs, items.find(c.id)).filter((s) => held.has(s.thread));
      if (left.length !== prefs.snoozed.length) items.setPrefs(c.id, { ...prefs, snoozed: left });
    }
  };
  /** The threads a reminder waits for together: each one's coming to it is not told on its own. */
  const groupHolds = (c: InboxCoordinator) =>
    new Set((c.reminders ?? []).flatMap((r) => (r.threads ?? []).flatMap((id) => (r.on === "finished" ? [`${id}\nfinished`] : r.on === "pr_merged" ? [`${id}\nmerged`] : r.on === "checks_done" ? [`${id}\npassing`] : []))));
  /** What its next batch is about. `repeats`: the threads whose agent crashed again with nothing done since the last crash told. */
  const newsOf = (c: InboxCoordinator, repeats: ReadonlySet<string>): News => {
    const known = deps.items.known(c.id);
    const prefs = deps.items.prefs(c.id);
    const asleep = new Set((prefs.snoozed.length ? heldSnoozes(prefs, deps.items.find(c.id)) : []).map((s) => s.thread));
    const grouped = groupHolds(c);
    const fresh = deps.items.find(c.id, { state: "new" }).filter((i) => i.n > known && !grouped.has(`${i.thread}\n${i.kind}`));
    const silenced = fresh.filter((i) => isSilenced(prefs, asleep, i));
    const items = fresh.filter((i) => !silenced.includes(i));
    const causes = batchCauses(items);
    const wakes = causes.filter((i) => WAKES.has(i.kind) && !(i.kind === "stopped" && deps.run(i.thread)?.stopped_by_person));
    return { items, silenced, causes, wake: [...new Set(wakes.map((i) => i.thread))], repeat: causes.length > 0 && causes.every((i) => repeats.has(i.thread) && (i.kind === "failed" || i.kind === "stopped")) };
  };

  /** One coordinator's look; answers whether it wrote a note. */
  const lookAt = (c: InboxCoordinator, at: number, look: L, force = false): number => {
    const threads = [...deps.threads(c, look), ...(deps.followed?.(c, look) ?? [])];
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
      keepItems(c, threads, deps.done?.(c, look) ?? [], at, readOf, endAt);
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
    const repeats = new Set<string>();
    const unheard = new Set(deps.items.find(c.id, { state: "new" }).map((i) => i.thread));
    for (const t of threads) {
      const id = t.entry.thread_id;
      const read = readOf(t);
      let was = wasOf(c, t);
      // Seen running after a crash told: that crash is over, whoever started it again (by hand in a terminal too).
      if (was && read.live && coordinatorCrashed(was.state)) {
        startedAgain(c.id, id);
        was = coordinatorToldStarted(was);
      }
      if (held.has(id)) continue;
      if (was && coordinatorCrashRepeats(t, read, was)) repeats.add(id);
      // An adopted thread's first read, a thread the person took over, or a start with nothing wrong: no news to tell.
      if (!was || takenOver(t.entry) ? !was || was.seen !== read.fingerprint : was === COORDINATOR_TOLD_NEW && !unheard.has(id)) seed.push(told(c, t, read, was === COORDINATOR_TOLD_NEW ? null : was, at));
    }
    setTold(c, seed, at);
    const news = newsOf(c, repeats);
    const target = to?.host ? { host: to.host, session: to.session } : null;
    const due = dueReminders(c, threads, at, eventsOf, readOf);
    // The person's words since the last check that no ask points at: a batch goes for them alone (the person, 2026-12-15:
    // the coordinator should "get reminders if it needs them"). The chat is read only when they wrote since.
    const asked = wroteSince(c) ? askCheckOf(c, at) : null;
    if (asked && asked.unlogged.length === 0 && asked.to > asksFrom(c)) asksTold.set(c.id, asked.to);
    // Messages with no ask that no note has named yet: a reminder that carried them told them, so no batch goes for them.
    const asksOwed = () => !!asked && asked.unlogged.length > 0 && asked.to > asksFrom(c);
    const parts: LookParts<L> = { look, threads, news, due, readOf, eventsOf };
    // The person's Restart: everything that waits goes now.
    if (force) return target ? wake(c, at, target, parts, true) : 0;
    if (!chatLive) {
      runningSince.delete(c.id);
      // Its session ended: urgent news starts it again (coordinator-wake.ts); anything else waits for it, as before.
      const run = deps.chatRun ? deps.chatRun(c) : null;
      const woke = wokeOf(c);
      const last = kept(c, lastWake.get(c.id), "wake_at");
      const streak = streakOf(c, news.repeat && due.length === 0);
      // The pace of what waits, as while it runs (a due reminder: a minute); 15 minutes once a wake was followed by
      // another end, so one that keeps ending does not spend its wakes (`COORDINATOR_WAKE_CAP`) within minutes.
      const gap = streak > 0 ? COORDINATOR_WATCH_GAP_MS : due.length || last === undefined ? COORDINATOR_SELF_GAP_MS : news.repeat ? COORDINATOR_WATCH_GAP_MS : dueAt(c, news, last) - last;
      const gapLeft = last === undefined ? 0 : Math.max(0, gap - (at - last));
      const step = coordinatorWakeStep({
        chat: deps.launched?.(c) === false ? "agent_ended" : deps.chatRun ? coordinatorChatWake(run) : "unknown",
        run,
        urgent: news.wake,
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
    if (news.repeat) runningSince.set(c.id, at);
    const since = runningSince.get(c.id) ?? at;
    runningSince.set(c.id, since);
    if (c.watched?.streak && at - since >= COORDINATOR_WATCH_GAP_MS) setWatched(c, { streak: null });
    if (!target) return 0;
    // Goals that look settled make a batch go when one is new, or named six hours ago and still not settled.
    const goalsDue = () => goalsOwe(goalFlagsOf(c, at, false, look), (key) => c.asks?.find((a) => a.key === key)?.named, at);
    const owed = news.causes.length > 0 || asksOwed() || goalsDue();
    if (due.length === 0 && !owed) return 0;
    const last = kept(c, lastWake.get(c.id), "wake_at") ?? null;
    const wait = owed ? dueAt(c, news, last) - at : 0;
    if (due.length === 0 && wait > 0) {
      lookIn(wait);
      return 0;
    }
    // One at a time, and never into a running turn: it waits, and takes in what comes meanwhile. Not for longer than a
    // gap, so a person who writes on and on does not hold it back: the agent's host hands it over when the turn ends.
    const working = deps.chatWorking?.(c, look) === true;
    if (!working) turnHeld.delete(c.id);
    else if (!turnHeld.has(c.id)) turnHeld.set(c.id, at);
    if (deps.wakePending?.(c, target.session) || (working && at - turnHeld.get(c.id)! < COORDINATOR_BATCH_GAP_MS)) {
      lookIn(COORDINATOR_TURN_LOOK_MS);
      return 0;
    }
    turnHeld.delete(c.id);
    // Its reminders: their own clock, one wake a minute at most for all that are due.
    if (due.length) {
      const last = lastSelf.get(c.id);
      if (last !== undefined && at - last < COORDINATOR_SELF_GAP_MS) lookIn(COORDINATOR_SELF_GAP_MS - (at - last));
      else {
        lastSelf.set(c.id, at);
        const asks = askCheckOf(c, at);
        const checklist = checklistLineOf(c, target.session, at);
        const note = reminderNote(c, due, at, [slipLineOf(c, at), checklist, asksLineOf(asks)].filter(Boolean).join("\n") || null);
        if (deps.note(c, target, note.body)) {
          note.written();
          if (checklist) toldChecklist(c, at);
          toldAsks(c, asks);
          toldSlips(c, at);
          // A batch that is due goes once the reminder was taken.
          if (news.causes.length > 0 || asksOwed() || goalsDue()) lookIn(COORDINATOR_TURN_LOOK_MS);
          return 1;
        }
        deps.log(`[coordinator watch] a reminder for ${c.id} could not be written; tried again in a minute`);
      }
    }
    if (!owed) return 0;
    if (wait > 0) {
      lookIn(wait);
      return 0;
    }
    lastWake.set(c.id, at);
    setWatched(c, { wake_at: new Date(at).toISOString() });
    return batch(c, at, target, parts, last) ? 1 : 0;
  };

  /** Threads with something new that it chose to hear of. */
  const freshThreads = (c: InboxCoordinator): number => {
    const prefs = deps.items.prefs(c.id);
    const asleep = new Set((prefs.snoozed.length ? heldSnoozes(prefs, deps.items.find(c.id)) : []).map((s) => s.thread));
    return new Set(deps.items.find(c.id, { state: "new" }).filter((i) => !isSilenced(prefs, asleep, i)).map((i) => i.thread)).size;
  };

  const paceOf = (c: InboxCoordinator) => paces.get(c.id) ?? c.watched?.pace ?? { full: 0, early: 0 };
  /** When what waits may go: at the batches' pace; a worker that only crashes again and again at 15 minutes. */
  const dueAt = (c: InboxCoordinator, news: News, last: number | null): number => {
    if (news.repeat && last !== null) return last + COORDINATOR_WATCH_GAP_MS;
    // Only the person's words with no ask: they are past their grace already.
    const first = news.causes.length ? Math.min(...news.causes.map((i) => i.at)) : Number.NEGATIVE_INFINITY;
    return batchDue({ last, first, urgent: news.causes.some(breaksBatchGap), pace: paceOf(c), every: deps.items.prefs(c.id).every });
  };

  /** Threads already named as on an old Plannotator, so a batch says each once. */
  const toldOld = new Map<string, Set<string>>();
  /** Its agents on an old Plannotator: named in a batch that goes anyway, never a reason for one. */
  const oldPluginsOf = (c: InboxCoordinator, threads: LookParts["threads"]): { ids: Set<string>; line: string | null } => {
    const ids = threads.filter((t) => t.old_plugin).map((t) => t.entry.thread_id);
    const fresh = ids.filter((id) => !toldOld.get(c.id)?.has(id));
    return { ids: new Set(ids), line: fresh.length ? coordinatorOldPluginLine(fresh) : null };
  };

  /** The batch of what came in since the last note, written to `target`; false when it could not be written. */
  const batch = (c: InboxCoordinator, at: number, target: { host: string; session: string }, { look, threads, news, readOf, eventsOf }: LookParts<L>, last: number | null): boolean => {
    const asks = askCheckOf(c, at);
    const goals = goalFlagsOf(c, at, true, look);
    const waits = (item: CoordinatorItem) => waitsOf(c, item, at);
    const fresh = new Set(news.items.map((i) => i.thread));
    const prefs = deps.items.prefs(c.id);
    const away = new Set([...prefs.unfollowed, ...heldSnoozes(prefs, deps.items.find(c.id)).map((s) => s.thread)]);
    const open = itemRows(deps.items.find(c.id, { state: "open" }), {}, (item) => waits(item)?.on === "person").filter((row) => !away.has(row.thread));
    const checklist = checklistLineOf(c, target.session, at);
    const made = coordinatorBatch({
      rows: open.filter((row) => fresh.has(row.thread)),
      events: news.items.length,
      older: open.filter((row) => !fresh.has(row.thread)).length,
      since: clock(kept(c, lastDigest.get(c.id), "digest_at") ?? (Date.parse(c.created_at) || at), at),
      now: at,
      waits,
      place: (thread) => deps.computerOf?.(thread) ?? null,
      asks: asksLineOf(asks),
      goals: coordinatorGoalsPart(goals),
      slip: slipLineOf(c, at),
      checklist,
      silenced: news.silenced,
    });
    const old = oldPluginsOf(c, threads);
    if (!deps.note(c, target, old.line ? `${made.body}\n${old.line}` : made.body)) {
      deps.log(`[coordinator watch] a batch for ${c.id} could not be written; tried again at its next time`);
      return false;
    }
    toldOld.set(c.id, old.ids);
    toldAsks(c, asks);
    namedGoals(c, goals, at);
    toldSlips(c, at);
    if (checklist) toldChecklist(c, at);
    const pace = nextBatchPace(paceOf(c), { full: made.full, urgent: news.causes.some(breaksBatchGap), since: last === null ? null : at - last, every: prefs.every });
    paces.set(c.id, pace);
    lastDigest.set(c.id, at);
    setWatched(c, { digest_at: new Date(at).toISOString(), pace });
    deps.items.mark(c.id, made.shown, "seen", at);
    deps.items.read(c.id);
    const moved = threads.filter((t) => !takenOver(t.entry) && wasOf(c, t)?.seen !== readOf(t).fingerprint);
    setTold(c, moved.map((t) => told(c, t, readOf(t), wasOf(c, t), at)), at);
    // What it showed, a wait does not return again; what it only counted, a wait that asked for it still does.
    heard(c, threads, new Map(made.threads.map((id) => [id, "all" as const])), at, eventsOf);
    return true;
  };

  /**
   * Writes what waits for a coordinator whose session is not running (coordinator-wake.ts): its batch, then its due
   * reminders. A note to a session that is not live starts it again: the launch engine's respawn, as the person's reply
   * does (`personPending` counts it). What it delivered never wakes it twice, and the wake is kept (`watched.woke`) until
   * its session took it or ran again. `forced` (the person's Restart): a batch goes even with nothing new, so the session
   * has a note to start on.
   */
  const wake = (c: InboxCoordinator, at: number, target: { host: string; session: string }, parts: LookParts<L>, forced: boolean): number => {
    const { news, due } = parts;
    const last = kept(c, lastWake.get(c.id), "wake_at") ?? null;
    lastWake.set(c.id, at);
    setWatched(c, { wake_at: new Date(at).toISOString() });
    let written = 0;
    if ((news.causes.length || (forced && due.length === 0)) && batch(c, at, target, parts, last)) written += 1;
    if (due.length) {
      lastSelf.set(c.id, at);
      const asks = askCheckOf(c, at);
      const checklist = checklistLineOf(c, target.session, at);
      const note = reminderNote(c, due, at, [slipLineOf(c, at), checklist, asksLineOf(asks)].filter(Boolean).join("\n") || null);
      if (deps.note(c, target, note.body)) {
        note.written();
        if (checklist) toldChecklist(c, at);
        toldAsks(c, asks);
        toldSlips(c, at);
        written += 1;
      } else deps.log(`[coordinator watch] the reminder to wake ${c.id} could not be written`);
    }
    const urgent = news.wake;
    if (written > 0) {
      // The person's Restart starts a new count; the Inbox's own wake adds one (a fresh count once they wrote there).
      const count = forced ? 0 : streakOf(c, news.repeat && due.length === 0);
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

  const inPass = <T>(fn: () => T): T => (deps.onePass ? deps.onePass(fn) : fn());

  function check(): number {
    if (closed) return 0;
    return inPass(() => {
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
            deps.looked?.(c, look);
          } catch (error) {
            deps.log(`[coordinator watch] a look at ${c.id} failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      } catch (error) {
        deps.log(`[coordinator watch] a look failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return written;
    });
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
      if (!isPersonAuthor(message.author) || message.ack_of || message.coordinator_note || isInboxNote(message as Parameters<typeof isInboxNote>[0]) || isInboxActionReport(message)) return null;
      // One recap per wake: only under the newest of the person's own words in the chat.
      const newest = [...(deps.chat(c).thread?.messages ?? [])].reverse().find((m) => isPersonAuthor(m.author) && !isInboxNote(m) && !m.coordinator_note && !m.ack_of && !isInboxActionReport(m));
      if (newest && newest.id !== message.id) return null;
      return inPass(() => {
        const at = now();
        const recap = coordinatorRecap({ states: (deps.shown ?? deps.threads)(c, deps.look()).map((t) => stateOf(t, at)), started: coordinatorStartsOf(c), reminders: c.reminders?.length ?? 0, fresh: freshThreads(c), manages: deps.manages?.(c) !== false });
        const setup = deps.setup?.(c);
        return setup ? `${recap}\n\n${setup}` : recap;
      });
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
        return inPass(() => {
          const look = deps.look();
          // Already running and nothing said (two windows, a stale one, a double press): nothing to do, and no note past the pace.
          if (!notRunningOf.has(c.id) && (deps.chatLive(c, look) || (!!deps.chatRun && coordinatorChatWake(deps.chatRun(c)) === "running"))) return true;
          return lookAt(c, now(), look, true) > 0;
        });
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
