/**
 * What a coordinator is told of its setup page (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): the projects it looks after and the person's own instructions. Under the
 * recap of every wake with the person's words, so it holds after a restart, a new session or a compacted context with
 * nothing to remember; in the made note; and in a note of its own when the person changes the instructions. Read by
 * the coordinator only. Pure: no runtime APIs.
 */

/** Characters of the instructions a wake carries: past it the rest is one command away (`instructions`). */
export const COORDINATOR_SETUP_INSTRUCTIONS_MAX = 1200;
/** Projects named in one line. */
export const COORDINATOR_SETUP_PROJECTS_MAX = 10;

/** The note's first words when the person changed, or cleared, the instructions. */
export const COORDINATOR_INSTRUCTIONS_CHANGED = "The person changed your instructions on your setup page in their Plannotator Inbox. They hold from now on; there is nothing to answer.";
export const COORDINATOR_INSTRUCTIONS_CLEARED = "The person cleared your instructions on your setup page in their Plannotator Inbox. The ones you had no longer hold; there is nothing to answer.";

/** Whether a note's body is about the setup page, not a thread: its wake takes the Inbox's plain notice line. */
export const isCoordinatorSetupNote = (body: string) => body.startsWith(COORDINATOR_INSTRUCTIONS_CHANGED) || body === COORDINATOR_INSTRUCTIONS_CLEARED;

/** A project's name as one line of the Inbox's own words holds it: no brackets or line breaks. */
const named = (name: string) => name.replace(/[[\]\p{Cc}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);

/** The projects it looks after: `null` is every project on this computer. */
export function coordinatorScopeLine(projects: readonly string[] | null): string {
  const where = "Their ids and folders: plannotator inbox coordinator projects";
  if (projects === null) return `[You look after every project on this computer. ${where}]`;
  const shown = projects.slice(0, COORDINATOR_SETUP_PROJECTS_MAX).map(named);
  const more = projects.length - shown.length;
  return `[You look after these projects only: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}. ${where}]`;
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

/** Both, as a wake carries them. */
export function coordinatorSetupLines(setup: { projects: readonly string[] | null; instructions: string | null | undefined }): string {
  return [coordinatorScopeLine(setup.projects), coordinatorInstructionsLines(setup.instructions)].filter(Boolean).join("\n\n");
}

/** The note the person's Save of the instructions writes to a running coordinator. */
export function coordinatorInstructionsNote(text: string | null | undefined): string {
  return text ? `${COORDINATOR_INSTRUCTIONS_CHANGED}\n\n${coordinatorInstructionsLines(text)}` : COORDINATOR_INSTRUCTIONS_CLEARED;
}
