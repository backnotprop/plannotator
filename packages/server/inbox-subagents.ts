/**
 * The subagents of the Claude Code sessions on this computer (experimental switch `subagents`,
 * docs/agent-guides/inbox-subagents.md): who they are, the thread they belong to, and what each does now.
 *
 * Told by each session's own connection (`bridge/event`, type `subagents`). A session starts thousands of subagents in a
 * few weeks, so none is a record, a list row or a notification: each belongs to the thread the evidence places it in
 * (inbox-subagent-place.ts), none until there is some, and only a window showing that thread reads it. Who they are and how they stand is kept in one
 * file (`options.file`), so a restart of this Inbox or the computer forgets none; their steps and reports are in memory.
 */
import { inboxHostName, inboxStepsProgress } from "@plannotator/core/inbox-types";
import { latestRunStep, inboxStepText, type InboxRunSteps } from "@plannotator/core/inbox-run-steps";
import { inboxSubagentUnfinished, type InboxSubagentView, type InboxSubagentViewState, type InboxSubagentWork, type InboxThreadSubagents } from "@plannotator/core/inbox-subagents";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { INBOX_SUBAGENT_REPORT_MAX, INBOX_SUBAGENTS_MAX, inboxSubagentResumeText, type InboxSubagentOrder } from "@plannotator/shared/inbox/connection";
import { createRunSteps } from "./inbox-run-steps";
import { feedsWithEdits, type FileEdits } from "./inbox-file-edits";
import { createRunStepFeeds } from "./inbox-run-steps-feed";
import { createSubagentPlace, type SubagentPend, type SubagentPlaceDeps } from "./inbox-subagent-place";

/** A thread's windows hear of a change at most this often, whatever the number of subagents. */
export const INBOX_SUBAGENTS_FRAME_MS = 1_000;
/** How many finished ones keep their steps per session, the newest; also how many a thread's read names unless asked for all. */
export const INBOX_SUBAGENTS_ENDED_KEPT = 50;

/** One cut off longer ago than this is not picked up by itself: a person looking something up in an old session starts nothing. */
export const INBOX_SUBAGENT_RESUME_WITHIN_MS = 24 * 60 * 60_000;
/** At most this many are picked up at once per session; the next one goes as one is seen at work again. */
export const INBOX_SUBAGENT_RESUMES_AT_ONCE = 5;
/** An order no one carried out or refused is given up after this long. */
const ORDER_MS = 60_000;
/** The file says when a session was last heard of at least this exactly while its subagents work. */
const SAVE_EVERY_MS = 5 * 60_000;
/** A session not heard of for this long is dropped from the file. */
const KEPT_MS = 14 * 24 * 60 * 60_000;

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const TOLD_STATES: readonly string[] = ["working", "waiting", "done", "failed", "stopped"];

interface Held {
  id: string;
  name: string;
  type?: string;
  state: InboxSubagentViewState;
  parent?: string;
  thread: string | null;
  /** Placed on sure evidence: it stays (inbox-subagent-place.ts). */
  sure?: true;
  /** Not placed yet: its turn's evidence. */
  pend?: SubagentPend;
  started_at: number;
  ended_at?: number;
  /** The person stopped it, or the one that started it: what it starts after that is stopped too, until it is told to go on. */
  halted?: true;
  /** Cut off with its session and still to be picked up: kept, so another restart in between loses none. */
  resume?: true;
}

export interface InboxSubagentsOptions extends SubagentPlaceDeps {
  /** The switch `subagents`: writing to one, stopping one and picking them up again. Who they are and where is on for everyone. */
  on(): boolean;
  /** The thread this session wrote in last; null when it wrote in none: where an unplaced one's words go. */
  threadOf(session: string): string | null;
  isLive(session: string): boolean;
  /** What each made of its own in a thread, by address (inbox-subagent-work.ts). Absent: nothing. */
  work?(thread: string): ReadonlyMap<string, InboxSubagentWork>;
  /** The files they say they edit, for the windows that show them. */
  fileEdits?: FileEdits;
  /** Where who they are is kept. Absent: in memory only. */
  file?: string;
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
  const feeds = feedsWithEdits(createRunStepFeeds(steps), (key, said) => options.fileEdits?.take(key, () => ({ host: "claude-code", name: inboxHostName("claude-code") }), said));
  const placer = createSubagentPlace(options);
  const sessions = new Map<string, Map<string, Held>>();
  /** When each session was last heard of: how long its subagents have been cut off. */
  const heardAt = new Map<string, number>();
  /** Sessions whose connection can write to one and stop one. */
  const doers = new Set<string>();
  const orders = new Map<string, (InboxSubagentOrder & { since?: number })[]>();
  let orderCount = 0;
  const orderListeners = new Set<(session: string) => void>();
  let saving: ReturnType<typeof setTimeout> | null = null;
  let savedAt = now();

  const load = () => {
    if (!options.file) return;
    let kept: unknown;
    try {
      kept = (JSON.parse(readFileSync(options.file, "utf8")) as { sessions?: unknown }).sessions;
    } catch {
      return;
    }
    for (const [session, value] of Object.entries(kept && typeof kept === "object" ? kept : {}) as [string, { heard_at?: unknown; agents?: unknown }][]) {
      if (typeof value?.heard_at !== "number" || !Array.isArray(value.agents) || now() - value.heard_at > KEPT_MS) continue;
      heardAt.set(session, value.heard_at);
      const agents = (value.agents as Held[]).filter((one) => one && typeof one.id === "string" && AGENT_ID.test(one.id) && typeof one.name === "string" && typeof one.started_at === "number" && [...TOLD_STATES, "paused"].includes(one.state));
      const held = new Map(agents.map((one) => [one.id, { ...one, thread: typeof one.thread === "string" ? one.thread : null }]));
      sessions.set(session, held);
      placer.loaded(session, held.values());
    }
  };
  const save = () => {
    if (saving) clearTimeout(saving);
    saving = null;
    savedAt = now();
    if (!options.file) return;
    const out: Record<string, unknown> = {};
    for (const [session, held] of sessions) {
      if (held.size === 0 || now() - (heardAt.get(session) ?? 0) > KEPT_MS) continue;
      const all = [...held.values()];
      const ended = all.filter((one) => !inboxSubagentUnfinished(one.state)).sort((a, b) => (b.ended_at ?? 0) - (a.ended_at ?? 0));
      out[session] = { heard_at: heardAt.get(session) ?? now(), agents: [...all.filter((one) => inboxSubagentUnfinished(one.state)), ...ended.slice(0, INBOX_SUBAGENTS_ENDED_KEPT)] };
    }
    try {
      mkdirSync(dirname(options.file), { recursive: true });
      writeFileSync(`${options.file}.tmp`, JSON.stringify({ v: 1, sessions: out }), { mode: 0o600 });
      renameSync(`${options.file}.tmp`, options.file);
    } catch {
      // A full or read-only disk: they are only forgotten at the next restart.
    }
  };
  const saveSoon = () => {
    if (!options.file || saving) return;
    saving = setTimeout(save, 1_000);
    saving.unref?.();
  };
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

  const order = (session: string, id: string, op: InboxSubagentOrder["op"], more: Pick<InboxSubagentOrder, "text" | "along" | "with"> = {}) => {
    const list = (orders.get(session) ?? []).filter((one) => one.id !== id);
    list.push({ n: ++orderCount, id, op, ...more });
    orders.set(session, list);
  };
  const askOrders = (session: string) => {
    if (orders.get(session)?.length) for (const listener of orderListeners) listener(session);
  };
  /** Carried out, refused or too old: not said again. */
  const settleOrders = (session: string, refused: ReadonlySet<number>) => {
    const held = sessions.get(session);
    const left = (orders.get(session) ?? []).filter((one) => {
      const of = held?.get(one.id);
      const state = of?.state;
      if (!of || !state) return false;
      if (refused.has(one.n) || (one.since !== undefined && now() - one.since > ORDER_MS)) {
        delete of.resume;
        if (inboxSubagentUnfinished(state)) delete of.halted;
        return false;
      }
      return one.op === "stop" ? inboxSubagentUnfinished(state) : state === "paused";
    });
    if (left.length) orders.set(session, left);
    else orders.delete(session);
  };
  /** The ones to pick up now that their session is back, each told of the ones it had started that were cut off with it. */
  const pickUp = (session: string) => {
    const all = [...(sessions.get(session)?.values() ?? [])];
    const recent = doers.has(session) && now() - (heardAt.get(session) ?? now()) <= INBOX_SUBAGENT_RESUME_WITHIN_MS;
    for (const one of all) {
      if (!one.resume || orders.get(session)?.some((told) => told.id === one.id)) continue;
      if (recent && one.state === "paused") order(session, one.id, "resume", { text: inboxSubagentResumeText(all.filter((other) => other.parent === one.id && other.state === "paused")) });
      else delete one.resume;
    }
  };
  /** What one had started itself, however deep. */
  const startedBy = (session: string, id: string): Held[] => {
    const all = [...(sessions.get(session)?.values() ?? [])];
    const found = new Set([id]);
    const out: Held[] = [];
    for (let more = true; more; ) {
      more = false;
      for (const one of all) {
        if (found.has(one.id) || !one.parent || !found.has(one.parent)) continue;
        found.add(one.id);
        out.push(one);
        more = true;
      }
    }
    return out;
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

  /** Decides the ones whose evidence is in now; true when a place changed. */
  const place = (session: string): boolean => {
    const held = sessions.get(session);
    if (!held || !placer.settle(session, held)) return false;
    saveSoon();
    return true;
  };

  const takeList = (session: string, raw: readonly unknown[]): boolean => {
    const held = sessions.get(session) ?? new Map<string, Held>();
    sessions.set(session, held);
    let changed = false;
    const listed = new Set<string>();
    const fresh: Held[] = [];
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
        ...(before?.sure ? { sure: true as const } : {}),
        ...(before?.pend ? { pend: before.pend } : {}),
        started_at: before?.started_at ?? now(),
        // A finished one told to go on works again: its end is no longer its end.
        ...(inboxSubagentUnfinished(state) ? {} : { ended_at: before?.ended_at ?? now() }),
        ...(before?.halted && (inboxSubagentUnfinished(before.state) || !inboxSubagentUnfinished(state)) ? { halted: true } : {}),
      };
      if (before && JSON.stringify(before) === JSON.stringify(next)) continue;
      held.set(one.id, next);
      if (!before) {
        fresh.push(next);
        placer.started(session, next, Array.isArray(one.threads) ? one.threads.filter((id): id is string => typeof id === "string").slice(0, 8) : [], held.values());
      }
      if (!inboxSubagentUnfinished(state)) steps.turnEnd(keyOf(session, one.id));
      changed = true;
    }
    // Started by one the person stopped, and heard of only after the press: stopped with it.
    for (const one of fresh) {
      if (!one.parent || !held.get(one.parent)?.halted || !inboxSubagentUnfinished(one.state) || !doers.has(session)) continue;
      one.halted = true;
      order(session, one.id, "stop", { along: true });
    }
    // Gone from Claude Code's list without a word of its end: done when its turn ended here, else paused. Never "done"
    // by guess: a session that came back after a restart lists none of the ones it was cut off from. One that waited
    // (for its own subagent) ended a turn to wait, so that end says nothing.
    const cut: Held[] = [];
    for (const one of held.values()) {
      if (listed.has(one.id) || one.state === "paused" || !inboxSubagentUnfinished(one.state)) continue;
      const turn = steps.read(keyOf(session, one.id));
      const state = one.state !== "waiting" && turn?.ended_at !== undefined ? "done" : "paused";
      if (state === one.state) continue;
      one.state = state;
      if (state === "done") one.ended_at = turn!.ended_at;
      else cut.push(one);
      changed = true;
    }
    // One whose starter was cut off too is the starter's to pick up; one being stopped is nobody's.
    const cutIds = new Set(cut.map((one) => one.id));
    for (const one of cut) if (!one.halted && !(one.parent && cutIds.has(one.parent))) one.resume = true;
    if (cut.length > 0) pickUp(session);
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
    const last = turn && latestRunStep(turn.steps);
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
      ...(last ? { doing: { label: last.label, ...(last.description ? { description: last.description } : {}), ...(last.detail ? { detail: last.detail } : {}), at: last.at } } : {}),
      steps: turn?.count ?? 0,
      ...(work?.checklist.length ? { checklist: inboxStepsProgress(work.checklist) } : {}),
      ...(asked ? { asked } : {}),
      ...(options.on() && doers.has(session) ? { can: inboxSubagentUnfinished(one.state) ? ["tell", "stop"] : ["tell"] } : {}),
    };
  };

  const tellEnd = (session: string, one: Held) => {
    const address = keyOf(session, one.id);
    const end = (ends.get(address) ?? 0) + 1;
    ends.set(address, end);
    if (!one.thread) return;
    const told: InboxSubagentEnd = { thread: one.thread, address, name: one.name, state: one.state as InboxSubagentEnd["state"], report: reports.get(address) ?? null, at: one.ended_at ?? now(), end };
    for (const listener of endListeners) listener(told);
  };

  load();

  return {
    /** A poll of this session's connection: whether it can write to one and stop one. */
    polled(session: string, can: boolean): void {
      if (can) doers.add(session);
      else doers.delete(session);
    },

    /** This session, or this Inbox, was started anew: the ones still to be picked up are told again. */
    back(session: string): void {
      if (!options.on()) return;
      const left = (orders.get(session) ?? []).filter((one) => one.op === "stop");
      orders.set(session, left);
      pickUp(session);
    },

    /** Whether a reply for one of this session's goes straight to it. */
    direct: (session: string): boolean => doers.has(session),

    /** What this session's connection is to do now; said on every answer until it is settled. */
    ordersFor(session: string): InboxSubagentOrder[] {
      if (!options.on() || !doers.has(session)) return [];
      settleOrders(session, new Set());
      let resumes = 0;
      return (orders.get(session) ?? [])
        .filter((one) => one.op === "stop" || ++resumes <= INBOX_SUBAGENT_RESUMES_AT_ONCE)
        .map((one) => {
          one.since ??= now();
          const { since: _since, ...told } = one;
          return told;
        });
    },

    /** Something new to do for a session: its held poll is answered. */
    onOrders(listener: (session: string) => void): () => void {
      orderListeners.add(listener);
      return () => orderListeners.delete(listener);
    },

    /** The subagent a thread's window names by its key; null when it is not one of this thread's. */
    who(thread: string, key: string): { session: string; id: string; name: string } | null {
      if (!options.on()) return null;
      for (const [session, held] of sessions) {
        if (!key.startsWith(`${session}.`)) continue;
        place(session);
        const one = held.get(key.slice(session.length + 1));
        if (one && one.thread === thread) return { session, id: one.id, name: one.name };
      }
      return null;
    },

    /** The person pressed Stop: it and all it had started itself. False: not one of this thread's that is still to finish, or its session cannot. */
    stop(thread: string, key: string): boolean {
      const who = this.who(thread, key);
      const one = who && sessions.get(who.session)?.get(who.id);
      if (!who || !one || !inboxSubagentUnfinished(one.state)) return false;
      const live = options.isLive(who.session);
      if (live && one.state !== "paused" && !doers.has(who.session)) return false;
      const along = startedBy(who.session, who.id).filter((other) => inboxSubagentUnfinished(other.state));
      for (const each of [one, ...along]) {
        each.halted = true;
        delete each.resume;
        if (live && each.state !== "paused") {
          order(who.session, each.id, "stop", each !== one ? { along: true } : along.length > 0 ? { with: along.length } : {});
          continue;
        }
        // Nothing runs it: only never picked up again.
        each.state = "stopped";
        each.ended_at = now();
        if (each.thread) tell(each.thread);
        tellEnd(who.session, each);
      }
      settleOrders(who.session, new Set());
      saveSoon();
      askOrders(who.session);
      return true;
    },

    take(session: string, body: Record<string, unknown>): void {
      const before = new Map([...(sessions.get(session)?.values() ?? [])].map((one) => [one.id, one.state]));
      const changed = Array.isArray(body.agents) ? takeList(session, body.agents) : false;
      heardAt.set(session, now());
      const moved = Array.isArray(body.steps) ? takeSteps(session, body.steps) : new Set<string>();
      settleOrders(session, new Set((Array.isArray(body.refused) ? body.refused : []).filter((n): n is number => typeof n === "number")));
      if (changed || now() - savedAt > SAVE_EVERY_MS) saveSoon();
      askOrders(session);
      const held = sessions.get(session);
      const reported = new Set<string>();
      for (const one of (Array.isArray(body.reports) ? body.reports.slice(0, INBOX_SUBAGENTS_MAX) : []) as Record<string, unknown>[]) {
        if (typeof one?.id !== "string" || typeof one.text !== "string" || !held?.has(one.id)) continue;
        reported.add(one.id);
        reports.set(keyOf(session, one.id), one.text.slice(0, INBOX_SUBAGENT_REPORT_MAX));
        moved.add(one.id);
      }
      const placed = place(session);
      if (!held || (!changed && !placed && moved.size === 0)) return;
      const threads = new Set<string>();
      for (const one of held.values()) if (one.thread && (changed || placed || moved.has(one.id))) threads.add(one.thread);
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
        tellEnd(session, one);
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
      for (const [session, held] of sessions) {
        place(session);
        const here = [...held.values()].filter((one) => one.thread === thread);
        if (here.length === 0) continue;
        const live = options.isLive(session);
        work ??= options.work?.(thread) ?? new Map();
        for (const one of here) {
          out.push(viewOf(session, one, live, work.get(keyOf(session, one.id))));
          if (open === keyOf(session, one.id)) shown = steps.read(open);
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
      return { subagents: out, more_finished: all - out.length, placed: true, open: shown, work: made || report ? { checklist: [], sent: [], ...made, ...(report ? { report } : {}) } : null, now: now() };
    },

    /** When this one ended; null while it is unfinished or not known. */
    endedAt(session: string, id: string): number | null {
      const one = sessions.get(session)?.get(id);
      return one && !inboxSubagentUnfinished(one.state) ? (one.ended_at ?? null) : null;
    },

    /** The thread this one belongs to: where its words go when it names none. Null: not known here. */
    threadOf(session: string, id: string): string | null {
      place(session);
      return sessions.get(session)?.get(id)?.thread ?? options.threadOf(session);
    },

    /** The session, or one of its subagents (`by`), wrote a message, a question or a checklist in a thread. */
    wrote(session: string, thread: string, by: string | null): void {
      const one = by ? sessions.get(session)?.get(by) : undefined;
      if (by && !one) return;
      // Kept from its first write, so a subagent it starts later in the same turn has it.
      const held = sessions.get(session) ?? new Map<string, Held>();
      sessions.set(session, held);
      const placedNow = placer.wrote(session, thread, one ?? null, held.values());
      if (placedNow || place(session)) {
        saveSoon();
        for (const each of held.values()) if (each.thread) tell(each.thread);
      } else if ([...held.values()].some((each) => each.pend)) saveSoon();
    },

    /** A message, a question or a checklist changed in a thread: its windows read again, when it has subagents. */
    moved(thread: string): void {
      for (const held of sessions.values()) for (const one of held.values()) if (one.thread === thread) return tell(thread);
    },

    subscribe(listener: (threadId: string) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close(): void {
      if (saving) save();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      for (const [session, held] of sessions) for (const id of held.keys()) forget(keyOf(session, id));
      sessions.clear();
      listeners.clear();
      endListeners.clear();
      ends.clear();
      orderListeners.clear();
    },
  };
}
