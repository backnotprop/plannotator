/**
 * `plannotator inbox coordinators --help`, and the part of `plannotator inbox --help` that names it, both only while the
 * switch `coordinator` is on: agent-facing words for an agent that is not a coordinator. The coordinator's own guide is
 * inbox-coordinator-help.ts.
 */

/** In `plannotator inbox --help`: that they exist, and where to read on. */
export const INBOX_COORDINATORS_HELP_SECTION = [
  "## Coordinators",
  "",
  "The person can have coordinators: agents that each look after several threads of work for them. `plannotator inbox coordinators` lists them, on linked computers too, with what is stuck, waiting or done under each. Read one's threads and goals by its name, or start, answer or change something under it when the person asks you to. You can also make, rename, set up, switch or end one for them: `plannotator inbox coordinators --help`.",
  "",
  'When the person tells you to join a coordinator, run `plannotator inbox coordinators join "<name>" "<what you are working on, in one line>"`. It starts your thread under that coordinator, which looks after it from then on; keep posting in that thread as usual. If you already have a thread for this work, run `join "<name>" --thread <id>` instead.',
  "",
  "`plannotator inbox machines` says how busy each of the person's computers is now, which coordinators it has and how many agents run there: `plannotator inbox machines --help`.",
] as const;

export const INBOX_MACHINES_HELP = `# The person's computers: how busy each is, and who works on it

\`\`\`text
plannotator inbox machines [--json]
plannotator inbox machines show "<computer>" [--json]
\`\`\`

- \`machines\`: this computer, then each one linked to it. One line for the computer: memory, swap, disk and processor now, how many agents run there and how many of them have no coordinator. Under it, its coordinators: how many agents each has running, on any computer, what it last told the person, and how long a message of the person's has waited for its turn to end. Yours says "(you)".
- \`machines show "<computer>"\`: the same for one computer, then every agent that runs there: its name, agent, project, whether it works, where it runs and its coordinator.

Look before you start several agents or a heavy job (a browser, a build, a full test run), and pick the computer with room. A disk that is nearly full cannot take a checkout with its packages, however idle the computer is. Swap in use with memory free still means the computer ran short. A few GB of swap alone is normal. It is for choosing where work runs, never a reason to hold it back.

Reading changes nothing. A computer that is off or asleep is said to be out of reach; nothing is known of it then. Exit 0 done, 1 refused (\`<code>: <message>\` on stderr), 2 bad usage.
`;

export const INBOX_COORDINATORS_HELP = `# Coordinators: reading, acting on and managing them from outside

A coordinator is an agent the person chats with that looks after several threads of work. Each thread has its own agent. The coordinator keeps a list of goals: what the person asked for, each open, in-progress or complete. Any agent or script on this computer can read every coordinator, the ones on the person's linked computers too. Reading changes nothing and the coordinator does not notice it. An agent can also act on one, when the person asks for it.

\`\`\`text
plannotator inbox coordinators [--state <state>] [--all] [--json]
plannotator inbox coordinators "<name>" [--json]
plannotator inbox coordinator --of "<name>" <command> [--json]
\`\`\`

- \`coordinators\`: every running coordinator, one line each: how many of its threads are in each state, and how many goals are done. \`--state stuck\` also names the stuck threads under each. \`--all\` adds the ended ones.
- \`coordinators "<name>"\`: one in full: its agent, settings, the person's instructions, what it last told them, the goals not done yet, what it did last.
- \`--of "<name>"\`: the coordinator's own reading commands, on that one. The name can be its id (\`coo_…\`), which you need when two have the same name.

| \`coordinator --of "<name>" …\` | what it prints |
| --- | --- |
| \`list [--state <state>] [--project <name>] [--text <words>]\` | its threads |
| \`show <thread>\` | one thread: its agent, steps, pull requests, open questions with their ids and choices |
| \`asks [--state open\\|in-progress\\|complete]\` | its goals |
| \`asks <key>\` | one goal in full: what the person wants, what was decided, its threads, their own message |
| \`review\` | its Review list: what it wants the person to look at and why, seen or not, and what they said; \`--all\` adds the rest |
| \`person [<thread>]\` | what the person has seen of it, and what waits for them |
| \`agent <thread>\` | what a thread's agent is doing |
| \`inbox\` | what its threads did that it has not handled yet |
| \`instructions\`, \`projects\`, \`agents\`, \`usage\`, \`reminders\` | what it works by and with |

A thread's state is one of needs_person (a question or plan waits for the person), stuck (its agent cannot go on without someone: it failed, did not start, hangs or said so), working (also one that finished its turn and waits), in_review, merged or done. \`--state\` takes those, and quiet (put aside by the coordinator). \`list\` without \`--state\` leaves out done threads.

\`--json\` prints one JSON value. A thread has the same fields in every answer (\`id, name, state, project, agent, steps, prs, questions, last_activity, line\`), and so does a goal (\`key, name, state, result, details, threads, message\`). \`computer\` is the linked computer a coordinator or thread is on; null or left out, it is this one. Long lists come a page at a time, with the command for the next page; their \`--json\` is whole.

A thread's whole conversation: ${process.platform === "win32" ? "your Inbox tool's \`read_thread\`, or \`plannotator inbox call read_thread --file args.json\` with \`{\"thread_id\":\"<thread>\"}\` in the file" : "\`plannotator inbox call read_thread '{\"thread_id\":\"<thread>\"}'\`"}, on a linked computer too.

## Acting on one

When the person asks you to do something under a coordinator, run its own command with \`--of "<name>"\` from your agent's shell. It is done as that coordinator would do it, by the same rules of the person's, and its activity names you: \`coordinators "<name>"\` ends with it ("by" is who did it), and the person sees the same lines under Recent activity. Do only what the person asked for; leave the rest of its work to it.

\`\`\`text
plannotator inbox coordinator --of "<name>" projects
plannotator inbox coordinator --of "<name>" start --agent <agent> --project <name> --name "<short name>" --body "<the goal and what done means>"
plannotator inbox coordinator --of "<name>" tell <thread> "<words for its agent>"
plannotator inbox coordinator --of "<name>" answer <question> (--pick "<choice>" | --words "<text>") --why "<where the person decided this>"
plannotator inbox coordinator --of "<name>" plan <message> (start --why "<where the person decided this>" | send-back --comments "<what to change>")
plannotator inbox coordinator --of "<name>" ask <key> --state open|in-progress|complete [--result "<sentence>"] [--details "<text>"]
plannotator inbox coordinator --of "<name>" restart <thread> ["<words for its agent>"]
plannotator inbox coordinator --of "<name>" stop | done | close | adopt | release | quiet | unquiet <thread>
plannotator inbox coordinator --of "<name>" pass-up <message>[/<key>] --why "<sentence>"
\`\`\`

\`answer\` and \`plan start\` speak for the person. Use them only when the person decided it: they told you, they answered the same thing before, or a rule of theirs says so. Name that in \`--why\`. You cannot answer a question you asked yourself. \`status\`, \`point\`, \`open\`, \`pass\` and \`wait\` stay the coordinator's own. What each command does and its other flags: \`plannotator inbox coordinator --of "<name>" --help\`.

## Making and managing one

These are the person's own choices about a coordinator. Run one only when they asked you for it.

\`\`\`text
plannotator inbox coordinator create --name "<name>" --agent <agent> (--project <name> | --folder <path>) --body "<what the person wants it to look after>" [--model <m>] [--effort <e>] [--computer <name>]
plannotator inbox coordinator create --thread <thread> [--name "<name>"]
plannotator inbox coordinator --of "<name>" set [--name "<new name>"] [--looks-after <project>]... [--starts-with <agent>] [--instructions "<text>"] [--workers <agent>]... [--cloud boat|conductor|none|all]... [--cloud-rule "<text>"] [--tot <face>]
plannotator inbox coordinator --of "<name>" switch (--agent <agent> [--model <m>] [--effort <e>] | --to <session> | --cancel)
plannotator inbox coordinator --of "<name>" clear "<summary line>"...
plannotator inbox coordinator --of "<name>" wake
plannotator inbox coordinator --of "<name>" end
\`\`\`

- \`create\`: a new coordinator with its own new agent, or, with \`--thread\`, the chat of a thread that has an agent. It looks after every project until \`set\` says otherwise. Your \`--body\` shows as from you.
- \`set\`: changes only what you name, and tells its agent. \`--looks-after\` and \`--workers\` replace the whole list: give the flag once for each, as \`"<project>"\` or \`"<project> on <computer>"\`, or \`all\`. \`--starts-with any\` leaves the choice of agent to it. \`--instructions\` replaces the person's instructions (\`instructions\` prints them; \`-\` reads the text from stdin, \`""\` clears them). \`--tot auto\` gives it the automatic face, \`--tot agent\` its agent's own icon.
- \`switch\`: gives the coordinator, with its threads and goals, to another agent: a new one, or one already running.
- \`clear\`: hides lines of the summary the person sees, as their own Clear does. Give each exactly as \`coordinators "<name>"\` prints it. \`summary --clear\` is another thing: the coordinator's own, and it empties its summary.
- \`wake\`: starts the coordinator's own agent again when it is not running. \`restart <thread>\` is for a thread's agent.
- \`end\`: the person stops having this coordinator. It cannot be undone. The threads stay, each with its agent. To read it afterwards, give its id: \`coordinators --all\` shows it.

A coordinator does not change its own setup, nor does an agent of one of its threads.

Exit 0 done, 1 refused (\`<code>: <message>\` on stderr), 2 bad usage.
`;
