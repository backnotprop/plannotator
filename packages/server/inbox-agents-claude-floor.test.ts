/**
 * Settings → Agents for a Claude Code older than the mod's floor
 * (CLAUDE_CODE_MOD_MIN_VERSION): such a Claude Code refuses the plugin's mod,
 * so it has no Inbox tool and no reply wake, and the Inbox must not call it
 * connected. Only a version known to be too old counts; a Claude Code session
 * polling the Inbox, a hand-added MCP entry, an unreadable version or no
 * `claude` keep what they said before. A fake `claude` in a scratch home
 * (tests/helpers/fake-agents.ts); no real Claude Code is run.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_CODE_MOD_MIN_VERSION, claudeCodeTooOldForMod } from "@plannotator/core/inbox-types";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { CLAUDE_CODE_MOD_OFF_REASON, createAgentEnvironmentFor, inboxAgentReach } from "./inbox-agents";

const SELF = ["/opt/plannotator/bin/plannotator"];

let fake: FakeAgents;
let dataDir: string;
let savedDataDir: string | undefined;

beforeEach(() => {
  fake = createFakeAgents("plannotator-claude-floor-");
  dataDir = join(fake.root, "data");
  mkdirSync(dataDir, { recursive: true });
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterEach(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  fake.remove();
});

const asked = () => join(fake.root, "claude-asked");
/** A `claude` on PATH that answers `--version` with `line` and notes that it was asked. */
function claudeAnswers(line: string): void {
  writeFileSync(join(fake.bin, "claude"), `#!/bin/sh\n: > '${asked()}'\nprintf '%s\\n' '${line}'\n`, { mode: 0o755 });
}
function pluginOn(extraSettings: Record<string, unknown> = {}): void {
  mkdirSync(join(fake.home, ".claude"), { recursive: true });
  writeFileSync(join(fake.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true }, ...extraSettings }));
}
const options = (more: { claudeCodePolls?: boolean } = {}) => ({
  dataDir,
  selfCommand: SELF,
  environment: createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env } }),
  ...more,
});

test("a Claude Code older than the floor is not connected, and the reason names its version and the floor", async () => {
  pluginOn();
  claudeAnswers("2.1.300 (Claude Code)");
  const reach = await inboxAgentReach("claude-code", options());
  expect(reach).toMatchObject({ kind: "tool", on: false, state: "not_connected" });
  expect(reach.reason).toContain("2.1.300");
  expect(reach.reason).toContain(CLAUDE_CODE_MOD_MIN_VERSION);
});

test("the floor itself and newer stay connected", async () => {
  pluginOn();
  claudeAnswers(`${CLAUDE_CODE_MOD_MIN_VERSION} (Claude Code)`);
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "tool", on: true, state: "connected", reason: null });
});

test("a Claude Code session polling the Inbox keeps it connected, whatever the claude on PATH answers", async () => {
  pluginOn();
  claudeAnswers("2.1.300 (Claude Code)");
  expect(await inboxAgentReach("claude-code", options({ claudeCodePolls: true }))).toMatchObject({ kind: "tool", on: true, state: "connected" });
  expect(existsSync(asked())).toBe(false);
});

test("an unreadable version, or no claude on PATH, keeps it connected", async () => {
  pluginOn();
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ on: true, state: "connected" });
  claudeAnswers("not a version");
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ on: true, state: "connected" });
});

test("too old but connected by hand through MCP: it reaches the Inbox through that entry", async () => {
  pluginOn();
  claudeAnswers("2.1.300 (Claude Code)");
  writeFileSync(join(fake.home, ".claude", ".claude.json"), JSON.stringify({ mcpServers: { "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } } }));
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "mcp", on: true, state: "connected" });
});

test("claude is asked only where the plugin would give the tool: never with the plugin missing or the mod off", async () => {
  claudeAnswers("2.1.300 (Claude Code)");
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "manual" });
  pluginOn({ env: { PLANNOTATOR_CLAUDE_MOD: "0" } });
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "tool", on: false, state: "off", reason: CLAUDE_CODE_MOD_OFF_REASON });
  expect(existsSync(asked())).toBe(false);
});

test("the floor compares by number and counts only a readable version", () => {
  expect(claudeCodeTooOldForMod("2.1.325 (Claude Code)")).toBe(true);
  expect(claudeCodeTooOldForMod("2.0.999")).toBe(true);
  expect(claudeCodeTooOldForMod(CLAUDE_CODE_MOD_MIN_VERSION)).toBe(false);
  expect(claudeCodeTooOldForMod("2.1.1000")).toBe(false);
  expect(claudeCodeTooOldForMod("3.0.0")).toBe(false);
  expect(claudeCodeTooOldForMod("")).toBe(false);
  expect(claudeCodeTooOldForMod(null)).toBe(false);
  expect(claudeCodeTooOldForMod("Claude Code")).toBe(false);
});
