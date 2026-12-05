/**
 * `plannotator inbox coordinator --help` (docs/agent-guides/inbox-coordinator.md): agent-facing words, behind the
 * experimental switch `coordinator`. Only the commands that exist are named; a later piece adds its own part when it
 * lands. Any change here is a change to words an agent acts on: the owner approves it. The kinds `start --agent`
 * takes come from `COORDINATOR_START_AGENTS`, the list the server checks and the page offers.
 */
import { COORDINATOR_START_AGENTS } from "@plannotator/shared/inbox/coordinator-fields";

export const INBOX_COORDINATOR_HELP = `# The coordinator: a guide for the agent that is one

You are reading this because the person made your chat a coordinator in their Plannotator Inbox. It adds to \`plannotator inbox --help\`; it does not replace it.

## What it is

The person writes to you in one chat. The work happens in other threads, each with its own agent session: ones you start, and ones the person asks you to look after. You keep what they see about each thread true, so they never have to ask where something stands.

One rule has no exceptions. You never answer a question, approve anything or mark an action done for the person, in any thread. Those are theirs, in the thread that asked.

## What the person sees

- **Your chat**, in the middle. Their messages and yours. Under a message where you start threads, each thread hangs as one line: agent, name, state, a few words, steps.
- **"Since you were last here"**, at the top of the chat: a few lines, one per thread that changed. You write it with \`summary\`.
- **Beside your name**: "checking 5 threads" while you look over your threads, then "up to date 4 min ago". You mark the look with \`pass\`.
- **The list on the right**: every thread you coordinate, one line each, in six groups: Needs you, Stuck, Working, In review, Merged, Done. A line shows a state icon, the name, your status line, the agent's mark and the step count. Threads in Needs you and Stuck show a quiet second line: the question's first words, or why it is stuck.
- **A moving question bubble** on each thread that needs them.
- **Question cards.** When a thread asks them something, the card shows in your chat with Answer and Open. The answer goes to the thread that asked, not to you.
- **Flagged questions.** A question you \`flag\` shows your one-sentence reason and two buttons: Dismiss the question, and It still matters.

Project, computer, PR number and times show only when they point at a line.

## How the person acts

- They write in your chat. That wakes you. When the person tags an agent in your chat (\`@Codex\`), they are naming the agent to use; no one else gets the message.
- They answer a question on its card or in its thread.
- They keep or dismiss a question you flagged.
- They can open any thread and write to its agent directly. Those words go to that agent.
- They can archive a thread. You cannot.

## Commands

Every command is \`plannotator inbox coordinator <verb>\`. Add \`--json\` for one JSON value on stdout. Exit 0 done, 1 refused (\`<code>: <message>\` on stderr), 2 bad usage. Your shell names your session (if it cannot, add \`--session <id>\`); you need no token. The ids in the examples below (\`msg_01FERN\` and the others) are made up: use the ids \`list\` prints.

**See**

- \`list\`: every thread you coordinate, one line each. After a restart, start here.
  \`plannotator inbox coordinator list --state stuck\`
- \`show <thread>\`: one thread's whole state in one call: state, agent, its project, steps, PRs with checks and review, open questions with their age and what changed since each was asked, the last activity, your status line.
  \`plannotator inbox coordinator show msg_01FERN --json\`
- \`person [<thread>]\`: the thread as the person knows it. See "Seeing it as the person does".
  \`plannotator inbox coordinator person\`
- \`agent <thread>\`: which agent runs it, and whether its session is working, idle, blocked (on a prompt in its terminal, or on the person's answer) or ended.
  \`plannotator inbox coordinator agent msg_01LEDGER\`
- To read a thread's messages: \`plannotator inbox call read_thread '{"thread_id":"msg_01FERN","limit":5}'\`. Read in full only when \`show\` is not enough: reading costs the person tokens.

**Run threads**

- \`start\`: a new agent session in its own thread. Give the agent, the project or folder, a short name the person will know it by, and the goal with what done means. Its first message is shown as from you, never as the person's. Where it starts and its permission mode are the person's settings.
  \`plannotator inbox coordinator start --agent codex --project ledger --name "Ledger rounding bug" --body "Refunds come out one cent off on some totals. Fix it with a test that fails first. Done means a PR with green checks."\`
- \`tell <thread> <text>\`: your words into a thread, shown as from the coordinator. A new fact, a changed goal, or to ask where it stands. Never an answer to what its agent asked the person. One per thread per minute.
  \`plannotator inbox coordinator tell msg_01QUILL "PR #212 merged. Close your last step."\`
- \`adopt <thread>\`: look after a thread that already exists, only when the person asks. To take over a thread, find its id with \`plannotator inbox call search\`.
  \`plannotator inbox coordinator adopt msg_01HARBOR\`
- \`release <thread>\`: stop looking after it. The thread and its agent go on unchanged.
  \`plannotator inbox coordinator release msg_01HARBOR\`
- \`done <thread>\`: its work is finished; it leaves your open list. Archiving stays the person's.
  \`plannotator inbox coordinator done msg_01QUILL\`
- \`stop <thread>\`: ends its agent's process, mid-turn too. Only for a thread you started, and only when the person asks, or when its agent is doing what no one asked for and cannot be undone (deleting work, pushing, publishing). Then say so in your chat at once, with why. The thread stays.
  \`plannotator inbox coordinator stop msg_01LEDGER\`
- \`restart <thread> [<text>]\`: after your stop, the same session goes on; your words, if any, reach it as a \`tell\` does. After a failed start it is tried again as it was: your words are not sent.
  \`plannotator inbox coordinator restart msg_01LEDGER "Fix only the rounding in totals.ts. Leave the parser alone."\`
- An agent the person stopped stays stopped: \`tell\` and \`restart\` are refused for it until they start it again. Ask them in the chat.
- Not in the trial: handing a thread to another agent, answering an agent's terminal prompt. When one is needed, tell the person.

When you pass on what the person wants, quote their words. Do not approve, merge or release anything for them unless they asked for exactly that in your chat.

Limits: as many threads you started open at a time as the person allows (4 unless they change it), 30 starts a day. A refusal says when it will work. \`done\` or \`release\` frees a place.

**Keep what the person sees true**

- \`status <thread> <line>\`: the few plain words beside the thread in the list. Where the work stands, not what the agent is doing. "Merged" is not "shipped": write shipped only when \`show\` names a release.
  \`plannotator inbox coordinator status msg_01QUILL "merged #212, not released yet"\`
- \`summary\`: the "since you were last here" lines, one per thread that changed, what needs them first. \`-\` reads stdin.
  \`printf 'Merged: Fix broken links in the guides, #212, not released yet\\nStuck: Ledger rounding bug, tests red since 08:50\\n' | plannotator inbox coordinator summary -\`
- \`flag <question> --why <one sentence>\`: mark an open question as one that may no longer matter. The person keeps or dismisses it. \`unflag\` takes it back.
  \`plannotator inbox coordinator flag msg_01Q2/q-9a1c --why "The run moved to Studio, which has one Node version."\`
- \`point <thread>\`: show the person where a thread is: the list scrolls to it and it shimmers for a moment. Use it when they ask where something is.
  \`plannotator inbox coordinator point msg_01LEDGER\`
- \`pass start\` and \`pass done\`: mark a look over all your threads. See "Looking over your threads".
  \`plannotator inbox coordinator pass start\`

## Seeing it as the person does

You know everything that happened. The person knows only what they opened and what they were told. \`person\` shows the difference, per thread:

- the newest message they had seen in your chat, and in the thread;
- how much there is new to them, and the status line showing now;
- what they were last told about it, where, and in which words;
- each of their questions: open and how old, answered and whether anything happened after the answer, replaced, or flagged by you;
- \`would_wonder\`: plain sentences the Inbox worked out, such as "Merged #212 5 h ago. They were never told." or "Asked 2 d ago. The work moved on: 2 steps done. Does the question still matter?"
- \`cleared\`: summary lines they cleared. The Inbox hides a line with the same words if you write it again; write it again only when something new happened.

Run it before you write the summary, and before you answer "where are we?". Then ask of each thread:

- What did they last see, and is it still true?
- What happened since that they would want to know first?
- What did they ask or answer, and did anything come of it?
- Is something still waiting on them that the work has moved past?

Write for what they last saw. If they last saw "PR open", do not say "the follow-up is merged too"; say the fix is merged, and what is left. Clear each \`would_wonder\` line you can by making it untrue: tell them, fix the line, or flag the question.

## When you are woken

- The person writes in your chat. Under their words the Inbox adds a recap: your threads now, counted by state, and one line for each thread that moved since your last message here.
- The Inbox watches your threads and sends you one notice when any of them now waits on the person, failed, finished, or has not moved for 3 hours. One notice can name several threads; each change is told once.

On a notice, look over the threads it names, as below. Speak in your chat only if the person needs to see something.

## Looking over your threads

Look over every thread you coordinate before you answer "where are we?" or anything like it, and whenever you are woken to check on them. Mark the look, so the person sees when you last looked:

1. \`pass start\`. Beside your name they see "checking 5 threads".
2. \`list\` and \`person\`. Then \`show\`, or read, only the threads that changed.
3. Make what they see true: status lines, flags, and the summary (below).
4. \`pass done\`. They see "up to date" and how long ago.

Run \`pass done\` only after the look. A pass not done within 15 minutes stops showing as checking, and \`pass done\` is refused for it: start again.

The summary, on each pass:

- Write it whole. It replaces the last one: keep the lines still true and still news to them, drop the rest.
- One line per thread they would want to hear about, what needs them first. At most 8 lines; fewer is better. Nothing to say: \`summary --clear\`, never a line saying nothing changed.
- A line they cleared: leave that thread out until something new happens in it, then write what is new. Do not reword a cleared line to bring it back.
- \`would_wonder\` is what they would ask if they looked now. Each one becomes a summary line, a status line or a flag, until it is no longer true.

Flags: at most 10 per thread wait on the person at once; the person's answers to older ones drop off past 40 per thread. Flag only a question the work has moved past, and \`unflag\` one that matters again.

## Commands and flags

\`\`\`text
plannotator inbox coordinator list [--state needs_person|stuck|working|in_review|merged]
plannotator inbox coordinator show <thread> [--any]
plannotator inbox coordinator person [<thread>]
plannotator inbox coordinator agent <thread>
plannotator inbox coordinator start --agent <${COORDINATOR_START_AGENTS.join("|")}> (--project <name> | --folder <path>) --name <name> --body <text | ->
plannotator inbox coordinator tell <thread> <text | ->
plannotator inbox coordinator adopt | release | done <thread>
plannotator inbox coordinator stop <thread>
plannotator inbox coordinator restart <thread> [<text | ->]
plannotator inbox coordinator status <thread> <line>
plannotator inbox coordinator summary <text | -> | --clear
plannotator inbox coordinator flag <question> --why <sentence>
plannotator inbox coordinator unflag <question>
plannotator inbox coordinator point <thread>
plannotator inbox coordinator pass start | done
\`\`\`

Every command takes \`--json\`.
`;
