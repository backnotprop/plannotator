/**
 * Connecting the agents on this computer to the Inbox (inbox-agents.ts), with
 * fake agent CLIs on a scratch PATH and a scratch home (tests/helpers/
 * fake-agents.ts): what is found, what each agent gets, what is never
 * touched, what a later run does, and what uninstall removes.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, saveConfig } from "@plannotator/shared/config";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import {
  agentHomeAllowed,
  clinePluginInstalled,
  codexHome,
  geminiDir,
  connectInboxAgents,
  createAgentEnvironmentFor,
  devinDir,
  formatConnectReport,
  formatSeconds,
  inboxAgentReach,
  isPlannotatorInboxCommand,
  planInboxAgentRemoval,
  readCodexEntry,
  readInboxAgents,
  writeJsonEntry,
  type AgentEnvironment,
} from "./inbox-agents";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const SELF = ["/opt/plannotator/bin/plannotator"];
const OURS = [...SELF, "inbox", "mcp"];

let fake: FakeAgents;
let dataDir: string;
let savedDataDir: string | undefined;

beforeEach(() => {
  fake = createFakeAgents();
  dataDir = join(fake.root, "data");
  mkdirSync(dataDir, { recursive: true });
  // config.json (inboxTool) is read through the env, as the Inbox reads it.
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterEach(() => {
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  // Throws (failing the test) when a fake CLI was still running; it is killed first.
  fake.remove();
});

function environment(extra: Record<string, string> = {}, platform: NodeJS.Platform = "linux"): AgentEnvironment {
  return createAgentEnvironmentFor({ platform, homeDir: fake.home, env: { ...fake.env, ...extra } });
}

function connect(extra: Record<string, string> = {}, options: { agentTimeoutMs?: number; totalTimeoutMs?: number; platform?: NodeJS.Platform } = {}) {
  return connectInboxAgents({
    dataDir,
    selfCommand: SELF,
    environment: environment(extra, options.platform),
    agentTimeoutMs: options.agentTimeoutMs,
    totalTimeoutMs: options.totalTimeoutMs,
  });
}

const adds = () => fake.calls().filter((call) => call.args[1] === "add");

/** Every fake CLI the test started has ended (a SIGKILL in flight gets a moment). */
async function expectNoFakeRunning(): Promise<void> {
  for (let waited = 0; waited < 1000 && fake.live().length > 0; waited += 25) await Bun.sleep(25);
  expect(fake.live()).toEqual([]);
}

describe("what is found", () => {
  test("nothing installed: nothing is run or written, and nothing is said", async () => {
    const report = await connect();
    expect(report.added).toEqual([]);
    expect(fake.calls()).toEqual([]);
    expect(formatConnectReport(report)).toEqual([]);
  });

  test("PLANNOTATOR_INBOX_CONNECT=0 skips the whole step", async () => {
    fake.install("codex");
    const report = await connect({ PLANNOTATOR_INBOX_CONNECT: "0" });
    expect(report.skipped).toBe("env");
    expect(fake.calls()).toEqual([]);
  });

  test("a test run whose home is not a scratch folder never touches it", () => {
    expect(agentHomeAllowed({ homeDir: "/Users/somebody-real", env: { PLANNOTATOR_TEST_SANDBOX: "/tmp/x" } })).toBe(false);
    expect(agentHomeAllowed({ homeDir: fake.home, env: { PLANNOTATOR_TEST_SANDBOX: "/tmp/x" } })).toBe(true);
  });
});

describe("agents with their own `mcp add`", () => {
  test("Codex: `codex mcp add plannotator-inbox -- <this CLI> inbox mcp`, recorded, then left alone", async () => {
    fake.install("codex");
    const report = await connect();
    expect(report.added).toEqual(["codex"]);
    expect(adds()).toEqual([{ name: "codex", args: ["mcp", "add", "plannotator-inbox", "--", ...SELF, "inbox", "mcp"] }]);
    expect(readCodexEntry(join(fake.home, ".codex", "config.toml"))).toEqual({ kind: "ours", argv: [...SELF, "inbox", "mcp"] });
    expect(readInboxAgents(dataDir).agents.codex).toMatchObject({ state: "added", reach: "mcp" });

    const again = await connect();
    expect(again.added).toEqual([]);
    expect(again.already).toEqual(["codex"]);
    expect(adds()).toHaveLength(1);
    expect(formatConnectReport(again)).toEqual([]);
  });

  test("Gemini, Windsurf/Devin, Amp and Pi (no extension) each get their own command", async () => {
    fake.install("gemini", "devin", "amp", "pi");
    const report = await connect();
    expect(report.added.sort()).toEqual(["amp", "gemini", "pi", "windsurf"]);
    const byName = Object.fromEntries(adds().map((call) => [call.name, call.args]));
    expect(byName.gemini).toEqual(["mcp", "add", "-s", "user", "plannotator-inbox", ...SELF, "inbox", "mcp"]);
    expect(byName.devin).toEqual(["mcp", "add", "-s", "user", "plannotator-inbox", "--", ...SELF, "inbox", "mcp"]);
    expect(byName.amp).toEqual(["mcp", "add", "plannotator-inbox", "--", ...SELF, "inbox", "mcp"]);
    expect(byName.pi).toEqual(["mcp", "add", "plannotator-inbox", "--", ...SELF, "inbox", "mcp"]);
  });

  describe("Devin (Devin CLI, and Devin Desktop's Devin Local, which reads the same files)", () => {
    const devinFile = (name: string) => join(fake.home, ".config", "devin", name);
    const entryIn = (name: string) => (existsSync(devinFile(name)) ? JSON.parse(readFileSync(devinFile(name), "utf8")).mcpServers?.["plannotator-inbox"] : undefined);

    test("3000.3 and later: added to mcp_config.json, found there on the next run, removed with -s user", async () => {
      fake.install("devin");
      const report = await connect();
      expect(report.added).toEqual(["windsurf"]);
      expect(report.failed).toEqual([]);
      expect(entryIn("mcp_config.json")).toEqual({ command: SELF[0], args: ["inbox", "mcp"] });
      expect(readInboxAgents(dataDir).agents.windsurf).toMatchObject({ state: "added", reach: "mcp", path: devinFile("mcp_config.json") });

      const again = await connect();
      expect(again.already).toEqual(["windsurf"]);
      expect(adds()).toHaveLength(1);

      const plan = planInboxAgentRemoval(dataDir, environment(), OURS);
      expect(plan.items.map((item) => item.describe)).toEqual(["MCP server plannotator-inbox from Windsurf / Devin (devin mcp remove -s user plannotator-inbox)"]);
      expect(await plan.items[0]!.apply()).toBeNull();
      expect(entryIn("mcp_config.json")).toBeUndefined();
    });

    test("before 3000.3: added to config.json's mcpServers, and found there on the next run", async () => {
      fake.install("devin");
      const old = { FAKE_DEVIN_VERSION: "devin 2026.7.16 (4723f912)" };
      const report = await connect(old);
      expect(report.added).toEqual(["windsurf"]);
      expect(entryIn("config.json")).toEqual({ command: SELF[0], args: ["inbox", "mcp"] });
      expect(existsSync(devinFile("mcp_config.json"))).toBe(false);
      expect((await connect(old)).already).toEqual(["windsurf"]);
      expect(adds()).toHaveLength(1);
    });

    test("an entry an older Devin left in config.json is found, not added again", async () => {
      fake.install("devin");
      mkdirSync(dirname(devinFile("config.json")), { recursive: true });
      writeFileSync(devinFile("config.json"), JSON.stringify({ mcpServers: { "plannotator-inbox": { command: "plannotator", args: ["inbox", "mcp"] } } }));
      const report = await connect();
      expect(report.already).toEqual(["windsurf"]);
      expect(adds()).toEqual([]);
    });

    test("its folder: $XDG_CONFIG_HOME/devin, and %APPDATA%\\devin on Windows, where XDG_CONFIG_HOME is not read", () => {
      expect(devinDir(environment({ XDG_CONFIG_HOME: "/scratch/xdg" }))).toBe(join("/scratch/xdg", "devin"));
      expect(devinDir(environment({ XDG_CONFIG_HOME: "/scratch/xdg" }, "darwin"))).toBe(join("/scratch/xdg", "devin"));
      expect(devinDir(environment({ XDG_CONFIG_HOME: "/scratch/xdg", APPDATA: "/scratch/roaming" }, "win32"))).toBe(join("/scratch/roaming", "devin"));
      expect(devinDir(environment({ XDG_CONFIG_HOME: "/scratch/xdg" }, "win32"))).toBe(join(fake.home, "AppData", "Roaming", "devin"));
    });
  });

  test("an entry that already runs Plannotator (any path) is found, not added again", async () => {
    fake.install("codex");
    mkdirSync(join(fake.home, ".codex"), { recursive: true });
    writeFileSync(join(fake.home, ".codex", "config.toml"), '[mcp_servers."plannotator-inbox"]\ncommand = "/usr/local/bin/plannotator"\nargs = [\n  "inbox",\n  "mcp",\n]\n');
    const report = await connect();
    expect(report.added).toEqual([]);
    expect(report.already).toEqual(["codex"]);
    expect(adds()).toEqual([]);
    expect(readInboxAgents(dataDir).agents.codex?.state).toBe("found");
  });

  test("an entry named plannotator-inbox that runs something else is never replaced, now or later", async () => {
    fake.install("codex");
    mkdirSync(join(fake.home, ".codex"), { recursive: true });
    const toml = '[mcp_servers.plannotator-inbox]\ncommand = "my-own-server"\nargs = []\n';
    writeFileSync(join(fake.home, ".codex", "config.toml"), toml);
    const report = await connect();
    expect(report.foreign).toEqual([{ agent: "codex", path: "~/.codex/config.toml" }]);
    expect(formatConnectReport(report)).toEqual(["Codex has its own plannotator-inbox entry in ~/.codex/config.toml; left alone."]);
    expect(adds()).toEqual([]);
    await connect();
    expect(adds()).toEqual([]);
    expect(readFileSync(join(fake.home, ".codex", "config.toml"), "utf8")).toBe(toml);
  });

  test("Codex found by its folder but without its CLI: left for a person (no TOML is edited)", async () => {
    mkdirSync(join(fake.home, ".codex"), { recursive: true });
    writeFileSync(join(fake.home, ".codex", "auth.json"), "{}");
    const report = await connect();
    expect(report.manual).toEqual(["codex"]);
    expect(existsSync(join(fake.home, ".codex", "config.toml"))).toBe(false);
  });

  test("a failing `mcp add` is reported with its reason, nothing recorded, and tried again next run", async () => {
    fake.install("codex");
    const report = await connect({ FAKE_AGENT_FAIL: "codex" });
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]!.reason).toContain("codex mcp add exited with code 3 (boom: codex could not write its config (permission denied))");
    expect(formatConnectReport(report)[0]).toStartWith("Couldn't connect Codex: codex mcp add exited with code 3");
    expect(readInboxAgents(dataDir).agents.codex).toBeUndefined();
    expect((await inboxAgentReach("codex", { dataDir, selfCommand: SELF, environment: environment() })).reason).toBe(report.failed[0]!.reason);
    const retry = await connect();
    expect(retry.added).toEqual(["codex"]);
    expect((await inboxAgentReach("codex", { dataDir, selfCommand: SELF, environment: environment() })).reason).toBeNull();
  });

  test("one agent's limit: a hanging `mcp add` is stopped and reported, the others go on", async () => {
    fake.install("amp", "codex");
    const report = await connect({ FAKE_AGENT_HANG: "amp" }, { agentTimeoutMs: 1500 });
    expect(report.added).toEqual(["codex"]);
    expect(report.failed.map((f) => [f.agent, f.reason])).toEqual([["amp", "amp mcp add did not finish within 1.5 s"]]);
    // Stopped means killed: the hung CLI is not running any more.
    await expectNoFakeRunning();
  });

  test("a hanging `--version` is stopped too, and the agent is left to connect by hand", async () => {
    fake.install("amp");
    // The probe's own limit is 5 s.
    const report = await connect({ FAKE_AGENT_HANG_VERSION: "amp" });
    expect(report.manual).toEqual(["amp"]);
    await expectNoFakeRunning();
  }, 15_000);

  test("the whole step's limit: agents still going are left for the next run, and their CLIs are killed", async () => {
    fake.install("amp");
    const report = await connect({ FAKE_AGENT_HANG: "amp" }, { agentTimeoutMs: 5000, totalTimeoutMs: 300 });
    expect(report.unfinished).toEqual(["amp"]);
    expect(readInboxAgents(dataDir).agents.amp).toBeUndefined();
    // Not left running until its own 5 s limit (or forever, once this process exits first).
    await expectNoFakeRunning();
  });

  test("the caller going away (the Inbox stops) kills the CLIs still running and writes nothing", async () => {
    fake.install("amp");
    const stop = new AbortController();
    const running = connectInboxAgents({
      dataDir,
      selfCommand: SELF,
      environment: environment({ FAKE_AGENT_HANG: "amp" }),
      agentTimeoutMs: 20_000,
      totalTimeoutMs: 20_000,
      signal: stop.signal,
    });
    const started = Date.now();
    // Wait for the hanging `mcp add`, not merely any fake: the `--version` probe
    // that runs first is a fake process too, and it exits before `mcp add` starts.
    while (fake.calls().length === 0 && Date.now() - started < 5000) await Bun.sleep(25);
    expect(fake.live().map((p) => [p.name, p.args[0]])).toEqual([["amp", "mcp"]]);
    stop.abort();
    const report = await running;
    expect(report.unfinished).toEqual(["amp"]);
    expect(existsSync(join(dataDir, "inbox", "agents.json"))).toBe(false);
    await expectNoFakeRunning();
  });

  test("a hung CLI does not outlive this process: the exit handler kills it", async () => {
    // A child process runs a connect whose CLI hangs past the child's own exit.
    fake.install("amp");
    const script = join(fake.root, "exit-early.ts");
    writeFileSync(
      script,
      `import { connectInboxAgents, createAgentEnvironmentFor } from ${JSON.stringify(join(import.meta.dir, "inbox-agents.ts"))};
const env = JSON.parse(process.env.FAKE_ENV_JSON);
void connectInboxAgents({ dataDir: process.env.DATA, selfCommand: ["/x"], environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: env.HOME, env }), agentTimeoutMs: 60000, totalTimeoutMs: 60000 });
const started = Date.now();
// Exit once the hanging \`mcp add\` has started (it records its call first).
const wait = () => { if (require("fs").readFileSync(env.FAKE_AGENT_LOG, "utf8").length > 0 || Date.now() - started > 5000) process.exit(0); else setTimeout(wait, 25); };
wait();
`,
    );
    const child = Bun.spawnSync([process.execPath, script], {
      env: { ...process.env, DATA: dataDir, FAKE_ENV_JSON: JSON.stringify({ ...fake.env, FAKE_AGENT_HANG: "amp" }) },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(child.exitCode).toBe(0);
    expect(fake.calls().map((call) => call.name)).toEqual(["amp"]);
    await expectNoFakeRunning();
  });
});

describe("agents connected by one key in a plain-JSON file", () => {
  test("Cursor: one key, the rest of the file, its indentation and CRLF kept", async () => {
    const dir = join(fake.home, ".cursor");
    mkdirSync(dir, { recursive: true });
    const before = '{\r\n    "mcpServers": {\r\n        "other": {\r\n            "command": "x"\r\n        }\r\n    },\r\n    "theme": 1\r\n}\r\n';
    writeFileSync(join(dir, "mcp.json"), before);
    const report = await connect();
    expect(report.added).toEqual(["cursor"]);
    const after = readFileSync(join(dir, "mcp.json"), "utf8");
    expect(after).toContain("\r\n");
    expect(after.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(after).toContain('\r\n    "mcpServers": {\r\n        "other"');
    expect(JSON.parse(after)).toEqual({
      mcpServers: { other: { command: "x" }, "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } },
      theme: 1,
    });
  });

  test("Antigravity: its one MCP file, there and empty as the products leave it, gets the key", async () => {
    mkdirSync(join(fake.home, ".gemini", "antigravity-cli"), { recursive: true });
    const file = join(fake.home, ".gemini", "config", "mcp_config.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    const report = await connect();
    expect(report.added).toEqual(["antigravity"]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mcpServers: { "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } } });
    expect((await connect()).already).toContain("antigravity");
  });

  test("a write that changes nothing is skipped (the file is not touched)", () => {
    const file = join(fake.home, "mcp.json");
    expect(writeJsonEntry(file, ["mcpServers"], { command: "/p/plannotator", args: ["inbox", "mcp"] })).toEqual({ ok: true, changed: true });
    const mtime = statSync(file).mtimeMs;
    Bun.sleepSync(20);
    expect(writeJsonEntry(file, ["mcpServers"], { command: "/p/plannotator", args: ["inbox", "mcp"] })).toEqual({ ok: true, changed: false });
    expect(statSync(file).mtimeMs).toBe(mtime);
  });

  test("a write is atomic: a new file renamed over the old one (never rewritten in place), the file's mode kept, no temp file left", () => {
    // An agent reading its file mid-write sees the old text or the new, never half; shared by every JSON file Plannotator edits.
    const dir = join(fake.home, "atomic");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "mcp.json");
    writeFileSync(file, '{\n  "mcpServers": {}\n}\n', { mode: 0o640 });
    chmodSync(file, 0o640);
    for (const value of [{ command: "/p/plannotator", args: ["inbox", "mcp"] }, undefined]) {
      const inode = statSync(file).ino;
      expect(writeJsonEntry(file, ["mcpServers"], value, [["/p/plannotator", "inbox", "mcp"]])).toMatchObject({ ok: true, changed: true });
      expect(statSync(file).ino).not.toBe(inode);
      expect(statSync(file).mode & 0o777).toBe(0o640);
      expect(readdirSync(dir)).toEqual(["mcp.json"]);
    }
  });

  test("a file that is not plain JSON is refused and left as it was", async () => {
    const dir = join(fake.home, ".cursor");
    mkdirSync(dir, { recursive: true });
    const before = '{\n  // my servers\n  "mcpServers": {}\n}\n';
    writeFileSync(join(dir, "mcp.json"), before);
    const report = await connect();
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]!.reason).toBe("~/.cursor/mcp.json can't be read (it is not plain JSON), so Plannotator left it as it was");
    expect(readFileSync(join(dir, "mcp.json"), "utf8")).toBe(before);
  });

  test("a symlinked file (dotfiles) is written at its target and stays a link", async () => {
    const dotfiles = join(fake.root, "dotfiles");
    mkdirSync(dotfiles, { recursive: true });
    writeFileSync(join(dotfiles, "mcp.json"), '{\n  "mcpServers": {}\n}\n');
    mkdirSync(join(fake.home, ".kiro", "settings"), { recursive: true });
    symlinkSync(join(dotfiles, "mcp.json"), join(fake.home, ".kiro", "settings", "mcp.json"));
    const report = await connect();
    expect(report.added).toEqual(["kiro"]);
    expect(lstatSync(join(fake.home, ".kiro", "settings", "mcp.json")).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(join(dotfiles, "mcp.json"), "utf8")).mcpServers["plannotator-inbox"].args).toEqual(["inbox", "mcp"]);
  });

  test("an entry removed outside Plannotator is never added back by itself", async () => {
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    await connect();
    writeFileSync(join(fake.home, ".cursor", "mcp.json"), '{\n  "mcpServers": {}\n}\n');
    const report = await connect();
    expect(report.added).toEqual([]);
    expect(JSON.parse(readFileSync(join(fake.home, ".cursor", "mcp.json"), "utf8")).mcpServers).toEqual({});
    expect(readInboxAgents(dataDir).agents.cursor?.removed_outside_at).toBeString();
  });

  test("the Claude desktop app: its config file, created when missing, and a word to restart it", async () => {
    mkdirSync(join(fake.home, "Library", "Application Support", "Claude"), { recursive: true });
    const report = await connect({}, { platform: "darwin" });
    expect(report.added).toEqual(["claude-app"]);
    const file = join(fake.home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
    expect(JSON.parse(readFileSync(file, "utf8")).mcpServers["plannotator-inbox"]).toEqual({ command: SELF[0], args: ["inbox", "mcp"] });
    expect(formatConnectReport(report)).toContain("Restart the Claude app to use it there.");
  });
});

describe("Pi and OpenCode with Plannotator's extension or plugin: the tool switch", () => {
  test("Pi's extension and OpenCode's plugin: inboxTool on for both, nothing else run", async () => {
    fake.install("pi", "opencode");
    mkdirSync(join(fake.home, ".pi", "agent"), { recursive: true });
    writeFileSync(join(fake.home, ".pi", "agent", "settings.json"), JSON.stringify({ packages: ["npm:@plannotator/pi-extension"] }));
    mkdirSync(join(fake.home, ".config", "opencode"), { recursive: true });
    writeFileSync(join(fake.home, ".config", "opencode", "opencode.jsonc"), '{\n  // mine\n  "plugin": ["@plannotator/opencode@latest"],\n}\n');
    const report = await connect();
    expect(report.added.sort()).toEqual(["opencode", "pi"]);
    expect(loadConfig().inboxTool).toEqual({ pi: true, opencode: true });
    expect(adds()).toEqual([]);
  });

  test("a switch the person turned off stays off", async () => {
    mkdirSync(join(fake.home, ".pi", "agent"), { recursive: true });
    writeFileSync(join(fake.home, ".pi", "agent", "settings.json"), JSON.stringify({ packages: [{ source: "npm:@plannotator/pi-extension" }] }));
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxTool: { pi: false } }));
    const report = await connect();
    expect(report.added).toEqual([]);
    expect(loadConfig().inboxTool).toEqual({ pi: false });
    expect(readInboxAgents(dataDir).agents.pi?.state).toBe("off");
  });

  test("PLANNOTATOR_INBOX_TOOL decides: nothing is written", async () => {
    mkdirSync(join(fake.home, ".pi", "agent"), { recursive: true });
    writeFileSync(join(fake.home, ".pi", "agent", "settings.json"), JSON.stringify({ packages: ["npm:@plannotator/pi-extension"] }));
    await connect({ PLANNOTATOR_INBOX_TOOL: "0" });
    expect(loadConfig().inboxTool).toBeUndefined();
  });

  test("OpenCode without the plugin is left to a person (opencode.json may be JSONC and per project)", async () => {
    fake.install("opencode");
    const report = await connect();
    expect(report.manual).toEqual(["opencode"]);
    expect(fake.calls()).toEqual([]);
  });

  test("DeepSeek Harness with Plannotator's plugin in a profile: inboxTool on for it, and dsh is never run", async () => {
    fake.install("dsh");
    mkdirSync(join(fake.home, ".dsh", "profiles", "web"), { recursive: true });
    writeFileSync(join(fake.home, ".dsh", "profiles", "web", "package.json"), JSON.stringify({ dependencies: { "@plannotator/dsh": "^0.28.0" } }));
    const report = await connect();
    expect(report.added).toEqual(["dsh"]);
    expect(loadConfig().inboxTool).toEqual({ dsh: true });
    // Plannotator never starts dsh: the fake on PATH logs every run.
    expect(fake.calls()).toEqual([]);
  });

  test("turning on another agent's tool keeps the DeepSeek Harness switch and any host this version does not know", async () => {
    mkdirSync(join(fake.home, ".pi", "agent"), { recursive: true });
    writeFileSync(join(fake.home, ".pi", "agent", "settings.json"), JSON.stringify({ packages: ["npm:@plannotator/pi-extension"] }));
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxTool: { dsh: false, "next-host": true } }));
    expect((await connect()).added).toEqual(["pi"]);
    // A host this version does not know (a newer Plannotator's) is kept too.
    expect(loadConfig().inboxTool as Record<string, boolean>).toEqual({ dsh: false, "next-host": true, pi: true });
  });

  test("a `dsh` on PATH alone (Debian's distributed shell) is not DeepSeek Harness, and is never run", async () => {
    fake.install("dsh");
    const report = await connect();
    expect(report.manual).not.toContain("dsh");
    expect(report.added).not.toContain("dsh");
    expect(fake.calls()).toEqual([]);
  });

  test("DeepSeek Harness: DSH_HOME is where the profiles are", async () => {
    const dshHome = join(fake.root, "elsewhere-dsh");
    mkdirSync(join(dshHome, "profiles", "desktop"), { recursive: true });
    writeFileSync(join(dshHome, "profiles", "desktop", "package.json"), JSON.stringify({ devDependencies: { "@plannotator/dsh": "link:/src/apps/dsh-plugin" } }));
    expect((await connect()).added).toEqual([]);
    expect((await connect({ DSH_HOME: dshHome })).added).toEqual(["dsh"]);
  });

  test("DeepSeek Harness without the plugin is left to a person, never MCP, and dsh is never run", async () => {
    fake.install("dsh");
    mkdirSync(join(fake.home, ".dsh", "profiles", "web"), { recursive: true });
    writeFileSync(join(fake.home, ".dsh", "profiles", "web", "package.json"), JSON.stringify({ dependencies: { "@deepseek-ai/dsh-bundle-web-app": "1.0.0" } }));
    const report = await connect();
    expect(report.manual).toEqual(["dsh"]);
    expect(report.added).toEqual([]);
    expect(loadConfig().inboxTool).toBeUndefined();
    expect(fake.calls()).toEqual([]);
  });

  test("Hermes Agent with Plannotator's plugin: its tool on, and Hermes's own config set lets the plugin wake its sessions, once", async () => {
    fake.install("hermes");
    const plugin = join(fake.home, ".hermes", "plugins", "plannotator");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "plugin.yaml"), readFileSync(join(import.meta.dir, "..", "..", "apps", "hermes-plugin", "plugin.yaml")));
    const report = await connect();
    expect(report.added).toEqual(["hermes"]);
    expect(loadConfig().inboxTool).toEqual({ hermes: true });
    expect(fake.calls()).toEqual([{ name: "hermes", args: ["config", "set", "plugins.entries.plannotator.allow_gateway_injection", "true"] }]);
    expect((await connect()).added).toEqual([]);
    expect(fake.calls()).toHaveLength(1);
  });

  test("Hermes Agent's wake switch: turned on by the run says which setting and how to undo it; already on, hermes is not run and nothing is said", async () => {
    fake.install("hermes");
    const plugin = join(fake.home, ".hermes", "plugins", "plannotator");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "plugin.yaml"), readFileSync(join(import.meta.dir, "..", "..", "apps", "hermes-plugin", "plugin.yaml")));
    writeFileSync(join(fake.home, ".hermes", "config.yaml"), "plugins:\n  entries:\n    plannotator:\n      allow_gateway_injection: true\n");
    const already = await connect();
    expect(already.added).toEqual(["hermes"]);
    expect(fake.calls()).toEqual([]);
    expect(formatConnectReport(already).join("\n")).not.toContain("allow_gateway_injection");

    rmSync(join(dataDir, "inbox", "agents.json"), { force: true });
    writeFileSync(join(fake.home, ".hermes", "config.yaml"), "plugins:\n  entries: {}\n");
    const changed = await connect();
    expect(fake.calls()).toHaveLength(1);
    expect(formatConnectReport(changed)).toContain(
      "Plannotator turned on Hermes Agent's plugins.entries.plannotator.allow_gateway_injection, so your replies can start a turn in the session that asked. To turn it off: hermes config set plugins.entries.plannotator.allow_gateway_injection false",
    );
  });

  test("Hermes Agent without the plugin is left to the person with the one-line install, and hermes is never run", async () => {
    fake.install("hermes");
    mkdirSync(join(fake.home, ".hermes"), { recursive: true });
    const report = await connect();
    expect(report.manual).toEqual(["hermes"]);
    expect(report.manual_why).toEqual([{ agent: "hermes", why: "add Plannotator's Hermes Agent plugin (hermes plugins install backnotprop/plannotator/apps/hermes-plugin --enable)" }]);
    expect(loadConfig().inboxTool).toBeUndefined();
    expect(fake.calls()).toEqual([]);
  });

  test("Hermes Agent: a refused config set is reported and tried again on the next run", async () => {
    fake.install("hermes");
    const plugin = join(fake.home, ".hermes", "plugins", "plannotator");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "plugin.yaml"), readFileSync(join(import.meta.dir, "..", "..", "apps", "hermes-plugin", "plugin.yaml")));
    const failed = await connect({ FAKE_AGENT_FAIL: "hermes" });
    expect(failed.failed.map((entry) => entry.agent)).toEqual(["hermes"]);
    expect(failed.failed[0]!.reason).toContain("hermes config set plugins.entries.plannotator.allow_gateway_injection true exited with code 3");
    expect((await connect()).already).toEqual(["hermes"]);
    expect(fake.calls()).toHaveLength(2);
  });

  test("Cline with Plannotator's plugin installed from npm: inboxTool on for it, and cline is never run", async () => {
    fake.install("cline");
    const pkg = join(fake.home, ".cline", "plugins", "_installed", "npm", "plannotator-cline-1a2b3c", "package", "node_modules", "@plannotator", "cline");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@plannotator/cline", version: "0.28.51" }));
    const report = await connect();
    expect(report.added).toEqual(["cline"]);
    expect(report.manual).toEqual([]);
    expect(loadConfig().inboxTool).toEqual({ cline: true });
    expect(fake.calls()).toEqual([]);
  });

  test("Cline: a plugin installed from a local folder is found under CLINE_DIR, even with no cline on PATH (the VS Code extension)", async () => {
    const clineDir = join(fake.root, "elsewhere-cline");
    const pkg = join(clineDir, "plugins", "_installed", "local", "cline-plugin-9f8e7d", "package");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@plannotator/cline", version: "0.28.51" }));
    expect((await connect()).added).toEqual([]);
    expect((await connect({ CLINE_DIR: clineDir })).added).toEqual(["cline"]);
  });

  test("Cline: the plugin as a plain file in ~/.cline/plugins (a built index.js copied there) is found", async () => {
    mkdirSync(join(fake.home, ".cline", "plugins"), { recursive: true });
    writeFileSync(join(fake.home, ".cline", "plugins", "weather.js"), "export default { name: 'weather' };\n");
    expect((await connect()).added).toEqual([]);
    writeFileSync(join(fake.home, ".cline", "plugins", "plannotator.js"), 'const pkg = { name: "@plannotator/cline" };\nexport default { name: "plannotator" };\n');
    expect((await connect()).added).toEqual(["cline"]);
  });

  test("Cline: a workspace-scope install (<folder>/.cline/plugins) is found for the folder the Inbox runs in, read only", () => {
    const e = createAgentEnvironmentFor({ platform: process.platform, homeDir: fake.home, env: {} });
    const workspace = join(fake.root, "ledger");
    const pkg = join(workspace, ".cline", "plugins", "_installed", "npm", "plannotator-cline-4d5e6f", "package", "node_modules", "@plannotator", "cline");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@plannotator/cline", version: "0.28.51" }));
    expect(clinePluginInstalled(e, join(fake.root, "other"))).toBe(false);
    expect(clinePluginInstalled(e, workspace)).toBe(true);
    expect(fake.calls()).toEqual([]);
  });

  test("Cline with someone else's plugin only is still left to the person", async () => {
    fake.install("cline");
    const pkg = join(fake.home, ".cline", "plugins", "_installed", "npm", "weather-1a2b3c", "package", "node_modules", "weather");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "weather" }));
    const report = await connect();
    expect(report.manual).toEqual(["cline"]);
    expect(loadConfig().inboxTool).toBeUndefined();
  });

  test("OpenClaw with Plannotator's plugin from npm: inboxTool on for it, and openclaw is never run", async () => {
    fake.install("openclaw");
    const pkg = join(fake.home, ".openclaw", "npm", "projects", "plannotator-openclaw-3f2a", "node_modules", "@plannotator", "openclaw");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@plannotator/openclaw", version: "0.28.61" }));
    const report = await connect();
    expect(report.added).toEqual(["openclaw"]);
    expect(report.manual).toEqual([]);
    expect(loadConfig().inboxTool).toEqual({ openclaw: true });
    expect(fake.calls()).toEqual([]);
  });

  test("Amp with Plannotator's plugin holding the Inbox connection: inboxTool on for it, no MCP entry, and amp is never run", async () => {
    fake.install("amp");
    const plugins = join(fake.home, ".config", "amp", "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(join(plugins, "plannotator.ts"), readFileSync(join(import.meta.dir, "../../apps/amp-plugin/plannotator.ts"), "utf8"));
    const report = await connect();
    expect(report.added).toEqual(["amp"]);
    expect(loadConfig().inboxTool).toEqual({ amp: true });
    expect(fake.calls()).toEqual([]);
    expect(existsSync(join(fake.home, ".config", "amp", "settings.json"))).toBe(false);
  });

  test("OpenClaw without the plugin is left to the person; a ClawHub install under OPENCLAW_STATE_DIR is found", async () => {
    const state = join(fake.root, "claw-state");
    mkdirSync(join(state, "extensions", "plannotator"), { recursive: true });
    expect((await connect({ OPENCLAW_STATE_DIR: state })).manual).toEqual(["openclaw"]);
    expect(loadConfig().inboxTool).toBeUndefined();
    writeFileSync(join(state, "extensions", "plannotator", "package.json"), JSON.stringify({ name: "@plannotator/openclaw", version: "0.28.61" }));
    expect((await connect({ OPENCLAW_STATE_DIR: state })).added).toEqual(["openclaw"]);
    expect(fake.calls()).toEqual([]);
  });

  test("Claude Code: nothing written; said to be on already", async () => {
    mkdirSync(join(fake.home, ".claude"), { recursive: true });
    writeFileSync(join(fake.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } }));
    fake.install("codex");
    const report = await connect();
    expect(report.claude_code).toBe(true);
    expect(formatConnectReport(report)).toEqual([
      "Connected Codex to the Inbox (Claude Code was already on).",
      "Agents use it from their next session. PLANNOTATOR_INBOX_CONNECT=0 skips this step; plannotator uninstall removes what it added.",
    ]);
  });
});

describe("an MCP command override (inboxMcpCommand, PLANNOTATOR_INBOX_MCP_COMMAND)", () => {
  // The failures this guards: an agent connected around the wrapper the person (or the app hosting the Inbox) set,
  // an entry that runs the wrapper taken for someone else's and never written again, or one uninstall leaves behind.
  const WRAP = ["/opt/wrap/bin/inbox", "--host", "orca"];
  const cursorEntry = () => JSON.parse(readFileSync(join(fake.home, ".cursor", "mcp.json"), "utf8")).mcpServers["plannotator-inbox"];

  test("config.json's command is what every connect path writes and records, and uninstall removes it", async () => {
    saveConfig({ inboxMcpCommand: WRAP });
    fake.install("codex");
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    const report = await connect();
    expect(report.added.sort()).toEqual(["codex", "cursor"]);
    expect(adds()).toEqual([{ name: "codex", args: ["mcp", "add", "plannotator-inbox", "--", ...WRAP] }]);
    expect(cursorEntry()).toEqual({ command: WRAP[0], args: WRAP.slice(1) });
    expect(readInboxAgents(dataDir).agents.cursor).toMatchObject({ state: "added", command: WRAP });
    expect((await connect()).already.sort()).toEqual(["codex", "cursor"]);
    expect(adds()).toHaveLength(1);

    const plan = planInboxAgentRemoval(dataDir, environment(), OURS);
    expect(plan.items).toHaveLength(2);
    for (const item of plan.items) expect(await item.apply()).toBeNull();
    expect(readCodexEntry(join(fake.home, ".codex", "config.toml"))).toEqual({ kind: "absent" });
    // The file Plannotator created holds nothing else, so it goes with the entry.
    expect(existsSync(join(fake.home, ".cursor", "mcp.json"))).toBe(false);
  });

  test("the env var wins over config.json, and an entry already running the override (no record) is found, not foreign", async () => {
    saveConfig({ inboxMcpCommand: ["/from/config"] });
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    writeFileSync(join(fake.home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { "plannotator-inbox": { command: WRAP[0], args: WRAP.slice(1) } } }));
    const report = await connect({ PLANNOTATOR_INBOX_MCP_COMMAND: JSON.stringify(WRAP) });
    expect(report.foreign).toEqual([]);
    expect(report.already).toEqual(["cursor"]);
    expect(readInboxAgents(dataDir).agents.cursor?.state).toBe("found");

    mkdirSync(join(fake.home, ".kiro", "settings"), { recursive: true });
    await connect({ PLANNOTATOR_INBOX_MCP_COMMAND: JSON.stringify(WRAP) });
    expect(JSON.parse(readFileSync(join(fake.home, ".kiro", "settings", "mcp.json"), "utf8")).mcpServers["plannotator-inbox"]).toEqual({ command: WRAP[0], args: WRAP.slice(1) });
  });
});

describe("later runs", () => {
  test("an agent installed since the first run is connected, and said once as new", async () => {
    fake.install("codex");
    await connect();
    fake.install("amp");
    const report = await connect();
    expect(report.first).toBe(false);
    expect(report.added).toEqual(["amp"]);
    expect(formatConnectReport(report)).toEqual(["Connected Amp to the Inbox (new on this computer)."]);
    expect(formatConnectReport(await connect())).toEqual([]);
  });
});

describe("an entry Plannotator added, once its command changed", () => {
  const OLD = ["/old/place/plannotator"];
  const connectAs = (selfCommand: readonly string[], extra: Partial<Parameters<typeof connectInboxAgents>[0]> = {}) =>
    connectInboxAgents({ dataDir, selfCommand, environment: environment(), ...extra });
  const cursorFile = () => join(fake.home, ".cursor", "mcp.json");

  test("is rewritten to this command, through the agent's own CLI or the one key; the rest of the file is kept", async () => {
    fake.install("codex");
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    writeFileSync(cursorFile(), '{\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n');
    await connectAs(OLD);
    const report = await connectAs(SELF);
    expect(report.updated).toEqual(["codex", "cursor"]);
    expect(report.added).toEqual([]);
    expect(formatConnectReport(report)).toEqual(["The plannotator-inbox entry Plannotator added for Codex and Cursor now runs this Plannotator."]);
    expect(fake.calls().slice(-2)).toEqual([
      { name: "codex", args: ["mcp", "remove", "plannotator-inbox"] },
      { name: "codex", args: ["mcp", "add", "plannotator-inbox", "--", ...OURS] },
    ]);
    expect(readCodexEntry(join(fake.home, ".codex", "config.toml"))).toEqual({ kind: "ours", argv: OURS });
    expect(JSON.parse(readFileSync(cursorFile(), "utf8")).mcpServers).toEqual({ other: { command: "x" }, "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } });
    expect(readInboxAgents(dataDir).agents.codex).toMatchObject({ state: "added", command: OURS });
    expect(readInboxAgents(dataDir).agents.cursor).toMatchObject({ state: "added", command: OURS });
    // Uninstall still removes it, the file back to the person's own entries.
    for (const item of planInboxAgentRemoval(dataDir, environment(), OURS).items) expect(await item.apply()).toBeNull();
    expect(JSON.parse(readFileSync(cursorFile(), "utf8")).mcpServers).toEqual({ other: { command: "x" } });
  });

  test("an entry that runs another Plannotator still on disk (a second install) is left alone, so two installs never fight", async () => {
    // The owner's rule: rewrite only when the old program no longer exists.
    const second = join(fake.root, "second-install", "plannotator");
    mkdirSync(dirname(second), { recursive: true });
    writeFileSync(second, "");
    fake.install("codex");
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    await connectAs([second]);
    const cursorBefore = readFileSync(cursorFile(), "utf8");
    const calls = fake.calls().length;
    const report = await connectAs(SELF);
    expect(report.updated).toBeUndefined();
    expect(fake.calls().slice(calls).filter((call) => call.args[0] === "mcp")).toEqual([]);
    expect(readFileSync(cursorFile(), "utf8")).toBe(cursorBefore);
    expect(readCodexEntry(join(fake.home, ".codex", "config.toml"))).toEqual({ kind: "ours", argv: [second, "inbox", "mcp"] });
    expect(readInboxAgents(dataDir).agents.cursor).toMatchObject({ state: "added", command: [second, "inbox", "mcp"] });
  });

  test("an entry that already runs what this run writes is never taken out and added again, even when its program is gone", async () => {
    fake.install("codex");
    await connectAs(OLD);
    const calls = fake.calls().length;
    const report = await connectAs(OLD);
    expect(report.updated).toBeUndefined();
    expect(fake.calls().slice(calls).filter((call) => call.args[0] === "mcp")).toEqual([]);
  });

  test("with an MCP command override set, a stale entry is rewritten to the override, and then left alone", async () => {
    const WRAP = ["/opt/wrap/bin/inbox", "--host", "orca"];
    fake.install("codex");
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    await connectAs(OLD);
    saveConfig({ inboxMcpCommand: WRAP });
    const report = await connectAs(SELF);
    expect(report.updated).toEqual(["codex", "cursor"]);
    expect(fake.calls().slice(-1)).toEqual([{ name: "codex", args: ["mcp", "add", "plannotator-inbox", "--", ...WRAP] }]);
    expect(JSON.parse(readFileSync(cursorFile(), "utf8")).mcpServers["plannotator-inbox"]).toEqual({ command: WRAP[0], args: WRAP.slice(1) });
    expect(readInboxAgents(dataDir).agents.cursor).toMatchObject({ state: "added", command: WRAP });
    // The override's own program is not on disk either, but the entry already runs it: never taken out again.
    const calls = fake.calls().length;
    expect((await connectAs(SELF)).updated).toBeUndefined();
    expect(fake.calls().slice(calls).filter((call) => call.args[0] === "mcp")).toEqual([]);
  });

  test("an entry the person made or changed (even to run another plannotator) is never rewritten", async () => {
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    // Kiro's entry was there first: found, so the person's.
    const kiro = join(fake.home, ".kiro", "settings", "mcp.json");
    mkdirSync(dirname(kiro), { recursive: true });
    const found = JSON.stringify({ mcpServers: { "plannotator-inbox": { command: "/usr/local/bin/plannotator", args: ["inbox", "mcp"] } } });
    writeFileSync(kiro, found);
    await connectAs(OLD);
    expect(readInboxAgents(dataDir).agents.cursor?.state).toBe("added");
    // Cursor's, added by Plannotator, then changed by hand.
    const changed = JSON.stringify({ mcpServers: { "plannotator-inbox": { command: "/home/me/bin/plannotator", args: ["inbox", "mcp"] } } });
    writeFileSync(cursorFile(), changed);
    const report = await connectAs(SELF);
    expect(report.updated).toBeUndefined();
    expect(readFileSync(cursorFile(), "utf8")).toBe(changed);
    expect(readFileSync(kiro, "utf8")).toBe(found);
    expect(readInboxAgents(dataDir).agents.kiro?.state).toBe("found");
  });

  test("a rewrite whose new entry does not land forgets the record, so the next run adds it", async () => {
    fake.install("codex");
    await connectAs(OLD);
    const e = environment();
    const failingAdd: AgentEnvironment = { ...e, run: (argv, options) => (argv.includes("add") ? Promise.resolve({ exitCode: 3, timedOut: false, stdout: "", stderr: "no" }) : e.run(argv, options)) };
    const report = await connectInboxAgents({ dataDir, selfCommand: SELF, environment: failingAdd });
    expect(report.failed.map((failure) => failure.agent)).toEqual(["codex"]);
    expect(readCodexEntry(join(fake.home, ".codex", "config.toml"))).toEqual({ kind: "absent" });
    expect(readInboxAgents(dataDir).agents.codex).toBeUndefined();
    expect((await connectAs(SELF)).added).toEqual(["codex"]);
    expect(readCodexEntry(join(fake.home, ".codex", "config.toml"))).toEqual({ kind: "ours", argv: OURS });
  });

  test("`except`: those agents are left alone, neither connected nor rewritten", async () => {
    fake.install("codex", "amp");
    expect((await connectAs(OLD, { except: ["codex"] })).added).toEqual(["amp"]);
    expect(readInboxAgents(dataDir).agents.codex).toBeUndefined();
    expect(fake.calls().filter((call) => call.name === "codex" && call.args[0] === "mcp")).toEqual([]);
    const report = await connectAs(SELF, { except: ["amp"] });
    expect(report.added).toEqual(["codex"]);
    expect(report.updated).toBeUndefined();
    expect(readInboxAgents(dataDir).agents.amp).toMatchObject({ state: "added", command: [...OLD, "inbox", "mcp"] });
  });
});

describe("uninstall", () => {
  test("removes what was added (its own command or one key), leaves the person's other entries", async () => {
    fake.install("codex");
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    writeFileSync(join(fake.home, ".cursor", "mcp.json"), '{\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n');
    await connect();
    const plan = planInboxAgentRemoval(dataDir, environment(), OURS);
    expect(plan.items.map((item) => item.describe)).toEqual([
      "MCP server plannotator-inbox from Codex (codex mcp remove plannotator-inbox)",
      "MCP server plannotator-inbox from Cursor (~/.cursor/mcp.json, that entry only)",
    ]);
    for (const item of plan.items) expect(await item.apply()).toBeNull();
    expect(fake.calls().at(-1)).toEqual({ name: "codex", args: ["mcp", "remove", "plannotator-inbox"] });
    expect(readCodexEntry(join(fake.home, ".codex", "config.toml"))).toEqual({ kind: "absent" });
    expect(JSON.parse(readFileSync(join(fake.home, ".cursor", "mcp.json"), "utf8")).mcpServers).toEqual({ other: { command: "x" } });
  });

  test("an entry changed by hand to run something else is the person's: skipped and named", async () => {
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    await connect();
    writeFileSync(join(fake.home, ".cursor", "mcp.json"), '{"mcpServers":{"plannotator-inbox":{"command":"mine"}}}');
    const plan = planInboxAgentRemoval(dataDir, environment(), OURS);
    expect(plan.items).toEqual([]);
    expect(plan.skipped).toEqual([`Cursor's "plannotator-inbox" now runs something else (changed by hand), so it is yours`]);
  });

  test("with no record (agents.json lost), nothing is removed: an entry that runs exactly this binary may be the person's, so it is named and left", () => {
    const kiro = join(fake.home, ".kiro", "settings", "mcp.json");
    mkdirSync(join(fake.home, ".kiro", "settings"), { recursive: true });
    writeFileSync(kiro, JSON.stringify({ mcpServers: { "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } } }));
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    writeFileSync(join(fake.home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { "plannotator-inbox": { command: "plannotator", args: ["inbox", "mcp"] } } }));
    const plan = planInboxAgentRemoval(dataDir, environment(), OURS);
    expect(plan.items).toEqual([]);
    expect(plan.skipped).toEqual([
      `Kiro's "plannotator-inbox" in ~/.kiro/settings/mcp.json runs this Plannotator, but no record says Plannotator added it, so it may be yours (to remove it, delete that entry by hand)`,
    ]);
  });

  test("an entry Plannotator only found (the person added it) is never removed", async () => {
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    writeFileSync(join(fake.home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { "plannotator-inbox": { command: SELF[0], args: ["inbox", "mcp"] } } }));
    await connect();
    expect(readInboxAgents(dataDir).agents.cursor?.state).toBe("found");
    expect(planInboxAgentRemoval(dataDir, environment(), OURS).items).toEqual([]);
  });
});

test("formatSeconds says the limit it was: never rounded up", () => {
  expect(formatSeconds(1500)).toBe("1.5 s");
  expect(formatSeconds(10_000)).toBe("10 s");
  expect(formatSeconds(1999)).toBe("1.9 s");
  expect(formatSeconds(250)).toBe("0.2 s");
});

test("isPlannotatorInboxCommand: our stdio entry under any path, a source checkout, never something else", () => {
  expect(isPlannotatorInboxCommand(["/x/plannotator", "inbox", "mcp"])).toBe(true);
  expect(isPlannotatorInboxCommand(["C:\\bin\\plannotator.exe", "inbox", "mcp"])).toBe(true);
  expect(isPlannotatorInboxCommand(["/usr/bin/bun", "/src/plannotator/apps/hook/server/index.ts", "inbox", "mcp"])).toBe(true);
  expect(isPlannotatorInboxCommand(["npx", "some-server"])).toBe(false);
  expect(isPlannotatorInboxCommand(["/x/plannotator", "review"])).toBe(false);
  expect(isPlannotatorInboxCommand(["/x/my-plannotator-proxy", "inbox", "mcp"])).toBe(false);
  expect(isPlannotatorInboxCommand(["/home/plannotator/bin/other", "inbox", "mcp"])).toBe(false);
});

describe("a CLI is asked what it is before it is handed an mcp add", () => {
  test("Pi before 0.99 (no `pi mcp`: the words would be a chat prompt) is left to the person, and nothing else runs", async () => {
    fake.install("pi");
    const report = await connect({ FAKE_PI_VERSION: "0.85.1" });
    expect(report.manual).toEqual(["pi"]);
    expect(fake.calls()).toEqual([]);
    // The terminal says why, once; the next run says nothing more about it.
    expect(formatConnectReport(report)).toContain("Pi needs connecting by hand: Pi before 0.99 has no `pi mcp`; update Pi, or add plannotator-inbox to ~/.pi/agent/mcp.json by hand.");
    const again = await connect({ FAKE_PI_VERSION: "0.85.1" });
    expect(again.manual).toEqual(["pi"]);
    expect(formatConnectReport(again)).toEqual([]);
  });

  test("Codex CLI before 0.35 and Gemini CLI before 0.1.19 (no `mcp add` yet) are left to the person, with why", async () => {
    fake.install("codex", "gemini");
    mkdirSync(join(fake.home, ".gemini"), { recursive: true });
    const report = await connect({ FAKE_CODEX_VERSION: "codex-cli 0.34.0", FAKE_GEMINI_VERSION: "0.1.18" });
    expect(report.manual.sort()).toEqual(["codex", "gemini"]);
    expect(fake.calls()).toEqual([]);
    const lines = formatConnectReport(report);
    expect(lines).toContain("Codex needs connecting by hand: Codex CLI before 0.35 has no `codex mcp add`; update Codex, or add plannotator-inbox to its config.toml by hand.");
    expect(lines).toContain("Gemini CLI needs connecting by hand: Gemini CLI before 0.1.19 has no `gemini mcp add`; update Gemini CLI, or add plannotator-inbox to its settings.json by hand.");
    // The first builds that have it are connected.
    const later = await connect({ FAKE_CODEX_VERSION: "codex-cli 0.35.0", FAKE_GEMINI_VERSION: "0.1.19" });
    expect(later.added.sort()).toEqual(["codex", "gemini"]);
  });

  test("a program that only shares the name (cln's `pi` printing digits, amp.rs, another codex) is never handed an mcp add", async () => {
    fake.install("pi", "amp", "codex");
    const report = await connect({ FAKE_PI_VERSION: "3.14159265358979", FAKE_AMP_VERSION: "amp 0.6.2", FAKE_CODEX_VERSION: "codex 1.0" });
    expect(report.manual.sort()).toEqual(["amp", "codex", "pi"]);
    expect(fake.calls()).toEqual([]);
  });

  test("Cline is never run (its mcp add is not verified): left to the person", async () => {
    fake.install("cline");
    const report = await connect();
    expect(report.manual).toEqual(["cline"]);
    expect(fake.calls()).toEqual([]);
  });

  test("a grandchild holding the CLI's output open does not hold the run", async () => {
    fake.install("codex");
    const started = Date.now();
    const report = await connect({ FAKE_AGENT_GRANDCHILD: "codex" }, { agentTimeoutMs: 8000 });
    expect(report.added).toEqual(["codex"]);
    expect(Date.now() - started).toBeLessThan(6000);
    // A CLI that exited by itself keeps the daemon it started (unchanged); this test ends it.
    expect(fake.stopAll().map((p) => p.args)).toEqual([["--fake-grandchild"]]);
  });
});

describe("Codex's config.toml is read as TOML (every form), and an entry Plannotator did not write is never replaced", () => {
  const toml = (text: string) => {
    mkdirSync(join(fake.home, ".codex"), { recursive: true });
    writeFileSync(join(fake.home, ".codex", "config.toml"), text);
  };
  test.each([
    ["an inline table under [mcp_servers]", '[mcp_servers]\nplannotator-inbox = { command = "my-server", args = [] }\n'],
    ["a dotted root key", 'mcp_servers.plannotator-inbox.command = "my-server"\n'],
    ["a quoted header part", '[mcp_servers."plannotator-inbox"]\ncommand = "my-server"\n'],
    ["a literal-string header part", "[mcp_servers.'plannotator-inbox']\ncommand = 'my-server'\n"],
  ])("%s: foreign, no mcp add", async (_name, text) => {
    fake.install("codex");
    toml(text);
    const report = await connect();
    expect(report.foreign.map((f) => f.agent)).toEqual(["codex"]);
    expect(adds()).toEqual([]);
    expect(readFileSync(join(fake.home, ".codex", "config.toml"), "utf8")).toBe(text);
  });

  test("not valid TOML: refused and left as it was", async () => {
    fake.install("codex");
    toml("a = = 1\n");
    const report = await connect();
    expect(report.failed[0]!.reason).toContain("it is not valid TOML");
    expect(adds()).toEqual([]);
  });

  test("a relative CODEX_HOME resolves against the working folder, as Codex does", () => {
    const e = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, CODEX_HOME: "rel-codex" } });
    expect(codexHome(e)).toBe(join(process.cwd(), "rel-codex"));
  });

  test("Gemini's folder follows GEMINI_CLI_HOME", () => {
    const e = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, GEMINI_CLI_HOME: join(fake.root, "gh") } });
    expect(geminiDir(e)).toBe(join(fake.root, "gh", ".gemini"));
  });
});

test("a lasting failure is said once; the run still tries again", async () => {
  fake.install("codex");
  const first = await connect({ FAKE_AGENT_FAIL: "codex" });
  expect(first.failed).toHaveLength(1);
  const second = await connect({ FAKE_AGENT_FAIL: "codex" });
  expect(second.failed).toEqual([]);
  expect(adds()).toHaveLength(2);
});

test("OpenCode 2's plugins in object form are found", async () => {
  mkdirSync(join(fake.home, ".config", "opencode"), { recursive: true });
  writeFileSync(join(fake.home, ".config", "opencode", "opencode.json"), JSON.stringify({ plugins: [{ package: "@plannotator/opencode@latest" }] }));
  const report = await connect();
  expect(report.added).toEqual(["opencode"]);
});

describe("a JSON edit changes only the one entry", () => {
  const cursor = () => join(fake.home, ".cursor", "mcp.json");
  const put = (text: string) => {
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    writeFileSync(cursor(), text);
  };
  test("a compact file stays compact; big integers, 1.0 and \\u escapes stay as written; a BOM is kept", async () => {
    const before = '﻿{"n":12345678901234567890,"f":1.0,"s":"caf\\u00e9","mcpServers":{"a":{"command":"x"}}}';
    put(before);
    await connect();
    const after = readFileSync(cursor(), "utf8");
    expect(after).toBe(`﻿{"n":12345678901234567890,"f":1.0,"s":"caf\\u00e9","mcpServers":{"a":{"command":"x"},"plannotator-inbox":{"command":"${SELF[0]}","args":["inbox","mcp"]}}}`);
    expect(planInboxAgentRemoval(dataDir, environment(), OURS).items).toHaveLength(1);
    await planInboxAgentRemoval(dataDir, environment(), OURS).items[0]!.apply();
    expect(readFileSync(cursor(), "utf8")).toBe(before);
  });

  test("add then remove gives the file back byte for byte: empty files, no final newline, LF and CRLF, a container Plannotator made", async () => {
    const files: [string, string][] = [
      ["cursor", join(fake.home, ".cursor", "mcp.json")],
      ["kiro", join(fake.home, ".kiro", "settings", "mcp.json")],
    ];
    const cases = ["", "\n", "\r\n", "{}", "{}\n", "{}\r\n", '{"a":1}', '{\r\n  "a": 1\r\n}', '{\r\n  "a": 1\r\n}\r\n', '{\n  "mcpServers": {}\n}', '{\n  "mcpServers": {\n    "o": { "command": "x" }\n  }\n}\n'];
    for (const [agent, path] of files) {
      for (const before of cases) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, before);
        rmSync(join(dataDir, "inbox", "agents.json"), { force: true });
        const report = await connect();
        expect([agent, before, report.added.includes(agent as never)]).toEqual([agent, before, true]);
        const item = planInboxAgentRemoval(dataDir, environment(), OURS).items.find((candidate) => candidate.agent === agent)!;
        expect(await item.apply()).toBeNull();
        expect([agent, JSON.stringify(readFileSync(path, "utf8"))]).toEqual([agent, JSON.stringify(before)]);
      }
    }
  });

  test("a JSON file Plannotator created is gone after removal; one the person wrote into meanwhile stays, without the entry", async () => {
    const cursor = join(fake.home, ".cursor", "mcp.json");
    mkdirSync(join(fake.home, ".cursor"), { recursive: true });
    await connect();
    expect(existsSync(cursor)).toBe(true);
    for (const item of planInboxAgentRemoval(dataDir, environment(), OURS).items) expect(await item.apply()).toBeNull();
    expect(existsSync(cursor)).toBe(false);

    rmSync(join(dataDir, "inbox", "agents.json"), { force: true });
    await connect();
    const added = JSON.parse(readFileSync(cursor, "utf8"));
    added.mcpServers.mine = { command: "mine" };
    writeFileSync(cursor, JSON.stringify(added, null, 2));
    for (const item of planInboxAgentRemoval(dataDir, environment(), OURS).items) expect(await item.apply()).toBeNull();
    expect(JSON.parse(readFileSync(cursor, "utf8"))).toEqual({ mcpServers: { mine: { command: "mine" } } });
  });

  test("an entry the person edited is cut alone (the exact undo no longer applies)", async () => {
    put('{\n  "a": 1\n}');
    await connect();
    const edited = readFileSync(cursor(), "utf8").replace('"inbox",', '"inbox" ,');
    writeFileSync(cursor(), edited);
    await planInboxAgentRemoval(dataDir, environment(), OURS).items[0]!.apply();
    expect(JSON.parse(readFileSync(cursor(), "utf8"))).toEqual({ a: 1, mcpServers: {} });
  });

  test("numeric keys keep their order; a duplicate key on the path is refused", async () => {
    put('{"2":1,"1":2,"mcpServers":{}}');
    await connect();
    expect(readFileSync(cursor(), "utf8").startsWith('{"2":1,"1":2,"mcpServers":{"plannotator-inbox"')).toBe(true);
  });

  test("two mcpServers blocks: refused, the file untouched", async () => {
    const before = '{"mcpServers":{"a":{"command":"x"}},"mcpServers":{"b":{"command":"y"}}}';
    put(before);
    const report = await connect();
    expect(report.failed[0]!.reason).toContain("twice");
    expect(readFileSync(cursor(), "utf8")).toBe(before);
  });
});
