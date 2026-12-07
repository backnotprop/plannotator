/**
 * New message's "Starts in" (approval "new-message-starts-in"): where one new session starts, chosen for that message
 * only. It never writes Settings → Agents' "Start new agents in"; the engine (inbox-launch.ts `prepare`) starts the
 * session by the same paths that setting uses, with the message's choice in place of the setting. No choice: the
 * setting, exactly as before.
 */
import { INBOX_ORCA_AGENTS, INBOX_ORCA_TOOL_AGENTS, INBOX_T3_DRIVERS } from "@plannotator/core/inbox-launch-choice";
import { INBOX_START_IN_PLACES, isInboxStartIn, type InboxComposeStartIn, type InboxStartIn, type InboxStartInPlace } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";

/** The places' names, as Settings → Agents says them. */
export const INBOX_START_IN_NAMES: Readonly<Record<InboxStartInPlace, string>> = { orca: "Orca", rex: "Rex", t3: "T3 Code" };

/** What of a launch host the pair rules read. */
type StartInHost = { agent: string; name: string; rexCommand?: unknown };

/**
 * Whether Orca runs `agent` for the Inbox now, when the caller can't read the person's Inbox tool switch: Claude Code
 * and Codex. OpenCode, Pi and Oh My Pi need their Inbox tool on (INBOX_ORCA_TOOL_AGENTS), which the launch engine
 * reads (`orcaRuns` in inbox-launch.ts) and passes in its place.
 */
export const orcaTakesWithoutSwitch = (agent: string): boolean => Object.hasOwn(INBOX_ORCA_AGENTS, agent) && !INBOX_ORCA_TOOL_AGENTS.includes(agent);

/**
 * Whether `place` can start this agent at all: Rex an agent with an interactive command for its tab (Claude Code, Pi,
 * OpenCode; Codex always starts in the background), T3 Code an agent it runs, Orca an agent `orcaTakes` says it runs
 * now (Claude Code and Codex; OpenCode, Pi and Oh My Pi while their Inbox tool is on).
 */
export function startInTakes(place: InboxStartInPlace, host: Pick<StartInHost, "agent" | "rexCommand">, orcaTakes: (agent: string) => boolean = orcaTakesWithoutSwitch): boolean {
  if (place === "rex") return !!host.rexCommand;
  if (place === "t3") return Object.hasOwn(INBOX_T3_DRIVERS, host.agent);
  return orcaTakes(host.agent);
}

/** `to.launch.start_in`, checked: absent, or `inbox` (in the background) or one of the places. */
export function startInOfTarget(value: Record<string, unknown>): { start_in?: InboxStartIn } {
  if (value.start_in === undefined) return {};
  if (!isInboxStartIn(value.start_in)) {
    throw new InboxError("validation_error", `to.launch.start_in: ${["inbox", ...INBOX_START_IN_PLACES].map((p) => `"${p}"`).join(", ")}.`, { field: "to.launch.start_in" });
  }
  return { start_in: value.start_in };
}

/** A message's choice that can't start this agent is refused before anything is written: never started elsewhere. */
export function checkStartInPair(startIn: InboxStartIn | undefined, host: StartInHost, orcaTakes?: (agent: string) => boolean): void {
  if (startIn === undefined || startIn === "inbox" || startInTakes(startIn, host, orcaTakes)) return;
  throw new InboxError("agent_unavailable", `${host.name} can't be started in ${INBOX_START_IN_NAMES[startIn]}. Nothing was sent.`, { field: "to.launch.start_in" });
}

/**
 * The launch block's `start_in`: the machine's own setting, and each place with the agents it takes and whether it is
 * here (null: not known yet). `lists`: this Inbox lists a runtime's own places when asked (inbox-launch-places.ts).
 */
export function composeStartIn(setting: InboxStartIn, hosts: readonly Pick<StartInHost, "agent" | "rexCommand">[], here: Readonly<Record<InboxStartInPlace, boolean | null>>, orcaTakes?: (agent: string) => boolean): InboxComposeStartIn {
  return {
    default: setting,
    places: INBOX_START_IN_PLACES.map((id) => ({ id, agents: hosts.filter((host) => startInTakes(id, host, orcaTakes)).map((host) => host.agent as InboxComposeStartIn["places"][number]["agents"][number]), here: here[id] })),
    lists: true,
  };
}
