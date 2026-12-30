/**
 * Plannotator Inbox registry: `${dataDir}/inbox/inbox.json`.
 *
 * `{ v, pid, port, url, version, token, serverSession, startedAt, follows?, home?, tailnet?, lan?, tailscale? }`, mode
 * 0600, written by the Inbox server when it starts and LEFT IN PLACE when it
 * exits, so a person who ran the Inbox once has it found by every agent
 * session, and a caller can start it again on the port it last had.
 *
 *  - Found: the file exists.
 *  - Read on every call: callers never cache the port or token.
 *  - The token rotates on every start; it guards the connection routes only.
 *  - Running: the health answer on that port carries this entry's
 *    `serverSession`. Stopped: a dead pid with no health answer, an answer
 *    from a different `serverSession` (the port was reused), or a live pid
 *    with nothing listening (a reused pid). A stopped Inbox is started with
 *    `plannotator inbox --background`. Busy: a live pid whose port takes the
 *    request but does not answer in time; callers wait, never start a second
 *    writer on the store. Out of reach (`inboxOutOfReach`): stopped with a
 *    live pid, read by a process that cannot reach loopback (an agent's
 *    sandbox), or a record it may not read (`inboxUnreachable`); callers
 *    refuse to start one.
 *
 * The Inbox never registers in `sessions/`, so it never holds auto-update back
 * (auto-update skips while another live pid is registered there).
 */

import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join, resolve } from "node:path";
import { isInboxHealth, type InboxHealth } from "@plannotator/core/inbox-types";
import { inboxDir } from "./schema";
import { INBOX_OFF_LINE } from "./connection";
import { processMatchesEntry, proveInboxProcess, readProcessInfo, type ProcessInfo } from "./process-proof";
import { INBOX_DB_FILE, INBOX_RETURN_PARTIAL } from "./store-log/sqlite-return/names";
import { directFetchInit } from "../loopback-proxy";

export const INBOX_REGISTRY_FILE = "inbox.json";
export const INBOX_START_LOCK = "start.lock";
/** A start lock older than this belongs to a starter that died. */
export const INBOX_START_LOCK_STALE_MS = 30_000;

export interface InboxRegistryEntry {
  v: 1;
  pid: number;
  port: number;
  url: string;
  version: string;
  token: string;
  serverSession: string;
  startedAt: string;
  /**
   * The port this Inbox wanted (additive, #4148): the person's `inboxPort` / PLANNOTATOR_INBOX_PORT, else the one the
   * runs before kept. It differs from `port` only for a run that found it busy; the next start tries it first again,
   * so one busy start never makes the stand-in port the lasting one.
   */
  home_port?: number;
  /**
   * "Reach from my tailnet" is on (adr/implementation/inbox-mobile.md,
   * section 1): the tailnet HTTPS port and the door-only listener's loopback
   * port it publishes (reused at the next start when free). Absent: off.
   */
  tailnet?: { https_port: number; door_port?: number };
  /**
   * "Reach from this Wi-Fi" (adr/implementation/inbox-mobile.md, section 3):
   * the LAN listener's port, kept when the switch goes off so on again and
   * the next start reuse it when free, and the switch (`on: false` once
   * switched off; absent means on, as P2 wrote it). Absent: never switched on.
   */
  lan?: { port: number; on?: boolean };
  /**
   * "Over your tailnet" (`plannotator inbox --tailscale`, PLANNOTATOR_INBOX_TAILSCALE,
   * config.json `inboxTailscale`): present while publishing is on.
   * `url` is the tailnet address while the publication works, `error` why
   * not when it does not. `https_port` + `proxy_port` name the serve mapping
   * this Inbox made (the HTTPS port is the Inbox's own port, the proxy port
   * its tailnet-only loopback listener), kept after a stop whose take-down
   * failed so the next start or `uninstall --purge` can take it down.
   */
  /**
   * `relay_port` (additive): the prototype relay's mapping (inbox-tailscale.ts), `tailscale serve --https=<relay_port>`
   * pointed at the loopback listener on the same port number; recorded before it is made, taken down like the window's.
   */
  /**
   * `made` (additive): the proxy ports this Inbox pointed its mapping on `https_port` at, newest last (at most 3), kept
   * through take-downs and failed publishes until the switch goes off (inbox-tailscale.ts): a mapping on that port to
   * one of them, where a connect is refused now, is the Inbox's own and is re-pointed rather than refused.
   */
  tailscale?: { url: string | null; error: string | null; https_port?: number; proxy_port?: number; relay_port?: number; made?: { https_port: number; proxy_ports: number[] } };
  cloudflare_access?: {
    url: string | null;
    error: string | null;
    port?: number;
    tunnel?: { state: string; pid: number | null; connections: number; restarts: number; error: string | null };
  };
  /**
   * The runs of this data folder before this one (additive): their `serverSession`s, newest first, at most
   * `INBOX_SESSION_LINEAGE_MAX` (`inboxSessionLineage`). A window left open across a restart proves with it that
   * the Inbox now answering is the same data it loaded from, and keeps writing without a reload.
   */
  follows?: string[];
  /** The `inbox/` folder this entry was written in, as device and inode (additive; `inboxHome`): a copy has another. */
  home?: string;
}

/** How many earlier runs an entry names (`follows`): a window that slept through more restarts than this reloads, as before. */
export const INBOX_SESSION_LINEAGE_MAX = 8;

/** The `inbox/` folder's identity (device:inode), or null where it cannot be read. A copied or restored folder has another. */
export function inboxHome(dataDir: string): string | null {
  try {
    const stat = statSync(inboxDir(dataDir));
    // Not the birth time: where the filesystem keeps none it reads as the change time, which every write here moves.
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

/**
 * The earlier runs a starting Inbox follows: the last entry's session, then the runs that one followed. Only when
 * that entry was written in this very folder (`home`): an entry with no `home` (an older Inbox wrote it), another
 * folder's (the data dir was copied, or restored from a backup) or an unreadable folder starts the line again, so
 * a window of the other Inbox is never taken for this one's.
 */
export function inboxSessionLineage(previous: Pick<InboxRegistryEntry, "serverSession" | "follows" | "home"> | null, home: string | null): string[] {
  if (!previous || !home || previous.home !== home) return [];
  const earlier = Array.isArray(previous.follows) ? previous.follows.filter((s): s is string => typeof s === "string" && s !== "") : [];
  return [previous.serverSession, ...earlier].slice(0, INBOX_SESSION_LINEAGE_MAX);
}

export function inboxRegistryPath(dataDir: string): string {
  return join(inboxDir(dataDir), INBOX_REGISTRY_FILE);
}

/** A fresh connection token: 32 random bytes as hex. */
export function createInboxToken(): string {
  return randomBytes(32).toString("hex");
}

function isEntry(value: unknown): value is InboxRegistryEntry {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.v === 1 &&
    typeof v.pid === "number" &&
    Number.isInteger(v.pid) &&
    v.pid > 0 &&
    typeof v.port === "number" &&
    Number.isInteger(v.port) &&
    v.port > 0 &&
    v.port < 65536 &&
    typeof v.url === "string" &&
    typeof v.version === "string" &&
    typeof v.token === "string" &&
    v.token.length >= 32 &&
    typeof v.serverSession === "string" &&
    typeof v.startedAt === "string"
  );
}

/** The line a start prints when this run is not on the port it wanted, else null. */
export function inboxPortMovedLine(entry: Pick<InboxRegistryEntry, "port" | "home_port">): string | null {
  if (!entry.home_port || entry.home_port === entry.port) return null;
  return `The Inbox could not take its port ${entry.home_port} (in use), so it runs on ${entry.port} this time; it tries ${entry.home_port} again at its next start.`;
}

/** The registry entry, or null when there is none or it does not parse. */
export function readInboxRegistry(dataDir: string): InboxRegistryEntry | null {
  try {
    const value = JSON.parse(readFileSync(inboxRegistryPath(dataDir), "utf8"));
    return isEntry(value) ? value : null;
  } catch {
    return null;
  }
}

/** Write the entry atomically (temp file, then rename), owner-only. */
export function writeInboxRegistry(dataDir: string, entry: InboxRegistryEntry): void {
  const dir = inboxDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = inboxRegistryPath(dataDir);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(temp, 0o600);
  } catch {
    // Best effort where the filesystem has no modes.
  }
  renameSync(temp, path);
}

/**
 * The running Inbox `serverSession` rewriting its own entry (a tailnet or
 * Wi-Fi change), from the entry in the file: `change` gets a copy and the
 * result is written, only while the file still names `serverSession`. False,
 * and nothing written, when the file is gone (the data folder was removed:
 * never make it again) or names another Inbox (one that started since owns
 * the file: a stopping Inbox must not rewrite its successor's entry).
 *
 * Read, then write: not atomic across processes. An Inbox that writes its
 * own entry between the read and the rename (a start overlapping this one's
 * stop, within one file read) is overwritten with this Inbox's entry. The
 * newer Inbox's data-gone check then finds another session in the file and
 * exits, and the next agent call starts a fresh Inbox: a lost start, never
 * two writers on the store and never a dead pid left for callers to wait on
 * (this Inbox is stopping). Closing it would take a lock around every write.
 */
export function updateOwnInboxRegistry(
  dataDir: string,
  serverSession: string,
  change: (entry: InboxRegistryEntry) => void,
): boolean {
  const current = readInboxRegistry(dataDir);
  if (current?.serverSession !== serverSession) return false;
  const entry = { ...current };
  change(entry);
  writeInboxRegistry(dataDir, entry);
  return true;
}

/** What the running Inbox's data-gone check saw (`probeInboxData`). */
export type InboxDataProbe =
  | { state: "ok" }
  /** Its data is gone: the reason, for stderr. */
  | { state: "gone"; reason: string }
  /** Could not tell (a permission, an I/O error, a file being replaced): neither a miss nor a pass. */
  | { state: "unknown"; detail: string };

function errnoOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

const isMissing = (code: string | undefined) => code === "ENOENT" || code === "ENOTDIR";

/**
 * Whether the running Inbox `serverSession` still has its data: `inbox.json`
 * exists and names it. Gone ONLY on evidence: the file (or a folder above
 * it) does not exist (ENOENT, ENOTDIR), or it parses and names another
 * Inbox. Any other failure (EACCES, EIO, ESTALE, EMFILE, EBUSY, a file that
 * does not parse) is unknown: a network mount waking up or a permission
 * change must never end an Inbox. Not the folder's device and inode: a
 * remount after sleep or a data dir reached through a moved copy's symlink
 * changes them while the Inbox and its file are fine.
 *
 * Unlike `readInboxRegistry` (null on anything, for callers that only ask
 * "is there an entry"), this keeps the errno.
 */
export function probeInboxData(dataDir: string, serverSession: string): InboxDataProbe {
  const dir = inboxDir(dataDir);
  const path = inboxRegistryPath(dataDir);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = errnoOf(error);
    if (!isMissing(code)) return { state: "unknown", detail: `${path}: ${code ?? String(error)}` };
    let folderGone = false;
    try {
      statSync(dir);
    } catch (folderError) {
      folderGone = isMissing(errnoOf(folderError));
    }
    return { state: "gone", reason: folderGone ? `its data folder ${dir} is gone` : `${path} is gone` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state: "unknown", detail: `${path} does not parse` };
  }
  if (!isEntry(value)) return { state: "unknown", detail: `${path} is not an Inbox entry` };
  if (value.serverSession !== serverSession) return { state: "gone", reason: `another Inbox (pid ${value.pid}) owns ${dir} now` };
  return { state: "ok" };
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

type HealthProbe =
  | { kind: "health"; health: InboxHealth }
  /** Something accepted the request but did not answer in time. */
  | { kind: "timeout" }
  /** Refused, or an answer that is not an Inbox's. */
  | { kind: "none" };

async function probeInboxHealth(port: number, timeoutMs: number): Promise<HealthProbe> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/inbox/health`, directFetchInit({
      signal: AbortSignal.timeout(timeoutMs),
    }));
    if (!response.ok) return { kind: "none" };
    const body: unknown = await response.json();
    return isInboxHealth(body) ? { kind: "health", health: body } : { kind: "none" };
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    return name === "TimeoutError" || name === "AbortError" ? { kind: "timeout" } : { kind: "none" };
  }
}

/** `GET /api/inbox/health` on the entry's loopback port, or null when nothing answers as an Inbox. */
export async function fetchInboxHealth(port: number, timeoutMs = 2000): Promise<InboxHealth | null> {
  const probe = await probeInboxHealth(port, timeoutMs);
  return probe.kind === "health" ? probe.health : null;
}

export type InboxStatus =
  | { state: "missing" }
  | { state: "stopped"; entry: InboxRegistryEntry; reason: "dead_pid" | "no_answer" | "other_session" }
  /**
   * The registry's pid is alive and its port accepted the health request but
   * did not answer in time: an Inbox that is busy or paused, not a stopped
   * one. Starting another would put a second writer on the store, so callers
   * wait for it instead.
   */
  | { state: "busy"; entry: InboxRegistryEntry }
  | { state: "running"; entry: InboxRegistryEntry; health: InboxHealth };

/** Read the registry and check it against the process and the port. */
export async function inboxStatus(dataDir: string, timeoutMs = 2000): Promise<InboxStatus> {
  const entry = readInboxRegistry(dataDir);
  if (!entry) return { state: "missing" };
  const probe = await probeInboxHealth(entry.port, timeoutMs);
  if (probe.kind === "health") {
    if (probe.health.serverSession === entry.serverSession) return { state: "running", entry, health: probe.health };
    return { state: "stopped", entry, reason: "other_session" };
  }
  if (!isPidAlive(entry.pid)) return { state: "stopped", entry, reason: "dead_pid" };
  // A live pid whose port takes the connection but never answers is a busy or
  // paused Inbox; a live pid with nothing listening is a reused pid.
  return probe.kind === "timeout" ? { state: "busy", entry } : { state: "stopped", entry, reason: "no_answer" };
}

/**
 * Whether this process can reach loopback at all: it opens a port on 127.0.0.1 and connects to it. An agent's
 * sandbox can block that (macOS `sandbox-exec`, a container shell); there every health check fails as if nothing
 * listened.
 */
export function loopbackReachable(timeoutMs = 1000): Promise<boolean> {
  return new Promise((done) => {
    let settled = false;
    const server = createServer((socket) => socket.destroy());
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      done(reachable);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    server.on("error", () => finish(false));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return finish(false);
      const socket = connect({ host: "127.0.0.1", port: address.port }, () => {
        socket.destroy();
        finish(true);
      });
      socket.on("error", () => finish(false));
    });
  });
}

/**
 * A record `inboxStatus` reads as stopped with `no_answer` (a live pid, nothing answering on its port) is a reused
 * pid only where this process can reach loopback. Where it cannot, that Inbox may be running and out of reach from
 * here, and starting one would put a second Inbox on its store and end the person's (its data-gone check).
 *
 * Out of reach: the pid is alive, is not this process (the window's Restart, which stopped listening itself), is
 * not shown by `ps` to be another program (a sandbox may not run `ps`; then it counts as the Inbox), and this
 * process cannot reach a loopback port it opens itself. Answers the health request's error then, null otherwise.
 */
export async function inboxOutOfReach(
  entry: Pick<InboxRegistryEntry, "pid" | "port" | "startedAt">,
  deps: { loopback?: () => Promise<boolean>; processInfo?: (pid: number) => ProcessInfo | null } = {},
): Promise<string | null> {
  if (entry.pid === process.pid || !isPidAlive(entry.pid)) return null;
  const info = (deps.processInfo ?? readProcessInfo)(entry.pid);
  if (info && !processMatchesEntry(info, entry)) return null;
  let detail: string;
  try {
    await fetch(`http://127.0.0.1:${entry.port}/api/inbox/health`, directFetchInit({ signal: AbortSignal.timeout(2000) }));
    return null;
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
  }
  return (await (deps.loopback ?? defaultLoopback)()) ? null : detail;
}

/** Under the test sandbox, `PLANNOTATOR_TEST_LOOPBACK_BLOCKED=1` stands for an agent sandbox that blocks loopback. */
function defaultLoopback(): Promise<boolean> {
  if (process.env.PLANNOTATOR_TEST_SANDBOX && process.env.PLANNOTATOR_TEST_LOOPBACK_BLOCKED === "1") return Promise.resolve(false);
  return loopbackReachable();
}

/** Refused because the Inbox is out of this process's reach (`inboxUnreachable`). */
export class InboxUnreachableError extends Error {
  constructor(readonly detail: string, what = "the running Inbox") {
    super(`Could not reach ${what}: ${detail} (if you are in a sandbox, it blocks this: run this command outside the sandbox)`);
    this.name = "InboxUnreachableError";
  }
}

/** The error when `path` is there but this process may not read it (an agent's sandbox, file modes), else null. */
export function readBlocked(path: string): InboxUnreachableError | null {
  try {
    readFileSync(path);
    return null;
  } catch (error) {
    const code = errnoOf(error);
    return code === "EPERM" || code === "EACCES" ? new InboxUnreachableError((error as Error).message, "the Inbox") : null;
  }
}

/** Why the Inbox `status` was read for is out of this process's reach: its record may not be read, or `inboxOutOfReach`. Null when it is not. */
export async function inboxUnreachable(dataDir: string, status: InboxStatus): Promise<InboxUnreachableError | null> {
  if (status.state === "missing") return readBlocked(inboxRegistryPath(dataDir));
  if (status.state !== "stopped" || status.reason !== "no_answer") return null;
  const detail = await inboxOutOfReach(status.entry);
  return detail === null ? null : new InboxUnreachableError(detail);
}

/** What a command says when the Inbox it needs could not be had (its `ensureRunning` threw). */
export function inboxEnsureFailedWords(error: unknown): string {
  if (error instanceof InboxUnreachableError) return error.message;
  // Not turned on here (turned-on.ts): the one line, as it is.
  if (error instanceof Error && error.message === INBOX_OFF_LINE) return error.message;
  return `Plannotator Inbox is not running: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * The start lock: one starter at a time, so two agents that find the Inbox
 * stopped at once do not start two writers on one store. Returns a release
 * function, or null when another starter holds a fresh lock.
 *
 * The lock folder names the processes that hold it (`holders`: the starter,
 * and the detached Inbox it started, which joins with `joinInboxStartLock`).
 * When every one of them is gone (a start that crashed: a force quit, a power
 * cut), the lock is stale at once
 * instead of after `INBOX_START_LOCK_STALE_MS`, so the next start goes ahead
 * rather than giving up with "try again". A lock with no holders file (an
 * older Plannotator's) is stale by age alone, as before.
 */
export function acquireInboxStartLock(dataDir: string): (() => void) | null {
  const dir = inboxDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, INBOX_START_LOCK);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!existsSync(lock) && createStartLock(lock)) return () => rmSync(lock, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    try {
      if (!inboxStartLockStale(dataDir) || inboxReturnRunning(dataDir)) return null;
      rmSync(lock, { recursive: true, force: true });
    } catch {
      // Gone in between: try again.
    }
  }
  return null;
}

const START_LOCK_HOLDERS = "holders";

function createStartLock(lock: string): boolean {
  const named = `${lock}.${process.pid}`;
  try {
    mkdirSync(named, { recursive: true });
    writeFileSync(join(named, START_LOCK_HOLDERS), `${process.pid}\n`, { mode: 0o600 });
    renameSync(named, lock);
    return true;
  } catch {
    if (existsSync(lock)) return false;
    mkdirSync(lock);
    try {
      appendFileSync(join(lock, START_LOCK_HOLDERS), `${process.pid}\n`, { mode: 0o600 });
    } catch {}
    return true;
  } finally {
    rmSync(named, { recursive: true, force: true });
  }
}

/** Name this process as a holder of the start lock (the detached Inbox its starter started); best effort. */
export function joinInboxStartLock(dataDir: string): void {
  try {
    appendFileSync(join(inboxDir(dataDir), INBOX_START_LOCK, START_LOCK_HOLDERS), `${process.pid}\n`, { mode: 0o600 });
  } catch {
    // No lock (released meanwhile) or no room: the lock's age decides, as before.
  }
}

/** The start lock's holders are all gone, or it is older than `INBOX_START_LOCK_STALE_MS`. Throws when there is no lock. */
export function inboxStartLockStale(dataDir: string): boolean {
  const lock = join(inboxDir(dataDir), INBOX_START_LOCK);
  if (Date.now() - statSync(lock).mtimeMs > INBOX_START_LOCK_STALE_MS) return true;
  const pids = startLockHolders(dataDir);
  return pids !== null && pids.length > 0 && !pids.some(isPidAlive);
}

/** Whether `pid` is still named in the start lock (another start that took a stale lock writes its own). */
export function holdsInboxStartLock(dataDir: string, pid: number = process.pid): boolean {
  return (startLockHolders(dataDir) ?? []).includes(pid);
}

function startLockHolders(dataDir: string): number[] | null {
  try {
    return readFileSync(join(inboxDir(dataDir), INBOX_START_LOCK, START_LOCK_HOLDERS), "utf8").split("\n").map(Number).filter((pid) => Number.isSafeInteger(pid) && pid > 0);
  } catch {
    return null;
  }
}

export function inboxReturnRunning(dataDir: string): boolean {
  const dir = inboxDir(dataDir);
  if (!existsSync(join(dir, INBOX_DB_FILE)) && !existsSync(join(dir, INBOX_RETURN_PARTIAL))) return false;
  return (startLockHolders(dataDir) ?? []).some((pid) => pid !== process.pid && isPidAlive(pid));
}

/** Wait until `check` answers non-null, polling; null on timeout. */
export async function waitForInbox<T>(check: () => Promise<T | null>, timeoutMs: number, intervalMs = 100, keepWaiting?: () => boolean): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() >= deadline && !keepWaiting?.()) return null;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** Why a record names no running Inbox of its data dir (`plannotator inbox stop` reports it; nothing is signalled). */
export type InboxStaleReason =
  /** The process it names has exited. */
  | "dead_pid"
  /** Another Inbox answers on its port. */
  | "other_session"
  /** Nothing answers on its port and the pid is not proven to be this Inbox: another program has it now (as `inboxStatus` says). */
  | "no_answer"
  /**
   * The Inbox it names runs on another data dir and refused the stop: a
   * copied data dir (a backup, a seeded sandbox) whose record names the
   * original's Inbox.
   */
  | "not_ours";

/**
 * The folder that makes an Inbox one data dir's (its `inbox/` folder: the
 * record and the store): its realpath, so two spellings of one folder
 * compare equal, and its device and inode, so two paths to one folder that
 * realpath cannot join (a bind mount, another mount namespace) do too; null
 * when it does not exist.
 */
function inboxFolderIdentity(dataDir: string): { path: string; dev: bigint; ino: bigint } | null {
  try {
    const path = realpathSync.native(inboxDir(resolve(dataDir)));
    const stat = statSync(path, { bigint: true });
    return { path, dev: stat.dev, ino: stat.ino };
  } catch {
    return null;
  }
}

/**
 * Whether a stop that names `requested` as its data dir is for the Inbox
 * running on `own` (the stop route asks). Only a clear mismatch says no:
 * both folders exist, their realpaths differ AND they are different folders
 * on disk (device and inode). So a stop is never refused on a folder that
 * cannot be read (a moved or renamed data dir), nor on one folder reached
 * two ways; a copy is another folder.
 */
export function isOwnDataDir(own: string, requested: string): boolean {
  const ownDir = inboxFolderIdentity(own);
  const requestedDir = inboxFolderIdentity(requested);
  if (!ownDir || !requestedDir || ownDir.path === requestedDir.path) return true;
  return ownDir.dev === requestedDir.dev && ownDir.ino === requestedDir.ino;
}

export type InboxStopResult =
  | { state: "not_running"; stale?: { pid: number; reason: InboxStaleReason } }
  | {
      state: "stopped";
      pid: number;
      /** What ended it: its own stop route (the clean stop), or the signal it took after ignoring that. */
      by: "stop_route" | "SIGTERM" | "SIGKILL";
      /** It was published over the tailnet by `--tailscale` for that run only (its stop route says; an older Inbox does not). */
      tailscaleRunOnly: boolean;
    }
  | {
      state: "still_running";
      pid: number;
      /**
       * `busy`: it never answered and could not be proven. `unproven`: the
       * pid could not be proven to be it, so nothing was sent. `survived`: it
       * outlived every signal.
       */
      reason: "busy" | "unproven" | "survived";
    };

export interface StopInboxOptions {
  /** How long each step waits for the process to exit. Default 5 s. */
  timeoutMs?: number;
  /**
   * `plannotator inbox stop`: also prove the pid by its process (`ps`; see
   * process-proof.ts), so an Inbox that stopped answering can still be
   * stopped, and end with SIGKILL when it outlives SIGTERM. Off
   * (uninstall --purge): only a pid the port's health answer names is
   * signalled, and only with SIGTERM.
   */
  escalate?: boolean;
}

async function waitPidGone(pid: number, timeoutMs: number): Promise<boolean> {
  return (await waitForInbox(async () => (isPidAlive(pid) ? null : true), timeoutMs)) === true;
}

/**
 * Stop the Inbox the record names. Asks first, over its token-guarded stop
 * route (the clean stop: its tailnet mappings come down), and waits for the
 * pid to exit; then SIGTERM, and with `escalate` SIGKILL. Before EVERY signal
 * the pid is proven again (`proveInboxProcess`): the port's health answers
 * with this record's pid and serverSession, or (with `escalate`, POSIX) `ps`
 * shows an Inbox command line that started no later than the record. A pid
 * that cannot be proven is never signalled: the record outlives its Inbox and
 * pids are reused. The stop route's request names this data dir, and an
 * Inbox on another one (a copied record) refuses it; then nothing is
 * signalled either. An Inbox older than that check stops, as before, and
 * the signals cannot tell a copied record (both proofs pass for it).
 * Answers what happened.
 */
export async function stopInbox(dataDir: string, options: StopInboxOptions = {}): Promise<InboxStopResult> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const escalate = options.escalate === true;
  const prove = (entry: InboxRegistryEntry) =>
    proveInboxProcess(entry, { processProof: escalate, health: (port) => fetchInboxHealth(port, 1000) });

  /** SIGTERM, then (escalate) SIGKILL, each only after the pid is proven again. */
  const signalUntilGone = async (entry: InboxRegistryEntry, tailscaleRunOnly: boolean): Promise<InboxStopResult> => {
    let last: "stop_route" | "SIGTERM" = "stop_route";
    for (const signal of escalate ? (["SIGTERM", "SIGKILL"] as const) : (["SIGTERM"] as const)) {
      if (!isPidAlive(entry.pid)) return { state: "stopped", pid: entry.pid, by: last, tailscaleRunOnly };
      if (!(await prove(entry))) return { state: "still_running", pid: entry.pid, reason: "unproven" };
      try {
        process.kill(entry.pid, signal);
      } catch {
        // Gone in between.
      }
      if (await waitPidGone(entry.pid, signal === "SIGKILL" ? Math.min(timeoutMs, 2000) : timeoutMs)) {
        return { state: "stopped", pid: entry.pid, by: signal, tailscaleRunOnly };
      }
      if (signal === "SIGTERM") last = "SIGTERM";
    }
    return { state: "still_running", pid: entry.pid, reason: "survived" };
  };

  let status = await inboxStatus(dataDir);
  if (status.state === "busy") {
    // Give a busy Inbox the stop window to answer; never purge under a live writer.
    const busy = status;
    const answered = await waitForInbox(async () => {
      const next = await inboxStatus(dataDir, 1000);
      return next.state === "busy" ? null : next;
    }, timeoutMs);
    if (!answered) {
      if (!escalate) return { state: "still_running", pid: busy.entry.pid, reason: "busy" };
      const result = await signalUntilGone(busy.entry, false);
      return result.state === "still_running" && result.reason === "unproven" ? { ...result, reason: "busy" } : result;
    }
    status = answered;
  }
  if (status.state === "missing") return { state: "not_running" };
  if (status.state === "stopped") {
    const { entry } = status;
    // A live pid that IS this Inbox but no longer answers on its port: on its way out, or hung after
    // closing its listener. Only `escalate` can prove it (by its process): wait for it, then signal.
    if (escalate && isPidAlive(entry.pid) && (await prove(entry))) {
      if (await waitPidGone(entry.pid, timeoutMs)) return { state: "stopped", pid: entry.pid, by: "stop_route", tailscaleRunOnly: false };
      return signalUntilGone(entry, false);
    }
    return { state: "not_running", stale: { pid: entry.pid, reason: status.reason } };
  }
  const { entry } = status;
  let tailscaleRunOnly = false;
  try {
    // `data_dir`: an Inbox refuses (409 not_ours) a stop for another data dir, so a copied record
    // never stops the original. An older Inbox ignores the body and stops, as before.
    const response = await fetch(`http://127.0.0.1:${entry.port}/api/inbox/control/stop`, directFetchInit({
      method: "POST",
      headers: { Authorization: `Bearer ${entry.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ data_dir: resolve(dataDir) }),
      signal: AbortSignal.timeout(2000),
    }));
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
      // Its refusal is the proof it is not this data dir's: nothing is signalled.
      if (body?.code === "not_ours") return { state: "not_running", stale: { pid: entry.pid, reason: "not_ours" } };
    }
    if (response.ok) {
      const body = (await response.json().catch(() => null)) as { tailscale_run_only?: unknown } | null;
      tailscaleRunOnly = body?.tailscale_run_only === true;
    }
  } catch {
    // Fall through to the signals below.
  }
  if (await waitPidGone(entry.pid, timeoutMs)) return { state: "stopped", pid: entry.pid, by: "stop_route", tailscaleRunOnly };
  return signalUntilGone(entry, tailscaleRunOnly);
}

