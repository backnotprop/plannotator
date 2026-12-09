/**
 * New message's "Starts in" (approval "new-message-starts-in"): where one new session starts, chosen for that message
 * only. It never writes Settings → Agents' "Start new agents in"; the engine (inbox-launch.ts `prepare`) starts the
 * session by the same paths that setting uses, with the message's choice in place of the setting. No choice: the
 * setting, exactly as before.
 */
import { INBOX_ORCA_AGENTS, INBOX_T3_DRIVERS } from "@plannotator/core/inbox-launch-choice";
import { INBOX_START_IN_PLACES, isInboxStartIn, type InboxComposeStartIn, type InboxStartIn, type InboxStartInPlace } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isInboxStartInOwn } from "@plannotator/core/inbox-own-start";

/** The places' names, as Settings → Agents says them. */
export const INBOX_START_IN_NAMES: Readonly<Record<InboxStartInPlace, string>> = { orca: "Orca", rex: "Rex", t3: "T3 Code" };

/** What of a launch host the pair rules read. */
type StartInHost = { agent: string; name: string; rexCommand?: unknown };

/**
 * Whether `place` can start this agent at all: Rex an agent with an interactive command for its tab (Claude Code, Pi,
 * OpenCode; Codex always starts in the background), T3 Code an agent it runs, Orca Claude Code only.
 */
export function startInTakes(place: InboxStartInPlace, host: Pick<StartInHost, "agent" | "rexCommand">): boolean {
  if (place === "rex") return !!host.rexCommand;
  if (place === "t3") return Object.hasOwn(INBOX_T3_DRIVERS, host.agent);
  return Object.hasOwn(INBOX_ORCA_AGENTS, host.agent);
}

/** `to.launch.start_in`, checked: absent, or `inbox` (in the background) or one of the places. */
export function startInOfTarget(value: Record<string, unknown>): { start_in?: "inbox" | InboxStartInPlace } {
  if (value.start_in === undefined) return {};
  // `own:<name>` (the person's own start command) never reaches the engine: compose hands it to inbox-own-start.ts.
  if (!isInboxStartIn(value.start_in) || isInboxStartInOwn(value.start_in)) {
    throw new InboxError("validation_error", `to.launch.start_in: ${["inbox", ...INBOX_START_IN_PLACES].map((p) => `"${p}"`).join(", ")}.`, { field: "to.launch.start_in" });
  }
  return { start_in: value.start_in };
}

/** A message's choice that can't start this agent is refused before anything is written: never started elsewhere. */
export function checkStartInPair(startIn: "inbox" | InboxStartInPlace | undefined, host: StartInHost): void {
  if (startIn === undefined || startIn === "inbox" || startInTakes(startIn, host)) return;
  throw new InboxError("agent_unavailable", `${host.name} can't be started in ${INBOX_START_IN_NAMES[startIn]}. Nothing was sent.`, { field: "to.launch.start_in" });
}

/**
 * The launch block's `start_in`: the machine's own setting, and each place with the agents it takes and whether it is
 * here (null: not known yet). `lists`: this Inbox lists a runtime's own places when asked (inbox-launch-places.ts).
 */
export function composeStartIn(setting: InboxStartIn, hosts: readonly Pick<StartInHost, "agent" | "rexCommand">[], here: Readonly<Record<InboxStartInPlace, boolean | null>>): InboxComposeStartIn {
  return {
    default: setting,
    places: INBOX_START_IN_PLACES.map((id) => ({ id, agents: hosts.filter((host) => startInTakes(id, host)).map((host) => host.agent as InboxComposeStartIn["places"][number]["agents"][number]), here: here[id] })),
    lists: true,
  };
}
