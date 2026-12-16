/**
 * What one message of a Conductor session's transcript says, for the thread (inbox-launch-conductor.ts).
 *
 * Conductor's contract gives each message an `id`, a `type` (a string) and a `content` with no schema at all
 * (openapi.json: `content: {}`). The one type its docs name is `userMessage` (the attachments endpoint: "Attachment
 * ids appear in the attachments of userMessage messages"): a message a person (or the API) sent the agent. Everything
 * else here is read, not known: an agent's words as the Claude Agent SDK writes a message (`assistant`, its
 * `message.content` blocks of `text` and `tool_use`; `user` with `tool_result` blocks), or as plain text in
 * `content` / `content.text`. A message of no shape read here is passed over, never guessed at, and the host counts
 * it (`unread`) so a real transcript of another shape shows up as exactly that.
 */

export type ConductorEntry =
  | { kind: "person"; text: string }
  | { kind: "agent"; text: string | null; tools: { id: string; name: string; input: unknown }[] }
  | { kind: "tool_results"; done: { id: string; failed: boolean }[] }
  | { kind: "unread" };

const obj = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The text of `content` as plain text, a `{ text }`, a `{ message }` string, or the `text` blocks of a block list. */
function textOf(content: unknown): string | null {
  if (typeof content === "string") return content;
  const c = obj(content);
  if (typeof c.text === "string") return c.text;
  if (typeof c.message === "string") return c.message;
  const blocks = Array.isArray(content) ? content : Array.isArray(c.content) ? c.content : Array.isArray(obj(c.message).content) ? (obj(c.message).content as unknown[]) : typeof obj(c.message).content === "string" ? [{ type: "text", text: obj(c.message).content }] : null;
  if (!blocks) return null;
  const texts = blocks.map(obj).filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text as string);
  return texts.length > 0 ? texts.join("\n\n") : null;
}

function blocksOf(content: unknown): Record<string, unknown>[] {
  const c = obj(content);
  const list = Array.isArray(content) ? content : Array.isArray(c.content) ? c.content : Array.isArray(obj(c.message).content) ? obj(c.message).content : [];
  return (list as unknown[]).map(obj);
}

const roleOf = (content: unknown): string | null => str(obj(content).role) ?? str(obj(obj(content).message).role);

export function readConductorEntry(message: { type: string; content: unknown }): ConductorEntry {
  const type = message.type;
  const role = roleOf(message.content);
  if (type === "userMessage") {
    const text = textOf(message.content);
    return text !== null ? { kind: "person", text } : { kind: "unread" };
  }
  // The SDK's `user` message that carries tool results back to the agent: a step's end, never the person's words.
  if ((type === "user" || role === "user") && blocksOf(message.content).some((b) => b.type === "tool_result")) {
    return {
      kind: "tool_results",
      done: blocksOf(message.content)
        .filter((b) => b.type === "tool_result" && typeof b.tool_use_id === "string")
        .map((b) => ({ id: b.tool_use_id as string, failed: b.is_error === true })),
    };
  }
  if (type === "assistant" || type === "assistantMessage" || type === "agentMessage" || role === "assistant") {
    const tools = blocksOf(message.content)
      .filter((b) => b.type === "tool_use" && typeof b.id === "string")
      .map((b) => ({ id: b.id as string, name: str(b.name) ?? "a tool", input: b.input }));
    const text = textOf(message.content);
    if (text === null && tools.length === 0) return { kind: "unread" };
    return { kind: "agent", text: text !== null && text.trim() ? text : null, tools };
  }
  return { kind: "unread" };
}
