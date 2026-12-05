import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { extensionEnabledAt, geminiExtensionSkills, qwenExtensionSkills } from "./plugin-skills-extensions";
import { names, useScratchHome, writeJson, writeSkill, writeText } from "../../tests/helpers/plugin-skills-scratch";

const scratch = useScratchHome();

/** Link folder `link` to folder `target` (a junction on Windows, which needs no extra rights). */
function linkDir(target: string, link: string) {
  fs.mkdirSync(dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

describe("extensionEnabledAt", () => {
  const dir = "/Users/me";
  test.each<{ name: string; rules: unknown; enabled: boolean }>([
    { name: "no entry", rules: {}, enabled: true },
    { name: "disable-all-under-home rule", rules: { ext: { overrides: ["!/Users/me/*"] } }, enabled: false },
    { name: "later rule re-enables", rules: { ext: { overrides: ["!/Users/me/*", "/Users/me/*"] } }, enabled: true },
    { name: "later disable wins", rules: { ext: { overrides: ["/Users/me/*", "!/Users/me/*"] } }, enabled: false },
    { name: "rule for an unrelated folder", rules: { ext: { overrides: ["!/Users/other/*"] } }, enabled: true },
    { name: "rule without star skips subfolders", rules: { ext: { overrides: ["!/Users/me/sub/"] } }, enabled: true },
    { name: "malformed file", rules: "nope", enabled: true },
    { name: "malformed overrides", rules: { ext: { overrides: "!/Users/me/*" } }, enabled: true },
  ])("$name", ({ rules, enabled }) => {
    expect(extensionEnabledAt(rules, "ext", dir)).toBe(enabled);
  });
});

describe("geminiExtensionSkills", () => {
  test("reads skills of enabled extensions by folder name and honors the enablement file", () => {
    const ext = join(scratch.home, ".gemini", "extensions");
    writeSkill(join(ext, "on", "skills", "alpha"));
    writeSkill(join(ext, "off", "skills", "beta"));
    writeSkill(join(ext, "on", "commands", "ignored"));
    writeJson(join(ext, "extension-enablement.json"), { off: { overrides: [`!${scratch.home}/*`] } });

    const skills = geminiExtensionSkills(scratch.home);
    expect(names(skills)).toEqual(["alpha"]);
    expect(skills[0].root).toBe("gemini");
  });

  test("malformed enablement JSON leaves extensions enabled", () => {
    const ext = join(scratch.home, ".gemini", "extensions");
    writeSkill(join(ext, "on", "skills", "alpha"));
    writeText(join(ext, "extension-enablement.json"), "{nope");
    expect(names(geminiExtensionSkills(scratch.home))).toEqual(["alpha"]);
  });

  test("a linked extension's skills are read from its install file's source", () => {
    const ext = join(scratch.home, ".gemini", "extensions");
    const source = join(scratch.base, "work", "my-ext");
    writeSkill(join(source, "skills", "linked"));
    writeJson(join(ext, "my-ext", ".gemini-extension-install.json"), { type: "link", source });
    writeSkill(join(ext, "copied", "skills", "local"));
    writeJson(join(ext, "copied", ".gemini-extension-install.json"), { type: "local", source: join(scratch.base, "elsewhere") });
    expect(names(geminiExtensionSkills(scratch.home))).toEqual(["linked", "local"]);
  });

  test("a skill linked from inside an extension to somewhere else is not listed; a linked extension's own skills are", () => {
    const ext = join(scratch.home, ".gemini", "extensions");
    writeSkill(join(ext, "on", "skills", "kept"));
    writeSkill(join(scratch.base, "elsewhere", "out"));
    linkDir(join(scratch.base, "elsewhere", "out"), join(ext, "on", "skills", "linked-out"));
    const source = join(scratch.base, "work", "my-ext");
    writeSkill(join(source, "skills", "linked"));
    writeJson(join(ext, "my-ext", ".gemini-extension-install.json"), { type: "link", source });
    expect(names(geminiExtensionSkills(scratch.home))).toEqual(["kept", "linked"]);
  });

  test("a local extension's skills linked into its repository list; one linked out of it does not", () => {
    // One repository holding several extensions that share a skills folder.
    const ext = join(scratch.home, ".gemini", "extensions");
    const repo = join(scratch.base, "work", "toolkit");
    fs.mkdirSync(join(repo, ".git"), { recursive: true });
    writeSkill(join(repo, "shared", "common"));
    const linked = join(repo, "extensions", "linked-ext");
    writeSkill(join(linked, "skills", "own"));
    linkDir(join(repo, "shared", "common"), join(linked, "skills", "common"));
    writeSkill(join(scratch.base, "elsewhere", "out"));
    linkDir(join(scratch.base, "elsewhere", "out"), join(linked, "skills", "out"));
    writeJson(join(ext, "linked-ext", ".gemini-extension-install.json"), { type: "link", source: linked });
    // A copy from a local folder keeps links that point back into the folder it was copied from.
    const copiedFrom = join(repo, "extensions", "copied-ext");
    writeSkill(join(copiedFrom, "skills", "origin"));
    writeSkill(join(ext, "copied-ext", "skills", "copied"));
    linkDir(join(copiedFrom, "skills", "origin"), join(ext, "copied-ext", "skills", "origin"));
    writeJson(join(ext, "copied-ext", ".gemini-extension-install.json"), { type: "local", source: copiedFrom });
    // A copy from git has no wider root.
    writeSkill(join(ext, "git-ext", "skills", "plain"));
    linkDir(join(repo, "shared", "common"), join(ext, "git-ext", "skills", "borrowed"));
    writeJson(join(ext, "git-ext", ".gemini-extension-install.json"), { type: "git", source: "https://example.com/toolkit.git" });
    expect(names(geminiExtensionSkills(scratch.home))).toEqual(["common", "copied", "origin", "own", "plain"]);
  });

  test("ignores QWEN_HOME", () => {
    scratch.setEnv("QWEN_HOME", join(scratch.base, "q"));
    writeSkill(join(scratch.home, ".gemini", "extensions", "on", "skills", "alpha"));
    expect(names(geminiExtensionSkills(scratch.home))).toEqual(["alpha"]);
  });
});

describe("qwenExtensionSkills", () => {
  test("names skills extension:skill from the manifest skills field, else skills/", () => {
    const ext = join(scratch.home, ".qwen", "extensions");
    writeJson(join(ext, "a-dir", "qwen-extension.json"), { name: "a", skills: ["custom", "more"] });
    writeSkill(join(ext, "a-dir", "custom", "one"));
    writeSkill(join(ext, "a-dir", "more", "two"));
    writeSkill(join(ext, "a-dir", "skills", "unlisted"));
    writeJson(join(ext, "b", "qwen-extension.json"), { name: "b", skills: "elsewhere" });
    writeSkill(join(ext, "b", "elsewhere", "three"));
    writeJson(join(ext, "c", "plugin.json"), { name: "c" });
    writeSkill(join(ext, "c", "skills", "four"));

    const skills = qwenExtensionSkills(scratch.home);
    expect(names(skills)).toEqual(["a:one", "a:two", "b:three", "c:four"]);
    expect(skills.every((s) => s.root === "qwen")).toBe(true);
  });

  test("honors QWEN_HOME and the enablement file keyed by extension name", () => {
    const qwen = join(scratch.base, "qwen-home");
    scratch.setEnv("QWEN_HOME", qwen);
    writeJson(join(qwen, "extensions", "x", "qwen-extension.json"), { name: "x" });
    writeSkill(join(qwen, "extensions", "x", "skills", "one"));
    writeJson(join(qwen, "extensions", "y", "qwen-extension.json"), { name: "y" });
    writeSkill(join(qwen, "extensions", "y", "skills", "two"));
    writeSkill(join(scratch.home, ".qwen", "extensions", "z", "skills", "never"));
    writeJson(join(qwen, "extensions", "extension-enablement.json"), { y: { overrides: [`!${scratch.home}/*`] } });

    expect(names(qwenExtensionSkills(scratch.home))).toEqual(["x:one"]);
  });

  test("a linked extension's manifest and skills are read from its install file's source", () => {
    const ext = join(scratch.home, ".qwen", "extensions");
    const source = join(scratch.base, "work", "src");
    writeJson(join(source, "qwen-extension.json"), { name: "lnk", skills: ["custom"] });
    writeSkill(join(source, "custom", "one"));
    writeJson(join(ext, "lnk", ".qwen-extension-install.json"), { type: "link", source });
    expect(names(qwenExtensionSkills(scratch.home))).toEqual(["lnk:one"]);
  });

  test("a malformed manifest falls back to the folder name and skills/", () => {
    const ext = join(scratch.home, ".qwen", "extensions", "m");
    writeText(join(ext, "qwen-extension.json"), "{nope");
    writeSkill(join(ext, "skills", "one"));
    expect(names(qwenExtensionSkills(scratch.home))).toEqual(["m:one"]);
  });

  test("a manifest name with a newline or odd characters falls back to the folder name", () => {
    const ext = join(scratch.home, ".qwen", "extensions");
    writeJson(join(ext, "m", "qwen-extension.json"), { name: "two\nlines" });
    writeSkill(join(ext, "m", "skills", "one"));
    writeJson(join(ext, "n", "qwen-extension.json"), { name: "n:x" });
    writeSkill(join(ext, "n", "skills", "two"));
    expect(names(qwenExtensionSkills(scratch.home))).toEqual(["m:one", "n:two"]);
  });

  test("a manifest path outside the extension is ignored", () => {
    // <home>/.qwen/extensions/esc + ../../outside = <home>/.qwen/outside
    const ext = join(scratch.home, ".qwen", "extensions", "esc");
    writeJson(join(ext, "qwen-extension.json"), { name: "esc", skills: ["../../outside", join(scratch.base, "far"), "custom"] });
    writeSkill(join(scratch.home, ".qwen", "outside", "loose"));
    writeSkill(join(scratch.base, "far", "away"));
    writeSkill(join(ext, "custom", "kept"));
    expect(names(qwenExtensionSkills(scratch.home))).toEqual(["esc:kept"]);
  });
});
