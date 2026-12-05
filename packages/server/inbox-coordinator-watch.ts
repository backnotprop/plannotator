/**
 * The Inbox's watch over the threads each coordinator holds, its reminders and its waits (experimental switch
 * `coordinator`, docs/agent-guides/inbox-coordinator.md). Bun only (the Inbox). Keeping watch costs no tokens: the
 * Inbox reads what it already keeps (packages/shared/inbox/coordinator-watch.ts); no agent takes part in a look.
 *
 * Pace (plan: "about every 15 minutes with a digest while anything changed", "at most 4 turns an hour, usually
 * fewer"): the Inbox's own wakes of one coordinator, change notes and digests together, are at least
 * `COORDINATOR_WATCH_GAP_MS` (15 min) apart. When the gap allows, a thread that now needs the person or failed wakes it
 * at once with a change note (§3a), which also names any other news; otherwise, when anything a digest shows changed,
 * the digest (§3b) goes. Nothing changed: nothing goes. Its own wakes (a reminder, a `wait` return) share another clock:
 * at most one a minute (`COORDINATOR_SELF_GAP_MS`, v2 §E).
 *
 * Quiet: nothing while the switch is off (no timer runs, nothing is written); nothing while the coordinator's chat
 * agent is not live (the person stopped it, or its session ended): a note would start it again, so its news, digest and
 * reminders wait until the person writes there and starts it; nothing for a thread the person took over, a thread it
 * let go of or marked done, or once it ended. A thread first read without a `told` (new, adopted, or held before this
 * build) is read silently. A look that throws is logged and the next goes on; a note that cannot be written waits for
 * the next gap.
 *
 * The recap (`recap`): under the newest of the person's own words in a coordinator's chat, its threads counted.
 */
import { isInboxActionReport, isInboxNote, type InboxRun } from "@plannotator/core/inbox-types";
import type { CoordinatorEvent, InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { coordinatorOfChat, isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { ageWords, chatPersonOf, listLineOf, personOf, showOf, stateOf, type CoordinatorChatIn, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { COORDINATOR_URGENT, coordinatorDigestChange, coordinatorEventsSince, coordinatorPersonReplied, coordinatorWatchNews, coordinatorWatchRead, coordinatorWatchThread, type CoordinatorEventHit } from "@plannotator/shared/inbox/coordinator-watch";
import { coordinatorDigest, coordinatorDurationWords, coordinatorRecap, coordinatorReminderLine, coordinatorWatchLine, coordinatorWatchNote, type CoordinatorDigestThread } from "@plannotator/shared/inbox/coordinator-watch-words";
import type { CoordinatorTold, InboxCoordinatorStore } from "./inbox-coordinators";
import { coordinatorStartsOf } from "./inbox-coordinator-run";

export const COORDINATOR_WATCH_MS = 2 * 60_000;
export const COORDINATOR_WATCH_SETTLE_MS = 15_000;
export const COORDINATOR_WATCH_GAP_MS = 15 * 60_000;
export const COORDINATOR_SELF_GAP_MS = 60_000;

export interface CoordinatorWatchDeps {
  /** The experimental switch, read on every look. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** The threads a coordinator holds live, read as its commands read them. */
  threads: (c: InboxCoordinator) => CoordinatorThreadIn[];
  /** A thread's newest launch's run line (`launch.threadRun`): null when the Inbox runs none there, or it is live and idle. */
  run: (threadId: string) => InboxRun | null;
  /** The person took the thread over with a session of their own (`launch.rootRun(…).taken_over`). */
  takenOver: (threadId: string) => boolean;
  /** The session that owns a thread now (`store.threadOwner`). */
  owner: (threadId: string) => { host: string | null; session: string } | null;
  /** The chat's agent session is live and not stopped: a note would never start it again. */
  chatLive: (c: InboxCoordinator) => boolean;
  /** The chat as the commands read it (the person's view). */
  chat: (c: InboxCoordinator) => CoordinatorChatIn;
  /** Writes the note in the chat to its agent; false when it could not. */
  note: (c: InboxCoordinator, to: { host: string; session: string }, body: string) => boolean;
  log: (line: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** The time of day a digest names ("09:15"). */
  clock?: (ms: number) => string;
}

export type CoordinatorWaitResult =
  | { event: CoordinatorEvent; thread: string; name: string; detail: string; at: string; more: number }
  | { event: "timeout"; waited: string }
  | { ended: true };

export interface CoordinatorWatch {
  /** Something changed in the store, a run line or the switch: look again soon. */
  changed(): void;
  /** Look now; answers how many notes it wrote. */
  check(): number;
  /** The recap for a message the person wrote, or null (not a coordinator's chat, not the newest of their words, the switch off). */
  recap(message: { id: string; thread_id: string; author: { kind: string }; ack_of?: string | null; action_report?: readonly string[] | null; coordinator_note?: unknown }): string | null;
  /** `wait`: resolves on the first event after it began (or after the last return), on its timeout, or once the coordinator ended. */
  wait(coordinatorId: string, filter: { thread: string | null; on: readonly CoordinatorEvent[] | null }, timeoutMs: number): Promise<CoordinatorWaitResult>;
  close(): void;
}

interface Waiter {
  c: string;
  filter: { thread: string | null; on: readonly CoordinatorEvent[] | null };
  since: number;
  timeoutMs: number;
  timer: unknown;
  resolve: (result: CoordinatorWaitResult) => void;
}

const localClock = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
const firstSentence = (text: string | undefined) => (text ? (text.match(/^.*?[.?!](?=\s|$)/)?.[0] ?? text) : null);

export function createCoordinatorWatch(deps: CoordinatorWatchDeps): CoordinatorWatch {
  const now = deps.now ?? Date.now;
  const clock = deps.clock ?? localClock;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const handle = setTimeout(fn, ms);
      (handle as { unref?: () => void }).unref?.();
      return handle;
    });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  /** Per coordinator: its last Inbox wake, its last digest, its last self-wake, and where its waits read from. */
  const lastWake = new Map<string, number>();
  const lastDigest = new Map<string, number>();
  const lastSelf = new Map<string, number>();
  const cursor = new Map<string, number>();
  const waiters = new Set<Waiter>();
  let soon: unknown = null;
  let soonAt = Number.POSITIVE_INFINITY;
  let tick: unknown = null;
  let closed = false;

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

  const told = (thread_id: string, read: ReturnType<typeof coordinatorWatchRead>): CoordinatorTold => ({ thread_id, state: read.state, key: read.key, person: read.person, seen: read.fingerprint });

  const digestThread = (c: InboxCoordinator, t: CoordinatorThreadIn, chat: CoordinatorChatIn, changed: string | null, at: number): CoordinatorDigestThread => {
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

  /** The reminders of `c` due now, each with what fired it; reminders on a thread it no longer holds are dropped. */
  const dueReminders = (c: InboxCoordinator, threads: CoordinatorThreadIn[], at: number) => {
    const due: { id: string; line: string }[] = [];
    const gone: string[] = [];
    for (const r of c.reminders ?? []) {
      if (r.kind === "at") {
        if (Date.parse(r.at ?? "") <= at) due.push({ id: r.id, line: coordinatorReminderLine({ id: r.id, note: r.note, hit: null, at: r.at ?? null }) });
        continue;
      }
      const t = threads.find((x) => x.entry.thread_id === r.thread_id);
      if (!t) {
        gone.push(r.id);
        continue;
      }
      const want = r.kind === "quiet" ? "quiet" : r.on;
      const hit = coordinatorEventsSince(t, deps.run(t.entry.thread_id), Date.parse(r.created_at), at, r.quiet_ms ?? 0).find((h) => h.event === want);
      if (hit) due.push({ id: r.id, line: coordinatorReminderLine({ id: r.id, note: r.note, hit: { thread: coordinatorWatchThread(t), detail: hit.detail }, at: null }) });
    }
    if (gone.length) deps.coordinators.forgetReminders(c.id, gone);
    return due;
  };

  const resolveWaits = (c: InboxCoordinator, threads: CoordinatorThreadIn[], at: number) => {
    for (const w of [...waiters].filter((x) => x.c === c.id)) {
      const from = Math.max(w.since, cursor.get(c.id) ?? 0);
      const hits: { hit: CoordinatorEventHit; t: CoordinatorThreadIn }[] = [];
      for (const t of threads) {
        if (w.filter.thread && t.entry.thread_id !== w.filter.thread) continue;
        for (const hit of coordinatorEventsSince(t, deps.run(t.entry.thread_id), from, at)) if (hit.at <= at && (w.filter.on ? w.filter.on.includes(hit.event) : hit.event !== "quiet")) hits.push({ hit, t });
      }
      if (hits.length === 0) continue;
      const last = lastSelf.get(c.id);
      if (last !== undefined && at - last < COORDINATOR_SELF_GAP_MS) {
        lookIn(COORDINATOR_SELF_GAP_MS - (at - last));
        continue;
      }
      hits.sort((a, b) => a.hit.at - b.hit.at);
      const first = hits[0]!;
      lastSelf.set(c.id, at);
      cursor.set(c.id, first.hit.at);
      finishWait(w, { event: first.hit.event, thread: first.t.entry.thread_id, name: coordinatorWatchThread(first.t).name, detail: first.hit.detail, at: new Date(first.hit.at).toISOString(), more: hits.length - 1 });
    }
  };

  const finishWait = (w: Waiter, result: CoordinatorWaitResult) => {
    if (!waiters.delete(w)) return;
    clearTimer(w.timer);
    w.resolve(result);
  };

  /** One coordinator's look; answers whether it wrote a note. */
  const lookAt = (c: InboxCoordinator, at: number): number => {
    const threads = deps.threads(c);
    resolveWaits(c, threads, at);
    const chatLive = deps.chatLive(c);
    const to = deps.owner(c.thread_id);
    const seed: CoordinatorTold[] = [];
    const news: { thread_id: string; line: string; urgent: boolean; told: CoordinatorTold }[] = [];
    const changes = new Map<string, string>();
    const reads = new Map<string, ReturnType<typeof coordinatorWatchRead>>();
    for (const t of threads) {
      const id = t.entry.thread_id;
      const read = coordinatorWatchRead(t, deps.run(id), at);
      reads.set(id, read);
      const was = t.entry.told ?? null;
      // First read (new, adopted, or held before this build), or a thread the person took over: read silently.
      if (!was || deps.takenOver(id)) {
        if (!was || was.seen !== read.fingerprint) seed.push(told(id, read));
        continue;
      }
      const thread = coordinatorWatchThread(t);
      const lines = [...(coordinatorWatchNews(read, was) && read.change ? [coordinatorWatchLine(thread, read.change)] : []), ...(coordinatorPersonReplied(read, was) ? [coordinatorWatchLine(thread, "replied")] : [])];
      if (lines.length) news.push(...lines.map((line) => ({ thread_id: id, line, urgent: coordinatorWatchNews(read, was) && COORDINATOR_URGENT.has(read.state), told: told(id, read) })));
      const change = coordinatorDigestChange(read, was);
      if (change) changes.set(id, change);
    }
    if (seed.length) deps.coordinators.setTold(c.id, seed, new Date(at));
    if (!chatLive || !to?.host) return 0;
    const target = { host: to.host, session: to.session };
    let written = 0;
    // Its reminders: their own clock, one wake a minute at most for all that are due.
    const due = dueReminders(c, threads, at);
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
    const last = lastWake.get(c.id);
    if (last !== undefined && at - last < COORDINATOR_WATCH_GAP_MS) {
      lookIn(COORDINATOR_WATCH_GAP_MS - (at - last));
      return written;
    }
    lastWake.set(c.id, at);
    if (news.some((n) => n.urgent)) {
      if (!deps.note(c, target, coordinatorWatchNote(news.map((n) => n.line)))) {
        deps.log(`[coordinator watch] a note for ${c.id} could not be written; tried again in ${COORDINATOR_WATCH_GAP_MS / 60_000} min`);
        return written;
      }
      const named = new Map(news.map((n) => [n.thread_id, n.told]));
      deps.coordinators.setTold(c.id, [...named.values()], new Date(at));
      return written + 1;
    }
    const chat = deps.chat(c);
    const lastHere = chatPersonOf(chat).last_here;
    const body = coordinatorDigest({
      threads: threads.map((t) => digestThread(c, t, chat, changes.get(t.entry.thread_id) ?? null, at)),
      since: clock(lastDigest.get(c.id) ?? (Date.parse(c.created_at) || at)),
      last_here: lastHere ? ageWords(at - Date.parse(lastHere)) : null,
    });
    if (!deps.note(c, target, body)) {
      deps.log(`[coordinator watch] a digest for ${c.id} could not be written; tried again in ${COORDINATOR_WATCH_GAP_MS / 60_000} min`);
      return written;
    }
    lastDigest.set(c.id, at);
    deps.coordinators.setTold(c.id, threads.filter((t) => !deps.takenOver(t.entry.thread_id)).map((t) => told(t.entry.thread_id, reads.get(t.entry.thread_id)!)), new Date(at));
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
      for (const c of coordinators) {
        if (!watched(c)) continue;
        try {
          written += lookAt(c, at);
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
      return coordinatorRecap({ states: deps.threads(c).map((t) => stateOf(t, at)), started: coordinatorStartsOf(c, at), reminders: c.reminders?.length ?? 0 });
    },
    wait(coordinatorId, filter, timeoutMs) {
      return new Promise((resolve) => {
        if (closed || !deps.on()) return resolve({ ended: true });
        const w: Waiter = { c: coordinatorId, filter, since: now(), timeoutMs, timer: null, resolve };
        w.timer = setTimer(() => finishWait(w, { event: "timeout", waited: coordinatorDurationWords(timeoutMs) }), timeoutMs);
        waiters.add(w);
        arm();
        lookIn(0);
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
