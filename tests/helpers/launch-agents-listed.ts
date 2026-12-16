/**
 * How the sidebar's Agents section lists a launch engine's agents when no live session names them (a launched Codex
 * or ACP agent that never called an Inbox MCP tool): the engine's own `agents()` through `inboxAgentsGroup`, with
 * whether its row offers Stop (`inboxLaunchStops`, as AgentsSection asks it).
 */
import { inboxLaunchStops, type InboxAgent } from "../../packages/core/inbox-types";
import { inboxAgentsGroup, type InboxAgentLaunch } from "../../packages/server/inbox-agents-list";

export function listedLaunchAgent(launches: InboxAgentLaunch[], launchId: string): (InboxAgent & { stops: boolean }) | null {
  const group = inboxAgentsGroup({
    sessions: [],
    launches,
    waits: [],
    archived: new Set(),
    projectOf: () => null,
    projectById: (id) => ({ id, name: id }),
    lastHeardOf: () => null,
    continuedBy: () => null,
    continuesOf: () => [],
    labels: false,
  });
  const agent = group.agents.find((a) => a.id === launchId);
  if (!agent) return null;
  const launch = agent.launch;
  const stops = !!launch && inboxLaunchStops(launch.started === true, launch.run ?? null, launch.rex === true, launch.t3 === true || launch.orca === true, launch.turn_error === true);
  return { ...agent, stops };
}
