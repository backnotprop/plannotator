/** The help the command table writes: the tree for `plannotator inbox --help`, and each noun's page. */

import { COMMANDS, NOUNS } from "./table";

/** Each noun's own words: what it is, how one is named, and its JSON shape. The rest of a page is every noun's. */
const NOUN_PAGE: Record<string, { intro: string; naming: string[]; shape: string; undo?: string; now?: true; writes?: true; here?: true }> = {
  projects: {
    intro: "The projects in the Inbox's sidebar, on this computer and on linked ones.",
    naming: [
      "<project> is its id (prj_…), the name the window shows, or its folder's name. A name that fits two is refused",
      "  with each as you can type it. A linked computer's project is '<name> on <computer>', or add --computer <name or id>;",
      "  every linked computer is asked unless --computer keeps to one.",
      "  A change to a linked computer that is not reached now waits and goes when it is back; a delete is refused until it is back.",
    ],
    shape: "A project is { id, name, root, threads, unread, archived, combined, part_of, computer }",
  },
  threads: {
    intro: "The threads of the Inbox's list, on this computer and on linked ones.",
    naming: [
      "<thread> is its id (msg_…) or the name the window shows. A name that fits two is refused with each id.",
      "  A linked computer's thread is '<name> on <computer>', or add --computer <name or id>; its id needs neither.",
      "  A change to a linked computer that is not reached now waits and goes when it is back; a delete is refused until it is back.",
      "combine and tidy ask a running agent; what it reads says you asked, not the person. combine prints combine-stop as its undo, and",
      "  combine-undo once its thread came. delete and delete-archived have no undo; delete-archived without --yes only says what it would delete.",
    ],
    shape: "A thread is { id, name, state, project, unread, pinned, priority, snoozed_until, tags, questions, action_items, picked, messages, last_activity, computer } (questions, action_items: how many are open; picked: picked by the person, not sent)",
  },
  questions: {
    intro: "The questions and action items agents asked the person, on this computer and on linked ones. Read any; change only your own.",
    naming: [
      "<question> is its id, <message id>/<key>, as list prints it; an answered one may need --thread <thread> to be found.",
      "  A thread is its id or name, as in threads. A linked computer's needs nothing more; one that is not reached now gets your change when it is back.",
      "No command answers, picks or reopens a question, or marks an action item for the person: that is theirs alone.",
      "replace, withdraw and done take only what your own session asked, or what the person's Re-ask handed to your session.",
      "A picked question (the person picked an answer and has not sent it) still waits on them: leave it.",
      "The person answers another agent's question on its card. If they answer it in your chat, pass their words on in that question's thread:",
      "  plannotator inbox call send_message '{\"reply_to\":\"<its message id>\",\"body\":\"<their words>\"}'. Never answer it for them.",
    ],
    shape:
      "list answers { questions: [question, …], total, next } (next: the mark for --after, or null); show answers { question }.\n  A question is { id, ref, kind, prompt, context, choices, recommendation, why, pictures, stopped, holds_up, state, answer, picked_by,\n  asked_by, asked_at, replaced_by, thread, computer }: ref is <id>@<revision>, the name that withdraws or replaces it on purpose once\n  the person picked it; stopped, what its agent cannot go on without (or null); holds_up, the work it holds up; asked_at, when it was\n  asked; replaced_by, the question or message that superseded it (or null)",
    undo: "A change is a message in the thread, as send_message's: there is no undo. --key <any string> makes a rerun send once.",
  },
  agents: {
    intro: "The agents of the sidebar's Agents, on this computer and on linked ones: what each is doing, Stop and Try again on one the Inbox started, starting or writing to one, its name and icon, and deleting an ended one's record.",
    naming: [
      "<agent> is its id as list prints it (a launch id, or a session id), any session id it had, or the exact name it shows.",
      "  A name that fits two is refused with each id; part of a name never names one. A linked computer's agent is",
      "  '<name> on <computer>', or add --computer <name or id>; its id needs neither.",
      "  A stop, Try again, start or message on a linked computer goes now, or is refused while that computer is not reached: nothing waits for later.",
      "Only an agent started from the Inbox (New message) has Stop and Try again, as in the window; can says which it offers now.",
      "What you start or write is yours, never the person's: the thread names you, and the agent reads that it is another agent's",
      "  words, not the person's or their approval. It runs with the person's own permission setting; you cannot ask for more.",
      "A thread's Claude Code subagents: plannotator inbox subagents --help.",
    ],
    shape:
      "list answers { agents: [agent, …], total, counts, next } (next: the mark for --after, or null); show answers { agent }.\n  An agent is { id, name, host, state, live, waiting, blocked, project, thread, model, effort, run, can, started_at, last_seen_at,\n  computer } (state: waiting, working, idle or ended; waiting: its threads that wait on the person; blocked: \"permission\" or\n  \"question\" while it asks the person in its own terminal; run: the run line's state, for one the Inbox started; can: \"stop\",\n  \"try_again\"); show adds run_line { state, since, cause } and steps { done, total, doing }",
    undo: "Stop, Try again, start and message have no undo: the next message in its thread starts a stopped agent again. --key <any string> makes a rerun start or send once.\nrename and face print their undo. delete (only an ended agent the Inbox started) has none: without --yes it says what it would delete and changes nothing.",
    now: true,
  },
  subagents: {
    intro: "A thread's Claude Code subagents, as its Subagents panel shows them (an experimental switch: each command says when it is off).",
    naming: [
      "<thread> is named as in threads, or by its agent as in agents. <subagent> is its key (<session>.<id>) as list prints it,",
      "  its id, or its exact name.",
    ],
    shape:
      "list answers { thread, subagents: [subagent, …], more_finished }. A subagent is { key, name, type, state, doing, steps, checklist,\n  asked, parent, started_at, ended_at, can_stop } (state: working, waiting, paused, done, failed or stopped)",
    undo: "stop and message have no undo: a stopped subagent's session goes on without it. --key <any string> makes a rerun send once.",
    now: true,
  },
  pulls: {
    intro: "Pull requests: a thread's, as its card shows them, and the Pull requests page's, on this computer and on linked ones.",
    naming: [
      "<thread> is named as in threads. <ref> is owner/repo#123 (GitHub), group/project!45 (GitLab), or the PR's URL.",
      "  A change to a linked computer's thread that is not reached now waits and goes when it is back.",
      "add and remove record you as who added or removed the PR, never the person. Approve, merge, close and Ship are the person's.",
      "show, files and risk read one PR or the risk order as the page shows them; branches and branch-diff read this computer's own work.",
    ],
    shape:
      "list answers { thread, pulls: [pull, …], removed }; a pull is { ref, url, title, state, checks, review, problem, added_by, added_at }\n  (state unknown: not read from the forge yet).\n  overview answers { pulls: [{ ref, url, title, author, state, view, docket, checks, review, updated_at, computer }, …], total, next }",
    undo: "add and remove print the command that undoes them; the rest only read.",
  },
  cards: {
    intro: "The Board's cards, while the person has the Board on (Settings → Capabilities); while it is off each command says so. To make, move, link, ship or drop a card: plannotator card --help.",
    naming: ["<project> is named as in projects; --computer keeps to one computer. <card> is its id (crd_…) or its exact title.", "edit is recorded as yours, never the person's; it prints the title and notes before as its undo."],
    undo: "edit prints the command that puts back the title and notes it changed.",
    shape: "list answers { cards: [card, …], total }; show answers { card }. A card is { id, title, column, project, threads, prs, you, said, moved_at, computer }",
  },
  rules: {
    intro: "The person's rules for agents (Settings → Prompts), one list on every linked computer. A rule is the person's word to every agent.",
    naming: [
      "<rule> is its number in rules list, or its exact words.",
      "add, change and remove go through add_rule and reach no further: add, change or remove a rule only when the person asked you to.",
      "  They run as your session (--session <host>:<id> when your shell names none); a rule only for coordinators comes only from a coordinator.",
      "A rule an agent took out or reworded keeps its old words on that computer: list --removed shows them, restore <id> puts them back through add_rule, when the person asks.",
    ],
    shape: "list answers { rules: [rule, …] }; a rule is { n, text, applies, saved_by } (applies: everyone, coordinators, or the one agent kind whose own list holds it). A change answers { rule, before }",
    undo: "Each change prints the rule as it was before and the command that undoes it.",
    here: true,
  },
  settings: {
    intro: "The window's Settings, one key at a time, on this computer (each computer has its own, as in the window).",
    naming: [
      "<key> is one of settings list's keys. who says who may change it: agent (you), person (only the person, in the window),",
      "  capability (plannotator inbox capability, when the person asks) or rows (plannotator inbox rows).",
      "Permissions, what reaches the person or what they see of agents, what is sent or shared, keys and accounts, linked",
      "  computers and phones, the person's words to agents and every hidden or experimental switch are the person's: set",
      "  refuses them (person_only) and says where they are.",
      "source is where the value comes from: environment, Claude Code's settings, config file, or default.",
    ],
    shape: "list answers { settings: [setting, …] }; show answers { setting }. A setting is { key, where, means, value, source, who, values }.\n  set answers { ok, setting, value, before, undo, by }",
    undo: "set prints the value before and the command that undoes it.",
    writes: true,
    here: true,
  },
  files: {
    intro: "A thread's files, as its Files panel shows them, on this computer and on linked ones: list them, print a text one, save copies, or attach a file an agent's message names.",
    naming: [
      "<thread> is named as in threads. <file> is its id (att_…) as list prints it, or its exact name; a name two files share is refused with each id.",
      "Only the thread's own files are reached. The person's comments and drafts not sent yet are theirs: no command reads them.",
      "No command says where a file is on disk (on a linked computer it is not on this one at all): files save puts a copy where you want it.",
    ],
    undo: "attach has no undo: the file stays one of that message's attachments, as when the person comments on it in the window.",
    shape: "list answers { thread, files: [file, …] }; a file is { id, name, kind, size, message, sent_at, shown, changed, missing, approval }.\n  read answers { thread, file, text }; save answers { thread, saved: [{ …file, saved_as }] }",
  },
  machines: {
    intro: "This computer and the computers linked to it (Settings → Linked machines). `computers` is the same command.",
    naming: [
      "--computer <name or id> keeps outbox to one computer.",
      "Linking, unlinking, updating and renaming a computer, and cancelling a kept change, are the person's, in the window: no command does them.",
    ],
    shape: "list answers { machines: [machine, …] }; a machine is { id, name, self, state, version, last_seen, both_ways, waiting, update }\n  (state: online, connecting, asleep (cannot be reached now), needs_update or revoked; update: the newer version it can take, or null).\n  outbox answers { waiting: [{ computer, what, thread, state, queued_at }, …] }",
  },
  tags: {
    intro: "The tags of the Inbox's list, one per name across linked computers, with how many threads each holds; rename or delete one everywhere.",
    naming: [
      "<tag> is its name as list prints it. To tag or untag a thread: plannotator inbox threads tag|untag <thread> <tag>; a project: projects tag|untag.",
      "A rename or a delete goes to this computer and each linked one that holds the tag; one that is not reached now gets it when it is back.",
    ],
    shape: "list answers { tags: [{ name, threads }, …] }; a change answers { tag, done, waiting, refused } (the computers it changed on, waits for, or that refused)",
    undo: "rename and delete print the command that undoes them (delete's: tags restore with the ids it took).",
  },
  messages: {
    intro: "A message no session took yet (a reply waiting on a session that ended), sent on to another live session of its thread.",
    naming: ["<thread> is named as in threads; <message id> starts each line of threads show <thread> --all; --to <session> is one of agents list --thread <thread>."],
    shape: "move answers { message: { id, to, was } }",
    undo: "move prints the command that sends it back, where it waited on a session.",
  },
  initiatives: {
    intro: "The Board's initiatives on this computer, while the person has the Board on; while it is off each command says so. They are the tags the list shows: tags rename|delete change one on every linked computer.",
    naming: ["<initiative> is its id (ini_…) or its name. What you make or rename is recorded as yours."],
    shape: "list answers { initiatives: [{ id, name, deleted_at }] }; a change answers { initiative }",
    undo: "create and restore print tags delete as their undo; rename prints the rename back.",
    here: true,
  },
  routines: {
    intro: "The routines (Settings → Capabilities turns them on), on this computer and on linked ones: list them, stop a run, bring back a deleted one. To make, change, run or delete one: plannotator inbox call routine.",
    naming: ["<routine> is its id (sch_…) or exact name. A stop or a restore on a linked computer goes now, or is refused while it is not reached."],
    shape: "list answers { routines: [{ id, name, state, schedule, next_run, running_since, project, computer }], not_listed }",
    undo: "stop has no undo (its next run comes at its time). To delete a restored routine again: the routine tool's delete.",
    now: true,
  },
  "cloud-agents": {
    intro: "Agents in the cloud, while the person has cloud agents on (an experimental switch): the paired ones and their Test, and a thread's agent moved to the person's boat account and back.",
    naming: [
      "<cloud agent> is its session as list prints it (cloud.…). <thread> is named as in threads; --agent names the session when the thread has more than one.",
      "Pairing, new pairing codes, keys, the wake address and removing one are the person's, in Settings → Cloud agents: no command does them.",
    ],
    shape: "list answers { agents: [{ session, name, host, last_seen_at }] }; test answers { agent, started }; a move answers { thread, session, moved }",
    undo: "move prints bring-back as its undo; move-cancel and bring-back have none.",
    now: true,
  },
  artifacts: {
    intro: "The Artifacts wall: every thread's files, pages and guides, on this computer and on linked ones, and their pins.",
    naming: ["<artifact key> is its key as list prints it. A pin on a linked computer that is not reached now waits and goes when it is back.", "Where an artifact is on disk is not shown: plannotator inbox files save <thread> --to <folder> makes a copy."],
    shape: "list answers { artifacts: [artifact, …], total, next }; an artifact is { key, name, type, thread: { id, name }, project, message, at, archived, pinned, computer }",
  },
  storage: {
    intro: "What the Inbox holds on this computer's disk, as Settings → Storage shows it (each computer has its own).",
    naming: ["No place on disk is printed. To free room: plannotator inbox threads delete-archived <30|90|365> (it says first what it would delete)."],
    shape: "show answers { bytes, projects: [{ id, name, bytes, threads, largest: [{ id, name, bytes }] }] }",
  },
  decided: {
    intro: "What agents settled without asking the person (each Decided: line of theirs), on this computer and on linked ones, newest first.",
    naming: ["Read only. A line is the agent's; the person may still ask about it in its thread."],
    shape: "list answers { decided: [{ id, text, at, agent, thread, project, rule, computer }], more, not_answered }",
  },
  phones: {
    intro: "The phones paired with the Inbox on this computer and on each linked one (an experimental switch: list says where it is off).",
    naming: ["--computer <name or id> keeps to one computer. Pairing and removing a phone are the person's, in the window: no command does them."],
    shape: "list answers { phones: [phone, …], not_listed }; a phone is { id, name, platform, paired_at, last_seen, app_version, computer }",
  },
  plans: {
    intro: "The plans agents sent (:::plan) and the person's verdict, on this computer and on linked ones.",
    naming: [
      "<plan> is the id of the message that carries it, as list prints it; an answered one may need --thread <thread>.",
      "Only the person starts a plan or sends it back: no command does.",
    ],
    shape: "list answers { plans: [plan, …], total, next } (next: the mark for --after, or null); show answers { plan }.\n  A plan is { id, state, version, summary, goal, steps, verdict, replied, asked_by, asked_at, thread, computer } (asked_at: when it was sent)",
  },
};

/** The command as help names it: `plannotator`, never the path of the binary that printed it. */
const self = "plannotator";

/** One line per noun: its verbs, that each takes --json, and where its page is. */
export function commandTree(): string[] {
  return NOUNS.flatMap((noun) => {
    const verbs = COMMANDS.filter((c) => c.noun === noun).map((c) => c.verb);
    const line = `${self} inbox ${noun} ${verbs.join("|")} [--json]    (${self} inbox ${noun} --help)`;
    return noun === "machines" ? [line, `${self} inbox computers …    (the same as machines)`] : [line];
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
  // A noun that only reads says nothing of changes.
  const writes = page.writes === true || commands.some((c) => c.route || c.tool);
  lines.push(
    "",
    ...page.naming,
    ...(writes
      ? [
          page.undo ?? "Each change prints the command that undoes it. delete has none: it is permanent, as in the window.",
          `--json: one JSON answer. ${page.shape};`,
          ...(page.now
            ? ['  a change answers { "ok": true, …, "undo": null, "by": … }; one that changes nothing, "changed": false; an error, { "error": { code, message } }.']
            : page.here
              ? ['  a change answers { "ok": true, …, "undo": "<command>", "by": … }; one that changes nothing, "changed": false and no undo; an error, { "error": { code, message } }.']
              : [
                '  a change answers { "ok": true, …, "undo": "<command>" | null, "by": … }, or { "waiting_for": "<computer>", … } while',
                '  that computer is not reached now; one that changes nothing, "changed": false and no undo; an error, { "error": { code, message } }.',
              ]),
          "--session <host>:<id> names you on the change when your shell does not.",
        ]
      : [`--json: one JSON answer. ${page.shape}; an error, { "error": { code, message } }.`]),
    "Times: in text, this computer's own clock with the day and zone; in --json, UTC.",
    'A linked computer that cannot take something now says so in one sentence: "Waits and goes when <computer> is back." or',
    '  "Won\'t go until Plannotator on <computer> is updated (it has <version>); run this again then: <command>."',
    "Exit 0 done, 1 refused or no Inbox, 2 bad usage; on failure stdout is empty and stderr says '<code>: <message>'.",
  );
  return `${lines.join("\n")}\n`;
}
