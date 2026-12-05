/**
 * File reads shared by the plugin skill sources: sandbox-checked, never
 * throwing, with JSON narrowed by predicates (vendored to Pi, which does not bundle zod).
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { type DiscoveredSkill, type SkillRoot, sandboxAllows, skillsUnder } from "./skill-dirs";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `path` is `base` or lies inside it, compared as resolved paths. */
export function within(base: string, path: string): boolean {
  const rel = relative(resolve(base), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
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

/** A file's text, or undefined when it is missing, sandboxed off or unreadable. */
export function readText(path: string): string | undefined {
  if (!sandboxAllows(path) || !existsSync(path)) return undefined;
  try {
    return readFileSync(path, "utf-8");
  } catch (err) {
    console.error(`[plannotator] Could not read ${path}: ${errorText(err)}`);
    return undefined;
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

/** The skill entries for every skill dir under `paths`, named by `nameOf`. */
export function skillsAt(
  paths: string[],
  root: SkillRoot,
  nameOf: (skillDir: string) => string,
): DiscoveredSkill[] {
  const seen = new Set<string>();
  const out: DiscoveredSkill[] = [];
  for (const path of paths) {
    for (const dir of skillsUnder(path)) {
      if (seen.has(dir)) continue;
      seen.add(dir);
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
