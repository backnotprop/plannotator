import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { MAX_MANIFEST_BYTES } from "./plugin-skill-reads";
import { claudePluginSkills, discoverPluginSkills } from "./plugin-skills";
import { readReferenceSkillContent } from "./review-skill-loader";
import { names, useScratchHome, writeJson, writeSkill, writeText } from "../../tests/helpers/plugin-skills-scratch";

const scratch = useScratchHome();

/** Link folder `link` to folder `target` (a junction on Windows, which needs no extra rights). */
function linkDir(target: string, link: string) {
  fs.mkdirSync(dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

function linkFile(target: string, link: string) {
  fs.mkdirSync(dirname(link), { recursive: true });
  fs.symlinkSync(target, link, "file");
}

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

  test.each(["two\nlines", "has space", "a:b", "slash/name", ""])("a manifest name %j falls back to the key's plugin name", (bad) => {
    writeInstalled({ "w@market": [install("w", "user", ["s"], { name: bad })] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "w@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["w:s"]);
  });

  test("a skill folder linked to a shared folder outside the plugin lists", () => {
    const entry = install("dockhand", "user", ["kept"]);
    writeSkill(join(scratch.base, "elsewhere", "shared"));
    linkDir(join(scratch.base, "elsewhere", "shared"), join(entry.installPath, "skills", "shared"));
    writeInstalled({ "dockhand@market": [entry] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "dockhand@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["dockhand:kept", "dockhand:shared"]);
  });

  test("a per-file link tree lists its skills: each SKILL.md a link into a store or dotfiles folder", () => {
    // Nix home-manager (recursive) or symlinkJoin, GNU Stow --no-folding, chezmoi symlink mode: real folders, linked files.
    const installPath = join(claude, "plugins", "cache", "market", "tree", "abc123");
    const store = join(scratch.base, "nix", "store");
    writeSkill(join(store, "0123456789abcdfghijklmnpqrsvwxyz-src", "skills", "deploy"));
    linkFile(join(store, "0123456789abcdfghijklmnpqrsvwxyz-src", "skills", "deploy", "SKILL.md"), join(installPath, "skills", "deploy", "SKILL.md"));
    writeText(join(store, "zyxwvsrqpnmlkjihgfdcba9876543210-SKILL.md"), "---\nname: x\n---\nbody\n");
    linkFile(join(store, "zyxwvsrqpnmlkjihgfdcba9876543210-SKILL.md"), join(installPath, "skills", "single", "SKILL.md"));
    // home.file.<x>.text or pkgs.writeText: a store file named `<hash>-hm_SKILL.md`.
    writeText(join(store, "abcdfghijklmnpqrsvwxyz0123456789-hm_SKILL.md"), "---\nname: x\n---\nbody\n");
    linkFile(join(store, "abcdfghijklmnpqrsvwxyz0123456789-hm_SKILL.md"), join(installPath, "skills", "written", "SKILL.md"));
    writeText(join(home, "dotfiles", "review", "skill.md"), "---\nname: x\n---\nbody\n");
    linkFile(join(home, "dotfiles", "review", "skill.md"), join(installPath, "skills", "review", "SKILL.md"));
    writeInstalled({ "tree@market": [{ scope: "user", installPath }] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "tree@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["tree:deploy", "tree:review", "tree:single", "tree:written"]);
    expect(readReferenceSkillContent("tree:deploy")?.content).toBe("body");
  });

  test("a SKILL.md linked to a file that is not a .md file is neither listed nor served, and is logged; a linked note or a long one lists", () => {
    const entry = install("dockhand", "user", ["kept"]);
    writeText(join(home, ".ssh", "id_rsa"), "not a skill\n");
    linkFile(join(home, ".ssh", "id_rsa"), join(entry.installPath, "skills", "peek", "SKILL.md"));
    writeText(join(home, "project", ".env"), "TOKEN=not a skill\n");
    linkFile(join(home, "project", ".env"), join(entry.installPath, "skills", "env", "SKILL.md"));
    writeText(join(home, "notes", "review.md"), "---\nname: x\n---\nnotes body\n");
    linkFile(join(home, "notes", "review.md"), join(entry.installPath, "skills", "notes", "SKILL.md"));
    writeText(join(entry.installPath, "skills", "long", "SKILL.md"), `---\nname: x\n---\n${"x".repeat(2 * MAX_MANIFEST_BYTES)}\n`);
    writeInstalled({ "dockhand@market": [entry] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "dockhand@market": true } });
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(names(claudePluginSkills(home, managed))).toEqual(["dockhand:kept", "dockhand:long", "dockhand:notes"]);
      const logged = errors.mock.calls.map((call) => String(call[0]));
      for (const skill of ["peek", "env"]) {
        expect(logged.some((line) => line.includes(join(entry.installPath, "skills", skill)))).toBe(true);
      }
      expect(logged.some((line) => line.includes("not a skill"))).toBe(false);
      expect(readReferenceSkillContent("dockhand:peek")).toBeNull();
      expect(readReferenceSkillContent("dockhand:env")).toBeNull();
      expect(readReferenceSkillContent("dockhand:notes")?.content).toBe("notes body");
      expect(readReferenceSkillContent("dockhand:kept")?.content).toBe("body");
    } finally {
      errors.mockRestore();
    }
  });

  test("a plugin folder that is itself a link, and a skill linked within it, list", () => {
    // A local plugin linked in for development: the install path is a link to the real folder.
    const real = join(scratch.base, "code", "local-plugin");
    writeSkill(join(real, "skills", "own"));
    writeSkill(join(real, "shared", "inner"));
    linkDir(join(real, "shared", "inner"), join(real, "skills", "alias"));
    const installPath = join(claude, "plugins", "cache", "market", "local", "dev");
    linkDir(real, installPath);
    writeInstalled({ "local@market": [{ scope: "user", installPath }] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "local@market": true } });
    expect(names(claudePluginSkills(home, managed))).toEqual(["local:alias", "local:own"]);
  });

  test.skipIf(process.platform === "win32")("a named pipe where the manifest should be is skipped, not waited on", () => {
    const entry = install("w", "user", ["s"]);
    fs.mkdirSync(join(entry.installPath, ".claude-plugin"), { recursive: true });
    expect(Bun.spawnSync(["mkfifo", join(entry.installPath, ".claude-plugin", "plugin.json")]).exitCode).toBe(0);
    writeInstalled({ "w@market": [entry] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "w@market": true } });
    // In a child process with a deadline: a read that blocks on the pipe would hold this test runner forever.
    const script = `import { claudePluginSkills } from ${JSON.stringify(join(import.meta.dir, "plugin-skills.ts"))};
console.log(JSON.stringify(claudePluginSkills(${JSON.stringify(home)}, ${JSON.stringify(managed)}).map((s) => s.name)));`;
    const run = Bun.spawnSync([process.execPath, "-e", script], { env: { ...process.env }, timeout: 4_000, stderr: "pipe" });
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toEqual(["w:s"]);
  });

  test("the person's own installed list and settings are read past the plugin manifest cap", () => {
    const pad = "x".repeat(2 * MAX_MANIFEST_BYTES);
    writeJson(join(claude, "plugins", "installed_plugins.json"), {
      version: 2,
      plugins: { "w@market": [install("w", "user", ["s"])] },
      pad,
    });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "w@market": true }, pad });
    expect(names(claudePluginSkills(home, managed))).toEqual(["w:s"]);
  });

  test("a platform that refuses the no-follow open still reads the manifest", () => {
    writeInstalled({ "w@market": [install("w", "user", ["s"], { name: "pretty" })] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "w@market": true } });
    const realOpen = fs.openSync;
    // Refuse every open that asks for more than read-only, as a platform without O_NOFOLLOW or O_NONBLOCK might.
    const open = spyOn(fs, "openSync").mockImplementation(((path: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode) => {
      if (typeof flags === "number" && flags !== fs.constants.O_RDONLY) {
        throw Object.assign(new Error("EINVAL: invalid argument, open"), { code: "EINVAL" });
      }
      return realOpen(path, flags, mode);
    }) as typeof fs.openSync);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(names(claudePluginSkills(home, managed))).toEqual(["pretty:s"]);
    } finally {
      open.mockRestore();
      errors.mockRestore();
    }
  });

  test("a manifest over the size cap is skipped", () => {
    const big = JSON.stringify({ name: "big", pad: "x".repeat(2 * MAX_MANIFEST_BYTES) });
    writeInstalled({ "w@market": [install("w", "user", ["s"], big)] });
    writeJson(join(claude, "settings.json"), { enabledPlugins: { "w@market": true } });
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(names(claudePluginSkills(home, managed))).toEqual(["w:s"]);
    } finally {
      errors.mockRestore();
    }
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
