/**
 * What a coordinator is told of its setup page (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): its projects, workers and the person's instructions. Under the
 * recap of every wake with the person's words, so it holds after a restart, a new session or a compacted context with
 * nothing to remember; in the made note; and in a note of its own when the person changes the instructions. Read by
 * the coordinator only. Pure: no runtime APIs.
 */

import type { InboxCoordinatorSettings } from "./coordinator-types";

/** Characters of the instructions a wake carries: past it the rest is one command away (`instructions`). */
export const COORDINATOR_SETUP_INSTRUCTIONS_MAX = 1200;
/** Projects named in one line. */
export const COORDINATOR_SETUP_PROJECTS_MAX = 10;

/** The note's first words when the person changed, or cleared, the instructions. */
export const COORDINATOR_INSTRUCTIONS_CHANGED = "The person changed your instructions on your setup page in their Plannotator Inbox. They hold from now on; there is nothing to answer.";
export const COORDINATOR_INSTRUCTIONS_CLEARED = "The person cleared your instructions on your setup page in their Plannotator Inbox. The ones you had no longer hold; there is nothing to answer.";

/** The note's first words when the person changed which projects it looks after, or whose files it opens. */
export const COORDINATOR_PROJECTS_CHANGED = "The person changed your projects on your setup page in their Plannotator Inbox. This holds from now on; there is nothing to answer.";
/** The welcome answers or several setup fields changed together. */
export const COORDINATOR_SETUP_CHANGED = "The person changed your setup page in their Plannotator Inbox. This holds from now on; there is nothing to answer.";

/** Whether a note's body is about the setup page, not a thread: its wake takes the Inbox's plain notice line. */
export const isCoordinatorSetupNote = (body: string) =>
  [COORDINATOR_INSTRUCTIONS_CHANGED, COORDINATOR_PROJECTS_CHANGED, COORDINATOR_SETUP_CHANGED].some((words) => body.startsWith(words)) || body === COORDINATOR_INSTRUCTIONS_CLEARED;

/** A project's name as one line of the Inbox's own words holds it: no brackets or line breaks. */
const named = (name: string) => name.replace(/[[\]\p{Cc}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);

const namesOf = (projects: readonly string[]) => {
  const shown = projects.slice(0, COORDINATOR_SETUP_PROJECTS_MAX).map(named);
  const more = projects.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};

/**
 * The projects it looks after (`null`: every project on this computer), and the ones whose files it can open
 * (`opens`, with every project; a list of projects opens them all). Only said past one: its own is always open. `given` false: this agent was
 * not handed the others' folders, so nothing is promised of them. `linked`: the ones ticked on linked computers
 * ("ledger on Mac mini"), whose files it never opens.
 */
export function coordinatorScopeLine(projects: readonly string[] | null, opens: readonly string[] = [], given = true, linked: readonly string[] = [], canStart = true): string {
  const where = "Their ids and folders: plannotator inbox coordinator projects";
  // A session already running gets a folder added now only when it starts again.
  const later = "; one added while you are running opens the next time you start";
  const there = projects && linked.length > 0 ? ` On the person's other computers: ${namesOf(linked)}. ${canStart ? "Start agents there with --computer. " : ""}Their files are not open to you.` : "";
  if (projects?.length === 0 && !there) return "[The projects the person chose for you are no longer in their Inbox, so you look after none now. They choose others on your setup page.]";
  const start = canStart ? "When code needs changing in one, start an agent there. " : "";
  if (projects === null) return `[You look after every project on this computer. ${given && opens.length > 1 ? `You can open files in ${namesOf(opens)}${later}. ${start}` : ""}${where}]`;
  if (projects.length === 0) return `[The projects the person chose for you on this computer are no longer in their Inbox.${there} ${where}]`;
  return `[You look after these projects only: ${namesOf(projects)}${there ? " here" : ""}.${there} ${projects.length > 1 ? `${given ? `You can open files in each${later}. ` : ""}${start}` : ""}${where}]`;
}

/** The person's instructions, in their words; "" when there are none. */
export function coordinatorInstructionsLines(text: string | null | undefined): string {
  if (!text) return "";
  const chars = Array.from(text);
  const whole = chars.length <= COORDINATOR_SETUP_INSTRUCTIONS_MAX;
  return [
    "[The person's instructions for you, from your setup page. Follow them; what they write in this chat comes first where the two differ.]",
    whole ? text : `${chars.slice(0, COORDINATOR_SETUP_INSTRUCTIONS_MAX).join("")}…`,
    ...(whole ? [] : ["[Cut here. All of them: plannotator inbox coordinator instructions]"]),
  ].join("\n");
}

/**
 * The person's rules only for coordinators, in their words, under each wake its chat's agent gets as their coordinator
 * (their words, the watch's notes, the switch that gave it the chat): no session start carries them, so this is what
 * keeps them after a compacted context, a resume or a change. Added as the wake is worded, never stored in a message.
 */
export function coordinatorRulesLines(rules: string | null): string {
  return rules ? `[The person's rules for you as their coordinator. Follow them while you coordinate from this chat.]\n${rules}` : "";
}

interface CoordinatorSetup {
  projects: readonly string[] | null;
  opens?: readonly string[];
  given?: boolean;
  linked?: readonly string[];
  instructions: string | null | undefined;
  /** Names resolved on this wake. "all" follows ready agents. Older records without a choice say nothing. */
  workers?: "all" | readonly { agent: string; computer: string }[];
  /** Only the providers that are still linked. Omitted with cloud agents off. */
  cloud?: InboxCoordinatorSettings["cloud"];
  /** Its agent can start subagents that show in this chat (Claude Code, with the hidden switch `subagents` on). */
  ownSubagents?: boolean;
}

/** Don't shorten the list: a worker omitted here would be indistinguishable from one the person unticked. */
function workerLines({ workers, cloud, ownSubagents }: CoordinatorSetup): string {
  const lines: string[] = [];
  if (workers === "all") lines.push("Use any ready worker on the person's computers.");
  else if (workers?.length) {
    const names = workers.map(({ agent, computer }) => `${named(agent)} on ${named(computer)}`);
    lines.push(`Use only these workers unless the person says otherwise. ${names.join(", ")}.`);
  } else if (workers) lines.push(cloud?.providers.includes("conductor") ? "No workers selected on the person's computers." : "No worker agents selected. Work in this chat.");
  if (workers?.length || cloud?.providers.includes("conductor")) lines.push(ownSubagents
    ? "Give each worker you start its own thread, use a subagent of your own for work that can stay in your session, and keep the person posted here."
    : "Give each worker its own thread and keep the person posted here.");
  if (workers && !workers.length && !cloud?.providers.includes("conductor")) return lines.join("\n");
  if (cloud?.providers.length) {
    const providers = cloud.providers.map((one) => one === "boat" ? "boat" : "Conductor");
    lines.push(`Use ${providers.join(" and ")} for cloud work.${cloud.rule ? " " + cloud.rule : ""}`);
  } else if (cloud) lines.push("Keep work off the cloud.");
  return lines.join("\n");
}

/** The same setup on first Send, on Save and in the recap for every wake. */
export function coordinatorSetupLines(setup: CoordinatorSetup): string {
  const canStart = setup.workers === undefined || !!setup.workers.length || !!setup.cloud?.providers.includes("conductor");
  return [
    coordinatorScopeLine(setup.projects, setup.opens, setup.given, setup.linked, canStart),
    workerLines(setup),
    coordinatorInstructionsLines(setup.instructions),
  ].filter(Boolean).join("\n\n");
}

/** The note the person's Save of the instructions writes to a running coordinator. */
export function coordinatorInstructionsNote(text: string | null | undefined): string {
  return text ? `${COORDINATOR_INSTRUCTIONS_CHANGED}\n\n${coordinatorInstructionsLines(text)}` : COORDINATOR_INSTRUCTIONS_CLEARED;
}
