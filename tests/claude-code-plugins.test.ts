/**
 * The two Claude Code plugins from this repo's marketplace: `plannotator` (apps/hook) and its companion
 * `plannotator-run` (apps/hook-run), whose one hook Claude Code before 2.1.326 refuses.
 *
 * What can regress: a `dependencies` link between them (on Claude Code 2.1.287 a `plugin update` that adds one does
 * not install it and marks the main plugin failed to load); the companion falling out of step with the main
 * plugin's version (a release would ship one plugin's update without the other's); the marketplace losing either
 * plugin or pointing it at the wrong folder, or no longer offering an id the installers and the daily check install;
 * the companion's hooks file loading more than its one module.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CLAUDE_MAIN_PLUGIN_ID, CLAUDE_RUN_COMPANION_ID } from "../packages/server/claude-run-companion";

const root = resolve(import.meta.dir, "..");
const json = (relativePath: string) => JSON.parse(readFileSync(resolve(root, relativePath), "utf8"));

const main = json("apps/hook/.claude-plugin/plugin.json");
const companion = json("apps/hook-run/.claude-plugin/plugin.json");
const marketplace = json(".claude-plugin/marketplace.json");

describe("the plannotator and plannotator-run plugins", () => {
  test("no dependency link in either manifest or marketplace entry", () => {
    for (const manifest of [main, companion, ...marketplace.plugins]) expect(manifest.dependencies).toBeUndefined();
  });

  test("the companion's version is the main plugin's", () => {
    expect(companion.name).toBe("plannotator-run");
    expect(companion.version).toBe(main.version);
  });

  test("the marketplace offers both, each from its own folder", () => {
    const sources = Object.fromEntries(marketplace.plugins.map((plugin: { name: string; source: string }) => [plugin.name, plugin.source]));
    expect(sources).toEqual({ plannotator: "./apps/hook", "plannotator-run": "./apps/hook-run" });
  });

  // Installed users update `plannotator-run@plannotator` from this marketplace: an entry removed or renamed leaves
  // them with "Plugin plannotator-run not found in marketplace plannotator" and a failing update. The entry stays
  // while installs exist; `plannotator uninstall` is how the companion is retired.
  test("the marketplace keeps an entry for every id the daily check and the installers install or update", () => {
    const offered = marketplace.plugins.map((plugin: { name: string }) => `${plugin.name}@${marketplace.name}`);
    const installed = [CLAUDE_MAIN_PLUGIN_ID, CLAUDE_RUN_COMPANION_ID];
    for (const [script, pattern] of [
      ["scripts/install.sh", /^CLAUDE_RUN_PLUGIN_ID="([^"]+)"$/m],
      ["scripts/install.ps1", /^\$claudeRunPluginId = "([^"]+)"$/m],
      ["scripts/install.cmd", /\$rid = '([^']+)'/],
    ] as const) {
      const id = pattern.exec(readFileSync(resolve(root, script), "utf8"))?.[1];
      expect(id).toBe(CLAUDE_RUN_COMPANION_ID);
    }
    for (const id of installed) expect(offered).toContain(id);
  });

  test("the companion loads one hooks module and no command hooks", () => {
    const hooks = json("apps/hook-run/hooks/hooks.json");
    expect(hooks.modules).toEqual(["./register.ts"]);
    expect(hooks.hooks).toBeUndefined();
  });
});
