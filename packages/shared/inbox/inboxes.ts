/**
 * Multiple Inboxes on disk, beside the event log in the Inbox's folder:
 *
 *   inboxes.json         the Inboxes themselves, the same set on every linked computer (core/inbox-inboxes.ts merges it)
 *   thread-inboxes.json  where this computer's threads, routines and cards are: { items: { [id]: { inbox, move?, from? } } }
 *   moved-tell.json      the agents still to be told that the person moved their thread
 *
 * The first two are kept in two copies written one after the other, each with a count `n`; the readable copy with the
 * higher `n` stands, so one damaged, lost or old copy changes nothing. Nothing is written until the person makes a
 * second Inbox or changes the first. From then on every thread has an entry, in the first Inbox too, so one without is
 * known to have lost its place (`lost`) and is never taken for one the person keeps in the first Inbox.
 */
import { chmodSync, closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanInboxName,
  hadAnotherInbox,
  inboxOf,
  inboxRecord,
  INBOX_FIRST_ID,
  isInboxBoxId,
  mergeInboxes,
  nextStamp,
  orderedInboxes,
  readInboxSet,
  type InboxColour,
  type InboxDef,
  type InboxRecord,
  type InboxSet,
} from "@plannotator/core/inbox-inboxes";
import { InboxError } from "./schema";

export const INBOXES_FILE = "inboxes.json";
export const THREAD_INBOXES_FILE = "thread-inboxes.json";
export const MOVED_TELL_FILE = "moved-tell.json";
const INBOXES_VERSION = 3;
const PLACES_VERSION = 2;
const TELL_VERSION = 1;

interface Place {
  inbox: string;
  /** Its last move, and where it was before it. */
  move?: string;
  from?: string;
}

/** One item of a move. `after`: its last move as the window saw it (null: never moved), so a later one is never undone. */
export interface InboxMoveItem {
  id: string;
  inbox: string;
  after: string | null;
}

export interface InboxMoved {
  /** Each item and where it was: what an Undo sends back. */
  moved: { id: string; from: string }[];
  /** Moved again since the window looked: left where they are. */
  skipped: string[];
}

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const copyOf = (file: string): string => file.replace(/\.json$/, ".copy.json");

type SideFile = { state: "missing" | "bad" | "newer" } | { state: "ok"; value: Record<string, unknown> };

function readSide(file: string, version: number): SideFile {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return { state: (e as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "bad" };
  }
  if (!plain(value) || typeof value.v !== "number") return { state: "bad" };
  if (value.v > version) return { state: "newer" };
  return value.v === version ? { state: "ok", value } : { state: "bad" };
}

function writeSide(file: string, version: number, value: object): void {
  if (readSide(file, version).state === "bad") renameSync(file, `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: version, ...value })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  const fd = openSync(temp, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
}

const NEWER = "A newer Plannotator wrote the Inboxes; update Plannotator to change them.";

/** A file kept in two copies. */
class TwoCopies {
  private n = 0;
  readonly value: Record<string, unknown> | null;
  readonly newer: boolean;

  constructor(
    private readonly file: string,
    private readonly version: number,
  ) {
    const both = [file, copyOf(file)].map((path) => readSide(path, version));
    this.newer = both.some((one) => one.state === "newer");
    let newest: Record<string, unknown> | null = null;
    for (const one of both) {
      if (one.state !== "ok" || !Number.isSafeInteger(one.value.n) || (one.value.n as number) <= this.n) continue;
      this.n = one.value.n as number;
      newest = one.value;
    }
    this.value = newest;
  }

  /** Written once the first copy is; a second copy that fails is made good by the next write. */
  write(value: object): void {
    if (this.newer) throw new InboxError("inboxes_newer", NEWER);
    const next = { n: this.n + 1, ...value };
    writeSide(this.file, this.version, next);
    this.n = next.n;
    try {
      writeSide(copyOf(this.file), this.version, next);
    } catch {
      // The first copy stands.
    }
  }
}

/** The set in its one form, same-named Inboxes joined. */
const settled = (set: InboxSet): InboxSet => mergeInboxes(set, set);

function readPlaces(value: Record<string, unknown> | null): Map<string, Place> | null {
  if (!value || !plain(value.items)) return null;
  const places = new Map<string, Place>();
  for (const [id, entry] of Object.entries(value.items)) {
    if (!plain(entry) || !isInboxBoxId(entry.inbox)) continue;
    places.set(id, { inbox: entry.inbox, ...(typeof entry.move === "string" ? { move: entry.move } : {}), ...(isInboxBoxId(entry.from) ? { from: entry.from } : {}) });
  }
  return places;
}

export class InboxPlaces {
  private readonly setFile: TwoCopies;
  private readonly placeFile: TwoCopies;
  private set: InboxSet;
  private places: Map<string, Place> | null;

  /** `self`: this computer's `ibx_…` id, on every change it makes. */
  constructor(
    private readonly dir: string,
    private readonly self: () => string,
  ) {
    this.setFile = new TwoCopies(join(dir, INBOXES_FILE), INBOXES_VERSION);
    this.placeFile = new TwoCopies(join(dir, THREAD_INBOXES_FILE), PLACES_VERSION);
    this.set = settled(readInboxSet(this.setFile.value));
    this.places = readPlaces(this.placeFile.value);
  }

  /** The whole set, as linked computers exchange it. */
  shared(): InboxSet {
    return this.set;
  }

  list(): InboxDef[] {
    return orderedInboxes(this.set);
  }

  /** Whether places are written down: another Inbox was ever made. */
  active(): boolean {
    return hadAnotherInbox(this.set);
  }

  inboxOf(item: string): string {
    return this.places ? inboxOf(this.set, this.places.get(item)?.inbox) : INBOX_FIRST_ID;
  }

  lastMove(item: string): string | null {
    return this.places?.get(item)?.move ?? null;
  }

  /** `threads`: every thread there is, each given an entry in the first Inbox when this makes the second one. */
  create(inbox: { id: string; name: string; colour: InboxColour; created_at: string }, threads: () => Iterable<string>): void {
    const by = this.self();
    if (!isInboxBoxId(inbox.id) || inboxRecord(this.set, inbox.id)) throw new InboxError("validation_error", "id: a new Inbox's id.", { field: "id" });
    const record: InboxRecord = { created_at: inbox.created_at, name: nextStamp(this.freeName(inbox.name), undefined, by), colour: nextStamp(inbox.colour, undefined, by) };
    const order = nextStamp([...this.list().map((one) => one.id), inbox.id], this.set.order, by);
    this.save({ inboxes: { ...this.set.inboxes, [inbox.id]: record }, order }, threads);
  }

  change(id: string, change: { name?: string; colour?: InboxColour; deleted?: boolean }): void {
    const record = inboxRecord(this.set, id);
    if (!record || record.joined) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "id" });
    if (change.deleted !== undefined && id === INBOX_FIRST_ID) throw new InboxError("validation_error", "The first Inbox stays.", { field: "id" });
    const by = this.self();
    const next: InboxRecord = { ...record };
    if (change.name !== undefined && change.name !== record.name.value) next.name = nextStamp(this.freeName(change.name, id), record.name, by);
    if (change.colour !== undefined && change.colour !== record.colour.value) next.colour = nextStamp(change.colour, record.colour, by);
    if (change.deleted !== undefined && change.deleted !== !!record.deleted?.value) next.deleted = nextStamp(change.deleted, record.deleted, by);
    if (next.name === record.name && next.colour === record.colour && next.deleted === record.deleted) return;
    this.save({ ...this.set, inboxes: { ...this.set.inboxes, [id]: next } }, null);
  }

  reorder(ids: readonly string[]): void {
    const live = this.list().map((one) => one.id);
    const named = [...new Set(ids)].filter((id) => live.includes(id));
    this.save({ ...this.set, order: nextStamp([...named, ...live.filter((id) => !named.includes(id))], this.set.order, this.self()) }, null);
  }

  /** A linked computer's set joins this one's. Answers whether anything changed here. */
  take(far: InboxSet, threads: () => Iterable<string>): boolean {
    const merged = mergeInboxes(this.set, far);
    if (JSON.stringify(merged) === JSON.stringify(this.set)) return false;
    this.save(merged, threads);
    return true;
  }

  /** Where a new thread, routine or card starts. Nothing before there is a second Inbox. */
  place(item: string, inbox: string): void {
    if (!this.active()) return;
    this.known(inbox);
    this.savePlaces(new Map(this.places).set(item, { inbox }));
  }

  /** One write for them all. The same move sent again changes nothing and is answered as it was. */
  move(items: readonly InboxMoveItem[], move: string): InboxMoved {
    const next = new Map(this.places);
    const out: InboxMoved = { moved: [], skipped: [] };
    let changed = false;
    for (const { id, inbox, after } of items) {
      this.known(inbox);
      const now = next.get(id);
      const from = now?.inbox ?? INBOX_FIRST_ID;
      if (now?.move === move) out.moved.push({ id, from: now.from ?? from });
      else if ((now?.move ?? null) !== after) out.skipped.push(id);
      else {
        next.set(id, { inbox, move, from });
        out.moved.push({ id, from });
        changed = true;
      }
    }
    if (changed) this.savePlaces(next);
    return out;
  }

  /** Items deleted for good. */
  forget(items: Iterable<string>): void {
    if (!this.places) return;
    const next = new Map(this.places);
    let changed = false;
    for (const id of items) changed = next.delete(id) || changed;
    if (changed) this.savePlaces(next);
  }

  /**
   * The threads whose place is not known: no entry though places are written, or one in an Inbox no file names. A newer Plannotator's files are
   * not lost, only not readable here.
   */
  lost(threads: Iterable<string>): string[] {
    if (this.setFile.newer || this.placeFile.newer) return [];
    const active = this.active();
    return [...threads].filter((id) => {
      const entry = this.places?.get(id);
      return entry ? !inboxRecord(this.set, entry.inbox) : active;
    });
  }

  /** The agents to tell about a move, written before the move is made. */
  owe(move: string, sessions: ReadonlyMap<string, readonly string[]>): void {
    const tell = this.readTell();
    for (const [thread, owed] of sessions) tell[thread] = { move, sessions: [...owed] };
    this.writeTell(tell);
  }

  /** Whether this agent is still to be told of the thread's move; it is taken off first, so it is never told twice. */
  takeTell(thread: string, session: string): boolean {
    const tell = this.readTell();
    const owed = Object.hasOwn(tell, thread) ? tell[thread]! : null;
    if (!owed) return false;
    const stands = owed.move === this.lastMove(thread);
    if (stands && !owed.sessions.includes(session)) return false;
    const rest = stands ? owed.sessions.filter((one) => one !== session) : [];
    if (rest.length > 0) tell[thread] = { move: owed.move, sessions: rest };
    else delete tell[thread];
    this.writeTell(tell);
    return stands;
  }

  private readTell(): Record<string, { move: string; sessions: string[] }> {
    const file = readSide(join(this.dir, MOVED_TELL_FILE), TELL_VERSION);
    const out: Record<string, { move: string; sessions: string[] }> = {};
    if (file.state !== "ok" || !plain(file.value.tell)) return out;
    for (const [thread, owed] of Object.entries(file.value.tell)) {
      if (plain(owed) && typeof owed.move === "string" && Array.isArray(owed.sessions)) out[thread] = { move: owed.move, sessions: owed.sessions.filter((one) => typeof one === "string") };
    }
    return out;
  }

  private writeTell(tell: object): void {
    const file = join(this.dir, MOVED_TELL_FILE);
    if (readSide(file, TELL_VERSION).state === "newer") throw new InboxError("inboxes_newer", NEWER);
    writeSide(file, TELL_VERSION, { tell });
  }

  private known(inbox: string): void {
    if (!inboxRecord(this.set, inbox)) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "inbox" });
  }

  private freeName(value: string, except?: string): string {
    const name = cleanInboxName(value);
    if (!name) throw new InboxError("validation_error", "name: an Inbox's name.", { field: "name" });
    const others = this.list().filter((one) => one.id !== except);
    const key = (text: string) => text.normalize("NFKC").toLowerCase();
    if (others.some((one) => key(one.name) === key(name))) throw new InboxError("inbox_name_taken", `There is already an Inbox named ${name}.`, { field: "name" });
    return name;
  }

  /** `threads` only where the set can gain its second Inbox: their entries are on disk before that Inbox is. */
  private save(next: InboxSet, threads: (() => Iterable<string>) | null): void {
    if (this.setFile.newer) throw new InboxError("inboxes_newer", NEWER);
    const set = settled(next);
    if (threads && !this.active() && hadAnotherInbox(set)) {
      const places = new Map(this.places);
      for (const id of threads()) if (!places.has(id)) places.set(id, { inbox: INBOX_FIRST_ID });
      this.savePlaces(places);
    }
    this.setFile.write(set);
    this.set = set;
  }

  private savePlaces(places: Map<string, Place>): void {
    this.placeFile.write({ items: Object.fromEntries(places) });
    this.places = places;
  }
}
