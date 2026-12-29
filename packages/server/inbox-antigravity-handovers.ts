/**
 * An agy CLI conversation is listed (New message's To, the Agents list, @) from its hand-over alone: once its agent
 * runs `plannotator inbox antigravity`, the Inbox can deliver to it, so it is there, before it calls any Inbox tool.
 * Before this, an agy conversation was listed only on an Inbox tool call (inbox.ts `noteMcpPresence`), and the
 * command tells the agent to end its turn, so the person did not see it until they had the agent write first.
 *
 * How the Inbox learns of a hand-over (`inbox/antigravity/links/<conversation>.json`, written by apps/hook/server/
 * inbox-antigravity-command.ts):
 *  - the command tells it (`POST /api/inbox/control/antigravity-link`, `notice`): looked at at once;
 *  - else, every INBOX_ANTIGRAVITY_HANDOVER_LOOK_MS, one stat of the links folder; the files are read only when the
 *    folder changed (a file written, replaced or removed);
 *  - and at start, so an Inbox restart lists again every conversation whose agy still runs.
 *
 * A hand-over lists its conversation only when all of these hold:
 *  - the file passes the one checked reader the wake also sends through (inbox-antigravity-link-file.ts: this user's
 *    private plain file, no link, in a private folder, named for its conversation, loopback address, well-formed
 *    token);
 *  - it names a pid. A file with none (a command that found no agy above it, or a command older than the pid field)
 *    is not listed from its file: its conversation is listed at its first Inbox call, as before;
 *  - that pid runs as this user (signal 0: another user's process, EPERM, is not listed), `ps` shows its command is `agy` (the
 *    rule the command used to find it), and it started before the hand-over was written. `ps` is run once per look
 *    for every pid that needs it (`-p a,b,c`), asynchronously, at most one at a time, with a timeout; a `ps` that
 *    fails or runs out of time says "unknown": nothing is listed on a guess, and it is asked again later (after
 *    PS_UNKNOWN_LIMIT unknowns in a row, `ps` is tried only once per INBOX_ANTIGRAVITY_HANDOVER_SLOW_MS: a `ps`
 *    without `-p`, as BusyBox's, never makes a tight loop);
 *  - the wake's own lookup finds the conversation on that server (`wakes`: `agentapi get-conversation-metadata`),
 *    exactly as for a call. Nothing is listed that the Inbox cannot deliver to.
 * The pid checks (its command is `agy`, its start time) catch a stale file and a pid reused after its agy exited or
 * after a reboot. They are no guard against a process of this same user: it can write a valid hand-over naming its
 * own `agy` and its own server.
 *
 * Liveness (`holds`, read by inbox-sessions.ts's `wakeOnlyHeld` on every list): listed while its agy runs and its
 * hand-over stands, however long since its last call (otherwise a quiet conversation dropped after
 * INBOX_WAKE_ONLY_LIVE_MS). It ends (`gone`: the wake's `ended`, so the list drops it at once) when its pid no longer
 * runs (signal 0 on each list read and each look), when `ps` shows that pid is no longer agy or started at another
 * time than when it was listed (a reused pid: re-checked on each look, in the same `ps` run, and at once when its
 * server refuses a lookup or a send), or when its file is removed or replaced by one that is not valid.
 *
 * A gone agy's hand-over file is removed here (it holds a token for a server that ended with that agy): when signal 0
 * says ESRCH (no such process) at its pid, or `ps` shows that pid runs another command (a program name and its
 * arguments; `ps -ww`, never cut to a width). Only a file the checked reader passes, still naming that pid and
 * unchanged around the read; it is moved to a private name first and removed only if it is still that file there
 * (`removeGone`). Never a file the reader refuses, never on a signal 0 refused for another reason (EPERM: a sandbox, or
 * another user's process), a `ps` line that may be cut short, or a `ps` or lookup that could not say (a timeout is not
 * "gone"): those are `pid_unknown` or retried, not listed, the file kept and looked at again each minute. Not for an
 * agy with another start time either (a reused pid, or a wall clock set forward: looked at again each minute and
 * removed once that pid stops running). Before, only the wake's prune removed such files, and only on its passes (a
 * reply to sweep, a call), so a quiet one stayed.
 *
 * Windows: there are no owner or mode bits to check and no `ps`, so nothing is listed from a hand-over file there:
 * an agy conversation is listed at its first Inbox call, as before (delivery still reads the file through the
 * checked reader).
 *
 * A conversation the Inbox started itself (New message, `skip`) has its own path and is never looked at here.
 *
 * The token never leaves the file and the wake: this module keeps the conversation, pid, folder and place only. Its
 * one log is the debug log's `agy_handover` line (`note`): a hand-over not listed, or a listed one ended, with the
 * conversation id and one fixed word for why (`AntigravityHandoverWhy`), once per file per reason; never the token,
 * the file's contents or a path from it.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { linkSync, lstatSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { INBOX_ANTIGRAVITY_HOST, isAntigravityConversationId } from "@plannotator/core/inbox-types";
import { childEnv } from "@plannotator/shared/child-env";
import { agyHandoverFields } from "@plannotator/shared/inbox/debug-log";
import type { InboxSessionPlace } from "@plannotator/shared/inbox/connection";
import { checkAntigravityLinkFile, readAntigravityLinkFile, type AntigravityHandover, type AntigravityLinkFileOptions, type AntigravityLinkFileRefusal } from "./inbox-antigravity-link-file";

export type { AntigravityHandover };

/**
 * Why a hand-over did not list its conversation, or why a listed one ended (its `agy_handover` debug-log line): the
 * checked reader's refusal, no pid, the pid's process (gone, not agy, started after the file), or the wake's lookup.
 */
export type AntigravityHandoverWhy = AntigravityLinkFileRefusal | "no_pid" | "pid_dead" | "pid_unknown" | "not_agy" | "started_later" | "no_client" | "absent" | "refused" | "unreachable";

/** How often the links folder is looked at (one stat) when no command said a hand-over was written. */
export const INBOX_ANTIGRAVITY_HANDOVER_LOOK_MS = 10_000;
/** A hand-over the server did not answer for (not reached, or not there yet), or `ps` could not say about, is looked at again after this. */
export const INBOX_ANTIGRAVITY_HANDOVER_RETRY_MS = 60_000;
/** After PS_UNKNOWN_LIMIT `ps` runs in a row that could not say, `ps` is run at most once per this. */
export const INBOX_ANTIGRAVITY_HANDOVER_SLOW_MS = 5 * 60_000;
const PS_UNKNOWN_LIMIT = 3;
const PS_TIMEOUT_MS = 2_000;
/** `ps` gives a start to the second: a hand-over written in the same second as its agy started is still its. */
const START_SLACK_MS = 2_000;
/** A gone agy's file is moved to `<ASIDE><conversation>` before it is removed (`removeGone`). */
const ASIDE = ".gone-";
const LEFTOVER = /^\.gone-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function lexists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** A hand-over file, checked as inbox-antigravity-link-file.ts says, without its token; null when it is not one. */
export function readAntigravityHandover(dir: string, name: string, options: AntigravityLinkFileOptions = {}): AntigravityHandover | null {
  return readAntigravityLinkFile(dir, name, options)?.handover ?? null;
}

/**
 * Signal 0 on a hand-over's pid: `alive` (this user's process runs there), `gone` (ESRCH: no such process, the only
 * answer a file is removed on), or `unknown` (refused for another reason: EPERM from another user's process or a
 * sandbox that blocks signal checks, or anything else). Unknown is not listed, and its file is kept.
 */
export type OwnPidState = "alive" | "gone" | "unknown";

export function ownPidState(pid: number): OwnPidState {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === "ESRCH" ? "gone" : "unknown";
  }
}

/** One process as `ps` shows it: how long it has run (ms) and its command. */
export interface AgyProcess {
  elapsedMs: number;
  command: string;
}

/** One `ps` run for these pids: each found one by pid; null when `ps` could not say (failed, timed out, busy). */
export type AgyProcessesRead = (pids: readonly number[]) => Promise<Map<number, AgyProcess> | null>;

/** `ps`'s `etime`: `[[dd-]hh:]mm:ss`, in ms; null when it is not that. */
export function etimeMs(value: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(value.trim());
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

/** `ps -o pid=,etime=,command=` output, by pid. */
export function parsePsProcesses(stdout: string): Map<number, AgyProcess> {
  const seen = new Map<number, AgyProcess>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    const elapsedMs = match ? etimeMs(match[2]!) : null;
    if (match && elapsedMs !== null) seen.set(Number(match[1]), { elapsedMs, command: match[3]!.trim() });
  }
  return seen;
}

/** Whether a `ps` this module started is still running (in this process): never two at once. */
let psRunning = false;

/** One asynchronous `ps` for all these pids, with a timeout. Never throws. */
export function psProcesses(pids: readonly number[], timeoutMs = PS_TIMEOUT_MS): Promise<Map<number, AgyProcess> | null> {
  if (pids.length === 0) return Promise.resolve(new Map());
  if (psRunning) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let out = "";
    const finish = (value: Map<number, AgyProcess> | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    let child: ChildProcess;
    try {
      // `-ww`: never cut the command to a width (procps cuts it to $COLUMNS when that is set and stdout is no tty).
      child = spawn("ps", ["-ww", "-o", "pid=,etime=,command=", "-p", pids.join(",")], { env: childEnv(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      finish(null);
      return;
    }
    psRunning = true;
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish(null);
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (out.length < 1 << 20) out += chunk;
    });
    child.once("error", () => {
      psRunning = false;
      finish(null);
    });
    // `ps -p` exits 0 when it found any of them (the pids asked are running a moment before: signal 0).
    child.once("close", (code) => {
      psRunning = false;
      finish(code === 0 ? parsePsProcesses(out) : null);
    });
  });
}

/** The span (ms) an agy started in: `ps` counted its elapsed time somewhere between being asked and being heard. */
export interface AgyStart {
  from: number;
  to: number;
}

/**
 * When a hand-over's agy started, or null when `seen` is not it: not found, not `agy`, or started after the
 * hand-over was written (a reused pid).
 *
 * A start is a span, not one moment: the Inbox can hear `ps` seconds after it answered (a busy computer, a blocked
 * server), and one moment taken then made a running agy look like another one. `ps` counts whole seconds, hence
 * START_SLACK_MS. On Linux `ps` counts the elapsed
 * time from boot (a clock that does not jump), so a wall clock set forward since the agy started moves this start
 * by as much: such an agy may be refused or dropped until it hands over or calls again. The slack is kept at 2 s.
 */
export function antigravityHandoverStart(handover: Pick<AntigravityHandover, "writtenAt">, seen: AgyProcess | undefined, askedAt: number, heardAt: number): AgyStart | null {
  if (!seen || basename(seen.command.split(/\s+/)[0] ?? "") !== "agy") return null;
  const start = { from: askedAt - seen.elapsedMs, to: heardAt - seen.elapsedMs };
  return start.from <= handover.writtenAt + START_SLACK_MS ? start : null;
}

function sameStart(a: AgyStart, b: AgyStart): boolean {
  return a.from <= b.to + START_SLACK_MS && b.from <= a.to + START_SLACK_MS;
}

export interface AntigravityHandovers {
  /** Whether the conversation's hand-over stands and its agy runs (in memory and a signal-0 check; no file read). */
  holds(conversation: string): boolean;
  /** The command wrote a hand-over: look at it now. */
  notice(conversation?: string): Promise<void>;
  /** One look now: also re-checks each listed agy (the timer runs it on its own; the wake when a server refuses). */
  look(): Promise<void>;
  stop(): void;
}

type Listed = { handover: AntigravityHandover & { pid: number }; start: AgyStart };

/**
 * What `ps` shows at a pid: `agy`; `other`, another command for certain (a program name followed by its arguments);
 * `cut`, one word that is not `agy` (a `ps` that cut the line short can leave a long agy path as that: unknown, never
 * "another command"); null when `ps` did not show it.
 */
export function psCommandKind(seen: AgyProcess | undefined): "agy" | "other" | "cut" | null {
  if (!seen) return null;
  if (basename(seen.command.split(/\s+/)[0] ?? "") === "agy") return "agy";
  return /\S\s+\S/.test(seen.command) ? "other" : "cut";
}

export function createAntigravityHandovers(options: {
  linksDir: string;
  /** Lists the conversation if the Inbox can deliver to it (`antigravityHandoverAdmit`): true when listed, else false or why not. */
  admit: (handover: AntigravityHandover) => Promise<boolean | AntigravityHandoverWhy>;
  /** One debug-log line (`agy_handover`: the conversation, why, whether its file was removed). Never the token. */
  note?: (fields: Record<string, unknown>) => void;
  /** Its hand-over ended: the list drops it. */
  gone: (conversation: string) => void;
  /** A conversation never looked at here (one the Inbox started itself: it is there through its own path). */
  skip?: (conversation: string) => boolean;
  /**
   * Whether agy `pid` has the conversation open (inbox-antigravity-open.ts): `here` needs no `ps` to confirm it;
   * `elsewhere` (the person switched that agy to another conversation) is not held. Null: not known, `ps` decides.
   */
  openAt?: (conversation: string, pid: number) => "here" | "elsewhere" | null;
  lookMs?: number;
  retryMs?: number;
  slowMs?: number;
  now?: () => number;
  platform?: NodeJS.Platform;
  uid?: number | null;
  /** How `ps` is read (tests: a stand-in). */
  readProcesses?: AgyProcessesRead;
  alive?: (pid: number) => OwnPidState;
  /** Tests only: runs as a gone agy's file is about to be moved aside (a writer's new hand-over landing then). */
  removing?: (conversation: string) => void;
  /** Start looking (a first look and the timer). Default true. */
  start?: boolean;
}): AntigravityHandovers {
  const now = options.now ?? Date.now;
  const alive = options.alive ?? ownPidState;
  const platform = options.platform ?? process.platform;
  const uid = options.uid !== undefined ? options.uid : typeof process.getuid === "function" ? process.getuid() : null;
  const retryMs = options.retryMs ?? INBOX_ANTIGRAVITY_HANDOVER_RETRY_MS;
  const slowMs = options.slowMs ?? INBOX_ANTIGRAVITY_HANDOVER_SLOW_MS;
  /** The conversations listed from their hand-over, with their agy's start. */
  const held = new Map<string, Listed>();
  /** Each file as last looked at (`mtime:size:ino`), so an unchanged one is not read again. */
  const looked = new Map<string, string>();
  /** A hand-over the server did not answer for, or `ps` could not say about: not looked at again before this. */
  const retryAt = new Map<string, number>();
  const forced = new Set<string>();
  let folderMark: string | null = null;
  let stopped = false;

  // `ps` that could not say: after PS_UNKNOWN_LIMIT in a row, tried once per slowMs.
  let psUnknowns = 0;
  let psNextTry = 0;
  const readProcesses = async (pids: number[]): Promise<Map<number, AgyProcess> | null> => {
    if (pids.length === 0) return new Map();
    if (psUnknowns >= PS_UNKNOWN_LIMIT && now() < psNextTry) return null;
    let seen: Map<number, AgyProcess> | null = null;
    try {
      seen = await (options.readProcesses ?? psProcesses)(pids);
    } catch {
      seen = null;
    }
    if (seen) psUnknowns = 0;
    else if (++psUnknowns >= PS_UNKNOWN_LIMIT) psNextTry = now() + slowMs;
    return seen;
  };

  const openHere = (conversation: string, pid: number) => options.openAt?.(conversation, pid) === "here";

  const drop = (conversation: string) => {
    if (!held.delete(conversation)) return;
    try {
      options.gone(conversation);
    } catch {}
  };

  /** The last reason said per file (by conversation): a refused file is said once, not at every look. */
  const said = new Map<string, AntigravityHandoverWhy>();
  const say = (conversation: string, why: AntigravityHandoverWhy, removed = false) => {
    if (said.get(conversation) === why) return;
    said.set(conversation, why);
    try {
      options.note?.(agyHandoverFields(conversation, why, removed));
    } catch {}
  };

  const fileMarkOf = (path: string): string | null => {
    try {
      const st = lstatSync(path);
      return st.isFile() ? `${st.mtimeMs}:${st.size}:${st.ino}` : null;
    } catch {
      return null;
    }
  };
  /**
   * The hand-over of an agy that is gone (its pid does not run, or runs something that is not agy) is removed: it
   * holds a token for a server that ended with that agy. Only a file the checked reader still passes, naming that same
   * pid, unchanged between the two looks around the read. It is first moved to a private name in the same folder
   * (`ASIDE`: no `.json`, so nothing lists or delivers from it) and looked at there: a writer's atomic rename can land
   * between the read and the move, and a new hand-over moved aside goes back to its name (a hard link, which never
   * replaces a newer one standing there; that newer one wins). `rename` and `unlink` act on names, never on what a
   * link points at. Never on Windows (nothing is read from these files there).
   */
  const removeGone = (conversation: string, pid: number): boolean => {
    if (platform === "win32") return false;
    const name = `${conversation}.json`;
    const path = join(options.linksDir, name);
    const before = fileMarkOf(path);
    if (before === null) return false;
    const again = readAntigravityHandover(options.linksDir, name, { platform, uid: options.uid });
    if (!again || again.pid !== pid || fileMarkOf(path) !== before) return false;
    options.removing?.(conversation);
    const aside = join(options.linksDir, `${ASIDE}${conversation}`);
    try {
      renameSync(path, aside);
    } catch {
      return false;
    }
    if (fileMarkOf(aside) !== before) {
      try {
        // A plain file only: link(2) follows a symlink on macOS. Not one, or no hard links here: renamed back when
        // nothing stands at the name.
        if (fileMarkOf(aside) === null) throw new Error("not a plain file");
        linkSync(aside, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" && !lexists(path)) {
          try {
            renameSync(aside, path);
          } catch {}
          return false;
        }
      }
      try {
        unlinkSync(aside);
      } catch {}
      return false;
    }
    try {
      unlinkSync(aside);
    } catch {}
    looked.delete(conversation);
    retryAt.delete(conversation);
    return true;
  };
  /** A file left at a private name by a stop between the move and the unlink: removed (this user's private plain file only; never read). */
  const removeLeftover = (name: string) => {
    try {
      const st = lstatSync(join(options.linksDir, name));
      if (st.isFile() && uid !== null && st.uid === uid && (st.mode & 0o077) === 0) unlinkSync(join(options.linksDir, name));
    } catch {}
  };
  /** Its agy is gone for certain (signal 0: no such process of this user's; or `ps` shows another command): said and removed. */
  const ended = (conversation: string, pid: number, why: "pid_dead" | "not_agy") => {
    const removed = removeGone(conversation, pid);
    say(conversation, why, removed);
    if (removed) said.delete(conversation);
  };
  /** Whether its agy runs could not be told (signal 0 refused other than ESRCH, or a `ps` line cut short): not listed, file kept, looked at again later. */
  const unsure = (conversation: string) => {
    say(conversation, "pid_unknown");
    retryAt.set(conversation, now() + retryMs);
  };

  const lookOnce = async (): Promise<void> => {
    if (platform === "win32") return;
    let mark: string | null = null;
    try {
      const st = statSync(options.linksDir);
      mark = `${st.mtimeMs}:${st.ino}`;
    } catch {
      mark = null;
    }
    const toList: { conversation: string; fileMark: string; handover: Listed["handover"] }[] = [];
    const due = [...retryAt.values()].some((at) => at <= now());
    if (mark !== folderMark || forced.size > 0 || due) {
      folderMark = mark;
      let names: string[] = [];
      try {
        names = mark === null ? [] : readdirSync(options.linksDir);
      } catch {
        names = [];
      }
      for (const name of names) if (LEFTOVER.test(name)) removeLeftover(name);
      names = names.filter((name) => name.endsWith(".json"));
      const present = new Set<string>();
      for (const name of names) {
        const conversation = name.slice(0, -".json".length);
        present.add(conversation);
        let fileMark: string;
        try {
          const st = lstatSync(join(options.linksDir, name));
          fileMark = `${st.mtimeMs}:${st.size}:${st.ino}`;
        } catch {
          continue;
        }
        const force = forced.delete(conversation);
        const retry = retryAt.get(conversation);
        if (!force && looked.get(conversation) === fileMark && !(retry !== undefined && retry <= now())) continue;
        retryAt.delete(conversation);
        if (options.skip?.(conversation)) {
          looked.set(conversation, fileMark);
          drop(conversation);
          continue;
        }
        const read = checkAntigravityLinkFile(options.linksDir, name, { platform, uid: options.uid });
        // Refused by the checked reader: said, never removed (a file not trusted to read is left alone).
        if (typeof read === "string") {
          looked.set(conversation, fileMark);
          drop(conversation);
          say(conversation, read);
          continue;
        }
        const handover = read.handover;
        // No pid: not listed from its file (its first Inbox call lists it, as before this module).
        const state = handover.pid === null ? null : alive(handover.pid);
        if (handover.pid === null || state !== "alive") {
          looked.set(conversation, fileMark);
          drop(conversation);
          if (handover.pid === null) say(conversation, "no_pid");
          else if (state === "gone") ended(conversation, handover.pid, "pid_dead");
          else unsure(conversation);
          continue;
        }
        toList.push({ conversation, fileMark, handover: { ...handover, pid: handover.pid } });
      }
      forced.clear();
      for (const conversation of [...looked.keys()]) if (!present.has(conversation)) looked.delete(conversation);
      for (const conversation of [...retryAt.keys()]) if (!present.has(conversation)) retryAt.delete(conversation);
      for (const conversation of [...said.keys()]) if (!present.has(conversation)) said.delete(conversation);
      for (const conversation of [...held.keys()]) if (!present.has(conversation)) drop(conversation);
    }
    // Each look: an agy that exited ends its hand-over at once, and its file is removed (signal 0 that cannot say:
    // ended, its file kept).
    for (const [conversation, listed] of [...held]) {
      const state = alive(listed.handover.pid);
      if (state === "alive") continue;
      looked.delete(conversation);
      drop(conversation);
      if (state === "gone") ended(conversation, listed.handover.pid, "pid_dead");
      else unsure(conversation);
    }
    const relisting = new Set(toList.map((one) => one.conversation));
    const pids = [...new Set([...[...held].filter(([conversation, listed]) => !openHere(conversation, listed.handover.pid)).map(([, listed]) => listed.handover.pid), ...toList.map((one) => one.handover.pid)])];
    const askedAt = now();
    const seen = await readProcesses(pids);
    const heardAt = now();
    if (stopped) return;
    // A listed one whose pid is no longer its agy (not agy now, or started at another time: reused) ends. `ps` could
    // not say: kept (signal 0 still ends it when the pid goes). Its file is removed only when `ps` shows another
    // command there: an agy with another start time may be a clock set forward since (the file is left; it goes when
    // that pid does).
    if (seen) {
      for (const [conversation, listed] of [...held]) {
        if (relisting.has(conversation) || !pids.includes(listed.handover.pid)) continue;
        const shown = seen.get(listed.handover.pid);
        const start = antigravityHandoverStart(listed.handover, shown, askedAt, heardAt);
        if (start && sameStart(start, listed.start)) {
          // The narrowest span heard so far: one slow look never widens what later ones are compared with.
          if (start.to - start.from < listed.start.to - listed.start.from) listed.start = start;
          continue;
        }
        looked.delete(conversation);
        drop(conversation);
        const kind = psCommandKind(shown);
        if (kind === "other") ended(conversation, listed.handover.pid, "not_agy");
        else if (kind === "cut") unsure(conversation);
        else {
          // Looked at again later, so its file goes once that pid does.
          if (shown) say(conversation, "started_later");
          retryAt.set(conversation, now() + retryMs);
        }
      }
    }
    for (const one of toList) {
      if (stopped) return;
      if (!seen) {
        retryAt.set(one.conversation, now() + (psUnknowns >= PS_UNKNOWN_LIMIT ? slowMs : retryMs));
        continue;
      }
      const shown = seen.get(one.handover.pid);
      // Not in `ps`'s answer: it exited since signal 0 said it ran. Looked at again later (signal 0 then decides).
      if (!shown) {
        drop(one.conversation);
        retryAt.set(one.conversation, now() + retryMs);
        continue;
      }
      const start = antigravityHandoverStart(one.handover, shown, askedAt, heardAt);
      if (!start) {
        looked.set(one.conversation, one.fileMark);
        drop(one.conversation);
        const kind = psCommandKind(shown);
        if (kind === "other") ended(one.conversation, one.handover.pid, "not_agy");
        else if (kind === "cut") unsure(one.conversation);
        else {
          // Looked at again later, so its file goes once that pid does.
          say(one.conversation, "started_later");
          retryAt.set(one.conversation, now() + retryMs);
        }
        continue;
      }
      let answer: boolean | AntigravityHandoverWhy = false;
      try {
        answer = await options.admit(one.handover);
      } catch {
        answer = false;
      }
      looked.set(one.conversation, one.fileMark);
      if (answer === true) {
        held.set(one.conversation, { handover: one.handover, start });
        said.delete(one.conversation);
      } else {
        // Not reached now: asked again after retryMs. The wake's own backoff (a conversation its server says it does
        // not have) still decides whether that look asks the server at all.
        drop(one.conversation);
        retryAt.set(one.conversation, now() + retryMs);
        say(one.conversation, answer === false ? "unreachable" : answer);
      }
    }
  };

  let running: Promise<void> | null = null;
  let again = false;
  const look = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await lookOnce();
        } while (again && !stopped);
      } catch {
        // A folder this build cannot read: the next look tries again.
      } finally {
        running = null;
      }
    })();
    return running;
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  if (options.start !== false && platform !== "win32") {
    // At start: every conversation whose agy still runs is listed again.
    setTimeout(() => void look(), 0);
    timer = setInterval(() => void look(), options.lookMs ?? INBOX_ANTIGRAVITY_HANDOVER_LOOK_MS);
    (timer as { unref?: () => void }).unref?.();
  }

  return {
    holds: (conversation) => {
      const listed = held.get(conversation);
      return !!listed && options.openAt?.(conversation, listed.handover.pid) !== "elsewhere" && alive(listed.handover.pid) === "alive";
    },
    notice: async (conversation) => {
      if (typeof conversation === "string" && isAntigravityConversationId(conversation)) forced.add(conversation.toLowerCase());
      else folderMark = null;
      await look();
    },
    look,
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
    },
  };
}

/**
 * How a valid hand-over lists its conversation: the same steps as its Inbox tool call (inbox.ts `noteMcpPresence`),
 * in this order: the wake learns its product (the CLI) and looks it up; only when a server holds it is it noted as
 * there (`noteToolCall`: alive again, asked at once, its replies swept), a live wake-only session in the folder the
 * command ran in (its project) and its Rex pane (this hand-over's: none when it names none), named by its title. A
 * lookup that fails changes nothing in the wake: a conversation it ended stays ended, and its backoff stands.
 */
export function antigravityHandoverAdmit(parts: {
  wake: {
    noteHandover(session: string): void;
    noteToolCall(session: string, meta: unknown): void;
    wakes(host: unknown, session: unknown, meta: unknown): Promise<boolean>;
    whyNotFound?(session: string): "no_client" | "absent" | "refused" | "unreachable" | null;
  };
  live: { seenWakeOnly(session: string, host: string, projectPath: unknown, said?: { place?: InboxSessionPlace | null }): Promise<void> };
  names?: { refresh(session: string): Promise<void> };
}): (handover: AntigravityHandover) => Promise<boolean | AntigravityHandoverWhy> {
  return async (handover) => {
    parts.wake.noteHandover(handover.conversation);
    if (!(await parts.wake.wakes(INBOX_ANTIGRAVITY_HOST, handover.conversation, undefined))) return parts.wake.whyNotFound?.(handover.conversation) ?? false;
    parts.wake.noteToolCall(handover.conversation, undefined);
    await parts.live.seenWakeOnly(handover.conversation, INBOX_ANTIGRAVITY_HOST, handover.cwd ?? undefined, { place: handover.place });
    void parts.names?.refresh(handover.conversation).catch(() => {});
    return true;
  };
}
