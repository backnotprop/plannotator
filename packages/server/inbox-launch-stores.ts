/**
 * The store the launch engine (inbox-launch.ts), its hosts' permission questions and notes, and a routine's runs read
 * (multiple Inboxes, shared/inbox/stores.ts): the first Inbox's store, with each lookup by a message or thread id made
 * in the Inbox holding it, the launch lists over every Inbox, and a line in a thread written in that thread's Inbox.
 *
 * With one Inbox every call is the first store's own call, with the same arguments, so nothing changes. What stays on
 * the first store on purpose: `dir` (a launch's folder `<inbox>/launch/<id>` and its start log are this computer's, as
 * pending uploads and markups are), and New message's own reads and writes (`listProjects`, `ensureProject`,
 * `deleteProject`, `listRows`): where a new thread is placed is step 5, the list is step 7.
 */

import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxStopNoticeReply } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { heldOnly, type InboxRouter } from "@plannotator/shared/inbox/stores";

type InboxSendInput = Parameters<InboxStore["sendMessage"]>[0];

/** Every store's waiting replies for `sessions`, each session's in seq order across the stores; one store: its own answer. */
export function pendingRepliesEverywhere(stores: InboxRouter, sessions: ReadonlySet<string>, options?: { tags?: boolean }): Map<string, InboxMessage[]> {
  const [one, ...more] = stores.everywhere("wake");
  const out = one!.pendingRepliesFor(sessions, options);
  if (more.length === 0) return out;
  // Mid-move a thread is in two stores: its items are handed from its holder only.
  for (const [session, items] of out) out.set(session, heldOnly(stores, one!, items, (item) => item.thread_id));
  for (const other of more) {
    for (const [session, items] of other.pendingRepliesFor(sessions, options)) out.set(session, [...(out.get(session) ?? []), ...heldOnly(stores, other, items, (item) => item.thread_id)]);
  }
  const seqOf = (item: InboxMessage) => stores.forMessage(item.id).messageCursor(item.id) ?? 0;
  for (const [session, items] of out) out.set(session, [...items].sort((a, b) => seqOf(a) - seqOf(b)));
  return out;
}

/**
 * Whether a thread's owner can be known to have ended (store.ts `ownerCanEnd`), its waking messages read in every
 * Inbox: a session that wrote in this thread's Inbox through MCP only may be woken by a message in another. One store:
 * the first store's own answer.
 */
export function ownerCanEndEverywhere(stores: InboxRouter, threadId: string, session: string): boolean {
  const every = stores.everywhere("clock");
  if (every.length === 1) return stores.first.ownerCanEnd(threadId, session);
  return every.some((one) => one.hasWakingMessage(session)) || stores.forThread(threadId).ownerCanEnd(threadId, session);
}

/** A thread's owner and whether it can be known to have ended, each read in the Inbox holding it (`takesOver`'s reads). */
export function ownerReadsEverywhere(stores: InboxRouter): Pick<InboxStore, "threadOwner" | "ownerCanEnd"> {
  return {
    threadOwner: (threadId, isLive) => stores.forThread(threadId).threadOwner(threadId, isLive),
    ownerCanEnd: (threadId, session) => ownerCanEndEverywhere(stores, threadId, session),
  };
}

/**
 * "Send to another session" (inbox-compose.ts `readdress`): the Inbox holding message `messageId` (its message, the
 * one it answers, the move and the row are read and written there), and the owner reads `takesOver` uses (every
 * Inbox's, as the reply route's, when there are several). One Inbox, or no router: `store` for both.
 */
export function readdressStoresOf(stores: InboxRouter | undefined, store: InboxStore, messageId: string): { own: InboxStore; owners: Pick<InboxStore, "threadOwner" | "ownerCanEnd"> } {
  if (!stores || stores.everywhere("clock").length === 1) return { own: store, owners: store };
  return { own: stores.forMessage(messageId), owners: ownerReadsEverywhere(stores) };
}

export function launchStoreOf(stores: InboxRouter): InboxStore {
  const first = stores.first;
  const all = () => stores.everywhere("clock");
  /** A delivery id's store: a stop notice's id is its reply's. */
  const deliveryStore = (id: string) => stores.forMessage(inboxStopNoticeReply(id) ?? id);
  /** A merged list's items from one store: mid-move a thread is in two stores and said by its holder only. */
  const held = <T>(one: InboxStore, items: T[], threadOf: (item: T) => string): T[] => heldOnly(stores, one, items, threadOf);
  const ofMessage = (item: InboxMessage) => item.thread_id;

  const handover: InboxStore["handover"] = {
    hand: (item, session, way) => stores.forMessage(item.id).handover.hand(item, session, way),
    asked: (items, session) => {
      if (all().length === 1) return first.handover.asked(items, session);
      const byStore = new Map<InboxStore, InboxMessage[]>();
      for (const item of items) {
        const own = stores.forMessage(item.id);
        (byStore.get(own) ?? byStore.set(own, []).get(own)!).push(item);
      }
      for (const [own, mine] of byStore) own.handover.asked(mine, session);
    },
    giveBack: (id, session) => stores.forMessage(id).handover.giveBack(id, session),
    holder: (message) => stores.forMessage(message.id).handover.holder(message),
    // Every Inbox's, each id once (a move carries its hand-offs; mid-move both copies may say one): as handedToAnywhere.
    handedTo: (session) => (all().length === 1 ? first.handover.handedTo(session) : [...new Set(all().flatMap((one) => one.handover.handedTo(session)))]),
    carry: (ids) => all().flatMap((one) => one.handover.carry(ids)),
    adopt: (records) => {
      for (const record of records) stores.forMessage(record.id).handover.adopt([record]);
    },
  };

  const overrides: Partial<Record<keyof InboxStore, unknown>> = {
    // By message: the Inbox holding it (the first when none does: a deleted root reads as none there too).
    message: (id: string) => stores.forMessage(id).message(id),
    settleLaunch: (id: string, ...rest: unknown[]) => (stores.forMessage(id).settleLaunch as (id: string, ...rest: unknown[]) => unknown)(id, ...rest),
    questionsOf: (id: string) => stores.forMessage(id).questionsOf(id),
    sendAgain: (id: string, session: string) => stores.forMessage(id).sendAgain(id, session),
    recordDelivery: (id: string, by: Parameters<InboxStore["recordDelivery"]>[1]) => deliveryStore(id).recordDelivery(id, by),
    appendPersonNote: (id: string, body: string) => stores.forMessage(id).appendPersonNote(id, body),
    messageCursor: (id: string) => stores.forMessage(id).messageCursor(id),
    requestDeliverNow: (id: string, ...rest: unknown[]) => (stores.forMessage(id).requestDeliverNow as (id: string, ...rest: unknown[]) => unknown)(id, ...rest),
    // By a message's own record: what it says about a session is read in its Inbox (its thread, the message it answers).
    isFor: (message: InboxMessage, session: string) => stores.forMessage(message.id).isFor(message, session),
    isOwner: (message: InboxMessage, session: string) => stores.forMessage(message.id).isOwner(message, session),
    recipientOf: (message: InboxMessage) => stores.forMessage(message.id).recipientOf(message),
    // By thread: the Inbox holding it.
    thread: (threadId: string) => stores.forThread(threadId).thread(threadId),
    threadMessageIds: (threadId: string) => stores.forThread(threadId).threadMessageIds(threadId),
    threadVersion: (threadId: string) => stores.forThread(threadId).threadVersion(threadId),
    scheduledRunOf: (threadId: string) => stores.forThread(threadId).scheduledRunOf(threadId),
    endSnooze: (threadId: string) => stores.forThread(threadId).endSnooze(threadId),
    threadOwner: (threadId: string, ...rest: unknown[]) => (stores.forThread(threadId).threadOwner as (id: string, ...rest: unknown[]) => unknown)(threadId, ...rest),
    ownerCanEnd: (threadId: string, session: string) => ownerCanEndEverywhere(stores, threadId, session),
    sendNewMessage: (threadId: string, input: Parameters<InboxStore["sendNewMessage"]>[1]) => stores.forThread(threadId).sendNewMessage(threadId, input),
    // A session: any Inbox's message wakes it; its latest message is the newest of every Inbox's (the first's on a tie).
    hasWakingMessage: (session: string) => all().some((one) => one.hasWakingMessage(session)),
    latestAgentMessages: () => {
      const [one, ...more] = all();
      const out = one!.latestAgentMessages();
      for (const other of more) {
        for (const [session, message] of other.latestAgentMessages()) {
          const had = out.get(session);
          if (!had || message.created_at > had.created_at) out.set(session, message);
        }
      }
      return out;
    },
    // A line in a thread (a permission question, a launch note) is written in the thread's Inbox; a new thread in the first.
    sendMessage: (input: InboxSendInput) => (input.reply_to ? stores.forMessage(input.reply_to) : first).sendMessage(input),
    // A project by id: the first Inbox that holds it (a routine's or a thread's project may be another Inbox's).
    project: (id: string) => {
      const every = all();
      if (every.length === 1) return first.project(id);
      for (const one of every) {
        const project = one.project(id);
        if (project) return project;
      }
      return null;
    },
    // Every Inbox's launches, the first's first.
    launchedRoots: () => {
      const every = all();
      return every.length === 1 ? first.launchedRoots() : every.flatMap((one) => held(one, one.launchedRoots(), ofMessage));
    },
    scheduledRunLaunches: () => {
      const every = all();
      return every.length === 1 ? first.scheduledRunLaunches() : every.flatMap((one) => held(one, one.scheduledRunLaunches(), ofMessage));
    },
    // A session's first thread: the earliest of every Inbox's (the first Inbox's on a tie).
    firstThreadsBySession: () => {
      const [one, ...more] = all();
      const out = one!.firstThreadsBySession();
      for (const other of more) {
        for (const [session, found] of other.firstThreadsBySession()) {
          const had = out.get(session);
          if (!had || found.at < had.at) out.set(session, found);
        }
      }
      return out;
    },
    pendingReplies: (session: string, options?: { tags?: boolean }) => {
      const every = all();
      if (every.length === 1) return first.pendingReplies(session, options);
      const seqOf = (item: InboxMessage) => stores.forMessage(item.id).messageCursor(item.id) ?? 0;
      return every.flatMap((one) => held(one, one.pendingReplies(session, options), ofMessage)).sort((a, b) => seqOf(a) - seqOf(b));
    },
    pendingRepliesFor: (sessions: ReadonlySet<string>, options?: { tags?: boolean }) => pendingRepliesEverywhere(stores, sessions, options),
    handover,
  };

  const routed: InboxStore = new Proxy(first, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && Object.hasOwn(overrides, prop)) {
        // One Inbox: the first store's own handover object, so nothing is wrapped.
        if (prop === "handover" && all().length === 1) return target.handover;
        return overrides[prop as keyof InboxStore];
      }
      const value = Reflect.get(target, prop, receiver === routed ? target : receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return routed;
}
