/**
 * File reads shared by the plugin skill sources: sandbox-checked, never
 * throwing, with JSON narrowed by predicates (vendored to Pi, which does not bundle zod).
 */

import { closeSync, constants, existsSync, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { type DiscoveredSkill, type SkillRoot, sandboxAllows, sandboxAllowsAsync, skillsUnder, skillsUnderAsync } from "./skill-dirs";

/** The most read of a plugin's or extension's manifest or install record; a larger one is skipped (its skills still list). */
export const MAX_MANIFEST_BYTES = 1024 * 1024;

/** The most read of one of the person's own settings or registry files, and the largest SKILL.md listed: it bounds only a device-sized file, so no real one is skipped. */
export const MAX_USER_FILE_BYTES = 64 * 1024 * 1024;

/** Who wrote a file: a plugin that ships it ("plugin", capped at MAX_MANIFEST_BYTES) or the person and their harness ("user"). */
export type FileOwner = "plugin" | "user";

const MAX_BYTES: Record<FileOwner, number> = { plugin: MAX_MANIFEST_BYTES, user: MAX_USER_FILE_BYTES };

// Non-blocking, so a named pipe or device at the path can never hold the open (and the server with it).
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// What an open with O_NOFOLLOW gives for a link (EMLINK on FreeBSD).
const LINK_REFUSED = new Set(["ELOOP", "EMLINK"]);

/** A plugin or extension name from its manifest that may reach a picker and a `plugin:skill` id. */
const MANIFEST_NAME = /^[A-Za-z0-9._-]+$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The manifest's `name` when it is plain (letters, digits, `.`, `_`, `-`), else `fallback`. */
export function manifestName(manifest: unknown, fallback: string): string {
  const name = isRecord(manifest) ? manifest.name : undefined;
  return typeof name === "string" && MANIFEST_NAME.test(name) ? name : fallback;
}

/** True when `path` is `base` or lies inside it, compared as resolved paths. */
export function within(base: string, path: string): boolean {
  const rel = relative(resolve(base), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

// A SKILL.md's real file is a Markdown file: SKILL.md, a Nix store `<hash>-hm_SKILL.md`, a linked note.
const SKILL_MD_NAME = /\.md$/i;

/**
 * Why a plugin skill is refused, or undefined when it lists. Links are fine
 * wherever they point (a per-file link tree from Nix home-manager, GNU Stow or
 * chezmoi, a skill folder linked to a shared folder, a SKILL.md linked to a
 * note) as long as the skill's SKILL.md really is a regular `.md` file of at
 * most MAX_USER_FILE_BYTES: a link named SKILL.md to any other file (a key,
 * an env file) is not a skill.
 */
export function skillMdRefusal(skillDir: string): string | undefined {
  let real: string;
  try {
    real = realpathSync(join(skillDir, "SKILL.md"));
  } catch {
    return "its SKILL.md cannot be resolved";
  }
  if (!SKILL_MD_NAME.test(baseName(real))) return "its SKILL.md links to a file that is not a .md file";
  try {
    const stats = statSync(real);
    if (!stats.isFile()) return "its SKILL.md is not a regular file";
    if (stats.size > MAX_USER_FILE_BYTES) return `its SKILL.md is larger than ${MAX_USER_FILE_BYTES} bytes`;
  } catch {
    return "its SKILL.md cannot be read";
  }
  return undefined;
}

/** A manifest's `skills` paths resolved against the plugin folder, dropping any that point outside it. */
export function manifestSkillPaths(pluginDir: string, value: unknown): string[] {
  return stringList(value)
    .map((p) => resolve(pluginDir, p))
    .filter((p) => within(pluginDir, p));
}

/** A manifest `skills` field: one path or a list of paths. */
export function stringList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  return [];
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Open a regular file read-only without following a link or blocking. A link
 * swapped in since the stat stays refused; any other refusal (a platform that
 * does not take one of the flags) gets a plain open, which readText still
 * checks to be the regular file stat saw, so a file is never dropped for it.
 */
function openRegular(real: string): number {
  try {
    return openSync(real, OPEN_FLAGS);
  } catch (err) {
    if (LINK_REFUSED.has((err as NodeJS.ErrnoException)?.code ?? "")) throw err;
    return openSync(real, constants.O_RDONLY);
  }
}

/**
 * A file's text, or undefined when it is missing, sandboxed off, unreadable,
 * not a regular file or over its owner's cap: MAX_MANIFEST_BYTES for a file a
 * plugin ships, MAX_USER_FILE_BYTES for the person's own settings. A symlinked
 * file (a settings file kept with dotfiles) is read at its real path, opened
 * without following a link and checked to be the file stat saw.
 */
export function readText(path: string, owner: FileOwner): string | undefined {
  if (!sandboxAllows(path) || !existsSync(path)) return undefined;
  const maxBytes = MAX_BYTES[owner];
  let fd: number | undefined;
  try {
    const real = realpathSync(path);
    const seen = statSync(real);
    if (!seen.isFile()) {
      console.error(`[plannotator] Skipped ${path}: not a regular file`);
      return undefined;
    }
    fd = openRegular(real);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) {
      console.error(`[plannotator] Skipped ${path}: it changed while being read`);
      return undefined;
    }
    if (opened.size > maxBytes) {
      console.error(`[plannotator] Skipped ${path}: larger than ${maxBytes} bytes`);
      return undefined;
    }
    // One byte past the size stat gave tells a file that grew since.
    const buffer = Buffer.alloc(opened.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const n = readSync(fd, buffer, size, buffer.length - size, size);
      if (n <= 0) break;
      size += n;
    }
    if (size > opened.size) {
      console.error(`[plannotator] Skipped ${path}: it changed while being read`);
      return undefined;
    }
    return buffer.subarray(0, size).toString("utf-8");
  } catch (err) {
    console.error(`[plannotator] Could not read ${path}: ${errorText(err)}`);
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** A JSON file's parsed value, or undefined when missing, malformed or skipped by readText. */
export function readJson(path: string, owner: FileOwner, transform: (text: string) => string = (t) => t): unknown {
  const text = readText(path, owner);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(transform(text));
  } catch (err) {
    console.error(`[plannotator] Ignoring malformed ${path}: ${errorText(err)}`);
    return undefined;
  }
}

/**
 * The skill entries for every skill dir under `paths`, named by `nameOf`.
 * A plugin's skill ("plugin") is checked by skillMdRefusal and a refused one
 * is logged and skipped; the person's own folders ("user") are read as the
 * global skill folders are.
 */
export function skillsAt(
  paths: string[],
  root: SkillRoot,
  nameOf: (skillDir: string) => string,
  owner: FileOwner,
): DiscoveredSkill[] {
  const seen = new Set<string>();
  const out: DiscoveredSkill[] = [];
  for (const path of paths) {
    for (const dir of skillsUnder(path)) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      const refusal = owner === "plugin" ? skillMdRefusal(dir) : undefined;
      if (refusal) {
        console.error(`[plannotator] Skipped plugin skill ${dir}: ${refusal}`);
        continue;
      }
      out.push({ name: nameOf(dir), sourcePath: dir, skillMdPath: join(dir, "SKILL.md"), root });
    }
  }
  return out;
}

export function baseName(dir: string): string {
  return dir.replace(/^.*[\\/]/, "");
}

export function userHome(): string {
  return process.env.HOME?.trim() || homedir();
}

/** Async counterpart of `skillMdRefusal`. */
export async function skillMdRefusalAsync(skillDir: string): Promise<string | undefined> {
  let real: string;
  try {
    real = await realpath(join(skillDir, "SKILL.md"));
  } catch {
    return "its SKILL.md cannot be resolved";
  }
  if (!SKILL_MD_NAME.test(baseName(real))) return "its SKILL.md links to a file that is not a .md file";
  try {
    const stats = await stat(real);
    if (!stats.isFile()) return "its SKILL.md is not a regular file";
    if (stats.size > MAX_USER_FILE_BYTES) return `its SKILL.md is larger than ${MAX_USER_FILE_BYTES} bytes`;
  } catch {
    return "its SKILL.md cannot be read";
  }
  return undefined;
}

async function openRegularAsync(real: string) {
  try {
    return await open(real, OPEN_FLAGS);
  } catch (err) {
    if (LINK_REFUSED.has((err as NodeJS.ErrnoException)?.code ?? "")) throw err;
    return await open(real, constants.O_RDONLY);
  }
}

/** Async counterpart of `readText`. */
export async function readTextAsync(path: string, owner: FileOwner): Promise<string | undefined> {
  if (!(await sandboxAllowsAsync(path))) return undefined;
  try {
    await access(path);
  } catch {
    return undefined;
  }
  const maxBytes = MAX_BYTES[owner];
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const real = await realpath(path);
    const seen = await stat(real);
    if (!seen.isFile()) {
      console.error(`[plannotator] Skipped ${path}: not a regular file`);
      return undefined;
    }
    handle = await openRegularAsync(real);
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) {
      console.error(`[plannotator] Skipped ${path}: it changed while being read`);
      return undefined;
    }
    if (opened.size > maxBytes) {
      console.error(`[plannotator] Skipped ${path}: larger than ${maxBytes} bytes`);
      return undefined;
    }
    const buffer = Buffer.alloc(opened.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (bytesRead <= 0) break;
      size += bytesRead;
    }
    if (size > opened.size) {
      console.error(`[plannotator] Skipped ${path}: it changed while being read`);
      return undefined;
    }
    return buffer.subarray(0, size).toString("utf-8");
  } catch (err) {
    console.error(`[plannotator] Could not read ${path}: ${errorText(err)}`);
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** Async counterpart of `readJson`. */
export async function readJsonAsync(
  path: string,
  owner: FileOwner,
  transform: (text: string) => string = (t) => t,
): Promise<unknown> {
  const text = await readTextAsync(path, owner);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(transform(text));
  } catch (err) {
    console.error(`[plannotator] Ignoring malformed ${path}: ${errorText(err)}`);
    return undefined;
  }
}

/** Async counterpart of `skillsAt`. */
export async function skillsAtAsync(
  paths: string[],
  root: SkillRoot,
  nameOf: (skillDir: string) => string,
  owner: FileOwner,
): Promise<DiscoveredSkill[]> {
  const seen = new Set<string>();
  const out: DiscoveredSkill[] = [];
  for (const path of paths) {
    for (const dir of await skillsUnderAsync(path)) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      const refusal = owner === "plugin" ? await skillMdRefusalAsync(dir) : undefined;
      if (refusal) {
        console.error(`[plannotator] Skipped plugin skill ${dir}: ${refusal}`);
        continue;
      }
      out.push({ name: nameOf(dir), sourcePath: dir, skillMdPath: join(dir, "SKILL.md"), root });
    }
  }
  return out;
}
