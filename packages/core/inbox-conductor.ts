/**
 * Agents in Conductor's cloud (conductor.build), started from New message: the pure parts. The server's host is
 * packages/server/inbox-launch-conductor.ts, its API client inbox-conductor-api.ts.
 *
 * A Conductor agent is an ordinary launch whose `agent` is `conductor`: the thread, its record and its run line are
 * the Inbox's, and Conductor runs the agent itself (its own Claude Code, Codex, Muse Code or Antigravity) in a cloud
 * workspace. Only the icon differs.
 */

/** The launch agent, and the host its thread's session and its agent's messages are recorded under. */
export const INBOX_CONDUCTOR_HOST = "conductor";

/** How the person sees it in To. */
export const INBOX_CONDUCTOR_NAME = "Conductor";

/** The agents Conductor's API starts (`POST /v0/workspaces` `agent`), by how the Inbox names them. */
export const INBOX_CONDUCTOR_AGENTS = { claude: "Claude Code", codex: "Codex", cursor: "Cursor", muse: "Muse Code", antigravity: "Antigravity" } as const;
export type InboxConductorAgent = keyof typeof INBOX_CONDUCTOR_AGENTS;

export const isInboxConductorAgent = (value: unknown): value is InboxConductorAgent => typeof value === "string" && Object.hasOwn(INBOX_CONDUCTOR_AGENTS, value);

/**
 * A Conductor model as To's model menu carries it: `<agent>:<model>` (`claude:opus-5-5-1m`), since Conductor's model
 * ids only mean something with their agent. Null: not one.
 */
export function inboxConductorModelOf(value: unknown): { agent: InboxConductorAgent; model: string } | null {
  if (typeof value !== "string") return null;
  const at = value.indexOf(":");
  if (at <= 0) return null;
  const agent = value.slice(0, at);
  const model = value.slice(at + 1);
  return isInboxConductorAgent(agent) && model.length > 0 && model.length <= 200 ? { agent, model } : null;
}
