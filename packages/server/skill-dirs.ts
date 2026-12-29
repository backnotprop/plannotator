/**
 * The folder walks that find skills on disk, shared by the global roots
 * (review-skill-loader.ts) and plugin sources (plugin-skills.ts). Vendored to Pi.
 */

import { readdirSync, realpathSync, statSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { SkillRoot } from "@plannotator/shared/skill-sources";

export type { SkillRoot };

/** A skill found on disk, before its SKILL.md is read. */
export interface DiscoveredSkill {
  /** The name its harness invokes it by (`plugin:skill` for namespaced plugins). */
  name: string;
  /** Absolute path to the skill directory. */
  sourcePath: string;
  /** Absolute path to SKILL.md. */
  skillMdPath: string;
  root: SkillRoot;
}

/** Directories never descended during discovery. */
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "__pycache__"]);

/**
 * True when `dir` (already resolved) sits inside a temp folder. A test run
 * (PLANNOTATOR_TEST_SANDBOX) reads only such folders, so a test that left HOME
 * or CLAUDE_CONFIG_DIR alone never reads the person's real skills, while a test
 * that seeds skills under a scratch home still finds them.
 */
export function isScratchDir(dir: string): boolean {
  return [tmpdir(), "/tmp", "/private/tmp"].some((root) => {
    let base = root;
    try {
      base = realpathSync(root);
    } catch {
      // No such temp root here (/private/tmp off macOS); compare it as written.
    }
    return dir.startsWith(`${base.replace(/[\\/]+$/, "")}${sep}`);
  });
}

/** False when a test sandbox is on and `path` resolves outside a temp folder. */
export function sandboxAllows(path: string): boolean {
  if (!process.env.PLANNOTATOR_TEST_SANDBOX) return true;
  let resolved = path;
  try {
    resolved = realpathSync(path);
  } catch {
    // Missing paths are judged as written.
  }
  return isScratchDir(resolved);
}

/** True iff `dir/SKILL.md` exists and is a regular file. */
export function hasSkillMd(dir: string): boolean {
  try {
    return statSync(join(dir, "SKILL.md")).isFile();
  } catch {
    return false;
  }
}

/** True iff `path` is a directory, following symlinks. */
export function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** List immediate subdirectories of `dir` (skipping known noise dirs), or []. */
export function listSubdirs(dir: string): string[] {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(
      `[plannotator] Could not read skill root ${dir}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return [];
  }
  return entries
    .filter((e) => {
      if (SKIP_DIRS.has(e.name)) return false;
      if (e.isDirectory()) return true;
      // A symlinked skill dir (`~/.claude/skills/foo -> /elsewhere/foo`) has
      // isDirectory() false on its dirent — follow it with statSync. A broken
      // symlink (or any stat failure, e.g. an ELOOP symlink cycle) is skipped
      // silently. No extra cycle detection is needed: statSync resolves to
      // the final target (throwing on loops), and discovery is a fixed
      // depth-2 walk with a hard cap, never a recursion that could follow a
      // symlink back up the tree.
      if (e.isSymbolicLink()) {
        try {
          return statSync(join(dir, e.name)).isDirectory();
        } catch {
          return false;
        }
      }
      return false;
    })
    .map((e) => e.name);
}

/**
 * The skill dirs inside `rootDir`: each child holding SKILL.md, else that
 * child's children holding one (the `skills/<category>/<skill>/` layout).
 */
export function skillsInside(rootDir: string): string[] {
  const found: string[] = [];
  for (const childName of listSubdirs(rootDir)) {
    const childDir = join(rootDir, childName);
    if (hasSkillMd(childDir)) {
      found.push(childDir);
      continue; // don't descend past a discovered skill
    }
    for (const grandName of listSubdirs(childDir)) {
      const grandDir = join(childDir, grandName);
      if (hasSkillMd(grandDir)) found.push(grandDir);
    }
  }
  return found;
}

/**
 * The skill dirs a plugin's skill path names: the path itself when it holds
 * SKILL.md, else its direct children that hold one. One level only, as Claude
 * Code loads `skills/<name>/`. A missing or sandboxed-off path gives [].
 */
export function skillsUnder(path: string): string[] {
  if (!sandboxAllows(path) || !isDir(path)) return [];
  if (hasSkillMd(path)) return [path];
  return listSubdirs(path)
    .map((name) => join(path, name))
    .filter(hasSkillMd);
}

/** Async counterpart of `isScratchDir` for non-blocking discovery. */
export async function isScratchDirAsync(dir: string): Promise<boolean> {
  for (const root of [tmpdir(), "/tmp", "/private/tmp"]) {
    let base = root;
    try {
      base = await realpath(root);
    } catch {
      // No such temp root here (/private/tmp off macOS); compare it as written.
    }
    if (dir.startsWith(`${base.replace(/[\\/]+$/, "")}${sep}`)) return true;
  }
  return false;
}

/** Async counterpart of `sandboxAllows` for non-blocking discovery. */
export async function sandboxAllowsAsync(path: string): Promise<boolean> {
  if (!process.env.PLANNOTATOR_TEST_SANDBOX) return true;
  let resolved = path;
  try {
    resolved = await realpath(path);
  } catch {
    // Missing paths are judged as written.
  }
  return isScratchDirAsync(resolved);
}

/** Async counterpart of `hasSkillMd`. */
export async function hasSkillMdAsync(dir: string): Promise<boolean> {
  try {
    return (await stat(join(dir, "SKILL.md"))).isFile();
  } catch {
    return false;
  }
}

/** Async counterpart of `isDir`. */
export async function isDirAsync(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Async counterpart of `listSubdirs`. */
export async function listSubdirsAsync(dir: string): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    console.error(
      `[plannotator] Could not read skill root ${dir}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    if (e.isDirectory()) {
      out.push(e.name);
      continue;
    }
    if (e.isSymbolicLink()) {
      try {
        if ((await stat(join(dir, e.name))).isDirectory()) out.push(e.name);
      } catch {
        // Broken symlink or ELOOP cycle: skip silently.
      }
    }
  }
  return out;
}

/** Async counterpart of `skillsInside`. */
export async function skillsInsideAsync(rootDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const childName of await listSubdirsAsync(rootDir)) {
    const childDir = join(rootDir, childName);
    if (await hasSkillMdAsync(childDir)) {
      found.push(childDir);
      continue; // don't descend past a discovered skill
    }
    for (const grandName of await listSubdirsAsync(childDir)) {
      const grandDir = join(childDir, grandName);
      if (await hasSkillMdAsync(grandDir)) found.push(grandDir);
    }
  }
  return found;
}

/** Async counterpart of `skillsUnder`. */
export async function skillsUnderAsync(path: string): Promise<string[]> {
  if (!(await sandboxAllowsAsync(path)) || !(await isDirAsync(path))) return [];
  if (await hasSkillMdAsync(path)) return [path];
  const out: string[] = [];
  for (const name of await listSubdirsAsync(path)) {
    const dir = join(path, name);
    if (await hasSkillMdAsync(dir)) out.push(dir);
  }
  return out;
}
