/**
 * The Inbox's watch over the threads each coordinator holds, its reminders and its waits (experimental switch
 * `coordinator`, docs/agent-guides/inbox-coordinator.md). Bun only (the Inbox). Keeping watch costs no tokens: the
 * Inbox reads what it already keeps (packages/shared/inbox/coordinator-watch.ts); no agent takes part in a look.
 *
 * Pace (plan: "about every 15 minutes with a digest while anything changed", "at most 4 turns an hour, usually
 * fewer"): the Inbox's own wakes of one coordinator, change notes and digests together, are at least
 * `COORDINATOR_WATCH_GAP_MS` (15 min) apart. When the gap allows, a thread that now needs the person or failed wakes it
 * at once with a change note (§3a), which also names any other news; otherwise, when anything a digest shows changed,
 * the digest (§3b) goes. Nothing changed: nothing goes. The last wake and the last digest are kept in the record
 * (`watched`), so an Inbox restart cannot wake it again inside the gap. Its own wakes (a reminder, a `wait` return)
 * share another clock: at most one a minute (`COORDINATOR_SELF_GAP_MS`, v2 §E).
 *
 * `wait`: a coordinator's waits read from one place, so the events one return held back (its `more`) come first with
 * the next `wait`, and an event a wait returned is never returned again; what a wait returned is also taken off the
 * Inbox's own notes and digests (v2 §E: nobody hears an event twice). A wait whose caller went away is dropped at once.
 * At most `COORDINATOR_WAITS_MAX` open per coordinator (the oldest ends, `replaced`); a `wait` forces a look at most
 * once per `COORDINATOR_WATCH_SETTLE_MS`. Its waits end (`ended`) once its chat agent's session ended.
 *
 * Quiet: nothing while the switch is off (no timer runs, nothing is written); nothing while the coordinator's chat
 * agent is not live (the person stopped it, or its session ended): a note would start it again, so its news, digest and
 * reminders wait until the person writes there and starts it; nothing for a thread the person took over, a thread it
 * let go of or marked done, or once it ended. A thread first read without a `told` (new, adopted, or held before this
 * build) is read silently. A look that throws is logged and the next goes on; a note that cannot be written waits for
 * the next gap; a note written whose `told` could not be saved is remembered here, so it is not told again.
 *
 * The recap (`recap`): under the newest of the person's own words in a coordinator's chat, its threads counted.
 */
import { isInboxActionReport, isInboxNote, type InboxRun } from "@plannotator/core/inbox-types";
import type { CoordinatorEvent, InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { coordinatorOfChat, isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { ageWords, chatPersonOf, listLineOf, personOf, showOf, stateOf, type CoordinatorChatIn, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { COORDINATOR_URGENT, coordinatorDigestChange, coordinatorEventsSince, coordinatorMovedAt, coordinatorPersonReplied, coordinatorToldAfterWait, coordinatorToldOf, coordinatorWatchNews, coordinatorWatchRead, coordinatorWatchThread, type CoordinatorEventHit } from "@plannotator/shared/inbox/coordinator-watch";
import { coordinatorDigest, coordinatorDurationWords, coordinatorIsoSeconds, coordinatorRecap, coordinatorReminderLine, coordinatorWatchLine, coordinatorWatchNote, type CoordinatorDigestThread } from "@plannotator/shared/inbox/coordinator-watch-words";
import type { CoordinatorTold, InboxCoordinatorStore } from "./inbox-coordinators";
import { coordinatorStartsOf } from "./inbox-coordinator-run";

export const COORDINATOR_WATCH_MS = 2 * 60_000;
export const COORDINATOR_WATCH_SETTLE_MS = 15_000;
export const COORDINATOR_WATCH_GAP_MS = 15 * 60_000;
export const COORDINATOR_SELF_GAP_MS = 60_000;
/** At most this many `wait`s open per coordinator; one more ends the oldest. */
export const COORDINATOR_WAITS_MAX = 4;

/** `L`: what one look reads once and shares between a coordinator's threads and its chat (the Inbox's list model). */
export interface CoordinatorWatchDeps<L = unknown> {
  /** The experimental switch, read on every look. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** Read once per look (and per recap), handed to `threads` and `chatLive`. */
  look: () => L;
  /** The threads a coordinator holds live, read as its commands read them. */
  threads: (c: InboxCoordinator, look: L) => CoordinatorThreadIn[];
  /** A thread's newest launch's run line (`launch.threadRun`): null when the Inbox runs none there, or it is live and idle. */
  run: (threadId: string) => InboxRun | null;
  /** The launch record says the coordinator stopped the thread's agent (`stopped_by_coordinator_at`). Absent: never. */
  ownStop?: (threadId: string) => boolean;
  /** The person took the thread over with a session of their own (`launch.rootRun(…).taken_over`). */
  takenOver: (threadId: string) => boolean;
  /** The session that owns a thread now (`store.threadOwner`). */
  owner: (threadId: string) => { host: string | null; session: string } | null;
  /** The chat's agent session is live and not stopped: a note would never start it again. */
  chatLive: (c: InboxCoordinator, look: L) => boolean;
  /** The chat as the commands read it (the person's view). */
  chat: (c: InboxCoordinator) => CoordinatorChatIn;
  /** Writes the note in the chat to its agent; false when it could not. */
  note: (c: InboxCoordinator, to: { host: string; session: string }, body: string) => boolean;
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
  /** More than `COORDINATOR_WAITS_MAX` waits were open: this, the oldest, ended. */
  | { replaced: true };

export interface CoordinatorWatch {
  /** Something changed in the store, a run line or the switch: look again soon. */
  changed(): void;
  /** Look now; answers how many notes it wrote. */
  check(): number;
  /** The recap for a message the person wrote, or null (not a coordinator's chat, not the newest of their words, the switch off). */
  recap(message: { id: string; thread_id: string; author: { kind: string }; ack_of?: string | null; action_report?: readonly string[] | null; coordinator_note?: unknown }): string | null;
  /**
   * `wait`: resolves on the first event after it began (the events the last return held back first), on its timeout,
   * once the coordinator or its chat's session ended, or when newer waits push it out. `signal`: its request; once
   * aborted, the wait is dropped.
   */
  wait(coordinatorId: string, filter: { thread: string | null; on: readonly CoordinatorEvent[] | null }, timeoutMs: number, signal?: AbortSignal): Promise<CoordinatorWaitResult>;
  close(): void;
}

interface Waiter {
  c: string;
  filter: { thread: string | null; on: readonly CoordinatorEvent[] | null };
  /** Events after this (ms) are its to return. */
  from: number;
  timer: unknown;
  resolve: (result: CoordinatorWaitResult) => void;
  signal?: AbortSignal;
}

/** Per coordinator, where its waits read from. */
interface WaitPlace {
  /** The floor of the events the last return held back (`more`), while `held`. */
  from: number;
  held: boolean;
  /** Events a wait returned (`thread event at`): never returned again. */
  returned: Set<string>;
  /** The last look before its last wait ended: events after it may not have been seen by any wait. */
  lastEnd: number | null;
  lookedAt: number;
}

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
  const clock = deps.clock ?? coordinatorSinceWords;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const handle = setTimeout(fn, ms);
      (handle as { unref?: () => void }).unref?.();
      return handle;
    });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  /** Per coordinator: its last Inbox wake and its last digest (also in the record, `watched`), its last self-wake, where its waits read from. */
  const lastWake = new Map<string, number>();
  const lastDigest = new Map<string, number>();
  const lastSelf = new Map<string, number>();
  const places = new Map<string, WaitPlace>();
  const waiters = new Set<Waiter>();
  /** What the watch told per coordinator and thread, kept here too: a `told` the record could not save is not told again. */
  const toldHere = new Map<string, Map<string, { told: NonNullable<CoordinatorThreadIn["entry"]["told"]>; at: number }>>();
  let lastForced = Number.NEGATIVE_INFINITY;
  let soon: unknown = null;
  let soonAt = Number.POSITIVE_INFINITY;
  let tick: unknown = null;
  let closed = false;

  const placeOf = (c: string) => {
    let p = places.get(c);
    if (!p) places.set(c, (p = { from: now(), held: false, returned: new Set(), lastEnd: null, lookedAt: now() }));
    return p;
  };
  const kept = (c: InboxCoordinator, ms: number | undefined, field: "wake_at" | "digest_at") => ms ?? (Date.parse(c.watched?.[field] ?? "") || undefined);

  /** What the watch last told of `t`: the record's, or the one kept here when that is newer (the record could not save it). */
  const wasOf = (c: InboxCoordinator, t: CoordinatorThreadIn) => {
    const was = t.entry.told ?? null;
    const here = toldHere.get(c.id)?.get(t.entry.thread_id);
    if (here && here.at >= Date.parse(t.entry.added_at) && (!was || here.at >= Date.parse(was.at))) return here.told;
    return was;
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
  const setWatched = (c: InboxCoordinator, watched: { wake_at?: string; digest_at?: string }) => {
    try {
      deps.coordinators.setWatched(c.id, watched);
    } catch (error) {
      deps.log(`[coordinator watch] the watch's times for ${c.id} could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const live = () => deps.coordinators.list().filter(isLiveCoordinator);
  const watched = (c: InboxCoordinator) => c.managed.some(isLiveEntry) || (c.reminders?.length ?? 0) > 0 || [...waiters].some((w) => w.c === c.id);
  const isActive = () => !closed && deps.on() && live().some(watched);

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

  const told = (thread_id: string, read: ReturnType<typeof coordinatorWatchRead>, was: CoordinatorThreadIn["entry"]["told"]): CoordinatorTold => ({ thread_id, ...coordinatorToldOf(read, was) });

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

  /** The reminders of `c` due now, each with what fired it; one on a thread it no longer holds says it was dropped. */
  const dueReminders = (c: InboxCoordinator, threads: CoordinatorThreadIn[], at: number, runOf: (id: string) => InboxRun | null, ownStop: (id: string) => boolean) => {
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
      const id = t.entry.thread_id;
      const hit = coordinatorEventsSince(t, runOf(id), Date.parse(r.created_at), at, r.quiet_ms ?? 0, ownStop(id)).find((h) => h.event === want);
      if (hit) due.push({ id: r.id, line: coordinatorReminderLine({ id: r.id, note: r.note, hit: { thread: coordinatorWatchThread(t), detail: hit.detail }, at: null }) });
    }
    return due;
  };

  const resolveWaits = (c: InboxCoordinator, threads: CoordinatorThreadIn[], at: number, runOf: (id: string) => InboxRun | null, ownStop: (id: string) => boolean) => {
    const place = placeOf(c.id);
    place.lookedAt = at;
    const mine = [...waiters].filter((x) => x.c === c.id);
    if (mine.length === 0) return;
    const from = Math.min(...mine.map((w) => w.from));
    const events = threads.map((t) => ({ t, hits: coordinatorEventsSince(t, runOf(t.entry.thread_id), from, at, 0, ownStop(t.entry.thread_id)).filter((hit) => hit.at <= at && !place.returned.has(eventId(t.entry.thread_id, hit))) }));
    for (const w of mine) {
      if (w.signal?.aborted) {
        dropWait(w);
        continue;
      }
      const hits: { hit: CoordinatorEventHit; t: CoordinatorThreadIn }[] = [];
      for (const { t, hits: all } of events) {
        if (w.filter.thread && t.entry.thread_id !== w.filter.thread) continue;
        for (const hit of all) if (hit.at > w.from && (w.filter.on ? w.filter.on.includes(hit.event) : hit.event !== "quiet") && !place.returned.has(eventId(t.entry.thread_id, hit))) hits.push({ hit, t });
      }
      if (hits.length === 0) continue;
      const last = lastSelf.get(c.id);
      if (last !== undefined && at - last < COORDINATOR_SELF_GAP_MS) {
        // Held by the pace: the next wait returns them first, if this one ends before.
        place.from = place.held ? Math.min(place.from, w.from) : w.from;
        place.held = true;
        lookIn(COORDINATOR_SELF_GAP_MS - (at - last));
        continue;
      }
      hits.sort((a, b) => a.hit.at - b.hit.at);
      const first = hits[0]!;
      const thread = first.t.entry.thread_id;
      lastSelf.set(c.id, at);
      place.returned.add(eventId(thread, first.hit));
      if (place.returned.size > 500) place.returned.delete(place.returned.values().next().value!);
      if (hits.length > 1) {
        place.from = place.held ? Math.min(place.from, w.from) : w.from;
        place.held = true;
      } else place.held = false;
      // What it now heard from its wait is not told again in a note or a digest (v2 §E).
      const was = wasOf(c, first.t);
      const after = coordinatorToldAfterWait(coordinatorWatchRead(first.t, runOf(thread), at, ownStop(thread)), was, first.hit.event);
      if (after) setTold(c, [{ thread_id: thread, ...after }], at);
      finishWait(w, { event: first.hit.event, thread, name: coordinatorWatchThread(first.t).name, detail: first.hit.detail, at: coordinatorIsoSeconds(new Date(first.hit.at).toISOString()), more: hits.length - 1 });
    }
  };

  const finishWait = (w: Waiter, result: CoordinatorWaitResult) => {
    if (!waiters.delete(w)) return;
    clearTimer(w.timer);
    const place = places.get(w.c);
    if (place) place.lastEnd = place.lookedAt;
    w.resolve(result);
  };
  /** Its caller went away: gone at once, so it neither takes an event nor the minute's slot. */
  const dropWait = (w: Waiter) => finishWait(w, { ended: true });

  /** One coordinator's look; answers whether it wrote a note. */
  const lookAt = (c: InboxCoordinator, at: number, look: L): number => {
    const threads = deps.threads(c, look);
    const memo = <T>(fn: (id: string) => T) => {
      const seen = new Map<string, T>();
      return (id: string) => (seen.has(id) ? seen.get(id)! : (seen.set(id, fn(id)), seen.get(id)!));
    };
    const runOf = memo(deps.run);
    const ownStop = memo((id) => deps.ownStop?.(id) === true);
    const chatLive = deps.chatLive(c, look);
    // Its chat's session ended: its waits end too (`wait` exits 3), so a watch loop it left behind stops.
    if (!chatLive) for (const w of [...waiters]) if (w.c === c.id) finishWait(w, { ended: true });
    resolveWaits(c, threads, at, runOf, ownStop);
    const to = deps.owner(c.thread_id);
    const seed: CoordinatorTold[] = [];
    const news: { thread_id: string; line: string; urgent: boolean; told: CoordinatorTold }[] = [];
    const changes = new Map<string, string>();
    const reads = new Map<string, ReturnType<typeof coordinatorWatchRead>>();
    const wases = new Map<string, CoordinatorThreadIn["entry"]["told"]>();
    for (const t of threads) {
      const id = t.entry.thread_id;
      const read = coordinatorWatchRead(t, runOf(id), at, ownStop(id));
      reads.set(id, read);
      const was = wasOf(c, t);
      wases.set(id, was);
      // First read (new, adopted, or held before this build), or a thread the person took over: read silently.
      if (!was || deps.takenOver(id)) {
        if (!was || was.seen !== read.fingerprint) seed.push(told(id, read, was));
        continue;
      }
      const thread = coordinatorWatchThread(t);
      const lines = [...(coordinatorWatchNews(read, was) && read.change ? [coordinatorWatchLine(thread, read.change)] : []), ...(coordinatorPersonReplied(read, was) ? [coordinatorWatchLine(thread, "replied")] : [])];
      if (lines.length) news.push(...lines.map((line) => ({ thread_id: id, line, urgent: coordinatorWatchNews(read, was) && COORDINATOR_URGENT.has(read.state), told: told(id, read, was) })));
      const change = coordinatorDigestChange(read, was);
      if (change) changes.set(id, change);
    }
    setTold(c, seed, at);
    if (!chatLive || !to?.host) return 0;
    const target = { host: to.host, session: to.session };
    let written = 0;
    // Its reminders: their own clock, one wake a minute at most for all that are due.
    const due = dueReminders(c, threads, at, runOf, ownStop);
    if (due.length) {
      const last = lastSelf.get(c.id);
      if (last !== undefined && at - last < COORDINATOR_SELF_GAP_MS) lookIn(COORDINATOR_SELF_GAP_MS - (at - last));
      else {
        lastSelf.set(c.id, at);
        if (deps.note(c, target, due.map((d) => d.line).join("\n"))) {
          deps.coordinators.forgetReminders(c.id, due.map((d) => d.id));
          written += 1;
        } else deps.log(`[coordinator watch] a reminder for ${c.id} could not be written; tried again in a minute`);
      }
    }
    if (news.length === 0 && changes.size === 0) return written;
    const last = kept(c, lastWake.get(c.id), "wake_at");
    if (last !== undefined && at - last < COORDINATOR_WATCH_GAP_MS) {
      lookIn(COORDINATOR_WATCH_GAP_MS - (at - last));
      return written;
    }
    lastWake.set(c.id, at);
    setWatched(c, { wake_at: new Date(at).toISOString() });
    if (news.some((n) => n.urgent)) {
      if (!deps.note(c, target, coordinatorWatchNote(news.map((n) => n.line)))) {
        deps.log(`[coordinator watch] a note for ${c.id} could not be written; tried again in ${COORDINATOR_WATCH_GAP_MS / 60_000} min`);
        return written;
      }
      const named = new Map(news.map((n) => [n.thread_id, n.told]));
      setTold(c, [...named.values()], at);
      return written + 1;
    }
    const chat = deps.chat(c);
    const lastHere = Date.parse(chatPersonOf(chat).last_here ?? "");
    const body = coordinatorDigest({
      threads: threads.map((t) => digestThread(t, chat, changes.get(t.entry.thread_id) ?? null, at)),
      since: clock(kept(c, lastDigest.get(c.id), "digest_at") ?? (Date.parse(c.created_at) || at), at),
      last_here: Number.isFinite(lastHere) ? ageWords(at - lastHere) : null,
      // The changed threads that moved since the person was last in the chat.
      unseen: Number.isFinite(lastHere) ? threads.filter((t) => changes.has(t.entry.thread_id) && coordinatorMovedAt(t) > lastHere).length : 0,
    });
    if (!deps.note(c, target, body)) {
      deps.log(`[coordinator watch] a digest for ${c.id} could not be written; tried again in ${COORDINATOR_WATCH_GAP_MS / 60_000} min`);
      return written;
    }
    lastDigest.set(c.id, at);
    setWatched(c, { digest_at: new Date(at).toISOString() });
    setTold(c, threads.filter((t) => !deps.takenOver(t.entry.thread_id)).map((t) => told(t.entry.thread_id, reads.get(t.entry.thread_id)!, wases.get(t.entry.thread_id) ?? null)), at);
    return written + 1;
  };

  function check(): number {
    if (closed) return 0;
    let written = 0;
    try {
      if (!deps.on()) {
        for (const w of [...waiters]) finishWait(w, { ended: true });
        arm();
        return 0;
      }
      const at = now();
      const coordinators = live();
      for (const w of [...waiters]) if (!coordinators.some((c) => c.id === w.c)) finishWait(w, { ended: true });
      const watching = coordinators.filter(watched);
      // The Inbox's list model, read once for every coordinator of this look.
      const look = watching.length ? deps.look() : (null as L);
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
    if (!closed) arm();
  });
  // A look soon after the Inbox starts: news that came while it was down is told then.
  if (arm()) lookIn(COORDINATOR_WATCH_SETTLE_MS);

  return {
    changed() {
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
      return coordinatorRecap({ states: deps.threads(c, deps.look()).map((t) => stateOf(t, at)), started: coordinatorStartsOf(c, at), reminders: c.reminders?.length ?? 0 });
    },
    wait(coordinatorId, filter, timeoutMs, signal) {
      return new Promise((resolve) => {
        if (closed || !deps.on() || signal?.aborted) return resolve({ ended: true });
        const at = now();
        const place = placeOf(coordinatorId);
        const open = [...waiters].filter((w) => w.c === coordinatorId);
        // Held events first; else from the last look before its last wait ended (a loop's next wait misses nothing in
        // between), never more than a tick and a settle back; else from now.
        const from = place.held ? place.from : open.length === 0 && place.lastEnd !== null ? Math.max(place.lastEnd, at - COORDINATOR_WATCH_MS - COORDINATOR_WATCH_SETTLE_MS) : at;
        const w: Waiter = { c: coordinatorId, filter, from: Math.min(from, at), timer: null, resolve, signal };
        w.timer = setTimer(() => finishWait(w, { event: "timeout", waited: coordinatorDurationWords(timeoutMs) }), timeoutMs);
        signal?.addEventListener("abort", () => dropWait(w), { once: true });
        waiters.add(w);
        for (const old of open.slice(0, Math.max(0, open.length + 1 - COORDINATOR_WAITS_MAX))) finishWait(old, { replaced: true });
        arm();
        // A look now, at most once per settle: a spinning caller cannot force a look on every call.
        const since = at - lastForced;
        if (since >= COORDINATOR_WATCH_SETTLE_MS) {
          lastForced = at;
          lookIn(0);
        } else lookIn(COORDINATOR_WATCH_SETTLE_MS - since);
      });
    },
    close() {
      closed = true;
      unsubscribe();
      for (const w of [...waiters]) finishWait(w, { ended: true });
      if (soon !== null) clearTimer(soon);
      if (tick !== null) clearTimer(tick);
      soon = tick = null;
    },
  };
}
