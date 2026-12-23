/**
 * OpenCode (sst/opencode): plugins add skills in code at runtime, so this reads
 * the `skills` array of the global opencode.json and opencode.jsonc instead.
 */

import { isAbsolute, join } from "node:path";
import { stripJsonComments } from "./agent-files";
import { baseName, isRecord, readJson, readJsonAsync, skillsAt, skillsAtAsync, userHome } from "./plugin-skill-reads";
import type { DiscoveredSkill } from "./skill-dirs";

export function opencodeConfigDir(home: string): string {
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return process.env.OPENCODE_CONFIG_DIR?.trim() || join(configHome, "opencode");
}

/** The absolute folder an entry names, or undefined for a relative path or URL. */
function entryDir(entry: string, home: string): string | undefined {
  if (entry === "~") return home;
  if (entry.startsWith("~/")) return join(home, entry.slice(2));
  return isAbsolute(entry) ? entry : undefined;
}

/** Skills in the folders listed by the `skills` array of the global OpenCode config, named by folder. */
export function opencodeConfigSkills(home: string = userHome()): DiscoveredSkill[] {
  const configDir = opencodeConfigDir(home);
  const paths: string[] = [];
  for (const file of ["opencode.json", "opencode.jsonc"]) {
    const config = readJson(join(configDir, file), "user", stripJsonComments);
    if (!isRecord(config) || !Array.isArray(config.skills)) continue;
    for (const entry of config.skills) {
      const dir = typeof entry === "string" ? entryDir(entry, home) : undefined;
      if (dir) paths.push(dir, join(dir, "skill"), join(dir, "skills"));
    }
  }
  // The person's own folders, listed in their own config: read as the global skill folders are.
  return skillsAt(paths, "opencode", baseName, "user");
}

/** Async counterpart of `opencodeConfigSkills`. */
export async function opencodeConfigSkillsAsync(home: string = userHome()): Promise<DiscoveredSkill[]> {
  const configDir = opencodeConfigDir(home);
  const paths: string[] = [];
  for (const file of ["opencode.json", "opencode.jsonc"]) {
    const config = await readJsonAsync(join(configDir, file), "user", stripJsonComments);
    if (!isRecord(config) || !Array.isArray(config.skills)) continue;
    for (const entry of config.skills) {
      const dir = typeof entry === "string" ? entryDir(entry, home) : undefined;
      if (dir) paths.push(dir, join(dir, "skill"), join(dir, "skills"));
    }
  }
  return skillsAtAsync(paths, "opencode", baseName, "user");
}
