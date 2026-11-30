/**
 * VS Code as an Inbox agent (inbox-agents.ts, the "vscode" spec): found by `code` on PATH, connected with
 * `code --add-mcp`, read and removed in the default profile's mcp.json. A fake `code` on a scratch PATH
 * (tests/helpers/fake-agents.ts) records its arguments and writes that file as VS Code does; the real one is never run.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { connectInboxAgents, createAgentEnvironmentFor, formatConnectReport, planInboxAgentRemoval, readInboxAgents, setInboxAgentReach, vscodeMcpConfig } from "./inbox-agents";

const SELF = ["/opt/plannotator/bin/plannotator"];
const OURS = [...SELF, "inbox", "mcp"];

let fake: FakeAgents;
let dataDir: string;
let savedDataDir: string | undefined;

beforeEach(() => {
  fake = createFakeAgents();
  dataDir = join(fake.root, "data");
  mkdirSync(dataDir, { recursive: true });
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterEach(() => {
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  fake.remove();
});

// The fake `code` runs on this machine, so the Inbox looks where VS Code would on this platform.
const environment = (extra: Record<string, string> = {}) => createAgentEnvironmentFor({ platform: process.platform, homeDir: fake.home, env: { ...fake.env, ...extra } });
const options = (extra: Record<string, string> = {}) => ({ dataDir, selfCommand: SELF, environment: environment(extra) });
const connect = (extra: Record<string, string> = {}) => connectInboxAgents(options(extra));
const mcpJson = (extra: Record<string, string> = {}) => vscodeMcpConfig(environment(extra));
const codeCalls = () => fake.calls().filter((call) => call.name === "code");

describe("VS Code", () => {
  test("`code` on PATH: one `code --add-mcp` with a stdio server named plannotator-inbox, recorded, then left alone", async () => {
    fake.install("code");
    const report = await connect();
    expect(report.added).toEqual(["vscode"]);
    expect(codeCalls()).toEqual([{ name: "code", args: ["--add-mcp", JSON.stringify({ name: "plannotator-inbox", type: "stdio", command: SELF[0], args: ["inbox", "mcp"] })] }]);
    expect(JSON.parse(readFileSync(mcpJson(), "utf8")).servers["plannotator-inbox"]).toEqual({ type: "stdio", command: SELF[0], args: ["inbox", "mcp"] });
    expect(readInboxAgents(dataDir).agents.vscode).toMatchObject({ state: "added", reach: "mcp", path: mcpJson(), command: OURS });
    expect(formatConnectReport(report).join("\n")).toContain("VS Code");

    const again = await connect();
    expect(again.added).toEqual([]);
    expect(again.already).toEqual(["vscode"]);
    expect(codeCalls()).toHaveLength(1);
  });

  test("turned off in Settings: only Plannotator's key leaves mcp.json, the person's servers and comments stay, and `code` is not run", async () => {
    fake.install("code");
    await connect();
    // The person edits the file afterwards: a comment and a server of their own around Plannotator's entry.
    const edited = `{
  // my servers
  "servers": {
    "docs": { "type": "http", "url": "https://example.test/mcp" },
    "plannotator-inbox": { "type": "stdio", "command": ${JSON.stringify(SELF[0])}, "args": ["inbox", "mcp"] }
  },
  "inputs": []
}
`;
    writeFileSync(mcpJson(), edited);
    expect(await setInboxAgentReach("vscode", false, options())).toBeNull();
    const after = readFileSync(mcpJson(), "utf8");
    expect(after).toContain("// my servers");
    expect(after).not.toContain("plannotator-inbox");
    expect(JSON.parse(after.replace("// my servers", "")).servers).toEqual({ docs: { type: "http", url: "https://example.test/mcp" } });
    expect(readInboxAgents(dataDir).agents.vscode?.state).toBe("off");
    expect(codeCalls()).toHaveLength(1);

    // Off stays off on the next run; on again runs `code --add-mcp` again.
    expect((await connect()).added).toEqual([]);
    expect(await setInboxAgentReach("vscode", true, options())).toBeNull();
    expect(codeCalls()).toHaveLength(2);
    expect(JSON.parse(readFileSync(mcpJson(), "utf8")).servers["plannotator-inbox"]).toEqual({ type: "stdio", command: SELF[0], args: ["inbox", "mcp"] });
  });

  test("uninstall takes the entry it added out of mcp.json without running `code`", async () => {
    fake.install("code");
    await connect();
    const plan = planInboxAgentRemoval(dataDir, environment(), OURS);
    expect(plan.items.map((item) => item.agent)).toEqual(["vscode"]);
    for (const item of plan.items) expect(await item.apply()).toBeNull();
    expect(JSON.parse(readFileSync(mcpJson(), "utf8"))).toEqual({ servers: {}, inputs: [] });
    expect(codeCalls()).toHaveLength(1);
  });

  test("a VS Code older than 1.102, or a `code` that is not VS Code, is left to the person and nothing is written", async () => {
    fake.install("code");
    const old = await connect({ FAKE_CODE_VERSION: "1.101.2\nabc\nx64" });
    expect(old.manual).toEqual(["vscode"]);
    expect(old.manual_why?.find((m) => m.agent === "vscode")?.why).toContain("before 1.102");
    const other = await connect({ FAKE_CODE_VERSION: "code-server 4.0.0" });
    expect(other.manual).toEqual(["vscode"]);
    expect(codeCalls()).toEqual([]);
    expect(existsSync(mcpJson())).toBe(false);
  });

  test("an entry named plannotator-inbox that runs something else is never replaced", async () => {
    fake.install("code");
    mkdirSync(dirname(mcpJson()), { recursive: true });
    const theirs = '{ "servers": { "plannotator-inbox": { "type": "stdio", "command": "my-own-server" } } }';
    writeFileSync(mcpJson(), theirs);
    const report = await connect();
    expect(report.foreign.map((f) => f.agent)).toEqual(["vscode"]);
    expect(codeCalls()).toEqual([]);
    expect(readFileSync(mcpJson(), "utf8")).toBe(theirs);
  });

  test("VSCODE_PORTABLE and VSCODE_APPDATA move the file, as they move VS Code's user data", async () => {
    fake.install("code");
    const appData = join(fake.root, "appdata");
    await connect({ VSCODE_APPDATA: appData });
    expect(mcpJson({ VSCODE_APPDATA: appData })).toBe(join(appData, "Code", "User", "mcp.json"));
    expect(JSON.parse(readFileSync(join(appData, "Code", "User", "mcp.json"), "utf8")).servers["plannotator-inbox"].command).toBe(SELF[0]);
    const portable = join(fake.root, "portable");
    expect(mcpJson({ VSCODE_PORTABLE: portable, VSCODE_APPDATA: appData })).toBe(join(portable, "user-data", "User", "mcp.json"));
  });

  test("each platform's own user data folder", () => {
    const at = (platform: NodeJS.Platform, env: Record<string, string> = {}) => vscodeMcpConfig(createAgentEnvironmentFor({ platform, homeDir: "/h", env }));
    expect(at("darwin")).toBe("/h/Library/Application Support/Code/User/mcp.json");
    expect(at("linux")).toBe("/h/.config/Code/User/mcp.json");
    expect(at("linux", { XDG_CONFIG_HOME: "/x" })).toBe("/x/Code/User/mcp.json");
    expect(at("win32", { APPDATA: "/w/Roaming" })).toBe(join("/w/Roaming", "Code", "User", "mcp.json"));
  });
});
