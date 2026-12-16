/** The help the command table writes: the tree for `plannotator inbox --help`, and each noun's page. */

import { COMMANDS, NOUNS } from "./table";

/** Each noun's own words: what it is, how one is named, and its JSON shape. The rest of a page is every noun's. */
const NOUN_PAGE: Record<string, { intro: string; naming: string[]; shape: string }> = {
  projects: {
    intro: "The projects in the Inbox's sidebar, on this computer and on linked ones.",
    naming: [
      "<project> is its id (prj_…), the name the window shows, or its folder's name. A name that fits two is refused",
      "  with each as you can type it. A linked computer's project is '<name> on <computer>', or add --computer <name or id>;",
      "  every linked computer is asked unless --computer keeps to one.",
      "  A change to a linked computer that is away waits and goes when it is back; a delete is refused until it is back.",
    ],
    shape: "A project is { id, name, root, threads, unread, archived, combined, part_of, computer }",
  },
  threads: {
    intro: "The threads of the Inbox's list, on this computer and on linked ones.",
    naming: [
      "<thread> is its id (msg_…) or the name the window shows. A name that fits two is refused with each id.",
      "  A linked computer's thread is '<name> on <computer>', or add --computer <name or id>; its id needs neither.",
      "  A change to a linked computer that is away waits and goes when it is back; a delete is refused until it is back.",
    ],
    shape: "A thread is { id, name, state, project, unread, pinned, priority, snoozed_until, tags, questions, messages, last_activity, computer }",
  },
};

/** The command as help names it: `plannotator`, never the path of the binary that printed it. */
const self = "plannotator";

/** One line per noun: its verbs, that each takes --json, and where its page is. */
export function commandTree(): string[] {
  return NOUNS.map((noun) => {
    const verbs = COMMANDS.filter((c) => c.noun === noun).map((c) => c.verb);
    return `${self} inbox ${noun} ${verbs.join("|")} [--json]    (${self} inbox ${noun} --help)`;
  });
}

/** A noun's page: each verb with one example, then how projects are named, the JSON and the undo. */
export function nounPage(noun: string): string {
  const commands = COMMANDS.filter((c) => c.noun === noun);
  const page = NOUN_PAGE[noun]!;
  const lines = [`${self} inbox ${noun}: ${page.intro}`, ""];
  for (const c of commands) {
    lines.push(`  ${c.verb}${c.args ? ` ${c.args}` : ""}`, `      ${c.help}`, `      ${self} inbox ${noun} ${c.example}`);
  }
  lines.push(
    "",
    ...page.naming,
    "Each change prints the command that undoes it. delete has none: it is permanent, as in the window.",
    `--json: one JSON answer. ${page.shape};`,
    '  a change answers { "ok": true, …, "undo": "<command>" | null, "by": … }, or { "waiting_for": "<computer>", … } while',
    '  that computer is away; one that changes nothing, "changed": false and no undo; an error, { "error": { code, message } }.',
    "--session <host>:<id> names you on the change when your shell does not.",
    "Exit 0 done, 1 refused or no Inbox, 2 bad usage; on failure stdout is empty and stderr says '<code>: <message>'.",
  );
  return `${lines.join("\n")}\n`;
}
