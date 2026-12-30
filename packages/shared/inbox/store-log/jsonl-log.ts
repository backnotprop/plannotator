/**
 * Today's record log: per-project append-only JSONL under `<dataDir>/inbox/` (the layout is in `../schema.ts`).
 *
 * Every change appends ONE line, a full snapshot of the record, in a single append-mode write. A line that
 * does not parse is skipped on read (a torn last line after a crash); before the first append to a file whose
 * last line is torn, a newline is appended first so the fragment stays its own unreadable line and the new
 * line stays whole. A deletion rewrites the project's files (temp file, then rename), named in `deleting.json`
 * until the last one is in place, so one that broke off is finished at the next start, and keeps the
 * highest seq in `seq.json`, so an agent's cursor already past it never sees that number again. Files are read a
 * chunk at a time, never whole.
 */
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, copyFileSync, existsSync, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { InboxCard, InboxLine, InboxProject } from "@plannotator/core/inbox-types";
import {
  ANNOTATIONS_FILE,
  ARTIFACT_MARKS_FILE,
  CARDS_FILE,
  DELETING_FILE,
  INBOX_PROJECTS_DIR,
  INITIATIVES_FILE,
  LEGACY_DECISIONS_FILE,
  MESSAGES_FILE,
  parseInboxLine,
  PROJECT_FILE,
  PULLS_FILE,
  QUESTIONS_FILE,
  SCHEDULED_FILE,
  SEQ_FLOOR_FILE,
  STEPS_FILE,
  SWARM_FILE,
} from "../schema";
import type { InboxCompactedCopy, InboxCompactionSnapshot, InboxLinePlace, InboxLog, InboxLogCompaction, InboxLogLine } from "./log";

const FILE_OF: Record<InboxLine["kind"], string> = {
  project: PROJECT_FILE,
  message: MESSAGES_FILE,
  question: QUESTIONS_FILE,
  annotation: ANNOTATIONS_FILE,
  card: CARDS_FILE,
  steps: STEPS_FILE,
  thread_pull: PULLS_FILE,
  initiative: INITIATIVES_FILE,
  scheduled: SCHEDULED_FILE,
  swarm: SWARM_FILE,
  artifact_mark: ARTIFACT_MARKS_FILE,
};

/** Files an older Inbox never reads: after a line there, `seq.json` keeps that Inbox from handing out its seq again. */
const FLOORED: ReadonlySet<InboxLine["kind"]> = new Set(["card", "steps", "thread_pull", "initiative", "scheduled", "swarm", "artifact_mark"]);

/** Every project file the store reads, in the order it always read them (swarm last: a thread's swarm follows its messages). */
const PROJECT_FILES = [PROJECT_FILE, MESSAGES_FILE, QUESTIONS_FILE, ANNOTATIONS_FILE, CARDS_FILE, STEPS_FILE, PULLS_FILE, SWARM_FILE, ARTIFACT_MARKS_FILE];

/** Settings → Storage counts these files; the thread ones line by line. */
const USAGE_STEP_LINES = 100;
const USAGE_FILES = [PROJECT_FILE, MESSAGES_FILE, QUESTIONS_FILE, LEGACY_DECISIONS_FILE, ANNOTATIONS_FILE, CARDS_FILE, STEPS_FILE, PULLS_FILE];
const USAGE_THREAD_FILES: ReadonlySet<string> = new Set([MESSAGES_FILE, QUESTIONS_FILE, ANNOTATIONS_FILE, STEPS_FILE, PULLS_FILE]);

/** What a replay's open files may hold in read buffers together; each file reads between the bounds below at a time. */
const REPLAY_READ_BUDGET = 32 * 1024 * 1024;
const MIN_READ = 64 * 1024;
const MAX_READ = 4 * 1024 * 1024;

/** Files compaction may rewrite (`compact.ts`); every other file keeps every line. */
export const COMPACTED_FILES = [MESSAGES_FILE, QUESTIONS_FILE, STEPS_FILE, PULLS_FILE, SWARM_FILE] as const;
/** Beside a compacted file until the next start: the file as it was. */
export const PRE_COMPACT_SUFFIX = ".pre-compact";
/** A compacted copy being made, beside its file: `<file>.compact-<pid>.tmp`. */
export const compactTempPath = (path: string, pid: number = process.pid): string => `${path}.compact-${pid}.tmp`;
const COMPACT_LEFTOVER = /\.(pre-compact|compact-\d+\.tmp)$/;
/** The last bytes before a snapshot's length that its swap reads again. */
const END_BYTES = 4096;

export interface JsonlInboxLogOptions {
  /** Bytes read from a file at a time (tests read a few bytes at a time to cross every line boundary). */
  readBytes?: number;
  /** A read-only view (compaction's check): replay exactly these files, each only to its length. */
  files?: readonly { path: string; bytes: number }[];
  /** Another process writes this store (the saved index's child): a replay leaves a broken compaction swap to it. */
  readOnly?: boolean;
}

export function jsonlInboxLog(dir: string, options: JsonlInboxLogOptions = {}): InboxLog {
  return new JsonlInboxLog(dir, options.readBytes, options.files, options.readOnly);
}

/** The files that hold a thread's lines, in the order a deletion rewrites them: the messages first, so no deleted thread comes back. */
const THREAD_FILES = [MESSAGES_FILE, QUESTIONS_FILE, ANNOTATIONS_FILE, STEPS_FILE, PULLS_FILE, SWARM_FILE, ARTIFACT_MARKS_FILE] as const;

const goesWith = (threadIds: ReadonlySet<string>, messageIds: ReadonlySet<string>) => (line: InboxLine): boolean =>
  line.kind === "question" ? messageIds.has(line.record.message_id) : "thread_id" in line.record && threadIds.has(line.record.thread_id as string);

/** A deletion under way: the project's folder name, the store's highest seq as it began, the threads and their messages. */
interface Deleting {
  project: string;
  seq: number;
  threads: string[];
  messages: string[];
}

/** One file in a replay's merge: its next readable line. */
interface Head {
  path: string;
  order: number;
  lines: FileLines;
  line: InboxLine;
  place: InboxLinePlace;
}

class JsonlInboxLog implements InboxLog {
  /** Files whose last line is torn: the next append starts on a fresh line. */
  private readonly tornFiles = new Set<string>();
  private readonly replayed = new Map<string, { size: number; ino: number }>();
  /** Deletions and swaps so far: a compaction snapshot taken before one is not swapped in. */
  private rewrites = 0;
  /** Files put back from their kept original at this log's first replay (`restoreBrokenSwaps`). */
  private restored: string[] | null = null;

  constructor(
    private readonly dir: string,
    private readonly readBytes?: number,
    private readonly view?: readonly { path: string; bytes: number }[],
    private readonly readOnly = false,
  ) {}

  seqFloor(): number {
    let floor = this.readSeqFloor();
    // Decisions were removed (2026-10): an older store's decisions.jsonl is left on disk and never applied, but its
    // seqs still count, so a seq is never handed out twice.
    for (const folder of this.projectFolders()) floor = Math.max(floor, legacySeqFloor(join(folder, LEGACY_DECISIONS_FILE), this.readBytes ?? MAX_READ));
    return floor;
  }

  /**
   * Each file is in seq order (lines are appended as seqs are handed out), so a merge of the files by seq is the
   * sort, one line at a time. Equal seqs go in the order the files are listed, as the stable sort put them.
   */
  replay(apply: (line: InboxLine, place: InboxLinePlace) => void, options: { sort?: boolean; from?: ReadonlyMap<string, number> } = {}): boolean {
    if (!this.view && !this.readOnly && !this.restored) {
      this.restored = this.restoreBrokenSwaps();
      this.finishDeletions();
    }
    const from = options.from;
    this.tornFiles.clear();
    this.replayed.clear();
    const files = this.storeFiles();
    if (options.sort) {
      const lines: { line: InboxLine; place: InboxLinePlace }[] = [];
      for (const path of files) {
        const reader = FileLines.open(path, this.readBytes ?? MAX_READ, this.cap(path), from?.get(path));
        if (!reader) continue;
        this.replayed.set(path, { size: reader.size, ino: reader.ino });
        for (let raw = reader.next(); raw; raw = reader.next()) {
          const line = parseInboxLine(raw.toString("utf8"));
          if (line) lines.push({ line, place: { file: path, offset: reader.at, length: raw.length } });
        }
        if (reader.torn) this.tornFiles.add(path);
      }
      lines.sort((a, b) => a.line.seq - b.line.seq);
      for (const { line, place } of lines) apply(line, place);
      return true;
    }
    const readBytes = this.readBytes ?? Math.min(MAX_READ, Math.max(MIN_READ, Math.floor(REPLAY_READ_BUDGET / Math.max(1, files.length))));
    const heap: Head[] = [];
    files.forEach((path, order) => {
      const lines = FileLines.open(path, readBytes, this.cap(path), from?.get(path));
      if (!lines) return;
      this.replayed.set(path, { size: lines.size, ino: lines.ino });
      const head = { path, order, lines, line: null as unknown as InboxLine, place: null as unknown as InboxLinePlace };
      if (this.advance(head)) heap.push(head);
    });
    const before = (a: Head, b: Head) => a.line.seq < b.line.seq || (a.line.seq === b.line.seq && a.order < b.order);
    const down = (from: number) => {
      for (let i = from; ; ) {
        const l = 2 * i + 1;
        let m = i;
        if (l < heap.length && before(heap[l]!, heap[m]!)) m = l;
        if (l + 1 < heap.length && before(heap[l + 1]!, heap[m]!)) m = l + 1;
        if (m === i) return;
        [heap[i], heap[m]] = [heap[m]!, heap[i]!];
        i = m;
      }
    };
    for (let i = (heap.length >> 1) - 1; i >= 0; i--) down(i);
    while (heap.length > 0) {
      const head = heap[0]!;
      const line = head.line;
      apply(line, head.place);
      if (!this.advance(head)) {
        heap[0] = heap[heap.length - 1]!;
        heap.pop();
      } else if (head.line.seq < line.seq) return false;
      down(0);
    }
    return true;
  }

  /** The file's next readable line into `head`; false at its end (a torn last line noted). */
  private advance(head: Head): boolean {
    for (let raw = head.lines.next(); raw; raw = head.lines.next()) {
      const line = parseInboxLine(raw.toString("utf8"));
      if (!line) continue;
      head.line = line;
      head.place = { file: head.path, offset: head.lines.at, length: raw.length };
      return true;
    }
    if (head.lines.torn) this.tornFiles.add(head.path);
    return false;
  }

  files(): string[] {
    return this.storeFiles();
  }

  replayedTo(): ReadonlyMap<string, { size: number; ino: number }> {
    return this.replayed;
  }

  /** Every store file in the order the store always read them: initiatives, routines, then each project's. */
  private storeFiles(): string[] {
    if (this.view) return this.view.map((file) => file.path);
    const files = [join(this.dir, INITIATIVES_FILE), join(this.dir, SCHEDULED_FILE)];
    for (const folder of this.projectFolders()) for (const name of PROJECT_FILES) files.push(join(folder, name));
    return files;
  }

  private cap(path: string): number | undefined {
    return this.view?.find((file) => file.path === path)?.bytes;
  }

  private projectFolders(): string[] {
    const projectsDir = join(this.dir, INBOX_PROJECTS_DIR);
    if (!existsSync(projectsDir)) return [];
    return readdirSync(projectsDir).map((key) => join(projectsDir, key));
  }

  append(line: InboxLine, project: InboxProject | null): InboxLinePlace {
    const file = line.kind === "initiative" || line.kind === "scheduled" || !project ? join(this.dir, FILE_OF[line.kind]) : join(this.folder(project), FILE_OF[line.kind]);
    const prefix = this.tornFiles.has(file) ? "\n" : "";
    const text = JSON.stringify(line);
    const place = { file, offset: fileSize(file) + prefix.length, length: Buffer.byteLength(text) };
    try {
      appendFileSync(file, `${prefix}${text}\n`, { mode: 0o600 });
    } catch (error) {
      // A failed append may have left part of the line (disk full): the next
      // append starts on a fresh line so it cannot be glued to the fragment.
      this.tornFiles.add(file);
      throw error;
    }
    this.tornFiles.delete(file);
    if (!FLOORED.has(line.kind)) return place;
    try {
      this.keepSeqFloor(line.seq);
    } catch {
      // Best effort: the line is written; only a downgrade would read the floor.
    }
    return place;
  }

  keyTaken(key: string): boolean {
    return existsSync(join(this.dir, INBOX_PROJECTS_DIR, key));
  }

  createProject(project: InboxProject, line: InboxLine): InboxLinePlace {
    const folder = this.folder(project);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // The first line, written whole: temp file then rename (a rename appends later lines through append()).
    const path = join(folder, PROJECT_FILE);
    const temp = `${path}.${process.pid}.tmp`;
    const text = JSON.stringify(line);
    writeFileSync(temp, `${text}\n`, { mode: 0o600 });
    renameSync(temp, path);
    return { file: path, offset: 0, length: Buffer.byteLength(text) };
  }

  /** Every thread of the batch in one pass per file: only a line that names one of them is parsed, the rest is copied as it is. */
  deleteThreads(project: InboxProject, threadIds: ReadonlySet<string>, messageIds: ReadonlySet<string>, seq: number, rewritten?: (file: string, offsetOf: (offset: number) => number) => void): void {
    this.keepSeqFloor(seq);
    this.rewrites++;
    const deleting: Deleting = { project: project.key, seq, threads: [...threadIds], messages: [...messageIds] };
    const others = this.readDeleting();
    this.writeDeleting([...others, deleting]);
    let wrote = false;
    try {
      this.removeThreads(this.folder(project), threadIds, messageIds, (file, offsetOf) => {
        wrote = true;
        rewritten?.(file, offsetOf);
      });
    } catch (error) {
      if (!wrote) this.keepDeleting(others);
      throw error;
    }
    this.keepDeleting(others);
  }

  private keepDeleting(list: readonly Deleting[]): void {
    try {
      this.writeDeleting(list);
    } catch {
      // The next start does it again and finds nothing left to remove.
    }
  }

  /** What a deletion that broke off left, removed before anything is read. Kept for the next start when that fails. */
  private finishDeletions(): void {
    const left: Deleting[] = [];
    const all = this.readDeleting();
    const folders = new Map(this.projectFolders().map((folder) => [basename(folder), folder]));
    for (const one of all) {
      const folder = folders.get(one.project);
      if (!folder) continue;
      try {
        if (this.livedOn(folder, one)) continue;
        this.removeThreads(folder, new Set(one.threads), new Set(one.messages));
      } catch {
        left.push(one);
      }
    }
    if (all.length > 0) this.keepDeleting(left);
  }

  /**
   * Written in since its deletion was noted: an older Inbox ran in between, or an earlier start could not finish. The
   * messages go first and in one swap, so while they are here nothing of the note's threads is gone: all of them stay,
   * a swarm's ghost thread with its parent.
   */
  private livedOn(folder: string, one: Deleting): boolean {
    const threads = new Set(one.threads);
    const messages = new Set(one.messages);
    const goes = goesWith(threads, messages);
    let newer = false;
    for (const name of THREAD_FILES) {
      let there = false;
      linesOf(join(folder, name), name === QUESTIONS_FILE ? messages : threads, (line) => {
        if (goes(line)) {
          there = true;
          newer ||= line.seq > one.seq;
        }
        return false;
      }, this.readBytes ?? MAX_READ);
      if (newer) return true;
      if (name === MESSAGES_FILE && !there) return false;
    }
    return false;
  }

  private readDeleting(): Deleting[] {
    try {
      const value = JSON.parse(readFileSync(join(this.dir, DELETING_FILE), "utf8")) as unknown;
      const ids = (list: unknown) => Array.isArray(list) && list.every((id) => typeof id === "string");
      return Array.isArray(value) ? value.filter((one): one is Deleting => typeof one?.project === "string" && Number.isSafeInteger(one.seq) && ids(one.threads) && ids(one.messages)) : [];
    } catch {
      return [];
    }
  }

  private writeDeleting(list: readonly Deleting[]): void {
    const path = join(this.dir, DELETING_FILE);
    if (list.length === 0) return rmSync(path, { force: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(list), { mode: 0o600 });
    renameSync(temp, path);
  }

  private removeThreads(folder: string, threadIds: ReadonlySet<string>, messageIds: ReadonlySet<string>, rewritten?: (file: string, offsetOf: (offset: number) => number) => void): void {
    const goes = goesWith(threadIds, messageIds);
    for (const name of THREAD_FILES) {
      const path = join(folder, name);
      const cuts = linesOf(path, name === QUESTIONS_FILE ? messageIds : threadIds, goes, this.readBytes ?? MAX_READ);
      if (cuts.length > 0) {
        const temp = `${path}.${process.pid}.tmp`;
        try {
          copyWithout(path, cuts, temp);
        } catch (error) {
          rmSync(temp, { force: true });
          throw error;
        }
        renameSync(temp, path);
        this.tornFiles.delete(path);
        rewritten?.(path, movedBy(cuts));
      }
      // The deleted threads' lines must not outlive the deletion in a compaction's kept original or its copy in the making.
      for (const leftover of [`${path}${PRE_COMPACT_SUFFIX}`, compactTempPath(path)]) {
        try {
          rmSync(leftover, { force: true });
        } catch {
          // Held open (Windows): the next start's clean-up removes it.
        }
      }
    }
  }

  /** A project's mark lines rewritten whole (temp file, then rename): only the newest per id, each with its own seq. */
  compactArtifactMarks(project: InboxProject, lines: readonly InboxLine[]): void {
    const path = join(this.folder(project), ARTIFACT_MARKS_FILE);
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { mode: 0o600 });
    renameSync(temp, path);
    this.tornFiles.delete(path);
  }

  deleteProject(project: InboxProject, seq: number): void {
    this.keepSeqFloor(seq);
    this.rewrites++;
    rmSync(this.folder(project), { recursive: true, force: true });
  }

  cardLines(project: InboxProject, cardId: string): { seq: number; card: InboxCard }[] {
    const lines: { seq: number; card: InboxCard }[] = [];
    // No file to read (removed under us): the card as it stands is all there is.
    const reader = FileLines.open(join(this.folder(project), CARDS_FILE), this.readBytes ?? MAX_READ);
    if (!reader) return lines;
    for (let raw = reader.next(); raw; raw = reader.next()) {
      const head = headOf(raw);
      if (head && (head.kind !== "card" || head.id !== cardId)) continue;
      const line = parseInboxLine(raw.toString("utf8"));
      if (line?.kind === "card" && line.record.id === cardId) lines.push({ seq: line.seq, card: line.record });
    }
    return lines;
  }

  /** Byte counts from the file sizes and each thread line's length; a record is parsed only when its line does not start the usual way. */
  *usage(project: InboxProject, onLine: (line: InboxLogLine) => void): Generator<void, number> {
    const folder = this.folder(project);
    let bytes = 0;
    let read = 0;
    for (const name of USAGE_FILES) {
      const path = join(folder, name);
      // The project line, an older store's decisions file and the cards count for the project, not a thread.
      if (!USAGE_THREAD_FILES.has(name)) {
        try {
          bytes += statSync(path).size;
        } catch {
          // Not there: nothing stored.
        }
        continue;
      }
      const reader = FileLines.open(path, this.readBytes ?? MAX_READ);
      if (!reader) continue;
      bytes += reader.size;
      for (let raw = reader.next(); raw; raw = reader.next()) {
        const head = headOf(raw) ?? parseInboxLine(raw.toString("utf8"));
        if (head) onLine({ kind: head.kind, id: head.id, bytes: raw.length + 1 });
        if (++read % USAGE_STEP_LINES === 0) yield;
      }
    }
    return bytes;
  }

  readonly compaction: InboxLogCompaction = {
    snapshot: (project) => this.compactionSnapshot(project),
    swap: (snapshot, compacted, step, swapped) => this.swapCompacted(snapshot, compacted, step, swapped),
    dropKept: () => this.dropCompactLeftovers(),
  };

  /**
   * A swap's copy lost to a power cut (the rename on disk, the copy's data not): before anything reads the files, each
   * file whose kept original it does not follow is put back from it, with the lines appended since that still read.
   */
  private restoreBrokenSwaps(): string[] {
    const restored: string[] = [];
    for (const folder of this.projectFolders()) {
      let names: string[];
      try {
        names = readdirSync(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith(PRE_COMPACT_SUFFIX)) continue;
        const kept = join(folder, name);
        const path = kept.slice(0, -PRE_COMPACT_SUFFIX.length);
        try {
          if (followsKept(path, kept)) continue;
          restoreKept(path, kept, this.readBytes ?? MAX_READ);
          restored.push(path);
        } catch {
          // Left as it is: the next start tries again.
        }
      }
    }
    return restored;
  }

  /** Synchronous, so it sees no append half done: every file's length at one point of the seq order. */
  private compactionSnapshot(project: InboxProject): InboxCompactionSnapshot | null {
    const folder = this.folder(project);
    if (this.view || !existsSync(join(folder, PROJECT_FILE))) return null;
    const files: { path: string; bytes: number }[] = [];
    const add = (path: string) => {
      try {
        const stat = statSync(path);
        if (stat.isFile()) files.push({ path, bytes: stat.size });
      } catch {
        // Not there: nothing to read.
      }
    };
    add(join(this.dir, INITIATIVES_FILE));
    add(join(this.dir, SCHEDULED_FILE));
    // Every project's own record, so a combined project reads as it does in the whole store.
    for (const other of this.projectFolders()) if (other !== folder) add(join(other, PROJECT_FILE));
    for (const name of PROJECT_FILES) add(join(folder, name));
    const compact = files.filter((file) => COMPACTED_FILES.some((name) => file.path === join(folder, name)) && file.bytes > 0);
    const ends: Record<string, string> = {};
    for (const file of compact) ends[file.path] = endHash(file.path, file.bytes);
    return { project: project.key, files, compact: compact.map((file) => file.path), rewrites: this.rewrites, ends };
  }

  /**
   * Each copy holds the kept lines of its file's first `bytes`; the lines after them are appended to it, then it is
   * renamed over the file. Each file on its own: a stop between two leaves each file whole, either one.
   */
  private swapCompacted(snapshot: InboxCompactionSnapshot, compacted: readonly InboxCompactedCopy[], step?: () => void, swapped?: (copy: InboxCompactedCopy, bytes: number) => void): boolean {
    const bytesOf = new Map(snapshot.files.map((file) => [file.path, file.bytes]));
    const current = compacted.every(({ path }) => {
      const bytes = bytesOf.get(path);
      if (bytes === undefined || !snapshot.compact.includes(path)) return false;
      try {
        return statSync(path).size >= bytes && endHash(path, bytes) === snapshot.ends[path];
      } catch {
        return false;
      }
    });
    if (snapshot.rewrites !== this.rewrites || !current) {
      for (const { temp } of compacted) rmSync(temp, { force: true });
      return false;
    }
    this.rewrites++;
    for (const copy of compacted) {
      const { path, temp } = copy;
      step?.();
      appendRange(path, bytesOf.get(path)!, temp);
      step?.();
      const kept = `${path}${PRE_COMPACT_SUFFIX}`;
      rmSync(kept, { force: true });
      try {
        linkSync(path, kept);
      } catch {
        copyFileSync(path, kept);
      }
      step?.();
      renameSync(temp, path);
      syncDir(dirname(path));
      swapped?.(copy, bytesOf.get(path)!);
    }
    step?.();
    return true;
  }

  private dropCompactLeftovers(): { restored: string[]; held: string[] } {
    const held: string[] = [];
    for (const folder of this.projectFolders()) {
      let names: string[];
      try {
        names = readdirSync(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!COMPACT_LEFTOVER.test(name)) continue;
        const leftover = join(folder, name);
        try {
          // An original whose file does not follow it stays: the next start puts it back.
          if (name.endsWith(PRE_COMPACT_SUFFIX) && !followsKept(leftover.slice(0, -PRE_COMPACT_SUFFIX.length), leftover)) {
            held.push(leftover);
            continue;
          }
          rmSync(leftover, { force: true });
        } catch {
          // Held open (Windows): the next start tries again.
        }
      }
    }
    return { restored: this.restored ?? [], held };
  }

  private folder(project: InboxProject): string {
    return join(this.dir, INBOX_PROJECTS_DIR, project.key);
  }

  /** Keep the highest seq across a deletion: the lines removed may hold it. */
  private keepSeqFloor(seq: number): void {
    const path = join(this.dir, SEQ_FLOOR_FILE);
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ seq })}\n`, { mode: 0o600 });
    renameSync(temp, path);
  }

  private readSeqFloor(): number {
    try {
      const value = JSON.parse(readFileSync(join(this.dir, SEQ_FLOOR_FILE), "utf8")) as { seq?: unknown };
      return typeof value.seq === "number" && Number.isSafeInteger(value.seq) && value.seq > 0 ? value.seq : 0;
    } catch {
      return 0;
    }
  }
}

/** The hash of a file's last bytes (at most `END_BYTES`) before `bytes`. */
function endHash(path: string, bytes: number): string {
  const length = Math.min(END_BYTES, bytes);
  const buf = Buffer.alloc(length);
  const fd = openSync(path, "r");
  try {
    for (let at = 0; at < length; ) {
      const read = readSync(fd, buf, at, length - at, bytes - length + at);
      if (read <= 0) break;
      at += read;
    }
  } finally {
    closeSync(fd);
  }
  return createHash("sha256").update(buf).digest("hex");
}

/** Append `from`'s bytes after `start` to `to`, then flush `to` to the disk itself. */
function appendRange(from: string, start: number, to: string): void {
  const input = openSync(from, "r");
  const output = openSync(to, "a");
  try {
    const buf = Buffer.allocUnsafe(MAX_READ);
    for (let at = start; ; ) {
      const read = readSync(input, buf, 0, buf.length, at);
      if (read <= 0) break;
      for (let written = 0; written < read; ) written += writeSync(output, buf, written, read - written);
      at += read;
    }
    syncToDisk(output);
  } finally {
    closeSync(input);
    closeSync(output);
  }
}

/** macOS's fsync leaves the data in the drive's cache; Node's asks for F_FULLFSYNC, Bun's does not. */
const F_FULLFSYNC = 51;
let fullFsync: ((fd: number) => boolean) | null | undefined;

function syncToDisk(fd: number): void {
  if (fullFsync === undefined) {
    fullFsync = null;
    if (process.platform === "darwin" && process.versions.bun) {
      try {
        const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
        const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", { fcntl: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
        fullFsync = (fd) => symbols.fcntl(fd, F_FULLFSYNC) === 0;
      } catch {
        // fsync, then.
      }
    }
  }
  if (!fullFsync?.(fd)) fsyncSync(fd);
}

/** A rename in `dir` on disk; Windows opens no folder to flush. */
export function syncDir(dir: string): void {
  if (process.platform === "win32") return;
  try {
    const fd = openSync(dir, "r");
    try {
      syncToDisk(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // The rename stands; only its timing on disk is left to the system.
  }
}

/**
 * Whether a swapped file still holds what its kept original did: a copy keeps the original's latest line and every
 * line after it, and writes no NUL byte the original did not have (a copy whose data never reached the disk reads
 * as nothing, or as NULs).
 */
function followsKept(path: string, kept: string): boolean {
  if (!existsSync(path)) return false;
  if (lastSeq(path) < lastSeq(kept)) return false;
  return !hasNul(path) || hasNul(kept);
}

/** The original back in place of a broken copy, with the copy's readable lines after the original's last. */
function restoreKept(path: string, kept: string, readBytes: number): void {
  const after = lastSeq(kept);
  const salvaged: Buffer[] = [];
  const reader = existsSync(path) ? FileLines.open(path, readBytes) : null;
  if (reader) {
    for (let raw = reader.next(); raw; raw = reader.next()) {
      const line = parseInboxLine(raw.toString("utf8"));
      if (line && line.seq > after) salvaged.push(Buffer.from(raw));
    }
  }
  const fd = openSync(kept, "a+");
  try {
    const size = fstatSync(fd).size;
    if (salvaged.length > 0) {
      const last = Buffer.alloc(1);
      const torn = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
      const text = Buffer.concat([...(torn ? [NEWLINE] : []), ...salvaged.flatMap((raw) => [raw, NEWLINE])]);
      for (let at = 0; at < text.length; ) at += writeSync(fd, text, at, text.length - at);
    }
    syncToDisk(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(kept, path);
  syncDir(dirname(path));
}

/** The seq of a file's last readable line, read back from its end; 0 for none. */
function lastSeq(path: string): number {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return 0;
  }
  try {
    let rest = Buffer.alloc(0);
    for (let pos = fstatSync(fd).size; pos > 0; ) {
      const length = Math.min(MIN_READ, pos);
      pos -= length;
      const chunk = Buffer.allocUnsafe(length);
      for (let at = 0; at < length; ) {
        const read = readSync(fd, chunk, at, length - at, pos + at);
        if (read <= 0) return 0;
        at += read;
      }
      const buf = Buffer.concat([chunk, rest]);
      let end = buf.length;
      for (let newline = end > 0 ? buf.lastIndexOf(10, end - 1) : -1; newline !== -1; newline = end > 0 ? buf.lastIndexOf(10, end - 1) : -1) {
        const seq = parseInboxLine(buf.toString("utf8", newline + 1, end))?.seq;
        if (seq) return seq;
        end = newline;
      }
      rest = buf.subarray(0, end);
    }
    return parseInboxLine(rest.toString("utf8"))?.seq ?? 0;
  } finally {
    closeSync(fd);
  }
}

function hasNul(path: string): boolean {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(MAX_READ);
    for (let pos = 0; ; ) {
      const read = readSync(fd, buf, 0, buf.length, pos);
      if (read <= 0) return false;
      if (buf.subarray(0, read).includes(0)) return true;
      pos += read;
    }
  } finally {
    closeSync(fd);
  }
}

/** A range of a file's bytes, whole lines. */
interface Cut {
  start: number;
  end: number;
}

/** Up to this many ids are looked for in a file's bytes; for more, every line is parsed. */
const SEARCHED_IDS = 16;

/**
 * The lines of a file that `goes` says belong to `ids`, in order, with every unreadable line that names one of them (it
 * may hold their words) and an unreadable last line. A line that names none of them is not parsed.
 */
function linesOf(path: string, ids: ReadonlySet<string>, goes: (line: InboxLine) => boolean, readBytes: number): Cut[] {
  const cuts: Cut[] = [];
  const reader = ids.size > 0 ? FileLines.open(path, readBytes) : null;
  if (!reader) return cuts;
  const wanted = ids.size <= SEARCHED_IDS ? [...ids] : null;
  let torn: Cut | null = null;
  for (let lines = reader.nextLines(); lines; lines = reader.nextLines()) {
    const length = lines.length;
    const starts = new Set<number>();
    const lineEnd = (from: number) => {
      const newline = lines!.indexOf(10, from);
      return newline < 0 ? length : newline + 1;
    };
    if (wanted) {
      for (const id of wanted) {
        for (let at = lines.indexOf(id); at !== -1; ) {
          starts.add(at === 0 ? 0 : lines.lastIndexOf(10, at) + 1);
          const next = lineEnd(at);
          at = next < length ? lines.indexOf(id, next) : -1;
        }
      }
    } else for (let at = 0; at < length; at = lineEnd(at)) starts.add(at);
    for (const start of [...starts].sort((a, b) => a - b)) {
      const end = lineEnd(start);
      const line = parseInboxLine(lines.toString("utf8", start, end));
      if (!line || goes(line)) cuts.push({ start: reader.at + start, end: reader.at + end });
    }
    if (reader.torn && !parseInboxLine(lines.toString("utf8"))) torn = { start: reader.at, end: reader.at + length };
  }
  if (torn && cuts.length > 0 && cuts.at(-1)!.start !== torn.start) cuts.push(torn);
  return cuts;
}

/** Everything of a file but `cuts`, ending in a newline, as a new file (owner-only). */
function copyWithout(path: string, cuts: readonly Cut[], to: string): void {
  const input = openSync(path, "r");
  try {
    const size = fstatSync(input).size;
    const output = openSync(to, "w", 0o600);
    try {
      const buf = Buffer.allocUnsafe(Math.min(MAX_READ, Math.max(1, size)));
      let last = 10;
      let from = 0;
      for (const cut of [...cuts, { start: size, end: size }]) {
        while (from < cut.start) {
          const read = readSync(input, buf, 0, Math.min(buf.length, cut.start - from), from);
          if (read <= 0) throw new Error(`${path} ended at ${from} while it was copied.`);
          for (let written = 0; written < read; ) written += writeSync(output, buf, written, read - written);
          last = buf[read - 1]!;
          from += read;
        }
        from = cut.end;
      }
      if (last !== 10) writeSync(output, NEWLINE);
    } finally {
      closeSync(output);
    }
  } finally {
    closeSync(input);
  }
}

/** Where a line kept beside `cuts` is once they are gone. */
function movedBy(cuts: readonly Cut[]): (offset: number) => number {
  const removed = [0];
  for (const cut of cuts) removed.push(removed.at(-1)! + cut.end - cut.start);
  return (offset) => {
    let low = 0;
    let high = cuts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (cuts[mid]!.start < offset) low = mid + 1;
      else high = mid;
    }
    return offset - removed[low]!;
  };
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/**
 * The highest seq in an older store's decisions.jsonl (Decisions were removed
 * in 2026-10; the file is kept on disk and its records are never read), or 0.
 * Read leniently: only each line's `seq` counts.
 */
function legacySeqFloor(path: string, readBytes: number): number {
  const reader = FileLines.open(path, readBytes);
  if (!reader) return 0;
  let high = 0;
  for (let raw = reader.next(); raw; raw = reader.next()) {
    const text = raw.toString("utf8");
    if (!text.trim()) continue;
    try {
      const seq = (JSON.parse(text) as { seq?: unknown }).seq;
      if (typeof seq === "number" && Number.isSafeInteger(seq) && seq > high) high = seq;
    } catch {
      // A torn line: skipped, as the store skips one.
    }
  }
  return high;
}

/**
 * A line's kind and id from its first bytes, when it starts as the store writes every line
 * (`{"v":…,"seq":…,"at":"…","kind":"…","id":"…","record":{`) and ends whole; null otherwise, and the caller parses it.
 */
const LINE_HEAD = /^\{"v":\d+,"seq":[1-9]\d*,"at":"[^"\\]*","kind":"([a-z_]+)","id":"([\x21\x23-\x5b\x5d-\x7e]+)","record":\{/;
function headOf(raw: Buffer): { kind: InboxLine["kind"]; id: string } | null {
  if (raw[raw.length - 1] !== 0x7d) return null;
  const match = LINE_HEAD.exec(raw.toString("latin1", 0, Math.min(raw.length, 512)));
  return match ? { kind: match[1] as InboxLine["kind"], id: match[2]! } : null;
}

/**
 * A file's lines, read `readBytes` at a time into one buffer that grows only for a line longer than it: never the
 * whole file at once. Opened for each read, so a replay over every project's files holds no descriptors.
 */
export class FileLines {
  /** The file did not end with a newline: its last line is torn. */
  torn = false;
  /** Where in the file the line `next` gave last starts. */
  at = 0;
  private buf: Buffer;
  /** The next unread byte in `buf`, and the end of what it holds. */
  private start = 0;
  private end = 0;
  /** Where the next read starts in the file. */
  private pos = 0;

  private constructor(
    private readonly path: string,
    readonly size: number,
    readBytes: number,
    readonly ino: number,
  ) {
    this.buf = Buffer.allocUnsafe(Math.max(1, Math.min(readBytes, size)));
  }

  /** Null when the file is not there or cannot be read. `limit`: read only the file's first bytes; `from`: start there. */
  static open(path: string, readBytes: number, limit?: number, from = 0): FileLines | null {
    try {
      const stat = statSync(path);
      if (!stat.isFile()) return null;
      const lines = new FileLines(path, Math.min(stat.size, limit ?? stat.size), readBytes, stat.ino);
      lines.pos = Math.min(from, lines.size);
      return lines;
    } catch {
      return null;
    }
  }

  /** The next line's bytes without its newline, valid until the next call; null after the last. */
  next(): Buffer | null {
    for (;;) {
      const newline = this.buf.indexOf(10, this.start);
      if (newline !== -1 && newline < this.end) {
        const line = this.buf.subarray(this.start, newline);
        this.at = this.pos - this.end + this.start;
        this.start = newline + 1;
        return line;
      }
      if (this.fill()) continue;
      if (this.start === this.end) return null;
      this.torn = true;
      this.at = this.pos - this.end + this.start;
      const line = this.buf.subarray(this.start, this.end);
      this.start = this.end;
      return line;
    }
  }

  /** Every whole line read so far and not given yet, newlines included, `at` where they start; a torn last line alone; null after it. */
  nextLines(): Buffer | null {
    for (;;) {
      const last = this.end > this.start ? this.buf.lastIndexOf(10, this.end - 1) : -1;
      const stop = last >= this.start ? last + 1 : 0;
      if (stop === 0 && this.fill()) continue;
      if (this.start === this.end) return null;
      if (stop === 0) this.torn = true;
      this.at = this.pos - this.end + this.start;
      const lines = this.buf.subarray(this.start, stop || this.end);
      this.start = stop || this.end;
      return lines;
    }
  }

  private fill(): boolean {
    if (this.pos >= this.size) return false;
    const held = this.end - this.start;
    if (this.start > 0) {
      this.buf.copyWithin(0, this.start, this.end);
      this.start = 0;
      this.end = held;
    }
    if (this.end === this.buf.length) {
      const bigger = Buffer.allocUnsafe(Math.min(this.buf.length * 2, held + (this.size - this.pos)));
      this.buf.copy(bigger, 0, 0, this.end);
      this.buf = bigger;
    }
    const fd = openSync(this.path, "r");
    let read: number;
    try {
      read = readSync(fd, this.buf, this.end, Math.min(this.buf.length - this.end, this.size - this.pos), this.pos);
    } finally {
      closeSync(fd);
    }
    if (read <= 0) {
      this.pos = this.size;
      return false;
    }
    this.end += read;
    this.pos += read;
    return true;
  }
}

/** Lines written to a new file (owner-only) through one buffer. */
export class FileWriter {
  private readonly fd: number;
  private readonly buf = Buffer.allocUnsafe(MAX_READ);
  private used = 0;

  constructor(private readonly path: string) {
    this.fd = openSync(path, "w", 0o600);
  }

  line(bytes: Buffer): void {
    if (this.used + bytes.length + 1 > this.buf.length) this.flush();
    if (bytes.length + 1 > this.buf.length) {
      this.write(bytes);
      this.write(NEWLINE);
      return;
    }
    bytes.copy(this.buf, this.used);
    this.buf[this.used + bytes.length] = 10;
    this.used += bytes.length + 1;
  }

  close(): void {
    this.flush();
    closeSync(this.fd);
  }

  /** After a failure: the partial file goes. */
  abandon(): void {
    try {
      closeSync(this.fd);
    } catch {
      // Closed already.
    }
    rmSync(this.path, { force: true });
  }

  private flush(): void {
    this.write(this.buf.subarray(0, this.used));
    this.used = 0;
  }

  private write(bytes: Buffer): void {
    for (let at = 0; at < bytes.length; ) at += writeSync(this.fd, bytes, at, bytes.length - at);
  }
}

const NEWLINE = Buffer.from("\n");
