/**
 * A fake `muse` for launch (packages/server/inbox-launch-muse.ts): a scratch `bin/muse` whose `acp` subcommand speaks
 * the subset of the Agent Client Protocol a launch uses: `initialize` (agentInfo "Muse Code"), `session/new`,
 * `session/load`, `session/prompt` (answered when the turn ends; a second prompt during a turn is refused),
 * `session/cancel`. A turn whose text holds `APPROVE` sends a shell command as a `tool_call` and then
 * `session/request_permission` (Allow / Deny), waiting for the answer; one holding `SLOW` runs until cancelled.
 * Every start, call, answer and stop goes to `calls.jsonl`. The real `muse` is never run.
 *
 * Meta's docs were read; no real `muse acp` was. Every shape here is INVENTED to model what inbox-launch-muse.ts
 * assumes, and is a switch in its state: the signed-out error (-32000 "Authentication required: sign in to Muse or set
 * META_API_KEY"), the untrusted folder's error, ACP switched off (a stderr line, exit 1, before `initialize`), a Muse
 * with no `acp` (an unknown-command line, exit 2), the version `initialize` names, and the command's input shape.
 *
 * MCP servers: each `session/new` and `session/load` that succeeds "starts" the servers passed in the call, logged as
 * an `mcp` event with the env the server would get: Muse clears the env but for the entry's own (Meta's docs), and is
 * ASSUMED to add its own MUSE_SESSION_ID (the session's own id), as it does for the servers in its settings.
 *
 * Runs under Bun and node. POSIX only.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeMuseLaunchState {
  /** `initialize`'s `agentInfo.version` (default 1.5.0); null: none named. */
  version?: string | null;
  /** `session/new` and `session/load` answer -32000, about signing in. */
  signedOut?: boolean;
  /** `session/new` answers that the folder is not trusted. */
  untrusted?: boolean;
  /** ACP switched off: a line on stderr and exit 1 before reading anything. */
  acpOff?: boolean;
  /** A Muse with no `acp` subcommand: an unknown-command line and exit 2. */
  noAcp?: boolean;
  /** How long a turn runs (ms). */
  turnMs?: number;
  /** An `APPROVE` turn's command line (default `touch approved.txt`). */
  command?: string;
}

export type FakeMuseLaunchCall =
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
const args = process.argv.slice(2);
log({ event: "exec", argv: args });
if (args[0] !== "acp" || state().noAcp) { process.stderr.write("error: unknown command '" + (args[0] || "") + "'\n"); process.exit(2); }
if (state().acpOff) { process.stderr.write("muse: acp is disabled (MUSE_EXPERIMENTAL_ACP=off)\n"); process.exit(1); }
const env = {};
for (const name of ["HOME", "LOGIN_ONLY", "PLANNOTATOR_PORT", "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_MUSE_SESSION", "MUSE_SESSION_ID", "T3CODE_THREAD_ID", "QWEN_CODE_SESSION_ID"]) if (process.env[name] !== undefined) env[name] = process.env[name];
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
// Muse clears an MCP server's env but for its entry's own; MUSE_SESSION_ID added (assumed).
function runMcp(passed) {
  for (const e of passed || []) log({ event: "mcp", name: e.name, command: e.command, args: e.args || [], env: { MUSE_SESSION_ID: session, ...Object.fromEntries((e.env || []).map((v) => [v.name, v.value])) } });
}
function finish(turn, result) {
  if (active !== turn) return;
  clearTimeout(turn.timer);
  active = null;
  send({ id: turn.rpcId, result });
}
async function runTurn(turn) {
  active = turn;
  const s = state();
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "On it." } });
  if (turn.text.includes("APPROVE")) {
    const toolCallId = "call-" + hex(8);
    const command = s.command || "touch approved.txt";
    update({ sessionUpdate: "tool_call", toolCallId, title: command, kind: "execute", status: "pending", rawInput: { command } });
    const result = await ask("session/request_permission", { sessionId: session, toolCall: { toolCallId }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
    if (turn.cancelled) return finish(turn, { stopReason: "cancelled" });
    update({ sessionUpdate: "tool_call_update", toolCallId, status: result && result.outcome && result.outcome.optionId === "allow" ? "completed" : "failed" });
  }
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
    case "initialize": {
      const info = { name: "Muse Code" };
      if (now.version !== null) info.version = now.version || "1.5.0";
      return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [], agentInfo: info });
    }
    case "session/new":
      if (now.signedOut) return fail("Authentication required: sign in to Muse or set META_API_KEY", -32000);
      if (now.untrusted) return fail("This folder is not trusted. Trust the workspace in Muse first.", -32000);
      session = hex(8) + "-" + hex(4) + "-4" + hex(3) + "-a" + hex(3) + "-" + hex(12);
      runMcp(p.mcpServers);
      return reply({ sessionId: session });
    case "session/load":
      if (now.signedOut) return fail("Authentication required: sign in to Muse or set META_API_KEY", -32000);
      session = p.sessionId;
      runMcp(p.mcpServers);
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "(history)" } });
      return reply({});
    case "session/prompt":
      if (active) return fail("a prompt is already running");
      return void runTurn({ rpcId: msg.id, text: textOf(p.prompt), cancelled: false });
    default: return fail("Method not found: " + msg.method, -32601);
  }
}
`;

export function installFakeMuseLaunch(root: string, state: FakeMuseLaunchState = {}) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  // Launch's lookup skips a world-writable folder (packages/shared/cli-lookup.ts), whatever the umask.
  chmodSync(bin, 0o755);
  const file = (name: string) => join(bin, name);
  const set = (next: FakeMuseLaunchState) => writeFileSync(file("state.json"), JSON.stringify(next));
  set(state);
  writeFileSync(file("fake-muse-launch.cjs"), SCRIPT);
  writeFileSync(file("muse"), `#!/bin/sh\nexec "${process.execPath}" "${file("fake-muse-launch.cjs")}" "$@"\n`);
  chmodSync(file("muse"), 0o755);
  const calls = (): FakeMuseLaunchCall[] =>
    existsSync(file("calls.jsonl"))
      ? readFileSync(file("calls.jsonl"), "utf8")
          .split("\n")
          // A line is whole only once its newline is written.
          .slice(0, -1)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeMuseLaunchCall)
      : [];
  const rpc = (method?: string) => calls().flatMap((call) => (call.event === "call" && (!method || call.method === method) ? [{ pid: call.pid, method: call.method, params: call.params }] : []));
  const only = <E extends FakeMuseLaunchCall["event"]>(event: E) => calls().filter((call): call is Extract<FakeMuseLaunchCall, { event: E }> => call.event === event);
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
