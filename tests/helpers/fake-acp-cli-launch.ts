/**
 * One fake for each agent of the ACP table (packages/server/inbox-launch-acp-agents.ts): `kiro-cli`, `copilot`,
 * `devin` or `droid` in a scratch `bin/`, whose documented ACP command (`kiro-cli acp`, `copilot --acp --stdio`,
 * `devin acp`, `droid acp`) speaks the subset of the Agent Client Protocol a launch uses:
 * `initialize` (`agentInfo` with a version, `agentCapabilities.loadSession`), `session/new`, `session/load`,
 * `session/prompt` (answered when the turn ends), `session/cancel`. A turn whose text holds `APPROVE` sends a shell
 * command as a `tool_call` and then `session/request_permission`; one holding `SLOW` runs until cancelled. Every
 * start, call, answer and stop goes to `calls.jsonl`. The real CLIs are never run.
 *
 * Modelled on tests/helpers/fake-grok-launch.ts. Real signed-out runs (2026-12-19) gave Kiro's signed-out error, the
 * older CLIs' lines and Devin's shapes (signed out only at its first turn, `session/close`); the rest is INVENTED and
 * is switches in its state: signed out, a CLI without the ACP command, `loadSession`, and the version it names. MCP servers passed in `session/new` and
 * `session/load` are logged as an `mcp` event with only the entry's own env.
 *
 * Runs under Bun and node. POSIX only.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeAcpCli {
  bin: string;
  /** The argv its ACP server takes; anything else is an unknown command. */
  args: readonly string[];
  /** The env name the Inbox names the session by (logged when set). */
  sessionEnv: string;
  name: string;
  /** What a CLI without the ACP command prints (its real words). */
  tooOld: string;
  /** Signed out, where it refuses: `session/new` (Kiro's real shape) or the first `session/prompt` (Devin's). */
  signedOutAt: "new" | "prompt";
  /** Its signed-out error (Kiro's real words; the others invented). */
  signedOutMessage: string;
  /** It advertises `sessionCapabilities.close` and answers `session/close` (Devin's real shape). */
  closes?: boolean;
}

/** Each agent's command, as its maker documents it (packages/server/inbox-launch-acp-agents.ts). */
export const FAKE_ACP_CLIS = {
  kiro: {
    bin: "kiro-cli",
    args: ["acp"],
    sessionEnv: "PLANNOTATOR_KIRO_SESSION",
    name: "Kiro CLI",
    tooOld: "error: unrecognized subcommand 'acp'",
    signedOutAt: "new",
    signedOutMessage: "Authentication required. Not logged in. Set the KIRO_API_KEY environment variable or run `kiro-cli login` first. Then reconnect to start the Kiro session.",
  },
  copilot: { bin: "copilot", args: ["--acp", "--stdio"], sessionEnv: "PLANNOTATOR_COPILOT_SESSION", name: "GitHub Copilot CLI", tooOld: "error: unexpected argument '--acp' found", signedOutAt: "new", signedOutMessage: "Authentication required: sign in first" },
  devin: { bin: "devin", args: ["acp"], sessionEnv: "PLANNOTATOR_DEVIN_SESSION", name: "Devin Agent", tooOld: "error: unrecognized subcommand 'acp'", signedOutAt: "prompt", signedOutMessage: "Authentication required: log in first", closes: true },
  droid: { bin: "droid", args: ["acp"], sessionEnv: "PLANNOTATOR_DROID_SESSION", name: "Droid", tooOld: "droid requires a terminal for interactive mode. Use droid exec for non-interactive use.", signedOutAt: "new", signedOutMessage: "Authentication required: sign in first" },
} as const satisfies Record<string, FakeAcpCli>;

export interface FakeAcpCliLaunchState {
  /** `agentInfo.version` (default "9999.0.0"). */
  version?: string;
  /** `session/new` answers -32000, about signing in. */
  signedOut?: boolean;
  /** A CLI without the ACP command: an unknown-command line and exit 2. */
  noAgent?: boolean;
  /** `initialize` does not advertise `loadSession`. */
  noLoad?: boolean;
  /** How long a turn runs (ms). */
  turnMs?: number;
}

export type FakeAcpCliLaunchCall =
  | { event: "exec"; pid: number; argv: string[] }
  | { event: "mcp"; pid: number; name: string; command: string; args: string[]; env: Record<string, string> }
  | { event: "start"; pid: number; cwd: string; argv: string[]; env: Record<string, string> }
  | { event: "call"; pid: number; method: string; params: Record<string, any> }
  | { event: "answer"; pid: number; method: string | null; result: unknown }
  | { event: "stop"; pid: number; why: string };

const SCRIPT = String.raw`
const fs = require("fs");
const path = require("path");
const dir = __dirname;
const log = (line) => fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ pid: process.pid, ...line }) + "\n");
const state = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
const cli = JSON.parse(fs.readFileSync(path.join(dir, "cli.json"), "utf8"));
const args = process.argv.slice(2);
log({ event: "exec", argv: args });
if (JSON.stringify(args) !== JSON.stringify(cli.args) || state().noAgent) { process.stderr.write(cli.tooOld + "\n"); process.exit(2); }
const env = {};
for (const name of ["HOME", "LOGIN_ONLY", "PLANNOTATOR_PORT", "PLANNOTATOR_DATA_DIR", cli.sessionEnv, "PLANNOTATOR_GROK_SESSION", "MUSE_SESSION_ID", "T3CODE_THREAD_ID", "QWEN_CODE_SESSION_ID"]) if (process.env[name] !== undefined) env[name] = process.env[name];
let started = false;
const logStart = () => { if (!started) { started = true; log({ event: "start", cwd: process.cwd(), argv: args, env }); } };
let stopped = false;
const stop = (why) => { if (stopped) return; stopped = true; if (started) log({ event: "stop", why }); process.exit(0); };
process.on("SIGTERM", () => stop("SIGTERM"));
process.stdin.on("end", () => stop("stdin"));
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
let session = null;
let active = null;
const asked = new Map();
let nextAsk = 0;
const ask = (method, params) => new Promise((resolve) => { const id = nextAsk++; asked.set(id, { method, resolve }); send({ id, method, params }); });
const update = (u) => send({ method: "session/update", params: { sessionId: session, update: u } });
const textOf = (prompt) => (prompt || []).map((p) => p.text || "").join("");
function runMcp(passed) {
  for (const e of passed || []) log({ event: "mcp", name: e.name, command: e.command, args: e.args || [], env: Object.fromEntries((e.env || []).map((v) => [v.name, v.value])) });
}
function finish(turn, result) {
  if (active !== turn) return;
  clearTimeout(turn.timer);
  active = null;
  send({ id: turn.rpcId, result });
}
async function permission(turn, toolCall) {
  update({ sessionUpdate: "tool_call", status: "pending", ...toolCall });
  const result = await ask("session/request_permission", { sessionId: session, toolCall: { toolCallId: toolCall.toolCallId }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
  update({ sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: result && result.outcome && result.outcome.optionId === "allow" ? "completed" : "failed" });
}
async function runTurn(turn) {
  active = turn;
  const s = state();
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "On it." } });
  if (turn.text.includes("APPROVE")) await permission(turn, { toolCallId: "call-" + hex(8), title: "touch approved.txt", kind: "execute", rawInput: { command: "touch approved.txt" } });
  if (turn.cancelled) return finish(turn, { stopReason: "cancelled" });
  const ms = turn.text.includes("SLOW") ? 600000 : (s.turnMs ?? 200);
  turn.timer = setTimeout(() => finish(turn, { stopReason: "end_turn" }), ms);
}
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
function handle(msg) {
  if (msg.method === undefined && msg.id !== undefined) {
    const pending = asked.get(msg.id);
    if (pending) { asked.delete(msg.id); log({ event: "answer", method: pending.method, result: msg.result ?? { error: msg.error } }); pending.resolve(msg.result); }
    else log({ event: "answer", method: null, result: msg.result ?? { error: msg.error } });
    return;
  }
  if (msg.method !== "initialize") logStart();
  log({ event: "call", method: msg.method, params: msg.params ?? {} });
  const now = state();
  const p = msg.params || {};
  if (msg.method === "session/cancel") {
    if (active) { active.cancelled = true; if (asked.size === 0) finish(active, { stopReason: "cancelled" }); }
    return;
  }
  if (msg.id === undefined) return;
  const reply = (result) => send({ id: msg.id, result });
  const fail = (message, code) => send({ id: msg.id, error: { code: code ?? -32603, message } });
  switch (msg.method) {
    case "initialize":
      return reply({ protocolVersion: 1, agentCapabilities: { ...(now.noLoad ? {} : { loadSession: true }), ...(cli.closes ? { sessionCapabilities: { close: {} } } : {}) }, agentInfo: { name: cli.name, version: now.version ?? "9999.0.0" } });
    case "session/close":
      return reply({});
    case "session/new":
      if (now.signedOut && cli.signedOutAt === "new") return fail(cli.signedOutMessage, -32000);
      session = hex(8) + "-" + hex(4) + "-4" + hex(3) + "-a" + hex(3) + "-" + hex(12);
      runMcp(p.mcpServers);
      return reply({ sessionId: session });
    case "session/load":
      session = p.sessionId;
      runMcp(p.mcpServers);
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "(history)" } });
      return reply({});
    case "session/prompt":
      if (active) return fail("a prompt is already running");
      if (now.signedOut && cli.signedOutAt === "prompt") return fail(cli.signedOutMessage, -32000);
      return void runTurn({ rpcId: msg.id, text: textOf(p.prompt), cancelled: false });
    default: return fail("Method not found: " + msg.method, -32601);
  }
}
`;

export function installFakeAcpCliLaunch(root: string, cli: FakeAcpCli, state: FakeAcpCliLaunchState = {}) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  // Launch's lookup skips a world-writable folder (packages/shared/cli-lookup.ts), whatever the umask.
  chmodSync(bin, 0o755);
  const file = (name: string) => join(bin, name);
  const set = (next: FakeAcpCliLaunchState) => writeFileSync(file("state.json"), JSON.stringify(next));
  set(state);
  writeFileSync(file("cli.json"), JSON.stringify(cli));
  writeFileSync(file("fake-acp-cli-launch.cjs"), SCRIPT);
  writeFileSync(file(cli.bin), `#!/bin/sh\nexec "${process.execPath}" "${file("fake-acp-cli-launch.cjs")}" "$@"\n`);
  chmodSync(file(cli.bin), 0o755);
  const calls = (): FakeAcpCliLaunchCall[] =>
    existsSync(file("calls.jsonl"))
      ? readFileSync(file("calls.jsonl"), "utf8")
          .split("\n")
          // A line is whole only once its newline is written.
          .slice(0, -1)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeAcpCliLaunchCall)
      : [];
  const rpc = (method?: string) => calls().flatMap((call) => (call.event === "call" && (!method || call.method === method) ? [{ pid: call.pid, method: call.method, params: call.params }] : []));
  const only = <E extends FakeAcpCliLaunchCall["event"]>(event: E) => calls().filter((call): call is Extract<FakeAcpCliLaunchCall, { event: E }> => call.event === event);
  return {
    bin,
    set,
    calls,
    rpc,
    starts: () => only("start"),
    execs: () => only("exec"),
    answers: () => only("answer"),
    mcp: () => only("mcp"),
    promptTexts: () => rpc("session/prompt").map((call) => (call.params.prompt ?? []).map((p: { text?: string }) => p.text ?? "").join("")),
    alive: (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
  };
}
