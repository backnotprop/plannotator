/**
 * The Inbox store's record log: what the store keeps on disk, behind one interface.
 *
 * The store (`../store.ts`) holds the rules (picks, Send, idempotency, routing) and the in-memory view; every
 * record it writes or reads back goes through an `InboxLog`. Today's log is per-project append-only JSONL
 * (`jsonl-log.ts`). A second log only has to keep these promises:
 *
 * - `read()` gives back every line still stored (any order; the store sorts by seq) and a floor no new seq
 *   may go under, so a seq is never handed out twice, across a deletion included.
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

export interface InboxLogContents {
  /** Every readable line still stored, in any order. Unreadable lines (a torn last line) are left out. */
  lines: InboxLine[];
  /** Each line's place, by index into `lines`, from a log that keeps records in files. */
  places?: InboxLinePlace[];
  /** The highest seq ever handed out that `lines` may no longer show (deleted lines, an older store's decisions); 0 for none. */
  seqFloor: number;
}

/** Settings → Storage: what one project takes on disk. */
export interface InboxLogUsage {
  /** Every byte stored for the project. */
  bytes: number;
  /** The bytes of each stored line that belongs to a thread (messages, questions, annotations, steps, PRs), for the per-thread sizes. */
  lines: { line: InboxLine; bytes: number }[];
}

export interface InboxLog {
  /** Everything stored, read whole at start and after a deletion. */
  read(): InboxLogContents;
  /** Persist one line. `project` is the record's project (null for an initiative, which crosses projects). Throws when not written. */
  append(line: InboxLine, project: InboxProject | null): InboxLinePlace | void;
  /** Whether a new project may not take this folder key: something is already stored under it. */
  keyTaken(key: string): boolean;
  /** A new project: its first line, written whole. */
  createProject(project: InboxProject, line: InboxLine): InboxLinePlace | void;
  /**
   * Remove threads' messages, questions, annotations, steps and PRs, all of one project, in one pass (`messageIds`: the
   * threads' messages); keep `seq` as the floor. What is left is what deleting them one at a time leaves.
   */
  deleteThreads(project: InboxProject, threadIds: ReadonlySet<string>, messageIds: ReadonlySet<string>, seq: number): void;
  /** Remove a project and everything stored for it; keep `seq` as the floor. */
  deleteProject(project: InboxProject, seq: number): void;
  /** Rewrite a project's artifact mark lines to `lines` (the newest per id, in seq order). */
  compactArtifactMarks?(project: InboxProject, lines: readonly InboxLine[]): void;
  /** Every stored line of one card, in any order: its History. */
  cardLines(project: InboxProject, cardId: string): { seq: number; card: InboxCard }[];
  /** What a project takes on disk. */
  usage(project: InboxProject): InboxLogUsage;
}

/** Builds a store's log for its inbox folder (`<dataDir>/inbox`). */
export type InboxLogFactory = (inboxDir: string) => InboxLog;
