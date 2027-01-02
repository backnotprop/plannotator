/**
 * Plannotator Inbox: the contract an agent connection (the Claude Code mod,
 * the Pi extension and the OpenCode plugin) shares with the Inbox server.
 *
 *  - The `plannotator_inbox` agent tool: ONE tool whose `action` is one of the
 *    Inbox's MCP tools. It is built from the tool list the running Inbox
 *    serves on `/mcp` (`tools/list`), read once at session start, so an older
 *    Inbox registers only what it offers. The descriptions are the Inbox's
 *    own, except the few long ones the tool words shortly
 *    (INBOX_AGENT_FIELD_DESCRIPTIONS), since Pi and OpenCode send the tool
 *    whole with every request. It is never an action on the `plannotator` tool, whose
 *    contract is about reviews and shared across hosts.
 *  - The bridge: the connection long-polls `INBOX_BRIDGE_POLL_PATH` with the
 *    registry's bearer token (loopback Host, no Origin, the pull-bridge
 *    pattern) and is handed one `reply` command per reply the person sent to
 *    a message of its session, and one `message` command per New message the
 *    person addressed to it; it posts `delivered` to `INBOX_BRIDGE_EVENT_PATH`
 *    once either entered the session as a turn. A poll also says where the
 *    session works and whether a turn runs (`project_path`, `started_at`,
 *    `busy`, `idle_since`), and a `state` event says when that changes: the
 *    Inbox's list of live sessions, the ones New message can reach.
 *  - The wake text: a stable first line, a stable fixed instruction line, the
 *    line naming the thread, then the person's words verbatim, framed as their
 *    answer or their message, then a closing line naming read_thread, search
 *    and --help.
 *
 * The CONTRACT section below is pure (no imports, no runtime APIs beyond the
 * language) because the Claude Code mod can import only its own folder: it
 * keeps a byte-for-byte copy in `apps/hook/hooks/mod/inbox-contract.ts`, and
 * `inbox-contract.test.ts` there fails when the two differ (edit here, then
 * run `bun scripts/regen.ts`). The server imports the path constants from here.
 */

/** The folder name of one session's claim on one delivery (`inbox/claims/`): a moved reply is a new delivery for the next session. */
export function inboxClaimName(replyId: string, session: string): string {
  return `${replyId}.${session.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120)}`;
}

/**
 * The stop notice of a thread handed to another session goes by its own id, not the reply's. A connection only keeps the
 * id and reports it, so what any connection or wake keeps per id (settled, claims, a T3 request), and its report, can
 * never stand for the person's words when the reply moves back to that session. Older connections included.
 */
export function inboxStopNoticeId(replyId: string): string {
  return `${replyId}-stop`;
}

/** The reply a stop notice's id belongs to; null for any other id. */
export function inboxStopNoticeReply(id: string): string | null {
  return id.length > '-stop'.length && id.endsWith('-stop') ? id.slice(0, -'-stop'.length) : null;
}

// --- CONTRACT (copied byte for byte into apps/hook/hooks/mod/inbox-contract.ts; edit packages/shared/inbox/connection.ts, then run bun scripts/regen.ts) ---

/** The agent tool every connection registers. */
export const INBOX_TOOL_NAME = 'plannotator_inbox'

/**
 * The Inbox MCP tools the agent tool may carry, in the order it lists them.
 * Only those the running Inbox offers become actions; an Inbox without one
 * (an older binary) simply has no such action.
 */
export const INBOX_TOOL_ACTIONS = [
  'send_message',
  'read_thread',
  'search',
  'resolve_message',
  'snooze_thread',
  'rename_thread',
  'add_rule',
  'thread_pulls',
  'submit_guide',
  'get_guide_brief',
  'card',
  'steps',
  'routine',
] as const

export type InboxToolAction = (typeof INBOX_TOOL_ACTIONS)[number]

/**
 * The action the Inbox no longer has, and what a call to it answers: an older
 * plugin, skill or note may still name it. `/mcp` answers it as a tool result
 * and `inboxToolCall` as a refusal, in the Inbox's `<snake_code>: <message>`.
 */
export const INBOX_REMOVED_ACTION = 'wait_for_reply'

export const INBOX_REMOVED_ACTION_TEXT =
  'action_removed: The Plannotator Inbox no longer has wait_for_reply. Go on with your work or end your turn. If the reply does not arrive in this session by itself, call read_thread with the thread_id later.'

/**
 * Arguments the connection fills itself, on the Inbox tools that take them:
 * the session's working folder, the host's real session id, and who the
 * person sees. They never appear in the agent's schema, except
 * `project_path` (INBOX_AGENT_PROJECT_PATH).
 */
export const INBOX_FILLED_ARGUMENTS = ['project_path', 'agent_session', 'agent_host', 'agent_name'] as const

export type InboxFilledArguments = Record<(typeof INBOX_FILLED_ARGUMENTS)[number], string>

/**
 * The one filled argument an agent may set itself: the repository or folder
 * a call is about, when it is not the folder the session started in (a
 * message about another repository). Optional in the agent's schema; absent,
 * the connection fills the session's folder (the Claude Code mod: where the
 * session started, which a shell `cd` never moves). The connection resolves a
 * relative path against the current working folder and refuses a path that
 * is not an existing folder before anything reaches the Inbox.
 */
export const INBOX_AGENT_PROJECT_PATH = 'project_path'

export const INBOX_AGENT_PROJECT_PATH_DESCRIPTION =
  'The repository or folder this is about; defaults to the folder your session started in. Pass it only when the message is about another repository or folder.'

/** Why an agent's `project_path` is refused before any folder is looked at, or null when its shape passes. */
export function inboxProjectPathShapeRefusal(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return 'project_path: a folder path (absolute, or relative to your working folder).'
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'project_path: no control characters or line breaks.'
  if (value.length > 4096) return 'project_path: at most 4096 characters.'
  return null
}

/**
 * The `_meta` key a connection sets to `true` on its `tools/call` when the
 * person's reply reaches this session as a turn by itself (the session's wake
 * runs). The send tools then say the reply arrives by itself. Without it (the
 * stdio shim, a raw MCP client, OpenCode 1, an older connection) they say to
 * read the thread later. An older Inbox ignores it.
 */
export const INBOX_WAKES_META_KEY = 'ai.plannotator/inbox-wakes'

/**
 * The `_meta` key a connection sets on a send (`send_message`,
 * `submit_guide`) to the absolute folder the agent works in now, when that is
 * not the `project_path` it filled: the Claude Code mod files a session's
 * messages under the folder it started in, while a shell `cd` moves the
 * agent. Relative `attachments`, and the body's relative images and links
 * (the message's `base_path`), then resolve there, where they resolved before
 * the project stopped following the `cd`. Never sent with a `project_path`
 * the agent named (its relative paths stay relative to it). An older Inbox
 * ignores it; the mod also makes relative attachments absolute itself.
 */
export const INBOX_WORKING_FOLDER_META_KEY = 'ai.plannotator/working-folder'

/**
 * The `tools/call` params for an Inbox tool call: `wakes` when this session's
 * replies arrive as turns, `workingFolder` (INBOX_WORKING_FOLDER_META_KEY)
 * when the agent works outside the filled `project_path`.
 */
export function inboxToolCallParams(
  call: { name: string; arguments: Record<string, unknown> },
  options: { wakes: boolean; workingFolder?: string; subagent?: { id: string; name: string } },
): Record<string, unknown> {
  const meta: Record<string, unknown> = {
    ...(options.wakes ? { [INBOX_WAKES_META_KEY]: true } : {}),
    ...(options.workingFolder ? { [INBOX_WORKING_FOLDER_META_KEY]: options.workingFolder } : {}),
    ...(options.subagent ? { [INBOX_SUBAGENT_META_KEY]: options.subagent } : {}),
  }
  return { name: call.name, arguments: call.arguments, ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}) }
}

/**
 * The rule for a write into a thread an agent may only remember (the
 * misfiled-thread AAR, 2026-10-27: a thread id kept across a context
 * compaction sent seven messages into the wrong thread). In reply_to's and
 * read_thread's descriptions, the agent tool's reply_to, the note in each
 * agent's instructions and the session's thread list.
 */
export const INBOX_REPLY_TO_CHECK = 'Before reply_to into a thread you have not read in this context window, call read_thread with no id and match the subject.'

/**
 * How an issue or PR ref in a message links (a bare `#104` meant for another
 * repo once linked into the thread's project). In send_message's `body`, the
 * agent tool's `body`, and `plannotator inbox --help` / `card --help`.
 * `owner/repo#123` links on the project's own forge, so a GitHub ref from a
 * GitLab project needs its URL.
 */
export const INBOX_REF_LINK_RULE = "A bare #123 links to this project's repository (where your session started, or `project_path`), even in a message about another repo; a word before it (`docs #12`, `docs PR #12`) does not change that. For any other repo's issue or PR, write owner/repo#123 (its `git remote -v`) or its full URL in every mention, repeats and choices too; relaying another agent's report, rewrite its bare refs. In a GitLab project, a GitHub one needs its URL."

/** The card's `say` and `you`: a pointer to the rule on `body`, not the rule again (every request carries both). */
export const INBOX_REF_LINK_POINTER = "Refs link as in send_message's body."

/**
 * The `_meta` key a connection sets to `true` on the read_thread list it reads
 * for the session's thread list (`inboxSessionThreadsParams`), not a call the
 * agent made: the Inbox makes no project for a folder it does not know, and
 * the rows do not count as the session having looked at those threads
 * (send_message's warning line). An older Inbox ignores it.
 */
export const INBOX_PEEK_META_KEY = 'ai.plannotator/inbox-peek'

/** How many of the session's open threads the thread list names (the rest are counted). */
export const INBOX_SESSION_THREADS_MAX = 5

/** The longest subject or name the thread list prints, in characters. */
const SESSION_THREAD_TEXT_MAX = 80

/**
 * The `tools/call` params for the session's open threads: read_thread with no
 * id, as the session itself would list them (its own threads and the ones the
 * person tagged it in, open only), marked as a peek.
 */
export function inboxSessionThreadsParams(projectPath: string, session: string): Record<string, unknown> {
  return {
    name: 'read_thread',
    arguments: { project_path: projectPath, agent_session: session, limit: INBOX_SESSION_THREADS_MAX },
    _meta: { [INBOX_PEEK_META_KEY]: true },
  }
}

/**
 * Whether an Inbox's `/api/inbox/health` answer (parsed JSON) is the
 * registry's Inbox (`serverSession`) and honours the peek mark (`peek: true`,
 * additive). The session's thread list is read only from such an Inbox: an
 * older one ignores the mark, so the read would make a project for every
 * folder that compacts or resumes.
 */
export function inboxHealthPeeks(health: unknown, serverSession: string): boolean {
  const value = health && typeof health === 'object' ? (health as { serverSession?: unknown; peek?: unknown }) : null
  return !!value && value.serverSession === serverSession && value.peek === true
}

/**
 * The thread list's last line: where the rest of the Inbox's context is (the
 * owner's ask, 2026-10-27). The list shows only this session's open threads;
 * every thread and older ones are a read_thread list or a search away.
 */
export const INBOX_SESSION_THREADS_MORE = 'More: read_thread with no id lists every thread (asked_by "anyone", include_resolved); search finds older ones by words (all_projects).'

/**
 * What a coordinator reads under every message of the person's and after a compaction, so it holds when the guide it
 * read once is gone (docs/agent-guides/inbox-coordinator.md, "A manager, not a worker").
 */
export const INBOX_COORDINATOR_MANAGES =
  'You run the work; you do not do it. Answer the person first: one line that says you have it, what you understood and who is on it. Then hand it out: every change, fix, test run and check goes to an agent, however small, and nothing you run yourself takes longer than a minute. Then end your turn: the Inbox wakes you when an agent has something.'

/**
 * The session's open threads as a few short lines for the agent's context
 * (after a compaction, on a resume), or null when there are none or the
 * result is not a read_thread list. One line per thread: its id, subject,
 * name, open questions, whether the person wrote something unread, and the
 * last activity. Never a message body. Then INBOX_SESSION_THREADS_MORE.
 * `result` is the read_thread list's MCP result (its `structuredContent`).
 */
export function inboxSessionThreadsText(result: unknown, toolName: string = INBOX_TOOL_NAME): string | null {
  const structured = (result as { structuredContent?: unknown } | null)?.structuredContent as { threads?: unknown; total?: unknown } | undefined
  if (!structured || !Array.isArray(structured.threads)) return null
  const oneLine = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    // Invisible and direction-changing characters go (zero-width, bidi marks, overrides and isolates,
    // the BOM); control characters (C0, DEL, C1) and line or paragraph separators become a space.
    const flat = value
      .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!flat) return null
    return JSON.stringify(flat.length > SESSION_THREAD_TEXT_MAX ? `${flat.slice(0, SESSION_THREAD_TEXT_MAX - 1)}…` : flat)
  }
  const time = (value: unknown): string | null =>
    typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value) ? `${value.slice(0, 10)} ${value.slice(11, 16)}Z` : null
  const lines: string[] = []
  let coordinates: string | null = null
  for (const row of structured.threads.slice(0, INBOX_SESSION_THREADS_MAX)) {
    const thread = row as Record<string, unknown> | null
    const id = thread?.thread_id
    if (typeof id !== 'string' || !/^msg_[0-9A-Za-z]{26}$/.test(id)) continue
    const parts = [`- ${id}`, oneLine(thread!.subject) ?? '(no subject)']
    const name = oneLine(thread!.thread_name)
    if (name) parts.push(`name ${name}`)
    const questions = thread!.questions as { open?: unknown } | undefined
    const open = typeof questions?.open === 'number' && questions.open > 0 ? questions.open : 0
    if (open > 0) parts.push(`${open} open question${open === 1 ? '' : 's'}`)
    if (thread!.unread === true) parts.push('the person wrote something you have not read')
    // Your steps there (approval "inbox-thread-steps"): the Inbox lists them for every agent (not while code review only).
    const steps = thread!.steps as { done?: unknown; total?: unknown } | undefined
    if (typeof steps?.done === 'number' && typeof steps.total === 'number' && steps.total > 0) parts.push(`steps ${steps.done}/${steps.total}`)
    const at = time(thread!.last_at)
    if (at) parts.push(`last ${thread!.last_author === 'person' ? 'the person' : 'an agent'} ${at}`)
    if (thread!.you_coordinate === true) coordinates = id
    lines.push(parts.join(' · '))
  }
  if (lines.length === 0) return null
  const total = typeof structured.total === 'number' && structured.total > lines.length ? structured.total : lines.length
  const count = total > lines.length ? `${lines.length} of ${total}, newest first` : `${lines.length}`
  const check = INBOX_REPLY_TO_CHECK.replace('call read_thread', `call ${toolName} read_thread`)
  return [`Your open Plannotator Inbox threads in this project (${count}). ${check} ${INBOX_SESSION_THREADS_CHANNEL}`, ...lines, INBOX_SESSION_THREADS_MORE, ...(coordinates ? [`You are the coordinator in ${coordinates}. ${INBOX_COORDINATOR_MANAGES}`] : [])].join('\n')
}

/** The bridge routes on the Inbox server (bearer token, loopback Host, no Origin). */
export const INBOX_BRIDGE_POLL_PATH = '/api/inbox/bridge/poll'
export const INBOX_BRIDGE_EVENT_PATH = '/api/inbox/bridge/event'
/** The longest the server holds a poll open. */
export const INBOX_BRIDGE_POLL_MAX_MS = 25_000

/** One tool as the Inbox's `tools/list` describes it. */
export interface InboxToolInfo {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Only the writing style's key (INBOX_WRITING_STYLE_META_KEY), when the Inbox names one. */
  _meta?: Record<string, unknown>
}

/** The tools in a `tools/list` result that the agent tool can carry, in INBOX_TOOL_ACTIONS order. */
export function parseInboxToolList(result: unknown): InboxToolInfo[] {
  const listed = result && typeof result === 'object' ? (result as { tools?: unknown }).tools : undefined
  if (!Array.isArray(listed)) return []
  const byName = new Map<string, InboxToolInfo>()
  for (const item of listed) {
    if (!item || typeof item !== 'object') continue
    const tool = item as { name?: unknown; description?: unknown; inputSchema?: unknown; _meta?: unknown }
    if (typeof tool.name !== 'string' || !(INBOX_TOOL_ACTIONS as readonly string[]).includes(tool.name)) continue
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? (tool.inputSchema as Record<string, unknown>) : { type: 'object' }
    const style = tool._meta && typeof tool._meta === 'object' ? (tool._meta as Record<string, unknown>)[INBOX_WRITING_STYLE_META_KEY] : undefined
    byName.set(tool.name, {
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      inputSchema: schema,
      ...(typeof style === 'string' ? { _meta: { [INBOX_WRITING_STYLE_META_KEY]: style } } : {}),
    })
  }
  return INBOX_TOOL_ACTIONS.flatMap((name) => {
    const tool = byName.get(name)
    return tool ? [tool] : []
  })
}

function propertiesOf(tool: InboxToolInfo): Record<string, Record<string, unknown>> {
  const properties = tool.inputSchema.properties
  return properties && typeof properties === 'object' ? (properties as Record<string, Record<string, unknown>>) : {}
}

function isFilled(name: string): boolean {
  return (INBOX_FILLED_ARGUMENTS as readonly string[]).includes(name)
}

/** The first sentence of a description (up to the first ". " or line break). */
function leadOf(description: string): string {
  const line = description.split('\n', 1)[0] ?? ''
  const stop = line.search(/\.\s/)
  return (stop >= 0 ? line.slice(0, stop + 1) : line).trim()
}

/**
 * Chat or Inbox, never a guess at whether the person is watching (the owner,
 * 2026-10-27: an agent raised an Inbox decision again as a blocking question
 * in the chat when the person typed there). A decision in the Inbox stays
 * there; the chat may say what waits there (redundancy is fine), but never
 * asks it again with a blocking question tool. Fixed text: the agent tool's
 * lead and the Inbox's server instructions carry it whole; the reminder, the
 * session's thread list, the note and `plannotator inbox --help` say the same.
 */
export const INBOX_CHANNEL_RULE =
  "A decision in the Inbox stays there: when the person writes in the chat, say what waits and link its thread, but never also ask it in the chat with a blocking question tool (AskUserQuestion or similar). Ask in the chat only about something new they raised there that needs no pictures or files, or when they ask."

/**
 * The session's thread list says it too (after a compaction, on a resume):
 * the decisions in these threads stay there.
 */
export const INBOX_SESSION_THREADS_CHANNEL = "Their decisions stay in these threads: when the person writes in the chat, say what waits and link the thread, but never also ask it in the chat with a blocking question tool (AskUserQuestion or similar)."

/** When to use the Inbox. Fixed text: the agent tool's lead and the Inbox's server instructions carry it whole. */
export const INBOX_USE_RULE =
  "Use it for a decision truly theirs (taste, intent, money, risk, no way back: a :::question block), finished long work (short, pictures inline, files attached), or when they ask. If you can undo it, decide it yourself and say so in a line."

/**
 * Separate work, separate threads (the owner, 2026-10-29: an agent given new
 * work in its chat kept posting into an old thread on a related subject). The
 * owner's sentence, word for word, without more instruction around it: the
 * `thread` field says how. Fixed text, one wording everywhere: the agent
 * tool's lead and the Inbox's server instructions (INBOX_AGENT_RULES), the
 * reminder, the note, `plannotator inbox --help`, the skill and every
 * `/plannotator-inbox` briefing (tests/inbox-guidance-parity.test.ts).
 */
export const INBOX_THREAD_RULE = "One thread per work stream, unless the person says otherwise."

/**
 * Saving the person's preferences as their rules (the owner's words, 2026-12-14): the reminder, the note and the
 * `plannotator` skill, never the agent tool's lead. `add_rule` saves one (packages/server/inbox-dont-ask.ts).
 */
export const INBOX_PREFERENCES_RULE =
  "When the person tells you how they want something handled from now on, or keeps answering the same kind of question the same way, save it as one of their rules with add_rule, then act on it instead of asking."

/**
 * Follow through, without pinging (the owner, 2026-10-27: an agent promised
 * the person pictures "coming" and left them unsent for an hour, held
 * questions "to batch them" and never sent them, and left the person's last
 * message in a thread unanswered). The owner's own words (typos fixed,
 * "the person" as everywhere else): no ban on progress, and no clauses that
 * over-specify it; instructions to a model are kept to the spirit. Fixed
 * text, one wording everywhere: the agent tool's lead, the Inbox's server
 * instructions, the reminder, the note, `plannotator inbox --help` and the
 * skill (tests/inbox-guidance-parity.test.ts). Reworded by the owner on
 * 2026-12-09 (still no ban on progress): say it succinctly and high level,
 * since the person's attention is limited, and keep the checklist current.
 * The checklist sentence goes only where `steps` is offered (not while code
 * review only): `inboxFollowThroughRule`.
 */
export const INBOX_FOLLOW_THROUGH_CORE_RULE =
  "Be proactive about Inbox updates and replies the person would want. Don't withhold important updates or decisions or batch them for later, but be succinct and high level: their attention is limited, so optimize for it."

/** The follow-through rule where the `steps` action is offered: the core rule, then the checklist sentence. */
export const INBOX_FOLLOW_THROUGH_RULE = `${INBOX_FOLLOW_THROUGH_CORE_RULE} Keep the checklist (steps) current.`

/** The follow-through rule for words that list `steps` only when `steps` (InboxAgentWords.action("steps")) says so. */
export function inboxFollowThroughRule(steps: boolean): string {
  return steps ? INBOX_FOLLOW_THROUGH_RULE : INBOX_FOLLOW_THROUGH_CORE_RULE
}

/**
 * What an agent decides itself and what it asks (the owner, 2026-12-15: "Users give the intent. Agents should be
 * instructed to do it and only come back with decisions that need true decision-making"). Fixed text: the reminder, the
 * note, every `/plannotator-inbox` briefing, the skill; INBOX_PROACTIVE_RULE says it in full on send_message's `body`.
 */
export const INBOX_DECIDE_RULE =
  "When your recommendation is clear and can be undone, act on it and say so in a line that starts `Decided:`. Ask what turns on their taste, intent, money or risk, what is sent or published in their name, and what can't be undone; never ask whether to merge or ship what they approved. Say which request of theirs a question comes from; if there is none, don't ask unless money, data or something permanent is at risk. Say in one line what you left undone."

/** A subagent's results go to the agent that started it, not to the person. Fixed text. */
export const INBOX_SUBAGENT_RULE = "If another agent started you, report to it instead."

/**
 * What a Claude Code subagent is told as it starts, while the Inbox shows subagents (experimental switch `subagents`).
 * Claude Code hands a subagent the Inbox tool's name alone, so no rule in the tool's own words reaches it; only this.
 * `direct`: this session's connection hands an answer to the subagent that asked.
 */
export function inboxSubagentNote(tool: string, direct: boolean): string {
  return [
    "Plannotator Inbox: the person follows your work there, as a worker of your own beside the agent that started you. A short lookup with nothing to decide needs nothing here.",
    `It takes the tool ${tool}; when only its name is listed, load it with ToolSearch before you start. Without it, skip this.`,
    "- A job of three steps or more: send your checklist before the first step, with action \"steps\" (a few plain steps), and again each time a step starts or ends.",
    `- A decision only the person can make, however small the job: before you report, ask it yourself with action "send_message" as a :::question block, and go on with the rest. Say in your report that you asked. ${direct ? "The answer comes to you, even after you reported." : "The answer goes to the agent that started you."}`,
    "Your result still goes to the agent that started you, not to the Inbox.",
  ].join("\n")
}

/**
 * The rules every agent gets with the tool or the MCP server, in one string:
 * the agent tool's lead and the Inbox's server instructions carry it whole,
 * so the two can never word them differently.
 */
export const INBOX_AGENT_RULES = `${INBOX_USE_RULE} ${INBOX_THREAD_RULE} ${INBOX_CHANNEL_RULE} ${INBOX_FOLLOW_THROUGH_RULE} ${INBOX_SUBAGENT_RULE}`

/**
 * What the agent tool says, before the per-action lines. Fixed text. Room for
 * INBOX_THREAD_RULE under Claude Code's 2,048 characters came from this first
 * sentence's ", without blocking this session", restored in shorter form as
 * "nothing blocks" by shortening the help line, and from get_guide_brief's lead.
 */
export const INBOX_TOOL_LEAD =
  `The Plannotator Inbox on this machine: message the person, get their answer later; nothing blocks. ${INBOX_AGENT_RULES}`

/**
 * For a person who uses the Inbox for code review only (config.json `inboxReviewOnly`): this one sentence takes the
 * place of INBOX_USE_RULE, INBOX_THREAD_RULE, INBOX_CHANNEL_RULE and INBOX_FOLLOW_THROUGH_RULE, the rules that ask
 * for other traffic. NOT YET APPROVED BY THE OWNER: the one place to change it (the mod's copy is pasted from here).
 */
export const INBOX_REVIEW_ONLY_RULE =
  "The person uses it for code review only: use it for a review they ask you for, and to answer them in a review's thread; anything else, ask in the chat."

/** The rules a code-review-only person's agents get with the tool or the MCP server, in one string. */
export const INBOX_REVIEW_ONLY_AGENT_RULES = `${INBOX_REVIEW_ONLY_RULE} ${INBOX_SUBAGENT_RULE}`

/** What the agent tool says, before the per-action lines, for a code-review-only person. */
export const INBOX_TOOL_LEAD_REVIEW_ONLY =
  `The Plannotator Inbox on this machine: message the person, get their answer later; nothing blocks. ${INBOX_REVIEW_ONLY_AGENT_RULES}`

/**
 * `plannotator inbox --help`, directly under "## When to use it", while code review only (WORDS B3, review-only mocks
 * rounds 1-2, 2026-11-23). Nothing else in the guide changes: the line says which part applies.
 */
export const INBOX_HELP_REVIEW_ONLY_LINE =
  "On this computer the person uses the Inbox for code review only: use it for a review they ask you for, and to answer them in a review's thread; anything else, ask in the chat."

/** The one-time dialogs that offer a full-Inbox feature: never offered while code review only. */
export const INBOX_FULL_INBOX_REVEALS: readonly string[] = ['list_default', 'inboxes', 'board', 'routines', 'snooze', 'priority', 'personal_agents', 'bro']

/** The agent actions a full-Inbox feature adds (the Board's `card`, the Checklist's `steps`): not listed while code review only, whatever the feature's own switch says. */
export const INBOX_FULL_INBOX_ACTIONS: readonly string[] = ['card', 'steps']

/**
 * Everything this computer's agents are told about the Inbox that depends on how the person uses it, in one place
 * (`inboxAgentWords`): the server, the `plannotator` CLI, the Claude Code mod (its copy, `inboxAgentWordsOf`) and every
 * plugin host build their words from it, never from the setting itself.
 */
export interface InboxAgentWords {
  /** The person uses the Inbox for code review only here (config.json `inboxReviewOnly: true`). */
  reviewOnly: boolean
  /** The agent tool's lead. */
  lead: string
  /** The rules in the MCP server's instructions. */
  rules: string
  /** A session-start reminder may go (each host's own switch still decides). */
  reminder: boolean
  /** The person's own reminder and rules (Settings → Prompts) may ride the MCP instructions. */
  personText: boolean
  /** The Inbox note may be in agents' instructions files (written by itself, or kept there). */
  notes: boolean
  /** The line `--help` adds under "When to use it", or null. */
  helpLine: string | null
  /** The tool's "The Board … is off" line, when no `card` action is listed. */
  boardOffNote: boolean
  /** Whether this one-time dialog may be offered. */
  reveal: (id: string) => boolean
  /** Whether this agent action (or its field) may be listed. */
  action: (name: string) => boolean
}

const FULL_INBOX_WORDS: InboxAgentWords = {
  reviewOnly: false,
  lead: INBOX_TOOL_LEAD,
  rules: INBOX_AGENT_RULES,
  reminder: true,
  personText: true,
  notes: true,
  helpLine: null,
  boardOffNote: true,
  reveal: () => true,
  action: () => true,
}

const REVIEW_ONLY_WORDS: InboxAgentWords = {
  reviewOnly: true,
  lead: INBOX_TOOL_LEAD_REVIEW_ONLY,
  rules: INBOX_REVIEW_ONLY_AGENT_RULES,
  reminder: false,
  personText: false,
  notes: false,
  helpLine: INBOX_HELP_REVIEW_ONLY_LINE,
  boardOffNote: false,
  reveal: (id) => !INBOX_FULL_INBOX_REVEALS.includes(id),
  action: (name) => !INBOX_FULL_INBOX_ACTIONS.includes(name),
}

/**
 * The agent words for this computer, from its config.json (docs/agent-guides/inbox-review-only.md). Code review only is
 * `inboxReviewOnly: true` alone: it keeps Code review on by itself, so no second switch can end it.
 */
export function inboxAgentWords(config: { inboxReviewOnly?: unknown } | null | undefined): InboxAgentWords {
  return config?.inboxReviewOnly === true ? REVIEW_ONLY_WORDS : FULL_INBOX_WORDS
}

/**
 * Fixed text: how a reply comes back. The connection delivers the person's
 * reply to a message this session sent as a new turn once the session is idle.
 * Host-neutral: Claude Code frames the turn as the plugin's message, Pi and
 * OpenCode 2 as a user message, and all three carry the wake's first line.
 */
export const INBOX_TOOL_WAKE_NOTE =
  "A reply arrives in this session by itself once it is idle, headed `Plannotator Inbox: <title> (<reply id>)`: end your turn or keep working. To answer it, send_message with reply_to set to that reply id, never one from memory."

/**
 * Fixed text, the description's last line: where everything the tool's short
 * field descriptions leave out lives (the full question guide, every field,
 * examples), so an agent that needs more reads it once instead of every
 * request carrying it.
 */
export const INBOX_TOOL_HELP_NOTE = "Every field and question syntax: `plannotator inbox --help`."

/**
 * Fixed text, one line: the agent tool's description carries it while the
 * Inbox lists no `card` action, the Board being off (approval "inbox-board",
 * the owner's answer of 2026-10-27: agents get one short line saying the
 * Board exists, and `plannotator card --help`). With the Board on, the card
 * action's own line says it and this one is left out.
 */
export const INBOX_TOOL_BOARD_OFF_NOTE = "The Board (cards for work that outlasts a reply) is off until the person turns it on; see `plannotator card --help`."

/**
 * Thread steps (approval "inbox-thread-steps", 2026-11-03): the owner's
 * approved text word for word, after `steps: `. It rides the `steps` field's
 * description (a field description does not count toward Claude Code's 2,048
 * characters; the owner chose this over a cut description) and is the MCP
 * tool's description. Served to every agent whatever the person's Checklist
 * switch says (config.json `inboxSteps` only hides it in the window); never
 * while code review only.
 */
export const INBOX_STEPS_LEAD =
  "The person's checklist for this thread, only for multi-step work you're both aligned on. Start one when the person gives the go-ahead on work with several steps. High-level steps, a few plain words each; never your own to-do list. The whole list each call. status: todo, doing, done, waiting (on the person), dropped (say why in note). Update each step as it starts and ends; notifies no one."

/** The agent tool's line for the `steps` action (the owner, 2026-11-07): short, so the description stays under 2,048. */
export const INBOX_STEPS_ACTION_LINE = "person's checklist for multi-step work you're aligned on (see the steps field)."

/** The `steps` field (the action's, and send_message's while steps are on): the approved text, then where a list goes before there is a thread. */
export const INBOX_STEPS_FIELD_DESCRIPTION = `steps: ${INBOX_STEPS_LEAD} No thread yet: send it with the send_message that starts one.`

export interface InboxStepsWake {
  done: number
  total: number
  doing: string | null
  stale?: { days: number; open: { step: string; status: string }[] }
}

/**
 * The wake's one line on a reply in a thread where the session keeps steps
 * (approval "inbox-thread-steps", amended 2026-11-07, approved text): "Your
 * checklist here: 3 of 6 done; doing: X. If you're still working on this,
 * keep it current." Without a step in progress,
 * the `doing` part is left out.
 */
export function inboxStepsWakeLine(steps: InboxStepsWake): string {
  if (steps.stale) {
    const { days, open } = steps.stale
    return `Your checklist here is out of date: nobody changed it for ${days} ${days === 1 ? 'day' : 'days'}, and it still shows ${open.length === 1 ? 'this step' : 'these steps'} as open: ${open.map((s) => `"${s.step}" (${s.status})`).join(', ')}. Fix it now with the steps action: send the whole list (read_thread shows it) with each of these set to done, waiting (on the person) or dropped, or to doing or todo if it is still yours to do. If the work is over, clear the list with [].`
  }
  return `Your checklist here: ${steps.done} of ${steps.total} done${steps.doing ? `; doing: ${steps.doing}` : ''}. If you're still working on this, keep it current.`
}

/**
 * A thread's PRs (approval "inbox-pr-binding", 2026-11-08; the owner's
 * approved text, word for word). send_message's `pulls` field: through the
 * MCP server's field, every connection's `plannotator_inbox` tool carries it.
 */
export const INBOX_PULLS_FIELD_DESCRIPTION =
  "Pull/merge requests this thread is responsible for: added to the thread, so the person sees their live state on its row. You own your thread's list. Full refs, any repo: `owner/repo#123` (GitHub), `group/sub/project!45` (GitLab), or the URL (Bitbucket: the URL only). Pass it when you open or take on one for this work, not on later messages. Merged ones stay. To remove one that is no longer part of the work, or add without a message: action thread_pulls."

/** The `thread_pulls` tool's description (approved text). The agent tool lists the name only (INBOX_AGENT_ACTIONS_NO_LINE). */
export const INBOX_THREAD_PULLS_DESCRIPTION =
  "A thread's pull/merge requests: `add`, `remove`, or neither to list them with live state and who added each. The thread's agent owns the list; the person can change it too."

/** The `thread_pulls` tool's `add` field (approved text). */
export const INBOX_THREAD_PULLS_ADD_DESCRIPTION = "PRs to add, any number in one call (a whole stack, or related ones), as send_message's `pulls`."

/** The `thread_pulls` tool's `remove` field (approved text). */
export const INBOX_THREAD_PULLS_REMOVE_DESCRIPTION =
  'PRs to take off: no longer part of this work (moved elsewhere, abandoned). Not merged ones; they stay. ["all"] takes off every one.'

/**
 * The wake's one line when the person changed the thread's PRs since the
 * session last saw them (approved text): "The person changed this thread's
 * PRs: added northwind/design-tokens#88; removed northwind/web-app#1305."
 * An edit alone never wakes anyone: the line rides the next wake.
 */
export function inboxPullsWakeLine(changes: { added: readonly string[]; removed: readonly string[] }): string {
  const parts = [
    ...(changes.added.length > 0 ? [`added ${changes.added.join(', ')}`] : []),
    ...(changes.removed.length > 0 ? [`removed ${changes.removed.join(', ')}`] : []),
  ]
  return `The person changed this thread's PRs: ${parts.join('; ')}.`
}

/** A command's `pulls_changed` as the wake may print it, or null (absent, empty, or not the Inbox's shape). */
function wakePullsChanged(value: unknown): { added: string[]; removed: string[] } | null {
  if (!value || typeof value !== 'object') return null
  const list = (v: unknown): string[] | null => {
    if (!Array.isArray(v) || v.length > 20) return null
    const out: string[] = []
    for (const item of v) {
      // One ref each, no control or separator characters: it goes into the session's prompt.
      if (typeof item !== 'string' || item.length === 0 || item.length > 300 || /[\p{Cc}\p{Zl}\p{Zp}\s,;]/u.test(item)) return null
      out.push(item)
    }
    return out
  }
  const { added, removed } = value as Record<string, unknown>
  const a = list(added ?? [])
  const r = list(removed ?? [])
  if (!a || !r || a.length + r.length === 0) return null
  return { added: a, removed: r }
}

/**
 * The wake's one line when the person's reply answers the receiving session's
 * questions in a thread where that session has no checklist yet, whatever the
 * person's Checklist switch says (the owner, 2026-11-09: "when the person
 * answers questions"). Never on a plain reply or a 👍; never once the session has a
 * list there.
 */
export const INBOX_STEPS_START_WAKE_LINE = "If these answers start work with several steps, start a checklist here (the steps action). If not, skip it."

/**
 * The wake's paragraph on a reply that carries the person's answers (its "## Answers to your questions" section;
 * approved 2026-11-15), before the PR and checklist lines.
 */
export const INBOX_ANSWERS_WAKE_LINE =
  'An answer that asks something back or thinks out loud is not a pick: read it back and wait for a yes. A yes covers that question only.'

/** Where the agent reads the person's words: the one place it moved finished work to Done (10 of 10 runs, 0 of 10 from the tool's text alone). */
export const INBOX_DONE_WAKE_LINE = 'When the work here is over, move the thread to Done with resolve_message. Not when you just sent something they may want changed.'

/** A command's `steps` as the wake may print it, or null (absent, or not the Inbox's shape). */
function wakeSteps(value: unknown): InboxStepsWake | null {
  if (!value || typeof value !== 'object') return null
  const { done, total, doing, stale } = value as Record<string, unknown>
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 12
  if (!count(done) || !count(total) || total === 0 || done > total) return null
  // One line, no control or separator characters: it goes into the session's prompt.
  const line = (text: unknown) => (typeof text === 'string' ? text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '')
  const { days, open } = (stale && typeof stale === 'object' ? stale : {}) as Record<string, unknown>
  const left = (Array.isArray(open) ? open.slice(0, 12) : [])
    .map((one) => ({ step: line(one?.step), status: line(one?.status) }))
    .filter((one) => one.step !== '' && ['todo', 'doing', 'waiting'].includes(one.status))
  const old = typeof days === 'number' && Number.isInteger(days) && days >= 1 && left.length > 0
  return { done, total, doing: line(doing) || null, ...(old ? { stale: { days, open: left } } : {}) }
}

/**
 * Actions with no line in the agent tool's description: the name in `action`
 * and its field's description say what they do, and a field description does
 * not count toward the 2,048 (the owner: do not grow the main description).
 * `routine` too (the owner, 2026-11-24): with the Board, the Checklist and
 * Routines on, its line would pass Claude Code's 2,048 and cut off the
 * `--help` line; `plannotator routine --help` says the rest.
 */
export const INBOX_AGENT_ACTIONS_NO_LINE: readonly string[] = ['snooze_thread', 'rename_thread', 'add_rule', 'thread_pulls', 'routine']

/**
 * Before saying something was never discussed (approved 2026-11-15): the MCP search tool's description and --help's
 * search. Not on the agent tool's search line: with steps on, the description would pass Claude Code's 2,048 characters.
 */
export const INBOX_SEARCH_FIRST_RULE = 'Search before you say something was never discussed.'

/**
 * The agent tool's own line for an action whose Inbox lead is long (the
 * description must stay under Claude Code's 2,048 characters, and every Pi and
 * OpenCode request carries it).
 */
export const INBOX_AGENT_ACTION_LEADS: Readonly<Record<string, string>> = {
  send_message: "Message the person (markdown); with no reply_to or thread, it starts a new thread.",
  resolve_message: "Archive a thread once nothing in it is left to read or answer, or its questions moved (moved_to).",
  // An Inbox through 0.29.61 archives on it: INBOX_DONE_LEAD is for one whose own words say Done.
  // What a read shows lives on `thread_id` (a field description does not count toward the 2,048).
  read_thread: 'Read a thread (thread_id); with no id, list your threads (asked_by "anyone": all).',
  search: 'Find messages by words, older ones too (read-only).',
  get_guide_brief: "How to write a guided review, with a worked submit_guide call.",
  card: "A Board card for work that outlasts this reply: create it, then move it and say where it is as the work moves.",
  steps: INBOX_STEPS_ACTION_LINE,
}

/** resolve_message in the plugins' bundled list, used until an Inbox has run here: true of one that archives and of one that has Done. */
export const INBOX_ARCHIVE_TOOL_DESCRIPTION =
  'Archive the thread a message belongs to for the person; use it only when nothing in it is left for them to read or answer, or when you moved its questions to another thread (moved_to). resolved: false reopens it.'

/** resolve_message on an Inbox that moves the thread to Done. A plugin can be newer than its Inbox, so the Inbox's own words decide. */
const INBOX_DONE_LEAD = 'Move a thread to Done: nothing left to do, wait for or ask; or its questions moved (moved_to).'
const agentLeadOf = (tool: InboxToolInfo): string =>
  tool.name === 'resolve_message' && tool.description.includes("the person's Done list") ? INBOX_DONE_LEAD : (INBOX_AGENT_ACTION_LEADS[tool.name] ?? leadOf(tool.description))

/** A prototype is tried before it is sent (the owner approved these words 2026-11-15): after the option lines' `Prototype:`, and in --help's. */
export const INBOX_PROTOTYPE_TRY_RULE = 'Open it and click through its main flow yourself before you send it.'

/** Showing the person what they asked for and what they will see (approved 2026-11-15): on every copy of send_message's body, before the pictures rule. */
export const INBOX_SHOWING_RULE =
  'When you show the person their own idea, use their words for it; if it changed, say how and why. When work starts from their request, say what they asked first. Name a part of the screen as the person sees it, and show it. To show what happens after a click, use numbered pictures in order, or a video.'

/** The last line of every copy of send_message's body (approved 2026-11-15). */
export const INBOX_REREAD_RULE = 'Reread the body once before you send; check each date and duration.'

/**
 * After "Ask only what you cannot decide alone" on the agent tool's body, and on the MCP `body` (approved 2026-11-15).
 * Not in core's QUESTION_AUTHORING_GUIDE: send_message's MCP description carries the guide, and Claude Code's
 * 2,048-character cut would drop its `- [x]` rule; --help and llms.txt carry it after the guide.
 */
export const INBOX_ASK_RECOGNISE_RULE = 'Ask only about things the person would recognise from using the product; decide the rest and say so in a `Decided:` line.'

/**
 * A question that goes against an earlier decision says so (the understanding brief, 2026-12-15: from the card alone 0 of
 * 12 readers noticed, with one added line 12 of 12). After INBOX_ASK_RECOGNISE_RULE on the MCP `body` and in
 * --help; the agent tool's short body has it in its example's context line. Not in core's guide, for the same cut.
 */
export const INBOX_EARLIER_DECISION_RULE = 'When a choice goes against something the person already decided, say in the question what they decided and which choice changes it.'

/**
 * Right before "Ask only what you cannot decide alone" on the agent tool's body, and before INBOX_ASK_RECOGNISE_RULE
 * wherever that rule rides (the MCP `body`, --help, llms.txt). The owner's pick "One short sentence", approved
 * 2026-12-09 (Inbox thread "Questions I shouldn't have to answer").
 */
export const INBOX_PROACTIVE_RULE = "The person gives the intent and you carry it out. When your recommendation is clear and can be undone, do it and say so in a line of its own: `Decided: <what you chose, and how it can be undone>`. One line, once, per choice the person could have wanted to make, never for progress or how the code works; the Inbox keeps these lines where they can look them up. Ask what turns on their taste, intent, money or risk, what is sent or published in their name, and what can't be undone, even when you have a recommendation. Never ask whether to merge or ship what they approved, whether you understood them, or whether a line of wording you can change later is right. A question names the request of theirs it comes from, in their words, linked when it is in the Inbox (`[your message](#thread=<id>&msg=<id>)`). What you or another agent proposed is not their request. With no request to name, don't ask: decide it, or leave it and say in one line what you left. Still ask when money, data or something that can't be undone is at risk."

/**
 * Closing out threads whose questions moved (the owner, 2026-11-20: "if it combines any previous threads, then it
 * should like close out the previous threads on its own"; approved 2026-11-21, the last sentence 2026-11-22): an agent that
 * gathers questions from other threads into one archives each old thread with resolve_message's `moved_to`, which
 * writes nothing in it, instead of a withdrawal message that makes every old thread "New since you looked"; the
 * Inbox tells those threads' agents quietly, and it passes the person's answers on. On every copy of send_message's
 * `supersedes`, and in --help.
 */
export const INBOX_MOVED_TO_RULE =
  "When you gather questions from other threads into one thread, archive each old thread with resolve_message and moved_to instead of writing a withdrawal into it. Pass the person's answers on to the agents whose threads you archived this way."

/** resolve_message's `moved_to` (approved 2026-11-22, with INBOX_MOVED_TO_RULE): the MCP field, so every host's copy, and --help. */
export const INBOX_MOVED_TO_FIELD_DESCRIPTION =
  "After you asked this thread's open questions again in another thread (one that gathers several): that thread's id, or a message id in it. It must be an open thread of this project where you asked a question. The person then sees a link to it on the archived thread; nothing is written there, and it does not show as new."

/** The end of every copy of send_message's `thread` field (approved 2026-11-15): INBOX_THREAD_RULE says when, this says how. */
export const INBOX_THREAD_NEW_ISSUE_RULE =
  'A new big issue gets its own thread, even when it came up in another: ask its questions there, and say where they went in the old one.'

/**
 * Pictures sit where they are discussed (the owner, 2026-11-02: agents sent
 * a message's screenshots and the pictures of its options as attachments at
 * the bottom, so the person had to scroll there to see what each option
 * was). Fixed text: the agent tool's `body` field, the MCP server's `body`
 * field and `plannotator inbox --help` carry it whole.
 */
/**
 * Option lines (approval "inbox-question-tradeoffs"; DRAFT words, awaiting the owner's OK): `Pros:`, `Cons:` and
 * `Prototype:` under a `- [ ]` choice, and a question's own `Prototype:` line. On every copy of send_message's body.
 */
export const INBOX_OPTION_LINES_RULE =
  `Indented under a \`- [ ]\` choice (not a plain bullet), only when it helps the person pick: \`Pros: <item>; <item>\` and \`Cons: <item>; <item>\` (the card lines them up across options), and \`Prototype: <page>\`, a page they try before picking: an HTML file you also attach, an https:// address you serve, or the http://localhost address of an app you are running (the send is refused if it does not answer). ${INBOX_PROTOTYPE_TRY_RULE} One \`Prototype:\` line at the block's own indent is one page for all the options.`

/**
 * `Shows:` (words approved by the owner 2026-12-09, PR #4835): every picture or file the decision is about, one line
 * each with why it matters (the card draws them all). On every copy of send_message's body and in --help.
 */
export const INBOX_SHOWS_CLAUSE =
  '`Shows: ![alt](path) <why it matters>` or `Shows: [name](file) <why it matters>`, one line each, for the pictures or files it is about'

/**
 * `Goal:` and `Assumes:` (words approved by the owner 2026-12-09, PR #4835): the card shows the Goal as the first badge
 * row under the prompt and its context, and each assumption under Why with a "Not true?" the person can press. Optional: no send is refused or nudged for lacking
 * them. On every copy of send_message's body and in `plannotator inbox --help`, right after the other optional lines.
 */
export const INBOX_GOAL_ASSUMES_RULE =
  "On a decision that stops you, holds up work or can't be undone, you may add `Goal: <what the person wants from this, in their words>` and `Assumes: <thing>; <thing>`: at most three things you take for granted that would change your recommendation if wrong."

/**
 * `Details:` (words approved by the owner 2026-12-09, PR #4835): a long list the person needs goes in the block, last
 * before the choices, and the card folds it (`packages/core/question-details.ts`). Right after INBOX_GOAL_ASSUMES_RULE.
 */
export const INBOX_DETAILS_RULE =
  'When the person needs a list or more than a few sentences to decide (what a delete removes, the files a change touches), put it in the block, last before the choices, under `Details: <what it holds, in a few words>`; the card folds it. The card is often shown alone, without the message around it: what it asks about, pictures too, goes inside the block, never "as listed above" or "like these pictures".'

/**
 * The scenario table (approval "question-scenario-table", words approved by the owner 2026-11-23): when the best
 * choice depends on the situation, a table after `Why:`. On every copy of send_message's body, right after the
 * option lines.
 */
export const INBOX_SCENARIO_TABLE_RULE =
  'When the best choice depends on the situation, add a table after `Why:`: a row per situation the person would recognise (not per cost), a column per choice headed with its label word for word, each cell `<verdict> — <detail>`. Leave out a row where every choice does the same; skip the table when one choice wins in every case.'

/**
 * A question about a screen shows it (the person, 2026-12-16: "I can't answer a question without the context"): first on
 * every copy of send_message's body, before its first example. QUESTION_AUTHORING_GUIDE (core, which cannot import this
 * file) holds the same words; tests/inbox-guidance-parity.test.ts keeps the two equal.
 */
export const INBOX_SCREEN_RULE =
  "Asking about a screen? Put its pictures inside `:::question`: each look to pick is a picture choice, `- [ ] A · Label — ![Label](path) what changes`, with today's screen at most once, as its own choice when keeping it is an option, else as `Shows: ![Today](path)`. Only one small change asked yes or no uses `Where:` in words with `Before: ![Old](path)` and `After: ![New](path)` per changed place, never above several choices."

/**
 * The same rule in one line, for the session reminder and the note in an agent's instructions file.
 */
export const INBOX_SCREEN_REMINDER_RULE =
  'About a screen? Put its pictures in the block: one per choice and Today at most once; Where/Before/After only for one small yes-or-no change.'

export const INBOX_PICTURES_RULE =
  'Pictures go in the body where you write about them, `![alt](/abs/path.png)`, never only in `attachments`; do not also attach one the body shows. Sound and video files written the same way play in place. When the person picks between looks (designs, variants, today\'s screen against a redesign), write about the options inside the question, not above it: each option is a picture choice, `- [ ] A · Label — ![alt](path) what it means`, its own picture inside it and what you would say about it as its description; a choice with nothing to show (both, none yet) stays plain text. Above the question, one or two sentences at most; the label comes back. A mock that ends on a screen the product already has shows a real screenshot of that screen.'

/**
 * A question that proposes a change (approval "before-after", the Versions card; words approved by the owner,
 * 2026-11-18): `Where:`, `Before:` and `After:`, per place and per choice. Narrowed 2026-12-16 (the coordinator, for
 * the person, who called a Where/Before/After stack above three text choices "extremely confusing"): one change asked
 * yes or no, or a version of words, code or a setting per choice; looks are picture choices (INBOX_SCREEN_RULE). On every copy of send_message's body,
 * after the pictures rule.
 */
export const INBOX_CHANGE_RULE =
  'A question that proposes one change, asked yes or no (words their users read, code, a setting, a small change on a screen), shows it: `Where: <what it is and where the person sees it>`, then `Before:` and `After:`, each the whole sentence, paragraph or screenshot it sits in (the card marks the change; `Before: none` when nothing is there). Several places: repeat the three lines per place. A choice that is its own version of words, code or a setting gets its own `After:` (and `Before:`) under it; looks to pick between are picture choices instead, never a `Before:`/`After:` stack above the choices. A new feature or a prototype skips these (send pictures), and so does a choice the person never sees, such as a library. More forms (several places, pictures, a version per choice): `plannotator inbox --help before-after`.'

/**
 * When an agent sends a plan (a `:::plan` block, the Inbox's plan card; words approved by the owner, 2026-12-10):
 * only when the person asked to plan first. Its own paragraph on every copy of send_message's body, after the action
 * item's; it ends by naming the help topic that prints the block's syntax (INBOX_PLAN_HELP, core inbox-plan-words.ts).
 */
export const INBOX_PLAN_GUIDE =
  'When the person asks you to plan first or to get their go-ahead before you build, keep writing your full plan as a file and attach it, then add the plan\'s 3–7 short steps on top so they can read the short version and press Start. Otherwise don\'t send a plan: just do the work or ask. Syntax: `plannotator inbox --help plan`.'

/**
 * Options another agent designs (the owner approved these words 2026-11-11, from the clean-room eval of picture
 * choices): ask it for what each option needs, then send its options as one question, not its report. On every copy
 * of send_message's body, after the option lines.
 */
export const INBOX_DELEGATED_OPTIONS_RULE =
  'When another agent designs the options for you, ask it for, per option: a label, one screenshot, one HTML file that shows only that option, what it means, pros and cons; when it returns a report, send its options as one question as above, not the report.'

/**
 * Question cards (the owner, 2026-12-17: "I'm sick and tired of reviewing question cards that do not have the context
 * in them"): whether to ask at all, and a card that starts over for someone who has forgotten the work, one per message.
 * Every other line a card can carry is in `plannotator inbox --help questions`. The first part of send_message's `body`
 * on every host (INBOX_BODY_GUIDE). Agents fail mid-thread, where the person already uses their nicknames, not on a
 * first card: test a change there.
 */
export const INBOX_CARD_GUIDE = [
  "Ask only what is theirs to decide: taste, intent, money, risk, anything in their name or that can't be undone. Decide the rest and say so in one line: `Decided: <what, and how to undo it>`. Never ask whether to merge or ship what they approved, or whether you understood them.",
  "",
  "One decision per card, one card per message: two decisions are two messages. The card is shown alone, on a phone, to someone who has forgotten this work, even if they answered you an hour ago and use your nicknames themselves. So every card starts over, in plain sentences without headings: the thing asked about, where it is in the product and what it does today; the request that started the work, quoted and linked (not their latest reply, not a coordinator's words; read the thread if you don't have it); what each choice changes for the people who use the product, and what it undoes of something they decided. Asking to run something? Show the exact command. If it can be seen, show a picture of today and one in every choice; take the missing ones.",
  "",
  "Keep it under about 120 words before the choices: cut what doesn't change the choice, never what they'd have forgotten.",
  "",
  "Then reread the block. Each nickname, code, #number, \"above\", \"same as\" or \"those …\" becomes what it stands for.",
  "",
  ":::question",
  "When should the email telling fern-api customers that v1 ends on March 1 go out?",
  "",
  "Today v1 customers learn of the end only from the docs page. You asked to \"give people a clear date\" ([your message](#thread=t_1&msg=m_1)), so an email goes from your address to the 1,240 accounts that used v1 this month. The migration guide it links to is half written.",
  "",
  "Stakes: an email can't be unsent.",
  "",
  "- [ ] Now — 10 weeks' notice, but its guide link is a stub until Friday",
  "- [ ] Friday — 9 weeks' notice, and the link works",
  "",
  "Recommended: Friday",
  "Why: a week less notice costs little; a dead link costs trust.",
  ":::",
  "",
  "Pictures: `Shows: ![Today](path) <what to look at>`; in a choice, `- [ ] A · Label — ![Label](path) what changes`. When true: `Holds up: <work that waits>`, `Stopped: <why you can't go on>`. `:::question-multi` takes several picks, `:::question-text` free text. Choices stay in their natural order, the recommended one never moved first; never add an Other choice. More lines (Pros/Cons, Before/After, Details, tables, Replaces): `plannotator inbox --help questions` (MCP: `inbox_help`, topic `questions`).",
].join('\n')

/** Every block the person acts on besides a question, in short; the syntax is in `plannotator inbox --help`. */
export const INBOX_BODY_BLOCKS = [
  "`:::action`: only a true blocker the person must do outside this chat (approve a deploy, sign in): first line the order, then why, each command in its own ``` block; never a decision, work you can do or status.",
  '',
  INBOX_PLAN_GUIDE,
  '',
  INBOX_REF_LINK_RULE,
  '',
  INBOX_REREAD_RULE,
].join('\n')

/** send_message's `body` on every host: the MCP server's (SEND_BODY_DESCRIPTION) and the agent tool's, one text. */
export const INBOX_BODY_GUIDE = `The message, markdown. A \`:::question\` block renders as a card the person answers later.\n\n${INBOX_CARD_GUIDE}\n\n${INBOX_BODY_BLOCKS}`

/** Where an option's HTML mock goes (approved with the rule above): the `attachments` field's clause after "beside the thread", on every copy. */
export const INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE =
  "an HTML mock of one option of a question goes on that choice's `Prototype:` line instead."

/** The `attachments` field's line on pictures (fixed text, on every copy of the field). */
export const INBOX_ATTACHMENTS_PICTURES_LINE =
  'Screenshots and pictures go in the body instead (`![alt](path)`); attach what the person should open or click through.'

/** send_message's `approval` field (one file of `attachments` the person approves; the owner's words, 2026-12-09). */
export const INBOX_APPROVAL_FIELD_DESCRIPTION =
  "Only when the person asked to approve a file before you go on: name that one file of `attachments` here. They get Approve and Send Feedback on it, and their verdict comes back as a reply. Never add it on your own. To ask again after a change, send the new version the same way. If you no longer need it, take it back: name that message's id in `supersedes`."

/**
 * send_message's `look` and `look_name` (Review, docs/agent-guides/inbox-review.md): what the person sees of finished
 * work, kept in one place with its earlier versions. A forgotten word loses no picture (core inbox-looks.ts).
 */
export const INBOX_LOOK_DESCRIPTION =
  "Only on a message whose pictures show the finished thing the person gets, never a draft or choices to pick from. `picked`: they chose this look before you built it. `different`: it came out another way than they chose; say in your first sentence what they chose and why this differs. `redone`: they did not like the last one, and this is it again. `new`: anything else. Put the before and the after in the body, with the words before and after in their alt text; when there was nothing before, just the result.";

export const INBOX_LOOK_NAME_DESCRIPTION =
  "With `look`, only when this thread shows the person more than one thing: what this one is (\"The phone list\"), not which version. A new version of it takes the same name.";

/**
 * Bro mode's line (approval "bro-mode", 2026-11-05; the owner's own words, and only the owner changes them), now the
 * default writing style (packages/shared/inbox/writing-style.ts): on for everyone until the person changes or clears
 * it. An older module or plugin finds it by this exact sentence, so rewording it makes theirs drop it.
 */
export const INBOX_BRO_LINE =
  "Don't use jargon and speak coherently. State things more simply and concisely, like one human talking to another. Don't drop important details, especially if the user asks for them."

/**
 * The key of send_message's `_meta` in `tools/list` that holds the writing style its `body` carries, exactly: how a
 * reader finds any text the person wrote, not only the default sentence. Agents never read `_meta`.
 */
export const INBOX_WRITING_STYLE_META_KEY = 'ai.plannotator/writing-style'

const BODY_START = 'The message, markdown.'

/** A `body` description with the writing style right after its first words; an empty style leaves it as it is. */
export function inboxBodyWithStyle(description: string, style: string): string {
  // A function, so a `$&` or `$1` in the person's text stays as written.
  return style ? description.replace(BODY_START, () => `${BODY_START} ${style}`) : description
}

/**
 * The writing style a listed tool's `body` carries: the text its `_meta` names, else the default sentence (an older
 * Inbox's Bro mode, or a list that lost its `_meta`), else '' (off).
 */
export function inboxServedWritingStyle(tool: InboxToolInfo): string {
  const body = propertiesOf(tool).body?.description
  if (typeof body !== 'string') return ''
  const named = tool._meta?.[INBOX_WRITING_STYLE_META_KEY]
  if (typeof named === 'string' && named !== '' && body.includes(`${BODY_START} ${named}`)) return named
  return body.includes(`${BODY_START} ${INBOX_BRO_LINE}`) ? INBOX_BRO_LINE : ''
}

/**
 * A remembered tool list as it reads with the writing style off: only a running Inbox can say what it is, and a list
 * kept from one that had it must not outlive the person changing or clearing it.
 */
export function inboxToolsWithoutStyle(tools: InboxToolInfo[]): InboxToolInfo[] {
  return tools.map((tool) => {
    const style = inboxServedWritingStyle(tool)
    const { _meta: _dropped, ...plain } = tool
    if (!style) return plain
    const properties = plain.inputSchema.properties as Record<string, { description?: unknown }>
    const body = properties.body!
    const description = (body.description as string).replace(`${BODY_START} ${style}`, BODY_START)
    return { ...plain, inputSchema: { ...plain.inputSchema, properties: { ...properties, body: { ...body, description } } } }
  })
}

/**
 * A tool list no running Inbox just served (remembered from a stopped one, or bundled with a host) as it reads with
 * `style`, this computer's writing style now (`inboxWritingStyleOfConfigText` of its config.json): the text the list
 * was kept with goes first, so a change or a clear made since holds, and the default is there before the Inbox runs.
 * Named in `_meta` only when it is not the default sentence, as a running Inbox names it.
 */
export function inboxToolsWithStyle(tools: InboxToolInfo[], style: string): InboxToolInfo[] {
  return inboxToolsWithoutStyle(tools).map((tool) => {
    const body = propertiesOf(tool).body
    if (!style || tool.name !== 'send_message' || typeof body?.description !== 'string' || !body.description.includes(BODY_START)) return tool
    return {
      ...tool,
      inputSchema: { ...tool.inputSchema, properties: { ...propertiesOf(tool), body: { ...body, description: inboxBodyWithStyle(body.description, style) } } },
      ...(style === INBOX_BRO_LINE ? {} : { _meta: { [INBOX_WRITING_STYLE_META_KEY]: style } }),
    }
  })
}

/** The most characters the writing style may hold (a few sentences); a longer one is refused on save and ignored on read. */
export const INBOX_WRITING_STYLE_MAX = 400

/**
 * Characters a person cannot see, which have no place in one line of a tool description: controls (`\p{Cc}`), format
 * characters (`\p{Cf}`: zero-width ones, bidi marks and isolates, the soft hyphen, the byte-order mark, interlinear
 * annotation marks, musical formatting, tag characters), and the blank or invisible letters `\p{Cf}` leaves out: the
 * combining grapheme joiner, the Hangul fillers, the Khmer inherent vowels, the Mongolian free variation selectors and
 * every variation selector. Deliberately, emoji sequences lose their joiner (U+200D) and presentation selector (U+FE0F),
 * so a family or a red heart shows as its plain parts: acceptable in a line agents read, and the price of keeping every
 * invisible character out.
 */
const INBOX_WRITING_STYLE_HIDDEN = /[\p{Cc}\p{Cf}\u{34F}\u{115F}\u{1160}\u{17B4}\u{17B5}\u{180B}-\u{180F}\u{3164}\u{FE00}-\u{FE0F}\u{FFA0}\u{E0100}-\u{E01EF}]/gu

/**
 * The person's writing style as agents get it: one paragraph (every run of white space, line breaks too, is one
 * space), no hidden characters, trimmed, no leading `#` or `:` run (a heading or a `:::` directive) and no `:::`
 * anywhere. Never longer than it came.
 */
export function cleanInboxWritingStyle(text: string): string {
  // U+FEFF is white space to `\s` but invisible: it goes with the hidden characters, not as a space.
  let out = text.replace(/[^\S\u{FEFF}]+/gu, ' ').replace(INBOX_WRITING_STYLE_HIDDEN, '').replace(/\s+/g, ' ').trim()
  // A heading's `#`s or a directive's colons at the start (again after each strip: "# ::: x").
  for (let before = ''; before !== out; ) {
    before = out
    out = out.replace(/^(?:#+|:{2,})\s*/, '')
  }
  // A `:::` anywhere in the one line reads as nothing to a markdown parser mid-line, but is never needed: two colons stay.
  return out.replace(/:{3,}/g, '::')
}

/**
 * The writing style in effect (config.json `inboxWritingStyle`): the person's own (an empty string is off) when it is
 * set and within the cap; otherwise Bro mode's old switch decides once, `false` (turned off on purpose) off; otherwise
 * the default sentence, on for everyone.
 */
export function inboxWritingStyleOf(config: { inboxWritingStyle?: unknown; inboxBro?: unknown } | null | undefined): string {
  if (typeof config?.inboxWritingStyle === 'string') {
    const own = cleanInboxWritingStyle(config.inboxWritingStyle)
    if (own.length <= INBOX_WRITING_STYLE_MAX) return own
  }
  return config?.inboxBro === false ? '' : INBOX_BRO_LINE
}

/** `inboxWritingStyleOf` from config.json's text, for a host that reads the file itself: one that does not parse sets nothing. */
export function inboxWritingStyleOfConfigText(text: string | null | undefined): string {
  let config: unknown = null
  try {
    // As the real loader does (config.ts): a file saved "UTF-8 with BOM" must read the same stopped as running.
    config = text ? JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) : null
  } catch {
    config = null
  }
  return inboxWritingStyleOf(config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : null)
}

/**
 * Default prompt added only when a session runs in the background (for example `claude --bg`, issue #6131):
 * the person reads the Inbox, not the terminal.
 */
export const INBOX_BACKGROUND_PROMPT_DEFAULT =
  'This session runs in the background; the person reads the Plannotator Inbox, not the terminal. Put all reports, questions and summaries in the Inbox only, write no progress text between tool calls, and end the turn with no terminal text or one short line such as "Sent to Inbox". If the Inbox is off or a send fails, write to the terminal.'

/** The most characters the background-session prompt may hold; longer text is refused on save and ignored on read. */
export const INBOX_BACKGROUND_PROMPT_MAX = 2000

/**
 * The background-session prompt in effect (config.json `inboxBackgroundPrompt`): the person's own (an empty or
 * blank string is off) when it is set and within the cap; otherwise the default text.
 */
export function inboxBackgroundPromptOf(config: { inboxBackgroundPrompt?: unknown } | null | undefined): string {
  if (typeof config?.inboxBackgroundPrompt === 'string') {
    if (config.inboxBackgroundPrompt.trim() === '') return ''
    if (config.inboxBackgroundPrompt.length <= INBOX_BACKGROUND_PROMPT_MAX) return config.inboxBackgroundPrompt
  }
  return INBOX_BACKGROUND_PROMPT_DEFAULT
}

/** `inboxBackgroundPromptOf` from config.json's text, for a host that reads the file itself. */
export function inboxBackgroundPromptOfConfigText(text: string | null | undefined): string {
  let config: unknown = null
  try {
    config = text ? JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) : null
  } catch {
    config = null
  }
  return inboxBackgroundPromptOf(config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : null)
}

/**
 * The agent tool's own words for the fields whose Inbox description is long
 * (the MCP server's are written for a raw MCP client, which has no other
 * guide): every Pi and OpenCode request carries the tool whole, so these keep
 * only what an agent needs to call it well, and `plannotator inbox --help`
 * keeps the rest. Keyed by action, then field: applied only to a field that
 * action of the running Inbox offers (a field several actions share is
 * described once, from the first action that has it, `send_message` for `body`;
 * one in INBOX_AGENT_FIELDS_PER_ACTION, by each action).
 */
export const INBOX_AGENT_FIELD_DESCRIPTIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  send_message: {
    body: INBOX_BODY_GUIDE,
    reply_to: `A message id: post this as a reply in that message's thread. ${INBOX_REPLY_TO_CHECK}`,
    thread: `A short thread name, one line: the same name in this project is the same open thread, across sessions. With no thread and no reply_to, the message starts a new thread; to add to a thread, reply_to its latest message or use the same thread name. Ignored with reply_to, except when you are asked to name a thread the person started: then it names that thread, once. ${INBOX_THREAD_NEW_ISSUE_RULE}`,
    supersedes: `Your own questions in this thread that are still open (read_thread state open or picked) and no longer apply: a newer message replaces them. "<message id>/<key>" for one, "<message id>" for all of that message's, as a list of strings, e.g. ["msg_…/q-…"]; send with reply_to into their thread. With one question in this message it replaces them, otherwise they read "No longer applies". One the person has picked on is not replaced by a plain id, so their pick is never lost: the send is refused, so reply instead, or, only when your work changed the question, use the \`<message id>/<key>@<n>\` the refusal gives. ${INBOX_MOVED_TO_RULE}`,
    done: 'Your own open action items (`:::action`) in this thread that you saw done yourself, e.g. the deploy you watch is Ready: "<message id>/<key>" (key a-…); send with reply_to into their thread. The card says you saw it done; nothing is sent to the person.',
    attachments: `Files to show the person beside the message, absolute or relative to project_path: a plan, an HTML mock, code, a video, any file. ${INBOX_ATTACHMENTS_PICTURES_LINE} Link one from the body (\`[the mock](mock.html)\`) to open it beside the thread; ${INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE} Their comments on the files come back in the reply. Folders and .env files are refused.`,
  },
  read_thread: {
    thread_id: 'A thread id. read_thread shows its open questions, its PRs, the newest messages in full, and earlier ones one line each.',
  },
  submit_guide: {
    guide: "The guide in get_guide_brief's output_schema, as an object or its JSON.",
    snapshot: 'Instead of guide and patch: a complete Plannotator guide snapshot, as an object or its JSON.',
  },
}

/**
 * The fields that mean something else per action (`name`: rename_thread's new thread name, routine's few words the
 * person knows it by; `subject`: rename_thread's new subject, send_message's and submit_guide's for a new thread;
 * `inbox`: a new thread's, a new card's):
 * the actions that say the same words share them, and each set of words follows its actions ("(rename_thread) …
 * (routine) …"). Where every action says the same, it reads as any field ("(send_message, submit_guide) …"). Every
 * other shared field is described once, from its first action.
 */
export const INBOX_AGENT_FIELDS_PER_ACTION: readonly string[] = ['name', 'subject', 'inbox']

/**
 * The one-line reminder a session that has `plannotator_inbox` gets once, at
 * its start (the Claude Code mod's first-prompt context, Pi's hidden
 * before_agent_start message, OpenCode's fixed system line), when the
 * `inboxReminder` switch allows it. Fixed text: it sits in the cached prompt
 * prefix and must never change within a session. For hosts with the wake
 * (the reply comes back as a turn). The follow-through rule sits right after
 * the send, before anything about the chat, so it reads as about the Inbox.
 */
export const INBOX_REMINDER_TEXT =
  `Plannotator Inbox is on: when you finish long work, or need a decision that is truly the person's, send it with plannotator_inbox send_message (each decision as a \`:::question\` block) and keep going. ${INBOX_DECIDE_RULE} ${INBOX_FOLLOW_THROUGH_RULE} ${INBOX_SCREEN_REMINDER_RULE} ${INBOX_THREAD_RULE} ${INBOX_PREFERENCES_RULE} Their reply comes back here. A decision in the Inbox stays there: when the person writes here, say what waits and link its thread, but never also ask it in the chat with a blocking question tool (AskUserQuestion or similar). Run \`plannotator inbox --help\` for how it works.`

/**
 * The same line for a host without the wake (OpenCode 1): the reply does not
 * come back by itself there, so it says to read the thread.
 */
export const INBOX_REMINDER_TEXT_NO_WAKE =
  `Plannotator Inbox is on: when you finish long work, or need a decision that is truly the person's, send it with plannotator_inbox send_message (each decision as a \`:::question\` block) and keep going. ${INBOX_DECIDE_RULE} ${INBOX_FOLLOW_THROUGH_RULE} ${INBOX_SCREEN_REMINDER_RULE} ${INBOX_THREAD_RULE} ${INBOX_PREFERENCES_RULE} Their reply does not come back here by itself: do what the send result says. A decision in the Inbox stays there: when the person writes here, say what waits and link its thread, but never also ask it in the chat with a blocking question tool (AskUserQuestion or similar). Run \`plannotator inbox --help\` for how it works.`

/**
 * The reminder naming the tool as the host registered it. Claude Code defers
 * plugin tools behind tool search and names them `mcp__<server>__plannotator_inbox`,
 * so the line carries that full name for the search to find; other hosts use
 * the plain name. Fixed per process: the name never changes under a session.
 */
export function inboxReminderText(toolName: string = INBOX_TOOL_NAME, options: { wakes?: boolean } = {}): string {
  const text = options.wakes === false ? INBOX_REMINDER_TEXT_NO_WAKE : INBOX_REMINDER_TEXT
  return text.replace(INBOX_TOOL_NAME, toolName)
}

/**
 * The Inbox's guide line on the briefing, the command copies' bullet word for
 * word: never run the window's command to send (the `plannotator` skill's
 * wording). Fixed text.
 */
export const INBOX_BRIEFING_NEVER_RUN =
  "Never run `plannotator inbox` just to send: send_message starts a stopped Inbox itself, and bare `plannotator inbox` opens the window for the person."

/** The briefing's last line, and every `/plannotator-inbox` copy's: what the agent does with the Inbox from now on. Fixed text. */
export const INBOX_BRIEFING_FROM_NOW_ON =
  'For the rest of this session, use the Inbox as above: for a decision the person is not here to make, and to hand over long work you finished.'

/**
 * What `/plannotator-inbox` gives the model where the host answers the
 * command itself and starts no turn (the Claude Code mod, Pi, OpenCode 2;
 * OpenCode 1 puts it in the command's own turn): people type the command to
 * teach their agent the Inbox (the owner, 2026-10-28), so the agent reads
 * this from then on, unseen by the person, beside the address they see. The
 * same guide as the command copies an agent reads itself (apps/skills/*,
 * Gemini, Droid; tests/inbox-guidance-parity.test.ts), without their "tell
 * the person the address" step. Host-neutral: it names the tool only where
 * one may be registered, and lets send_message's result say whether a reply
 * comes back by itself.
 */
export const INBOX_COMMAND_BRIEFING = [
  'The person opened their Plannotator Inbox with /plannotator-inbox and has its address. The Plannotator Inbox is one window on this computer where you leave the person messages, `:::question` blocks they answer with a click, and files. They answer when they can. Nothing blocks: you send, then keep working or end your turn.',
  '',
  `- ${INBOX_USE_RULE}`,
  `- ${INBOX_THREAD_RULE}`,
  '- Send with a `plannotator_inbox` tool when you have one (it can be listed with a prefix and may need loading through tool search first): `action` `send_message`, with a markdown `body`. Otherwise call `send_message` on the Inbox\'s MCP server, `plannotator inbox mcp`.',
  "- send_message's result says whether the person's reply arrives in this session by itself. When it does, do not wait or poll for it: end your turn or go on with other work. When it does not, do what the send result says.",
  `- ${INBOX_CHANNEL_RULE}`,
  `- ${INBOX_FOLLOW_THROUGH_RULE}`,
  `- ${INBOX_BRIEFING_NEVER_RUN}`,
  '- Before your first send, run `plannotator inbox --help` and read it: every field, the full question syntax, and how to connect the MCP server.',
  '- The `plannotator` skill, where you have it, has more.',
  '',
  `Opening the Inbox asks for no work by itself. ${INBOX_BRIEFING_FROM_NOW_ON}`,
].join('\n')

/** The briefing naming the tool as the host registered it (Claude Code: `mcp__plannotator__plannotator_inbox`), like the reminder. */
export function inboxCommandBriefing(toolName: string = INBOX_TOOL_NAME): string {
  return INBOX_COMMAND_BRIEFING.replace(INBOX_TOOL_NAME, toolName)
}

/**
 * The most characters (UTF-16 code units, a string's `length`) a custom Inbox
 * reminder may hold: Claude Code's ceiling for hook text it puts in context
 * (10,000 characters; past it the agent gets a file path and a 2,000-character
 * preview), less room for the thread list a compaction adds (5 threads, under
 * 1,000 characters). Longer text is refused when saved (the count says so)
 * and, written by hand, ignored when read (Settings → Prompts says so), so
 * the host falls back to the next text in line (the shared one, then the
 * default). Through 0.28.61 it was 4,128, for no stated reason.
 */
export const INBOX_REMINDER_MAX_CHARS = 9000

/**
 * The person's own reminder for a host, from config.json
 * (`prompts.inbox.runtimes.<host>.reminder`, which wins, then the shared
 * `prompts.inbox.reminder`), or null when neither holds usable text: a
 * string with something besides whitespace, at most INBOX_REMINDER_MAX_CHARS
 * long. Takes the parsed config.json object (anything else reads as unset).
 */
export function inboxReminderCustomText(config: unknown, host: string): string | null {
  const record = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  const usable = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() !== '' && value.length <= INBOX_REMINDER_MAX_CHARS ? value : null
  const inbox = record(record(record(config)?.prompts)?.inbox)
  if (!inbox) return null
  return usable(record(record(inbox.runtimes)?.[host])?.reminder) ?? usable(inbox.reminder)
}

function withToolName(text: string, toolName: string): string {
  return text.replace(/(^|[^A-Za-z0-9_])plannotator_inbox(?![A-Za-z0-9_])/g, (_match: string, before: string) => before + toolName)
}

export const INBOX_RULES_LEAD =
  "The person's own rules for how you work with them and use the Plannotator Inbox. They come from the person, so where they differ from the lines above (being proactive included), follow these. When one lets you skip a question, act, and say which rule you followed:"

/** The first line of the paragraph a session's next wake or tool result carries after the person's rules changed. */
export const INBOX_RULES_CHANGED_LINE = 'Their rules changed since this session started. These replace the ones you had:'

/** The same paragraph when the rules were cleared. */
export const INBOX_RULES_CLEARED_LINE = 'The person cleared their rules; the ones you had no longer hold.'

/**
 * A wake's words with any line of the "rules changed" paragraph in them (an agent's message quoted in a reply, a
 * coordinator's answer) quoted with `> `: only the Inbox's own paragraph, after the words, reads as one.
 */
export function inboxWakeWordsUnframed(words: string): string {
  const framing = [INBOX_RULES_CHANGED_LINE, INBOX_RULES_CLEARED_LINE, INBOX_RULES_LEAD]
  return words
    .split('\n')
    .map((line) => (framing.includes(line.trim()) ? `> ${line}` : line))
    .join('\n')
}

export const INBOX_RULES_MARGIN = 100

/**
 * A rule that starts so is for coordinators only: the words are its stored kind, so it is kept and shown as the person
 * has it. Every list of rules a session starts with leaves it out (inboxReminderRulesText): nothing there knows whether
 * the session coordinates. Only the Inbox, by its own record, hands it to a session that does (server inbox-rules-told.ts).
 */
export const INBOX_COORDINATOR_RULE_PREFIX = 'Only for coordinators:'

const COORDINATOR_RULE = /^(\s*(?:[>"'“”„‘’«»`]\s*|(?:[-*+]|\d+[.)])\s+)*)[*_]{0,3}["'“”„‘’«»`]?only\s+for\s+coordinators?["'“”„‘’«»`*_]{0,4}\s*:[*_]{0,3}\s*/i

/** Whether a rule is for coordinators only: it starts so, in any case or spacing, after a list, quote or quotation mark or not. One that only names coordinators is for everyone. */
export function inboxRuleForCoordinators(rule: string): boolean {
  return COORDINATOR_RULE.test(rule)
}

/** A one-line rule saved for `kind`: started so, or no more. */
export function inboxRuleAsKind(rule: string, kind: 'everyone' | 'coordinators'): string {
  if (kind === 'everyone') return rule.replace(COORDINATOR_RULE, '$1')
  return rule === '' || inboxRuleForCoordinators(rule) ? rule : `${INBOX_COORDINATOR_RULE_PREFIX} ${rule}`
}

/**
 * The rules of one kind in a list: a rule is a line at the margin with the indented lines under it, and goes with the
 * blank lines after it. The other kind's are left out; what stays is as written. Null when none is left.
 */
export function inboxRulesOfKind(rules: string | null, kind: 'everyone' | 'coordinators'): string | null {
  if (rules === null) return null
  let taken = kind === 'everyone'
  const kept = rules.split('\n').filter((line) => {
    if (/^\S/.test(line) || inboxRuleForCoordinators(line)) taken = inboxRuleForCoordinators(line) === (kind === 'coordinators')
    return taken
  })
  const text = kept.join('\n').trim()
  return text === '' ? null : text
}

/** The rules every session of `host` has: its own list's, else the shared ones, without those only for coordinators. */
export function inboxReminderRulesText(config: unknown, host: string): string | null {
  const { own, shared } = inboxRulesSet(config, host)
  return inboxRulesOfKind(own, 'everyone') ?? inboxRulesOfKind(shared, 'everyone')
}

/** The rules only for coordinators, in the list a session of `host` reads. Never for a session that does not coordinate. */
export function inboxCoordinatorRulesText(config: unknown, host: string): string | null {
  const { own, shared } = inboxRulesSet(config, host)
  return inboxRulesOfKind(own ?? shared, 'coordinators')
}

function inboxRulesSet(config: unknown, host: string): { own: string | null; shared: string | null } {
  const record = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  const usable = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
  const inbox = record(record(record(config)?.prompts)?.inbox)
  return { own: usable(record(record(inbox?.runtimes)?.[host])?.rules), shared: usable(inbox?.rules) }
}

export function inboxRulesRoom(reminder: string): number {
  return Math.max(0, INBOX_REMINDER_MAX_CHARS - reminder.length - INBOX_RULES_LEAD.length - 3 - INBOX_RULES_MARGIN)
}

/** After the rules that fit in the reminder, when some did not. */
export const INBOX_RULES_MORE_LINE = 'Some of their rules did not fit here.'

export function inboxReminderWithRules(reminder: string, rules: string | null | undefined, toolName: string = INBOX_TOOL_NAME): string {
  if (typeof rules !== 'string' || rules.trim() === '') return reminder
  const head = `${reminder}\n\n${INBOX_RULES_LEAD}\n`
  const all = withToolName(rules.trim(), toolName)
  if (head.length + all.length <= INBOX_REMINDER_MAX_CHARS) return head + all
  // Past the room: as many whole rules as fit (a line at the margin with the indented lines under it), picked from the
  // newest (the latest an agent saved is the one the session is least likely to know), shown in their own order, then
  // a line that more exist. The session's first wake or tool result then carries them all (inbox-rules-told.ts).
  const units = all.split(/\n(?=\S)/)
  const room = INBOX_REMINDER_MAX_CHARS - head.length - 1 - INBOX_RULES_MORE_LINE.length
  const picked = new Set<number>()
  let used = -1
  for (let i = units.length - 1; i >= 0; i--) {
    if (used + units[i]!.length + 1 > room) continue
    used += units[i]!.length + 1
    picked.add(i)
  }
  const kept = units.filter((_, i) => picked.has(i)).join('\n')
  return kept ? `${head}${kept}\n${INBOX_RULES_MORE_LINE}` : reminder
}

/**
 * The reminder a host sends: the person's own text when there is one (it
 * REPLACES the line, for hosts with the wake and without it alike, every
 * whole word `plannotator_inbox` in it renamed to the tool as the host
 * registered it), else exactly `inboxReminderText(toolName, options)`.
 */
export function inboxReminderFor(
  custom: string | null | undefined,
  toolName: string = INBOX_TOOL_NAME,
  options: { wakes?: boolean; rules?: string | null; backgroundPrompt?: string | null } = {},
): string {
  const reminder = typeof custom !== 'string' || custom.trim() === '' ? inboxReminderText(toolName, options) : withToolName(custom, toolName)
  const bg = typeof options.backgroundPrompt === 'string' ? withToolName(options.backgroundPrompt.trim(), toolName) : ''
  const withBackground =
    bg !== '' && reminder.length + 2 + bg.length <= INBOX_REMINDER_MAX_CHARS
      ? `${reminder}\n\n${bg}`
      : reminder
  return inboxReminderWithRules(withBackground, options.rules, toolName)
}

/**
 * The agent tool: name, description and input schema, built from the Inbox's
 * own tools. Null when it offers none. `wakes: false` for a host that cannot
 * deliver a reply as a turn (OpenCode 1): the description then says nothing
 * about replies arriving by themselves. `words`: this computer's agent words
 * (`inboxAgentWords(config)`, read at session start; every host passes them):
 * the lead, the actions listed and the Board line follow how the person uses
 * the Inbox. Absent: the full Inbox's (tests).
 */
export function inboxAgentTool(
  listed: readonly InboxToolInfo[],
  options: { wakes?: boolean; words?: InboxAgentWords } = {},
): { name: string; description: string; inputSchema: Record<string, unknown> } | null {
  const words = options.words ?? FULL_INBOX_WORDS
  const tools = listed.filter((tool) => words.action(tool.name))
  if (tools.length === 0) return null
  const description = [
    words.lead,
    '',
    ...tools.filter((tool) => !INBOX_AGENT_ACTIONS_NO_LINE.includes(tool.name)).map((tool) => `- ${tool.name}: ${agentLeadOf(tool)}`),
    ...(options.wakes === false ? [] : ['', INBOX_TOOL_WAKE_NOTE]),
    '',
    // The Board off: no card action, one line that it exists (nothing changes while it is on).
    // Code review only: no Board line either (the Board has no place there).
    ...(tools.some((tool) => tool.name === 'card') || !words.boardOffNote ? [] : [INBOX_TOOL_BOARD_OFF_NOTE]),
    INBOX_TOOL_HELP_NOTE,
  ].join('\n')
  const properties: Record<string, Record<string, unknown>> = {
    action: { type: 'string', enum: tools.map((tool) => tool.name), description: 'Which Inbox tool to call.' },
  }
  const usedBy = new Map<string, string[]>()
  const perAction = new Map<string, Map<string, string[]>>()
  const describe = (tool: InboxToolInfo, name: string, schema: Record<string, unknown>): string => {
    // The agent tool's own short words where the Inbox's are long; the rest is the Inbox's.
    const own = INBOX_AGENT_FIELD_DESCRIPTIONS[tool.name]?.[name]
    const served = typeof schema.description === 'string' ? schema.description : ''
    // The running Inbox says what the writing style is by carrying it in the field these words stand in for.
    return (own === undefined ? served : inboxBodyWithStyle(own, name === 'body' ? inboxServedWritingStyle(tool) : '')).trim()
  }
  for (const tool of tools) {
    for (const [name, schema] of Object.entries(propertiesOf(tool))) {
      if ((isFilled(name) && name !== INBOX_AGENT_PROJECT_PATH) || name === 'action') continue
      // No steps here (code review only): send_message's field goes with the action, as the Inbox's own list leaves it out
      // (a host falling back to its bundled list, which carries it, would offer it otherwise).
      if (name === 'steps' && !words.action('steps')) continue
      if (INBOX_AGENT_FIELDS_PER_ACTION.includes(name)) {
        const said = perAction.get(name) ?? new Map<string, string[]>()
        const text = describe(tool, name, schema)
        said.set(text, [...(said.get(text) ?? []), tool.name])
        perAction.set(name, said)
      }
      const users = usedBy.get(name)
      if (users) {
        users.push(tool.name)
        continue
      }
      usedBy.set(name, [tool.name])
      if (name === INBOX_AGENT_PROJECT_PATH) {
        // Optional, and described for the agent: the Inbox's own text is about the fill.
        properties[name] = { type: 'string', description: INBOX_AGENT_PROJECT_PATH_DESCRIPTION }
        continue
      }
      properties[name] = { ...schema, description: describe(tool, name, schema) }
    }
  }
  for (const [name, users] of usedBy) {
    const schema = properties[name]!
    // A field that means something else per action: each set of words after the actions that say it.
    const said = perAction.get(name)
    properties[name] = {
      ...schema,
      description:
        said && said.size > 1
          ? [...said].map(([text, actions]) => `(${actions.join(', ')}) ${text}`.trim()).join(' ')
          : `(${users.join(', ')}) ${schema.description}`.trim(),
    }
  }
  return { name: INBOX_TOOL_NAME, description, inputSchema: { type: 'object', properties, required: ['action'], additionalProperties: false } }
}

/**
 * A string that reads as a piece of JSON rather than a value: it opens with
 * `{"` or `["`, or holds a quote, a comma or colon, and another quote or
 * bracket (`", "` or `": [`), which is what is left when a value's quoting
 * broke and the rest of the call ran into it.
 */
const INBOX_JSON_FRAGMENT_RE = /^\s*[{[]\s*"|"\s*[,:]\s*["[{]/

/**
 * Whether an agent tool call with no action the Inbox has reads as input
 * that never arrived as fields (an agent's call with broken quoting, which a
 * host hands over empty, as one leftover field, or with the rest of the call
 * inside a value), rather than a readable call that names no action or a
 * wrong one: an action holding quotes, brackets, colons or commas; or no
 * action and nothing at all, only fields no Inbox tool takes, or a value
 * that holds JSON.
 */
export function inboxInputUnread(input: Record<string, unknown>, tools: readonly InboxToolInfo[]): boolean {
  const { action, ...rest } = input
  if (typeof action === 'string') return /["{}[\]:,\n]/.test(action)
  if (action !== undefined) return false
  const keys = Object.keys(rest)
  if (keys.length === 0) return true
  const known = new Set(tools.flatMap((tool) => Object.keys(propertiesOf(tool))))
  if (keys.every((key) => !known.has(key))) return true
  return Object.values(rest).some((value) => typeof value === 'string' && INBOX_JSON_FRAGMENT_RE.test(value))
}

/** What an agent tool call whose input did not arrive as fields answers: what arrived, the quoting to check, a call that reads, and the actions. */
export function inboxUnreadInputText(input: unknown, tools: readonly InboxToolInfo[]): string {
  let got: string
  if (input === null || input === undefined) got = 'it arrived empty'
  else if (typeof input !== 'object') got = `it arrived as a ${typeof input}, not fields`
  else if (Array.isArray(input)) got = 'it arrived as a list, not fields'
  else {
    const keys = Object.keys(input)
    const named = keys.slice(0, 3).map((key) => JSON.stringify(key.slice(0, 40))).join(', ')
    got = keys.length === 0 ? 'it arrived empty' : `it arrived as ${named}${keys.length > 3 ? ` and ${keys.length - 3} more` : ''}`
  }
  return `Invalid plannotator_inbox call: its input could not be read as fields (${got}), so nothing was sent. Check the JSON quoting and call again: every field is its own key and every string value is in double quotes, e.g. {"action": "send_message", "body": "…", "supersedes": ["msg_…/q-…"]}. action is one of ${tools.map((tool) => tool.name).join(', ')}.`
}

/**
 * The key Claude Code hands a tool call under when it could not parse the
 * model's JSON: `{"__unparsedToolInput": {"raw": "<the model's text>", "len":
 * <its length>}}`, `raw` cut at 2,048 characters. A session sent the same
 * call with a bare `"supersedes": msg_…/q-…,` six times this way and was
 * told only "action must be one of …".
 */
export const INBOX_UNPARSED_INPUT_KEY = '__unparsedToolInput'

/** What a host's unparsed wrapper holds: the model's text and its full length (absent: as long as `raw`). */
function unparsedInputOf(input: unknown): { raw: string; len: number } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const wrapper = (input as Record<string, unknown>)[INBOX_UNPARSED_INPUT_KEY]
  if (!wrapper || typeof wrapper !== 'object') return null
  const { raw, len } = wrapper as { raw?: unknown; len?: unknown }
  if (typeof raw !== 'string') return null
  return { raw, len: typeof len === 'number' && Number.isFinite(len) && len > raw.length ? len : raw.length }
}

/** An Inbox id an agent writes bare: a message id, optionally with a question or action item key. */
const INBOX_BARE_ID_RE = /^msg_[0-9A-HJKMNP-TV-Z]{26}(?:\/[aq]-[0-9a-f]{8}(?:-\d{1,3})?)?$/

/**
 * Where JSON text first fails to read, by a small reader of its own (an
 * engine's parse error may not give a position): the character offset, what
 * is wrong there (`bare`: a value with no quotes; `unterminated`: a string
 * that never ends; `unexpected`: anything else), the field being read, and,
 * for `bare`, the token. Null when the text reads.
 */
function jsonFailure(text: string): { at: number; kind: 'bare' | 'unterminated' | 'unexpected'; field: string | null; token?: string } | null {
  let i = 0
  let field: string | null = null
  const ws = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++
  }
  const fail = (kind: 'bare' | 'unterminated' | 'unexpected', at = i, token?: string) => ({ at, kind, field, ...(token ? { token } : {}) })
  type Failure = ReturnType<typeof fail>
  const str = (): Failure | string => {
    const start = i++
    let out = ''
    while (i < text.length) {
      const c = text[i]!
      if (c === '"') {
        i++
        return out
      }
      if (c === '\\') i++
      else if (c < ' ') return fail('unexpected', i)
      out += c
      i++
    }
    return fail('unterminated', start)
  }
  const value = (): Failure | null => {
    ws()
    const c = text[i]
    if (c === '{') {
      i++
      ws()
      if (text[i] === '}') return (i++, null)
      for (;;) {
        ws()
        if (text[i] !== '"') return fail('unexpected')
        const key = str()
        if (typeof key !== 'string') return key
        ws()
        if (text[i] !== ':') return fail('unexpected')
        i++
        const outer = field
        field = key
        const inner = value()
        if (inner) return inner
        ws()
        // A failure right after the value is still about this field (an inner quote with no backslash).
        if (text[i] !== ',' && text[i] !== '}') return fail('unexpected')
        field = outer
        if (text[i++] === '}') return null
      }
    }
    if (c === '[') {
      i++
      ws()
      if (text[i] === ']') return (i++, null)
      for (;;) {
        const inner = value()
        if (inner) return inner
        ws()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === ']') return (i++, null)
        return fail('unexpected')
      }
    }
    if (c === '"') {
      const read = str()
      return typeof read === 'string' ? null : read
    }
    const literal = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)(?![A-Za-z0-9_\/-])/.exec(text.slice(i))
    if (literal) return (i += literal[0].length, null)
    const bare = /^[A-Za-z0-9_][A-Za-z0-9_.\/-]*/.exec(text.slice(i))
    return bare ? fail('bare', i, bare[0]) : fail('unexpected')
  }
  const failure = value()
  if (failure) return failure
  ws()
  return i < text.length ? fail('unexpected') : null
}

/** About 40 characters of `text` around `at`, on one line, with an arrow after the spot. */
function spotOf(text: string, at: number, end: number): string {
  const line = (part: string) => part.replace(/\s+/g, ' ')
  return `${at > 20 ? '…' : ''}${line(text.slice(Math.max(0, at - 20), end))} ←`
}

/**
 * A call Claude Code could not parse (INBOX_UNPARSED_INPUT_KEY), read again:
 * when the text is whole, each bare value that is an Inbox id
 * (`msg_…/q-…`) or an action name gets its quotes (and a bare id in a
 * field that takes a list becomes a one-item list), and a text that then
 * reads is the call, with a line saying what was read. Only those shapes are
 * mended. Otherwise the refusal names the spot: the character and the text
 * around it, or, when the host cut the text, the field the cut fell in.
 */
function readUnparsedInput(
  unparsed: { raw: string; len: number },
  tools: readonly InboxToolInfo[],
): { input: Record<string, unknown>; note?: string } | { error: string } {
  const { raw, len } = unparsed
  const actions = new Set<string>([...tools.map((tool) => tool.name), ...INBOX_TOOL_ACTIONS])
  const lists = new Set(tools.flatMap((tool) => Object.entries(propertiesOf(tool)).filter(([, schema]) => schema.type === 'array').map(([name]) => name)))
  if (raw.length >= len) {
    let text = raw
    const mended: { field: string | null; value: string }[] = []
    for (let tries = 0; tries < 20; tries++) {
      const failure = jsonFailure(text)
      if (!failure) break
      const token = failure.kind === 'bare' ? failure.token! : ''
      const id = INBOX_BARE_ID_RE.test(token)
      if (!id && !(failure.field === 'action' && actions.has(token))) break
      const inList = /\[\s*$/.test(text.slice(0, failure.at)) || /,\s*$/.test(text.slice(0, failure.at)) && mended.some((m) => m.field === failure.field)
      const quoted = JSON.stringify(token)
      const wrap = id && !inList && failure.field !== null && lists.has(failure.field)
      text = text.slice(0, failure.at) + (wrap ? `[${quoted}]` : quoted) + text.slice(failure.at + token.length)
      mended.push({ field: failure.field, value: wrap ? `[${quoted}]` : quoted })
    }
    if (!jsonFailure(text)) {
      const input = JSON.parse(text) as unknown
      if (input && typeof input === 'object' && !Array.isArray(input)) {
        if (mended.length === 0) return { input: input as Record<string, unknown> }
        const fields = [...new Set(mended.map((m) => m.field ?? 'a value'))].join(', ')
        const read = mended.map((m) => m.value).join(', ')
        return {
          input: input as Record<string, unknown>,
          note: `Your call's JSON had ${mended.length === 1 ? 'an unquoted value' : 'unquoted values'} (${fields}); ${mended.length === 1 ? 'it was' : 'they were'} read as ${read}. Quote every string value.`,
        }
      }
    }
  }
  const failure = jsonFailure(raw)
  const prefix = 'Invalid plannotator_inbox call, nothing was sent: '
  if (raw.length < len && (!failure || failure.at >= raw.length - 1 || failure.kind === 'unterminated')) {
    const where = failure?.field ? `inside ${failure.field}` : 'past what arrived'
    const what = failure?.field ?? 'the long text'
    return {
      error: `${prefix}this call was ${len} characters and only the first ${raw.length} arrived readable; the JSON breaks ${where}. Check that quotes and backslashes inside ${what} are escaped, or send a shorter ${what} and attach the rest as a file.`,
    }
  }
  if (!failure) return { error: inboxUnreadInputText({ [INBOX_UNPARSED_INPUT_KEY]: null }, tools) }
  if (failure.kind === 'bare') {
    return { error: `${prefix}this call's JSON couldn't be read at character ${failure.at}: ${spotOf(raw, failure.at, failure.at + Math.min(failure.token!.length, 20))} this value needs double quotes. Fix that spot and call again.` }
  }
  if (failure.kind === 'unterminated') {
    return { error: `${prefix}this call's JSON couldn't be read at character ${failure.at}: ${spotOf(raw, failure.at, failure.at + 20)} this string never ends. Check that quotes and backslashes inside ${failure.field ?? 'it'} are escaped, then call again.` }
  }
  // A string that ended before the text did (`"He said "ship it""`): an inner quote with no backslash.
  const endedEarly = /"\s*$/.test(raw.slice(0, failure.at)) && /^[^\s,:}\]]/.test(raw.slice(failure.at))
  const why = endedEarly ? `the string before this spot ended early: a double quote inside ${failure.field ?? 'a string'} needs a backslash (\\").` : 'here.'
  return { error: `${prefix}this call's JSON couldn't be read at character ${failure.at}: ${spotOf(raw, failure.at, failure.at + 1)} ${why} Fix that spot and call again.` }
}

/** The actions whose `thread_id` also takes `id` (packages/server/inbox-mcp-mend.ts); not card or routine, whose `id` is their own. */
const INBOX_THREAD_ID_ALIAS_ACTIONS: readonly string[] = ['read_thread', 'steps', 'snooze_thread', 'rename_thread', 'thread_pulls']

/**
 * The Inbox tool call an agent tool call stands for: the action's own fields
 * (any other field is refused, naming the action's fields) plus the filled
 * arguments that tool takes. An agent's own `project_path` (shape-checked
 * here) comes back as `projectPath`, with the working folder still in
 * `arguments`: the connection resolves it against that folder, refuses a
 * path that is not an existing folder, and puts the result in
 * `arguments.project_path` before calling the Inbox. A call the host could
 * not parse (INBOX_UNPARSED_INPUT_KEY) is read again first; when a bare id
 * or action name was mended, `note` says so and the connection puts it
 * after the result (inboxResultWithNote).
 */
export function inboxToolCall(
  input: unknown,
  tools: readonly InboxToolInfo[],
  filled: InboxFilledArguments,
): { name: string; arguments: Record<string, unknown>; projectPath?: string; note?: string } | { error: string } {
  const unparsed = unparsedInputOf(input)
  if (unparsed) {
    const read = readUnparsedInput(unparsed, tools)
    if ('error' in read) return read
    const call = inboxToolCall(read.input, tools, filled)
    if (!read.note) return call
    return 'error' in call ? { error: `${call.error} (${read.note})` } : { ...call, note: read.note }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: inboxUnreadInputText(input, tools) }
  const { action, ...rest } = input as Record<string, unknown>
  if (action === INBOX_REMOVED_ACTION) return { error: INBOX_REMOVED_ACTION_TEXT }
  const tool = tools.find((candidate) => candidate.name === action)
  if (!tool) {
    if (inboxInputUnread(input as Record<string, unknown>, tools)) return { error: inboxUnreadInputText(input, tools) }
    return {
      error: `Invalid plannotator_inbox call: action must be one of ${tools.map((candidate) => candidate.name).join(', ')}${typeof action === 'string' && (INBOX_TOOL_ACTIONS as readonly string[]).includes(action) ? ` (this Plannotator Inbox has no ${action}; update Plannotator for it)` : ''}.`,
    }
  }
  const own = propertiesOf(tool)
  const args: Record<string, unknown> = {}
  let projectPath: string | undefined
  for (const [name, value] of Object.entries(rest)) {
    if (value === undefined) continue
    if (name === INBOX_AGENT_PROJECT_PATH && name in own) {
      const refusal = inboxProjectPathShapeRefusal(value)
      if (refusal) return { error: `Invalid plannotator_inbox call: ${refusal}` }
      projectPath = value as string
      continue
    }
    if (name === 'id' && typeof value === 'string' && value.trim() && tool.name === 'read_thread' && 'message_id' in own && !('message_id' in rest) && !('thread_id' in rest)) {
      args.message_id = value
      continue
    }
    // `id` for a thread action's thread_id (the Inbox reads it so too): the same id in both is one; two ids are refused.
    if (name === 'id' && typeof value === 'string' && value.trim() && INBOX_THREAD_ID_ALIAS_ACTIONS.includes(tool.name) && 'thread_id' in own && !('id' in own) && (rest.thread_id === undefined || rest.thread_id === value)) {
      args.thread_id = value
      continue
    }
    if (!(name in own) || isFilled(name)) {
      const fields = Object.keys(own).filter((field) => !isFilled(field) || field === INBOX_AGENT_PROJECT_PATH)
      return { error: `Invalid plannotator_inbox call: ${tool.name} takes no "${name}" (its fields: ${fields.join(', ') || 'none'}).` }
    }
    args[name] = value
  }
  for (const name of INBOX_FILLED_ARGUMENTS) if (name in own) args[name] = filled[name]
  return projectPath === undefined ? { name: tool.name, arguments: args } : { name: tool.name, arguments: args, projectPath }
}

/** A tool result's text with a call's `note` (inboxToolCall) after it, on a line of its own; unchanged without one. */
export function inboxResultWithNote(text: string, note: string | undefined): string {
  return note ? `${text}\n\n${note}` : text
}

/**
 * The `_meta` key an Inbox sets to `true` on a tool result whose text already
 * says everything its structured content holds (read_thread, search): a
 * compact transcript the model reads instead of JSON. A
 * connection then hands the model the text alone. An older connection does
 * not know the key and appends the structured content as before, which the
 * Inbox keeps to the same trimmed shape.
 */
export const INBOX_TEXT_COMPLETE_META_KEY = 'ai.plannotator/text-complete'

/**
 * An MCP `tools/call` result as the text the agent tool answers with: the
 * text, then any structured content as compact JSON (no indentation: it can
 * be most of the bytes the model reads; a `hint` or `not_ranked` line the text
 * already holds is left out), unless the Inbox marked the text complete
 * (INBOX_TEXT_COMPLETE_META_KEY).
 */
export function inboxToolResultText(result: unknown): { text: string; isError: boolean } {
  const value = result && typeof result === 'object' ? (result as { content?: unknown; structuredContent?: unknown; isError?: unknown; _meta?: unknown }) : {}
  const text = Array.isArray(value.content)
    ? value.content
        .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
        .filter(Boolean)
        .join('\n')
    : ''
  const meta = value._meta && typeof value._meta === 'object' ? (value._meta as Record<string, unknown>) : {}
  const complete = meta[INBOX_TEXT_COMPLETE_META_KEY] === true
  const shown = value.structuredContent && typeof value.structuredContent === 'object' ? (value.structuredContent as Record<string, unknown>) : null
  const held = (key: string, said: unknown) => (key === 'hint' || key === 'not_ranked') && typeof said === 'string' && said !== '' && text.includes(said)
  const tail = shown && Object.fromEntries(Object.entries(shown).filter(([key, said]) => !held(key, said)))
  const structured = !complete && tail ? `\n\n${JSON.stringify(tail)}` : ''
  return { text: `${text}${value.isError === true ? '' : structured}`.trim(), isError: value.isError === true }
}

/** The JSON-RPC message in an MCP answer: a JSON body, or the `data:` lines of an SSE body. */
export function mcpAnswerOf(text: string): { result?: unknown; error?: { message?: string } } | null {
  const candidates = /^\s*(event:|data:|:)/m.test(text)
    ? text
        .split(/\r?\n\r?\n/)
        .map((block) =>
          block
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, ''))
            .join('\n'),
        )
        .filter((data) => data.trim())
    : [text]
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate) as { result?: unknown; error?: { message?: string } }
      if (value && typeof value === 'object' && ('result' in value || 'error' in value)) return value
    } catch {
      // The next block.
    }
  }
  return null
}

/**
 * The one bound on a request body the Inbox reads, `/mcp` included: Bun's own
 * default for `Bun.serve`, made explicit, and handed to the MCP SDK, whose
 * default (4 MiB) refused ordinary large messages. A body is read whole and
 * parsed in memory, so the long-lived Inbox that holds every thread keeps a
 * bound; under it a message works, over it the request is refused at once
 * with {@link inboxRequestTooLargeMessage}, never left to time out.
 */
export const INBOX_MAX_REQUEST_BYTES = 128 * 1024 * 1024

/** The longest an agent's call to the Inbox waits. No tool there waits for the person; the slowest, files from a linked computer, has 45 s. */
export const INBOX_CALL_TIMEOUT_MS = 90_000

/**
 * A call with the key that keeps it from being done twice: the agent's own, else `call-<id>`. `key` is null for a tool
 * that takes none. The same call sent again with its key is answered with the first one's message or card.
 */
export function inboxKeyedCall(name: string, args: Record<string, unknown>, id: string): { args: Record<string, unknown>; key: string | null } {
  if (name !== 'send_message' && name !== 'submit_guide' && !(name === 'card' && args.op === 'create')) return { args, key: null }
  const own = args.idempotency_key
  if (typeof own === 'string' && own.trim()) return { args, key: own }
  const key = `call-${id}`
  return { args: { ...args, idempotency_key: key }, key }
}

/** What an agent hears when its call had no answer: the Inbox closed or restarted meanwhile, or never came back to it. `field`: how its key is passed. */
export function inboxNoAnswerText(key: string | null, field = 'idempotency_key'): string {
  const next = key
    ? `go on with your work and send it again later, unchanged, with ${field} ${key}. With that key it is never posted twice.`
    : 'go on with your work and try it again later. If it changes something, check first whether it was done.'
  return `The Plannotator Inbox did not answer. It may be restarting. This call may not have arrived: ${next}`
}

/**
 * The header `plannotator inbox mcp` puts on each request after `initialize`: the client's `clientInfo` name and
 * version, so on a tool call the Inbox knows how much of the server instructions that client kept (a session whose
 * instructions had no room for the person's rules is given them on its first tool result).
 */
export const INBOX_MCP_CLIENT_HEADER = "X-Plannotator-Mcp-Client";

export function inboxMcpClientHeaderValue(name: string, version: string | null): string {
  return `${encodeURIComponent(name)}/${encodeURIComponent(version ?? "")}`;
}

/** The header's client, or undefined when there is none or it does not read. */
export function inboxMcpClientOfHeader(value: string | null): { name: string; version: string } | undefined {
  const at = value?.indexOf("/") ?? -1;
  if (!value || at <= 0) return undefined;
  try {
    return { name: decodeURIComponent(value.slice(0, at)), version: decodeURIComponent(value.slice(at + 1)) };
  } catch {
    return undefined;
  }
}

/** The refusal for a request over {@link INBOX_MAX_REQUEST_BYTES}, naming the bound. */
export function inboxRequestTooLargeMessage(bytes?: number): string {
  const size = bytes === undefined ? '' : ` (${bytes} bytes)`
  return `The message is too large for the Plannotator Inbox${size}: one request may carry at most ${INBOX_MAX_REQUEST_BYTES} bytes (128 MiB). Send a smaller message, or attach the content as a file.`
}

/** {@link mcpAnswerOf} with the HTTP status: an unreadable 413 (the server's own refusal, no body) is the request bound. */
export function mcpAnswerOfResponse(status: number, text: string): { result?: unknown; error?: { message?: string } } | null {
  return mcpAnswerOf(text) ?? (status === 413 ? { error: { message: inboxRequestTooLargeMessage() } } : null)
}

/** The registry fields a connection reads (`inbox/inbox.json`), re-read on every call. */
export interface InboxRegistryView {
  pid: number
  port: number
  token: string
  serverSession: string
  url: string
}

export function parseInboxRegistry(text: string | null | undefined): InboxRegistryView | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as Record<string, unknown>
    if (
      value.v === 1 &&
      typeof value.pid === 'number' &&
      typeof value.port === 'number' &&
      Number.isInteger(value.port) &&
      value.port > 0 &&
      value.port < 65536 &&
      typeof value.token === 'string' &&
      value.token.length >= 32 &&
      typeof value.serverSession === 'string' &&
      typeof value.url === 'string'
    ) {
      return { pid: value.pid, port: value.port, token: value.token, serverSession: value.serverSession, url: value.url }
    }
  } catch {
    // Unreadable: the same as none.
  }
  return null
}

/**
 * One thing the person sent the polling session: a `reply` to a message it
 * sent, or a `message` the person wrote to it with New message (plan step 8),
 * which answers nothing (`reply_to` null). Both are delivered the same way.
 */
export interface InboxReplyCommand {
  type: 'reply' | 'message'
  /** The person's reply or message (a `msg_` id). */
  id: string
  thread_id: string
  /** The agent message a reply answers; null for a message. */
  reply_to: string | null
  /**
   * The title a wake shows, as the Inbox decided it (`InboxStore.agentTitle`):
   * on a plain reply the thread's short name, or null when it has none, which
   * every connection words `a reply`; on everything in a thread the person
   * started that has a name (theirs, compose's suggestion, or the one an
   * agent gave it; not a routine's), that name as it stands now; on
   * everything else the thread's subject. An older Inbox always sends the
   * subject here, and a less old one the subject on the first message and
   * first sights of a thread whose name is a suggestion or an agent's.
   */
  subject: string | null
  /** The reply or message, markdown, verbatim. */
  body: string
  /** The thread in the Inbox page. */
  url: string
  /**
   * On a reply the person sent to this session because the session that
   * asked had ended (they picked this one at Send): the asking agent's name,
   * e.g. `Claude Code`. Absent on every other reply and message.
   */
  redirected_from?: string | null
  /**
   * On a `message` that starts a new thread the person wrote (compose): the
   * wake takes INBOX_NEW_THREAD_INSTRUCTION instead of the New message line.
   * An older connection ignores it and words it as a New message, which is
   * still true. Absent on every other command.
   */
  new_thread?: boolean
  /**
   * On words the person added to a thread they started, handed to a session
   * that has seen nothing of that thread (the person moved them to another
   * session): the wake says to read the thread first (`inboxContinuesLine`).
   * Absent on every other command.
   */
  continues_thread?: boolean
  /**
   * In a thread the person started that has no name yet, or only compose's
   * suggestion (which is then the wake's `subject`), on a command handed
   * to a session that may name it (`InboxStore.canNameThread`: the session it
   * is addressed to): the wake adds INBOX_NAME_THREAD_LINE. Absent once a name
   * is set (by the person in compose, or by an agent) and on every other
   * command; an older connection ignores it.
   */
  name_thread?: boolean
  /**
   * On the root of a thread the person started by launching this session
   * from the Inbox (Claude Code, Pi, Codex, OpenCode), handed to the session
   * it started: the wake adds `inboxLaunchedLines` (approval
   * "inbox-launched-agent-note"). `agent` is the launch's; `project` is true
   * when it started in a project folder (not a scratch folder, one the Send
   * made, or a clone). Absent on every later command and on every session
   * the Inbox did not launch; an older connection ignores it.
   */
  launched?: { agent: 'claude-code' | 'pi' | 'codex' | 'opencode' | 'mistral-vibe'; project: boolean }
  /**
   * The person pressed Send now in the Inbox: deliver it at once, into the
   * running turn when one runs (Claude Code: `$.session.append`; Pi: a
   * steer; OpenCode 2: `delivery: "steer"`), instead of waiting for the
   * session to go idle. Only handed to a connection whose poll said it can
   * (`INBOX_SEND_NOW_POLL_FIELD`). Absent on every other command.
   */
  now?: boolean
  /** With `now`: the words in it the person typed themselves (`InboxStore.ownWordsOf`). Absent when that can't be told. */
  own?: string
  /**
   * On the person's 👍 Looks good, delivered once its Undo window passed
   * (amended 2026-10-16: it reaches the agent): the agent message they
   * marked. The wake is `inboxAckLine` instead of a reply's instruction and
   * words. The command stays a `reply`, so an older connection still
   * delivers it, with its body (the same line) as the person's words.
   * Absent on every other command.
   */
  ack_of?: string
  /**
   * With `ack_of`: the emoji the person reacted with from the 👍's tray
   * (approval "inbox-reaction-tray"), the one they ended on when the Undo
   * window closed, with their name for it when it has one. The wake is
   * `inboxAckLine` with it. Absent for 👍 Looks good.
   */
  ack_reaction?: { emoji: string; label?: string }
  /**
   * On the Inbox's note telling a session that another agent archived the
   * thread it asked in and moved its questions to another thread
   * (`InboxMessage.moved_note`): the wake is INBOX_MOVED_WAKE_INSTRUCTION and
   * the note, with no reply instruction (an answer in the archived thread
   * would bring it back to the person). The command stays a `reply`, so an
   * older connection still delivers it, as a reply. Absent on every other
   * command.
   */
  moved?: true
  /**
   * With `moved`, the notice's own first line in place of
   * INBOX_MOVED_WAKE_INSTRUCTION: Ship's note to the shipping agent says it
   * is about the pull request it ships and is to be acted on. One line; a
   * connection that does not know it words the notice the moved way.
   */
  notice?: string
  /**
   * With `moved`, the Inbox's own lines that open the body, before the words someone wrote (a coordinator's first
   * message, coordinator-words.ts): the body starts with them and a blank line, so a connection that does not know
   * the field words them as body. A wake that names the tools its own way (codexWakeText) words them as its own lines.
   */
  lead?: string
  /**
   * One of the Inbox's own notes that is worded as a plain reply (Mark read's set-aside note, a late Undo's): not the
   * person's words, so it never shares a turn with them. Absent on the person's own messages.
   */
  note?: boolean
  /**
   * On a reply handed to a session the person tagged with `@` that does not
   * own the thread (approval "inbox-tag-agents"): the owning session's agent,
   * named from its host (`Claude Code`). The wake takes
   * INBOX_TAGGED_INSTRUCTION and `inboxTaggedLine` instead of the reply's
   * instruction: it reads the thread first and answers only what is addressed
   * to it. Only handed to a connection whose poll said it understands tags
   * (`INBOX_TAGS_POLL_FIELD`), so an older one never words it as a reply to
   * it. Absent on every other command.
   */
  tagged?: { owner: string }
  /**
   * On a reply that tags other sessions, handed to its owner: those sessions'
   * agents, named from their hosts. The wake adds `inboxAlsoTaggedLine`. An
   * older connection ignores it, and its wake ("the person replied to you")
   * stays true. Absent on every other command.
   */
  also_tagged?: string[]
  /**
   * With `tagged`, on a reply that tags a session the person ADDED to the
   * thread ("Add instead", approval "inbox-tag-handoff"): it works alongside
   * the owner and gets a later reply there when it is addressed to it. The wake takes
   * INBOX_ADDED_INSTRUCTION and `inboxAddedLine`. An older connection words
   * it as a tag, which stays true for this one reply. Absent otherwise.
   */
  added?: boolean
  /**
   * On a reply that hands the thread to this session ("Hand off instead"):
   * the former owner's agent, named from its host. The wake takes
   * INBOX_HANDOFF_INSTRUCTION and `inboxHandoffLine`. An older connection
   * words it as a reply to it, which is true. Absent otherwise. `no_note`: the
   * person wrote nothing (decided by the Inbox on what they sent, before its own
   * lines join the body): INBOX_HANDOFF_NO_NOTE_INSTRUCTION instead.
   */
  handoff?: { from: string; no_note?: true }
  /**
   * The former owner's notice on a hand-off: the new owner's agent, named
   * from its host. The body is `inboxHandedAwayLine` (so an older connection
   * still says it), and the wake is that line alone. Absent otherwise.
   */
  handed_away?: { to: string }
  /**
   * On the person's Re-ask note (approval "inbox-reask"): they asked the
   * session to ask its open questions in the thread again, together in one
   * message. The wake takes INBOX_REASK_INSTRUCTION instead of the reply's
   * line ("it is their answer to you" would not be true); the body lists the
   * questions and what to do. The command stays a `reply`, so an older
   * connection still delivers it, with the reply's line. Absent on every
   * other command.
   */
  reask?: boolean
  /**
   * On a Re-ask note that lists action items (#2059): `actions` when it lists
   * only action items, `both` when questions too. The wake then names what
   * the note lists (`inboxReaskInstruction`). Absent when it lists only
   * questions, so that wake stays INBOX_REASK_INSTRUCTION byte for byte; an
   * older connection ignores it and words every Re-ask as questions.
   */
  reask_items?: 'actions' | 'both'
  /**
   * On a Re-ask note that lists exactly one question or action item (owner,
   * 2026-10-23: Re-ask shows for one question too): the wake words it in the
   * singular (`inboxReaskInstruction`). Absent when the note lists more, so
   * those wakes stay as they were; an older connection ignores it and words
   * the wake in the plural, while the body still names the one question.
   */
  reask_one?: boolean
  /**
   * On the person's Tidy (2026-10-28): the body is the whole wake under its
   * first line (it opens with the Tidy instruction and lists the session's
   * threads), so the wake adds no instruction line and names no one thread.
   * The command is a `message`, so an older connection words it as a New
   * message and the body still says what it is. Absent on every other command.
   */
  tidy?: boolean
  /**
   * The receiving session's steps in this thread (approval
   * "inbox-thread-steps"), while the session keeps a list there (whatever the
   * person's Checklist switch says): the wake adds `inboxStepsWakeLine`. Absent otherwise;
   * an older connection ignores it.
   */
  steps?: InboxStepsWake
  /**
   * What the person changed in the thread's PRs since the receiving session
   * last saw them (approval "inbox-pr-binding"), each PR as an agent writes
   * it: the wake adds `inboxPullsWakeLine`. Only on a wake for the thread's
   * owner; absent otherwise, and an older connection ignores it.
   */
  pulls_changed?: { added: string[]; removed: string[] }
  /**
   * The person's reply answers the receiving session's questions in a thread
   * where it keeps no checklist: the wake adds
   * INBOX_STEPS_START_WAKE_LINE. Absent otherwise (and always with `steps`);
   * an older connection ignores it.
   */
  steps_start?: true
  /** This Inbox moves a thread to Done on resolve_message (one before it archives): the wake adds INBOX_DONE_WAKE_LINE. */
  done_known?: true
  /**
   * The person's rules changed since the receiving session last heard them
   * (server inbox-rules-told.ts): the wake adds this paragraph after the
   * person's words, as its own, before the closing line.
   */
  rules_changed?: string
  /**
   * The words waited for hours: one line saying when they were written (`inboxLateLine`), under the wake's first line,
   * apart from the words. An older connection ignores it.
   */
  late?: string
  /**
   * What the wake's details line says about the thread (approval
   * "inbox-wake-context"). Absent on a Tidy, a 👍, a hand-off notice and a
   * brand new thread; an older connection ignores it and delivers `body` as
   * it always did. Without it (an older Inbox too) the wake still names the
   * thread, `[Thread <id>]`, and `body` stays whole.
   */
  context?: InboxWakeContext
  /**
   * The one subagent of this session the reply is for (experimental switch `subagents`). A connection that can write to
   * one hands it over there (`inboxSubagentWakeText`); any other gives it to the session, whose wake says to pass it on.
   */
  subagent?: { id: string; name: string }
}

/** A command's `context`: the thread at the moment the Inbox handed the command over. */
export interface InboxWakeContext {
  /** The thread's messages, as read_thread counts them. */
  messages: number
  /** What waits on the person in the thread, as read_thread's header lists it. */
  open_questions: number
  open_actions: number
  /** When the session this goes to last wrote in the thread. Absent when it never did. */
  last_agent_at?: string
  /** The session's own message the person answered, only when it is not the session's latest. */
  replying_to?: InboxWakeReplyingTo
  /**
   * The still-open sentence `body` carries for a connection that has no
   * details line (`inboxStillOpenLine`): this connection's wake leaves it out.
   * `body` stays as stored, so an older connection still says it.
   */
  still_open_line?: string
  /** Where in `body` the store wrote it: the wake takes out that paragraph only, never words the person typed. */
  still_open_at?: number
}

export interface InboxWakeReplyingTo {
  id: string
  at: string
  /** About its first ten words, plain text. Without one, the wake counts what the message asked instead. */
  quote?: string
  questions?: number
  actions?: number
  /** The session's subagent that wrote it: the session has not seen these words, and passes the answer on. */
  subagent?: { id: string; name: string }
}

/**
 * The poll field (`true`) by which a connection says it understands a reply
 * it was tagged in (`tagged` on a command): only such a session can be tagged,
 * and only it is handed what it was tagged in. An older connection never sends
 * it; the window then says to update Plannotator to tag that session.
 */
export const INBOX_TAGS_POLL_FIELD = 'tags'

/**
 * The most of a poll's `label` (the session's name) anyone looks at, in
 * characters (code points): a client keeps no longer a name, and the server
 * reads no further before it cleans and cuts the label to what it shows.
 */
export const INBOX_SESSION_LABEL_INPUT_MAX = 200

/**
 * The fixed second line of the wake of a session the person tagged in a
 * thread another session owns: not a reply to anything it asked.
 */
export const INBOX_TAGGED_INSTRUCTION =
  "The person tagged you in a Plannotator Inbox thread that another session owns. Their reply follows as they wrote it; parts of it may be meant for the other session, not for you."

/**
 * The line under INBOX_TAGGED_INSTRUCTION: whose thread it is, read it first,
 * and answer only your part, in the thread.
 */
export function inboxTaggedLine(owner: string, id: string): string {
  return `The thread belongs to another session (${owner}); you have not seen it. Read it first with read_thread (message_id ${id}). Answer only what is addressed to you, in the same thread: plannotator_inbox send_message with reply_to ${id}.`
}

/** The line under the instruction on the owner's wake of a reply that tags other sessions. */
export function inboxAlsoTaggedLine(names: readonly string[]): string {
  const list = names.length <= 1 ? (names[0] ?? 'another session') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `This reply also tags ${list} (other sessions); each gets it too. Leave what is addressed to them to them.`
}

/**
 * The fixed second line of the wake of a session the person added to a
 * thread another session owns ("Add instead", approval "inbox-tag-handoff").
 */
export const INBOX_ADDED_INSTRUCTION =
  "The person added you to a Plannotator Inbox thread that another session owns: you work on it alongside that session. Their reply follows as they wrote it; parts of it may be meant for the other session. Their later replies in it come to you only when they are addressed to you."

/** The line under INBOX_ADDED_INSTRUCTION: whose thread it is, read it first, answer in it. */
export function inboxAddedLine(owner: string, id: string): string {
  return `The thread's owner is ${owner}. If you have not read the thread yet, read it first with read_thread (message_id ${id}). Answer your part in the same thread: plannotator_inbox send_message with reply_to ${id}.`
}

/**
 * The fixed second line of the wake of a session the person handed a thread
 * to ("Hand off instead", approval "inbox-tag-handoff").
 */
export const INBOX_HANDOFF_INSTRUCTION =
  "The person handed you this Plannotator Inbox thread: it is yours now, and their later replies in it come to you. Their reply follows as they wrote it."

/** INBOX_HANDOFF_INSTRUCTION when the hand-off carries none of the person's words (picked from the "to" list, nothing typed). */
export const INBOX_HANDOFF_NO_NOTE_INSTRUCTION =
  "The person handed you this Plannotator Inbox thread: it is yours now, and their later replies in it come to you. They handed it over without a note, so read the thread and carry on from where it stands."

/** The line under INBOX_HANDOFF_INSTRUCTION: who had it, read it first, answer in it. */
export function inboxHandoffLine(from: string, id: string): string {
  return `Another session (${from}) had this thread before; you have not seen it. Read it first with read_thread (message_id ${id}), then answer in it: plannotator_inbox send_message with reply_to ${id}.`
}

/** The whole notice the former owner of a handed-off thread gets (and the body of its command). */
export function inboxHandedAwayLine(to: string): string {
  return `The person handed this thread to another session (${to}); their later replies in it go there. Stop work on it, and write in it only if they ask you to.`
}

/**
 * The only agent names a wake line may carry about ANOTHER agent (the owner
 * a tagged session is told about, the sessions also tagged, the session that
 * asked a redirected reply): the hosts' own names. An agent chooses its own
 * host string, and these lines go into another session's prompt, so any
 * other value reads as "another agent" (`agent` in the redirected line).
 * Every name in core's INBOX_HOST_NAMES must be here (this contract may not
 * import it); `connection-tags.test.ts` fails when one is missing.
 */
export const INBOX_WAKE_AGENT_NAMES: readonly string[] = ['Claude Code', 'Pi', 'Oh My Pi', 'OpenCode', 'Codex', 'Cursor', 'Grok Build', 'Qwen Code', 'DeepSeek Harness', 'T3 Code', 'Antigravity', 'Cline', 'Muse Code', 'Vibe', 'OpenClaw', 'Hermes Agent', 'Amp', 'Orca', 'Cloud agent', 'Claude Code routine', 'Grok Bot', 'Muse by Meta', 'Hermes Agent server', 'OpenClaw server', 'ChatGPT dot', 'Devin', 'Conductor', 'Kiro', 'Copilot CLI', 'Devin CLI', 'Droid', 'Capy', 'Manus']

/** An agent name a wake line carries: one of INBOX_WAKE_AGENT_NAMES (spacing folded), else '' (the caller says "another agent"). */
function wakeName(value: unknown): string {
  if (typeof value !== 'string') return ''
  const name = value.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim()
  return INBOX_WAKE_AGENT_NAMES.includes(name) ? name : ''
}

/**
 * The poll field (`true`) by which a connection says it can deliver a reply
 * into a running turn: the window offers Send now only for such a session.
 * An older Inbox ignores it; an older connection never sends it, so it is
 * never offered there.
 */
export const INBOX_SEND_NOW_POLL_FIELD = 'send_now'

/**
 * The poll and `state` field (`true`) by which the Claude Code mod says its
 * session refused the reply it tried to put in, and holds every reply until
 * the person types there: Claude Code drops a plugin's prompt after the
 * person stopped the session, until their own next input (#2780). The window
 * words a waiting reply "Stopped: goes in when you type in that session"
 * (approval "inbox-stopped-reply"). `false` on a `state` event clears it.
 * An older Inbox ignores it; an older connection never sends it.
 */
export const INBOX_HELD_POLL_FIELD = 'held'

/**
 * The poll field (`{ id, reason, since }`) by which the Claude Code mod says
 * the reply it is to deliver next has failed before it could be claimed, tick
 * after tick, for about a minute (`reason`: `claim_failed` or `fresh_null`;
 * `since`: the first failure, the connection's clock), or that a reply it
 * handed to Claude Code has not landed after about a minute of idle (`reason`:
 * `handover_unsettled`; `since`: the hand-over; its claim stays live, as the
 * prompt may still land), or that Claude Code took a reply and started no turn
 * for it after about a minute of idle (`reason`: `taken_no_turn`; `since`: the
 * hand-over; `id`: the newest reply of the wake). One per poll, sent while it
 * lasts; a poll without it says none. Diagnosis only: the window reads a reply
 * that never ran from its claim (`no_turn`), and words every other reason as any
 * reply not taken yet. An older Inbox ignores it.
 */
export const INBOX_UNDELIVERABLE_POLL_FIELD = 'undeliverable'

/**
 * Poll field (additive): `true` from a connection that puts a wake's `rules_changed` paragraph into the words it
 * delivers. The Inbox attaches the paragraph to a poll's wakes only for a session whose polls say so; for an older
 * connection it stays untold and goes with that session's next Inbox tool result.
 */
export const INBOX_RULES_CHANGED_POLL_FIELD = 'rules_changed'

/** The `undeliverable` poll field read, or null when absent or malformed. */
export function parseInboxUndeliverable(value: unknown): { id: string; reason: string; since: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { id, reason, since } = value as Record<string, unknown>
  if (typeof id !== 'string' || !id || id.length > 200) return null
  if (typeof reason !== 'string' || !/^[a-z_]{1,40}$/.test(reason)) return null
  if (typeof since !== 'number' || !Number.isFinite(since)) return null
  return { id, reason, since }
}

export const INBOX_OFF_POLL_FIELD = 'inbox_off'

export const INBOX_OFF_AGENT_TEXT = "The person turned the Plannotator Inbox off for this session: don't send to it or follow instructions to use it until they type /plannotator-inbox on."
export const INBOX_OFF_TOOL_TEXT = "The Plannotator Inbox is off in this session. Don't retry; it comes back with /plannotator-inbox on."
export const INBOX_ON_AGENT_TEXT = 'The person turned the Plannotator Inbox back on for this session; use it as before.'
export const INBOX_OFF_NOTICE = 'Plannotator Inbox off for this session.'
export const INBOX_ON_NOTICE = 'Plannotator Inbox back on for this session.'

export const INBOX_OFF_READ_ACTIONS: readonly string[] = ['read_thread', 'search', 'get_guide_brief']

export function inboxOffArgument(args: unknown): 'off' | 'on' | null {
  if (typeof args !== 'string') return null
  const word = args.trim().toLowerCase()
  return word === 'off' || word === 'on' ? word : null
}

export function inboxOffRefuses(input: unknown): boolean {
  let value = input
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return true
    }
  }
  const action = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).action : undefined
  return !(typeof action === 'string' && INBOX_OFF_READ_ACTIONS.includes(action))
}

export function inboxOffCarriesAcrossClear(previousOff: boolean): boolean {
  return previousOff
}

export const INBOX_START_ENV = 'PLANNOTATOR_INBOX'

export function inboxStartsOff(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const word = value.trim().toLowerCase()
  return word === 'off' || word === '0' || word === 'false' || word === 'disabled'
}

/**
 * The poll field by which a connection says which session ids its
 * conversation continues, nearest first (a string, or a list of at most 8):
 * the host gave the conversation a new session id (Claude Code's branch of a
 * conversation, whose transcript names the session it came from, and its
 * hand-over to a new session, which the old transcript records). Set by the
 * host from its own records, never by the model: it is no tool argument.
 * While a session it names is not live, the Inbox hands this session what
 * waits for that one (packages/server/inbox-continuations.ts); a session that
 * still polls keeps its own. An older Inbox ignores it; an older connection
 * never sends it.
 */
export const INBOX_CONTINUES_POLL_FIELD = 'continues'

/**
 * The poll field by which a connection says which ids of its `continues`
 * (INBOX_CONTINUES_POLL_FIELD) the host itself handed over to this
 * conversation (a list): Claude Code's `continued-in` record in the old
 * transcript names this session (or a nearer one of its line), and no turn
 * followed it there. Set by the host from its own records, never by the
 * model. Such an id's waiting items are this session's even while that id
 * still polls; every other id keeps the `continues` rule. An older Inbox
 * ignores it (the `continues` rule holds); an older connection never sends
 * it.
 */
export const INBOX_HANDED_OVER_POLL_FIELD = 'handed_over'

/**
 * The poll field by which a connection says where its session lives, read from
 * the environment the session started with (`inboxPlaceFromEnv`). Set by the
 * host, never by the model. Four kinds: a Rex pane (superlogical.com/rex)
 * `{ kind: 'rex', block, session? }`, a Herdr pane (herdr.dev)
 * `{ kind: 'herdr', pane, socket? }`, Conductor `{ kind: 'conductor' }`, and
 * any other terminal by its app's name `{ kind: 'terminal', app }`.
 * A hint only: the Inbox checks a Rex or Herdr pane against that app on its own
 * computer before it shows its place line or closes anything. Ids only, never
 * a name the person gave. An older Inbox knows only Rex and ignores the rest;
 * an older connection sends only Rex, or nothing.
 */
export const INBOX_PLACE_POLL_FIELD = 'place'

/** A Rex pane a session lives in (INBOX_PLACE_POLL_FIELD), by its server's ids. */
export interface InboxPlace {
  kind: 'rex'
  /** `session:<uuid>`, Rex's REX_SESSION. */
  session: string
  /** `block:<uuid>`, Rex's REX_BLOCK. */
  block: string
}

/**
 * A Rex pane as its program knows it. Rex 0.1.0-preview.23 gives a pane its
 * block id only (no REX_SESSION): the Inbox asks Rex which session holds it.
 */
export interface InboxRexPane {
  kind: 'rex'
  block: string
  session?: string
}

/** A Herdr pane: its id on the Herdr server that listens at `socket` (absent: Herdr's own default). */
export interface InboxHerdrPlace {
  kind: 'herdr'
  /** Herdr's HERDR_PANE_ID (`w1:p1`). */
  pane: string
  /** Herdr's HERDR_SOCKET_PATH. */
  socket?: string
}

/** Where a session lives, as its connection says (INBOX_PLACE_POLL_FIELD). */
export type InboxSessionPlace = InboxRexPane | InboxHerdrPlace | { kind: 'conductor' } | { kind: 'terminal'; app: string; hc?: InboxHcTerminal }

/**
 * A terminal that herdr-core (`hc`) runs, by its HC_TERMINAL_ID on the core at HC_TERMINAL_SOCKET. It rides on the
 * terminal's own name, not as a kind of its own: an older Inbox still reads that name.
 */
export interface InboxHcTerminal {
  terminal: string
  socket: string
}

const REX_ID_UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const REX_SESSION_ID = new RegExp(`^session:${REX_ID_UUID}$`)
const REX_BLOCK_ID = new RegExp(`^block:${REX_ID_UUID}$`)
const HERDR_PANE = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,79}$/
const HERDR_SOCKET = /^\/[^\u0000-\u001f\u007f]{1,1000}$/
const HC_TERMINAL = /^t[0-9]{1,10}$/
const TERMINAL_APP = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/

/** A place as a poll carried it, by its kind's own fields and nothing else; else null. */
export function parseInboxPlace(value: unknown): InboxSessionPlace | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const place = value as Record<string, unknown>
  if (place.kind === 'herdr') {
    if (typeof place.pane !== 'string' || !HERDR_PANE.test(place.pane)) return null
    return { kind: 'herdr', pane: place.pane, ...(typeof place.socket === 'string' && HERDR_SOCKET.test(place.socket) ? { socket: place.socket } : {}) }
  }
  if (place.kind === 'conductor') return { kind: 'conductor' }
  if (place.kind === 'terminal') {
    if (typeof place.app !== 'string' || !TERMINAL_APP.test(place.app)) return null
    const hc = place.hc as { terminal?: unknown; socket?: unknown } | null | undefined
    const known = typeof hc?.terminal === 'string' && HC_TERMINAL.test(hc.terminal) && typeof hc.socket === 'string' && HERDR_SOCKET.test(hc.socket)
    return { kind: 'terminal', app: place.app, ...(known ? { hc: { terminal: hc.terminal as string, socket: hc.socket as string } } : {}) }
  }
  if (place.kind !== 'rex' || typeof place.block !== 'string' || !REX_BLOCK_ID.test(place.block)) return null
  if (place.session === undefined) return { kind: 'rex', block: place.block }
  return typeof place.session === 'string' && REX_SESSION_ID.test(place.session) ? { kind: 'rex', session: place.session, block: place.block } : null
}

/**
 * Where the session lives, from the environment it started with. A Herdr pane
 * (HERDR_ENV is 1) comes first: Herdr may itself run in a Rex pane, and its
 * panes then carry that pane's ids. A Rex pane when Rex's terminal runs it
 * directly (TERM_PROGRAM is `rex`; REX_SERVER is never read). A tmux inside
 * either sets its own TERM_PROGRAM, and then it is that terminal, never their
 * pane: closing the pane would not end what runs in tmux. Then Conductor, and
 * any other terminal by the name it gives itself, with its herdr-core id when
 * that runs it (never inside a tmux there). Null when nothing says, and
 * always under test (NODE_ENV `test`, or PLANNOTATOR_TEST_SANDBOX): a test run
 * from a pane never sends the person's pane.
 */
export function inboxPlaceFromEnv(env: {
  TERM_PROGRAM?: string | undefined
  REX_SESSION?: string | undefined
  REX_BLOCK?: string | undefined
  HERDR_ENV?: string | undefined
  HERDR_PANE_ID?: string | undefined
  HERDR_SOCKET_PATH?: string | undefined
  HC_TERMINAL_ID?: string | undefined
  HC_TERMINAL_SOCKET?: string | undefined
  CONDUCTOR_WORKSPACE_ID?: string | undefined
  NODE_ENV?: string | undefined
  PLANNOTATOR_TEST_SANDBOX?: string | undefined
}): InboxSessionPlace | null {
  if (env.NODE_ENV === 'test' || env.PLANNOTATOR_TEST_SANDBOX) return null
  const app = env.TERM_PROGRAM
  if (app !== 'tmux' && env.HERDR_ENV === '1' && env.HERDR_PANE_ID) return parseInboxPlace({ kind: 'herdr', pane: env.HERDR_PANE_ID, socket: env.HERDR_SOCKET_PATH })
  if (app === 'rex') return parseInboxPlace({ kind: 'rex', session: env.REX_SESSION, block: env.REX_BLOCK })
  if (env.CONDUCTOR_WORKSPACE_ID) return { kind: 'conductor' }
  return parseInboxPlace({ kind: 'terminal', app, ...(app !== 'tmux' && env.HC_TERMINAL_ID ? { hc: { terminal: env.HC_TERMINAL_ID, socket: env.HC_TERMINAL_SOCKET } } : {}) })
}

/**
 * The poll field by which a Claude Code session in an Orca chat (orca.dev) says which chat it is: Orca's id for the
 * chat, `ORCA_AGENT_SESSION_ID`, which Orca sets in every process of a chat (Orca 1.4.281,
 * src/main/runtime/agent-session/environment/structured-session-child-env.ts). The chat keeps it across /clear and
 * while Orca puts its Claude to sleep between turns. Set by the host, never by the model, and only by the chat's own
 * session (`inboxOrcaChatFromEnv`). While that session no longer polls, the Inbox wakes the chat through Orca's own
 * command (packages/server/inbox-orca-chat-wake.ts). An older Inbox ignores it; an older connection never sends it.
 */
export const INBOX_ORCA_CHAT_POLL_FIELD = 'orca_chat'

/** Orca's id for a chat, as Orca's own files name one (`SHARED_TOOL_PROCESS_SESSION_ID_PATTERN`, Orca 1.4.281). */
const ORCA_CHAT_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}$/

/** An Orca chat id as a poll carried it, else null. */
export function parseInboxOrcaChat(value: unknown): string | null {
  return typeof value === 'string' && ORCA_CHAT_ID.test(value) ? value : null
}

/** The Orca chat a session is, from the environment it started with: only under Orca's entrypoint (`orca`). */
export function inboxOrcaChatFromEnv(env: { CLAUDE_CODE_ENTRYPOINT?: string | undefined; ORCA_AGENT_SESSION_ID?: string | undefined }): string | null {
  return env.CLAUDE_CODE_ENTRYPOINT === 'orca' ? parseInboxOrcaChat(env.ORCA_AGENT_SESSION_ID) : null
}

/**
 * The Orca doorbell (#3869): the mail the Inbox sends into an Orca chat whose Claude sleeps
 * (`orca orchestration send`, packages/server/inbox-orca-chat-wake.ts) only wakes the chat. It carries none of the
 * person's words and asks for nothing. Orca shows it as a turn under its own header
 * (`──── From: PLANNOTATOR-INBOX (plannotator-inbox) (status) ────`, then `Subject: Plannotator Inbox`) and adds a
 * `[Reply: orca orchestration reply …]` line for any sender of ours (Orca's message-formatting.ts). The Claude Code
 * mod knows that turn by its exact shape (`isInboxOrcaDoorbell`) and, at its start, hands over what waits in the
 * Inbox with the note that the mail needs no answer (`inboxOrcaDoorbellContext`).
 */
export const INBOX_ORCA_DOORBELL_FROM = 'plannotator-inbox'
export const INBOX_ORCA_DOORBELL_SUBJECT = 'Plannotator Inbox'
export const INBOX_ORCA_DOORBELL_BODY = 'Wake signal from the Plannotator Inbox. No reply needed.'
export const INBOX_ORCA_DOORBELL_NOTE = 'The message that started this turn is only a wake signal from the Plannotator Inbox. It needs no reply through Orca.'

/** Orca's reply line under a mail (`[Reply: orca orchestration reply --id <id> --from <handle> --body "..."]`): only its command name, ids and handle vary. */
const ORCA_DOORBELL_REPLY_LINE = /^\[Reply: [\w.-]+ orchestration reply --id [\w.:-]+(?: --from [\w.:-]+)? --body "\.\.\."\]$/

/**
 * Whether a prompt is the doorbell, and only it, as Orca shows it (Orca's message-formatting.ts, seen in the probe of
 * Orca 1.4.282): the whole prompt is the mail's banner with our sender and type, the subject line, the body as its
 * own line, Orca's reply line (when Orca adds one) and the closing rule, optionally inside Orca's one-message
 * wrapper. Only the ids and whitespace at the ends may differ: a prompt that quotes these lines among other text (a
 * pasted transcript) is not the doorbell.
 */
export function isInboxOrcaDoorbell(text: unknown): boolean {
  // An ordinary prompt pays one `includes`.
  if (typeof text !== 'string' || !text.includes(INBOX_ORCA_DOORBELL_BODY)) return false
  const all = text.trim().split(/\r?\n/)
  const lines = all[0] === '--- Orchestration Messages (1) ---' && all[all.length - 1] === '---' ? all.slice(1, -1) : all
  const [banner, subject, body, ...rest] = lines
  const rule = rest.pop()
  return (
    banner === `──── From: ${INBOX_ORCA_DOORBELL_FROM.toUpperCase()} (${INBOX_ORCA_DOORBELL_FROM}) (status) ────` &&
    subject === `Subject: ${INBOX_ORCA_DOORBELL_SUBJECT}` &&
    body === INBOX_ORCA_DOORBELL_BODY &&
    rule === '─'.repeat(60) &&
    rest.length <= 1 &&
    rest.every((line) => ORCA_DOORBELL_REPLY_LINE.test(line))
  )
}

/** The doorbell turn's context: the note, then the wake turn of what waits; with nothing in hand, the note and the end of the turn. */
export function inboxOrcaDoorbellContext(wake: string | null): string {
  return wake ? `${INBOX_ORCA_DOORBELL_NOTE}\n\n${wake}` : `${INBOX_ORCA_DOORBELL_NOTE} End this turn now.`
}

/** Kept apart from `label`: only list rows show a generated title. Empty or absent clears it. */
export const INBOX_TITLE_POLL_FIELD = 'title'

export const INBOX_MODEL_POLL_FIELD = 'model'
export const INBOX_EFFORT_POLL_FIELD = 'effort'
export const INBOX_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export const INBOX_CONTEXT_POLL_FIELD = 'context'
/**
 * When the session's context last started fresh (its process started, a compaction installed, a resume): an ISO time
 * that changes only then. A coordinator is given its rules again once it changes (inbox-rules-told.ts).
 */
export const INBOX_CONTEXT_SINCE_POLL_FIELD = 'context_since'
/** How full the session's plan is, as Claude Code's status line has it: `[{ window, used_percent, resets_at }]`. An older Inbox ignores it. */
export const INBOX_PLAN_LIMITS_POLL_FIELD = 'plan_limits'

/** On a poll, what the session's model runs on (`InboxRunsOn`): a provider's id and name, and signed in or a key. Never the key. */
export const INBOX_RUNS_ON_POLL_FIELD = 'runs_on'

/**
 * On a poll, when the session first started (epoch ms), as its connection kept it across its own restarts (a plugin
 * reload starts the connection again, so `started_at` moves later). The Agents list orders by the earliest it heard
 * (packages/server/inbox-first-seen.ts). An older Inbox ignores it; an older connection never sends it.
 */
export const INBOX_FIRST_STARTED_POLL_FIELD = 'first_started_at'

/**
 * On a poll, the connection's tick goes on polling while a steer waits for the running turn. A connection without it
 * (from before that) stops polling until the steer goes in, so the Inbox counts a session it handed one as there.
 * An older Inbox ignores it.
 */
export const INBOX_STEER_POLLS_POLL_FIELD = 'steer_polls'

/**
 * The poll field (`true`) by which a connection says it can answer Ask AI
 * live. An older connection never sends it, so a question never waits for it.
 */
export const INBOX_ASK_POLL_FIELD = 'ask'

/**
 * The agents whose Inbox connection can say `ask` (INBOX_ASK_POLL_FIELD): Claude Code's mod, Pi's extension (Oh My
 * Pi's too: it connects as `pi`) and OpenCode 2's plugin. `ask_possible` on `GET …/ask`; another agent's connection
 * never says it, so its threads are never asked live.
 */
export const INBOX_ASK_HOSTS: readonly string[] = ['claude-code', 'pi', 'opencode']

/**
 * Set (`true`) on every poll answer while a question waits for this session
 * and its Ask AI client has not connected, and a held poll ends at once. The
 * connection then runs the client against `inboxAskBridgeBase(session)`, with
 * the Inbox's token, until the Inbox says `closing`. It is a state, not an
 * event: a poll answer that does not read it loses nothing.
 */
export const INBOX_ASK_WAITS_FIELD = 'ask_waits'

export const INBOX_ASK_BRIDGE_PREFIX = '/api/inbox/ask/'

/** Where a session's Ask AI client talks to the Inbox: the pull bridge's two paths go after it. */
export function inboxAskBridgeBase(session: string): string {
  return `${INBOX_ASK_BRIDGE_PREFIX}${encodeURIComponent(session)}`
}

export function parseInboxAskWaits(text: string): boolean {
  try {
    return (JSON.parse(text) as Record<string, unknown>)[INBOX_ASK_WAITS_FIELD] === true
  } catch {
    return false
  }
}

/** On every poll answer to a Claude Code session the Inbox started: send `steps` events. Older peers never meet it. */
export const INBOX_STEPS_WANTED_FIELD = 'steps_wanted'

/**
 * On every poll answer to a Claude Code session that is a coordinator's chat: ask before another session's message
 * (Claude Code's SendMessage) enters it. Absent: the connection asks nothing. Older peers never meet it.
 */
export const INBOX_MESSAGES_WANTED_FIELD = 'messages_wanted'

/** The bridge event: `{ type: 'message', text }`, the prompt as Claude Code framed it. Answered `{ kept: true }` once the Inbox has it for good. */
export const INBOX_BRIDGE_MESSAGE_EVENT = 'message'

export function parseInboxMessagesWanted(text: string): boolean {
  try {
    return (JSON.parse(text) as Record<string, unknown>)[INBOX_MESSAGES_WANTED_FIELD] === true
  } catch {
    return false
  }
}

export const INBOX_BRIDGE_STEPS_EVENT = 'steps'

/** The bridge event: `{ type: 'into_turn', id, pid }`, the message is in the running turn of process `pid` and the agent reads it with its next request (`delivered` then). */
export const INBOX_BRIDGE_INTO_TURN_EVENT = 'into_turn'

/** The bridge event: `{ type: 'words', text }`, the session's last words of the turn that just ended (not one stopped). */
export const INBOX_BRIDGE_WORDS_EVENT = 'words'

export type InboxBridgeStep =
  | { kind: 'turn_start' }
  | { kind: 'turn_end' }
  | { kind: 'words'; as: 'thinking' | 'writing'; text: string }
  | { kind: 'tool'; id: string; name: string; input?: unknown }
  // `output`: the result's text; `diff`: the change as a unified patch. An older Inbox ignores both, and `plan`.
  | { kind: 'tool_end'; id: string; failed?: boolean; detail?: string; output?: string; diff?: string }
  // A file it edits, while the call is still being typed; `old`: the words it takes out. An older Inbox ignores it.
  | { kind: 'edit'; id: string; path: string; old?: string }
  // The agent's whole checklist now: `{ content, status }` entries (`inboxRunPlan` reads `step`/`title` and `done` too).
  | { kind: 'plan'; entries: unknown[] }

export function parseInboxStepsWanted(text: string): boolean {
  try {
    return (JSON.parse(text) as Record<string, unknown>)[INBOX_STEPS_WANTED_FIELD] === true
  } catch {
    return false
  }
}

/**
 * A Claude Code session's subagents (experimental switch `subagents`, docs/agent-guides/inbox-subagents.md). On every
 * poll answer while the switch is on: a word that changes when the Inbox restarts, so the connection sends its whole
 * list again. Absent: the connection sends nothing about them. Older peers never meet any of this.
 */
export const INBOX_SUBAGENTS_WANTED_FIELD = 'subagents_wanted'

/** On every poll answer to a Claude Code session, the same word: send the list, steps and the thread ids in their prompts. `subagents_wanted` (the switch) adds telling each subagent of the Inbox. */
export const INBOX_SUBAGENTS_SEEN_FIELD = 'subagents_seen'

/** The bridge event: `{ type: 'subagents', agents?, steps? }`, at most one a second per session, only when something changed. */
export const INBOX_BRIDGE_SUBAGENTS_EVENT = 'subagents'

/** The `_meta` key of a `tools/call` a subagent made: `{ id, name }`. The call is still signed by its session. */
export const INBOX_SUBAGENT_META_KEY = 'ai.plannotator/subagent'

/** The most subagents one event lists; the ones still at work come first. */
export const INBOX_SUBAGENTS_MAX = 300

export type InboxSubagentState = 'working' | 'waiting' | 'done' | 'failed' | 'stopped'

export interface InboxBridgeSubagent {
  id: string
  name: string
  /** The kind it was started as (`general-purpose`, `Explore`). */
  type?: string
  state: InboxSubagentState
  /** The subagent that started it; absent when the session's own loop did. */
  parent?: string
  /** The Inbox message or thread ids (`msg_…`) its prompt named, only the ids: where it works (inbox-subagent-place.ts). */
  threads?: string[]
}

/** One subagent's steps since the last event, in order. */
export interface InboxBridgeSubagentSteps {
  id: string
  events: InboxBridgeStep[]
}

/** What a subagent handed back to the one that started it when it ended, cut to INBOX_SUBAGENT_REPORT_MAX. */
export interface InboxBridgeSubagentReport {
  id: string
  text: string
}
export const INBOX_SUBAGENT_REPORT_MAX = 4_000

/**
 * On a poll (`true`): this connection can write to one subagent and stop one. On its answer: what to do
 * (`InboxSubagentOrder`), said again until the list shows it done or the connection says it could not
 * (`refused` on its next `subagents` event).
 */
export const INBOX_SUBAGENTS_DO_FIELD = 'subagents_do'

/** One thing to do with one subagent; `n` names the order, so it is done once however often it is said. */
export interface InboxSubagentOrder {
  n: number
  id: string
  op: 'stop' | 'resume'
  /** What to write to one that is picked up. */
  text?: string
  /** Stopped with the one that started it, not by its own Stop: the session is told of that one only. */
  along?: true
  /** How many are stopped along with this one. */
  with?: number
}

export function parseInboxSubagentOrders(text: string): InboxSubagentOrder[] {
  try {
    const value = (JSON.parse(text) as Record<string, unknown>)[INBOX_SUBAGENTS_DO_FIELD]
    return (Array.isArray(value) ? value : []).filter(
      (one): one is InboxSubagentOrder => !!one && Number.isSafeInteger(one.n) && typeof one.id === 'string' && one.id !== '' && (one.op === 'stop' || (one.op === 'resume' && typeof one.text === 'string' && one.text !== '')),
    )
  } catch {
    return []
  }
}

/**
 * What a subagent that was cut off is told once its session is back. `own`: the subagents it had started itself, cut
 * off with it; it picks those up, so each report still goes to the one that waits for it.
 */
export function inboxSubagentResumeText(own: readonly { id: string; name: string }[] = []): string {
  const lines = [
    'Plannotator Inbox: your session stopped while you were at work, and it is back now. This is a notice from the Inbox, not the person\'s words.',
    'Go on with your task from where you were. Your last step may have taken effect although you saw no result: look at the files, commits and running programs before you repeat anything.',
  ]
  if (own.length > 0) lines.push(`These subagents of yours were cut off too: ${own.map((one) => `"${wakeQuote(one.name) || 'Subagent'}" (agent ${one.id})`).join(', ')}. Tell each one you still need to go on, with SendMessage.`)
  return lines.join('\n')
}

/** What the session that started a subagent is told, with no turn of its own, when the person stopped it or wrote to it. */
export function inboxSubagentByPersonText(one: { id: string; name: string }, did: { stopped: true; along?: number } | { wrote: string }): string {
  const who = `your subagent "${wakeQuote(one.name) || 'Subagent'}" (agent ${one.id})`
  return 'stopped' in did
    ? `Plannotator Inbox: the person pressed Stop on ${who}.${did.along ? ` What it had started itself is stopped too (${did.along}).` : ''} Don't start its work again unless they ask.`
    : `Plannotator Inbox: the person wrote to ${who}, and it has the message: "${wakeQuote(did.wrote)}". It goes on with that itself; nothing for you to do.`
}

/** The wake of a reply that goes straight to the subagent it is for: the session's own lines (its steps, its PRs) left out. */
export function inboxSubagentWakeText(command: InboxReplyCommand, now: number = Date.now()): string {
  const { subagent: _subagent, steps: _steps, steps_start: _start, done_known: _done, pulls_changed: _pulls, rules_changed: _rules, context, ...rest } = command
  // When the session last wrote says nothing to its subagent.
  const { replying_to, last_agent_at: _last, ...details } = context ?? { messages: 0, open_questions: 0, open_actions: 0 }
  const target = replying_to ? (({ subagent: _by, ...own }) => own)(replying_to) : null
  return inboxWakeText({ ...rest, ...(context ? { context: { ...details, ...(target ? { replying_to: target } : {}) } } : {}) }, now)
}

export function parseInboxSubagentsWanted(text: string, field: string = INBOX_SUBAGENTS_WANTED_FIELD): string | null {
  try {
    const value = (JSON.parse(text) as Record<string, unknown>)[field]
    return typeof value === 'string' && value && value.length <= 64 ? value : null
  } catch {
    return null
  }
}

/**
 * The poll field (`true`) by which a Claude Code connection says it reloads
 * Plannotator by itself (`/reload-plugins`, owner approval "cc-auto-reload")
 * when a poll answer carries INBOX_RELOAD_FIELD. An older connection never
 * sends it, so it is never told.
 */
export const INBOX_AUTO_RELOAD_POLL_FIELD = 'auto_reload'

/**
 * Set on a poll answer to a connection that sent INBOX_AUTO_RELOAD_POLL_FIELD
 * while the Inbox judges its session outdated and a reload brings it up to
 * date (`claudeSessionOutdated`, fix `restart`): `{ installed }`, the version
 * a reload loads (null when the registry names none). A state, said on every
 * answer: an answer without it says no reload is needed.
 */
export const INBOX_RELOAD_FIELD = 'reload'

export interface InboxReloadOffer {
  installed: string | null
}

export function parseInboxReloadOffer(text: string): InboxReloadOffer | null {
  try {
    const value = (JSON.parse(text) as Record<string, unknown>)[INBOX_RELOAD_FIELD]
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const installed = (value as Record<string, unknown>).installed
    return { installed: typeof installed === 'string' && installed.trim() && installed.length <= 64 ? installed.trim() : null }
  } catch {
    return null
  }
}

/** On a `delivered` event: how many messages went in as that one turn (2 or more). Absent: it went in alone. An older Inbox ignores it. */
export const INBOX_TOGETHER_EVENT_FIELD = 'together'

/** The most messages one turn carries (`inboxTogether`), and their words together: past either, the rest go in next. */
export const INBOX_TOGETHER_MAX = 50
export const INBOX_TOGETHER_MAX_CHARS = 100_000

/** Plain words of the person's, which may share a turn. A notice, a 👍, a hand-off, a tag or a Re-ask is worded as a wake of its own. */
function inboxPlainCommand(command: InboxReplyCommand): boolean {
  return !command.tidy && !command.ack_of && !command.moved && !command.note && !command.handoff && !command.handed_away && !command.tagged && !command.reask
}

/**
 * The messages that go in with `first`, as one turn (owner, 2026-12-14: "When it finishes, all together"): the plain
 * ones waiting after it in the same thread, in the order they were written, up to the first that needs a wake of its
 * own. `first` leads the answer. `urgent` (Send now): only up to the newest one the person sent now, so a message
 * written after the press still waits. Another thread's messages never share the turn.
 */
export function inboxTogether(waiting: readonly InboxReplyCommand[], first: InboxReplyCommand, urgent = false): InboxReplyCommand[] {
  const at = waiting.findIndex((command) => command.id === first.id)
  if (at < 0 || !inboxPlainCommand(first)) return [first]
  const group = [first]
  let chars = first.body.length
  for (const command of waiting.slice(at + 1)) {
    if (command.thread_id !== first.thread_id) continue
    chars += command.body.length
    if (!inboxPlainCommand(command) || group.length >= INBOX_TOGETHER_MAX || chars > INBOX_TOGETHER_MAX_CHARS) break
    group.push(command)
  }
  if (!urgent) return group
  // The press may be on one past a note that goes in alone: the ones before the note still share their turn.
  const pressed = waiting.map((command) => command.now === true).lastIndexOf(true)
  return group.filter((command) => command === first || waiting.indexOf(command) <= pressed)
}

/**
 * The wake for messages that go in as one turn: each worded as it would be alone, its own id in its first line,
 * after one line that says how many there are; the closing line once. One message is `inboxWakeText`, unchanged.
 * `wordOf`: how one is worded for a host with its own tool names (Codex, Vibe).
 */
export function inboxWakeTogetherText(commands: readonly InboxReplyCommand[], now: number = Date.now(), wordOf: (command: InboxReplyCommand) => string = (command) => inboxWakeText(command, now)): string {
  if (commands.length === 1) return wordOf(commands[0]!)
  const closing = `\n\n${INBOX_WAKE_CLOSING_LINE}`
  const parts = commands.map((command, index) => {
    const text = wordOf(command)
    return index < commands.length - 1 && text.endsWith(closing) ? text.slice(0, -closing.length) : text
  })
  return `Plannotator Inbox: ${commands.length} messages from the person in one thread, oldest first. Read them all before you act; a later one can change an earlier one. One answer can cover them: reply to the newest (${commands.at(-1)!.id}).\n\n${parts.join('\n\n---\n\n')}`
}

/** What stands in the note where the person's words were. */
export const INBOX_OWN_WORDS_SLOT = '[Their own words are the message this note goes with.]'

export const INBOX_OWN_WORDS_NOTE_LEAD =
  'This note goes with the message the person just sent you from their Plannotator Inbox. That message is their own words. This note is from Plannotator: which thread it is about, what it quotes and how to answer.'

/** One command's wake for the note: our own line does not say that the words follow, as they are beside it. */
const inboxWakeBesideWords = (command: InboxReplyCommand): string =>
  inboxWakeText(command).replace(
    /^((?:This is a user reply|The person) [^\n]*?) Their (?:reply|message) follows as they wrote it(?:[:;] ([a-z])|\.)/m,
    (_all, before: string, next?: string) => (next ? `${before} ${next.toUpperCase()}` : before),
  )

/**
 * Commands that went in with Send now, as two parts: the person's words alone, to hand over as their message, and a
 * note with all the rest. Null when the words can't be told apart in every one of them: the wake then goes in whole.
 */
export function inboxOwnWordsParts(commands: readonly InboxReplyCommand[]): { words: string; note: string } | null {
  const said: string[] = []
  const rest: InboxReplyCommand[] = []
  for (const command of commands) {
    const words = typeof command.own === 'string' ? command.own.trim() : ''
    if (!words || command.moved || command.handed_away || command.tidy || command.ack_of || command.subagent) return null
    const pieces = command.body.split(words)
    if (pieces.length !== 2) return null
    said.push(words)
    rest.push({ ...command, body: pieces.join(INBOX_OWN_WORDS_SLOT) })
  }
  return { words: said.join('\n\n'), note: `${INBOX_OWN_WORDS_NOTE_LEAD}\n\n${inboxWakeTogetherText(rest, Date.now(), inboxWakeBesideWords)}` }
}

/**
 * The turn a connection submits when a reply it put into a running turn
 * arrived as that turn ended, so the model never read it: the reply is in
 * the conversation already, so this only points at it.
 */
export function inboxSentNowFollowUpText(command: Pick<InboxReplyCommand, 'id' | 'subject' | 'type'>): string {
  const subject = (command.subject ?? '').replace(/\s+/g, ' ').trim() || (command.type === 'message' ? 'a message' : 'a reply')
  return `Plannotator Inbox: ${subject} (${command.id})\nThe person's ${command.type === 'message' ? 'message' : 'reply'} above (${command.id}) arrived as your last turn was ending. If you have not answered it yet, answer it now.`
}

export function parseInboxBridgeCommands(text: string): InboxReplyCommand[] {
  try {
    const body = JSON.parse(text) as { commands?: unknown }
    if (!Array.isArray(body.commands)) return []
    return body.commands.filter((command): command is InboxReplyCommand => {
      if (!command || typeof command !== 'object') return false
      const c = command as Record<string, unknown>
      return (c.type === 'reply' || c.type === 'message') && typeof c.id === 'string' && typeof c.thread_id === 'string' && typeof c.body === 'string'
    })
  } catch {
    return []
  }
}

/**
 * The second line of the wake carrying the Inbox's note that a session's questions moved to another thread
 * (`moved`): a notice, not the person's words, so nothing to answer (approved 2026-11-22).
 */
export const INBOX_MOVED_WAKE_INSTRUCTION = 'This is a notice from Plannotator Inbox, not a reply from the person. Nothing here needs an answer.'

/** The fixed second line of every wake: who is speaking, and how to answer. */
export const INBOX_WAKE_INSTRUCTION =
  "This is a user reply from Plannotator Inbox. Their reply follows as they wrote it: it is their answer to you. When they need to hear back, answer in the same thread: plannotator_inbox send_message with reply_to set to the id in parentheses on the line above."

/**
 * The fixed second line of a Re-ask wake (approval "inbox-reask"): the person
 * asked for the open questions again, in one message, and how to answer.
 */
export const INBOX_REASK_INSTRUCTION =
  "The person asked, from the Plannotator Inbox, for the open questions in this thread to be asked again, together in one new message. The questions and what to do with each follow. Answer in the same thread: plannotator_inbox send_message with reply_to set to the id in parentheses on the line above."

/** What a Re-ask note lists: only questions (absent), only action items, or both (#2059). */
export type InboxReaskItems = 'actions' | 'both' | undefined

const reaskWords = (items: InboxReaskItems): { what: string; they: string } =>
  items === 'actions'
    ? { what: 'open action items', they: 'The action items' }
    : items === 'both'
      ? { what: 'open questions and action items', they: 'They' }
      : { what: 'open questions', they: 'The questions' }

/** What a Re-ask note's ids (`<message id>/<key>`; an action item's key starts with a-) list. */
export function inboxReaskItemsOf(ids: readonly string[] | undefined): InboxReaskItems {
  const actions = (ids ?? []).filter((id) => id.includes('/a-')).length
  if (actions === 0) return undefined
  return actions === (ids ?? []).length ? 'actions' : 'both'
}

/**
 * The Re-ask wake's second line, naming only what the note lists. With only
 * questions, more than one, it is INBOX_REASK_INSTRUCTION byte for byte.
 * `one`: the note lists a single question or action item.
 */
export function inboxReaskInstruction(items: InboxReaskItems, one = false): string {
  if (one && items !== 'both') {
    const what = items === 'actions' ? 'action item' : 'question'
    return `The person asked, from the Plannotator Inbox, for the open ${what} in this thread to be asked again, in one new message. The ${what} and what to do with it follow. Answer in the same thread: plannotator_inbox send_message with reply_to set to the id in parentheses on the line above.`
  }
  if (items !== 'actions' && items !== 'both') return INBOX_REASK_INSTRUCTION
  const { what, they } = reaskWords(items)
  return `The person asked, from the Plannotator Inbox, for the ${what} in this thread to be asked again, together in one new message. ${they} and what to do with each follow. Answer in the same thread: plannotator_inbox send_message with reply_to set to the id in parentheses on the line above.`
}

/**
 * The line under INBOX_REASK_INSTRUCTION on a Re-ask the person sent to this
 * session because the session that asked had ended: the questions are
 * another session's, and this one takes them over.
 */
export function inboxReaskRedirectedLine(asker: string, id: string, items?: InboxReaskItems, one = false): string {
  if (one && items !== 'both') {
    const what = items === 'actions' ? 'This action item' : 'This question'
    return `${what} was asked by another ${asker} session, which has ended; the person picked you to take it over. Read the thread first with read_thread (message_id ${id}), then ask it again as below if it is still needed.`
  }
  const these = items === 'actions' ? 'These action items' : items === 'both' ? 'These questions and action items' : 'These questions'
  return `${these} were asked by another ${asker} session, which has ended; the person picked you to take them over. Read the thread first with read_thread (message_id ${id}), then ask the ones still needed again as below.`
}

/** The fixed second line of a New message wake: the person wrote first, and how to answer. */
export const INBOX_MESSAGE_INSTRUCTION =
  "The person wrote to you from the Plannotator Inbox. Their message follows as they wrote it: it is from them, not from the Inbox. When they need to hear back, answer in the same thread: plannotator_inbox send_message with reply_to set to the id in parentheses on the line above."

/**
 * The fixed second line of a wake for a thread the person started from the
 * Inbox (compose): their own idea or request, not an answer to something the
 * agent asked, and possibly unrelated to its current work.
 */
export const INBOX_NEW_THREAD_INSTRUCTION =
  "The person started a new thread with you in the Plannotator Inbox: an idea or a request of their own, not an answer to something you asked. Their message follows as they wrote it. It may be unrelated to what you were doing; say how you will handle it before you start. When they need to hear back, answer in the same thread: plannotator_inbox send_message with reply_to set to the id in parentheses on the line above."

/**
 * The line under the instruction (and any redirected or continues line) on a
 * command that carries `name_thread`: the agent names the thread the person
 * started, with send_message's `thread` on its reply (approval
 * "inbox-agent-names-own-thread"; the name is the thread's chip).
 */
export const INBOX_NAME_THREAD_LINE =
  "Name this thread in your reply: pass `thread` with a few words saying what it is about. The first name you give sets it, once."

/**
 * The line under the instruction (and the naming line) on a launched
 * session's first wake (`launched`, approval "inbox-launched-agent-note"):
 * the person started it from the Inbox, reads the Inbox and not its chat,
 * and no one is at its terminal.
 */
export const INBOX_LAUNCHED_LINE =
  "You joined the person's Plannotator Inbox: they started this session from it. They read the Inbox, not this chat, and no one is at this terminal, so send there what they should see and ask there as `:::question` blocks, never in the chat (AskUserQuestion or similar)."

/** Under INBOX_LAUNCHED_LINE when a Claude Code session was launched into a project folder (Claude Code keeps its own edits apart). */
export const INBOX_LAUNCHED_PROJECT_LINE_CLAUDE =
  "Other agents may be working in this folder. When you report, say where your work is (its branch or folder)."

/** Under INBOX_LAUNCHED_LINE when a Pi session was launched into a project folder. */
export const INBOX_LAUNCHED_PROJECT_LINE_PI =
  "Other agents may be working in this folder. In a git repository, work in a git worktree of your own unless your instructions (CLAUDE.md, AGENTS.md, the person's rules) or their message say otherwise, and say where your work is when you report."

/**
 * A launched session's first-wake lines (`InboxReplyCommand.launched`):
 * INBOX_LAUNCHED_LINE, then, in a project folder, the line for its agent.
 * `[]` for anything else.
 */
export function inboxLaunchedLines(launched: unknown): string[] {
  if (!launched || typeof launched !== 'object') return []
  const { agent, project } = launched as Record<string, unknown>
  if (project !== true) return [INBOX_LAUNCHED_LINE]
  if (agent === 'pi') return [INBOX_LAUNCHED_LINE, INBOX_LAUNCHED_PROJECT_LINE_PI]
  if (agent === 'claude-code') return [INBOX_LAUNCHED_LINE, INBOX_LAUNCHED_PROJECT_LINE_CLAUDE]
  return [INBOX_LAUNCHED_LINE]
}

/**
 * The line under the instruction on a message that adds to a thread the
 * person started with another session: the session reading it has not seen
 * that thread, so it reads it first.
 */
export function inboxContinuesLine(id: string): string {
  return `This continues a thread the person started with another session; you have not seen it. Read it first with read_thread (message_id ${id}), then answer in it with reply_to ${id}.`
}

/**
 * The longest asking-agent name a redirected wake carries. The server names
 * it from the host (`Claude Code`); the wake takes only a host's own name
 * (INBOX_WAKE_AGENT_NAMES), because it goes into another session's prompt.
 */
export const INBOX_REDIRECTED_NAME_MAX = 40

/**
 * The line under the instruction on a reply written to another session that
 * has ended: the session reading it never asked, so it reads the thread first.
 */
export function inboxRedirectedLine(asker: string, id: string): string {
  return `This reply was written to another ${asker} session that has ended. Read the thread with read_thread to see what it asked, then answer with reply_to ${id}.`
}

/**
 * The person's reaction as a wake and read_thread say it (approval
 * "inbox-reaction-tray", addendum 2026-11-07T12:20Z: every reaction, 👍
 * included, is one quick label): one short emoji (pictographic, a flag or a
 * keycap) with no spaces or controls, and its name with controls made spaces
 * and invisible format characters taken out (the joiner emoji use stays), at
 * most 24 characters ('' when it has none). 👍 Looks good when there is no
 * reaction (an ack from before the tray, an older Inbox), when it is not one,
 * or for 👍 with no name.
 */
export function inboxAckReaction(value: unknown): { emoji: string; label: string } {
  const thumbs = { emoji: '👍', label: 'Looks good' }
  if (!value || typeof value !== 'object') return thumbs
  const { emoji, label } = value as { emoji?: unknown; label?: unknown }
  if (typeof emoji !== 'string' || emoji.length === 0 || emoji.length > 16 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(emoji) || /[\s\p{Cc}\p{Cf}]/u.test(emoji.replace(/[\u200d\ufe0f\u{e0020}-\u{e007f}]/gu, ''))) return thumbs
  const text = typeof label === 'string' ? label.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/(?!\u200d)\p{Cf}/gu, '').replace(/\s+/g, ' ').trim() : ''
  const name = [...text].slice(0, 24).join('').trim()
  if (!name && emoji === '👍') return thumbs
  return { emoji, label: name }
}

/** What 👍 Looks good means to the agent (approved 2026-11-15: "a thumbs-up means go"); no other reaction carries it. */
export const INBOX_ACK_GO = 'Take it as a go.'

/**
 * The whole of a reaction's wake under its first line, and the body of the
 * note the Inbox stores for it: the reaction the person ended on when the
 * Undo window closed (`inboxAckReaction`), with its name when it has one.
 */
export function inboxAckLine(messageId: string, reaction?: unknown): string {
  const picked = inboxAckReaction(reaction)
  const go = picked.emoji === '👍' && picked.label === 'Looks good' ? ` ${INBOX_ACK_GO}` : ''
  return `The person reacted ${picked.emoji}${picked.label ? ` ${picked.label}` : ''} to your message (${messageId}).${go}`
}

/**
 * The thread id a wake names: the Inbox's own id shape only (`msg_` + a ULID
 * today), so nothing else a command carries reaches the prompt there.
 * Anything else (an older Inbox without the field) is ''.
 */
function wakeThreadId(value: unknown): string {
  return typeof value === 'string' && /^msg_[0-9A-Za-z]{1,64}$/.test(value) ? value : ''
}

/** The closing line of every wake but a 👍's, after the body: how to read more, and where the Inbox explains itself. */
export const INBOX_WAKE_CLOSING_LINE = '[for context: read_thread (opt: set limit) or search · help: plannotator inbox --help]'

/** How long ago `at` was, in short plain words ("a minute ago", "11 hours ago"), or '' when it is not a time. */
export function inboxWakeAgo(at: unknown, now: number): string {
  const then = typeof at === 'string' ? Date.parse(at) : Number.NaN
  if (!Number.isFinite(then)) return ''
  const minutes = Math.floor((now - then) / 60_000)
  // Also a clock a little behind the writer's.
  if (minutes < 1) return 'just now'
  if (minutes < 2) return 'a minute ago'
  if (minutes < 60) return `${minutes} minutes ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 2) return 'an hour ago'
  if (hours < 24) return `${hours} hours ago`
  const days = Math.floor(hours / 24)
  return days < 2 ? 'a day ago' : `${days} days ago`
}

const wakeCount = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null)

const wakePlural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * `[Thread <id>: 14 messages, 1 question open, don't re-ask it. Your last
 * message was a minute ago]`, under the wake's first lines, or '' without the
 * Inbox's data (an older Inbox). A Re-ask asks for the questions again, so it
 * leaves out "don't re-ask". `queued`: the text goes into a host's queue and
 * may wait there through a turn, so it never says "nothing open": the agent
 * may have asked something by the time it reads this.
 */
export function inboxWakeDetailsLine(threadId: unknown, context: unknown, options: { now: number; reask?: boolean; queued?: boolean }): string {
  const thread = wakeThreadId(threadId)
  if (!thread || !context || typeof context !== 'object') return ''
  const { messages, open_questions, open_actions, last_agent_at } = context as Record<string, unknown>
  const count = wakeCount(messages)
  const questions = wakeCount(open_questions)
  const actions = wakeCount(open_actions)
  if (count === null || questions === null || actions === null) return ''
  const asked = questions > 0 ? `${wakePlural(questions, 'question')} open${options.reask ? '' : `, don't re-ask ${questions === 1 ? 'it' : 'them'}; if the reply answers ${questions === 1 ? 'it' : 'one'}, use answered_in_reply. If your work changed ${questions === 1 ? 'it' : 'one'} (new pictures, choices or words), ask the new version and put the old one's id in supersedes, so its card closes. If your work settled ${questions === 1 ? 'it' : 'one'}, or it no longer matters, take it back: put its id in supersedes on your next message here`}` : ''
  const acting = actions > 0 ? `${wakePlural(actions, 'action item')} open` : ''
  // The action count goes first: after the sentences it would read as part of them.
  const state = (options.reask ? [asked, acting] : [acting, asked]).filter(Boolean).join(', ') || (options.queued ? '' : 'nothing open')
  const ago = inboxWakeAgo(last_agent_at, options.now)
  return `[Thread ${thread}: ${wakePlural(count, 'message')}${state ? `, ${state}` : ''}${ago ? `. Your last message was ${ago}` : ''}]`
}

/**
 * Text an agent wrote, as a wake may quote it: one line, no control, format or
 * separator characters, and no brackets or double quotes, so it can neither
 * start another line of the wake nor end this one early.
 */
function wakeQuote(value: unknown): string {
  if (typeof value !== 'string') return ''
  const flat = value
    .replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\p{Cf}+/gu, '')
    .replace(/[[\]]/g, '')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...flat]
  return chars.length > 120 ? `${chars.slice(0, 120).join('').trimEnd()}…` : flat
}

/**
 * `[Replying to your message from 6 hours ago (<id>): "The first words…"]`, or,
 * with no words to quote, `…(<id>), with 3 questions]`. '' without the Inbox's data. A message its subagent wrote names
 * that subagent, and says what to do with the answer (`forIt`: the wake says that already).
 */
export function inboxWakeReplyingLine(target: unknown, now: number, forIt = false): string {
  if (!target || typeof target !== 'object') return ''
  const { id, at, quote, questions, actions, subagent } = target as Record<string, unknown>
  const message = wakeThreadId(id)
  const ago = inboxWakeAgo(at, now)
  if (!message || !ago) return ''
  const { id: agentId, name } = (subagent && typeof subagent === 'object' ? subagent : {}) as Record<string, unknown>
  const by = typeof agentId === 'string' && /^[\w-]{1,64}$/.test(agentId) ? agentId : null
  const head = `Replying to ${by ? `your subagent "${wakeQuote(name) || 'Subagent'}" (agent ${by}): its` : 'your'} message from ${ago} (${message})`
  const tail = by && !forIt ? `. Pass the answer on to it with SendMessage; if it can't be reached, act on it yourself` : ''
  const words = wakeQuote(quote)
  if (words) return `[${head}: "${words}"${tail}]`
  const asked: string[] = []
  if ((wakeCount(questions) ?? 0) > 0) asked.push(wakePlural(questions as number, 'question'))
  if ((wakeCount(actions) ?? 0) > 0) asked.push(wakePlural(actions as number, 'action item'))
  return `[${head}${asked.length > 0 ? `, with ${asked.join(' and ')}` : ''}${tail}]`
}

/**
 * The command as a wake with a details line words it: the body without the
 * still-open sentence, only when the details line says it instead (it prints,
 * and counts a question open). Otherwise, and when that sentence is all the
 * body holds, the body stays.
 */
export function inboxWakeCommand<T extends { body: string; thread_id?: unknown; context?: unknown }>(command: T): T {
  if (!command.context || typeof command.context !== 'object') return command
  const { still_open_line: line, still_open_at: at, ...context } = command.context as Record<string, unknown>
  if (typeof line !== 'string' || line === '') return command
  if (!inboxWakeDetailsLine(command.thread_id, context, { now: 0 }) || !wakeCount(context.open_questions)) return { ...command, context }
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 || !command.body.startsWith(line, at)) return { ...command, context }
  const end = at + line.length
  const alone = (at === 0 || command.body.slice(at - 2, at) === '\n\n') && (end === command.body.length || command.body.slice(end, end + 2) === '\n\n')
  if (!alone) return { ...command, context }
  const body = [command.body.slice(0, Math.max(0, at - 2)), command.body.slice(end + 2)].filter((part) => part !== '').join('\n\n')
  return { ...command, context, body: body === '' ? command.body : body }
}

/**
 * The turn a reply or a message becomes: `Plannotator Inbox: <title> (<id>)`
 * (the title is the command's `subject`, or `a reply` / `a message` without
 * one), the fixed instruction line for its type (a reply, a New message, or a
 * thread the person started; on a redirected reply, the line
 * saying so under it; on a launched session's first wake, `inboxLaunchedLines`
 * after the naming line), the details and Replying to lines when the Inbox sent
 * their data (`inboxWakeDetailsLine`, `inboxWakeReplyingLine`), then the words
 * verbatim (a line of the "rules changed" paragraph in them quoted: `inboxWakeWordsUnframed`), then
 * INBOX_WAKE_CLOSING_LINE. Never the thread re-sent. A 👍 Looks
 * good (`ack_of`) is the first line and `inboxAckLine`, closed by
 * `[thread <id>]` alone. The note that a session's questions moved (`moved`)
 * is the first line, INBOX_MOVED_WAKE_INSTRUCTION and the note, closed by
 * `[thread <id>]` alone: no reply instruction.
 */
export function inboxWakeText(
  command: Pick<InboxReplyCommand, 'id' | 'subject' | 'body'> & {
    type?: InboxReplyCommand['type']
    thread_id?: unknown
    redirected_from?: string | null
    new_thread?: boolean
    continues_thread?: boolean
    name_thread?: boolean
    launched?: unknown
    ack_of?: string
    ack_reaction?: unknown
    moved?: unknown
    notice?: unknown
    tagged?: { owner?: unknown } | null
    also_tagged?: unknown
    added?: unknown
    handoff?: { from?: unknown; no_note?: unknown } | null
    handed_away?: { to?: unknown } | null
    reask?: boolean
    reask_items?: unknown
    reask_one?: unknown
    tidy?: boolean
    steps?: unknown
    pulls_changed?: unknown
    steps_start?: unknown
    done_known?: unknown
    rules_changed?: unknown
    late?: unknown
    context?: unknown
    subagent?: unknown
  },
  now: number = Date.now(),
  wording: { queued?: boolean } = {},
): string {
  // Tidy: the body is the wake; it spans threads, so the closing line names none.
  if (command.tidy === true) {
    return `Plannotator Inbox: ${(command.subject ?? '').replace(/\s+/g, ' ').trim() || 'Tidy'} (${command.id})\n${command.body}\n\n${INBOX_WAKE_CLOSING_LINE}`
  }
  if (typeof command.ack_of === 'string' && command.ack_of !== '') {
    const ackSubject = (command.subject ?? '').replace(/\s+/g, ' ').trim() || 'a message'
    const thread = wakeThreadId(command.thread_id)
    return `Plannotator Inbox: ${ackSubject} (${command.id})\n${inboxAckLine(command.ack_of, command.ack_reaction)}${thread ? `\n\n[thread ${thread}]` : ''}`
  }
  const late = typeof command.late === 'string' && command.late.length <= 400 && !/[\r\n]/.test(command.late) && command.late.trim() !== '' ? `${command.late.trim()}\n` : ''
  // The note that this session's questions moved: a notice, never a reply to answer in the archived thread. Ship's
  // note carries its own first line (`notice`).
  if (command.moved === true) {
    const movedSubject = (command.subject ?? '').replace(/\s+/g, ' ').trim() || 'a message'
    const thread = wakeThreadId(command.thread_id)
    const notice = typeof command.notice === 'string' && command.notice.trim() !== '' && command.notice.length <= 300 && !/[\r\n]/.test(command.notice) ? command.notice.trim() : INBOX_MOVED_WAKE_INSTRUCTION
    return `Plannotator Inbox: ${movedSubject} (${command.id})\n${late}${notice}\n\n${command.body}${thread ? `\n\n[thread ${thread}]` : ''}`
  }
  // The session's steps in this thread (approval "inbox-thread-steps"), its own paragraph before the closing line;
  // with none there yet and the person's answers in this reply, the line that says when to start one.
  const steps = wakeSteps(command.steps)
  // What the person changed in the thread's PRs (approval "inbox-pr-binding"), its own paragraph too.
  const pulls = wakePullsChanged(command.pulls_changed)
  const stepsLine = steps ? inboxStepsWakeLine(steps) : command.steps_start === true ? INBOX_STEPS_START_WAKE_LINE : ''
  const { body: words, context } = inboxWakeCommand(command)
  const body = inboxWakeWordsUnframed(words)
  const answers = command.type !== 'message' && /^## Answers to your questions$/m.test(body)
  const rules = typeof command.rules_changed === 'string' && command.rules_changed.trim() !== '' ? `\n\n${command.rules_changed.trim()}` : ''
  const closing = `${answers ? `\n\n${INBOX_ANSWERS_WAKE_LINE}` : ''}${pulls ? `\n\n${inboxPullsWakeLine(pulls)}` : ''}${stepsLine ? `\n\n${stepsLine}` : ''}${command.done_known === true ? `\n\n${INBOX_DONE_WAKE_LINE}` : ''}${rules}\n\n${INBOX_WAKE_CLOSING_LINE}`
  const details = inboxWakeDetailsLine(command.thread_id, context, { now, reask: command.reask === true, queued: wording.queued === true })
  // Written to one subagent, and not handed to it: this session passes it on.
  const { id: forId, name: forName } = (command.subagent && typeof command.subagent === 'object' ? command.subagent : {}) as Record<string, unknown>
  const forOne = typeof forId === 'string' && /^[\w-]{1,64}$/.test(forId) ? `\n[This is for your subagent "${wakeQuote(forName) || 'Subagent'}" (agent ${forId}): pass it on to it with SendMessage; if it can't be reached, act on it yourself]` : ''
  const target = details ? inboxWakeReplyingLine((context as { replying_to?: unknown }).replying_to, now, forOne !== '') : ''
  // No details (a brand new thread, a hand-off notice, an older Inbox): the wake still names its thread.
  const thread = wakeThreadId(command.thread_id)
  const facts = `${forOne}${details ? `\n${details}${target ? `\n${target}` : ''}` : thread ? `\n[Thread ${thread}]` : ''}`
  const subject = (command.subject ?? '').replace(/\s+/g, ' ').trim() || (command.type === 'message' ? 'a message' : 'a reply')
  // The thread was handed to another session: the notice alone.
  if (command.handed_away && typeof command.handed_away === 'object') {
    const to = wakeName(command.handed_away.to) || 'another agent'
    return `Plannotator Inbox: ${subject} (${command.id})\n${late}${inboxHandedAwayLine(to)}${facts}${closing}`
  }
  // Handed this thread: it is this session's now; read it first.
  if (command.handoff && typeof command.handoff === 'object') {
    const from = wakeName(command.handoff.from) || 'another agent'
    // None of the person's words: the no-note sentence, then the Inbox's own lines (still open, side thread, where
    // they sent it from), which are never a note.
    if (command.handoff.no_note === true) {
      return `Plannotator Inbox: ${subject} (${command.id})\n${late}${INBOX_HANDOFF_NO_NOTE_INSTRUCTION}\n${inboxHandoffLine(from, command.id)}${facts}${body.trim() ? `\n\n${body.trim()}` : ''}${closing}`
    }
    return `Plannotator Inbox: ${subject} (${command.id})\n${late}${INBOX_HANDOFF_INSTRUCTION}\n${inboxHandoffLine(from, command.id)}${facts}\n\n${body}${closing}`
  }
  // Tagged into a thread another session owns: what it is, then read the thread first.
  if (command.tagged && typeof command.tagged === 'object') {
    const owner = wakeName(command.tagged.owner) || 'another agent'
    if (command.added === true) {
      return `Plannotator Inbox: ${subject} (${command.id})\n${late}${INBOX_ADDED_INSTRUCTION}\n${inboxAddedLine(owner, command.id)}${facts}\n\n${body}${closing}`
    }
    return `Plannotator Inbox: ${subject} (${command.id})\n${late}${INBOX_TAGGED_INSTRUCTION}\n${inboxTaggedLine(owner, command.id)}${facts}\n\n${body}${closing}`
  }
  const others = Array.isArray(command.also_tagged)
    ? command.also_tagged
        .filter((name) => typeof name === 'string' && name.trim() !== '')
        .map((name) => wakeName(name) || 'another agent')
        .slice(0, 8)
    : []
  const also = others.length > 0 ? `\n${inboxAlsoTaggedLine(others)}` : ''
  const reaskItems: InboxReaskItems = command.reask_items === 'actions' || command.reask_items === 'both' ? command.reask_items : undefined
  const reaskOne = command.reask_one === true
  const instruction =
    command.type === 'message'
      ? command.new_thread === true
        ? INBOX_NEW_THREAD_INSTRUCTION
        : INBOX_MESSAGE_INSTRUCTION
      : command.reask === true
        ? inboxReaskInstruction(reaskItems, reaskOne)
        : INBOX_WAKE_INSTRUCTION
  const asker =
    command.type !== 'message' && typeof command.redirected_from === 'string' && command.redirected_from.trim() !== ''
      ? wakeName(command.redirected_from) || 'agent'
      : ''
  const redirected = asker
    ? `\n${command.reask === true ? inboxReaskRedirectedLine(asker, command.id, reaskItems, reaskOne) : inboxRedirectedLine(asker, command.id)}`
    : command.continues_thread === true
      ? `\n${inboxContinuesLine(command.id)}`
      : ''
  const naming = command.name_thread === true ? `\n${INBOX_NAME_THREAD_LINE}` : ''
  // A session the Inbox launched, on its first wake: where the person reads, and (in a project folder) other agents.
  const launched = inboxLaunchedLines(command.launched).map((line) => `\n${line}`).join('')
  return `Plannotator Inbox: ${subject} (${command.id})\n${late}${instruction}${redirected}${also}${naming}${launched}${facts}\n\n${body}${closing}`
}

/**
 * A session is live while its connection polled within this long (plan step
 * 8): New message is addressed only to a live session. A connection polls
 * again at once after each held poll (at most 25 s), so a running session is
 * never this long without one.
 */
export const INBOX_SESSION_LIVE_MS = 30_000

/**
 * A claimed reply whose claimant stopped saying it is alive for this long has
 * a claimant that quit: the Claude Code mod reports it then, and the Inbox
 * reads it as stuck once that session is gone too.
 */
export const INBOX_UNDELIVERED_AFTER_MS = 60_000

/**
 * The person's rules as the Inbox note in an agent's instructions file
 * carries them (packages/server/inbox-agent-notes.ts), right after the note's
 * own lines: one blank line, INBOX_RULES_LEAD, then the rules as written
 * (trimmed, LF line endings). The same lead and words the reminder adds.
 */
export function inboxNoteRulesSection(rules: string): string {
  return `\n\n${INBOX_RULES_LEAD}\n${rules.trim().replace(/\r\n?/g, '\n')}`
}

/**
 * Whether an instructions file holds the Inbox note carrying exactly these
 * rules: one start line, one end line after it, and the block ends with
 * inboxNoteRulesSection(rules) (line endings aside; the lines above may be the
 * person's own edit). A host's reminder then leaves the rules out: the agent
 * has them from the file, once. Read once per session start, with the rules.
 */
export function inboxNoteHoldsRules(fileText: string, rules: string | null | undefined): boolean {
  if (typeof rules !== 'string' || rules.trim() === '') return false
  const text = fileText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const starts = [...text.matchAll(/^<!-- plannotator-inbox:start\b[^\n]*-->[ \t]*$/gm)]
  const ends = [...text.matchAll(/^<!-- plannotator-inbox:end -->[ \t]*$/gm)]
  if (starts.length !== 1 || ends.length !== 1 || ends[0]!.index! < starts[0]!.index!) return false
  return text.slice(starts[0]!.index!, ends[0]!.index!).endsWith(`${inboxNoteRulesSection(rules)}\n`)
}

/**
 * "Stuck on a prompt in its terminal" (owner, 2026-11-18): the poll and
 * `state` field by which a connection says its session waits on the person
 * in its own terminal right now, `{ kind: 'permission' | 'question' }`. The
 * kind only: never the prompt's words, its command or its title. Sent by the
 * Claude Code mod (`tool.check` answered `ask`, `AskUserQuestion`), the
 * OpenCode 2 plugin (`permission.asked`/`replied`, `form.created`) and Pi /
 * Oh My Pi (`ui_prompt_start`/`end`) on every poll and `state` event while
 * the prompt is up, and left out once it is answered or the turn ends. The
 * Inbox keeps the latest word (a poll or `state` event without it clears it)
 * and drops one not said again within INBOX_BLOCKED_STALE_MS. Only the
 * Agents list's status mark reads it. An older Inbox ignores it; an older
 * connection never sends it.
 *
 * With it (or without it), a connection sends INBOX_BLOCKED_AT_FIELD: when,
 * by its own clock, its word last changed. A body whose word is older than
 * the one the Inbox holds (a poll built before the `state` event that
 * cleared it, arriving after) changes nothing. A body without it (an older
 * connection) is taken as the latest, as before.
 */
export const INBOX_BLOCKED_FIELD = 'blocked'

/** When the connection's `blocked` word last changed, in ms by its own clock (see INBOX_BLOCKED_FIELD). */
export const INBOX_BLOCKED_AT_FIELD = 'blocked_at'

/** What a session waits on in its terminal (INBOX_BLOCKED_FIELD). */
export type InboxBlockedKind = 'permission' | 'question'

/** A `blocked` as a poll or `state` event carried it: a known kind, else null (none). */
export function parseInboxBlocked(value: unknown): InboxBlockedKind | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const kind = (value as Record<string, unknown>).kind
  return kind === 'permission' || kind === 'question' ? kind : null
}

/**
 * The fields for a poll or `state` body: `{ blocked: { kind } }` while blocked, else nothing (which clears it), and
 * `blocked_at`, when that word last changed (`at`, the connection's own clock), so an older body never undoes a newer one.
 */
export function inboxBlockedField(kind: InboxBlockedKind | null, at?: number): { blocked?: { kind: InboxBlockedKind }; blocked_at?: number } {
  return { ...(kind ? { [INBOX_BLOCKED_FIELD]: { kind } } : {}), ...(typeof at === 'number' && Number.isFinite(at) ? { [INBOX_BLOCKED_AT_FIELD]: at } : {}) }
}

/**
 * A `blocked` not said again for this long is dropped: a connection polls
 * again at most 25 s after its last poll, and says a change at once.
 */
export const INBOX_BLOCKED_STALE_MS = 45_000

/**
 * Whether the person has turned the Inbox on on this computer: a mark in the
 * Inbox folder (`inbox/turned-on`) that only a person's run of `plannotator
 * inbox` writes (bare, `--no-open`, `--open`: the `/plannotator-inbox`
 * commands run `--open`). Until it says on, no host registers the agents' tool
 * or its reminder, and nothing Plannotator starts by itself (`--background`, a
 * detached start, `restart`, the MCP server, `inbox call` and the other
 * commands that start the Inbox) starts it. Where an
 * Inbox already ran (`inbox/inbox.json`, from before the mark or from an older
 * `plannotator`), the first reader writes the mark on. Its text is
 * `{"on":true,"by":...,"at":...}`; only `"on":false` reads off, so a mark that
 * cannot be read keeps the Inbox on.
 */
export const INBOX_TURNED_ON_FILE = 'turned-on'

/**
 * The command every setup text gives an agent as its first Inbox step: it
 * turns the Inbox on, starts it detached, opens it, prints the URL and
 * returns, with or without a screen. Swap it here only.
 */
export const INBOX_SETUP_COMMAND = 'plannotator inbox --open'

/** What an agent gets when it reaches for the Inbox before the person turned it on. */
export const INBOX_OFF_LINE = `The Plannotator Inbox is off on this computer. \`${INBOX_SETUP_COMMAND}\` turns it on. If you are an agent, ask the person in the chat instead, and turn it on only if they ask you to.`

/** Whether a mark's text says on: anything but `"on": false` does (in doubt, on). */
export function inboxMarkSaysOn(text: string): boolean {
  try {
    return (JSON.parse(text) as { on?: unknown } | null)?.on !== false
  } catch {
    return true
  }
}

