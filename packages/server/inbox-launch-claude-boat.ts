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
import { closeChildInput, writeToChild } from "./child-input";
import type { BoatSeat } from "./inbox-launch-boat";
import { CLAUDE_NAME, claudePermissionTerms } from "./inbox-launch-claude-permission";
import type { LaunchChild, LaunchHost, LaunchHostContext, LaunchHostDelivery, LaunchHostPermissions, LaunchHostResult, LaunchLive, LaunchPermissionContext, LaunchTurnError, LaunchTurnText } from "./inbox-launch-host";
import { createLaunchQuestions, openPermissionQuestions } from "./inbox-launch-permission";

const CLAUDE = "claude-code" as const;
/** The MCP server's name in the agent's config, the plugin's. */
export const CLAUDE_BOAT_MCP_SERVER = "plannotator";
/**
 * What it may do without asking, as here: every tool of the Inbox's server (there each has its own name, where the
 * plugin has one tool for all), and reading the files the person sent (inbox-launch-boat-files.ts).
 */
const ALLOWED = [`mcp__${CLAUDE_BOAT_MCP_SERVER}`, "Read(~/.plannotator/files/**)"];
/** How long a start waits for the process to fail at once (a flag refused, a session id taken) before it is started. */
const START_SETTLE_MS = 300;
const STOP_MS = 5_000;
/** The times one message wakes or starts an agent that does not last until it has it. */
const WAKES = 2;
/** How long a turn's words may be on their way before boat is asked whether the machine is still up, and again. */
const ASK_MS = 5_000;
const LINE_MAX = 32 * 1024 * 1024;

/** The stopped line's words (`stoppedNote`) for an agent whose machine went to sleep while it worked. */
export const CLAUDE_BOAT_SLEPT = "Its boat machine went to sleep while it was working, and its work stopped there. Your reply starts it again in the same conversation.";

/**
 * A turn refused because the Claude sign-in its process holds is no longer good. boat renews the sign-in of its
 * environment by itself and the old one stops at once (seen 2026-12-16): a process started after that has the new one.
 */
export const signInRefused = (text: string): boolean => /OAuth token (?:has been )?revoked|OAuth token has expired|Failed to authenticate|authentication_error/i.test(text);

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
}

/** A turn's line on its way to Claude Code, until it says it has it. It takes a `uuid` once, so the line can go again. */
interface Sending {
  uuid: string;
  line: Json;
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
  /** Its machine went to sleep while it worked (a turn, or background work), and it ended with it. */
  lost?: true;
  /** It was started again because boat's Claude sign-in was refused (`signInRefused`): a second refusal is said. */
  signInAgain?: true;
  /** The line of the last turn written to it, to go again on a process started anew. */
  last?: Json;
  stderr: string;
  ended: Promise<number>;
}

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
  /** Those of `spawning` that start again for a refused sign-in (`startAgainSignedIn`). */
  const restarting = new Set<string>();
  let threads: LaunchPermissionContext | null = null;
  let questions: ReturnType<typeof createLaunchQuestions> | null = null;
  let failures = 0;
  /** This Inbox stops (`close`). */
  let closing = false;
  let closes!: () => void;
  const closed = new Promise<void>((resolve) => (closes = resolve));

  const running = (session: string): ClaudeProcess | null => {
    const p = procs.get(session);
    return p && !p.exited ? p : null;
  };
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
    p.child.keep?.(p.lines, { since: p.turn!.since, queued: p.queued, run: p.run, mode: p.mode, taken: p.taken, tookId: p.tookId, tookAt: p.tookAt, sending: p.sending, items: p.items } satisfies Left);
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
    const terms = { ...claudePermissionTerms(launch, event), allowHere: true, terminal: false, note: null, handoff: null };
    const options: InboxPermissionOptions = { shownPath: ctx.displayFolder, fullPermissions: launch.bypass_available === true && !terms.full, ...terms };
    // ExitPlanMode and AskUserQuestion: the hook leaves them to Claude Code's own dialog here. No one can open it there.
    if (isPassThroughTool(event)) {
      const how = event.tool_name === "ExitPlanMode" ? "Send them the plan" : "Ask them";
      return respond(p, requestId, { behavior: "deny", message: `The person can't see this dialog. ${how} with the Plannotator Inbox's send_message tool instead; their reply comes as your next turn.` });
    }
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
      if (!p.sending || p.sending.uuid !== message.uuid) return;
      // The Inbox that sent them is gone: this one says that they are delivered.
      if (p.takenUp) recordTaken(p);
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
    if (message.type === "assistant" || message.type === "user") {
      // A turn of its own: Claude Code answers a background job's end by itself, with no line from the Inbox.
      // A sub-agent's line is not one: its work is the background hold's, and it has no `result` of its own.
      if (message.type === "assistant" && !message.parent_tool_use_id && !p.turn && !p.exited) {
        // Nothing of the person's is in it: a refusal of it sends nothing again (`startAgainSignedIn`).
        delete p.last;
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
        // boat renewed its sign-in: a process started now has the new one. The Inbox's turn goes again there, once; one
        // of the agent's own (`last` unset) goes nowhere, as nothing of the person's was in it.
        const again = signInRefused(text) && !p.signInAgain && !closing && !spawning.has(p.session) ? rootOf(p)?.launch : undefined;
        if (again) {
          p.queued = 0;
          const line = p.last;
          delete p.last;
          turnEnds(p);
          // In the same tick: `live` reads busy from here until the new process has the turn.
          startAgainSignedIn(p, again, line);
          return;
        }
        delete p.last;
        turnEnds(p);
        p.failed = { key, text, at: Date.now() };
      } else {
        delete p.signInAgain;
        delete p.last;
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
      // again); with a turn or background work under way that is lost, as when a process here is killed, and said.
      if ((p.turn || p.background > 0) && !p.sending) {
        p.lost = true;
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
      turnEnds(p);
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
      if (!left) continue;
      const { since, ...was } = left.state as Left;
      const p: ClaudeProcess = {
        ...was, items: was.items ?? [], launchId: launch.id, session: launch.session_ref, child: left.child, exited: false, exitCode: null, ending: null, asleep: false, turn: { since }, idle: Promise.resolve(), wentIdle: () => {}, has: () => {},
        polls: 0, outputAt: null, openTools: new Map(), pending: new Map(), failed: null, turnError: null, idleSince: null, interrupting: false, lines: 0, takenUp: true, stderr: "", ended: null as never,
        background: 0, ...(was.sending ? { last: was.sending.line } : {}),
      };
      p.idle = new Promise((resolve) => (p.wentIdle = resolve));
      procs.set(p.session, p);
      follow(p);
      if (p.sending) write(p, p.sending.line);
      else recordTaken(p);
    }
  };

  /** One process on the launch's session, on its machine (made or woken). */
  const spawnClaude = async (launch: InboxLaunchRecord, session: string, resume: boolean): Promise<{ ok: true; p: ClaudeProcess } | { ok: false; text: string }> => {
    if (!ctx.boat) return { ok: false, text: "boat is not linked. Link it in Settings → Cloud agents, then try again." };
    let child: LaunchChild;
    try {
      const seat = await ctx.boat.open(launch);
      child = await seat.spawn(claudeBoatArgv(launch, session, resume, seat, ctx.config().model ?? null));
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
    const p: ClaudeProcess = {
      launchId: launch.id,
      session,
      child,
      exited: false,
      exitCode: null,
      ending: null,
      asleep: false,
      turn: null,
      idle: Promise.resolve(),
      wentIdle: () => {},
      sending: null,
      items: [],
      has: () => {},
      queued: 0,
      mode: null,
      polls: procs.get(session)?.polls ?? 0,
      outputAt: null,
      openTools: new Map(),
      pending: new Map(),
      failed: null,
      turnError: null,
      taken: procs.get(session)?.taken ?? 0,
      tookId: procs.get(session)?.tookId ?? null,
      tookAt: procs.get(session)?.tookAt ?? null,
      idleSince: Date.now(),
      interrupting: false,
      run: (procs.get(session)?.run ?? 0) + 1,
      lines: 0,
      stderr: "",
      ended: null as never,
      background: 0,
    };
    procs.set(session, p);
    follow(p);
    // A refusal comes at once (a flag, a session id in use, no such session to resume).
    const code = await Promise.race([p.ended, Bun.sleep(START_SETTLE_MS).then(() => null)]);
    if (code !== null) {
      const said = p.stderr.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 300);
      return { ok: false, text: said || `claude exited with code ${code}.` };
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
  const resumeOn = async (launch: InboxLaunchRecord): Promise<LaunchHostResult & { failure: { code: "untrusted" | "failed"; text: string } | null }> => {
    const session = launch.session_ref!;
    const under = spawning.get(session);
    if (under) {
      await under;
      return { exitCode: 0, text: "starting already", failure: null };
    }
    const old = running(session);
    if (old && !old.asleep) return { exitCode: 0, text: "already running", failure: null };
    const started = (async () => {
      if (old) await end(old, "restart");
      return spawnClaude(launch, session, true);
    })();
    spawning.set(session, started);
    try {
      const result = await started;
      return result.ok ? { exitCode: 0, text: `claude --resume ${session}: running`, failure: null } : { exitCode: 1, text: result.text, failure: { code: "failed", text: result.text } };
    } finally {
      spawning.delete(session);
    }
  };

  /**
   * A turn boat's sign-in refused (`signInRefused`): the process goes, one on the same session takes its place with the
   * sign-in boat has now, and the Inbox's turn (`line`) goes to it again. Nothing is said; a refusal there too is the
   * turn's error. A turn of the agent's own has no `line`: only the process is new.
   */
  const startAgainSignedIn = (p: ClaudeProcess, launch: InboxLaunchRecord, line: Json | undefined): void => {
    // Set before this returns: `live` reads busy from here, and no other start begins meanwhile.
    const started = (async () => {
      await end(p, "restart");
      return spawnClaude(launch, p.session, true);
    })();
    spawning.set(p.session, started);
    restarting.add(p.session);
    void signedInAgain(p, started, line);
  };
  const signedInAgain = async (p: ClaudeProcess, started: Promise<Awaited<ReturnType<typeof spawnClaude>>>, line: Json | undefined): Promise<void> => {
    let result: Awaited<typeof started>;
    try {
      result = await started;
    } catch (error) {
      result = { ok: false, text: error instanceof Error ? error.message : String(error) };
    } finally {
      spawning.delete(p.session);
      restarting.delete(p.session);
    }
    if (!result.ok) {
      ctx.startLog(p.launchId, `claude ${p.session}: could not start again after the sign-in was refused: ${result.text}`);
      // The turn's own error stands, on whichever process the session has now.
      (procs.get(p.session) ?? p).failed = { key: `boat-${p.session}-${++failures}`, text: result.text, at: Date.now() };
      threads?.onChange();
      return;
    }
    const q = result.p;
    // A turn of the agent's own: nothing of the person's goes again.
    if (!line) return;
    q.signInAgain = true;
    const uuid = randomUUID();
    const again = { ...line, uuid };
    q.sending = { uuid, line: again };
    q.last = again;
    q.items = p.items;
    q.queued += 1;
    q.tookId = p.tookId;
    q.tookAt = Date.now();
    turnBegins(q);
    write(q, again);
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
        const p = procs.get(ref);
        if (!p) return "absent" as const;
        if (p.exited) return { status: null, state: "stopped", waitingFor: null };
        if (p.pending.size > 0) return { status: "waiting", state: "running", waitingFor: "permission prompt" };
        return { status: p.turn ? "busy" : "idle", state: "running", waitingFor: null };
      };
    },

    live(session: string): LaunchLive | null {
      const p = running(session);
      // Started again for a refused sign-in: its turn goes on there, so it reads busy, not done, meanwhile.
      if (!p || restarting.has(session)) return spawning.has(session) ? { busy: true, busySince: null, polls: procs.get(session)?.polls ?? 0 } : null;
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
      let turn: { text: string; item?: string | null; items?: string[] } | null = null;
      let note: string | null = null;
      /** Its words are to go again: the launch goes on working, with no turn on a process meanwhile. */
      let between = false;
      try {
        for (let wakes = 0; ; ) {
          await spawning.get(session);
          let p = running(session);
          if (p && !p.asleep && !p.turn && (await Promise.race([p.child.up?.(), aborted])) === "over") await Bun.sleep(0);
          if (p?.asleep && !signal.aborted) {
            if (wakes++ === WAKES) return gaveUp(p);
            const woke = await resumeOn(launch);
            ctx.startLog(launch.id, `Its machine woke: ${woke.failure?.text ?? woke.text}`);
            if (woke.failure) return { failed: woke.failure.text };
            p = running(session);
          }
          // Not running (stopped, or a restart not begun yet): it waits in the Inbox; the start looks again (`lookAgain`).
          if (!p || p.asleep) return "hold";
          while (p.turn && !p.exited) await p.idle;
          if (p.exited) return { failed: "Claude Code is not running" };
          if (signal.aborted) return { failed: "stopped" };
          turn ??= typeof given === "string" ? { text: given, item: itemId } : given();
          if (!turn) return "hold";
          note = [note, ctx.boat && (await ctx.boat.beforeTurn(launch))].filter(Boolean).join("\n\n") || null;
          if (p.asleep) continue;
          if (p.exited || p.turn) return { failed: "Claude Code is not running" };
          const content = [{ type: "text", text: note ? `${note}\n\n${turn.text}` : turn.text }];
          const uuid = randomUUID();
          const sending: Sending = { uuid, line: { type: "user", uuid, message: { role: "user", content }, parent_tool_use_id: null, session_id: session } };
          const has = new Promise<void>((resolve) => (p.has = resolve));
          p.sending = sending;
          p.last = sending.line;
          p.items = turn.items ?? (turn.item ? [turn.item] : []);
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
          if (p.sending !== sending) return "delivered";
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
      const under = spawning.get(ref);
      if (under) await under;
      const p = running(ref);
      if (!p) return { exitCode: 0, text: "not running in this Inbox" };
      const code = await end(p, "stop");
      return { exitCode: code ?? 1, text: code === null ? "did not end; killed" : `ended ${code}` };
    },
    /** The machine and what is on it go with the launch (inbox-launch-boat.ts `remove`). */
    remove: async (): Promise<LaunchHostResult> => ({ exitCode: 0, text: "its machine goes with the launch" }),
    purge: async (): Promise<LaunchHostResult & { skipped?: string }> => ({ exitCode: 0, text: "", skipped: "its machine goes with the launch" }),
    /** No Claude Code on this computer has the session: no command for a terminal (as Codex on boat). */
    attach: () => null,
    takeUpAgain: () => again(),
    terminal: (launch: InboxLaunchRecord) => `cd '${launch.folder.replace(/'/g, `'\\''`)}'`,
    processEnded: (ref: string) => !running(ref) && !spawning.has(ref),
    /** Why it stopped, when its machine went to sleep under its work; else Claude Code's own words. */
    stoppedNote(launch: InboxLaunchRecord): string | null {
      const p = launch.session_ref ? procs.get(launch.session_ref) : undefined;
      return p?.exited && p.lost && !spawning.has(p.session) ? CLAUDE_BOAT_SLEPT : null;
    },

    /** Its questions come on the stream: asked as the hook's are, answered on the process that asked. */
    permissions(context: LaunchPermissionContext): LaunchHostPermissions {
      threads = context;
      questions = createLaunchQuestions({ store: context.store, name: CLAUDE_NAME, displayFolder: context.displayFolder, onChange: context.onChange, log: context.log ?? ctx.log });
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
      for (const p of procs.values()) {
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
    ...(local.output ? { output: (launch: InboxLaunchRecord, session: string) => (launch.boat ? null : local.output!(launch, session)) } : {}),
    turnError: (launch: InboxLaunchRecord, session: string) => (launch.boat ? boat.turnError(launch, session) : (local.turnError?.(launch, session) ?? null)),
    resume: (launch: InboxLaunchRecord) => pick(launch).resume(launch),
    deliver: (launch: InboxLaunchRecord, text: string | LaunchTurnText, signal: AbortSignal, item?: string) => (launch.boat ? boat.deliver(launch, text, signal, item) : Promise.resolve("queue" as const)),
    stop: (ref: string) => (onBoat(ref) ? boat.stop(ref) : local.stop(ref)),
    remove: (ref: string) => (onBoat(ref) ? boat.remove() : local.remove(ref)),
    attach: (launch: InboxLaunchRecord) => pick(launch).attach(launch),
    takeUpAgain: () => boat.takeUpAgain(),
    terminal: (launch: InboxLaunchRecord, untrusted: boolean) => (launch.boat ? boat.terminal(launch) : local.terminal(launch, untrusted)),
    processEnded: (ref: string) => (onBoat(ref) ? boat.processEnded(ref) : (local.processEnded?.(ref) ?? false)),
    stoppedNote: (launch: InboxLaunchRecord) => (launch.boat ? boat.stoppedNote(launch) : (local.stoppedNote?.(launch) ?? null)),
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
