/**
 * A scratch HOME for the plugin skill source tests (packages/server/plugin-skills*.test.ts),
 * with every harness home variable unset, and small writers for their fixtures.
 */
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const HARNESS_ENV = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "QWEN_HOME",
  "OPENCODE_CONFIG_DIR",
  "XDG_CONFIG_HOME",
];

export interface ScratchHome {
  /** The temp folder holding `home`, for fixtures that live outside it. */
  base: string;
  home: string;
  setEnv(key: string, value: string | undefined): void;
}

/** A fresh temp HOME per test with every harness home variable unset, restored after. */
export function useScratchHome(): ScratchHome {
  const saved: Record<string, string | undefined> = {};
  const scratch: ScratchHome = {
    base: "",
    home: "",
    setEnv(key, value) {
      if (!(key in saved)) saved[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    },
  };
  beforeEach(() => {
    scratch.base = mkdtempSync(join(tmpdir(), "plannotator-plugin-skills-"));
    scratch.home = join(scratch.base, "home");
    mkdirSync(scratch.home, { recursive: true });
    scratch.setEnv("HOME", scratch.home);
    for (const key of HARNESS_ENV) scratch.setEnv(key, undefined);
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
      delete saved[key];
    }
    rmSync(scratch.base, { recursive: true, force: true });
  });
  return scratch;
}

/** Write `value` as JSON, or a string as is (for malformed fixtures). */
export function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

export function writeText(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function writeSkill(dir: string) {
  writeText(join(dir, "SKILL.md"), "---\nname: x\n---\nbody\n");
}

export const names = (skills: { name: string }[]) => skills.map((s) => s.name).sort();
