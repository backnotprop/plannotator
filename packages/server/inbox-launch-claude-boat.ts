/**
 * Claude Code on boat (inbox-launch-boat.ts): the `claude-code` launches with `boat`, as Codex's already run there.
 *
 * Here a launched Claude Code runs under `claude --bg` and its plugin polls this Inbox, which a boat machine can't reach.
 * So on boat it is one long-lived process per session that speaks JSON lines both ways (Claude Code's CLI reference
 * and Agent SDK docs, code.claude.com/docs/en/cli-reference and /en/agent-sdk/typescript):
 *
 *   claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio
 *          (--session-id <uuid> | --resume <uuid>) [--model M] [--effort E] [--permission-mode P]
 *          --settings <json> [--mcp-config <json>]
 *
 * - A turn is one `{"type":"user","message":{"role":"user","content":[{"type":"text","text":…}]}}` line; it ends with
 *   the `result` line (`is_error` with the API's own words: the failed turn's note, as the transcript's here).
 * - A permission question comes as `{"type":"control_request","request_id","request":{"subtype":"can_use_tool",
 *   "tool_name","input","permission_suggestions","tool_use_id"}}` and is answered with `{"type":"control_response",
 *   "response":{"subtype":"success","request_id","response":{"behavior":"allow","updatedInput","updatedPermissions"}
 *   | {"behavior":"deny","message"}}}`: the same card as the hook's here (inbox-launch-claude-permission.ts's terms), and
 *   the decision the hook would print (`inboxPermissionDecisionFor`).
 * - Stop interrupts a running turn (`{"type":"control_request","request_id","request":{"subtype":"interrupt"}}`), then
 *   closes stdin; a reply after it starts the process again on the same session (`--resume`).
 * - The steps come from the `assistant` and `user` messages in the words the plugin's mod uses (`ctx.steps.claude`).
 *
 * Nothing of this computer goes over: no login shell, no settings file, no folder of the person's but the one the
 * launch's code is put in. A machine asleep between turns reads idle, and the next turn starts it again on the same
 * session; asleep during a turn, that turn is lost, as when a process here is killed.
 *
 * `claudeWithBoat` makes one `claude-code` host of today's local one and this: every launch with `boat` goes here.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  INBOX_PERMISSION_NO_LONGER_WAITING,
  inboxLaunchFullPermissions,
  inboxPermissionDecisionFor,
  isPassThroughTool,
  type InboxPermissionEvent,
  type InboxPermissionOptions,
  type InboxPermissionQuestion,
} from "@plannotator/core/inbox-permission";
import { launchChoiceArgs } from "@plannotator/core/inbox-launch-choice";
import type { InboxLaunchRecord, InboxMessage } from "@plannotator/core/inbox-types";
import { writeAgentFileAtomic } from "./agent-files";
import { closeChildInput, writeToChild } from "./child-input";
import { powerShellLiteral } from "./inbox-launch-windows";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { boatStartLasts, boatStartWords, type BoatSeat } from "./inbox-launch-boat";
import { CLAUDE_PLAN_LIMIT } from "./inbox-launch-claude";
import { CLAUDE_NAME, claudePermissionTerms } from "./inbox-launch-claude-permission";
import type { LaunchChild, LaunchHost, LaunchHostContext, LaunchHostDelivery, LaunchHostPermissions, LaunchHostResult, LaunchLive, LaunchPermissionContext, LaunchTurnError, LaunchTurnText } from "./inbox-launch-host";
import { createLaunchQuestions, openPermissionQuestions } from "./inbox-launch-permission";
import { claudeLimitClock } from "./inbox-limit-clock";

const CLAUDE = "claude-code" as const;
/** The MCP server's name in the agent's config, the plugin's. */
export const CLAUDE_BOAT_MCP_SERVER = "plannotator";
/**
 * What it may do without asking, as here: every tool of the Inbox's server (there each has its own name, where the
 * plugin has one tool for all), and reading the files the person sent (inbox-launch-boat-files.ts).
 */
const ALLOWED = [`mcp__${CLAUDE_BOAT_MCP_SERVER}`, "Read(~/.plannotator/files/**)"];
/** How long a start waits for the process to fail at once (a flag refused, a session id taken) before it is started. */
type StartCode = "failed" | "lasting" | "lost" | "gone";
const START_SETTLE_MS = 300;
/** The same for one whose last process found no conversation there, after that wait: so its next is known to have failed. */
const LOST_SETTLE_MS = 15_000;
const STOP_MS = 5_000;
/** The times one message wakes or starts an agent that does not last until it has it. */
const WAKES = 2;
/** How long a turn's words may be on their way before boat is asked whether the machine is still up, and again. */
const ASK_MS = 5_000;
const LINE_MAX = 32 * 1024 * 1024;

/**
 * A turn refused because the Claude sign-in its process holds is no longer good. boat renews the sign-in of its
 * environment by itself: the old one stops at once, and the new one reaches a machine up to minutes later
 * (`waitForSignIn`).
 */
export const signInRefused = (text: string): boolean => /OAuth token (?:has been )?revoked|OAuth token has expired|Failed to authenticate|authentication_error/i.test(text);

/** How long before each try for the renewed sign-in, from the refusal on: about 20 minutes in all. */
const SIGN_IN_TRIES_MS = [0, 30_000, 60_000, 120_000, 180_000, 240_000, 300_000, 300_000];
export const SIGN_IN_STILL_REFUSED = "The cloud machine's Claude sign-in is still being refused. Try again in a while.";
/** One small question outside the session. No hooks, plugins or MCP servers run for it. */
const SIGN_IN_CHECK = ["claude", "-p", "Reply with OK.", "--model", "haiku", "--safe-mode", "--no-session-persistence", "--tools", "", "--output-format", "json"];
const SIGN_IN_CHECK_MS = 60_000;

/** A turn that waits for the renewed sign-in, as kept in the launch's folder (`waitForSignIn`). */
interface SignInWait {
  /** Since when the turn runs (ms). */
  since: number;
  /** The tries made. */
  tries: number;
  items: string[];
  taken: number;
  tookId: string | null;
}

/** Longer than any window of a plan: a time further off is not one. */
const LIMIT_MAX_MS = 32 * 24 * 60 * 60_000;
/** Refused this soon after the time it was to have room again: the clocks differ, and it is that time, not the next day's. */
const LIMIT_JUST_PAST_MS = 10 * 60_000;
/** When the limit ends: as the stream said it (`end`, ms), else its words with a time zone in them; null: not said. */
export function limitEndOf(end: number | null, text: string, at: number): string | null {
  if (end === null) return claudeLimitClock(text, at - LIMIT_JUST_PAST_MS, true);
  return end > at - LIMIT_JUST_PAST_MS && end - at < LIMIT_MAX_MS ? new Date(end).toISOString() : null;
}
/**
 * Which of these messages a session's conversation has, by their ids in it, then `ok`; or `none` (its file is nowhere
 * in Claude Code's folder). Only messages count, one taken into a running turn too (`queued_command`): Claude Code also
 * notes there what only waits.
 */
const HAS_MESSAGES = [
  "set -f; IFS='\n'",
  'files=$(find -L "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" -type f -name "$1.jsonl" 2>/dev/null); shift',
  '[ -n "$files" ] || { echo none; exit; }; for file in $files; do [ -r "$file" ] || exit 1; done',
  'for one; do grep -hF -e \'"type":"user"\' -e \'"type":"queued_command"\' $files | grep -qF -e "$one" && echo "$one"; done; echo ok',
].join("\n");
const NO_CONVERSATION = /No conversation found/i;

/** Why the Inbox ended a process (null: it ended on its own). */
type Ending = "stop" | "restart" | "close";

type Json = Record<string, any>;

interface Pending {
  requestId: string;
  event: InboxPermissionEvent;
  /** Null: no card (a pass-through tool): it waits, as Claude Code's own dialog does here. */
  messageId: string | null;
  question: InboxPermissionQuestion | null;
  terms: InboxPermissionOptions;
}

/** What the next Inbox needs of a turn that runs as this one stops (`LaunchChild.keep`). */
interface Left {
  since: number;
  queued: number;
  run: number;
  mode: string | null;
  taken: number;
  tookId: string | null;
  tookAt: number | null;
  sending: Sending | null;
  /** The messages in this turn, by delivery id. */
  items: string[];
  signInTries?: number;
}

/** A turn's line on its way to Claude Code, until it says it has it. It takes a `uuid` once, so the line can go again. */
interface Sending {
  uuid: string;
  line: Json;
}

/** The messages of the line written last, kept in the launch's folder until Claude Code says that it has it. */
interface Unconfirmed {
  session: string;
  uuid: string;
  items: string[];
}

interface ClaudeProcess {
  launchId: string;
  session: string;
  child: LaunchChild;
  exited: boolean;
  exitCode: number | null;
  ending: Ending | null;
  /** Its machine fell asleep between turns: still this idle agent; the next turn starts it again. */
  asleep: boolean;
  /** The turn running now, since when (ms). */
  turn: { since: number } | null;
  /** Resolved when no turn runs. */
  idle: Promise<void>;
  wentIdle: () => void;
  sending: Sending | null;
  /** The messages in the turn it took last, by delivery id. */
  items: string[];
  /** Claude Code has what was `sending`. */
  has: () => void;
  /** Turns written and not yet ended (one queued behind the running one included). */
  queued: number;
  mode: string | null;
  polls: number;
  outputAt: number | null;
  /** The size of its conversation, and what its model can hold once a turn said so. */
  holds?: { tokens: number; window: number | null; model: string };
  openTools: Map<string, string>;
  pending: Map<string, Pending>;
  /** The error the last turn ended in, until the next one starts. */
  failed: LaunchTurnError | null;
  /** The API's words for this turn's error, from its `assistant` message, kept for its `result`. */
  turnError: string | null;
  taken: number;
  tookId: string | null;
  tookAt: number | null;
  idleSince: number | null;
  interrupting: boolean;
  /** This process's number among the session's: a request id (`req_1`) of a resumed process is not an earlier one's. */
  run: number;
  /** The lines of its output handled. */
  lines: number;
  /** An earlier Inbox's (`takeUp`): while its turn runs its output may still be on its way again. */
  takenUp?: true;
  /** Its background work open now (`background_tasks_changed`): a shell or an agent it left running past its turn. */
  background: number;
  /** The tries for a renewed sign-in behind the turn it has: refused again, they are counted on. */
  signInTries?: number;
  /** The messages its conversation has with no answer: refused (its sign-in, its login's limit), or never confirmed (`Unconfirmed`). */
  unanswered?: string[];
  /** When the limit its login is on ends (ms), as the stream said it; null: not said, or on none. */
  limitEnd: number | null;
  /** The refused messages its conversation doesn't have, as looked for when it started: told again. */
  missing?: string[];
  stderr: string;
  ended: Promise<number>;
}

const newProcess = (launchId: string, session: string, child: LaunchChild): ClaudeProcess => ({
  launchId, session, child, exited: false, exitCode: null, ending: null, asleep: false, turn: null, idle: Promise.resolve(), wentIdle: () => {},
  sending: null, items: [], has: () => {}, queued: 0, mode: null, polls: 0, outputAt: null, openTools: new Map(), pending: new Map(), failed: null,
  turnError: null, taken: 0, tookId: null, tookAt: null, idleSince: null, interrupting: false, run: 0, lines: 0, background: 0, limitEnd: null, stderr: "", ended: child.exited,
});

/** A turn's line, with a `uuid` of its own. */
const userLine = (session: string, text: string): Json & { uuid: string } => ({ type: "user", uuid: randomUUID(), message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null, session_id: session });

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.flatMap((part) => (part && typeof part === "object" && (part as Json).type === "text" && typeof (part as Json).text === "string" ? [(part as Json).text as string] : [])).join(" ")
      : "";

const lastLine = (output: unknown): string | undefined => {
  if (typeof output !== "string") return undefined;
  return output.split("\n").map((line) => line.trim()).filter(Boolean).at(-1);
};

/** A tool's end in the mod's words (apps/hook/hooks/mod/run-steps.ts `toolEnd`): a command's last line, an edit's counts. */
export function claudeStreamToolEnd(id: string, tool: string | undefined, block: Json, structured: unknown): Json {
  const failed = block.is_error === true;
  if (failed) {
    const line = lastLine(textOf(block.content) || (typeof block.content === "string" ? block.content : ""));
    return { kind: "tool_end", id, failed: true, ...(line ? { detail: line } : {}) };
  }
  const record = structured && typeof structured === "object" ? (structured as Json) : null;
  if (tool === "Bash" && record) {
    const line = lastLine(record.stdout) ?? lastLine(record.stderr);
    return { kind: "tool_end", id, failed: false, ...(line ? { detail: line } : {}) };
  }
  const patch = record?.structuredPatch;
  if (Array.isArray(patch)) {
    let add = 0;
    let del = 0;
    for (const hunk of patch) for (const line of (hunk as Json)?.lines ?? []) if (typeof line === "string") line.startsWith("+") ? add++ : line.startsWith("-") ? del++ : 0;
    if (add || del) return { kind: "tool_end", id, failed: false, detail: `+${add} −${del}` };
  }
  return { kind: "tool_end", id, failed: false };
}

/** A tool's input as the mod gives it to a step: its text fields, 500 characters each. */
const stepInput = (input: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(input && typeof input === "object" ? (input as Json) : {}).flatMap(([key, value]) => (typeof value === "string" ? [[key, value.slice(0, 500)]] : [])));

/** The steps of one stream message, in the mod's words (`InboxBridgeStep`). */
export function claudeStreamSteps(message: Json, tools: Map<string, string>): Json[] {
  if (message.parent_tool_use_id) return [];
  const content = message.message?.content;
  if (!Array.isArray(content)) return [];
  const steps: Json[] = [];
  for (const part of content as Json[]) {
    if (message.type === "assistant") {
      if (part.type === "thinking" && typeof part.thinking === "string") steps.push({ kind: "words", as: "thinking", text: part.thinking });
      else if (part.type === "text" && typeof part.text === "string" && !message.error) steps.push({ kind: "words", as: "writing", text: part.text });
      else if (part.type === "tool_use" && typeof part.id === "string" && typeof part.name === "string") {
        tools.set(part.id, part.name);
        steps.push({ kind: "tool", id: part.id, name: part.name, input: stepInput(part.input) });
      }
    } else if (message.type === "user" && part.type === "tool_result" && typeof part.tool_use_id === "string") {
      const tool = tools.get(part.tool_use_id);
      tools.delete(part.tool_use_id);
      steps.push(claudeStreamToolEnd(part.tool_use_id, tool, part, message.tool_use_result));
    }
  }
  return steps;
}

/** The argv of a launch's process: a new session on `session`, or `resume` of it. */
export function claudeBoatArgv(launch: InboxLaunchRecord, session: string, resume: boolean, seat: Pick<BoatSeat, "inbox"> | null, model: string | null = null): string[] {
  const mode = inboxLaunchFullPermissions(launch) ? "bypassPermissions" : launch.own_mode ? null : "auto";
  const settings = {
    ...(model ? { model } : {}),
    permissions: { allow: ALLOWED, ...(mode === "auto" ? { defaultMode: "default" } : {}) },
    enableAllProjectMcpServers: true,
  };
  return [
    "claude",
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    // It says each message back once it has it: only then is one delivered.
    "--replay-user-messages",
    "--permission-prompt-tool",
    "stdio",
    resume ? "--resume" : "--session-id",
    session,
    ...launchChoiceArgs(CLAUDE, { model: launch.model, effort: launch.effort }),
    ...(launch.bypass_available === true ? ["--allow-dangerously-skip-permissions"] : []),
    ...(mode ? ["--permission-mode", mode] : []),
    "--settings",
    JSON.stringify(settings),
    ...(seat?.inbox ? ["--mcp-config", JSON.stringify({ mcpServers: { [CLAUDE_BOAT_MCP_SERVER]: { type: "stdio", ...seat.inbox } } })] : []),
  ];
}

/** Claude Code on boat as a `LaunchHost`, for `claude-code` launches with `boat` only (`claudeWithBoat`). */
export function createClaudeBoatLaunchHost(ctx: LaunchHostContext) {
  /** The running (or last) process of each session. */
  const procs = new Map<string, ClaudeProcess>();
  /** Starts under way (a resume), by session. */
  const spawning = new Map<string, Promise<unknown>>();
  /**
   * The turns that wait for a renewed sign-in, by session: what stands for the session's process meanwhile, asleep and
   * in its turn. This and the launch's `sign-in-wait.json`, for the next Inbox, are all there is of the wait; both go
   * together, when the turn is on a new process, given up or stopped.
   */
  const waits = new Map<string, ClaudeProcess>();
  let threads: LaunchPermissionContext | null = null;
  let questions: ReturnType<typeof createLaunchQuestions> | null = null;
  let failures = 0;
  /** This Inbox stops (`close`). */
  let closing = false;
  let closes!: () => void;
  const closed = new Promise<void>((resolve) => (closes = resolve));

  const running = (session: string): ClaudeProcess | null => {
    const p = waits.get(session) ?? procs.get(session);
    return p && !p.exited ? p : null;
  };
  /** The messages of turns its sign-in or its login's limit refused, not answered since (the engine's `limit_pause` holds the limit's). */
  const refusedItems = (launchId: string, p: ClaudeProcess | undefined): string[] => [
    ...new Set([...(p?.unanswered ?? []), ...(threads?.rootOf(launchId)?.launch?.limit_pause?.items ?? []).map((item) => item.id)]),
  ];
  /** Its first message was refused and it wrote nothing: it had no conversation to lose, and begins under its own id. */
  const neverBegan = (launch: InboxLaunchRecord, p: ClaudeProcess | undefined): boolean => {
    const root = threads?.rootOf(launch.id);
    const pause = root?.launch?.limit_pause;
    if (!root || ![...(p?.unanswered ?? []), ...(pause && pause.phase !== "cancelled" ? pause.items.map((item) => item.id) : [])].includes(root.id)) return false;
    const { store } = threads!;
    return !store.threadMessageIds(root.thread_id).some((id) => {
      const author = store.message(id)?.author;
      return author?.kind === "agent" && author.session === launch.session_ref;
    });
  };
  /** Its login has no room and nothing runs on it: a process started now has the login boat has now. */
  const spent = (p: ClaudeProcess): boolean => p.failed?.limit === true && !p.turn && p.pending.size === 0 && p.background === 0;
  const write = (p: ClaudeProcess, message: Json): boolean => writeToChild(p.child.stdin, `${JSON.stringify(message)}\n`);
  const rootOf = (p: ClaudeProcess): InboxMessage | null => threads?.rootOf(p.launchId) ?? null;

  const respond = (p: ClaudeProcess, requestId: string, response: Json) => {
    if (!p.exited && !p.asleep) write(p, { type: "control_response", response: { subtype: "success", request_id: requestId, response } });
  };
  /** Every open card of the process is withdrawn: its turn ended, or the process. */
  const withdrawPending = (p: ClaudeProcess, deny: boolean) => {
    for (const pending of p.pending.values()) {
      if (deny) respond(p, pending.requestId, { behavior: "deny", message: "The person stopped this session." });
      if (pending.messageId) questions?.withdraw(pending.messageId, INBOX_PERMISSION_NO_LONGER_WAITING);
    }
    p.pending.clear();
  };

  /** It outlives this Inbox: the next one hears its output again from here (`takeUp`), its cards and steps the same ones. */
  const keepTurn = (p: ClaudeProcess) =>
    p.child.keep?.(p.lines, { since: p.turn!.since, queued: p.queued, run: p.run, mode: p.mode, taken: p.taken, tookId: p.tookId, tookAt: p.tookAt, sending: p.sending, items: p.items, ...(p.signInTries ? { signInTries: p.signInTries } : {}) } satisfies Left);
  const turnBegins = (p: ClaudeProcess) => {
    if (p.turn) return;
    p.turn = { since: Date.now() };
    p.idle = new Promise((resolve) => (p.wentIdle = resolve));
    p.failed = null;
    p.turnError = null;
    p.idleSince = null;
    ctx.boat?.turn(p.launchId, true);
    keepTurn(p);
    ctx.steps?.claude(p.launchId, [{ kind: "turn_start" }]);
    threads?.onChange();
  };
  const turnEnds = (p: ClaudeProcess) => {
    if (!p.turn) return;
    p.turn = null;
    p.openTools.clear();
    p.idleSince = Date.now();
    withdrawPending(p, false);
    ctx.steps?.claude(p.launchId, [{ kind: "turn_end" }]);
    ctx.boat?.turn(p.launchId, false);
    p.child.keep?.(p.lines, null);
    p.wentIdle();
    threads?.onChange();
  };

  /** A `can_use_tool`: the card the hook would ask here, with the same terms. */
  const asked = (p: ClaudeProcess, requestId: string, request: Json) => {
    const root = rootOf(p);
    const launch = root?.launch;
    const event: InboxPermissionEvent = {
      session_id: p.session,
      tool_name: String(request.tool_name ?? ""),
      tool_input: request.input && typeof request.input === "object" ? request.input : {},
      cwd: launch?.folder ?? null,
      permission_suggestions: Array.isArray(request.permission_suggestions) ? request.permission_suggestions.filter((s: unknown) => s && typeof s === "object") : [],
      permission_mode: p.mode,
    };
    if (!root || !launch || !questions || !event.tool_name) return respond(p, requestId, { behavior: "deny", message: "The Plannotator Inbox could not ask the person." });
    // No Terminal reaches its machine, and an allow from here always counts there: the choices without Terminal's.
    const terms = { ...claudePermissionTerms(launch, event), allowHere: true, onceOnly: false, terminal: false, note: null, handoff: null };
    const options: InboxPermissionOptions = { shownPath: ctx.displayFolder, fullPermissions: launch.bypass_available === true && !terms.full, ...terms };
    // ExitPlanMode and AskUserQuestion: the hook leaves them to Claude Code's own dialog here. No one can open it there.
    if (isPassThroughTool(event)) {
      const how = event.tool_name === "ExitPlanMode" ? "Send them the plan" : "Ask them";
      return respond(p, requestId, { behavior: "deny", message: `The person can't see this dialog. ${how} with the Plannotator Inbox's send_message tool instead; their reply comes as your next turn.` });
    }
    if (questions.allowedBefore(root, event, options)) return respond(p, requestId, { behavior: "allow", updatedInput: event.tool_input });
    void (async () => {
      const target = await questions!.targetNow(root, event);
      const question = questions!.questionFor(root, event, { ...options, ...target });
      const messageId = questions!.ask(root, event, `${p.session}-${p.run}-${requestId}`.replace(/[^A-Za-z0-9_-]/g, "-"), question);
      // Not one the card can show whole: Claude Code's own dialog decides here; none can there, so it is denied.
      if (!messageId) return respond(p, requestId, { behavior: "deny", message: "This can't be answered in the Inbox." });
      if (p.exited || !p.turn) return questions!.withdraw(messageId, INBOX_PERMISSION_NO_LONGER_WAITING);
      p.pending.set(requestId, { requestId, event, messageId, question, terms: options });
      threads?.onChange();
    })();
  };

  const recordTaken = (p: ClaudeProcess) => {
    for (const id of p.items) {
      try {
        threads?.store.recordDelivery(id, { host: CLAUDE, session: p.session, together: p.items.length });
      } catch {
        // Gone, or no longer this session's.
      }
    }
    threads?.onChange();
  };

  const onMessage = (p: ClaudeProcess, message: Json) => {
    p.polls += 1;
    if (message.type === "control_request") {
      if (message.request?.subtype === "can_use_tool" && typeof message.request_id === "string") asked(p, message.request_id, message.request);
      else if (typeof message.request_id === "string") write(p, { type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "The Plannotator Inbox does not answer this." } });
      return;
    }
    if (message.type === "control_response") return;
    if (message.type === "user" && message.isReplay === true) {
      const confirmed = unconfirmed(p.launchId)?.uuid === message.uuid;
      if (confirmed) rmSync(unconfirmedFile(p.launchId), { force: true });
      if (p.sending ? p.sending.uuid !== message.uuid : !confirmed) return;
      // No `deliver` waits for it: the Inbox that sent them is gone, or Stop ended it.
      if (p.takenUp || !p.sending) recordTaken(p);
      p.sending = null;
      if (p.turn) keepTurn(p);
      return p.has();
    }
    if (message.type === "system" && message.subtype === "init") {
      if (typeof message.permissionMode === "string") p.mode = message.permissionMode;
      return;
    }
    // The whole list each time one begins or ends. While any is open its machine stays up: its end starts a turn.
    if (message.type === "system" && message.subtype === "background_tasks_changed") {
      const open = Array.isArray(message.tasks) ? message.tasks.length : 0;
      if (open > 0 !== p.background > 0) ctx.boat?.background?.(p.launchId, open > 0);
      p.background = open;
      return;
    }
    if (message.type === "rate_limit_event") {
      const { status, resetsAt } = message.rate_limit_info ?? {};
      p.limitEnd = status === "rejected" && Number.isFinite(resetsAt) ? resetsAt * (resetsAt < 1e12 ? 1_000 : 1) : null;
      return;
    }
    if (message.type === "assistant" || message.type === "user") {
      // A turn of its own: Claude Code answers a background job's end by itself, with no line from the Inbox.
      // A sub-agent's line is not one: its work is the background hold's, and it has no `result` of its own.
      if (message.type === "assistant" && !message.parent_tool_use_id && !p.turn && !p.exited) {
        p.items = [];
        turnBegins(p);
      }
      p.outputAt = Date.now();
      const usage = message.type === "assistant" && !message.parent_tool_use_id ? message.message?.usage : null;
      if (usage) {
        // All this request read and wrote is what the next one holds.
        const tokens = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"].reduce((sum, key) => sum + (Number(usage[key]) || 0), 0);
        p.holds = { tokens, window: p.holds?.window ?? null, model: String(message.message.model ?? "") };
        ctx.facts?.conversation(p.launchId, { tokens, window: p.holds.window }, false);
      }
      if (message.type === "assistant" && message.error) p.turnError = textOf(message.message?.content) || String(message.error);
      const steps = claudeStreamSteps(message, new Map(p.openTools));
      if (steps.length) ctx.steps?.claude(p.launchId, steps);
      if (!message.parent_tool_use_id) {
        for (const part of Array.isArray(message.message?.content) ? message.message.content : []) {
          if (message.type === "assistant" && part?.type === "tool_use" && typeof part.id === "string") p.openTools.set(part.id, String(part.name));
          if (message.type === "user" && part?.type === "tool_result") p.openTools.delete(part.tool_use_id);
        }
      }
      return;
    }
    if (message.type === "result") {
      if (p.holds) {
        p.holds.window = Number(message.modelUsage?.[p.holds.model]?.contextWindow) || p.holds.window;
        ctx.facts?.conversation(p.launchId, { tokens: p.holds.tokens, window: p.holds.window }, true);
      }
      p.queued = Math.max(0, p.queued - 1);
      // The person's Stop interrupted it: no failure of its own.
      if (message.is_error === true && !p.interrupting) {
        const text = p.turnError ?? (typeof message.result === "string" && message.result ? message.result : Array.isArray(message.errors) ? message.errors.join(" ") : "");
        const key = typeof message.uuid === "string" && /^[A-Za-z0-9-]{1,64}$/.test(message.uuid) ? message.uuid : `boat-${p.session}-${++failures}`;
        ctx.startLog(p.launchId, `claude ${p.session}: the turn ended with an error: ${text.slice(0, 2000)}`);
        const launch = signInRefused(text) && !p.ending ? rootOf(p)?.launch : undefined;
        if (launch) {
          const kept = waitOf(p);
          p.queued = 0;
          // In the same tick: the session reads busy throughout.
          turnEnds(p);
          waitForSignIn(launch, p.session, kept);
          return;
        }
        const at = Date.now();
        const limit = CLAUDE_PLAN_LIMIT.test(text);
        if (limit && p.items.length > 0) p.unanswered = p.items;
        turnEnds(p);
        p.failed = { key, text, at, ...(limit ? { limit: true, item: p.items.length > 0 ? p.tookId : null, resets_at: limitEndOf(p.limitEnd, text, at) } : {}) };
      } else {
        delete p.signInTries;
        delete p.unanswered;
        turnEnds(p);
      }
      p.interrupting = false;
      // One written while this turn ran begins now (Claude Code runs it next).
      if (p.queued > 0) turnBegins(p);
    }
  };

  /** Hears a process: its output, its sleep, its end. */
  const follow = (p: ClaudeProcess) => {
    void p.child.slept?.then(() => {
      // Between turns it only sleeps, and so it does while a turn's words are still on their way (`deliver` sends them
      // again); with a turn or background work under way that is lost, as when a process here is killed: it reads stopped.
      if ((p.turn || p.background > 0) && (!p.sending || p.signInTries)) {
        ctx.startLog(p.launchId, `claude ${p.session}: its machine went to sleep while it worked`);
        return p.child.kill();
      }
      p.asleep = true;
      // Words an earlier Inbox sent: no `deliver` waits here to send them again, the wake does.
      if (p.sending && p.takenUp) {
        p.sending = null;
        turnEnds(p);
      }
    });
    p.ended = p.child.exited.then((code) => {
      p.exited = true;
      p.exitCode = code;
      withdrawPending(p, false);
      // It did not hear that its turn goes on, and no `deliver` waits for that.
      const launch = p.sending && p.signInTries && !p.ending && !closing ? rootOf(p)?.launch : undefined;
      const kept = launch && waitOf(p);
      turnEnds(p);
      if (launch && kept) waitForSignIn(launch, p.session, kept);
      // Its background work ended with it.
      if (p.background > 0) {
        p.background = 0;
        if (procs.get(p.session) === p) ctx.boat?.background?.(p.launchId, false);
      }
      ctx.startLog(p.launchId, `claude ${p.session}: exited ${code}${p.ending ? ` (${p.ending})` : ""}${p.stderr.trim() ? `\n[stderr]\n${p.stderr.trim().slice(-2000)}` : ""}`);
      threads?.onChange();
      return code;
    });
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for await (const chunk of p.child.stdout) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
            const line = buffer.slice(0, at).trim();
            buffer = buffer.slice(at + 1);
            p.lines++;
            if (!line) continue;
            try {
              onMessage(p, JSON.parse(line) as Json);
            } catch {
              // Not JSON, or a handler's own failure: never the end of the reader.
            }
          }
          if (buffer.length > LINE_MAX) buffer = "";
        }
      } catch {
        // Closed with the process.
      }
    })();
    void (async () => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of p.child.stderr) p.stderr = `${p.stderr}${decoder.decode(chunk, { stream: true })}`.slice(-8000);
      } catch {
        // Closed.
      }
    })();
  };

  /** `takeUp` once more, for those that could not be reached (boat was not linked). */
  let again = () => {};
  /** The turns an earlier Inbox left running, taken up where they began: each goes on as if nothing had happened. */
  const takeUp = (roots: readonly InboxMessage[]) => {
    for (const { launch } of roots) {
      if (!launch?.boat || launch.agent !== CLAUDE || launch.deleted_at || !launch.session_ref || running(launch.session_ref)) continue;
      const left = ctx.boat?.left(launch);
      const kept = keptWait(launch.id);
      if (!left) {
        if (kept) waitForSignIn(launch, launch.session_ref, kept, 0);
        continue;
      }
      // Its turn is on a process already.
      if (kept) rmSync(waitFile(launch.id), { force: true });
      const { since, ...was } = left.state as Left;
      const p: ClaudeProcess = { ...newProcess(launch.id, launch.session_ref, left.child), ...was, items: was.items ?? [], turn: { since }, takenUp: true };
      p.idle = new Promise((resolve) => (p.wentIdle = resolve));
      procs.set(p.session, p);
      follow(p);
      if (p.sending) write(p, p.sending.line);
      else recordTaken(p);
    }
  };

  /**
   * Whether the sign-in a process gets there now is refused. Asked before the turn goes on, so no refusal
   * of a try is left in the conversation. Any other answer, or none, is left to the turn itself.
   */
  const stillRefused = async (seat: BoatSeat): Promise<boolean> => signInRefused((await asks(seat, SIGN_IN_CHECK)) ?? "");
  /** What a small command there says; null: nothing in time. */
  const asks = async (seat: BoatSeat, argv: readonly string[]): Promise<string | null> => {
    const child = await seat.spawn(argv);
    closeChildInput(child.stdin);
    const said = (async () => {
      const decoder = new TextDecoder();
      let text = "";
      for await (const chunk of child.stdout) text += decoder.decode(chunk, { stream: true });
      return text;
    })().catch(() => "");
    const text = await Promise.race([said, Bun.sleep(SIGN_IN_CHECK_MS).then(() => null)]);
    if (text === null) {
      child.kill();
      await Promise.race([child.exited, Bun.sleep(STOP_MS)]);
    }
    return text;
  };

  /**
   * One process on the launch's session, on its machine (made or woken). `check` (the messages of the turn that waits for
   * its sign-in): only if that isn't refused.
   * `later`: the same may go through later (the sign-in refused, boat out of reach).
   */
  const spawnClaude = async (launch: InboxLaunchRecord, session: string, resume: boolean, check: readonly string[] | null = null): Promise<{ ok: true; p: ClaudeProcess } | { ok: false; text: string; later?: true; code?: StartCode }> => {
    if (!ctx.boat) return { ok: false, text: "boat is not linked. Link it in Settings → Cloud agents, then try again." };
    let child: LaunchChild;
    let missing: string[] | undefined;
    let refused: string[] = [];
    let filled = false;
    const was = procs.get(session);
    const lostBefore = NO_CONVERSATION.test(was?.stderr ?? "");
    try {
      const seat = await ctx.boat.open(launch);
      filled = seat.filled;
      refused = resume ? [...new Set([...(check ?? []), ...refusedItems(launch.id, was)])] : [];
      const sent = resume ? unconfirmed(launch.id) : null;
      const unsure = sent?.session === session ? sent.items.filter((id) => !refused.includes(id)) : [];
      if (refused.length + unsure.length > 0) {
        if (lostBefore && filled && neverBegan(launch, was)) resume = false;
        const has = (resume ? ((await asks(seat, ["sh", "-c", HAS_MESSAGES, "sh", session, ...refused, ...unsure])) ?? "") : "ok").trim().split("\n");
        if (has.at(-1) === "ok") {
          missing = refused.filter((id) => !has.includes(id));
          refused.push(...unsure.filter((id) => has.includes(id)));
        }
      }
      if (check && (await stillRefused(seat))) return { ok: false, text: SIGN_IN_STILL_REFUSED, later: true };
      child = await seat.spawn(claudeBoatArgv(launch, session, resume, seat, ctx.config().model ?? null));
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      const text = boatStartWords(error);
      if (text !== said) ctx.startLog(launch.id, said);
      return { ok: false, text, later: true, ...(boatStartLasts(error) ? { code: "lasting" as const } : {}) };
    }
    const p: ClaudeProcess = { ...newProcess(launch.id, session, child), polls: was?.polls ?? 0, taken: was?.taken ?? 0, tookId: was?.tookId ?? null, tookAt: was?.tookAt ?? null, run: (was?.run ?? 0) + 1, idleSince: Date.now(), ...(refused.length > 0 ? { unanswered: refused } : {}), ...(missing?.length ? { missing } : {}) };
    procs.set(session, p);
    follow(p);
    // A refusal comes at once (a flag, a session id in use, no such session to resume).
    const code = await Promise.race([p.ended, Bun.sleep(resume && lostBefore ? LOST_SETTLE_MS : START_SETTLE_MS).then(() => null)]);
    if (code !== null) {
      if (resume && filled && NO_CONVERSATION.test(p.stderr) && neverBegan(launch, p)) return spawnClaude(launch, session, true, check);
      const said = p.stderr.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 300);
      return { ok: false, text: said || `claude exited with code ${code}.`, ...(NO_CONVERSATION.test(p.stderr) ? { code: filled ? ("gone" as const) : ("lost" as const) } : {}) };
    }
    ctx.startLog(launch.id, `claude -p (stream-json) on boat, ${resume ? "resumed" : "new"} session ${session}${launch.model ? `, model ${launch.model}` : ""}${launch.effort ? `, effort ${launch.effort}` : ""}`);
    return { ok: true, p };
  };

  /** Interrupt a running turn, close stdin, and signal it only if it lingers. */
  const end = async (p: ClaudeProcess, why: Ending): Promise<number | null> => {
    if (p.exited) return p.exitCode;
    p.ending ??= why;
    if (p.asleep) {
      p.child.kill();
      return p.ended;
    }
    withdrawPending(p, true);
    if (p.turn) {
      p.interrupting = true;
      write(p, { type: "control_request", request_id: `interrupt-${randomUUID()}`, request: { subtype: "interrupt" } });
    }
    closeChildInput(p.child.stdin);
    const code = await Promise.race([p.ended, Bun.sleep(STOP_MS).then(() => null)]);
    if (code !== null) return code;
    p.child.kill("SIGTERM");
    return Promise.race([p.ended, Bun.sleep(2_000).then(() => (p.child.kill("SIGKILL"), null))]);
  };

  /** The session on a process again (`--resume`): after a Stop, a sleep, an Inbox restart. */
  const resumeOn = async (launch: InboxLaunchRecord): Promise<LaunchHostResult & { failure: { code: StartCode; text: string } | null }> => {
    const session = launch.session_ref!;
    const under = spawning.get(session);
    if (under) {
      await under;
      return { exitCode: 0, text: "starting already", failure: null };
    }
    const old = running(session);
    if (old && (!old.asleep || old.turn) && !spent(old)) return { exitCode: 0, text: "already running", failure: null };
    const started = (async () => {
      if (old) await end(old, "restart");
      return spawnClaude(launch, session, true);
    })();
    spawning.set(session, started);
    try {
      const result = await started;
      return result.ok ? { exitCode: 0, text: `claude --resume ${session}: running`, failure: null } : { exitCode: 1, text: result.text, failure: { code: result.code ?? "failed", text: result.text } };
    } finally {
      spawning.delete(session);
    }
  };

  const putBack = (id: string, session: string): boolean => {
    try {
      return !!threads?.store.sendAgain(id, session);
    } catch {
      return false;
    }
  };
  const waitOf = (p: ClaudeProcess): SignInWait => ({ since: p.turn?.since ?? Date.now(), tries: p.signInTries ?? 0, items: p.items, taken: p.taken, tookId: p.tookId });
  const waitFile = (launchId: string) => join(ctx.launchDir(launchId), "sign-in-wait.json");
  const unconfirmedFile = (launchId: string) => join(ctx.launchDir(launchId), "unconfirmed.json");
  const readKept = <T>(file: string): T | null => {
    try {
      return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
    } catch {
      return null;
    }
  };
  const keptWait = (launchId: string) => readKept<SignInWait>(waitFile(launchId));
  const unconfirmed = (launchId: string) => readKept<Unconfirmed>(unconfirmedFile(launchId));

  /**
   * A turn boat's sign-in refused: it waits (`waits`) until a process started there is signed in, then goes on there
   * (`RESTART_WORDS`), or gets again what its conversation did not keep. Nothing is said meanwhile. After the last try it is the turn's error, and the next message, or
   * Try again, starts a process anew.
   */
  const waitForSignIn = (launch: InboxLaunchRecord, session: string, kept: SignInWait, first?: number): void => {
    const delays = ctx.boat?.signInTries ?? SIGN_IN_TRIES_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ends!: (code: number) => void;
    const silent = new ReadableStream<Uint8Array>({ start: (to) => to.close() });
    const p: ClaudeProcess = {
      ...newProcess(launch.id, session, {
        stdin: { write: () => 0, end: () => {} },
        stdout: silent,
        stderr: silent,
        exited: new Promise<number>((resolve) => (ends = resolve)),
        kill: () => leave(),
        detach: () => clearTimeout(timer),
      }),
      asleep: true, turn: { since: kept.since }, items: kept.items, taken: kept.taken, tookId: kept.tookId, polls: procs.get(session)?.polls ?? 0, run: procs.get(session)?.run ?? 0,
    };
    p.idle = new Promise((resolve) => (p.wentIdle = resolve));
    const over = () => {
      clearTimeout(timer);
      if (waits.get(session) === p) {
        waits.delete(session);
        rmSync(waitFile(launch.id), { force: true });
      }
      p.turn = null;
      p.wentIdle();
    };
    const leave = () => {
      p.exited = true;
      p.exitCode = 0;
      over();
      ends(0);
      threads?.onChange();
    };
    const giveUp = (text: string) => {
      ctx.startLog(launch.id, `claude ${session}: not signed in again after ${kept.tries} tries: ${text}`);
      p.idleSince = Date.now();
      if (kept.items.length > 0) p.unanswered = kept.items;
      p.failed = { key: `boat-${session}-${randomUUID()}`, text, at: Date.now() };
      procs.set(session, p);
      over();
      threads?.onChange();
    };
    const keep = () => writeAgentFileAtomic(waitFile(launch.id), JSON.stringify(kept), 0o600);
    const next = (ms = delays[kept.tries]) => {
      if (closing) return;
      if (ms === undefined) return giveUp(SIGN_IN_STILL_REFUSED);
      timer = setTimeout(() => void attempt(), ms);
      (timer as { unref?: () => void }).unref?.();
    };
    const attempt = async () => {
      if (!rootOf(p)) return leave();
      kept.tries += 1;
      keep();
      const started = (async () => {
        const old = procs.get(session);
        if (old) await end(old, "restart");
        const result = await spawnClaude(launch, session, true, kept.items);
        // Stopped meanwhile.
        if (result.ok && p.exited) await end(result.p, "stop");
        return result;
      })();
      spawning.set(session, started);
      let result: Awaited<typeof started>;
      try {
        result = await started;
      } catch (error) {
        result = { ok: false, text: error instanceof Error ? error.message : String(error) };
      } finally {
        spawning.delete(session);
      }
      if (p.exited || closing) return;
      if (!result.ok) return result.later && kept.tries < delays.length ? next() : giveUp(result.text);
      const q = result.p;
      // One that Claude Code did not keep waits again, and goes in as a new one.
      const back = kept.items.filter((id) => q.missing?.includes(id) && putBack(id, session));
      kept.items = kept.items.filter((id) => !back.includes(id));
      if (back.length > 0 && kept.items.length === 0) return leave();
      // Never the message again: Claude Code keeps a refused one in the conversation, with what the turn did before.
      const line = userLine(session, RESTART_WORDS);
      Object.assign(q, { sending: { uuid: line.uuid, line }, items: kept.items, queued: q.queued + 1, taken: kept.taken, tookId: kept.tookId, tookAt: Date.now(), signInTries: kept.tries } satisfies Partial<ClaudeProcess>);
      turnBegins(q);
      write(q, line);
      leave();
    };
    waits.set(session, p);
    keep();
    next(first);
  };

  /** Each start costs the person, so it is not tried without end: it has stopped, and their next reply starts it again. */
  const gaveUp = async (p: ClaudeProcess): Promise<"hold"> => {
    p.sending = null;
    p.child.kill();
    await Promise.race([p.ended, Bun.sleep(STOP_MS)]);
    return "hold";
  };

  const host = {
    agent: CLAUDE,
    name: CLAUDE_NAME,
    shellNames: [] as string[],
    // Never offered by itself: `claudeWithBoat` puts it behind today's host.
    available: async () => ({ ok: true as const, version: "boat" }),
    startOf: () => ({ full: false, ownMode: false, bypass: false }),
    trusts: () => true,

    async start(launch: InboxLaunchRecord, _input: { name: string }) {
      const session = randomUUID();
      const result = await spawnClaude(launch, session, false);
      if (!result.ok) {
        ctx.startLog(launch.id, result.text);
        return { ok: false as const, code: "failed" as const, text: result.text };
      }
      return { ok: true as const, session, ref: session };
    },

    /** What this Inbox's processes say, as `claude agents --json` says it here: waiting on a permission prompt, busy, idle, stopped. */
    async sessions() {
      return (ref: string) => {
        if (waits.has(ref)) return { status: "busy", state: "running", waitingFor: null };
        const p = procs.get(ref);
        if (!p) return "absent" as const;
        if (p.exited) return { status: null, state: "stopped", waitingFor: null };
        if (p.pending.size > 0) return { status: "waiting", state: "running", waitingFor: "permission prompt" };
        return { status: p.turn ? "busy" : "idle", state: "running", waitingFor: null };
      };
    },

    live(session: string): LaunchLive | null {
      const p = running(session);
      // It waits for its sign-in: busy, and never "silent".
      if (p && waits.has(session)) return { busy: true, busySince: p.turn?.since ?? null, polls: p.polls };
      if (!p) return spawning.has(session) ? { busy: true, busySince: null, polls: procs.get(session)?.polls ?? 0 } : null;
      return {
        busy: p.turn !== null,
        busySince: p.turn?.since ?? null,
        polls: p.polls,
        idleSince: p.turn ? null : p.idleSince,
        taken: p.taken,
        tookId: p.tookId,
        tookAt: p.tookAt,
        lastOutputAt: p.outputAt,
        callOpen: p.openTools.size > 0 || p.pending.size > 0,
        // Its idle spell began with the end of a turn.
        ...(p.taken > 0 && !p.turn && p.idleSince ? { turned: true } : {}),
      };
    },

    /** The API's words its last turn ended in; the engine writes the note, as for the transcript's here. */
    turnError(_launch: InboxLaunchRecord, session: string): LaunchTurnError | null {
      return procs.get(session)?.failed ?? null;
    },

    resume: (launch: InboxLaunchRecord) => resumeOn(launch),

    /**
     * The wake's words as a turn, once the turn before has ended (one at a time, as the plugin takes them here), with
     * what `beforeTurn` hands back put before them. A machine asleep is woken first. They are delivered once Claude Code
     * says it has them; when its process does not last until then, they go again to a new one on the same session.
     */
    async deliver(launch: InboxLaunchRecord, given: string | LaunchTurnText, signal: AbortSignal, itemId?: string): Promise<LaunchHostDelivery> {
      const session = launch.session_ref;
      if (!session) return { failed: "the session has not started" };
      const aborted = new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      let turn: { text: string; item?: string | null; items?: string[]; without?: (had: readonly string[]) => string } | null = null;
      let note: string | null = null;
      /** Its words are to go again: the launch goes on working, with no turn on a process meanwhile. */
      let between = false;
      /** Its process found no conversation, and said so only once its start had counted as good: it took nothing, and the next one begins it. */
      let foundNone = false;
      const findsNone = async (p: ClaudeProcess): Promise<boolean> => {
        // What it said is heard by then (`follow`).
        await Bun.sleep(0);
        return !p.ending && !closing && NO_CONVERSATION.test(p.stderr) && neverBegan(launch, p);
      };
      try {
        for (let wakes = 0; ; ) {
          const wait = waits.get(session);
          if (wait) {
            await Promise.race([wait.idle, aborted, closed]);
            if (signal.aborted) return { failed: "stopped" };
            if (closing) return { failed: "the Inbox stopped" };
            continue;
          }
          await spawning.get(session);
          let p = running(session);
          if (p && !p.asleep && !p.turn && (await Promise.race([p.child.up?.(), aborted])) === "over") await Bun.sleep(0);
          if ((foundNone || (p && (p.asleep || spent(p)))) && !signal.aborted) {
            if (wakes++ === WAKES) return p ? gaveUp(p) : { failed: "Claude Code is not running" };
            const why = foundNone ? "It had no conversation yet" : p?.asleep ? "Its machine woke" : "Its login had reached its limit";
            foundNone = false;
            const woke = await resumeOn(launch);
            ctx.startLog(launch.id, `${why}: ${woke.failure?.text ?? woke.text}`);
            if (woke.failure) return { failed: woke.failure.text };
            p = running(session);
          }
          // Not running (stopped, or a restart not begun yet): it waits in the Inbox; the start looks again (`lookAgain`).
          if (!p || p.asleep) return "hold";
          while (p.turn && !p.exited) await p.idle;
          if (waits.has(session)) continue;
          if (p.exited) {
            if ((foundNone = await findsNone(p))) continue;
            return { failed: "Claude Code is not running" };
          }
          if (signal.aborted) return { failed: "stopped" };
          turn ??= typeof given === "string" ? { text: given, item: itemId } : given();
          if (!turn) return "hold";
          note = [note, ctx.boat && (await ctx.boat.beforeTurn(launch))].filter(Boolean).join("\n\n") || null;
          if (p.asleep) continue;
          if (p.exited && (foundNone = await findsNone(p))) continue;
          if (p.exited || p.turn) return { failed: "Claude Code is not running" };
          // What is `unanswered` the agent has already, unless `missing`: only the others are told.
          const items = turn.items ?? (turn.item ? [turn.item] : []);
          const had = refusedItems(launch.id, p).filter((id) => items.includes(id) && !p.missing?.includes(id));
          const words = had.length === 0 ? turn.text : had.length === items.length ? RESTART_WORDS : (turn.without?.(had) ?? turn.text);
          const line = userLine(session, note ? `${note}\n\n${words}` : words);
          const sending: Sending = { uuid: line.uuid, line };
          writeAgentFileAtomic(unconfirmedFile(launch.id), JSON.stringify({ session, uuid: line.uuid, items } satisfies Unconfirmed), 0o600);
          const has = new Promise<void>((resolve) => (p.has = resolve));
          p.sending = sending;
          p.items = items;
          p.queued += 1;
          p.taken += 1;
          p.tookId = turn.item ?? null;
          p.tookAt = Date.now();
          turnBegins(p);
          between = false;
          const refused = new Promise<string>((resolve) => writeToChild(p.child.stdin, `${JSON.stringify(sending.line)}\n`, (error) => resolve(error instanceof Error ? error.message : String(error))));
          const settled = Promise.race([has, refused, p.child.slept ?? has, p.ended, aborted, closed]).then((no) => ({ no }));
          let done: { no: unknown } | null;
          // A machine that falls asleep after it took them says nothing by itself: it is woken, and they go on there.
          while (!(done = await Promise.race([settled, Bun.sleep(ASK_MS).then(() => null)])))
            if ((await Promise.race([settled, p.child.up?.().catch(() => {})])) === "woke" && ++wakes > WAKES) return gaveUp(p);
          const { no } = done;
          // What follows an end is heard by then (`follow`).
          await Bun.sleep(0);
          if (p.sending !== sending) {
            delete p.missing;
            return "delivered";
          }
          // The next Inbox gives them to it again, and it takes them once (`takeUp`).
          if (closing) return { failed: "the Inbox stopped" };
          p.sending = null;
          if (p.asleep && !signal.aborted) {
            between = true;
            p.turn = null;
            p.queued = 0;
            p.taken -= 1;
            p.child.keep?.(p.lines, null);
            p.wentIdle();
            continue;
          }
          // Stop ends the turn itself, if Claude Code has it after all (`end`).
          if (signal.aborted) return { failed: "stopped" };
          p.queued = 0;
          p.taken -= 1;
          turnEnds(p);
          if ((foundNone = await findsNone(p))) continue;
          return { failed: typeof no === "string" ? no : "Claude Code is not running" };
        }
      } finally {
        if (between) {
          ctx.steps?.claude(launch.id, [{ kind: "turn_end" }]);
          ctx.boat?.turn(launch.id, false);
        }
      }
    },

    async stop(ref: string): Promise<LaunchHostResult> {
      const wait = waits.get(ref);
      if (wait) await end(wait, "stop");
      const under = spawning.get(ref);
      if (under) await under;
      const p = running(ref);
      if (!p) return { exitCode: 0, text: wait ? "it waited for its sign-in" : "not running in this Inbox" };
      const code = await end(p, "stop");
      return { exitCode: code ?? 1, text: code === null ? "did not end; killed" : `ended ${code}` };
    },
    /** The machine and what is on it go with the launch (inbox-launch-boat.ts `remove`). */
    remove: async (): Promise<LaunchHostResult> => ({ exitCode: 0, text: "its machine goes with the launch" }),
    purge: async (): Promise<LaunchHostResult & { skipped?: string }> => ({ exitCode: 0, text: "", skipped: "its machine goes with the launch" }),
    /** No Claude Code on this computer has the session: no command for a terminal (as Codex on boat). */
    attach: () => null,
    takeUpAgain: () => again(),
    terminal: (launch: InboxLaunchRecord) => (ctx.platform === "win32" ? `Set-Location -LiteralPath ${powerShellLiteral(launch.folder)}` : `cd '${launch.folder.replace(/'/g, `'\\''`)}'`),
    processEnded: (ref: string) => !running(ref) && !spawning.has(ref),

    /** Its questions come on the stream: asked as the hook's are, answered on the process that asked. */
    permissions(context: LaunchPermissionContext): LaunchHostPermissions {
      threads = context;
      questions = createLaunchQuestions({ store: context.store, name: CLAUDE_NAME, displayFolder: context.displayFolder, onChange: context.onChange, log: context.log ?? ctx.log, remembered: context.remembered });
      takeUp(context.roots());
      again = () => takeUp(context.roots());
      /** Its turn was taken up: the request behind an open question may still be on its way again. */
      const hearingAgain = (root: InboxMessage) => {
        const p = root.launch?.session_ref ? running(root.launch.session_ref) : null;
        return !!p?.takenUp && p.turn !== null;
      };
      return {
        sweep() {
          const held = new Set<string>();
          for (const p of procs.values()) {
            for (const pending of [...p.pending.values()]) {
              if (!pending.messageId || !pending.question) continue;
              held.add(pending.messageId);
              const done = questions!.settled(pending.messageId, pending.event, pending.question, pending.terms);
              if (!done || done.status === "waiting") continue;
              if (done.status === "withdrawn") {
                p.pending.delete(pending.requestId);
                continue;
              }
              // Approve in Terminal: no answer, as the hook gives none here; the request waits (no Terminal has it).
              if (done.choice === "terminal") {
                pending.messageId = null;
                continue;
              }
              p.pending.delete(pending.requestId);
              const launch = rootOf(p)?.launch;
              const decision = inboxPermissionDecisionFor(pending.event, done, { fullPermissions: launch?.bypass_available === true && !inboxLaunchFullPermissions(launch) });
              if (!decision) respond(p, pending.requestId, { behavior: "deny", message: "The Plannotator Inbox could not apply that answer." });
              else if (decision.behavior === "deny") respond(p, pending.requestId, decision);
              else {
                respond(p, pending.requestId, { behavior: "allow", updatedInput: pending.event.tool_input, ...(decision.updatedPermissions ? { updatedPermissions: decision.updatedPermissions } : {}) });
                for (const update of decision.updatedPermissions ?? []) if (update.type === "setMode" && typeof update.mode === "string") p.mode = update.mode;
              }
              context.onChange();
            }
          }
          // A question with no request behind it (an earlier Inbox's, whose process ended with it): no longer waiting.
          for (const root of context.roots()) for (const { message } of hearingAgain(root) ? [] : openPermissionQuestions(context.store, root)) if (!held.has(message.id)) questions!.withdraw(message.id, INBOX_PERMISSION_NO_LONGER_WAITING);
        },
        withdrawAll(root: InboxMessage) {
          const p = root.launch?.session_ref ? running(root.launch.session_ref) : null;
          if (p) withdrawPending(p, true);
          questions!.withdrawAll(root);
        },
      };
    },

    close() {
      closing = true;
      closes();
      for (const p of [...procs.values(), ...waits.values()]) {
        // It goes on without this Inbox: the next one takes up its turn, and an idle one sleeps with its machine.
        if (!p.exited) p.child.detach?.();
      }
    },
  } satisfies LaunchHost;
  return host;
}

/**
 * Today's `claude-code` host with the launches that have `boat` sent to `boat`: one host, so the engine, its wake and
 * the window see one Claude Code. Session calls go where the session's launch is.
 */
export function claudeWithBoat<L extends LaunchHost>(local: L, boat: ReturnType<typeof createClaudeBoatLaunchHost>): L {
  let context: LaunchPermissionContext | null = null;
  /** Each session whose launch is known, and whether it has `boat`: that never changes, so the records are gone through once. */
  const known = new Map<string, boolean>();
  /** Whether `ref` is a session of a launch with `boat` (read from the records, so it holds after a restart). */
  const onBoat = (ref: string | null | undefined): boolean => {
    if (!ref || !context) return false;
    if (!known.has(ref)) for (const { launch } of context.roots()) for (const session of [launch?.session_ref, launch?.session]) if (session) known.set(session, launch!.boat === true);
    return known.get(ref) ?? false;
  };
  const pick = (launch: InboxLaunchRecord) => (launch.boat ? boat : local);
  return {
    ...local,
    start: (launch, input) => (launch.boat ? boat.start(launch, input) : local.start(launch, input)),
    ...(local.rexCommand ? { rexCommand: (launch: InboxLaunchRecord, input: Parameters<NonNullable<L["rexCommand"]>>[1]) => (launch.boat ? Promise.resolve({ ok: false as const, code: "failed" as const, text: "An agent on boat starts in the background." }) : local.rexCommand!(launch, input)) } : {}),
    async sessions() {
      const [here, there] = await Promise.all([local.sessions(), boat.sessions()]);
      return (ref: string) => (onBoat(ref) ? there!(ref) : here ? here(ref) : "absent");
    },
    live: (session: string) => (onBoat(session) ? boat.live(session) : local.live(session)),
    ...(local.output ? { output: (launch: InboxLaunchRecord, session: string, quietBefore: number) => (launch.boat ? null : local.output!(launch, session, quietBefore)) } : {}),
    turnError: (launch: InboxLaunchRecord, session: string) => (launch.boat ? boat.turnError(launch, session) : (local.turnError?.(launch, session) ?? null)),
    resume: (launch: InboxLaunchRecord) => pick(launch).resume(launch),
    deliver: (launch: InboxLaunchRecord, text: string | LaunchTurnText, signal: AbortSignal, item?: string) => (launch.boat ? boat.deliver(launch, text, signal, item) : Promise.resolve("queue" as const)),
    stop: (ref: string) => (onBoat(ref) ? boat.stop(ref) : local.stop(ref)),
    remove: (ref: string) => (onBoat(ref) ? boat.remove() : local.remove(ref)),
    attach: (launch: InboxLaunchRecord) => pick(launch).attach(launch),
    takeUpAgain: () => boat.takeUpAgain(),
    terminal: (launch: InboxLaunchRecord, untrusted: boolean) => (launch.boat ? boat.terminal(launch) : local.terminal(launch, untrusted)),
    processEnded: (ref: string) => (onBoat(ref) ? boat.processEnded(ref) : (local.processEnded?.(ref) ?? false)),
    permissions(ctx: LaunchPermissionContext): LaunchHostPermissions {
      context = ctx;
      const mine = (root: InboxMessage | null) => !!root?.launch?.boat;
      // Today's transport sees only the launches here: its leases would withdraw a boat card it never asked.
      const here = local.permissions({ ...ctx, rootOf: (id) => (mine(ctx.rootOf(id)) ? null : ctx.rootOf(id)), roots: () => ctx.roots().filter((root) => !mine(root)) });
      const there = boat.permissions({ ...ctx, rootOf: (id) => (mine(ctx.rootOf(id)) ? ctx.rootOf(id) : null), roots: () => ctx.roots().filter(mine) });
      return {
        ...here,
        sweep() {
          here.sweep();
          there.sweep();
        },
        withdrawAll: (root) => (mine(root) ? there.withdrawAll(root) : here.withdrawAll(root)),
      };
    },
    close() {
      local.close?.();
      boat.close();
    },
  } as L;
}
