/**
 * A fake Claude Code in print mode with JSON lines both ways, as a launch on boat runs it
 * (packages/server/inbox-launch-claude-boat.ts):
 *
 *   claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio
 *          (--session-id <uuid> | --resume <uuid>) [--model M] [--effort E] [--permission-mode P]
 *          [--settings <json>] [--mcp-config <json>]
 *
 * With `--replay-user-messages` it says each message's `uuid` back on stdout as it takes it (`isReplay`), and one whose
 * `uuid` its session has already is said back and not run again, as Claude Code 2.1.347 does.
 *
 * One process, many turns: each `{"type":"user",...}` line on stdin is a turn (one sent while a turn runs waits for it,
 * as Claude Code queues it). A turn plays what the config asks, as the local fake (tests/helpers/fake-claude) plays it,
 * so one conversation can run through both:
 *
 *  - `system`/`init` before the first turn (session, model, permission mode);
 *  - thinking and words (`assistant` messages), then each of `prompts`: a `tool_use`, and unless the session runs in
 *    bypass mode a `control_request` `can_use_tool` the host must answer with a `control_response` (allow runs the
 *    tool, deny goes on without it; an allow's `setMode` changes the mode); its `tool_result`;
 *  - `workMs` (default 800) of work, longer while `hold`; a `control_request` `interrupt` ends the turn at once
 *    (answered with a `control_response`, then a `result` of subtype `error_during_execution`);
 *  - `apiError`: the turn ends as one the API refused: an `assistant` message with `error` and the text, then a
 *    `result` with `is_error: true`;
 *  - `limit`: the turn ends as one the plan's limit refused, `rate_limit_event` first when `resetsAt` is given. What a real
 *    refusal leaves in the conversation is not known: `keeps` plays both;
 *  - otherwise the answer goes to the Inbox through the MCP server named `plannotator` in `--mcp-config` (its env's
 *    `FAKE_INBOX_MCP_URL`: the test's stand-in for `plannotator inbox mcp`), in the local fake's words:
 *    `Done: <the person's first line> (<PLANNOTATOR_LAUNCH>) [<tool> <outcome>, …]`, then `result` `success`.
 *
 * The messages of a conversation are lines in `$HOME/.claude/projects/-work/<id>.jsonl`, as Claude Code's transcript has them.
 * A session is kept in `$HOME/.fake-claude/<id>`: `--session-id` of one that exists, or `--resume` of one that does
 * not, fails as Claude Code does (stderr, exit 1). stdin's end ends the process (0); SIGTERM ends it with 143.
 * `-p <words>` with no session is one question of its own (the host's check of the sign-in): refused as a turn is while
 * the sign-in is, else `OK`; logged apart from the starts.
 * Every start (argv, cwd, the whole env), turn text and control message is logged in the state folder. The real
 * Claude Code is never run.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { endsWithTest } from "./ends-with-test";
import { INBOX_PERMISSION_ALLOW_ONCE } from "../../packages/core/inbox-permission";
import { InboxStore } from "../../packages/shared/inbox/store";
import { writeInboxRegistry } from "../../packages/shared/inbox/registry";
import { boatFleet } from "../../packages/server/inbox-boat-fleet";
import { boatStreams } from "../../packages/server/inbox-boat-streams";
import { createInboxLaunch } from "../../packages/server/inbox-launch";
import { createLaunchBoat, type LaunchBoatTools, type LaunchBoatWork } from "../../packages/server/inbox-launch-boat";
import { createInboxVibeWake } from "../../packages/server/inbox-vibe-wake";
import { createRunSteps, type RunSteps } from "../../packages/server/inbox-run-steps";
import { fakeBoat, FAKE_BOAT_KEY } from "./fake-boat";
import { installFakeClaude, type FakeClaudeConfig } from "./fake-claude";
import { stubBridge } from "./stub-bridge";
import { writeWhole } from "./write-whole";

export interface FakeClaudeStreamPrompt {
  tool_name: string;
  tool_input?: Record<string, unknown>;
  permission_suggestions?: Record<string, unknown>[];
}

export interface FakeClaudeStreamConfig {
  workMs?: number;
  hold?: boolean;
  prompts?: FakeClaudeStreamPrompt[];
  apiError?: { error: string; text: string } | null;
  answer?: string;
  /** Speak no thinking and no words of its own (only tools and the answer). */
  quiet?: boolean;
  /**
   * Each turn leaves a background shell running for `ms` (`background_tasks_changed`, `task_started`), as Claude Code
   * 2.1.350 says it; at its end the list is empty again and the agent takes a turn of its own (`system`/`init`, words,
   * `result`), with no line from the host, as Claude Code does.
   */
  background?: { ms: number } | null;
  /** A process started before this moment (ms) holds a sign-in boat revoked: its turns fail as Claude Code's do then. */
  revokedBefore?: number | null;
  /** `false`: a message refused for the sign-in as its turn began is not kept in the conversation (what a real refusal leaves is not known); `"queued"`: kept as one taken into a running turn is. */
  revokedKeeps?: boolean | "queued";
  /** The login's limit refuses every turn (`startedBefore`: of a process started before then, ms). `keeps`: the message stays in the conversation. */
  limit?: { text: string; resetsAt?: number; keeps: boolean; startedBefore?: number } | null;
  /** How long `--resume` takes to say that it finds no conversation. */
  noConversationMs?: number;
  /** After each turn's `result`, a background agent's line (`parent_tool_use_id` set), as one might stream between turns. */
  subAgentAfter?: boolean;
  /** Claude Code takes a message and does not say so: `"late"`, only once it is interrupted; `"never"`, not before it ends. */
  replay?: "late" | "never";
  /** What is written to it now is never read. */
  deaf?: boolean;
}

/** Claude Code's words for a turn whose sign-in was revoked (seen on boat 2026-12-16). */
export const FAKE_CLAUDE_REVOKED = "Failed to authenticate: OAuth token revoked. Set CLAUDE_CODE_OAUTH_TOKEN to a new token from `claude setup-token`, or unset it and run `claude auth login`.";

export interface FakeClaudeStreamStart {
  pid: number;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface FakeClaudeStream {
  bin: string;
  state: string;
  set(config: FakeClaudeStreamConfig): void;
  starts(): FakeClaudeStreamStart[];
  /** Every turn's text, in order, with its session. */
  turns(): { session: string; text: string }[];
  /** Every line the host wrote that was not a turn (control responses, interrupts). */
  inputs(): Record<string, any>[];
  /** The checks of the sign-in alone (`-p` with no session), and whether each was refused. */
  probes(): { argv: string[]; refused: boolean }[];
  /** How many messages with `words` the conversation in a machine's `home` has. */
  inConversation(home: string, session: string, words: string): number;
  /** The turns the agent took by itself, at a background job's end (`background`). */
  ownTurns(): { session: string }[];
  alive(pid: number): boolean;
}

const SCRIPT = String.raw`
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const STATE = process.env.FAKE_CLAUDE_STREAM_STATE;
const argv = process.argv.slice(2);
const log = (file, value) => fs.appendFileSync(path.join(STATE, file), JSON.stringify(value) + "\n");
const config = () => { try { return JSON.parse(fs.readFileSync(path.join(STATE, "config.json"), "utf8")); } catch { return {}; } };
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
if (argv[0] === "--version") { process.stdout.write("2.1.400 (Claude Code)\n"); process.exit(0); }
const sessions = path.join(process.env.HOME || process.cwd(), ".fake-claude");
fs.mkdirSync(sessions, { recursive: true });
const fresh = flag("--session-id");
const resumed = flag("--resume");
const session = fresh || resumed;
const refusedAt = (at) => { const before = config().revokedBefore; return before && at < before; };
if (!session && argv[0] === "-p") {
  const refused = refusedAt(Date.now());
  log("probes.jsonl", { argv, refused: !!refused });
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: !!refused, result: refused ? "Failed to authenticate: OAuth token revoked." : "OK" }) + "\n");
  process.exit(refused ? 1 : 0);
}
if (!session || argv.indexOf("-p") < 0 || flag("--input-format") !== "stream-json" || flag("--output-format") !== "stream-json") {
  process.stderr.write("fake claude: not a stream-json session\n");
  process.exit(2);
}
log("starts.jsonl", { pid: process.pid, argv, cwd: process.cwd(), env: { ...process.env } });
if (fresh && fs.existsSync(path.join(sessions, fresh))) { process.stderr.write("Error: Session ID " + fresh + " is already in use.\n"); process.exit(1); }
if (resumed && !fs.existsSync(path.join(sessions, resumed))) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, config().noConversationMs || 0); process.stderr.write("No conversation found with session ID: " + resumed + "\n"); process.exit(1); }
fs.appendFileSync(path.join(sessions, session), "");
let mode = flag("--permission-mode") || "default";
const model = flag("--model") || "claude-default";
let mcp = {};
try { mcp = (JSON.parse(flag("--mcp-config") || "{}").mcpServers || {}); } catch {}
const inbox = mcp.plannotator || null;
process.on("SIGTERM", () => process.exit(143));
const out = (value) => process.stdout.write(JSON.stringify({ session_id: session, uuid: crypto.randomUUID(), ...value }) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ids = 0;
const waiting = new Map();
let interrupted = null;
const turns = [];
const took = new Set(fs.readFileSync(path.join(sessions, session), "utf8").split("\n").filter(Boolean));
const unsaid = [];
const replay = (uuid) => config().replay ? void unsaid.push(uuid) : says(uuid);
const says = (uuid) => uuid && argv.includes("--replay-user-messages") && process.stdout.write(JSON.stringify({ type: "user", uuid, session_id: session, isReplay: true, parent_tool_use_id: null, message: { role: "user", content: [] } }) + "\n");
let running = false;
let initSaid = false;
const startedAt = Date.now();
const tick = String.fromCharCode(96);
const REVOKED = "Failed to authenticate: OAuth token revoked. Set CLAUDE_CODE_OAUTH_TOKEN to a new token from " + tick + "claude setup-token" + tick + ", or unset it and run " + tick + "claude auth login" + tick + ".";
let jobs = 0;
// What a refused turn left in the conversation: its message, and the tools it ran. "Go on where you left off." takes it up.
const cutFile = path.join(sessions, session + ".cut");
const transcript = path.join(sessions, "../.claude/projects/-work", session + ".jsonl");
const saysTo = (text, uuid) => { fs.mkdirSync(path.dirname(transcript), { recursive: true }); fs.appendFileSync(transcript, JSON.stringify({ parentUuid: null, type: "user", message: { role: "user", content: [{ type: "text", text }] }, uuid, sessionId: session }) + "\n"); };
const cutOff = (value) => fs.writeFileSync(cutFile, JSON.stringify(value));
/** A background shell of the turn's, and at its end the agent's own turn. */
function leaveBackground(ms) {
  const id = "b" + (++jobs);
  out({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: id, task_type: "local_bash", description: "Run the long tests" }] });
  out({ type: "system", subtype: "task_started", task_id: id, is_backgrounded: true, task_type: "local_bash", description: "Run the long tests" });
  setTimeout(() => {
    out({ type: "system", subtype: "task_notification", task_id: id, status: "completed" });
    out({ type: "system", subtype: "background_tasks_changed", tasks: [] });
    turns.push({ own: true });
    void drain();
  }, ms);
}
async function ownTurn() {
  log("own-turns.jsonl", { session });
  out({ type: "system", subtype: "init", cwd: process.cwd(), model, permissionMode: mode, tools: ["Bash"], mcp_servers: [] });
  const revokedBefore = config().revokedBefore;
  if (revokedBefore && startedAt < revokedBefore) {
    cutOff({ own: true });
    out({ type: "assistant", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: REVOKED }] }, error: "authentication_failed", parent_tool_use_id: null });
    return out({ type: "result", subtype: "success", is_error: true, result: REVOKED, num_turns: 1 });
  }
  out({ type: "assistant", message: { role: "assistant", model, content: [{ type: "text", text: "The long tests passed." }] }, parent_tool_use_id: null });
  const until = Date.now() + (config().workMs ?? 800);
  while (Date.now() < until || config().hold) await sleep(50);
  out({ type: "result", subtype: "success", is_error: false, result: "The long tests passed.", num_turns: 1 });
}

const ask = (request) => new Promise((resolve) => {
  const request_id = "req_" + (++ids);
  waiting.set(request_id, resolve);
  process.stdout.write(JSON.stringify({ type: "control_request", request_id, request }) + "\n");
});

async function turn({ text, uuid }) {
  log("turns.jsonl", { session, text });
  replay(uuid);
  interrupted = null;
  if (!initSaid) { initSaid = true; out({ type: "system", subtype: "init", cwd: process.cwd(), model, permissionMode: mode, tools: ["Bash", "Read", "Edit", "Write"], mcp_servers: inbox ? [{ name: "plannotator", status: "connected" }] : [] }); }
  const c = config();
  const header = /^Plannotator Inbox: .*\((msg_\w+)\)$/m.exec(text);
  let replyTo = header ? header[1] : null;
  let words = text;
  const cut = !header && /Go on where you left off\./.test(text) && fs.existsSync(cutFile) ? JSON.parse(fs.readFileSync(cutFile, "utf8")) : null;
  if (header) { words = text.slice(header.index).split("\n\n").slice(1).join("\n\n").split("\n\n[for context")[0]; }
  let first = words.split("\n")[0].slice(0, 60);
  if (cut && !cut.own) ({ first, replyTo } = cut);
  const limit = c.limit && (!c.limit.startedBefore || startedAt < c.limit.startedBefore) ? c.limit : null;
  if (c.revokedKeeps === false && c.revokedBefore && startedAt < c.revokedBefore) {
    if (!fs.existsSync(transcript)) fs.rmSync(path.join(sessions, session), { force: true });
    out({ type: "assistant", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: REVOKED }] }, error: "authentication_failed", parent_tool_use_id: null });
    return out({ type: "result", subtype: "success", is_error: true, result: REVOKED, num_turns: 1 });
  }
  if (c.revokedKeeps === "queued") fs.mkdirSync(path.dirname(transcript), { recursive: true }), fs.appendFileSync(transcript, JSON.stringify({ parentUuid: null, type: "attachment", attachment: { type: "queued_command", prompt: text }, uuid, sessionId: session }) + "\n");
  else if (!limit || limit.keeps) saysTo(text, uuid);
  if (limit) {
    if (limit.keeps) cutOff(cut || { first, replyTo });
    else if (!fs.existsSync(transcript)) fs.rmSync(path.join(sessions, session), { force: true });
    if (limit.resetsAt) out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: limit.resetsAt, rateLimitType: "five_hour" } });
    out({ type: "assistant", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: limit.text }] }, error: "rate_limit", parent_tool_use_id: null });
    return out({ type: "result", subtype: "success", is_error: true, result: limit.text, num_turns: 1 });
  }
  if (!c.quiet) out({ type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: "Reading the request." }] }, parent_tool_use_id: null });
  const outcomes = (cut && cut.outcomes) || [];
  for (const spec of (cut ? [] : c.prompts) || []) {
    if (interrupted) break;
    const id = "toolu_" + crypto.randomBytes(6).toString("hex");
    out({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: spec.tool_name, input: spec.tool_input || {} }] }, parent_tool_use_id: null });
    let outcome = "ran";
    if (mode !== "bypassPermissions") {
      const answer = await Promise.race([ask({ subtype: "can_use_tool", tool_name: spec.tool_name, input: spec.tool_input || {}, permission_suggestions: spec.permission_suggestions || [], tool_use_id: id }), new Promise((r) => { const t = setInterval(() => interrupted && (clearInterval(t), r(null)), 50); })]);
      if (!answer) break;
      outcome = answer.behavior === "allow" ? "ran" : "denied";
      for (const u of (answer.behavior === "allow" && answer.updatedPermissions) || []) if (u && u.type === "setMode") mode = u.mode;
    }
    outcomes.push(spec.tool_name + " " + outcome);
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: outcome === "ran" ? "ok\nfinished" : "The person denied it.", is_error: outcome !== "ran" }] }, parent_tool_use_id: null, tool_use_result: outcome === "ran" ? { stdout: "ok\nfinished", stderr: "" } : "Error: denied" });
  }
  const until = Date.now() + (c.workMs ?? 800);
  while (!interrupted && (Date.now() < until || config().hold)) await sleep(50);
  if (interrupted) return out({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"], num_turns: 1 });
  // Revoked while the turn ran, too.
  const revokedBefore = config().revokedBefore;
  const apiError = revokedBefore && startedAt < revokedBefore ? { error: "authentication_failed", text: REVOKED } : c.apiError || null;
  if (apiError) {
    if (apiError.text === REVOKED) cutOff(cut || { first, replyTo, outcomes });
    out({ type: "assistant", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: apiError.text }] }, error: apiError.error, parent_tool_use_id: null });
    return out({ type: "result", subtype: "success", is_error: true, result: apiError.text, num_turns: 1 });
  }
  if (cut) fs.rmSync(cutFile, { force: true });
  const tools = outcomes.length ? " [" + outcomes.join(", ") + "]" : "";
  const body = (c.answer || "Done") + ": " + first + " (" + ((inbox && inbox.env && inbox.env.PLANNOTATOR_LAUNCH) || "no launch") + ")" + tools;
  if (inbox && inbox.env && inbox.env.FAKE_INBOX_MCP_URL && replyTo) {
    const id = "toolu_" + crypto.randomBytes(6).toString("hex");
    out({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "mcp__plannotator__send_message", input: { body, reply_to: replyTo } }] }, parent_tool_use_id: null });
    await fetch(inbox.env.FAKE_INBOX_MCP_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body, reply_to: replyTo, agent_session: session, project_path: process.cwd() }) }).then((r) => r.text()).catch(() => {});
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "sent" }] }, parent_tool_use_id: null });
  }
  if (!c.quiet) out({ type: "assistant", message: { role: "assistant", model, content: [{ type: "text", text: body }], usage: { input_tokens: 1000, cache_read_input_tokens: 300000, cache_creation_input_tokens: 38000, output_tokens: 1000 } }, parent_tool_use_id: null });
  // A sub-agent's size is its own.
  if (!c.quiet) out({ type: "assistant", message: { role: "assistant", model: "small", content: [], usage: { input_tokens: 9, output_tokens: 1 } }, parent_tool_use_id: "toolu_sub" });
  if (c.background) leaveBackground(c.background.ms);
  out({ type: "result", subtype: "success", is_error: false, result: body, num_turns: 1, modelUsage: { small: { contextWindow: 200000 }, [model]: { contextWindow: 1000000 } } });
  // A background agent's line between turns: not a turn of the agent's own.
  if (c.subAgentAfter) setTimeout(() => out({ type: "assistant", message: { role: "assistant", model: "small", content: [{ type: "text", text: "Still checking." }] }, parent_tool_use_id: "toolu_bg" }), 100);
}

async function drain() {
  if (running) return;
  running = true;
  while (turns.length) {
    const next = turns.shift();
    await (next.own ? ownTurn() : turn(next));
  }
  running = false;
}

let buffer = "";
process.stdin.on("data", (chunk) => {
  if (config().deaf) return;
  buffer += chunk.toString("utf8");
  for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message.type === "user") {
      const content = message.message && message.message.content;
      const text = typeof content === "string" ? content : (content || []).filter((p) => p.type === "text").map((p) => p.text).join("\n");
      if (message.uuid && took.has(message.uuid)) { replay(message.uuid); continue; }
      if (message.uuid) { took.add(message.uuid); fs.appendFileSync(path.join(sessions, session), message.uuid + "\n"); }
      turns.push({ text, uuid: message.uuid });
      void drain();
      continue;
    }
    log("inputs.jsonl", message);
    if (message.type === "control_response") {
      const r = message.response || {};
      const resolve = waiting.get(r.request_id);
      if (resolve) { waiting.delete(r.request_id); resolve(r.response || {}); }
    } else if (message.type === "control_request" && message.request && message.request.subtype === "interrupt") {
      interrupted = true;
      turns.length = 0;
      if (config().replay === "late") for (const uuid of unsaid.splice(0)) says(uuid);
      process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: message.request_id } }) + "\n");
    }
  }
});
process.stdin.on("end", async () => {
  while (running) await sleep(20);
  process.exit(0);
});
`;

export function installFakeClaudeStream(dir: string): FakeClaudeStream {
  const bin = join(dir, "bin");
  const state = join(dir, "state");
  mkdirSync(bin, { recursive: true });
  mkdirSync(state, { recursive: true });
  const script = join(dir, "fake-claude-stream.cjs");
  writeFileSync(script, endsWithTest() + SCRIPT);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nFAKE_CLAUDE_STREAM_STATE='${state}' exec '${process.execPath}' '${script}' "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  writeFileSync(join(state, "config.json"), "{}");
  const lines = <T>(name: string): T[] => {
    const file = join(state, name);
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .slice(0, -1)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  };
  return {
    bin,
    state,
    set: (config) => writeWhole(join(state, "config.json"), JSON.stringify(config)),
    starts: () => lines<FakeClaudeStreamStart>("starts.jsonl"),
    turns: () => lines<{ session: string; text: string }>("turns.jsonl"),
    inputs: () => lines<Record<string, any>>("inputs.jsonl"),
    probes: () => lines<{ argv: string[]; refused: boolean }>("probes.jsonl"),
    inConversation: (home, session, words) => {
      const file = join(home, ".claude", "projects", "-work", `${session}.jsonl`);
      return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line.includes(words)).length : 0;
    },
    ownTurns: () => lines<{ session: string }>("own-turns.jsonl"),
    alive(pid) {
      try {
        process.kill(pid, 0); // inbox-guard: own child (the fake claude)
        return true;
      } catch {
        return false;
      }
    },
  };
}

// ── One world for a Claude Code conversation, here (today's host with tests/helpers/fake-claude, polling a stand-in of
// the Inbox's bridge) or on the fake boat (the stream fake above): the same engine, store and routes, so the two
// threads and run lines can be compared word for word. ──


const REPO = resolvePath(import.meta.dir, "..", "..");

export async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; await Bun.sleep(20)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

/** What both fakes play, in the local fake's terms (its `prompts`, `workMs`, `hold`, `apiError`). */
export type ClaudeWorldConfig = Pick<FakeClaudeConfig, "workMs" | "hold" | "apiError"> & { prompts?: FakeClaudeStreamPrompt[] } & Pick<FakeClaudeStreamConfig, "background" | "revokedBefore" | "revokedKeeps" | "subAgentAfter" | "replay" | "deaf" | "limit" | "noConversationMs">;

export interface ClaudeWorldOptions {
  onBoat: boolean;
  work?: LaunchBoatWork;
  /** The agent's Inbox tools there; absent: a stand-in that reaches this world's `send_message`. */
  tools?: LaunchBoatTools;
  choice?: { model?: string; effort?: string };
  runSteps?: RunSteps;
  /** How long before each try for a renewed sign-in (`LaunchBoat.signInTries`), in ms. */
  signInTries?: readonly number[];
  /** The engine's clock (the run line's "silent"). */
  now?: () => number;
  boatLinked?: () => boolean;
  cleanup: (undo: () => void | Promise<void>) => void;
}

export async function claudeWorld(options: ClaudeWorldOptions) {
  const { onBoat, cleanup } = options;
  const root = realpathSync(mkdtempSync(join(tmpdir(), `claude-${onBoat ? "boat" : "here"}-`)));
  cleanup(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataDir, folder] = ["home", "data", "project"].map((name) => join(root, name)) as [string, string, string];
  for (const dir of [join(home, ".claude"), dataDir, folder]) mkdirSync(dir, { recursive: true });
  // Plannotator's plugin on (launch needs its mod here), and the person's own Claude settings: neither may go to boat.
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true }, env: { PERSONS_SETTING: "stays-here" } }));
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const local = installFakeClaude({ bin: join(root, "fake-claude", "bin"), state: join(root, "fake-claude", "state"), config: { workMs: 300 } });
  const stream = installFakeClaudeStream(join(root, "fake-stream"));
  const path = `${onBoat ? stream.bin : join(root, "fake-claude", "bin")}:/usr/bin:/bin`;
  const store = InboxStore.open(dataDir);
  const runSteps = options.runSteps ?? createRunSteps();
  const project = store.ensureProject({ name: "project", root: folder });

  // The permission hook here: Plannotator's own, from source (`<self> inbox permission-hook`).
  const hook = join(root, "permission-hook.ts");
  writeFileSync(hook, `import { runPermissionHook } from ${JSON.stringify(join(REPO, "apps/hook/server/inbox-permission-hook.ts"))};\nawait runPermissionHook(process.env.PLANNOTATOR_DATA_DIR!);\n`);

  let launch!: ReturnType<typeof createInboxLaunch>;
  // `send_message` as the Inbox's MCP server takes it, for either fake.
  const sendMessage = (a: { body: string; reply_to: string; agent_session: string }) =>
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: a.agent_session, name: "Claude Code" }, body: a.body, reply_to: a.reply_to, idempotency_key: `mcp-${a.agent_session}-${a.reply_to}` });
  const bridge = onBoat ? null : stubBridge(dataDir, store);
  const bridgePort = bridge ? (JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8")) as { port: number }).port : 0;
  const front = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/fake-mcp") return (sendMessage((await req.json()) as never), Response.json({ ok: true }));
      if (url.pathname === "/mcp") {
        const call = (await req.json()) as { id: number; params: { arguments: { body: string; reply_to: string; agent_session: string } } };
        sendMessage(call.params.arguments);
        return Response.json({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: "sent" }] } });
      }
      const permission = await launch.permissionRoute(req, url.pathname);
      if (permission) return permission;
      return fetch(`http://127.0.0.1:${bridgePort}${url.pathname}`, { method: req.method, headers: req.headers, body: await req.text() }).catch(() => new Response("gone", { status: 503 }));
    },
  });
  cleanup(() => void front.stop(true));
  if (bridge) cleanup(() => bridge.stop());
  // First of all: no fake session of today's host polls past the end.
  cleanup(() => void local.stopAll());
  writeInboxRegistry(dataDir, { v: 1, pid: process.pid, port: front.port!, url: `http://127.0.0.1:${front.port}`, version: "0.0.0", token: "t".repeat(40), serverSession: "srv", startedAt: new Date().toISOString() });

  const boat = await fakeBoat({ path });
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const wait = () => Bun.sleep(5);
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait });
  cleanup(async () => {
    for (const start of stream.starts()) if (stream.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake claude)
    boat.stop();
    streams.close();
    fleet.close();
  });
  const tools: LaunchBoatTools = options.tools ?? {
    ready: async (_place, l) => ({ command: "plannotator", args: ["inbox", "mcp"], env: { PLANNOTATOR_LAUNCH: l.id, FAKE_INBOX_MCP_URL: `http://127.0.0.1:${front.port}/fake-mcp` } }),
    ended: () => {},
  };
  let wake!: ReturnType<typeof createInboxVibeWake>;
  const makeLaunch = () => createInboxLaunch({
    store,
    live: bridge ? { runStateOf: bridge.runStateOf } : { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path, PERSONS_SECRET: "stays-here" }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: [process.execPath, hook],
    runSteps,
    lookAgain: (started) => {
      if (started) wake.startedAgain(started);
      void wake.sweep();
    },
    ...(options.boatLinked ? { boatLinked: options.boatLinked } : {}),
    ...(options.now ? { now: options.now } : {}),
    boat: (launchDir) => createLaunchBoat({ calls: { key: FAKE_BOAT_KEY, fetch: boat.fetch, streams, wait }, fleet, launchDir, ...(options.work ? { work: options.work } : {}), tools, ...(options.signInTries ? { signInTries: options.signInTries } : {}), home: (id) => boat.machines.get(id)!.home }),
  });
  launch = makeLaunch();
  cleanup(() => launch.stop());
  /** The Inbox stops as quitting does; `start` is the next one on the same folder. */
  const stopInbox = () => (wake.stop(), launch.stop(), { start: () => void ((launch = makeLaunch()), (wake = makeWake()), void launch.threadsGone()) });
  // The wake that hands a launched Claude Code on boat its items as turns (inbox.ts makes the same one).
  const makeWake = () => createInboxVibeWake({
    store,
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: "" }) as never,
    deliver: (session, text, item) => launch.deliver("claude-code", session, text, item),
    launched: () => new Set(store.launchedRoots().filter((m) => m.launch?.agent === "claude-code" && m.launch.boat && !m.launch.deleted_at && m.to?.host === "claude-code").map((m) => m.to!.session)),
    agent: { host: "claude-code", name: "Claude Code", claimDir: "claude-boat-deliver" },
    confirms: true,
    ...(options.now ? { now: options.now } : {}),
    log: () => {},
  });
  wake = makeWake();
  cleanup(() => wake.stop());
  const look = () => (launch.sweep(true), void wake.sweep());

  const set = (config: ClaudeWorldConfig) => {
    local.configure({ prompts: [], hold: false, apiError: null, workMs: 300, ...config } as FakeClaudeConfig);
    stream.set({ prompts: [], hold: false, apiError: null, workMs: 300, ...config });
  };
  set({});
  const target = launch.target({ launch: { agent: "claude-code", project_id: project.id, ...(options.choice ?? {}) } as never })!;
  const prepared = await launch.prepare(target, { name: "Tidy", body: "Please APPROVE this.", resolveProject: async () => project });
  const begin = (body = "Please APPROVE this.") => {
    const first = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: "first", thread_name: "Tidy", launch: { ...prepared.launch, ...(onBoat ? { boat: true as const } : {}) } }).message;
    launch.begin(first);
    return first;
  };
  return {
    root, home, dataDir, folder, store, project, local, stream, boat, look, set, begin, front, runSteps, stopInbox,
    get launch() {
      return launch;
    },
  };
}

export type ClaudeWorld = Awaited<ReturnType<typeof claudeWorld>>;

/** The thread as the person reads it: who wrote, which host, the words, and each question's prompt, choices and state. */
export const threadOf = (w: ClaudeWorld, rootId: string) =>
  w.store.threadMessageIds(rootId).map((id) => {
    const m = w.store.message(id)!;
    return { by: m.author.kind, host: m.author.kind === "agent" ? m.author.host : null, body: m.body, questions: w.store.questionsOf(id).map((q) => ({ prompt: q.prompt, choices: q.choices.map((c) => c.label), state: q.state })) };
  });

/** The first open permission card of the thread, answered with `choice` as the window does. */
export async function answerCard(w: ClaudeWorld, rootId: string, choice = INBOX_PERMISSION_ALLOW_ONCE): Promise<void> {
  const card = await until("the permission card", () => (w.look(), w.store.threadMessageIds(rootId).find((id) => w.store.questionsOf(id).some((q) => q.state === "open"))));
  const q = w.store.questionsOf(card)[0]!;
  const saved = w.store.savePicks(card, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [choice] } }], { unsentOnly: true, confirmFull: false });
  w.store.sendReply(card, { idempotency_key: `answer-${card}`, questions: [{ key: q.key, revision: saved[0]!.revision }] });
}

const BASH = { tool_name: "Bash", tool_input: { command: "npm test", description: "Run the tests" }, permission_suggestions: [{ type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName: "Bash", ruleContent: "npm test" }] }] };

/** A launch's Stop, as the window presses it. */
export const pressStop = (w: ClaudeWorld, launchId: string) =>
  w.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/stop`, "local");

/**
 * One conversation with what an ordinary one has: a permission card answered, the answer, a working turn, Stop, a
 * reply after it, and a turn that failed. Each run line (its times and ids left out) and the thread at the end.
 */
export async function claudeConversation(w: ClaudeWorld) {
  const seen: { what: string; run: unknown }[] = [];
  w.set({ prompts: [BASH] });
  const first = w.begin();
  const run = () => w.launch.runOf(first.id);
  const line = async (what: string) => {
    const r = await run();
    seen.push({ what, run: r && { ...r, since: undefined, started_at: undefined, last_output_at: undefined, id: undefined } });
  };
  let replies = 0;
  const reply = (body: string) => {
    w.store.sendReply(first.id, { idempotency_key: `reply-${++replies}`, words: body });
    w.look();
  };
  await until("the card", () => (w.look(), w.store.threadMessageIds(first.id).some((id) => w.store.questionsOf(id).length > 0)));
  await line("waiting for permission");
  await answerCard(w, first.id);
  await until("the answer", () => (w.look(), threadOf(w, first.id).some((m) => m.body.startsWith("Done: Please APPROVE"))));
  await until("idle", async () => (w.look(), (await run()) === null));
  await line("idle");
  w.set({ hold: true });
  reply("SLOW one");
  await until("working", async () => (w.look(), (await run())?.state === "working"));
  await line("working");
  await pressStop(w, first.launch!.id);
  await until("stopped", async () => (w.look(), (await run())?.state === "stopped"));
  await line("stopped");
  w.set({ apiError: { error: "overloaded", text: "API Error: The model is overloaded." } });
  reply("Go on.");
  await until("the failure's note", () => (w.look(), threadOf(w, first.id).some((m) => m.body.includes("overloaded"))));
  await until("failed", async () => (w.look(), (await run())?.state === "failed"));
  await line("failed");
  return { first, seen, thread: threadOf(w, first.id) };
}

/** The two conversations' words with what may differ taken out: ids, the folder, and (here only) the attach command. */
export function claudeConversationsCompared(here: { w: ClaudeWorld; said: Awaited<ReturnType<typeof claudeConversation>> }, there: { w: ClaudeWorld; said: Awaited<ReturnType<typeof claudeConversation>> }) {
  const attach = (seen: { run: unknown }[]) => seen.flatMap((s) => (s.run ? [(s.run as { attach_command?: string | null }).attach_command ?? null] : []));
  const commands = { here: attach(here.said.seen), there: attach(there.said.seen) };
  const plain = (side: typeof here) =>
    JSON.stringify({ seen: side.said.seen.map((s) => ({ ...s, run: s.run && { ...(s.run as object), attach_command: undefined } })), thread: side.said.thread }, null, 1)
      .replaceAll(side.said.first.launch!.id, "LAUNCH")
      .replaceAll(side.w.folder, "FOLDER")
      .replaceAll(/msg_\w+/g, "MSG")
      // The card's way to a Terminal, which no one can open on a machine there: its choice and its line (asserted apart).
      .replaceAll(/\(line \d+\)/g, "(line N)")
      .replaceAll("\\n- [ ] Approve in Terminal", "")
      .replaceAll(/,\s*"Approve in Terminal"/g, "")
      .replaceAll("Then: Approve it in Claude Code, in Terminal.\\n\\n", "");
  return { commands, here: plain(here), there: plain(there) };
}
