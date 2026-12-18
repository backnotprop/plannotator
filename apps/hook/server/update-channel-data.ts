/**
 * The data side of the candidate channel (update-channel.ts): backups of the Inbox's data and putting one back.
 * Both run only while the Inbox is stopped and its start lock is held (`whileInboxStopped`), which `tick` keeps fresh:
 * it is called for every file copied and before every rename, however long the copy takes.
 *
 * A backup is what the Inbox owns (`BACKED_UP`): `inbox/` (without its run record, start lock and log), `config.json`
 * and `state.json`. Everything else in the data folder belongs to agents' own sessions or holds credentials, and is
 * never copied nor put back (the list and the reasons: docs/agent-guides/inbox-foundation.md, "Candidates").
 * Symlinks are copied as symlinks, modes are kept, files are clones where the disk can (APFS). Its name is
 * `<time>-<version that wrote the data>`.
 *
 * A restore writes its renames to a journal (`RESTORE_JOURNAL`) before the first one. A journal left behind (the
 * restore was killed) is undone by `settleUnfinishedRestore` before any Inbox start and at the next channel command,
 * so the Inbox never starts on half old, half restored data. An undo never removes an original: a name something
 * re-created meanwhile is kept in `backups/recreated-<time>`, never deleted.
 *
 * Nothing is deleted while the Inbox is stopped: a folder that goes (an old backup, a killed copy's leftovers, an
 * undone restore's copy) is moved into `.trash/<pid>` with one rename (beside it, `<its folder>/.trash/<pid>`, when
 * that rename cannot be made: `backups/` on another volume), and `emptyTrash` deletes it after the start lock is
 * released. A leftover that cannot be moved at all stays where it is, with a line that says so: it is not data and
 * never stops the Inbox from starting. A restored store carries on its seq from the highest one the store it
 * replaced handed out (`inbox/seq.json`), so a reader's cursor is never ahead.
 */
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, sep } from "node:path";
import { isPidAlive } from "@plannotator/shared/inbox/registry";
import { normalizeStableVersion } from "@plannotator/shared/update-check";

/** How many backups of each kind (taken by a switch, taken by a restore) are kept besides the newest one a release wrote. */
export const CANDIDATE_BACKUPS_KEPT = 3;
/** Top-level entries of the data folder a backup holds and a restore puts back. */
export const BACKED_UP = ["inbox", "config.json", "state.json"] as const;
/** Inside `inbox/`, never copied and never put back: facts about one run, the start lock, the log. */
const SKIPPED = new Set(["inbox/inbox.json", "inbox/start.lock", "inbox/inbox.log"]);
const skipped = (rel: string) => SKIPPED.has(rel) || /^inbox\/start\.lock\./.test(rel);
export const RESTORE_JOURNAL = ".restore-journal.json";

export type CopyFile = (from: string, to: string) => void;
export const cloneFile: CopyFile = (from, to) => copyFileSync(from, to, constants.COPYFILE_FICLONE);
/**
 * Called for every file copied (keeps the start lock fresh) and, with `true`, before every rename: then it also
 * throws when this process no longer holds the start lock, so nothing more is changed (and lets a test stop there).
 */
export type Tick = (beforeRename?: boolean) => void;
const noTick: Tick = () => {};

export function backupsDir(dataDir: string): string {
  return join(dataDir, "backups");
}

export function stampOf(now: number): string {
  return new Date(now).toISOString().replace(/[:.]/g, "-");
}

export interface BackupName {
  name: string;
  version: string;
  /** Taken by a restore: the data that restore replaced. Never the default to restore. */
  replaced: boolean;
}

export function listBackups(dataDir: string): BackupName[] {
  if (!existsSync(backupsDir(dataDir))) return [];
  return readdirSync(backupsDir(dataDir))
    .sort()
    .flatMap((name) => {
      const m = /^\d{4}-\d\d-\d\dT[\d-]+Z-(.+?)(-replaced)?$/.exec(name);
      // A `-replaced` folder a killed restore made before it moved anything holds nothing: not a backup.
      return m && !(m[2] && isEmptyAside(join(backupsDir(dataDir), name))) ? [{ name, version: m[1]!, replaced: !!m[2] }] : [];
    });
}

/** Folders an undone restore kept (names something wrote again while it ran): `backups/recreated-<time>[-n]`. */
export function listRecreated(dataDir: string): string[] {
  return existsSync(backupsDir(dataDir)) ? readdirSync(backupsDir(dataDir)).filter((n) => n.startsWith("recreated-")).sort() : [];
}

function isEmptyAside(dir: string): boolean {
  try {
    const names = readdirSync(dir);
    return names.length === 0 || (names.length === 1 && names[0] === "inbox" && readdirSync(join(dir, "inbox")).length === 0);
  } catch {
    return false;
  }
}

/** The backup `--restore` puts back when none is named: the newest a release wrote, taken before a switch. */
export function defaultBackup(dataDir: string): BackupName | null {
  return listBackups(dataDir).filter((b) => !b.replaced && normalizeStableVersion(b.version)).at(-1) ?? null;
}

const gone = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

function copyTree(from: string, to: string, rel: string, copyFile: CopyFile, tick: Tick): void {
  let st;
  try {
    st = lstatSync(from);
  } catch (error) {
    if (gone(error)) return; // Removed while the walk ran (a temp file): not data.
    throw error;
  }
  tick();
  if (st.isSymbolicLink()) {
    symlinkSync(readlinkSync(from), to);
    return;
  }
  if (st.isDirectory()) {
    mkdirSync(to, { mode: 0o700 });
    let names: string[];
    try {
      names = readdirSync(from);
    } catch (error) {
      if (gone(error)) return;
      throw error;
    }
    for (const name of names) if (!skipped(`${rel}/${name}`)) copyTree(join(from, name), join(to, name), `${rel}/${name}`, copyFile, tick);
    chmodSync(to, st.mode & 0o7777);
    return;
  }
  if (!st.isFile()) return; // a socket or a pipe is not data
  try {
    copyFile(from, to);
  } catch (error) {
    if (gone(error) && !existsSync(from)) return;
    throw error;
  }
  chmodSync(to, st.mode & 0o7777);
}

export const TRASH_DIR = ".trash";

/** A name in a trash folder no other move takes: the time and random bytes, never a counter that starts again. */
const trashName = (path: string) => `${stampOf(Date.now())}-${randomBytes(4).toString("hex")}-${basename(path)}`;

function trashIn(parent: string): string {
  const mine = join(parent, TRASH_DIR, String(process.pid));
  mkdirSync(mine, { recursive: true, mode: 0o700 });
  return mine;
}

/**
 * Move `path` into this process's trash folder with one rename (no-op when it is gone). When that rename cannot be
 * made (EXDEV: `backups/` is a link to another volume), into a trash folder beside it, in its own folder, so the
 * rename stays on its volume. Deleted by `emptyTrash`.
 */
export function toTrash(dataDir: string, path: string, tick: Tick = noTick): void {
  if (!existsSync(path) && !isLink(path)) return;
  const name = trashName(path);
  tick(true);
  try {
    renameSync(path, join(trashIn(dataDir), name));
  } catch (error) {
    if (dirname(path) === dataDir) throw error;
    tick(true);
    renameSync(path, join(trashIn(dirname(path)), name));
  }
}

/**
 * A leftover (not data: a killed copy, a finished restore's folders, an old backup) to the trash. One that cannot be
 * moved stays where it is and `left` gets a line saying so: a leftover never stops a start or a switch.
 */
function clearLeftover(dataDir: string, path: string, tick: Tick, left: string[]): void {
  try {
    toTrash(dataDir, path, tick);
  } catch (error) {
    if (error instanceof StartLockLost) throw error;
    left.push(`Left ${path} where it is: it could not be moved to the trash (${(error as NodeJS.ErrnoException)?.code ?? message(error)}). It is not your Inbox's data; delete it by hand when you like.`);
  }
}

/** The trash folders a channel command or a start may have made: the data folder's and the one in `backups/`. */
const trashRoots = (dataDir: string) => [join(dataDir, TRASH_DIR), join(backupsDir(dataDir), TRASH_DIR)];

/** Delete this process's trash and any a gone process left. Run with no lock held: it may take long. */
export function emptyTrash(dataDir: string): void {
  for (const root of trashRoots(dataDir)) {
    for (const name of existsSync(root) ? readdirSync(root) : []) {
      if (!mayEmpty(name)) continue;
      try {
        rmSync(join(root, name), { recursive: true, force: true });
      } catch {
        // Left for the next run.
      }
    }
    try {
      rmdirSync(root);
    } catch {
      // Not empty (another run's trash) or gone.
    }
  }
}

/** `emptyTrash` without blocking: for the Inbox server, which empties the trash its own start made once it is up. */
export async function emptyOwnTrashLater(dataDir: string): Promise<void> {
  const { rm, rmdir } = await import("node:fs/promises");
  for (const root of trashRoots(dataDir)) {
    await rm(join(root, String(process.pid)), { recursive: true, force: true }).catch(() => {});
    await rmdir(root).catch(() => {});
  }
}

const mayEmpty = (name: string) => {
  const pid = Number(name);
  return !(pid !== process.pid && Number.isSafeInteger(pid) && pid > 0 && isPidAlive(pid));
};

/** Copy the `BACKED_UP` entries of `from` into the new folder `to`. Trashes `to` and throws on a failure. */
function copyDataInto(dataDir: string, from: string, to: string, copyFile: CopyFile, tick: Tick): void {
  mkdirSync(to, { mode: 0o700 });
  try {
    for (const name of BACKED_UP) if (existsSync(join(from, name)) || isLink(join(from, name))) copyTree(join(from, name), join(to, name), name, copyFile, tick);
  } catch (error) {
    if (!(error instanceof StartLockLost)) clearLeftover(dataDir, to, tick, []); // else the next start moves it
    throw error;
  }
}

/**
 * Never the newest backup a release wrote; of the rest, the newest CANDIDATE_BACKUPS_KEPT of each kind stay, and of
 * the `recreated-*` folders too. An empty `-replaced` folder (a killed restore's) goes. Answers what could not be moved.
 */
function prune(dataDir: string, tick: Tick): string[] {
  const all = listBackups(dataDir);
  const keep = new Set(all.filter((b) => !b.replaced).slice(-CANDIDATE_BACKUPS_KEPT).map((b) => b.name));
  for (const b of all.filter((x) => x.replaced).slice(-CANDIDATE_BACKUPS_KEPT)) keep.add(b.name);
  const release = defaultBackup(dataDir);
  if (release) keep.add(release.name);
  const recreated = listRecreated(dataDir);
  for (const name of recreated.slice(-CANDIDATE_BACKUPS_KEPT)) keep.add(name);
  const left: string[] = [];
  const names = existsSync(backupsDir(dataDir)) ? readdirSync(backupsDir(dataDir)) : [];
  const emptyAsides = names.filter((n) => /-replaced$/.test(n) && isEmptyAside(join(backupsDir(dataDir), n)));
  for (const name of [...all.map((b) => b.name), ...recreated, ...emptyAsides]) if (!keep.has(name)) clearLeftover(dataDir, join(backupsDir(dataDir), name), tick, left);
  return left;
}

/**
 * The highest seq in the JSONL store under `inboxPath` (its seq.json and the last lines of each file), or 0. Only a
 * record's own top-level `seq` counts (a record can hold other `seq` keys inside it). Throws when one is not a whole
 * number a reader can count with: a restore then stops before it changes anything.
 */
export function highestSeq(inboxPath: string): number {
  let high = 0;
  const take = (file: string) => {
    for (const line of lastLines(file)) {
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        continue; // a torn line: readers skip it too
      }
      const seq = record && typeof record === "object" && !Array.isArray(record) ? (record as { seq?: unknown }).seq : undefined;
      if (seq === undefined) continue;
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) throw new Error(`${file} holds a seq Plannotator cannot count on (${line.slice(0, 80)}…), so nothing was changed`);
      high = Math.max(high, seq);
    }
  };
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && (e.name.endsWith(".jsonl") || e.name === "seq.json")) take(p);
    }
  };
  walk(join(inboxPath, "projects"));
  for (const name of existsSync(inboxPath) ? readdirSync(inboxPath) : []) if (name.endsWith(".jsonl") || name === "seq.json") take(join(inboxPath, name));
  return high;
}

/**
 * A file's last whole lines: its last 256 KiB, read further back (doubling) until that holds at least one whole line
 * (lines are appended in seq order, so its highest seq is in them). A line cut by the window's start is left out.
 */
function lastLines(file: string): string[] {
  let size: number;
  let fd: number;
  try {
    size = statSync(file).size;
    fd = openSync(file, "r");
  } catch {
    return [];
  }
  try {
    for (let length = Math.min(size, 256 * 1024); ; length = Math.min(size, length * 2)) {
      const buf = Buffer.alloc(length);
      readSync(fd, buf, 0, length, size - length);
      const lines = buf.toString("utf8").split("\n");
      if (length < size) lines.shift(); // starts mid-line
      const whole = lines.filter((l) => l.trim() !== "");
      if (whole.length > 0 || length === size) return whole;
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Copy the Inbox's data into a new backup named for the version that wrote it. A copy that fails partway leaves no
 * backup behind and the data untouched (it is only read), and throws.
 */
export function backupData(dataDir: string, version: string, now: number, copyFile: CopyFile = cloneFile, tick: Tick = noTick): { name: string; path: string; left: string[] } {
  mkdirSync(backupsDir(dataDir), { recursive: true, mode: 0o700 });
  const name = `${stampOf(now)}-${version}`;
  const partial = join(backupsDir(dataDir), `.partial-${name}`);
  copyDataInto(dataDir, dataDir, partial, copyFile, tick);
  tick(true);
  renameSync(partial, join(backupsDir(dataDir), name));
  const left = prune(dataDir, tick);
  return { name, path: join(backupsDir(dataDir), name), left };
}

interface Journal {
  pid?: number;
  stage: string;
  aside: string;
  /** Renames in the order they are made, as paths relative to the data folder. */
  moves: [string, string][];
}

/**
 * Put a backup's data back. It is first copied whole into a sibling folder; then each entry is swapped in by two
 * renames (the current one into a new backup `<time>-<current version>-replaced`, the copy into its place), and
 * inside `inbox/` entry by entry, so the start lock and the run record never move. An entry the backup does not
 * have is moved aside too, so the data is as the backup holds it. Every rename is in the journal first; a failed
 * rename puts back what was moved, and throws. The run record loses its line of earlier runs, so a window open across
 * the restore reloads onto the restored store instead of keeping what it showed (registry.ts `inboxSessionLineage`).
 */
export function restoreData(dataDir: string, backup: string, currentVersion: string, now: number, copyFile: CopyFile = cloneFile, tick: Tick = noTick): { aside: string; left: string[] } {
  const source = join(backupsDir(dataDir), backup);
  if (!statSync(source).isDirectory()) throw new Error(`${backup} is not a backup`);
  const stageName = `.restoring-${stampOf(now)}`;
  const stage = join(dataDir, stageName);
  copyDataInto(dataDir, source, stage, copyFile, tick);
  // The restored store carries on from the highest seq ever handed out: no reader's cursor is ahead of it.
  try {
    if (existsSync(join(stage, "inbox"))) {
      const floor = Math.max(highestSeq(join(dataDir, "inbox")), highestSeq(join(stage, "inbox")));
      if (floor > 0) writeFileSync(join(stage, "inbox", "seq.json"), `${JSON.stringify({ seq: floor })}\n`, { mode: 0o600 });
    }
  } catch (error) {
    clearLeftover(dataDir, stage, tick, []);
    throw error;
  }
  const asideName = `${stampOf(now)}-${currentVersion}-replaced`;
  const asideRel = join("backups", asideName);
  const at = (rel: string) => join(dataDir, rel);
  const present = (rel: string) => existsSync(at(rel)) || isLink(at(rel));
  const names = (rel: string) => (existsSync(at(rel)) ? readdirSync(at(rel)) : []);
  const moves: [string, string][] = [];
  for (const name of BACKED_UP) {
    if (name === "inbox") continue;
    if (present(name)) moves.push([name, join(asideRel, name)]);
    if (present(join(stageName, name))) moves.push([join(stageName, name), name]);
  }
  if (present(join(stageName, "inbox"))) mkdirSync(at("inbox"), { recursive: true, mode: 0o700 });
  for (const name of [...new Set([...names("inbox"), ...names(join(stageName, "inbox"))])].sort()) {
    if (skipped(`inbox/${name}`)) continue;
    if (present(join("inbox", name))) moves.push([join("inbox", name), join(asideRel, "inbox", name)]);
    if (present(join(stageName, "inbox", name))) moves.push([join(stageName, "inbox", name), join("inbox", name)]);
  }
  const journal: Journal = { pid: process.pid, stage: stageName, aside: asideRel, moves };
  breakLineage(dataDir);
  writeJournal(dataDir, journal);
  // Made only now: a restore killed before its journal leaves no empty `-replaced` folder behind.
  mkdirSync(join(dataDir, asideRel, "inbox"), { recursive: true, mode: 0o700 });
  try {
    for (const [from, to] of moves) {
      tick(true);
      // Never over a name something made meanwhile: that stops the restore, and the undo keeps both.
      if (present(to)) throw new Error(`${to} appeared while the restore ran`);
      renameSync(at(from), at(to));
    }
    tick(true);
  } catch (error) {
    if (error instanceof StartLockLost) throw error; // Change nothing more; the next start undoes it from the journal.
    // Undone as the next start would (the journal stays when that fails).
    const said = settleUnfinishedRestore(dataDir, tick);
    throw new Error(`${message(error)}${said?.includes("kept in") ? `. ${said}` : ""}`);
  }
  renameSync(at(RESTORE_JOURNAL), join(dataDir, trashSlot(dataDir)));
  const left: string[] = [];
  clearLeftover(dataDir, stage, tick, left);
  left.push(...prune(dataDir, tick));
  return { aside: asideName, left };
}

/**
 * The stopped Inbox's run record (`inbox/inbox.json`, never backed up nor restored) without its line of earlier runs
 * (`follows`, `home`): the Inbox that starts on the restored store follows none, so an open window does not take it
 * for the store it read and reloads (packages/inbox/sessionAdopt.ts `not-followed`).
 */
function breakLineage(dataDir: string): void {
  const file = join(dataDir, "inbox", "inbox.json");
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return; // none, or unreadable: the next start follows nothing anyway
  }
  if (!entry || typeof entry !== "object" || (!("follows" in entry) && !("home" in entry))) return;
  delete entry.follows;
  delete entry.home;
  const tmp = `${file}.${process.pid}.restore`;
  writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
  renameSync(tmp, file);
}

/** Thrown by a tick before a rename when another start took the start lock: nothing more may change. */
export class StartLockLost extends Error {}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A new name in this process's trash folder, for a finished journal (one rename, deleted with the trash). */
function trashSlot(dataDir: string): string {
  trashIn(dataDir);
  return join(TRASH_DIR, String(process.pid), trashName(RESTORE_JOURNAL));
}

function writeJournal(dataDir: string, journal: Journal): void {
  const tmp = join(dataDir, `${RESTORE_JOURNAL}.${process.pid}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(journal));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, join(dataDir, RESTORE_JOURNAL));
}

/**
 * The journal of a restore whose journal file cannot be read, rebuilt from its folders: the moved originals in the
 * aside folder (`backups/<time>-<version>-replaced`) go back to their names. Null when that cannot be told for sure:
 * no single staging folder with its aside folder, or a name in the data that is in neither (it may be an original
 * the restore had not reached, or a restored one).
 */
function rebuildJournal(dataDir: string): Journal | null {
  const stages = readdirSync(dataDir).filter((n) => n.startsWith(".restoring-"));
  if (stages.length !== 1) return null;
  const stamp = stages[0]!.slice(".restoring-".length);
  // Read from the folder itself: an empty one (killed before its first rename) is one too.
  const asides = (existsSync(backupsDir(dataDir)) ? readdirSync(backupsDir(dataDir)) : []).filter((n) => n.startsWith(`${stamp}-`) && n.endsWith("-replaced"));
  if (asides.length !== 1) return null;
  const stage = stages[0]!;
  const aside = join("backups", asides[0]!);
  const list = (rel: string) => (existsSync(join(dataDir, rel)) ? readdirSync(join(dataDir, rel)) : []);
  const moves: [string, string][] = [];
  for (const name of BACKED_UP) if (name !== "inbox" && list(aside).includes(name)) moves.push([name, join(aside, name)]);
  for (const name of list(join(aside, "inbox"))) moves.push([join("inbox", name), join(aside, "inbox", name)]);
  const accounted = (rel: string) => list(aside).includes(rel) || list(stage).includes(rel);
  for (const name of BACKED_UP) if (name !== "inbox" && existsSync(join(dataDir, name)) && !accounted(name)) return null;
  for (const name of list("inbox")) {
    if (skipped(`inbox/${name}`)) continue;
    if (!list(join(aside, "inbox")).includes(name) && !list(join(stage, "inbox")).includes(name)) return null;
  }
  return { stage, aside, moves };
}

/**
 * Undo a journal's renames that were made, last first. A name something re-created meanwhile is moved into
 * `backups/recreated-<time>` (kept, never deleted) before its original goes back. Answers the re-created names.
 */
function undo(dataDir: string, journal: Journal, tick: Tick): { recreated: string[]; kept: string } {
  const at = (rel: string) => join(dataDir, rel);
  const present = (rel: string) => existsSync(at(rel)) || isLink(at(rel));
  const ours = (rel: string) => rel.startsWith(journal.stage + sep) || rel.startsWith(journal.aside + sep);
  // A name of its own: never into a folder an earlier undo kept.
  const keptBase = join("backups", `recreated-${journal.stage.slice(".restoring-".length) || stampOf(Date.now())}`);
  let kept = keptBase;
  for (let n = 2; present(kept); n++) kept = `${keptBase}-${n}`;
  const recreated: string[] = [];
  for (const [from, to] of [...journal.moves].reverse()) {
    // Whether a rename was made is read on its private side (the staging or aside folder), which nothing else writes.
    const made = ours(to) ? present(to) : !present(from);
    if (!made || !present(to)) continue;
    if (present(from)) {
      mkdirSync(dirname(at(join(kept, from))), { recursive: true, mode: 0o700 });
      tick(true);
      renameSync(at(from), at(join(kept, from)));
      recreated.push(from);
    }
    tick(true);
    renameSync(at(to), at(from));
  }
  return { recreated, kept: at(kept) };
}

/**
 * Before an Inbox starts (and at the start of a channel command), under the start lock: a restore that was killed
 * partway is undone, so the data is all as it was before that restore, and the leftovers of a killed backup or
 * restore (`backups/.partial-*`, `.restoring-*`) go to the trash. Answers what it did for the person, null when
 * there was nothing to do. Throws, keeping everything, when the undo cannot be made for sure: the message says
 * where the data is and what to do.
 */
export function settleUnfinishedRestore(dataDir: string, tick: Tick = noTick): string | null {
  const file = join(dataDir, RESTORE_JOURNAL);
  let said: string | null = null;
  const left: string[] = [];
  if (existsSync(file)) {
    let journal: Journal | null = null;
    try {
      journal = JSON.parse(readFileSync(file, "utf8")) as Journal;
      if (!journal || typeof journal.stage !== "string" || typeof journal.aside !== "string" || !Array.isArray(journal.moves)) journal = null;
    } catch {
      journal = null;
    }
    journal ??= rebuildJournal(dataDir);
    if (!journal) {
      throw new Error(
        `A restore did not finish and its journal ${file} cannot be read, so it cannot be undone for sure; nothing was changed, and the Inbox does not start on part old, part restored data. ` +
          `What the restore had moved aside is in ${backupsDir(dataDir)} (the newest *-replaced folder); the backup's copy is in ${join(dataDir, ".restoring-*")}. ` +
          `To start the Inbox anyway, move ${file} out of ${dataDir}: it then starts on the data as it is now, part from before the restore and part restored, ` +
          `so restore a backup right after it starts: plannotator update --restore <backup> (plannotator update --restore with no name puts back the newest one a release wrote).`,
      );
    }
    let result: ReturnType<typeof undo>;
    try {
      result = undo(dataDir, journal, tick);
    } catch (error) {
      if (error instanceof StartLockLost) throw error;
      throw new Error(
        `A restore did not finish and undoing it failed (${message(error)}); nothing more was changed, and the Inbox does not start on part old, part restored data. ` +
          `What the restore had moved aside is in ${join(dataDir, journal.aside)}; the journal ${file} stays. ` +
          `Fix what stopped the move (the error names it: a file's permissions, or a folder on another disk) and start the Inbox again: the undo is tried again. ` +
          `Or, to start on the data as it is now (part old, part restored), move ${file} out of ${dataDir}, then restore a backup right after the Inbox starts: plannotator update --restore <backup>.`,
      );
    }
    if (result.recreated.length) {
      said = `A restore that did not finish was undone: the data is as it was before it. ${result.recreated.join(", ")} had been written again meanwhile; what was there is kept in ${result.kept}.`;
    } else {
      said = "A restore that did not finish was undone: the data is as it was before it.";
    }
    tick(true);
    renameSync(file, join(dataDir, trashSlot(dataDir)));
    clearLeftover(dataDir, join(dataDir, journal.aside), tick, left);
  }
  for (const name of existsSync(dataDir) ? readdirSync(dataDir) : []) if (name.startsWith(".restoring-")) clearLeftover(dataDir, join(dataDir, name), tick, left);
  for (const name of existsSync(backupsDir(dataDir)) ? readdirSync(backupsDir(dataDir)) : []) if (name.startsWith(".partial-")) clearLeftover(dataDir, join(backupsDir(dataDir), name), tick, left);
  return [said, ...left].filter(Boolean).join("\n") || null;
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
