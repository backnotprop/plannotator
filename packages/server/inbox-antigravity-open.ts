/**
 * Which agy CLI conversations are open now, and the server of the agy that has each one open.
 *
 * Every running agy writes `~/.gemini/antigravity-cli/daemon/cli_<port>.json` (pid, port, token). Its server answers
 * "found" for every stored conversation, open there or not, and a message sent to one that is not open there runs a
 * turn nobody sees. So a server's answer never says where a conversation is open. The presence lock does: agy keeps
 * `presence/<conversation>.lock` open while the conversation is on its screen, moves to another file when the person
 * switches, and a second agy on the same conversation gets none. The process that has the file open is the one asked
 * and the one sent to; with none, nothing is sent through these files.
 *
 * A read that fails or runs out of time is "unknown": what was known stays (signal 0 still ends an agy that exited),
 * and nothing is sent on it. The token is read from the file at each lookup and is never kept in this module.
 *
 * macOS (`lsof`) and Linux (`/proc`). Elsewhere nothing is found here, and the hand-over is the only way in.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync } from "node:fs";
import { readdir, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { INBOX_ANTIGRAVITY_HOST, isAntigravityConversationId } from "@plannotator/core/inbox-types";
import { childEnv } from "@plannotator/shared/child-env";
import { ownPidState, type OwnPidState } from "./inbox-antigravity-handovers";
import { readAntigravityServerFile } from "./inbox-antigravity-link-file";

export const INBOX_ANTIGRAVITY_OPEN_LOOK_MS = 10_000;
const ADMIT_RETRY_MAX_MS = 60_000;
const READ_TIMEOUT_MS = 2_000;
/** After its time a read has this long to end by itself: a blocked Inbox still hears an answer that was already there. */
const READ_GRACE_MS = 1_000;
/** A read this recent answers a send too: a burst of replies shares one. */
const FRESH_MS = 1_000;
/** The most conversations remembered as once open. */
const SEEN_MAX = 500;
const UNKNOWN_LIMIT = 3;
const UNKNOWN_SLOW_MS = 60_000;

/** The conversations each of these processes has open; a process it could not read is absent, null when none could be. */
export type AntigravityOpenRead = (pids: readonly number[], presenceDir: string) => Promise<Map<number, Set<string>> | null>;

function conversationOfLock(path: string, presenceDir: string): string | null {
  if (!path.endsWith(".lock") || dirname(path) !== presenceDir) return null;
  const id = basename(path, ".lock").toLowerCase();
  return isAntigravityConversationId(id) ? id : null;
}

/** `lsof -Fpn` output: one entry per process it names. */
export function parseLsofPresence(stdout: string, presenceDir: string): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  let current: Set<string> | null = null;
  for (const line of stdout.split("\n")) {
    if (/^p\d+$/.test(line)) out.set(Number(line.slice(1)), (current = new Set()));
    else if (line.startsWith("n")) {
      const id = conversationOfLock(line.slice(1), presenceDir);
      if (id) current?.add(id);
    }
  }
  return out;
}

function lsofPresence(pids: readonly number[], presenceDir: string): Promise<Map<number, Set<string>> | null> {
  return new Promise((resolve) => {
    let out = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let child: ChildProcess;
    const finish = (value: Map<number, Set<string>> | null) => {
      if (timer) clearTimeout(timer);
      resolve(value && value.size > 0 ? value : null);
    };
    try {
      child = spawn("/usr/sbin/lsof", ["-nPw", "-a", "-p", pids.join(","), "-d", "^txt,^cwd", "-Fpn"], {
        // Any other locale prints a path's non-ASCII bytes as `\xc3`.
        env: { ...childEnv(), LC_ALL: "en_US.UTF-8" },
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      return finish(null);
    }
    // Only killed here, decided at `close`: after a blocked moment this can fire with a whole answer still to be read.
    timer = setTimeout(() => void child.kill("SIGKILL"), READ_TIMEOUT_MS);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => void (out += chunk));
    child.once("error", () => finish(null));
    // It exits 1 when any one pid is gone, with the others' lines written: only a killed run says nothing.
    child.once("close", (code) => finish(code === null ? null : parseLsofPresence(out, presenceDir)));
  });
}

async function procPresence(pids: readonly number[], presenceDir: string): Promise<Map<number, Set<string>> | null> {
  const out = new Map<number, Set<string>>();
  await Promise.all(
    pids.map(async (pid) => {
      try {
        const fds = await readdir(`/proc/${pid}/fd`);
        const paths = await Promise.all(fds.map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")));
        out.set(pid, new Set(paths.flatMap((path) => conversationOfLock(path, presenceDir) ?? [])));
      } catch {}
    }),
  );
  return out.size > 0 ? out : null;
}

export interface AntigravityOpen {
  /** Whether a running agy has the conversation open, as last read (in memory and a signal-0 check). */
  holds(conversation: string): boolean;
  /**
   * Where that agy's server is; null when no agy has it open, "unknown" when that could not be read. A read under
   * FRESH_MS old answers it, except with `again`: a new read, begun after this call.
   */
  serverOf(conversation: string, again?: boolean): Promise<{ address: string; token: string } | null | "unknown">;
  /** Whether agy `pid` has the conversation open: `here`, `elsewhere` (it has another one open instead), or null (not known). */
  at(conversation: string, pid: number | null): "here" | "elsewhere" | null;
  /** Read now, list what opened and end what closed. */
  look(): Promise<void>;
  stop(): void;
}

export function createAntigravityOpen(options: {
  /** agy's data folder (`~/.gemini/antigravity-cli`); null: not to be read (a test run in the person's home). */
  dataDir: () => string | null;
  /** Whether the Inbox has heard of any agy conversation, so there is something to look for. */
  any: () => boolean;
  /** Whether the Inbox has heard of this one. Only those are ever listed. */
  knows: (conversation: string) => boolean;
  /** Lists it if its server answers for it: whether it did. */
  admit: (conversation: string) => Promise<boolean>;
  /** No agy has it open any more. Said at every look: a turn still running in it can call the Inbox after it closed. */
  gone: (conversation: string) => void;
  now?: () => number;
  platform?: NodeJS.Platform;
  uid?: number | null;
  read?: AntigravityOpenRead;
  alive?: (pid: number) => OwnPidState;
  readTimeoutMs?: number;
  start?: boolean;
}): AntigravityOpen {
  const now = options.now ?? Date.now;
  const platform = options.platform ?? process.platform;
  const alive = options.alive ?? ownPidState;
  const readOpen = options.read ?? (platform === "darwin" ? lsofPresence : platform === "linux" ? procPresence : null);
  /** Each running agy's open conversations and its server file's name, as last read. */
  const agys = new Map<number, { file: string; open: Set<string> }>();
  const holder = new Map<string, number>();
  /** Every conversation once open, and whether it was listed since it last opened. */
  const seen = new Map<string, boolean>();
  /** Processes a read could not tell about: what they have open is listed again (which sends what waits) once one can. */
  const lapsed = new Set<number>();
  /** Open ones whose server did not answer: asked again at the next look, then less often. */
  const refused = new Map<string, { until: number; wait: number }>();
  let answered = new Set<number>();
  let readAt = -Infinity;
  let unknowns = 0;
  let nextTry = 0;
  let stopped = false;

  const serverFiles = (dir: string): Map<number, { file: string; at: number }> => {
    const out = new Map<number, { file: string; at: number }>();
    let names: string[] = [];
    try {
      names = readdirSync(join(dir, "daemon"));
    } catch {}
    for (const name of names) {
      const server = readAntigravityServerFile(join(dir, "daemon"), name, { platform, uid: options.uid });
      // Of two files that name one process, the newer: an earlier agy left the other, and its pid was used again.
      if (server && alive(server.pid) === "alive" && server.at >= (out.get(server.pid)?.at ?? 0)) out.set(server.pid, { file: name, at: server.at });
    }
    return out;
  };

  const readOnce = async (): Promise<void> => {
    const dir = options.dataDir();
    const files = dir === null || !readOpen ? new Map<number, { file: string; at: number }>() : serverFiles(dir);
    let shown: Map<number, Set<string>> | null = null;
    if (files.size > 0 && (unknowns < UNKNOWN_LIMIT || now() >= nextTry)) {
      try {
        const timeout = options.readTimeoutMs ?? READ_TIMEOUT_MS;
        shown = await Promise.race([realpath(join(dir!, "presence")).then((presence) => readOpen!([...files.keys()], presence)), sleep(timeout).then(() => sleep(Math.min(timeout, READ_GRACE_MS))).then(() => null)]);
      } catch {}
      if (shown) unknowns = 0;
      else if (++unknowns >= UNKNOWN_LIMIT) nextTry = now() + UNKNOWN_SLOW_MS;
    }
    for (const pid of [...agys.keys()]) if (!files.has(pid)) agys.delete(pid);
    for (const [pid, { file }] of files) agys.set(pid, { file, open: shown?.get(pid) ?? agys.get(pid)?.open ?? new Set() });
    answered = new Set([...files.keys()].filter((pid) => shown?.has(pid)));
    for (const pid of lapsed) if (!agys.has(pid)) lapsed.delete(pid);
    for (const pid of agys.keys()) if (!answered.has(pid)) lapsed.add(pid);
    const claims = new Map<string, number[]>();
    for (const [pid, { open }] of agys) for (const id of open) claims.set(id, [...(claims.get(id) ?? []), pid]);
    const before = new Map(holder);
    holder.clear();
    for (const [id, pids] of claims) {
      // Two at once: agy tries a lock when it opens a conversation another one has. The one that had it still does.
      const pid = pids.length === 1 ? pids[0] : pids.find((one) => one === before.get(id));
      if (pid === undefined) continue;
      holder.set(id, pid);
      if (!seen.has(id)) seen.set(id, false);
    }
    for (const id of seen.keys()) {
      if (seen.size <= SEEN_MAX) break;
      if (!holder.has(id)) seen.delete(id);
    }
    readAt = now();
  };
  let reading: Promise<void> | null = null;
  const read = (): Promise<void> => (reading ??= readOnce().finally(() => void (reading = null)));

  const holds = (conversation: string): boolean => {
    const pid = holder.get(conversation.toLowerCase());
    return pid !== undefined && alive(pid) === "alive";
  };

  const lookOnce = async (): Promise<void> => {
    if (!options.any()) return;
    await read();
    for (const id of [...seen.keys()]) {
      if (holds(id) || !options.knows(id)) continue;
      seen.set(id, false);
      options.gone(id);
    }
    for (const [id, pid] of holder) if (lapsed.has(pid) && answered.has(pid)) seen.set(id, false);
    for (const pid of answered) lapsed.delete(pid);
    for (const id of [...refused.keys()]) if (!holder.has(id)) refused.delete(id);
    for (const id of [...holder.keys()]) {
      if (stopped) return;
      if (seen.get(id) || !options.knows(id) || (refused.get(id)?.until ?? 0) > now()) continue;
      if (await options.admit(id).catch(() => false)) {
        seen.set(id, true);
        refused.delete(id);
        continue;
      }
      const wait = Math.min((refused.get(id)?.wait ?? 0) * 2 || INBOX_ANTIGRAVITY_OPEN_LOOK_MS / 2, ADMIT_RETRY_MAX_MS);
      refused.set(id, { until: now() + wait, wait });
    }
  };
  let looking: Promise<void> | null = null;
  const look = (): Promise<void> => (stopped ? Promise.resolve() : (looking ??= lookOnce().catch(() => {}).finally(() => void (looking = null))));

  let timer: ReturnType<typeof setInterval> | null = null;
  if (options.start !== false && readOpen) {
    setTimeout(() => void look(), 0);
    timer = setInterval(() => void look(), INBOX_ANTIGRAVITY_OPEN_LOOK_MS);
    (timer as { unref?: () => void }).unref?.();
  }

  return {
    holds,
    serverOf: async (conversation, again = false) => {
      if (again) {
        await reading;
        await read();
      } else if (now() - readAt > FRESH_MS || answered.size < agys.size) await read();
      const pid = holder.get(conversation.toLowerCase());
      if (pid === undefined) return answered.size < agys.size ? "unknown" : null;
      if (!answered.has(pid)) return "unknown";
      const dir = options.dataDir();
      const file = agys.get(pid)?.file;
      const server = dir && file ? readAntigravityServerFile(join(dir, "daemon"), file, { platform, uid: options.uid }) : null;
      return server?.pid === pid && alive(pid) === "alive" ? { address: server.address, token: server.token } : null;
    },
    at: (conversation, pid) => {
      const open = pid === null ? undefined : agys.get(pid)?.open;
      return !open || open.size === 0 ? null : open.has(conversation.toLowerCase()) ? "here" : "elsewhere";
    },
    look,
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
    },
  };
}

/**
 * How an open conversation is listed: as its hand-over would list it (`antigravityHandoverAdmit`), in the project it
 * last wrote in and as last heard then; one already listed keeps its own.
 */
export function antigravityOpenAdmit(parts: {
  wake: {
    noteHandover(session: string): void;
    noteToolCall(session: string, meta: unknown): void;
    wakes(host: unknown, session: unknown, meta: unknown): Promise<boolean>;
  };
  live: { seenWakeOnly(session: string, host: string, projectPath: unknown, said?: { at?: number }): Promise<void> };
  /** Where and when it last wrote here. */
  wrote: (conversation: string) => { root: string | undefined; at: number } | null;
  names?: { refresh(session: string): Promise<void> };
}): (conversation: string) => Promise<boolean> {
  return async (conversation) => {
    parts.wake.noteHandover(conversation);
    if (!(await parts.wake.wakes(INBOX_ANTIGRAVITY_HOST, conversation, undefined))) return false;
    parts.wake.noteToolCall(conversation, undefined);
    const last = parts.wrote(conversation);
    await parts.live.seenWakeOnly(conversation, INBOX_ANTIGRAVITY_HOST, last?.root, { at: last?.at ?? Date.now() });
    void parts.names?.refresh(conversation).catch(() => {});
    return true;
  };
}
