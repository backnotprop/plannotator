/**
 * A Codex the Inbox starts (inbox-launch-codex.ts) and its permissions:
 *
 * - Its own Inbox tools never ask. The thread's config sets the Inbox MCP server's tools to need no approval
 *   (`mcp_servers.plannotator-inbox.default_tools_approval_mode = "approve"`), and should Codex ask anyway, an
 *   `mcpServer/elicitation/request` that names the Inbox's own MCP server is accepted: that server never asks the
 *   person anything itself, so such a request is Codex asking leave to call one of its tools.
 * - Settings → Agents' "Start new sessions with full permissions" (`launch.full_permissions`): the thread starts and
 *   resumes with `approvalPolicy: "never"` and `sandbox: "danger-full-access"`.
 *
 * Neither may cost a start: a Codex that refuses them (a company-managed Codex can forbid `never`; an older one may not
 * know the key) is asked again with less: full permissions without the tools' approval, then the tools' approval
 * without full permissions, then neither. Only when full permissions alone were refused does a launch that wanted them
 * run in the person's own Codex settings (approvals come as cards, never answered for them), say so in the thread
 * once, and get recorded as not full: at its start or at a later resume alike.
 */
import { INBOX_MCP_SERVER_NAME } from "./inbox-agents";
import { launchNoteText } from "./inbox-launch-host";

type Rpc = Record<string, any>;

/** The thread config key that makes every tool of the Inbox's MCP server run without asking. */
export const CODEX_INBOX_TOOLS_APPROVAL_KEY = `mcp_servers.${INBOX_MCP_SERVER_NAME}.default_tools_approval_mode`;

/**
 * The config overrides every launched thread gets for its own Inbox tools. `required`: Codex gives any other MCP server
 * one second and then runs the turn without its tools, so on a busy computer the agent could not answer. It gives up
 * before the Inbox stops waiting for the thread, which leaves time to start again without these.
 */
export const codexInboxToolsConfig = (): Rpc => ({
  [CODEX_INBOX_TOOLS_APPROVAL_KEY]: "approve",
  [`mcp_servers.${INBOX_MCP_SERVER_NAME}.required`]: true,
  [`mcp_servers.${INBOX_MCP_SERVER_NAME}.startup_timeout_sec`]: 20,
});

/** `thread/start` and `thread/resume` params for a launch with full permissions: never ask, no sandbox. */
export function codexFullParams(launch: { full_permissions?: true }): Rpc {
  return launch.full_permissions === true ? { approvalPolicy: "never", sandbox: "danger-full-access" } : {};
}

/**
 * Whether an `mcpServer/elicitation/request` is Codex asking leave to run a tool of the Inbox's own MCP server on
 * `thread`: the request names that server (`serverName`), and the thread when it names one.
 */
export function codexInboxToolElicitation(method: string, params: Rpc, thread: string): boolean {
  if (method !== "mcpServer/elicitation/request") return false;
  const server = params?.serverName ?? params?.server_name;
  if (server !== INBOX_MCP_SERVER_NAME) return false;
  const on = params?.threadId ?? params?.thread_id;
  return on === undefined || on === null || on === thread;
}

/** The answer that lets that call run. */
export const CODEX_ELICITATION_ACCEPT = { action: "accept", content: {} } as const;

const REASON_MAX = 300;

/** The thread note when Codex refused full permissions and started with the person's own Codex settings. */
export function codexFullRefusedNote(reason: string): string {
  const shown = launchNoteText(reason, REASON_MAX);
  return shown
    ? `Codex didn't accept full permissions here (“${shown}”), so it started with your own Codex settings.`
    : "Codex didn't accept full permissions here, so it started with your own Codex settings.";
}
