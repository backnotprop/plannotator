/**
 * Multiple Inboxes: moving a thread from one Inbox's store to another's, crash-safe (the design is in the run notes,
 * "Step 4"). A moved line keeps its bytes exactly (same seq, kind, id and record), so the event feed, the phone relay
 * and agents' cursors see the same thread with the same numbers; a path stored in a record is read through the store
 * that holds it now (`inboxStorePath`). Every stage is synchronous: inside one process nothing interleaves with a move,
 * so "mid-move" exists only after a crash or a stage that threw, and both end in `settleInboxMove`.
 *
 * Stages: `begin` (journal) → `files` (sent files and the reply draft copied) → `lines` (the project instance and the
 * thread's lines copied) → `copied` (journal; the destination holds the thread) → `evicted` (the source's files without
 * it) → `done` (journal). The journal is `moves.jsonl` in the first Inbox's folder (computer level), one line per stage
 * that matters, never pruned. With one Inbox nothing here runs: no move is offered and no journal is read.
 */
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { inboxId } from "@plannotator/core/inbox-types";
import { inboxBlobPath } from "./attachments";
import { INBOX_REPLY_DRAFTS_DIR } from "./reply-drafts";
import { INBOX_MOVED_FILES_KEEP_MS, keepMovedFiles } from "./move-keep";
import { InboxError } from "./schema";
import type { InboxStore } from "./store";
import type { InboxMoveAlso } from "./store-log/log";
import { INBOX_UPLOADS_DIR } from "./uploads";

export const INBOX_MOVES_FILE = "moves.jsonl";

export type InboxMovePhase = "begin" | "copied" | "done" | "aborted";
/** Where a crash can fall (the tests' fault seam is called after each). */
export type InboxMoveStage = "begin" | "files" | "lines" | "copied" | "evicted" | "done";

export interface InboxMoveEntry {
  v: 1;
  move: string;
  thread: string;
  from: string;
  to: string;
  project: string;
  at: string;
  phase: InboxMovePhase;
  /** The cards whose only thread it is and the routines posting to it: they go with it (absent: none). */
  cards?: string[];
  routines?: string[];
}

/** What a move needs of the router (stores.ts `InboxStores`). */
export interface InboxMoveRouter {
  readonly first: InboxStore;
  opened(box: string): InboxStore | null;
  of(box: string): InboxStore;
  boxOf(store: InboxStore): string;
  boxes(): string[];
  ofThread(threadId: string): InboxStore | null;
  /** Mid-move: the store that holds the thread whatever else has a copy (null: drop the pin). */
  pinThread(threadId: string, store: InboxStore | null): void;
}

export interface InboxMoveOptions {
  now?: () => Date;
  /** Tests: called after each stage; a throw there is a crash (nothing after it runs, no clean-up). */
  fault?: (stage: InboxMoveStage) => void;
}

/** The move's answer: where the thread was and is. `from === to`: nothing moved. */
export interface InboxMoveResult {
  thread_id: string;
  from: string;
  to: string;
}

/** Move thread `threadId` into Inbox `to`. Throws `thread_not_found` when no Inbox holds it. */
export function moveInboxThread(stores: InboxMoveRouter, threadId: string, to: string, options: InboxMoveOptions = {}): InboxMoveResult {
  const source = stores.ofThread(threadId);
  if (!source) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
  const from = stores.boxOf(source);
  if (from === to) return { thread_id: threadId, from, to };
  const thread = source.threadForMove(threadId);
  if (!thread) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
  const target = stores.of(to);
  // Refused before anything is written: the destination keeps another project for this folder (step 5 shares ids).
  const other = target.projectByRoot(thread.project.root);
  if (other && other.id !== thread.project.id) throw new InboxError("validation_error", "That Inbox keeps this folder as another project.");
  const now = options.now ?? (() => new Date());
  const entry: InboxMoveEntry = { v: 1, move: `mov_${inboxId("box").slice(4)}`, thread: threadId, from, to, project: thread.project.id, at: now().toISOString(), phase: "begin", ...alsoFields(thread.also) };
  const journal = (phase: InboxMovePhase) => appendMoveLine(stores.first.dir, { ...entry, phase, at: now().toISOString() });
  const fault = options.fault ?? (() => {});
  // A stage that throws (not a crash: a full disk) settles this move at once, as the next start would, then rethrows.
  const stage = (name: InboxMoveStage, run: () => void) => {
    try {
      run();
    } catch (error) {
      try {
        settleInboxMove(stores, lastPhaseOf(stores.first.dir, entry.move) ?? entry);
      } catch {
        // The next start settles it.
      }
      throw error;
    }
    fault(name);
  };
  journal("begin");
  fault("begin");
  stage("files", () => copySentFiles(source.dir, target.dir, threadId, thread.attachments, thread.blobs));
  stage("lines", () => target.takeMovedThread(thread.project, thread.lines, { threadId, side: thread.side }));
  stage("copied", () => {
    // The source keeps its copies of the sent files for a day: an agent that read their old path still opens them.
    keepMovedFiles(source.dir, { thread: threadId, until: new Date(now().getTime() + INBOX_MOVED_FILES_KEEP_MS).toISOString(), blobs: [...thread.blobs], uploads: [...thread.attachments] });
    journal("copied");
    stores.pinThread(threadId, target);
  });
  stage("evicted", () => source.evictMovedThread(threadId, thread.project.id, thread.messageIds, thread.also, true));
  stage("done", () => {
    journal("done");
    stores.pinThread(threadId, null);
  });
  // Files an earlier move left whose day is up go now (each store's own sweep).
  source.sweepMovedFiles();
  target.sweepMovedFiles();
  return { thread_id: threadId, from, to };
}

/**
 * Finish or undo one move from its last journal line: before `copied` the source keeps the thread (the destination's
 * lines of it are removed, `aborted`); from `copied` on the destination keeps it (the source's are removed, `done`).
 * Idempotent: a crash while settling settles again at the next start.
 */
export function settleInboxMove(stores: InboxMoveRouter, entry: InboxMoveEntry): void {
  if (entry.phase === "done" || entry.phase === "aborted") return;
  const source = stores.opened(entry.from);
  const target = stores.opened(entry.to);
  const idsOf = (...holders: (InboxStore | null)[]) => new Set(holders.flatMap((store) => (store ? [...store.threadMessageIds(entry.thread)] : [])));
  const keepTarget = entry.phase === "copied" || (source !== null && !source.isThreadRoot(entry.thread) && target?.isThreadRoot(entry.thread) === true);
  const also = { cards: new Set(entry.cards ?? []), routines: new Set(entry.routines ?? []) };
  if (keepTarget) {
    if (source && target) source.evictMovedThread(entry.thread, entry.project, idsOf(target, source), also, true);
    appendMoveLine(stores.first.dir, { ...entry, phase: "done", at: new Date().toISOString() });
  } else {
    if (source && target) target.evictMovedThread(entry.thread, entry.project, idsOf(source, target), also);
    appendMoveLine(stores.first.dir, { ...entry, phase: "aborted", at: new Date().toISOString() });
  }
  stores.pinThread(entry.thread, null);
}

/**
 * At start, before anything is served (stores.ts): every move the journal left unfinished is settled, then a thread
 * found in two stores with no journal line (a lost journal) is kept where its root's newest line is (a tie: not the
 * first Inbox) and removed from the other.
 */
export function recoverInboxMoves(stores: InboxMoveRouter & { everywhere(why: "gc"): readonly InboxStore[] }): void {
  const last = new Map<string, InboxMoveEntry>();
  for (const entry of readMoveLines(stores.first.dir)) last.set(entry.move, entry);
  for (const entry of last.values()) {
    try {
      settleInboxMove(stores, entry);
    } catch (error) {
      process.stderr.write(`plannotator inbox: a moved thread ${entry.thread} is not settled yet: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
  const all = stores.everywhere("gc");
  for (const box of all.slice(1)) {
    for (const threadId of box.threadIds()) {
      for (const other of all) {
        if (other === box || !other.isThreadRoot(threadId)) continue;
        const project = box.message(threadId)?.project_id;
        if (!project) continue;
        // `box` is never the first Inbox, so a tie keeps it.
        const keepBox = (box.lineSeqOf("message", threadId) ?? 0) >= (other.lineSeqOf("message", threadId) ?? 0);
        const [keep, drop] = keepBox ? [box, other] : [other, box];
        // With no journal line the cards and routines that went are the ones the kept copy has with it.
        drop.evictMovedThread(threadId, drop.message(threadId)?.project_id ?? project, new Set([...keep.threadMessageIds(threadId), ...drop.threadMessageIds(threadId)]), keep.movesWith(threadId));
        break;
      }
    }
  }
}

function alsoFields(also: InboxMoveAlso): Pick<InboxMoveEntry, "cards" | "routines"> {
  return { ...(also.cards.size > 0 ? { cards: [...also.cards] } : {}), ...(also.routines.size > 0 ? { routines: [...also.routines] } : {}) };
}

/** Every journal line (a torn one skipped). */
export function readMoveLines(firstDir: string): InboxMoveEntry[] {
  let text: string;
  try {
    text = readFileSync(join(firstDir, INBOX_MOVES_FILE), "utf8");
  } catch {
    return [];
  }
  const out: InboxMoveEntry[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const entry = JSON.parse(raw) as InboxMoveEntry;
      if (entry && entry.v === 1 && typeof entry.move === "string" && typeof entry.thread === "string" && typeof entry.from === "string" && typeof entry.to === "string" && typeof entry.project === "string") out.push(entry);
    } catch {
      // A torn line: skipped.
    }
  }
  return out;
}

function lastPhaseOf(firstDir: string, move: string): InboxMoveEntry | null {
  return readMoveLines(firstDir).filter((entry) => entry.move === move).at(-1) ?? null;
}

function appendMoveLine(firstDir: string, entry: InboxMoveEntry): void {
  const file = join(firstDir, INBOX_MOVES_FILE);
  let prefix = "";
  try {
    const text = readFileSync(file, "utf8");
    if (text.length > 0 && !text.endsWith("\n")) prefix = "\n";
  } catch {
    // No journal yet.
  }
  appendFileSync(file, `${prefix}${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

/** The sent files a thread names, from one store's folder to another's: each skipped when there, each landed by rename. */
function copySentFiles(fromDir: string, toDir: string, threadId: string, attachments: ReadonlySet<string>, blobs: ReadonlySet<string>): void {
  for (const sha of blobs) {
    let src: string;
    try {
      src = inboxBlobPath(fromDir, sha);
    } catch {
      continue;
    }
    copyOne(src, inboxBlobPath(toDir, sha), (temp) => copyFileSync(src, temp));
  }
  for (const id of attachments) {
    const src = join(fromDir, INBOX_UPLOADS_DIR, id);
    copyOne(src, join(toDir, INBOX_UPLOADS_DIR, id), (temp) => cpSync(src, temp, { recursive: true }));
  }
  const draft = join(fromDir, INBOX_REPLY_DRAFTS_DIR, `${threadId}.json`);
  copyOne(draft, join(toDir, INBOX_REPLY_DRAFTS_DIR, `${threadId}.json`), (temp) => copyFileSync(draft, temp));
}

function copyOne(src: string, dst: string, copy: (temp: string) => void): void {
  if (!existsSync(src) || existsSync(dst)) return;
  mkdirSync(join(dst, ".."), { recursive: true, mode: 0o700 });
  const temp = `${dst}.move.tmp`;
  copy(temp);
  renameSync(temp, dst);
}
