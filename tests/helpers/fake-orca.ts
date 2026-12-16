/**
 * A stand-in `orca` command (no Orca is ever run), modelled on Orca 1.4.281's public CLI as its source declares it
 * (github.com/stablyai/orca at v1.4.281):
 *
 * - `orca status --json` (src/cli/runtime/status/status.ts): `{ ok: true, result: { app: { running }, runtime:
 *   { state, reachable } } }`, with `reachable: false` and state "not_running" when Orca is closed.
 * - `orca repo list --json` / `orca repo add --path <abs> [--kind folder] --json` (src/cli/projects/repo.ts,
 *   repo-format.ts): `{ ok: true, result: { repos: [{ id, displayName, path }] } }` / `{ ok: true, result: { repo } }`.
 * - `orca agent launch --agent <id> [--worktree <selector>] [--prompt <text>] [--model <id>] [--effort <level>]
 *   [--surface chat|terminal] [--focus] [--retry-launch <operationId>] [--json]` (src/cli/specs/agent-launch.ts; the
 *   flags it allows, and "--effort requires --model"): `{ ok: true, result: { outcome: { kind: "structured", sessionId,
 *   handle }, worktreeId, receipt, prompt, operationId } }` (src/shared/agent-launch/contracts/agent-launch-intent.ts,
 *   src/cli/agents/agent-launch-request.ts).
 * - `orca agent show orca_session_id:<id> --json` (src/cli/specs/agent-conversations.ts, src/cli/agents/
 *   agent-conversations.ts): `{ ok: true, result: { orcaSessionId, kind: "chat" | "terminal", places: [row] } }`
 *   (src/shared/agent-conversations/agent-conversation-contracts.ts `AgentShowResult`), `places` empty when it is open
 *   in no workspace. An id Orca has no agent for is refused (the code here is the stand-in's own).
 * - `orca orchestration send --subject <text> [--to <address>] [--from <handle>] [--type <type>] [--body <text> |
 *   --body-file <path|->] [--json]` (src/cli/specs/orchestration.ts, orchestration-send-flags.ts: the flags it allows,
 *   the required --subject, the --type values; src/cli/orchestration/messages/message-send-handler.ts): `{ ok: true,
 *   result: { messageId } }` (its `sendFields`). Each mail taken is kept in `mail.jsonl` with its body as it arrived.
 * - A refusal with `--json` (src/cli/output/cli-error.ts `reportCliError`): `{ ok: false, error: { code, message } }`
 *   on stdout, exit 1. Orca closed: code `runtime_unavailable`.
 *
 * Every call is recorded (argv and the names of the env it got) in `<dir>/calls.jsonl`; `state.json` says whether Orca
 * is open, its projects, and a refusal code for `agent launch`.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeOrcaState {
  running: boolean;
  repos: { id: string; displayName: string; path: string }[];
  /** `agent launch` answers with this refusal code instead. */
  refuseLaunch?: string;
  /**
   * `orca worktree list --repo id:<repo> --json`'s workspaces, by project id (Orca's CLI reference documents the
   * call; the fields of its answer are not in this repo, so these are the stand-in's guess: `id`, `path`, `branch`,
   * `displayName`). `agent launch --worktree id:<id>` selects one of them.
   */
  worktrees?: Record<string, { id: string; path: string; branch?: string; displayName?: string }[]>;
  /** `worktree list` answers after this many ms. */
  worktreeDelayMs?: number;
  /** The chats and terminal agents Orca knows, by their Orca session id; `open`: open in a workspace now; `state`: its place's (AgentStatusState, src/shared/agent-status/contracts/agent-status-types.ts), "done" when absent. */
  chats?: Record<string, { kind: "chat" | "terminal"; open: boolean; state?: "working" | "blocked" | "waiting" | "done" }>;
  /** The chats `agent launch` made, by its `--retry-launch` id (kept by the stand-in). */
  made?: Record<string, string>;
  /** Launches made with no `--retry-launch` (each a new chat). */
  unkeyed?: number;
  /** The next this many `agent launch` calls make the chat, then lose the reply (`loseAs`: Orca's "outcome unknown" error, "hang": no answer, "garbage": no JSON). */
  loseReply?: number;
  loseAs?: "unknown" | "hang" | "garbage";
  /** `orca status` answers after this many ms. */
  statusDelayMs?: number;
  /** `result.prompt.outcome` of a launch (agent-launch-intent.ts); "journaled" when absent. */
  promptOutcome?: "not-delivered" | "unconfirmed";
  /** `orchestration send` answers with this refusal code instead. */
  refuseSend?: string;
  /** `orchestration send` answers after this many ms (a wait, not a busy loop): past the caller's limit, no answer. */
  sendDelayMs?: number;
  /** `agent launch --surface chat` runs it in a terminal instead (as Orca does with no chat runtime). */
  terminal?: true;
  /** `orca status` reports this as `runtime.appVersion` (as a running Orca may). */
  version?: string;
  /**
   * An Orca older than 1.4.265 (github.com/stablyai/orca at v1.4.259, src/cli/arguments/args.ts): no `agent show`
   * ("Unknown command: …") and no `orchestration send --body-file` ("Unknown flag --body-file for command: …"), both
   * `invalid_argument`. Starting a chat works as on a newer one.
   */
  old?: true;
}

/** One mail `orchestration send` took (`mail.jsonl`): the body as it arrived (`--body-file -`: from stdin). */
export interface FakeOrcaMail {
  to: string;
  from?: string;
  subject?: string;
  body?: string;
  /** The turn the chat gets: the body in Orca's mail banner, with its `[Reply: orca orchestration reply …]` line. */
  turn?: string;
}

export interface FakeOrcaCall {
  argv: string[];
  env: string[];
  cwd: string;
}

export const FAKE_ORCA_SESSION = "3540ecf3-47c3-4876-b825-81bf5d6b3595";

const SCRIPT = String.raw`
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const dir = join(dirname(process.argv[1]), "..", "orca-state");
const argv = process.argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ argv, env: Object.keys(process.env).sort(), cwd: process.cwd() }) + "\n");
const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
const out = (body, code = 0) => { console.log(JSON.stringify(body, null, 2)); process.exit(code); };
let hanging = false;
const refuse = (code, message) => out({ id: "x", ok: false, error: { code, message } }, 1);
const flag = (name) => { const at = argv.indexOf("--" + name); return at >= 0 ? argv[at + 1] : undefined; };
const command = argv.filter((a) => !a.startsWith("--")).slice(0, 2).join(" ");
if (command === "status") {
  // A slow Orca: the answer comes after this long (a wait, not a busy loop).
  if (state.statusDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.statusDelayMs);
  out({ id: "x", ok: true, result: { app: { running: state.running, pid: state.running ? 1 : null }, runtime: { state: state.running ? "ready" : "not_running", reachable: state.running, runtimeId: state.running ? "r1" : null, ...(state.running && state.version ? { appVersion: state.version } : {}) }, graph: { state: state.running ? "ready" : "not_running" } }, _meta: { runtimeId: "r1" } });
}
if (!state.running) refuse("runtime_unavailable", "Orca isn't running right now.");
if (command === "repo list") out({ id: "x", ok: true, result: { repos: state.repos }, _meta: { runtimeId: "r1" } });
if (command === "worktree list") {
  // A slow Orca: the answer comes after this long (a wait, not a busy loop).
  if (state.worktreeDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.worktreeDelayMs);
  const repo = (flag("repo") || "").replace(/^id:/, "");
  if (!state.repos.some((r) => r.id === repo)) refuse("selector_not_found", "No project matches id:" + repo);
  out({ id: "x", ok: true, result: { worktrees: (state.worktrees || {})[repo] || [] }, _meta: { runtimeId: "r1" } });
}
if (argv[0] === "repo" && argv[1] === "add") {
  const repo = { id: "repo-" + (state.repos.length + 1), displayName: flag("path").split("/").pop(), path: flag("path") };
  state.repos.push(repo);
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  out({ id: "x", ok: true, result: { repo }, _meta: { runtimeId: "r1" } });
}
if (argv[0] === "agent" && argv[1] === "launch") {
  const allowed = new Set(["agent", "worktree", "prompt", "model", "effort", "surface", "focus", "retry-launch", "json"]);
  for (const a of argv.slice(2)) if (a.startsWith("--") && !allowed.has(a.slice(2))) refuse("invalid_argument", "Unknown flag " + a);
  if (flag("effort") !== undefined && flag("model") === undefined) refuse("invalid_argument", "--effort requires --model");
  const worktree = flag("worktree") ?? "";
  const byId = worktree.startsWith("id:") && Object.values(state.worktrees || {}).some((list) => list.some((w) => w.id === worktree.slice(3)));
  if (!byId && (!worktree.startsWith("path:") || !state.repos.some((r) => r.path === worktree.slice(5)))) refuse("selector_not_found", "No workspace matches " + worktree);
  if (state.refuseLaunch) {
    // The host's refusal. With --retry-launch the CLI reads every call as a replay (agent-launch-request.ts:
    // replayed = launch.operationId !== undefined), and agent-launch-replay-refusal.ts maps a replay's
    // invalid_argument, a taken pane or session (codes not modelled here), and method_not_found / forbidden /
    // agent_launch_replay_unsupported to "unknown"; agent-launch-recovery.ts then answers Orca's unknown, with an
    // invalid_argument's own words after its sentence. Every other code is passed on as it is.
    const replayUnknown = ["invalid_argument", "method_not_found", "forbidden", "agent_launch_replay_unsupported"];
    if (flag("retry-launch") !== undefined && replayUnknown.includes(state.refuseLaunch)) {
      const said = "Orca could not confirm the launch outcome; the agent may already be running and the prompt may already be submitted.";
      out({ id: "x", ok: false, error: { code: "agent_session_operation_unknown", message: state.refuseLaunch === "invalid_argument" ? said + " Orca said no." : said, data: { launchOutcome: "unknown", retrySafe: true, operationId: flag("retry-launch"), cause: "Orca said no." } } }, 1);
    }
    refuse(state.refuseLaunch, "Orca said no.");
  }
  // --retry-launch: the id's form (agent-launch-request.ts, parseAgentSessionOperationTimestamp), and each id runs at
  // most once: a later call gets the recorded answer (agent-launch-replay.ts). Without one, every call makes a chat.
  const op = flag("retry-launch");
  if (op !== undefined && !/^\d{13}-[0-9a-f]{32}$/.test(op)) refuse("invalid_argument", "Malformed --retry-launch operation ID");
  state.made = state.made || {};
  let sessionId = op !== undefined ? state.made[op] : undefined;
  if (sessionId === undefined) {
    const count = Object.keys(state.made).length + (state.unkeyed || 0);
    sessionId = count === 0 ? "${FAKE_ORCA_SESSION}" : "${FAKE_ORCA_SESSION}-" + (count + 1);
    if (op !== undefined) state.made[op] = sessionId;
    else state.unkeyed = (state.unkeyed || 0) + 1;
    state.chats = { ...(state.chats || {}), [sessionId]: { kind: "chat", open: true } };
    writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  }
  // The chat is made; the reply then is lost (agent-launch-recovery.ts's wrapped error), or never comes.
  const lose = state.loseReply || 0;
  if (lose > 0) {
    state.loseReply = lose - 1;
    writeFileSync(join(dir, "state.json"), JSON.stringify(state));
    if (state.loseAs === "garbage") { console.log("Error: socket hang up"); process.exit(1); }
    if (state.loseAs !== "hang") out({ id: "x", ok: false, error: { code: "agent_session_operation_unknown", message: "Orca could not confirm the launch outcome; the agent may already be running and the prompt may already be submitted.", data: { launchOutcome: "unknown", retrySafe: true, operationId: op } } }, 1);
    // "hang": no answer at all (the Inbox's time limit ends it).
    hanging = true;
    setTimeout(() => process.exit(0), 60000);
  } else if (state.terminal) {
    // No chat here (agent-launch-intent.ts, isAgentLaunchChatFallback): Orca opens it in a terminal and types the prompt.
    out({ id: "x", ok: true, result: { outcome: { kind: "terminal", handle: "term_1" }, worktreeId: "wt-1", receipt: { mode: "terminal", preferred: "structured", reason: "chat_runtime_not_installed", detail: "Opened in a terminal because the chat runtime is not installed." }, prompt: { delivery: "submit", outcome: "handed-to-terminal" }, ...(op ? { operationId: op } : {}) }, _meta: { runtimeId: "r1" } });
  } else out({ id: "x", ok: true, result: { outcome: { kind: "structured", sessionId, handle: "structured-agent-session-" + sessionId, tabId: "structured-agent-session-" + sessionId }, worktreeId: "wt-1", receipt: { mode: "structured", preferred: "structured", reason: "requested", detail: "Opened as a chat because you asked for one." }, prompt: state.promptOutcome === "not-delivered" || state.promptOutcome === "unconfirmed" ? { delivery: "submit", outcome: state.promptOutcome } : { delivery: "submit", outcome: "journaled", messageId: "m1" }, ...(op ? { operationId: op } : {}) }, _meta: { runtimeId: "r1" } });
}
const chatOf = (address) => (address && address.startsWith("orca_session_id:") ? (state.chats || {})[address.slice(16)] : undefined);
if (state.old && argv[0] === "agent" && argv[1] === "show") refuse("invalid_argument", "Unknown command: " + argv.filter((a) => !a.startsWith("--")).join(" "));
if (state.old && argv[0] === "orchestration" && argv[1] === "send" && argv.includes("--body-file")) refuse("invalid_argument", "Unknown flag --body-file for command: orchestration send");
if (argv[0] === "agent" && argv[1] === "show") {
  const address = argv.slice(2).find((a) => !a.startsWith("--"));
  const chat = chatOf(address);
  if (!chat) refuse("agent_not_found", "No agent " + address);
  out({ id: "x", ok: true, result: { orcaSessionId: address.slice(16), kind: chat.kind, places: chat.open ? [{ orcaSessionId: address.slice(16), kind: chat.kind, agent: "claude", state: chat.state || "done", worktreeId: "wt-1", workspace: "shop", paneKey: "p1", title: null, lastAssistantMessage: null, updatedAt: 1 }] : [] }, _meta: { runtimeId: "r1" } });
}
if (argv[0] === "orchestration" && argv[1] === "send") {
  const allowed = new Set(${JSON.stringify(["to", "chat", "item", "file", "on", "on-client", "run", "from", "subject", "body", "body-file", "type", "priority", "thread-id", "payload", "task-id", "dispatch-id", "dispatch-capability", "retry-request", "outcome", "files-modified", "report-path", "phase", "json", "full", "environment"])});
  for (const a of argv.slice(2)) if (a.startsWith("--") && !allowed.has(a.slice(2))) refuse("invalid_argument", "Unknown flag " + a);
  if (flag("subject") === undefined) refuse("invalid_argument", "Missing required --subject");
  const types = ["status", "dispatch", "worker_done", "merge_ready", "escalation", "handoff", "decision_gate", "question"];
  if (flag("type") !== undefined && !types.includes(flag("type"))) refuse("invalid_argument", "Invalid --type");
  const body = flag("body-file") === "-" ? readFileSync(0, "utf8") : flag("body");
  if (state.refuseSend) refuse(state.refuseSend, "Orca said no.");
  if (state.sendDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.sendDelayMs);
  const chat = chatOf(flag("to"));
  if (!chat || !chat.open) refuse("recipient_not_found", "No agent " + flag("to"));
  // Orca makes it mail, not a plain turn: the chat's turn is the body inside Orca's banner and its reply line
  // (src/main/runtime/orchestration/mailbox/formatting/message-formatting.ts; the probe of Orca 1.4.282 saw the same).
  const messageId = "msg_" + Date.now();
  const sender = flag("from") || "unknown";
  const turn = ["──── From: " + sender.toUpperCase() + " (" + sender + ") (" + (flag("type") || "status") + ") ────", "Subject: " + flag("subject"), ...(body ? [body] : []), "[Reply: orca orchestration reply --id " + messageId + " --from " + flag("to") + ' --body "..."]', "─".repeat(60)].join("\n");
  appendFileSync(join(dir, "mail.jsonl"), JSON.stringify({ to: flag("to"), from: flag("from"), subject: flag("subject"), body, turn }) + "\n");
  // The answer as Orca 1.4.282 gives it: no id, no _meta.
  out({ ok: true, result: { messageId } });
}
if (!hanging) refuse("invalid_argument", "Unknown command " + command);
`;

/**
 * Writes the stand-in as `<binDir>/<name>` (`orca`, or Linux's `orca-ide`) and its state in `dir`. `binFolder`: the
 * folder under `root` it goes in (`bin` with root `<home>/Applications/Orca.app/Contents/Resources`: the Mac app's own).
 */
export function makeFakeOrca(root: string, state: FakeOrcaState, name = process.platform === "linux" ? "orca-ide" : "orca", binFolder = "orca-bin") {
  const binDir = join(root, binFolder);
  const dir = join(root, "orca-state");
  for (const d of [binDir, dir]) mkdirSync(d, { recursive: true });
  const bin = join(binDir, name);
  writeFileSync(bin, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  writeFileSync(join(dir, "calls.jsonl"), "");
  return {
    binDir,
    dir,
    bin,
    calls: (): FakeOrcaCall[] => (existsSync(join(dir, "calls.jsonl")) ? readFileSync(join(dir, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as FakeOrcaCall) : []),
    mail: (): FakeOrcaMail[] => (existsSync(join(dir, "mail.jsonl")) ? readFileSync(join(dir, "mail.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as FakeOrcaMail) : []),
    state: (): FakeOrcaState => JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as FakeOrcaState,
    set: (next: Partial<FakeOrcaState>) => writeFileSync(join(dir, "state.json"), JSON.stringify({ ...(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as FakeOrcaState), ...next })),
    note: (line: string) => appendFileSync(join(dir, "notes.txt"), `${line}\n`),
  };
}
