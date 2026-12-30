/**
 * Whether an ACP agent's permission request is for one of the Inbox's own tools (the `plannotator-inbox` MCP server's
 * actions, INBOX_TOOL_ACTIONS), which a session the Inbox started uses without a card (the owner, 2026-12-08: "I want
 * it to work"). Matched by the names the agent sets; nothing else in the request's input is read.
 *
 * - Vibe names an MCP tool `{server}_{tool}` in `_meta.tool_name`: `plannotator-inbox_<action>`, also
 *   `plannotator_inbox_<action>` (a normalised server name), or the single tool `plannotator_inbox`.
 * - Grok Build titles an MCP call `plannotator-inbox__<action>` with kind `other`: matched on both, exactly.
 * - Antigravity sends an MCP call in one of two shapes, both seen on real runs:
 *   - the server passed in `session/new` only (agy 1.5.25, the usual case): `name: "mcp_<server>_<tool>"`,
 *     `kind: "other"`, `title: "Run <name>"`, no `_meta`, `rawInput` the tool's own arguments plus agy's `toolSummary`.
 *     Matched on `name` alone, exactly `mcp_plannotator-inbox_<action>` (the server name the Inbox passes): no prefix,
 *     no trim, so `mcp_plannotator-inbox-x_<action>` or `mcp_plannotator-inbox_x_<action>` is never the Inbox's. The
 *     kind is not read (agy's other shape sends `execute`), nor the title or input.
 *   - the person's own entry of that name too (agy 1.5.26): `kind: "execute"`, `title: "MCP Tool <action>"`,
 *     `_meta: null`, `rawInput { ServerName, ToolName, Arguments }`: `ToolName` the bare action, `ServerName`
 *     `plannotator-inbox`, or `plannotator-inbox_<suffix>` for a second server of that name (agy runs both the person's
 *     own entry and the one the Inbox passes). Matched on those two fields (also `serverName`/`toolName`), so another
 *     server's tool of the same name is never taken for the Inbox's.
 */

import { INBOX_TOOL_ACTIONS, INBOX_TOOL_NAME } from "@plannotator/shared/inbox/connection";
import { INBOX_MCP_SERVER_NAME } from "./inbox-agents";
import type { AcpCall } from "./inbox-launch-acp-call";
import { INBOX_HELP_TOOL } from "./inbox-mcp-help";

/** How an agent names the Inbox's tools in a permission request. */
export type AcpInboxToolNames = "vibe" | "antigravity" | "grok";

/** The Inbox MCP server's own tools: its actions, and its read-only help (the instructions send agents to it). */
const ACTIONS: ReadonlySet<string> = new Set([...INBOX_TOOL_ACTIONS, INBOX_HELP_TOOL]);
const SERVER = INBOX_MCP_SERVER_NAME;
const SERVER_UNDERSCORED = SERVER.replace(/-/g, "_");
const VIBE_PREFIXES = [`${SERVER}_`, `${SERVER_UNDERSCORED}_`];
/** Grok Build titles an MCP call `<server>__<tool>`, kind `other` (seen live with grok 1.0.x by the removed runner, #2174). */
const GROK_PREFIX = `${SERVER}__`;

/** The action a prefixed name names, or null: `<prefix><action>` for an action in the fixed list. */
function prefixed(name: string, prefixes: readonly string[]): string | null {
  for (const prefix of prefixes) if (name.startsWith(prefix) && ACTIONS.has(name.slice(prefix.length))) return name.slice(prefix.length);
  return null;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The only keys agy's MCP call input has; any other key (a shell call's `CommandLine`, say) means it is not one. */
const AGY_MCP_KEYS: ReadonlySet<string> = new Set(["Arguments", "arguments", "ServerName", "serverName", "ToolName", "toolName"]);

/**
 * agy's MCP call fields: `ToolName` and `ServerName` (or their lower-camel forms), trimmed; empty when absent or when
 * the input has any key an MCP call does not carry.
 */
function agyMcpCall(call: AcpCall): { tool: string; server: string } {
  const input = call.rawInput;
  if (!input || typeof input !== "object" || Array.isArray(input)) return { tool: "", server: "" };
  if (Object.keys(input).some((key) => !AGY_MCP_KEYS.has(key))) return { tool: "", server: "" };
  const fields = input as Record<string, unknown>;
  return { tool: text(fields.ToolName ?? fields.toolName), server: text(fields.ServerName ?? fields.serverName) };
}

/** agy's tool names for the Inbox's own MCP tools when the Inbox passes the server: `mcp_plannotator-inbox_<action>`. */
const AGY_TOOL_NAMES: ReadonlyMap<string, string> = new Map([...ACTIONS].map((action) => [`mcp_${SERVER}_${action}`, action] as const));

/** The Inbox's own server as agy names it: `plannotator-inbox`, or `plannotator-inbox_<suffix>` for a second one. */
const isInboxServer = (server: string): boolean => server === SERVER || server.startsWith(`${SERVER}_`);

/**
 * The Inbox action a request's tool call is for (`plannotator_inbox` for Vibe's single tool), or null when it is not
 * one of the Inbox's own tools. `call`: the request's tool call laid over its updates (`acpRequestCall`). `log`: one
 * line when an Antigravity call names an Inbox action on another server (the host and action only).
 */
export function acpInboxToolAction(agent: AcpInboxToolNames, call: AcpCall | undefined, log?: (line: string) => void): string | null {
  if (!call) return null;
  if (agent === "vibe") {
    const metaName = text(call._meta?.tool_name);
    if (!metaName) return null;
    return metaName === INBOX_TOOL_NAME ? INBOX_TOOL_NAME : prefixed(metaName, VIBE_PREFIXES);
  }
  if (agent === "grok") {
    const title = text(call.title);
    return call.kind === "other" && title.startsWith(GROK_PREFIX) && ACTIONS.has(title.slice(GROK_PREFIX.length)) ? title.slice(GROK_PREFIX.length) : null;
  }
  // A call agy names `mcp_…` is decided by that name alone: another server's tool never reaches the input check below.
  if (typeof call.name === "string" && call.name.startsWith("mcp_")) return AGY_TOOL_NAMES.get(call.name) ?? null;
  const { tool, server } = agyMcpCall(call);
  if (!ACTIONS.has(tool)) return null;
  if (isInboxServer(server)) return tool;
  log?.(`Inbox launch: an Antigravity approval request names the Inbox action ${tool} on another server; not taken for the Inbox's own tool`);
  return null;
}
