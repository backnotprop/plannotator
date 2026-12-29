/**
 * The saved index (`store-log/saved-index.ts`), written by a child of this binary at background priority: it reads
 * the store as this Inbox writes it (from the last index and the lines since, or every line) and writes the index, so
 * the Inbox's loop and memory never carry it. Written a minute after a start that read every line, once
 * `SAVE_SEQS` were written after the last one, when the store has been quiet `QUIET_TICKS` minutes with anything
 * written since, and `AFTER_STALE_MS` after its files were compacted or a thread deleted (`stale`: a swapped file is
 * never read from an index, so a restart before the next save reads every line). Never at stop: a restart replays the lines after the last one.
 * And at once when an update is installed (`installed`): the child is the binary on disk, so the new version writes the
 * index it will start from while this Inbox still runs. A restart before it is done reads every line, as without it.
 * One child at a time; after a save that fails, the next waits `RETRY_MS`, doubling each failure to `RETRY_MAX_MS`.
 */
import { setPriority, constants as osConstants } from "node:os";
import { childEnv } from "@plannotator/shared/child-env";
import { InboxStore, type InboxIndexSave } from "@plannotator/shared/inbox/store";
import { inboxSavedIndex } from "@plannotator/shared/inbox/store-log/saved-index-bun";
import { updatePrepareInvocation } from "./auto-update";
import { atBackgroundPriority } from "./update-stage";

/** The internal subcommand the child runs (apps/hook/server/index.ts). */
export const INBOX_INDEX_COMMAND = "inbox-index";

/** Set on the Inbox's own helpers (index, compact). An entry that ignores the subcommand starts another Inbox instead: it starts no helper, so copies never multiply. */
export const INBOX_HELPER_ENV = "PLANNOTATOR_INBOX_HELPER";

const AFTER_REBUILD_MS = 60_000;
const AFTER_STALE_MS = 60_000;
const SAVE_SEQS = 20_000;
const QUIET_TICKS = 10;
const RETRY_MS = 60_000;
const RETRY_MAX_MS = 4 * 60 * 60_000;

export type InboxIndexRun = (dataDir: string, signal: AbortSignal) => Promise<InboxIndexSave>;

export interface InboxIndexSavesOptions {
  run?: InboxIndexRun;
  invocation?: { binary: string; entry: string };
  afterRebuildMs?: number;
  afterStaleMs?: number;
  log?: (event: string, data: Record<string, unknown>) => void;
  now?: () => number;
}

/** Start the saves; returns `tick` (call it each minute), `stale` (a file was compacted), `installed` (another version is on disk) and `stop` (a child running is killed). */
export function startInboxIndexSaves(store: Pick<InboxStore, "indexStatus" | "noteIndexWritten">, dataDir: string, options: InboxIndexSavesOptions = {}): { tick: () => void; stale: () => void; installed: () => void; stop: () => void } {
  if (process.env[INBOX_HELPER_ENV]) return { tick: () => {}, stale: () => {}, installed: () => {}, stop: () => {} };
  const run = options.run ?? ((dir, signal) => runInChild(dir, signal, options.invocation ?? updatePrepareInvocation()));
  const now = options.now ?? Date.now;
  const abort = new AbortController();
  let running = false;
  let lastSince = store.indexStatus().seqsSince;
  let quiet = 0;
  let stale = false;
  let failures = 0;
  let retryAt = 0;
  let soon: ReturnType<typeof setTimeout> | null = null;
  const saveSoon = () => {
    if (soon) clearTimeout(soon);
    soon = setTimeout(() => {
      soon = null;
      void save();
    }, options.afterStaleMs ?? AFTER_STALE_MS);
    soon.unref?.();
  };
  const failed = (wasStale: boolean) => {
    stale ||= wasStale;
    failures += 1;
    retryAt = now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (failures - 1));
  };
  const save = async () => {
    if (running || abort.signal.aborted || now() < retryAt) return;
    running = true;
    const wasStale = stale;
    stale = false;
    try {
      const result = await run(dataDir, abort.signal);
      if (result.written) {
        store.noteIndexWritten(result.seq);
        failures = 0;
        retryAt = 0;
      } else failed(wasStale);
      options.log?.("index_saved", { ...result, failures });
    } catch (error) {
      if (abort.signal.aborted) return;
      failed(wasStale);
      options.log?.("index_save_failed", { error: String(error).slice(0, 200), failures });
    } finally {
      running = false;
      if (stale && failures === 0 && !abort.signal.aborted) saveSoon();
    }
  };
  const first = store.indexStatus().restored ? null : setTimeout(() => void save(), options.afterRebuildMs ?? AFTER_REBUILD_MS);
  first?.unref?.();
  return {
    tick: () => {
      const since = store.indexStatus().seqsSince;
      quiet = since === lastSince ? quiet + 1 : 0;
      lastSince = since;
      if (since >= SAVE_SEQS || ((since > 0 || stale) && quiet >= QUIET_TICKS)) void save();
    },
    stale: () => {
      stale = true;
      saveSoon();
    },
    installed: () => {
      failures = 0;
      retryAt = 0;
      stale = true;
      void save();
    },
    stop: () => {
      abort.abort();
      if (first) clearTimeout(first);
      if (soon) clearTimeout(soon);
    },
  };
}

async function runInChild(dataDir: string, signal: AbortSignal, invocation: { binary: string; entry: string }): Promise<InboxIndexSave> {
  const command = atBackgroundPriority([invocation.binary, ...(invocation.entry ? [invocation.entry] : []), INBOX_INDEX_COMMAND]);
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
    child.stdin.write(JSON.stringify({ dataDir }));
    await child.stdin.end();
    const [out, exit] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (exit !== 0) throw new Error(`inbox-index ended with ${exit}`);
    return JSON.parse(out) as InboxIndexSave;
  } finally {
    signal.removeEventListener("abort", kill);
  }
}

/** `plannotator inbox-index`: write the saved index of the Inbox named on stdin. */
export async function runInboxIndexCommand(): Promise<number> {
  const { dataDir } = JSON.parse(await new Response(Bun.stdin.stream()).text()) as { dataDir: string };
  process.stdout.write(JSON.stringify(InboxStore.saveIndexFromFiles(dataDir, inboxSavedIndex)));
  return 0;
}
