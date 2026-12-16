/** The help the command table writes: the tree for `plannotator inbox --help`, and each noun's page. */

import { COMMANDS, NOUNS } from "./commands";

const NOUN_INTRO: Record<string, string> = {
  projects: "The projects in the Inbox's sidebar, on this computer and on linked ones.",
};

/** One line per noun: its verbs and where its page is. */
export function commandTree(self: string): string[] {
  return NOUNS.map((noun) => {
    const verbs = COMMANDS.filter((c) => c.noun === noun).map((c) => c.verb);
    return `${self} inbox ${noun} ${verbs.join("|")}    (${self} inbox ${noun} --help)`;
  });
}

/** A noun's page: each verb with one example, then how projects are named, the JSON and the undo. */
export function nounPage(noun: string, self: string): string {
  const commands = COMMANDS.filter((c) => c.noun === noun);
  const lines = [`${self} inbox ${noun}: ${NOUN_INTRO[noun] ?? ""}`, ""];
  for (const c of commands) {
    lines.push(`  ${c.verb}${c.args ? ` ${c.args}` : ""}`, `      ${c.help}`, `      ${self} inbox ${noun} ${c.example}`);
  }
  lines.push(
    "",
    "<project> is its id (prj_…) or the name the window shows. A name two projects share is refused with both ids.",
    "Every linked computer is asked too; --computer <name or id> keeps to one.",
    "--json: one JSON answer. A project is { id, name, root, threads, unread, archived, combined, computer };",
    '  a change answers { "ok": true, "project": …, "undo": "<command>" | null, "by": … }.',
    "Each change prints the command that undoes it. delete has none: it is permanent, as in the window.",
    "Old forms still work: 'projects' lists, 'projects undo <project>' separates.",
  );
  return `${lines.join("\n")}\n`;
}
