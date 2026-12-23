/**
 * The agents a coordinator's `start` may start (docs/agent-guides/inbox-coordinator.md): every kind New message can
 * launch (`start` goes through the same launch engine). The server checks `--agent` against it, the chat's `@` offers
 * these kinds, the page's "Starts new threads with" offers them, and `--help` names them. Its own small file, so the
 * window's `@` list reads it without loading the record's field rules (coordinator-fields.ts re-exports it).
 * A launch kind added to core and in neither this list nor the one below fails to typecheck.
 */
import type { InboxLaunchAgent } from "@plannotator/core/inbox-types";

export const COORDINATOR_START_AGENTS = ["claude-code", "codex", "opencode", "pi", "oh-my-pi", "mistral-vibe"] as const satisfies readonly InboxLaunchAgent[];
/**
 * Launch kinds a coordinator starts only while New message offers them (their host's `offered()`: Antigravity, on
 * unless its off switch PLANNOTATOR_ANTIGRAVITY_LAUNCH=0 is set; Muse Code, Grok Build, Kiro, Copilot CLI, Devin CLI and
 * Droid have none, so always). A routine takes Antigravity, never the others here (inbox-scheduled.ts). Muse Code, Grok
 * Build, Kiro, Copilot CLI, Devin CLI and Droid are not verified on a real install yet. Conductor is offered while a Conductor
 * account is linked on that computer (inbox-launch-conductor.ts).
 */
export const COORDINATOR_WHEN_OFFERED = ["antigravity", "muse", "grok", "kiro", "copilot", "devin", "droid", "conductor"] as const satisfies readonly InboxLaunchAgent[];
/**
 * The kinds `coordinator --help` names for `start --agent`: Antigravity too, on unless its off switch is set. The help
 * is printed without asking the Inbox, so it says that a refusal names the ones that can be started.
 */
export const COORDINATOR_HELP_AGENTS = [...COORDINATOR_START_AGENTS, "antigravity"] as const satisfies readonly InboxLaunchAgent[];
const everyLaunchKind: [Exclude<InboxLaunchAgent, (typeof COORDINATOR_START_AGENTS)[number] | (typeof COORDINATOR_WHEN_OFFERED)[number]>] extends [never] ? true : never = true;
void everyLaunchKind;
export const isCoordinatorStartAgent = (agent: string): agent is (typeof COORDINATOR_START_AGENTS)[number] => (COORDINATOR_START_AGENTS as readonly string[]).includes(agent);
/**
 * The kinds a coordinator's `start` takes now, in the order its words name them: the fixed ones, then each of
 * COORDINATOR_WHEN_OFFERED that `offered` says New message offers now. With none offered: COORDINATOR_START_AGENTS.
 */
export const coordinatorStartAgents = (offered: (agent: string) => boolean): string[] => [...COORDINATOR_START_AGENTS, ...COORDINATOR_WHEN_OFFERED.filter((agent) => offered(agent))];
/**
 * The agent `start` uses with no `--agent`, and the one `person` names: the person's "Starts new threads with" when
 * it can be started now, else the chat's own agent ("The chat's agent") when it can, else none.
 */
export const coordinatorStartsWithNow = (startsWith: string | null, chatHost: string | null, offered: (agent: string) => boolean): string | null => {
  const startable = coordinatorStartAgents(offered);
  return [startsWith, chatHost].find((agent): agent is string => !!agent && startable.includes(agent)) ?? null;
};
