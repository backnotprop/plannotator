import { isInboxId } from "@plannotator/core/inbox-types";

/**
 * Every tool the Inbox's MCP server can serve, by name (`inbox_help` aside: inbox-mcp-help.ts). Re-exported by
 * inbox-mcp.ts; kept here so a launcher can name them (Oh My Pi's own names for them, inbox-launch-omp.ts) without
 * loading the MCP server.
 */
export const INBOX_MCP_TOOLS = ["send_message", "read_thread", "search", "resolve_message", "snooze_thread", "rename_thread", "add_rule", "thread_pulls", "get_guide_brief", "submit_guide", "card", "steps", "routine"] as const;

/** read_thread's options (its input schema in inbox-mcp.ts). */
const READ_OPTIONS = ["thread_id", "message_id", "project_path", "asked_by", "include_resolved", "limit", "expand", "before", "after", "format", "priority_list", "agent_session"] as const;

const LOGGED: ReadonlySet<string> = new Set([...INBOX_MCP_TOOLS, "inbox_help"]);

/** The tool an MCP body calls, for the debug log: a name of ours, `*` for any other, null when it calls none. */
export function inboxMcpToolLabel(body: unknown): string | null {
  const names = (Array.isArray(body) ? body : [body])
    .filter((call) => (call as { method?: unknown } | null)?.method === "tools/call")
    .map((call) => (call as { params?: { name?: unknown } }).params?.name)
    .map((name) => (typeof name === "string" && LOGGED.has(name) ? name : "*"));
  return names.length > 0 ? [...new Set(names)].join("+") : null;
}

/**
 * Which form of read_thread an MCP body asks for, for the debug log: the names of the options given (`*` for one that is
 * not ours), `format`, `limit` and the thread's id. Never another option's value: the log may be pasted in public.
 */
export function inboxMcpReadForm(body: unknown): Record<string, unknown> {
  const call = (Array.isArray(body) ? body : [body]).find((one) => (one as { params?: { name?: unknown } } | null)?.params?.name === "read_thread") as { params: { arguments?: unknown } } | undefined;
  const given = call?.params.arguments;
  if (!given || typeof given !== "object") return {};
  const { format, limit, thread_id: thread } = given as Record<string, unknown>;
  const names = Object.keys(given);
  const options = [...READ_OPTIONS.filter((name) => names.includes(name)), ...(names.some((name) => !(READ_OPTIONS as readonly string[]).includes(name)) ? ["*"] : [])];
  return {
    options,
    ...(format === undefined ? {} : { format: format === "full" ? format : "*" }),
    ...(limit === undefined ? {} : { limit: typeof limit === "number" ? limit : "*" }),
    ...(thread === undefined ? {} : { thread: isInboxId("msg", thread) ? thread : "*" }),
  };
}
