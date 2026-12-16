/**
 * Which `vibe-acp` a Vibe launch starts (`findVibeAcp`, over packages/shared/cli-lookup.ts), and when Vibe's start
 * error reads as "isn't signed in" (`vibeSignedOut`). The failures this catches: a `vibe-acp` in a project folder, in
 * a relative PATH entry such as `.`, or in a world-writable folder or file started as the person's Vibe; and a
 * -32000 error that is not about a key (or a key error under another code) shown as "Vibe isn't signed in" instead of
 * Vibe's own words.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findVibeAcp, vibeSignedOut } from "./inbox-launch-vibe";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A folder holding an executable `vibe-acp` (never run here). */
function folderWithVibe(name: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-vibe-lookup-")));
  roots.push(root);
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  chmodSync(folder, 0o755);
  writeFileSync(join(folder, "vibe-acp"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(folder, "vibe-acp"), 0o755);
  return folder;
}

const posix = process.platform === "win32" ? test.skip : test;

describe("findVibeAcp", () => {
  posix("an absolute PATH folder: its vibe-acp, by absolute path", () => {
    const bin = folderWithVibe("bin");
    expect(findVibeAcp(process.platform, { PATH: `/nonexistent-folder:${bin}` })).toBe(join(bin, "vibe-acp"));
  });

  posix("the launch's project folder on PATH is never searched", () => {
    const project = folderWithVibe("project");
    expect(findVibeAcp(process.platform, { PATH: project }, project)).toBeNull();
    // A later folder still counts.
    const bin = folderWithVibe("bin");
    expect(findVibeAcp(process.platform, { PATH: `${project}:${bin}` }, project)).toBe(join(bin, "vibe-acp"));
  });

  posix("a relative PATH entry (`.`, `bin`) is never searched, whatever the working folder holds", () => {
    const here = folderWithVibe("here");
    const before = process.cwd();
    try {
      process.chdir(here);
      expect(findVibeAcp(process.platform, { PATH: ".:./:" })).toBeNull();
      process.chdir(join(here, ".."));
      expect(findVibeAcp(process.platform, { PATH: "here" })).toBeNull();
    } finally {
      process.chdir(before);
    }
  });

  posix("a world-writable folder or file is never taken", () => {
    const open = folderWithVibe("open");
    chmodSync(open, 0o777);
    expect(findVibeAcp(process.platform, { PATH: open })).toBeNull();
    const bin = folderWithVibe("bin");
    chmodSync(join(bin, "vibe-acp"), 0o777);
    expect(findVibeAcp(process.platform, { PATH: bin })).toBeNull();
  });

  test("Windows keeps the environment's own lookup", () => {
    expect(findVibeAcp("win32", { PATH: "C:\\bin" }, undefined, (name) => `C:\\bin\\${name}.exe`)).toBe("C:\\bin\\vibe-acp.exe");
  });
});

describe("vibeSignedOut", () => {
  test("Vibe's missing-key answer (-32000) is the signed-out line", () => {
    expect(vibeSignedOut(-32000, "Missing API key for mistral provider.")).toBe(true);
    expect(vibeSignedOut(-32000, "Authentication required")).toBe(true);
  });
  test("any other error keeps Vibe's own words", () => {
    expect(vibeSignedOut(-32000, "Session not found")).toBe(false);
    expect(vibeSignedOut(-32603, "Missing API key for mistral provider.")).toBe(false);
    expect(vibeSignedOut(null, "Missing API key")).toBe(false);
  });
});
