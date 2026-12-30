/**
 * OpenCode's model list for New message (Add agent): a person's own models must reach the picker. Feedback from
 * OpenCode on Linux with self-hosted models: they could not start an agent on their models, and sessions went to
 * OpenCode's default instead. Against a small fake `opencode2` (no real OpenCode, no network, no Inbox started).
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentEnvironment, createAgentEnvironmentFor, liveAgentRunCount } from "./inbox-agents";
import { LOGIN_ENV_FALLBACKS, launchSpawnEnv } from "./inbox-launch-env";
import type { LaunchHostContext } from "./inbox-launch-host";
import { createOpenCodeLaunchHost, openCodeErrorText, openCodeFailedTurnText, openCodeTurnErrorNote } from "./inbox-launch-opencode";
import { readOpenCodeListsOnServer } from "./inbox-opencode-list-server";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

/**
 * A stand-in `opencode2` that behaves as the real OpenCode 2 does (2.0.19 and 2.4.2, measured): `--version`; a
 * one-shot `--standalone api GET <route>` answers before its providers load, so always with no model, no agent and
 * no default; and `serve --port N` (password from OPENCODE_PASSWORD) lists no plugin and no model until its plugins
 * have loaded (300 ms after it starts; `late`: 6 s), then Plannotator's plugin as active and the models. What goes
 * wrong is as the `mode` file says: slow (answers nothing for 8 s), exit (ends with an error), garbage, nodata, empty
 * (an OpenCode with no model), slowdefault (its default takes 8 s), ignoreterm (it does not end on SIGTERM). Every call
 * writes the folder it runs in to `calls.log`, so a test sees that none ran in a project; each server writes its pid and
 * start time to `serves.log`, and its end on SIGTERM to `ended.log`. Its models: the
 * state file's, then each model of each provider in the config named by OPENCODE_CONFIG (as OpenCode adds a file the
 * person points it at). Entries carry the fields a real model has (name, cost, limit, capabilities), so a big catalog
 * is as big as it is in OpenCode.
 */
const FAKE = String.raw`
const fs = require("fs");
const path = require("path");
const http = require("http");
const args = process.argv.slice(2);
const here = (name) => path.join(__dirname, name);
fs.appendFileSync(here("calls.log"), JSON.stringify({ cwd: process.cwd(), args }) + "\n");
if (args[0] === "--version") { process.stdout.write("opencode v2.2.7\n"); process.exit(0); }
const mode = fs.existsSync(here("mode")) ? fs.readFileSync(here("mode"), "utf8").trim() : "good";
if (args.includes("--standalone") && args.includes("/api/experimental/usage/limits")) {
  fs.writeFileSync(here("usage-env-names.json"), JSON.stringify(Object.keys(process.env)));
  process.stdout.write(JSON.stringify({ location: { directory: process.cwd() }, data: null }));
  process.exit(0);
}
if (args.includes("--standalone") && args.includes("api")) {
  process.stdout.write(JSON.stringify({ location: { directory: process.cwd() }, data: args.includes("/api/model/default") ? null : [] }));
  process.exit(0);
}
if (args[0] !== "serve") process.exit(1);
fs.appendFileSync(here("serves.log"), JSON.stringify({ pid: process.pid, cwd: process.cwd(), at: Date.now() }) + "\n");
fs.writeFileSync(here("env-names.json"), JSON.stringify(Object.keys(process.env)));
fs.writeFileSync(here("server-password"), process.env.OPENCODE_SERVER_PASSWORD || "");
if (mode === "exit") { process.stderr.write("Error: provider config at /home/someone/.config/opencode/secret.json is broken\n"); process.exit(1); }
const port = Number(args[args.indexOf("--port") + 1]);
const auth = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_PASSWORD).toString("base64");
const startedAt = Date.now();
const loaded = () => Date.now() - startedAt >= (mode === "late" ? 6000 : 300);
const server = http.createServer((req, res) => {
  const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
  if (req.headers.authorization !== auth) return send(401, { _tag: "UnauthorizedError" });
  const route = new URL(req.url, "http://x").pathname;
  if (route === "/api/info") return send(200, { version: "2.2.7" });
  if (route === "/api/plugin") return send(200, { data: loaded() ? [{ id: "opencode.agent", state: { status: "active" } }, { id: "plannotator", state: { status: "active" } }] : [] });
  if (route === "/api/model/default") {
    fs.appendFileSync(here("defaults.log"), process.cwd() + "\n");
    const fallback = JSON.parse(fs.readFileSync(here("state.json"), "utf8")).default;
    if (mode === "slowdefault") return void setTimeout(() => send(200, { data: fallback || null }), 8000);
    return fallback ? send(200, { data: fallback }) : send(500, { _tag: "NoDefaultModel" });
  }
  if (route !== "/api/model") return send(404, {});
  if (!loaded()) return send(200, { location: { directory: process.cwd() }, data: [] });
  // How a list read can go wrong: an answer that is not the list, a list with no model.
  if (mode === "garbage") return send(200, "Loading plugins...\n{not json");
  if (mode === "nodata") return send(200, { error: "unauthorized" });
  if (mode === "empty") return send(200, { location: {}, data: [] });
  const listed = JSON.parse(fs.readFileSync(here("state.json"), "utf8")).models.slice();
  // A provider whose key only the person's shell rc exports (as OpenCode lists a provider once its key is in the env).
  if (process.env.GATEWAY_KEY) listed.push({ providerID: "vercel", id: "gw-model" });
  const extra = process.env.OPENCODE_CONFIG;
  if (extra && fs.existsSync(extra)) {
    const providers = JSON.parse(fs.readFileSync(extra, "utf8")).provider || {};
    for (const [providerID, p] of Object.entries(providers)) for (const id of Object.keys(p.models || {})) listed.push({ providerID, id });
  }
  const entry = (m) => ({
    id: m.id, modelID: m.id, providerID: m.providerID, name: m.id, family: "", enabled: true, status: "active",
    capabilities: { temperature: true, reasoning: true, attachment: true, toolcall: true, input: { text: true, audio: false, image: true, video: false, pdf: true }, output: { text: true, audio: false, image: false, video: false, pdf: false }, interleaved: false },
    cost: { input: 3, output: 15, cache: { read: 0.3, write: 3.75 } },
    limit: { context: 200000, output: 64000 },
    release_date: "2026-01-01", variants: [],
  });
  return send(200, { location: { directory: process.cwd() }, data: listed.map(entry) });
});
// As OpenCode does, it ends on SIGTERM, and says when in ended.log (ignoreterm: one that does not end on it).
process.on("SIGTERM", () => {
  if (mode === "ignoreterm") return;
  fs.appendFileSync(here("ended.log"), JSON.stringify({ pid: process.pid, at: Date.now() }) + "\n");
  process.exit(0);
});
if (mode === "slow") setTimeout(() => server.listen(port, "127.0.0.1"), 8000);
else server.listen(port, "127.0.0.1");
`;

function setup(
  models: { providerID: string; id: string }[],
  options: { loginEnv?: Record<string, string>; ownEnv?: Record<string, string>; noShellRead?: boolean; loginFallback?: boolean; defaultModel?: { providerID: string; id: string }; listMs?: number } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-opencode-choices-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const bin = join(root, "bin");
  const configDir = join(home, ".config", "opencode");
  for (const dir of [home, dataDir, bin, configDir]) mkdirSync(dir, { recursive: true });
  const globalConfig = join(configDir, "opencode.json");
  writeFileSync(globalConfig, JSON.stringify({ plugins: ["@plannotator/opencode"] }));
  let defaultModel: { providerID: string; id: string } | null = options.defaultModel ?? null;
  let listed = models;
  const write = () => writeFileSync(join(bin, "state.json"), JSON.stringify({ models: listed, ...(defaultModel ? { default: defaultModel } : {}) }));
  const state = (next: { providerID: string; id: string }[]) => {
    listed = next;
    write();
  };
  const setDefault = (next: { providerID: string; id: string } | null) => {
    defaultModel = next;
    write();
  };
  const mode = (next: "good" | "slow" | "exit" | "garbage" | "nodata" | "empty" | "slowdefault" | "late" | "ignoreterm") => writeFileSync(join(bin, "mode"), next);
  const logOf = <T>(name: string): T[] =>
    existsSync(join(bin, name))
      ? readFileSync(join(bin, name), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as T)
      : [];
  /** Each `opencode2 serve` the host started: its pid, the folder it ran in and when it started. */
  const serves = () => logOf<{ pid: number; cwd: string; at: number }>("serves.log");
  /** Each server that ended on SIGTERM, and when. */
  const ended = () => logOf<{ pid: number; at: number }>("ended.log");
  /** The folders the default was read in, in order. */
  const defaultReads = () => (existsSync(join(bin, "defaults.log")) ? readFileSync(join(bin, "defaults.log"), "utf8").trim().split("\n") : []);
  state(models);
  writeFileSync(join(bin, "fake-opencode.cjs"), FAKE);
  writeFileSync(join(bin, "opencode2"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "fake-opencode.cjs")}" "$@"\n`);
  chmodSync(join(bin, "opencode2"), 0o755);
  // The Inbox's own env (a desktop or service start: no shell rc), and the person's login shell's.
  // The sandbox's own names (never the real data dir or relay); the list filter keeps them from opencode2 anyway.
  const own = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", ...(options.ownEnv ?? {}) };
  const login = { ...own, ...(options.loginEnv ?? {}) };
  // `noShellRead`: no login read finished yet (ctx.shell() is null), so the list read asks for one.
  let loginReads = 0;
  const ctx = {
    dataDir,
    homeDir: home,
    platform: process.platform,
    selfCommand: ["plannotator"],
    ownEnv: () => own,
    environment: async () => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: launchSpawnEnv(own) }),
    shell: () => (options.noShellRead ? null : login),
    loginEnv: async () => {
      loginReads++;
      if (!options.loginFallback) return login;
      // The shell did not answer: the Inbox's env stands in, marked as `createLoginEnv` marks it.
      const fallback = { ...login };
      LOGIN_ENV_FALLBACKS.add(fallback);
      return fallback;
    },
    launchDir: (id: string) => join(dataDir, "launch", id),
    startLog: () => {},
    displayFolder: (p: string) => p,
    bridge: { runStateOf: () => null },
    log: () => {},
  } as unknown as LaunchHostContext;
  const host = createOpenCodeLaunchHost(ctx, options.listMs === undefined ? {} : { listMs: options.listMs });
  cleanup.push(() => host.close());
  /** How many times the lists were read: one OpenCode server each. */
  const reads = () => serves().length;
  const envNames = () => JSON.parse(readFileSync(join(bin, "env-names.json"), "utf8")) as string[];
  const serverPassword = () => readFileSync(join(bin, "server-password"), "utf8");
  /** Every opencode2 run: the folder it ran in and its arguments. */
  const calls = () =>
    existsSync(join(bin, "calls.log"))
      ? readFileSync(join(bin, "calls.log"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { cwd: string; args: string[] })
      : [];
  /** A project folder in home (a git repo: `.git` in it), with these files. */
  const project = (name: string, files: Record<string, string> = {}) => {
    const dir = join(home, "code", name);
    mkdirSync(join(dir, ".git"), { recursive: true });
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    return dir;
  };
  /** A config change OpenCode's list key sees (its stamp moves): the next read is a new key's. */
  const changeConfig = (config: Record<string, unknown>) => {
    writeFileSync(globalConfig, JSON.stringify({ plugins: ["@plannotator/opencode"], ...config }));
    const later = new Date(Date.now() + 5_000);
    utimesSync(globalConfig, later, later);
  };
  return { host, root, home, dataDir, bin, globalConfig, changeConfig, state, setDefault, mode, serves, ended, defaultReads, reads, envNames, serverPassword, calls, project, loginReads: () => loginReads };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Polls until `check` holds (a list read again runs in the background), or fails after `ms`. */
async function until(check: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

const zen = [
  { providerID: "opencode", id: "big-pickle" },
  { providerID: "opencode", id: "flint-40b-free" },
];
const local = { providerID: "ollama", id: "qwen2.5-coder:32b" };
/** A gateway provider's catalog (Vercel's AI Gateway, OpenRouter): hundreds of models. */
const gateway = Array.from({ length: 400 }, (_, n) => ({ providerID: "vercel", id: `vendor-${n % 20}/model-${n}-instruct` }));

describe("OpenCode's usage read (Settings → Agents, the Accounts overview)", () => {
  test("runs in the home folder, never a project, with the list reads' env: no PLANNOTATOR_*, OPENCODE or OPENCODE_SERVER_* name", async () => {
    const { host, calls, bin, home } = setup([], { loginEnv: { OPENCODE: "1", OPENCODE_SERVER_PASSWORD: "x", XDG_DATA_HOME: "/elsewhere/data" } });
    const result = await host.usageRun!(60_000);
    expect(result?.exitCode).toBe(0);
    expect(JSON.parse(result!.stdout).data).toBeNull();
    const usage = calls().filter((call) => call.args.includes("/api/experimental/usage/limits"));
    expect(usage).toEqual([{ cwd: home, args: ["api", "--standalone", "GET", "/api/experimental/usage/limits"] }]);
    const names = JSON.parse(readFileSync(join(bin, "usage-env-names.json"), "utf8")) as string[];
    expect(names.filter((name) => name.startsWith("PLANNOTATOR_") || name === "OPENCODE" || name.startsWith("OPENCODE_SERVER_"))).toEqual([]);
    // The profile a session uses: the login shell's data folder reaches the read.
    expect(names).toContain("XDG_DATA_HOME");
  });

  test("never waits behind a model list read: a slow list holds the message box's models, not the usage", async () => {
    const t = setup(zen);
    expect((await t.host.available()).ok).toBe(true);
    t.mode("slow");
    void t.host.choices();
    // The list's server starts listening only after 8 s; the usage read is a start of its own, well under a second.
    await until(async () => t.serves().length > 0, 5_000);
    const started = Date.now();
    expect((await t.host.usageRun!(60_000))?.exitCode).toBe(0);
    expect(Date.now() - started).toBeLessThan(4_000);
  }, 20_000);
});

describe("OpenCode's model list reaches the picker", () => {
  test("a long list (a gateway provider adds hundreds of models) still lists every model, the person's local one included", async () => {
    const t = setup([...zen, ...gateway, local]);
    expect((await t.host.available()).ok).toBe(true);
    const choices = await t.host.choices();
    expect(choices).not.toBeNull();
    expect(choices!.models).toContain("ollama/qwen2.5-coder:32b");
    expect(choices!.models).toHaveLength(zen.length + gateway.length + 1);
  });

  test("a list of megabytes (a catalog of thousands of models) is read whole from OpenCode's server", async () => {
    // About 3.5 MB of JSON in one answer.
    const catalog = Array.from({ length: 6_000 }, (_, n) => ({ providerID: "gateway", id: `vendor-${n % 40}/model-${n}-instruct` }));
    const t = setup([...zen, ...catalog, local]);
    expect((await t.host.available()).ok).toBe(true);
    const choices = await t.host.choices();
    expect(choices!.unread).toBeUndefined();
    expect(choices!.models).toHaveLength(zen.length + catalog.length + 1);
    expect(choices!.models.at(-1)).toBe("ollama/qwen2.5-coder:32b");
  }, 30_000);

  test("a list file an earlier Inbox left behind (it quit during a read) is removed by the first read; the folder's other files stay", async () => {
    const t = setup(zen);
    const dir = join(t.dataDir, "inbox", "launch");
    mkdirSync(dir, { recursive: true });
    const leftover = join(dir, ".opencode-list-2147483646-0123456789ab.tmp");
    const kept = join(dir, "last-choice.json");
    const old = new Date(Date.now() - 60 * 60_000);
    for (const at of [leftover, kept]) {
      writeFileSync(at, "{}");
      utimesSync(at, old, old);
    }
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices())!.models).toEqual(["opencode/big-pickle", "opencode/flint-40b-free"]);
    expect(readdirSync(dir)).toEqual(["last-choice.json"]);
  });

  test("a provider the person adds to OpenCode's config after the first read shows on the next read", async () => {
    const t = setup(zen);
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices())!.models).toEqual(["opencode/big-pickle", "opencode/flint-40b-free"]);
    // The person adds their local provider to OpenCode's global config; OpenCode lists it from now on.
    writeFileSync(t.globalConfig, JSON.stringify({ plugins: ["@plannotator/opencode"], provider: { ollama: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://127.0.0.1:11434/v1" }, models: { "qwen2.5-coder:32b": {} } } } }));
    const later = new Date(Date.now() + 5_000);
    utimesSync(t.globalConfig, later, later);
    t.state([...zen, local]);
    expect((await t.host.available()).ok).toBe(true);
    // The old list is answered at once while the new one is read, then the new one.
    expect((await t.host.choices())!.models).toEqual(["opencode/big-pickle", "opencode/flint-40b-free"]);
    await until(async () => (await t.host.choices())!.models.includes("ollama/qwen2.5-coder:32b"));
    expect(t.reads()).toBe(2);
    // Nothing changed since: no read again.
    await t.host.choices();
    expect(t.reads()).toBe(2);
  });

  test("signing in to a provider (OpenCode's auth.json changes) shows on the next read; the file is only stat'ed, never read", async () => {
    const t = setup(zen);
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices())!.models).toHaveLength(2);
    const auth = join(t.home, ".local", "share", "opencode", "auth.json");
    mkdirSync(join(t.home, ".local", "share", "opencode"), { recursive: true });
    writeFileSync(auth, JSON.stringify({ ollama: { type: "api", key: "sk-not-real" } }));
    // Not readable: a read of it would fail; a stat still sees it.
    chmodSync(auth, 0o000);
    cleanup.push(() => chmodSync(auth, 0o600));
    t.state([...zen, local]);
    await until(async () => (await t.host.choices())!.models.includes("ollama/qwen2.5-coder:32b"));
    expect(t.reads()).toBe(2);
  });

  test("a config the person's login shell points OpenCode at (OPENCODE_CONFIG) counts, as it does for the session itself", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-opencode-config-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, "local-models.json");
    writeFileSync(file, JSON.stringify({ provider: { lmstudio: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://127.0.0.1:1234/v1" }, models: { "qwen/qwen3-coder-30b": {} } } } }));
    const t = setup(zen, { loginEnv: { OPENCODE_CONFIG: file } });
    expect((await t.host.available()).ok).toBe(true);
    // A login read already finished: the first read uses its kept names, never waiting on a shell run.
    expect((await t.host.choices())!.models).toContain("lmstudio/qwen/qwen3-coder-30b");
  });

  test("a key exported only in the shell rc reaches the list when a login read finished before OpenCode's first list read", async () => {
    const t = setup(zen, { loginEnv: { GATEWAY_KEY: "gw-not-real" } });
    expect((await t.host.available()).ok).toBe(true);
    // The first read: the kept names (no key), with one login read started behind it.
    expect((await t.host.choices())!.models).not.toContain("vercel/gw-model");
    // With the whole login env held, the lists are read once again, with the key.
    await until(async () => (await t.host.choices())!.models.includes("vercel/gw-model"));
    expect(t.reads()).toBe(2);
    expect(t.loginReads()).toBe(1);
    for (let n = 0; n < 3; n++) await t.host.choices();
    expect(t.reads()).toBe(2);
    expect(t.loginReads()).toBe(1);
  });

  test("a stand-in env from a shell that did not answer is never held as the login env; a later good login read is", async () => {
    const t = setup(zen, { loginEnv: { GATEWAY_KEY: "gw-not-real" }, loginFallback: true });
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices())!.models).not.toContain("vercel/gw-model");
    await until(async () => t.loginReads() === 1);
    await Bun.sleep(50);
    for (let n = 0; n < 3; n++) expect((await t.host.choices())!.models).not.toContain("vercel/gw-model");
    expect(t.reads()).toBe(1);
    // Within 5 minutes no other login read for the lists.
    expect(t.loginReads()).toBe(1);
    const standIn = { HOME: t.home, PATH: "/usr/bin:/bin", GATEWAY_KEY: "gw-not-real" };
    LOGIN_ENV_FALLBACKS.add(standIn);
    t.host.loginRead!(standIn);
    await t.host.choices();
    expect(t.reads()).toBe(1);
    // Any good login read the Inbox makes (Settings → Agents, another agent's start) reaches the host.
    t.host.loginRead!({ ...standIn });
    await until(async () => (await t.host.choices())!.models.includes("vercel/gw-model"));
    expect(t.reads()).toBe(2);
  });

  test("with no login read yet, the list read asks for one once, reads with it, and later reads reuse it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-opencode-config-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, "local-models.json");
    writeFileSync(file, JSON.stringify({ provider: { lmstudio: { models: { "qwen/qwen3-coder-30b": {} } } } }));
    const t = setup(zen, { loginEnv: { OPENCODE_CONFIG: file }, noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices())!.models).toContain("lmstudio/qwen/qwen3-coder-30b");
    writeFileSync(t.globalConfig, JSON.stringify({ plugins: ["@plannotator/opencode"], small_model: "opencode/big-pickle" }));
    const later = new Date(Date.now() + 5_000);
    utimesSync(t.globalConfig, later, later);
    t.state([...zen, local]);
    await until(async () => (await t.host.choices())!.models.includes("ollama/qwen2.5-coder:32b"));
    expect(t.reads()).toBe(2);
    expect(t.loginReads()).toBe(1);
  });

  test("the list read's env has no Plannotator name and no OpenCode server sign-in, from the login env or the Inbox's", async () => {
    const t = setup(zen, {
      ownEnv: { PLANNOTATOR_PORT: "19432", PLANNOTATOR_INBOX_TOOL: "1" },
      loginEnv: { PLANNOTATOR_DATA_DIR: "/somewhere", PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLANNOTATOR_INBOX_TOOL: "1", OPENCODE: "1", OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: "x", MY_GATEWAY_KEY: "k" },
      noShellRead: true,
    });
    expect((await t.host.available()).ok).toBe(true);
    expect(await t.host.choices()).not.toBeNull();
    const names = t.envNames();
    expect(names.filter((name) => name.startsWith("PLANNOTATOR_") || name === "OPENCODE")).toEqual([]);
    // The server's sign-in is its own, never the login env's.
    expect(t.serverPassword()).not.toBe("x");
    expect(t.serverPassword().length).toBeGreaterThan(20);
    // The login env's own names reach OpenCode, as they do the session.
    expect(names).toContain("MY_GATEWAY_KEY");
  });
});

describe("OpenCode's default model and why its list could not be read", () => {
  test("OpenCode's own default is read in the home folder, beside the lists; none is named when no folder is named", async () => {
    const t = setup([...zen, local], { defaultModel: { providerID: "opencode", id: "big-pickle" } });
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices())!.default_model).toBeUndefined();
    // The home folder (a scratch folder not made yet): OpenCode's own default, read beside the lists, in home.
    await until(async () => (await t.host.choices({ defaultIn: null }))!.default_model === "opencode/big-pickle");
    expect([...new Set(t.defaultReads())]).toEqual([t.home]);
    const none = setup([...zen, local]);
    expect((await none.host.available()).ok).toBe(true);
    await none.host.choices({ defaultIn: null });
    await until(async () => none.defaultReads().length === 1);
    await Bun.sleep(100);
    // OpenCode can't say: no name, and the list as it is.
    const plain = await none.host.choices({ defaultIn: null });
    expect(plain!.models).toHaveLength(3);
    expect(plain!.default_model).toBeUndefined();
  });

  test("a project's own opencode.json model names it, read as data: opencode2 never runs in the project", async () => {
    // A login read finished before the first list read: the list key stays the same from one read to the next.
    const t = setup([...zen, local], { defaultModel: { providerID: "opencode", id: "big-pickle" }, noShellRead: true });
    const harbor = t.project("harbor-api", { "opencode.json": JSON.stringify({ model: "ollama/qwen2.5-coder:32b" }) });
    const billing = t.project("billing-svc", { "opencode.json": JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp: {} }) });
    expect((await t.host.available()).ok).toBe(true);
    // At once: nothing to wait for.
    expect((await t.host.choices({ defaultIn: harbor }))!.default_model).toBe("ollama/qwen2.5-coder:32b");
    // A project that sets no model: OpenCode's own default, read in the home folder.
    await until(async () => (await t.host.choices({ defaultIn: billing }))!.default_model === "opencode/big-pickle");
    expect((await t.host.choices({ defaultIn: harbor }))!.default_model).toBe("ollama/qwen2.5-coder:32b");
    expect(t.defaultReads()).toEqual([t.home]);
    // Nothing ran in either project (nor below one).
    const ranIn = t.calls().map((call) => call.cwd);
    expect(ranIn.length).toBeGreaterThan(0);
    for (const cwd of ranIn) expect(cwd === harbor || cwd.startsWith(`${harbor}/`) || cwd === billing || cwd.startsWith(`${billing}/`)).toBe(false);
    // The list itself is read in the home folder, once.
    expect(t.reads()).toBe(1);
  });

  test("a folder inside a repo finds the nearest config up to the git root, never above it", async () => {
    const t = setup(zen, { defaultModel: { providerID: "opencode", id: "big-pickle" }, noShellRead: true });
    const repo = t.project("mono", { "opencode.json": JSON.stringify({ model: "anthropic/claude-sonnet-4-5" }), "packages/web/opencode.json": JSON.stringify({ model: "openai/gpt-5.5" }) });
    expect((await t.host.available()).ok).toBe(true);
    // Below the root, no config of its own: the root's.
    mkdirSync(join(repo, "packages", "api"), { recursive: true });
    expect((await t.host.choices({ defaultIn: join(repo, "packages", "api") }))!.default_model).toBe("anthropic/claude-sonnet-4-5");
    // Its own config: the nearest.
    expect((await t.host.choices({ defaultIn: join(repo, "packages", "web") }))!.default_model).toBe("openai/gpt-5.5");
    // A config above the git root is not the project's: OpenCode's own default.
    writeFileSync(join(t.home, "code", "opencode.json"), JSON.stringify({ model: "ollama/qwen2.5-coder:32b" }));
    const plain = t.project("plain-repo");
    await until(async () => (await t.host.choices({ defaultIn: plain }))!.default_model === "opencode/big-pickle");
  });

  test("opencode.jsonc with comments and trailing commas", async () => {
    const t = setup(zen, { noShellRead: true });
    const dir = t.project("harbor-api", { "opencode.jsonc": '// The team\'s model\n{\n  /* pinned */ "model": "ollama/qwen2.5-coder:32b", // local\n  "mcp": {},\n}\n' });
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices({ defaultIn: dir }))!.default_model).toBe("ollama/qwen2.5-coder:32b");
  });

  test("a config that is invalid, too big, a link out of the project, or whose model isn't plain names nothing (not even OpenCode's own default)", async () => {
    const t = setup(zen, { defaultModel: { providerID: "opencode", id: "big-pickle" }, noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    // OpenCode's own default is known, so a folder that falls back to it would name it.
    await until(async () => (await t.host.choices({ defaultIn: null }))!.default_model === "opencode/big-pickle");
    const secret = join(t.root, "outside.json");
    writeFileSync(secret, JSON.stringify({ model: "ollama/qwen2.5-coder:32b" }));
    const linked = t.project("linked");
    symlinkSync(secret, join(linked, "opencode.json"));
    const folders = {
      invalid: t.project("invalid", { "opencode.json": '{ "model": "ollama/qwen2.5-coder:32b" ' }),
      big: t.project("big", { "opencode.json": JSON.stringify({ model: "ollama/qwen2.5-coder:32b", pad: "x".repeat(300 * 1024) }) }),
      linked,
      notPlain: t.project("not-plain", { "opencode.json": JSON.stringify({ model: "{env:OPENCODE_MODEL}" }) }),
      noProvider: t.project("no-provider", { "opencode.json": JSON.stringify({ model: "big-pickle" }) }),
      agentModel: t.project("agent-model", { "opencode.json": JSON.stringify({ agent: { build: { model: "openai/gpt-5.5" } } }) }),
      bothDisagree: t.project("both", { "opencode.json": JSON.stringify({ model: "openai/gpt-5.5" }), "opencode.jsonc": JSON.stringify({ model: "ollama/qwen2.5-coder:32b" }) }),
      dotOpencode: t.project("dot", { ".opencode/opencode.json": JSON.stringify({ model: "openai/gpt-5.5" }) }),
    };
    for (const [why, dir] of Object.entries(folders)) {
      const choices = await t.host.choices({ defaultIn: dir });
      expect({ why, named: choices!.default_model }).toEqual({ why, named: undefined });
      expect(choices!.models).toHaveLength(2);
    }
  });

  test("a project outside home, or one not there, is not read", async () => {
    const t = setup(zen, { defaultModel: { providerID: "opencode", id: "big-pickle" }, noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    await until(async () => (await t.host.choices({ defaultIn: null }))!.default_model === "opencode/big-pickle");
    const outside = join(t.root, "elsewhere");
    mkdirSync(outside);
    writeFileSync(join(outside, "opencode.json"), JSON.stringify({ model: "ollama/qwen2.5-coder:32b" }));
    expect((await t.host.choices({ defaultIn: outside }))!.default_model).toBeUndefined();
    expect((await t.host.choices({ defaultIn: join(t.home, "code", "gone") }))!.default_model).toBeUndefined();
  });

  test("a project's config edited: the next read names the new model", async () => {
    const t = setup(zen, { defaultModel: { providerID: "opencode", id: "big-pickle" }, noShellRead: true });
    const dir = t.project("harbor-api", { "opencode.json": JSON.stringify({ model: "ollama/qwen2.5-coder:32b" }) });
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices({ defaultIn: dir }))!.default_model).toBe("ollama/qwen2.5-coder:32b");
    writeFileSync(join(dir, "opencode.json"), JSON.stringify({ model: "openai/gpt-5.5" }));
    expect((await t.host.choices({ defaultIn: dir }))!.default_model).toBe("openai/gpt-5.5");
    // Its model taken out: OpenCode's own default.
    writeFileSync(join(dir, "opencode.json"), JSON.stringify({}));
    await until(async () => (await t.host.choices({ defaultIn: dir }))!.default_model === "opencode/big-pickle");
  });

  test("a default read that fails names nothing, and is tried again after the list's wait", async () => {
    const t = setup(zen, { noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    await t.host.choices({ defaultIn: null });
    await until(async () => t.defaultReads().length === 1);
    await Bun.sleep(100);
    t.setDefault({ providerID: "opencode", id: "big-pickle" });
    // Within the wait (15 s): not read again, nothing named.
    expect((await t.host.choices({ defaultIn: null }))!.default_model).toBeUndefined();
    expect(t.defaultReads()).toHaveLength(1);
    // Past it: read again, and named.
    setSystemTime(new Date(Date.now() + 16_000));
    cleanup.push(() => setSystemTime());
    await until(async () => (await t.host.choices({ defaultIn: null }))!.default_model === "opencode/big-pickle");
    expect(t.defaultReads()).toHaveLength(2);
  });

  test("a slow default never holds the list past its short wait: the list answers without it, long before the default would", async () => {
    const t = setup(zen, { defaultModel: { providerID: "opencode", id: "big-pickle" } });
    expect((await t.host.available()).ok).toBe(true);
    t.mode("slowdefault");
    const started = Date.now();
    const choices = await t.host.choices({ defaultIn: null });
    // The default answers after 8 s; the list waits 1 s for it, after a start and plugin load of about 0.5 s here.
    // 6 s leaves a loaded CI runner room and still fails a list that waited for the default.
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(choices!.models).toHaveLength(2);
    expect(choices!.default_model).toBeUndefined();
  }, 20_000);

  test("a config change (a new list key) reads the default again", async () => {
    const t = setup(zen, { defaultModel: { providerID: "opencode", id: "big-pickle" }, noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    await until(async () => (await t.host.choices({ defaultIn: null }))!.default_model === "opencode/big-pickle");
    t.setDefault({ providerID: "opencode", id: "flint-40b-free" });
    // Unchanged config: the kept name.
    expect((await t.host.choices({ defaultIn: null }))!.default_model).toBe("opencode/big-pickle");
    writeFileSync(t.globalConfig, JSON.stringify({ plugins: ["@plannotator/opencode"], model: "opencode/flint-40b-free" }));
    const later = new Date(Date.now() + 5_000);
    utimesSync(t.globalConfig, later, later);
    await until(async () => (await t.host.choices({ defaultIn: null }))!.default_model === "opencode/flint-40b-free");
  });

  test("each way a list read fails says why as a code, never what OpenCode printed", async () => {
    for (const [mode, why] of [
      ["exit", "exit"],
      ["garbage", "unreadable"],
      ["nodata", "unreadable"],
    ] as const) {
      const t = setup(zen, { defaultModel: { providerID: "opencode", id: "big-pickle" } });
      expect((await t.host.available()).ok).toBe(true);
      t.mode(mode);
      const choices = await t.host.choices();
      expect({ mode, unread: choices!.unread }).toEqual({ mode, unread: why });
      expect(choices!.models).toEqual([]);
      expect(choices!.default_model).toBeUndefined();
      expect(JSON.stringify(choices)).not.toContain("secret");
      expect(JSON.stringify(choices)).not.toContain(t.root);
    }
  });

  test("a list read and found empty is told apart from one that could not be read", async () => {
    const t = setup(zen);
    expect((await t.host.available()).ok).toBe(true);
    t.mode("empty");
    expect((await t.host.choices())!.unread).toBe("empty");
  });

  test("a list read longer than its limit says so", async () => {
    const t = setup(zen, { listMs: 1_000 });
    expect((await t.host.available()).ok).toBe(true);
    t.mode("slow");
    expect((await t.host.choices())!.unread).toBe("timeout");
  }, 20_000);

  test("a list read that takes 6 seconds (OpenCode starting with the person's plugins) is read, not cut off", async () => {
    const t = setup([...zen, local]);
    expect((await t.host.available()).ok).toBe(true);
    t.mode("late");
    const choices = await t.host.choices();
    expect(choices!.unread).toBeUndefined();
    expect(choices!.models).toHaveLength(3);
  }, 20_000);

  test("the models and the default come from one OpenCode server in the home folder, which is gone once they are read", async () => {
    // A login read finished before the first list read: the list key stays the same, so the lists are read once.
    const t = setup([...zen, local], { defaultModel: { providerID: "opencode", id: "big-pickle" }, noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    await until(async () => (await t.host.choices({ defaultIn: null }))!.default_model === "opencode/big-pickle");
    expect((await t.host.choices({ defaultIn: null }))!.models).toHaveLength(3);
    const serves = t.serves();
    expect(serves.map((s) => s.cwd)).toEqual([t.home]);
    // Killed once read (the signal is sent before the read answers; the pid is gone as soon as it is reaped).
    await until(async () => !alive(serves[0]!.pid), 2_000);
    expect(liveAgentRunCount()).toBe(0);
  }, 20_000);

  test("an OpenCode that lists its models only once its plugins have loaded, as every real one does, still lists them", async () => {
    // A one-shot `--standalone api GET /api/model` answers before then: no model, every time.
    const t = setup([...zen, local], { noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    const choices = await t.host.choices();
    expect(choices!.unread).toBeUndefined();
    expect(choices!.models).toEqual(["opencode/big-pickle", "opencode/flint-40b-free", "ollama/qwen2.5-coder:32b"]);
  });

  test("an OpenCode with no model at all ends as no models within seconds, not at the read's 30 s limit", async () => {
    const t = setup([], { noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    const started = Date.now();
    expect((await t.host.choices())!.unread).toBe("empty");
    expect(Date.now() - started).toBeLessThan(5_000);
    await until(async () => !alive(t.serves()[0]!.pid), 2_000);
  });

  test("the Inbox closing during a list read ends OpenCode's server at once: no child left behind", async () => {
    const t = setup(zen, { noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    // Its server answers nothing for 8 s, so the read is still waiting when the Inbox closes.
    t.mode("slow");
    const reading = t.host.choices();
    const [server] = await until(async () => t.serves().length > 0).then(() => t.serves());
    expect(alive(server!.pid)).toBe(true);
    t.host.close();
    const closedAt = Date.now();
    expect((await reading)!.unread).toBe("timeout");
    await until(async () => !alive(server!.pid), 2_000);
    expect(Date.now() - closedAt).toBeLessThan(2_000);
    expect(liveAgentRunCount()).toBe(0);
  }, 20_000);

  test("the Inbox closing also stops a list read still waiting its turn: it starts no OpenCode server", async () => {
    const t = setup(zen, { noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    t.mode("slow");
    const first = t.host.choices();
    await until(async () => t.serves().length === 1);
    // A config change: the next list read is a new key's, queued behind the running one.
    t.changeConfig({ provider: { gateway: {} } });
    const queued = t.host.choices();
    await Bun.sleep(200);
    t.host.close();
    expect((await first)!.unread).toBe("timeout");
    expect((await queued)!.unread).toBe("timeout");
    await Bun.sleep(300);
    expect(t.serves()).toHaveLength(1);
    expect(liveAgentRunCount()).toBe(0);
  }, 20_000);

  test("two list reads asked together run one after the other: never two OpenCode servers at once", async () => {
    const t = setup(zen, { noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    const first = t.host.choices();
    await until(async () => t.serves().length === 1);
    t.changeConfig({ provider: { gateway: {} } });
    const second = t.host.choices();
    expect((await first)!.models).toHaveLength(2);
    await second;
    await until(async () => t.ended().length === 2);
    const [one, two] = t.serves();
    const oneEnded = t.ended().find((end) => end.pid === one!.pid);
    expect(oneEnded).toBeDefined();
    // The second server started only once the first had ended.
    expect(two!.at).toBeGreaterThanOrEqual(oneEnded!.at);
  }, 20_000);

  test("OpenCode's server is asked to end (SIGTERM) once read and ends by itself; one that ignores it is killed soon after", async () => {
    const t = setup(zen, { noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices())!.models).toHaveLength(2);
    const [polite] = t.serves();
    // It ended on the SIGTERM (its own handler ran), never killed first.
    expect(t.ended().map((end) => end.pid)).toEqual([polite!.pid]);
    const u = setup(zen, { noShellRead: true });
    expect((await u.host.available()).ok).toBe(true);
    u.mode("ignoreterm");
    expect((await u.host.choices())!.models).toHaveLength(2);
    const [stubborn] = u.serves();
    // The read answers once it is killed, OPENCODE_LIST_TERM_MS after the SIGTERM: gone as soon as it is reaped.
    await until(async () => !alive(stubborn!.pid), 1_000);
    expect(u.ended()).toEqual([]);
    expect(liveAgentRunCount()).toBe(0);
  }, 20_000);

  test("a list read aborted while its port is being found starts no server", async () => {
    const runs: string[][] = [];
    const e: AgentEnvironment = {
      platform: process.platform,
      homeDir: tmpdir(),
      env: {},
      which: () => null,
      run: async (argv) => {
        runs.push([...argv]);
        return { exitCode: 1, timedOut: false, stdout: "", stderr: "" };
      },
    };
    const stop = new AbortController();
    const reading = readOpenCodeListsOnServer(e, { bin: "opencode2", cwd: tmpdir(), env: {}, limitMs: 5_000, signal: stop.signal, outputCap: 1024 });
    // The read is at its first wait now: finding a free port.
    stop.abort();
    expect((await reading).models).toEqual({ failed: "timeout" });
    expect(runs).toEqual([]);
  });

  test("an opencode2 gone since it was found, or one that can't start, says so", async () => {
    const t = setup(zen);
    expect((await t.host.available()).ok).toBe(true);
    // Its interpreter is gone: the run can't start.
    writeFileSync(join(t.bin, "opencode2"), "#!/nonexistent/interpreter\n");
    expect((await t.host.choices())!.unread).toBe("not_started");
    const u = setup(zen);
    expect((await u.host.available()).ok).toBe(true);
    renameSync(join(u.bin, "opencode2"), join(u.bin, "opencode2-moved"));
    expect((await u.host.choices())!.unread).toBe("missing");
  });

  test("a failed read is answered with its reason, not read again within its wait", async () => {
    // A login read finished before the first list read: the key stays the same from one read to the next.
    const t = setup(zen, { noShellRead: true });
    expect((await t.host.available()).ok).toBe(true);
    t.mode("exit");
    expect((await t.host.choices())!.unread).toBe("exit");
    t.mode("good");
    // Within the wait after a failure (15 s): the same reason, no read again.
    expect((await t.host.choices())!.unread).toBe("exit");
    expect(t.reads()).toBe(1);
  });

  test("while a good list is served for a changed config, a failed read of the new config shows no reason: the list shows as it was", async () => {
    const t = setup(zen, { defaultModel: { providerID: "opencode", id: "big-pickle" } });
    expect((await t.host.available()).ok).toBe(true);
    expect((await t.host.choices())!.models).toHaveLength(2);
    t.mode("exit");
    writeFileSync(t.globalConfig, JSON.stringify({ plugins: ["@plannotator/opencode"], provider: { broken: {} } }));
    const later = new Date(Date.now() + 5_000);
    utimesSync(t.globalConfig, later, later);
    expect((await t.host.available()).ok).toBe(true);
    const served = await t.host.choices();
    expect(served!.unread).toBeUndefined();
    expect(served!.models).toHaveLength(2);
    await until(async () => t.reads() === 2);
    await Bun.sleep(100);
    const after = await t.host.choices();
    expect(after!.unread).toBeUndefined();
    expect(after!.models).toHaveLength(2);
  });

  test("the being-read lists are the host's own: empty, with Variant, and say they are being read", () => {
    const t = setup(zen);
    expect(t.host.choicesWhileReading).toEqual({ models: [], efforts: [], effort_word: "Variant", reading: true });
  });
});

describe("a failed turn's note says what OpenCode said", () => {
  test("a nested error ({ name, data: { message } }) reads its message, then message, then name; never [object Object]", () => {
    expect(openCodeErrorText({ name: "ProviderAuthError", data: { message: "No API key for ollama" } })).toBe("No API key for ollama");
    expect(openCodeErrorText({ name: "APIError", message: "Rate limited" })).toBe("Rate limited");
    expect(openCodeErrorText({ name: "UnknownError", data: {} })).toBe("UnknownError");
    expect(openCodeErrorText("connection refused")).toBe("connection refused");
    expect(openCodeErrorText(500)).toBe("500");
    expect(openCodeErrorText(false)).toBe("false");
    for (const error of [{ data: { message: { deep: true } } }, {}, null, undefined, Number.NaN]) expect(openCodeErrorText(error)).toBe("");
    const note = openCodeTurnErrorNote(openCodeErrorText({ name: "ProviderModelNotFoundError", data: { providerID: "ollama", modelID: "qwen" } }));
    expect(note).toContain("ProviderModelNotFoundError");
    expect(note).not.toContain("[object Object]");
  });

  test("the event's error comes first, then its message", () => {
    expect(openCodeFailedTurnText({ error: { name: "APIError", data: { message: "Bad gateway" } }, message: "turn failed" })).toBe("Bad gateway");
    expect(openCodeFailedTurnText({ error: {}, message: "turn failed" })).toBe("turn failed");
    expect(openCodeFailedTurnText({ message: "turn failed" })).toBe("turn failed");
    expect(openCodeFailedTurnText({})).toBe("");
  });
});

describe("a run's output", () => {
  test("a character split between two chunks of output is kept whole, never U+FFFD", async () => {
    const e = createAgentEnvironmentFor({ platform: process.platform, homeDir: tmpdir(), env: { PATH: "/usr/bin:/bin" } });
    // "€" is E2 82 AC: the first two bytes, a pause so they arrive as their own chunk, then the last.
    const script = "process.stdout.write(Buffer.from([0x61, 0xe2, 0x82])); setTimeout(() => process.stdout.write(Buffer.from([0xac, 0x62])), 150);";
    const ran = await e.run([process.execPath, "-e", script], { timeoutMs: 5_000 });
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout).toBe("a€b");
  });

  test("a run stopped with termFirstMs gets SIGTERM; one that ignores it is killed once that long has passed, not before", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-run-term-")));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const e = createAgentEnvironmentFor({ platform: process.platform, homeDir: dir, env: { PATH: "/usr/bin:/bin" } });
    const ready = join(dir, "ready");
    writeFileSync(join(dir, "stubborn.cjs"), `process.on("SIGTERM", () => {}); require("fs").writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setInterval(() => {}, 1000);`);
    const stop = new AbortController();
    const running = e.run([process.execPath, join(dir, "stubborn.cjs")], { timeoutMs: 20_000, signal: stop.signal, termFirstMs: 300 });
    await until(async () => existsSync(ready) && readFileSync(ready, "utf8").length > 0);
    const pid = Number(readFileSync(ready, "utf8"));
    const stoppedAt = Date.now();
    stop.abort();
    expect(await running).toMatchObject({ timedOut: true });
    const took = Date.now() - stoppedAt;
    expect(took).toBeGreaterThanOrEqual(250);
    expect(took).toBeLessThan(2_000);
    await until(async () => !alive(pid), 1_000);
  }, 20_000);

  test("stdout through a file: the run's answer, and the file is gone after it, a run cut off at its limit too; no file to be made, a pipe", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-run-file-")));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const e = createAgentEnvironmentFor({ platform: process.platform, homeDir: dir, env: { PATH: "/usr/bin:/bin" } });
    const said = await e.run([process.execPath, "-e", "process.stdout.write('listed'); process.exit(0)"], { timeoutMs: 5_000, stdoutFile: join(dir, "out.tmp") });
    expect(said).toMatchObject({ exitCode: 0, timedOut: false, stdout: "listed" });
    const cut = await e.run([process.execPath, "-e", "process.stdout.write('half'); setTimeout(() => {}, 10_000)"], { timeoutMs: 500, stdoutFile: join(dir, "slow.tmp") });
    expect(cut).toMatchObject({ timedOut: true, stdout: "" });
    expect(readdirSync(dir)).toEqual([]);
    const piped = await e.run([process.execPath, "-e", "process.stdout.write('piped')"], { timeoutMs: 5_000, stdoutFile: join(dir, "no-such-folder", "out.tmp") });
    expect(piped.stdout).toBe("piped");
  });
});
