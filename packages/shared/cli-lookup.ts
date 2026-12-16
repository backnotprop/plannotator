/**
 * Finding a command-line program outside the PATH this process was started with.
 *
 * Why: a process started by something with a short PATH (an agent app opened from the Dock or Spotlight, an editor
 * extension, a hook or an MCP shim: launchd's `/usr/bin:/bin:/usr/sbin:/sbin`) does not see a program installed in
 * `/opt/homebrew/bin`, `/usr/local/bin`, MacPorts, `~/.local/bin` or behind mise/asdf/nix shims, and a restart it
 * does itself passes that PATH on. The Inbox then said "gh isn't installed" when it was.
 *
 * The lookup, in order: the PATH it is given, then the login shell's PATH folders when this process has already read
 * them (the Inbox's agent launches do; `setLoginPathFolders`; no shell is ever run here), then a fixed list of
 * well-known folders (`wellKnownCliFolders`). Only absolute folders count: an empty or relative PATH entry, the
 * current working folder and a world-writable folder are skipped, and only a regular executable file that is not
 * world-writable is taken. So the lookup itself never returns a path in the working folder, in a relative PATH entry,
 * or in a world-writable folder or file. When it finds nothing, the caller starts the bare name as before, and the
 * runtime's own PATH search applies (`forgeCliSpawn`). Windows is left to the system's own PATH lookup (`findCli`
 * answers null there).
 *
 * Bun-free and Node-safe: vendored into the Pi extension (apps/pi-extension/vendor.sh).
 */

import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/** Where to look. Every field is optional; a missing one takes this process's own value. */
export interface CliLookup {
  platform?: NodeJS.Platform;
  /** The PATH searched first (default: the live `process.env.PATH`). */
  pathValue?: string;
  /** The login shell's PATH folders, when they were read (default: `setLoginPathFolders`'s source). */
  loginFolders?: readonly string[];
  /** The fixed fallback folders (default: `wellKnownCliFolders` for this home and platform). */
  folders?: readonly string[];
  /** The lookup never returns a program in this folder (default: `process.cwd()`). */
  cwd?: string;
}

export interface FoundCli {
  /** The program's absolute path. */
  file: string;
  /** The folder it was found in. */
  folder: string;
  /** Whether that folder is on the PATH that was searched first (a child given that PATH finds it itself). */
  onPath: boolean;
}

/**
 * Folders a program is often installed in that a short PATH misses: Homebrew, MacPorts, Linuxbrew, snap, the
 * person's own `~/.local/bin` and `~/bin`, and the shim folders of mise, asdf and nix. None on Windows.
 */
export function wellKnownCliFolders(home: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32") return [];
  const system =
    platform === "darwin"
      ? ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"]
      : ["/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "/snap/bin"];
  const own = home && isAbsolute(home)
    ? [join(home, ".local", "bin"), join(home, "bin"), join(home, ".local", "share", "mise", "shims"), join(home, ".asdf", "shims"), join(home, ".nix-profile", "bin")]
    : [];
  return [...system, ...own, "/run/current-system/sw/bin"];
}

let loginFoldersSource: () => readonly string[] = () => [];

/**
 * Where the login shell's PATH folders come from, once this process has read them (the Inbox passes its agent
 * launcher's last read). Called on each lookup, so it must be cheap: it never runs a shell.
 */
export function setLoginPathFolders(source: () => readonly string[]): void {
  loginFoldersSource = source;
}

/**
 * Tests only: the fallback folders (and login folders) every default lookup uses. A test sets them inside its body
 * and restores with `null`. Without them a test run (`PLANNOTATOR_TEST_SANDBOX`) searches its PATH alone, so it can
 * never reach a real program in a well-known folder.
 */
let testFolders: { folders: readonly string[]; loginFolders: readonly string[] } | null = null;
export function setCliLookupFoldersForTests(folders: { folders: readonly string[]; loginFolders?: readonly string[] } | null): void {
  testFolders = folders ? { folders: folders.folders, loginFolders: folders.loginFolders ?? [] } : null;
  found.clear();
}

/** This process's own lookup: its PATH (or `pathValue`), its login folders, the well-known folders. */
export function defaultCliLookup(pathValue: string | undefined = process.env.PATH): Required<CliLookup> {
  const sandbox = !!process.env.PLANNOTATOR_TEST_SANDBOX;
  return {
    platform: process.platform,
    pathValue: pathValue ?? "",
    loginFolders: testFolders?.loginFolders ?? (sandbox ? [] : safeCall(loginFoldersSource)),
    folders: testFolders?.folders ?? (sandbox ? [] : wellKnownCliFolders(homedir(), process.platform)),
    cwd: process.cwd(),
  };
}

function safeCall(source: () => readonly string[]): readonly string[] {
  try {
    return source();
  } catch {
    return [];
  }
}

const WORLD_WRITABLE = 0o002;

/** An absolute folder that is a real directory, not world-writable, and not the current working folder. */
function usableFolder(folder: string, cwd: string): boolean {
  if (!folder || !isAbsolute(folder) || resolve(folder) === resolve(cwd)) return false;
  try {
    const stat = statSync(folder);
    return stat.isDirectory() && (stat.mode & WORLD_WRITABLE) === 0;
  } catch {
    return false;
  }
}

/** A regular file (a symlink is followed) that someone may run and not everyone may change. */
function usableProgram(file: string): boolean {
  try {
    const stat = statSync(file);
    return stat.isFile() && (stat.mode & 0o111) !== 0 && (stat.mode & WORLD_WRITABLE) === 0;
  } catch {
    return false;
  }
}

/** `name` in the lookup's folders, in order, or null (always null on Windows, and for a name that is a path). */
export function findCli(name: string, lookup: CliLookup = {}): FoundCli | null {
  const own = defaultCliLookup(lookup.pathValue);
  const platform = lookup.platform ?? own.platform;
  if (platform === "win32" || !name || name.includes("/") || name.includes("\\")) return null;
  const cwd = lookup.cwd ?? own.cwd;
  const onPath = (lookup.pathValue ?? own.pathValue).split(":");
  const later = [...(lookup.loginFolders ?? own.loginFolders), ...(lookup.folders ?? own.folders)];
  const tried = new Set<string>();
  for (const [folders, fromPath] of [[onPath, true], [later, false]] as const) {
    for (const folder of folders) {
      if (tried.has(folder)) continue;
      tried.add(folder);
      if (!usableFolder(folder, cwd)) continue;
      const file = join(folder, name);
      if (usableProgram(file)) return { file, folder, onPath: fromPath };
    }
  }
  return null;
}

/** How long a found program is kept before it is looked up again (the rhythm of the forge CLIs' "missing" state). */
export const CLI_LOOKUP_KEEP_MS = 30_000;

const found = new Map<string, { at: number; hit: FoundCli }>();

/**
 * `findCli` for this process, a found program kept `CLI_LOOKUP_KEEP_MS` (while it is still there). A program not
 * found is looked up again on the next call, so one installed while this process runs is seen at once.
 */
export function findCliCached(name: string, pathValue: string | undefined = process.env.PATH, now: number = Date.now()): FoundCli | null {
  const lookup = defaultCliLookup(pathValue);
  const key = [name, lookup.pathValue, lookup.loginFolders.join(":"), lookup.folders.join(":")].join("\0");
  const kept = found.get(key);
  if (kept && now - kept.at < CLI_LOOKUP_KEEP_MS && usableProgram(kept.hit.file)) return kept.hit;
  const hit = findCli(name, lookup);
  if (hit) found.set(key, { at: now, hit });
  else found.delete(key);
  return hit;
}

/** The forge CLIs whose spawns go through `forgeCliSpawn`. */
export function isForgeCli(command: string): command is "gh" | "glab" {
  return command === "gh" || command === "glab";
}

/**
 * What to spawn for `command` with the child environment `env`: for `gh` or `glab` found by `findCliCached`, its
 * absolute path, and when it was found outside `env`'s PATH, `env` with that folder put first on PATH (gh runs git
 * and credential helpers, which may live beside it). Anything else, Windows, or a CLI found nowhere: `command` and
 * `env` as they were, so the bare name is started as before: the runtime's own PATH search applies (the lookup's
 * skips do not), and a missing CLI fails exactly as before (exit 127, "not found").
 */
export function forgeCliSpawn<E extends Record<string, string | undefined>>(command: string, env: E): { command: string; env: E } {
  if (!isForgeCli(command) || process.platform === "win32") return { command, env };
  const hit = findCliCached(command, env.PATH ?? "");
  if (!hit) return { command, env };
  if (hit.onPath) return { command: hit.file, env };
  return { command: hit.file, env: { ...env, PATH: [hit.folder, ...(env.PATH ?? "").split(":").filter(Boolean)].join(":") } };
}
