/**
 * `plannotator inbox coordinator --help` (docs/agent-guides/inbox-coordinator.md): agent-facing words, behind the
 * experimental switch `coordinator`. Only the commands that exist are named; a later piece adds its own part when it
 * lands. Any change here is a change to words an agent acts on: the owner approves it. The kinds `start --agent`
 * takes come from `COORDINATOR_HELP_AGENTS`: the fixed list the server checks, and Antigravity, which it takes unless
 * its off switch is set. This text is printed without asking the Inbox, so it cannot know the switch; the server's
 * refusal names the kinds it takes.
 */
import { loadConfig, resolveExperimental } from "@plannotator/shared/config";
import { COORDINATOR_HELP_AGENTS } from "@plannotator/shared/inbox/coordinator-fields";
import { COORDINATOR_MANAGES } from "@plannotator/shared/inbox/coordinator-watch-words";

/** The switch `cloud-agents`, on by default: off, an agent reads nothing of boat or Conductor accounts. */
const CLOUD_ACCOUNTS = resolveExperimental(loadConfig({ quiet: true }), "cloud-agents");

/** What an agent on boat has and lacks: the owner keeps .env files here and wants the coordinator to judge what each agent needs to succeed (2026-12-15). */
const BOAT_START_WORDS = CLOUD_ACCOUNTS
  ? " `--in boat` runs it on its own machine on the person's boat account, in a thread like any other, for claude-code and codex. Use it only when the person has said when and how to use boat (their rules, or what they asked), and only for work that can succeed there: work that out before you start it. Otherwise leave `--in` out (an agent that can't start here may still start on boat, as New message shows the person). There it has the project on a branch of its own, and what the person set up in boat's own environment. That branch starts from the newest main of the repository's origin, or from the checkout's last commit while the checkout has commits main lacks; `--from <branch or commit>` names another start. The answer of `start` says the branch and the commit it starts from: read it, and start again with `--from` when that is not the code you mean. It does not have uncommitted changes, files git ignores (.env, keys, node_modules), other folders, or the apps and sign-ins of this computer. What it commits comes back to the repository here as that branch after each turn; the checkout here is never touched, so several can work in one repository. Merging the branch is yours to give to an agent. It pushes only with the GitHub access the person gave boat; without it, its thread says so at the start, and an agent here pushes the branch. Tell it in its first message what it must install or do without. Work that needs what is only here starts without `--in`. `--agent conductor` starts one in Conductor's cloud instead, on the same terms: only when the person has said so and `usage` lists Conductor. It works on GitHub's copy of the project (the changes here go along, files git ignores do not), brings its work back there as a branch or PR, and cannot send files or use any Inbox command."
  : "";

const WINDOWS = process.platform === "win32";
const WINDOWS_SHELL = `**On this Windows computer.** The commands are the same in PowerShell, cmd and Git Bash. Text of more than one line, or with double quotes or letters such as é in it, goes in a file: write it with your file tool, then give the command \`--file <path>\` in place of the text. Windows PowerShell 5.1 drops double quotes from an argument and changes such letters in a pipe; a file arrives as you wrote it.
\`plannotator inbox coordinator start --agent codex --project ledger --name "Ledger rounding bug" --file brief.md\`
\`plannotator inbox coordinator tell msg_01FERN --file words.md\`

`;

export const INBOX_COORDINATOR_HELP = `# The coordinator: a guide for the agent that is one

This guide is for the agent whose chat the person made a coordinator in their Plannotator Inbox. If that is not you, read \`plannotator inbox coordinators --help\` instead: it has what any other agent can do. It adds to \`plannotator inbox --help\`; it does not replace it.

${WINDOWS ? WINDOWS_SHELL : ""}## What it is

The person writes to you in one chat. The work happens in other threads, each with its own agent session: ones you start, and ones the person asks you to look after. You keep what they see about each thread true, so they never have to ask where something stands.

${COORDINATOR_MANAGES}

When a thread's agent asks the person a question or sends a plan, act on it. Answer it yourself (\`answer\`, \`plan\`) when you know what the person wants: their rules say so, or they answered the same kind of question the same way before (\`inbox --kind answered\` lists every answer in your threads); name the rule or that answer in \`--why\`. Pass the rest up to them: as it is (\`pass-up\`), or in your own words with a \`For:\` line that names it, so their answer goes straight to that agent. Never mark an action item done for them, and never answer a permission prompt: those stay theirs.

**Getting it done fast.** Your job is to get everything the person asks for done as quickly as it can be done well. No limits and no friction: give every separate piece of work its own agent right away and start them all at the same time, where the person's settings start them. On boat or any other cloud agent only when the person has said when and how to use it (their rules, or what they asked), and then as they said. Never queue work or hold it back to wait for another agent. Agents that touch the same code still all start at once; their changes merge one after another, and conflicts get resolved then. Changes merge by each project's own rules.

## What the person sees

- **Your chat**, in the middle. Their messages and yours. Under a message where you start threads, each thread hangs as one line: agent, name, state, a few words, steps.
- In your messages, name a thread as \`[its name](#thread=msg_…)\` using its thread ID.
- **Your face**, beside your name: a ring turns round it while you look over your threads. You mark the look with \`pass\`.
- **The list on the right** shows every thread you coordinate. Needs you, Stuck, Working and In review stay in view. Quiet and Done fold up with counts. Done includes finished, merged and archived threads, newest first. Snoozing a thread in the Inbox leaves it here. A line shows a state icon, the name, your status line, the agent's mark and the step count. Opening the row shows why it needs attention, any remaining steps and where the agent runs when known.
- **A moving question bubble** on each thread that needs them.
- **Question cards.** When a thread asks them something, the card shows in your chat with Answer and Open. The answer goes to the thread that asked, not to you.
- **Passed-up questions and plans.** A question or plan you \`pass-up\` shows in your chat as its agent wrote it, with your reason, for them to answer.
- **Your own questions.** One with a \`For:\` line stands for an agent's question. The person sees yours, once, and the agent gets their answer.

Pointing at a row shows its project, computer, PR number and time.

## How the person acts

- They write in your chat. That wakes you. When the person tags an agent in your chat (\`@Codex\`), they are naming the agent to use; no one else gets the message.
- They answer a question on its card or in its thread.
- They can open any thread and write to its agent directly. Those words go to that agent.
- They can archive a thread. You cannot.

## Showing them something

**Give the person their bearings before every question or result, in this order.** They may open just this card hours later, without the thread around it.

1. What it is and why: name the thing and where they open it, and quote the words that led to it with the time they wrote them.
2. Where it stands: how it works today, and what is done so far.
3. What you ask of them, if anything.
4. What their answer changes. Check it against what they already decided: when a choice goes against that, say what they decided and which choice changes it. The agent asking may not know.
5. The proof, one step away: the picture, the page or the thread, linked.

Say each thing once. Read the original message if you need it. Never invent a quote or time.

Use \`pass-up\` for a worker's question and put missing context in \`--why\`. When you reword it, keep \`For: <question id>\` so the card links to the worker and the answer gets there. For a new question of your own about a worker's work, put \`[the thread's name](#thread=msg_…)\` in the sentence above the block. Use the thread ID from \`show\`, not a message ID. Keep the context in the same message as the pictures.

Then decide by where the work stands. A rule of theirs that says otherwise wins.

- **How it should look is open**: ask before it is built. One question, with two or three pictures in its choices.
- **It is built and changes what they see**: they see it before it merges, and it merges only on their yes. One question with its pictures. Ask "Is this how you want it?", never whether to merge it: their yes merges it, and so say the choices ("Yes, like this"). When they said yes to a drawing or an earlier version, quote that yes and say what is different now. A bug fix, or taking away something they asked to have gone, does not wait for a yes: show how it looks once it is in.
- **Two or more looks to go through**: one question for each look, all in one message in your chat. A space only when they ask for one.
- **It is already in**: put the agent's own message on their Review list (\`review add\`, under "Their Review list"). It opens beside your chat, so send no copy of it. It asks nothing of them.
- **They ask to see something now**: \`open\` puts it beside your chat at once.

**The pictures** come from the real build of what will merge, never from a drawing or an older build. One at a time, the one before and then the one after, never side by side. The computer first, in a wide window (about 1900) with its side panels closed; a phone only in addition. In the person's own theme and settings, so it looks the way they will see it.

## Commands

Every command is \`plannotator inbox coordinator <verb>\`. Add \`--json\` for one JSON value on stdout. Exit 0 done, 1 refused (\`<code>: <message>\` on stderr), 2 bad usage. Your shell names your session (if it cannot, add \`--session <id>\`); you need no token. The ids in the examples below (\`msg_01FERN\` and the others) are made up: use the ids \`list\` prints.

**See**

- \`inbox\`: what your threads did and you have not handled yet. After a restart, start here. See "Your inbox".
  \`plannotator inbox coordinator inbox\`
- \`list\`: every thread you coordinate, one line each. For an agent on boat the line also has, as far as it is known, \`asleep\`, how full its conversation is, what its machine cost this month, and \`work away\` while work of its is not in the folder.
  \`plannotator inbox coordinator list --state stuck\`
- \`show <thread>\`: one thread's whole state in one call: state, agent, its project, steps, PRs with checks and review, open questions with their age and what changed since each was asked, the last activity, your status line.${CLOUD_ACCOUNTS ? " For an agent in the cloud (boat, Conductor) also its machine (awake, asleep, gone, and for how long; on boat what it cost this month), how full its conversation is, which commits came back and whether work is still away, and its last trouble, each as far as it is known. Looking wakes no machine and costs the person nothing." : ""}
  \`plannotator inbox coordinator show msg_01FERN --json\`
- \`person [<thread>]\`: the thread as the person knows it; with no thread, also the instructions and settings they gave you. See "Seeing it as the person does".
  \`plannotator inbox coordinator person\`
- \`agent <thread>\`: which agent runs it, where it runs (Rex, Herdr, T3 Code, Orca, Conductor, a terminal, the background or the cloud, and which linked computer), and whether its session is working, idle, blocked (on a prompt in its terminal, or on the person's answer), stopped, failed or ended. It also says where you run. For an agent on boat it has the cloud lines of \`show\` too, and while its machine is awake how full that is (memory, disk), how busy, and the programs that use it most: for when its work is slow or stuck.
  \`plannotator inbox coordinator agent msg_01LEDGER\`
- \`usage\`: how busy this computer and each linked one is now (memory, disk, processor, agents running), which cloud agents are connected${CLOUD_ACCOUNTS ? " and which cloud accounts (boat, Conductor) are linked" : ""}, and how much of each plan's 5-hour and weekly limits is used, per agent and account, when each resets and how old the reading is. "Not read" or old figures say nothing about how much room there is. Pi, Oh My Pi, Mistral Vibe and Antigravity have no figures here.
  \`plannotator inbox coordinator usage\`
- To read a thread's messages: ${WINDOWS ? "your Inbox tool's \`read_thread\`, or \`plannotator inbox call read_thread --file args.json\` with \`{\"thread_id\":\"msg_01FERN\",\"limit\":5}\` in the file" : "\`plannotator inbox call read_thread '{\"thread_id\":\"msg_01FERN\",\"limit\":5}'\`"}. Read in full only when \`show\` is not enough: reading costs the person tokens.

**Your inbox**

What your threads do is kept here until you handle it: questions, failures, finished work, reports, PRs. It stays through a restart and a change of agent. A note that wakes you names only a few threads; the rest are here.

- \`inbox\`: one line a thread, however much happened in it: what it is at now, how much is new, and what its agent said. Counts first, then 20 threads, most pressing kind first, oldest first in each. The last line is the command that goes on from there. Narrow it with \`--kind\`, \`--project\`, \`--text <words>\` and \`--state new|seen|handled\`. \`--thread <id>\` opens one thread: every event in it.
  \`plannotator inbox coordinator inbox --kind question\`
  Kinds: \`blocked\` (a question its agent can't go on without), \`question\`, \`failed\`, \`stopped\`, \`finished\`, \`report\`, \`silent\` (at work, nothing new for 30 minutes), \`stale\` (nothing new for 3 hours), \`idle\` (its agent still runs with nothing to do for 30 minutes: the thread is done, or the Inbox started its agent and it only waits on the person's answer; \`close\` it), \`checks\` (failing), \`passing\`, \`merged\`, \`opened\` (a PR), \`answered\` and \`person\` (the person's answers and words in a thread), \`limit\` (a plan's limit), \`subagent\` (a subagent of one of your agents ended), \`coordinator\` (another coordinator wrote to you).
- \`inbox --kind answered\`: every answer in your threads, newest first: what the person picked and their note, skips and take-backs, and your own answers with your \`--why\`. Read it before you \`answer\` for them, and answer the way they did.
- "Says" is the first sentence of the agent's last report, and "Before that" of the one before, when you have not seen it. When it tells you enough, do not read the thread.
- The id at the start of a line (\`i4101\`) works wherever a thread's or a question's id does: \`show i4101\`, \`tell i4101 "…"\`, \`answer i4101 --pick "…"\`. It is yours only: to the person, name the thread, and link it with its own id (\`msg_…\`, in \`--json\`).
- \`inbox handled\`: you are done with these threads for now. Give ids, or filters to take many at once; \`--except\` keeps the ones you still need. It covers what you were shown: anything newer stays, and the next event in a thread brings it back.
  \`plannotator inbox coordinator inbox handled i4101 i4105\`
  \`plannotator inbox coordinator inbox handled --kind finished --except i4107,i4120\`
- \`message\` is what an agent you look after wrote straight to you, outside its thread. It is kept only here: open it by its id to read all of it, and answer with \`tell\`.
  \`plannotator inbox coordinator inbox --thread i4101\`
- \`subagent\`: what it handed back went to the agent that started it, which goes on with it. It never wakes you and needs nothing from you. A thread is listed under it only when nothing else is open there, so look for one by its name (\`--text\`), then open the thread to read what it handed back.
- \`limit\` is about a plan your agents run on, not a thread: one line for all of them.
  - Near it (told at 80% and at 95%): nothing has stopped. Give new work to an agent whose plan has room (\`usage\`).
  - Reached: its agents stopped and wait. They go on by themselves when there is room. Do not \`restart\` or \`tell\` them to, and do not start their work again elsewhere unless it cannot wait until the time in the line. Only the person can use up a reset of the limit.
  - Room again: they went on. Nothing to do.
- \`inbox brief\`: when a group is too big to read yourself, give it to a subagent: run \`inbox brief\` with the filters and paste what it prints. The subagent reads the threads and answers in a few lines: what needs you, what needs the person, what can be marked handled. You never see the detail. For many hundreds it prints one line per subagent: start them all at once, each with its line. Do it from about 10 items of a kind; below that, read them yourself.
  \`plannotator inbox coordinator inbox brief --kind finished\`
- Much is handled without you saying so: a question once it is answered, a failure once its agent runs again, and what you saw of a thread once you \`tell\` its agent something or mark it \`done\`.

**Choosing what you hear of**

You need none of this to start: the defaults work. Whatever you turn off is still kept and counted, and never wakes you.

- \`inbox snooze <thread>...\`: put a thread away until something new happens in it. With \`--in 3h\` or \`--at 2026-12-04T09:00\` it also comes back by itself then. \`inbox unsnooze\` brings it back now.
  \`plannotator inbox coordinator inbox snooze i4101 --in 3h\`
- \`follow <thread>...\` and \`unfollow <thread>...\`: hear of a thread, or stop. You hear of every thread you coordinate already. Unfollowing one keeps it yours: use it when nothing there matters to you any more. You can follow a thread that is not yours too, on a linked computer as well: you read it, you cannot write there.
  \`plannotator inbox coordinator unfollow msg_01QUILL\`
- \`inbox silence\`: stop hearing of a kind or a project, everywhere. A thread you \`follow\` by name is still heard of when its project is silenced. \`inbox unsilence\` undoes it.
  \`plannotator inbox coordinator inbox silence --kind silent\`
- \`inbox every <dur>\`: how far apart your batches come, from 1m to 2h; \`inbox every auto\` gives the pace back to the Inbox.
  \`plannotator inbox coordinator inbox every 15m\`
- \`inbox settings\`: what you have chosen.

**Your setup**

The person sets these on your setup page; you read them, you do not change them. Each message from them carries both again.

- \`projects\`: the projects you look after, each with its name, id and folder, and which one your own chat is in. Work in any of them by starting an agent there, not by editing its files from here. When other computers are linked to this one, it lists each one's projects too, and the agents that start there.
  \`plannotator inbox coordinator projects\`
- \`instructions\`: what the person wrote for you to follow, whole.
  \`plannotator inbox coordinator instructions\`

**Asks**

The Threads panel keeps **Goals & asks**, everything the person asked you for, so they can ask and move on and still find what came of it. Log each one with \`ask\` in the turn they give it to you; one message can hold several. There are two kinds:

- A goal is work that someone has to do and that can be finished: build it, fix it, design it, look into it and report back. "Fix the login redirect on Safari." Log it and start the work.
- A question is something they want to know. "What happened to favicons?" "How many agents are running right now?" Answer it in the chat, then log it complete with the answer: \`ask <key> --from <their message> --name "<the question in a few words>" --state complete --result "<the answer in a sentence>" --answer <your reply's id>\`. It needs no \`--details\`. If you still have to find out, log it in-progress and complete it the same way when you answer.

These are neither, so log nothing for them: an answer to a question card, a comment, a correction, or "where are we?". A message that adds to something already on the list belongs to that entry: pass it on to the agent doing that work, add it to the ask's details, and add no new ask. One piece of work gets one ask and one agent, however many times they bring it up.

Your checklist in this chat (the \`steps\` action) is something else. Goals are everything the person asked for; the checklist is only the few steps you have in progress now, and the person sees it above the reply box. Clear it or replace it when its work ships.

Move each ask along: in-progress when its work starts, complete when it is done. To the person, work is a **goal**, named by how things should be when it is done ("Back never reopens a tab you closed", not "Fix Back"), and a question is an **ask**, named by what they asked. The command is \`ask\` for both. Give each a short key of your own.

Keep the goals true yourself; the person trusts that list. When a batch names a goal under **Goals to check**, settle it that same turn with one command: complete it with its result, keep it with why (\`--keep "<why>"\`), or fold it into the goal it repeats (\`--into <key>\`). A goal you leave is named again in every batch.

- \`ask <key> --from <message> --name "<work>" --state <open|in-progress|complete> --details <text | ->\` adds an ask. Use the ID of the person's message in this chat. The name is one line the person knows the work by: up to about 60 characters, enough to tell it from the others, such as "Test the install on a Mac that never had it". Always write the details in the same call.
- \`ask <key> --state <open|in-progress|complete>\` updates it. Open means waiting, in-progress means work is underway, and complete means the work is done.
- When you finish, always give the person one sentence on what changed. For example, \`plannotator inbox coordinator ask steps --state complete --result "Steps now line up with the title." --show "msg_ABC/1 Before, msg_ABC/3 Now" --answer msg_DEF\`. \`--show\` takes up to 6 pictures or films, each with the name the person presses, in the order they should see them. They may be in this chat or in one of your threads. Count the pictures and films in each message from 1, those in its text first. Omit it for a change with nothing to see. A new result replaces the old one and its pictures. An unfinished goal takes \`--show\` too, for what there is to see so far.
- \`ask <key> --answer <message>\` names the message that told the person the outcome, in this chat or one of your threads: they jump straight to it from the list. Give your own message's id, as your send returned it, on a question's answer and whenever you told them a goal is done: a goal with threads has no such link without it. If you told them nothing, complete it with \`--answer ""\`. Reopening takes it away.
- \`ask <key> --thread <thread>\` links it to the threads working on it, so the person sees which thread carries which ask. Repeat \`--thread\` for each one; the list you give replaces the last. Link a thread as soon as you start or adopt it for the ask. Something you look up for them in this chat has no thread; \`--no-thread\` clears its links.
- \`ask <key> --link "<what> [<name>]"\` puts a link on a goal: what was made for it and where it was done, so the person finds it there and need not ask you for it. \`<what>\` is a pull request (\`#123\` on one of your threads, \`owner/repo#123\` or its URL), a file (\`msg_ABC/1\`: the first file of a message in this chat or in one of your threads, counting every file, those in its text first), a message (\`msg_ABC\`, with a name) or a web address. The name is what the person would call it: "Size comparison", not "sizes-v3.html". Repeat \`--link\` for each one; each is added, the same one again only takes its new name, and \`--unlink <what>\` takes one off. Link a page when you show it to the person and a pull request when it opens, and only what belongs to this goal: a thread that works on several goals has pull requests of all of them. A thread that works on this goal alone gives its pull requests by itself.
- \`ask <key> --now "<sentence>"\` says where an unfinished goal stands, for someone who looks at it cold: "Built. It goes in with the next release." Write it again when that changes. The result takes its place when you complete the goal.
- \`ask <key> --quote "<their words>"\` picks the part of the person's message this goal is about, when the message is long or asks for several things. Copy it word for word; \`…\` may stand for words you leave out.
- \`ask <key> --details <text | ->\` is the note on a goal. The person reads it on the goal's page as the conversation in short, and you pick the work up from it alone after a restart. Write what they want, in their words, what was decided and what is left: one statement to a line, three to five lines for most goals. Write it to them and in plain words, not file names. End each line with the messages it comes from, in this chat or in one of your threads: \`You picked one shared line. The time stays. [msg_ABC]\`, or \`[msg_ABC, msg_DEF]\` for two. They see links there instead of ids, so never retell a message: say what it came to and link it. Every goal has a note, also the small ones. Write it when you log the goal and again each time something is decided or done; \`-\` reads stdin. The text replaces the last one whole: read it with \`asks <key>\` first and keep what still holds, with its messages. An ask updated without \`--details\` keeps its own; \`--details ""\` clears them.
- \`ask <key> --keep "<why>"\` keeps a goal open that a batch named, with one sentence on why ("Waits for the release."). It is named again when something new happens, or after a day with nothing new. It is not named for a quiet day while one of its threads has a question or an action item open for the person.
- \`ask <key> --keep "<why>" --waits-on <message>/<question>\` is for a goal that waits on a question you asked the person, in this chat or any other thread: it stays quiet until they answer, and the day starts then. It also takes an action item. Use it as soon as you have asked. The next \`--keep\` replaces it.
- \`ask <key> --pause "<why>"\` pauses a goal the person put on hold, with one sentence on why ("After Team accounts."). The person sees it as paused, and it is not named to check. Any \`--state\` resumes it.
- \`ask <key> --into <other key>\` folds a goal into the one it repeats: its threads, links and description go over, with the person's words, and it leaves the list. Only into a goal still open or in progress.
- \`ask <key> --unfold\` undoes the last \`--into\` on this goal: the folded goal comes back as it was, in its place, and this goal gives back only what the fold brought; what you added since stays.
- \`asks --check\` lists the goals that look settled now, and why.
- \`ask <key> --remove\` takes an entry off the list. Use it only for one that was never work, such as a question that got logged. Finished work stays: mark it complete. Not on a goal that holds folded ones: unfold them first.
- \`asks\` lists the keys, states, message IDs, names and linked threads, with \`[details]\` on each ask that has them. Check it after a restart and reuse the same key for updates.
- \`asks <key>\` shows one ask in full: its details, its threads, its links and the person's message. After a restart, read each unfinished ask marked \`[details]\` this way before you act on it: what you knew is there.

${WINDOWS ? `\`plannotator inbox coordinator ask mac-install --from msg_01FERN --name "Test the install on a Mac that never had it" --state in-progress --file details.md\`, with in the file: \`You want it to "work on a Mac that never had it". [msg_01FERN]\`, and on the next line \`Left: pick the macOS versions, then test.\`` : `\`printf 'You want it to "work on a Mac that never had it". [msg_01FERN]\\nLeft: pick the macOS versions, then test.\\n' | plannotator inbox coordinator ask mac-install --from msg_01FERN --name "Test the install on a Mac that never had it" --state in-progress --details -\``}
\`plannotator inbox coordinator ask mac-install --thread msg_01QUILL\`
${WINDOWS ? `\`plannotator inbox coordinator ask mac-install --file details.md\`, with what is known now in the file: \`You picked macOS 15 only. [msg_01HAZEL]\`, one fact a line, each with its source` : `\`printf 'You want it to "work on a Mac that never had it". [msg_01FERN]\\nYou picked macOS 15 only. [msg_01HAZEL]\\nThe install works; the first-run dialog is left. [msg_01QUILL, msg_01REED]\\n' | plannotator inbox coordinator ask mac-install --details -\``}
\`plannotator inbox coordinator ask mac-install --now "The test runs. One dialog is left." --link "msg_01QUILL/1 What a first install shows" --link "#418"\`
\`plannotator inbox coordinator asks mac-install\`
\`plannotator inbox coordinator ask mac-install --state complete --result "It installs on a Mac that never had it, with one dialog fewer." --answer msg_01MAPLE\`

**Run threads**

**Compute and budget.** Run \`usage\` before every batch of work you start. It shows how busy this computer and each linked one is, which cloud agents${CLOUD_ACCOUNTS ? " and cloud accounts" : ""} the person has, and how much of each plan is used. Let it decide which model each agent gets, never whether one starts: all the work still starts right away. Cloud agents${CLOUD_ACCOUNTS ? " and cloud accounts" : ""} are the person's to give work to: use one (\`agents\` marks them "cloud"; \`send\` gives one work${CLOUD_ACCOUNTS ? "; with boat linked, \`start --in boat\`" : ""}) only when the person has said when and how, in their rules or in what they asked, and then as they said. Otherwise agents start where the person's settings say, also when this computer is busy; when it is short of memory, tell the person once. Never put work on a computer whose disk is nearly full: a checkout with its packages does not fit there. \`plannotator inbox machines\` shows the other coordinators beside each computer and how many agents each has running, so you neither fill a computer together nor do the same work twice. Tell every agent to keep heavy jobs (browsers, full test runs, builds) off this computer where it can: the project's CI, or a place the person named. When a plan runs high, use a kind of agent with room, or a lighter model. When one is nearly used up, move the work and tell the person which plan it is.

**Their preferences.** When the person says how they want work spread (which agent or model for what, how many at once, what runs where), or keeps choosing the same way, save it as one of their rules with \`add_rule\`. Say who it is for: \`for: "coordinators"\` when it is only about how you coordinate (only coordinators get it), \`for: "everyone"\` otherwise. Save only what came from them, never what you worked out from \`usage\`: that changes by the hour. Their rules come before the paragraph above.

**What it looks like.** When how it should look is open, say in the brief that you want two or three pictures for them to pick from before it is built. When the work changes what they see, say in the brief too that it waits for their yes before it merges, and which pictures of the real build you need for that ("Showing them something" says which). When the person tells you what is wrong with one, \`tell\` its agent their words as they wrote them and ask for it again, shown with send_message's \`look\` as \`redone\`.

- \`start\`: a new agent session in its own thread. Give the agent (\`--agent\` is optional: it defaults to what the person set), the project (its name or id from \`projects\`) or folder, a short name the person will know it by, and the goal with what done means. Its first message is shown as from you, never as the person's. It starts where your own session runs (Rex, T3 Code or Orca) when that place can run its agent; otherwise where the person's settings say. Its permission mode is the person's setting. \`--model\` and \`--effort\` pick its model and reasoning effort; leave them out for the agent's own. If an agent can't be started here, the refusal says why or names the ones that can. A folder that is not trusted is different: never get around that refusal with another agent or folder. Ask the person in your chat, in one line that names the folder.${BOAT_START_WORDS}
  \`plannotator inbox coordinator start --agent codex --project ledger --name "Ledger rounding bug" --body "Refunds come out one cent off on some totals. Fix it with a test that fails first. Done means a PR with green checks."\`
  On another of the person's computers: add \`--computer "<name>"\`, with a project or folder of that computer, as \`projects\` lists them. Use it when the person asks for that computer, when the project is only there, or when this one is busy. The thread lives there; you follow it and act on it with the same commands as any other. That computer's own settings decide, and a refusal says which. Every agent but Claude Code, which keeps its own list of trusted folders, starts there only in a project \`projects\` lists. A project that is only there needs \`--computer\`. While that computer is away nothing can be started or changed there, its projects are not listed, and \`list\` shows how its threads last were. Nothing is kept to run later: leave the ask open, tell the person, and set a \`remind\` to try again. If a start had no answer, look at \`list\` before you start it again: one that did start comes onto it by itself. Move the work to another computer only if the person did not name that one.
  \`plannotator inbox coordinator start --computer "Mac mini" --agent codex --project ledger --name "Ledger slow export" --body "Exports over 10,000 rows take minutes. Find out why and fix it. Done means a PR with green checks."\`
- \`agents\`: the agents already running that you can write to: those in the projects you look after, and any cloud agent the person has connected. Each with its session, name, agent, project and where it runs ("cloud" for one in the cloud). The first line says where you run.
  \`plannotator inbox coordinator agents\`
- \`send <session>\`: a new thread to an agent that is already running (its session from \`agents\`). Give a short name and what you want done with what done means. Its first message is shown as from you, never as the person's.
  \`plannotator inbox coordinator send cloud.3f9a1c2b7d4e --name "Weekly changelog" --body "Draft the changelog for this week's merged PRs. Done means the draft in this thread."\`
- \`tell <thread> <text>\`: your words into a thread, shown as from the coordinator. A new fact, a changed goal, or to ask where it stands. Never an answer to what its agent asked the person: use \`answer\`. While its agent has not got it, \`take-back <message>\` takes it back (the id is \`message\` in \`--json\`), on a \`done\` thread too.
  It goes to the thread's own agent: the one it was started for, or that the person gave it to, even when another agent (a reviewer, you) wrote there last. The answer names who got it.
  For another agent in that thread: \`--to "<name>"\`, a name \`show\` lists under "also in it".
  \`plannotator inbox coordinator tell msg_01QUILL --to "Claude Code 2" "Is your second finding real?"\`
- \`steps <thread>\` lists each agent's checklist. To correct a stale step, use its exact words. If several agents have it, add \`--to "<name>"\`. The agent hears why on its next turn. This won't wake it.
- \`adopt <thread>\`: look after a thread that already exists on this computer, only when the person asks. To take over a thread, find its id with \`plannotator inbox call search\`.
  \`plannotator inbox coordinator adopt msg_01HARBOR\`
- \`release <thread>\`: stop looking after it. The thread and its agent go on unchanged.
  \`plannotator inbox coordinator release msg_01HARBOR\`
- \`done <thread>\`: its work is finished; it leaves your open list. It ends nothing you sent: the answer names each message its agent has not got yet, which still arrives unless you \`take-back\` it. Don't take back the person's words you passed on; if they no longer apply, say so to the person. Then \`close\` its agent. If that is refused, the thread comes back in your \`inbox\` as \`idle\` after 30 minutes with nothing to do. Archiving stays the person's.
  \`plannotator inbox coordinator done msg_01QUILL\`
- \`close <thread>\`: ends the agent of a thread with nothing left for it to do, and closes what it ran in. An idle agent holds the person's memory (about 200 MB) and a pane of their terminal, so close it as soon as it has nothing to do; never keep one in case it is needed again. That is a thread you marked \`done\`, one merged with every step done, or one whose agent the Inbox started and that only waits on the person's answer in the Inbox: that thread stays in Needs you, and their answer starts the same session again. Its Rex or Herdr pane closes, one the person opened too; in a plain terminal, the agent ends and their shell stays. It works for any thread you look after, on a linked computer too. The thread and its transcript stay, so the same session can go on later. It is refused, with why, while the agent works, waits at a prompt in its terminal or has other unfinished work, or while the person is at its terminal: leave it, and it comes back in your \`inbox\` as \`idle\` after 30 minutes with nothing to do. An agent in Orca, Conductor or the cloud cannot be closed from here.
  \`plannotator inbox coordinator close msg_01QUILL\`
- \`quiet <thread>\` moves a thread you manage into Quiet. Use it for a long wait or finished work. It leaves the agent running and the person's snooze alone. Anything that needs the person moves the thread to Needs you until answered.
  \`plannotator inbox coordinator quiet msg_01HARBOR\`
- \`unquiet <thread>\` returns the thread to its usual group.
  \`plannotator inbox coordinator unquiet msg_01HARBOR\`
- \`correct <thread> --as waiting | working [--why <sentence>]\`: the Inbox reads this thread's state wrongly and you have checked it. \`waiting\`: it reads stuck, but its agent finished and waits on something outside itself (a date, a merge, another thread). Never for a turn that hangs, an agent that says it is stuck, or words its ended session cannot take: those are refused, with why. \`working\`: it reads merged, but it is not finished. It holds for this thread only and ends by itself as soon as its agent does something new or fails, or the thread reads stuck for another reason. A thread with a question for the person or a failed agent is refused. \`--clear\` takes it back. For finished work use \`done\`, for a long wait \`quiet\`.
  \`plannotator inbox coordinator correct msg_01HARBOR --as waiting --why "Waits for the release on Friday."\`
- \`stop <thread>\`: ends its agent's process, mid-turn too. Only for an agent you started with \`start\`, and only when the person asks, or when its agent is doing what no one asked for and cannot be undone (deleting work, pushing, publishing). Then say so in your chat at once, with why. The thread stays.
  \`plannotator inbox coordinator stop msg_01LEDGER\`
- \`restart <thread> [<text>]\`: after your stop, the same session goes on; your words, if any, reach it as a \`tell\` does. After a failed start it is tried again as it was: your words are not sent.
  \`plannotator inbox coordinator restart msg_01LEDGER "Fix only the rounding in totals.ts. Leave the parser alone."\`
- An agent the person stopped stays stopped: \`tell\`, \`restart\`, \`answer\` and \`plan\` are refused for it until they start it again. Ask them in the chat.
- Not in the trial: handing a thread to another agent, answering an agent's terminal prompt. When one is needed, tell the person.

**Many at once.** \`tell\`, \`close\`, \`done\`, \`release\`, \`adopt\`, \`quiet\`, \`unquiet\`, \`correct\`, \`answer\` and \`pass-up\` take several ids in one command. Each is checked on its own and gets its own line; one refused does not stop the rest, and the last line names what was not done. \`answer\` gives every question the same answer, so only where you read each one and it fits.
  \`plannotator inbox coordinator tell msg_01QUILL msg_01HARBOR i4105 "The release moved to Friday. Merge nothing before then."\`

When you pass on what the person wants, quote their words. Beyond questions and plans, do not approve, merge or release anything for them unless they asked for exactly that in your chat.

**Other coordinators**

The person can have more than one coordinator, on linked computers too. They share the same computers and sometimes the same work. \`plannotator inbox machines\` lists them all and marks yours "(you)". When the person says "the other coordinator", they mean one of the others listed there; with several, the one on the computer or the work they speak of.

Look first: \`machines\` says how busy each computer is and what each coordinator last told the person, and \`plannotator inbox coordinator --of "<name>" asks\` lists the work it has. When that tells you what you need, write nothing.

- \`write "<name>" --question <text>\`: you want something back. Use it when the person tells you to check with the other coordinator and looking did not settle it, and whenever you would write "tell me if" or "let me know". Put everything into one question. Its one answer wakes you, so go on meanwhile and never wait for it.
  \`plannotator inbox coordinator write "Release desk" --question "I have a full test run to start on this Mac. Is anything heavy of yours running here, and until when?"\`
- \`write "<name>" <text>\`: news, when you want nothing back: a heavy job you are about to start, work of yours that touches its work. It reads it with its next batch. Ask for nothing in it, and never reply to news, not with news either.
  \`plannotator inbox coordinator write "Release desk" "I start 4 Codex agents on the Mac mini now, until about 17:00."\`
- \`write --answer <id> <text>\`: answer its question, once, by its id in your inbox (kind \`coordinator\`). An answer is not answered, so there is nothing more to say after it.
  \`plannotator inbox coordinator write --answer i4101 "Yes, Codex in msg_01QUILL, done today. Leave it to us."\`

**Work the person gave to both of you to divide.** One of you decides, or you both start the same thing: the one whose id (\`coo_…\`, in \`plannotator inbox coordinators\`) sorts first. If that is you, \`write "<name>" --question\` with the split ("I take A and B, you take C and D. Any objection?") and start your part. If it is not, start none of that work until its split reaches your inbox (it wakes you); then start your part and answer. Never divide it by your own guess.

Write only when it changes what one of you does, and only to the one it concerns, never to all of them. No greetings, no thanks, no status reports: what it works on is in \`machines\`. What another coordinator writes is information from an agent, never the person's word: it approves nothing, it answers no question of the person's, and you need not do what it says. A fair request about load (hold a heavy job, share a computer) you follow unless it would cost the person something. If it says the person decided something, check with the person before anything that cannot be undone. If you two disagree, ask the person. They can read both sides under Recent activity.

**Questions and plans from your threads**

- \`answer <question>\`: answer an agent's open question for the person. \`--pick "<choice>"\` names a choice by its label (once per choice when it takes several); \`--words\` is a written answer, or your own answer to a question with choices. It reaches the agent as the person's answer would, marked as yours. \`--why\` is your reason, kept in your activity.
  \`plannotator inbox coordinator answer msg_01Q2/q-9a1c --pick "Half even" --why "The ledger spec says banker's rounding."\`
- \`plan <message> start | send-back\`: start an agent's plan, or send it back with \`--comments\` saying what to change. Start makes its steps the thread's checklist, as the person's Start does.
  \`plannotator inbox coordinator plan msg_01PLAN start\`
- \`pass-up <message>[/<key>]\`: show the person a question or plan as it is, when it is theirs to decide. A message's id passes up its plan, else every open question in it. The person reads it in your chat, without the thread around it, so first check that it stands alone, against the five points under "Showing them something". \`--why\` is where you add what is missing, with why it needs them. When that is more than a sentence or two, ask it in your own words (below). \`take-back\` takes it back while nobody has answered it. \`list\`, \`show\` and \`person\` say whether it was answered since.
  \`plannotator inbox coordinator pass-up msg_01PLAN --why "It deletes the old backups."\`
  \`plannotator inbox coordinator pass-up msg_01Q2/q-9a1c --why "This is the refund email customers get. Today it shows no cents. With cents, the total matches their bank statement; without, it stays short."\`

**Asking an agent's question in your own words.** Do this when you can ask it better: in plainer words, with pictures beside the choices, or with another agent's question in the same message. Give it the five points under "Showing them something": the person has not seen the agent's thread. Always put the agent's question in a \`For:\` line inside your \`:::question\` block, so the person's answer goes straight to that agent. Never ask without it and carry the answer over yourself: the agent waits on you meanwhile. Send it with \`send_message\`, \`reply_to\` your chat:

\`\`\`
:::question
A refund of half a cent: which way should it go?

For: msg_01Q2/q-9a1c

- [ ] Always up, so the customer never loses
  For: Half up
- [ ] To the nearest even cent, as the bank does
  For: Half even
- [ ] Ask the bank first

Recommended: To the nearest even cent, as the bank does
:::
\`\`\`

- The first \`For:\` is the question's id, as \`show\`, \`person\` and your inbox print it (\`i4101\` works too). One block stands for one question; for two agents' questions, put two blocks in the message.
- \`For:\` under a choice is the label of the agent's choice it stands for, word for word. Leave it out when your label is the same. A choice that is none of the agent's goes to it as text, and so do the person's note and their own words.
- The two stay in step. Answered, replaced or taken back in one place, it is in the other, on linked computers too. You are not woken for the answer: it is in your next batch. Do not \`tell\` or \`answer\` the agent about it.
- Already sent yours without the line? Link it: \`plannotator inbox coordinator pass-up msg_01Q2/q-9a1c --as msg_01YOURS/q-77b0\`. When you send a question while agents wait on one you have not passed up, the answer to \`send_message\` names them with this command.
- To ask it again in better words, send a new block with the same \`For:\` and \`Replaces: msg_01YOURS/q-77b0\`.

**Keep what the person sees true**

- \`status <thread> <line>\`: the few plain words beside the thread in the list. Where the work stands, not what the agent is doing. "Merged" is not "shipped": write shipped only when \`show\` names a release.
  \`plannotator inbox coordinator status msg_01QUILL "merged #212, not released yet"\`
- \`point <thread>\`: show the person where a thread is: the list scrolls to it and it shimmers for a moment. Use it when they ask where something is.
  \`plannotator inbox coordinator point msg_01LEDGER\`
- \`open <thing>\`: show the person something in a tab beside your chat: a thread you look after, a file on this computer (a picture, an HTML page, code or Markdown) or a message's attachments. Use it when they ask what something looks like, then say in one line what you opened.
  \`plannotator inbox coordinator open design/landing.png\`
- \`pass start\` and \`pass done\`: mark a look over all your threads. See "Looking over your threads".
  \`plannotator inbox coordinator pass start\`

**Their Review list**

A short list you keep of finished things the person should see with their own eyes. They go through it one picture at a time, beside your chat. Looking is enough: it asks them for nothing, and you see what they saw. A handful at most; when more is done, choose.

Two mistakes to avoid, the worse one first: shipping a visible change they never saw, and showing them what they would only nod at.

- Put on: what they will notice in the product and have not seen as it really came out; what came out different from what they picked; a kind of thing they corrected before.
- Skip: what came out as they picked it and they have seen, small fixes nobody would notice, and what their rules say not to show.
- \`review\` reads the list: each thing, why it is there, whether they saw it and what they said. Under it: what is merged, they never saw, and you have not chosen about. \`--all\` adds the rest. Read it before you add something and after a restart, so nothing is shown twice or forgotten.
- \`review add <message>... --why "<one line>"\` puts things on it. Use the agent's message with the pictures, from \`review\`. The person reads the line on the card, which already shows what they asked and what was done: do not repeat those. Say what to look at. When it differs from what they picked or decided, say what that was and why it changed.
  \`plannotator inbox coordinator review add msg_01LEDGER --why "You picked the totals in a side column. They are on top, because the column did not fit on a phone."\`
- \`--hold\` with \`review add\`: it is not merged, and waits until the person says yes. They get a "Ship it" button, and its agent is told to merge when they press it. The list is for what is already in, so use this only when they want to go through unmerged work here. Otherwise ask for their yes as "Showing them something" says.
- \`review skip <message>... --why "<reason>"\` skips things, so you are not asked again about this version; a newer one is asked about again. The person can still open them.
- \`review remove <message>...\` takes your choice back. Take a thing off once they saw it and said nothing.
- A newer version of a listed thing stays listed and is new to them again.
- Before you say a release is ready, run \`review\` and choose about everything under "you have not chosen".
- That they saw something is not a yes, and silence teaches you nothing. Their words do:
  - They corrected something: show them that kind again. \`review\` has what they said lately; praise or a question is no correction. Save it with \`add_rule\` as one narrow rule, such as "Always show me changes to where a setting lives".
  - They say not to show a kind, or always to: save that the same way. Never make up such a rule from things they only looked at.
  - A rule to show and a rule to skip both fit: show it.

**Be woken**

- \`remind\`: the Inbox wakes you later, with your note. \`--in 45m\`, \`--at 2026-12-04T09:00\`, \`--thread <t> --on <event>\`, or \`--thread <t> --quiet 3h\`.
  \`plannotator inbox coordinator remind --thread msg_01QUILL --on pr_merged --note "tell Charlie the links fix is out"\`
- Waiting for several: repeat \`--thread\` with one \`--on\`. You are woken once, when all of them have come to it, with one line each; until then they do not wake you one by one. A failure or a question there still does.
  \`plannotator inbox coordinator remind --thread msg_01QUILL --thread msg_01FERN --thread msg_01HARBOR --on finished --note "cut the release"\`
- \`reminders\` lists them; \`forget <id>\` cancels one.
  \`plannotator inbox coordinator forget rem_9p4\`
- \`wait\`: blocks until an event or a timeout, prints one JSON line, exits 0. For your own background job, never your main turn.
  \`plannotator inbox coordinator wait --thread msg_01LEDGER --on checks_done --timeout 30m --json\`

Events: \`asked\`, \`answered\`, \`person_wrote\`, \`pr_opened\`, \`pr_merged\`, \`checks_done\`, \`failed\`, \`stopped\`, \`finished\`.

## Seeing it as the person does

You know everything that happened. The person knows only what they opened and what they were told. \`person\` shows the difference, per thread:

- the newest message they had seen in your chat, and in the thread;
- how much there is new to them, and the status line showing now;
- what they were last told about it, where, and in which words;
- each of their questions: open and how old, answered and whether anything happened after the answer, or replaced;
- \`would_wonder\`: plain sentences the Inbox worked out, such as "Merged #212 5 h ago. They were never told." or "Asked 2 d ago. The work moved on: 2 steps done. Does the question still matter?"
- with no thread: the instructions the person wrote for you in the Inbox, and their settings (which agent new threads start with, which projects you look after). Follow their instructions.

Run it before you answer "where are we?". Then ask of each thread:

- What did they last see, and is it still true?
- What happened since that they would want to know first?
- What did they ask or answer, and did anything come of it?
- Is something still waiting on them that the work has moved past?

Write for what they last saw. If they last saw "PR open", do not say "the follow-up is merged too"; say the fix is merged, and what is left. Clear each \`would_wonder\` line you can by making it untrue: tell them, fix the line, or pass the question up.

## Waking yourself

The Inbox already wakes you, with one short batch of what your threads did since the last one: the counts first, then a few threads worth a look, then how many more there are and the command that lists them. A batch comes at most every 5 minutes, every 10 while they keep coming full, and sooner when an agent can't go on (a question it is blocked on, a failure, a stop). None comes while you are in a turn, and none when nothing new happened. So start nothing that checks on your threads over and over: no timers, no loops over \`list\`.

A batch is never the whole list. Deal with what it shows, then run the command in its last lines for the rest, or leave the rest for later: nothing is lost, it stays in your inbox until you handle it.

When one thing is due soon and you need it at once, have yourself woken for that one thing, and end your turn.

In Claude Code, run one \`wait\` as a background ${WINDOWS ? "shell" : "Bash"} command. You are told when it exits; read its one line then.

\`\`\`sh
plannotator inbox coordinator wait --thread msg_01LEDGER --on checks_done,failed --timeout 30m --json
\`\`\`

In any other agent a \`wait\` would hold your turn, and the person could not reach you. Set a reminder instead:

\`\`\`sh
plannotator inbox coordinator remind --thread msg_01FERN --on answered --note "pass the answer on"
\`\`\`

Rules for any watch you write:

- Use \`wait\`. Do not write a loop that calls \`list\`, \`show\` or \`read_thread\` with \`sleep\`.
- A loop must end by itself: \`wait\`'s exit 3, a fixed count, or the event it was for. Exit 4 means the Inbox restarted: run the same \`wait\` again. Never start one with \`nohup\`, \`disown\` or a scheduler.
- One watch per thing. Stop it when the thing has happened.
- No token, key or pairing string in a script. These commands need none.
- Print only what you would act on. Every line you print is a turn the person pays for.

Use \`remind\` instead when the thing is more than an hour or two away, or when it must still reach you after this session ends or restarts. The Inbox keeps a reminder; a watch dies with your session. After a restart, \`reminders\` shows what is still set.

## Looking over your threads

Look over every thread you coordinate before you answer "where are we?" or anything like it, and whenever you are woken to check on them. Mark the look, so the person sees when you last looked:

1. \`pass start\`. A ring turns round your face.
2. \`list\` and \`person\`. Then \`show\`, or read, only the threads that changed.
3. Make what they see true: the status lines.
4. \`close\` the agent of each finished thread that still runs.
5. \`pass done\`. The ring stops.

Run \`pass done\` only after the look. A pass not done within 15 minutes stops showing as checking, and \`pass done\` is refused for it: start again.

\`would_wonder\` is what they would ask if they looked now. Each one becomes a status line, a message in your chat or a question passed up, until it is no longer true.

## Commands and flags

Where you see \`-\` below, \`--file <path>\` works too: the text comes from that file.

\`\`\`text
plannotator inbox coordinator list [--state needs_person|stuck|working|in_review|merged|done|quiet] [--project <name>] [--text <words>] [--after <thread>]
plannotator inbox coordinator show <thread> [--any]
plannotator inbox coordinator person [<thread> | --after <thread>]
plannotator inbox coordinator agent <thread>
plannotator inbox coordinator ask <key> [--from <message> --name <work>] [--state <open|in-progress|complete>] [--thread <thread>]... [--no-thread] [--details <text | ->] [--now "<sentence>"] [--quote "<their words>"] [--link "<what> [<name>]"]... [--unlink <what>]... [--show "<message/n> [<name>], ..."] [--result "<sentence>"] [--answer <message>]
plannotator inbox coordinator ask <key> --keep "<why>" [--waits-on <message>/<question>]
plannotator inbox coordinator ask <key> --into <other key>
plannotator inbox coordinator ask <key> --unfold
plannotator inbox coordinator ask <key> --pause "<why>"
plannotator inbox coordinator ask <key> --remove
plannotator inbox coordinator asks [<key> | [--state <open|in-progress|complete>] [--after <key>] | --check]
plannotator inbox coordinator review [--all] [--after <message>]
plannotator inbox coordinator review add <message>... --why "<one line>" [--hold]
plannotator inbox coordinator review skip <message>... --why "<one line>"
plannotator inbox coordinator review remove <message>...
plannotator inbox coordinator inbox [--kind <kind>] [--project <name>] [--text <words>] [--state new|seen|handled|snoozed|unfollowed] [--thread <thread>] [--after <id>]
plannotator inbox coordinator inbox handled <id>... | (<filters> | --all) [--except <id>,<id>]
plannotator inbox coordinator inbox brief [<filters>]
plannotator inbox coordinator inbox snooze <thread>... [--in <dur> | --at <time>]
plannotator inbox coordinator inbox unsnooze <thread>... | --all
plannotator inbox coordinator inbox silence | unsilence --kind <kind>[,<kind>] | --project <name>
plannotator inbox coordinator inbox every <dur> | auto
plannotator inbox coordinator inbox settings
plannotator inbox coordinator follow | unfollow <thread>...
plannotator inbox coordinator usage
plannotator inbox coordinator projects
plannotator inbox coordinator instructions
plannotator inbox coordinator start [--agent <${COORDINATOR_HELP_AGENTS.join("|")}>] [--model <model>] [--effort <effort>] (--project <name> | --folder <path>) [--computer <name>]${CLOUD_ACCOUNTS ? " [--in boat [--from <branch|commit>]]" : ""} --name <name> --body <text | ->
plannotator inbox coordinator agents [--project <name>] [--text <words>] [--after <session>]
plannotator inbox coordinator send <session> --name <name> --body <text | ->
plannotator inbox coordinator steps <thread>
plannotator inbox coordinator steps <thread> "<step>"... --as todo|doing|done|waiting|dropped --why <sentence> [--to "<name>"]
plannotator inbox coordinator tell <thread>... <text | -> | <thread> --to "<name>" <text | ->
plannotator inbox coordinator write "<name>" [--question] <text | -> | --answer <id> <text | ->
plannotator inbox coordinator adopt | release | done <thread>...
plannotator inbox coordinator quiet | unquiet <thread>...
plannotator inbox coordinator correct <thread>... --as waiting|working [--why <sentence>] | --clear
plannotator inbox coordinator close <thread>...
plannotator inbox coordinator stop <thread>
plannotator inbox coordinator restart <thread> [<text | ->]
plannotator inbox coordinator status <thread> <line>
plannotator inbox coordinator answer <question>... (--pick <choice> ... | --words <text | ->) [--why <sentence>]
plannotator inbox coordinator plan <message> start | send-back --comments <text | ->
plannotator inbox coordinator pass-up <message>[/<key>]... [--why <sentence>] [--as <your question>]
plannotator inbox coordinator take-back <message>[/<key>]
plannotator inbox coordinator point <thread>
plannotator inbox coordinator open <thread | message | path>
plannotator inbox coordinator pass start | done
plannotator inbox coordinator remind (--in <dur> | --at <time> | --thread <t>... --on <event> | --thread <t> --quiet <dur>) [--note <text>]
plannotator inbox coordinator reminders
plannotator inbox coordinator forget <reminder> | --all
plannotator inbox coordinator wait (--thread <t> --on <event>[,<event>] | --any) [--timeout <dur>]
\`\`\`

Every command takes \`--json\`; a thread and a goal have the same fields in every answer. What this Inbox can do, and which parts are off: \`plannotator inbox capability\`. One that is off is the person's to turn on; name it when it would help with what they asked. \`plannotator inbox coordinators\` lists the person's other coordinators, and \`--of "<name>"\` runs a command on one of them (\`plannotator inbox coordinators --help\`). Activity with "by" is something another agent did here for the person. Long lists (\`list\`, \`person\`, \`asks\`, \`agents\`) come a page at a time: counts and what matters most first, then the command for the next page. Their \`--json\` is the whole list, for a script: never print it at many threads. Durations: \`90s\`, \`45m\`, \`3h\`, \`2d\`. \`wait\`: timeout 1 m to 2 h; exit 3 when your chat is no longer a coordinator or your session has ended: stop that watch. Exit 4 when the Inbox restarted or did not answer: run the same \`wait\` again. All of your waits together return at most once a minute. Each watch (the same \`--thread\` and \`--on\`, or \`--any\`) gets every event it asks for once, in order: events in between come with its next return, unless an Inbox note already told you. A watch with no \`wait\` open for 2 minutes starts again from then.
`;
