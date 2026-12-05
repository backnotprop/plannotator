/**
 * Skills that come with plugins and extensions installed in the agent
 * harnesses Plannotator supports. Each source reads only files: it never runs
 * a harness CLI or plugin code. Only user-scoped installs are read, since the
 * pickers list global, user-owned skills. Anything unreadable or malformed is
 * skipped with one log line and never throws.
 *
 * Server-side (node:fs). Vendored to Pi.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { baseName, errorText, isRecord, manifestSkillPaths, readJson, skillsAt, userHome } from "./plugin-skill-reads";
import { codexPluginSkills } from "./plugin-skills-codex";
import { geminiExtensionSkills, qwenExtensionSkills } from "./plugin-skills-extensions";
import { opencodeConfigSkills } from "./plugin-skills-opencode";
import { type DiscoveredSkill, sandboxAllows } from "./skill-dirs";

/** Where Claude Code reads managed settings on this platform. */
export function claudeManagedDir(): string {
  if (process.platform === "darwin") return "/Library/Application Support/ClaudeCode";
  if (process.platform === "win32") return "C:\\Program Files\\ClaudeCode";
  return "/etc/claude-code";
}

/** `enabledPlugins` across the user layer, then the managed layer, later files overriding. */
function claudeEnabledPlugins(claudeHome: string, managedDir: string): Map<string, unknown> {
  const files = [join(claudeHome, "settings.json"), join(managedDir, "managed-settings.json")];
  const dropIns = join(managedDir, "managed-settings.d");
  if (sandboxAllows(dropIns) && existsSync(dropIns)) {
    try {
      for (const name of readdirSync(dropIns).filter((n) => n.endsWith(".json")).sort()) {
        files.push(join(dropIns, name));
      }
    } catch (err) {
      console.error(`[plannotator] Could not read ${dropIns}: ${errorText(err)}`);
    }
  }
  const enabled = new Map<string, unknown>();
  for (const path of files) {
    const settings = readJson(path);
    if (!isRecord(settings) || !isRecord(settings.enabledPlugins)) continue;
    for (const [key, value] of Object.entries(settings.enabledPlugins)) enabled.set(key, value);
  }
  return enabled;
}

/**
 * Claude Code plugin skills, named `<plugin>:<skill>`. Reads
 * `plugins/installed_plugins.json` for `user` and `managed` installs that
 * `enabledPlugins` turns on.
 */
export function claudePluginSkills(
  home: string = userHome(),
  managedDir: string = claudeManagedDir(),
): DiscoveredSkill[] {
  const claudeHome = process.env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  const installed = readJson(join(claudeHome, "plugins", "installed_plugins.json"));
  if (!isRecord(installed) || !isRecord(installed.plugins)) return [];
  const enabled = claudeEnabledPlugins(claudeHome, managedDir);

  const out: DiscoveredSkill[] = [];
  for (const [key, installs] of Object.entries(installed.plugins)) {
    if (enabled.get(key) !== true || !Array.isArray(installs)) continue;
    for (const install of installs) {
      if (!isRecord(install) || typeof install.installPath !== "string") continue;
      if (install.scope !== "user" && install.scope !== "managed") continue;
      const installPath = install.installPath;
      const manifest = readJson(join(installPath, ".claude-plugin", "plugin.json"));
      const pluginName =
        isRecord(manifest) && typeof manifest.name === "string" && manifest.name
          ? manifest.name
          : key.replace(/@.*$/, "");
      const paths = [
        join(installPath, "skills"),
        ...manifestSkillPaths(installPath, isRecord(manifest) ? manifest.skills : undefined),
      ];
      out.push(...skillsAt(paths, "claude", (dir) => `${pluginName}:${baseName(dir)}`));
    }
  }
  return out;
}

/**
 * Every plugin source's skills, in a fixed harness order. A source that throws
 * is logged and skipped, so the other sources and the global skills still list.
 */
export function discoverPluginSkills(managedDir: string = claudeManagedDir()): DiscoveredSkill[] {
  const home = userHome();
  const sources: Array<[harness: string, read: () => DiscoveredSkill[]]> = [
    ["Claude Code", () => claudePluginSkills(home, managedDir)],
    ["Codex", () => codexPluginSkills(home)],
    ["Gemini CLI", () => geminiExtensionSkills(home)],
    ["Qwen Code", () => qwenExtensionSkills(home)],
    ["OpenCode", () => opencodeConfigSkills(home)],
  ];
  const out: DiscoveredSkill[] = [];
  for (const [harness, read] of sources) {
    try {
      out.push(...read());
    } catch (err) {
      console.error(`[plannotator] Skipped ${harness} plugin skills: ${errorText(err)}`);
    }
  }
  return out;
}
