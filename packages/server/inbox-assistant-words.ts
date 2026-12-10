/**
 * Every word the Inbox assistant's agent is given (experimental switch `assistant`, inbox-assistant-router.ts). Kept in
 * this one file so the owner reads and approves them in one place. No other agent reads any of them: they go only to the
 * agent the person chose in Settings → Inbox assistant, in its own background run.
 */

/** The first run, when the person turns the assistant on: it looks around and writes its notes. */
export function assistantLookAroundWords(input: { ticket: string; notes: string; context: string }): string {
  return [
    "You are the person's Inbox assistant. Later you will send each new message they write to the right agent or thread. First, look around.",
    "",
    `Write your notes in ${input.notes} (CLAUDE.md beside it is the same file): which agents they use, in which projects, and what kinds of threads they keep. Short lines, facts that last: the Inbox shows you what is running each time. Read more with your Plannotator Inbox tool if you need to.`,
    "",
    "What the Inbox sees now:",
    input.context,
    "",
    `When your notes are written, run: plannotator inbox assistant ${input.ticket} --done`,
  ].join("\n");
}

/** One new message to place. The person's words go last, fenced; the Inbox, not the agent, delivers them. */
export function assistantRouteWords(input: { ticket: string; notes: string; context: string; text: string }): string {
  const fence = "~".repeat(Math.max(4, longestRun(input.text, "~") + 1));
  return [
    "You are the person's Inbox assistant. Pick where their message below goes. Do not answer it or do its work: the Inbox delivers it exactly as they wrote it.",
    "",
    `Your notes are in ${input.notes}. Read them first, and add anything new you learn about where their work goes (not what this message says).`,
    "",
    "Pick one place, run one of these commands, then stop:",
    `- an existing thread: plannotator inbox assistant ${input.ticket} --thread <thread id> --why "<one short line>"`,
    `- a running agent: plannotator inbox assistant ${input.ticket} --session <session id> --why "<one short line>"`,
    `- a new agent in a project: plannotator inbox assistant ${input.ticket} --agent <agent> --project <project id> --why "<one short line>"`,
    "The person reads that line on the thread, so say why in their terms.",
    "",
    "What the Inbox sees now:",
    input.context,
    "",
    "The person's message:",
    fence,
    input.text,
    fence,
  ].join("\n");
}

/** The notes file as it starts, before the first look around. */
export const ASSISTANT_NOTES_START = "# Inbox assistant notes\n\nNothing yet.\n";

function longestRun(text: string, char: string): number {
  let best = 0;
  let run = 0;
  for (const c of text) {
    run = c === char ? run + 1 : 0;
    if (run > best) best = run;
  }
  return best;
}
