/**
 * Tag an agent on another linked computer, for the sessions this Inbox wakes itself (Codex through `codex queue`,
 * Qwen over its cross-session messaging, T3 Code through `t3`, Antigravity through `agentapi`, and the agents this Inbox
 * started that never poll it: `startedAndWoken`). Those wakes read what
 * waits for a session from this Inbox's store (`pendingRepliesFor`) and record each delivery there, so a wake a linked
 * computer handed one of them (inbox-far-wakes.ts, kept apart: its reply lives on that computer) was never sent.
 *
 * `farWakeStore` is the store those wakes are given: the real store, with each far wake that waits added as one more
 * item for its session, the way a tag of a reply here is. Each wake then sends it the way it sends a local tag (the same
 * claims on disk, retries, uncertain sends and T3 routing), with the command the thread's computer worded (`commandOf`).
 * Its delivery is marked on the far wake and told to the thread's computer (`delivered`); nothing is written to this
 * store. A wake taken back there reads as taken back here, so a wake that has not sent it yet never does.
 */

import { isInboxCloudSession, type InboxCloudWake } from "@plannotator/core/inbox-cloud";
import { SHIP_NOTE_WAKE_INSTRUCTION } from "@plannotator/core/inbox-pull-handoff";
import { INBOX_ACP_TABLE_HOSTS, INBOX_ANTIGRAVITY_HOST, INBOX_CODEX_HOST, INBOX_CONDUCTOR_HOST, INBOX_GROK_HOST, INBOX_MUSE_HOST, INBOX_QWEN_HOST, INBOX_T3_HOST, INBOX_VIBE_HOST, type InboxLine, type InboxMessage, type InboxT3Held, type InboxThread } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { FarWake, InboxFarWakes } from "./inbox-far-wakes";

/** The hosts whose sessions this Inbox wakes itself, each through a wake that reads the store given here. */
export const FAR_WOKEN_HOSTS: ReadonlySet<string> = new Set([INBOX_CODEX_HOST, INBOX_QWEN_HOST, INBOX_T3_HOST, INBOX_ANTIGRAVITY_HOST]);

/** A far wake as one of the store's person items: its reply's id, a waking tag for its session, never written anywhere. */
export function farWakeItem(wake: FarWake): InboxMessage {
  const delivered = wake.delivered_at && !wake.withdrawn ? { delivery: { state: "delivered" as const, at: wake.delivered_at, host: wake.host ?? "agent", session: wake.session } } : {};
  return {
    id: wake.reply_id,
    project_id: "",
    thread_id: wake.thread_id,
    reply_to: wake.command.reply_to,
    author: { kind: "person" },
    subject: wake.command.subject,
    // A swarm's ghost-thread notice keeps its own first line for a wake that words the item's body (the cloud's), as the
    // thread's computer's own cloud wake does (inbox-cloud-wake.ts `wakeItem`). Ship's note goes with its body alone there,
    // so here too.
    body: wake.command.moved && wake.command.notice && wake.command.notice !== SHIP_NOTE_WAKE_INSTRUCTION ? `${wake.command.notice}\n\n${wake.command.body}` : wake.command.body,
    created_at: wake.written_at ?? wake.received_at,
    resolved_at: null,
    idempotency_key: null,
    tags: [{ host: wake.host, session: wake.session, wakes: true, ...(wake.command.handed_away ? { handed_away: true } : {}), ...delivered }],
    ...(wake.withdrawn ? { taken_back_at: wake.delivered_at } : {}),
    ...(wake.cloud_wake ? { cloud_wake: wake.cloud_wake } : {}),
  } as InboxMessage;
}

/** Whether this Inbox wakes `session` of `host` itself, through a wake given `farWakeStore` (a cloud agent's: its webhook). */
export const farWokenHere = (session: string, host: string | null): boolean => (host !== null && FAR_WOKEN_HOSTS.has(host)) || isInboxCloudSession(session);

/**
 * The agents this Inbox starts that never poll it, each handed its items by a wake given `farWakeStore`: decided by the
 * session, as one the person started in the same agent is not woken.
 */
const STARTED_WOKEN: ReadonlySet<string> = new Set([INBOX_ANTIGRAVITY_HOST, INBOX_VIBE_HOST, INBOX_MUSE_HOST, INBOX_GROK_HOST, INBOX_CONDUCTOR_HOST, ...INBOX_ACP_TABLE_HOSTS]);
export const startedAndWoken = ({ launch, to }: InboxMessage): boolean => !!launch && to?.host === launch.agent && (STARTED_WOKEN.has(launch.agent) || (launch.agent === "claude-code" && launch.boat === true));

/** A notice that does not say whose it is: another swarm member's words, or an older computer's. */
const isNotice = (wake: FarWake): boolean => wake.command.moved === true && !!wake.command.notice && !wake.whose;

/** The item with the note fields that decide what starts a stopped agent (inbox-launch.ts `personPending`). */
const withNote = (wake: FarWake): InboxMessage => {
  const item = farWakeItem(wake);
  if (wake.whose?.by === "ship") return { ...item, ship_note: { ship: "", kind: wake.whose.kind } };
  if (wake.whose?.by !== "coordinator") return item;
  const { kind, to } = wake.whose;
  return { ...item, ...(to ? { to: { host: wake.host ?? "agent", session: to } } : {}), coordinator_note: { coordinator: "", name: "", host: null, kind } };
};

export interface FarWakeStore {
  /** What waits for these sessions from linked computers and may start a stopped one again, whichever way it reaches them. */
  waiting: (sessions: ReadonlySet<string>) => Map<string, InboxMessage[]>;
  /** The store the self-waking hosts' wakes are given. */
  store: InboxStore;
  /** The far wake's own command for an item of it; null for an item of this store. */
  commandOf: (item: InboxMessage, session: string) => InboxReplyCommand | null;
}

export function farWakeStore(store: InboxStore, farWakes: InboxFarWakes, delivered: (wake: FarWake, session: string) => void, waits?: (wake: FarWake, session: string, wait: InboxT3Held | null) => void, computerGone: (session: string) => boolean = () => false, wentThere: (id: string, session: string) => boolean = () => false, started: (session: string) => boolean = () => false, cloudWoke?: (wake: FarWake, session: string, cloud: InboxCloudWake) => void): FarWakeStore {
  /** The far wake of `id` for `session`, only when `id` is no message of this store. */
  const farOf = (id: string, session?: string): FarWake | null => {
    if (store.message(id)) return null;
    return farWakes.find(id).find((w) => session === undefined || w.session === session) ?? null;
  };
  // One whose computer is no longer linked may run here now, and no other computer wakes it: tried here. Not a T3
  // thread, which T3 here would be asked for with no end.
  const wokenHere = (session: string) => (store.sessionMachine(session) ?? "here") === "here" || (store.hostOfSession(session) !== INBOX_T3_HOST && computerGone(session));
  const waitingFor = (session: string) => farWakes.pendingFor(session).filter((w) => farWokenHere(w.session, w.host) || (started(w.session) && !isNotice(w)));

  const handover: InboxStore["handover"] = {
    hand: (item, session, way) => {
      const far = farOf(item.id, session);
      return far ? !far.withdrawn && farWakes.holds.hand(item, session, way) : store.handover.hand(item, session, way);
    },
    asked: (items, session, by) => store.handover.asked(items, session, by),
    giveBack: (id, session) => {
      if (farOf(id, session)) farWakes.holds.giveBack(id, session);
      else store.handover.giveBack(id, session);
    },
    letGo: (session, by) => store.handover.letGo(session, by),
    holder: (message) => store.handover.holder(message),
    handedTo: (session) => store.handover.handedTo(session),
    handedVersion: store.handover.handedVersion,
  };

  const overrides: Partial<Record<keyof InboxStore, unknown>> = {
    handover,
    // Every session here it was sent to, each as a tag: a wake asks whether another of them has it.
    message: (id: string) => {
      const real = store.message(id);
      if (real) return real;
      const items = farWakes.find(id).map(farWakeItem);
      return items[0] ? { ...items[0], tags: items.flatMap((item) => item.tags ?? []) } : null;
    },
    pendingRepliesFor: (sessions: ReadonlySet<string>, options?: { tags?: boolean }) => {
      const out = store.pendingRepliesFor(sessions, options);
      // A linked computer's agent: that computer wakes it. Tried from here, its reply could not be taken back.
      for (const [session, items] of out) {
        // One that went to its computer may wait in the agent's own queue there: tried here too, it would run twice.
        // One a wake here handed on while the link was gone stays that wake's: let go, it would be sent there too.
        const here = wokenHere(session);
        const owed = here && !computerGone(session) ? items : items.filter((item) => !wentThere(item.id, session) && (here || store.mayHaveGone(item.id, session)));
        if (owed.length === 0) out.delete(session);
        else if (owed.length < items.length) out.set(session, owed);
      }
      if (options?.tags !== true) return out;
      for (const session of sessions) {
        const far = waitingFor(session).map(farWakeItem);
        if (far.length > 0) out.set(session, [...(out.get(session) ?? []), ...far]);
      }
      return out;
    },
    sessionMachine: (session: string, options?: { rootsHere?: boolean }) => (wokenHere(session) ? "here" : store.sessionMachine(session, options)),
    wakingSessionsOfHost: (host: string) => {
      const out = store.wakingSessionsOfHost(host);
      if (FAR_WOKEN_HOSTS.has(host)) for (const wake of farWakes.waiting()) if (wake.host === host) out.add(wake.session);
      return out;
    },
    // It wrote, or was woken, in a linked computer's thread only: known here as one that wrote in a thread here is.
    agentSessionsOfHost: (host: string) => new Set([...store.agentSessionsOfHost(host), ...farWakes.sessionsOf(host)]),
    isOwner: (message: InboxMessage, session: string) => (farOf(message.id, session) ? false : store.isOwner(message, session)),
    deliveryIdOf: (message: InboxMessage, session: string) => farOf(message.id, session)?.command.id ?? store.deliveryIdOf(message, session),
    laterFor: (id: string, session: string) => {
      const far = farOf(id, session);
      if (!far) return store.laterFor(id, session);
      // The order its thread's computer wrote them in, by that computer's clock.
      const at = (wake: FarWake) => Date.parse(wake.written_at ?? wake.received_at);
      return farWakes.wakesOf(session).filter((w) => w.machine === far.machine && w.thread_id === far.thread_id && at(w) > at(far)).map((w) => ({ id: w.command.id, had: w.delivered_at !== null }));
    },
    recordDelivery: (id: string, by: { host: string; session: string }) => {
      const far = farOf(id, by.session);
      if (!far) return store.recordDelivery(id, by);
      const done = farWakes.delivered(by.session, id);
      if (done && !far.delivered_at) delivered(done, by.session);
      return farWakeItem(done ?? far);
    },
    // Whose reply it is, and so whether its line says it, is for the thread's computer to know.
    recordT3Wait: (id: string, wait: InboxT3Held | null, session: string) => {
      const far = farOf(id, session);
      // A linked computer's agent: that computer says what its reply waits on, never a wake here.
      if (!far) return wokenHere(session) ? store.recordT3Wait(id, wait, session) : null;
      const changed = farWakes.recordT3Wait(session, id, wait);
      if (!changed) return null;
      for (const asked of changed.asked) waits?.(changed.wake, asked, wait);
      return farWakeItem(far);
    },
    // The cloud wake: the thread's subject and the wake's own items, the details line its computer counted, and each
    // state kept on the far wake (a run that started is that wake delivered).
    thread: (threadId: string) => {
      const real = store.thread(threadId);
      if (real) return real;
      const items = farWakes.waiting().filter((w) => w.thread_id === threadId);
      return items.length === 0 ? null : ({ id: threadId, subject: items[0]!.command.subject, thread_name: null, messages: items.map(farWakeItem) } as unknown as InboxThread);
    },
    wakeContext: (message: InboxMessage, session: string | null) => {
      const far = session === null ? null : farOf(message.id, session);
      return far ? (far.command.context ?? { messages: 0, open_questions: 0, open_actions: 0 }) : store.wakeContext(message, session);
    },
    recordCloudWake: (id: string, cloud: InboxCloudWake, session: string, host: string) => {
      const far = farOf(id, session);
      if (!far) return store.recordCloudWake(id, cloud, session, host);
      const kept = farWakes.recordCloudWake(session, id, cloud);
      cloudWoke?.(far, session, cloud);
      if (cloud.state === "started" && !far.delivered_at) {
        const done = farWakes.delivered(session, id);
        if (done) delivered(done, session);
        return farWakeItem(done ?? kept ?? far);
      }
      return farWakeItem(kept ?? far);
    },
    subscribe: (listener: (line: InboxLine) => void) => {
      const off = store.subscribe(listener);
      // A wake a linked computer handed one of these sessions reads as a person's line that tags it.
      const offFar = farWakes.onWake((session) => {
        for (const wake of waitingFor(session)) {
          const record = farWakeItem(wake);
          listener({ v: 1, seq: 0, at: wake.received_at, kind: "message", id: record.id, record });
        }
      });
      return () => {
        off();
        offFar();
      };
    },
  };

  const wrapped = new Proxy(store, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && Object.hasOwn(overrides, prop)) return overrides[prop as keyof InboxStore];
      const value = Reflect.get(target, prop, receiver === wrapped ? target : receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  return {
    waiting: (sessions) => {
      const starts = (wake: FarWake) => !isNotice(wake) && !wake.starts_nothing;
      const waits = new Set(farWakes.waiting().filter(starts).map((wake) => wake.session));
      return new Map([...waits].filter((session) => sessions.has(session)).map((session) => [session, farWakes.pendingFor(session).filter(starts).map(withNote)]));
    },
    store: wrapped,
    commandOf: (item, session) => {
      const far = farOf(item.id, session);
      return far ? far.command : null;
    },
  };
}
