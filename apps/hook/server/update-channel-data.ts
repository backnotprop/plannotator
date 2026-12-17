/**
 * The data side of the candidate channel (update-channel.ts): backups of the data folder and putting one back.
 * Both run only while the Inbox is stopped and its start lock is held (`whileInboxStopped`).
 *
 * A backup is everything in the data folder a candidate can change, which is all of it, except the backups
 * themselves, the Inbox's run record and start lock (facts about one run, never data) and lock and log files.
 * Symlinks are copied as symlinks, modes are kept, files are clones where the disk can (APFS), so a backup costs
 * almost no space until files change. Its name is `<time>-<version that wrote the data>`.
 */
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { normalizeStableVersion } from "@plannotator/shared/update-check";

/** How many backups are kept besides the newest one a release wrote, which is never pruned. */
export const CANDIDATE_BACKUPS_KEPT = 3;
/** Never copied and never put back: per run facts, locks and logs. Paths relative to the data folder. */
const SKIPPED = new Set(["backups", "inbox/inbox.json", "inbox/start.lock", "inbox/inbox.log", "update.lock", "ping.lock", "update.log", "update.log.1"]);
const skipped = (rel: string) => SKIPPED.has(rel) || /(^|\/)\.(partial|restoring)-/.test(rel);

export type CopyFile = (from: string, to: string) => void;
export const cloneFile: CopyFile = (from, to) => copyFileSync(from, to, constants.COPYFILE_FICLONE);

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

function copyTree(from: string, to: string, rel: string, copyFile: CopyFile): number {
  const st = lstatSync(from);
  if (st.isSymbolicLink()) {
    symlinkSync(readlinkSync(from), to);
    return 0;
  }
  if (st.isDirectory()) {
    mkdirSync(to, { mode: 0o700 });
    let bytes = 0;
    for (const name of readdirSync(from)) if (!skipped(`${rel}/${name}`)) bytes += copyTree(join(from, name), join(to, name), `${rel}/${name}`, copyFile);
    chmodSync(to, st.mode & 0o7777);
    return bytes;
  }
  if (!st.isFile()) return 0; // a socket or a pipe is not data
  copyFile(from, to);
  chmodSync(to, st.mode & 0o7777);
  return st.size;
}

/** Copy every top-level entry of `from` (data folder layout) into the new folder `to`. Removes `to` and throws on a failure. */
function copyDataInto(from: string, to: string, copyFile: CopyFile): number {
  mkdirSync(to, { mode: 0o700 });
  try {
    let bytes = 0;
    for (const name of readdirSync(from)) if (!skipped(name)) bytes += copyTree(join(from, name), join(to, name), name, copyFile);
    return bytes;
  } catch (error) {
    rmSync(to, { recursive: true, force: true });
    throw error;
  }
}

/** Never the newest backup a release wrote; of the rest, the newest CANDIDATE_BACKUPS_KEPT stay. */
function prune(dataDir: string): void {
  const all = listBackups(dataDir);
  const keep = new Set(all.slice(-CANDIDATE_BACKUPS_KEPT).map((b) => b.name));
  const release = defaultBackup(dataDir);
  if (release) keep.add(release.name);
  for (const b of all) if (!keep.has(b.name)) rmSync(join(backupsDir(dataDir), b.name), { recursive: true, force: true });
}

/**
 * Copy the data folder into a new backup named for the version that wrote it. A copy that fails partway leaves no
 * backup behind and the data untouched (it is only read), and throws.
 */
export function backupData(dataDir: string, version: string, now: number, copyFile: CopyFile = cloneFile): { name: string; path: string; bytes: number } {
  mkdirSync(backupsDir(dataDir), { recursive: true, mode: 0o700 });
  const name = `${stampOf(now)}-${version}`;
  const partial = join(backupsDir(dataDir), `.partial-${name}`);
  const bytes = copyDataInto(dataDir, partial, copyFile);
  renameSync(partial, join(backupsDir(dataDir), name));
  prune(dataDir);
  return { name, path: join(backupsDir(dataDir), name), bytes };
}

/**
 * Put a backup's data back. It is first copied whole into a sibling folder; then each entry is swapped in by two
 * renames (the current one into a new backup `<time>-<current version>-replaced`, the copy into its place), and
 * inside `inbox/` entry by entry, so the start lock and the run record never move. An entry the backup does not
 * have is moved aside too, so the data is as the backup holds it. A failed rename puts back what it moved, and throws.
 */
export function restoreData(dataDir: string, backup: string, currentVersion: string, now: number, copyFile: CopyFile = cloneFile): { aside: string } {
  const source = join(backupsDir(dataDir), backup);
  if (!statSync(source).isDirectory()) throw new Error(`${backup} is not a backup`);
  const stage = join(dataDir, `.restoring-${stampOf(now)}`);
  copyDataInto(source, stage, copyFile);
  const asideName = `${stampOf(now)}-${currentVersion}-replaced`;
  const aside = join(backupsDir(dataDir), asideName);
  mkdirSync(join(aside, "inbox"), { recursive: true, mode: 0o700 });
  const moved: [string, string][] = [];
  const move = (from: string, to: string) => {
    renameSync(from, to);
    moved.push([from, to]);
  };
  const names = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
  try {
    for (const name of new Set([...names(dataDir), ...names(stage)])) {
      if (skipped(name) || name === "inbox") continue;
      if (existsSync(join(dataDir, name)) || isLink(join(dataDir, name))) move(join(dataDir, name), join(aside, name));
      if (existsSync(join(stage, name)) || isLink(join(stage, name))) move(join(stage, name), join(dataDir, name));
    }
    const inbox = join(dataDir, "inbox");
    if (existsSync(join(stage, "inbox"))) mkdirSync(inbox, { recursive: true, mode: 0o700 });
    for (const name of new Set([...names(inbox), ...names(join(stage, "inbox"))])) {
      if (skipped(`inbox/${name}`)) continue;
      if (existsSync(join(inbox, name)) || isLink(join(inbox, name))) move(join(inbox, name), join(aside, "inbox", name));
      if (existsSync(join(stage, "inbox", name)) || isLink(join(stage, "inbox", name))) move(join(stage, "inbox", name), join(inbox, name));
    }
  } catch (error) {
    for (const [from, to] of moved.reverse()) {
      try {
        renameSync(to, from);
      } catch {
        // Left where it is; the person is told where both copies are.
      }
    }
    throw error;
  }
  rmSync(stage, { recursive: true, force: true });
  return { aside: asideName };
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
