/**
 * The Inbox's record files without their old versions (shared `store-log/compact.ts`), in the background. Never during
 * start: the first pass runs `FIRST_AFTER_MS` after it, then every `EVERY_MS`. One project at a time, only once the
 * store took no write for `QUIET_MS`, and only a project whose compacted files hold `MIN_BYTES` and grew by a quarter
 * since it was last tried. The copy and its check (a replay of the project before and after, both read whole) run in
 * a child of this binary at background priority, so the Inbox's memory and loop never carry them; only the swap runs
 * here, on the store's one write path, and appends whatever was written meanwhile. A file swapped is not compacted
 * again until the next start, whose first pass removes the kept originals. A try whose child is killed (for its
 * memory, which under systemd's `OOMPolicy=stop` takes the Inbox with it) is remembered across starts
 * (`UNANSWERED_FILE`), so it is not made again and again at the same size. The child is whatever binary is installed
 * now: after an update it is a newer one, whose copies this Inbox does not take until it restarts.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setPriority, constants as osConstants } from "node:os";
import { childEnv } from "@plannotator/shared/child-env";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { compactProject, dropCopies, type InboxCompactJob, type InboxCompactResult } from "@plannotator/shared/inbox/store-log/compact";
import { updatePrepareInvocation } from "./auto-update";
import { INBOX_HELPER_ENV } from "./inbox-index";
import { atBackgroundPriority } from "./update-stage";

/** The internal subcommand the child runs (apps/hook/server/index.ts). */
export const INBOX_COMPACT_COMMAND = "inbox-compact";

const FIRST_AFTER_MS = 10 * 60_000;
const EVERY_MS = 30 * 60_000;
const QUIET_MS = 30_000;
const MIN_BYTES = 1024 * 1024;
const REGROW = 1.25;

/** In the inbox folder: per project, the tries that ended with no word from the child. Written before a child starts, so a try that ends the Inbox too is in it. */
export const UNANSWERED_FILE = "compact-unanswered.json";
/** A stop of the Inbox mid-try leaves one too, so one is tried again; a child seen killed is not. */
const MOST_UNANSWERED = 2;

/** Tries at these bytes by this version; more bytes (`REGROW`) or another version start over. */
interface Unanswered {
  bytes: number;
  version: string;
  tries: number;
}

function readUnanswered(path: string): Record<string, Unanswered> {
  try {
    const read = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return read && typeof read === "object" && !Array.isArray(read) ? (read as Record<string, Unanswered>) : {};
  } catch {
    return {};
  }
}

/** The child was killed or crashed, as when memory runs out; any other failure is an ordinary error, tried again at the next start. */
export class InboxCompactDied extends Error {}

/** Signals that ask a process to stop (a shutdown, the Inbox's own stop): no sign of a cleanup too big to do. */
const STOP_SIGNALS: ReadonlySet<string> = new Set(["SIGTERM", "SIGINT", "SIGHUP"]);

export type InboxCompactRun = (job: InboxCompactJob, signal: AbortSignal) => Promise<InboxCompactResult>;

export interface InboxCompactionOptions {
  /** One project's copy and check. Default: a child of `invocation` (this binary) at background priority. */
  run?: InboxCompactRun;
  invocation?: { binary: string; entry: string };
  /** This Inbox's version: a child of another version does no work for it. Default `dev`. */
  version?: string;
  worth?: InboxCompactJob["worth"];
  firstAfterMs?: number;
  everyMs?: number;
  quietMs?: number;
  minBytes?: number;
  log?: (event: string, data: Record<string, unknown>) => void;
}

/** Start the background passes; returns the stop (a child running is killed, its copies are removed at the next start). */
export function startInboxCompaction(store: InboxStore, options: InboxCompactionOptions = {}): () => void {
  if (process.env[INBOX_HELPER_ENV]) return () => {};
  const compaction = store.logCompaction();
  if (!compaction) return () => {};
  const run = options.run ?? ((job, signal) => runInChild(job, signal, options.invocation ?? updatePrepareInvocation()));
  const version = options.version ?? "dev";
  const quietMs = options.quietMs ?? QUIET_MS;
  const minBytes = options.minBytes ?? MIN_BYTES;
  /** Per project, its compacted files' bytes when it was last tried. */
  const tried = new Map<string, number>();
  /** Files swapped since this start: each keeps one original beside it until the next. */
  const swapped = new Set<string>();
  const unansweredPath = join(store.dir, UNANSWERED_FILE);
  const unanswered = readUnanswered(unansweredPath);
  const triesAt = (key: string, bytes: number): number => {
    const had = unanswered[key];
    return had?.version === version && bytes < had.bytes * REGROW ? had.tries : 0;
  };
  const noteTries = (key: string, bytes: number, tries: number) => {
    if (tries > 0) unanswered[key] = { bytes, version, tries };
    else delete unanswered[key];
    // Removed rather than written empty, and renamed into place: a full disk neither keeps a note nor loses one.
    if (Object.keys(unanswered).length === 0) return rmSync(unansweredPath, { force: true });
    writeFileSync(`${unansweredPath}.tmp`, JSON.stringify(unanswered), { mode: 0o600 });
    renameSync(`${unansweredPath}.tmp`, unansweredPath);
  };
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first = true;
  /** The installed binary is another version than this Inbox: no more passes until a restart. */
  let skewed = false;
  const stopped = () => abort.signal.aborted || skewed;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(wait);
        abort.signal.removeEventListener("abort", done);
        resolve();
      };
      const wait = setTimeout(done, ms);
      wait.unref?.();
      abort.signal.addEventListener("abort", done, { once: true });
    });

  /** Until the store took no write for `quietMs`; false once stopped. */
  const quiet = async (): Promise<boolean> => {
    for (;;) {
      const at = store.cursor();
      await sleep(quietMs);
      if (stopped()) return false;
      if (store.cursor() === at) return true;
    }
  };

  const pass = async () => {
    const candidates = store
      .allProjects()
      .map((project) => {
        const snapshot = compaction.snapshot(project);
        const bytes = snapshot ? snapshot.files.filter((file) => snapshot.compact.includes(file.path) && !swapped.has(file.path)).reduce((sum, file) => sum + file.bytes, 0) : 0;
        return { project, bytes };
      })
      .filter(({ project, bytes }) => bytes >= minBytes && bytes >= (tried.get(project.key) ?? 0) * REGROW && triesAt(project.key, bytes) < MOST_UNANSWERED)
      .sort((a, b) => b.bytes - a.bytes);
    for (const { project, bytes } of candidates) {
      if (!(await quiet())) return;
      const snapshot = compaction.snapshot(project);
      if (!snapshot) continue;
      snapshot.compact = snapshot.compact.filter((path) => !swapped.has(path));
      tried.set(project.key, bytes);
      let result: InboxCompactResult;
      try {
        noteTries(project.key, bytes, triesAt(project.key, bytes) + 1);
        result = await run({ snapshot, now: new Date().toISOString(), pid: process.pid, version, ...(options.worth ? { worth: options.worth } : {}) }, abort.signal);
        noteTries(project.key, bytes, 0);
      } catch (error) {
        try {
          noteTries(project.key, bytes, error instanceof InboxCompactDied ? MOST_UNANSWERED : 0);
        } catch {
          // The note from before the try stays: one more try.
        }
        if (stopped()) return;
        dropCopies(snapshot, process.pid);
        options.log?.("compact_failed", { project: project.key, error: String(error).slice(0, 200) });
        continue;
      }
      if (stopped()) return;
      if (result.version !== version) {
        for (const file of result.compacted) rmSync(file.temp, { force: true });
        skewed = true;
        options.log?.("compact_skew", { version, child: result.version ?? null });
        return;
      }
      if (result.same === false) options.log?.("compact_differed", { project: project.key });
      if (result.compacted.length === 0) continue;
      try {
        // Refused: a deletion or a rewrite came in meanwhile; the next pass tries again.
        if (!compaction.swap(snapshot, result.compacted)) {
          tried.delete(project.key);
          continue;
        }
      } catch (error) {
        options.log?.("compact_failed", { project: project.key, error: String(error).slice(0, 200) });
        continue;
      }
      for (const file of result.compacted) swapped.add(file.path);
      options.log?.("compacted", {
        project: project.key,
        ms: Math.round(result.ms),
        files: result.compacted.map((file) => ({ file: file.path.split(/[\\/]/).pop(), lines: file.lines, kept: file.kept, bytes: file.bytes, kept_bytes: file.keptBytes })),
      });
    }
  };

  const tick = async () => {
    // The first pass after a start: what earlier runs left (originals kept until this start, copies never swapped).
    if (first) {
      first = false;
      try {
        const { restored, held } = compaction.dropKept();
        if (restored.length > 0 || held.length > 0) options.log?.("compact_restored", { restored, held });
      } catch {
        // Tried again at the next start.
      }
    }
    await pass().catch(() => {});
    if (stopped()) return;
    timer = setTimeout(tick, options.everyMs ?? EVERY_MS);
    timer.unref?.();
  };
  timer = setTimeout(tick, options.firstAfterMs ?? FIRST_AFTER_MS);
  timer.unref?.();
  return () => {
    abort.abort();
    clearTimeout(timer);
  };
}

/** The child: this binary's `inbox-compact`, the job on its stdin, the result on its stdout. */
async function runInChild(job: InboxCompactJob, signal: AbortSignal, invocation: { binary: string; entry: string }): Promise<InboxCompactResult> {
  const command = atBackgroundPriority([invocation.binary, ...(invocation.entry ? [invocation.entry] : []), INBOX_COMPACT_COMMAND]);
  const child = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true, env: childEnv({ [INBOX_HELPER_ENV]: "1" }) });
  if (process.platform === "win32") {
    try {
      setPriority(child.pid, osConstants.priority.PRIORITY_LOW);
    } catch {
      // Normal priority, then.
    }
  }
  const kill = () => child.kill();
  signal.addEventListener("abort", kill, { once: true });
  try {
    child.stdin.write(JSON.stringify(job));
    await child.stdin.end();
    const [out, exit] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (exit !== 0) {
      const ended = child.signalCode ?? exit - 128;
      const signal = typeof ended === "string" ? ended : Object.entries(osConstants.signals).find(([, number]) => number === ended)?.[0];
      const what = `inbox-compact ended with ${signal ?? exit}`;
      throw signal && !STOP_SIGNALS.has(signal) ? new InboxCompactDied(what) : new Error(what);
    }
    return JSON.parse(out) as InboxCompactResult;
  } finally {
    signal.removeEventListener("abort", kill);
  }
}

/** `plannotator inbox-compact`: one project's copy and check, only for an Inbox of this binary's version. */
export async function runInboxCompactCommand(version = "dev"): Promise<number> {
  const job = JSON.parse(await new Response(Bun.stdin.stream()).text()) as InboxCompactJob;
  dieFirst();
  const result: InboxCompactResult = job.version === version ? compactProject(job, { between: collectPast(COLLECT_EVERY_BYTES) }) : { compacted: [], skipped: [], same: null, ms: 0 };
  // Whole before the caller's process.exit: a big project's answer is megabytes, and an exit drops what the pipe has not taken.
  await Bun.write(Bun.stdout, JSON.stringify({ ...result, version }));
  return 0;
}

/** When memory runs out on Linux, the kernel takes this child before the Inbox. */
function dieFirst(): void {
  if (process.platform !== "linux") return;
  try {
    writeFileSync("/proc/self/oom_score_adj", "1000");
  } catch {
    // As likely as any other process, then.
  }
}

export const COLLECT_EVERY_BYTES = 128 * 1024 * 1024;

/** Collects garbage once the process grew by `bytes` since the last time: left alone, the heap doubles before it does. */
export function collectPast(bytes: number): (now?: boolean) => void {
  let after = 0;
  return (now = false) => {
    if (!now && process.memoryUsage.rss() < after + bytes) return;
    Bun.gc(true);
    after = process.memoryUsage.rss();
  };
}
