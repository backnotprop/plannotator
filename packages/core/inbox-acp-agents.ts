/**
 * Kiro CLI, GitHub Copilot CLI, Devin (the Devin CLI) and Factory Droid: the agents New message starts over ACP from
 * one table (packages/server/inbox-launch-acp-agents.ts), each as Grok Build. `host` is the launch agent, the host a
 * started session files under and its mark; `sessionEnv` the Inbox's id for a session it started, in the env of the
 * Inbox MCP server it passes in `session/new` and of the agent's process: the shim reads it as `{ host, session }`.
 * A session the person started has no marker the shim reads.
 */
export const INBOX_ACP_TABLE_AGENTS = [
  { host: "kiro", name: "Kiro", bin: "kiro-cli", sessionEnv: "PLANNOTATOR_KIRO_SESSION" },
  { host: "copilot", name: "Copilot CLI", bin: "copilot", sessionEnv: "PLANNOTATOR_COPILOT_SESSION" },
  { host: "devin", name: "Devin", bin: "devin", sessionEnv: "PLANNOTATOR_DEVIN_SESSION" },
  { host: "droid", name: "Droid", bin: "droid", sessionEnv: "PLANNOTATOR_DROID_SESSION" },
] as const;

export type InboxAcpTableAgent = (typeof INBOX_ACP_TABLE_AGENTS)[number]["host"];

export const INBOX_ACP_TABLE_HOSTS: readonly InboxAcpTableAgent[] = INBOX_ACP_TABLE_AGENTS.map((a) => a.host);

export const isInboxAcpTableAgent = (agent: unknown): agent is InboxAcpTableAgent => INBOX_ACP_TABLE_HOSTS.includes(agent as InboxAcpTableAgent);
