/**
 * The PATH every agent-connection test runs with (tests/helpers/fake-agents.ts) never resolves a real agent or editor
 * CLI: a VS Code .deb or .rpm installs /usr/bin/code, and a test that connects agents without installing the fake
 * `code` would otherwise run the real one (its --version and --add-mcp).
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentFreeSystemBin, createFakeAgents, HIDDEN_HOST_CLIS, type FakeAgents } from "./helpers/fake-agents";

const made: FakeAgents[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const fake of made.splice(0)) fake.remove();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const which = (name: string, PATH: string) => Bun.which(name, { PATH });

test("a system folder holding a real code, devin and claude: the test PATH finds its other tools, never those", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-fake-path-")));
  roots.push(root);
  const usrBin = join(root, "usr-bin");
  mkdirSync(usrBin);
  for (const name of ["code", "devin", "claude", "codex", "a-system-tool"]) {
    writeFileSync(join(usrBin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(usrBin, name), 0o755);
  }
  const PATH = agentFreeSystemBin(root, [usrBin]);
  expect(which("a-system-tool", PATH)).not.toBeNull();
  for (const name of ["code", "devin", "claude", "codex"]) expect(which(name, PATH)).toBeNull();
});

test("createFakeAgents' PATH resolves no agent or editor CLI until the test installs its fake, and keeps the shell", () => {
  const fake = createFakeAgents("plannotator-fake-path-");
  made.push(fake);
  for (const name of HIDDEN_HOST_CLIS) expect([name, which(name, fake.env.PATH!)]).toEqual([name, null]);
  expect(which("sh", fake.env.PATH!)).not.toBeNull();
  fake.install("code", "devin");
  expect(dirname(which("code", fake.env.PATH!)!)).toBe(fake.bin);
  expect(dirname(which("devin", fake.env.PATH!)!)).toBe(fake.bin);
});
