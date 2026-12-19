// Unknown events are ignored: a new event type in an agent's next version costs a step, never the run.
import { inboxDiffCounts, inboxToolStepWords } from "@plannotator/core/inbox-run-step-words";
import type { RunSteps } from "./inbox-run-steps";
import type { WaitingJobs } from "./inbox-waiting-jobs";

type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {});
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const id = (value: unknown): string | null => (typeof value === "string" && value ? value : typeof value === "number" ? String(value) : null);

export function lastOutputLine(output: string): string | undefined {
  const lines = output.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines[lines.length - 1];
}

function diffDetail(diffs: readonly string[]): string | undefined {
  let add = 0;
  let del = 0;
  for (const diff of diffs) {
    const counts = inboxDiffCounts(diff);
    if (!counts) continue;
    const [a, d] = counts.split(" ");
    add += Number(a!.slice(1));
    del += Number(d!.slice(1));
  }
  return add || del ? `+${add} −${del}` : undefined;
}

export function textChangeDetail(oldText: string, newText: string): string | undefined {
  const before = oldText ? oldText.split("\n") : [];
  const after = newText ? newText.split("\n") : [];
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  // The lines both keep in the middle (a longest common subsequence), when it is small enough to count cheaply.
  let kept = 0;
  if (a.length && b.length && a.length * b.length <= 250_000) {
    let row = new Array<number>(b.length + 1).fill(0);
    for (const line of a) {
      const next = new Array<number>(b.length + 1).fill(0);
      for (let j = 0; j < b.length; j++) next[j + 1] = line === b[j] ? row[j]! + 1 : Math.max(row[j + 1]!, next[j]!);
      row = next;
    }
    kept = row[b.length]!;
  }
  const del = a.length - kept;
  const add = b.length - kept;
  return add || del ? `+${add} −${del}` : undefined;
}

const CODEX_NOT_STEPS = new Set(["userMessage", "agentMessage", "reasoning", "plan", "hookPrompt"]);

export interface RunStepFeeds {
  turnStart(launchId: string): void;
  turnEnd(launchId: string): void;
  codex(launchId: string, method: string, params: unknown): void;
  pi(launchId: string, event: unknown): void;
  opencode(launchId: string, event: unknown): void;
  /** One ACP `session/update`'s `update`. The turn's start and end are the launcher's (`steps.turnStart`/`turnEnd`). */
  acp(launchId: string, update: unknown): void;
  claude(launchId: string, events: unknown): void;
  /** An OpenCode `shell.*` event (it names no session at its top): a background shell of the launch's session `session`. */
  opencodeShell(launchId: string, session: string, event: unknown): void;
  /** The agent's process ended (Codex, OpenCode): the background work it held ended with it. */
  jobsGone(launchId: string): void;
}

/**
 * The command Codex was asked to run. It says it inside the shell it starts (`/bin/zsh -lc 'bun test'`, the script
 * quoted as one shell word): that script, unquoted. Anything else as it is.
 */
export function codexCommand(raw: unknown): string {
  const command = text(raw);
  const script = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+/.exec(command)?.[0];
  if (!script) return command;
  const piece = /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])|([^\s'"\\]+)/y;
  piece.lastIndex = script.length;
  let word = "";
  while (piece.lastIndex < command.length) {
    const part = piece.exec(command);
    if (!part) return command;
    word += part[1] ?? part[2]?.replace(/\\(["\\$`\n])/g, "$1") ?? part[3] ?? part[4];
  }
  return word.trim() ? word : command;
}

export function createRunStepFeeds(steps: RunSteps, jobs?: WaitingJobs): RunStepFeeds {
  // OpenCode names a tool when its input starts and gives the input later with no name; by launch, then call id.
  const opencodeTools = new Map<string, Map<string, string>>();
  // A Pi retry continues the same run: the agent_start after it is not a new turn.
  const piRetrying = new Set<string>();

  return {
    turnStart: (launchId) => steps.turnStart(launchId),
    turnEnd: (launchId) => {
      piRetrying.delete(launchId);
      opencodeTools.delete(launchId);
      steps.turnEnd(launchId);
    },
    codex(launchId, method, raw) {
      const params = obj(raw);
      switch (method) {
        case "turn/started":
          return steps.turnStart(launchId);
        case "turn/completed":
          return steps.turnEnd(launchId);
        case "item/reasoning/summaryTextDelta":
        case "item/reasoning/textDelta":
          return steps.words(launchId, "Thinking", text(params.delta));
        case "item/agentMessage/delta":
          return steps.words(launchId, "Writing", text(params.delta));
        case "item/started": {
          const item = obj(params.item);
          const key = id(item.id);
          const type = text(item.type);
          // A command with a process of its own runs until that process exits, past its turn's end when left running.
          if (key && type === "commandExecution" && id(item.processId)) jobs?.start(launchId, key, codexCommand(item.command));
          if (!type || CODEX_NOT_STEPS.has(type)) return;
          if (type === "contextCompaction") return steps.begin(launchId, { key: key ?? undefined, label: "Compacting its context" });
          if (type === "mcpToolCall") return steps.begin(launchId, { key: key ?? undefined, label: `Used ${text(item.tool) || text(item.server) || "a tool"}` });
          if (type === "webSearch") return steps.begin(launchId, { key: key ?? undefined, ...inboxToolStepWords({ name: "web_search", input: { query: item.query } }) });
          const changes = Array.isArray(item.changes) ? item.changes.map(obj) : [];
          const words = inboxToolStepWords({ name: type, input: type === "fileChange" ? { changes } : { command: codexCommand(item.command) } });
          const detail = type === "fileChange" ? diffDetail(changes.map((change) => text(change.diff))) : undefined;
          return steps.begin(launchId, { key: key ?? undefined, ...words, detail: detail ?? words.detail });
        }
        case "item/completed": {
          const item = obj(params.item);
          const key = id(item.id);
          if (!key) return;
          jobs?.end(launchId, key);
          if (item.type === "commandExecution") {
            const exit = typeof item.exitCode === "number" ? item.exitCode : null;
            const output = lastOutputLine(text(item.aggregatedOutput));
            return steps.finish(launchId, key, { detail: exit ? `Exit ${exit}${output ? ` · ${output}` : ""}` : output, failed: !!exit || item.status === "failed" });
          }
          return steps.finish(launchId, key, { failed: item.status === "failed" });
        }
        default:
          return;
      }
    },

    pi(launchId, raw) {
      const event = obj(raw);
      switch (event.type) {
        case "agent_start":
          if (piRetrying.delete(launchId)) return;
          return steps.turnStart(launchId);
        case "agent_end":
          if (event.willRetry === true) return void piRetrying.add(launchId);
          return steps.turnEnd(launchId);
        case "agent_settled":
          piRetrying.delete(launchId);
          return steps.turnEnd(launchId);
        case "tool_execution_start": {
          const key = id(event.toolCallId);
          return steps.begin(launchId, { key: key ?? undefined, ...inboxToolStepWords({ name: text(event.toolName), input: event.args }) });
        }
        case "tool_execution_end": {
          const key = id(event.toolCallId);
          if (!key) return;
          const details = obj(obj(event.result).details);
          return steps.finish(launchId, key, { detail: typeof details.diff === "string" ? diffDetail([details.diff]) : undefined, failed: event.isError === true });
        }
        case "message_update": {
          const part = obj(event.assistantMessageEvent);
          if (part.type === "thinking_delta") return steps.words(launchId, "Thinking", text(part.delta));
          if (part.type === "text_delta") return steps.words(launchId, "Writing", text(part.delta));
          return;
        }
        default:
          return;
      }
    },

    opencode(launchId, raw) {
      const event = obj(raw);
      const data = obj(event.data);
      const type = text(event.type);
      if (type === "session.execution.started") return steps.turnStart(launchId);
      if (type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.execution.interrupted") {
        opencodeTools.delete(launchId);
        return steps.turnEnd(launchId);
      }
      if (type === "session.reasoning.delta") return steps.words(launchId, "Thinking", text(data.delta));
      if (type === "session.text.delta") return steps.words(launchId, "Writing", text(data.delta));
      const key = id(data.id);
      if (!key) return;
      const named = opencodeTools.get(launchId) ?? new Map<string, string>();
      if (type === "session.tool.input.started") {
        const name = text(data.name);
        named.set(key, name);
        opencodeTools.set(launchId, named);
        return steps.begin(launchId, { key, ...inboxToolStepWords({ name }) });
      }
      // A step either way: OpenCode may send the call with no input.started before it.
      if (type === "session.tool.called") return steps.begin(launchId, { key, ...inboxToolStepWords({ name: named.get(key) ?? (text(data.name) || null), input: data.input }) });
      if (type === "session.tool.success" || type === "session.tool.failed") {
        named.delete(key);
        return steps.finish(launchId, key, { failed: type === "session.tool.failed" });
      }
    },

    opencodeShell(launchId, session, raw) {
      const event = obj(raw);
      const data = obj(event.data ?? event.properties);
      if (event.type === "shell.created") {
        const info = obj(data.info);
        if (obj(info.metadata).sessionID !== session || (info.status !== undefined && info.status !== "running")) return;
        const key = id(info.id);
        const started = obj(info.time).started;
        if (key) jobs?.start(launchId, key, info.command, typeof started === "number" ? started : undefined);
        return;
      }
      if (event.type === "shell.exited") {
        const key = id(data.id) ?? id(obj(data.info).id);
        if (key) jobs?.end(launchId, key);
      }
    },

    jobsGone(launchId) {
      jobs?.forget(launchId);
    },

    claude(launchId, raw) {
      for (const one of Array.isArray(raw) ? raw : []) {
        const event = obj(one);
        const key = id(event.id);
        switch (event.kind) {
          case "turn_start":
            steps.turnStart(launchId);
            // Its last list is from before this turn: the turn may be there because a job ended, and may never say again.
            jobs?.doubt(launchId);
            break;
          case "turn_end":
            steps.turnEnd(launchId);
            break;
          case "words":
            steps.words(launchId, event.as === "thinking" ? "Thinking" : "Writing", text(event.text));
            break;
          case "tool": {
            if (!key) break;
            const words = inboxToolStepWords({ name: text(event.name) || null, input: event.input });
            steps.begin(launchId, { key, ...words });
            break;
          }
          case "tool_end":
            if (key) steps.finish(launchId, key, { detail: text(event.detail) || undefined, failed: event.failed === true });
            break;
        }
      }
    },

    acp(launchId, raw) {
      const update = obj(raw);
      const kind = text(update.sessionUpdate);
      if (kind === "agent_thought_chunk" || kind === "agent_message_chunk") {
        const content = obj(update.content);
        if (content.type !== undefined && content.type !== "text") return;
        return steps.words(launchId, kind === "agent_thought_chunk" ? "Thinking" : "Writing", text(content.text));
      }
      if (kind !== "tool_call" && kind !== "tool_call_update") return;
      const key = id(update.toolCallId);
      if (!key) return;
      const meta = obj(update._meta);
      const location = Array.isArray(update.locations) ? obj(update.locations[0]) : {};
      const named = text(update.name) || text(meta.tool_name) || null;
      const diff = Array.isArray(update.content) ? update.content.map(obj).find((part) => part.type === "diff") : undefined;
      const detail = diff ? textChangeDetail(text(diff.oldText), text(diff.newText)) : undefined;
      const change = diff ? { old: text(diff.oldText), new: text(diff.newText) } : undefined;
      const out = Array.isArray(update.content) ? update.content.map(obj).filter((part) => part.type === "content").map((part) => text(obj(part.content).text)).filter(Boolean).join("\n") : "";
      if (kind === "tool_call" || update.title !== undefined || update.rawInput !== undefined) {
        const words = inboxToolStepWords({ name: named, kind: text(update.kind) || null, title: text(update.title) || null, path: text(location.path) || null, input: update.rawInput });
        const step = { key, ...words, detail: detail ?? words.detail, diff: change };
        if (kind === "tool_call") steps.begin(launchId, step);
        else steps.update(launchId, key, step);
      }
      if (update.status === "completed" || update.status === "failed") steps.finish(launchId, key, { detail, failed: update.status === "failed", out: out || undefined, diff: change });
    },
  };
}
