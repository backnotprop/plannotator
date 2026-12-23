/**
 * The one-time "Update Claude Code to use the Inbox" dialog, the Inbox's side (inbox-old-claude-code.ts): the agents
 * read says it is due only while Claude Code's `claude` is known to be too old for the mod and the dialog was never
 * shown; one claim gets it, ever. A fake `claude` (a /bin/sh script on a scratch PATH, tests/helpers/fake-agents.ts);
 * no real Claude Code is run.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OLD_CLAUDE_CODE_GRACE_MS, type OldClaudeCodeSaved } from "@plannotator/shared/inbox/old-claude-code";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { createAgentEnvironmentFor, inboxAgentReach, type ConnectOptions } from "./inbox-agents";
import { claudeCodeFloorRead } from "./inbox-claude-code-floor";
import { claimOldClaudeCode, oldClaudeCodeFields, oldClaudeCodeHere, type OldClaudeCodeStore } from "./inbox-old-claude-code";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const SELF = ["/opt/plannotator/bin/plannotator"];

let fake: FakeAgents;
let dataDir: string;
let savedDataDir: string | undefined;
let polled = false;
/** How long the Inbox has been up: past its start grace unless a case says otherwise. */
let upMs = OLD_CLAUDE_CODE_GRACE_MS;

beforeEach(() => {
  upMs = OLD_CLAUDE_CODE_GRACE_MS;
  fake = createFakeAgents("plannotator-old-claude-code-");
  dataDir = join(fake.root, "data");
  mkdirSync(dataDir, { recursive: true });
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  polled = false;
});
afterEach(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  fake.remove();
});

/** A `claude` on the scratch PATH that answers `--version` with `line` (a new file name each time, so no kept answer). */
let generation = 0;
function claudeAnswers(line: string): void {
  const bin = join(fake.root, `bin-${++generation}`);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\n' '${line}'\n`, { mode: 0o755 });
  path = `${bin}:${fake.env.PATH}`;
}
let path = "";
function pluginOn(): void {
  mkdirSync(join(fake.home, ".claude"), { recursive: true });
  writeFileSync(join(fake.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } }));
}
const environment = () => createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, PATH: path || fake.env.PATH } });
const read = () =>
  claudeCodeFloorRead({ dataDir, selfCommand: SELF, environment: environment() } as ConnectOptions, {
    polled: () => polled,
    versionEnvironment: () => environment(),
  });

/** config.json's `inboxReveals.old_claude_code`, in memory. */
function store(start?: OldClaudeCodeSaved): OldClaudeCodeStore & { saved: OldClaudeCodeSaved | undefined; writes: number } {
  const s = {
    saved: start,
    writes: 0,
    read,
    load: () => s.saved,
    save: (next: OldClaudeCodeSaved) => {
      s.writes++;
      s.saved = next;
    },
    upMs: () => upMs,
  };
  return s;
}
/** What `GET /api/inbox/agents` says now, both fields. */
async function fields(saved: OldClaudeCodeSaved | undefined) {
  const r = await read();
  return oldClaudeCodeFields(r, (await inboxAgentReach("claude-code", r)).state, saved, upMs);
}
/** `old_claude_code` now. */
const field = async (saved: OldClaudeCodeSaved | undefined) => (await fields(saved)).old_claude_code;

test("too old and never shown: due with the version found, and one claim gets it, ever", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  const s = store();
  expect(await field(s.saved)).toEqual({ version: "2.1.280" });
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(true);
  expect(s.saved).toMatchObject({ key: "window-one-key", version: "2.1.280" });
  expect(typeof s.saved?.shownAt).toBe("string");
  // A second window, or a reload (a new key): no.
  expect(await claimOldClaudeCode(s, "window-two-key")).toBe(false);
  expect(await claimOldClaudeCode(s, null)).toBe(false);
  // The first page's retry after a lost answer: shown again, nothing written again.
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(true);
  expect(s.writes).toBe(1);
  // And the agents read no longer says due.
  expect(await field(s.saved)).toBeNull();
});

test("right after a start (an update, a restart): not due and not claimable inside the grace; the read says when it ends", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  const s = store();
  // 0.3 s after the restarted Inbox answers: the running sessions are still in their reconnect backoff.
  upMs = 300;
  expect(await fields(s.saved)).toEqual({ old_claude_code: null, old_claude_code_in_ms: OLD_CLAUDE_CODE_GRACE_MS - 300 });
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(false);
  expect(s.writes).toBe(0);
  upMs = OLD_CLAUDE_CODE_GRACE_MS - 1;
  expect(await fields(s.saved)).toEqual({ old_claude_code: null, old_claude_code_in_ms: 1 });
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(false);
  // The grace over with no Claude Code poll: due, no hint, and the claim gets it.
  upMs = OLD_CLAUDE_CODE_GRACE_MS;
  expect(await fields(s.saved)).toEqual({ old_claude_code: { version: "2.1.280" }, old_claude_code_in_ms: null });
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(true);
});

test("a session polls inside the grace: no hint, never due after it", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  upMs = 30_000;
  polled = true;
  expect(await fields(undefined)).toEqual({ old_claude_code: null, old_claude_code_in_ms: null });
  upMs = OLD_CLAUDE_CODE_GRACE_MS * 2;
  expect(await fields(undefined)).toEqual({ old_claude_code: null, old_claude_code_in_ms: null });
});

test("no signal, or already shown: no hint inside the grace either (the page reads nothing more)", async () => {
  pluginOn();
  upMs = 1_000;
  claudeAnswers("2.1.326 (Claude Code)");
  expect(await fields(undefined)).toEqual({ old_claude_code: null, old_claude_code_in_ms: null });
  claudeAnswers("2.1.280 (Claude Code)");
  expect(await fields({ shownAt: "2026-11-30T10:00:00.000Z", key: "k", version: "2.1.280" })).toEqual({ old_claude_code: null, old_claude_code_in_ms: null });
});

test("a window on another device: the agents answer carries neither field; this computer's keeps them", () => {
  const model: { agents: never[]; old_claude_code: { version: string } | null; old_claude_code_in_ms: number | null } = { agents: [], old_claude_code: { version: "2.1.280" }, old_claude_code_in_ms: null };
  expect(oldClaudeCodeHere(model, false)).toEqual({ agents: [], old_claude_code: null, old_claude_code_in_ms: null });
  expect(oldClaudeCodeHere(model, true)).toBe(model);
  // An answer with no agents model (an error) is left alone.
  const failed: { error: string; old_claude_code?: null } = { error: "x" };
  expect(oldClaudeCodeHere(failed, false)).toEqual({ error: "x" });
});

test("two windows claiming at once: only one is shown it", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  const s = store();
  const answers = await Promise.all([claimOldClaudeCode(s, "window-one-key"), claimOldClaudeCode(s, "window-two-key")]);
  expect(answers.filter(Boolean)).toHaveLength(1);
  expect(s.writes).toBe(1);
});

test("a newer too-old version found after it was shown: never again (once means once)", async () => {
  pluginOn();
  claudeAnswers("2.1.285 (Claude Code)");
  const s = store({ shownAt: "2026-11-30T10:00:00.000Z", key: "window-one-key", version: "2.1.280" });
  expect(await field(s.saved)).toBeNull();
  expect(await claimOldClaudeCode(s, "window-two-key")).toBe(false);
  expect(s.writes).toBe(0);
});

test("nothing known to be too old: never due, never claimed", async () => {
  pluginOn();
  const cases: Array<[string, () => void]> = [
    ["the floor or newer", () => claudeAnswers("2.1.287 (Claude Code)")],
    ["another program named claude", () => claudeAnswers("claude 1.0.0")],
    ["no claude on PATH", () => (path = fake.env.PATH)],
  ];
  for (const [name, setUp] of cases) {
    setUp();
    const s = store();
    expect({ name, due: await field(s.saved) }).toEqual({ name, due: null });
    expect({ name, shown: await claimOldClaudeCode(s, "window-one-key") }).toEqual({ name, shown: false });
    expect(s.writes).toBe(0);
  }
});

test("a Claude Code session polled this Inbox: an old claude on PATH says nothing", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  polled = true;
  const s = store();
  expect(await field(s.saved)).toBeNull();
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(false);
});

test("the plugin off, or Claude Code connected by hand through MCP: no dialog", async () => {
  claudeAnswers("2.1.280 (Claude Code)");
  expect(await field(undefined)).toBeNull();
  expect(await claimOldClaudeCode(store(), "window-one-key")).toBe(false);
  pluginOn();
  writeFileSync(join(fake.home, ".claude", ".claude.json"), JSON.stringify({ mcpServers: { "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } } }));
  expect(await field(undefined)).toBeNull();
  expect(await claimOldClaudeCode(store(), "window-one-key")).toBe(false);
});

test("a stamp that cannot be written: not shown (or it would show on every load)", async () => {
  pluginOn();
  claudeAnswers("2.1.280 (Claude Code)");
  const s = store();
  s.save = () => {};
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(false);
});
