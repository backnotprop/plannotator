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
 * A hand-over lists its conversation only when all of these hold (`readAntigravityHandover`, `antigravityHandoverAgy`):
 *  - the file is a plain file (no link), owned by this user, readable by no one else (mode & 077 = 0), in a folder
 *    owned by this user that no one else can write; at most 64 KiB;
 *  - its name is its conversation's id; its address is loopback (`antigravityLoopbackAddress`); its token is
 *    well-formed (`isAntigravityToken`); the same checks the wake makes before it uses one;
 *  - the pid it names is running, as this user (a process of another user is refused), its command is `agy` (the
 *    rule the command used to find it), and it started before the hand-over was written: a pid reused after the agy
 *    exited, or after a reboot, started later and is refused. A hand-over with no pid (none found when it was
 *    written) skips this: its port is asked instead;
 *  - the wake's own lookup finds the conversation on that server (`wakes`: `agentapi get-conversation-metadata`),
 *    exactly as for a call. Nothing is listed that the Inbox cannot deliver to.
 *
 * Liveness (`holds`, read by inbox-sessions.ts's `wakeOnlyHeld` on every list): listed while its agy runs and its
 * hand-over stands, however long since its last call (otherwise a quiet conversation dropped after
 * INBOX_WAKE_ONLY_LIVE_MS). It ends (`gone`: the wake's `ended`, so the list drops it at once) when its agy exits
 * (checked each look, and on each list read by a signal-0 check), when its file is removed or replaced by one that
 * is not valid, or (no pid) when its port refuses.
 *
 * The token never leaves the file and the wake: this module keeps the conversation, pid, folder and place only, and
 * logs nothing.
 */

import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { antigravityLoopbackAddress, INBOX_ANTIGRAVITY_HOST, isAntigravityConversationId, isAntigravityToken } from "@plannotator/core/inbox-types";
import { childEnv } from "@plannotator/shared/child-env";
import { antigravityPortRefuses } from "@plannotator/shared/inbox/antigravity-links";
import { parseInboxPlace, type InboxPlace } from "@plannotator/shared/inbox/connection";

/** How often the links folder is looked at (one stat) when no command said a hand-over was written. */
export const INBOX_ANTIGRAVITY_HANDOVER_LOOK_MS = 10_000;
/** A hand-over the server did not answer for (not reached, or not there yet) is looked at again after this. */
export const INBOX_ANTIGRAVITY_HANDOVER_RETRY_MS = 60_000;
const MAX_BYTES = 64 * 1024;
/** `ps` gives a start to the second: a hand-over written in the same second as its agy started is still its. */
const START_SLACK_MS = 2_000;

/** What a valid hand-over says, without its token. */
export interface AntigravityHandover {
  conversation: string;
  pid: number | null;
  /** Loopback `host:port` of its agy's server: asked (does it refuse?) when there is no pid. */
  address: string;
  cwd: string | null;
  place: InboxPlace | null;
  /** When it was written (the earlier of its `at` and its file's time). */
  writtenAt: number;
}

/** A hand-over file, checked as the module comment says; null when it is not one to list. */
export function readAntigravityHandover(
  dir: string,
  name: string,
  options: { platform?: NodeJS.Platform; uid?: number | null } = {},
): AntigravityHandover | null {
  const conversation = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
  if (!isAntigravityConversationId(conversation) || conversation !== conversation.toLowerCase()) return null;
  const platform = options.platform ?? process.platform;
  const uid = options.uid !== undefined ? options.uid : typeof process.getuid === "function" ? process.getuid() : null;
  const path = join(dir, name);
  try {
    const folder = lstatSync(dir);
    const file = lstatSync(path);
    if (!folder.isDirectory() || !file.isFile() || file.size > MAX_BYTES) return null;
    if (platform !== "win32" && uid !== null) {
      if (folder.uid !== uid || (folder.mode & 0o022) !== 0) return null;
      if (file.uid !== uid || (file.mode & 0o077) !== 0) return null;
    }
    const link = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (!link || typeof link !== "object" || typeof link.conversation !== "string" || link.conversation.toLowerCase() !== conversation) return null;
    const address = antigravityLoopbackAddress(link.address);
    if (!address || !isAntigravityToken(link.token)) return null;
    if (link.pid !== undefined && (typeof link.pid !== "number" || !Number.isInteger(link.pid) || link.pid <= 1)) return null;
    const at = typeof link.at === "string" ? Date.parse(link.at) : Number.NaN;
    return {
      conversation,
      pid: typeof link.pid === "number" ? link.pid : null,
      address,
      cwd: typeof link.cwd === "string" && isAbsolute(link.cwd) ? link.cwd : null,
      place: parseInboxPlace(link.place),
      writtenAt: Number.isFinite(at) ? Math.min(at, file.mtimeMs) : file.mtimeMs,
    };
  } catch {
    return null;
  }
}

/** Whether this user's process with this pid runs (another user's does not count). */
export function ownPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** One `ps` read of a process: how long it has run (ms) and its command; null when `ps` could not say. */
export type AgyProcessRead = (pid: number) => { elapsedMs: number; command: string } | null;

/** `ps`'s `etime`: `[[dd-]hh:]mm:ss`, in ms; null when it is not that. */
export function etimeMs(value: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(value.trim());
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

const psProcess: AgyProcessRead = (pid) => {
  const run = spawnSync("ps", ["-o", "etime=,command=", "-p", String(pid)], { encoding: "utf8", timeout: 1000, env: childEnv(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  if (run.error || run.status !== 0) return null;
  const match = /^\s*(\S+)\s+(.*)$/.exec(run.stdout.trim());
  const elapsedMs = match ? etimeMs(match[1]!) : null;
  return match && elapsedMs !== null ? { elapsedMs, command: match[2]! } : null;
};

/**
 * Whether a hand-over's pid is its agy, now: `yes`, `no` (not running, another user's, not agy, or started after the
 * hand-over was written: a reused pid), or `unknown` (`ps` could not say: asked again later). A hand-over with no pid
 * is `yes` here (its port is asked instead). Windows has no `ps`: running as this user is enough there.
 */
export function antigravityHandoverAgy(
  handover: Pick<AntigravityHandover, "pid" | "writtenAt">,
  options: { read?: AgyProcessRead; alive?: (pid: number) => boolean; now?: () => number; platform?: NodeJS.Platform } = {},
): "yes" | "no" | "unknown" {
  if (handover.pid === null) return "yes";
  if (!(options.alive ?? ownPidAlive)(handover.pid)) return "no";
  if ((options.platform ?? process.platform) === "win32") return "yes";
  const seen = (options.read ?? psProcess)(handover.pid);
  if (!seen) return "unknown";
  if (basename(seen.command.split(/\s+/)[0] ?? "") !== "agy") return "no";
  const startedAt = (options.now ?? Date.now)() - seen.elapsedMs;
  return startedAt <= handover.writtenAt + START_SLACK_MS ? "yes" : "no";
}

export interface AntigravityHandovers {
  /** Whether the conversation's hand-over stands and its agy runs (in memory and a signal-0 check; no file read). */
  holds(conversation: string): boolean;
  /** The command wrote a hand-over: look at it now. */
  notice(conversation?: string): Promise<void>;
  /** One look now (tests; the timer runs it on its own). */
  look(): Promise<void>;
  stop(): void;
}

export function createAntigravityHandovers(options: {
  linksDir: string;
  /** Lists the conversation if the Inbox can deliver to it (`antigravityHandoverAdmit`); true when listed. */
  admit: (handover: AntigravityHandover) => Promise<boolean>;
  /** Its hand-over ended: the list drops it. */
  gone: (conversation: string) => void;
  lookMs?: number;
  retryMs?: number;
  now?: () => number;
  platform?: NodeJS.Platform;
  uid?: number | null;
  read?: AgyProcessRead;
  alive?: (pid: number) => boolean;
  portRefuses?: (address: string) => Promise<boolean>;
  /** Start looking (a first look and the timer). Default true. */
  start?: boolean;
}): AntigravityHandovers {
  const now = options.now ?? Date.now;
  const alive = options.alive ?? ownPidAlive;
  const portRefuses = options.portRefuses ?? ((address: string) => antigravityPortRefuses(address));
  /** The conversations listed from their hand-over. */
  const held = new Map<string, AntigravityHandover>();
  /** Each file as last looked at (`mtime:size:ino`), so an unchanged one is not read again. */
  const looked = new Map<string, string>();
  /** A hand-over the server did not answer for: not asked again before this. */
  const retryAt = new Map<string, number>();
  const forced = new Set<string>();
  let folderMark: string | null = null;
  let stopped = false;

  const drop = (conversation: string) => {
    if (!held.delete(conversation)) return;
    try {
      options.gone(conversation);
    } catch {}
  };

  const lookOnce = async (): Promise<void> => {
    let mark: string | null = null;
    try {
      const st = statSync(options.linksDir);
      mark = `${st.mtimeMs}:${st.ino}`;
    } catch {
      mark = null;
    }
    const due = [...retryAt.values()].some((at) => at <= now());
    if (mark !== folderMark || forced.size > 0 || due) {
      folderMark = mark;
      let names: string[] = [];
      try {
        names = mark === null ? [] : readdirSync(options.linksDir).filter((name) => name.endsWith(".json"));
      } catch {
        names = [];
      }
      const present = new Set<string>();
      for (const name of names) {
        if (stopped) return;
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
        const handover = readAntigravityHandover(options.linksDir, name, { platform: options.platform, uid: options.uid });
        const agy = handover ? antigravityHandoverAgy(handover, { read: options.read, alive, now, platform: options.platform }) : "no";
        if (!handover || agy === "no") {
          looked.set(conversation, fileMark);
          drop(conversation);
          continue;
        }
        if (agy === "unknown") {
          retryAt.set(conversation, now() + (options.retryMs ?? INBOX_ANTIGRAVITY_HANDOVER_RETRY_MS));
          continue;
        }
        let listed = false;
        try {
          listed = await options.admit(handover);
        } catch {
          listed = false;
        }
        looked.set(conversation, fileMark);
        if (listed) held.set(conversation, handover);
        else {
          drop(conversation);
          retryAt.set(conversation, now() + (options.retryMs ?? INBOX_ANTIGRAVITY_HANDOVER_RETRY_MS));
        }
      }
      forced.clear();
      for (const conversation of [...looked.keys()]) if (!present.has(conversation)) looked.delete(conversation);
      for (const conversation of [...retryAt.keys()]) if (!present.has(conversation)) retryAt.delete(conversation);
      for (const conversation of [...held.keys()]) if (!present.has(conversation)) drop(conversation);
    }
    // Each look: an agy that exited ends its hand-over at once; one with no pid, when its port refuses.
    for (const [conversation, handover] of [...held]) {
      if (handover.pid !== null ? !alive(handover.pid) : await portRefuses(handover.address)) {
        looked.delete(conversation);
        drop(conversation);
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
  if (options.start !== false) {
    // At start: every conversation whose agy still runs is listed again.
    setTimeout(() => void look(), 0);
    timer = setInterval(() => void look(), options.lookMs ?? INBOX_ANTIGRAVITY_HANDOVER_LOOK_MS);
    (timer as { unref?: () => void }).unref?.();
  }

  return {
    holds: (conversation) => {
      const handover = held.get(conversation);
      return !!handover && (handover.pid === null || alive(handover.pid));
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
 * How a valid hand-over lists its conversation: the same steps as its Inbox tool call (inbox.ts `noteMcpPresence`):
 * the wake notes it (product CLI) and looks it up; when a server holds it, it is a live wake-only session in the
 * folder the command ran in (its project) and its Rex pane, named by its conversation's title.
 */
export function antigravityHandoverAdmit(parts: {
  wake: { noteHandover(session: string): void; wakes(host: unknown, session: unknown, meta: unknown): Promise<boolean> };
  live: { seenWakeOnly(session: string, host: string, projectPath: unknown, said?: { place?: InboxPlace | null }): Promise<void> };
  names?: { refresh(session: string): Promise<void> };
}): (handover: AntigravityHandover) => Promise<boolean> {
  return async (handover) => {
    parts.wake.noteHandover(handover.conversation);
    if (!(await parts.wake.wakes(INBOX_ANTIGRAVITY_HOST, handover.conversation, undefined))) return false;
    await parts.live.seenWakeOnly(handover.conversation, INBOX_ANTIGRAVITY_HOST, handover.cwd ?? undefined, handover.place ? { place: handover.place } : {});
    void parts.names?.refresh(handover.conversation).catch(() => {});
    return true;
  };
}
