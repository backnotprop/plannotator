/**
 * Signalling an Inbox from a test, only once it is proven to be the Inbox that
 * test started. Every test and spec that stops, kills, pauses or resumes an
 * Inbox goes through here; `tests/never-touch-the-real-inbox.test.ts` fails on
 * a raw `process.kill(<registry pid>, <signal>)` anywhere else.
 *
 * A pid read from an `inbox/inbox.json` proves nothing: the file can outlive
 * its Inbox, the pid can be reused, and a test that read the wrong folder (or
 * ran without its data-dir sandbox) would name the person's own Inbox. So an
 * entry `{ pid, port, serverSession }` is proven for `root` when:
 *
 *  - `root` is a scratch folder (inside the OS temp dir or the test sandbox;
 *    never the person's data dir, default or relocated);
 *  - the process is alive and its command line runs the Inbox
 *    (`.../plannotator inbox ...` or `... index.ts inbox ...`, never
 *    `inbox mcp`);
 *  - `GET http://127.0.0.1:<port>/api/inbox/health` answers that entry's pid
 *    AND serverSession, or nothing answers on the port (stopped with SIGSTOP,
 *    still starting, or shutting down); and
 *  - its working directory is inside `root` (a detached Inbox runs in
 *    `<data dir>/inbox`). This must be readable when nothing answers; when
 *    health answered it is checked whenever `/proc` or `lsof` can read it.
 *
 * Anything else (a reused pid, another Inbox, the person's own) is never
 * signalled. Node-safe (no Bun APIs): the Playwright specs use it too.
 */
import "../setup/sandbox-data-dir";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { accountHome, isScratchDataDir } from "./real-data-dir";
import { inboxPidsInPs, isInboxCommand, sweepableRoot } from "./sweep-root";

/**
 * Throw unless `home` is a scratch folder, before a spec's agent starts an Inbox
 * with it. An env with no HOME, or an empty one, is the real home too. The servers
 * refuse this themselves only under PLANNOTATOR_TEST_SANDBOX (test-home-guard.ts),
 * and many specs' envs do not set it. Returns `home`.
 */
export function refuseRealHome(home: string | undefined, what: string): string {
  const value = home?.trim();
  if (!value || !isScratchDataDir(value) || resolve(value) === accountHome()) {
    throw new Error(`${what}: HOME must be a scratch folder, got ${value || "none (os.homedir() falls back to the account's home)"}`);
  }
  return value;
}

/** What an Inbox wrote about itself: enough to recognise it again. */
export interface InboxEntry {
  pid: number;
  port: number;
  serverSession: string;
}

/** The entry an `inbox.json` holds, or null when it is missing or malformed. */
export function readInboxEntry(file: string): InboxEntry | null {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Partial<InboxEntry>;
    if (typeof value.pid !== "number" || !Number.isSafeInteger(value.pid) || value.pid <= 1) return null;
    if (typeof value.port !== "number" || typeof value.serverSession !== "string") return null;
    return { pid: value.pid, port: value.port, serverSession: value.serverSession };
  } catch {
    return null;
  }
}

/** The entry in `<dataDir>/inbox/inbox.json`. Refuses the real data directory outright. */
export function inboxEntryOf(dataDir: string): InboxEntry | null {
  if (!isScratchDataDir(dataDir)) throw new Error(`refusing to read ${dataDir}: not a scratch data dir (it may be a real Inbox)`);
  return readInboxEntry(join(dataDir, "inbox", "inbox.json"));
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The command line runs the Inbox server, never `inbox mcp`. `-ww`: without it BSD ps cuts the line at the
 * terminal's width (or 79 columns with none), and a long path to the binary would never match.
 */
function runsInbox(pid: number): boolean {
  return isInboxCommand(spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" }).stdout ?? "");
}

/** What the port says: the Inbox's own health answer, nothing (refused or no answer), or something else. */
async function health(port: number): Promise<{ pid: number; serverSession: string } | "nothing" | "other"> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/inbox/health`, { signal: AbortSignal.timeout(2000) });
    const body = (await response.json()) as { pid?: unknown; serverSession?: unknown };
    return typeof body.pid === "number" && typeof body.serverSession === "string" ? { pid: body.pid, serverSession: body.serverSession } : "other";
  } catch (error) {
    // A refused connection or a timeout is "nothing answers"; a page that is not JSON is someone else.
    return error instanceof SyntaxError ? "other" : "nothing";
  }
}

/** The process's working directory: /proc on Linux, `lsof` elsewhere; null when neither says. */
function cwdOf(pid: number): string | null {
  try {
    return readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/, "");
  } catch {
    // Not Linux, or gone.
  }
  const out = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" }).stdout ?? "";
  const line = out.split("\n").find((l) => l.startsWith("n"));
  return line ? line.slice(1).replace(/ \(deleted\)$/, "") : null;
}

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

const inside = (path: string, root: string) => path === root || path.startsWith(`${root}${sep}`);

/** This entry's process is the Inbox the scratch folder `root` started (see the header). */
export async function provenInbox(entry: InboxEntry, root: string): Promise<boolean> {
  // The test's own folder: a scratch folder, never the person's data dir or a folder holding it.
  if (!isScratchDataDir(root)) return false;
  if (entry.pid === process.pid || !isAlive(entry.pid) || !runsInbox(entry.pid)) return false;
  const answer = await health(entry.port);
  if (answer === "other") return false;
  if (answer !== "nothing" && (answer.pid !== entry.pid || answer.serverSession !== entry.serverSession)) return false;
  // Its working directory, whenever it can be read, must be inside the test's folder; with nothing
  // answering on the port it is the only evidence left, so it must be readable then.
  const cwd = cwdOf(entry.pid);
  if (cwd === null) return answer !== "nothing";
  const realRoot = realOrResolved(root);
  return inside(cwd, realRoot) || inside(realOrResolved(cwd), realRoot);
}

/**
 * Send `signal` to the entry's Inbox when it is proven for `root`. Returns
 * whether it was sent; a process that is already gone, or cannot be proven,
 * is left alone.
 */
export async function signalProvenInbox(entry: InboxEntry | null, root: string, signal: NodeJS.Signals): Promise<boolean> {
  if (!entry || !(await provenInbox(entry, root))) return false;
  try {
    process.kill(entry.pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Like `signalProvenInbox`, but a test that means to signal its own Inbox fails when it cannot. */
export async function mustSignalInbox(entry: InboxEntry | null, root: string, signal: NodeJS.Signals): Promise<InboxEntry> {
  if (!entry) throw new Error(`no Inbox entry to ${signal}`);
  if (!(await signalProvenInbox(entry, root, signal))) {
    throw new Error(`pid ${entry.pid} is not provably the Inbox started under ${root}; not sending ${signal}`);
  }
  return entry;
}

export async function waitGone(pids: number[], ms: number): Promise<number[]> {
  const deadline = Date.now() + ms;
  let left = pids.filter(isAlive);
  while (left.length > 0 && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 100));
    left = left.filter(isAlive);
  }
  return left;
}

/**
 * Stop every proven Inbox among `targets`: SIGTERM (the clean stop takes a
 * tailnet mapping down), then SIGKILL what is still the same proven process
 * after `graceMs`. Signal `SIGKILL` straight away with `{ signal: "SIGKILL" }`.
 */
export async function stopProvenInboxes(
  targets: readonly { entry: InboxEntry; root: string }[],
  options: { graceMs?: number; signal?: "SIGTERM" | "SIGKILL" } = {},
): Promise<void> {
  const proven = new Map<number, { entry: InboxEntry; root: string }>();
  for (const target of targets) {
    if (!proven.has(target.entry.pid) && (await provenInbox(target.entry, target.root))) proven.set(target.entry.pid, target);
  }
  const pids = [...proven.keys()];
  const first = options.signal ?? "SIGTERM";
  for (const pid of pids) {
    try {
      process.kill(pid, first);
    } catch {
      // Already gone.
    }
  }
  if (first === "SIGTERM") {
    for (const pid of await waitGone(pids, options.graceMs ?? 5_000)) {
      // Proven again, so a pid reused meanwhile is never killed.
      const { entry, root } = proven.get(pid)!;
      if (!(await provenInbox(entry, root))) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone meanwhile.
      }
    }
  }
  await waitGone(pids, 2_000);
}

/** `pid` runs the Inbox (or its starter) with its working directory inside `realRoot`; false when either is unreadable. */
function runsInboxUnder(pid: number, realRoot: string): boolean {
  if (pid <= 1 || pid === process.pid || !runsInbox(pid)) return false;
  const cwd = cwdOf(pid);
  return cwd !== null && (inside(cwd, realRoot) || inside(realOrResolved(cwd), realRoot));
}

/**
 * Every process that runs the Inbox, or its `inbox --background` starter, with its working directory inside the
 * scratch folder `root`, whether or not a registry names it: one a start under test made after the last registry
 * read, or one a replaced registry no longer names. The working directory is the proof `provenInbox` asks for when
 * nothing answers: a detached Inbox runs in `<data dir>/inbox`, a starter where the test ran it. A `root` that
 * `sweepableRoot` (tests/helpers/sweep-root.ts) refuses finds nothing.
 */
export function inboxPidsUnder(root: string): number[] {
  const realRoot = sweepableRoot(root);
  if (realRoot === null || process.platform === "win32") return [];
  const out = spawnSync("ps", ["-A", "-ww", "-o", "pid=,args="], { encoding: "utf8" }).stdout ?? "";
  return inboxPidsInPs(out).filter((pid) => runsInboxUnder(pid, realRoot));
}

/**
 * SIGKILL every Inbox (and starter) running under the scratch folder `root` (`inboxPidsUnder`), proven again just
 * before each signal, until none is left or `ms` has passed. Returns the pids signalled.
 */
export async function stopInboxesUnder(root: string, ms = 5_000): Promise<number[]> {
  const realRoot = sweepableRoot(root);
  if (realRoot === null) return [];
  const deadline = Date.now() + ms;
  const stopped: number[] = [];
  for (;;) {
    const pids = inboxPidsUnder(root);
    if (pids.length === 0 || Date.now() > deadline) return stopped;
    for (const pid of pids) {
      if (!runsInboxUnder(pid, realRoot)) continue;
      try {
        process.kill(pid, "SIGKILL");
        stopped.push(pid);
      } catch {
        // Gone meanwhile.
      }
    }
    await waitGone(pids, 2_000);
  }
}

let sweeper: ChildProcess | null = null;

/**
 * Have every Inbox still running under the scratch folder `root` stopped once this test process is gone, also when
 * no afterEach or afterAll runs (the runner ended by Ctrl-C or a time limit): a detached Inbox has its own session,
 * so it outlives the runner, and its folder stays, so its own data-gone exit never comes. One sweeper per test
 * process (tests/helpers/inbox-sweep.ts, in its own session) reads the roots on a pipe and, when the pipe ends or
 * this process is gone, runs `stopInboxesUnder` on each.
 *
 * Under Bun only: the sweeper is TypeScript run by this same Bun (`process.execPath`). Under node (the Playwright
 * specs) no runtime here can run it, so nothing is started and nothing is swept; those specs stop their Inboxes in
 * their own teardown. Nothing on Windows either (no `ps` to find them by).
 */
export function stopInboxesUnderWhenGone(root: string): void {
  if (sweepableRoot(root) === null) throw new Error(`refusing to sweep ${root}: not one scratch folder strictly inside the OS temp dir`);
  if (process.platform === "win32" || !process.versions.bun) return;
  if (!sweeper || sweeper.exitCode !== null || sweeper.signalCode !== null) {
    // Its working directory is "/", which no scratch folder holds, so its own refusals never see this test's.
    sweeper = spawn(process.execPath, [join(__dirname, "inbox-sweep.ts"), String(process.pid)], {
      cwd: "/",
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    sweeper.stdin!.on("error", () => {});
    // Neither the child nor its pipe holds this process open (Bun's pipe has no unref; `unref()` alone lets Bun exit).
    sweeper.unref();
    (sweeper.stdin as unknown as { unref?: () => void }).unref?.();
  }
  sweeper.stdin!.write(`${root}\n`);
}
