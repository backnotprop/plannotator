const scratch = useScratchHome();

import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { MAX_MANIFEST_BYTES } from "./plugin-skill-reads";
import { codexPluginEnabled, codexPluginSkills } from "./plugin-skills-codex";
import { names, useScratchHome, writeJson, writeSkill, writeText } from "../../tests/helpers/plugin-skills-scratch";

/** Link folder `link` to folder `target` (a junction on Windows, which needs no extra rights). */
function linkDir(target: string, link: string) {
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

function linkFile(target: string, link: string) {
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link, "file");
}

describe("codexPluginEnabled", () => {
  test.each<{ name: string; toml: string; enabled: boolean }>([
    { name: "no config", toml: "", enabled: true },
    { name: "plugin table enabled=false", toml: '[plugins."p@m"]\nenabled = false\n', enabled: false },
    { name: "_default enabled=false", toml: "[plugins._default]\nenabled = false\n", enabled: false },
    {
      name: "plugin table true overrides _default false",
      toml: '[plugins._default]\nenabled = false\n[plugins."p@m"]\nenabled = true\n',
      enabled: true,
    },
    {
      name: "plugin table false after _default true",
      toml: '[plugins."p@m"]\nenabled = false\n[plugins._default]\nenabled = true\n',
      enabled: false,
    },
    {
      name: "comments and whitespace",
      toml: '# top\n  [plugins."p@m"]   # why\n   enabled   =   false   # off\n',
      enabled: false,
    },
    { name: "another plugin's table", toml: '[plugins."q@m"]\nenabled = false\n', enabled: true },
    {
      name: "enabled in a later unrelated table",
      toml: '[plugins."p@m"]\nother = 1\n[model]\nenabled = false\n',
      enabled: true,
    },
    { name: "other keys in the table", toml: '[plugins."p@m"]\nother = "x"\nenabled = false\nmore = 2\n', enabled: false },
    {
      name: "enabled in a later [[array of tables]] entry",
      toml: '[plugins."p@m"]\nenabled = true\n[[skills.config]]\npath = "/s/SKILL.md"\nenabled = false\n',
      enabled: true,
    },
  ])("$name", ({ toml, enabled }) => {
    expect(codexPluginEnabled(toml, "p@m")).toBe(enabled);
  });
});

describe("codexPluginSkills", () => {
  const cache = () => join(scratch.home, ".codex", "plugins", "cache");

  test("names skills <manifest name>:<skill> under the codex root", () => {
    writeSkill(join(cache(), "mk", "slack-plugin", "1.0.0", "skills", "search"));
    writeJson(join(cache(), "mk", "slack-plugin", "1.0.0", ".codex-plugin", "plugin.json"), { name: "slack" });
    writeSkill(join(cache(), "mk", "bare", "1.0.0", "skills", "go"));
    const skills = codexPluginSkills(scratch.home);
    expect(names(skills)).toEqual(["bare:go", "slack:search"]);
    expect(skills.every((s) => s.root === "codex")).toBe(true);
  });

  test.each<{ name: string; versions: string[]; active: string }>([
    { name: "local wins", versions: ["local", "9.9.9"], active: "local" },
    { name: "highest semver, not string order", versions: ["1.9.0", "1.10.0", "1.2.0"], active: "1.10.0" },
    { name: "release beats prerelease", versions: ["2.0.0-rc.1", "2.0.0"], active: "2.0.0" },
    { name: "string compare when a name is not semver", versions: ["abc123", "def456"], active: "def456" },
    { name: "disallowed folder names ignored", versions: ["1.0.0", "z z", "zz@"], active: "1.0.0" },
  ])("active version: $name", ({ versions, active }) => {
    for (const v of versions) writeSkill(join(cache(), "mk", "p", v, "skills", v));
    expect(names(codexPluginSkills(scratch.home))).toEqual([`p:${active}`]);
  });

  test("config.toml disables a plugin", () => {
    writeSkill(join(cache(), "mk", "on", "1.0.0", "skills", "a"));
    writeSkill(join(cache(), "mk", "off", "1.0.0", "skills", "b"));
    writeText(join(scratch.home, ".codex", "config.toml"), '[plugins."off@mk"]\nenabled = false\n');
    expect(names(codexPluginSkills(scratch.home))).toEqual(["on:a"]);
  });

  test("root plugin.json counts only with the agent-plugins.org v1 schema", () => {
    const withSchema = join(cache(), "mk", "a", "1.0.0");
    writeJson(join(withSchema, "plugin.json"), { $schema: "https://agent-plugins.org/schemas/1.0/plugin.json", name: "root-a" });
    writeJson(join(withSchema, ".codex-plugin", "plugin.json"), { name: "codex-a" });
    writeSkill(join(withSchema, "skills", "s"));
    const noSchema = join(cache(), "mk", "b", "1.0.0");
    writeJson(join(noSchema, "plugin.json"), { name: "root-b" });
    writeJson(join(noSchema, ".claude-plugin", "plugin.json"), { name: "claude-b" });
    writeJson(join(noSchema, ".cursor-plugin", "plugin.json"), { name: "cursor-b" });
    writeSkill(join(noSchema, "skills", "s"));
    expect(names(codexPluginSkills(scratch.home))).toEqual(["claude-b:s", "root-a:s"]);
  });

  test("manifest skills paths replace skills/, migrated-command-skills is always read", () => {
    const dir = join(cache(), "mk", "p", "1.0.0");
    writeJson(join(dir, ".codex-plugin", "plugin.json"), { skills: ["./custom", "./other"] });
    writeSkill(join(dir, "custom", "one"));
    writeSkill(join(dir, "other", "two"));
    writeSkill(join(dir, "skills", "ignored"));
    writeSkill(join(dir, ".codex-plugin", "migrated-command-skills", "cmd"));
    expect(names(codexPluginSkills(scratch.home))).toEqual(["p:cmd", "p:one", "p:two"]);
  });

  test("a string skills field is accepted", () => {
    const dir = join(cache(), "mk", "p", "1.0.0");
    writeJson(join(dir, ".codex-plugin", "plugin.json"), { skills: "./custom" });
    writeSkill(join(dir, "custom", "one"));
    expect(names(codexPluginSkills(scratch.home))).toEqual(["p:one"]);
  });

  test("a manifest path outside the plugin is ignored", () => {
    // <cache>/mk/p/1.0.0 + ../../../../outside = <codex home>/plugins/outside
    const dir = join(cache(), "mk", "p", "1.0.0");
    writeJson(join(dir, ".codex-plugin", "plugin.json"), { skills: ["../../../../outside", join(scratch.base, "far"), "./custom"] });
    writeSkill(join(scratch.home, ".codex", "plugins", "outside", "loose"));
    writeSkill(join(scratch.base, "far", "away"));
    writeSkill(join(dir, "custom", "one"));
    expect(names(codexPluginSkills(scratch.home))).toEqual(["p:one"]);
  });

  test("CODEX_HOME replaces ~/.codex", () => {
    const codexHome = join(scratch.base, "elsewhere");
    scratch.setEnv("CODEX_HOME", codexHome);
    writeSkill(join(codexHome, "plugins", "cache", "mk", "p", "1.0.0", "skills", "s"));
    writeSkill(join(cache(), "mk", "home", "1.0.0", "skills", "x"));
    expect(names(codexPluginSkills(scratch.home))).toEqual(["p:s"]);
  });

  test("a manifest name with a newline or odd characters falls back to the folder name", () => {
    writeJson(join(cache(), "mk", "p", "1.0.0", ".codex-plugin", "plugin.json"), { name: "two\nlines" });
    writeSkill(join(cache(), "mk", "p", "1.0.0", "skills", "s"));
    writeJson(join(cache(), "mk", "q", "1.0.0", ".codex-plugin", "plugin.json"), { name: "q <b>" });
    writeSkill(join(cache(), "mk", "q", "1.0.0", "skills", "t"));
    expect(names(codexPluginSkills(scratch.home))).toEqual(["p:s", "q:t"]);
  });

  test("skills linked to a shared folder or file by file list; a SKILL.md linked to a file that is not a .md file does not", () => {
    const dir = join(cache(), "mk", "p", "1.0.0");
    writeSkill(join(dir, "skills", "kept"));
    writeSkill(join(scratch.base, "elsewhere", "shared"));
    linkDir(join(scratch.base, "elsewhere", "shared"), join(dir, "skills", "shared"));
    // A per-file link tree: a real folder whose SKILL.md is a link into a store.
    writeSkill(join(scratch.base, "store", "0123456789abcdfghijklmnpqrsvwxyz-src", "deploy"));
    linkFile(join(scratch.base, "store", "0123456789abcdfghijklmnpqrsvwxyz-src", "deploy", "SKILL.md"), join(dir, "skills", "deploy", "SKILL.md"));
    writeText(join(scratch.base, "store", "abcdfghijklmnpqrsvwxyz0123456789-hm_SKILL.md"), "---\nname: x\n---\nbody\n");
    linkFile(join(scratch.base, "store", "abcdfghijklmnpqrsvwxyz0123456789-hm_SKILL.md"), join(dir, "skills", "written", "SKILL.md"));
    writeText(join(scratch.home, "notes", "review.md"), "---\nname: x\n---\nbody\n");
    linkFile(join(scratch.home, "notes", "review.md"), join(dir, "skills", "notes", "SKILL.md"));
    writeText(join(scratch.home, ".ssh", "id_rsa"), "not a skill\n");
    linkFile(join(scratch.home, ".ssh", "id_rsa"), join(dir, "skills", "peek", "SKILL.md"));
    writeText(join(scratch.home, "project", ".env"), "TOKEN=x\n");
    linkFile(join(scratch.home, "project", ".env"), join(dir, "skills", "env", "SKILL.md"));
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(names(codexPluginSkills(scratch.home))).toEqual(["p:deploy", "p:kept", "p:notes", "p:shared", "p:written"]);
      for (const skill of ["peek", "env"]) {
        expect(errors.mock.calls.some((call) => String(call[0]).includes(join(dir, "skills", skill)))).toBe(true);
      }
    } finally {
      errors.mockRestore();
    }
  });

  test("a config.toml past the plugin manifest cap still disables its plugins", () => {
    writeSkill(join(cache(), "mk", "on", "1.0.0", "skills", "a"));
    writeSkill(join(cache(), "mk", "off", "1.0.0", "skills", "b"));
    const pad = `# ${"x".repeat(2 * MAX_MANIFEST_BYTES)}\n`;
    writeText(join(scratch.home, ".codex", "config.toml"), `${pad}[plugins."off@mk"]\nenabled = false\n`);
    expect(names(codexPluginSkills(scratch.home))).toEqual(["on:a"]);
  });

  test("a malformed manifest and a missing cache give no throw", () => {
    expect(codexPluginSkills(scratch.home)).toEqual([]);
    const dir = join(cache(), "mk", "p", "1.0.0");
    writeJson(join(dir, ".codex-plugin", "plugin.json"), "{ nope");
    writeSkill(join(dir, "skills", "s"));
    expect(names(codexPluginSkills(scratch.home))).toEqual(["p:s"]);
  });
});
