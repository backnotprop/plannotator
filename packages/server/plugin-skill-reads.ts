/**
 * File reads shared by the plugin skill sources: sandbox-checked, never
 * throwing, with JSON narrowed by predicates (vendored to Pi, which does not bundle zod).
 */

import { closeSync, constants, existsSync, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { type DiscoveredSkill, type SkillRoot, sandboxAllows, skillsUnder } from "./skill-dirs";

/** The most read of one manifest or settings file; a larger one is skipped. */
export const MAX_MANIFEST_BYTES = 1024 * 1024;

// Non-blocking, so a named pipe or device at the path can never hold the open (and the server with it).
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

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

function realPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * True when a skill folder and its SKILL.md really live inside `pluginDir`,
 * every path resolved through symlinks: a link inside a plugin that points
 * elsewhere is not the plugin's. A plugin folder that is itself a link (a
 * local plugin linked in for development) still counts, as its real folder.
 */
export function reallyWithin(pluginDir: string, skillDir: string): boolean {
  const base = realPath(pluginDir);
  const dir = realPath(skillDir);
  const skillMd = realPath(join(skillDir, "SKILL.md"));
  return !!base && !!dir && !!skillMd && within(base, dir) && within(base, skillMd);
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
 * A file's text, or undefined when it is missing, sandboxed off, unreadable,
 * not a regular file or over MAX_MANIFEST_BYTES. A symlinked file (a settings
 * file kept with dotfiles) is read at its real path, opened without following
 * a link and checked to be the file stat saw.
 */
export function readText(path: string): string | undefined {
  if (!sandboxAllows(path) || !existsSync(path)) return undefined;
  let fd: number | undefined;
  try {
    const real = realpathSync(path);
    const seen = statSync(real);
    if (!seen.isFile()) {
      console.error(`[plannotator] Skipped ${path}: not a regular file`);
      return undefined;
    }
    fd = openSync(real, OPEN_FLAGS);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) {
      console.error(`[plannotator] Skipped ${path}: it changed while being read`);
      return undefined;
    }
    if (opened.size > MAX_MANIFEST_BYTES) {
      console.error(`[plannotator] Skipped ${path}: larger than ${MAX_MANIFEST_BYTES} bytes`);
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

/** A JSON file's parsed value, or undefined when missing or malformed. */
export function readJson(path: string, transform: (text: string) => string = (t) => t): unknown {
  const text = readText(path);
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
 * With `pluginDir`, a skill that does not really live inside it
 * (reallyWithin) is skipped silently, as a broken link is; null is for the
 * person's own folders, read as the global skill folders are, links followed.
 */
export function skillsAt(
  paths: string[],
  root: SkillRoot,
  nameOf: (skillDir: string) => string,
  pluginDir: string | null,
): DiscoveredSkill[] {
  const seen = new Set<string>();
  const out: DiscoveredSkill[] = [];
  for (const path of paths) {
    for (const dir of skillsUnder(path)) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      if (pluginDir !== null && !reallyWithin(pluginDir, dir)) continue;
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
