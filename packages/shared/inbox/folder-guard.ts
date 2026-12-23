/**
 * The Inbox's main thread never waits on a folder that can ask or hang: one macOS asks about (Documents, iCloud
 * Drive…), or another disk. On macOS Bun's `realpath` opens what it resolves, so even finding a path's real place can
 * raise the dialog. The Inbox registers a guard (packages/server/inbox-folder-gate.ts), which reads such a folder in a
 * child process first; until that read answered, these calls throw `EPERM` instead of touching it. With no guard (every
 * other server) they are node's own.
 */
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";

/** `call`: the person or an agent asked for it now. `background`: nobody did, so only a folder that said yes before. */
export type FolderAsk = "call" | "background";

export interface FolderGuard {
  /** `path` leads into a guarded folder this process may not read. Opens nothing. */
  closed(path: string): boolean;
  /** Reads the guarded folders `paths` lead into, in a child, within a time limit: whether all of them may be read now. */
  ask(paths: readonly string[], why: FolderAsk): Promise<boolean>;
  /** Runs `fn` as a named section of the loop watch. */
  timed<T>(name: string, fn: () => T): T;
}

const guards = new Set<FolderGuard>();

export function addFolderGuard(guard: FolderGuard): () => void {
  guards.add(guard);
  return () => void guards.delete(guard);
}

export function folderClosed(path: string): boolean {
  for (const guard of guards) if (guard.closed(path)) return true;
  return false;
}

/** Call before reading `paths` (absolute ones; others are skipped). False: at least one may not be read now. */
export async function askFolders(paths: readonly (string | null | undefined)[], why: FolderAsk = "call"): Promise<boolean> {
  if (guards.size === 0) return true;
  const named = paths.filter((path): path is string => typeof path === "string" && path !== "" && !path.includes("\0"));
  const answers = await Promise.all([...guards].map((guard) => guard.ask(named, why)));
  return answers.every(Boolean);
}

function refuseClosed(path: string): void {
  if (guards.size > 0 && folderClosed(path)) throw Object.assign(new Error(`EPERM: operation not permitted, '${path}'`), { code: "EPERM" });
}

/** Node's file calls behind the guard; `name` is the part of the code they belong to (`folder:<name>` in the loop watch). */
export function guardedFs(name: string) {
  const run = <T>(path: string, fn: () => T): T => {
    refuseClosed(path);
    const guard = guards.values().next().value;
    return guard ? guard.timed(`folder:${name}`, fn) : fn();
  };
  return {
    realpathSync: (path: string): string => run(path, () => fs.realpathSync(path)),
    readFileSync: ((path: string, options?: BufferEncoding) => run(path, () => (options ? fs.readFileSync(path, options) : fs.readFileSync(path)))) as {
      (path: string): Buffer;
      (path: string, encoding: BufferEncoding): string;
    },
    openSync: (path: string, flags: string | number): number => run(path, () => fs.openSync(path, flags)),
    readdirSync: (path: string): fs.Dirent[] => run(path, () => fs.readdirSync(path, { withFileTypes: true })),
    realpath: async (path: string): Promise<string> => {
      refuseClosed(path);
      return fsp.realpath(path);
    },
  };
}
