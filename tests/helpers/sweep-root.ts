/**
 * What a sweep of a test's scratch folder may touch, worked out without
 * touching any process: which folder may be swept at all, which `ps` lines
 * run the Inbox. The sweep itself (`inboxPidsUnder`, `stopInboxesUnder`,
 * `stopInboxesUnderWhenGone`) lives in tests/helpers/inbox-process.ts.
 *
 * Node-safe (no Bun APIs): the Playwright specs load it through that helper.
 */
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { accountHome, isScratchDataDir, realDataDirs, TEST_SANDBOX_ENV } from "./real-data-dir";

/** A command line that runs the Inbox server (or its `inbox --background` starter), never `inbox mcp`. */
export const isInboxCommand = (args: string) => /(?:^|[\s/])(?:plannotator|index\.ts) inbox(?:\s|$)/.test(args) && !/ inbox mcp(?:\s|$)/.test(args);

/** The pids of the Inbox command lines in `ps -A -ww -o pid=,args=` output. */
export function inboxPidsInPs(out: string): number[] {
  const pids: number[] = [];
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match || !isInboxCommand(match[2]!)) continue;
    const pid = Number(match[1]);
    if (Number.isSafeInteger(pid) && pid > 1) pids.push(pid);
  }
  return pids;
}

/** `path` through realpath as far as it exists: a removed folder is its parent's realpath and its own name. */
function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPathOf(parent), basename(path));
  }
}

/** Compared case-insensitively where the default file system is (macOS, Windows). */
const fold = (path: string) => (process.platform === "darwin" || process.platform === "win32" ? path.toLowerCase() : path);
const within = (path: string, root: string) => path === root || path.startsWith(`${root}${sep}`);

/** The OS temp dir as the platform names it: `tmpdir()`, $TMPDIR and /tmp, each realpathed (/tmp is /private/tmp on macOS). */
function tempDirs(): string[] {
  const dirs = new Set<string>([tmpdir()]);
  const env = process.env.TMPDIR;
  if (env && isAbsolute(env)) dirs.add(env);
  if (process.platform !== "win32") dirs.add("/tmp");
  return [...dirs].map((dir) => fold(realPathOf(resolve(dir))));
}

/**
 * `root`, realpathed, when every process under it may be swept; null (find nothing, stop nothing) unless it is
 * an absolute path strictly inside the OS temp dir, a scratch folder, and holds none of: the temp dir itself, the
 * test sandbox marker, this process's working directory, a real data dir or the account's home. Anything else
 * could be wider than the one test folder it was meant to be.
 */
export function sweepableRoot(root: string): string | null {
  // A line break would split it into two roots on the sweeper's pipe.
  if (typeof root !== "string" || root === "" || root.trim() !== root || /[\0\r\n]/.test(root) || !isAbsolute(root)) return null;
  if (!isScratchDataDir(root)) return null;
  const real = realPathOf(resolve(root));
  const folded = fold(real);
  const temps = tempDirs();
  if (!temps.some((temp) => folded.startsWith(`${temp}${sep}`))) return null;
  const holds = (path: string | null | undefined) => !!path && isAbsolute(path) && within(fold(realPathOf(resolve(path))), folded);
  if (temps.some((temp) => within(temp, folded))) return null;
  if (holds(process.env[TEST_SANDBOX_ENV]?.trim())) return null;
  if (holds(process.cwd())) return null;
  if (holds(accountHome()) || realDataDirs().some(holds)) return null;
  return real;
}
