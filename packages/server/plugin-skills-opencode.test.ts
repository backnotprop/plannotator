import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { opencodeConfigDir, opencodeConfigSkills } from "./plugin-skills-opencode";
import { names, useScratchHome, writeJson, writeSkill, writeText } from "../../tests/helpers/plugin-skills-scratch";

const scratch = useScratchHome();

describe("opencodeConfigSkills", () => {
  let home: string;
  let config: string;
  let shared: string;

  beforeEach(() => {
    home = scratch.home;
    config = join(home, ".config", "opencode");
    shared = join(scratch.base, "shared");
    writeSkill(join(shared, "direct"));
    writeSkill(join(shared, "skill", "singular"));
    writeSkill(join(shared, "skills", "plural"));
  });

  test.each<{ name: string; entry: () => string; expected: string[] }>([
    { name: "absolute", entry: () => shared, expected: ["direct", "plural", "singular"] },
    { name: "tilde", entry: () => "~/lib", expected: ["tilde-direct", "tilde-plural"] },
    { name: "relative", entry: () => "./shared", expected: [] },
    { name: "url", entry: () => "https://example.com/.well-known/skills/", expected: [] },
  ])("$name entry", ({ entry, expected }) => {
    writeSkill(join(home, "lib", "tilde-direct"));
    writeSkill(join(home, "lib", "skills", "tilde-plural"));
    writeSkill(join(scratch.base, "shared-rel", "x"));
    writeJson(join(config, "opencode.json"), { skills: [entry()] });
    expect(names(opencodeConfigSkills(home))).toEqual(expected);
  });

  test("reads comments and trailing commas from opencode.jsonc and both files together", () => {
    writeSkill(join(home, "other", "from-json"));
    writeJson(join(config, "opencode.json"), { skills: [join(home, "other")] });
    writeText(
      join(config, "opencode.jsonc"),
      `{
  // shared skills
  "skills": [
    ${JSON.stringify(shared)}, /* trailing */
  ],
}`,
    );
    const skills = opencodeConfigSkills(home);
    expect(names(skills)).toEqual(["direct", "from-json", "plural", "singular"]);
    expect(skills.every((s) => s.root === "opencode")).toBe(true);
  });

  test("a folder listed in both files is listed once", () => {
    writeJson(join(config, "opencode.json"), { skills: [shared] });
    writeJson(join(config, "opencode.jsonc"), { skills: [shared] });
    expect(names(opencodeConfigSkills(home))).toEqual(["direct", "plural", "singular"]);
  });

  test("OPENCODE_CONFIG_DIR and XDG_CONFIG_HOME relocate the config", () => {
    const xdg = join(scratch.base, "xdg");
    writeJson(join(xdg, "opencode", "opencode.json"), { skills: [shared] });
    scratch.setEnv("XDG_CONFIG_HOME", xdg);
    expect(opencodeConfigDir(home)).toBe(join(xdg, "opencode"));
    expect(names(opencodeConfigSkills(home))).toHaveLength(3);

    const custom = join(scratch.base, "custom");
    writeJson(join(custom, "opencode.json"), { skills: [join(shared, "skills")] });
    scratch.setEnv("OPENCODE_CONFIG_DIR", custom);
    expect(opencodeConfigDir(home)).toBe(custom);
    expect(names(opencodeConfigSkills(home))).toEqual(["plural"]);
  });

  test.each<{ name: string; content: unknown }>([
    { name: "malformed json", content: "{ not json" },
    { name: "non-object", content: [1, 2] },
    { name: "skills not an array", content: { skills: "oops" } },
    { name: "non-string entries", content: { skills: [1, null, { path: shared }] } },
  ])("$name yields nothing without throwing", ({ content }) => {
    writeJson(join(config, "opencode.json"), content);
    expect(opencodeConfigSkills(home)).toEqual([]);
  });
});
