/**
 * A fake `agy` for launch (packages/server/inbox-launch-antigravity.ts): a scratch `bin/agy` whose `acp` subcommand
 * speaks the subset of the Agent Client Protocol a launch uses, shaped as Antigravity's ACP page describes it:
 * `initialize` (it names itself "Antigravity ACP Server"), `session/new`, `session/load`, `session/prompt` (answered
 * when the turn ends; a second prompt during a turn goes into it as agy 1.5.30 was seen to: the first is answered
 * `end_turn` at once and the work goes on under the second; `secondPrompt` makes it otherwise), `session/cancel`. Each turn sends a
 * `session_info_update` with a title. A turn whose text holds `APPROVE` sends a shell command and one holding `INBOXTOOL`
 * an MCP call to the Inbox's server, each as a `tool_call` and then `session/request_permission` (Allow / Deny), waiting
 * for the answer; one holding `SLOW` runs until cancelled. Both calls have the shapes agy 1.5.26 was seen to send:
 * a command `{ title: <the command line>, kind: "execute", name: "run_command", _meta: null, rawInput: { CommandLine,
 * WaitMsBeforeAsync, toolSummary } }`, an MCP call `{ title: "MCP Tool <tool>", kind: "execute", name: "call_mcp_tool",
 * _meta: null, rawInput: { Arguments, ServerName, ToolName }, args: <rawInput> }`; or, with `inboxTool.named`, the MCP
 * call agy 1.5.25 was seen to send when the server is passed in `session/new` only `{ name: "mcp_<server>_<tool>", kind:
 * "other", title: "Run <name>", rawInput: { ...arguments, toolSummary }, args: <rawInput> }` (no `_meta`). `session/load`
 * replays `replay` (earlier tool calls, completed or `failed`, with their own ids) before it answers, as agy does on a resume.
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
 * (`ownMcpServers`) and, unless `ignorePassedMcp`, the ones passed in the call. The real agy (1.5.26) runs both, and
 * names a passed server whose name one of the person's own already has `<name>_d3e4112e` (agy's suffix form). That it
 * passes its own env on to them is ASSUMED, not seen. Nothing is spawned.
 *
 * Runs under Bun and node; on Windows as an npm `.cmd` (fake-program.ts).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeFakeProgram } from "./fake-program";

export interface FakeAgyLaunchState {
  /** `initialize`'s `agentInfo.version`; null: none named. */
  version?: string | null;
  /** `session/new` and `session/load` answer -32000 "Authentication required". */
  signedOut?: boolean;
  /** `session/new` refuses `mcpServers` (-32602). */
  refuseMcp?: boolean;
  /** `session/new` fails with this error (e.g. one of the person's own MCP servers would not start). */
  failNew?: { code: number; message: string };
  /** `session/new` waits, unlogged and unanswered, until the state no longer says so. */
  holdNew?: boolean;
  /** An agy with no `acp` subcommand: it says so on stderr and exits 2. */
  noAcp?: boolean;
  /** An agy older than `acp --dangerously-skip-permissions`: given it, a usage error on stderr and exit 2. */
  noSkipFlag?: boolean;
  /** It takes `additionalDirectories` (agy 1.5.30 says so in `initialize`). */
  takesFolders?: boolean;
  /** A prompt during a turn is refused (an agy that can't take one), ends the process, or is never answered. */
  secondPrompt?: "refuse" | "exit" | "ignore";
  /** How long a turn runs (ms). */
  turnMs?: number;
  /** The title each turn sends (`session_info_update`); null: none. */
  title?: string | null;
  /** The options of a permission request; default Allow (allow_once) and Deny (reject_once). */
  permissionOptions?: { optionId: string; name: string; kind?: string }[];
  /** The MCP servers in the person's own Antigravity config, run for every session made or loaded. */
  ownMcpServers?: { name: string; command: string; args?: string[]; env?: Record<string, string> }[];
  /** The MCP servers passed in `session/new` and `session/load` are never run. */
  ignorePassedMcp?: boolean;
  /**
   * An `INBOXTOOL` turn's MCP call: its `ServerName` (default `plannotator-inbox`), `ToolName` (default `send_message`) and
   * `Arguments`. `named`: agy 1.5.25's shape instead (the server passed in `session/new` only), `name:
   * "mcp_<server>_<tool>"`, `kind: "other"`, `title: "Run <name>"`, no `_meta`, `rawInput` and `args` the arguments plus
   * `toolSummary` (`summary`, default "Read inbox threads").
   */
  inboxTool?: { server?: string; tool?: string; args?: Record<string, unknown>; named?: boolean; summary?: string };
  /** An `APPROVE` turn's command line (default `touch approved.txt`). */
  command?: string;
  /** The tool calls `session/load` replays, as `tool_call` with status `completed` or `status` (agy's history on a resume; agy 1.5.25 replays `failed`), with agy's `name` when given. */
  replay?: { toolCallId: string; title: string; kind?: string; rawInput?: Record<string, unknown>; name?: string; status?: string }[];
  // ── A review turn (packages/server/acp-review.ts) ──
  /** `session/new`'s and `session/load`'s `configOptions` (a model select, an effort select); `session/set_config_option` changes them. */
  configOptions?: { id: string; name: string; category?: string; type: "select"; currentValue: string; options: { value: string; name: string }[] }[];
  /** The turn's message text instead of "On it.", sent in chunks of `chunk` characters (default 40). */
  reply?: string;
  chunk?: number;
  /** Before the reply, ask permission for these tool calls (kind, title, raw input), one at a time, each logged with its answer. */
  askTools?: { kind?: string; title: string; rawInput?: Record<string, unknown>; kindOnlyInUpdate?: boolean }[];
  /** As agy 1.6.2: a refused call ends the turn at once with no message; the next prompt gets the reply. */
  stopsAtRefusal?: boolean;
  /** Then run these tool calls without asking (as the real agy was seen to): `in_progress`, then `completed`. */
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
  /** It copies a conversation saved under its `--gemini-dir` (`session/fork`, agy 1.6). */
  forks?: boolean;
  /** Before the reply, ask the client for these files (`fs/read_text_file`), one at a time, each logged with its answer. */
  readFiles?: string[];
  /** It ignores a cancel and SIGTERM: only SIGKILL ends it. */
  stubborn?: boolean;
  /** A line it writes to stderr as it starts. */
  noise?: string;
  /** The `start` event records agy's whole environment, not only the names above. */
  recordEnv?: boolean;
}

export type FakeAgyLaunchCall =
  /** Every run of the program, before it reads anything (a probe or a launch that never got to `initialize` included). */
  | { event: "exec"; pid: number; argv: string[] }
  | { event: "mcp"; pid: number; source: "own" | "passed"; name: string; command: string; args: string[]; env: Record<string, string> }
  | { event: "start"; pid: number; cwd: string; argv: string[]; env: Record<string, string> }
  | { event: "call"; pid: number; method: string; params: Record<string, any> }
  /** `method` null: a reply to no request of that process (`id` its JSON-RPC id). */
  | { event: "answer"; pid: number; method: string | null; id?: unknown; result: unknown }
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
if (state().noise) process.stderr.write(state().noise + "\n");
const stubborn = !!state().stubborn;
process.on("SIGTERM", () => { if (!stubborn) stop("SIGTERM"); });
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
  // A passed server whose name the person's own already has is named <name>_<suffix>, as agy 1.5.26 names it.
  if (!s.ignorePassedMcp) for (const e of passed || []) servers.push({ source: "passed", name: servers.some((o) => o.name === e.name) ? e.name + "_d3e4112e" : e.name, command: e.command, args: e.args || [], env: Object.fromEntries((e.env || []).map((v) => [v.name, v.value])) });
  for (const m of servers) log({ event: "mcp", source: m.source, name: m.name, command: m.command, args: m.args, env: { ...process.env, ...m.env } });
}
function finish(turn, result) {
  if (active !== turn) return;
  clearTimeout(turn.timer);
  active = null;
  send({ id: turn.rpcId, result });
}
let refusedOnce = false;
async function runTurn(turn) {
  active = turn;
  const s = state();
  if (s.title !== null) update({ sessionUpdate: "session_info_update", title: s.title || "Tidy the release notes" });
  if (s.failPrompt) { active = null; return send({ id: turn.rpcId, error: s.failPrompt }); }
  for (const file of s.readFiles || []) {
    await ask("fs/read_text_file", { sessionId: session, path: file });
    if (turn.cancelled) return finish(turn, { stopReason: "cancelled" });
  }
  for (const t of refusedOnce ? [] : s.askTools || []) {
    const toolCallId = "call-" + hex(8);
    update({ sessionUpdate: "tool_call", toolCallId, title: t.title, kind: t.kind, status: "pending", rawInput: t.rawInput });
    const call = t.kindOnlyInUpdate ? { toolCallId } : { toolCallId, title: t.title, kind: t.kind, rawInput: t.rawInput };
    const result = await ask("session/request_permission", { sessionId: session, toolCall: call, options: s.permissionOptions || [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
    if (turn.cancelled) return finish(turn, { stopReason: "cancelled" });
    const allowed = !!(result && result.outcome && result.outcome.optionId === "allow");
    update({ sessionUpdate: "tool_call_update", toolCallId, status: allowed ? "completed" : "failed" });
    if (!allowed && s.stopsAtRefusal) { refusedOnce = true; return finish(turn, { stopReason: "end_turn" }); }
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
  const allowDeny = s.permissionOptions || [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }];
  if (turn.text.includes("APPROVE")) {
    // agy's shell command: the title is the command line, the input agy's own keys.
    const toolCallId = "call-" + hex(8);
    const command = s.command || "touch approved.txt";
    update({ sessionUpdate: "tool_call", toolCallId, title: command, kind: "execute", status: "pending", name: "run_command", _meta: null, rawInput: { CommandLine: command, WaitMsBeforeAsync: 500, toolSummary: "Create the approval marker" } });
    const result = await ask("session/request_permission", { sessionId: session, toolCall: { toolCallId }, options: allowDeny });
    if (turn.cancelled) return finish(turn, { stopReason: "cancelled" });
    update({ sessionUpdate: "tool_call_update", toolCallId, status: result && result.outcome && result.outcome.optionId === "allow" ? "completed" : "failed" });
  }
  if (turn.text.includes("INBOXTOOL")) {
    // agy's MCP call: the server and the bare tool name in the input, a copy of it in args.
    const t = s.inboxTool || {};
    let toolCallId, call, status;
    if (t.named) {
      // agy 1.5.25, the server passed in session/new only: the tool by name, the input its arguments and agy's summary.
      toolCallId = "call_" + String(Math.floor(Math.random() * 1e18));
      const name = "mcp_" + (t.server || "plannotator-inbox") + "_" + (t.tool || "read_thread");
      const rawInput = { ...(t.args || {}), toolSummary: t.summary || "Read inbox threads" };
      call = { sessionUpdate: "tool_call", toolCallId, name, args: rawInput, kind: "other", title: "Run " + name, rawInput };
      status = "in_progress";
    } else {
      toolCallId = "call-" + hex(8);
      const rawInput = { Arguments: t.args || { body: "Done." }, ServerName: t.server || "plannotator-inbox", ToolName: t.tool || "send_message" };
      call = { toolCallId, title: "MCP Tool " + rawInput.ToolName, kind: "execute", name: "call_mcp_tool", _meta: null, rawInput, args: rawInput };
      status = "pending";
    }
    update({ sessionUpdate: "tool_call", ...call, status });
    const result = await ask("session/request_permission", { sessionId: session, toolCall: t.named ? { ...call, status: "pending" } : call, options: allowDeny });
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
    // A reply to no request of this process (method null), logged so a test sees it.
    else log({ event: "answer", method: null, id: msg.id, result: msg.result ?? { error: msg.error } });
    return;
  }
  if (msg.method === "session/new" && state().holdNew) return void setTimeout(handle, 20, msg);
  if (msg.method !== "initialize") logStart();
  log({ event: "call", method: msg.method, params: msg.params ?? {} });
  const now = state();
  const p = msg.params || {};
  if (msg.method === "session/cancel") {
    if (stubborn) return;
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
      const more = { ...(now.closeHangs ? { close: {} } : {}), ...(now.takesFolders ? { additionalDirectories: {} } : {}), ...(now.forks ? { fork: {} } : {}) };
      const caps = Object.keys(more).length > 0 ? { loadSession: true, sessionCapabilities: more } : { loadSession: true };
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
    case "session/fork": {
      const flag = (name) => args[args.indexOf(name) + 1];
      const saved = path.join(process.env.HOME, flag("--gemini-dir"), flag("--app-data-dir"), "conversations", p.sessionId + ".db");
      if (!fs.existsSync(saved)) return fail("conversation not found");
      session = hex(8) + "-" + hex(4) + "-" + hex(4) + "-" + hex(4) + "-" + hex(12);
      configNow = now.configOptions || null;
      return reply({ sessionId: session, ...(configNow ? { configOptions: configNow } : {}) });
    }
    case "session/set_config_option": {
      configNow = (configNow || []).map((o) => (o.id === p.configId ? { ...o, currentValue: p.value } : o));
      return reply({ configOptions: configNow });
    }
    case "session/load":
      if (now.signedOut) return fail("Authentication required", -32000);
      session = p.sessionId;
      configNow = now.configOptions || null;
      runMcp(now, p.mcpServers);
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "(history)" } });
      for (const r of now.replay || []) update({ sessionUpdate: "tool_call", toolCallId: r.toolCallId, title: r.title, kind: r.kind || "execute", status: r.status || "completed", _meta: null, rawInput: r.rawInput, ...(r.name ? { name: r.name, args: r.rawInput } : {}) });
      return reply(configNow ? { configOptions: configNow } : {});
    case "session/prompt": {
      if (active && now.secondPrompt === "refuse") return fail("a prompt is already running");
      if (active && now.secondPrompt === "exit") return stop("crashed");
      if (active && now.secondPrompt === "ignore") return;
      const before = active;
      if (before) finish(before, { stopReason: "end_turn" });
      return void runTurn({ rpcId: msg.id, text: textOf(p.prompt) + (before && before.text.includes("SLOW") ? " SLOW" : ""), cancelled: false });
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
  // Whole at once: a running agy reads it at every call, and died of one half written.
  const set = (next: FakeAgyLaunchState) => {
    writeFileSync(file("state.next.json"), JSON.stringify(next));
    renameSync(file("state.next.json"), file("state.json"));
  };
  set(state);
  writeFileSync(file("fake-agy-launch.cjs"), SCRIPT);
  writeFakeProgram(bin, "agy", "fake-agy-launch.cjs");
  const all = (): FakeAgyLaunchCall[] =>
    existsSync(file("calls.jsonl"))
      ? readFileSync(file("calls.jsonl"), "utf8")
          .split("\n")
          // A line is whole only once its newline is written.
          .slice(0, -1)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeAgyLaunchCall)
      : [];
  // The launch host's list read (inbox-launch-antigravity.ts `choices`): a plain `agy acp` (the review's runs `--sandbox`)
  // with `initialize` and a `session/new` that passes no MCP server (a launch always passes one), then nothing (a review
  // job goes on to its prompt). Kept apart, so a launch's processes read as before.
  const listPids = (every: FakeAgyLaunchCall[]) => {
    const methods = new Map<number, string[]>();
    const sandboxed = new Set(every.flatMap((c) => (c.event === "exec" && c.argv.includes("--sandbox") ? [c.pid] : [])));
    for (const c of every) if (c.event === "call") methods.set(c.pid, [...(methods.get(c.pid) ?? []), c.method]);
    const read = (c: FakeAgyLaunchCall) => c.event === "call" && c.method === "session/new" && (c.params.mcpServers ?? []).length === 0 && !sandboxed.has(c.pid) && methods.get(c.pid)!.every((m) => m === "initialize" || m === "session/new");
    return new Set(every.flatMap((c) => (read(c) ? [c.pid] : [])));
  };
  const calls = (): FakeAgyLaunchCall[] => {
    const every = all();
    const lists = listPids(every);
    return every.filter((c) => !lists.has(c.pid));
  };
  const rpc = (method?: string) => calls().flatMap((call) => (call.event === "call" && (!method || call.method === method) ? [{ pid: call.pid, method: call.method, params: call.params }] : []));
  return {
    bin,
    set,
    calls,
    /** The launch host's model-list reads, each one process's calls. */
    listReads: () => {
      const every = all();
      return [...listPids(every)].map((pid) => every.filter((c) => c.pid === pid));
    },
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
