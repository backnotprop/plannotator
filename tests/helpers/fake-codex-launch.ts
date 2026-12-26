/**
 * A fake `codex` for launch (packages/server/inbox-launch-codex.ts): a scratch `bin/codex` that answers
 * `--version`, `login status` and `queue`, and speaks the subset of `codex app-server` JSON-RPC over stdio a launch
 * uses: `initialize`, `account/read`, `account/rateLimits/read`, `account/rateLimitResetCredit/consume` (never a real one), `thread/start`, `thread/resume`, `thread/name/set`,
 * `turn/start` (a turn started during another one waits for it, is steered into it with `steer`, or is refused with
 * `refuseSecondTurn`), `turn/steer`,
 * `turn/interrupt`, with `turn/started` and `turn/completed` notifications. A turn whose text holds `APPROVE` asks a
 * command approval first and waits for the answer; one holding `ELICIT:<server>` asks `mcpServer/elicitation/request`
 * for a tool of that MCP server; one holding `ASK` asks `item/tool/requestUserInput`; one holding
 * `SLOW` runs until it is interrupted; one holding `TOOL:{ name, arguments }` (JSON to the line's end) starts the
 * `plannotator-inbox` MCP server its thread's config names (once), calls that tool and logs the answer as `tool`. Each turn echoes the person's words as a `userMessage` item, then starts an
 * `agentMessage` item, except one holding `QUIET`, which says nothing of its own; `OPENCALL` starts a command item
 * that never completes; `BACKGROUND` starts a command with a process of its own (a background terminal) that outlives its
 * turn and completes once `backgroundDone` is set; `SUBAGENT` has a sub-agent's thread speak once `speak` is set. Every start, call, answer and stop goes to `calls.jsonl`. The real Codex is
 * never run, and nothing reads the person's `~/.codex`.
 *
 * Runs under Bun and node. POSIX only.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeCodexLaunchState {
  /** `codex --version`'s line. */
  version?: string;
  /** `codex login status` and `account/read`: signed in with ChatGPT (the default), an API key, or not at all. */
  login?: "chatgpt" | "apikey" | "none";
  /** How long `codex login status` takes (ms). */
  loginMs?: number;
  /** Whether the selected provider requires an OpenAI account. */
  requiresOpenaiAuth?: boolean;
  /** Reject the account read while leaving the CLI status available. */
  failAccountRead?: boolean;
  /** `account/read`'s plan. */
  plan?: string;
  /** `account/rateLimits/read`'s `rateLimits`, or "fail". */
  rateLimits?: Record<string, unknown> | "fail";
  /** `account/rateLimits/updated`, sent before each turn ends. */
  limitsUpdate?: Record<string, unknown>;
  /** The model and effort it answers a new thread with. */
  runsOn?: { model: string; reasoningEffort: string | null };
  /** How long that answer takes (ms). */
  rateLimitsMs?: number;
  /** Banked limit resets, by when each expires (epoch seconds; null: never); none when not given. A used one is gone, and the limits read 0 after it. */
  resets?: (number | null)[];
  /**
   * What `account/rateLimitResetCredit/consume` does: uses one (the default; the same key again is `alreadyRedeemed`),
   * uses one and never answers ("lost"), fails before it uses one ("fail"), answers this outcome, or is not known ("old").
   */
  consume?: "lost" | "fail" | "old" | "nothingToReset" | "noCredit";
  /** How long that answer takes (ms). */
  consumeMs?: number;
  /** With `failTurn`: the turn fails on the plan's usage limit. */
  usageLimit?: boolean;
  /** How long a turn runs (ms). */
  turnMs?: number;
  /** Every turn fails with this error message. */
  failTurn?: string | null;
  /** With `failTurn`: a turn fails as it starts, `turn/start`'s answer and `turn/completed` in one stdout chunk. */
  failAtOnce?: boolean;
  /** `turn/start` during a turn is refused (as an older Codex might), so the text must be steered in. */
  refuseSecondTurn?: boolean;
  /** `thread/resume` never answers. */
  hangResume?: boolean;
  /** `turn/start` starts the turn and never answers. */
  hangTurn?: boolean;
  /** `thread/resume` is refused as another Codex holding the thread. */
  heldElsewhere?: boolean;
  /** `thread/resume` finds no such thread on the machine. */
  noThread?: boolean;
  /** `thread/start` and `thread/resume` with `approvalPolicy: "never"` are refused (a company-managed Codex). */
  refuseNever?: boolean;
  /** `thread/start` and `thread/resume` whose config sets the Inbox MCP server's tools approval are refused (an older Codex). */
  refuseToolsApproval?: boolean;
  models?: { id: string; efforts: string[]; hidden?: boolean }[] | "fail";
  /** `codex --version` answers after this long (its call is logged). */
  versionMs?: number;
  /** An app-server exits this long after its stdin closed (logged as `closing` when it closes). */
  exitMs?: number;
  /** No `codex` at all: the script exits 127. */
  gone?: boolean;
  /** A running `SUBAGENT` turn's sub-agent thread speaks once this is set. */
  speak?: boolean;
  /** A `BACKGROUND` turn's command (left running past its turn) exits once this is set. */
  backgroundDone?: boolean;
  /** Answer an Inbox turn through its real MCP endpoint, using the launched thread's identity. */
  answerTurns?: boolean;
  /** A turn that waited behind another is in the thread's history as it starts, and says `turn/started` this long after. */
  startedNoticeMs?: number;
  /**
   * As Codex does today (codex-rs fb14bc4c, `turn_input.rs` `start_or_steer`): `turn/start` during a turn steers its
   * words into that turn and answers that turn's id, and every `turn/start` answer has `startedAt: null`. Steered
   * words (these and `turn/steer`'s) stay in memory until the turn next calls the model (`input_queue.rs`), then are
   * in the thread as a `userMessage` item; a process that ends first loses them.
   */
  steer?: boolean;
  /** Steered words wait for the turn's next model call: each change of `modelCalls`, or its end (not an interrupt). Otherwise at once. */
  holdSteer?: boolean;
  modelCalls?: number;
}

export type FakeCodexLaunchCall =
  | { event: "start"; pid: number; argv: string[]; cwd: string; env: Record<string, string> }
  | { event: "call"; pid: number; method: string; params: Record<string, any> }
  | { event: "answer"; pid: number; method: string; result: unknown }
  | { event: "stop"; pid: number; why: string }
  | { event: "closing"; pid: number }
  | { event: "cli"; pid: number; argv: string[] }
  | { event: "tool"; pid: number; name: string; result: any };

export interface FakeCodexLaunch {
  bin: string;
  set(state: FakeCodexLaunchState): void;
  calls(): FakeCodexLaunchCall[];
  /** Every JSON-RPC call (`initialize` included) with its params. */
  rpc(method?: string): { pid: number; method: string; params: Record<string, any> }[];
  starts(): Extract<FakeCodexLaunchCall, { event: "start" }>[];
  /** The text of every turn the app-servers took, steered ones included. */
  turnTexts(): string[];
  /** Every turn that started, and words steered into one (`steer`), as the thread's history keeps them (`thread/resume`'s `turns`). */
  began(): { thread: string; id: string; text: string; pid: number; steer?: true }[];
  alive(pid: number): boolean;
  /** Every Codex it started that still runs is killed (a test's end). */
  endAll(): void;
}

const SCRIPT = String.raw`
const fs = require("fs");
const path = require("path");
const dir = __dirname;
const log = (line) => fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ pid: process.pid, ...line }) + "\n");
const state = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
/** The resets used, by key. */
const used = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, "used.json"), "utf8")); } catch { return []; } };
const all = process.argv.slice(2);
// "-c key=value" overrides come first (Ask AI and voice turn the Inbox MCP off that way): the subcommand follows.
const args = all.filter((arg, i) => arg !== "-c" && all[i - 1] !== "-c");
const overrides = all.filter((arg, i) => all[i - 1] === "-c");
const s = state();
if (s.gone) process.exit(127);
if (args[0] === "--version" && s.versionMs) { log({ event: "cli", argv: args }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.versionMs); }
if (args[0] === "--version") { process.stdout.write((s.version || "codex-cli 0.165.0") + "\n"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") {
  log({ event: "cli", argv: args });
  if (s.loginMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.loginMs);
  const login = s.login || "chatgpt";
  if (login === "none") { process.stderr.write("Not logged in\n"); process.exit(1); }
  process.stderr.write(login === "apikey" ? "API key configured - sk-***abcd\n" : "Logged in using ChatGPT\n");
  process.exit(0);
}
// Nobody is left to end it: the test process that installed it, or its folder, is gone.
setInterval(() => { try { process.kill(OWNER, 0); fs.accessSync(__filename); } catch { process.exit(0); } }, 1000).unref();
if (args[0] !== "app-server") { log({ event: "cli", argv: args }); process.exit(0); }

const env = {};
for (const name of ["HOME", "CODEX_HOME", "PLANNOTATOR_DATA_DIR", "LOGIN_ONLY", "CODEX_THREAD_ID", "PLANNOTATOR_PORT"]) if (process.env[name] !== undefined) env[name] = process.env[name];
let started = false;
const logStart = () => { if (!started) { started = true; log({ event: "start", argv: args, cwd: process.cwd(), env, overrides }); } };
let stopped = false;
const stop = (why) => { if (stopped) return; stopped = true; if (started) log({ event: "stop", why }); process.exit(0); };
process.on("SIGTERM", () => stop("SIGTERM"));
process.stdin.on("end", () => { let ms = 0; try { ms = state().exitMs; } catch { process.exit(0); } if (!ms) return stop("stdin"); log({ event: "closing" }); setTimeout(() => stop("stdin"), ms); });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
let seq = 0;
const uuid7 = () => { const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join(""); return "0199" + hex(4) + "-" + hex(4) + "-7" + hex(3) + "-8" + hex(3) + "-" + hex(12); };
let thread = null;
let active = null;
// One writer per thread, as Codex has it: thread/resume is refused while another app-server that has the thread still runs.
const writerOf = (id) => path.join(dir, "writer-" + id);
const otherWriter = (id) => { try { const pid = Number(fs.readFileSync(writerOf(id), "utf8")); if (pid === process.pid) return false; process.kill(pid, 0); return true; } catch { return false; } };
const waiting = [];
const asked = new Map();
let nextAsk = 1000;
const ask = (method, params) => new Promise((resolve) => { const id = nextAsk++; asked.set(id, { method, resolve }); send({ id, method, params }); });
let config = {};
let mcp = null;
// The Inbox's MCP server as Codex runs one: its command over stdio, initialize, then the call with the thread in _meta.
const callTool = (name, args) => {
  if (!mcp) {
    // Given in the thread's config (a launch on boat), else the one config.toml names.
    const toml = (() => { try { return fs.readFileSync(path.join(process.env.CODEX_HOME || "", "config.toml"), "utf8"); } catch { return ""; } })();
    const server = config["mcp_servers.plannotator-inbox"] || { command: (/command = "(.*)"/.exec(toml) || [])[1], args: JSON.parse((/args = (\[.*\])/.exec(toml) || [0, "[]"])[1]) };
    const child = require("child_process").spawn(server.command, server.args || [], { env: { ...process.env, ...(server.env || {}) }, stdio: ["pipe", "pipe", "ignore"] });
    const waiting = new Map();
    let n = 0, buf = "";
    child.stdout.on("data", (c) => { buf += c; for (let at; (at = buf.indexOf("\n")) >= 0; ) { const m = JSON.parse(buf.slice(0, at)); buf = buf.slice(at + 1); waiting.get(m.id)?.(m); } });
    const rpc = (method, params) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
    mcp = rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-mcp-client", version: "0.165.0" } }).then(() => (child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"), rpc));
  }
  return mcp.then((rpc) => rpc("tools/call", { name, arguments: args, _meta: { threadId: thread, "x-codex-turn-metadata": { turn_trigger: "user", turn_started_at_unix_ms: active ? active.startedAt : Date.now() } } }));
};
const textOf = (input) => (input || []).map((i) => i.text || "").join("");
const historyFile = path.join(dir, "began.jsonl");
const history = (id) => { try { return fs.readFileSync(historyFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((one) => one.thread === id); } catch { return []; } };
const begin = (turn) => { if (!turn.begun) { turn.begun = true; fs.appendFileSync(historyFile, JSON.stringify({ thread, id: turn.id, text: turn.text, pid: process.pid }) + "\n"); } };
const userItem = (id, text) => ({ type: "userMessage", id, content: [{ type: "text", text, text_elements: [] }] });
// Steered words go in at the turn's next model call: in its history, then shown as a userMessage item.
const drain = (turn) => {
  for (const text of (turn.pending || []).splice(0)) {
    fs.appendFileSync(historyFile, JSON.stringify({ thread, id: turn.id, text, pid: process.pid, steer: true }) + "\n");
    const item = userItem("steer-" + (++seq), text);
    send({ method: "item/started", params: { threadId: thread, turnId: turn.id, item } });
    send({ method: "item/completed", params: { threadId: thread, turnId: turn.id, item } });
  }
};
const steerInto = (turn, text) => {
  (turn.pending = turn.pending || []).push(text);
  if (!state().holdSteer) return setTimeout(() => active === turn && drain(turn), 20);
  const from = state().modelCalls || 0;
  const tick = setInterval(() => {
    if (active !== turn) return clearInterval(tick);
    if ((state().modelCalls || 0) !== from) (clearInterval(tick), drain(turn));
  }, 25);
};
function runTurn(turn) {
  begin(turn);
  active = turn;
  send({ method: "turn/started", params: { threadId: thread, turn: { id: turn.id, status: "inProgress" } } });
  send({ method: "item/started", params: { threadId: thread, turnId: turn.id, item: userItem("user-" + turn.id, turn.text) } });
  // A QUIET turn says nothing of its own (a turn gone silent).
  if (!turn.text.includes("QUIET")) send({ method: "item/started", params: { threadId: thread, turnId: turn.id, item: { type: "agentMessage", id: "msg-" + turn.id } } });
  // OPENCALL: a command that waits on the person (a Plannotator review) and does not end here.
  if (turn.text.includes("OPENCALL")) send({ method: "item/started", params: { threadId: thread, turnId: turn.id, item: { type: "commandExecution", id: "cmd-" + turn.id, command: "plannotator review" } } });
  // BACKGROUND: a command left running in a background terminal: its item completes when its process exits, after the turn.
  if (turn.text.includes("BACKGROUND")) {
    const item = { type: "commandExecution", id: "bg-" + turn.id, command: "bun run test:e2e --shard 2", processId: "4242", status: "inProgress" };
    send({ method: "item/started", params: { threadId: thread, turnId: turn.id, item } });
    const watch = setInterval(() => {
      if (!state().backgroundDone) return;
      clearInterval(watch);
      send({ method: "item/completed", params: { threadId: thread, turnId: turn.id, item: { ...item, status: "completed", exitCode: 0, aggregatedOutput: "41 passed" } } });
    }, 50);
  }
  if (turn.text.includes("SUBAGENT")) {
    const tick = setInterval(() => {
      if (active !== turn) return clearInterval(tick);
      if (state().speak) (clearInterval(tick), send({ method: "item/started", params: { threadId: "sub-" + thread, turnId: "sub-turn", item: { type: "agentMessage", id: "sub-msg" } } }));
    }, 50);
  }
  (async () => {
    if (turn.text.includes("APPROVE")) {
      const itemId = "item-" + turn.id;
      const result = await ask("item/commandExecution/requestApproval", { threadId: thread, turnId: turn.id, itemId, command: "touch approved.txt", cwd: process.cwd(), reason: "Make a file" });
      if (active !== turn) return;
    }
    // "ELICIT:<server>": the elicitation Codex sends before it calls a tool of that MCP server.
    const elicit = /ELICIT:([\w-]+)/.exec(turn.text);
    if (elicit) {
      await ask("mcpServer/elicitation/request", { threadId: thread, turnId: turn.id, serverName: elicit[1], mode: "form", message: "Allow the " + elicit[1] + " MCP server to run tool \"send_message\"?", requestedSchema: { type: "object", properties: {} }, _meta: { codex_approval_kind: "mcp_tool_call" } });
      if (active !== turn) return;
    }
    const tool = /TOOL:(\{.*\})/.exec(turn.text);
    if (tool) {
      const call = JSON.parse(tool[1]);
      log({ event: "tool", name: call.name, result: await callTool(call.name, call.arguments) });
      if (active !== turn) return;
    }
    // A word of its own: a random message id can hold these letters.
    if (/\\bASK\\b/.test(turn.text)) {
      await ask("item/tool/requestUserInput", { threadId: thread, turnId: turn.id, itemId: "ask-" + turn.id, questions: [{ id: "q1", header: "Pick", question: "Which colour?", options: [{ label: "Red" }] }] });
      if (active !== turn) return;
    }
    if (state().answerTurns) {
      const item = /\((msg_[A-Z0-9]+)\)/.exec(turn.text.split("\n")[0]);
      if (!item) throw new Error("Expected an Inbox item in the fake Codex turn");
      const data = config["mcp_servers.plannotator-inbox.env.PLANNOTATOR_DATA_DIR"];
      const inbox = JSON.parse(fs.readFileSync(path.join(data, "inbox", "inbox.json"), "utf8"));
      await fetch("http://127.0.0.1:" + inbox.port + "/mcp", {
        method: "POST",
        headers: { authorization: "Bearer " + inbox.token, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { body: "Done: " + turn.text, reply_to: item[1], agent_session: thread, agent_host: "codex", agent_name: "Codex" } } }),
      });
      if (active !== turn) return;
    }
    const ms = turn.text.includes("SLOW") ? 600000 : (state().turnMs ?? 200);
    turn.timer = setTimeout(() => finish(turn, state().failTurn ? "failed" : "completed"), ms);
  })();
}
function finish(turn, status) {
  if (active !== turn) return;
  clearTimeout(turn.timer);
  // Codex records what it still holds before the turn ends; an interrupt drops it here (never shown, never in the thread).
  if (status !== "interrupted") drain(turn);
  active = null;
  const failTurn = state().failTurn;
  if (state().limitsUpdate) send({ method: "account/rateLimits/updated", params: { rateLimits: state().limitsUpdate } });
  const failure = { message: failTurn, ...(state().usageLimit ? { codexErrorInfo: "usageLimitExceeded" } : {}) };
  if (status === "failed") send({ method: "error", params: { threadId: thread, turnId: turn.id, willRetry: false, error: failure } });
  send({ method: "thread/tokenUsage/updated", params: { threadId: thread, turnId: turn.id, tokenUsage: { last: { totalTokens: 68000 }, total: { totalTokens: 900000 }, modelContextWindow: 272000 } } });
  send({ method: "turn/completed", params: { threadId: thread, turn: { id: turn.id, status, error: status === "failed" ? failure : null } } });
  const next = waiting.shift();
  if (!next) return;
  const late = state().startedNoticeMs;
  if (!late) return runTurn(next);
  begin(next);
  setTimeout(() => runTurn(next), late);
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
  if (msg.method !== "initialize" && msg.method !== "initialized" && msg.method !== "model/list") logStart();
  log({ event: "call", method: msg.method, params: msg.params ?? {} });
  if (msg.id === undefined) return;
  const now = state();
  const reply = (result) => send({ id: msg.id, result });
  const fail = (message, code) => send({ id: msg.id, error: { code: code ?? -32600, message } });
  const p = msg.params || {};
  if ((msg.method === "thread/start" || msg.method === "thread/resume") && now.refuseToolsApproval && p.config && p.config["mcp_servers.plannotator-inbox.default_tools_approval_mode"] !== undefined) return fail("unknown config key default_tools_approval_mode");
  switch (msg.method) {
    case "initialize": return reply({ userAgent: "codex/0.165.0", codexHome: process.env.CODEX_HOME || "" });
    case "model/list": {
      if (now.models === "fail") return fail("model catalog unavailable");
      const models = now.models || [{ id: "gpt-6.1-sol", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] }, { id: "gpt-5.5", efforts: ["low", "medium", "high", "xhigh"] }];
      return reply({ data: models.map((m, i) => ({ id: m.id, model: m.id, displayName: m.id, hidden: !!m.hidden, isDefault: i === 0, supportedReasoningEfforts: m.efforts.map((e) => ({ reasoningEffort: e, description: e })), defaultReasoningEffort: m.efforts[0] })), nextCursor: null });
    }
    case "account/read": {
      if (now.failAccountRead) return fail("account unavailable");
      const login = now.login || "chatgpt";
      return reply({ account: login === "none" ? null : login === "apikey" ? { type: "apiKey" } : { type: "chatgpt", email: "someone@example.com", planType: now.plan || "plus" }, requiresOpenaiAuth: now.requiresOpenaiAuth ?? true });
    }
    case "account/rateLimits/read": {
      if (now.rateLimits === "fail" || (now.login || "chatgpt") !== "chatgpt") return fail("chatgpt authentication required to read rate limits");
      const spent = used();
      const credits = (now.resets || []).map((expiresAt, i) => ({ id: "credit-" + (i + 1), resetType: "codexRateLimits", status: "available", grantedAt: 1, expiresAt, title: "kept out", description: null })).filter((credit) => !spent.some((use) => use.credit === credit.id));
      const limits = ({ rateLimitResetCredits: now.resets ? { availableCount: credits.length, credits } : null, rateLimits: spent.length > 0 ? { limitId: "codex", primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1900500000 }, planType: now.plan || "plus" } : now.rateLimits || { limitId: "codex", primary: { usedPercent: 21, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1900500000 }, planType: now.plan || "plus" }, rateLimitsByLimitId: null });
      return now.rateLimitsMs ? setTimeout(() => reply(limits), now.rateLimitsMs) : reply(limits);
    }
    case "account/rateLimitResetCredit/consume": {
      if (now.consume === "old") return fail("Invalid request: unknown variant account/rateLimitResetCredit/consume, expected one of initialize");
      if (now.consume === "fail") return fail("backend unavailable", -32603);
      if (now.consume === "nothingToReset" || now.consume === "noCredit") return reply({ outcome: now.consume });
      const before = used();
      if (before.some((use) => use.key === p.idempotencyKey)) return reply({ outcome: "alreadyRedeemed" });
      fs.writeFileSync(path.join(dir, "used.json"), JSON.stringify([...before, { key: p.idempotencyKey, credit: p.creditId }]));
      if (now.consume === "lost") return fail("stream disconnected before completion", -32603);
      return setTimeout(() => reply({ outcome: "reset" }), now.consumeMs || 0);
    }
    case "thread/start": if (now.refuseNever && p.approvalPolicy === "never") return fail("approval policy never is not allowed here");
      config = p.config || {}; thread = uuid7(); fs.writeFileSync(writerOf(thread), String(process.pid)); reply({ thread: { id: thread, cwd: p.cwd }, ...now.runsOn }); return send({ method: "thread/started", params: { thread: { id: thread } } });
    case "thread/resume": if (now.refuseNever && p.approvalPolicy === "never") return fail("approval policy never is not allowed here");
      if (now.hangResume) return;
      if (now.noThread) return fail("no rollout found for thread id " + p.threadId);
      if (now.heldElsewhere || otherWriter(p.threadId)) return fail("thread " + p.threadId + " already has an active writer"); config = p.config || {}; thread = p.threadId; fs.writeFileSync(writerOf(thread), String(process.pid));
      { const turns = []; for (const one of history(thread)) { const at = turns.find((turn) => turn.id === one.id) || (turns.push({ id: one.id, items: [], status: "completed" }), turns.at(-1)); at.items.push(userItem("user-" + at.items.length + "-" + one.id, one.text)); }
      return reply({ thread: { id: thread, turns } }); }
    case "thread/name/set": return reply({});
    case "turn/start": {
      const turn = { id: "turn-" + (++seq), text: textOf(p.input), startedAt: Date.now() };
      if (active && now.refuseSecondTurn) return fail("a turn is already running");
      if (active && now.steer) { steerInto(active, turn.text); return reply({ turn: { id: active.id, status: "inProgress", startedAt: null } }); }
      if (active) { waiting.push(turn); return reply({ turn: { id: turn.id, status: "inProgress", startedAt: null } }); }
      // failAtOnce with failTurn: the turn fails as it starts, its answer and its end in one stdout write (one chunk).
      if (now.failTurn && now.failAtOnce) {
        const lines = [
          { id: msg.id, result: { turn: { id: turn.id, status: "inProgress", startedAt: Math.floor(Date.now() / 1000) } } },
          { method: "turn/started", params: { threadId: thread, turn: { id: turn.id, status: "inProgress" } } },
          { method: "item/started", params: { threadId: thread, turnId: turn.id, item: userItem("user-" + turn.id, turn.text) } },
          { method: "turn/completed", params: { threadId: thread, turn: { id: turn.id, status: "failed", error: { message: now.failTurn } } } },
        ];
        return process.stdout.write(lines.map((line) => JSON.stringify(line) + "\n").join(""));
      }
      if (!now.hangTurn) reply({ turn: { id: turn.id, status: "inProgress", startedAt: now.steer ? null : Math.floor(Date.now() / 1000) } });
      return runTurn(turn);
    }
    case "turn/steer": if (!active || active.id !== p.expectedTurnId) return fail("no active turn to steer"); steerInto(active, textOf(p.input)); return reply({ turnId: active.id });
    case "turn/interrupt": {
      if (!active || active.id !== p.turnId) return fail("no active turn to interrupt");
      const turn = active;
      waiting.length = 0;
      for (const [id, pending] of asked) { asked.delete(id); pending.resolve(null); }
      finish(turn, "interrupted");
      return reply({});
    }
    default: return fail("unknown method " + msg.method, -32601);
  }
}
`;

export function installFakeCodexLaunch(root: string, state: FakeCodexLaunchState = {}): FakeCodexLaunch {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const file = (name: string) => join(bin, name);
  const set = (next: FakeCodexLaunchState) => writeFileSync(file("state.json"), JSON.stringify(next));
  set(state);
  writeFileSync(file("fake-codex-launch.cjs"), `const OWNER = ${process.pid};\n${SCRIPT}`);
  writeFileSync(file("codex"), `#!/bin/sh\nexec "${process.execPath}" "${file("fake-codex-launch.cjs")}" "$@"\n`);
  chmodSync(file("codex"), 0o755);
  const calls = (): FakeCodexLaunchCall[] =>
    existsSync(file("calls.jsonl"))
      ? readFileSync(file("calls.jsonl"), "utf8")
          .split("\n")
          // A line is whole only once its newline is written: the last piece is "" or a line still being appended.
          .slice(0, -1)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeCodexLaunchCall)
      : [];
  const rpc = (method?: string) => calls().flatMap((call) => (call.event === "call" && (!method || call.method === method) ? [{ pid: call.pid, method: call.method, params: call.params }] : []));
  return {
    bin,
    set,
    calls,
    rpc,
    starts: () => calls().filter((call): call is Extract<FakeCodexLaunchCall, { event: "start" }> => call.event === "start"),
    turnTexts: () => [...rpc("turn/start"), ...rpc("turn/steer")].map((call) => (call.params.input ?? []).map((i: { text?: string }) => i.text ?? "").join("")),
    began: () => (existsSync(file("began.jsonl")) ? readFileSync(file("began.jsonl"), "utf8").split("\n").slice(0, -1).filter(Boolean).map((line) => JSON.parse(line)) : []),
    endAll() {
      for (const { pid } of this.starts()) {
        try {
          process.kill(pid, "SIGKILL"); // inbox-guard: own child (the fake codex)
        } catch {
          // Ended already.
        }
      }
    },
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
  };
}
