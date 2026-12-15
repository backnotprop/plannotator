/**
 * `plannotator inbox coordinators --help`, and the part of `plannotator inbox --help` that names it, both only while the
 * switch `coordinator` is on: agent-facing words for an agent that is not a coordinator. The coordinator's own guide is
 * inbox-coordinator-help.ts.
 */

/** In `plannotator inbox --help`: that they exist, and where to read on. */
export const INBOX_COORDINATORS_HELP_SECTION = [
  "## Coordinators",
  "",
  "The person can have coordinators: agents that each look after several threads of work for them. `plannotator inbox coordinators` lists them, on linked computers too, with what is stuck, waiting or done under each. Read one's threads and goals by its name: `plannotator inbox coordinators --help`.",
] as const;

export const INBOX_COORDINATORS_HELP = `# Coordinators: reading them from outside

A coordinator is an agent the person chats with that looks after several threads of work. Each thread has its own agent. The coordinator keeps a list of goals: what the person asked for, each open, in-progress or complete. Any agent or script on this computer can read every coordinator, the ones on the person's linked computers too. Reading changes nothing and the coordinator does not notice it.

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
| \`person [<thread>]\` | what the person has seen of it, and what waits for them |
| \`agent <thread>\` | what a thread's agent is doing |
| \`inbox\` | what its threads did that it has not handled yet |
| \`instructions\`, \`projects\`, \`agents\`, \`usage\`, \`reminders\` | what it works by and with |

A thread's state is one of needs_person (a question or plan waits for the person), stuck (its agent stopped or failed), working, in_review, merged or done. \`--state\` takes those, and quiet (put aside by the coordinator). \`list\` without \`--state\` leaves out done threads.

\`--json\` prints one JSON value. A thread has the same fields in every answer (\`id, name, state, project, agent, steps, prs, questions, last_activity, line\`), and so does a goal (\`key, name, state, result, details, threads, message\`). \`computer\` is the linked computer a coordinator or thread is on; null or left out, it is this one. Long lists come a page at a time, with the command for the next page; their \`--json\` is whole.

A thread's whole conversation: \`plannotator inbox call read_thread '{"thread_id":"<thread>"}'\`, on a linked computer too.

Commands that change something (\`start\`, \`answer\`, \`ask\` and the rest) are only for the coordinator's own agent. To get something done under a coordinator, ask the person to write it in that coordinator's chat.

Exit 0 done, 1 refused (\`<code>: <message>\` on stderr), 2 bad usage.
`;
