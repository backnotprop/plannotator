/**
 * Multiple Inboxes: the side files in the Inbox's data folder. Like pins.json, snoozes.json and priority.json they
 * stay outside the event log: which Inbox a thread is in is the person's own arrangement, and a move must not copy a
 * thread's first message into the log that agents' cursors, the event stream, the phone relay and search all read.
 *
 *   inbox/inboxes.json         { v: 2, inboxes: { <id>: { name, colour, created_at, deleted? } }, order }
 *   inbox/thread-inboxes.json  { v: 1, threads: { <thread id>: <inbox id> } }
 *   inbox/session-inboxes.json { v: 1, last_shown: <inbox id> | null, sessions: { <agent session>: <inbox id> } }
 *
 * inboxes.json is shaped for linked computers (not built yet): a map keyed by id, each `name` and `colour` a stamp
 * `{ value, at, by }` (the capability set's shape: time in ms, the computer's `ibx_` id or null), `order` a stamp of
 * its own, and a deleted Inbox kept as a tombstone (`deleted: { at, by }`) so a computer that still has it cannot bring
 * it back. The first Inbox (`INBOX_FIRST_ID`, the same constant on every computer) is listed only once renamed or
 * recoloured, and is never deleted. A v1 file (an array, written by early drafts) reads as the same Inboxes.
 *
 * thread-inboxes.json: a thread not in it is in the first Inbox. An entry naming an Inbox not known here, or a
 * tombstoned one, reads as the first Inbox too (`inboxOf` in packages/core/inbox-inboxes.ts is the one rule). An
 * entry is dropped when its thread no longer exists (every load) and when the person moves the thread to the first.
 *
 * session-inboxes.json: the Inbox an agent session's new threads start in, fixed at its first one, and the Inbox the
 * person last had in front of them. It has no cap: an entry is a few dozen bytes, and a session resumed after months
 * must still find its Inbox.
 *
 * Every file: 0600, written whole (temp, then rename). One that does not parse reads as nothing saved and is moved
 * aside (`<name>.unreadable-<time>`) before the next write; one written by a newer version is never written over.
 * An older Plannotator reads none of them and shows every thread in its one Inbox.
 */
import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanInboxName, inboxOf, isInboxBoxId, isInboxColour, INBOX_FIRST_ID, type InboxColour, type InboxDef } from "@plannotator/core/inbox-inboxes";
import { InboxError } from "./schema";

export const INBOX_INBOXES_FILE = "inboxes.json";
export const INBOX_THREAD_INBOXES_FILE = "thread-inboxes.json";
export const INBOX_SESSION_INBOXES_FILE = "session-inboxes.json";

/** One field as last set: the capability set's shape, so linked computers can later keep the later one per field. */
export interface InboxStamp<T> {
  value: T;
  at: number;
  by: string | null;
}

interface InboxStored {
  id: string;
  name: InboxStamp<string>;
  colour: InboxStamp<InboxColour>;
  created_at: string;
  deleted?: { at: number; by: string | null };
}

/** What changed, for the windows: the Inboxes themselves, or one thread moved (`from` and `to` as `inboxOf` reads them). */
export type InboxesChange = { kind: "inboxes" } | { kind: "move"; thread_id: string; from: string; to: string };

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const byOf = (value: unknown): string | null => (typeof value === "string" && value.length <= 64 ? value : null);

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** What a file holds before a write (pins.json's rule): nothing, one this version reads, one it cannot, or a newer one. */
function fileState(file: string, version: number): "missing" | "ok" | "bad" | "newer" {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "bad";
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return "bad";
  }
  if (!plain(value)) return "bad";
  if (typeof value.v === "number" && value.v > version) return "newer";
  return typeof value.v === "number" ? "ok" : "bad";
}

/** Write a side file whole (owner-only); `null` removes it. Never over a newer version's file; an unreadable one is moved aside. */
function writeSide(file: string, version: number, value: object | null): void {
  const state = fileState(file, version);
  if (state === "newer") throw new InboxError("inboxes_newer", "A newer Plannotator wrote the Inboxes; update Plannotator to change them.");
  if (state === "bad") renameSync(file, `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  if (value === null) {
    try {
      unlinkSync(file);
    } catch {
      // Already gone.
    }
    return;
  }
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: version, ...value })}\n`, { mode: 0o600 });
  // `mode` applies only when the file is created: a temp file a crash left keeps its old mode.
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

function readStamp<T>(value: unknown, check: (v: unknown) => T | null): InboxStamp<T> | null {
  if (!plain(value) || !isTime(value.at)) return null;
  const checked = check(value.value);
  return checked === null ? null : { value: checked, at: value.at, by: byOf(value.by) };
}

/** inboxes.json, v2 or v1. A bad entry is skipped. */
export function readInboxesFile(inboxDirPath: string): { inboxes: Map<string, InboxStored>; order: InboxStamp<string[]> | null } {
  const value = readJson(join(inboxDirPath, INBOX_INBOXES_FILE));
  const inboxes = new Map<string, InboxStored>();
  if (!plain(value)) return { inboxes, order: null };
  // v1 (early drafts): [{ id, name, colour, order, created_at }], stamped at its creation, by no computer.
  if (value.v === 1 && Array.isArray(value.inboxes)) {
    const listed: { id: string; order: number }[] = [];
    for (const entry of value.inboxes) {
      if (!plain(entry) || !isInboxBoxId(entry.id) || inboxes.has(entry.id)) continue;
      const name = cleanInboxName(entry.name);
      const at = typeof entry.created_at === "string" ? Date.parse(entry.created_at) : NaN;
      if (!name || !isInboxColour(entry.colour) || !isTime(at)) continue;
      inboxes.set(entry.id, { id: entry.id, name: { value: name, at, by: null }, colour: { value: entry.colour, at, by: null }, created_at: entry.created_at as string });
      listed.push({ id: entry.id, order: typeof entry.order === "number" ? entry.order : listed.length });
    }
    return { inboxes, order: { value: listed.sort((a, b) => a.order - b.order).map((entry) => entry.id), at: 0, by: null } };
  }
  if (value.v !== 2 || !plain(value.inboxes)) return { inboxes, order: null };
  for (const [id, entry] of Object.entries(value.inboxes)) {
    if (!isInboxBoxId(id) || !plain(entry) || typeof entry.created_at !== "string") continue;
    const name = readStamp(entry.name, cleanInboxName);
    const colour = readStamp(entry.colour, (v) => (isInboxColour(v) ? v : null));
    if (!name || !colour) continue;
    const deleted = plain(entry.deleted) && isTime(entry.deleted.at) ? { at: entry.deleted.at, by: byOf(entry.deleted.by) } : undefined;
    inboxes.set(id, { id, name, colour, created_at: entry.created_at, ...(deleted && id !== INBOX_FIRST_ID ? { deleted } : {}) });
  }
  const order = readStamp(value.order, (v) => (Array.isArray(v) && v.every(isInboxBoxId) ? (v as string[]) : null));
  return { inboxes, order };
}

function readThreadInboxes(inboxDirPath: string): Map<string, string> {
  const value = readJson(join(inboxDirPath, INBOX_THREAD_INBOXES_FILE));
  const out = new Map<string, string>();
  if (!plain(value) || value.v !== 1 || !plain(value.threads)) return out;
  for (const [thread, id] of Object.entries(value.threads)) if (isInboxBoxId(id) && id !== INBOX_FIRST_ID) out.set(thread, id);
  return out;
}

function readSessionInboxes(inboxDirPath: string): { lastShown: string | null; sessions: Map<string, string> } {
  const value = readJson(join(inboxDirPath, INBOX_SESSION_INBOXES_FILE));
  const sessions = new Map<string, string>();
  if (!plain(value) || value.v !== 1) return { lastShown: null, sessions };
  if (plain(value.sessions)) for (const [session, id] of Object.entries(value.sessions)) if (isInboxBoxId(id)) sessions.set(session, id);
  return { lastShown: isInboxBoxId(value.last_shown) ? value.last_shown : null, sessions };
}

/**
 * The person's Inboxes and which Inbox each thread is in, read once and kept in memory; every change is written to its
 * side file at once. The store holds one (`store.inboxes`), so every reader asks the same thing.
 */
export class InboxInboxes {
  /** The three side files, each read the first time it is asked for: a store with one Inbox opens without reading them. */
  private defs: ReturnType<typeof readInboxesFile> | null = null;
  private placed: Map<string, string> | null = null;
  private placement: ReturnType<typeof readSessionInboxes> | null = null;
  /** The store's test for a thread that exists, from its last load (`prune`): applied when the entries are read. */
  private exists: ((threadId: string) => boolean) | null = null;
  private readonly listeners = new Set<(change: InboxesChange) => void>();
  /** The computer's own `ibx_` id for stamps (set by the server); null in a bare store. */
  private stamper: () => string | null = () => null;
  /** The feature's switch (config.json `inboxMultipleInboxes`, given by the server); off in a bare store. */
  private switch: () => boolean = () => false;

  constructor(
    private readonly dir: string,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private get stored(): Map<string, InboxStored> {
    return (this.defs ??= readInboxesFile(this.dir)).inboxes;
  }

  private get order(): InboxStamp<string[]> | null {
    return (this.defs ??= readInboxesFile(this.dir)).order;
  }

  private set order(value: InboxStamp<string[]> | null) {
    (this.defs ??= readInboxesFile(this.dir)).order = value;
  }

  private get threads(): Map<string, string> {
    if (this.placed) return this.placed;
    this.placed = readThreadInboxes(this.dir);
    this.dropGone();
    return this.placed;
  }

  private get sessions(): Map<string, string> {
    return (this.placement ??= readSessionInboxes(this.dir)).sessions;
  }

  private get shown(): string | null {
    return (this.placement ??= readSessionInboxes(this.dir)).lastShown;
  }

  private set shown(value: string | null) {
    (this.placement ??= readSessionInboxes(this.dir)).lastShown = value;
  }

  stampAs(by: () => string | null): void {
    this.stamper = by;
  }

  /** The server's switch for the feature. Off (the default), the store writes nothing of it on its own. */
  switchedBy(on: () => boolean): void {
    this.switch = on;
  }

  on(): boolean {
    return this.switch();
  }

  onChange(listener: (change: InboxesChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(change: InboxesChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {
        // A listener's failure never fails the write.
      }
    }
  }

  private stamp<T>(value: T): InboxStamp<T> {
    return { value, at: this.now(), by: this.stamper() };
  }

  /** The Inboxes that exist here: the first always, every other one not deleted. */
  live(): Set<string> {
    const out = new Set([INBOX_FIRST_ID]);
    for (const entry of this.stored.values()) if (!entry.deleted) out.add(entry.id);
    return out;
  }

  /** Every Inbox that exists, in the person's order (the first leads until moved), as the window shows them. */
  list(): InboxDef[] {
    const first = this.stored.get(INBOX_FIRST_ID);
    const defs: InboxDef[] = [
      first ? { id: INBOX_FIRST_ID, name: first.name.value, colour: first.colour.value, order: 0, created_at: first.created_at } : { id: INBOX_FIRST_ID, name: "Inbox", colour: "violet", order: 0, created_at: "1970-01-01T00:00:00.000Z" },
      ...[...this.stored.values()].filter((entry) => entry.id !== INBOX_FIRST_ID && !entry.deleted).map((entry) => ({ id: entry.id, name: entry.name.value, colour: entry.colour.value, order: 0, created_at: entry.created_at })),
    ];
    const rank = new Map((this.order?.value ?? []).map((id, at) => [id, at]));
    const sorted = defs.sort((a, b) => (rank.get(a.id) ?? (a.id === INBOX_FIRST_ID ? -1 : rank.size)) - (rank.get(b.id) ?? (b.id === INBOX_FIRST_ID ? -1 : rank.size)) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    return sorted.map((def, at) => ({ ...def, order: at }));
  }

  /**
   * Multiple Inboxes (set by the server over its stores): the Inbox whose store holds thread `threadId`, or null. The
   * store is the one source for a thread another Inbox holds; the entries below still place a new thread that the
   * first store holds (until placement writes it there), and are folded into its store at the next start.
   */
  heldBy: ((threadId: string) => string | null) | null = null;

  /** THE rule for a thread's Inbox: the Inbox holding it, else its entry, when that Inbox exists here; else the first. */
  inboxOf(threadId: string, live: ReadonlySet<string> = this.live()): string {
    const held = this.heldBy?.(threadId) ?? null;
    if (held !== null && held !== INBOX_FIRST_ID) return inboxOf(held, live);
    return inboxOf(this.threads.get(threadId), live);
  }

  /** Every thread's placement entry ([thread id, Inbox id]): what the fold at start moves into its Inbox's store. */
  placedThreads(): [string, string][] {
    return [...this.threads];
  }

  /** A thread's records moved between Inbox stores (move.ts): its placement entry goes, and the windows are told. */
  threadMoved(threadId: string, from: string): void {
    if (this.threads.delete(threadId)) this.saveThreads();
    const to = this.inboxOf(threadId);
    if (from !== to) this.changed({ kind: "move", thread_id: threadId, from, to });
  }

  private saveDefs(): void {
    const inboxes: Record<string, object> = {};
    for (const entry of this.stored.values()) {
      const { id: _id, ...rest } = entry;
      inboxes[entry.id] = rest;
    }
    writeSide(join(this.dir, INBOX_INBOXES_FILE), 2, { inboxes, ...(this.order ? { order: this.order } : {}) });
    this.changed({ kind: "inboxes" });
  }

  private saveThreads(): void {
    writeSide(join(this.dir, INBOX_THREAD_INBOXES_FILE), 1, this.threads.size === 0 ? null : { threads: Object.fromEntries(this.threads) });
  }

  private savePlacement(): void {
    writeSide(join(this.dir, INBOX_SESSION_INBOXES_FILE), 1, { last_shown: this.shown, sessions: Object.fromEntries(this.sessions) });
  }

  /** New Inbox: last in the order. */
  create(name: string, colour: InboxColour, id: string): InboxDef {
    const at = this.now();
    this.stored.set(id, { id, name: this.stamp(name), colour: this.stamp(colour), created_at: new Date(at).toISOString() });
    this.order = this.stamp([...this.list().map((def) => def.id).filter((known) => known !== id), id]);
    this.saveDefs();
    return this.list().find((def) => def.id === id)!;
  }

  /** Rename or recolour an Inbox that exists here. */
  update(id: string, change: { name?: string; colour?: InboxColour }): InboxDef {
    const current = this.list().find((def) => def.id === id);
    if (!current) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "id" });
    const entry = this.stored.get(id);
    const name = change.name !== undefined && change.name !== current.name ? this.stamp(change.name) : (entry?.name ?? { value: current.name, at: 0, by: null });
    const colour = change.colour !== undefined && change.colour !== current.colour ? this.stamp(change.colour) : (entry?.colour ?? { value: current.colour, at: 0, by: null });
    this.stored.set(id, { id, name, colour, created_at: current.created_at });
    this.saveDefs();
    return this.list().find((def) => def.id === id)!;
  }

  /** Delete an Inbox (never the first): a tombstone stays, and its threads go to the first Inbox. No thread is deleted. */
  delete(id: string): void {
    const entry = this.stored.get(id);
    if (id === INBOX_FIRST_ID || !entry || entry.deleted) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "id" });
    this.stored.set(id, { ...entry, deleted: { at: this.now(), by: this.stamper() } });
    const moved = [...this.threads].filter(([, inbox]) => inbox === id).map(([thread]) => thread);
    for (const thread of moved) this.threads.delete(thread);
    if (moved.length > 0) this.saveThreads();
    this.saveDefs();
    // Sessions that started there, and the Inbox last in front when it was this one: placed by the ladder again.
    const bound = [...this.sessions].filter(([, inbox]) => inbox === id).map(([session]) => session);
    for (const session of bound) this.sessions.delete(session);
    const wasShown = this.shown === id;
    if (wasShown) this.shown = null;
    if (bound.length === 0 && !wasShown) return;
    try {
      this.savePlacement();
    } catch {
      // Not kept past a restart: place() still skips a deleted Inbox.
    }
  }

  /** An Inbox besides the first was ever made here (deleted since or not): the New Inbox tip is no longer due. */
  hadAnother(): boolean {
    for (const id of this.stored.keys()) if (id !== INBOX_FIRST_ID) return true;
    return false;
  }

  /** An Inbox deleted here or on a linked computer (its tombstone), as opposed to one not known here yet. */
  isDeleted(id: string): boolean {
    return this.stored.get(id)?.deleted !== undefined;
  }

  /** The person's order (ids not named keep theirs, after). */
  reorder(ids: readonly string[]): void {
    const rank = new Map(ids.map((id, at) => [id, at]));
    const listed = this.list();
    this.order = this.stamp([...listed].sort((a, b) => (rank.get(a.id) ?? listed.length + a.order) - (rank.get(b.id) ?? listed.length + b.order)).map((def) => def.id));
    this.saveDefs();
  }

  /**
   * Put a thread in an Inbox (Move to Inbox…, or where a new thread starts). The id may name an Inbox not known here
   * yet (a linked computer's): it is kept and reads as the first Inbox until that Inbox arrives. `quiet`: a new
   * thread, whose own record tells the windows.
   */
  setThread(threadId: string, inbox: string, quiet = false): void {
    const live = this.live();
    const from = this.inboxOf(threadId, live);
    const before = this.threads.get(threadId) ?? INBOX_FIRST_ID;
    if (before === inbox) return;
    if (inbox === INBOX_FIRST_ID) this.threads.delete(threadId);
    else this.threads.set(threadId, inbox);
    this.saveThreads();
    const to = this.inboxOf(threadId, live);
    if (!quiet && from !== to) this.changed({ kind: "move", thread_id: threadId, from, to });
  }

  /** Drop the entries of threads that no longer exist (every store load; entries not read yet: when they are). */
  prune(exists: (threadId: string) => boolean): void {
    this.exists = exists;
    if (this.placed) this.dropGone();
  }

  private dropGone(): void {
    const { exists, placed } = this;
    if (!exists || !placed) return;
    let dropped = false;
    for (const thread of [...placed.keys()]) {
      if (exists(thread)) continue;
      placed.delete(thread);
      dropped = true;
    }
    if (!dropped) return;
    try {
      this.saveThreads();
    } catch {
      // Best effort: the next load prunes it again.
    }
  }

  /** The Inbox an agent session's new threads start in, once fixed; undefined before its first. */
  sessionInbox(session: string): string | undefined {
    return this.sessions.get(session);
  }

  /**
   * Fix a session's Inbox, unless it already has one. A binding to a deleted Inbox is no binding (a tombstone that came
   * from a linked computer, or a delete whose placement write failed): it is replaced.
   */
  bindSession(session: string, inbox: string): void {
    if (!session) return;
    const held = this.sessions.get(session);
    if (held !== undefined && !this.isDeleted(held)) return;
    this.sessions.set(session, inbox);
    try {
      this.savePlacement();
    } catch {
      // Not kept past a restart: its next new thread is placed again.
    }
  }

  /** The Inbox the person last had in front of them (any window, any device), or null. */
  lastShown(): string | null {
    return this.shown;
  }

  setLastShown(inbox: string): void {
    if (this.shown === inbox) return;
    this.shown = inbox;
    try {
      this.savePlacement();
    } catch {
      // Not kept past a restart.
    }
  }
}

export { INBOX_FIRST_ID };
