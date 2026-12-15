/**
 * The subagents of the Claude Code sessions on this computer (experimental switch `subagents`,
 * docs/agent-guides/inbox-subagents.md): who they are, the thread they belong to, and what each does now.
 *
 * In memory only, told by each session's own connection (`bridge/event`, type `subagents`). A session starts thousands
 * of subagents in a few weeks, so none is a record, a list row or a notification: each belongs to the thread its
 * session wrote in last when it was first heard of, and only a window showing that thread reads it.
 */
import { inboxStepsProgress } from "@plannotator/core/inbox-types";
import { inboxStepText, type InboxRunSteps } from "@plannotator/core/inbox-run-steps";
import { inboxSubagentUnfinished, type InboxSubagentView, type InboxSubagentViewState, type InboxSubagentWork, type InboxThreadSubagents } from "@plannotator/core/inbox-subagents";
import { INBOX_SUBAGENT_REPORT_MAX, INBOX_SUBAGENTS_MAX } from "@plannotator/shared/inbox/connection";
import { createRunSteps } from "./inbox-run-steps";
import { createRunStepFeeds } from "./inbox-run-steps-feed";

/** A thread's windows hear of a change at most this often, whatever the number of subagents. */
export const INBOX_SUBAGENTS_FRAME_MS = 1_000;
/** How many finished ones keep their steps per session, the newest; also how many a thread's read names unless asked for all. */
export const INBOX_SUBAGENTS_ENDED_KEPT = 50;

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const TOLD_STATES: readonly string[] = ["working", "waiting", "done", "failed", "stopped"];

interface Held {
  id: string;
  name: string;
  type?: string;
  state: InboxSubagentViewState;
  parent?: string;
  thread: string | null;
  started_at: number;
  ended_at?: number;
}

export interface InboxSubagentsOptions {
  on(): boolean;
  /** The thread this session wrote in last; null when it wrote in none. */
  threadOf(session: string): string | null;
  isLive(session: string): boolean;
  /** What each made of its own in a thread, by address (inbox-subagent-work.ts). Absent: nothing. */
  work?(thread: string): ReadonlyMap<string, InboxSubagentWork>;
  now?: () => number;
  frameMs?: number;
}

/** One subagent's run ended: told once, and again when it was resumed and ends again. */
export interface InboxSubagentEnd {
  thread: string;
  /** `<session>.<subagent id>`. */
  address: string;
  name: string;
  state: "done" | "failed" | "stopped";
  /** What it handed back; null when there is none. */
  report: string | null;
  at: number;
  /** Which of its ends this is, from 1. */
  end: number;
}

export type InboxSubagents = ReturnType<typeof createInboxSubagents>;

export function createInboxSubagents(options: InboxSubagentsOptions) {
  const now = options.now ?? Date.now;
  const frameMs = options.frameMs ?? INBOX_SUBAGENTS_FRAME_MS;
  // Its own steps, apart from the launches': those go to every window as they change, and a hundred of these would flood it.
  const steps = createRunSteps({ now, frameMs });
  const feeds = createRunStepFeeds(steps);
  const sessions = new Map<string, Map<string, Held>>();
  /** By address, for the ones whose steps are kept. */
  const reports = new Map<string, string>();
  const listeners = new Set<(threadId: string) => void>();
  const endListeners = new Set<(end: InboxSubagentEnd) => void>();
  /** By address: how often each ended. */
  const ends = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const toldAt = new Map<string, number>();

  const keyOf = (session: string, id: string) => `${session}.${id}`;
  const forget = (key: string) => {
    steps.forget(key);
    reports.delete(key);
  };

  const tell = (thread: string) => {
    if (timers.has(thread)) return;
    const say = () => {
      timers.delete(thread);
      toldAt.set(thread, now());
      for (const listener of listeners) listener(thread);
    };
    const wait = (toldAt.get(thread) ?? 0) + frameMs - now();
    if (wait <= 0) return say();
    const timer = setTimeout(say, wait);
    timer.unref?.();
    timers.set(thread, timer);
  };

  /** A session that had no thread when its subagents started may have one now. */
  const place = (session: string, held: Iterable<Held>) => {
    let thread: string | null | undefined;
    for (const one of held) {
      if (one.thread !== null) continue;
      if (thread === undefined) thread = options.threadOf(session);
      one.thread = thread;
    }
  };

  const takeList = (session: string, raw: readonly unknown[]): boolean => {
    const held = sessions.get(session) ?? new Map<string, Held>();
    sessions.set(session, held);
    let changed = false;
    const listed = new Set<string>();
    for (const one of raw.slice(0, INBOX_SUBAGENTS_MAX) as Record<string, unknown>[]) {
      if (!one || typeof one.id !== "string" || !AGENT_ID.test(one.id) || !TOLD_STATES.includes(String(one.state))) continue;
      listed.add(one.id);
      const before = held.get(one.id);
      const state = one.state as InboxSubagentViewState;
      const type = inboxStepText(one.type, 80);
      const next: Held = {
        id: one.id,
        name: inboxStepText(one.name, 80) || "Subagent",
        ...(type ? { type } : {}),
        state,
        ...(typeof one.parent === "string" && AGENT_ID.test(one.parent) && one.parent !== one.id ? { parent: one.parent } : {}),
        thread: before?.thread ?? null,
        started_at: before?.started_at ?? now(),
        // A finished one told to go on works again: its end is no longer its end.
        ...(inboxSubagentUnfinished(state) ? {} : { ended_at: before?.ended_at ?? now() }),
      };
      if (before && JSON.stringify(before) === JSON.stringify(next)) continue;
      held.set(one.id, next);
      if (!inboxSubagentUnfinished(state)) steps.turnEnd(keyOf(session, one.id));
      changed = true;
    }
    // Gone from Claude Code's list without a word of its end: done when its turn ended here, else paused. Never "done"
    // by guess: a session that came back after a restart lists none of the ones it was cut off from. One that waited
    // (for its own subagent) ended a turn to wait, so that end says nothing.
    for (const one of held.values()) {
      if (listed.has(one.id) || one.state === "paused" || !inboxSubagentUnfinished(one.state)) continue;
      const turn = steps.read(keyOf(session, one.id));
      const state = one.state !== "waiting" && turn?.ended_at !== undefined ? "done" : "paused";
      if (state === one.state) continue;
      one.state = state;
      if (state === "done") one.ended_at = turn!.ended_at;
      changed = true;
    }
    const ended = [...held.values()].filter((one) => !inboxSubagentUnfinished(one.state)).sort((a, b) => (b.ended_at ?? 0) - (a.ended_at ?? 0));
    for (const one of ended.slice(INBOX_SUBAGENTS_ENDED_KEPT)) forget(keyOf(session, one.id));
    return changed;
  };

  const takeSteps = (session: string, raw: readonly unknown[]): Set<string> => {
    const moved = new Set<string>();
    for (const one of raw.slice(0, INBOX_SUBAGENTS_MAX) as Record<string, unknown>[]) {
      if (!one || typeof one.id !== "string" || !Array.isArray(one.events)) continue;
      const held = sessions.get(session)?.get(one.id);
      if (!held) continue;
      const key = keyOf(session, one.id);
      // Heard of mid-turn (the switch turned on, this Inbox restarted): its turn has no start to wait for.
      const turn = steps.read(key);
      const begins = one.events.some((event) => (event as { kind?: unknown } | null)?.kind === "turn_start");
      // It goes on: what it said as it last stopped was not its report.
      if (begins) reports.delete(key);
      if (held.state === "working" && !begins && (!turn || turn.ended_at !== undefined)) steps.turnStart(key);
      feeds.claude(key, one.events);
      moved.add(one.id);
    }
    return moved;
  };

  const viewOf = (session: string, one: Held, live: boolean, work: InboxSubagentWork | undefined): InboxSubagentView => {
    const turn = steps.read(keyOf(session, one.id));
    const last = turn?.steps[turn.steps.length - 1];
    const asked = work?.sent.find((sent) => sent.open)?.message_id;
    return {
      key: keyOf(session, one.id),
      session,
      id: one.id,
      name: one.name,
      ...(one.type ? { type: one.type } : {}),
      state: !live && inboxSubagentUnfinished(one.state) ? "paused" : one.state,
      ...(one.parent && sessions.get(session)?.has(one.parent) ? { parent: keyOf(session, one.parent) } : {}),
      started_at: one.started_at,
      ...(one.ended_at !== undefined ? { ended_at: one.ended_at } : {}),
      ...(last ? { doing: { label: last.label, ...(last.detail ? { detail: last.detail } : {}) } } : {}),
      steps: turn?.count ?? 0,
      ...(work?.checklist.length ? { checklist: inboxStepsProgress(work.checklist) } : {}),
      ...(asked ? { asked } : {}),
    };
  };

  return {
    take(session: string, body: Record<string, unknown>): void {
      if (!options.on()) return;
      const before = new Map([...(sessions.get(session)?.values() ?? [])].map((one) => [one.id, one.state]));
      const changed = Array.isArray(body.agents) ? takeList(session, body.agents) : false;
      const moved = Array.isArray(body.steps) ? takeSteps(session, body.steps) : new Set<string>();
      const held = sessions.get(session);
      const reported = new Set<string>();
      for (const one of (Array.isArray(body.reports) ? body.reports.slice(0, INBOX_SUBAGENTS_MAX) : []) as Record<string, unknown>[]) {
        if (typeof one?.id !== "string" || typeof one.text !== "string" || !held?.has(one.id)) continue;
        reported.add(one.id);
        reports.set(keyOf(session, one.id), one.text.slice(0, INBOX_SUBAGENT_REPORT_MAX));
        moved.add(one.id);
      }
      if (!held || (!changed && moved.size === 0)) return;
      place(session, held.values());
      const threads = new Set<string>();
      for (const one of held.values()) if (one.thread && (changed || moved.has(one.id))) threads.add(one.thread);
      for (const thread of threads) tell(thread);
      for (const one of held.values()) {
        const was = before.get(one.id);
        const address = keyOf(session, one.id);
        if (inboxSubagentUnfinished(one.state)) {
          // Resumed: its last run's report is not this one's.
          if (was && !inboxSubagentUnfinished(was) && !reported.has(one.id)) reports.delete(address);
          continue;
        }
        // First heard of as ended (this Inbox restarted, the switch turned on): old news, unless its report comes with it.
        if (was ? !inboxSubagentUnfinished(was) : !reported.has(one.id)) continue;
        const end = (ends.get(address) ?? 0) + 1;
        ends.set(address, end);
        if (!one.thread) continue;
        const told: InboxSubagentEnd = { thread: one.thread, address, name: one.name, state: one.state as InboxSubagentEnd["state"], report: reports.get(address) ?? null, at: one.ended_at ?? now(), end };
        for (const listener of endListeners) listener(told);
      }
    },

    /** Each end as it comes (the coordinator's inbox keeps them). In memory here: a listener saves what it wants to last. */
    onEnd(listener: (end: InboxSubagentEnd) => void): () => void {
      endListeners.add(listener);
      return () => endListeners.delete(listener);
    },

    /**
     * A thread's subagents: the unfinished ones first as they started, then the ended, the newest end first. Of the ended
     * the newest ones and any with a question open, and how many more there are; `every`: all of them.
     */
    read(thread: string, open: string | null = null, every = false): InboxThreadSubagents {
      let out: InboxSubagentView[] = [];
      let shown: InboxRunSteps | null = null;
      let work: ReadonlyMap<string, InboxSubagentWork> | null = null;
      if (options.on()) {
        for (const [session, held] of sessions) {
          place(session, held.values());
          const here = [...held.values()].filter((one) => one.thread === thread);
          if (here.length === 0) continue;
          const live = options.isLive(session);
          work ??= options.work?.(thread) ?? new Map();
          for (const one of here) {
            out.push(viewOf(session, one, live, work.get(keyOf(session, one.id))));
            if (open === keyOf(session, one.id)) shown = steps.read(open);
          }
        }
      }
      const rank = (one: InboxSubagentView) => (inboxSubagentUnfinished(one.state) ? 0 : 1);
      out.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.started_at - b.started_at : (b.ended_at ?? 0) - (a.ended_at ?? 0)));
      const all = out.length;
      if (!every) {
        let ended = 0;
        out = out.filter((one) => inboxSubagentUnfinished(one.state) || one.asked || one.key === open || ++ended <= INBOX_SUBAGENTS_ENDED_KEPT);
      }
      const made = open ? work?.get(open) : undefined;
      // One that only waits has ended its turn too, with words that are no report yet.
      const report = out.some((one) => one.key === open && !inboxSubagentUnfinished(one.state)) ? reports.get(open!) : undefined;
      return { subagents: out, more_finished: all - out.length, open: shown, work: made || report ? { checklist: [], sent: [], ...made, ...(report ? { report } : {}) } : null, now: now() };
    },

    /** The thread this one belongs to: where its words go when it names none. Null: not known here. */
    threadOf(session: string, id: string): string | null {
      const held = sessions.get(session);
      if (held) place(session, held.values());
      return held?.get(id)?.thread ?? options.threadOf(session);
    },

    /** A message, a question or a checklist changed in a thread: its windows read again, when it has subagents. */
    moved(thread: string): void {
      if (!options.on()) return;
      for (const held of sessions.values()) for (const one of held.values()) if (one.thread === thread) return tell(thread);
    },

    subscribe(listener: (threadId: string) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close(): void {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      for (const [session, held] of sessions) for (const id of held.keys()) forget(keyOf(session, id));
      sessions.clear();
      listeners.clear();
      endListeners.clear();
      ends.clear();
    },
  };
}
