/**
 * Codex plugin skills. Upstream: openai/codex at aa7be69, core-plugins/src
 * (store.rs, manifest.rs, loader.rs) and config/src/types.rs.
 */

import { join } from "node:path";
import { baseName, isRecord, manifestName, manifestSkillPaths, readJson, readJsonAsync, readText, readTextAsync, skillsAt, skillsAtAsync, stringList, userHome } from "./plugin-skill-reads";
import { type DiscoveredSkill, isDir, isDirAsync, listSubdirs, listSubdirsAsync, sandboxAllows, sandboxAllowsAsync } from "./skill-dirs";

const FOLDER_NAME = /^[A-Za-z0-9.+_-]+$/;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** The name in a `[table]` or `[[array.of.tables]]` header line, else undefined. */
function tableName(line: string): string | undefined {
  const match = /^\s*(?:\[\[([^\[\]]+)\]\]|\[([^\[\]]+)\])\s*(?:#.*)?$/.exec(line);
  return (match?.[1] ?? match?.[2])?.trim();
}

/** Whether config.toml text leaves plugin `id` ("<plugin>@<marketplace>") enabled: its own table takes precedence over `[plugins._default]`. */
export function codexPluginEnabled(tomlText: string, id: string): boolean {
  const own = new Set([`plugins."${id}"`, `plugins.'${id}'`]);
  let section: "own" | "default" | undefined;
  let ownValue: boolean | undefined;
  let defaultValue: boolean | undefined;
  for (const line of tomlText.split(/\r?\n/)) {
    const table = tableName(line);
    if (table !== undefined) {
      section = own.has(table) ? "own" : table === "plugins._default" ? "default" : undefined;
      continue;
    }
    if (!section) continue;
    const match = /^\s*enabled\s*=\s*(true|false)\s*(?:#.*)?$/.exec(line);
    if (!match) continue;
    if (section === "own") ownValue = match[1] === "true";
    else defaultValue = match[1] === "true";
  }
  return ownValue ?? defaultValue ?? true;
}

function compareIdentifiers(a: string, b: string): number {
  const ap = a.split(".");
  const bp = b.split(".");
  for (let i = 0; i < Math.min(ap.length, bp.length); i++) {
    const x = ap[i];
    const y = bp[i];
    const bothNumeric = /^\d+$/.test(x) && /^\d+$/.test(y);
    const diff = bothNumeric ? Number(x) - Number(y) : x < y ? -1 : x > y ? 1 : 0;
    if (diff !== 0) return diff;
  }
  return ap.length - bp.length;
}

function compareSemver(a: RegExpExecArray, b: RegExpExecArray): number {
  for (let i = 1; i <= 3; i++) {
    const diff = Number(a[i]) - Number(b[i]);
    if (diff !== 0) return diff;
  }
  if (a[4] === undefined || b[4] === undefined) return a[4] === b[4] ? 0 : a[4] === undefined ? 1 : -1;
  return compareIdentifiers(a[4], b[4]);
}

function activeVersion(versions: string[]): string | undefined {
  const valid = versions.filter((v) => FOLDER_NAME.test(v));
  if (valid.includes("local")) return "local";
  const parsed = valid.map((v) => SEMVER.exec(v));
  if (valid.length > 0 && parsed.every((p) => p !== null)) {
    let best = 0;
    for (let i = 1; i < valid.length; i++) {
      if (compareSemver(parsed[i]!, parsed[best]!) > 0) best = i;
    }
    return valid[best];
  }
  return valid.sort().at(-1);
}

function readManifest(pluginDir: string): Record<string, unknown> | undefined {
  const root = readJson(join(pluginDir, "plugin.json"), "plugin");
  if (isRecord(root) && typeof root.$schema === "string" && root.$schema.includes("agent-plugins.org/schemas/1.")) {
    return root;
  }
  for (const folder of [".codex-plugin", ".claude-plugin", ".cursor-plugin"]) {
    const manifest = readJson(join(pluginDir, folder, "plugin.json"), "plugin");
    if (isRecord(manifest)) return manifest;
  }
  return undefined;
}

function subdirs(dir: string): string[] {
  return sandboxAllows(dir) && isDir(dir) ? listSubdirs(dir) : [];
}

/**
 * Skills of enabled Codex plugins in `<codex home>/plugins/cache/<marketplace>/<plugin>/<version>`,
 * named `<plugin>:<skill>`.
 */
export function codexPluginSkills(home: string = userHome()): DiscoveredSkill[] {
  const codexHome = process.env.CODEX_HOME?.trim() || join(home, ".codex");
  const cache = join(codexHome, "plugins", "cache");
  const config = readText(join(codexHome, "config.toml"), "user") ?? "";

  const out: DiscoveredSkill[] = [];
  for (const marketplace of subdirs(cache).filter((n) => FOLDER_NAME.test(n))) {
    for (const plugin of subdirs(join(cache, marketplace)).filter((n) => FOLDER_NAME.test(n))) {
      if (!codexPluginEnabled(config, `${plugin}@${marketplace}`)) continue;
      const pluginRoot = join(cache, marketplace, plugin);
      const version = activeVersion(subdirs(pluginRoot));
      if (!version) continue;
      const pluginDir = join(pluginRoot, version);
      const manifest = readManifest(pluginDir);
      const pluginName = manifestName(manifest, plugin);
      const declared = manifest ? stringList(manifest.skills) : [];
      const paths = [
        ...(declared.length > 0 ? manifestSkillPaths(pluginDir, declared) : [join(pluginDir, "skills")]),
        join(pluginDir, ".codex-plugin", "migrated-command-skills"),
      ];
      out.push(...skillsAt(paths, "codex", (dir) => `${pluginName}:${baseName(dir)}`, "plugin"));
    }
  }
  return out;
}

async function readManifestAsync(pluginDir: string): Promise<Record<string, unknown> | undefined> {
  const root = await readJsonAsync(join(pluginDir, "plugin.json"), "plugin");
  if (isRecord(root) && typeof root.$schema === "string" && root.$schema.includes("agent-plugins.org/schemas/1.")) {
    return root;
  }
  for (const folder of [".codex-plugin", ".claude-plugin", ".cursor-plugin"]) {
    const manifest = await readJsonAsync(join(pluginDir, folder, "plugin.json"), "plugin");
    if (isRecord(manifest)) return manifest;
  }
  return undefined;
}

async function subdirsAsync(dir: string): Promise<string[]> {
  return (await sandboxAllowsAsync(dir)) && (await isDirAsync(dir)) ? listSubdirsAsync(dir) : [];
}

/** Async counterpart of `codexPluginSkills`. */
export async function codexPluginSkillsAsync(home: string = userHome()): Promise<DiscoveredSkill[]> {
  const codexHome = process.env.CODEX_HOME?.trim() || join(home, ".codex");
  const cache = join(codexHome, "plugins", "cache");
  const config = (await readTextAsync(join(codexHome, "config.toml"), "user")) ?? "";

  const out: DiscoveredSkill[] = [];
  for (const marketplace of (await subdirsAsync(cache)).filter((n) => FOLDER_NAME.test(n))) {
    for (const plugin of (await subdirsAsync(join(cache, marketplace))).filter((n) => FOLDER_NAME.test(n))) {
      if (!codexPluginEnabled(config, `${plugin}@${marketplace}`)) continue;
      const pluginRoot = join(cache, marketplace, plugin);
      const version = activeVersion(await subdirsAsync(pluginRoot));
      if (!version) continue;
      const pluginDir = join(pluginRoot, version);
      const manifest = await readManifestAsync(pluginDir);
      const pluginName = manifestName(manifest, plugin);
      const declared = manifest ? stringList(manifest.skills) : [];
      const paths = [
        ...(declared.length > 0 ? manifestSkillPaths(pluginDir, declared) : [join(pluginDir, "skills")]),
        join(pluginDir, ".codex-plugin", "migrated-command-skills"),
      ];
      out.push(...(await skillsAtAsync(paths, "codex", (dir) => `${pluginName}:${baseName(dir)}`, "plugin")));
    }
  }
  return out;
}
