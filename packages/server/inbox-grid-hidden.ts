/**
 * Grid's Hide (the owner, 2026-11-29: "If I hide a thread from the grid, I don't want to see it"): the threads the
 * person took off Grid, for good. New messages do not bring one back; only Unhide does. The thread stays in the
 * Inbox as it was. It lives on the thread's own machine, as Grid's looks do (inbox-grid-seen.ts): a linked machine's
 * window sends it there through the forward (rule 8's `set`), a phone through the door, and every window reads it
 * back on the list's rows (`grid_hidden`), so a hide on one device hides it on every one.
 *
 *   inbox/grid-hidden.json   { v: 1, hidden: { [thread id]: { hid, shown } } }
 *
 * `hid` is when it was last hidden, `shown` when it was last brought back (ms); it is hidden while `hid` is the later.
 * Each keeps its larger value, so a write held in an outbox lands as of then, never over a later one. A time ahead of
 * this machine's clock is now. Kept while this Inbox holds the thread. Written whole to a temp file, then renamed,
 * 0600; a file that cannot be read is moved aside, never written over. Nothing is written until a Grid window hides a
 * line. That window may be another computer's: the route takes a hide from a linked computer's Grid, or a phone's,
 * whether or not Grid is on here, as `grid/seen` does (the thread's choice lives with the thread).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";

export const INBOX_GRID_HIDDEN_FILE = "grid-hidden.json";

interface Held {
  hid: number;
  shown: number;
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** A write's body: `{ thread, hidden, at }`. A time ahead of `now` is now. */
export function gridHiddenOf(body: Record<string, unknown>, now: number): { thread: string; hidden: boolean; at: number } {
  const { thread, hidden, at } = body as { thread?: unknown; hidden?: unknown; at?: unknown };
  if (typeof thread !== "string" || !/^[A-Za-z0-9_]{1,80}$/.test(thread) || typeof hidden !== "boolean" || !isTime(at)) {
    throw new InboxError("validation_error", "{ thread (a thread id), hidden (true or false), at (ms) }.", { field: "hidden" });
  }
  return { thread, hidden, at: Math.min(at, now) };
}

/**
 * `POST /api/inbox/grid/hidden`'s answer to a body: 404 `thread_not_found` for a thread this Inbox does not hold, else
 * what is kept now (`{ thread, hidden }`, the later choice: it can be the other one than asked). A change calls
 * `changed` (the windows' `event: grid-seen`). A bad body throws the 422 `validation_error`.
 */
export function gridHiddenAnswer(
  body: Record<string, unknown>,
  deps: { store: InboxGridHiddenStore; holds: (thread: string) => boolean; changed: () => void; now: number },
): { status: 200; body: { thread: string; hidden: boolean } } | { status: 404; body: { error: string; code: "thread_not_found" } } {
  const pick = gridHiddenOf(body, deps.now);
  if (!deps.holds(pick.thread)) return { status: 404, body: { error: "No such thread.", code: "thread_not_found" } };
  const { hidden, changed } = deps.store.set(pick.thread, pick.hidden, pick.at);
  if (changed) deps.changed();
  return { status: 200, body: { thread: pick.thread, hidden } };
}

export interface InboxGridHiddenStore {
  hidden(thread: string): boolean;
  /** Hides or brings back one thread as of `at`; answers whether it is hidden now and whether that changed. */
  set(thread: string, hidden: boolean, at: number): { hidden: boolean; changed: boolean };
}

/** `holds`: whether this Inbox still holds a thread (archived ones too); one it no longer holds is forgotten. */
export function createInboxGridHidden(dataDir: string, holds?: (thread: string) => boolean): InboxGridHiddenStore {
  const dir = inboxDir(dataDir);
  const file = join(dir, INBOX_GRID_HIDDEN_FILE);
  let held: Map<string, Held> | null = null;

  const load = (): Map<string, Held> => {
    if (held) return held;
    held = new Map();
    if (!existsSync(file)) return held;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; hidden?: Record<string, unknown> };
      if (parsed.v !== 1 || !parsed.hidden || typeof parsed.hidden !== "object") throw new Error("not a grid hidden file");
      for (const [thread, value] of Object.entries(parsed.hidden)) {
        const entry = value as Partial<Held> | null;
        if (entry && isTime(entry.hid) && isTime(entry.shown)) held.set(thread, { hid: entry.hid, shown: entry.shown });
      }
    } catch {
      try {
        renameSync(file, `${file}.unreadable-${Date.now()}`);
      } catch {
        // Left where it is: the next write replaces nothing it could not move.
      }
      held = new Map();
    }
    return held;
  };

  const save = (map: Map<string, Held>) => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ v: 1, hidden: Object.fromEntries(map) })}\n`, { mode: 0o600 });
      renameSync(temp, file);
    } catch {
      // A read-only folder: the hide stays in memory.
    }
  };

  const isHidden = (entry: Held | undefined) => !!entry && entry.hid > entry.shown;

  return {
    hidden: (thread) => isHidden(load().get(thread)),
    set(thread, hidden, at) {
      const map = load();
      const was = map.get(thread);
      const next = { hid: Math.max(was?.hid ?? 0, hidden ? at : 0), shown: Math.max(was?.shown ?? 0, hidden ? 0 : at) };
      if (was && was.hid === next.hid && was.shown === next.shown) return { hidden: isHidden(was), changed: false };
      map.set(thread, next);
      if (holds) for (const id of map.keys()) if (!holds(id)) map.delete(id);
      save(map);
      return { hidden: isHidden(next), changed: isHidden(was) !== isHidden(next) };
    },
  };
}
