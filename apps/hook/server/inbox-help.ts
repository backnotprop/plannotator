/**
 * `plannotator inbox --help`: the Plannotator Inbox guide for agents.
 *
 * One markdown document an agent with no skill installed can read once and
 * then use the Inbox well. Every fact that can drift comes from the code it
 * describes, never a copy:
 *
 *   - the MCP tool names: INBOX_MCP_TOOLS (packages/server/inbox-mcp.ts), and
 *     TOOL_GUIDE is typed by it, so a tool added there fails to compile here;
 *     inbox-help.test.ts also checks every argument named here against the
 *     schemas a real Inbox serves;
 *   - the question syntax: QUESTION_AUTHORING_GUIDE, verbatim;
 *   - the list's section names: INBOX_SECTIONS;
 *   - the agent tool's name, filled arguments and per-host defaults:
 *     INBOX_TOOL_NAME, INBOX_FILLED_ARGUMENTS, INBOX_TOOL_DEFAULTS;
 *   - the per-harness MCP setup: HARNESSES / harnessPanel
 *     (packages/inbox/harnesses.ts, the window's own "Connect an agent");
 *   - the commands and flags: INBOX_COMMAND_USAGE (cli.ts).
 *
 * Pure: the caller passes the command that runs this CLI, the data dir and
 * the platform.
 */

import { CLAUDE_CODE_MOD_MIN_VERSION, INBOX_ROWS_HELP_SECTION } from "@plannotator/core/inbox-types";
import { INBOX_CARD_ACTION_ON, INBOX_CARD_INITIATIVE_FIELD, INBOX_CARD_INITIATIVE_RULE, INBOX_CODEX_QUEUE_MIN_VERSION, INBOX_QWEN_WAKE_MIN_VERSION, INBOX_SECTIONS, INBOX_THREAD_NAME_MAX, inboxToolCostText, type InboxSectionId } from "@plannotator/core/inbox-types";
import { QUESTION_AUTHORING_GUIDE } from "@plannotator/core/question-block";
import { INBOX_SET_ASIDE_HEADING, inboxStillOpenRevise } from "@plannotator/core/inbox-questions";
import { INBOX_SNOOZE_MAX_DAYS } from "@plannotator/core/inbox-snooze";
import { SHIP_HELP_LINE, SHIP_IT_HELP_LINE } from "@plannotator/core/inbox-pull-handoff";
import { INBOX_ACTION_EXAMPLE, INBOX_ACTION_GUIDE, INBOX_ACTIONS_HEADING, INBOX_PLAN_HELP } from "@plannotator/core/inbox-actions";
import { INBOX_RUN_EXAMPLE, INBOX_RUN_GUIDE, INBOX_RUN_REPORT_HEADING, INBOX_SECRET_EXAMPLE } from "@plannotator/core/inbox-run-guide";
import { HARNESSES, harnessPanel, shellLine, type ConnectContext, type Harness } from "@plannotator/inbox/harnesses";
import { HERMES_PLUGIN_INSTALL, HERMES_WAKE_GRANT_LINE } from "@plannotator/core/inbox-hermes";
import { join } from "node:path";
import { INBOX_CONTRACT_EXAMPLE, INBOX_MCP_TOOLS, INBOX_TRADEOFFS_EXAMPLE, inboxServedTools } from "@plannotator/server/inbox-mcp";
import { INBOX_BODY_CUT_BYTES, INBOX_HEADER_CHOICES_CHARS, INBOX_HEADER_PROMPT_CHARS, INBOX_LINE_MAX_CHARS, INBOX_THREAD_LINES, INBOX_THREAD_WINDOW, INBOX_UNREAD_LINES, sizeText } from "@plannotator/server/inbox-mcp-read";
import { INBOX_AGENT_SEARCH_LIMIT } from "@plannotator/server/inbox-mcp-search";
import { INBOX_TOOL_DEFAULTS, INBOX_TOOL_HOSTS, INBOX_TOOL_OMP_DEFAULT } from "@plannotator/shared/config";
import { inboxAgentWords, INBOX_PULLS_FIELD_DESCRIPTION, INBOX_SETUP_COMMAND, INBOX_STEPS_LEAD, INBOX_STEPS_START_WAKE_LINE, type InboxAgentWords } from "@plannotator/shared/inbox/connection";
import { INBOX_REVIEW_FIELD_DESCRIPTION, INBOX_WALKTHROUGH_FIELD_DESCRIPTION } from "@plannotator/core/inbox-review";
import { INBOX_BRANCH_FIELD_DESCRIPTION } from "@plannotator/core/inbox-branch-reports";
import { INBOX_CAPABILITY_AGENT_IDS } from "@plannotator/core/inbox-types";
import { INBOX_HELP_TOPICS_LINES } from "./inbox-help-before-after";
import { INBOX_ADD_RULE_DESCRIPTION } from "@plannotator/shared/inbox/dont-ask";
import { INBOX_APPROVAL_FIELD_DESCRIPTION, INBOX_LOOK_DESCRIPTION, INBOX_LOOK_NAME_DESCRIPTION, INBOX_DETAILS_RULE, INBOX_EARLIER_DECISION_RULE, INBOX_GOAL_ASSUMES_RULE, INBOX_SHOWS_CLAUSE, INBOX_ATTACHMENTS_PICTURES_LINE, INBOX_ANSWERS_WAKE_LINE, INBOX_ASK_RECOGNISE_RULE, INBOX_PROACTIVE_RULE, INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE, INBOX_CHANGE_RULE, INBOX_DELEGATED_OPTIONS_RULE, INBOX_FILLED_ARGUMENTS, inboxFollowThroughRule,INBOX_PICTURES_RULE, INBOX_PROTOTYPE_TRY_RULE, INBOX_REF_LINK_RULE, INBOX_REPLY_TO_CHECK, INBOX_REREAD_RULE, INBOX_SEARCH_FIRST_RULE, INBOX_SHOWING_RULE, INBOX_SUBAGENT_RULE, INBOX_TAGGED_INSTRUCTION, INBOX_MOVED_TO_FIELD_DESCRIPTION, INBOX_MOVED_TO_RULE, INBOX_THREAD_NEW_ISSUE_RULE, INBOX_THREAD_RULE, INBOX_TOOL_NAME, inboxReaskInstruction } from "@plannotator/shared/inbox/connection";
import { INBOX_CALL_ACTIONS, INBOX_COMMAND_USAGE } from "./cli";
import { createAgentEnvironment, displayPath, type AgentEnvironment } from "@plannotator/server/inbox-agents";
import { noteTarget } from "@plannotator/server/inbox-agent-notes";
import { INBOX_PRIORITY_COMMAND_LINE, INBOX_PRIORITY_ITEM_DESCRIPTION, INBOX_PRIORITY_LIST_DESCRIPTION } from "@plannotator/shared/inbox/priority";
import { INBOX_COORDINATORS_HELP_SECTION } from "./inbox-coordinators-help";
import { inboxJoinHelpSection } from "./inbox-join-command";
import { INBOX_SWARM_HELP_SECTION } from "./inbox-swarm-command";
import { commandTree } from "./inbox-cli/help";
import { INBOX_AGENT_LABELS, INBOX_NOTE_AGENT_IDS, INBOX_NOTE_AUTO_AGENT_IDS } from "@plannotator/core/inbox-types";

export type InboxMcpToolName = (typeof INBOX_MCP_TOOLS)[number];

export interface InboxToolGuide {
  /** Arguments worth naming (the filled ones are covered once, above the tools). */
  args: readonly string[];
  lines: readonly string[];
}

/** The "Before and after" section's example (approval "before-after"): one place, a Before as quoted lines, two versions and a choice that keeps today's words. */
export const INBOX_BEFORE_AFTER_EXAMPLE = [
  ":::question",
  "New words for the line above a file that changed after it was sent?",
  "",
  "Where: The line above a file you open from a thread, shown when the file changed on disk after the agent sent it.",
  "Shows: ![A file opened from a thread, the line circled](/tmp/file-line.png)",
  "Before: Changed since Claude Code sent it. [Open the version it sent](#)",
  "Source: packages/inbox/components/FileLine.tsx:88",
  "",
  "- [ ] Say when",
  "    After: Changed since Claude Code sent it at 5:40 PM. [Open the version it sent](#)",
  "- [ ] Say edited",
  "    After: Edited since Claude Code sent it. [Open the version it sent](#)",
  "- [ ] Leave it",
  "",
  "Recommended: Say when",
  "Why: the time says how stale the sent version is.",
  ":::",
].join("\n");

/** The `http://127.0.0.1:<port>/mcp` address with the port left open: it changes. */
export const INBOX_HELP_MCP_URL = "http://127.0.0.1:<port>/mcp";

/**
 * The guide's example of the Inbox-only lines, as a whole block.
 * inbox-help.test.ts parses it with the store's own parser.
 */
export const INBOX_QUESTION_EXAMPLE = [
  ":::question",
  "Which queue should failed webhook deliveries retry on?",
  "",
  "Retries now share the jobs queue, so one slow customer endpoint delays every other job. [The load test](load-test.html) shows the delay. A separate queue keeps that delay to retries.",
  "",
  "Stopped: the retry worker cannot start until this is settled",
  "",
  "Holds up: webhook-retries; delivery-dashboard",
  "",
  "- [ ] The existing jobs queue - no new infrastructure",
  "- [ ] A dedicated retries queue - isolates slow retries",
  "",
  "Recommended: A dedicated retries queue",
  ":::",
].join("\n");

/**
 * The guide's example of a question that replaces an earlier one (a
 * `Replaces:` line). inbox-help.test.ts parses it with the store's own
 * parser; the id is a well-formed placeholder.
 */
export const INBOX_REPLACES_EXAMPLE = [
  ":::question",
  "Replaces: msg_01M4H6G73M9H3Z32T859E72DPY/q-4f7db09f",
  "How many times should the jobs queue retry a webhook before it gives up?",
  "",
  "You moved retries into the jobs queue, so the earlier question about the retry worker no longer fits.",
  "",
  "- [ ] 3 times over 10 minutes",
  "- [ ] Once, then the dead-letter queue",
  ":::",
].join("\n");

/**
 * Code files the guide names as attachable. inbox-help.test.ts checks each
 * one against the Inbox's own name rule and kind.
 */
export const INBOX_HELP_CODE_EXAMPLES = ["run.sh", "build.mjs", "app.ts", "main.py", "View.swift", "Makefile"] as const;

const PRIORITY_HELP_LINE = `- \`priority\`: ${INBOX_PRIORITY_ITEM_DESCRIPTION} ${INBOX_PRIORITY_COMMAND_LINE}`;

/** One block per MCP tool, in INBOX_MCP_TOOLS order. */
export const TOOL_GUIDE: Record<InboxMcpToolName, InboxToolGuide> = {
  send_message: {
    args: ["body", "subject", "thread", "reply_to", "supersedes", "reason", "done", "answered_in_reply", "attachments", "approval", "pulls", "priority", "key", "archive", "idempotency_key"],
    lines: [
      "Post a markdown message to the person. `body` is required; question blocks in it render as answerable cards (see \"Asking the reviewer questions\").",
      "- `subject`: used when the message starts a thread; one line of plain text (a line break or leaked tool-call text such as `</subject>` is refused with `validation_error`). Default: the first question's prompt, else the first line.",
      `- \`thread\`, \`reply_to\`: where it lands (see "Threads"). \`thread\` is a name: a message id there (\`msg_…\`) is refused with \`validation_error\`. To write in an existing thread, pass its id as \`reply_to\`; beside \`reply_to\`, leave \`thread\` out unless you are naming a thread the person started. ${INBOX_THREAD_NEW_ISSUE_RULE}`,
      "- Name a thread the person started: on your reply into it (`reply_to`), pass `thread` with a few words saying what it is about. The first name you give sets it, once; later ones are ignored. Only the session the thread is addressed to may name it (or, once the person sent it to another session, also the first agent that replied). Until then read_thread says `name_this_thread: true`, and a reply without a name says so in its result. The result's `named_thread` is the name set, or null while the thread stays unnamed. A name another open thread of the project already has is refused (`naming_refused: \"thread_name_taken\"`, an invalid one `\"invalid_thread_name\"`): pick another name and reply again with it.",
      "- `supersedes`: earlier questions of the thread this message lands in that no longer apply, so the person can no longer answer them: `\"<message id>/<key>\"` for one question (read_thread gives each question's `key`) or `\"<message id>\"` for every open question of that message. With exactly one question in this message, it replaces them; otherwise they read \"No longer applies\". To name the replacement exactly, write a `Replaces:` line in the new block instead (see \"Only in the Inbox\"). A question the person has picked on is not replaced by a plain id: the whole send is refused with `invalid_supersedes`, saying what they picked and that it may still be sent, so reply instead; only when your work changed the question so their pick no longer fits, use the `\"<message id>/<key>@<n>\"` the refusal gives. A pick on a replaced question is never sent. An id that names no question of the thread refuses the whole send with `invalid_supersedes: …`, which lists the thread's open questions. One that names a question no longer open is left as it is: the message is sent and the result says so. The result's `superseded` lists what it superseded. `reason`: a few words on why you took it back (one line); the person sees it on the closed card. Withdraw your own questions that are still open (read_thread state `open` or `picked`; a sent, skipped or closed one is left as it is, and the result says so) this way as the thread moves on, so they stop keeping the thread at the top of the person's list. " + INBOX_MOVED_TO_RULE,
      "- `done`: your own action items (`:::action` blocks, see \"Action items only the person can do\") in the thread this message lands in that you saw done yourself, e.g. the deployment you were watching is Ready: `\"<message id>/<key>\"` (the key starts with `a-`; read_thread gives it) or `\"<message id>\"` for every open action item of that message. The card then says you saw it done; nothing is sent to the person. An id that names no open action item of the thread refuses the whole send with `invalid_done: …`, which lists the thread's open action items. The result's `done` lists what it marked. Never mark done what you did not see happen.",
      "- `answered_in_reply`: your own open questions the person answered in their reply's words instead of on the card: `[{\"question\": \"<message id>/<key>\", \"quote\": \"<the exact part of their reply that answers it>\"}]`; give `\"quote\"` or `\"reply\"` (a message id) when more than one of their replies reached you since you asked. The card shows their words, never yours; they can reopen it, and a note tells you.",
      `- \`attachments\`: files to show the person beside your message, e.g. \`["docs/plan.md", "proto/admin.html", "/tmp/demo.mp4"]\`: absolute (anywhere you can read) or relative to \`project_path\`. ${INBOX_ATTACHMENTS_PICTURES_LINE} Any regular file, of any size. Markdown, plain text, config and data files, Mermaid and Graphviz sources and HTML open in Plannotator's viewers; images (PNG, JPEG, GIF, WebP, SVG, AVIF, BMP, ICO) show below the message; videos (MP4, MOV, WebM) play beside it, and the person comments at moments (each comment comes back with its time, \`At 1:42 (102.4 s of 7:41)\`, and the path of the paused frame, which you can read); source code, scripts (${INBOX_HELP_CODE_EXAMPLES.map(code).join(", ")} and the like) and any other text open as code with line comments (text over 16 MB is offered as a download); PDFs and every other file are offered as a download. The kind is read from the bytes, so an image, video or PDF needs no particular name. Folders and \`.env\` files are refused, and one refused file refuses the whole send. The Inbox keeps the version you sent and shows the file as it is now; the person's annotations, including comments on images and code lines, come back in their reply. Each attachment in the result has a \`kind\` (\`markdown\`, \`text\`, \`html\`, \`mermaid\`, \`graphviz\`, \`code\`, \`image\`, \`video\`, \`pdf\`, \`file\`); treat a kind you do not know as \`file\`.`,
      `- \`approval\`: ${INBOX_APPROVAL_FIELD_DESCRIPTION} A path not in \`attachments\` is added to it; a refused path refuses the send.`,
      `- \`pulls\`: ${INBOX_PULLS_FIELD_DESCRIPTION}`,
      PRIORITY_HELP_LINE,
      "- `idempotency_key`: any unique string. Sending again with the same key returns the first message instead of posting twice; the same key with another body, thread, `reply_to`, `supersedes`, `done` or `answered_in_reply` is refused.",
      `- ${INBOX_SHOWING_RULE}`,
      `- Pictures: ${INBOX_PICTURES_RULE}`,
      `- Before and after: ${INBOX_CHANGE_RULE}`,
      `- ${INBOX_DELEGATED_OPTIONS_RULE}`,
      "- Images in `body` (`![alt](path)`, `<img src=\"path\">`) show in the message from anywhere you can read: a path relative to `project_path`, or absolute (`/tmp/shot.png` works). PNG, JPEG, GIF, WebP, SVG, AVIF, BMP and ICO, up to 10 MB and 50 megapixels. Not shown: a dotenv-named file; anything in a hidden folder of a home folder (`~/.ssh`, `~/.config`, `~/.cache`) or of `/` (`/.x`) outside your project and the folder you send from, even when the project is the home folder itself (any other hidden folder shows, `.walkthrough/` or `../.ops/` say, as an attachment from it would); and web images (`https://…`, `//host/…`). The message is still sent, and the result's `images_not_shown` (`[{ ref, reason, not_yet? }]`, at most 10, with `images_not_shown_more` counting the rest, and a line in the text) names each image that will not show (`media_not_shown`, the same shape, each sound or video that will not play); copy it to a plain folder and link that path, or attach it with `attachments`. An image not written yet (`not_yet: true`) shows once the file exists. The person's own replies show images from the project only.",
      "- Fenced blocks in `body` that draw: a block fenced as `mermaid` or `dot` draws as a diagram, and one fenced as `html` draws as a live page in the message (a chart, an SVG drawing, a small mock). The page runs in a sandbox: its scripts run and it may load libraries, data, images and fonts over https, but it cannot reach the Inbox, the person's files or a path beside you (give images as https or data: URLs). Leave its background transparent so it sits in the message, and use the theme's variables: `var(--foreground)`, `var(--muted-foreground)`, `var(--border)`, `var(--chart-1)` to `var(--chart-5)`, `var(--font-sans)`. Let content set its height: do not use vh units or `height:100%` on html or body (the frame takes the page's height, so the page would grow without end). It shows up to 480 px tall, then Show more; the person can open it full screen or read its code. A block fenced as `svg` shows as an image.",
      `- Issue and PR refs in \`body\`: ${INBOX_REF_LINK_RULE}`,
      "- In `body`, name a thread as `[its name](#thread=msg_…)` using its `thread_id`. Paste its `url` alone on a line for a card.",
      `- ${INBOX_REREAD_RULE}`,
      "- Returns `message_id`, `thread_id`, `new_thread`, `cursor` and the thread's `url`, and `actions` (each action item's `key` and what to do) when the body has `:::action` blocks, and `attached_images_not_in_body` (with a line in the text) when a picture is attached that the body does not show: advice for your next message; the send went through.",
    ],
  },
  read_thread: {
    args: ["thread_id", "message_id", "limit", "expand", "before", "after", "format", "asked_by", "include_resolved"],
    lines: [
      `Read one thread (\`thread_id\`, or \`message_id\`: its thread, with that message shown in full even outside the window). A long thread is read as a window, not the whole history:`,
      `- First the thread's subject, name, project, who wrote how many messages, and every question still waiting on the person (open, or picked and not sent): its \`<message id>/<key>\`, \`Q<n>\` (the number the reply's "Answers to your questions" uses), state, prompt and choices. A prompt over ${INBOX_HEADER_PROMPT_CHARS} characters is cut, and choices are left out when they total over ${INBOX_HEADER_CHOICES_CHARS.toLocaleString("en-US")} characters; \`expand\` on the asking message shows them.`,
      `- Then the messages, oldest first: the newest \`limit\` (default ${INBOX_THREAD_WINDOW}) in full; the person's newest message in full; the ${INBOX_THREAD_LINES} messages before them as one line each: id, author, time, first words, size, what a reply carries (feedback, action items), and each of its questions with its prompt as \`Q1 q-… ("prompt") sent: "…"\`, \`open\`, \`picked, not sent\`, \`closed\` or \`replaced by <message id>/<key>\` (a line over ${INBOX_LINE_MAX_CHARS} characters keeps the question keys and names the \`expand\` call); older messages as one count line naming the \`before\` call, then your unread replies among them, one line each (up to ${INBOX_UNREAD_LINES}). Answers are quoted whole as JSON strings, so a long free-text answer or note keeps every line; a line over ${INBOX_LINE_MAX_CHARS} characters leaves them out and names the \`expand\` call. A body over ${sizeText(INBOX_BODY_CUT_BYTES)} is cut, with a marker naming the \`expand\` call for the rest; the person's newest message is always whole. A person's message addressed to one session says \`to you\` or \`to another session (…)\`. Open and picked questions are always in the header; with \`after\`, a question of an older message is listed only when its state changed since that cursor.`,
      "- `expand`: message ids of the thread to show in full, exactly as sent. `before`: only messages before this message id or cursor (read further back). `after`: only messages after this message id or cursor; pass the `cursor` a read returned to get only what is new since then. `format: \"full\"` returns every message as its full record instead (large; for scripts). With both \`thread_id\` and \`message_id\`, the message must be in that thread.",
      "- A message the person reacted to carries `ack`, with `reaction: { emoji, label }`: a quick label from the person.",
      "- A reply of the person's that tags agents with `@` carries `to` (the session it goes to anyway) and `tagged: [{ agent, session, you }]`; its line reads `to you` or `to another session (…)`, then `tagged you, Pi (pi-0193)`. `you: true` (and `tagged_you: true` with `format: \"full\"`) means the person tagged you (see \"Where replies go\").",
      "- The structured result keeps the records' field names: `thread.messages` (the messages in full: `id`, `author.kind`, `created_at`, `reply_to`, `body`, `questions[]` with `key`, `q`, `state`, `answer`, `attachments[]` with `name`, `kind`, `size`, `path`, `ack`, `guide.title`), `thread.earlier` (the one-line messages), `thread.open_questions`, `window` and `cursor`.",
      "Without an id, list this project's threads, newest activity first, and every thread in any project the person tagged you in that you have not taken yet (`tagged_you: true` on its row; its line says \"the person tagged you here\"): only the ones you sent in unless `asked_by` is `\"anyone\"`, only open ones unless `include_resolved`, up to `limit` (default 20). Each row is short: `thread_id`, `subject`, `thread_name`, `section` (where it sits in the person's list), `message_count`, `questions: { open, picked, prompt }`, `last_author` (`agent` or `person`), `last_at`, `last_person_at` and `last_person_message_id` (the person's last message, null when they wrote none; the Inbox's own notes, such as the set-aside note, do not count), `unread` (the person wrote something in it for you that no agent has read yet: a reply no agent has read with read_thread, or a message addressed to you that your wake has not delivered yet; read_thread does not deliver it; after a reply you may have missed, read those threads) and, on a resolved thread (with `include_resolved`, or one an agent wrote in after the archive), `resolved_at`. Read a thread by its id for its messages.",
    ],
  },
  search: {
    args: ["query", "all_projects", "limit"],
    lines: [
      `Find messages by words, read-only: your messages, other agents' and the person's, in this project unless \`all_projects\`. It is the search the person runs in the window (⌘K): every word must match (the last may be the start of a word), and a question's prompt, choices and answer count as its message's text. Up to \`limit\` results (default ${INBOX_AGENT_SEARCH_LIMIT}, at most 50), best first, each one line: \`thread_id\`, \`message_id\`, \`author\` (\"person\" or the agent's name), \`at\`, the thread's \`subject\`, a \`snippet\` around the match, and \`question\` (its key) when the match is in a question. The result says how many matched in all. Searching writes nothing and marks nothing read: a folder the Inbox has never seen gets no results (with a note), never a new project. Then read_thread with that \`thread_id\` and \`message_id\` shows the message in full. ${INBOX_SEARCH_FIRST_RULE}`,
      '- Words in double quotes are an exact phrase: `"file viewer"` finds those words side by side, in that order; a quoted word matches only that whole word.',
    ],
  },
  resolve_message: {
    args: ["message_id", "resolved", "moved_to"],
    lines: [
      "Put the thread a message belongs to in the person's Done list: its work is over, with or without a pull request, and nothing in it is left to do, to wait for or to ask. Do it right after your last message there. What they have not read yet stays new for them. A question you ask there later brings it back; `resolved: false` does too. Also when you moved its questions to another thread (`moved_to`). `message_id` is any message in the thread, or the thread id. Nothing is written in the thread and the person is not notified. While a question or action item there is still open, or another agent is at work in it, nothing moves and the answer says why.",
      `- \`moved_to\`: ${INBOX_MOVED_TO_FIELD_DESCRIPTION} It needs your session (\`agent_session\`, filled as on send_message; over HTTP, pass the one you sent with), and that thread must hold a question your session asked there. Any other thread, or no session, is refused with \`validation_error: moved_to: …\` (an archived one with \`thread_resolved\`), and nothing is archived; accepted, the old thread is archived and its questions read as closed. If that thread's agent writes in it again later, it comes back to the person as any archived thread does.`,
    ],
  },
  snooze_thread: {
    args: ["thread_id", "until"],
    lines: [
      `Only when the person asks. Snoozes a thread until \`until\` (ISO 8601 with zone, within ${INBOX_SNOOZE_MAX_DAYS} days); it then returns by itself. \`null\` ends it. Sends nothing.`,
      "- A linked machine's thread works the same, by its thread id. If that machine is away, it applies when it is back. One too old answers `machine_needs_update`.",
    ],
  },
  rename_thread: {
    args: ["thread_id", "name", "subject"],
    lines: [
      "Rename an existing thread or update its one-line subject (`thread_id` may be any message id in the thread). A linked machine's thread: by its thread id. Pass `name` (1–120 characters, one line), `subject` (one line), or both. A thread that routes by name keeps answering to its old names, and another open thread's name is refused with `thread_name_taken`. Sends nothing.",
    ],
  },
  add_rule: {
    args: ["rule", "for", "reply_to", "replaces"],
    lines: [`${INBOX_ADD_RULE_DESCRIPTION} \`rule\`: one short line, under about 120 characters: the person's intent, no explanation unless it is a real nuance. \`reply_to\`: the person's message it came from. \`replaces\`: the exact line it changes or, with an empty \`rule\`, removes. \`for\`: only if you are a coordinator now, \`"everyone"\` or \`"coordinators"\`; leave it out otherwise.`],
  },
  // A thread's PRs (approval "inbox-pr-binding"): always on.
  thread_pulls: {
    args: ["thread_id", "add", "remove", "ship"],
    lines: [
      "`thread_pulls`: A thread's pull/merge requests. `thread_id`; `add` and `remove`, lists of `owner/repo#123` (GitHub), `group/sub/project!45` (GitLab) or PR URLs (Bitbucket: the URL only). Neither lists them. You own your thread's list: add a PR when you open or take on one for this work (or pass `pulls` on send_message), and remove one when it stops being part of the work; merged ones stay. The person can add and remove too; read_thread shows who did, and your next reply in the thread says what they changed. From a shell: `plannotator inbox pulls ls|add|rm <thread> [<ref>...]`.",
      SHIP_HELP_LINE,
      SHIP_IT_HELP_LINE,
    ],
  },
  get_guide_brief: {
    args: [],
    lines: [
      "No arguments. Returns how to write a guided review of a code change: `methodology`, `output_schema`, `diff_steps` (how to produce the exact patch), `rules` and a working `example` call to submit_guide. Call it before submit_guide.",
    ],
  },
  submit_guide: {
    args: ["guide", "patch", "snapshot", "body"],
    lines: [
      "Send the person a guided review of a code change: `guide` (the shape get_guide_brief gives) plus `patch` (the exact unified diff it describes), or a complete `snapshot` instead of both. `body` is your note above the card (default: the guide's intent). It takes send_message's routing fields (`subject`, `thread`, `reply_to`, `supersedes`, `reason`, `done`, `idempotency_key`). A guide that does not match its patch is refused with `invalid_guide: …` naming the file. Code diffs only.",
    ],
  },
  card: {
    args: ["op", "card_id", "title", "column", "say", "you", "thread_id", "pr", "ref", "reason", "initiative", "idempotency_key", "asked_by", "include_resolved"],
    lines: [
      "Keep a card on the person's Board for work that outlasts the reply it was asked in: a lane or background task started, a PR opened, \"I'll send you X\". Not for a quick answer. Make it when you take such an ask, then keep it current with one short call at the moments you already note: work started, your part handed over, done. The person reads the Board instead of asking each terminal where things are; each card shows how long ago anyone last wrote to it. A card is its own record: it never changes a thread or the person's list. The Board is turned on in Settings → Capabilities in the Inbox, or with `plannotator inbox capability board on` when the person asks you to; while it is off the Inbox does not list `card`, and a call answers `board_off` and writes nothing. Turned on, agents get `card` in their next session.",
      "- `op`: `create`, `move`, `say`, `link`, `ship`, `drop`, `list` or `initiative_delete`. Every op but create, list and initiative_delete takes `card_id` (`crd_…`, from create or list); an op refuses a field it does not take.",
      "- `column` says where the work stands, never whose move it is: `todo` (you were asked, or the person sent it to you, and you have not started; the default for a card you make), `in_progress` (you are working on it: research, a plan, mocks, code, a draft PR), `in_review` (your part is done and you hand it over on purpose: a PR ready to merge, screenshots before a merge, a sheet or options to pick from, a release go), `done` (merged, live, staging included, or finished when it is not code), `dropped` (cancelled), `backlog` (nobody asked for it yet: an idea or a follow-up you propose; a backlog card is never a signal to start, the person sends it to you when it is to be done). A question you ask the person mid-work leaves the card in `in_progress`: the Board shows it from the thread. Work you hold back yourself stays in its column, with the reason in `say`. Names from before (`designing`, `building`, `your_look`, `your_review`, `asked`, `icebox`) are still read.",
      "- `you`: what the person owes, one line, shown as \"You: …\" in in_review. Moving a card into in_review needs it; it is dropped when the card leaves, and refused elsewhere. Link the Inbox thread where the person makes the call (`thread_id`), so \"You: …\" opens it. `say`: your last word, one line (\"lane running, sheet in ~1 h\"), shown on the opened card.",
      "- create: `title`: 2–5 words naming the work (\"Pi update fix\"), never a sentence; status goes in `say`. Or `thread_id` (a thread or message id of this project) to link it and take its subject as the title (subjects run long: pass a short `title` with it); `column` (default todo; a live column or done), `say`, `you`, `pr`, `idempotency_key` (the same key answers the first card). The card is your session's: list shows it as yours.",
      `- \`initiative\` (create, say): ${INBOX_CARD_INITIATIVE_FIELD.replace(/^The/, "the")} ${INBOX_CARD_INITIATIVE_RULE} \`initiative_delete\`: \`initiative\`, the one to delete by name or id.`,
      "- move: `column`, with any of `say`, `you`, `pr` and `thread_id`; to dropped it needs `reason`. say: `say` and/or `you` (refs in them link as in `body`), or `title` to rename. link: `thread_id`, `pr` (`owner/repo#123`, or a GitHub, GitLab or Bitbucket PR URL) and/or `ref` (an issue or PR as `owner/repo#123`, or any http(s) link written with its scheme, `https://…`: an issue, a doc, a design; move, create and ship take it too). The person sees each GitHub or GitLab link's live state when they open the card; a Jira or YouTrack issue link shows as its key, and any other link as a plain link. Every write counts as hearing from the card.",
      "- ship (moves it to done): when its PR merged, or it is live or finished. Ship it when you see the merge: the Board also moves a card in todo, in_progress or in_review to done once every PR linked through `pr` has merged and none is open, but only while the person has the Board open, and never for Bitbucket; a PR linked through `ref` is context and never moves it. Reported broken again: move it back to todo. drop: `reason` (required from you, one line); the Board shows the person your drop and its reason until they look, and they can restore it.",
      "- list: your cards in this project (`asked_by: \"anyone\"` for every card here) in backlog, todo, in_progress and in_review; `include_resolved` adds done and dropped. One line each: id, title, column, `You:` or said, when it was last heard, dropped reason (and whether the person has seen your drop yet), threads, PRs, the agent it belongs to. Read it after a compaction or in a new session to pick your work back up.",
      "- A card the person put in backlog is theirs to move: you cannot move it out (`card_backlog_person_only`), and only the person restores a card they dropped (`card_dropped_by_person`); you can still `say` and `link` on such a card. Leave its work alone until they send it to you. A card or thread of another project is refused (`card_other_project`): pass that project's `project_path`.",
    ],
  },
  // Thread steps (approval "inbox-thread-steps"): shown to every agent (not while code review only).
  steps: {
    args: ["thread_id", "steps"],
    lines: [
      `steps: ${INBOX_STEPS_LEAD}`,
      "- `thread_id`: the thread (or a message id in it), from send_message's result. `steps`: the whole list, `[{ \"step\": \"Replay the failures in staging\", \"status\": \"doing\", \"note\": \"38 of 40 recovered\" }, ...]`; `[]` clears it. At most 12 steps, 80 characters per step and per note, one line each; past that nothing is written (`validation_error` naming the step).",
      "- The list is your session's own in that thread; another session's list there is its own. send_message takes the same `steps`, so a message and its list go together.",
      "- A reply in that thread wakes you with one line, \"Your checklist here: 3 of 6 done; doing: X. If you're still working on this, keep it current.\" Once nobody changed the list for a day, the line names its steps in todo or doing instead, and after 3 days also those waiting on the person: send the whole list with each as it stands now (the same list again says it still holds), or clear it. Read_thread shows the lists. From a shell: `plannotator inbox steps <thread> --json '<list>'`.",
      `- No list of yours in a thread yet: a reply that answers your questions there wakes you with one line, "${INBOX_STEPS_START_WAKE_LINE}"`,
    ],
  },
  // Routines: shown only while the person has them on (formatInboxHelp's `scheduled`).
  routine: {
    args: ["op", "id", "name", "prompt", "schedule", "if_missed", "folder", "agent", "model", "effort", "attachments", "thread_id", "project_path", "agent_session", "agent_name", "agent_host"],
    lines: [
      "A routine in the Plannotator Inbox: a saved prompt that an agent on this computer runs on a schedule; every run replies in the routine's own Inbox thread, made at its first run, and the person replies there to that run. Make one only when the person asks for work to run on its own, on a schedule (\"every weekday at 9, triage new issues\").",
      "- `op`: `create`, `list`, `get`, `update`, `on`, `off`, `run` or `delete`. Every op but create and list takes `id` (`sch_…`). `update` changes only the fields you pass.",
      "- create: `name` (a few words), `prompt` (what each run is asked, whole), `schedule`, and optionally `if_missed`, `folder` (`{ \"path\": … }`, run in that folder itself, never home, `/` or a hidden folder; default: your project folder; `{ \"scratch\": true }` for a new one), `agent` (`claude-code`, `codex`, `opencode`, `pi`, `oh-my-pi`, `mistral-vibe` or `antigravity`; default your own), `model`, `effort`, `attachments` (full paths). `schedule`: `{ \"cron\": \"0 9 * * 1-5\", \"tz\": \"America/New_York\" }` (5-field cron), `{ \"at\": \"<YYYY-MM-DDTHH:MM>\" }` for once, or `null` (it runs only when someone runs it); `tz` is optional: this computer's zone. A schedule's runs are at least 15 minutes apart; a closer schedule is refused with `schedule_too_frequent`. `if_missed`: `run_once` (default: one run when the computer wakes) or `skip`.",
      "- One you create arrives off, unless the person asked you for it with `/create-routine` in the thread you pass as `thread_id`: then it is on, and the result says so. Off, the person turns it on the first time, in the Inbox; before that, `on` and `run` answer `routine_not_approved` and change nothing. After that you may `update`, turn it `on` or `off`, `run` it and `delete` it. Changing its folder or its agent turns it off again until the person turns it back on.",
      "- Every change posts one line for the person, with a link to the routine and, for an edit, what it was and what it is now: in `thread_id`, the thread you are working in, when you pass it, else in the routine's own thread. Runs never reply in `thread_id`.",
      "- Each run starts the agent the way New thread in the Inbox does, in the person's own permission mode. Starting agents from the Inbox must be on (Settings → Agents).",
      "- Routines are turned on and off in Settings → Capabilities in the Inbox, or with `plannotator inbox capability routines on` when the person asks you to (not on your own initiative). Off, the Inbox lists no `routine`, and a call answers `routines_off` and writes nothing.",
      "- From a shell: `plannotator routine --help`, then `plannotator routine <command> --help` for each command's options and examples (`plannotator routine create --name … --cron … --prompt …`).",
    ],
  },
};

const SECTION_LABEL = (id: InboxSectionId): string => INBOX_SECTIONS.find((section) => section.id === id)?.label ?? id;

/** "Claude Code", "Pi", "OpenCode": the hosts that carry the agent tool, by their harness labels. */
function hostLabel(host: string): string {
  return HARNESSES.find((harness) => harness.id === host)?.label ?? host;
}

function code(text: string): string {
  return `\`${text}\``;
}

/** One line of JSON (the window shows it pretty-printed); anything else unchanged. */
function oneLine(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text.replace(/\s*\n\s*/g, " ");
  }
}

function where(label: string): string {
  return /[/\\.]/.test(label) ? code(label) : label;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * One harness as one bullet: what to run or paste, in a form an agent can use
 * from a terminal. An install link (Cursor, VS Code, Goose) gives way to the
 * panel's "Another way", which is a command or a file.
 */
export function harnessHelpLine(harness: Harness, ctx: ConnectContext): string {
  const panel = harnessPanel(harness.id, ctx);
  const codes = panel.artefacts.filter((artefact) => artefact.kind === "code");
  if (codes.length > 0) {
    const parts = codes.map((artefact) => `${artefact.label ? `${where(artefact.label)}: ` : ""}${code(oneLine(artefact.text))}`);
    return `- **${harness.label}**: ${parts.join("; ")}.${panel.note ? ` ${sentence(panel.note)}` : ""}`;
  }
  const another = panel.another;
  if (another?.body?.kind === "code") {
    return `- **${harness.label}**: ${another.summary}: ${code(oneLine(another.body.text))}`;
  }
  if (another) return `- **${harness.label}**: ${sentence(another.summary)}`;
  const link = panel.artefacts.find((artefact) => artefact.kind === "link");
  return `- **${harness.label}**: ${link?.kind === "link" ? `${link.label}: ${link.href}` : "see the Inbox window"}`;
}

export interface InboxHelpOptions {
  /** The argv that runs this CLI (`selfCommand()`): the absolute binary, or bun plus the entry script. */
  command: readonly string[];
  /** The resolved data dir (`getPlannotatorDataDir()`). */
  dataDir: string;
  platform?: ConnectContext["platform"];
  /** Where the agents' instructions files are (for the note section). Default: this process's home and environment. */
  agentEnvironment?: AgentEnvironment;
  /**
   * The person turned the Board on (config.json `inboxBoard`, read by the
   * caller). Off (the default), the guide says nothing about cards: no `card`
   * section and no Board bullet, as the Inbox serves no `card` action then.
   */
  board?: boolean;
  /** The person turned routines on (config.json `inboxScheduledThreads`). Off (the default), the guide says nothing of them. */
  scheduled?: boolean;
  /**
   * The person turned code review on (config.json `inboxCodeReview`, read by
   * the caller). Off (the default), the guide says nothing of it: no `review`
   * field on submit_guide, as the Inbox serves none then (approval
   * "inbox-code-review-direction").
   */
  codeReview?: boolean;
  /**
   * The person turned Branch reviews on (config.json `inboxBranchReviews`, with Code review). Off (the default), the
   * guide says nothing of it: no `branch` field on send_message, as the Inbox serves none then.
   */
  branchReviews?: boolean;
  /** Swarm is on (config `experimental.swarm`). Off (the default), the guide has no Swarm section; its capability is still named. */
  swarm?: boolean;
  /** The person keeps several Inboxes. With one, the guide says nothing of them. */
  severalInboxes?: boolean;
  /** Coordinators are on (experimental `coordinator`). Off (the default), the guide says nothing of them. */
  coordinators?: boolean;
  /** This computer's agent words (`inboxAgentWords(config)`, read by the caller). Absent: the full Inbox's. */
  words?: InboxAgentWords;
}

export function inboxHelpPlatform(platform: NodeJS.Platform = process.platform): ConnectContext["platform"] {
  return platform === "win32" ? "windows" : platform === "darwin" ? "mac" : "linux";
}

function toolBlock(name: InboxMcpToolName, steps = false, codeReview = false, branchReviews = false, looks = false): string[] {
  const guide = TOOL_GUIDE[name];
  const withList = name === "read_thread";
  // send_message's `steps` field exists whenever the steps action does (not while code review only).
  const withSteps = steps && name === "send_message";
  // submit_guide's `review` and `walkthrough` fields exist only while code review is on (the tool's own words, as served).
  const withReview = codeReview && name === "submit_guide";
  // send_message's `branch` field exists only while Branch reviews is on (and Code review).
  const withBranch = branchReviews && codeReview && name === "send_message";
  const withLook = looks && name === "send_message";
  const extra = [...(withLook ? ["look", "look_name"] : []), ...(withSteps ? ["steps"] : []), ...(withBranch ? ["branch"] : []), ...(withReview ? ["review", "walkthrough"] : []), ...(withList ? ["priority_list"] : [])];
  const args = guide.args.length > 0 ? [`Arguments: ${[...guide.args, ...extra].map(code).join(", ")}.`, ""] : [];
  const lines = [
    ...guide.lines,
    ...(withList ? [`- \`priority_list\`: ${INBOX_PRIORITY_LIST_DESCRIPTION}`] : []),
    ...(withLook ? [`- \`look\`: ${INBOX_LOOK_DESCRIPTION}`, `- \`look_name\`: ${INBOX_LOOK_NAME_DESCRIPTION}`] : []),
    ...(withSteps ? ["- `steps`: your steps in the thread this message lands in, sent with it (see steps)."] : []),
    ...(withBranch ? [`- \`branch\`: ${INBOX_BRANCH_FIELD_DESCRIPTION}`] : []),
    ...(withReview ? [`- \`review\`: ${INBOX_REVIEW_FIELD_DESCRIPTION}`, `- \`walkthrough\`: ${INBOX_WALKTHROUGH_FIELD_DESCRIPTION}`] : []),
  ];
  return [`### ${name}`, "", ...args, ...lines, ""];
}

/** `plannotator inbox --help`'s one line for `plannotator routine`, shown with Routines on or off. */
export const INBOX_ROUTINE_COMMAND_LINE = "  plannotator routine --help      Routines: work an agent runs on a schedule, each run reporting in the Inbox.";

export function formatInboxHelp(options: InboxHelpOptions): string {
  // This computer's agent words (inboxAgentWords): code review only lists no card or steps, keeps Code review on, and adds its one line.
  const agentWords = options.words ?? inboxAgentWords(null);
  const board = INBOX_CARD_ACTION_ON && options.board === true && agentWords.action("card");
  // Thread steps: for every agent, whatever the person's Checklist switch says (it only hides it in the window).
  const steps = agentWords.action("steps");
  const scheduled = options.scheduled === true;
  const codeReview = options.codeReview === true || agentWords.reviewOnly;
  const branchReviews = codeReview && options.branchReviews === true;
  const mcpCommand = [...options.command, "inbox", "mcp"];
  const mcp = shellLine(mcpCommand);
  // Always the program's name: an installed build's own path (or bun and a script) is a place on the person's disk, and
  // the help is read by agents. The MCP entry above keeps the real command, which an agent's config needs to start it.
  const self = "plannotator";
  // The person's one turn-on step (INBOX_SETUP_COMMAND), naming this binary.
  const setupCommand = INBOX_SETUP_COMMAND.replace(/^plannotator\b/, self);
  const ctx: ConnectContext = { command: mcpCommand, mcpUrl: INBOX_HELP_MCP_URL, platform: options.platform ?? inboxHelpPlatform() };
  const configPath = join(options.dataDir, "config.json");
  const agents = options.agentEnvironment ?? createAgentEnvironment();
  const noteLines = INBOX_NOTE_AGENT_IDS.map((id) => {
    const target = noteTarget(id, agents);
    const shown = displayPath(target.path, agents);
    if (id === "cursor") return `- ${INBOX_AGENT_LABELS[id]} (\`${id}\`): copied by hand into Customize → Rules in Cursor (Cursor keeps its rules in the app, so nothing is written). \`plannotator inbox --notes cursor\` prints the note to copy; Plannotator can't see, update or remove that copy.`;
    if (target.reason) return `- ${INBOX_AGENT_LABELS[id]} (\`${id}\`): none. ${target.reason}`;
    return `- ${INBOX_AGENT_LABELS[id]} (\`${id}\`): ${code(shown ?? "")}, ${target.create ? "creates the file" : "adds a marked section"}.`;
  });
  // Oh My Pi runs Pi's extension with its own default (resolvePiInboxTool), named beside the hosts.
  const on = [...INBOX_TOOL_HOSTS.filter((host) => INBOX_TOOL_DEFAULTS[host]).map(hostLabel), ...(INBOX_TOOL_OMP_DEFAULT ? ["Oh My Pi"] : [])];
  const off = [...INBOX_TOOL_HOSTS.filter((host) => !INBOX_TOOL_DEFAULTS[host]).map(hostLabel), ...(INBOX_TOOL_OMP_DEFAULT ? [] : ["Oh My Pi"])];
  const words = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(""));
  const defaults = [on.length ? `on by default in ${words(on)}` : "", off.length ? `off by default in ${words(off)}` : ""]
    .filter(Boolean)
    .join(", ");

  return [
    "# Plannotator Inbox: a guide for agents",
    "",
    "Printed by `plannotator inbox --help`. Written for you, the agent.",
    "",
    "Commands by noun, each with its own page:",
    "",
    "```text",
    ...commandTree(),
    "```",
    "",
    "## What it is",
    "",
    `The Plannotator Inbox is one local window per machine where you leave the person messages, questions, files to annotate and guided reviews. It binds 127.0.0.1 whatever \`PLANNOTATOR_REMOTE\` and \`PLANNOTATOR_PORT\` say; the person may publish the window over their tailnet, but the MCP server and agent tools answer only on this computer. Its data lives in Plannotator's data folder on this computer (\`PLANNOTATOR_DATA_DIR\` sets it). The person reads your message there and answers when they can. Nothing holds your session open: you send, then keep working or end your turn.`,
    "",
    "## When to use it",
    "",
    ...(agentWords.helpLine ? [agentWords.helpLine, ""] : []),
    "Use it for:",
    "",
    "- A question you cannot settle from the code or the conversation, which can wait for an answer.",
    "- A blocker: say what stops you (a `Stopped:` line, below). When you can go on with other work, leave `Stopped:` out and name what waits in `Holds up:`; a question that stops you can carry both.",
    "- A true blocker only the person can clear, outside this conversation (approve a deploy, sign in, touch a security key, merge a pull request you cannot merge): one `:::action` action item (see \"Action items only the person can do\").",
    "- Long work you finished: one short summary with its pictures in place (`![alt](path)` in `body`, where you write about each), and the files to look at in `attachments`. You can send a video in `attachments` too. Use your judgment on when one helps.",
    "- A decision that needs pictures or files, even while the person writes in the chat.",
    "- A plan, document, HTML prototype or diagram the person should read and annotate (`attachments`).",
    "- A guided review of a finished code change (get_guide_brief, then submit_guide).",
    ...(board ? ["- Work that outlasts your reply (a lane, a PR, something you promised to send): a card on the person's Board (card), kept current as it moves. Only while the person has the Board on."] : []),
    "",
    "Do not use it for:",
    "",
    "- Something new the person raised in this chat that needs no pictures or files, or a question they asked you to ask there: ask in the chat (see \"Chat or Inbox\" below).",
    "- A checklist, a status update or a decision written as `:::action` blocks: an action item is only for something the person must go and do before you can go on.",
    "- A sign-off on this plan, document or diff before you go on: use a Plannotator review (plan review, `plannotator annotate`, `plannotator review`).",
    "",
    INBOX_THREAD_RULE,
    "",
    inboxFollowThroughRule(steps),
    "",
    INBOX_SUBAGENT_RULE,
    "",
    "## Chat or Inbox",
    "",
    "Whether the person is watching the chat is not a test you can make. A decision you sent to the Inbox stays there. When they come back to the chat, say there what is waiting (a short summary and the thread's link); saying it in both places is fine. Never also ask it in the chat with a blocking question tool (AskUserQuestion or similar): it blocks the chat and splits the answer across two places. Ask in the chat only about something new the person raised there that needs no pictures or files, or when they ask you to.",
    "",
    "## How to reach it",
    "",
    `1. If you have a tool named \`${INBOX_TOOL_NAME}\` (Claude Code, Pi, OpenCode), use it: set \`action\` to one of the tool names below and pass that tool's fields. It can be listed with a prefix (in Claude Code: \`mcp__plannotator__${INBOX_TOOL_NAME}\`) and may need loading through tool search first.`,
    `2. Otherwise use the stdio MCP server: ${code(mcp)}. "Connecting other agents" below shows how to register it.`,
    `3. Only as a fallback: Streamable HTTP at ${code(INBOX_HELP_MCP_URL)}. The port can change when the Inbox restarts; ${code(`${self} inbox --background`)} prints the current URL. A request that carries an \`Origin\` header is refused.`,
    "",
    `The \`${INBOX_TOOL_NAME}\` tool fills ${INBOX_FILLED_ARGUMENTS.map(code).join(", ")} for you. It files your messages under the folder your session started in. Pass \`project_path\` to it yourself only when the message is about another repository or folder (absolute, or relative to your working folder; it must be an existing folder): it then lands in that project, and relative \`attachments\` resolve against it. The stdio server fills \`project_path\` (its working folder, or \`PLANNOTATOR_CWD\`) and \`agent_session\`: the session's own id when a Claude Code or Pi session started it (a command your session runs); in Codex, your thread (Codex names it on every tool call, and in \`CODEX_THREAD_ID\` for the commands its shell runs), so the person's reply comes back into that thread; else one id per process, so pass \`agent_session\` yourself to keep your threads across restarts. Over HTTP, pass \`project_path\` (the absolute path of the repository or folder you work in) and \`agent_session\` yourself.`,
    "",
    "Once the person has turned the Inbox on here, every call starts a stopped Inbox in the background, without a browser tab, so never run `plannotator inbox` just to send. Bare `plannotator inbox` is for the person: it opens the window and turns the Inbox on. Until they have, a call answers that the Inbox is off: ask them in the chat instead.",
    "",
    "## When the person asks where their Inbox is",
    "",
    `When the person asks where the Inbox is, or wants it back after closing its tab, run ${code(`${self} inbox --open`)}. It opens the window in their browser (starting the Inbox in the background when it is not running), prints the address on stdout and returns at once, so it never blocks your session. The first time, it also turns the Inbox on here and, after the address, connects the agents it finds that are not connected yet, within half a minute: run it only when the person asks. Tell them the address. They can also use their agent's \`/plannotator-inbox\` command (\`$plannotator-inbox\` in Codex), which runs the same thing. In a remote session (SSH) with no browser set, it opens no browser on the remote host: it prints the address and says how to reach it (\`ssh -L\` or \`--tailscale\`). To read the address without opening a tab, run ${code(`${self} inbox --background`)}: it prints the same URL. The address can change when the Inbox restarts, so read it again instead of reusing an old one.`,
    "",
    "## Connecting yourself",
    "",
    "Set up the connection for the host you run in:",
    "",
    `- **Claude Code** with the Plannotator plugin: nothing else to do. Check \`claude plugin list\` for \`plannotator@plannotator\`; if it is missing, run \`claude plugin marketplace add backnotprop/plannotator\` and \`claude plugin install plannotator@plannotator\`. The \`${INBOX_TOOL_NAME}\` tool appears after Claude Code restarts (\`claude --continue\` returns to this conversation). It needs Claude Code ${CLAUDE_CODE_MOD_MIN_VERSION} or later. In \`claude -p\` and other scripted runs you have the tool, but a reply does not wake the run: read the thread later with read_thread.`,
    `- **Pi** with the Plannotator extension (\`pi install npm:@plannotator/pi-extension\` if it is missing), or **OpenCode** with the Plannotator plugin (\`@plannotator/opencode@latest\` in opencode.json: \`"plugin": [...]\` on OpenCode 1, \`"plugins": [{ "package": ... }]\` on OpenCode 2): the inbox tool is off by default there. Turn it on for your host by merging ${code(`{ "inboxTool": { "pi": true } }`)} (or \`"opencode"\`) into ${code(configPath)}, keeping its other keys, or with the switch in the Inbox's Settings. Then start a new Pi session (or \`/reload\`), or restart OpenCode. Pi and OpenCode send the tool with every request: ${inboxToolCostText("pi")} each (the size measured on both; the token count depends on the model).`,
    `- **Oh My Pi** with the Plannotator extension, which the Plannotator installer and the Inbox install by themselves (\`omp plugin install @plannotator/pi-extension\` when Oh My Pi's plugin folder does not have it; a version pinned in Oh My Pi is left as is): the inbox tool is on by default there. A running Oh My Pi session loads the extension after \`/restart\`. Oh My Pi reads Pi's \`inboxTool\` key, so ${code(`{ "inboxTool": { "pi": false } }`)} turns it off in both.`,
    `- **DeepSeek Harness** with Plannotator's plugin (\`dsh plugin --profile <profile> add @plannotator/dsh\` if it is missing; the person runs it): the inbox tool is off by default. Turn it on by merging ${code(`{ "inboxTool": { "dsh": true } }`)} into ${code(configPath)}, keeping its other keys, or with the switch in the Inbox's Settings. The tool appears only once the person has turned the Inbox on for this computer; if they have not, they run ${code(setupCommand)} once. It applies when DeepSeek Harness next starts, never in a running one, so tell the person to restart it. DeepSeek Harness sends the tool with every request too. Over MCP the Inbox cannot tell DeepSeek Harness sessions apart, so use the plugin, not the stdio server.`,
    `- **Cline** with Plannotator's plugin (\`cline plugin install npm:@plannotator/cline\` if it is missing; the person runs it): the inbox tool is off by default. Turn it on by merging ${code(`{ "inboxTool": { "cline": true } }`)} into ${code(configPath)}, keeping its other keys, or with the switch in the Inbox's Settings. The tool appears only once the person has turned the Inbox on for this computer; if they have not, they run ${code(setupCommand)} once. It applies to Cline sessions started after that, never to a running one. Cline sends the tool with every request too. The plugin works in the Cline CLI, Kanban, the desktop app and the VS Code extension's new version; the extension's Legacy version loads no plugins, so there register the stdio server.`,
    `- **Hermes Agent** with Plannotator's plugin (\`${HERMES_PLUGIN_INSTALL}\` if \`hermes plugins list\` does not show \`plannotator\`): the inbox tool is off by default. Turn it on by merging ${code(`{ "inboxTool": { "hermes": true } }`)} into ${code(configPath)}, keeping its other keys, or with the switch in the Inbox's Settings. For the person's replies to come back into the session that asked, Hermes must let the plugin start a turn: \`${HERMES_WAKE_GRANT_LINE}\`. The tool appears in new Hermes sessions, never in a running one, and only once the person has turned the Inbox on for this computer; if they have not, they run ${code(setupCommand)} once. Hermes sends the tool with every request too. It works only in the person's own sessions: the terminal, the TUI, the Desktop app and their own direct messages to the bot; in any other chat the tool refuses.`,
    `- **OpenClaw** with Plannotator's plugin (\`openclaw plugins install npm:@plannotator/openclaw\` if it is missing; the person runs it): the inbox tool is off by default. Turn it on by merging ${code(`{ "inboxTool": { "openclaw": true } }`)} into ${code(configPath)}, keeping its other keys, or with the switch in the Inbox's Settings. The tool appears only once the person has turned the Inbox on for this computer; if they have not, they run ${code(setupCommand)} once. It applies from the next message in each OpenClaw chat. Only the person's own chats get it: OpenClaw on this computer and their own direct messages, never a group, a channel or someone else's chat. OpenClaw sends the tool with every request too, so tell the person before you turn it on.`,
    `- **Amp** with Plannotator's plugin (\`plannotator.ts\` in \`~/.config/amp/plugins\`; if it is missing or has no Inbox tool, the person adds it as https://github.com/backnotprop/plannotator/blob/main/apps/amp-plugin/README.md says): the inbox tool is off by default. Turn it on by merging ${code(`{ "inboxTool": { "amp": true } }`)} into ${code(configPath)}, keeping its other keys, or with the switch in the Inbox's Settings. The tool appears only once the person has turned the Inbox on for this computer; if they have not, they run ${code(setupCommand)} once. It applies from the next message in each Amp thread.`,
    "- **T3 Code** (Claude in a T3 thread: `T3CODE_THREAD_ID` is set in your shell): run `plannotator t3 --help` and follow its setup. The person approves T3's sign-in page. Codex in a T3 thread needs no T3 setup: connect as Codex does.",
    "- **Anything else**: register the stdio server; \"Connecting other agents\" below has the line for your host.",
    "",
    "When the person runs `plannotator inbox` themselves, it already connects the terminal agents it finds (Codex, Gemini CLI, Antigravity, Qwen Code, Cursor, Windsurf/Devin, Amp, Kiro, Muse Code, Pi 0.99+, OpenCode with its plugin, DeepSeek Harness with its plugin, Cline with its plugin, OpenClaw with its plugin, Hermes Agent with its plugin) and the Claude app, so check before adding a second entry: a `plannotator-inbox` server that runs this binary is already the connection.",
    "",
    `A connection takes effect in the next session, never in the one already running. Until then, send through the stdio server directly: ${code(mcp)}.`,
    "",
    "## Tools",
    "",
    "Agents ask, the person decides: no tool answers a question, approves or sends anything for the person. A refusal comes back as an error whose text starts with a code, `<code>: <message>`.",
    "",
    // Every tool this Inbox serves (`card` only while the Board is on and INBOX_CARD_ACTION_ON lets it ship).
    // `steps` for every agent but one while code review only.
    ...inboxServedTools({ board, steps, scheduled }).flatMap((name) => toolBlock(name, steps, codeReview, branchReviews, options.coordinators === true)),
    "## Threads",
    "",
    "Where send_message (and submit_guide) puts a message; the first rule that applies wins:",
    "",
    "1. `reply_to` (a message id): that message's thread, as a reply. Take the id from the Inbox (the wake's `(<reply id>)`, a read_thread result), never from memory or an earlier summary. " + INBOX_REPLY_TO_CHECK,
    `2. \`thread\` (a name, 1 to ${INBOX_THREAD_NAME_MAX} characters, one line): the newest open thread of that name in this project, from any session. With none open, a new thread under that name. Names compare without case, spacing or invisible characters.`,
    "3. Neither: a new thread. To add to a thread, reply_to its latest message, or use the same `thread` name.",
    "",
    "A thread in Done is still open: a send with its name joins it. An archived one is closed: a send with its name starts a new thread, while `reply_to` still reaches it. A thread keeps its first message's subject. Use `thread` to keep one stream of work together, across sessions. A thread the person started takes the name an agent gives it (send_message, \"Name a thread the person started\"); from then on a send with that name joins it. A name another open thread of the project already has is refused, so naming never moves another thread's sends into this one.",
    "",
    "## Where replies go",
    "",
    `- With the \`${INBOX_TOOL_NAME}\` tool in Claude Code, Pi, OpenCode 2, DeepSeek Harness, Cline, OpenClaw, Hermes Agent or Amp, the person's reply arrives in your session by itself as a new message once the session is idle, starting with the line \`Plannotator Inbox: <title> (<reply id>)\`. The title is the thread's short name, or \`a reply\` when it has none; what is not a plain reply in a thread you already have (a new thread, a tag, a hand-off, a reaction, a Re-ask) shows the thread's subject. End your turn instead of waiting. When the person presses Send now while you work (not in Cline, Hermes Agent or Amp, where it waits for idle), it arrives in the turn you are in, at your next step: answer it before you go on. To answer, send_message with \`reply_to\` set to that id. The person can also write to a live session first; it arrives the same way. Its \`[Thread <thread id>…]\` line names the thread. Every such message ends with one closing line, \`[for context: read_thread (opt: set limit) or search · help: plannotator inbox --help]\` (a reaction ends with \`[thread <thread id>]\` alone): read_thread with that \`thread_id\` shows the whole thread.`,
    "- The person can start a new thread with your session from the Inbox: an idea or a request of their own, not an answer to anything you asked, and it may have nothing to do with your current work. It arrives the same way, and its second line says so. Say how you will handle it before you start, and answer with `reply_to` set to the id on its first line, so your answer lands in that thread; name this thread on that reply with `thread` (a few words). Files they attached are listed under their words as `Attached: <name> (<path>)`; open them by path, or, when they are on another computer, with the command given after each.",
    `- Replies come back to the session that sent the message: send with your \`${INBOX_TOOL_NAME}\` tool; inside Claude Code or Pi, a command your session runs also carries the session's identity.`,
    `- In Codex ${INBOX_CODEX_QUEUE_MIN_VERSION.replace(/\.0$/, "")} or later (the TUI, the Codex app, the IDE extension), through the stdio server, the person's reply arrives in your thread by itself too: the Inbox puts it into your thread with \`codex queue\`, and it starts a new turn once the turn you are in ends (at once when the thread is idle; a closed thread gets it when it is resumed). It starts with the same \`Plannotator Inbox: <title> (<reply id>)\` line and names your tools as you see them (send_message, read_thread). When send_message says the reply arrives by itself, end your turn instead of waiting. It never arrives in the middle of a turn (no Send now). A \`codex exec\` run is not woken (it ends after its turn): there, read the thread later with read_thread.`,
    `- In Qwen Code ${INBOX_QWEN_WAKE_MIN_VERSION.replace(/\.0$/, "")} or later in a terminal (macOS and Linux), through the stdio server, the person's reply arrives in your session by itself too: Plannotator is a trusted sender there, and Qwen gives it to you as a message from another program (\`<cross_session_message …>\`), as your next turn. It starts with the same \`Plannotator Inbox: <title> (<reply id>)\` line. When send_message says the reply arrives by itself, end your turn instead of waiting. A \`qwen -p\` run, a session an editor or \`qwen serve\` drives, or one whose settings hold or refuse such messages is not woken: there, read the thread later with read_thread.`,
    "- In a T3 Code thread that runs Claude, through the stdio server, the person's reply arrives in your thread by itself too, as a new T3 turn, once the person connected T3 (`plannotator t3 --help`). In a T3 thread that runs Codex, it arrives the same way (through T3, not `codex queue`) when T3 runs on the same computer as the Inbox. It starts with the same `Plannotator Inbox: <title> (<reply id>)` line. When send_message says the reply arrives by itself, end your turn instead of waiting.",
    "- In Antigravity (the App, the IDE or `agy`), through the stdio server, the person's reply arrives in your conversation by itself too, as a message from the system: a new turn when you are idle, or at your next step mid-turn. It starts with the same `Plannotator Inbox: <title> (<reply id>)` line. In `agy`, when an Inbox result asks, run `plannotator inbox antigravity` yourself with your shell tool; don't ask the person (it hands this conversation to the Inbox and exits). `agy -p` is not woken. When send_message says the reply arrives by itself, end your turn instead of waiting.",
    "- Codex, Qwen, T3 Code and Antigravity get a wake once. If a reply has not arrived when you next work, list your threads with read_thread: a thread the person wrote in for you reads `unread`, also one you never wrote in, and reading it settles it.",
    "- OpenCode 1 has the tool but no wake, and nothing wakes another MCP client (or `codex exec`): the reply stays in the Inbox until you read the thread. If the person is in your chat (the Claude app, an editor), tell them in your reply now: that you put it in their Plannotator Inbox, the link, what you are waiting for, and to tell you there when they have answered; when they next write, call read_thread with the thread_id before you answer. When the result says no Inbox window is open, also ask them to open the link. With no one in the chat, go on with your work and call read_thread later; a thread list marks a thread the person wrote in `unread`. A run that ends before the reply (`codex exec`, `qwen -p`, a script) leaves it in the Inbox, and a later run can read it.",
    `- The person can tag you with \`@\` in a reply to another session's thread, in this project or another. With a connection that wakes you it arrives as a new message: \`Plannotator Inbox: <subject> (<reply id>)\`, then \`${INBOX_TAGGED_INSTRUCTION}\`, then the line saying whose thread it is. Read the thread first with read_thread (\`message_id\` the reply's id), answer only what is addressed to you, with \`reply_to\` that id, so your answer lands in that thread; your own thread is unchanged. The session that owns the thread gets the same reply, with a line naming who else was tagged: leave what is addressed to them to them. Without a wake (MCP), read_thread shows it (\`tagged_you: true\`). Agents do not tag each other.`,
    "- When the person tags you, the wake's second line says what they meant: added to the thread (work alongside its owner; their later replies come to you only when addressed to you), handed the thread (it is yours now), or, when it was yours, handed to another session (stop work on it).",
    "- The reply is the person's answer to you: their words, then an \"Answers to your questions\" section, then their comments on the text of your messages (\"Feedback on your message from <time> (<message id>)\": the exact words they selected, quoted, then their comment), then their annotations on any attached files. Files they pasted into the reply (screenshots, for example) are listed last as `Attached: <name> (<path>)`; open them by path, or, when they are on another computer, with the command given after each.",
    `- The person answers in one reply per session, even when the answers are on several of your messages: then "Answers to your questions" has a \`### Your message <id>\` heading per message. Questions they did not answer stay open, and the reply says how many after their words: \`You have N other questions open in this thread. They stay open; the person will answer them in the Inbox. Don't re-ask them. ${inboxStillOpenRevise(2)}\` Do not ask them again unchanged.`,
    `- ${INBOX_ANSWERS_WAKE_LINE}`,
    "- A question is skipped only when the person chose to: a skip on its card comes back as `Skipped`, \"Skip them\" in the reply box as `Skipped by the person`. Do not wait on either; ask again if you still need it.",
    `- A reply that answers none of them (the person only wrote back, or sent annotations) leaves them all open and says so after their words: \`No questions answered yet; all N are still open. Don't re-ask them; the person will answer in the Inbox. ${inboxStillOpenRevise(2)}\` Do not ask them again unchanged: the answers come in a later reply.`,
    "- The person may react to your latest message with an emoji, a quick label. It reaches you about ten seconds later, and read_thread shows it on that message.",
    `- The person may press Re-ask: you get one message (with a wake: \`Plannotator Inbox: <subject> (<id>)\`, then \`${inboxReaskInstruction("both")}\`, which names only what the note lists) listing your questions and action items still open in the thread by id. Check each against where the work is now and send ONE message with \`reply_to\` that id: the ones still needed, asked again with the context the person needs today and a \`Replaces: <id>\` line in each block; the ids of those that no longer apply in \`supersedes\`, with a line on why. An action item still needed goes back as a \`:::action\` block with its \`Replaces: <id>\` line; one you saw done goes in \`done\`. Answers the person had picked come with it under "Answers to your questions": don't ask those again. Until you do, the old questions stay open and the thread waits on you.`,
    `- The person may mark a thread read, or move it to Done, without answering: its waiting questions and action items close unanswered, and you get one message from them that starts \`${INBOX_SET_ASIDE_HEADING}\` and lists them (questions as \`- Q1.\`, action items as \`- A1.\`). Do not wait on those and do not answer that message; ask again if you must.`,
    `- When the person marks one of your action items Done, Can't do it or Skip, it comes with their next reply, together with their words and answers: its first line says it (\`Did 1 action item.\`, \`Skipped 1 action item.\`, or joined to the answers' line: \`Answered 1 question, did 1 action item.\`), and a section \`## ${INBOX_ACTIONS_HEADING}\` after everything else has \`### A1. <what to do>\` and \`Done, 3:12 PM.\` or \`Skipped by the person, 3:12 PM.\` (and \`Note: …\` when they added one) or \`Can't do it: <their reason>\`; one you marked done yourself meanwhile reads \`You saw it done, 3:14 PM.\` with their note. Until they send, read_thread says it is in their reply draft, not sent yet. A last \`Still open: …\` line names what of that message still waits on them (don't ask those again). Go on with the work it unblocks; on Can't do it, find another way or ask. Skipped means the person chose not to do it: carry on without it where you can, say what stays blocked, and don't ask for it again unless they bring it up.`,
    "",
    QUESTION_AUTHORING_GUIDE.trimEnd(),
    "",
    // Here, not in the guide: the guide is send_message's description, which Claude Code cuts at 2,048 characters.
    "Keep choice labels plain; mark the pick only with the `Recommended:` line, never \"(Recommended)\" in a label. Keep the choices in their natural order and never move your recommendation first. " + INBOX_PROACTIVE_RULE + " " + INBOX_ASK_RECOGNISE_RULE + " " + INBOX_EARLIER_DECISION_RULE,
    "",
    "(In the Inbox the person's words come before the answers.)",
    "",
    "### Only in the Inbox",
    "",
    "Three more lines a question block can carry, each on its own line (the first other line is always the question):",
    "",
    `- \`Stopped: <why>\`: you cannot go on until this is answered. The person's list shows the thread first, under "${SECTION_LABEL("stopped")}". Add it only when you truly cannot go on; otherwise leave the line out. A negative value (\`no\`, \`none\`, \`n/a\`, a dash) means no stop, so never write \`Stopped: no\`.`,
    `- \`Holds up: <name>; <name>\`: you go on, and these pieces of work wait. The list shows it under "${SECTION_LABEL("holding")}", the most held-up first. An entry that is only \`none\` (or another negative word) holds nothing up.`,
    "- `Replaces: <message id>/<key>`: this question replaces an earlier one of the same thread (send with `reply_to` into that thread). The old card then reads \"Replaced\", links to this one, and can no longer be answered; a pick the person saved on it is never sent. A question the person has picked on is replaced only by `Replaces: <message id>/<key>@<n>`, the id a refusal gives; a plain id to it refuses the send. It is never read as the question, wherever it sits in the block. Get the key from read_thread; several ids may follow, separated by commas. An id that names no question of the thread refuses the whole send with `invalid_supersedes: …`. One that names a question no longer open is left as it is: the message is sent and the result says so. send_message's `supersedes` does the same for a whole message or when you ask nothing new.",
    "",
    "```markdown",
    INBOX_QUESTION_EXAMPLE,
    "```",
    "",
    "A question that replaces an earlier one:",
    "",
    "```markdown",
    INBOX_REPLACES_EXAMPLE,
    "```",
    "",
    "### Decision lines and picture choices",
    "",
    "Optional lines after the question, for a decision that needs them. Most questions need none of these. Write each at the block's own indent (an indented one under a choice is that choice's text); each is read once, is never context, and does not change the question's key:",
    "",
    "- `Stakes: <one sentence>`: what the choice affects, in product terms. The card shows it under the question. Give one whenever you write `Stopped:` or `Holds up:`; the send result reminds you when you did not.",
    `- ${INBOX_SHOWS_CLAUSE}. Put a long list under \`Details:\`, or in that file (context stays one to three sentences).`,
    "- `Why: <one line>`: why you recommend your answer, on its own line. Shown under the recommended choice.",
    "- `Reversible: no — <why>`: only when the answer cannot be taken back. `yes`, or no line, means it can.",
    `- ${INBOX_GOAL_ASSUMES_RULE}`,
    `- ${INBOX_DETAILS_RULE}`,
    "- A picture choice: `- [ ] Label — ![alt](path) consequence` (or a plain `- Label — ![alt](path)` bullet), on `:::question` and `:::question-multi`. The card draws the choices as pictures the person picks; the label stays required and is the answer you get back, the rest is the choice's description. Pictures are captured like the message's other images, and the send result names any that will not show.",
    "",
    "```markdown",
    INBOX_CONTRACT_EXAMPLE,
    "```",
    "",
    "### Before and after",
    "",
    "When a question proposes a change (wording, a screen, code, a setting, a behaviour), show it. Most questions need none of this; a new feature or a prototype has no before: send pictures instead.",
    "",
    "```markdown",
    INBOX_BEFORE_AFTER_EXAMPLE,
    "```",
    "",
    "Every form (several places, a version per choice, pictures and clips, new or removed), each with what the person sees: `plannotator inbox --help before-after`.",
    "",
    "### Trade-offs and prototypes",
    "",
    "Lines indented under a `- [ ]` choice (a plain `- Label` bullet would take them into its label), each optional, each read once. Write them only when they help the person pick:",
    "",
    "- `Pros: <item>; <item>` and `Cons: <item>; <item>`: what the option gives and what it costs, items split on `;`. The card keeps them in a Trade-offs line under Why that opens into a table, one row per option, Pros and Cons side by side. Give them for every option or for none.",
    "- `Prototype: <page>`: a page the person tries before picking that option; leave it off an option with nothing to show. \"Try prototype\" on the card opens it full window; they step between the options' pages and press Pick. The page is an HTML file you attach in the same send (send_message's `attachments`, its path written as there; it shows as sent), an https:// address you serve (`https://preview.example.com/checkout/b`; the person's browser loads it live, and the send result says when its headers forbid showing it inside another page), or the address of an app running on this computer (`http://localhost:5173/checkout?v=b`): the send is refused, naming the question and option, when nothing answers there, so start it first and keep it running until they answer. " + INBOX_PROTOTYPE_TRY_RULE + " Their comments on a page come back in the reply under that option's name.",
    "- One `Prototype: <page>` line at the block's own indent instead: one page that shows every option.",
    "",
    "```markdown",
    INBOX_TRADEOFFS_EXAMPLE,
    "```",
    "",
    "Here `proto/checkout-b.html` is in `attachments`, and the app runs on port 5173.",
    "",
    "### Action items only the person can do",
    "",
    INBOX_ACTION_GUIDE,
    "",
    "```markdown",
    INBOX_ACTION_EXAMPLE,
    "```",
    "",
    "The first line is the action item; every other line that is not `Where:`, `Run:`, `Stopped:`, `Holds up:`, `Watching:` or `Replaces:` is the why. An action item counts like an open question in the person's list (`Stopped:` puts the thread under \"" + SECTION_LABEL("stopped") + "\"), and its key starts with `a-`.",
    "",
    // A plan's Start makes its steps the agent's checklist: not while code review only, which lists no steps.
    ...(steps ? ["### A plan to start", "", INBOX_PLAN_HELP, ""] : []),
    "### Commands the person runs, and secrets",
    "",
    INBOX_RUN_GUIDE,
    "",
    "```markdown",
    INBOX_RUN_EXAMPLE,
    "",
    INBOX_SECRET_EXAMPLE,
    "```",
    "",
    "Each block draws as a card in the window and on the person's phone. Their reply after a run starts with \"" + INBOX_RUN_REPORT_HEADING + "\"; after a save, it names the secret only. In a viewer that does not know these blocks, each still reads as its title, its why and its command in a code block.",
    "",
    "Attach the files a question points to (send_message's `attachments`, here `[\"load-test.html\"]`) and link them from its context, as above: the link opens the file beside the thread; " + INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE + " A link to a file you did not attach shows as \"Not attached\". Add a screenshot (`![alt](path)`) when the question is about something visual.",
    "",
    "### Approval of a file",
    "",
    "Only when the person asked to sign off a file before you go on (a spec, a plan, a migration), name it in `approval`. Never add it on your own:",
    "",
    "```json",
    '{ "body": "The spec is ready. I build once you approve it.", "attachments": ["docs/spec.md", "src/draft.ts"], "approval": "docs/spec.md" }',
    "```",
    "",
    "The thread waits on the person like an open question. Their verdict comes back as a reply: \"I approved spec.md.\" or \"I reviewed spec.md and I am asking for changes\", with their comments. After a change, send the new version with `approval` again: an earlier approval does not cover it. If you no longer need it, take it back: a message in the thread with `\"supersedes\": [\"<message id>\"]`, the id of the message that asked. One file per message.",
    "",
    "## Connecting other agents",
    "",
    `Register the stdio server once per agent; each line names this binary. Only when the person asks you to set one up:`,
    "",
    ...HARNESSES.map((harness) => harnessHelpLine(harness, ctx)),
    "",
    `Once the person has turned the Inbox on here, the \`${INBOX_TOOL_NAME}\` tool is ${defaults}. \`PLANNOTATOR_INBOX_TOOL=1\` or \`0\` turns it on or off everywhere, and config.json \`inboxTool\` takes \`true\`, \`false\` or one per host (\`{ "pi": true }\`); the environment variable wins. Oh My Pi reads Pi's key (\`{ "pi": false }\` turns it off in both). A host decides once, at start (Claude Code, OpenCode and DeepSeek Harness when the process starts, Pi per session or \`/reload\`, Oh My Pi per session or \`/restart\`), and registers the tool only if the person has turned the Inbox on for this machine by then (their own \`plannotator inbox\`), Claude Code included. So the tool appears in sessions started after that, never in one already running. Once the Inbox is on here, a session with the tool also gets one line at its start saying when to use the Inbox; config.json \`inboxReminder\` (\`false\`, or one per host) turns that line off.`,
    "",
    "## A note in each agent's instructions",
    "",
    `Plannotator adds a short note about the Inbox to an agent's instructions, so it sends decisions and finished work here while the person is away. The Inbox adds it by itself for ${words(INBOX_NOTE_AUTO_AGENT_IDS.map((id) => INBOX_AGENT_LABELS[id]))}: don't ask about those. For ${words(INBOX_NOTE_AGENT_IDS.filter((id) => !INBOX_NOTE_AUTO_AGENT_IDS.includes(id)).map((id) => INBOX_AGENT_LABELS[id]))}, only with the person's yes: show them those rows, then run \`plannotator inbox --notes <ids>\` with only the agents they agreed to (comma-separated). A written note never overwrites a note the person edited, and the Inbox's Settings and \`plannotator uninstall\` remove it; Cursor's note is copied by hand instead, and Plannotator cannot see or remove that copy. On this computer:`,
    "",
    ...noteLines,
    "",
    "## Projects",
    "",
    "The Inbox makes one project per repository or folder, so one piece of work can show as two: a repository cloned twice, a folder left by an old worktree, two folders the person thinks of as one. When the person asks you to rename, combine, archive or delete projects, use these commands. Never change projects unless the person asked.",
    "",
    "```text",
    `${self} inbox projects list`,
    `${self} inbox projects rename <project> <name>`,
    `${self} inbox projects combine <project>... --into <project> [--name <name>]`,
    `${self} inbox projects separate <project>`,
    "```",
    "",
    `Name a project by its id (\`prj_…\`) or the name the window shows. Each change prints the command that undoes it; \`delete\` is permanent. Every verb, with an example: \`${self} inbox projects --help\`.`,
    "",
    "1. List first. Each project shows its id, folder and thread count, and what is combined into it. Suggested combines come last, from strong signals only (the same git origin, a folder left in another's worktrees folder, a plain folder whose every agent message was the work of the one repository inside it), each with the command to run. If the list says suggestions are still loading, list again in a moment before you say there is nothing to combine.",
    "2. Combine what the person asked for. If you are not sure two projects are one, ask them first: a suggestion is not their answer. The project after `--into` stays: it keeps its name and id, and its list shows the threads of both. A project already combined must be separated before it can go anywhere else.",
    "3. A change applies right away. No message, card or file moves, and agents go on sending from either folder as before.",
    "4. Tell the person what you changed, and that you can undo it.",
    "",
    "`separate` takes the project that went in, listed under \"Combined into it\", not the one that stayed. It works at any time, from any session, and gives back the project's name, its cards and its threads, the ones started since the combine too; the project it was in keeps its name. Combining never crosses computers.",
    "",
    ...INBOX_ROWS_HELP_SECTION,
    "",
    "## When the person asks you to turn a capability on or off",
    "",
    "The Inbox's capabilities are the switches in Settings → Capabilities. Turn one on or off when the person asks you to; not on your own initiative.",
    "",
    "```text",
    `${self} inbox capability`,
    `${self} inbox capability <capability> on|off [--thread <id>]`,
    "```",
    "",
    `- \`<capability>\`: ${INBOX_CAPABILITY_AGENT_IDS.map(code).join(", ")}. Without \`<capability>\` and \`on\` or \`off\`, it lists each one and whether it is on.`,
    "- A turn posts one line for the person (\"Turned on Routines.\"): in `--thread`, the thread you work in, when you pass it, else in a new thread in your project. Turned on, an action it serves reaches agents in their next session (a session's tools are listed once, at its start); from a shell it works now, and the result names the command.",
    "",
    // Swarm: only while it is on, so no other agent carries its words.
    ...(options.swarm === true ? [...INBOX_SWARM_HELP_SECTION, ""] : []),
    ...(options.severalInboxes === true ? [...inboxJoinHelpSection(self, board), ""] : []),
    ...(options.coordinators === true ? [...INBOX_COORDINATORS_HELP_SECTION, ""] : []),
    "## Scripting the Inbox",
    "",
    "When you have many Inbox calls to make, a tidy above all, put them in one script instead of making them one tool call at a time. Each call's whole result stays in your context; a script keeps only what it prints.",
    "",
    "```text",
    `${self} inbox call [--session <id>] <action> [<json> | -]`,
    "```",
    "",
    `- Actions: ${INBOX_CALL_ACTIONS.filter((action) => (steps || action !== "steps") && (scheduled || action !== "routine")).map(code).join(", ")}, with the arguments above as one JSON object. \`-\` reads the JSON from stdin, for PowerShell and for loops, where quoting JSON is painful. A stopped Inbox starts in the background.`,
    "- stdout is the result as one JSON value (the tool's structured result), so `jq` and scripts can read it. On failure stdout is empty, stderr says `<code>: <message>`, and the exit code is 1 (refused, or no Inbox) or 2 (bad usage: an unknown action, bad JSON). Test the exit code before you use the output.",
    "- Pass an `idempotency_key` on each `send_message` and `card` create, so a rerun cannot post twice. Only those two take one; moving a card again changes nothing.",
    "- Who you are: a Tidy gives you the exact `--session` value; pass it on every call. Otherwise the call is the session this shell names, and the same as your tool: your threads and cards, your name, the person's reply reaches you. Claude Code, Pi, Codex, Qwen Code and DeepSeek Harness each name theirs. A DeepSeek Harness subagent's shell names the session the subagent works for only while Plannotator's plugin runs its Inbox connection in that DSH (the inbox tool on, and the Inbox run once; the shell then has `DSH_PLANNOTATOR_SESSION_ID`); otherwise it names the subagent's own session. With neither, it is nobody in particular: `read_thread` and `card list` show every thread and card in the project, and a reply cannot find you. In a Claude Code or Pi session, a call with no `project_path` files under your session's project, as your tool does, whatever folder the shell is in; name `project_path` only for another project. The JSON cannot name a session. `session_ambiguous` means this shell was started inside another agent and carries both: pass `--session` with your own. `session_mismatch` means your `--session` is not the session this shell names, and nothing was sent. Never drop `--session` to get past it, that writes as the session the shell names: if the value is from your own Tidy, this shell is older than your session, so use a new shell or unset the variable the error names.",
    "",
    "## Commands and flags",
    "",
    "```text",
    INBOX_COMMAND_USAGE,
    // Thread steps from a shell (not while code review only).
    ...(steps ? ["", "  plannotator inbox steps [--session <id>] <thread> --json '<list>'", "                                  Your steps in a thread (see steps); '-' reads the list from stdin."] : []),
    // No line for a thread's canvas: an agent hears of it only from a reply sent from the canvas, whose last line
    // names `plannotator inbox canvas --help` (the owner, 2026-11-29).
    // Routines from a shell: one line whatever the setting, so an agent asked for one finds the command (its help says
    // they must be on).
    "", INBOX_ROUTINE_COMMAND_LINE,
    "```",
    "",
    "`--tailscale` is the person's choice: never add it to a start you run. The MCP server and the agent tools answer only on this computer.",
    "",
    "`plannotator inbox status` only reads; run it to check whether the Inbox is up (exit 0) or to find its address. Never run `plannotator inbox stop` or `restart` unless the person asks: other agents' sessions use the same Inbox. After a restart, connected sessions reconnect by themselves within seconds, and replies wait in the Inbox meanwhile.",
    "",
    "## Data and removal",
    "",
    "- Everything lives in Plannotator's data folder on this computer: threads by project and the versions of the files you sent. No command says where a file is on disk: `plannotator inbox files save <thread> --to <folder>` puts a copy where you want it.",
    "- The person deletes a thread or a project in the window's Settings.",
    "- `plannotator uninstall` keeps the data. `plannotator uninstall --purge` stops a running Inbox, then deletes it (if it cannot stop it, it says so and keeps the data).",
    "- Both remove the `plannotator-inbox` MCP entries `plannotator inbox` added to the agents on this computer (`plannotator uninstall --dry-run` lists them); an entry changed by hand to run something else is left.",
    "- Never run uninstall or edit these files for the person. Delete a thread or a project only when they ask.",
    "",
    ...INBOX_HELP_TOPICS_LINES,
    "",
  ].join("\n");
}
