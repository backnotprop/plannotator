import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { piPackageSkills } from "./plugin-skills-pi";
import { names, useScratchHome, writeJson, writeSkill } from "./plugin-skills-fixtures";

const scratch = useScratchHome();

const agentDir = () => join(scratch.home, ".pi", "agent");
const writePackages = (packages: unknown[]) => writeJson(join(agentDir(), "settings.json"), { packages });

describe("piPackageSkills", () => {
  test.each<{ name: string; source: string; dir: string[] }>([
    { name: "npm", source: "npm:pkg", dir: ["npm", "node_modules", "pkg"] },
    { name: "scoped versioned npm", source: "npm:@scope/pkg@1.2.3", dir: ["npm", "node_modules", "@scope", "pkg"] },
    { name: "git: prefix", source: "git:github.com/u/r", dir: ["git", "github.com", "u", "r"] },
    { name: "git: with ref and .git", source: "git:github.com/u/r.git@v1", dir: ["git", "github.com", "u", "r"] },
    { name: "https", source: "https://github.com/u/r", dir: ["git", "github.com", "u", "r"] },
    { name: "https with .git and ref", source: "https://github.com/u/r.git@main", dir: ["git", "github.com", "u", "r"] },
    { name: "scp-style ssh", source: "git@github.com:u/r.git@v2", dir: ["git", "github.com", "u", "r"] },
    { name: "git: with scp-style ssh", source: "git:git@github.com:u/r", dir: ["git", "github.com", "u", "r"] },
    { name: "relative local path", source: "./local", dir: ["local"] },
  ])("resolves a $name source", ({ source, dir }) => {
    writeSkill(join(agentDir(), ...dir, "skills", "alpha"));
    writePackages([source]);
    const skills = piPackageSkills(scratch.home);
    expect(names(skills)).toEqual(["alpha"]);
    expect(skills[0].root).toBe("pi");
    expect(skills[0].skillMdPath).toBe(join(skills[0].sourcePath, "SKILL.md"));
  });

  test("an absolute and a ~/ local path are used as is", () => {
    writeSkill(join(scratch.base, "abs", "skills", "one"));
    writeSkill(join(scratch.home, "mine", "skills", "two"));
    writePackages([join(scratch.base, "abs"), "~/mine"]);
    expect(names(piPackageSkills(scratch.home))).toEqual(["one", "two"]);
  });

  test("a git path that would leave <agentDir>/git is skipped", () => {
    writeSkill(join(agentDir(), "evil", "repo", "skills", "x"));
    writePackages(["git:github.com/../../evil/repo"]);
    expect(piPackageSkills(scratch.home)).toEqual([]);
  });

  test("pi.skills paths replace skills/ and a glob expands", () => {
    const pkg = join(agentDir(), "npm", "node_modules", "pkg");
    writeSkill(join(pkg, "skills", "ignored"));
    writeSkill(join(pkg, "extra", "a"));
    writeSkill(join(pkg, "extra", "b"));
    writeJson(join(pkg, "package.json"), { pi: { skills: ["extra/*"] } });
    writePackages(["npm:pkg"]);
    expect(names(piPackageSkills(scratch.home))).toEqual(["a", "b"]);
  });

  test("a glob match with a dot segment is dropped", () => {
    const pkg = join(agentDir(), "npm", "node_modules", "pkg");
    writeSkill(join(pkg, "extra", "a"));
    writeSkill(join(pkg, "extra", ".hidden"));
    writeJson(join(pkg, "package.json"), { pi: { skills: ["extra/*"] } });
    writePackages(["npm:pkg"]);
    expect(names(piPackageSkills(scratch.home))).toEqual(["a"]);
  });

  test("a ! entry removes what it matches", () => {
    const pkg = join(agentDir(), "npm", "node_modules", "pkg");
    writeSkill(join(pkg, "skills", "keep"));
    writeSkill(join(pkg, "skills", "drop"));
    writeJson(join(pkg, "package.json"), { pi: { skills: ["skills", "!skills/drop"] } });
    writePackages(["npm:pkg"]);
    expect(names(piPackageSkills(scratch.home))).toEqual(["keep"]);
  });

  test.each<{ name: string; pi: Record<string, unknown>; expected: string[] }>([
    { name: "an empty pi.skills lists none", pi: { skills: [] }, expected: [] },
    { name: "a manifest listing only other resources lists no skills", pi: { extensions: ["index.ts"] }, expected: [] },
    { name: "a pi object with no resource lists keeps skills/", pi: { changelogPath: "NEWS.md" }, expected: ["a"] },
  ])("$name", ({ pi, expected }) => {
    const pkg = join(agentDir(), "npm", "node_modules", "pkg");
    writeSkill(join(pkg, "skills", "a"));
    writeJson(join(pkg, "package.json"), { pi });
    writePackages(["npm:pkg"]);
    expect(names(piPackageSkills(scratch.home))).toEqual(expected);
  });

  describe("object entries", () => {
    function setup(entry: Record<string, unknown>) {
      const pkg = join(agentDir(), "npm", "node_modules", "pkg");
      writeSkill(join(pkg, "skills", "a"));
      writeSkill(join(pkg, "skills", "b"));
      writeSkill(join(pkg, "extra", "c"));
      writePackages([{ source: "npm:pkg", ...entry }]);
    }

    test.each<{ name: string; entry: Record<string, unknown>; expected: string[] }>([
      { name: "skills: [] loads none", entry: { skills: [] }, expected: [] },
      { name: "a plain pattern narrows by folder name", entry: { skills: ["a"] }, expected: ["a"] },
      { name: "a plain pattern narrows by path", entry: { skills: ["skills/b"] }, expected: ["b"] },
      { name: "a glob narrows", entry: { skills: ["skills/*"] }, expected: ["a", "b"] },
      { name: "a pattern cannot reach a folder the package does not declare", entry: { skills: ["extra/c"] }, expected: [] },
      { name: "! excludes", entry: { skills: ["!a"] }, expected: ["b"] },
      { name: "- removes a skill", entry: { skills: ["-skills/b"] }, expected: ["a"] },
      { name: "+ cannot add a path the package does not declare", entry: { skills: ["+extra/c"] }, expected: ["a", "b"] },
      { name: "+ brings back what ! excluded", entry: { skills: ["!skills/*", "+skills/a"] }, expected: ["a"] },
      { name: "autoload: false with no skills loads none", entry: { autoload: false }, expected: [] },
      { name: "autoload: false loads only the listed skills", entry: { autoload: false, skills: ["b"] }, expected: ["b"] },
      { name: "autoload: false, a later ! turns one off", entry: { autoload: false, skills: ["skills/*", "!a"] }, expected: ["b"] },
    ])("$name", ({ entry, expected }) => {
      setup(entry);
      expect(names(piPackageSkills(scratch.home))).toEqual(expected);
    });
  });

  test("PI_CODING_AGENT_DIR overrides ~/.pi/agent", () => {
    const dir = join(scratch.base, "custom-agent");
    writeSkill(join(dir, "npm", "node_modules", "pkg", "skills", "custom"));
    writeJson(join(dir, "settings.json"), { packages: ["npm:pkg"] });
    scratch.setEnv("PI_CODING_AGENT_DIR", dir);
    expect(names(piPackageSkills(scratch.home))).toEqual(["custom"]);
  });

  test.each<{ name: string; settings: unknown }>([
    { name: "invalid JSON", settings: "{ nope" },
    { name: "a non-array packages field", settings: { packages: "npm:pkg" } },
    { name: "non-string package entries", settings: { packages: [1, null, { source: 2 }] } },
  ])("malformed settings.json ($name) gives no skills", ({ settings }) => {
    writeSkill(join(agentDir(), "npm", "node_modules", "pkg", "skills", "a"));
    writeJson(join(agentDir(), "settings.json"), settings);
    expect(piPackageSkills(scratch.home)).toEqual([]);
  });
});
