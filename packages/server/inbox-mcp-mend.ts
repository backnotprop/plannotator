/**
 * Plannotator Inbox MCP: the slips agents make in a call's fields, mended
 * before the tool's schema reads them, so the tool does what the agent
 * plainly meant instead of refusing it.
 *
 *  - `id` for `thread_id` on a tool that reads or changes one thread
 *    (read_thread's own text says "Without an id, list ..."). The same id in
 *    both is one; two different ids are still refused as before. `routine`
 *    has its own `id` (sch_…) and is not touched.
 *  - `supersedes` as one string, not a list of one.
 *
 * Nothing an agent reads changes: the schema is wrapped in `z.preprocess`,
 * which lists as the schema it wraps (`tools/list` is byte for byte the same).
 */
import * as z from "zod";

/** The tools whose `thread_id` also takes `id`. */
export const INBOX_THREAD_ID_ALIAS_TOOLS: ReadonlySet<string> = new Set(["read_thread", "steps", "snooze_thread", "rename_thread", "thread_pulls"]);

/** A tool call's arguments with the slips above mended; anything else is returned as it came. */
export function mendInboxToolInput(tool: string, input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const fields = input as Record<string, unknown>;
  if (INBOX_THREAD_ID_ALIAS_TOOLS.has(tool) && typeof fields.id === "string" && (fields.thread_id === undefined || fields.thread_id === fields.id)) {
    const { id, ...rest } = fields;
    return { ...rest, thread_id: id };
  }
  if (tool === "send_message" && typeof fields.supersedes === "string") return { ...fields, supersedes: [fields.supersedes] };
  return input;
}

/** A tool's registration with its input schema mending the slips first; one with nothing to mend is returned as it is. */
export function withMendedInput(tool: string, config: unknown): unknown {
  if (!INBOX_THREAD_ID_ALIAS_TOOLS.has(tool) && tool !== "send_message") return config;
  const schema = (config as { inputSchema?: unknown } | null)?.inputSchema;
  if (!(schema instanceof z.ZodType)) return config;
  return { ...(config as object), inputSchema: z.preprocess((input) => mendInboxToolInput(tool, input), schema) };
}
