/**
 * New message's "Starts in" (approval "new-message-starts-in"): where one new session starts, chosen for that message
 * only. It never writes Settings → Agents' "Start new agents in"; the engine (inbox-launch.ts `prepare`) starts the
 * session by the same paths that setting uses, with the message's choice in place of the setting. No choice: the
 * setting, exactly as before.
 */
import { INBOX_ORCA_AGENTS, INBOX_ORCA_TOOL_AGENTS, INBOX_T3_DRIVERS } from "@plannotator/core/inbox-launch-choice";
import { INBOX_BOAT_AGENTS, INBOX_START_IN_PLACES, isInboxStartIn, isInboxStartInOwn, type InboxComposeStartIn, type InboxLaunchAgent, type InboxStartIn, type InboxStartInPlace } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";

/** The places' names, as Settings → Agents says them. */
export const INBOX_START_IN_NAMES: Readonly<Record<InboxStartInPlace | "boat", string>> = { orca: "Orca", rex: "Rex", t3: "T3 Code", boat: "boat" };

/** Where one new session can be asked to start: the background, a runtime's place, or a boat machine. */
export type InboxStartInChoice = "inbox" | InboxStartInPlace | "boat";

/** What of a launch host the pair rules read. */
type StartInHost = { agent: string; name: string; rexCommand?: unknown };

/**
 * Whether Orca runs `agent` for the Inbox now, when the caller can't read the person's Inbox tool switch: Claude Code
 * and Codex. OpenCode, Pi and Oh My Pi need their Inbox tool on (INBOX_ORCA_TOOL_AGENTS), which the launch engine
 * reads (`orcaRuns` in inbox-launch.ts) and passes in its place.
 */
export const orcaTakesWithoutSwitch = (agent: string): boolean => Object.hasOwn(INBOX_ORCA_AGENTS, agent) && !INBOX_ORCA_TOOL_AGENTS.includes(agent);

/**
 * Whether the place can start this agent. Boat and T3 Code take the agents they run. Rex takes an agent with an
 * interactive command for its tab (Claude Code, Pi, OpenCode). Orca takes the agents `orcaTakes` reports as available.
 */
export function startInTakes(place: InboxStartInPlace | "boat", host: Pick<StartInHost, "agent" | "rexCommand">, orcaTakes: (agent: string) => boolean = orcaTakesWithoutSwitch): boolean {
  if (place === "boat") return (INBOX_BOAT_AGENTS as readonly string[]).includes(host.agent);
  if (place === "rex") return !!host.rexCommand;
  if (place === "t3") return Object.hasOwn(INBOX_T3_DRIVERS, host.agent);
  return orcaTakes(host.agent);
}

/** `to.launch.start_in`, checked: absent, or `inbox` (in the background), one of the places, or `boat`. */
export function startInOfTarget(value: Record<string, unknown>): { start_in?: InboxStartInChoice } {
  if (value.start_in === undefined) return {};
  // `own:<name>` (the person's own start command) never reaches the engine: compose hands it to inbox-own-start.ts.
  if (!isInboxStartIn(value.start_in) || isInboxStartInOwn(value.start_in)) {
    throw new InboxError("validation_error", `to.launch.start_in: ${["inbox", ...INBOX_START_IN_PLACES, "boat"].map((p) => `"${p}"`).join(", ")}.`, { field: "to.launch.start_in" });
  }
  return { start_in: value.start_in };
}

/** A message's choice that can't start this agent is refused before anything is written: never started elsewhere. */
export function checkStartInPair(startIn: InboxStartInChoice | undefined, host: StartInHost, orcaTakes?: (agent: string) => boolean): void {
  if (startIn === undefined || startIn === "inbox" || startInTakes(startIn, host, orcaTakes)) return;
  const where = startIn === "boat" ? "on boat" : `in ${INBOX_START_IN_NAMES[startIn]}`;
  throw new InboxError("agent_unavailable", `${host.name} can't be started ${where}. Nothing was sent.`, { field: "to.launch.start_in" });
}

/**
 * A start on boat while no boat account is linked on this computer: refused before anything is written, with how to
 * link it. `machine`: this computer's name, for a Send from another of the person's machines or a phone.
 */
export function boatNotLinked(machine: string | null): InboxError {
  return new InboxError("agent_unavailable", `boat isn't linked on ${machine ?? "this computer"}. Link your boat account in Settings → Cloud agents${machine ? ` on ${machine}` : ""}, then send again. Nothing was sent.`, { field: "to.launch.start_in", boat_not_linked: true });
}

/**
 * Where a new session goes: `boat` when this message asks for it, or when nothing is asked and the setting says boat
 * (an agent boat can't run, or boat not linked now, then starts in the background, as with any place). `boat` asked
 * while it isn't linked is refused (`boatNotLinked`).
 */
export function startsOnBoat(asked: InboxStartInChoice | undefined, setting: InboxStartIn, agent: string, linked: boolean): boolean {
  if (asked !== undefined) return asked === "boat";
  return setting === "boat" && linked && (INBOX_BOAT_AGENTS as readonly string[]).includes(agent);
}

/**
 * The launch block's `start_in`: the machine's own setting, and each place with the agents it takes and whether it is
 * here (null: not known yet). `lists`: this Inbox lists a runtime's own places when asked (inbox-launch-places.ts).
 */
export function composeStartIn(
  setting: InboxStartIn,
  hosts: readonly Pick<StartInHost, "agent" | "rexCommand">[],
  here: Readonly<Record<InboxStartInPlace, boolean | null>>,
  /** boat linked on this computer: the agents it runs, and those of them that can't start here (`only`). Null: not linked. */
  boat: { only: readonly string[] } | null = null,
  orcaTakes?: (agent: string) => boolean,
): InboxComposeStartIn {
  const onBoat = boat ? hosts.filter((host) => startInTakes("boat", host)).map((host) => host.agent as InboxLaunchAgent) : [];
  const only = onBoat.filter((agent) => boat!.only.includes(agent));
  return {
    default: setting,
    places: INBOX_START_IN_PLACES.map((id) => ({ id, agents: hosts.filter((host) => startInTakes(id, host, orcaTakes)).map((host) => host.agent as InboxLaunchAgent), here: here[id] })),
    lists: true,
    ...(onBoat.length > 0 ? { boat: { agents: onBoat, ...(only.length > 0 ? { only } : {}) } } : {}),
  };
}
