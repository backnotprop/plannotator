/**
 * The Inbox store's record log: what the store keeps on disk, behind one interface.
 *
 * The store (`../store.ts`) holds the rules (picks, Send, idempotency, routing) and the in-memory view; every
 * record it writes or reads back goes through an `InboxLog`. Today's log is per-project append-only JSONL
 * (`jsonl-log.ts`). A second log only has to keep these promises:
 *
 * - `replay()` hands every line still stored to the store one at a time, in seq order, never all at once; and
 *   `seqFloor()` is a floor no new seq may go under, so a seq is never handed out twice, across a deletion included.
 * - `append()` persists one line for good or throws, in which case the store applies nothing.
 * - A deletion removes the thread's or project's records, keeps `seq` as the floor, and nothing else.
 *
 * Synchronous on purpose: the store is one writer, and a write that is one function call cannot interleave
 * with another request. Files outside the log (blobs, uploads, drafts, pins, snoozes, Decision data's kept
 * lines, the registry) stay files and are not part of it.
 */
import type { InboxCard, InboxLine, InboxProject } from "@plannotator/core/inbox-types";

/** Where a stored line's bytes are: its file and the byte range of the line, without its newline. */
export interface InboxLinePlace {
  file: string;
  offset: number;
  length: number;
}

/** Settings → Storage: one stored line that may belong to a thread (messages, questions, annotations, steps, PRs). */
export interface InboxLogLine {
  kind: InboxLine["kind"];
  id: string;
  bytes: number;
}

export interface InboxLog {
  /** The highest seq ever handed out that the stored lines may no longer show (deleted lines, an older store's decisions); 0 for none. */
  seqFloor(): number;
  /**
   * Every readable line still stored, to `apply` one at a time in seq order (equal seqs in one fixed order), at start
   * and after a deletion; unreadable lines (a torn last line) are left out. False, having stopped partway, when the
   * stored lines turn out not to be in seq order: `apply` then saw some out of order, and the store replays again
   * with `sort`, which reads every line first. `place`: where the line is, from a log that keeps records in files.
   */
  replay(apply: (line: InboxLine, place?: InboxLinePlace) => void, options?: { sort?: boolean; from?: ReadonlyMap<string, number> }): boolean;
  /**
   * Every file a replay reads, in its order: what a saved index covers (`saved-index.ts`). A replay `from` a file's
   * offset reads only its lines after it. A log without files keeps no saved index.
   */
  files?(): string[];
  /** What the last replay read of each file: to its size then, and which file it was. */
  replayedTo?(): ReadonlyMap<string, { size: number; ino: number }>;
  /** Persist one line. `project` is the record's project (null for an initiative, which crosses projects). Throws when not written. */
  append(line: InboxLine, project: InboxProject | null): InboxLinePlace | void;
  /** Whether a new project may not take this folder key: something is already stored under it. */
  keyTaken(key: string): boolean;
  /** A new project: its first line, written whole. */
  createProject(project: InboxProject, line: InboxLine): InboxLinePlace | void;
  /**
   * Remove threads' messages, questions, annotations, steps and PRs, all of one project, in one pass (`messageIds`: the
   * threads' messages); keep `seq` as the floor. What is left is what deleting them one at a time leaves. `rewritten`
   * runs as each file that held some of them is in place without them: `offsetOf` says where a line it kept is now.
   */
  deleteThreads(project: InboxProject, threadIds: ReadonlySet<string>, messageIds: ReadonlySet<string>, seq: number, rewritten?: (file: string, offsetOf: (offset: number) => number) => void): void;
  /** Remove a project and everything stored for it; keep `seq` as the floor. */
  deleteProject(project: InboxProject, seq: number): void;
  /** Rewrite a project's artifact mark lines to `lines` (the newest per id, in seq order). */
  compactArtifactMarks?(project: InboxProject, lines: readonly InboxLine[]): void;
  /** Every stored line of one card, in any order: its History. */
  cardLines(project: InboxProject, cardId: string): { seq: number; card: InboxCard }[];
  /** What a project takes on disk: its bytes, with each of its thread lines to `onLine`. A step is a few lines, so a long file can be read between requests. */
  usage(project: InboxProject, onLine: (line: InboxLogLine) => void): Generator<void, number>;
  /** Dropping a project's old record versions (`compact.ts`); a log without it is never compacted. */
  compaction?: InboxLogCompaction;
}

/** A project's files as they stood at one moment of the write path: what a compaction run reads, and only that. */
export interface InboxCompactionSnapshot {
  project: string;
  /** Every file a replay of this project reads (the global files, every project's project.json, this project's files), with its length then. */
  files: { path: string; bytes: number }[];
  /** The files that may be compacted, of `files`. */
  compact: string[];
  /** Checks the swap repeats: deletions since, and each compact file's last bytes before its length. */
  rewrites: number;
  ends: Record<string, string>;
}

/** A compacted copy of one file: `keptBytes`, its length; `moves`, each kept line's offset in the file then in the copy. */
export interface InboxCompactedCopy {
  path: string;
  temp: string;
  keptBytes: number;
  moves: readonly number[];
}

export interface InboxLogCompaction {
  snapshot(project: InboxProject): InboxCompactionSnapshot | null;
  /**
   * Put each compacted copy (`temp`, the kept lines of the file's first `bytes`) in place of its file, with the lines
   * appended since; the file as it was stays beside it as `<file>.pre-compact`. False, nothing changed, when the
   * files moved on in a way the copy does not follow (a deletion, a file shorter or changed). `step` runs between
   * each two disk changes: a test throws there to stand in for a stop at that point. `swapped` runs as each file is in
   * place, with the file's length the copy holds the lines of: the store's own (`logCompaction`) moves that file's
   * places in its record directory there.
   */
  swap(snapshot: InboxCompactionSnapshot, compacted: readonly InboxCompactedCopy[], step?: () => void, swapped?: (copy: InboxCompactedCopy, bytes: number) => void): boolean;
  /**
   * Remove what earlier runs left: originals kept until this start, and copies never put in place. `restored`: files put
   * back from their original at this start, their copy lost (a power cut); `held`: originals kept, their file not following them.
   */
  dropKept(): { restored: string[]; held: string[] };
}

/** Builds a store's log for its inbox folder (`<dataDir>/inbox`). */
export type InboxLogFactory = (inboxDir: string) => InboxLog;
