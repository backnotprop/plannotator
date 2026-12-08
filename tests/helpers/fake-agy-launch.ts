/**
 * A fake `agy` for launch (packages/server/inbox-launch-antigravity.ts): a scratch `bin/agy` whose `acp` subcommand
 * speaks the subset of the Agent Client Protocol a launch uses, shaped as Antigravity's ACP page describes it:
 * `initialize` (it names itself "Antigravity ACP Server"), `session/new`, `session/load`, `session/prompt` (answered
 * when the turn ends; a second prompt during a turn is refused), `session/cancel`. Each turn sends a
 * `session_info_update` with a title. A turn whose text holds `APPROVE` sends an `execute` tool call and asks
 * `session/request_permission` (Allow / Deny) first, waiting for the answer; one holding `SLOW` runs until cancelled.
 * Every start, call, answer and stop goes to `calls.jsonl`. The real agy is never run. For a code review turn
 * (packages/server/acp-review.ts) its state also sets the session's config options, the reply, permission requests by
 * ACP tool kind, the stop reason, a failed prompt and an `initialize` that never answers.
 *
 * What a real install has not settled is a switch in its state: the signed-out error, a refused `mcpServers`, the
 * version `initialize` names, the permission options, whether `session/close` exists, whether `acp` takes
 * `--dangerously-skip-permissions` (`noSkipFlag`: an older agy's usage error).
 *
 * MCP servers: each `session/new` and `session/load` that succeeds "starts" the servers it would run, logged as an
 * `mcp` event with the env the server would get (agy's own process env, then the entry's): the person's own config
 * (`ownMcpServers`) and, unless `ignorePassedMcp`, the ones passed in the call. The real agy was seen to ignore the
 * passed ones and run the person's own entry (`ignorePassedMcp` with `ownMcpServers`). That it passes its own env on
 * to them is ASSUMED, not seen. Nothing is spawned.
 *
 * Runs under Bun and node. POSIX only.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeAgyLaunchState {
  /** `initialize`'s `agentInfo.version`; null: none named. */
  version?: string | null;
  /** `session/new` and `session/load` answer -32000 "Authentication required". */
  signedOut?: boolean;
  /** `session/new` refuses `mcpServers` (-32602). */
  refuseMcp?: boolean;
  /** `session/new` fails with this error (e.g. one of the person's own MCP servers would not start). */
  failNew?: { code: number; message: string };
  /** An agy with no `acp` subcommand: it says so on stderr and exits 2. */
  noAcp?: boolean;
  /** An agy older than `acp --dangerously-skip-permissions`: given it, a usage error on stderr and exit 2. */
  noSkipFlag?: boolean;
  /** How long a turn runs (ms). */
  turnMs?: number;
  /** The title each turn sends (`session_info_update`); null: none. */
  title?: string | null;
  /** The options of a permission request; default Allow (allow_once) and Deny (reject_once). */
  permissionOptions?: { optionId: string; name: string; kind?: string }[];
  /** The MCP servers in the person's own Antigravity config, run for every session made or loaded. */
  ownMcpServers?: { name: string; command: string; args?: string[]; env?: Record<string, string> }[];
  /** As the real agy was seen to do: the MCP servers passed in `session/new` and `session/load` are never run. */
  ignorePassedMcp?: boolean;
  // ── A review turn (packages/server/acp-review.ts) ──
  /** `session/new`'s `configOptions` (a model select, an effort select); `session/set_config_option` changes them. */
  configOptions?: { id: string; name: string; category?: string; type: "select"; currentValue: string; options: { value: string; name: string }[] }[];
  /** The turn's message text instead of "On it.", sent in chunks of `chunk` characters (default 40). */
  reply?: string;
  chunk?: number;
  /** Before the reply, ask permission for these tool calls (kind, title, raw input), one at a time, each logged with its answer. */
  askTools?: { kind?: string; title: string; rawInput?: Record<string, unknown>; kindOnlyInUpdate?: boolean }[];  /** Then run these tool calls without asking (as the real agy was seen to): `in_progress`, then `completed`. */
  unaskedTools?: { kind?: string; title: string }[];
  /** The turn's stopReason (default `end_turn`). */
  stopReason?: string;
  /** `session/prompt` fails with this error. */
  failPrompt?: { code: number; message: string };
  /** `initialize` is never answered. */
  hangInitialize?: boolean;
  /** `session/new`'s `modes` (ACP session modes); `session/set_mode` changes the current one. */
  modes?: { currentModeId: string; availableModes: { id: string; name: string }[] };
  /** `initialize` advertises `session/close`, which is then never answered. */
  closeHangs?: boolean;
  /** Before the reply, ask the client for these files (`fs/read_text_file`), one at a time, each logged with its answer. */
  readFiles?: string[];
  /** The `start` event records agy's whole environment, not only the names above. */
  recordEnv?: boolean;
}

export type FakeAgyLaunchCall =
  /** Every run of the program, before it reads anything (a probe or a launch that never got to `initialize` included). */
  | { event: "exec"; pid: number; argv: string[] }
  | { event: "mcp"; pid: number; source: "own" | "passed"; name: string; command: string; args: string[]; env: Record<string, string> }
  | { event: "start"; pid: number; cwd: string; argv: string[]; env: Record<string, string> }
  | { event: "call"; pid: number; method: string; params: Record<string, any> }
  | { event: "answer"; pid: number; method: string; result: unknown }
  | { event: "stop"; pid: number; why: string };

const SCRIPT = String.raw`
const fs = require("fs");
const path = require("path");
const dir = __dirname;
const log = (line) => fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ pid: process.pid, ...line }) + "\n");
const state = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
const args = process.argv.slice(2);
log({ event: "exec", argv: args });
if (args[0] !== "acp" || state().noAcp) { process.stderr.write("agy: unknown command \"" + (args[0] || "") + "\"\n"); process.exit(2); }
if (args.includes("--dangerously-skip-permissions") && state().noSkipFlag) { process.stderr.write("Error: unknown flag: --dangerously-skip-permissions\nUsage:\n  agy acp [flags]\n"); process.exit(2); }
const env = {};
for (const name of ["HOME", "LOGIN_ONLY", "PLANNOTATOR_PORT", "PLANNOTATOR_DATA_DIR"]) if (process.env[name] !== undefined) env[name] = process.env[name];
if (state().recordEnv) Object.assign(env, process.env);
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
let configNow = null;
let modeNow = null;
const asked = new Map();
let nextAsk = 0;
const ask = (method, params) => new Promise((resolve) => { const id = nextAsk++; asked.set(id, { method, resolve }); send({ id, method, params }); });
const update = (u) => send({ method: "session/update", params: { sessionId: session, update: u } });
const textOf = (prompt) => (prompt || []).map((p) => p.text || "").join("");
// The MCP servers a session runs, each with agy's own env and then its entry's (an ACP entry's env is a name/value list).
function runMcp(s, passed) {
  const servers = (s.ownMcpServers || []).map((e) => ({ source: "own", name: e.name, command: e.command, args: e.args || [], env: e.env || {} }));
  if (!s.ignorePassedMcp) for (const e of passed || []) servers.push({ source: "passed", name: e.name, command: e.command, args: e.args || [], env: Object.fromEntries((e.env || []).map((v) => [v.name, v.value])) });
  for (const m of servers) log({ event: "mcp", source: m.source, name: m.name, command: m.command, args: m.args, env: { ...process.env, ...m.env } });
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
  if (s.title !== null) update({ sessionUpdate: "session_info_update", title: s.title || "Tidy the release notes" });
  if (s.failPrompt) { active = null; return send({ id: turn.rpcId, error: s.failPrompt }); }
  for (const file of s.readFiles || []) {
    await ask("fs/read_text_file", { sessionId: session, path: file });
    if (turn.cancelled) return finish(turn, { stopReason: "cancelled" });
  }
  for (const t of s.askTools || []) {
    const toolCallId = "call-" + hex(8);
    update({ sessionUpdate: "tool_call", toolCallId, title: t.title, kind: t.kind, status: "pending", rawInput: t.rawInput });
    const call = t.kindOnlyInUpdate ? { toolCallId } : { toolCallId, title: t.title, kind: t.kind, rawInput: t.rawInput };
    const result = await ask("session/request_permission", { sessionId: session, toolCall: call, options: s.permissionOptions || [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
    if (turn.cancelled) return finish(turn, { stopReason: "cancelled" });
    update({ sessionUpdate: "tool_call_update", toolCallId, status: result && result.outcome && result.outcome.optionId === "allow" ? "completed" : "failed" });
  }
  for (const t of s.unaskedTools || []) {
    const toolCallId = "call-" + hex(8);
    update({ sessionUpdate: "tool_call", toolCallId, title: t.title, kind: t.kind, status: "in_progress" });
    update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
  }
  // {{NONCE}} in the reply is the review prompt's own marker nonce, so a reply can carry a real review's findings.
  const nonce = (/<plannotator-review-json:(pn[0-9a-f]{12})>/.exec(turn.text) || [])[1] || "";
  const reply = (s.reply ?? "On it.").split("{{NONCE}}").join(nonce);
  const size = s.chunk || 40;
  for (let at = 0; at < reply.length; at += size) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply.slice(at, at + size) } });
  if (turn.text.includes("APPROVE")) {
    const toolCallId = "call-" + hex(8);
    update({ sessionUpdate: "tool_call", toolCallId, title: "Run touch approved.txt", kind: "execute", status: "pending", rawInput: { command: "touch approved.txt" } });
    const result = await ask("session/request_permission", {
      sessionId: session,
      toolCall: { toolCallId },
      options: s.permissionOptions || [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }],
    });
    if (turn.cancelled) return finish(turn, { stopReason: "cancelled" });
    update({ sessionUpdate: "tool_call_update", toolCallId, status: result && result.outcome && result.outcome.optionId === "allow" ? "completed" : "failed" });
  }
  const ms = turn.text.includes("SLOW") ? 600000 : (s.turnMs ?? 200);
  turn.timer = setTimeout(() => finish(turn, { stopReason: s.stopReason || "end_turn" }), ms);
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
      if (now.hangInitialize) return;
      const info = { name: "Antigravity ACP Server" };
      if (now.version !== null) info.version = now.version || "1.6.0";
      const caps = now.closeHangs ? { loadSession: true, sessionCapabilities: { close: {} } } : { loadSession: true };
      return reply({ protocolVersion: 1, agentCapabilities: caps, authMethods: [], agentInfo: info });
    }
    case "session/close":
      if (now.closeHangs) return;
      return reply({});
    case "session/set_mode":
      modeNow = p.modeId;
      return reply({});
    case "session/new":
      if (now.signedOut) return fail("Authentication required", -32000);
      if (now.refuseMcp) return fail("Invalid params: mcpServers", -32602);
      if (now.failNew) return fail(now.failNew.message, now.failNew.code);
      session = hex(8) + "-" + hex(4) + "-" + hex(4) + "-" + hex(4) + "-" + hex(12);
      runMcp(now, p.mcpServers);
      configNow = now.configOptions || null;
      modeNow = now.modes ? now.modes.currentModeId : null;
      return reply({ sessionId: session, ...(configNow ? { configOptions: configNow } : {}), ...(now.modes ? { modes: now.modes } : {}) });
    case "session/set_config_option": {
      configNow = (configNow || []).map((o) => (o.id === p.configId ? { ...o, currentValue: p.value } : o));
      return reply({ configOptions: configNow });
    }
    case "session/load":
      if (now.signedOut) return fail("Authentication required", -32000);
      session = p.sessionId;
      runMcp(now, p.mcpServers);
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "(history)" } });
      return reply({});
    case "session/prompt": {
      if (active) return fail("a prompt is already running");
      return void runTurn({ rpcId: msg.id, text: textOf(p.prompt), cancelled: false });
    }
    default: return fail("Method not found: " + msg.method, -32601);
  }
}
`;

export function installFakeAgyLaunch(root: string, state: FakeAgyLaunchState = {}) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  // Launch's lookup skips a world-writable folder (packages/shared/cli-lookup.ts), whatever the umask.
  chmodSync(bin, 0o755);
  const file = (name: string) => join(bin, name);
  const set = (next: FakeAgyLaunchState) => writeFileSync(file("state.json"), JSON.stringify(next));
  set(state);
  writeFileSync(file("fake-agy-launch.cjs"), SCRIPT);
  writeFileSync(file("agy"), `#!/bin/sh\nexec "${process.execPath}" "${file("fake-agy-launch.cjs")}" "$@"\n`);
  chmodSync(file("agy"), 0o755);
  const calls = (): FakeAgyLaunchCall[] =>
    existsSync(file("calls.jsonl"))
      ? readFileSync(file("calls.jsonl"), "utf8")
          .split("\n")
          // A line is whole only once its newline is written.
          .slice(0, -1)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeAgyLaunchCall)
      : [];
  const rpc = (method?: string) => calls().flatMap((call) => (call.event === "call" && (!method || call.method === method) ? [{ pid: call.pid, method: call.method, params: call.params }] : []));
  return {
    bin,
    set,
    calls,
    rpc,
    starts: () => calls().filter((call): call is Extract<FakeAgyLaunchCall, { event: "start" }> => call.event === "start"),
    /** Every time the program ran at all. */
    execs: () => calls().filter((call): call is Extract<FakeAgyLaunchCall, { event: "exec" }> => call.event === "exec"),
    answers: () => calls().filter((call): call is Extract<FakeAgyLaunchCall, { event: "answer" }> => call.event === "answer"),
    /** The MCP servers each process ran, with the env each got. */
    mcp: () => calls().filter((call): call is Extract<FakeAgyLaunchCall, { event: "mcp" }> => call.event === "mcp"),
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
