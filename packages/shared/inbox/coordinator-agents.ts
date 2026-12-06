/**
 * The agents a coordinator's `start` may start (docs/agent-guides/inbox-coordinator.md): every kind New message can
 * launch (`start` goes through the same launch engine). The server checks `--agent` against it, the chat's `@` offers
 * these kinds, the page's "Starts new threads with" offers them, and `--help` names them. Its own small file, so the
 * window's `@` list reads it without loading the record's field rules (coordinator-fields.ts re-exports it).
 * A launch kind added to core and in neither this list nor the one below fails to typecheck.
 */
import type { InboxLaunchAgent } from "@plannotator/core/inbox-types";

export const COORDINATOR_START_AGENTS = ["claude-code", "codex", "opencode", "pi", "oh-my-pi", "mistral-vibe"] as const satisfies readonly InboxLaunchAgent[];
/** Launch kinds a coordinator may not start, nor a routine run (inbox-scheduled.ts), yet. Antigravity: not yet verified on a real install. */
export const COORDINATOR_NOT_STARTABLE = ["antigravity"] as const satisfies readonly InboxLaunchAgent[];
const everyLaunchKind: [Exclude<InboxLaunchAgent, (typeof COORDINATOR_START_AGENTS)[number] | (typeof COORDINATOR_NOT_STARTABLE)[number]>] extends [never] ? true : never = true;
void everyLaunchKind;
export const isCoordinatorStartAgent = (agent: string): agent is (typeof COORDINATOR_START_AGENTS)[number] => (COORDINATOR_START_AGENTS as readonly string[]).includes(agent);
