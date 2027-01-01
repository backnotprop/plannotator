/**
 * Multiple Inboxes on disk, beside the event log in the Inbox's folder:
 *
 *   inboxes.json         the Inboxes themselves, the same set on every linked computer (inbox-set.ts merges it)
 *   thread-inboxes.json  where this computer's threads, routines and cards are: { items: { [id]: { inbox, move?, from?, at?, before?, tags? } } }
 *   moved-tell.json      the agents still to be told that the person moved their thread
 *
 * The first two are kept in two copies (two-copies.ts). Nothing is written until the person makes a second Inbox or
 * changes the first. From then on every thread has an entry, in the first Inbox too, so one without is
 * known to have lost its place (`lost`) and is never taken for one the person keeps in the first Inbox.
 */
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
  realInbox,
  standingInbox,
  type InboxBoxId,
  type InboxColour,
  type InboxDef,
  type InboxRecord,
  type InboxSet,
} from "./inbox-set";
import { InboxError } from "./schema";
import { plain, readSide, TwoCopies, writeSide, type InboxFileBlocked } from "./two-copies";

export const INBOXES_FILE = "inboxes.json";
export const THREAD_INBOXES_FILE = "thread-inboxes.json";
export const MOVED_TELL_FILE = "moved-tell.json";
const INBOXES_VERSION = 3;
const PLACES_VERSION = 2;
const TELL_VERSION = 1;

/** Moves taken back that are remembered: a repeat of one comes from an outbox, which keeps far fewer. */
const UNDONE_KEPT = 1000;

/** Where an item is and how it got there: what its Undo, its next move and the word to its agent are checked against. */
export interface InboxPlaceMark {
  inbox: InboxBoxId;
  /** Its last move, and where it was before it. */
  move?: string;
  from?: InboxBoxId;
  /** When the person last moved it, and what that was before `move`, for its Undo. */
  at?: string;
  before?: string;
}

interface Place extends InboxPlaceMark {
  /** Where its tags were last settled, when that is another than `inbox` (deleted, or joined to one). */
  tags?: InboxBoxId;
}

/** What changes with a thread's Inbox. Neither is called before there is a second one. */
export interface InboxSettling {
  /** The threads' and cards' tags `to` has for them: what they show in `from`. May be asked again. */
  settleTags(items: readonly string[], from: InboxBoxId, to: InboxBoxId): void;
  /** Threads have left these Inboxes. */
  left(inboxes: ReadonlySet<InboxBoxId>): void;
}

/** One item of a move. `after`: its last move as the window saw it (null: never moved), so a later one is never undone. */
export interface InboxMoveItem {
  id: string;
  inbox: InboxBoxId;
  after: string | null;
}

export interface InboxMoved {
  /** Each item and where it was: what an Undo sends back. */
  moved: { id: string; from: InboxBoxId }[];
  skipped: InboxLeft[];
}

/** An item of a move left where it is: moved again since the window looked, or not movable here (deleted, or never here). */
export interface InboxLeft {
  id: string;
  why: "moved_again" | "not_here";
}

const nameKey = (name: string): string => name.normalize("NFKC").toLowerCase();

/** The live Inboxes' names as the Inbox's folder has them, for a command that runs beside the Inbox. */
export const inboxNamesIn = (dir: string): string[] => orderedInboxes(settled(readInboxSet(new TwoCopies(join(dir, INBOXES_FILE), INBOXES_VERSION).value))).map((one) => one.name);

/** The set in its one form, same-named Inboxes joined. */
const settled = (set: InboxSet): InboxSet => mergeInboxes(set, set);

/** A mark kept elsewhere, picked by name; null for one that names no Inbox. */
export function readPlaceMark(value: unknown): InboxPlaceMark | null {
  if (!plain(value) || !isInboxBoxId(value.inbox)) return null;
  const { inbox, move, from, at, before } = value;
  return { inbox, ...(typeof move === "string" ? { move } : {}), ...(isInboxBoxId(from) ? { from } : {}), ...(typeof at === "string" ? { at } : {}), ...(typeof before === "string" ? { before } : {}) };
}

function readPlaces(value: Record<string, unknown> | null): Map<string, Place> | null {
  if (!value || !plain(value.items)) return null;
  const places = new Map<string, Place>();
  for (const [id, entry] of Object.entries(value.items)) {
    const mark = readPlaceMark(entry);
    const tags = plain(entry) ? entry.tags : null;
    if (mark) places.set(id, { ...mark, ...(isInboxBoxId(tags) ? { tags } : {}) });
  }
  return places;
}

const readUndone = (value: Record<string, unknown> | null): string[] => (Array.isArray(value?.undone) ? value.undone.filter((one): one is string => typeof one === "string") : []);

interface Going {
  ids: string[];
  from: InboxBoxId;
  to: InboxBoxId;
}

function goes(going: Map<string, Going>, id: string, from: InboxBoxId, to: InboxBoxId): void {
  if (from === to) return;
  const key = `${from} ${to}`;
  const one = going.get(key);
  if (one) one.ids.push(id);
  else going.set(key, { ids: [id], from, to });
}

export class InboxPlaces {
  private readonly setFile: TwoCopies;
  private readonly placeFile: TwoCopies;
  private set: InboxSet;
  private places: Map<string, Place> | null;
  private undone: string[];

  /** `self`: this computer's `ibx_…` id, on every change it makes. */
  constructor(
    private readonly dir: string,
    private readonly self: () => string,
    private readonly settling: InboxSettling | null = null,
  ) {
    this.setFile = new TwoCopies(join(dir, INBOXES_FILE), INBOXES_VERSION);
    this.placeFile = new TwoCopies(join(dir, THREAD_INBOXES_FILE), PLACES_VERSION);
    this.set = settled(readInboxSet(this.setFile.value));
    this.places = readPlaces(this.placeFile.value);
    this.undone = readUndone(this.placeFile.value);
  }

  /** Why places cannot be changed now, for a window to say; what shows then may not be where the person keeps it. */
  blocked(): InboxFileBlocked {
    this.fresh(false);
    return this.setFile.blocked ?? this.placeFile.blocked;
  }

  private fresh(now: boolean): void {
    if (this.setFile.reread(now)) this.set = settled(readInboxSet(this.setFile.value));
    if (!this.placeFile.reread(now)) return;
    this.places = readPlaces(this.placeFile.value);
    this.undone = readUndone(this.placeFile.value);
  }

  /** The whole set, as linked computers exchange it. */
  shared(): InboxSet {
    this.fresh(false);
    return this.set;
  }

  list(): InboxDef[] {
    return orderedInboxes(this.set);
  }

  /** The live Inbox of this name, whatever its case. */
  named(name: string): InboxDef | null {
    this.fresh(false);
    const clean = cleanInboxName(name);
    return (clean && this.list().find((one) => nameKey(one.name) === nameKey(clean))) || null;
  }

  /** Whether places are written down: another Inbox was ever made. */
  active(): boolean {
    this.fresh(false);
    return hadAnotherInbox(this.set);
  }

  inboxOf(item: string): InboxBoxId {
    this.fresh(false);
    return this.places ? inboxOf(this.set, this.places.get(item)?.inbox) : INBOX_FIRST_ID;
  }

  /** The Inbox an item is kept in, also while that one is deleted and the first stands in for it. */
  realInboxOf(item: string): InboxBoxId {
    this.fresh(false);
    return this.real(this.places?.get(item)?.inbox ?? INBOX_FIRST_ID);
  }

  real(inbox: InboxBoxId): InboxBoxId {
    this.fresh(false);
    return realInbox(this.set, inbox);
  }

  /** The live Inbox an id kept elsewhere (an agent's) means; null for a deleted one. */
  stands(inbox: InboxBoxId): InboxBoxId | null {
    this.fresh(false);
    return standingInbox(this.set, inbox);
  }

  lastMove(item: string): string | null {
    this.fresh(false);
    return this.places?.get(item)?.move ?? null;
  }

  /** When the person last moved it; null for never, or taken back. */
  movedAt(item: string): string | null {
    this.fresh(false);
    return this.places?.get(item)?.at ?? null;
  }

  /** `threads`: every thread there is, each given an entry in the first Inbox when this makes the second one. */
  create(inbox: { id: InboxBoxId; name: string; colour: InboxColour; created_at: string }, threads: () => Iterable<string>): void {
    this.fresh(true);
    const by = this.self();
    if (!isInboxBoxId(inbox.id) || inboxRecord(this.set, inbox.id)) throw new InboxError("validation_error", "id: a new Inbox's id.", { field: "id" });
    const record: InboxRecord = { created_at: inbox.created_at, name: nextStamp(this.freeName(inbox.name), undefined, by), colour: nextStamp(inbox.colour, undefined, by) };
    const order = nextStamp([...this.list().map((one) => one.id), inbox.id], this.set.order, by);
    this.save({ inboxes: { ...this.set.inboxes, [inbox.id]: record }, order }, threads);
  }

  change(id: InboxBoxId, change: { name?: string; colour?: InboxColour; deleted?: boolean }): void {
    this.fresh(true);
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

  reorder(ids: readonly InboxBoxId[]): void {
    this.fresh(true);
    const live = this.list().map((one) => one.id);
    const named = [...new Set(ids)].filter((id) => live.includes(id));
    this.save({ ...this.set, order: nextStamp([...named, ...live.filter((id) => !named.includes(id))], this.set.order, this.self()) }, null);
  }

  /** A linked computer's set joins this one's. Answers whether anything changed here. */
  take(far: InboxSet, threads: () => Iterable<string>): boolean {
    this.fresh(true);
    const merged = mergeInboxes(this.set, far);
    if (JSON.stringify(merged) === JSON.stringify(this.set)) return false;
    this.save(merged, threads);
    return true;
  }

  has(item: string): boolean {
    this.fresh(false);
    return this.places?.has(item) ?? false;
  }

  /** Where a new thread, routine or card starts. Nothing before there is a second Inbox. */
  place(item: string, inbox: InboxBoxId): void {
    this.fresh(true);
    if (!this.active()) return;
    this.known(inbox);
    this.savePlaces(new Map(this.places).set(item, { inbox }), false);
  }

  /** All that is kept of where an item is, a deleted Inbox as itself; null for one with no entry. */
  markOf(item: string): InboxPlaceMark | null {
    this.fresh(false);
    return readPlaceMark(this.places?.get(item));
  }

  /** An item that left this store and is back: where it was, with its last move. The Inbox must be known here (`take` the set first). */
  putBack(item: string, mark: InboxPlaceMark): void {
    this.fresh(true);
    if (!this.active()) return;
    this.known(mark.inbox);
    this.savePlaces(new Map(this.places).set(item, readPlaceMark(mark)!), true);
  }

  /** The items whose last move is this one, and where each was before it. */
  movedBy(move: string): { id: string; from: InboxBoxId }[] {
    this.fresh(true);
    return [...(this.places ?? [])].flatMap(([id, entry]) => (entry.move === move ? [{ id, from: entry.from ?? INBOX_FIRST_ID }] : []));
  }

  /** One write for them all, their tags settled before it. The same move sent again changes nothing and is answered as it was. */
  move(items: readonly InboxMoveItem[], move: string, undone = this.undone): InboxMoved {
    this.fresh(true);
    const moment = new Date().toISOString();
    const next = new Map(this.places);
    const out: InboxMoved = { moved: [], skipped: [] };
    const going = new Map<string, Going>();
    let changed = false;
    for (const { id, inbox, after } of items) {
      this.known(inbox);
      const now = next.get(id);
      const from = now?.inbox ?? INBOX_FIRST_ID;
      if (now?.move === move) out.moved.push({ id, from: now.from ?? from });
      else if ((now?.move ?? null) !== after) out.skipped.push({ id, why: "moved_again" });
      else {
        const to = inboxOf(this.set, inbox);
        goes(going, id, this.tagsAt(now), to);
        const at = now?.move && undone.includes(now.move) ? now.before : moment;
        next.set(id, { inbox, move, from, ...(at ? { at } : {}), ...(now?.at ? { before: now.at } : {}), ...(to === inbox ? {} : { tags: to }) });
        out.moved.push({ id, from });
        changed = true;
      }
    }
    if (changed) this.settle(going, next, undone);
    else if (undone !== this.undone) this.savePlaces(next, true, undone);
    return out;
  }

  /** Whether this move was taken back: sent again, late, it is not made. */
  wasUndone(move: string): boolean {
    this.fresh(false);
    return this.undone.includes(move);
  }

  /** `move` puts the items of `undone` back, in the one write that remembers it was taken back. */
  undo(undone: string, items: readonly InboxMoveItem[], move: string): void {
    this.fresh(true);
    this.move(items, move, this.undone.includes(undone) ? this.undone : [...this.undone, undone].slice(-UNDONE_KEPT));
  }

  /**
   * Threads whose Inbox was deleted, brought back or joined to another: their tags follow. Run after each such change, and
   * at the start for one cut short. A thread in an Inbox no file names is left alone.
   */
  settleRedirected(): void {
    this.fresh(true);
    if (!this.places || !this.settling) return;
    const next = new Map(this.places);
    const going = new Map<string, Going>();
    for (const [id, entry] of this.places) {
      if (!inboxRecord(this.set, entry.inbox)) continue;
      const to = inboxOf(this.set, entry.inbox);
      const from = entry.tags ?? entry.inbox;
      if (from === to) continue;
      goes(going, id, from, to);
      const { tags: _was, ...rest } = entry;
      next.set(id, to === entry.inbox ? rest : { ...rest, tags: to });
    }
    if (going.size > 0) this.settle(going, next);
  }

  private tagsAt(entry: Place | undefined): InboxBoxId {
    return entry && inboxRecord(this.set, entry.inbox) ? (entry.tags ?? entry.inbox) : INBOX_FIRST_ID;
  }

  private settle(going: ReadonlyMap<string, Going>, next: Map<string, Place>, undone = this.undone): void {
    for (const { ids, from, to } of going.values()) this.settling?.settleTags(ids, from, to);
    this.savePlaces(next, true, undone);
    try {
      this.settling?.left(new Set([...going.values()].map((one) => one.from)));
    } catch {
      // A tag nobody uses stays.
    }
  }

  /** Items deleted for good. */
  forget(items: Iterable<string>): void {
    this.fresh(true);
    if (!this.places) return;
    const next = new Map(this.places);
    let changed = false;
    for (const id of items) changed = next.delete(id) || changed;
    if (changed) this.savePlaces(next, false);
  }

  /**
   * The threads whose place is not known: no entry though places are written, or one in an Inbox no file names. None while
   * the files are `blocked`: not lost, only not readable now.
   */
  lost(threads: Iterable<string>): string[] {
    if (this.blocked()) return [];
    const active = this.active();
    return [...threads].filter((id) => {
      const entry = this.places?.get(id);
      return entry ? !inboxRecord(this.set, entry.inbox) : active;
    });
  }

  /** The agents to tell about a move, by thread, written before the move is made. A later move of a thread takes its place. */
  owe(move: string, inbox: InboxBoxId, threads: ReadonlyMap<string, readonly string[]>): void {
    if (threads.size === 0) return;
    const tell = this.readTell();
    for (const [thread, sessions] of threads) tell[thread] = { move, inbox, sessions: [...sessions] };
    this.writeTell(tell);
  }

  /**
   * The Inbox this agent is still to be told its thread moved to; it is taken off first, so it is never told twice. Null
   * for a move taken back, or one never made (`here`: a thread of this computer, whose last move is known).
   */
  takeTell(thread: string, sessions: readonly string[], here: boolean): InboxBoxId | null {
    const tell = this.readTell();
    const owed = Object.hasOwn(tell, thread) ? tell[thread]! : null;
    if (!owed) return null;
    const stands = here ? owed.move === this.lastMove(thread) : !this.wasUndone(owed.move);
    const rest = stands ? owed.sessions.filter((one) => !sessions.includes(one)) : [];
    if (rest.length === owed.sessions.length) return null;
    if (rest.length > 0) tell[thread] = { ...owed, sessions: rest };
    else delete tell[thread];
    this.writeTell(tell);
    return stands ? owed.inbox : null;
  }

  private readTell(): Record<string, { move: string; inbox: InboxBoxId; sessions: string[] }> {
    const file = readSide(join(this.dir, MOVED_TELL_FILE), TELL_VERSION);
    const out: Record<string, { move: string; inbox: InboxBoxId; sessions: string[] }> = {};
    if (file.state !== "ok" || !plain(file.value.tell)) return out;
    for (const [thread, owed] of Object.entries(file.value.tell)) {
      if (plain(owed) && typeof owed.move === "string" && isInboxBoxId(owed.inbox) && Array.isArray(owed.sessions)) out[thread] = { move: owed.move, inbox: owed.inbox, sessions: owed.sessions.filter((one) => typeof one === "string") };
    }
    return out;
  }

  private writeTell(tell: object): void {
    const file = join(this.dir, MOVED_TELL_FILE);
    writeSide(file, TELL_VERSION, { tell }, false);
  }

  private known(inbox: InboxBoxId): void {
    if (!inboxRecord(this.set, inbox)) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "inbox" });
  }

  private freeName(value: string, except?: string): string {
    const name = cleanInboxName(value);
    if (!name) throw new InboxError("validation_error", "name: an Inbox's name.", { field: "name" });
    const others = this.list().filter((one) => one.id !== except);
    if (others.some((one) => nameKey(one.name) === nameKey(name))) throw new InboxError("inbox_name_taken", `There is already an Inbox named ${name}.`, { field: "name" });
    return name;
  }

  /** `threads` only where the set can gain its second Inbox: their entries are on disk before that Inbox is. */
  private save(next: InboxSet, threads: (() => Iterable<string>) | null): void {
    const set = settled(next);
    if (threads && !this.active() && hadAnotherInbox(set)) {
      const places = new Map(this.places);
      for (const id of threads()) if (!places.has(id)) places.set(id, { inbox: INBOX_FIRST_ID });
      this.savePlaces(places, true);
    }
    this.setFile.write(set, true);
    this.set = set;
    try {
      this.settleRedirected();
    } catch {
      // The Inboxes are as asked; the next start settles the tags.
    }
  }

  /** `flush` for what only the person can say again: a new thread's place lost with the power is known to be. */
  private savePlaces(places: Map<string, Place>, flush: boolean, undone = this.undone): void {
    this.placeFile.write({ items: Object.fromEntries(places), ...(undone.length > 0 ? { undone } : {}) }, flush);
    this.places = places;
    this.undone = undone;
  }
}
