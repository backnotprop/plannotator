/**
 * A reply a session's own connection claimed and will never deliver: the wake that took it was killed while it
 * delivered, so the claim stays and no later wake of that session takes it again (a claim is the "never twice").
 * The owner's ruling: never deliver twice, and let the person move it to another session by hand. So nothing here
 * delivers anything; the reply stops reading as on its way, and "Send to another session" may move it even while
 * that session runs. Each rule calls a claim stuck only when its claimant cannot still deliver it.
 *
 * Read from the claim folders the connections write (the store's `readdressMessage` removes the same ones):
 *  - The Claude Code mod, `claude-code-mod/<session>/inbox/claims/<reply id>/`: while the session runs, one of its
 *    processes watches a claim it lost and writes `reported` once the claimant's `alive` (renewed every 5 s) is
 *    `INBOX_UNDELIVERED_AFTER_MS` old, so only `reported` counts then; with the session gone, that same age does.
 *  - Pi, OpenCode 2 and dsh (`InboxWake` in packages/shared/inbox/agent-link.ts), `inbox/claims/<reply id>.<session>/`
 *    (an older version's by the reply id alone): the wake writes its `pid`, and the claim is stuck once that process
 *    is gone. A claim from an older wake names no process: it is stuck once the session is gone, or once a wake that
 *    started after the claim polls for the session (that wake settles the claim and never delivers it).
 * `delivered` in a claim: it went in (the acknowledgement is on its way). `reported`: the connection gave it up.
 * `no_turn` (the mod only): Claude Code took it and started no turn, so it never ran and may go to that session again.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxClaimName, INBOX_UNDELIVERED_AFTER_MS } from "@plannotator/shared/inbox/connection";
import { inboxModClaimDir } from "@plannotator/shared/inbox/claims";
import { statAhead } from "@plannotator/shared/stat-ahead";
import { readProcessBirth, type ProcessBirth } from "@plannotator/shared/inbox/process-proof";

/** The session's wake as the Inbox knows it now. */
export interface InboxClaimWake {
  /** The session is there (`askerLive`, with its grace). */
  there: boolean;
  /** A connection polls for it now (no grace). */
  polls: boolean;
  /** When the wake that polls for it now started (its poll's `started_at`); null when its poll did not say. */
  startedAt: number | null;
}

/**
 * How much earlier than the wake's own clock a folder's time may read. Linux stamps files from a coarse kernel clock
 * that lags `Date.now()` by up to a tick (1 to 10 ms), so a claim the polling wake made just after it started can read
 * as made before. Leaning this way keeps the rule's promise: a claim its claimant may still deliver is never stuck.
 */
const CLAIM_CLOCK_SLACK_MS = 50;

/** No claim folder is what nearly every reply on its way has: that is read ahead of a pass. One that is there, and all in it, is read as it is now. */
const madeAt = (path: string): number | null => {
  if (!statAhead(path)) return null;
  try {
    return statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null;
  } catch {
    return null;
  }
};

const readNumber = (path: string): number | null => {
  try {
    const value = Number(readFileSync(path, "utf8").trim());
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
};

/** Whether a process runs with this pid (the Inbox and the wakes share one data dir, so one machine). */
function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** A Claude Code process with a reply in its turn. `born`: its start, when this Inbox saw it run then (`inboxNoteHolder`). */
interface Holder {
  pid: number;
  born: string | null;
}

const readText = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** Who has the reply in its turn (`in_turn`, its first line); null: none, or it left it unread (`0`). */
const holderOf = (claimDir: string): Holder | null => {
  const pid = Number(/^[1-9]\d*(?=\n)/.exec(readText(join(claimDir, "in_turn")))?.[0]);
  if (!pid) return null;
  const [, seen, born] = /^(\d+) (.+)$/.exec(readText(join(claimDir, "holder"))) ?? [];
  return { pid, born: Number(seen) === pid ? born! : null };
};

/**
 * What runs Claude Code: `claude` itself (bare, a path to it, or one of its versions), or its script after node or bun.
 * Never another program with it in an argument or a folder (`bash ~/.claude/hooks/x.sh`). Matched on the whole line, as
 * `ps` gives it: a folder's name can hold a space.
 */
const CLAUDE_CODE = /^(?:\/(?:(?! [/-]).)*\/|\S*\/)?claude(?:\/versions\/[^\s/]+|\.exe)?(?:\s|$)|^\S*\b(?:node|bun)(?:\s-\S+)*\s(?:(?! [/-]).)*\/@anthropic-ai\/claude-(?:code|agent-sdk)\/(?:\S*\/)?cli[\w-]*\.[cm]?js(?:\s|$)/;

/**
 * Process `pid` says it has reply `replyId` in its turn: kept with its start (`holder`) when it is a Claude Code this
 * Inbox can see. In a container with its own process list the number is nobody's here, or another program's.
 */
export function inboxNoteHolder(inboxDir: string, replyId: string, session: string, pid: unknown): void {
  const dir = inboxModClaimDir(inboxDir, replyId, session);
  const birth = dir && typeof pid === "number" ? readProcessBirth(pid) : null;
  if (!birth || birth.zombie || !CLAUDE_CODE.test(birth.command)) return;
  try {
    writeFileSync(join(dir!, "holder"), `${pid} ${birth.born}`);
  } catch {
    // The claim is gone already.
  }
}

const PROCESS_READ_MS = 5_000;
const processReads = new Map<number, { at: number; birth: ProcessBirth | null }>();

/** `readProcessBirth`, at most once in `PROCESS_READ_MS` for one pid: the window and the rows ask every second. */
const birthOf = (pid: number): ProcessBirth | null => {
  const at = Date.now();
  for (const [one, read] of processReads) if (Math.abs(at - read.at) >= PROCESS_READ_MS) processReads.delete(one);
  let read = processReads.get(pid);
  if (!read) processReads.set(pid, (read = { at, birth: readProcessBirth(pid) }));
  return read.birth;
};

/** Whether that process is over: no such pid, and for one seen before also a zombie, or another process under its reused pid. */
const holderGone = ({ pid, born }: Holder): boolean => {
  if (processGone(pid)) return true;
  const birth = born === null ? null : birthOf(pid);
  return birth !== null && (birth.zombie || birth.born !== born);
};

const holderRuns = (claimDir: string): boolean => {
  const holder = holderOf(claimDir);
  return holder !== null && !holderGone(holder);
};

/** Whether a Claude Code process that still runs, or only stopped, has reply `replyId` in its turn, not read yet. */
export function inboxHeldInTurn(inboxDir: string, replyId: string, session: string): boolean {
  const dir = inboxModClaimDir(inboxDir, replyId, session);
  return !!dir && !existsSync(join(dir, "delivered")) && !existsSync(join(dir, "reported")) && holderRuns(dir);
}

/** What `session`'s Claude Code claim on reply `replyId` says: `no_turn` (taken, never run), `open` (anything else), or null (no claim). */
export function inboxModClaimState(inboxDir: string, replyId: string, session: string): "no_turn" | "open" | null {
  const dir = inboxModClaimDir(inboxDir, replyId, session);
  if (!dir || !statAhead(dir)) return null;
  return existsSync(join(dir, "no_turn")) && !existsSync(join(dir, "delivered")) ? "no_turn" : "open";
}

/** Whether `session`'s connection claimed reply `replyId` and will never deliver it. `inboxDir`: the store's folder. */
export function inboxClaimAbandoned(inboxDir: string, replyId: string, session: string, wake: InboxClaimWake, now: number): boolean {
  const dir = inboxModClaimDir(inboxDir, replyId, session);
  if (dir) {
    const made = madeAt(dir);
    if (made !== null) {
      if (existsSync(join(dir, "delivered"))) return false;
      if (existsSync(join(dir, "reported"))) return true;
      // Send now put it into the running turn: its process has it while that exists, only stopped (Ctrl+Z) too, and nobody
      // once it is gone. Only a process this Inbox saw then is known gone at once: a reply that runs twice is worse than a
      // slow "Not delivered". While the session polls, its process now looks and says so (`reported`) or delivers it.
      const holder = holderOf(dir);
      if (holder && holder.born !== null && !wake.polls) return holderGone(holder);
      if (wake.there || (holder && !holderGone(holder))) return false;
      return now - (readNumber(join(dir, "alive")) ?? made) >= INBOX_UNDELIVERED_AFTER_MS;
    }
  }
  for (const name of [inboxClaimName(replyId, session), replyId]) {
    const dir = join(inboxDir, "claims", name);
    const made = madeAt(dir);
    if (made === null) continue;
    if (existsSync(join(dir, "delivered"))) return false;
    if (existsSync(join(dir, "reported"))) return true;
    const pid = readNumber(join(dir, "pid"));
    if (pid !== null) return processGone(pid);
    return !wake.there || (wake.startedAt !== null && made < wake.startedAt - CLAIM_CLOCK_SLACK_MS);
  }
  return false;
}
