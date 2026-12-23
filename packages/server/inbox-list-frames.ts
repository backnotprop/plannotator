/**
 * The list's change on `event: deliveries` (docs/agent-guides/inbox-window.md, "The list on a frame"): what a window's
 * own list read would have answered, built once for each kind of list and sent to every window that holds it, so none reads.
 *
 * Each kind goes from its frame before (`since`). A window fits it from any list since then, its own reads' included.
 */
import type { InboxListDelta } from "@plannotator/core/inbox-list-delta";

/** Past either, the frame carries only the versions and each window reads once. */
export const INBOX_LIST_FRAME_ROWS = 16;
export const INBOX_LIST_FRAME_CHARS = 32 * 1024;

export interface InboxListFrameRead {
  /** The version now: what a window joining holds is at it or before. */
  mark: () => string;
  build: () => (since: string) => { list_version?: string; delta?: InboxListDelta };
}

export function createInboxListFrames() {
  const kinds = new Map<string, { streams: number; since: string; text: string | null; read: InboxListFrameRead }>();
  return {
    /** A stream whose window holds this list. `frame`: the JSON since the frame before, the same text for every stream of one event. */
    join(key: string, read: InboxListFrameRead): { frame: () => string; leave: () => void } {
      let kind = kinds.get(key);
      if (!kind) kinds.set(key, (kind = { streams: 0, since: read.mark(), text: null, read }));
      const mine = kind;
      mine.streams += 1;
      return {
        frame: () => {
          if (mine.text !== null) return mine.text;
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
          mine.text = text !== null && text.length <= INBOX_LIST_FRAME_CHARS ? text : JSON.stringify({ list_version: change.list_version });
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
