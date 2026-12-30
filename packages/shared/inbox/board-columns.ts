/**
 * Plannotator Inbox: the Board's columns as the person names them (core/inbox-board-columns.ts has the model).
 *
 *   inbox/board-columns.json   { v: 1, rev, columns_rev, columns: [{ id, name, color, counts_as }], placed: { [crd_id]: { lane, at } } }
 *                              0600, written whole (temp, then rename); `columns_rev`: the write that last changed
 *                              the columns (an editor's change made before it is refused as stale)
 *
 * A file outside the event log, as board.json and tags.json are: agents, the MCP, the CLI, search, the phone relay
 * and linked computers never read it, so a card's state and every word an agent reads stay the five states. No file:
 * the five default columns. A file that does not parse moves aside (`board-columns.json.unreadable-<time>`) on the
 * next write and reads as the defaults; a newer version's reads as the defaults and is never written over.
 *
 * `place` records where the person put this Inbox's cards: only in a column that counts as the card's state now (the
 * window moves the card first, through the person's own move, when the state changes), with the card's `moved_at`,
 * so any later move (an agent's included) lands it in the first column of its state again.
 */

import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  INBOX_BOARD_PLACED_MAX,
  defaultInboxBoardColumns,
  inboxBoardColumnsChecked,
  isInboxId,
  type InboxBoardColumn,
  type InboxBoardColumnsWire,
  type InboxBoardPlace,
  type InboxCard,
} from "@plannotator/core/inbox-types";
import { boardFileOf } from "./board-seen";
import { INBOX_FIRST_ID, type InboxBoxId } from "./inbox-set";
import { InboxError } from "./schema";

export const INBOX_BOARD_COLUMNS_FILE = "board-columns.json";

type FileState = "missing" | "ok" | "bad" | "newer";

function placedOf(value: unknown, columns: readonly InboxBoardColumn[] | null): Record<string, InboxBoardPlace> {
  const out: Record<string, InboxBoardPlace> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [card, raw] of Object.entries(value as Record<string, unknown>)) {
    const place = raw as { lane?: unknown; at?: unknown } | null;
    if (!isInboxId("crd", card) || !place || typeof place.lane !== "string" || typeof place.at !== "string") continue;
    // A write's `placed` (the window's Undo) names only columns it keeps; a read keeps every one (an Undo of a delete brings them back).
    if (columns && !columns.some((c) => c.id === place.lane)) continue;
    out[card] = { lane: place.lane, at: place.at };
  }
  return out;
}

function read(dir: string, inbox: InboxBoxId): { state: FileState; wire: InboxBoardColumnsWire; columnsRev: number } {
  const got = readFile(dir, inbox);
  // A newer version's file: the defaults, marked so the editor shows them read-only (this Inbox cannot write it).
  return got.state === "newer" ? { ...got, wire: { ...got.wire, newer: true } } : got;
}

function readFile(dir: string, inbox: InboxBoxId): { state: FileState; wire: InboxBoardColumnsWire; columnsRev: number } {
  const none = { rev: 0, columns: defaultInboxBoardColumns(), placed: {} };
  let raw: string;
  try {
    raw = readFileSync(join(dir, boardFileOf(INBOX_BOARD_COLUMNS_FILE, inbox)), "utf8");
  } catch (e) {
    return { state: (e as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "bad", wire: none, columnsRev: 0 };
  }
  let file: { v?: unknown; rev?: unknown; columns_rev?: unknown; columns?: unknown; placed?: unknown } | null;
  try {
    file = JSON.parse(raw);
  } catch {
    return { state: "bad", wire: none, columnsRev: 0 };
  }
  if (!file || typeof file !== "object" || Array.isArray(file)) return { state: "bad", wire: none, columnsRev: 0 };
  if (typeof file.v === "number" && file.v > 1) return { state: "newer", wire: none, columnsRev: 0 };
  const columns = file.v === 1 ? inboxBoardColumnsChecked(file.columns) : "bad";
  if (typeof columns === "string") return { state: "bad", wire: none, columnsRev: 0 };
  const rev = typeof file.rev === "number" && Number.isSafeInteger(file.rev) && file.rev > 0 ? file.rev : 1;
  // The write that last changed the columns (a placement does not): an editor that has not seen it is stale.
  const columnsRev = typeof file.columns_rev === "number" && Number.isSafeInteger(file.columns_rev) && file.columns_rev <= rev ? file.columns_rev : 0;
  return { state: "ok", wire: { rev, columns, placed: placedOf(file.placed, null) }, columnsRev };
}

/** The columns on disk (the five defaults when none, or a file this version cannot read). */
export function readInboxBoardColumns(dir: string, inbox: InboxBoxId = INBOX_FIRST_ID): InboxBoardColumnsWire {
  return read(dir, inbox).wire;
}

function write(dir: string, inbox: InboxBoxId, wire: InboxBoardColumnsWire, columnsRev: number): void {
  const file = join(dir, boardFileOf(INBOX_BOARD_COLUMNS_FILE, inbox));
  const { state } = read(dir, inbox);
  if (state === "newer") throw new InboxError("board_columns_newer", "board-columns.json was written by a newer Plannotator; update Plannotator to change the Board's columns.");
  if (state === "bad") {
    try {
      renameSync(file, `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    } catch {
      // Unreadable because it is not there to read (a folder's mode): the write below says so.
    }
  }
  // The newest placements only: an older one would only land its card in the first column of its state.
  const placed = Object.entries(wire.placed);
  const kept = placed.length > INBOX_BOARD_PLACED_MAX ? Object.fromEntries(placed.slice(-INBOX_BOARD_PLACED_MAX)) : wire.placed;
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, rev: wire.rev, columns_rev: columnsRev, columns: wire.columns, placed: kept })}\n`, { mode: 0o600 });
  try {
    chmodSync(temp, 0o600);
  } catch {
    // Windows: the mode is a no-op.
  }
  try {
    renameSync(temp, file);
  } catch (cause) {
    try {
      unlinkSync(temp);
    } catch {
      // Already gone.
    }
    throw cause;
  }
}

/** What the columns read from the store. */
export interface BoardColumnsStore {
  readonly dir: string;
  card(id: string): InboxCard | null;
}

export interface InboxBoardColumns {
  read(): InboxBoardColumnsWire;
  /**
   * The person's columns, whole (the editor saves each change so). `placed` (the window's Undo, Restore default
   * columns) replaces the placements too; absent, they stay as they are, so a deleted column's cards come back with
   * its Undo. `rev` (the editor's): the `rev` of the columns it changed; when another write changed the columns since,
   * nothing is written and it throws `board_columns_stale` (the route answers the columns now). Absent: no check.
   */
  set(columns: unknown, placed?: unknown, rev?: unknown): InboxBoardColumnsWire;
  /** The person put these cards in `lane`: each must be one of this Inbox's cards in the state that column counts as. */
  place(cards: unknown, lane: unknown): InboxBoardColumnsWire;
}

/** `inbox`: whose Board. */
export function createInboxBoardColumns(store: BoardColumnsStore, inbox: InboxBoxId = INBOX_FIRST_ID): InboxBoardColumns {
  const commit = (next: Omit<InboxBoardColumnsWire, "rev">, columnsChanged: boolean): InboxBoardColumnsWire => {
    const was = read(store.dir, inbox);
    const wire = { ...next, rev: was.wire.rev + 1 };
    write(store.dir, inbox, wire, columnsChanged ? wire.rev : was.columnsRev);
    return wire;
  };
  return {
    read: () => readInboxBoardColumns(store.dir, inbox),
    set: (value, placedValue, rev) => {
      const columns = inboxBoardColumnsChecked(value);
      if (typeof columns === "string") throw new InboxError("validation_error", columns, { field: "columns" });
      if (rev !== undefined && (typeof rev !== "number" || rev < read(store.dir, inbox).columnsRev)) {
        throw new InboxError("board_columns_stale", "The columns changed in another window since this change was made.");
      }
      if (placedValue !== undefined && (placedValue === null || typeof placedValue !== "object" || Array.isArray(placedValue))) {
        throw new InboxError("validation_error", "placed: { [crd_id]: { lane, at } }.", { field: "placed" });
      }
      const placed = placedValue === undefined ? read(store.dir, inbox).wire.placed : placedOf(placedValue, columns);
      return commit({ columns, placed }, true);
    },
    place: (cards, laneValue) => {
      if (!Array.isArray(cards) || cards.length === 0 || cards.length > 1000 || cards.some((id) => !isInboxId("crd", id))) {
        throw new InboxError("validation_error", "cards: 1 to 1000 crd_ ids.", { field: "cards" });
      }
      const now = read(store.dir, inbox).wire;
      const lane = now.columns.find((c) => c.id === laneValue);
      if (!lane) throw new InboxError("validation_error", `lane: one of the Board's columns (${now.columns.map((c) => c.id).join(", ")}).`, { field: "lane" });
      const placed = { ...now.placed };
      for (const id of cards as string[]) {
        const card = store.card(id);
        if (!card) throw new InboxError("card_not_found", `No card ${id}.`);
        if (card.column !== lane.counts_as) throw new InboxError("validation_error", `A card is not in the state ${lane.name} counts as: move it first.`, { field: "lane" });
        // Newest last, so the cap keeps it.
        delete placed[id];
        placed[id] = { lane: lane.id, at: card.moved_at };
      }
      return commit({ columns: now.columns, placed }, false);
    },
  };
}
