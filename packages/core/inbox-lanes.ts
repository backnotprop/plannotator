/**
 * The Board's columns, configurable by the person (`lanes`: Edit columns, a column's menu, Add column).
 *
 * A column the person sees is a LANE: a stable id, a name, a colour and a `kind`. The kind is the built-in column
 * whose rules the lane follows (cards.ts: `INBOX_CARD_COLUMNS`), so everything that already depends on a card's
 * `column` (an agent leaves what the person parked in Backlog, "You: …" in a review column, the automatic move to Done
 * when every PR has merged, the Done column's last week, Cancelled) keeps working, however many lanes the person adds
 * and whatever they call them. A card keeps its `column` (the kind of its lane) and, once it sits in a lane of the
 * person's own making, its `lane`. A card with no `lane` sits in the first lane of its kind, so every card written
 * before lanes existed, and every older agent, reads as before.
 *
 * The default lanes are the built-in columns, with the built-in column ids as their ids. Nothing is stored until the
 * person changes something: `lanes.jsonl` (one snapshot of the whole list per line, kind `board_lanes`, the latest
 * wins) is never read by an older Inbox, which keeps showing the built-in columns.
 *
 * Browser-safe and dependency-free; re-exported by `inbox-types`.
 */

import type { InboxAuthor } from "./inbox-types";
import { inboxTagShownHex } from "./inbox-tag-colours";

/** The built-in columns a lane can follow: every column of the Board's lanes (Dropped is Cancelled, never a lane). */
export const INBOX_LANE_KINDS = ["backlog", "todo", "in_progress", "in_review", "done"] as const;
export type InboxLaneKind = (typeof INBOX_LANE_KINDS)[number];

export interface InboxLane {
  /** A built-in column's id (`todo`) for a default lane, else `lan_` + ULID. Never changes, whatever the lane is called or follows. */
  id: string;
  /** One line, at most INBOX_LANE_NAME_MAX characters, unique (ignoring case) on the Board. */
  name: string;
  /** A `#rrggbb` (the tag swatches), or null for the Board's own look. */
  color: string | null;
  /** The built-in column whose rules this lane follows. */
  kind: InboxLaneKind;
}

/** The Board's lanes, left to right, as the person set them (`rev` counts the writes: a stale write is refused). */
export interface InboxBoardLanes {
  /** Always `board`: one record per Inbox. */
  id: "board";
  rev: number;
  lanes: InboxLane[];
  /** The lane a New card starts in: one of `lanes`. */
  default_lane: string;
  updated_at: string;
  updated_by: InboxAuthor;
}

export const INBOX_LANE_NAME_MAX = 40;
/** Enough for any real workflow; keeps the Board and its menus usable. */
export const INBOX_LANES_MAX = 24;

const HEX = /^#[0-9a-f]{6}$/;
const ID = /^lan_[0-9A-HJKMNP-TV-Z]{26}$/;

/** What the Board reads and writes for every lane kind (the labels the menus give a lane's kind). */
export const INBOX_LANE_KIND_LABELS: Readonly<Record<InboxLaneKind, string>> = {
  backlog: "Backlog",
  todo: "Not started",
  in_progress: "In progress",
  in_review: "Waiting on you",
  done: "Done",
};

const DEFAULT_NAMES: Readonly<Record<InboxLaneKind, string>> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
};

export function isInboxLaneKind(value: unknown): value is InboxLaneKind {
  return typeof value === "string" && (INBOX_LANE_KINDS as readonly string[]).includes(value);
}

/** Whether `value` is a lane id: a built-in column's id or a `lan_` id. */
export function isInboxLaneId(value: unknown): value is string {
  return typeof value === "string" && (isInboxLaneKind(value) || ID.test(value));
}

/** The lanes an Inbox starts with: the built-in columns, in the Board's order. */
export function inboxDefaultLanes(): InboxLane[] {
  return INBOX_LANE_KINDS.map((kind) => ({ id: kind, name: DEFAULT_NAMES[kind], color: null, kind }));
}

/** The key two lane names are the same by: case, accents' composition and surrounding space ignored. */
export function inboxLaneNameKey(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase();
}

/** A name read as one line, or the reason it is refused. Control and bidi characters are refused: they could draw as another name. */
export function normalizeInboxLaneName(value: unknown): { name: string } | { error: string } {
  if (typeof value !== "string") return { error: "name: the column's name, one line." };
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (name === "") return { error: "name: a column needs a name." };
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name) || /\p{Bidi_Control}/u.test(name)) return { error: "name: one line of plain text." };
  if ([...name].length > INBOX_LANE_NAME_MAX) return { error: `name: at most ${INBOX_LANE_NAME_MAX} characters.` };
  return { name };
}

/** A colour as stored: `#rrggbb` (a tag's names read as their hex), or null for none. Anything else is refused (undefined). */
export function normalizeInboxLaneColor(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return undefined;
  const hex = inboxTagShownHex(value.trim().toLowerCase());
  return HEX.test(hex) ? hex : undefined;
}

/**
 * Whether `lanes` can be the Board: 1 to INBOX_LANES_MAX lanes, each with a unique id and a unique name, a known kind
 * and a colour, at least one lane of kind `done` (so every finished card has a place), and `default_lane` one of them
 * and not a Done lane (a New card is never born finished). Returns the reason when not, else null.
 */
export function inboxLanesProblem(lanes: readonly InboxLane[], defaultLane: string): string | null {
  if (lanes.length < 1 || lanes.length > INBOX_LANES_MAX) return `lanes: between 1 and ${INBOX_LANES_MAX} columns.`;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const lane of lanes) {
    if (!isInboxLaneId(lane.id)) return `lanes: ${String(lane.id)} is not a column id.`;
    if (ids.has(lane.id)) return `lanes: the column id ${lane.id} is used twice.`;
    ids.add(lane.id);
    if (!isInboxLaneKind(lane.kind)) return `lanes: ${lane.id} has no known kind.`;
    const named = normalizeInboxLaneName(lane.name);
    if ("error" in named) return `lanes: ${named.error}`;
    const key = inboxLaneNameKey(named.name);
    if (names.has(key)) return `lanes: there is already a column named ${named.name}.`;
    names.add(key);
    if (normalizeInboxLaneColor(lane.color) === undefined || (lane.color !== null && normalizeInboxLaneColor(lane.color) !== lane.color)) return `lanes: ${lane.id} has an unusable colour.`;
  }
  if (!lanes.some((lane) => lane.kind === "done")) return "lanes: keep at least one Done column, so finished cards have a place.";
  const target = lanes.find((lane) => lane.id === defaultLane);
  if (!target) return "default_lane: one of the columns.";
  if (target.kind === "done") return "default_lane: a New card does not start in a Done column.";
  return null;
}

/** Whether a stored record reads as the Board's lanes (a line a later Inbox wrote with more fields still does). */
export function isInboxBoardLanesRecord(value: unknown): value is InboxBoardLanes {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.id !== "board" || !Number.isInteger(record.rev) || !Array.isArray(record.lanes) || typeof record.default_lane !== "string" || typeof record.updated_at !== "string") return false;
  return inboxLanesProblem(record.lanes as InboxLane[], record.default_lane) === null;
}

/** The lane a card is in: its own when it names one that is on the Board, else the first lane of its kind, else the default lane. Never undefined, so no card is ever hidden. */
export function inboxLaneOf(card: { column: string; lane?: string | null }, board: Pick<InboxBoardLanes, "lanes" | "default_lane">): InboxLane {
  const own = card.lane ? board.lanes.find((lane) => lane.id === card.lane) : undefined;
  if (own) return own;
  return board.lanes.find((lane) => lane.kind === card.column) ?? board.lanes.find((lane) => lane.id === board.default_lane) ?? board.lanes[0]!;
}

/**
 * A lane a caller names: its id, or its name ignoring case and spaces, or (for a column id from before lanes, or an
 * agent's `todo`) the first lane of that kind. Null when it names none.
 */
export function inboxLaneNamed(value: unknown, board: Pick<InboxBoardLanes, "lanes">): InboxLane | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const text = value.trim();
  const byId = board.lanes.find((lane) => lane.id === text);
  if (byId) return byId;
  const key = inboxLaneNameKey(text);
  const byName = board.lanes.find((lane) => inboxLaneNameKey(lane.name) === key);
  if (byName) return byName;
  return isInboxLaneKind(text) ? (board.lanes.find((lane) => lane.kind === text) ?? null) : null;
}

