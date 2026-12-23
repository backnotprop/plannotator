/**
 * Every tool the Inbox's MCP server can serve, by name (`inbox_help` aside: inbox-mcp-help.ts). Re-exported by
 * inbox-mcp.ts; kept here so a launcher can name them (Oh My Pi's own names for them, inbox-launch-omp.ts) without
 * loading the MCP server.
 */
export const INBOX_MCP_TOOLS = ["send_message", "read_thread", "search", "resolve_message", "snooze_thread", "rename_thread", "add_rule", "thread_pulls", "get_guide_brief", "submit_guide", "card", "steps", "routine"] as const;

const LOGGED: ReadonlySet<string> = new Set([...INBOX_MCP_TOOLS, "inbox_help"]);

/** The tool an MCP body calls, for the debug log: a name of ours, `*` for any other, null when it calls none. */
export function inboxMcpToolLabel(body: unknown): string | null {
  const names = (Array.isArray(body) ? body : [body])
    .filter((call) => (call as { method?: unknown } | null)?.method === "tools/call")
    .map((call) => (call as { params?: { name?: unknown } }).params?.name)
    .map((name) => (typeof name === "string" && LOGGED.has(name) ? name : "*"));
  return names.length > 0 ? [...new Set(names)].join("+") : null;
}
