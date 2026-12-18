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
 * so the Inbox never starts on half old, half restored data.
 */
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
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
/** Called for every file copied and before every rename: keeps the start lock fresh (and lets a test stop the work there). */
export type Tick = () => void;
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

/** Copy the `BACKED_UP` entries of `from` into the new folder `to`. Removes `to` and throws on a failure. */
function copyDataInto(from: string, to: string, copyFile: CopyFile, tick: Tick): void {
  mkdirSync(to, { mode: 0o700 });
  try {
    for (const name of BACKED_UP) if (existsSync(join(from, name)) || isLink(join(from, name))) copyTree(join(from, name), join(to, name), name, copyFile, tick);
  } catch (error) {
    rmSync(to, { recursive: true, force: true });
    throw error;
  }
}

/** Never the newest backup a release wrote; of the rest, the newest CANDIDATE_BACKUPS_KEPT of each kind stay. */
function prune(dataDir: string): void {
  const all = listBackups(dataDir);
  const keep = new Set(all.filter((b) => !b.replaced).slice(-CANDIDATE_BACKUPS_KEPT).map((b) => b.name));
  for (const b of all.filter((x) => x.replaced).slice(-CANDIDATE_BACKUPS_KEPT)) keep.add(b.name);
  const release = defaultBackup(dataDir);
  if (release) keep.add(release.name);
  for (const b of all) if (!keep.has(b.name)) rmSync(join(backupsDir(dataDir), b.name), { recursive: true, force: true });
}

/**
 * Copy the Inbox's data into a new backup named for the version that wrote it. A copy that fails partway leaves no
 * backup behind and the data untouched (it is only read), and throws.
 */
export function backupData(dataDir: string, version: string, now: number, copyFile: CopyFile = cloneFile, tick: Tick = noTick): { name: string; path: string } {
  mkdirSync(backupsDir(dataDir), { recursive: true, mode: 0o700 });
  const name = `${stampOf(now)}-${version}`;
  const partial = join(backupsDir(dataDir), `.partial-${name}`);
  copyDataInto(dataDir, partial, copyFile, tick);
  renameSync(partial, join(backupsDir(dataDir), name));
  prune(dataDir);
  return { name, path: join(backupsDir(dataDir), name) };
}

interface Journal {
  pid: number;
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
  copyDataInto(source, stage, copyFile, tick);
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
  for (const name of new Set([...names("inbox"), ...names(join(stageName, "inbox"))])) {
    if (skipped(`inbox/${name}`)) continue;
    if (present(join("inbox", name))) moves.push([join("inbox", name), join(asideRel, "inbox", name)]);
    if (present(join(stageName, "inbox", name))) moves.push([join(stageName, "inbox", name), join("inbox", name)]);
  }
  writeJournal(dataDir, { pid: process.pid, stage: stageName, aside: asideRel, moves });
  let done = 0;
  try {
    for (const [from, to] of moves) {
      tick();
      renameSync(at(from), at(to));
      done++;
    }
  } catch (error) {
    for (const [from, to] of moves.slice(0, done).reverse()) {
      try {
        renameSync(at(to), at(from));
      } catch {
        // Left as it is, with the journal: the next start finishes undoing it.
        throw error;
      }
    }
    rmSync(at(asideRel), { recursive: true, force: true });
    rmSync(stage, { recursive: true, force: true });
    rmSync(at(RESTORE_JOURNAL), { force: true });
    throw error;
  }
  rmSync(at(RESTORE_JOURNAL), { force: true });
  rmSync(stage, { recursive: true, force: true });
  prune(dataDir);
  return { aside: asideName };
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
 * Before an Inbox starts (and at the start of a channel command), under the start lock: a restore that was killed
 * partway is undone, so the data is all as it was before that restore, and the leftovers of a killed backup or
 * restore (`backups/.partial-*`, `.restoring-*`) are removed. Answers what it did for the person, `running` when the
 * restore's own process still runs (never touched), null when there was nothing to do. Throws when an undo fails:
 * the journal stays and the Inbox must not start.
 */
export function settleUnfinishedRestore(dataDir: string): "running" | string | null {
  const file = join(dataDir, RESTORE_JOURNAL);
  let said: string | null = null;
  if (existsSync(file)) {
    let journal: Journal | null = null;
    try {
      journal = JSON.parse(readFileSync(file, "utf8")) as Journal;
    } catch {
      // Torn before its rename into place cannot happen (it is renamed whole); unreadable means it holds nothing.
    }
    if (journal && journal.pid !== process.pid && isPidAlive(journal.pid)) return "running";
    if (journal) {
      const at = (rel: string) => join(dataDir, rel);
      const present = (rel: string) => existsSync(at(rel)) || isLink(at(rel));
      for (const [from, to] of [...journal.moves].reverse()) if (present(to) && !present(from)) renameSync(at(to), at(from));
      rmSync(at(journal.aside), { recursive: true, force: true });
    }
    rmSync(file, { force: true });
    said = "A restore that did not finish was undone: the data is as it was before it.";
  }
  for (const name of existsSync(dataDir) ? readdirSync(dataDir) : []) if (name.startsWith(".restoring-")) rmSync(join(dataDir, name), { recursive: true, force: true });
  for (const name of existsSync(backupsDir(dataDir)) ? readdirSync(backupsDir(dataDir)) : []) if (name.startsWith(".partial-")) rmSync(join(backupsDir(dataDir), name), { recursive: true, force: true });
  return said;
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
