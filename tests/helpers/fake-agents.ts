/**
 * Fake agent CLIs for the Inbox's agent connections (packages/server/
 * inbox-agents.ts). A test makes a scratch root with a `home/` and a `bin/`
 * of fakes, and runs everything with HOME, XDG_CONFIG_HOME, CODEX_HOME,
 * CLAUDE_CONFIG_DIR, PI_CODING_AGENT_DIR and OPENCODE_CONFIG_DIR pointing
 * inside it and PATH = that `bin/` plus /usr/bin and /bin without any agent or
 * editor CLI (agentFreeSystemBin). The real agent CLIs are never run and the
 * real home is never touched.
 *
 * Each fake records its argv (one JSON line per call in `calls.log`) and
 * does what its real CLI's `mcp add` / `mcp remove` does to its config file,
 * so a read after the add finds the entry. `FAKE_AGENT_FAIL=codex,gemini`
 * makes those exit 3 with a message; `FAKE_AGENT_HANG=amp` makes its `mcp`
 * call hang, `FAKE_AGENT_HANG_VERSION=amp` its `--version`;
 * `FAKE_AGENT_GRANDCHILD=codex` leaves a 30 s grandchild holding its output.
 *
 * Every fake process writes its pid under `pids/`. `remove()` proves none is
 * still running: one that is (a hung CLI the code under test left behind) is
 * killed, and `remove()` throws, failing the test. Only pids a fake wrote,
 * whose command line is still this root's fake script, are ever signalled.
 *
 * Node-safe (the Playwright specs run it under node): the fakes run on this
 * process's own runtime (`process.execPath`).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_CLIS } from "../e2e/agent-cli-stubs";

export const FAKE_AGENT_BINS = ["codex", "gemini", "qwen", "devin", "amp", "cline", "pi", "opencode", "dsh", "openclaw", "hermes", "cursor-agent", "kiro-cli", "muse", "omp", "code"] as const;
export type FakeAgentBin = (typeof FAKE_AGENT_BINS)[number];

/**
 * Agent and editor CLIs the Inbox looks up on PATH (the e2e stubs' list, which a guard keeps whole): never
 * resolvable from a test's PATH unless the test installs the fake. A package manager can put the real one in /usr/bin (VS Code's .deb and .rpm install /usr/bin/code).
 */
export const HIDDEN_HOST_CLIS: readonly string[] = [...new Set<string>([...AGENT_CLIS, ...FAKE_AGENT_BINS, "windsurf", "code-insiders", "codium"])];

/**
 * A folder of links to everything in /usr/bin and /bin (`from`) except HIDDEN_HOST_CLIS, made under `root`: a
 * test's PATH has the system's tools (sh, ps, git, openssl, …) but never a real agent CLI.
 */
export function agentFreeSystemBin(root: string, from: readonly string[] = ["/usr/bin", "/bin"]): string {
  const dir = join(root, "system-bin");
  mkdirSync(dir, { recursive: true });
  const hidden = new Set(HIDDEN_HOST_CLIS);
  const seen = new Set<string>();
  for (const system of from) {
    let names: string[] = [];
    try {
      names = readdirSync(system);
    } catch {
      continue;
    }
    for (const name of names) {
      if (hidden.has(name) || seen.has(name)) continue;
      seen.add(name);
      symlinkSync(join(system, name), join(dir, name));
    }
  }
  return dir;
}

let sharedSystemBin: string | null = null;

/** agentFreeSystemBin of the real /usr/bin and /bin, built once per test process and removed when it exits. */
export function fakeSystemBin(): string {
  if (sharedSystemBin && existsSync(sharedSystemBin)) return sharedSystemBin;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-system-bin-")));
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  sharedSystemBin = agentFreeSystemBin(root);
  return sharedSystemBin;
}

export interface FakeAgents {
  root: string;
  home: string;
  bin: string;
  /** The system's tools without any agent or editor CLI (agentFreeSystemBin): for a test that builds its own PATH. */
  systemBin: string;
  log: string;
  /** The environment every process of the test runs with. */
  env: Record<string, string>;
  /** Put these fakes on PATH (the others are absent: the agent is not installed). */
  install(...bins: FakeAgentBin[]): void;
  /** Every recorded call: `{ name, args }`. */
  calls(): { name: string; args: string[] }[];
  /** The fake processes still running (zombies count as gone): `{ pid, name, args }`. */
  live(): { pid: number; name: string; args: string[] }[];
  /** Kill every fake process still running (only this root's); returns what was running. */
  stopAll(): { pid: number; name: string; args: string[] }[];
  /**
   * Waits briefly for the fakes to end, kills any still running, removes the
   * root, and throws when one had to be killed: nothing may outlive a test.
   */
  remove(): void;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const FAKE = String.raw`
const fs = require("fs");
const path = require("path");
const name = process.argv[2];
const args = process.argv.slice(3);
// Every fake process (and its grandchild) leaves its pid, so the test can prove none outlives it.
if (process.env.FAKE_AGENT_PIDS) fs.writeFileSync(path.join(process.env.FAKE_AGENT_PIDS, String(process.pid)), JSON.stringify({ name, args }) + "\n");
const list = (v) => (v || "").split(",").filter(Boolean);
// Each real CLI's --version line.
const versionOf = { codex: "codex-cli 0.160.0", gemini: "0.43.0", qwen: "0.26.2", devin: "devin 3000.15.14 (4723f912)", amp: "0.0.1781669741-g230fdd (released 2026-06-17)", pi: "0.99.1", code: "1.106.2\n1e3c50d64110be466c0b4a45222e81d2c9352888\narm64" };
// The grandchild: a daemon an agent CLI leaves behind, holding the output it inherited.
if (args[0] === "--fake-grandchild") setTimeout(() => {}, 30000);
else start();
function start() {
  // FAKE_AGENT_CWD_LOG: every run (--version too) with the folder it ran in.
  if (process.env.FAKE_AGENT_CWD_LOG) fs.appendFileSync(process.env.FAKE_AGENT_CWD_LOG, JSON.stringify({ name, args, cwd: process.cwd() }) + "\n");
  // Each real CLI's --version line (FAKE_<NAME>_VERSION overrides it), answered before anything is recorded.
  if (args[0] === "--version") {
    if (list(process.env.FAKE_AGENT_HANG_VERSION).includes(name)) {
      setInterval(() => {}, 1000);
      return;
    }
    const override = process.env["FAKE_" + name.toUpperCase().replace(/-/g, "_") + "_VERSION"];
    process.stdout.write((override !== undefined ? override : versionOf[name] || "1.0.0") + "\n");
    process.exit(0);
  }
  fs.appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify({ name, args }) + "\n");
  if (list(process.env.FAKE_AGENT_HANG).includes(name)) setInterval(() => {}, 1000);
  else main();
}
function main() {
  // A grandchild that keeps our stdout open after we exit (a daemon an agent CLI leaves behind).
  if (list(process.env.FAKE_AGENT_GRANDCHILD).includes(name)) {
    require("child_process").spawn(process.execPath, [__filename, name, "--fake-grandchild"], { stdio: "inherit" }).unref();
  }
  // FAKE_AGENT_FAIL_FILE: the same list read from a file, so a test can fix the failure between runs.
  const failFile = process.env.FAKE_AGENT_FAIL_FILE;
  const failing = list(process.env.FAKE_AGENT_FAIL).concat(failFile && fs.existsSync(failFile) ? list(fs.readFileSync(failFile, "utf8").trim()) : []);
  if (failing.includes(name)) {
    process.stderr.write("boom: " + name + " could not write its config (permission denied)\n");
    process.exit(3);
  }
  // The fake runs only with HOME set to the test's scratch home (createFakeAgents().env).
  const fakeHome = process.env["HOME"];
  const xdg = process.env.XDG_CONFIG_HOME || path.join(fakeHome, ".config");
  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
  const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n"); };
  const jsonAgent = (file, key, nameAt, commandAt) => {
    const sub = args[1];
    const config = readJson(file);
    config[key] = config[key] || {};
    if (sub === "add") {
      const server = args[nameAt];
      const words = args.slice(commandAt).filter((w) => w !== "--");
      config[key][server] = { command: words[0], args: words.slice(1) };
      writeJson(file, config);
    } else if (sub === "remove") {
      delete config[key][args[args.length - 1]];
      writeJson(file, config);
    }
  };
  // codex queue (the Codex wake): a thread listed in FAKE_CODEX_UNKNOWN_FILE is one Codex does not have
  // (exit 1, as 0.160 says it); FAKE_CODEX_QUEUE_FAIL_FILE holding "1" makes every queue fail another way.
  if (name === "codex" && args[0] === "queue") {
    const thread = (args.find((a) => a.startsWith("--thread=")) || "").slice("--thread=".length);
    const read = (file) => (file && fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "");
    let code = 0;
    if (read(process.env.FAKE_CODEX_QUEUE_FAIL_FILE) === "1") {
      process.stderr.write("Error: database is locked\n");
      code = 1;
    } else if (list(read(process.env.FAKE_CODEX_UNKNOWN_FILE)).includes(thread)) {
      process.stderr.write("Error: failed to queue session message: thread/queue/add failed: failed to read thread: invalid thread-store request: no rollout found for thread id " + thread + " (code -32603)\n");
      code = 1;
    }
    // FAKE_CODEX_QUEUE_DELAY_MS: the call takes that long (a thread's turn can start before it returns).
    const delay = Number(process.env.FAKE_CODEX_QUEUE_DELAY_MS || 0);
    if (delay > 0) setTimeout(() => process.exit(code), delay);
    else process.exit(code);
    return;
  }
  // qwen sessions controllers add|list|remove (Qwen's trusted senders): kept in $QWEN_HOME/peer-controllers.json as Qwen
  // does, with the token itself (Qwen keeps a hash) so a test can tell which token is still good.
  // FAKE_QWEN_CONTROLLERS_FAIL=1 makes every call fail as a write error does.
  // FAKE_QWEN_LIST_OUTPUT: what "list --json" prints instead (a shape a future Qwen might print).
  // FAKE_QWEN_CONTROLLERS_SEE: files (path-delimiter separated) each call copies to <file>.<add|list|remove>.seen as it
  // runs: what was on disk while Qwen was asked.
  if (name === "qwen" && args[0] === "sessions" && args[1] === "controllers") {
    const home = process.env.QWEN_HOME ? path.resolve(process.env.QWEN_HOME) : path.join(fakeHome, ".qwen");
    const file = path.join(home, "peer-controllers.json");
    const registry = readJson(file);
    const grants = Array.isArray(registry.controllers) ? registry.controllers : [];
    if (process.env.FAKE_QWEN_CONTROLLERS_FAIL === "1") {
      process.stderr.write("Error: could not write " + file + ": EACCES: permission denied\n");
      process.exit(1);
    }
    const save = () => writeJson(file, { schemaVersion: 1, controllers: grants });
    for (const seen of (process.env.FAKE_QWEN_CONTROLLERS_SEE || "").split(path.delimiter).filter(Boolean)) {
      try { fs.copyFileSync(seen, seen + "." + args[2] + ".seen"); } catch {}
    }
    if (args[2] === "add") {
      const label = args[args.indexOf("--label") + 1] || "";
      if (grants.some((g) => g.label.toLowerCase() === label.toLowerCase())) {
        process.stderr.write("Error: A controller called \"" + label + "\" already exists. Labels are how you tell them apart when revoking, so pick another.\n");
        process.exit(1);
      }
      const crypto = require("crypto");
      const grant = { id: "c_" + crypto.randomBytes(4).toString("hex"), label, token: "qpc_" + crypto.randomBytes(32).toString("hex"), createdAt: Date.now() };
      grants.push(grant);
      save();
      process.stdout.write(JSON.stringify(grant) + "\n");
    } else if (args[2] === "list") {
      if (process.env.FAKE_QWEN_LIST_OUTPUT !== undefined) process.stdout.write(process.env.FAKE_QWEN_LIST_OUTPUT);
      else for (const g of grants) process.stdout.write(JSON.stringify({ id: g.id, label: g.label, createdAt: g.createdAt }) + "\n");
    } else if (args[2] === "remove") {
      const at = grants.findIndex((g) => g.id === args[3]);
      if (at < 0) {
        process.stderr.write("Error: no controller has the id \"" + args[3] + "\". Run \"qwen sessions controllers list\" to see them.\n");
        process.exit(1);
      }
      grants.splice(at, 1);
      save();
      process.stdout.write("Removed controller.\n");
    }
    process.exit(0);
  }
  // omp plugin install|upgrade|uninstall <npm name> (Oh My Pi): kept in ~/.omp/plugins as OMP does (bun writes
  // "^<version>" for a bare name, the exact version for "name@1.2.3"), the package under node_modules, at
  // FAKE_OMP_LATEST (default 9.9.9), saying the OMP default feature unless FAKE_OMP_FEATURE=0 (an older release).
  // FAKE_OMP_DELAY_MS: each call takes that long first (a slow download).
  if (name === "omp" && args[0] === "plugin" && ["install", "upgrade", "uninstall"].includes(args[1])) {
    const finish = () => {
      const spec = args[2] || "";
      const at = spec.lastIndexOf("@");
      const pkg = at > 0 ? spec.slice(0, at) : spec;
      const version = at > 0 ? spec.slice(at + 1) : process.env.FAKE_OMP_LATEST || "9.9.9";
      const dir = path.join(fakeHome, ".omp", "plugins");
      const manifest = readJson(path.join(dir, "package.json"));
      manifest.dependencies = Object.assign({}, manifest.dependencies);
      if (args[1] === "uninstall") {
        delete manifest.dependencies[pkg];
        writeJson(path.join(dir, "package.json"), manifest);
        fs.rmSync(path.join(dir, "node_modules", ...pkg.split("/")), { recursive: true, force: true });
        process.stdout.write("Uninstalled " + pkg + "\n");
        process.exit(0);
      }
      manifest.dependencies[pkg] = at > 0 ? version : "^" + version;
      writeJson(path.join(dir, "package.json"), manifest);
      const features = process.env.FAKE_OMP_FEATURE === "0" ? {} : { plannotator: { features: ["omp-inbox-tool-default"] } };
      writeJson(path.join(dir, "node_modules", ...pkg.split("/"), "package.json"), Object.assign({ name: pkg, version }, features));
      process.stdout.write((args[1] === "install" ? "Installed " : "Upgraded ") + pkg + "@" + version + "\n");
      process.exit(0);
    };
    const delay = Number(process.env.FAKE_OMP_DELAY_MS || 0);
    if (delay > 0) setTimeout(finish, delay);
    else finish();
    return;
  }
  // code --add-mcp '<json>' (VS Code): the server, without its name, under "servers" in the default profile's
  // mcp.json, in VS Code's user data folder as VS Code finds it (VSCODE_PORTABLE, VSCODE_APPDATA, the platform's own).
  if (name === "code" && args[0] === "--add-mcp") {
    const portable = process.env.VSCODE_PORTABLE;
    const appData = process.env.VSCODE_APPDATA || (process.platform === "darwin" ? path.join(fakeHome, "Library", "Application Support") : process.platform === "win32" ? process.env.APPDATA : xdg);
    const file = portable ? path.join(portable, "user-data", "User", "mcp.json") : path.join(appData, "Code", "User", "mcp.json");
    const { name: server, ...entry } = JSON.parse(args[1]);
    const config = readJson(file);
    config.servers = Object.assign({}, config.servers, { [server]: entry });
    if (!config.inputs) config.inputs = [];
    writeJson(file, config);
    process.stdout.write("Added MCP servers: " + server + "\n");
    process.exit(0);
  }
  if (args[0] !== "mcp") process.exit(0);
  switch (name) {
    case "codex": {
      const file = path.join(process.env.CODEX_HOME || path.join(fakeHome, ".codex"), "config.toml");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      if (args[1] === "add") {
        const words = args.slice(args.indexOf("--") + 1);
        const table = "[mcp_servers." + args[2] + "]\ncommand = " + JSON.stringify(words[0]) + "\nargs = " + JSON.stringify(words.slice(1)) + "\n";
        fs.writeFileSync(file, (text && !text.endsWith("\n") ? text + "\n" : text) + (text ? "\n" : "") + table);
      } else if (args[1] === "remove") {
        const lines = text.split("\n");
        const out = [];
        let skipping = false;
        for (const line of lines) {
          if (/^\[/.test(line)) skipping = line.trim() === "[mcp_servers." + args[2] + "]";
          if (!skipping) out.push(line);
        }
        fs.writeFileSync(file, out.join("\n"));
      }
      break;
    }
    case "gemini":
      jsonAgent(path.join(fakeHome, ".gemini", "settings.json"), "mcpServers", 4, 5);
      break;
    case "qwen": {
      // As Qwen Code 0.26 does: it writes back every server as it resolved them, $VAR and \${VAR} filled in from
      // its environment (so Plannotator never runs it on settings.json), and logs a failed write and exits 0.
      const home = process.env.QWEN_HOME ? path.resolve(process.env.QWEN_HOME) : path.join(fakeHome, ".qwen");
      const file = path.join(home, "settings.json");
      const config = readJson(file);
      const resolve = (v) =>
        typeof v === "string"
          ? v.replace(/\$\{(\w+)\}|\$(\w+)/g, (m, a, b) => process.env[a || b] ?? m)
          : Array.isArray(v) ? v.map(resolve) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)])) : v;
      const servers = resolve(config.mcpServers || {});
      if (args[1] === "add") {
        const words = args.slice(5);
        servers[args[4]] = { command: words[0], args: words.slice(1) };
      } else if (args[1] === "remove") delete servers[args[args.length - 1]];
      config.mcpServers = servers;
      try {
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
      } catch (error) {
        process.stderr.write("Error saving user settings file: " + error.message + "\n");
      }
      break;
    }
    case "devin": {
      // Devin CLI 3000.3 and later keeps MCP servers in mcp_config.json and, on startup, moves any mcpServers
      // left in config.json there; older ones keep them in config.json (FAKE_DEVIN_VERSION picks which).
      const dir = path.join(xdg, "devin");
      const version = (process.env.FAKE_DEVIN_VERSION || versionOf.devin).match(/(\d+)\.(\d+)/);
      const dedicated = !!version && (Number(version[1]) > 3000 || (Number(version[1]) === 3000 && Number(version[2]) >= 3));
      if (!dedicated) {
        jsonAgent(path.join(dir, "config.json"), "mcpServers", 4, 5);
        break;
      }
      const main = readJson(path.join(dir, "config.json"));
      if (main.mcpServers) {
        const moved = readJson(path.join(dir, "mcp_config.json"));
        moved.mcpServers = Object.assign({}, main.mcpServers, moved.mcpServers);
        delete main.mcpServers;
        writeJson(path.join(dir, "mcp_config.json"), moved);
        writeJson(path.join(dir, "config.json"), main);
      }
      jsonAgent(path.join(dir, "mcp_config.json"), "mcpServers", 4, 5);
      break;
    }
    case "amp":
      jsonAgent(path.join(xdg, "amp", "settings.json"), "amp.mcpServers", 2, 3);
      break;
    case "pi":
      jsonAgent(path.join(process.env.PI_CODING_AGENT_DIR || path.join(fakeHome, ".pi", "agent"), "mcp.json"), "mcpServers", 2, 3);
      break;
    default:
      break;
  }
}
`;

/** A scratch root with a home and an empty bin of fakes. */
export function createFakeAgents(prefix = "plannotator-agents-"): FakeAgents {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const log = join(root, "calls.log");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(log, "");
  const pids = join(root, "pids");
  mkdirSync(pids, { recursive: true });
  const script = join(root, "fake-agent.js");
  writeFileSync(script, FAKE);
  const systemBin = fakeSystemBin();
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
    OPENCODE_CONFIG_DIR: join(home, ".config", "opencode"),
    PATH: `${bin}:${systemBin}`,
    TMPDIR: tmpdir(),
    FAKE_AGENT_LOG: log,
    FAKE_AGENT_PIDS: pids,
    // A plannotator run with this env counts its scratch data dir as turned on (packages/shared/inbox/turned-on.ts).
    PLANNOTATOR_TEST_INBOX_ON: "1",
  };
  return {
    root,
    home,
    bin,
    systemBin,
    log,
    env,
    install(...bins) {
      for (const name of bins) {
        const file = join(bin, name);
        writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${script}' '${name}' "$@"\n`);
        chmodSync(file, 0o755);
      }
    },
    calls() {
      if (!existsSync(log)) return [];
      return readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { name: string; args: string[] });
    },
    live() {
      const found: { pid: number; name: string; args: string[] }[] = [];
      if (!existsSync(pids)) return found;
      for (const entry of readdirSync(pids)) {
        const pid = Number(entry);
        if (!Number.isInteger(pid) || pid <= 1) continue;
        const ps = spawnSync("ps", ["-o", "stat=,command=", "-p", String(pid)], { encoding: "utf8" });
        const line = (ps.stdout ?? "").trim();
        if (ps.status !== 0 || !line) continue;
        const [stat = "", ...command] = line.split(/\s+/);
        // A zombie has ended (its parent has not reaped it yet); a reused pid is not ours.
        if (stat.startsWith("Z") || !command.join(" ").includes(script)) continue;
        let call = { name: "?", args: [] as string[] };
        try {
          call = JSON.parse(readFileSync(join(pids, entry), "utf8")) as typeof call;
        } catch {
          // Written as it started; the pid alone is enough.
        }
        found.push({ pid, ...call });
      }
      return found;
    },
    stopAll() {
      const running = this.live();
      for (const { pid } of running) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Ended meanwhile.
        }
      }
      for (let waited = 0; waited < 2000 && this.live().length > 0; waited += 50) sleepSync(50);
      return running;
    },
    remove() {
      // A run the code under test stopped is gone at once; give a SIGKILL in flight a moment.
      for (let waited = 0; waited < 1500 && this.live().length > 0; waited += 50) sleepSync(50);
      const survivors = this.stopAll();
      rmSync(root, { recursive: true, force: true });
      if (survivors.length > 0) {
        const named = survivors.map((s) => `${s.pid} (${s.name} ${s.args.join(" ")})`).join(", ");
        throw new Error(`fake agent processes outlived the test and were killed: ${named}`);
      }
    },
  };
}
