/**
 * The Undo window's sends (moved out of inbox.ts): what the person did in the window reaches the agent once the
 * window has passed with it standing.
 *  - Mark read: the set-aside note to the agents whose questions it closed.
 *  - 👍 Looks good: the ack, as a note delivered like a reply.
 *  - A hand-off (approval "inbox-tag-handoff", A2): to the new owner and the former one.
 *  - An action item's Done or Can't do it (approval "inbox-next-actions").
 * Multiple Inboxes: a thread's note is written in its own Inbox, and a settle runs in every Inbox, so an ack or a
 * Done in another Inbox is sent too, once: mid-move by the thread's holder. With one Inbox each call is the first
 * store's, as before.
 */
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

export interface InboxUndoSettles {
  /** Mark read's note for `threadId`, now (its Undo window passed). */
  tellSetAside(threadId: string): void;
  /** Mark read's note for `threadId`, once the Undo window passes. */
  scheduleSetAside(threadId: string): void;
  settleAcks(): void;
  scheduleAckSettle(): void;
  settleHandoffs(): void;
  scheduleHandoffSettle(): void;
  settleActions(): void;
  scheduleActionSettle(): void;
  /** Action items whose Done waits on its Undo window, in every Inbox. */
  actionsPending(): number;
  /** At start: what a stop interrupted inside its Undo window, sent now or once the window passes. */
  recover(): void;
  /** Drop every timer (the server's stop). */
  stop(): void;
}

export function createInboxUndoSettles(options: { stores: InboxRouter; delayMs: number; log?: (line: string) => void }): InboxUndoSettles {
  const { stores, delayMs } = options;
  const log = options.log ?? ((line: string) => process.stderr.write(line));
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const every = () => stores.everywhere("clock");
  const later = (run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, delayMs + 50);
    (timer as { unref?: () => void }).unref?.();
    timers.add(timer);
  };
  const tried = (run: (store: InboxStore) => unknown, said: string) => () => {
    for (const store of every()) {
      try {
        run(store);
      } catch (error) {
        log(`Inbox: ${said}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  };
  const tellSetAside = (threadId: string) => {
    try {
      stores.forThread(threadId).tellSetAside(threadId, delayMs);
    } catch (error) {
      log(`Inbox: the set-aside note for ${threadId} was not written: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  // A thread caught in two stores mid-move is settled by its holder alone; one Inbox: every thread, no lookup.
  const held = (store: InboxStore) => (every().length === 1 ? undefined : (threadId: string) => stores.holds(store, threadId));
  const settleAcks = tried((store) => store.settleAcks(delayMs, held(store)), "an acknowledgment was not settled");
  const settleHandoffs = tried((store) => store.settleHandoffs(delayMs, held(store)), "a hand-off was not settled");
  const settleActions = tried((store) => store.settleActions(delayMs, held(store)), "an action item's Done was not sent");
  const pending = (count: (store: InboxStore) => number) => every().reduce((sum, store) => sum + count(store), 0);
  const scheduleAckSettle = () => later(settleAcks);
  const scheduleHandoffSettle = () => later(settleHandoffs);
  const scheduleActionSettle = () => later(settleActions);
  return {
    tellSetAside,
    scheduleSetAside: (threadId) => later(() => tellSetAside(threadId)),
    settleAcks,
    scheduleAckSettle,
    settleHandoffs,
    scheduleHandoffSettle,
    settleActions,
    scheduleActionSettle,
    actionsPending: () => pending((store) => store.actionsPending()),
    recover() {
      // A set-aside note a stop interrupted (marked read, then the Inbox went away within the Undo window).
      for (const store of every()) for (const threadId of store.setAsideDue(delayMs)) tellSetAside(threadId);
      for (const store of every()) for (const threadId of store.setAsideDue(0)) later(() => tellSetAside(threadId));
      // An ack a stop interrupted inside its Undo window.
      settleAcks();
      if (pending((store) => store.acksPending()) > 0) scheduleAckSettle();
      // An action item's Done a stop interrupted inside its Undo window.
      settleActions();
      if (pending((store) => store.actionsPending()) > 0) scheduleActionSettle();
      // A hand-off a stop interrupted inside its Undo window.
      settleHandoffs();
      if (pending((store) => store.handoffsPending()) > 0) scheduleHandoffSettle();
    },
    stop() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
