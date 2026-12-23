/**
 * The one reader of an agy CLI hand-over (`inbox/antigravity/links/<conversation>.json`, written by
 * apps/hook/server/inbox-antigravity-command.ts: folder 0700, file 0600). Both uses go through it:
 *  - delivery: the wake's lookup and every send (inbox-antigravity-wake.ts `linkOf`) take the address and token from
 *    it, so a file that fails sends nothing (the conversation cannot be reached, as with no hand-over);
 *  - listing: inbox-antigravity-handovers.ts lists the conversation from it.
 *
 * A file is a hand-over only when all of these hold:
 *  - it is a plain file, opened without following a link (`O_NOFOLLOW`; where the platform has none, lstat, open and
 *    fstat must name the same file), at most 64 KiB, read from the open descriptor only;
 *  - (not on Windows) the file is owned by this user and no one else can read or write it (mode & 077 = 0), and its
 *    folder is a real folder (no link) owned by this user that no one else can write (mode & 022 = 0);
 *  - its name is its `conversation`; its address is loopback (`antigravityLoopbackAddress`); its token is well-formed
 *    (`isAntigravityToken`).
 * Windows has no owner or mode bits to read here: the name, address, token, size and no-link checks still apply; who
 * owns the file and who else may read it are not checked (the data folder's own permissions are all that guard it).
 *
 * These checks keep another user, a stale file and a link swapped in from steering a send. They are not a guard
 * against a process of this same user, which could write a valid file of its own.
 *
 * The token is returned to the wake only; nothing here logs. `checkAntigravityLinkFile` says why a file is refused,
 * as one fixed word, for the hand-overs' debug-log line.
 */

import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync, type Stats } from "node:fs";
import { isAbsolute, join } from "node:path";
import { antigravityLoopbackAddress, isAntigravityConversationId, isAntigravityToken } from "@plannotator/core/inbox-types";
import { parseInboxPlace, type InboxSessionPlace } from "@plannotator/shared/inbox/connection";

const MAX_BYTES = 64 * 1024;

/** What a valid hand-over says, without its token. */
export interface AntigravityHandover {
  conversation: string;
  /** The agy process it came from; null in a file from a command that found none (or an older one). */
  pid: number | null;
  /** Loopback `host:port` of its agy's server. */
  address: string;
  cwd: string | null;
  place: InboxSessionPlace | null;
  /** When it was written (the earlier of its `at` and its file's time). */
  writtenAt: number;
}

export interface AntigravityLinkFileOptions {
  platform?: NodeJS.Platform;
  /** This user's id (tests); default process.getuid(). */
  uid?: number | null;
}

/**
 * Why a file is not a hand-over (the hand-overs' debug-log line says it; never what the file holds):
 * `link` a symlink; `not_file` not a plain file, or too big; `folder` the folder is not this user's private one;
 * `owner_mode` the file is another user's or others may read or write it; `invalid` its name, contents, address, token
 * or pid are not a hand-over's, or it could not be read.
 */
export type AntigravityLinkFileRefusal = "link" | "not_file" | "folder" | "owner_mode" | "invalid";

/** The file's bytes and its descriptor's stat, opened without following a link; why not when it cannot be. */
function openPlain(path: string, platform: NodeJS.Platform): { text: string; stat: Stats } | AntigravityLinkFileRefusal {
  const noFollow = platform === "win32" ? undefined : (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW;
  const nonBlock = platform === "win32" ? 0 : ((fsConstants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0);
  // No O_NOFOLLOW: the path is looked at first, and the open file must be that same file.
  const before = typeof noFollow === "number" ? null : lstatSync(path);
  if (before && !before.isFile()) return before.isSymbolicLink() ? "link" : "not_file";
  let fd: number | null = null;
  try {
    // O_NONBLOCK: a FIFO put in its place is not waited on (fstat refuses it below).
    try {
      fd = openSync(path, fsConstants.O_RDONLY | (noFollow ?? 0) | nonBlock);
    } catch (error) {
      // O_NOFOLLOW on a link: ELOOP (Linux, macOS), EMLINK (FreeBSD).
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ELOOP" || code === "EMLINK") return "link";
      throw error;
    }
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return "not_file";
    if (before && (before.dev !== stat.dev || before.ino !== stat.ino)) return "not_file";
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, length);
      if (read <= 0) break;
      length += read;
    }
    if (length > MAX_BYTES) return "not_file";
    return { text: buffer.subarray(0, length).toString("utf8"), stat };
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** A hand-over file, checked as the module comment says, with its token; null when it is not one. */
export function readAntigravityLinkFile(dir: string, name: string, options: AntigravityLinkFileOptions = {}): { handover: AntigravityHandover; token: string } | null {
  const read = checkAntigravityLinkFile(dir, name, options);
  return typeof read === "string" ? null : read;
}

/**
 * A JSON object in a private file of this user's, in a folder of this user's no one else can write; why not when it is
 * not one. The one set of file checks for a hand-over and for agy's own server file.
 */
function readPrivateJson(dir: string, name: string, options: AntigravityLinkFileOptions): { json: Record<string, unknown>; stat: Stats } | AntigravityLinkFileRefusal {
  const platform = options.platform ?? process.platform;
  const uid = options.uid !== undefined ? options.uid : typeof process.getuid === "function" ? process.getuid() : null;
  try {
    const folder = lstatSync(dir);
    if (!folder.isDirectory()) return "folder";
    if (platform !== "win32" && (uid === null || folder.uid !== uid || (folder.mode & 0o022) !== 0)) return "folder";
    const file = openPlain(join(dir, name), platform);
    if (typeof file === "string") return file;
    if (platform !== "win32" && (file.stat.uid !== uid || (file.stat.mode & 0o077) !== 0)) return "owner_mode";
    const json = JSON.parse(file.text) as Record<string, unknown>;
    return json && typeof json === "object" ? { json, stat: file.stat } : "invalid";
  } catch {
    return "invalid";
  }
}

const isPid = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 1;

/** `readAntigravityLinkFile`, saying why when the file is not a hand-over. */
export function checkAntigravityLinkFile(dir: string, name: string, options: AntigravityLinkFileOptions = {}): { handover: AntigravityHandover; token: string } | AntigravityLinkFileRefusal {
  const conversation = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
  if (!isAntigravityConversationId(conversation) || conversation !== conversation.toLowerCase()) return "invalid";
  const file = readPrivateJson(dir, name, options);
  if (typeof file === "string") return file;
  const { json: link, stat } = file;
  if (typeof link.conversation !== "string" || link.conversation.toLowerCase() !== conversation) return "invalid";
  const address = antigravityLoopbackAddress(link.address);
  if (!address || !isAntigravityToken(link.token)) return "invalid";
  if (link.pid !== undefined && !isPid(link.pid)) return "invalid";
  const at = typeof link.at === "string" ? Date.parse(link.at) : Number.NaN;
  return {
    handover: {
      conversation,
      pid: isPid(link.pid) ? link.pid : null,
      address,
      cwd: typeof link.cwd === "string" && isAbsolute(link.cwd) ? link.cwd : null,
      place: parseInboxPlace(link.place),
      writtenAt: Number.isFinite(at) ? Math.min(at, stat.mtimeMs) : stat.mtimeMs,
    },
    token: link.token,
  };
}

/** The server file each running agy writes (`daemon/cli_<port>.json`; seen on agy 1.6.1). */
export const ANTIGRAVITY_CLI_SERVER_FILE = /^cli_\d{1,5}\.json$/;

/** Which agy process a server file names, where its server listens, its token and when it was written; null when a check above fails. */
export function readAntigravityServerFile(dir: string, name: string, options: AntigravityLinkFileOptions = {}): { pid: number; address: string; token: string; at: number } | null {
  if (!ANTIGRAVITY_CLI_SERVER_FILE.test(name)) return null;
  const file = readPrivateJson(dir, name, options);
  if (typeof file === "string") return null;
  const { pid, httpPort, csrfToken } = file.json;
  const address = antigravityLoopbackAddress(`localhost:${httpPort}`);
  return address && isPid(pid) && isAntigravityToken(csrfToken) ? { pid, address, token: csrfToken, at: file.stat.mtimeMs } : null;
}
