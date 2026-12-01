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
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inboxId, inboxInitiativeNameKey } from "@plannotator/core/inbox-types";
import { inboxBlobPath } from "./attachments";
import { INBOX_REPLY_DRAFTS_DIR } from "./reply-drafts";
import { INBOX_MOVED_FILES_FILE, INBOX_MOVED_FILES_KEEP_MS, keepMovedFiles } from "./move-keep";
import { inboxMoveSyncSeam, syncInboxPaths, syncInboxSentFiles, syncInboxStore } from "./move-sync";
import { InboxError } from "./schema";
import type { InboxMovedSide, InboxStore } from "./store";
import type { InboxMoveAlso } from "./store-log/log";
import { INBOX_UPLOADS_DIR } from "./uploads";

export const INBOX_MOVES_FILE = "moves.jsonl";

export type InboxMovePhase = "begin" | "copied" | "done" | "aborted";
/** Where a crash can fall (the tests' fault seam is called after each). */
export type InboxMoveStage = "begin" | "file" | "files" | "lines" | "copied" | "evicted" | "done";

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
  /** The tag names the move makes in the destination (none of that name there at `begin`): undone, those unused go. */
  made_tags?: string[];
  /** A placement the start-up fold carried out (the person did not move it now): no agent is told it moved. */
  placed?: true;
  /** The agent sessions that had seen the thread when it moved: each is told once (absent: none). */
  seen_by?: string[];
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
  /** The start-up fold of an older placement (`InboxMoveEntry.placed`). */
  placed?: boolean;
  /** The agent sessions that had seen the thread (`InboxMoveEntry.seen_by`). */
  seenBy?: readonly string[];
}

/** The move's answer: where the thread was and is. `from === to`: nothing moved. */
export interface InboxMoveResult {
  thread_id: string;
  from: string;
  to: string;
}

/** Move thread `threadId` into Inbox `to`. Throws `thread_not_found` when no Inbox holds it. */
export function moveInboxThread(stores: InboxMoveRouter, threadId: string, to: string, options: InboxMoveOptions = {}): InboxMoveResult {
  return moveInboxThreads(stores, [threadId], to, options, true).moved[0]!;
}

/** `moveInboxThreads`' answer: the threads moved (or already there), and those that stay where they are, with why. */
export interface InboxMovesResult {
  moved: InboxMoveResult[];
  refused: { thread_id: string; error: unknown }[];
}

/** One thread of a move: the store it leaves, what it takes, its journal entry. */
interface MoveItem {
  id: string;
  source: InboxStore;
  thread: NonNullable<ReturnType<InboxStore["threadForMove"]>>;
  entry: InboxMoveEntry;
}

/**
 * Move threads `threadIds` into Inbox `to` together (the start-up fold): each is its own move in the journal, settled
 * on its own after a crash, but each stage runs once for all, so each store is re-read once per stage instead of once
 * per thread. A thread that cannot go now is left where it is and named in `refused` (`strict`: thrown instead).
 */
export function moveInboxThreads(stores: InboxMoveRouter, threadIds: readonly string[], to: string, options: InboxMoveOptions = {}, strict = false): InboxMovesResult {
  const out: InboxMovesResult = { moved: [], refused: [] };
  const now = options.now ?? (() => new Date());
  const journaled = readMoveLines(stores.first.dir);
  const items: MoveItem[] = [];
  for (const threadId of new Set(threadIds)) {
    try {
      const item = moveItem(stores, threadId, to, options, now, journaled);
      if (item) items.push(item);
      else out.moved.push({ thread_id: threadId, from: to, to });
    } catch (error) {
      if (strict) throw error;
      out.refused.push({ thread_id: threadId, error });
    }
  }
  if (items.length === 0) return out;
  const target = stores.of(to);
  const sources = [...new Set(items.map((item) => item.source))];
  const journal = (phase: InboxMovePhase) => appendMoveLines(stores.first.dir, items.map((item) => ({ ...item.entry, phase, at: now().toISOString() })));
  // The tests' crash: a throw from `fault`, inside a stage or after one, runs nothing more (no settle, no clean-up).
  let crashed = false;
  const fault = (at: InboxMoveStage) => {
    try {
      options.fault?.(at);
    } catch (error) {
      crashed = true;
      throw error;
    }
  };
  // A stage that throws (not a crash: a full disk) settles these moves at once, as the next start would, then rethrows.
  // A settle that throws too leaves the pin where the thread is whole (the source before `copied`, then the
  // destination), so reads and writes stay on that copy until the next move or start settles it.
  const stage = (name: InboxMoveStage, run: () => void) => {
    try {
      run();
    } catch (error) {
      if (crashed) throw error;
      const last = new Map(readMoveLines(stores.first.dir).map((line) => [line.move, line]));
      for (const { entry } of items) {
        try {
          settleInboxMove(stores, last.get(entry.move) ?? entry);
        } catch {
          // The next move of this thread, or the next start, settles it.
        }
      }
      throw error;
    }
    fault(name);
  };
  try {
    journal("begin");
    for (const { id, source } of items) stores.pinThread(id, source);
    fault("begin");
    // Each stage's writes are on disk (move-sync.ts) before the journal line that vouches for them.
    stage("files", () => {
      for (const { id, source, thread } of items) copySentFiles(source.dir, target.dir, id, thread.attachments, thread.blobs, () => fault("file"));
      for (const { id, thread } of items) syncInboxSentFiles(target.dir, id, thread.blobs, thread.attachments);
    });
    stage("lines", () => {
      target.takeMovedThreads(items.map(({ id, thread }) => ({ project: thread.project, lines: thread.lines, moved: { threadId: id, side: thread.side } })));
      syncInboxStore(target.dir, items.flatMap(({ thread }) => target.project(thread.project.id)?.key ?? []));
    });
    stage("copied", () => {
      // The source keeps its copies of the sent files for a day: an agent that read their old path still opens them.
      for (const { id, source, thread } of items) keepMovedFiles(source.dir, { thread: id, until: new Date(now().getTime() + INBOX_MOVED_FILES_KEEP_MS).toISOString(), blobs: [...thread.blobs], uploads: [...thread.attachments] });
      syncInboxPaths(sources.map((source) => join(source.dir, INBOX_MOVED_FILES_FILE)), sources.map((source) => source.dir));
      journal("copied");
      for (const { id, source, thread } of items) {
        stores.pinThread(id, target);
        // The hand-offs in flight (kept in memory) go where its messages are now read, so none is offered twice.
        target.handover.adopt(source.handover.carry(thread.messageIds));
      }
    });
    stage("evicted", () => {
      for (const source of sources) {
        const leaving = items.filter((item) => item.source === source);
        source.evictMovedThreads(leaving.map(({ id, thread }) => ({ threadId: id, projectId: thread.project.id, messageIds: thread.messageIds, also: thread.also })), true);
        for (const { id } of leaving) dropCommentDrafts(source.dir, id);
        syncInboxStore(source.dir, leaving.map(({ thread }) => thread.project.key));
      }
    });
    stage("done", () => {
      journal("done");
      for (const { id } of items) stores.pinThread(id, null);
    });
  } catch (error) {
    // A batch (the start-up fold) a stage failed for, settled above: one thread that cannot go must not hold back the
    // rest, so each is moved again on its own; one that fails again stays where it is and is named.
    if (crashed || strict || items.length === 1) throw error;
    for (const { id } of items) {
      try {
        const alone = moveInboxThreads(stores, [id], to, options);
        out.moved.push(...alone.moved);
        out.refused.push(...alone.refused);
      } catch (failed) {
        out.refused.push({ thread_id: id, error: failed });
      }
    }
    return out;
  }
  // Files an earlier move left whose day is up go now (each store's own sweep). Best effort: the move is done, and the
  // hourly sweep tries again; a sweep that fails never makes a finished move answer as failed.
  for (const store of new Set([...sources, target])) {
    try {
      store.sweepMovedFiles();
    } catch {
      // See above.
    }
  }
  for (const { entry } of items) out.moved.push({ thread_id: entry.thread, from: entry.from, to });
  return out;
}

/**
 * Thread `threadId`'s move into `to`, checked before anything is written; null when it is there already. `journaled`:
 * the journal as read before the batch (this thread's lines in it change only through its own settle below).
 */
function moveItem(stores: InboxMoveRouter, threadId: string, to: string, options: InboxMoveOptions, now: () => Date, journaled: readonly InboxMoveEntry[]): MoveItem | null {
  // An earlier move of this thread left unsettled (a stage and its settle both threw) is settled first; one that
  // cannot be settled now refuses this move before anything is written: two moves of one thread never overlap.
  for (const open of unsettledMoves(journaled, threadId)) {
    let settled = false;
    try {
      settled = settleInboxMove(stores, open);
    } catch {
      settled = false;
    }
    if (!settled) throw new InboxError("validation_error", "This thread is still moving. Try again.");
  }
  const source = stores.ofThread(threadId);
  if (!source) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
  const from = stores.boxOf(source);
  if (from === to) return null;
  const thread = source.threadForMove(threadId);
  if (!thread) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
  const target = stores.of(to);
  // Refused before anything is written: the destination keeps another project for this folder (step 5 shares ids).
  const other = target.projectByRoot(thread.project.root);
  if (other && other.id !== thread.project.id) throw new InboxError("validation_error", "That Inbox keeps this folder as another project.");
  // The destination already has lines of this thread (two copies a lost journal kept): copying again would say them twice.
  if (target.threadMessageIds(threadId).length > 0) throw new InboxError("validation_error", "This thread is still moving. Try again.");
  const madeTags = tagsMadeBy(thread.side, target);
  const entry: InboxMoveEntry = { v: 1, move: `mov_${inboxId("box").slice(4)}`, thread: threadId, from, to, project: thread.project.id, at: now().toISOString(), phase: "begin", ...alsoFields(thread.also), ...(madeTags.length > 0 ? { made_tags: madeTags } : {}), ...(options.placed ? { placed: true as const } : {}), ...(options.seenBy?.length ? { seen_by: [...options.seenBy] } : {}) };
  return { id: threadId, source, thread, entry };
}

/**
 * Finish or undo one move from its last journal line: before `copied` the source keeps the thread (the destination's
 * lines of it are removed, `aborted`); from `copied` on the destination keeps it (the source's are removed, `done`).
 * Idempotent: a crash while settling settles again at the next start.
 */
export function settleInboxMove(stores: InboxMoveRouter, entry: InboxMoveEntry): boolean {
  if (entry.phase === "done" || entry.phase === "aborted") return true;
  const source = stores.opened(entry.from);
  const target = stores.opened(entry.to);
  // A store the move names is not open (an unreadable folder): nothing is evicted and nothing is marked settled, so a
  // later start with both open settles it. Until then the open store's copy is the only one read.
  if (!source || !target) {
    process.stderr.write(`plannotator inbox: a moved thread ${entry.thread} waits for an Inbox that did not open\n`);
    return false;
  }
  const open = stores.boxes().flatMap((box) => stores.opened(box) ?? []);
  const ids = new Set(open.flatMap((store) => [...store.threadMessageIds(entry.thread)]));
  // The phase says which copy is whole (the source before `copied`, then the destination) and the other is evicted,
  // but only when every line it has of the thread is in another Inbox's copy. A copy with a line no other has (a write
  // while one store was not open) is never evicted: the preferred copy goes instead when every line of it is elsewhere.
  const prefer = entry.phase === "copied" ? target : source;
  const other = prefer === target ? source : target;
  let evict = [other, prefer].find((store) => coveredElsewhere(store, open, entry.thread, entry.project, ids)) ?? null;
  if (!evict) {
    // Each copy has a line the other lacks (a write into the copy that was not whole): the whole copy takes the other's
    // lines it lacks, seqs kept, with the sent files they name; then the other copy is covered and goes as usual.
    if (!prefer.project(entry.project)) return false;
    joinCopies(prefer, other, entry.thread, entry.project, ids);
    if (!coveredElsewhere(other, open, entry.thread, entry.project, ids)) return false;
    evict = other;
  }
  const also = { cards: new Set(entry.cards ?? []), routines: new Set(entry.routines ?? []) };
  const evictedKey = evict.project(entry.project)?.key;
  if (evict === source) source.evictMovedThread(entry.thread, entry.project, ids, also, true);
  else {
    target.evictMovedThread(entry.thread, entry.project, ids, also);
    // Undone: the tags it made there by name go again, unless something there took them meanwhile.
    target.dropMovedTags(Array.isArray(entry.made_tags) ? entry.made_tags.filter((name): name is string => typeof name === "string") : []);
  }
  dropCommentDrafts(evict.dir, entry.thread);
  syncInboxStore(evict.dir, evictedKey ? [evictedKey] : []);
  appendMoveLine(stores.first.dir, { ...entry, phase: evict === source ? "done" : "aborted", at: new Date().toISOString() });
  stores.pinThread(entry.thread, null);
  return true;
}

/**
 * The person's Delete of thread `threadId` with more than one Inbox: a move of it not settled yet is settled first; a
 * copy still in another Inbox (a settle that could not run, a lost journal) is removed too, before the holder's own
 * delete; then the journal says each move of it is over, so the next start never brings the thread back.
 */
export function deleteInboxThread(stores: InboxMoveRouter, threadId: string): void {
  for (const entry of unsettledMoves(readMoveLines(stores.first.dir), threadId)) {
    try {
      settleInboxMove(stores, entry);
    } catch {
      // Its copies go below, and the journal is marked then.
    }
  }
  const holder = stores.ofThread(threadId);
  const projectId = holder?.message(threadId)?.project_id;
  if (!holder || !projectId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
  const still = unsettledMoves(readMoveLines(stores.first.dir), threadId);
  const open = stores.boxes().flatMap((box) => stores.opened(box) ?? []);
  const ids = new Set(open.flatMap((store) => [...store.threadMessageIds(threadId)]));
  for (const store of open) {
    if (store === holder || store.threadMessageIds(threadId).length === 0) continue;
    const box = stores.boxOf(store);
    const entry = still.find((one) => one.from === box || one.to === box);
    store.evictMovedThread(threadId, projectId, ids, entry ? { cards: new Set(entry.cards ?? []), routines: new Set(entry.routines ?? []) } : undefined);
    dropCommentDrafts(store.dir, threadId);
  }
  holder.deleteThread(threadId);
  for (const entry of still) appendMoveLine(stores.first.dir, { ...entry, phase: entry.phase === "copied" ? "done" : "aborted", at: new Date().toISOString() });
  stores.pinThread(threadId, null);
}

/**
 * Two copies of a thread that each have a line the other lacks: `keep` takes `other`'s lines it lacks, seqs kept, with
 * the sent files they name, each on disk before the next; `other` is then covered and can go.
 */
function joinCopies(keep: InboxStore, other: InboxStore, threadId: string, projectId: string, ids: ReadonlySet<string>): void {
  const have = keep.threadRawLines(threadId, projectId, ids);
  const files = other.threadForMove(threadId);
  if (files) copyBlobsAndUploads(other.dir, keep.dir, files.attachments, files.blobs, () => {});
  keep.appendMovedLines(projectId, [...other.threadRawLines(threadId, projectId, ids)].filter((line) => !have.has(line)));
  if (files) syncInboxSentFiles(keep.dir, threadId, files.blobs, files.attachments);
  syncInboxStore(keep.dir, [keep.project(projectId)!.key]);
}

/** Whether every stored line of the thread in `store` is also in another of `stores` (so evicting it loses nothing). */
function coveredElsewhere(store: InboxStore, stores: readonly InboxStore[], threadId: string, projectId: string, ids: ReadonlySet<string>): boolean {
  const own = store.threadRawLines(threadId, projectId, ids);
  if (own.size === 0) return true;
  const rest = new Set(stores.filter((other) => other !== store).flatMap((other) => [...other.threadRawLines(threadId, projectId, ids)]));
  return [...own].every((line) => rest.has(line));
}

/**
 * At start, before anything is served (stores.ts): every move the journal left unfinished is settled, then a thread
 * found in two stores with no journal line (a lost journal) is kept where its root's newest line is (a tie: not the
 * first Inbox) and removed from the other.
 */
export function recoverInboxMoves(stores: InboxMoveRouter & { everywhere(why: "gc"): readonly InboxStore[] }): void {
  const journal = readMoveLines(stores.first.dir);
  const last = new Map<string, InboxMoveEntry>();
  for (const entry of journal) last.set(entry.move, entry);
  for (const entry of last.values()) {
    let settled = false;
    try {
      settled = settleInboxMove(stores, entry);
    } catch (error) {
      process.stderr.write(`plannotator inbox: a moved thread ${entry.thread} is not settled yet: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    // Not settled now (a full disk, an Inbox that did not open): reads and writes stay on the copy that is whole for its
    // phase, so no write lands in the partial one; the next start or the next move of it settles it.
    if (!settled) {
      const whole = stores.opened(entry.phase === "copied" ? entry.to : entry.from);
      if (whole?.isThreadRoot(entry.thread)) stores.pinThread(entry.thread, whole);
    }
  }
  // A thread in two stores the journal does not account for (a lost journal): the copy with every line of the other is
  // kept (equal: not the first Inbox's); when each has a line the other lacks, they are joined in one. A thread with a move still
  // unsettled is the journal's to settle, never this pass's.
  const now = new Map<string, InboxMoveEntry>();
  for (const entry of journal.length > 0 ? readMoveLines(stores.first.dir) : []) now.set(entry.move, entry);
  const journaled = new Set([...now.values()].filter((entry) => entry.phase !== "done" && entry.phase !== "aborted").map((entry) => entry.thread));
  const all = stores.everywhere("gc");
  for (const box of all.slice(1)) {
    for (const threadId of box.threadIds()) {
      if (journaled.has(threadId)) continue;
      for (const other of all) {
        if (other === box || !other.isThreadRoot(threadId)) continue;
        try {
          const project = box.message(threadId)?.project_id;
          const otherProject = other.message(threadId)?.project_id;
          if (!project || project !== otherProject) break;
          const ids = new Set([...box.threadMessageIds(threadId), ...other.threadMessageIds(threadId)]);
          let drop = [other, box].find((store) => coveredElsewhere(store, [box, other], threadId, project, ids));
          if (!drop) {
            // Each copy has a line the other lacks: joined as a failed settle joins them. The copy whose root's newest
            // line is newest (a tie: `box`, never the first Inbox) takes the other's lines, seqs kept, with their files.
            const rootSeq = (store: InboxStore) => store.messageCursor(threadId) ?? 0;
            const winner = rootSeq(other) > rootSeq(box) ? other : box;
            drop = winner === box ? other : box;
            joinCopies(winner, drop, threadId, project, ids);
            if (!coveredElsewhere(drop, [box, other], threadId, project, ids)) {
              process.stderr.write(`plannotator inbox: thread ${threadId} differs in two Inboxes; both are kept\n`);
              break;
            }
          }
          const keep = drop === box ? other : box;
          // With no journal line the cards and routines that went are the ones the kept copy has with it.
          drop.evictMovedThread(threadId, project, ids, keep.movesWith(threadId), true);
          dropCommentDrafts(drop.dir, threadId);
        } catch (error) {
          process.stderr.write(`plannotator inbox: thread ${threadId} in two Inboxes is not settled yet: ${error instanceof Error ? error.message : String(error)}\n`);
        }
        break;
      }
    }
  }
}

/** The tag names landing the thread's side entries makes in `target` (no live tag of that name there yet), each once. */
function tagsMadeBy(side: InboxMovedSide, target: InboxStore): string[] {
  const have = new Set(target.initiatives().flatMap((tag) => (tag.deleted_at === null ? [inboxInitiativeNameKey(tag.name)] : [])));
  const wanted = [...side.tags.flatMap((mark) => (mark.on ? [mark.name] : [])), ...Object.values(side.cardTags).flatMap((named) => (named ? [named.name] : []))];
  const made = new Map<string, string>();
  for (const name of wanted) if (!have.has(inboxInitiativeNameKey(name)) && !made.has(inboxInitiativeNameKey(name))) made.set(inboxInitiativeNameKey(name), name);
  return [...made.values()];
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

/** The folders a move writes temp files in (`copyOne`). */
/** comment-drafts.ts's folder in a store's folder. */
const COMMENT_DRAFTS_DIR = "comment-drafts";
const MOVE_TEMP_DIRS = ["blobs", INBOX_UPLOADS_DIR, INBOX_REPLY_DRAFTS_DIR, COMMENT_DRAFTS_DIR];

/** At start: the temp files of a copy a crash cut short (`*.move.tmp`) are removed from a store's folder. */
export function sweepMoveTemps(storeDir: string): void {
  for (const folder of MOVE_TEMP_DIRS) {
    let names: string[];
    try {
      names = readdirSync(join(storeDir, folder));
    } catch {
      continue;
    }
    for (const name of names) if (name.endsWith(".move.tmp")) rmSync(join(storeDir, folder, name), { recursive: true, force: true });
  }
}

/** Of journal lines `lines`, thread `threadId`'s moves whose last line is not `done` or `aborted`, each as its last line. */
function unsettledMoves(lines: readonly InboxMoveEntry[], threadId: string): InboxMoveEntry[] {
  const last = new Map<string, InboxMoveEntry>();
  for (const entry of lines) if (entry.thread === threadId) last.set(entry.move, entry);
  return [...last.values()].filter((entry) => entry.phase !== "done" && entry.phase !== "aborted");
}

function appendMoveLine(firstDir: string, entry: InboxMoveEntry): void {
  appendMoveLines(firstDir, [entry]);
}

/** Journal lines `entries`, in one append. */
function appendMoveLines(firstDir: string, entries: readonly InboxMoveEntry[]): void {
  const file = join(firstDir, INBOX_MOVES_FILE);
  let prefix = "";
  try {
    const text = readFileSync(file, "utf8");
    if (text.length > 0 && !text.endsWith("\n")) prefix = "\n";
  } catch {
    // No journal yet.
  }
  inboxMoveSyncSeam.seen?.("journal", file);
  appendFileSync(file, `${prefix}${entries.map((entry) => `${JSON.stringify(entry)}\n`).join("")}`, { mode: 0o600 });
  // On disk before the next stage starts (move-sync.ts).
  syncInboxPaths([file], [firstDir]);
}

/** The sent files a thread names, from one store's folder to another's: each skipped when there, each landed by rename. */
function copySentFiles(fromDir: string, toDir: string, threadId: string, attachments: ReadonlySet<string>, blobs: ReadonlySet<string>, written: () => void): void {
  copyBlobsAndUploads(fromDir, toDir, attachments, blobs, written);
  // The drafts are not content-addressed: the source's are the newest, so they replace the destination's (one an undone
  // move left there), and one the source no longer has goes there too.
  const drafts = [`${INBOX_REPLY_DRAFTS_DIR}/${threadId}.json`, ...draftNames(fromDir, threadId), ...draftNames(toDir, threadId)];
  for (const name of new Set(drafts)) {
    const src = join(fromDir, name);
    const dst = join(toDir, name);
    if (existsSync(src)) copyOne(src, dst, (temp) => copyFileSync(src, temp), written, true);
    else rmSync(dst, { force: true });
  }
}

/** Blobs by sha and upload folders by attachment id, from one store's folder to another's (each skipped when there). */
function copyBlobsAndUploads(fromDir: string, toDir: string, attachments: ReadonlySet<string>, blobs: ReadonlySet<string>, written: () => void): void {
  for (const sha of blobs) {
    let src: string;
    try {
      src = inboxBlobPath(fromDir, sha);
    } catch {
      continue;
    }
    copyOne(src, inboxBlobPath(toDir, sha), (temp) => copyFileSync(src, temp), written);
  }
  for (const id of attachments) {
    const src = join(fromDir, INBOX_UPLOADS_DIR, id);
    copyOne(src, join(toDir, INBOX_UPLOADS_DIR, id), (temp) => cpSync(src, temp, { recursive: true }), written);
  }
}

/** The thread's comment drafts in a store folder (`comment-drafts/<thread>-<key hash>.json`), as names under it. */
function draftNames(dir: string, threadId: string): string[] {
  try {
    return readdirSync(join(dir, COMMENT_DRAFTS_DIR))
      .filter((name) => name.startsWith(`${threadId}-`) && name.endsWith(".json"))
      .map((name) => `${COMMENT_DRAFTS_DIR}/${name}`);
  } catch {
    return [];
  }
}

/** A thread's comment drafts leave a store's folder (the Inbox it left, or the one an undone move copied them to). */
function dropCommentDrafts(dir: string, threadId: string): void {
  for (const name of draftNames(dir, threadId)) rmSync(join(dir, name), { force: true });
}

/** `written`: the tests' seam between a copy's temp file and its rename (a crash mid-copy leaves the temp). */
function copyOne(src: string, dst: string, copy: (temp: string) => void, written: () => void, replace = false): void {
  if (!existsSync(src) || (!replace && existsSync(dst))) return;
  mkdirSync(join(dst, ".."), { recursive: true, mode: 0o700 });
  const temp = `${dst}.move.tmp`;
  copy(temp);
  written();
  renameSync(temp, dst);
}
