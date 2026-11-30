/**
 * The one-time "Update Claude Code to use the Inbox" dialog, the Inbox's side (inbox-old-claude-code.ts): the agents
 * read says it is due only while Claude Code's `claude` is known to be too old for the mod and the dialog was never
 * shown; one claim gets it, ever. A fake `claude` (a /bin/sh script on a scratch PATH, tests/helpers/fake-agents.ts);
 * no real Claude Code is run.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OldClaudeCodeSaved } from "@plannotator/shared/inbox/old-claude-code";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { createAgentEnvironmentFor, inboxAgentReach, type ConnectOptions } from "./inbox-agents";
import { claudeCodeFloorRead } from "./inbox-claude-code-floor";
import { claimOldClaudeCode, oldClaudeCodeField, type OldClaudeCodeStore } from "./inbox-old-claude-code";

const SELF = ["/opt/plannotator/bin/plannotator"];

let fake: FakeAgents;
let dataDir: string;
let savedDataDir: string | undefined;
let polled = false;

beforeEach(() => {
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
  };
  return s;
}
/** What `GET /api/inbox/agents` says now. */
async function field(saved: OldClaudeCodeSaved | undefined) {
  const r = await read();
  return oldClaudeCodeField(r, (await inboxAgentReach("claude-code", r)).state, saved);
}

test("too old and never shown: due with the version found, and one claim gets it, ever", async () => {
  pluginOn();
  claudeAnswers("2.1.300 (Claude Code)");
  const s = store();
  expect(await field(s.saved)).toEqual({ version: "2.1.300" });
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(true);
  expect(s.saved).toMatchObject({ key: "window-one-key", version: "2.1.300" });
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

test("two windows claiming at once: only one is shown it", async () => {
  pluginOn();
  claudeAnswers("2.1.300 (Claude Code)");
  const s = store();
  const answers = await Promise.all([claimOldClaudeCode(s, "window-one-key"), claimOldClaudeCode(s, "window-two-key")]);
  expect(answers.filter(Boolean)).toHaveLength(1);
  expect(s.writes).toBe(1);
});

test("a newer too-old version found after it was shown: never again (once means once)", async () => {
  pluginOn();
  claudeAnswers("2.1.310 (Claude Code)");
  const s = store({ shownAt: "2026-11-30T10:00:00.000Z", key: "window-one-key", version: "2.1.300" });
  expect(await field(s.saved)).toBeNull();
  expect(await claimOldClaudeCode(s, "window-two-key")).toBe(false);
  expect(s.writes).toBe(0);
});

test("nothing known to be too old: never due, never claimed", async () => {
  pluginOn();
  const cases: Array<[string, () => void]> = [
    ["the floor or newer", () => claudeAnswers("2.1.326 (Claude Code)")],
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
  claudeAnswers("2.1.300 (Claude Code)");
  polled = true;
  const s = store();
  expect(await field(s.saved)).toBeNull();
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(false);
});

test("the plugin off, or Claude Code connected by hand through MCP: no dialog", async () => {
  claudeAnswers("2.1.300 (Claude Code)");
  expect(await field(undefined)).toBeNull();
  expect(await claimOldClaudeCode(store(), "window-one-key")).toBe(false);
  pluginOn();
  writeFileSync(join(fake.home, ".claude", ".claude.json"), JSON.stringify({ mcpServers: { "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } } }));
  expect(await field(undefined)).toBeNull();
  expect(await claimOldClaudeCode(store(), "window-one-key")).toBe(false);
});

test("a stamp that cannot be written: not shown (or it would show on every load)", async () => {
  pluginOn();
  claudeAnswers("2.1.300 (Claude Code)");
  const s = store();
  s.save = () => {};
  expect(await claimOldClaudeCode(s, "window-one-key")).toBe(false);
});
