import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { claudePluginSkills, discoverPluginSkills } from "./plugin-skills";
import { names, useScratchHome, writeJson, writeSkill, writeText } from "../../tests/helpers/plugin-skills-scratch";

const scratch = useScratchHome();

describe("claudePluginSkills", () => {
  let claude: string;
  let managed: string;

  /** Install `<name>@market` at `scope` with the given skill folder names. */
  function install(name: string, scope: string, skills: string[], manifest?: unknown) {
    const installPath = join(claude, "plugins", "cache", "market", name, "abc123");
    for (const skill of skills) writeSkill(join(installPath, "skills", skill));
    if (manifest !== undefined) writeJson(join(installPath, ".claude-plugin", "plugin.json"), manifest);
    return { scope, installPath };
  }

  function writeInstalled(plugins: Record<string, unknown[]>) {
    writeJson(join(claude, "plugins", "installed_plugins.json"), { version: 2, plugins });
  }

  let home: string;

  beforeEach(() => {
    home = scratch.home;
    claude = join(home, ".claude");
    managed = join(scratch.base, "managed");
  });

  test("reads enabled user and managed installs, named plugin:skill", () => {
    writeInstalled({
      "writing@market": [install("writing", "user", ["writing", "review"])],
      "ops@market": [install("ops", "managed", ["deploy"])],
    });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "writing@market": true, "ops@market": true } });

    const skills = claudePluginSkills(home, managed);
    expect(names(skills)).toEqual(["ops:deploy", "writing:review", "writing:writing"]);
    expect(skills.every((s) => s.root === "claude")).toBe(true);
    const writing = skills.find((s) => s.name === "writing:writing")!;
    expect(writing.skillMdPath).toBe(join(writing.sourcePath, "SKILL.md"));
  });

  test("skips project and local installs and disabled or unlisted plugins", () => {
    writeInstalled({
      "proj@market": [install("proj", "project", ["p"])],
      "loc@market": [install("loc", "local", ["l"])],
      "off@market": [install("off", "user", ["o"])],
      "unlisted@market": [install("unlisted", "user", ["u"])],
    });
    writeJson(join(claude, "settings.json"), {
      enabledPlugins: { "proj@market": true, "loc@market": true, "off@market": false },
    });
    expect(claudePluginSkills(home, managed)).toEqual([]);
  });

  test("the managed layer overrides the user layer, drop-ins last in name order", () => {
    writeInstalled({
      "a@market": [install("a", "user", ["a"])],
      "b@market": [install("b", "user", ["b"])],
      "c@market": [install("c", "user", ["c"])],
    });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "a@market": true, "b@market": true } });
    writeJson(join(managed, "managed-settings.json"), { enabledPlugins: { "a@market": false, "c@market": true } });
    writeJson(join(managed, "managed-settings.d", "10-on.json"), { enabledPlugins: { "c@market": false } });
    writeJson(join(managed, "managed-settings.d", "20-on.json"), { enabledPlugins: { "c@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["b:b", "c:c"]);
  });

  test("the manifest's name and skills paths are honored", () => {
    const entry = install("raw", "user", ["base"], { name: "pretty", skills: ["./extra", "single"] });
    writeSkill(join(entry.installPath, "extra", "one"));
    writeSkill(join(entry.installPath, "single"));
    writeInstalled({ "raw@market": [entry] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "raw@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["pretty:base", "pretty:one", "pretty:single"]);
  });

  test("only one level under a skills path is read", () => {
    const entry = install("deep", "user", ["top"], { skills: ["./extra"] });
    writeSkill(join(entry.installPath, "skills", "group", "nested"));
    writeSkill(join(entry.installPath, "extra", "group", "two"));
    writeSkill(join(entry.installPath, "extra", "one"));
    writeInstalled({ "deep@market": [entry] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "deep@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["deep:one", "deep:top"]);
  });

  test("a manifest path outside the plugin is ignored", () => {
    // <claude>/plugins/cache/market/escape/abc123 + ../../../../outside = <claude>/plugins/outside
    const entry = install("escape", "user", [], { skills: ["../../../../outside", join(scratch.base, "far"), "./inside"] });
    writeSkill(join(claude, "plugins", "outside", "loose"));
    writeSkill(join(scratch.base, "far", "away"));
    writeSkill(join(entry.installPath, "inside", "kept"));
    writeInstalled({ "escape@market": [entry] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "escape@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["escape:kept"]);
  });

  test("CLAUDE_CONFIG_DIR moves the config home", () => {
    claude = join(scratch.base, "elsewhere");
    scratch.setEnv("CLAUDE_CONFIG_DIR", claude);
    writeInstalled({ "w@market": [install("w", "user", ["s"])] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "w@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["w:s"]);
  });

  test.each<{ name: string; installed: unknown; settings: unknown; manifest?: unknown }>([
    { name: "installed file malformed", installed: "{not json", settings: { enabledPlugins: { "w@market": true } } },
    { name: "plugins not an object", installed: { plugins: [] }, settings: { enabledPlugins: { "w@market": true } } },
    { name: "settings malformed", installed: null, settings: "{oops" },
  ])("$name: skipped without a throw", ({ installed, settings }) => {
    const entry = install("w", "user", ["s"]);
    writeJson(
      join(claude, "plugins", "installed_plugins.json"),
      installed ?? { plugins: { "w@market": [entry, "junk", { scope: "user" }] } },
    );
    writeJson(join(claude, "settings.json"), settings);
    expect(() => claudePluginSkills(home, managed)).not.toThrow();
    expect(claudePluginSkills(home, managed)).toEqual([]);
  });

  test("a malformed manifest falls back to the key's plugin name", () => {
    const entry = install("w", "user", ["s"], "{broken");
    writeInstalled({ "w@market": [entry] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "w@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["w:s"]);
  });
});


describe("discoverPluginSkills", () => {
  test("a home with no harness installed finds nothing and logs nothing", () => {
    // The sandbox refuses a missing path under /tmp before any read, which would hide a log.
    // With it off, every folder read must be scratch: HOME is, and so is the managed settings folder.
    scratch.setEnv("PLANNOTATOR_TEST_SANDBOX", undefined);
    const errors = spyOn(console, "error");
    try {
      expect(discoverPluginSkills(join(scratch.base, "managed"))).toEqual([]);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test("a source that throws is logged and skipped, and the other sources still list", () => {
    const managed = join(scratch.base, "managed");
    const claude = join(scratch.home, ".claude");
    const installPath = join(claude, "plugins", "cache", "market", "w", "abc123");
    writeSkill(join(installPath, "skills", "s"));
    writeJson(join(claude, "plugins", "installed_plugins.json"), { version: 2, plugins: { "w@market": [{ scope: "user", installPath }] } });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "w@market": true } });
    writeSkill(join(scratch.home, ".codex", "plugins", "cache", "mk", "p", "1.0.0", "skills", "c"));
    writeText(join(scratch.home, ".codex", "config.toml"), "");
    writeSkill(join(scratch.home, ".gemini", "extensions", "ext", "skills", "g"));
    // Only the Codex source reads a config.toml; make that read throw.
    const realExists = fs.existsSync;
    const exists = spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) => {
      if (String(p).endsWith("config.toml")) throw new Error("codex exploded");
      return realExists(p);
    });
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(names(discoverPluginSkills(managed))).toEqual(["g", "w:s"]);
      expect(errors.mock.calls.some((call) => String(call[0]).includes("codex exploded"))).toBe(true);
    } finally {
      exists.mockRestore();
      errors.mockRestore();
    }
  });
});
