/**
 * Every word a super thread's scheduled watch agent is given ("Check on a schedule", inbox-super-watch.ts). Kept in this
 * one file so the owner reads and approves them in one place. No other agent reads any of them: they go only to the
 * agent a watch starts, in its own background run.
 *
 * They say who it is, the one thing (the person's words, fenced as they wrote them), where its notes are, what it can
 * use, and the one rule. They never say HOW to look.
 */
import { sayNames } from "./inbox-super-curate-prompt";

export interface SuperWatchWordsInput {
  /** The super thread's name. */
  name: string;
  /** The one thing to watch, as the person wrote it. */
  what: string;
  /** The apps it is focused on, when the person picked any ("PagerDuty", "Sentry"). */
  apps?: readonly string[];
  /** Minutes until the next check. */
  everyMinutes: number;
  /** Minutes this check may run before it is stopped. */
  limitMinutes: number;
  /** The notes file (AGENTS.md). */
  notes: string;
  /** CLAUDE.md beside the notes is a link to them; false where no link could be made (Windows without the right). */
  linked: boolean;
  /** This check's id, for the post command. */
  run: string;
}

const minutes = (n: number): string => (n === 60 ? "an hour" : n % 60 === 0 ? `${n / 60} hours` : `${n} minutes`);

export function superWatchWords(input: SuperWatchWordsInput): string {
  const fence = "~".repeat(Math.max(4, longestRun(input.what, "~") + 1));
  const apps = input.apps ?? [];
  const app = sayNames(apps);
  const where =
    apps.length > 1
      ? `It is in ${app}. Use anything that reaches them: their tools if you have them, their command lines, their APIs.`
      : app
        ? `It is in ${app}. Use anything that reaches ${app}: its tools if you have them, its command line, its API.`
        : "Use anything that reaches it.";
  // The connected apps' tools through the Inbox (inbox-super-watch-tools.ts): the person's own connection, never a key.
  // Approved by the owner 2026-12-13; "the tools of <apps>" for several apps is PROPOSED since.
  const appTools = [
    "",
    app
      ? `The Inbox runs ${apps.length > 1 ? `the tools of ${app}` : `${app}'s tools`} for you on the person's own connection, and those of every other app they connected. List them (add --search "<words>" to narrow, --app <app> for another app), then run one; a tool that changes things is refused:`
      : `The Inbox runs the tools of every app the person connected for you, on their own connection. List the apps, then one app's tools with --app <app> (add --search "<words>" to narrow), then run one; a tool that changes things is refused:`,
    `plannotator inbox composio ${input.run} list`,
    `plannotator inbox composio ${input.run} run <TOOL_SLUG> '<json arguments>'`,
  ];
  return [
    `You watch one thing for the person, as "${input.name}" in their Plannotator Inbox. This is one check; the next one starts in ${minutes(input.everyMinutes)}. This check is stopped after ${minutes(input.limitMinutes)}.`,
    "",
    "What to watch, as the person wrote it:",
    fence,
    input.what,
    fence,
    "",
    `${where} You run on the person's computer with their own tools and sign-ins (gh, aws, kubectl, their files, anything installed there).`,
    ...appTools,
    "",
    `Your notes: ${input.notes}${input.linked ? " (CLAUDE.md beside it is a link to it: write only AGENTS.md)" : ""}. Read them first. If they hold nothing yet, you have not looked before: look, learn what normal looks like, write it down, and post only what is clearly wrong now. Keep them short and current: what you check, what normal looks like, what you already posted.`,
    "",
    "Post only what is new or strange since your notes. For each finding, run:",
    `plannotator inbox bring ${input.run} --why "<why it matters, in one or two lines>" --summary "<what you saw>"`,
    "If nothing is new or strange, post nothing. Update your notes. Then end this check, posted or not, with:",
    `plannotator inbox quiet ${input.run} --why "done"`,
  ].join("\n");
}

/** The notes file as it starts, before the first check. */
export const SUPER_WATCH_NOTES_START = "# Watch notes\n\nNothing yet.\n";

function longestRun(text: string, char: string): number {
  let best = 0;
  let run = 0;
  for (const c of text) {
    run = c === char ? run + 1 : 0;
    if (run > best) best = run;
  }
  return best;
}
