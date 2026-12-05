/**
 * File reads shared by the plugin skill sources: sandbox-checked, never
 * throwing, with JSON narrowed by predicates (vendored to Pi, which does not bundle zod).
 */

import { closeSync, constants, existsSync, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type DiscoveredSkill, type SkillRoot, sandboxAllows, skillsUnder } from "./skill-dirs";

/** The most read of one file a plugin ships (its manifest, an extension's install record); a larger one is skipped. */
export const MAX_MANIFEST_BYTES = 1024 * 1024;

/** The most read of one of the person's own settings or registry files: it bounds only a device-sized file, so no real one is skipped. */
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

function realPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Where a plugin's skills may really live: its own folder, and the wider
 * roots its harness lays plugins out in (the marketplace or repository it
 * came from, its cache folder), where several plugins share one folder of
 * skills through links.
 */
export interface SkillBoundary {
  pluginDir: string;
  sharedRoots?: string[];
}

/**
 * True when a skill folder and its SKILL.md really live inside the plugin's
 * folder or one of its shared roots, every path resolved through symlinks: a
 * link inside a plugin that points anywhere else is not the plugin's. A plugin
 * folder that is itself a link (a local plugin linked in for development)
 * counts as its real folder. A shared root that holds the home folder (`/`,
 * the users folder, home itself) is ignored, so it can never widen to another
 * of the person's folders.
 */
export function reallyWithin(boundary: SkillBoundary, skillDir: string): boolean {
  const home = realPath(userHome()) ?? resolve(userHome());
  const bases = [
    realPath(boundary.pluginDir),
    ...(boundary.sharedRoots ?? []).map(realPath).filter((root) => root && !within(root, home)),
  ].filter((base): base is string => !!base);
  const dir = realPath(skillDir);
  const skillMd = realPath(join(skillDir, "SKILL.md"));
  const inside = (path: string) => bases.some((base) => within(base, path));
  return !!dir && !!skillMd && inside(dir) && inside(skillMd);
}

/** The nearest folder at or above `dir` that holds a `.git`: the repository a local plugin lives in. */
export function repositoryRoot(dir: string): string | undefined {
  let current = realPath(dir);
  while (current) {
    const marker = join(current, ".git");
    if (sandboxAllows(marker) && existsSync(marker)) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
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
 * With a boundary, a skill that does not really live inside it
 * (reallyWithin) is skipped silently, as a broken link is; null is for the
 * person's own folders, read as the global skill folders are, links followed.
 */
export function skillsAt(
  paths: string[],
  root: SkillRoot,
  nameOf: (skillDir: string) => string,
  boundary: SkillBoundary | null,
): DiscoveredSkill[] {
  const seen = new Set<string>();
  const out: DiscoveredSkill[] = [];
  for (const path of paths) {
    for (const dir of skillsUnder(path)) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      if (boundary !== null && !reallyWithin(boundary, dir)) continue;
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
