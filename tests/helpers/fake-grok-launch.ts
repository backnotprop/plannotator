/**
 * A fake `grok` for launch (packages/server/inbox-launch-grok.ts): a scratch `bin/grok` whose `agent stdio` speaks the
 * subset of the Agent Client Protocol a launch uses: `initialize`, `authenticate`, `session/new`, `session/load`,
 * `session/prompt` (answered when the turn ends), `session/cancel`, `session/close`. A turn whose text holds `APPROVE` sends a shell command as a `tool_call` and then
 * `session/request_permission`; one holding `INBOXTOOL` does the same for the Inbox's own `send_message`, titled as
 * Grok titles an MCP call; one holding `SLOW` runs until cancelled. Every start, call, answer and stop goes to
 * `calls.jsonl`. The real `grok` is never run.
 *
 * Signed out, its shapes are a real `grok agent stdio` 2.0.25's: `initialize` (capabilities, `_meta`, `authMethods`
 * `grok.com` only), `session/new`'s -32000, and words it does not know taken as a prompt ("Error: Not signed in.",
 * exit 1). INVENTED, as switches in its state, what a signed-in run would show: its `authMethods` and
 * `defaultAuthMethodId`, and a signed-in prompt from stray words. MCP servers passed in `session/new` and
 * `session/load` are logged as an `mcp` event with only the entry's own env (whether Grok passes it is unverified).
 *
 * Runs under Bun and node. POSIX only.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeGrokLaunchState {
  /** `initialize`'s `authMethods` ids (default ["grok.com"] signed out, else ["grok.com", "cached_token"]). */
  authMethods?: string[];
  /** `initialize`'s `_meta.defaultAuthMethodId` (default null). */
  defaultAuthMethodId?: string | null;
  /** `authenticate` and `session/new` answer -32000 "Authentication required". */
  signedOut?: boolean;
  /** A `grok` with no `agent stdio`: it takes `agent stdio` as a prompt. */
  noAgent?: boolean;
  /** `initialize` does not advertise `loadSession`. */
  noLoad?: boolean;
  /** `initialize` does not advertise `sessionCapabilities.close`. */
  noClose?: boolean;
  /** How long a turn runs (ms). */
  turnMs?: number;
}

export type FakeGrokLaunchCall =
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
if (args[0] !== "agent" || args[1] !== "stdio" || state().noAgent) {
  if (state().signedOut) { process.stderr.write("Error: Not signed in. To authenticate without a browser, run:\n  grok login --device-code\n\nAlternatively, set the XAI_API_KEY environment variable or run \x60grok login\x60 on a machine with a browser.\n"); process.exit(1); }
  process.stdout.write("Done: " + args.join(" ") + "\n");
  process.exit(0);
}
const env = {};
for (const name of ["HOME", "LOGIN_ONLY", "PLANNOTATOR_PORT", "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_GROK_SESSION", "MUSE_SESSION_ID", "T3CODE_THREAD_ID", "QWEN_CODE_SESSION_ID"]) if (process.env[name] !== undefined) env[name] = process.env[name];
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
  if (turn.text.includes("INBOXTOOL")) await permission(turn, { toolCallId: "call-" + hex(8), title: "plannotator-inbox__send_message", kind: "other", rawInput: { body: "hi" } });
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
  const fail = (message, code, data) => send({ id: msg.id, error: { code: code ?? -32603, message, ...(data === undefined ? {} : { data }) } });
  switch (msg.method) {
    case "initialize": {
      const sessionCapabilities = now.noClose ? { list: {}, resume: {} } : { list: {}, resume: {}, close: {} };
      const methods = now.authMethods ?? (now.signedOut ? ["grok.com"] : ["grok.com", "cached_token"]);
      return reply({
        protocolVersion: 1,
        agentCapabilities: { ...(now.noLoad ? {} : { loadSession: true }), mcpCapabilities: { http: true, sse: true }, sessionCapabilities },
        authMethods: methods.map((id) => ({ id, name: id === "grok.com" ? "Grok Build" : id })),
        _meta: { agentVersion: "2.0.25", defaultAuthMethodId: now.defaultAuthMethodId ?? null },
      });
    }
    case "authenticate":
      if (now.signedOut) return fail("Authentication required", -32000, p.methodId === "xai.api_key" ? "Set CURSOR_API_KEY, or XAI_API_KEY for a model endpoint." : undefined);
      return reply({});
    case "session/close":
      if (now.noClose) return fail("Method not found: session/close", -32601);
      return reply({});
    case "session/new":
      if (now.signedOut) return fail("Authentication required", -32000, "no auth method id provided");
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
      return void runTurn({ rpcId: msg.id, text: textOf(p.prompt), cancelled: false });
    default: return fail("Method not found: " + msg.method, -32601);
  }
}
`;

export function installFakeGrokLaunch(root: string, state: FakeGrokLaunchState = {}) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  // Launch's lookup skips a world-writable folder (packages/shared/cli-lookup.ts), whatever the umask.
  chmodSync(bin, 0o755);
  const file = (name: string) => join(bin, name);
  const set = (next: FakeGrokLaunchState) => writeFileSync(file("state.json"), JSON.stringify(next));
  set(state);
  writeFileSync(file("fake-grok-launch.cjs"), SCRIPT);
  writeFileSync(file("grok"), `#!/bin/sh\nexec "${process.execPath}" "${file("fake-grok-launch.cjs")}" "$@"\n`);
  chmodSync(file("grok"), 0o755);
  const calls = (): FakeGrokLaunchCall[] =>
    existsSync(file("calls.jsonl"))
      ? readFileSync(file("calls.jsonl"), "utf8")
          .split("\n")
          // A line is whole only once its newline is written.
          .slice(0, -1)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeGrokLaunchCall)
      : [];
  const rpc = (method?: string) => calls().flatMap((call) => (call.event === "call" && (!method || call.method === method) ? [{ pid: call.pid, method: call.method, params: call.params }] : []));
  const only = <E extends FakeGrokLaunchCall["event"]>(event: E) => calls().filter((call): call is Extract<FakeGrokLaunchCall, { event: E }> => call.event === event);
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
