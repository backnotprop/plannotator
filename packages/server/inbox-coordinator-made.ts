/**
 * The Inbox's note to a chat's agent when the person makes the chat a coordinator (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): without it the agent learns nothing until the person writes there. Sent
 * once, from the make route's `onMade` (inbox-coordinator-routes.ts), which runs only after a make that succeeded with
 * the switch on: a second make of the same chat is refused (`already_coordinator`) before it. The same kind of note
 * as the watch's (`coordinator_note.kind: "watch"`): to the chat's agent now, not drawn by the window. Only while that
 * agent is live, as the watch's notes: a person-authored note to a session that is not would start it again (the
 * launch engine's respawn).
 *
 * Not live at the make (New coordinator's Send makes it while its agent is still starting, `createCoordinatorMadeNotes`),
 * or a person's message in the chat still waiting for that session (its first message, not read yet: its wake will
 * carry the recap): the same note is held and written once, when that agent is live and nothing of the person's waits,
 * unless a wake under the person's words in the chat carried the recap since the make (the recap names the help, so
 * the note would say it twice). A held note is dropped
 * when the chat stops being that coordinator (ended, made again) or the switch is off. Held in memory only: an Inbox
 * restart drops it, and the person's next words carry the recap.
 */
import type { InboxAddressee, InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { isLiveCoordinator } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_MADE_NOTE } from "@plannotator/shared/inbox/coordinator-watch-words";
import { coordinatorNoteName } from "./inbox-coordinator-run";

export interface CoordinatorMadeStore<L = unknown> {
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  tellAsCoordinator: (threadId: string, input: { body: string; to: InboxAddressee | null; coordinator_note: NonNullable<InboxMessage["coordinator_note"]> }) => InboxMessage | null;
  /** The Inbox's list model (costly): built at most once per look and given to `chatLive`. */
  look: () => L;
  /** Whether the chat's agent is live now (the watch's own read), in the list model `look` built. */
  chatLive: (c: InboxCoordinator, look: L) => boolean;
}

type ChatOwner = { host: string; session: string };

/** The chat's owner when the made note can go now (its owner is known and its agent is live), else null. */
function readyOwner<L>(store: CoordinatorMadeStore<L>, c: InboxCoordinator, look: () => L): ChatOwner | null {
  const owner = store.threadOwner(c.thread_id);
  return owner?.host && store.chatLive(c, look()) ? { host: owner.host, session: owner.session } : null;
}

/** Writes the made note to `owner`'s session, as the watch addresses it, without testing again. */
function writeMade<L>(store: CoordinatorMadeStore<L>, c: InboxCoordinator, owner: ChatOwner): InboxMessage | null {
  const to: InboxAddressee = { host: owner.host, session: owner.session };
  return store.tellAsCoordinator(c.thread_id, {
    body: COORDINATOR_MADE_NOTE,
    to,
    coordinator_note: { coordinator: c.id, name: coordinatorNoteName(c), host: to.host, kind: "watch" },
  });
}

/** Tells the chat's agent that it is a coordinator now; the note, or null when none was written. */
export function tellCoordinatorMade<L>(store: CoordinatorMadeStore<L>, c: InboxCoordinator): InboxMessage | null {
  // To its owner's session, as the watch addresses it; none while that session is not known or not live.
  const owner = readyOwner(store, c, store.look);
  return owner ? writeMade(store, c, owner) : null;
}

/** Reads `build` at most once: the list model shared by every held note of one look. */
function once<L>(build: () => L): () => L {
  let built: { value: L } | null = null;
  return () => (built ??= { value: build() }).value;
}

/** A changed store or run line is read this long after (one read for a burst of changes). */
export const COORDINATOR_MADE_SETTLE_MS = 1_000;

export interface CoordinatorMadeNotesDeps<L = unknown> extends CoordinatorMadeStore<L> {
  /** The experimental switch. */
  on: () => boolean;
  /** The coordinators' record now. */
  coordinators: { get: (id: string) => InboxCoordinator | null };
  /**
   * The chat's agent cannot be live now: its start failed, its session is missing, or it was stopped (the launch's
   * run line; cheap). A held note is kept, not dropped: the run line's Try again or the person's next words start
   * that same chat's agent again, and it is told then. Absent: every held note is read in the list model.
   */
  startEnded?: (threadId: string) => boolean;
  /** A person's own message in the chat still waits for `session` (its wake, not built yet, will carry the recap). */
  personWaits: (threadId: string, session: string) => boolean;
  log?: (line: string) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface CoordinatorMadeNotes {
  /** The make route's `onMade`: the note now, or held until the chat's agent is live (null then). */
  made(c: InboxCoordinator): InboxMessage | null;
  /** A wake under the person's words in chat `threadId` carried the recap: a held note for it is not needed. */
  recapped(threadId: string): void;
  /** Something changed (the store, a run line): a held note is looked at again shortly. */
  changed(): void;
  /** Writes each held note whose agent is live now; answers how many it wrote. */
  check(): number;
  close(): void;
}

export function createCoordinatorMadeNotes<L>(deps: CoordinatorMadeNotesDeps<L>): CoordinatorMadeNotes {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
  /** Held notes: the coordinator's id and its chat. */
  const held = new Map<string, string>();
  let timer: unknown = null;
  let closed = false;

  /** The owner to tell now, or null: not live yet, or a message of the person's in the chat still waits for it (its wake carries the recap). */
  const ownerNow = (c: InboxCoordinator, look: () => L): ChatOwner | null => {
    if (deps.startEnded?.(c.thread_id)) return null;
    const owner = readyOwner(deps, c, look);
    return owner && !deps.personWaits(c.thread_id, owner.session) ? owner : null;
  };

  const check = (): number => {
    let written = 0;
    // The list model, built only when a held note needs it, and once for all of them.
    const look = once(deps.look);
    for (const [id, threadId] of [...held]) {
      // One note's error never stops the others, nor ends the Inbox from the timer; it is kept and read again later.
      try {
        const c = deps.coordinators.get(id);
        // Off, ended, or no longer this chat's: never told.
        if (!deps.on() || !c || !isLiveCoordinator(c) || c.thread_id !== threadId) {
          held.delete(id);
          continue;
        }
        const owner = ownerNow(c, look);
        if (!owner) continue;
        // At most once: dropped before the write, so a write that throws is not tried again.
        held.delete(id);
        try {
          if (writeMade(deps, c, owner)) written++;
        } catch (error) {
          deps.log?.(`[coordinator] the made note for ${id} could not be written: ${errorText(error)}`);
        }
      } catch (error) {
        deps.log?.(`[coordinator] a look at the made note for ${id} failed: ${errorText(error)}`);
      }
    }
    return written;
  };

  return {
    made(c) {
      // Live, and no message of the person's in the chat still waiting for it (whose wake would carry the recap): now.
      // A look that throws holds the note, so a later check reads it again; it is never lost.
      let owner: ChatOwner | null = null;
      try {
        owner = ownerNow(c, once(deps.look));
      } catch (error) {
        deps.log?.(`[coordinator] a look at the made note for ${c.id} failed; held: ${errorText(error)}`);
      }
      if (owner) return writeMade(deps, c, owner);
      held.set(c.id, c.thread_id);
      return null;
    },
    recapped(threadId) {
      for (const [id, chat] of [...held]) if (chat === threadId) held.delete(id);
    },
    changed() {
      if (closed || held.size === 0 || timer !== null) return;
      timer = setTimer(() => {
        timer = null;
        // An error thrown from a timer would end the Inbox: `check` logs each note's own, this anything else.
        try {
          if (!closed) check();
        } catch (error) {
          deps.log?.(`[coordinator] a look at the held made notes failed: ${errorText(error)}`);
        }
      }, COORDINATOR_MADE_SETTLE_MS);
    },
    check,
    close() {
      closed = true;
      held.clear();
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
