/**
 * The OpenCode 2 commands this session offers in the Inbox's `/` list (INBOX_COMMANDS_POLL_FIELD). `ctx.command.list()`
 * holds prompt templates only (the built-ins `init` and `review` included): each starts a turn, so each is offered as
 * `run`. `compact` is not a command there. `ctx.skill.list()` entries are offered as `skill`: the model invokes them.
 */
import { isInboxCommandName, type InboxAgentCommand } from "@plannotator/shared/inbox/connection";
import { readListPayload } from "./v2-client";

export function openCodeAgentCommands(input: { commands: unknown; skills: unknown; canRun: boolean }): InboxAgentCommand[] {
  const out: InboxAgentCommand[] = [];
  const seen = new Set<string>();
  const add = (entries: ReturnType<typeof readListPayload>, kind: InboxAgentCommand["kind"]) => {
    for (const entry of entries) {
      if (!isInboxCommandName(entry.name) || entry.name === "compact" || seen.has(entry.name)) continue;
      seen.add(entry.name);
      out.push({ name: entry.name, description: entry.description ?? "", kind });
    }
  };
  if (input.canRun) add(readListPayload(input.commands), "run");
  add(readListPayload(input.skills), "skill");
  return out;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export function contextMessageIds(context: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(context)) return ids;
  for (const message of context) {
    const id = recordOf(message)?.id;
    if (typeof id === "string") ids.add(id);
  }
  return ids;
}

/** The text of the newest assistant message that is not in `before`, or "" when there is none. */
export function lastAssistantText(context: unknown, before: ReadonlySet<string>): string {
  if (!Array.isArray(context)) return "";
  for (let index = context.length - 1; index >= 0; index--) {
    const message = recordOf(context[index]);
    if (!message || (message.type !== "assistant" && message.role !== "assistant")) continue;
    if (typeof message.id === "string" && before.has(message.id)) continue;
    const content = message.content;
    const text = typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.flatMap((part) => (recordOf(part)?.type === "text" && typeof recordOf(part)?.text === "string" ? [recordOf(part)!.text as string] : [])).join("\n")
        : "";
    if (text.trim()) return text.trim();
  }
  return "";
}

const HELD_REASON = /stop|interrupt|busy|running|queue|limit/i;

export function isHeldCommandError(error: unknown): boolean {
  return HELD_REASON.test(error instanceof Error ? error.message : String(error));
}
