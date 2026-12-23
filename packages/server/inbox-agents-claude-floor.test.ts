/**
 * Settings → Agents for a Claude Code older than the mod's floor
 * (CLAUDE_CODE_MOD_MIN_VERSION): such a Claude Code has no hooks modules to
 * load the plugin's mod, so it has no Inbox tool and no reply wake, and the Inbox must not call it
 * connected. Only a version known to be too old counts; a Claude Code session
 * that polled the Inbox since it started, a hand-added MCP entry, an
 * unreadable version or no `claude` keep what they said before. A fake
 * `claude` (a /bin/sh script) in a scratch home (tests/helpers/fake-agents.ts);
 * no real Claude Code is run.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_CODE_MOD_MIN_VERSION, claudeCodeTooOldForMod } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { CLAUDE_CODE_MOD_OFF_REASON, createAgentEnvironmentFor, inboxAgentReach, type ConnectOptions } from "./inbox-agents";
import { noteCandidateIds } from "./inbox-agent-notes";
import { claudeCodeFloorRead, claudeCodeNotesRead, claudeCodeToolGone } from "./inbox-claude-code-floor";
import { createInboxLiveSessions } from "./inbox-sessions";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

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
/** How many times a fake `claude` ran (one line each). */
const runs = () => (existsSync(asked()) ? readFileSync(asked(), "utf8").split("\n").filter(Boolean).length : 0);
/** A `claude` in `bin` that answers `--version` with `line`, after `sleep` seconds, and notes each run. */
function claudeAnswers(line: string, bin = fake.bin, sleep = 0): void {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\necho ran >> '${asked()}'\n${sleep ? `sleep ${sleep}\n` : ""}printf '%s\\n' '${line}'\n`, { mode: 0o755 });
}
function pluginOn(extraSettings: Record<string, unknown> = {}): void {
  mkdirSync(join(fake.home, ".claude"), { recursive: true });
  writeFileSync(join(fake.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true }, ...extraSettings }));
}
const environmentWith = (PATH = fake.env.PATH) => createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, PATH } });
const options = (more: Partial<ConnectOptions> = {}): ConnectOptions => ({
  dataDir,
  selfCommand: SELF,
  environment: environmentWith(),
  ...more,
});

test("a Claude Code older than the floor is not connected, and the reason names its version and the floor", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  const reach = await inboxAgentReach("claude-code", options());
  expect(reach).toMatchObject({ kind: "tool", on: false, state: "not_connected" });
  expect(reach.reason).toContain("2.1.280");
  expect(reach.reason).toContain(CLAUDE_CODE_MOD_MIN_VERSION);
});

test("the floor itself and newer stay connected", async () => {
  pluginOn();
  claudeAnswers(`${CLAUDE_CODE_MOD_MIN_VERSION} (Claude Code)`);
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "tool", on: true, state: "connected", reason: null });
});

test("a Claude Code session that polled the Inbox keeps it connected, whatever the claude answers", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  expect(await inboxAgentReach("claude-code", options({ claudeCodeSeen: true }))).toMatchObject({ kind: "tool", on: true, state: "connected" });
  expect(runs()).toBe(0);
});

test("an unreadable version, or no claude on PATH, keeps it connected", async () => {
  pluginOn();
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ on: true, state: "connected" });
  claudeAnswers("not a version");
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ on: true, state: "connected" });
});

test("another program named claude printing a bare old version is not taken for an old Claude Code", async () => {
  pluginOn();
  claudeAnswers("0.4.2");
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "tool", on: true, state: "connected", reason: null });
});

test("too old but connected by hand through MCP: it reaches the Inbox through that entry", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  writeFileSync(join(fake.home, ".claude", ".claude.json"), JSON.stringify({ mcpServers: { "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } } }));
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "mcp", on: true, state: "connected" });
});

test("claude is asked only where the plugin would give the tool: never with the plugin missing or the mod off", async () => {
  claudeAnswers("2.1.280 (Claude Code)");
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "manual" });
  pluginOn({ env: { PLANNOTATOR_CLAUDE_MOD: "0" } });
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ kind: "tool", on: false, state: "off", reason: CLAUDE_CODE_MOD_OFF_REASON });
  expect(runs()).toBe(0);
});

test("the claude asked is the one in the version environment (launch's), not the Inbox's own PATH", async () => {
  pluginOn();
  // The check asks the claude found in the environment it is handed, not the Inbox's own PATH. (In real use launch's
  // environment lists the Inbox's PATH first, so an old copy there still wins; a session seen since start covers that.)
  claudeAnswers("2.1.280 (Claude Code)");
  const current = join(fake.root, "local-bin");
  claudeAnswers(`${CLAUDE_CODE_MOD_MIN_VERSION} (Claude Code)`, current);
  const launchEnv = environmentWith(`${current}:/usr/bin:/bin`);
  expect(await inboxAgentReach("claude-code", options({ claudeCodeVersionEnvironment: () => launchEnv }))).toMatchObject({ on: true, state: "connected" });
  // And the other way round: an old one only launch would start is what counts.
  const old = join(fake.root, "old-bin");
  claudeAnswers("2.1.280 (Claude Code)", old);
  const oldEnv = environmentWith(`${old}:/usr/bin:/bin`);
  expect(await inboxAgentReach("claude-code", options({ environment: environmentWith("/usr/bin:/bin"), claudeCodeVersionEnvironment: async () => oldEnv }))).toMatchObject({
    state: "not_connected",
  });
});

test("one agents read runs claude --version once, however many steps of it need the answer", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  const read = await claudeCodeFloorRead(options(), { polled: () => false, versionEnvironment: () => environmentWith() });
  expect(read.claudeCodeTooOld).toBe("2.1.280");
  // The program changes mid-read (a new program is asked at once by a fresh read): this read keeps its one answer.
  claudeAnswers("2.1.1000 (Claude Code)");
  // The read's reach, its tool row and its note candidates all use the read's answer.
  expect(await inboxAgentReach("claude-code", read)).toMatchObject({ state: "not_connected" });
  expect(claudeCodeToolGone(read)).toBe(true);
  expect(await noteCandidateIds(read)).not.toContain("claude-code");
  expect(runs()).toBe(1);
});

test("a claude that hangs is given up on at 5 s and not run again within the minute: it reads unknown, so connected", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)", fake.bin, 30);
  const started = Date.now();
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ on: true, state: "connected" });
  expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
  const again = Date.now();
  expect(await inboxAgentReach("claude-code", options())).toMatchObject({ on: true, state: "connected" });
  expect(await claudeCodeFloorRead(options(), { polled: () => false, versionEnvironment: () => environmentWith() })).toMatchObject({ claudeCodeTooOld: null });
  expect(Date.now() - again).toBeLessThan(1_000);
  expect(runs()).toBe(1);
}, 20_000);

test("the server's read: a Claude Code session that polled once, long since gone quiet, keeps the old claude from counting", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  const clock = { t: Date.now() };
  const live = createInboxLiveSessions({ store: InboxStore.open(join(dataDir, "store")), serverSession: "srv", resolveRoot: async (path) => path, now: () => clock.t });
  const sources = { polled: (host: string) => live.hostPolled(host), versionEnvironment: () => environmentWith() };

  // No session yet: the old claude counts, and the row has no tool.
  const before = await claudeCodeFloorRead(options(), sources);
  expect(await inboxAgentReach("claude-code", before)).toMatchObject({ state: "not_connected" });
  expect(claudeCodeToolGone(before)).toBe(true);

  // Another host's session, or one the Inbox only wakes, proves nothing about Claude Code.
  (await live.pollStarted("ses-pi", "pi", { project_path: fake.home }))();
  await live.seenWakeOnly("ses-woken", "claude-code", fake.home);
  expect((await claudeCodeFloorRead(options(), sources)).claudeCodeSeen).toBe(false);

  // A Claude Code mod polls once, then the laptop sleeps: long past the 30 s a session counts as live.
  (await live.pollStarted("ses-cc", "claude-code", { project_path: fake.home }))();
  clock.t += 60 * 60_000;
  expect(live.allLive().some((session) => session.host === "claude-code" && session.polls)).toBe(false);
  const after = await claudeCodeFloorRead(options(), sources);
  expect(after).toMatchObject({ claudeCodeSeen: true, claudeCodeTooOld: null });
  expect(await inboxAgentReach("claude-code", after)).toMatchObject({ kind: "tool", on: true, state: "connected" });
  expect(claudeCodeToolGone(after)).toBe(false);
  expect(runs()).toBe(1);
});

test("the start's automatic note pass asks no claude with notes off, and asks it with notes on", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  const off = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, PLANNOTATOR_INBOX_NOTES: "0" } });
  const quiet = await claudeCodeNotesRead(options({ environment: off }), { polled: () => false, versionEnvironment: () => off });
  expect(quiet.claudeCodeTooOld).toBeUndefined();
  expect(runs()).toBe(0);
  const on = await claudeCodeNotesRead(options(), { polled: () => false, versionEnvironment: () => environmentWith() });
  expect(on.claudeCodeTooOld).toBe("2.1.280");
  expect(runs()).toBe(1);
});

test("the floor compares by number and counts only a readable Claude Code version", () => {
  expect(claudeCodeTooOldForMod("2.1.286 (Claude Code)")).toBe(true);
  // 2.1.287-2.1.325 load the mod now that its tool.run hook is in the companion plugin.
  expect(claudeCodeTooOldForMod("2.1.300 (Claude Code)")).toBe(false);
  expect(claudeCodeTooOldForMod("2.0.999 (Claude Code)")).toBe(true);
  expect(claudeCodeTooOldForMod("2.1.280-beta.1 (Claude Code)")).toBe(true);
  expect(claudeCodeTooOldForMod(`${CLAUDE_CODE_MOD_MIN_VERSION} (Claude Code)`)).toBe(false);
  expect(claudeCodeTooOldForMod("2.1.1000 (Claude Code)")).toBe(false);
  expect(claudeCodeTooOldForMod("3.0.0 (Claude Code)")).toBe(false);
  // Without the ` (Claude Code)` suffix it is not a Claude Code line.
  expect(claudeCodeTooOldForMod("2.1.280")).toBe(false);
  expect(claudeCodeTooOldForMod("0.4.2")).toBe(false);
  expect(claudeCodeTooOldForMod("0.4.2 (claude-cli)")).toBe(false);
  expect(claudeCodeTooOldForMod("")).toBe(false);
  expect(claudeCodeTooOldForMod(null)).toBe(false);
  expect(claudeCodeTooOldForMod("Claude Code")).toBe(false);
});
