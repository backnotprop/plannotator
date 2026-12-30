/**
 * An MCP line handed on to the Inbox's `/mcp` over HTTP. Since protocol 2026-07-28 a message names its own version (and
 * method and tool) in its `_meta`, and the server refuses one whose HTTP headers don't say the same. Codex 0.177 asks
 * `server/discover` this way before anything else, and drops a server that answers it with that refusal.
 */
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";

/** The headers such a message needs; null for an older one, whose version its `initialize` settled. */
export function inboxMcpEnvelopeHeaders(message: { id?: unknown; method?: unknown; params?: unknown }): Record<string, string> | null {
  const params = message.params as { _meta?: Record<string, unknown>; name?: unknown } | undefined;
  const version = params?._meta?.[VERSION_KEY];
  if (typeof version !== "string") return null;
  return {
    "MCP-Protocol-Version": version,
    ...("id" in message && typeof message.method === "string" ? { "Mcp-Method": message.method, ...(message.method === "tools/call" && typeof params?.name === "string" ? { "Mcp-Name": params.name } : {}) } : {}),
  };
}
