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
 * undone restore's copy) is moved into `.trash/<pid>` with one rename, and `emptyTrash` deletes it after the start
 * lock is released (a leftover trash folder goes at the next channel command). A restored store carries on its
 * seq from the highest one the store it replaced handed out (`inbox/seq.json`), so a reader's cursor is never ahead.
 */
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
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
      return m ? [{ name, version: m[1]!, replaced: !!m[2] }] : [];
    });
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
let trashed = 0;

/** Move `path` into this process's trash folder with one rename (no-op when it is gone). Deleted by `emptyTrash`. */
export function toTrash(dataDir: string, path: string, tick: Tick = noTick): void {
  if (!existsSync(path) && !isLink(path)) return;
  const mine = join(dataDir, TRASH_DIR, String(process.pid));
  mkdirSync(mine, { recursive: true, mode: 0o700 });
  tick(true);
  renameSync(path, join(mine, `${trashed++}-${basename(path)}`));
}

/** Delete this process's trash and any a gone process left. Run with no lock held: it may take long. */
export function emptyTrash(dataDir: string): void {
  const root = join(dataDir, TRASH_DIR);
  for (const name of existsSync(root) ? readdirSync(root) : []) {
    const pid = Number(name);
    if (pid !== process.pid && Number.isSafeInteger(pid) && pid > 0 && isPidAlive(pid)) continue;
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

/** Copy the `BACKED_UP` entries of `from` into the new folder `to`. Trashes `to` and throws on a failure. */
function copyDataInto(dataDir: string, from: string, to: string, copyFile: CopyFile, tick: Tick): void {
  mkdirSync(to, { mode: 0o700 });
  try {
    for (const name of BACKED_UP) if (existsSync(join(from, name)) || isLink(join(from, name))) copyTree(join(from, name), join(to, name), name, copyFile, tick);
  } catch (error) {
    toTrash(dataDir, to, tick);
    throw error;
  }
}

/** Never the newest backup a release wrote; of the rest, the newest CANDIDATE_BACKUPS_KEPT of each kind stay. */
function prune(dataDir: string, tick: Tick): void {
  const all = listBackups(dataDir);
  const keep = new Set(all.filter((b) => !b.replaced).slice(-CANDIDATE_BACKUPS_KEPT).map((b) => b.name));
  for (const b of all.filter((x) => x.replaced).slice(-CANDIDATE_BACKUPS_KEPT)) keep.add(b.name);
  const release = defaultBackup(dataDir);
  if (release) keep.add(release.name);
  for (const b of all) if (!keep.has(b.name)) toTrash(dataDir, join(backupsDir(dataDir), b.name), tick);
}

/** The highest seq in the JSONL store under `inboxPath` (its seq.json and the last lines of each file), or 0. */
export function highestSeq(inboxPath: string): number {
  let high = 0;
  const take = (text: string) => {
    for (const m of text.matchAll(/"seq":\s*(\d+)/g)) high = Math.max(high, Number(m[1]));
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
      else if (e.isFile() && (e.name.endsWith(".jsonl") || e.name === "seq.json")) take(tail(p));
    }
  };
  walk(join(inboxPath, "projects"));
  for (const name of existsSync(inboxPath) ? readdirSync(inboxPath) : []) if (name.endsWith(".jsonl") || name === "seq.json") take(tail(join(inboxPath, name)));
  return high;
}

/** A file's last 256 KiB (lines are appended in seq order, so its highest seq is in its last whole lines). */
function tail(file: string): string {
  try {
    const size = statSync(file).size;
    const length = Math.min(size, 256 * 1024);
    const fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(length);
      readSync(fd, buf, 0, length, size - length);
      return buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

/**
 * Copy the Inbox's data into a new backup named for the version that wrote it. A copy that fails partway leaves no
 * backup behind and the data untouched (it is only read), and throws.
 */
export function backupData(dataDir: string, version: string, now: number, copyFile: CopyFile = cloneFile, tick: Tick = noTick): { name: string; path: string } {
  mkdirSync(backupsDir(dataDir), { recursive: true, mode: 0o700 });
  const name = `${stampOf(now)}-${version}`;
  const partial = join(backupsDir(dataDir), `.partial-${name}`);
  copyDataInto(dataDir, dataDir, partial, copyFile, tick);
  tick(true);
  renameSync(partial, join(backupsDir(dataDir), name));
  prune(dataDir, tick);
  return { name, path: join(backupsDir(dataDir), name) };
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
 * rename puts back what was moved, and throws.
 */
export function restoreData(dataDir: string, backup: string, currentVersion: string, now: number, copyFile: CopyFile = cloneFile, tick: Tick = noTick): { aside: string } {
  const source = join(backupsDir(dataDir), backup);
  if (!statSync(source).isDirectory()) throw new Error(`${backup} is not a backup`);
  const stageName = `.restoring-${stampOf(now)}`;
  const stage = join(dataDir, stageName);
  copyDataInto(dataDir, source, stage, copyFile, tick);
  // The restored store carries on from the highest seq ever handed out: no reader's cursor is ahead of it.
  if (existsSync(join(stage, "inbox"))) {
    const floor = Math.max(highestSeq(join(dataDir, "inbox")), highestSeq(join(stage, "inbox")));
    if (floor > 0) writeFileSync(join(stage, "inbox", "seq.json"), `${JSON.stringify({ seq: floor })}\n`, { mode: 0o600 });
  }
  const asideName = `${stampOf(now)}-${currentVersion}-replaced`;
  const asideRel = join("backups", asideName);
  mkdirSync(join(dataDir, asideRel, "inbox"), { recursive: true, mode: 0o700 });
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
  writeJournal(dataDir, journal);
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
  toTrash(dataDir, stage, tick);
  prune(dataDir, tick);
  return { aside: asideName };
}

/** Thrown by a tick before a rename when another start took the start lock: nothing more may change. */
export class StartLockLost extends Error {}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A new name in this process's trash folder, for a finished journal (one rename, deleted with the trash). */
function trashSlot(dataDir: string): string {
  const mine = join(TRASH_DIR, String(process.pid));
  mkdirSync(join(dataDir, mine), { recursive: true, mode: 0o700 });
  return join(mine, `${trashed++}-${RESTORE_JOURNAL}`);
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
  const asides = listBackups(dataDir).filter((b) => b.replaced && b.name.startsWith(`${stamp}-`));
  if (asides.length !== 1) return null;
  const stage = stages[0]!;
  const aside = join("backups", asides[0]!.name);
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
  const kept = join("backups", `recreated-${journal.stage.slice(".restoring-".length) || stampOf(Date.now())}`);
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
        `A restore did not finish and its journal ${file} cannot be read, so it cannot be undone for sure; nothing was changed. ` +
          `What it had moved aside is in ${backupsDir(dataDir)} (the newest *-replaced folder), the backup's copy in ${join(dataDir, ".restoring-*")}. ` +
          `To start the Inbox on the data as it is now, move ${file} out of ${dataDir}.`,
      );
    }
    let result: ReturnType<typeof undo>;
    try {
      result = undo(dataDir, journal, tick);
    } catch (error) {
      if (error instanceof StartLockLost) throw error;
      throw new Error(
        `A restore did not finish and undoing it failed (${message(error)}); nothing more was changed. ` +
          `What it had moved aside is in ${join(dataDir, journal.aside)}. The journal ${file} stays, so the next start tries again.`,
      );
    }
    if (result.recreated.length) {
      said = `A restore that did not finish was undone: the data is as it was before it. ${result.recreated.join(", ")} had been written again meanwhile; what was there is kept in ${result.kept}.`;
    } else {
      said = "A restore that did not finish was undone: the data is as it was before it.";
    }
    tick(true);
    renameSync(file, join(dataDir, trashSlot(dataDir)));
    toTrash(dataDir, join(dataDir, journal.aside), tick);
  }
  for (const name of existsSync(dataDir) ? readdirSync(dataDir) : []) if (name.startsWith(".restoring-")) toTrash(dataDir, join(dataDir, name), tick);
  for (const name of existsSync(backupsDir(dataDir)) ? readdirSync(backupsDir(dataDir)) : []) if (name.startsWith(".partial-")) toTrash(dataDir, join(backupsDir(dataDir), name), tick);
  return said;
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
