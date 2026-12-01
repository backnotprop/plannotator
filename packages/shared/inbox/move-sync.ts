/**
 * Multiple Inboxes, the move only (move.ts): what a journal line vouches for is forced to disk before the line is
 * written, and the line before the next stage starts, so a power cut keeps the order the journal says. Each file's
 * bytes are flushed, then each folder (a rename or a new file is an entry in its folder). Everyday writes never call
 * this: with one Inbox nothing here runs.
 */
import { closeSync, fsyncSync, openSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { INBOX_PROJECTS_DIR } from "./schema";

/** Tests: told each path as it is flushed, and each journal line before it is written. */
export const inboxMoveSyncSeam: { seen: ((event: "sync" | "journal", path: string) => void) | null } = { seen: null };

/** Flush one file or folder. A path that is not there is skipped; a folder that cannot be opened (Windows) too. */
function flush(path: string, folder: boolean): void {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (error) {
    if (folder || (error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw error;
  }
  try {
    fsyncSync(fd);
  } catch (error) {
    if (!folder) throw error;
  } finally {
    closeSync(fd);
  }
  inboxMoveSyncSeam.seen?.("sync", path);
}

/** Flush files `files`, then folders `folders` (each once). */
export function syncInboxPaths(files: Iterable<string>, folders: Iterable<string>): void {
  for (const file of new Set(files)) flush(file, false);
  for (const folder of new Set(folders)) flush(folder, true);
}

function filesIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isFile() ? [join(dir, entry.name)] : []));
  } catch {
    return [];
  }
}

/**
 * What a move writes in a store's folder: its own files (the routines' file, the side files, the seq floor), the
 * folders of projects `keys` and their files, and the folder itself in its parent (a store made by this move).
 */
export function syncInboxStore(dir: string, keys: Iterable<string>): void {
  const projects = [...new Set(keys)].map((key) => join(dir, INBOX_PROJECTS_DIR, key));
  syncInboxPaths([...filesIn(dir), ...projects.flatMap(filesIn)], [...projects, join(dir, INBOX_PROJECTS_DIR), dir, dirname(dir)]);
}

/** What a move copied into a store's folder for thread `threadId`: blobs by sha, upload folders by id, its drafts. */
export function syncInboxSentFiles(dir: string, threadId: string, blobs: Iterable<string>, uploads: Iterable<string>): void {
  const folders = [...uploads].map((id) => join(dir, "uploads", id));
  const drafts = [join(dir, "reply-drafts", `${threadId}.json`), ...filesIn(join(dir, "comment-drafts")).filter((file) => basename(file).startsWith(`${threadId}-`))];
  syncInboxPaths([...[...blobs].map((sha) => join(dir, "blobs", sha)), ...folders.flatMap(filesIn), ...drafts], [...folders, join(dir, "blobs"), join(dir, "uploads"), join(dir, "reply-drafts"), join(dir, "comment-drafts"), dir]);
}
