/**
 * The list's change on `event: deliveries` (docs/agent-guides/inbox-window.md, "The list on a frame"): what a window's
 * own list read would have answered, built once for each kind of list and sent to every window that holds it, so none reads.
 *
 * Each kind goes from the list its windows last had (`since`): the frame before, or a read of theirs once a store line
 * went out (every window reads for one). From further back it would carry again what they have, a moved order first,
 * which alone is too big in a long list. A window that holds less reads once.
 *
 * The list is built once for a change: a read is often answered between an agent's turn moving and the look that tells
 * the windows. Then the frame names that answer (`gave`) and carries nothing: a window that has it is done, another reads.
 */
import { inboxListVersionOf, type InboxListDelta } from "@plannotator/core/inbox-list-delta";
import { syncSection } from "./inbox-perf";

/** Past either, the frame carries only the versions and each window reads once. */
export const INBOX_LIST_FRAME_ROWS = 16;
export const INBOX_LIST_FRAME_CHARS = 32 * 1024;
/** Each such frame, counted in the health answer's `timers`: the list was built, and every window builds it again. */
export const INBOX_LIST_FRAME_TOO_BIG = "list-frame:too-big";

export interface InboxListFrameRead {
  /** The version now: what a window joining holds is at it or before. */
  mark: () => string;
  build: () => (since: string) => { list_version?: string; delta?: InboxListDelta };
}

interface Kind {
  streams: number;
  since: string;
  /** The store's cursor when `since` was given out. */
  cursor: number;
  text: string | null;
  read: InboxListFrameRead;
  /** The first list given out with the live state `state`. */
  gave: { state: string; version: string } | null;
}

const isAfter = (a: string, b: string): boolean => (inboxListVersionOf(a)?.n ?? 0) > (inboxListVersionOf(b)?.n ?? 0);

/** `state`: everything the windows are told of that no store line says, as it is now. `cursor`: the store's. */
export function createInboxListFrames(state: () => string, cursor: () => number) {
  const kinds = new Map<string, Kind>();
  const note = (kind: Kind, version: string, now: string) => {
    if (kind.gave?.state !== now) kind.gave = { state: now, version };
  };
  return {
    /** A read has just built this list, in this task; the returned call says the first version it is given out as. */
    built(key: string): (version: string | undefined) => void {
      const kind = kinds.get(key);
      if (!kind) return () => {};
      const now = state();
      const at = cursor();
      return (version) => {
        if (!version) return;
        note(kind, version, now);
        if (at > kind.cursor) Object.assign(kind, { since: version, cursor: at });
      };
    },
    /** A stream whose window holds this list. `frame`: the JSON since the frame before, the same text for every stream of one event. */
    join(key: string, read: InboxListFrameRead): { frame: (watched: string | null) => string; leave: () => void } {
      let kind = kinds.get(key);
      if (!kind) kinds.set(key, (kind = { streams: 0, since: read.mark(), cursor: cursor(), text: null, read, gave: null }));
      const mine = kind;
      mine.streams += 1;
      return {
        /** `watched`: the live state, when only a move of it is told: a list given out with that same one says it all. */
        frame: (watched) => {
          if (mine.text !== null) return mine.text;
          if (watched !== null && mine.gave?.state === watched) {
            if (isAfter(mine.gave.version, mine.since)) mine.since = mine.gave.version;
            return JSON.stringify({ list_version: mine.gave.version });
          }
          let change: ReturnType<ReturnType<InboxListFrameRead["build"]>>;
          try {
            change = mine.read.build()(mine.since);
          } catch (error) {
            // On a timer, with no request to answer 500: the window reads, and that read says it.
            console.error("[inbox] the list for an event could not be built:", error);
            return JSON.stringify({ list_version: "" });
          }
          const text = change.delta && change.delta.rows.length <= INBOX_LIST_FRAME_ROWS ? JSON.stringify(change) : null;
          mine.since = change.list_version!;
          mine.cursor = cursor();
          if (watched !== null) note(mine, mine.since, watched);
          mine.text = text !== null && text.length <= INBOX_LIST_FRAME_CHARS ? text : syncSection(INBOX_LIST_FRAME_TOO_BIG, () => JSON.stringify({ list_version: change.list_version }));
          // One event goes to every stream in one task.
          queueMicrotask(() => (mine.text = null));
          return mine.text;
        },
        leave: () => {
          mine.streams -= 1;
          if (mine.streams === 0 && kinds.get(key) === mine) kinds.delete(key);
        },
      };
    },
  };
}
