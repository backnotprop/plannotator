import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** The name `listRead` gives an OpenCode list read's stdout file: `.opencode-list-<pid>-<12 hex>.tmp`. */
const LEFTOVER_NAME = /^\.opencode-list-([1-9][0-9]{0,9})-[0-9a-f]{12}\.tmp$/;
/** A read lasts at most 30 s (`OPENCODE_LIST_RUN_MS`): a file this old is no read's. */
const LEFTOVER_AGE_MS = 5 * 60_000;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Removes the list files an earlier Inbox left in `dir` when it quit or restarted during a read (or failed to remove,
 * as on Windows while a killed child still held one): only a name `listRead` makes, of another process that is not
 * running, older than 5 minutes. A link is removed itself, never followed; a folder is never removed. Every error is
 * ignored.
 */
export function sweepOpenCodeListLeftovers(
  dir: string,
  options: { now?: number; pid?: number; alive?: (pid: number) => boolean } = {},
): void {
  const now = options.now ?? Date.now();
  const self = options.pid ?? process.pid;
  const alive = options.alive ?? processAlive;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = LEFTOVER_NAME.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (pid === self) continue;
    try {
      const entry = join(dir, name);
      const stat = lstatSync(entry);
      if (stat.isDirectory()) continue;
      if (now - stat.mtimeMs < LEFTOVER_AGE_MS) continue;
      if (alive(pid)) continue;
      unlinkSync(entry);
    } catch {
      // Gone already, or not ours to remove: left as it is.
    }
  }
}
