/**
 * An agent tool call for a command of the table (`questions ask|replace|withdraw|done`): the same `/mcp` call
 * `plannotator inbox call` makes, with the caller filled the same way (inbox-mcp-shim.ts `fillInboxToolArguments`), so
 * the tool's own rules decide, here and on a linked computer: nothing about questions is checked twice.
 */

import { inboxKeyedCall, inboxNoAnswerText, inboxToolCallParams, mcpAnswerOfResponse } from "@plannotator/shared/inbox/connection";
import { AUTHOR_TOOLS, fillInboxToolArguments, inboxSessionProjectFromEnv } from "../inbox-mcp-shim";

export type ToolAnswer = { ok: true; result: Record<string, unknown> } | { ok: false; code: string; message: string };

export async function inboxToolCall(
  port: number,
  timeoutMs: number,
  where: { cwd: string; env: Record<string, string | undefined> },
  action: string,
  args: Record<string, unknown>,
  by: Record<string, string | true> | null,
): Promise<ToolAnswer> {
  const text = (key: string) => (typeof by?.[key] === "string" ? (by[key] as string) : undefined);
  const session = text("session");
  const caller = session ? { session, ...(text("host") ? { host: text("host") } : {}), ...(text("name") ? { name: text("name") } : {}) } : null;
  const call = fillInboxToolArguments({ method: "tools/call", params: { name: action, arguments: args } }, where.cwd, null, caller, null, inboxSessionProjectFromEnv(where.env));
  const filled = call.params!.arguments as Record<string, unknown>;
  // An agent's shell that names no session (Gemini CLI, Cursor…): its message carries that agent's name, as `call` does.
  if (!caller && text("name") && AUTHOR_TOOLS.has(action)) {
    filled.agent_name = text("name");
    if (text("host")) filled.agent_host = text("host");
  }
  const keyed = inboxKeyedCall(action, filled, crypto.randomUUID());
  const params = inboxToolCallParams({ name: action, arguments: keyed.args }, { wakes: false, workingFolder: where.cwd });
  let answer: ReturnType<typeof mcpAnswerOfResponse>;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    answer = mcpAnswerOfResponse(response.status, await response.text());
  } catch {
    return { ok: false, code: "inbox_no_answer", message: inboxNoAnswerText(keyed.key, "--key") };
  }
  if (!answer) return { ok: false, code: "inbox_no_answer", message: inboxNoAnswerText(keyed.key, "--key") };
  if (answer.error) return { ok: false, code: "inbox_error", message: answer.error.message ?? "The Inbox refused the call." };
  const result = answer.result as { content?: { text?: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean } | undefined;
  const words = (result?.content ?? []).map((part) => part.text ?? "").join("\n");
  if (result?.isError) {
    const coded = /^([a-z][a-z0-9_]*): ([\s\S]*)$/.exec(words);
    return coded ? { ok: false, code: coded[1]!, message: coded[2]!.trim() } : { ok: false, code: "invalid_arguments", message: words || "The call was refused." };
  }
  return { ok: true, result: { ...(result?.structuredContent ?? {}), text: words } };
}
