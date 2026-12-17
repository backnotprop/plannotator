/**
 * Where a coordinator's own inbox is kept (docs/agent-guides/inbox-coordinator.md; the rules are
 * packages/shared/inbox/coordinator-items.ts): `inbox/coordinator-items/<coordinator id>.jsonl`, this computer only,
 * one change a line, appended, mode 0600. Kept by coordinator, not by session, so a restart, a compaction and a change
 * of agent leave it as it was. Read once, at its first use; no file until the watch first looks.
 *
 * A line that cannot be read (a write cut short by a crash, a newer build's) is passed over and the rest is kept. When
 * a write fails the items stay in memory and go with the next one that works. The file is written anew, to a temp file
 * then renamed, when it is read and most of its lines say nothing any more.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  addItemLines,
  applyItemLine,
  findItems,
  hasItem,
  keptItemLines,
  noItems,
  stateItemLine,
  type CoordinatorItem,
  type CoordinatorItemFilter,
  type CoordinatorItemInput,
  type CoordinatorItemKind,
  type CoordinatorItemLine,
  type CoordinatorItemState,
  type CoordinatorItems,
} from "@plannotator/shared/inbox/coordinator-items";
import type { CoordinatorInboxPrefs } from "@plannotator/shared/inbox/coordinator-inbox-prefs";
import { inboxDir } from "@plannotator/shared/inbox/schema";

export const COORDINATOR_ITEMS_DIR = "coordinator-items";
/** A shorter file is never worth writing anew. */
const REWRITE_FROM_LINES = 2_000;

export interface CoordinatorItemStore {
  /** Keeps what is not there yet; answers the items that are new. */
  add(coordinatorId: string, inputs: readonly CoordinatorItemInput[], state?: (item: CoordinatorItemInput) => CoordinatorItemState): CoordinatorItem[];
  /** False until `begin`: the first look of a build that keeps items, whose threads an earlier one may have told of. */
  begun(coordinatorId: string): boolean;
  begin(coordinatorId: string): void;
  /** Moves items on to `state`; answers how many moved. */
  mark(coordinatorId: string, ns: Iterable<number>, state: "seen" | "handled", now?: number): number;
  /** Such an item is kept already, handled or not. */
  has(coordinatorId: string, thread: string, kind: CoordinatorItemKind, key: string): boolean;
  /** An item of the thread carries this message's words. */
  carries(coordinatorId: string, thread: string, messageId: string): boolean;
  find(coordinatorId: string, filter?: CoordinatorItemFilter): CoordinatorItem[];
  /** It was sent a note or read its inbox now: what comes in later is not yet known to it. */
  read(coordinatorId: string): void;
  /** The last number there was then. */
  known(coordinatorId: string): number;
  /** Whether everything written so far is in the file. */
  saved(coordinatorId: string): boolean;
  /** What it chose for its inbox (coordinator-inbox-prefs.ts). */
  prefs(coordinatorId: string): CoordinatorInboxPrefs;
  setPrefs(coordinatorId: string, prefs: CoordinatorInboxPrefs): void;
}

interface Box {
  box: CoordinatorItems;
  /** Lines a failed write left out of the file. */
  unsaved: string[];
  /** The file's last line has no end (a write cut short): the next append starts on a line of its own. */
  torn: boolean;
  begun: boolean;
}

export function createCoordinatorItems(dataDir: string, log: (line: string) => void = () => {}, now: () => number = Date.now): CoordinatorItemStore {
  const boxes = new Map<string, Box>();
  const pathOf = (id: string) => {
    if (!/^coo_[A-Za-z0-9]+$/.test(id)) throw new Error(`not a coordinator's id: ${id}`);
    return join(inboxDir(dataDir), COORDINATOR_ITEMS_DIR, `${id}.jsonl`);
  };
  const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const rewrite = (path: string, lines: readonly CoordinatorItemLine[]) => {
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  };

  const boxOf = (id: string): Box => {
    const known = boxes.get(id);
    if (known) return known;
    const path = pathOf(id);
    const made: Box = { box: noItems(), unsaved: [], torn: false, begun: false };
    if (existsSync(path)) {
      // A file that cannot be read throws: an empty inbox in its place would give its numbers out again.
      const text = readFileSync(path, "utf8");
      const lines = text.split("\n").filter(Boolean);
      made.torn = text.length > 0 && !text.endsWith("\n");
      let unread = 0;
      for (const line of lines) {
        try {
          const value = JSON.parse(line) as CoordinatorItemLine;
          if (!applyItemLine(made.box, value)) unread += 1;
          // What it chose may be there before the first look.
          else if (value.op !== "prefs") made.begun = true;
        } catch {
          unread += 1;
        }
      }
      if (unread > 0) log(`[coordinator items] ${unread} line${unread === 1 ? "" : "s"} of ${path} could not be read and ${unread === 1 ? "was" : "were"} passed over`);
      const kept = keptItemLines(made.box, now());
      // Never while a line was passed over: a newer build may still read it.
      if (unread === 0 && lines.length >= REWRITE_FROM_LINES && kept.length * 2 < lines.length) {
        try {
          rewrite(path, kept);
          const fresh = noItems();
          for (const line of kept) applyItemLine(fresh, line);
          made.box = fresh;
        } catch (error) {
          log(`[coordinator items] ${path} could not be written anew; it stays as it is: ${said(error)}`);
        }
      }
    }
    boxes.set(id, made);
    return made;
  };

  const write = (id: string, of: Box, lines: readonly CoordinatorItemLine[]) => {
    if (lines.length === 0) return;
    for (const line of lines) applyItemLine(of.box, line);
    if (lines.some((line) => line.op !== "prefs")) of.begun = true;
    of.unsaved.push(...lines.map((line) => JSON.stringify(line)));
    const path = pathOf(id);
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      appendFileSync(path, `${of.torn ? "\n" : ""}${of.unsaved.join("\n")}\n`, { mode: 0o600 });
      of.unsaved = [];
      of.torn = false;
    } catch (error) {
      // Part of it may be in the file: the same lines again change nothing when read back.
      of.torn = true;
      log(`[coordinator items] ${path} could not be written; ${of.unsaved.length} changes kept for the next write: ${said(error)}`);
    }
  };

  return {
    add(id, inputs, state) {
      const of = boxOf(id);
      const lines = addItemLines(of.box, inputs, state);
      write(id, of, lines);
      return lines.flatMap((line) => (line.op === "add" ? [{ ...line.item }] : []));
    },
    mark(id, ns, state, at = now()) {
      const of = boxOf(id);
      const line = stateItemLine(of.box, ns, state, at);
      if (!line || line.op !== "state") return 0;
      write(id, of, [line]);
      return line.ns.length;
    },
    has: (id, thread, kind, key) => hasItem(boxOf(id).box, thread, kind, key),
    carries: (id, thread, messageId) => boxOf(id).box.carried.has(`${thread}\n${messageId}`),
    find: (id, filter = {}) => findItems(boxOf(id).box, filter).map((item) => ({ ...item })),
    saved: (id) => boxOf(id).unsaved.length === 0,
    prefs: (id) => structuredClone(boxOf(id).box.prefs),
    setPrefs(id, prefs) {
      const of = boxOf(id);
      if (JSON.stringify(of.box.prefs) !== JSON.stringify(prefs)) write(id, of, [{ op: "prefs", prefs }]);
    },
    begun: (id) => boxOf(id).begun,
    begin(id) {
      const of = boxOf(id);
      if (!of.begun) write(id, of, [{ op: "last", n: of.box.last }]);
    },
    read(id) {
      const of = boxOf(id);
      if (of.box.known < of.box.last) write(id, of, [{ op: "known", n: of.box.last }]);
    },
    known: (id) => boxOf(id).box.known,
  };
}
