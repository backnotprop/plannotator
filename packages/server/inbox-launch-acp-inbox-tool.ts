/**
 * Whether an ACP agent's permission request is for one of the Inbox's own tools (the `plannotator-inbox` MCP server's
 * actions, INBOX_TOOL_ACTIONS), which a session the Inbox started uses without a card (the owner, 2026-12-08: "I want
 * it to work"). Matched by name only; nothing in the request's input is read.
 *
 * - Vibe names an MCP tool `{server}_{tool}` in `_meta.tool_name`: `plannotator-inbox_<action>`, also
 *   `plannotator_inbox_<action>` (a normalised server name), or the single tool `plannotator_inbox`.
 * - Antigravity (agy) runs the person's own `plannotator-inbox` entry, and how it names that server's tools is not known:
 *   the same forms, `plannotator-inbox/<action>`, `plannotator-inbox.<action>`, `plannotator-inbox: <action>`,
 *   `mcp__plannotator-inbox__<action>`, `mcp__plannotator__plannotator_inbox`, and the bare `<action>` (a person saw
 *   cards for `read_thread`), read from `_meta.tool_name` when the request has one, else from its `title`. The bare name
 *   only for a call whose kind is not `execute`, `edit`, `delete` or `move`: an Inbox tool is never one of those, and a
 *   command an agent titled `send_message` still draws its card.
 */

import { INBOX_TOOL_ACTIONS, INBOX_TOOL_NAME } from "@plannotator/shared/inbox/connection";
import { INBOX_MCP_SERVER_NAME } from "./inbox-agents";
import type { AcpCall } from "./inbox-launch-acp-call";

/** How an agent names the Inbox's tools in a permission request. */
export type AcpInboxToolNames = "vibe" | "antigravity";

const ACTIONS: ReadonlySet<string> = new Set(INBOX_TOOL_ACTIONS);
/** The kinds an Inbox tool call never has: a bare action name with one of them is the agent's own tool. */
const NEVER_INBOX_KINDS: ReadonlySet<string> = new Set(["execute", "edit", "delete", "move"]);
const SERVER = INBOX_MCP_SERVER_NAME;
const SERVER_UNDERSCORED = SERVER.replace(/-/g, "_");
/** The names of the single-tool form (the Claude Code connection's `plannotator_inbox`), as either agent may spell it. */
const SINGLE_TOOL: ReadonlySet<string> = new Set([INBOX_TOOL_NAME, `mcp__plannotator__${INBOX_TOOL_NAME}`]);

/** The action a prefixed name names, or null: `<prefix><action>` for an action in the fixed list. */
function prefixed(name: string, prefixes: readonly string[]): string | null {
  for (const prefix of prefixes) if (name.startsWith(prefix) && ACTIONS.has(name.slice(prefix.length))) return name.slice(prefix.length);
  return null;
}

const VIBE_PREFIXES = [`${SERVER}_`, `${SERVER_UNDERSCORED}_`];
const ANTIGRAVITY_PREFIXES = [...VIBE_PREFIXES, `${SERVER}/`, `${SERVER}.`, `${SERVER}: `, `mcp__${SERVER}__`];

/**
 * The Inbox action a request's tool call is for (`plannotator_inbox` for the single tool), or null when it is not one of
 * the Inbox's own tools. `call`: the request's tool call laid over its updates (`acpRequestCall`).
 */
export function acpInboxToolAction(agent: AcpInboxToolNames, call: AcpCall | undefined): string | null {
  if (!call) return null;
  const metaName = typeof call._meta?.tool_name === "string" ? call._meta.tool_name.trim() : "";
  if (agent === "vibe") {
    if (!metaName) return null;
    return metaName === INBOX_TOOL_NAME ? INBOX_TOOL_NAME : prefixed(metaName, VIBE_PREFIXES);
  }
  const name = metaName || (typeof call.title === "string" ? call.title.trim() : "");
  if (!name) return null;
  if (SINGLE_TOOL.has(name)) return INBOX_TOOL_NAME;
  const action = prefixed(name, ANTIGRAVITY_PREFIXES);
  if (action) return action;
  const kind = typeof call.kind === "string" ? call.kind : "";
  return ACTIONS.has(name) && !NEVER_INBOX_KINDS.has(kind) ? name : null;
}
