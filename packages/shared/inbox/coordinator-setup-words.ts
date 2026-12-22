/**
 * What a coordinator is told of its setup page (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): its projects, workers and the person's instructions. In the made note,
 * in a note of its own when the person changes the setup, and otherwise given as its rules are (inbox-rules-told.ts):
 * once, again when its context started fresh or the words changed, never under every wake. Read by
 * the coordinator only. Pure: no runtime APIs.
 */

import type { InboxCoordinatorFile, InboxCoordinatorSettings } from "./coordinator-types";
import { inboxRuleAsKind, inboxRuleForCoordinators } from "./connection";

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

/** Files added to or removed from its Context tab. */
export const COORDINATOR_FILES_CHANGED = "The person changed the files in your Context tab in their Plannotator Inbox. There is nothing to answer.";

/** Whether a note's body is about the setup page, not a thread: its wake takes the Inbox's plain notice line. */
export const isCoordinatorSetupNote = (body: string) =>
  [COORDINATOR_INSTRUCTIONS_CHANGED, COORDINATOR_PROJECTS_CHANGED, COORDINATOR_SETUP_CHANGED, COORDINATOR_FILES_CHANGED].some((words) => body.startsWith(words)) || body === COORDINATOR_INSTRUCTIONS_CLEARED;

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

/** The files the person gave it in its Context tab, each by its path on the computer it runs on; "" when there are none. */
export function coordinatorFilesLines(files: readonly Pick<InboxCoordinatorFile, "name" | "path">[] | undefined): string {
  if (!files?.length) return "";
  return [
    "[Files the person gave you in your Context tab. They hold in every thread and project; read one whenever it bears on the work.]",
    ...files.map((file) => `- ${named(file.name)}: ${file.path}`),
  ].join("\n");
}

export interface CoordinatorFilesChange {
  added: readonly Pick<InboxCoordinatorFile, "id" | "name" | "path">[];
  removed: readonly Pick<InboxCoordinatorFile, "id" | "name">[];
}

/** Only what changed, so the agent knows which file is new; "" when nothing did. */
export function coordinatorFilesChangedLines(change: CoordinatorFilesChange | undefined): string {
  if (!change) return "";
  return [
    ...(change.added.length ? ["[Added to your Context tab. They hold in every thread and project; read one whenever it bears on the work.]", ...change.added.map((file) => `- ${named(file.name)}: ${file.path}`)] : []),
    ...(change.removed.length ? ["[Removed from your Context tab. They no longer hold.]", ...change.removed.map((file) => `- ${named(file.name)}`)] : []),
  ].join("\n");
}

/** The rules only for coordinators, one entry a rule, without the words that mark them: the heading says it once. */
export function coordinatorRuleUnits(rules: string | null): string[] {
  const units: string[] = [];
  for (const line of (rules ?? "").split("\n")) {
    if (line.trim() === "") continue;
    if (/^\S/.test(line) || inboxRuleForCoordinators(line) || units.length === 0) units.push(inboxRuleAsKind(line.trim(), "everyone"));
    else units[units.length - 1] += `\n${line}`;
  }
  return units.filter((unit) => unit.trim() !== "");
}

/**
 * The person's rules only for coordinators, given to a coordinator once: as it becomes one, again only after its context
 * started fresh (a compaction, a restart or a resume), or after hours for an agent that cannot say so. No session start
 * carries them. Added to its next wake or Inbox tool result, never stored in a message (inbox-rules-told.ts).
 */
export function coordinatorRulesLines(rules: readonly string[]): string {
  return rules.length ? `[The person's rules for you as their coordinator. Follow them while you coordinate.]\n${rules.join("\n")}` : "";
}

/** Only what changed in them since it was last given them. */
export function coordinatorRulesChangedLines(added: readonly string[], removed: readonly string[]): string {
  if (!added.length && !removed.length) return "";
  return ["[The person's rules for you as their coordinator changed.]", ...added.map((rule) => `New: ${rule}`), ...removed.map((rule) => `No longer: ${rule}`)].join("\n");
}

/** A session that was given them and coordinates no more. */
export const COORDINATOR_RULES_OVER_LINE = "[You no longer coordinate: the person's rules for coordinators no longer apply to you.]";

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
  files?: readonly Pick<InboxCoordinatorFile, "name" | "path">[];
}

/** Don't shorten the list: a worker omitted here would be indistinguishable from one the person unticked. */
function workerLines({ workers, cloud }: CoordinatorSetup): string {
  const lines: string[] = [];
  if (workers === "all") lines.push("Use any ready worker on the person's computers.");
  else if (workers?.length) {
    const names = workers.map(({ agent, computer }) => `${named(agent)} on ${named(computer)}`);
    lines.push(`Use only these workers unless the person says otherwise. ${names.join(", ")}.`);
  } else if (workers) lines.push(cloud?.providers.includes("conductor") ? "No workers selected on the person's computers." : "No worker agents selected, so do the work yourself in this chat. Run anything longer than a minute in the background: the person can't reach you while it runs.");
  if (workers?.length || cloud?.providers.includes("conductor")) lines.push("Give each worker its own thread and keep the person posted here.");
  if (workers && !workers.length && !cloud?.providers.includes("conductor")) return lines.join("\n");
  if (cloud?.providers.length) {
    // Linked or ticked says which, never when: that is the person's to say (the owner, 2026-12-17: "it's up to users to
    // decide and dictate when and how coordinators should ever use boat or any cloud agent"). Their rule is that say.
    const providers = cloud.providers.map((one) => one === "boat" ? "boat" : "Conductor");
    const are = `${providers.join(" and ")} ${providers.length === 1 ? "is" : "are"} linked`;
    const them = providers.length === 1 ? "it" : "them";
    if (cloud.rule) lines.push(`${are}. The person's rule for ${them}: ${cloud.rule}`);
    // No worker on their computers and Conductor ticked: the person's own setup says where workers go.
    else if (workers && !workers.length && cloud.providers.includes("conductor")) lines.push(`${are}. The person picked no workers on their computers, so workers start in Conductor.`);
    else lines.push(`${are}; use ${them} only when the person has said when and how.`);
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
    coordinatorFilesLines(setup.files),
  ].filter(Boolean).join("\n\n");
}

/** The note the person's Save of the instructions writes to a running coordinator. */
export function coordinatorInstructionsNote(text: string | null | undefined): string {
  return text ? `${COORDINATOR_INSTRUCTIONS_CHANGED}\n\n${coordinatorInstructionsLines(text)}` : COORDINATOR_INSTRUCTIONS_CLEARED;
}
