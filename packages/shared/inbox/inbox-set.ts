/**
 * Multiple Inboxes: the rules that need no disk. The set of Inboxes is the same on every linked computer, merged with
 * no clocks; `inboxOf` is the one rule for which Inbox an entry means. The files are inboxes.ts.
 */

export type InboxBoxId = `box_${string}`;
/** What a read of many threads is of: one Inbox, or every thread whatever its Inbox. */
export type InboxScope = InboxBoxId | "all";

/** The same on every computer, so two that never met agree on it. It sorts before every other id. */
export const INBOX_FIRST_ID: InboxBoxId = "box_00000000000000000000000000";
const BOX_ID = /^box_[0-9A-HJKMNP-TV-Z]{26}$/;

export const INBOX_COLOURS = ["violet", "pink", "red", "amber", "olive", "green", "teal", "blue"] as const;
export type InboxColour = (typeof INBOX_COLOURS)[number];
export const INBOX_NAME_MAX = 60;

/** One field as last set: `rev` counts its changes, `by` is the computer (`ibx_…`) that made this one. */
export interface InboxStamp<T> {
  value: T;
  rev: number;
  by: string;
}

export interface InboxRecord {
  created_at: string;
  name: InboxStamp<string>;
  colour: InboxStamp<InboxColour>;
  deleted?: InboxStamp<boolean>;
  /** The Inbox of the same name this one became part of: always a smaller id, never undone. */
  joined?: InboxBoxId;
}

export interface InboxSet {
  inboxes: Record<InboxBoxId, InboxRecord>;
  order?: InboxStamp<InboxBoxId[]>;
}

export interface InboxDef {
  id: InboxBoxId;
  name: string;
  colour: InboxColour;
  created_at: string;
}

/** The first Inbox's name until the person gives it one: with one Inbox it is never shown. */
export const INBOX_FIRST_NAME = "Inbox";

const FIRST: InboxRecord = {
  created_at: "1970-01-01T00:00:00.000Z",
  name: { value: INBOX_FIRST_NAME, rev: 0, by: "" },
  colour: { value: "violet", rev: 0, by: "" },
};

export const isInboxBoxId = (value: unknown): value is InboxBoxId => typeof value === "string" && BOX_ID.test(value);
export const isInboxColour = (value: unknown): value is InboxColour => (INBOX_COLOURS as readonly unknown[]).includes(value);

/** A name as typed: one line, at most INBOX_NAME_MAX characters; null when nothing is left. */
export function cleanInboxName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return [...value.replace(/\s+/g, " ").trim()].slice(0, INBOX_NAME_MAX).join("").trim() || null;
}

const nameKey = (name: string): string => name.normalize("NFKC").toLowerCase();

export const inboxRecord = (set: InboxSet, id: InboxBoxId): InboxRecord | undefined => (Object.hasOwn(set.inboxes, id) ? set.inboxes[id] : id === INBOX_FIRST_ID ? FIRST : undefined);

/** Above 0: `a` stands over `b`. Every pair of different stamps has an order, and it is the same on every computer. */
export function compareStamps(a: InboxStamp<unknown>, b: InboxStamp<unknown>): number {
  if (a.rev !== b.rev) return a.rev - b.rev;
  if (a.by !== b.by) return a.by > b.by ? 1 : -1;
  const [x, y] = [JSON.stringify(a.value), JSON.stringify(b.value)];
  return x === y ? 0 : x > y ? 1 : -1;
}

export const nextStamp = <T>(value: T, over: InboxStamp<T> | undefined, by: string): InboxStamp<T> => ({ value, rev: (over?.rev ?? 0) + 1, by });

function later<T>(a: InboxStamp<T> | undefined, b: InboxStamp<T> | undefined): InboxStamp<T> | undefined {
  if (!a || !b) return a ?? b;
  return compareStamps(a, b) >= 0 ? a : b;
}

const smaller = <T extends string>(a: T | undefined, b: T | undefined): T | undefined => (a === undefined || b === undefined ? (a ?? b) : a < b ? a : b);

function mergeRecords(a: InboxRecord, b: InboxRecord): InboxRecord {
  const deleted = later(a.deleted, b.deleted);
  const joined = smaller(a.joined, b.joined);
  return {
    created_at: smaller(a.created_at, b.created_at)!,
    name: later(a.name, b.name)!,
    colour: later(a.colour, b.colour)!,
    ...(deleted ? { deleted } : {}),
    ...(joined ? { joined } : {}),
  };
}

const idsOf = (set: InboxSet): InboxBoxId[] => Object.keys(set.inboxes) as InboxBoxId[];
const isLive = (record: InboxRecord): boolean => !record.joined && !record.deleted?.value;

/** Live Inboxes of one name become one: the larger ids join the smallest. */
function joinSameNames(set: InboxSet): InboxSet {
  const inboxes = { ...set.inboxes };
  const byName = new Map<string, InboxBoxId>([[nameKey(inboxRecord(set, INBOX_FIRST_ID)!.name.value), INBOX_FIRST_ID]]);
  for (const id of idsOf(set).sort()) {
    const record = inboxes[id]!;
    if (id === INBOX_FIRST_ID || !isLive(record)) continue;
    const key = nameKey(record.name.value);
    const joined = byName.get(key);
    if (joined) inboxes[id] = { ...record, joined };
    else byName.set(key, id);
  }
  return { ...set, inboxes };
}

/**
 * Two computers' sets as one. Each field keeps the greatest stamp seen (`joined` the smallest id), so any order of
 * merges, repeats included, ends in the same set on every computer.
 */
export function mergeInboxes(a: InboxSet, b: InboxSet): InboxSet {
  const inboxes: Record<InboxBoxId, InboxRecord> = {};
  for (const id of [...new Set([...idsOf(a), ...idsOf(b)])].sort()) {
    const [x, y] = [a.inboxes[id], b.inboxes[id]];
    inboxes[id] = x && y ? mergeRecords(x, y) : (x ?? y)!;
  }
  const order = later(a.order, b.order);
  return joinSameNames({ inboxes, ...(order ? { order } : {}) });
}

/** The Inbox an id is really for, deleted or not: a joined one is the one it joined. A join always names a smaller id, so this ends. */
export function realInbox(set: InboxSet, inbox: InboxBoxId): InboxBoxId {
  let id = inbox;
  for (;;) {
    const record = inboxRecord(set, id);
    if (id === INBOX_FIRST_ID || !record || record.deleted?.value || !record.joined || record.joined >= id) return id;
    id = record.joined;
  }
}

/** The live Inbox an id means; null for a deleted one, or one not known here. */
export function standingInbox(set: InboxSet, inbox: InboxBoxId): InboxBoxId | null {
  const id = realInbox(set, inbox);
  const record = inboxRecord(set, id);
  return id === INBOX_FIRST_ID || (record && !record.deleted?.value) ? id : null;
}

/** The Inbox an entry means: with no entry, or none that stands, the first. */
export const inboxOf = (set: InboxSet, entry: InboxBoxId | null | undefined): InboxBoxId => (entry && standingInbox(set, entry)) || INBOX_FIRST_ID;

/** The live Inboxes in the person's order; one the order does not name (made on another computer meanwhile) is last. */
export function orderedInboxes(set: InboxSet): InboxDef[] {
  const live = [INBOX_FIRST_ID, ...idsOf(set).filter((id) => id !== INBOX_FIRST_ID && isLive(set.inboxes[id]!))].sort();
  const named = [...new Set((set.order?.value ?? []).map((id) => standingInbox(set, id)))].filter((id) => id !== null && live.includes(id)) as InboxBoxId[];
  return [...named, ...live.filter((id) => !named.includes(id))].map((id) => {
    const { name, colour, created_at } = inboxRecord(set, id)!;
    return { id, name: name.value, colour: colour.value, created_at };
  });
}

/** Another Inbox was ever made (deleted since or not): from then on every new thread's place is written down. */
export const hadAnotherInbox = (set: InboxSet): boolean => idsOf(set).some((id) => id !== INBOX_FIRST_ID);

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function readStamp<T>(value: unknown, read: (v: unknown) => T | null): InboxStamp<T> | undefined {
  if (!plain(value) || !Number.isSafeInteger(value.rev) || (value.rev as number) < 0 || typeof value.by !== "string" || value.by.length > 64) return undefined;
  const checked = read(value.value);
  return checked === null ? undefined : { value: checked, rev: value.rev as number, by: value.by };
}

/** A set from a file or a linked computer, picked by name; an entry that does not read as an Inbox is left out. */
export function readInboxSet(value: unknown): InboxSet {
  const inboxes: Record<InboxBoxId, InboxRecord> = {};
  if (!plain(value) || !plain(value.inboxes)) return { inboxes };
  for (const [id, entry] of Object.entries(value.inboxes)) {
    if (!isInboxBoxId(id) || !plain(entry) || typeof entry.created_at !== "string") continue;
    const name = readStamp(entry.name, cleanInboxName);
    const colour = readStamp(entry.colour, (v) => (isInboxColour(v) ? v : null));
    if (!name || !colour) continue;
    const other = id !== INBOX_FIRST_ID;
    const deleted = other ? readStamp(entry.deleted, (v) => (typeof v === "boolean" ? v : null)) : undefined;
    const joined = other && isInboxBoxId(entry.joined) && entry.joined < id ? entry.joined : undefined;
    inboxes[id] = { created_at: entry.created_at, name, colour, ...(deleted ? { deleted } : {}), ...(joined ? { joined } : {}) };
  }
  const order = readStamp(value.order, (v) => (Array.isArray(v) && v.every(isInboxBoxId) ? v : null));
  return { inboxes, ...(order ? { order } : {}) };
}
