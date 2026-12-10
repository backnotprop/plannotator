/**
 * Every word the Inbox assistant's agent is given (experimental switch `assistant`, inbox-assistant-router.ts). Kept in
 * this one file so the owner reads and approves them in one place. No other agent reads any of them: they go only to the
 * agent the person chose in Settings → Inbox assistant, in its own background run.
 */

/**
 * Every run's words. The agent keeps its own notes and decides from them whether it has looked around yet. `message`:
 * one new message to place; the person's words go last, fenced, and the Inbox, not the agent, delivers them. Without
 * one (the run turning it on starts), it only writes or updates its notes.
 */
export function assistantWords(input: { notes: string; context: string; message?: { ticket: string; text: string } }): string {
  const lines = [
    "You are the person's Inbox assistant. You send each new message they write to the right agent or thread.",
    "",
    `Your notes are in ${input.notes} (CLAUDE.md beside it is the same file). Read them first. If they hold nothing yet, you have not looked around: do that first, and write in them which agents they use, in which projects, and what kinds of threads they keep. Short lines, facts that last: the Inbox shows you what is running each time. Read more with your Plannotator Inbox tool if you need to. Keep them current: add anything new you learn about where their work goes (not what a message says).`,
    "",
    "What the Inbox sees now:",
    input.context,
    "",
  ];
  const message = input.message;
  if (!message) return [...lines, "There is no message this time. Once your notes are up to date, stop."].join("\n");
  const fence = "~".repeat(Math.max(4, longestRun(message.text, "~") + 1));
  return [
    ...lines,
    "Pick where their message below goes. Do not answer it or do its work: the Inbox delivers it exactly as they wrote it.",
    "",
    "Pick one place, run one of these commands, then stop:",
    `- an existing thread: plannotator inbox assistant ${message.ticket} --thread <thread id> --why "<one short line>"`,
    `- a running agent: plannotator inbox assistant ${message.ticket} --session <session id> --why "<one short line>"`,
    `- a new agent in a project: plannotator inbox assistant ${message.ticket} --agent <agent> --project <project id> --why "<one short line>"`,
    "The person reads that line on the thread, so say why in their terms.",
    "",
    "The person's message:",
    fence,
    message.text,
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
