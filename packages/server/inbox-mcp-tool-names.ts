/**
 * Every tool the Inbox's MCP server can serve, by name (`inbox_help` aside: inbox-mcp-help.ts). Re-exported by
 * inbox-mcp.ts; kept here so a launcher can name them (Oh My Pi's own names for them, inbox-launch-omp.ts) without
 * loading the MCP server.
 */
export const INBOX_MCP_TOOLS = ["send_message", "read_thread", "search", "resolve_message", "snooze_thread", "rename_thread", "add_rule", "thread_pulls", "get_guide_brief", "submit_guide", "card", "steps", "routine"] as const;
