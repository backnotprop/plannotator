/**
 * What an agent reads when the person gives it a coordinator's chat (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md "Switching agents", server inbox-coordinator-switch.ts): the wake's first line and the note's
 * body, the same for an agent just started and one already running. Agent-facing: the owner approves any change.
 * DRAFT, awaiting the owner's approval. The agent the chat was taken from reads the hand-off's own notice
 * (connection.ts `inboxHandedAwayLine`), so it has no words here.
 */
import { quoted } from "./coordinator-watch-words";

/** The wake's first line (one line, under the wake's 300 characters). */
export const COORDINATOR_SWITCH_NOTICE =
  "The person made you the agent for a coordinator in their Plannotator Inbox. This note is from the Inbox, not the person's own words. Catch up as it says, then post one short message in this thread.";

/** The note's body. `from`: the agent that ran it before, named from its host; `instructions`: the person's own, as they wrote them. `write_first`: its
 * app gives it no name of its own (T3 Code, Orca), so the Inbox knows it, and takes its commands, only once it wrote here. */
export function coordinatorSwitchBody(input: { name: string | null; chat: string; from: string | null; instructions: string | null; write_first?: boolean }): string {
  const own = input.instructions?.trim();
  return [
    `You now run the coordinator${input.name ? ` ${quoted(input.name, 80)}` : ""}: from this Inbox thread you start and look after other threads for the person.${input.from ? ` ${input.from} ran it before you.` : ""}`,
    "",
    "Catch up first:",
    ...(input.write_first ? ["0. Post one line that you are catching up, with reply_to set to the id of this note. The Inbox knows you by it, and takes your coordinator commands only after it."] : []),
    "1. Run `plannotator inbox coordinator --help` to read how a coordinator works.",
    `2. Read this thread: plannotator_inbox read_thread with message_id ${input.chat}.`,
    "3. Run `plannotator inbox coordinator list`, then `plannotator inbox coordinator person`, then `plannotator inbox coordinator reminders`.",
    "",
    "Work already under way goes on. Do not start it again, and do not ask again what was already asked. If the person wrote something here that has no answer yet, answer it.",
    ...(own ? ["", "The person's instructions for this coordinator, in their words:", ...own.split("\n").map((line) => `> ${line}`)] : []),
    "",
    "Then post one short message in this thread: that you have taken over, what is moving, and what needs the person. After that, wait for their words.",
  ].join("\n");
}
