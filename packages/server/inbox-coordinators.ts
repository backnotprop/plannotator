/**
 * The `coordinator` experimental switch's record (docs/agent-guides/inbox-coordinator.md), this computer only:
 *
 *   inbox/coordinators.json   { v: 1, coordinators: InboxCoordinator[] }
 *
 * Not a store record kind: nothing of it streams to a linked computer. Read once, lazily; nothing is written until a
 * coordinator is made, so a switch that stays off leaves no file. Written whole to a temp file, then renamed, 0600. A
 * file that cannot be read counts as empty and is moved aside (`.unreadable-<ms>`), never written over. A read-only
 * folder keeps the change in memory. The rules (one coordinator per thread) are packages/shared/inbox/coordinator.ts's;
 * a refusal throws an `InboxError` with the rule's code.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ulid } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { addRefusal, isLiveEntry, makeRefusal, type CoordinatorRefusal } from "@plannotator/shared/inbox/coordinator";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";

export const INBOX_COORDINATORS_FILE = "coordinators.json";

export interface InboxCoordinatorStore {
  /** Every coordinator, ended ones too, oldest first. */
  list(): InboxCoordinator[];
  get(id: string): InboxCoordinator | null;
  /** A new coordinator for chat `thread_id`. Refused: `already_coordinator`, `thread_held`. */
  make(input: { thread_id: string; name: string | null }, now?: Date): InboxCoordinator;
  /** Coordinator `id` holds `thread_id` from now (again, after a release or done). Holding it already changes nothing. */
  add(id: string, input: { thread_id: string; how: InboxCoordinatorThread["how"]; from_message_id: string | null }, now?: Date): InboxCoordinatorThread;
  /** Coordinator `id` lets go of `thread_id`, or marks it done; null when it did not hold it live. */
  release(id: string, threadId: string, now?: Date): InboxCoordinatorThread | null;
  done(id: string, threadId: string, now?: Date): InboxCoordinatorThread | null;
  /** Ends it, letting go of every thread it still held. Ending an ended one changes nothing. Null: no such coordinator. */
  end(id: string, now?: Date): InboxCoordinator | null;
  /** Called after every change; answers the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isOptionalText = (value: unknown) => value === undefined || value === null || typeof value === "string";

function entryOf(value: unknown): InboxCoordinatorThread | null {
  const e = value as Partial<InboxCoordinatorThread> | null;
  if (!e || typeof e !== "object" || !isText(e.thread_id) || (e.how !== "started" && e.how !== "adopted") || !isText(e.added_at)) return null;
  if (!isOptionalText(e.from_message_id) || !isOptionalText(e.done_at) || !isOptionalText(e.released_at)) return null;
  const told = e.told && typeof e.told === "object" && isText(e.told.state) && isText(e.told.at) ? { state: e.told.state, at: e.told.at } : null;
  return {
    thread_id: e.thread_id,
    how: e.how,
    from_message_id: e.from_message_id ?? null,
    added_at: e.added_at,
    ...(e.done_at ? { done_at: e.done_at } : {}),
    ...(e.released_at ? { released_at: e.released_at } : {}),
    ...(told ? { told } : {}),
  };
}

function coordinatorOf(value: unknown): InboxCoordinator | null {
  const c = value as Partial<InboxCoordinator> | null;
  if (!c || typeof c !== "object" || !isText(c.id) || !isText(c.thread_id) || !isText(c.created_at) || !Array.isArray(c.managed)) return null;
  if (!isOptionalText(c.name) || !isOptionalText(c.ended_at)) return null;
  return {
    id: c.id,
    thread_id: c.thread_id,
    name: c.name ?? null,
    managed: c.managed.map(entryOf).filter((e): e is InboxCoordinatorThread => e !== null),
    created_at: c.created_at,
    ...(c.ended_at ? { ended_at: c.ended_at } : {}),
  };
}

const refused = (refusal: CoordinatorRefusal): never => {
  const { code, message, ...details } = refusal;
  throw new InboxError(code, message, details);
};

export function createInboxCoordinators(dataDir: string): InboxCoordinatorStore {
  const dir = inboxDir(dataDir);
  const file = join(dir, INBOX_COORDINATORS_FILE);
  let held: InboxCoordinator[] | null = null;
  const listeners = new Set<() => void>();

  const load = (): InboxCoordinator[] => {
    if (held) return held;
    held = [];
    if (!existsSync(file)) return held;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; coordinators?: unknown };
      if (parsed?.v !== 1 || !Array.isArray(parsed.coordinators)) throw new Error("not a coordinators file");
      held = parsed.coordinators.map(coordinatorOf).filter((c): c is InboxCoordinator => c !== null);
    } catch {
      try {
        renameSync(file, `${file}.unreadable-${Date.now()}`);
      } catch {
        // Left where it is; the next write replaces it only by a rename of a whole file.
      }
      held = [];
    }
    return held;
  };

  const save = () => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${file}.${process.pid}.${ulid()}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ v: 1, coordinators: load() })}\n`, { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, file);
    } catch {
      // A read-only folder: the change stays in memory.
    }
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // One listener's failure never stops the others.
      }
    }
  };

  const copy = (c: InboxCoordinator): InboxCoordinator => ({ ...c, managed: c.managed.map((m) => ({ ...m })) });
  const find = (id: string) => load().find((c) => c.id === id) ?? null;

  const letGo = (id: string, threadId: string, field: "done_at" | "released_at", now: Date): InboxCoordinatorThread | null => {
    const entry = find(id)?.managed.find((m) => m.thread_id === threadId && isLiveEntry(m));
    if (!entry) return null;
    entry[field] = now.toISOString();
    save();
    return { ...entry };
  };

  return {
    list: () => load().map(copy),
    get: (id) => {
      const c = find(id);
      return c ? copy(c) : null;
    },
    make(input, now = new Date()) {
      const refusal = makeRefusal(load(), input.thread_id);
      if (refusal) refused(refusal);
      const coordinator: InboxCoordinator = { id: `coo_${ulid(now.getTime())}`, thread_id: input.thread_id, name: input.name, managed: [], created_at: now.toISOString() };
      load().push(coordinator);
      save();
      return copy(coordinator);
    },
    add(id, input, now = new Date()) {
      const refusal = addRefusal(load(), id, input.thread_id);
      if (refusal) refused(refusal);
      const coordinator = find(id)!;
      const there = coordinator.managed.find((m) => m.thread_id === input.thread_id && isLiveEntry(m));
      if (there) return { ...there };
      const entry: InboxCoordinatorThread = { thread_id: input.thread_id, how: input.how, from_message_id: input.from_message_id, added_at: now.toISOString() };
      coordinator.managed.push(entry);
      save();
      return { ...entry };
    },
    release: (id, threadId, now = new Date()) => letGo(id, threadId, "released_at", now),
    done: (id, threadId, now = new Date()) => letGo(id, threadId, "done_at", now),
    end(id, now = new Date()) {
      const coordinator = find(id);
      if (!coordinator) return null;
      if (coordinator.ended_at) return copy(coordinator);
      const at = now.toISOString();
      coordinator.ended_at = at;
      for (const entry of coordinator.managed) if (isLiveEntry(entry)) entry.released_at = at;
      save();
      return copy(coordinator);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
