/**
 * The Claude Code connection to the Plannotator Inbox (plan step 6): the
 * `plannotator_inbox` tool and the reply wake. One `InboxLink` per session,
 * owned by that session's `PlannotatorMod`.
 *
 * Registered wherever the inbox tool switch allows it
 * (`resolveInboxToolEnabled`, on by default), also before this computer ever
 * ran the Inbox. The tool's actions are the Inbox's own MCP tools, read from
 * its `/mcp` once at session start (`discoverInboxTools`): from a running
 * Inbox, else the list one last answered with, else the list bundled with the
 * mod (`INBOX_DEFAULT_TOOLS`, generated from a real Inbox). An older Inbox
 * offers fewer, and the tool simply has fewer actions. The tool list never
 * changes under a running session. With no `inbox/inbox.json` the link stays
 * silent (no HTTP, no files) until a call starts the Inbox.
 *
 * The tool: each call re-reads the registry (never caching the port or
 * token), starts a stopped Inbox with `plannotator inbox --background` (it
 * detaches into its own session and never opens a browser), and proxies the
 * call to the Inbox's `/mcp` with `project_path` the session's project folder
 * (`projectFolder`: where the session started, which a shell `cd` never
 * moves; or the folder the agent named, resolved against the current working
 * folder and checked to exist) and `agent_session` the host's real session
 * id. A send from elsewhere than the project folder also says where the agent
 * works now (INBOX_WORKING_FOLDER_META_KEY), for its relative paths.
 *
 * The wake: a 1 s tick long-polls `POST /api/inbox/bridge/poll` (bearer token,
 * no Origin) for the person's replies to this session's messages, with a 5 to
 * 60 s backoff that never gives up for good. A reply waits HERE until the
 * session has been idle for a tick (a pending `$.prompt.submit` cannot be
 * withdrawn, and a prompt the person typed, or a `/clear`, queued during a
 * turn goes first; one arriving at a session already idle that long goes in
 * as the poll answers, `startDelivery`), is checked once more with the Inbox, claimed once across
 * processes, submitted as a turn (`inboxWakeText`), and acknowledged
 * (`delivered`), which the thread shows as "Delivered to Claude Code, <time>".
 * Send now (the person pressed it in the Inbox; the command's `now`) does not
 * wait for idle: while a turn runs the reply goes INTO it as a user row
 * (`$.session.append`, which the turn's next model request carries; a
 * plugin's `$.prompt.submit` never folds into a running turn), else as a turn
 * at once. A row that landed as the turn made its last request is pointed at
 * by one short turn after (`inboxSentNowFollowUpText`). The poll says the
 * engine can (`send_now`), so the window offers Send now only then.
 * A New message the person addressed to this session (plan step 8) arrives
 * on the same poll and takes the same path. Each poll also tells the Inbox
 * where the session works and whether a turn runs, and a `state` event tells
 * it when a turn starts or ends: the Inbox lists live sessions from these.
 *
 * Two Claude Code processes on one session (`claude --continue` while the
 * first still runs): one of them polls and delivers, the holder of the
 * session's inbox lease (`watcher.json`, the person's last process wins, as
 * for reviews); a delivery is also claimed once per reply (mkdir), so a lease
 * race can never deliver twice. A reply another process claimed and never
 * delivered (it quit while the turn waited) is said once, with a toast.
 *
 * Ask AI: a poll answer can say a question waits on this session, and only
 * then does this link start a client on the session's Ask AI bridge
 * (`startAskClient`).
 */

import { bridgeBaseUrl, createBridge, type BridgeHandle } from './bridge'
import { PromptDropped, type Host, type HttpResult, type LoadedPluginInfo } from './host'
import { COMPACT_DROP_WINDOW_MS, COMPACTING_MAX_MS, holdAfterCompaction, holdAfterDrop, holdAfterStop, type WakeHold } from './inbox-wake-hold'
import { SubagentFeed } from './subagents'
import { isAbsolutePath } from './paths'
import { statFailureText } from './folder-stat'
import { shellArgv } from './shell'
import {
  INBOX_ASK_POLL_FIELD,
  INBOX_AUTO_RELOAD_POLL_FIELD,
  INBOX_CONTINUES_POLL_FIELD,
  INBOX_HANDED_OVER_POLL_FIELD,
  INBOX_PLACE_POLL_FIELD,
  INBOX_ORCA_CHAT_POLL_FIELD,
  INBOX_TITLE_POLL_FIELD,
  INBOX_MODEL_POLL_FIELD,
  INBOX_EFFORT_POLL_FIELD,
  INBOX_EFFORT_LEVELS,
  INBOX_CONTEXT_POLL_FIELD,
  INBOX_PLAN_LIMITS_POLL_FIELD,
  INBOX_FIRST_STARTED_POLL_FIELD,
  INBOX_BRIDGE_EVENT_PATH,
  INBOX_BRIDGE_MESSAGE_EVENT,
  INBOX_BRIDGE_INTO_TURN_EVENT,
  INBOX_BRIDGE_STEPS_EVENT,
  INBOX_BRIDGE_WORDS_EVENT,
  INBOX_BRIDGE_SUBAGENTS_EVENT,
  parseInboxStepsWanted,
  parseInboxMessagesWanted,
  parseInboxSubagentsWanted,
  type InboxBridgeStep,
  INBOX_BRIDGE_POLL_PATH,
  inboxAskBridgeBase,
  inboxReminderFor,
  inboxToolCall,
  inboxResultWithNote,
  inboxToolCallParams,
  INBOX_CALL_TIMEOUT_MS,
  inboxKeyedCall,
  inboxNoAnswerText,
  inboxToolResultText,
  inboxToolsWithStyle,
  inboxWritingStyleOfConfigText,
  INBOX_HELD_POLL_FIELD,
  INBOX_UNDELIVERABLE_POLL_FIELD,
  INBOX_RULES_CHANGED_POLL_FIELD,
  INBOX_CONTEXT_SINCE_POLL_FIELD,
  INBOX_OFF_POLL_FIELD,
  INBOX_OFF_TOOL_TEXT,
  inboxOffRefuses,
  inboxBlockedField,
  type InboxBlockedKind,
  INBOX_SEND_NOW_POLL_FIELD,
  INBOX_STEER_POLLS_POLL_FIELD,
  INBOX_TAGS_POLL_FIELD,
  INBOX_SESSION_LABEL_INPUT_MAX,
  INBOX_UNDELIVERED_AFTER_MS,
  inboxSentNowFollowUpText,
  inboxHealthPeeks,
  inboxSessionThreadsParams,
  inboxSessionThreadsText,
  INBOX_TOGETHER_EVENT_FIELD,
  inboxTogether,
  INBOX_OWN_WORDS_NOTE_LEAD,
  inboxOwnWordsParts,
  inboxWakeText,
  inboxWakeTogetherText,
  mcpAnswerOfResponse,
  parseInboxAskWaits,
  parseInboxBridgeCommands,
  parseInboxSubagentOrders,
  inboxSubagentWakeText,
  inboxSubagentByPersonText,
  inboxWakeCommand,
  INBOX_SUBAGENTS_DO_FIELD,
  INBOX_SUBAGENTS_SEEN_FIELD,
  parseInboxReloadOffer,
  parseInboxRegistry,
  parseInboxToolList,
  type InboxSessionPlace,
  type InboxRegistryView,
  type InboxReloadOffer,
  type InboxReplyCommand,
  type InboxToolInfo,
} from './inbox-contract'
import { INBOX_DEFAULT_TOOLS } from './inbox-default-tools'
import { commandStartsWake, InboxSlashCommands } from './inbox-commands'
import { aliveArgv, privateDirArgv } from './launch'
import type { TurnTracker } from './turns'
import { HandoverLog, INBOX_HANDOVER_LOG, INBOX_HANDOVER_STUCK_MS, idleStepOf, RepeatedFailure, type InboxUndeliverable } from './inbox-handover-watch'
import { INBOX_TAKEN_NO_TURN_MS, namesReply, type TakenReply, type TakenWake } from './inbox-taken-wake'

/**
 * The first Claude Code whose published hooks-module API documents
 * `$.session.append` (the 2.1.301 plugin-authoring types): the oldest engine
 * Send now is offered on. A module cannot test for the noun itself
 * (`claude plugin validate` refuses reading `$.session.append` as a value),
 * so the engine's version decides; an older or unknown one never advertises
 * Send now.
 */
export const SESSION_APPEND_MIN_ENGINE = '2.1.301'

/** The first engine whose `$.prompt.submit` with `wait: false` joins the running turn (measured: 2.1.332 kept it for a turn of its own). */
export const TURN_JOIN_MIN_ENGINE = '2.1.333'

export const SESSION_USAGE_MIN_ENGINE = '2.1.322'

export function engineAtLeast(version: string | null | undefined, min: string): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(typeof version === 'string' ? version.trim() : '')
  if (!parts) return false
  const want = min.split('.').map(Number)
  const have = parts.slice(1, 4).map(Number)
  for (let i = 0; i < 3; i++) {
    if (have[i]! !== want[i]!) return have[i]! > want[i]!
  }
  return true
}

/** Whether an engine version (`$.session.version()`'s `base`, else `version`) is at least SESSION_APPEND_MIN_ENGINE. */
export function engineHasSessionAppend(version: string | null | undefined): boolean {
  return engineAtLeast(version, SESSION_APPEND_MIN_ENGINE)
}

export function effortLevelOf(value: unknown): string | null {
  return typeof value === 'string' && (INBOX_EFFORT_LEVELS as readonly string[]).includes(value) ? value : null
}

/** plugin.json's `version` (the plugin this process loaded); null when unreadable. */
export function pluginVersionOf(text: string | null): string | null {
  if (!text) return null
  try {
    const parsed = JSON.parse(text) as { version?: unknown }
    return typeof parsed?.version === 'string' && parsed.version.trim() && parsed.version.length <= 64 ? parsed.version.trim() : null
  } catch {
    return null
  }
}

/** The host this connection names on its messages and deliveries. */
export const INBOX_HOST = 'claude-code'
/** How the person sees this agent in the Inbox. */
export const INBOX_AGENT_NAME = 'Claude Code'
/**
 * The variable the mod sets to the reminder text (with the tool's full
 * registered name) at session start, for the plugin's `SessionStart` command
 * hook matched on `compact` (hooks.json): after a compaction that hook prints
 * it, and the engine adds the line to the conversation. Unset when the
 * reminder is off. Set again before each compaction installs, to the reminder
 * plus the session's open threads (`inboxReminderWithThreads`). `$.env.set` needs the name spelled as a literal in
 * register.ts; register.test.ts keeps that spelling equal to this constant.
 */
export const INBOX_REMINDER_ENV = 'PLANNOTATOR_INBOX_REMINDER'

/**
 * Whether the conversation already had a model turn when this process first
 * saw it (its first `prompt.submit` or main-loop `turn.start` here): an
 * assistant row in `$.session.messages()`. True for `--resume`, `--continue`,
 * an in-process `/resume` and a fork (they carry their history); false for a
 * conversation that starts here (startup, `/clear`), whose first prompt is
 * not in the list yet. Anything unreadable counts as not resumed.
 */
export function conversationResumed(messages: unknown): boolean {
  return Array.isArray(messages) && messages.some((message) => !!message && typeof message === 'object' && (message as { role?: unknown }).role === 'assistant')
}

/**
 * What the conversation's first prompt in this process carries as
 * `prompt.submit` `context` (#2243): the reminder for a conversation that
 * starts here, or a resumed one whose session id has no record that its first
 * prompt got the reminder (a conversation from before this mod: the old
 * `prompt.context` block was rebuilt per process and never stored in the
 * transcript; or from before the Inbox ran here); the session's open Inbox
 * threads for any resumed one. Nothing on a prompt after the first, a meta
 * prompt or a slash command (a command may run no model turn, and the copy
 * would be counted for nothing).
 */
export function inboxFirstPromptContext(input: { delivered: boolean; resumed: boolean; recorded: boolean; isMeta: boolean; command: boolean }): { reminder: boolean; threads: boolean } | null {
  if (input.delivered || input.isMeta || input.command) return null
  return { reminder: !input.resumed || !input.recorded, threads: input.resumed }
}

/**
 * `$.store` key: the session ids whose first prompt carried the reminder,
 * each with when (`$.clock.now()` ms), so a resumed conversation that has it
 * gets only its threads. Kept to the newest INBOX_REMINDER_SESSIONS_MAX.
 */
export const STORE_INBOX_REMINDER_SESSIONS = 'inboxReminderSessions'
export const INBOX_REMINDER_SESSIONS_MAX = 500

/** The stored record: session id → when, anything else dropped. */
export function readReminderSessions(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [id, at] of Object.entries(value as Record<string, unknown>)) {
    if (id && typeof at === 'number' && Number.isFinite(at)) out[id] = at
  }
  return out
}

/** The record with `sessionId` added at `now`, the oldest beyond INBOX_REMINDER_SESSIONS_MAX dropped. */
export function withReminderSession(record: Record<string, number>, sessionId: string, now: number): Record<string, number> {
  const entries = Object.entries({ ...record, [sessionId]: now }).sort((a, b) => b[1] - a[1])
  return Object.fromEntries(entries.slice(0, INBOX_REMINDER_SESSIONS_MAX))
}

/**
 * The value of `PLANNOTATOR_INBOX_REMINDER`: the reminder naming the tool by
 * its registered full name while the reminder is on, else undefined (unset,
 * which also clears a value inherited from a parent Claude Code). The hook
 * prints it with `printf "%s\n"` (hooks.json), so every byte comes out as it
 * is, a custom text's backslashes, leading `-`, `%`, quotes and `$(...)`
 * included, and nothing in it runs.
 */
export function inboxReminderEnvValue(on: boolean, toolName: string | null, custom: string | null = null, rules: string | null = null): string | undefined {
  if (!on || !toolName) return undefined
  return inboxReminderFor(custom, toolName, { rules })
}

/**
 * The longest the session's thread list may take (the registry, the health
 * check and one read_thread list on a running Inbox; a local Inbox answers in
 * milliseconds). Past it there is no list, never an error.
 */
export const INBOX_SESSION_THREADS_TIMEOUT_MS = 1_500

/**
 * Whether a move of the session's root moves this session's Inbox project
 * (`InboxLink.projectFolder`). A shell `cd` never does: the project is the
 * session's root, `$.session.root()`, which moves only on Claude Code's own
 * `/cd`, a host's directory change or a worktree move (EnterWorktree; a
 * linked worktree folds into its main repository's project anyway). On: such
 * a move is deliberate, so the project follows it (the plain reading; the
 * owner's question on `/cd` is still open, 2026-10-29). Off: the folder the
 * session started in stands for its whole life. The one switch for that
 * question.
 */
export const INBOX_PROJECT_FOLLOWS_SLASH_CD = true

/**
 * The variable the mod exports beside PLANNOTATOR_SESSION_TAG: the folder
 * this session files under in the Inbox (`sessionProjectFolder`), as
 * `claude-code:<session id>:<folder>`. A `plannotator inbox call` or
 * `plannotator card` the session runs files there when it names no project,
 * so a shell `cd` never splits one session into two projects
 * (`inboxSessionProjectFromEnv` in apps/hook/server/inbox-mcp-shim.ts reads
 * it, only for a call filed as this very session). `$.env.set` needs the
 * name spelled as a literal in register.ts.
 */
export const INBOX_SESSION_PROJECT_ENV = 'PLANNOTATOR_SESSION_PROJECT'

/** PLANNOTATOR_SESSION_PROJECT's value for this session and folder. */
export function inboxSessionProjectEnvValue(sessionId: string, folder: string): string {
  return `${INBOX_HOST}:${sessionId}:${folder}`
}

/**
 * Who the session is in the Inbox when it is not the Claude Code session
 * itself: a T3 Code thread files as `t3` and the thread's id, the identity
 * T3's own processes give it (`inboxHostSessionFromEnv` in
 * apps/hook/server/inbox-mcp-shim.ts), so the thread is one agent whichever
 * way it reaches the Inbox.
 */
export interface InboxAgentIdentity {
  host: string
  session: string
  name: string
}

/** A T3 Code thread as the Inbox knows it: `INBOX_T3_HOST` and `INBOX_T3_NAME` in packages/core/inbox-t3.ts. */
export function inboxT3Agent(thread: string): InboxAgentIdentity {
  return { host: 't3', session: thread, name: 'T3 Code' }
}

/**
 * PLANNOTATOR_SESSION_PROJECT's value for `agent`, or null when its session
 * id holds a `:` (a T3 thread made by an agent or a scheduled task), which
 * the variable's `<host>:<session>:<folder>` cannot carry: such a session's
 * shell commands file in their own folder, as before.
 */
export function inboxAgentProjectEnvValue(agent: InboxAgentIdentity, folder: string): string | null {
  return agent.session.includes(':') ? null : `${agent.host}:${agent.session}:${folder}`
}

/** The folder name a session's Inbox files live under: an id's characters a file name cannot hold read `_`. */
export function inboxSessionDirName(session: string): string {
  return session.replace(/[^A-Za-z0-9._-]/g, '_')
}

/**
 * The folder a session files under (`InboxLink.projectFolder`'s rule): `live`
 * (the root now, while INBOX_PROJECT_FOLLOWS_SLASH_CD), else `first` (the root
 * first seen), each only while it exists; else the working folder. Null when
 * nothing answers with an absolute path.
 */
export async function sessionProjectFolder(host: Host, live: string | null, first: string | null, cwd: string | null): Promise<string | null> {
  const usable = async (folder: string | null): Promise<boolean> => !!folder && isAbsolutePath(folder) && (await host.exists(folder).catch(() => false))
  if (live && (await usable(live))) return live
  if (first && (await usable(first))) return first
  return cwd && isAbsolutePath(cwd) ? cwd : null
}

/** The Inbox tools whose relative paths resolve against the folder the agent works in (INBOX_WORKING_FOLDER_META_KEY). */
const INBOX_WORKING_FOLDER_ACTIONS: ReadonlySet<string> = new Set(['send_message', 'submit_guide'])

/**
 * The session's open Inbox threads as a few short lines
 * (`inboxSessionThreadsText`), or null: no Inbox has run here, it is not
 * running (it is never started for this), it did not answer within
 * INBOX_SESSION_THREADS_TIMEOUT_MS, the session has no open thread, or the
 * Inbox is older than the peek mark (its health has no `peek: true`: it would
 * make a project for the folder). Read with the peek mark, so the Inbox makes
 * no project and the rows do not count as the session having read the
 * threads. Never throws.
 */
export async function readSessionThreads(host: Host, dataDir: string, sessionId: string, cwd: string, toolName: string): Promise<string | null> {
  if (!sessionId || !isAbsolutePath(cwd)) return null
  const work = (async () => {
    const path = inboxRegistryPathOf(dataDir)
    if (!(await host.exists(path))) return null
    const registry = parseInboxRegistry(await host.readFile(path).catch(() => null))
    if (!registry) return null
    // Only the Inbox the registry names (its serverSession), never whatever else holds the port now,
    // and only one that honours the peek mark.
    const health = await host.fetch(`http://127.0.0.1:${registry.port}/api/inbox/health`, { method: 'GET', headers: {} }).catch(() => null)
    if (!health || health.status !== 200) return null
    try {
      if (!inboxHealthPeeks(JSON.parse(health.text), registry.serverSession)) return null
    } catch {
      return null
    }
    const answer = await mcpCall(host, registry.port, 'tools/call', inboxSessionThreadsParams(cwd, sessionId)).catch(() => null)
    if (!answer || !('result' in answer)) return null
    const result = answer.result as { isError?: unknown } | undefined
    return result?.isError === true ? null : inboxSessionThreadsText(result, toolName)
  })().catch(() => null)
  return (await within(host, INBOX_SESSION_THREADS_TIMEOUT_MS, work).catch(() => null)) ?? null
}

/**
 * What the plugin's SessionStart `compact` command hook prints after a
 * compaction: the reminder, then the session's open threads when it has any
 * (a blank line between), so the thread ids the conversation needs come from
 * the Inbox, not from the summary the model wrote for itself.
 */
export function inboxReminderWithThreads(reminder: string, threads: string | null): string {
  return threads ? `${reminder}\n\n${threads}` : reminder
}

/** `$.store` key: the Inbox tool list last read live, used when the Inbox is stopped at session start. */
export const STORE_INBOX_TOOLS = 'inboxTools'

/** Poll wait we ask for: under the server's 25 s hold and `$.http.fetch`'s 30 s. */
export const INBOX_POLL_WAIT_MS = 20_000
/** After a failed poll: 5 s, doubling to 60 s while the Inbox stays away, never giving up. */
export const INBOX_RETRY_MS = { first: 5_000, max: 60_000 } as const
/** The tick: one per second, as the mod's review watcher. */
export const INBOX_TICK_MS = 1_000
/**
 * A tick seen not firing for at least this long is armed again by the
 * self-heal (`InboxLink.ensureTicking`). Its looks are MOD_HEAL_EVERY_MS
 * apart, so a stopped tick is armed again 30 to 60 s after it stopped.
 */
const INBOX_TICK_STALL_MS = 10_000
/** Each reason a reply was not submitted is logged at most this often (`PLANNOTATOR_MOD_DEBUG`). */
const NOT_DELIVERING_LOG_EVERY_MS = 60_000
/** How often the lease is renewed or re-read. */
const LEASE_EVERY_MS = 5_000
/** A lease not renewed for this long belongs to a process that exited, slept or hung. */
export const INBOX_LEASE_STALE_MS = 20_000
/** How often a link that waits to know whether it is its session's own process asks again (`InboxLinkOptions.owner`). */
export const INBOX_OWNER_PROBE_EVERY_MS = 2_000
/** How long such a link asks that often before it settles on "not the session's own" (each touch starts this again). */
export const INBOX_OWNER_WAIT_MS = 180_000
/** How often it still asks once settled on no, for as long as it lives. */
export const INBOX_OWNER_REASK_EVERY_MS = 30_000
/** One ask's bound: a hang reads as no answer yet, never holding a tick or a tool call. */
export const INBOX_OWNER_ASK_TIMEOUT_MS = 2_000
/** How long a send from a process not yet known as its session's own keeps asking before it goes (`callTool`). */
export const INBOX_OWNER_SEND_WAIT_MS = 8_000
const INBOX_OWNER_SEND_WAIT_STEP_MS = 500

/**
 * What `InboxLinkOptions.owner` answers: `yes` true with the signal that said
 * so, false with why not, or null when this engine cannot tell (the link is
 * then the session's own, as without the option).
 */
export interface InboxOwnerAnswer {
  yes: boolean | null
  via: string
}
/** A claimed reply whose claimant stopped saying it is alive for this long is reported as undelivered (shared with the Inbox). */
export { INBOX_UNDELIVERED_AFTER_MS }
/**
 * The longest session start waits for a running Inbox's `tools/list`. The
 * person's first prompt waits for session.start, and `$.http.fetch` gives up
 * only after 30 s, so an Inbox that accepts and never answers (stopped with
 * Ctrl-Z, or a port another server reused and holds) would hold that prompt
 * for 30 s; past this bound the remembered list stands.
 */
export const INBOX_DISCOVER_TIMEOUT_MS = 2_000
/** How long the conversation is waited for when it is asked whether a reply ran; later, it cannot be read. */
export const INBOX_CONVERSATION_TIMEOUT_MS = 2_000
/**
 * The person's side of a request, a text block each (`Host.requestTexts`). A plugin's note can stand inside a tool's
 * result, as a reminder at its end (after Esc): only that part of a result counts, never what the tool itself said.
 * Throws for anything that is not a request's messages.
 */
export function requestTextsOf(messages: unknown): string[] {
  if (!Array.isArray(messages) || messages.some((message) => message?.content === undefined)) throw new Error('The conversation could not be read.')
  const blocksOf = (content: unknown): { type?: string; text?: string; content?: unknown }[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [])
  const texts = (content: unknown) => blocksOf(content).flatMap((block) => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
  return messages
    .filter((message) => message.role === 'user')
    .flatMap((message) => [...texts(message.content), ...blocksOf(message.content).flatMap((block) => (block.type === 'tool_result' ? texts(block.content).flatMap((text) => text.split('<system-reminder>').slice(1)) : []))])
}

/** A reply missing from a resumed conversation is looked for again after this long: its saved rows can come in late. */
export const INBOX_LOOK_AGAIN_MS = 3_000
/** `alive` this old: its process missed a few ticks, so whether it is gone is looked at (`goneFrom`). */
const HOLDER_QUIET_MS = 5_000
/** `in_turn` of a reply its own process left unread: nobody holds it. */
const LEFT_UNREAD = '0'
/** `plannotator inbox --background` waits up to 20 s for the Inbox to answer. */
const START_TIMEOUT_MS = 30_000

export function inboxRegistryPathOf(dataDir: string): string {
  return `${dataDir}/inbox/inbox.json`
}

/** This session's inbox folder in the mod's data: the lease and the delivery claims. */
export function inboxSessionDirOf(dataDir: string, sessionId: string): string {
  return `${dataDir}/claude-code-mod/${sessionId}/inbox`
}

/**
 * `$.store` key: what each session was named, for the Inbox's To picker. Kept in
 * the store, by session id, because the engine tells a plugin a session's name
 * nowhere else: no `$` call reads it and no module event carries it, and a
 * `--resume` restores it for the engine alone. Kept to the newest
 * INBOX_SESSION_NAMES_MAX.
 */
export const STORE_INBOX_SESSION_NAMES = 'inboxSessionNames'
export const INBOX_SESSION_NAMES_MAX = 500

/** The slash commands that change a session's name. `command.run` resolves their aliases (`/name`, `/reset`, `/new`). */
export const INBOX_SESSION_NAME_COMMANDS = ['clear', 'rename'] as const

export type InboxSessionNames = Record<string, { name: string; at: number }>

/** The stored record: session id → its name and when it was set, anything else dropped. */
export function readSessionNames(value: unknown): InboxSessionNames {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: InboxSessionNames = {}
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    const { name, at } = (entry ?? {}) as { name?: unknown; at?: unknown }
    if (id && name && typeof name === 'string' && typeof at === 'number' && Number.isFinite(at)) out[id] = { name, at }
  }
  return out
}

function withSessionName(record: InboxSessionNames, sessionId: string, given: string, now: number): InboxSessionNames {
  // The server reads no further, so a longer name only grows the store and every poll.
  const name = Array.from(given.slice(0, INBOX_SESSION_LABEL_INPUT_MAX * 2)).slice(0, INBOX_SESSION_LABEL_INPUT_MAX).join('').trimEnd()
  if ((record[sessionId]?.name ?? '') === name) return record
  const { [sessionId]: _old, ...rest } = record
  const entries = Object.entries(name ? { ...rest, [sessionId]: { name, at: now } } : rest).sort((a, b) => b[1].at - a[1].at)
  return Object.fromEntries(entries.slice(0, INBOX_SESSION_NAMES_MAX))
}

/**
 * The record after a `/rename` or `/clear` ran. `before` and `after` are the
 * session's id either side of it, since `/clear` moves it. The engine's rules:
 * - `/rename <name>` names the session. A bare `/rename` also names it, with a
 *   name the model makes up, which reaches no hook and no answer here: the session
 *   then reads as unnamed, since the name it had is no longer its name.
 * - `/clear` writes the name onto the new session id, so the name goes with it.
 * - `/clear <name>` names the session it left, and the new one has no name.
 */
export function sessionNamesAfterCommand(
  record: InboxSessionNames,
  run: { command: unknown; args: unknown; before: string; after: string },
  now: number,
): InboxSessionNames {
  const args = typeof run.args === 'string' ? run.args.trim() : ''
  if (run.command === 'rename') return withSessionName(record, run.after, args, now)
  // A `/clear` that left the session where it was did nothing to its name.
  if (run.command !== 'clear' || run.before === run.after) return record
  if (args) return withSessionName(record, run.before, args, now)
  const carried = record[run.before]?.name
  return carried ? withSessionName(record, run.after, carried, now) : record
}

/**
 * The session's title as Claude Code itself shows it: the latest
 * `{"type":"custom-title","customTitle":…}` line of its transcript. `/rename`
 * writes one, and so do `claude --name`, a rename from a phone or the resume
 * picker, and a hook or tool that appends one (#2450). The engine gives a plugin
 * no transcript path, so it is worked out from Claude Code's own layout
 * (`claudeTranscriptPaths`). Because the session's own model can append such a
 * line too, the label it gives is display only; the server refuses one that
 * reads as "You".
 *
 * Cheap on purpose, since every poll asks: a stat, and nothing more while the
 * file has not changed size. When it did, one `/bin/sh` reads only the bytes
 * added since the last read (the first read, and any read past that many new
 * bytes: the file's last TRANSCRIPT_TITLE_FIRST_READ_BYTES, where Claude Code
 * keeps a resumed session's title), and `awk` hands back only the title lines,
 * so a long transcript is never copied into the module. A last line with no
 * newline yet is read again once the file grows, never on every poll. Another
 * inode under the path is a rewrite: its end is read as new. A read that fails
 * or times out waits longer each time, and a region that fails
 * TRANSCRIPT_TITLE_FAILURES_MAX times is skipped. No file found, or a read
 * that fails: the last title, else null, and the
 * `/rename` store answers.
 */
export const TRANSCRIPT_TITLE_FIRST_READ_BYTES = 4 * 1024 * 1024
/** How long a transcript that was not found waits before it is looked for again. */
export const TRANSCRIPT_TITLE_LOCATE_RETRY_MS = 60_000
/** The longest title line read: a real one is short, and anything longer is cut and refused. */
const TRANSCRIPT_TITLE_LINE_MAX = 4_096
/** After a failed or timed-out read, the first wait before the next try; it doubles up to the most. */
export const TRANSCRIPT_TITLE_RETRY_MS = 5_000
export const TRANSCRIPT_TITLE_RETRY_MAX_MS = 5 * 60_000
/** Failed reads in a row of one region before it is skipped, so a region that always times out is not tried forever. */
export const TRANSCRIPT_TITLE_FAILURES_MAX = 3
/**
 * `$1` the 1-based byte to start at, `$2` the file, `$3` how many bytes, `$4`
 * the session id (only its own `ai-title` is kept, the last one in the region):
 * `id:<inode>` (`ls -di`, on macOS and Linux alike), each title line (the
 * last few), then `end:<bytes counted>:<last line's bytes>`. `awk` in the C
 * locale counts bytes on every platform. A title's quotes are bare only in a
 * real record: inside any other line's string they are escaped
 * (`\"type\":…`), so the pattern finds no message text.
 */
export const TRANSCRIPT_TITLE_SCRIPT = `ls -di -- "$2" 2>/dev/null | LC_ALL=C awk 'NR == 1 { print "id:" $1 }'; tail -c +"$1" -- "$2" 2>/dev/null | head -c "$3" | LC_ALL=C awk -v sid="$4" 'index($0, "\\"type\\":\\"custom-title\\"") { print substr($0, 1, ${TRANSCRIPT_TITLE_LINE_MAX}) } index($0, "\\"type\\":\\"ai-title\\"") && (index($0, "\\"sessionId\\":\\"" sid "\\"") || !index($0, "\\"sessionId\\"")) { ai = substr($0, 1, ${TRANSCRIPT_TITLE_LINE_MAX}) } { o += length($0) + 1; last = length($0) } END { if (ai != "") print ai; print "end:" o ":" last }' | tail -n 20; exit 0`

/** The file's identity in TRANSCRIPT_TITLE_SCRIPT's output (its inode), or null when the output has none. */
export function transcriptFileIdOf(output: string): string | null {
  return /^id:(\d+)$/m.exec(output)?.[1] ?? null
}

/** Claude Code's folder name for a project: every character but a letter or digit is `-`. Null past 200 (Claude Code adds a hash there). */
export function claudeProjectSlug(folder: string): string | null {
  const slug = folder.replace(/[^a-zA-Z0-9]/g, '-')
  return slug && slug.length <= 200 ? slug : null
}

/** Where Claude Code keeps `sessionId`'s transcript for each folder it may have started in, first first. */
export function claudeTranscriptPaths(configDir: string, folders: readonly string[], sessionId: string): string[] {
  if (!configDir || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId)) return []
  const base = configDir.replace(/[\\/]+$/, '')
  const out: string[] = []
  for (const folder of folders) {
    const slug = folder ? claudeProjectSlug(folder) : null
    const path = slug ? `${base}/projects/${slug}/${sessionId}.jsonl` : null
    if (path && !out.includes(path)) out.push(path)
  }
  return out
}

/**
 * The newest title in TRANSCRIPT_TITLE_SCRIPT's output for a read from `start`
 * over `length` bytes, and where the next read starts: past the region, or at
 * its last line when the region ended inside it (Claude Code was still writing
 * it), so that line is read again whole. Null when the output has no `end:`
 * (the read did not run through). `title`: undefined when the region had none.
 */
export function transcriptTitleOf(output: string, sessionId: string, start: number, length: number): { title: string | undefined; generated?: string; next: number } | null {
  let title: string | undefined
  let generated: string | undefined
  let end: { counted: number; last: number } | null = null
  for (const line of output.split('\n')) {
    const counts = /^end:(\d*):(\d*)$/.exec(line)
    if (counts) {
      end = { counted: Number(counts[1] || 0), last: Number(counts[2] || 0) }
      continue
    }
    let record: { type?: unknown; customTitle?: unknown; aiTitle?: unknown; sessionId?: unknown } | null = null
    try {
      const parsed = JSON.parse(line)
      record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch {
      // Cut short (the region's end, or the line cap): never a title.
      continue
    }
    if (typeof record?.sessionId === 'string' && record.sessionId !== sessionId) continue
    if (record?.type === 'ai-title' && typeof record.aiTitle === 'string') generated = cappedTitle(record.aiTitle)
    if (record?.type !== 'custom-title' || typeof record.customTitle !== 'string') continue
    title = cappedTitle(record.customTitle)
  }
  if (!end) return null
  // Every line but the last ended with a newline; one more byte counted than read says the last did not.
  const cut = end.counted > length ? end.last : 0
  return { title, ...(generated === undefined ? {} : { generated }), next: start + length - cut }
}

const cappedTitle = (text: string) => Array.from(text.slice(0, INBOX_SESSION_LABEL_INPUT_MAX * 2)).slice(0, INBOX_SESSION_LABEL_INPUT_MAX).join('').trim()

/**
 * The session this conversation was branched from, as Claude Code records it:
 * a branch (`/branch`; the new conversation gets a new session id) copies the
 * conversation's rows into the new transcript, each with
 * `"forkedFrom":{"sessionId":"<the session it came from>","messageUuid":…}`
 * (read in the 2.1.321 binary). The Inbox routes a person's reply by session
 * id, so the branch says which id it continues on every poll
 * (INBOX_CONTINUES_POLL_FIELD) and is handed what waits for that id once it no
 * longer polls. A transcript without such a row (a conversation that started
 * here, a `--resume` or `--continue` that kept its id) names nothing.
 *
 * `$1` the file, `$2` how many of its first bytes to look in: the copied rows
 * open a branch's transcript. Bare quotes are structure only, as for the
 * title: inside a message's text they are escaped.
 */
export const TRANSCRIPT_FORKED_FROM_READ_BYTES = 8 * 1024 * 1024
export const TRANSCRIPT_FORKED_FROM_SCRIPT = `head -c "$2" -- "$1" 2>/dev/null | LC_ALL=C grep -a -o -m 1 '"forkedFrom":{"sessionId":"[A-Za-z0-9._-]*"' | head -n 1; exit 0`
/** While the transcript is not there yet (or a read failed), the first wait before the next look; it doubles up to the most. */
export const TRANSCRIPT_FORKED_FROM_RETRY_MS = 2_000
export const TRANSCRIPT_FORKED_FROM_RETRY_MAX_MS = 60_000
/** Failed reads before the transcript is taken to name nothing. */
export const TRANSCRIPT_FORKED_FROM_FAILURES_MAX = 3

/** The session id in TRANSCRIPT_FORKED_FROM_SCRIPT's output, or null: none, not an id, or `sessionId` itself. */
export function transcriptForkedFromOf(output: string, sessionId: string): string | null {
  const id = /^"forkedFrom":\{"sessionId":"([A-Za-z0-9][A-Za-z0-9._-]{0,127})"$/m.exec(output)?.[1] ?? null
  return id !== null && id !== sessionId ? id : null
}

/**
 * A transcript read's cwd: the transcript's own folder (there, since its size was just read), never the session's
 * working folder, which may have been removed (a deleted worktree) so the read could not start at all.
 */
export function transcriptCwdOf(path: string): { cwd?: string } {
  const folder = path.replace(/[\\/][^\\/]*$/, '')
  return folder && folder !== path ? { cwd: folder } : {}
}

/** Reads, once per session in this process, which session its transcript says it was branched from. */
export class TranscriptForkedFrom {
  private settled: string[] | null = null
  private retryAt = Number.NEGATIVE_INFINITY
  private looks = 0
  private failures = 0

  constructor(
    private readonly host: Pick<Host, 'fileSize' | 'run' | 'now'>,
    private readonly sessionId: string,
    /** Where the transcript may be (`claudeTranscriptPaths`). */
    private readonly candidates: () => Promise<readonly string[]>,
  ) {}

  /**
   * The session ids this conversation continues (INBOX_CONTINUES_POLL_FIELD): one, or none while unknown and when there
   * is none. `cached` (the poll just before a delivery): what is known, never a read.
   */
  async read(options: { cached?: boolean } = {}): Promise<string[]> {
    if (this.settled || options.cached) return this.settled ?? []
    const now = await this.host.now()
    if (now < this.retryAt) return []
    this.looks += 1
    this.retryAt = now + Math.min(TRANSCRIPT_FORKED_FROM_RETRY_MAX_MS, TRANSCRIPT_FORKED_FROM_RETRY_MS * 2 ** Math.min(30, this.looks - 1))
    for (const path of await this.candidates().catch(() => [] as readonly string[])) {
      const size = await this.host.fileSize(path).catch(() => null)
      if (size === null || size === 0) continue
      const result = await this.host
        .run(shellArgv('transcript-forked-from', TRANSCRIPT_FORKED_FROM_SCRIPT, 'sh', [path, String(TRANSCRIPT_FORKED_FROM_READ_BYTES)]), { ...transcriptCwdOf(path), timeoutMs: 5_000 })
        .catch(() => null)
      if (!result || result.exitCode !== 0) {
        this.failures += 1
        if (this.failures >= TRANSCRIPT_FORKED_FROM_FAILURES_MAX) this.settled = []
        return []
      }
      const from = transcriptForkedFromOf(result.stdout, this.sessionId)
      this.settled = from ? [from] : []
      return this.settled
    }
    return []
  }
}

/**
 * The sessions this conversation was handed over from, as Claude Code records
 * it: when a conversation moves to a new session that goes on without the old
 * one (read in the 2.1.321 binary: its hand-off to a background session, which
 * starts the new session from the old transcript in another process), it
 * appends `{"type":"continued-in","timestamp":…,"sessionId":"<the old
 * session>","continuedInSessionId":"<the new one>"}` to the OLD transcript.
 * The new transcript names nothing (no `forkedFrom`), so the new session looks
 * for the transcript that names it, in the project folders its own transcript
 * may be in.
 *
 * Every record counts, wherever it is in the transcript and whatever follows
 * it (a report of 2026-11-10: one conversation still listed as two agents
 * after many more rows went into its old transcript): such a session is in
 * `continues`, and while it still polls it keeps its own
 * (packages/server/inbox-continuations.ts). A record no real turn (a `user` or
 * `assistant` row) follows is also a hand-over as Claude Code itself reads it
 * (it drops a record once the person goes back to that session): the session
 * is then handed over (`handedOver`), and the Inbox gives this session its
 * items even while the old id still polls (issue #4208).
 *
 * What a look finds is what reading the last TRANSCRIPT_CONTINUED_IN_READ_BYTES
 * of each of the folder's TRANSCRIPT_CONTINUED_IN_FILES_MAX most recently
 * written transcripts would find (`transcriptFolderHandoversOf`: each file's
 * last 4 records in that window, a TRANSCRIPT_TURN_AFTER mark before each one
 * a real turn follows, 400 lines at most), but a file is read only once
 * (#4393). The module keeps, in memory only, each file's identity, size,
 * modified time, where its next read starts and its last records as ids and
 * byte offsets (`TranscriptScanFile`; never a transcript's words), and hands
 * that to the next look on stdin. A file whose identity, size and time are
 * unchanged is not read at all; one that grew under the same identity is read
 * only from where the last read stopped; any other change (a new file, a
 * truncated, shrunk or replaced one, or the same size with another time) is
 * read again whole, so clock skew only ever costs a re-read. Each look reads at
 * most TRANSCRIPT_CONTINUED_IN_PASS_BYTES, the newest files first, and stops
 * itself after TRANSCRIPT_CONTINUED_IN_PASS_SECONDS; the files it left are read
 * by the next look, a few seconds later. Each call is one `/bin/sh` that reads
 * a bounded byte range of one file at a time (`dd`, whose `tail -c` would be
 * 25 times slower on macOS), so a call stopped from outside leaves at most one
 * such range behind, and nothing loops on.
 *
 * `$1` the folder, `$2` the window, `$3` how many files, `$4` the bytes this
 * look may read, `$5` its seconds; stdin `<file> <id> <size> <time> <next>
 * <mode> <check>` per file known, `check` a `cksum` of the 64 bytes before
 * `next`: a file that grew but whose bytes there changed (cut and written
 * again) is read whole. A file with no record yet (mode `g`) is first
 * streamed through `grep`, and its next read starts 4 KB before its end, so a
 * record being written across the cut is seen whole next time; one with a
 * record (`a`), or whose bytes hold one, goes through `awk`, which prints its
 * last 4 records (`rec <offset> <first 1,024 characters>`), its last real
 * turn (`turn <offset>`) and where the next read starts (`next`: at the last
 * line that had no newline yet, which is read too when it ends at the file's
 * end, so a finished record there counts). Sizes and times are the files'
 * behind any symlink (`stat -L`), as `dd` reads them. A stdin of only blank
 * lines is nothing known. Prints `same`, `later` or a `file` block per
 * file, newest first, then `spent <bytes>`. Bare quotes are structure only, as
 * for the title.
 */
/** The last bytes of each transcript looked in: 64 MB, so a record under months of later rows is still found. */
export const TRANSCRIPT_CONTINUED_IN_READ_BYTES = 64 * 1024 * 1024
/** The most transcripts of one project folder looked in, the most recently written first. */
export const TRANSCRIPT_CONTINUED_IN_FILES_MAX = 200
/** The most bytes one look reads, over all its folders (at least one file's window is read). */
export const TRANSCRIPT_CONTINUED_IN_PASS_BYTES = 256 * 1024 * 1024
/** A look starts no new file after this long, well inside its call's time. */
export const TRANSCRIPT_CONTINUED_IN_PASS_SECONDS = 8
/** The longest one look over a folder may take. */
export const TRANSCRIPT_CONTINUED_IN_TIMEOUT_MS = 20_000
export const TRANSCRIPT_CONTINUED_IN_SCRIPT = `cd -- "$1" 2>/dev/null || exit 0
K=$(cat)
w=$2 b=$4 end=$(( $(date +%s) + $5 ))
set -- $(ls -t 2>/dev/null | LC_ALL=C grep '^[A-Za-z0-9][A-Za-z0-9._-]*[.]jsonl$' | head -n "$3")
[ $# -gt 0 ] || exit 0
if stat -c %s -- . >/dev/null 2>&1; then L=$(stat -L -c '%i %s %Y %n' -- "$@" 2>/dev/null); else L=$(stat -L -f '%i %z %m %N' -- "$@" 2>/dev/null); fi
P=$(printf '%s\\n' "$L" | K="$K" LC_ALL=C awk -v w="$w" 'BEGIN { n = split(ENVIRON["K"], k, "\\n"); for (i = 1; i <= n; i += 1) if (split(k[i], f, " ") == 7) { id[f[1]] = f[2]; sz[f[1]] = f[3]; mt[f[1]] = f[4]; nx[f[1]] = f[5]; md[f[1]] = f[6]; fp[f[1]] = f[7] } } NF == 4 { s = $2 - w; if (s < 0) s = 0; if (!($4 in id) || id[$4] "" != $1 "") { printf "read %s %s %s %s %.0f g fresh 0 0\\n", $4, $1, $2, $3, s; next } if (sz[$4] "" == $2 "" && mt[$4] "" == $3 "") { print "same", $4; next } if ($2 + 0 > sz[$4] + 0) { if (nx[$4] + 0 > s) s = nx[$4] + 0; printf "read %s %s %s %s %.0f %s more %s %s\\n", $4, $1, $2, $3, s, md[$4], nx[$4], fp[$4]; next } printf "read %s %s %s %s %.0f g fresh 0 0\\n", $4, $1, $2, $3, s }')
fp() { case $2 in ''|*[!0-9]*) return ;; esac; o=$(( $2 > 64 ? $2 - 64 : 0 )); dd if="$1" bs=1 skip=$o count=$(( $2 - o )) 2>/dev/null | cksum | tr ' \\t' '__'; }
spent=0
while read -r what f id size mt s m how nx x; do
  case $what in same) echo "same $f"; continue ;; read) ;; *) continue ;; esac
  if [ "$how" = more ] && [ "$(fp "$f" "$nx")" != "$x" ]; then how=fresh m=g s=$((size - w)); [ $s -gt 0 ] || s=0; fi
  k=$((s / 65536)); c=$(( (size + 65535) / 65536 - k )); cost=$((c * 65536))
  if [ $spent -gt 0 ] && { [ $((spent + cost)) -gt "$b" ] || [ "$(date +%s)" -ge "$end" ]; }; then echo "later $f"; continue; fi
  p=$spent spent=$((spent + cost))
  if [ "$m" != a ]; then
    if ! dd if="$f" bs=65536 skip=$k count=$c 2>/dev/null | LC_ALL=C grep -a -q -F '"type":"continued-in"'; then
      n=$((size - 4096)); [ $n -gt "$s" ] || n=$s
      printf 'file %s %s %s %s %s\\nnext %s\\nfp %s\\n' "$f" "$id" "$size" "$mt" "$how" "$n" "$(fp "$f" "$n")"; continue
    fi
    if [ $p -gt 0 ] && [ $((spent + cost)) -gt "$b" ]; then echo "later $f"; continue; fi
    spent=$((spent + cost))
  fi
  R=$(dd if="$f" bs=65536 skip=$k count=$c 2>/dev/null | LC_ALL=C awk -v base=$((k * 65536)) -v s="$s" -v e="$size" -v ci='"type":"continued-in"' -v u='"type":"user"' -v a='"type":"assistant"' 'BEGIN { o = base; t = -1 } { st = o; o += length($0) + 1 } o > e { if (!cut) x = st; cut = 1 } o > e + 1 { exit } st < s { next } index($0, ci) { n += 1; r[n] = substr($0, 1, 1024); at[n] = st; next } index($0, u) || index($0, a) { t = st } END { for (i = (n > 4 ? n - 3 : 1); i <= n; i += 1) printf "rec %.0f %s\\n", at[i], r[i]; if (t >= 0) printf "turn %.0f\\n", t; printf "next %.0f\\n", (cut ? x : (o < e ? o : e)) }')
  n=$(printf '%s\\n' "$R" | tail -n 1 | cut -d ' ' -f 2)
  printf 'file %s %s %s %s %s\\n%s\\nfp %s\\n' "$f" "$id" "$size" "$mt" "$how" "$R" "$(fp "$f" "$n")"
done <<EOF
$P
EOF
echo "spent $spent"
exit 0`
/**
 * The line the reads print right BEFORE a record a real turn follows in its transcript (the person went back to that
 * session). Before, so that a cut (`head -n 400`) can drop a record but never keep a record without its marker.
 */
export const TRANSCRIPT_TURN_AFTER = 'turn-after'
/** TRANSCRIPT_HANDED_WATCH_SCRIPT's line when the bytes it read hold a real turn anywhere. */
export const TRANSCRIPT_TURN_SEEN = 'turn-seen'
/**
 * While a hand-over stands, one old transcript (`$1`) read again: from byte `$2` on when it is `+N` (only what was
 * appended since the last read), else its last `$2` bytes. Prints TRANSCRIPT_TURN_SEEN when a real turn is anywhere in
 * those bytes, TRANSCRIPT_TURN_AFTER when one follows the last record there, and that record (cut to 1,024
 * characters). A line at a time, never held whole.
 */
export const TRANSCRIPT_HANDED_WATCH_SCRIPT = `tail -c "$2" -- "$1" 2>/dev/null | LC_ALL=C awk '/"type":"continued-in"/ { r = substr($0, 1, 1024); t = 0; next } /"type":"(user|assistant)"/ { t = 1; a = 1 } END { if (a) print "turn-seen"; if (r != "") { if (t) print "turn-after"; print r } }'; exit 0`
/** While a hand-over stands, the old transcript's size is looked at (a stat) at most this often: at every poll. */
export const TRANSCRIPT_HANDED_WATCH_MS = 2_000
/** The waits between looks, doubling: the record is written just after the new session starts, so the first look may be too early. */
export const TRANSCRIPT_CONTINUED_IN_RETRY_MS = 2_000
/** Quick looks before the session is taken to continue nothing for now (about a minute in all). */
export const TRANSCRIPT_CONTINUED_IN_LOOKS_MAX = 6
/** After those, while nothing is found: one more look this often (a record this module could not read before, a folder that came late). */
export const TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS = 10 * 60_000
/** The longest line of sessions followed back (the poll's `continues` takes as many). */
export const TRANSCRIPT_CONTINUED_IN_CHAIN_MAX = 8
/** The most lines one folder's records come to, as a look that printed them would cut them. */
const TRANSCRIPT_CONTINUED_IN_LINES_MAX = 400

/**
 * What a look knows of one transcript (TRANSCRIPT_CONTINUED_IN_SCRIPT), in memory only: never written anywhere, and
 * never a transcript's words. `records`: its last 4 record lines as read, each a hand-over or null (cut or broken: it
 * still takes its place among the 4, as it would in one read of the file); `turn`: where its last real turn starts.
 */
export interface TranscriptScanFile {
  id: string
  size: number
  time: string
  next: number
  records: { offset: number; handover: TranscriptHandover | null }[]
  turn: number
  /** A record was read in it once: its new bytes always go through `awk`. */
  marked: boolean
  /** A checksum of the bytes just before `next` (never the bytes): a file cut and written again past its old size reads as new. `-` when none could be made: it then never grows by a read from `next`, only by a whole one. */
  check: string
}

/** What a look tells TRANSCRIPT_CONTINUED_IN_SCRIPT about a folder's files on stdin. */
export function transcriptScanInputOf(files: ReadonlyMap<string, TranscriptScanFile>): string {
  return [...files].map(([name, file]) => `${name} ${file.id} ${file.size} ${file.time} ${file.next} ${file.marked ? 'a' : 'g'} ${file.check}\n`).join('')
}

/**
 * The folder's files after one call of TRANSCRIPT_CONTINUED_IN_SCRIPT: those it listed, newest first (`order`), each
 * as `known` had it when it was unchanged or left for later, else as read now. `complete` when every listed file is
 * known as it is now; `spent` the bytes it read. A file block cut short (no `next`) is kept as it was, and does not
 * make the look incomplete.
 */
export function transcriptFolderPassOf(output: string, known: ReadonlyMap<string, TranscriptScanFile>): { files: Map<string, TranscriptScanFile>; order: string[]; complete: boolean; spent: number } {
  const files = new Map<string, TranscriptScanFile>()
  const order: string[] = []
  let complete = true
  let spent = 0
  let reading: { name: string; file: TranscriptScanFile; next: number | null; check: string | null } | null = null
  const keep = (name: string) => {
    const was = known.get(name)
    if (was) files.set(name, was)
  }
  // A block counts once it said where the next read starts; else (a tool in the script failed) what was known stands,
  // and the look still counts: it would fail the same way 2 s later. No checksum (`-`): never read on from there.
  const close = () => {
    if (!reading) return
    if (reading.next !== null) files.set(reading.name, { ...reading.file, next: reading.next, check: reading.check ?? '-' })
    else keep(reading.name)
    reading = null
  }
  const plain = /^[A-Za-z0-9][A-Za-z0-9._-]*[.]jsonl$/
  for (const line of output.split('\n')) {
    const [word = '', ...rest] = line.split(' ')
    const number = Number(rest[0])
    if (reading && (word === 'rec' || word === 'turn' || word === 'next' || word === 'fp')) {
      if (word === 'fp') reading.check = rest[0] || null
      else if (rest[0] === '' || !Number.isFinite(number)) continue
      else if (word === 'next') reading.next = number
      else if (word === 'turn') reading.file.turn = Math.max(reading.file.turn, number)
      else {
        const records = [...reading.file.records, { offset: number, handover: transcriptHandoversOf(rest.slice(1).join(' '))[0] ?? null }]
        reading.file = { ...reading.file, records: records.slice(-4), marked: true }
      }
      continue
    }
    close()
    if (word === 'spent') spent += Number.isFinite(number) ? number : 0
    const name = rest[0]
    if (!name || !plain.test(name) || order.includes(name)) continue
    if (word === 'same' || word === 'later') {
      order.push(name)
      keep(name)
      if (word === 'later' || !known.has(name)) complete = false
    } else if (word === 'file' && rest.length >= 5) {
      const [, id = '', size = '', time = '', how = ''] = rest
      const was = how === 'more' ? known.get(name) : undefined
      order.push(name)
      reading = {
        name,
        next: null,
        check: null,
        // A record at or after where this read starts (the last line, at the file's end with no newline) is read again.
        file: { id, size: Number(size), time, next: 0, records: was ? was.records.filter((record) => record.offset < was.next) : [], turn: was ? was.turn : -1, marked: was ? was.marked : false, check: '' },
      }
    }
  }
  close()
  return { files, order, complete, spent }
}

/**
 * The hand-overs one read of each file's last `window` bytes would print, in `order` (newest first): each file's last
 * 4 records there, each after a TRANSCRIPT_TURN_AFTER mark when a real turn follows it, cut at 400 lines as that read's
 * output is (a mark whose record the cut drops goes too).
 */
export function transcriptFolderHandoversOf(files: ReadonlyMap<string, TranscriptScanFile>, order: readonly string[], window: number): TranscriptHandover[] {
  const out: TranscriptHandover[] = []
  let lines = 0
  for (const name of order) {
    const file = files.get(name)
    if (!file) continue
    for (const { offset, handover } of file.records) {
      if (offset < file.size - window) continue
      const wentBack = file.turn > offset
      lines += wentBack ? 2 : 1
      if (lines > TRANSCRIPT_CONTINUED_IN_LINES_MAX) return out
      if (handover) out.push(wentBack ? { from: handover.from, to: handover.to, wentBack } : { from: handover.from, to: handover.to })
    }
  }
  return out
}

/** A `continued-in` record: `wentBack` when a real turn follows it in the old transcript (the person went back there). */
export interface TranscriptHandover {
  from: string
  to: string
  wentBack?: true
}

/**
 * The hand-overs in TRANSCRIPT_CONTINUED_IN_SCRIPT's output: each whole record that names two different session ids,
 * with `wentBack` when the TRANSCRIPT_TURN_AFTER line right before it says a real turn follows it.
 */
export function transcriptHandoversOf(output: string): TranscriptHandover[] {
  const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
  const out: TranscriptHandover[] = []
  let turnAfter = false
  for (const line of output.split('\n')) {
    if (line.trim() === TRANSCRIPT_TURN_AFTER) {
      turnAfter = true
      continue
    }
    const wentBack = turnAfter
    turnAfter = false
    let record: { type?: unknown; sessionId?: unknown; continuedInSessionId?: unknown } | null = null
    try {
      const parsed = JSON.parse(line)
      record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch {
      // Cut short or garbled: never a hand-over.
      continue
    }
    if (record?.type !== 'continued-in') continue
    const { sessionId: from, continuedInSessionId: to } = record
    if (typeof from !== 'string' || typeof to !== 'string' || !id.test(from) || !id.test(to) || from === to) continue
    out.push(wentBack ? { from, to, wentBack } : { from, to })
  }
  return out
}

/**
 * Of `line` (`transcriptContinuedLineOf`), the sessions Claude Code itself handed over to `sessionId`: each by a
 * record no real turn follows, naming `sessionId` or a session of the line handed over itself. A session the person
 * went back to after its record (`wentBack`) is not, nor anything behind it. Only a session's last record counts:
 * handed to B and then to C, it is C's, never B's.
 */
export function transcriptHandedOverOf(handovers: readonly TranscriptHandover[], sessionId: string, line: readonly string[]): string[] {
  const latest = new Map<string, TranscriptHandover>()
  for (const handover of handovers) latest.set(handover.from, handover)
  const handed = new Set<string>()
  for (let grew = true; grew; ) {
    grew = false
    for (const { from, to, wentBack } of latest.values()) {
      if (wentBack || handed.has(from) || !line.includes(from) || (to !== sessionId && !handed.has(to))) continue
      handed.add(from)
      grew = true
    }
  }
  return line.filter((session) => handed.has(session))
}

/**
 * The sessions `sessionId` continues through `handovers`, nearest first: the
 * one handed over to it, the one handed over to that, and so on. A session is
 * named once and never `sessionId` itself, so records that point at each other
 * end the line instead of going round.
 */
export function transcriptContinuedLineOf(handovers: readonly { from: string; to: string }[], sessionId: string): string[] {
  const out: string[] = []
  let heads = [sessionId]
  while (heads.length > 0 && out.length < TRANSCRIPT_CONTINUED_IN_CHAIN_MAX) {
    const next: string[] = []
    for (const { from, to } of handovers) {
      if (!heads.includes(to) || from === sessionId || out.includes(from)) continue
      if (out.length >= TRANSCRIPT_CONTINUED_IN_CHAIN_MAX) break
      out.push(from)
      next.push(from)
    }
    heads = next
  }
  return out
}

/**
 * Finds the sessions whose transcripts say they were continued in this one. Found: kept for the session in this
 * process, never looked for again. Not found: looked for a few times at once, then every
 * TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS. One look at a time: a read while one runs answers what is known. A look reads
 * only the files that changed since the last one (TRANSCRIPT_CONTINUED_IN_SCRIPT), so the later looks of a session
 * whose folder holds no record cost a listing. A look whose byte budget ran out answers what it found, and the next
 * goes on a TRANSCRIPT_CONTINUED_IN_RETRY_MS later; only a look that read every file counts toward the waits above or
 * settles the line.
 *
 * While some of them are handed over (`handedOver`), each poll looks at those old transcripts' sizes (a stat, no read)
 * and reads one again only when it changed, and then only the bytes appended since (TRANSCRIPT_HANDED_WATCH_SCRIPT):
 * a real turn there (the person went back to that session), or a later record handing it to another session, ends its
 * hand-over within a poll. An old transcript that cannot be found there ends it too (the safe side: the old id keeps
 * its own). Once ended, it stays ended in this process.
 */
export class TranscriptContinuedIn {
  private settled: string[] | null = null
  /** Of `settled`, the sessions handed over to this one (`transcriptHandedOverOf`) as the reads so far found them. */
  private handed: string[] = []
  /** Sessions found in the line but not handed over, or whose hand-over ended: never handed over again in this process. */
  private readonly notHanded = new Set<string>()
  /** Per session of the line: its last record as last read (the look, then the watch). */
  private readonly latest = new Map<string, TranscriptHandover>()
  /** Per handed-over session: its transcript, and its size when it was last read whole (the next read starts there). */
  private readonly watched = new Map<string, { path: string; size: number }>()
  private folders: string[] = []
  private retryAt = Number.NEGATIVE_INFINITY
  private watchAt = Number.NEGATIVE_INFINITY
  private looks = 0
  /** Debug log only: every look, including those that left files for the next. */
  private passes = 0
  private looking = false
  private watching = false
  /** Per folder: what the looks so far know of its files (TranscriptScanFile), in memory only. */
  private readonly scans = new Map<string, Map<string, TranscriptScanFile>>()
  /** What a look that could not read every file yet found: answered until a look that did settles it. */
  private found: string[] = []

  constructor(
    private readonly host: Pick<Host, 'run' | 'now' | 'fileSize'> & Partial<Pick<Host, 'debug'>>,
    private readonly sessionId: string,
    /** Where this session's transcript may be (`claudeTranscriptPaths`): their folders are looked in. */
    private readonly candidates: () => Promise<readonly string[]>,
  ) {}

  /**
   * The session ids this conversation continues (INBOX_CONTINUES_POLL_FIELD), nearest first: none while unknown and
   * when there is none. `cached` (the poll just before a delivery): never a look over the folders, and of the watch only
   * what is cheap (a stat, and the bytes appended since a read).
   */
  async read(options: { cached?: boolean } = {}): Promise<string[]> {
    if (this.handed.length > 0) await this.watch(options.cached === true)
    if (this.settled || options.cached || this.looking) return this.settled ?? this.found
    this.looking = true
    try {
      const now = await this.host.now()
      if (now >= this.retryAt) await this.look(now)
    } finally {
      this.looking = false
    }
    return this.settled ?? this.found
  }

  private async look(now: number): Promise<void> {
    this.passes += 1
    const folders: string[] = []
    for (const path of await this.candidates().catch(() => [] as readonly string[])) {
      const folder = path.replace(/[\\/][^\\/]*$/, '')
      if (folder && folder !== path && !folders.includes(folder)) folders.push(folder)
    }
    const handovers: TranscriptHandover[] = []
    /** False when this look left files for the next one (its bytes or its time ran out). */
    let complete = true
    let budget = TRANSCRIPT_CONTINUED_IN_PASS_BYTES
    /** Debug log only: each failed call, with the shell's exit code or `stopped` (it threw: the time ran out, or it never ran). */
    const lookFailures: string[] = []
    for (const folder of folders) {
      const known = this.scans.get(folder) ?? new Map<string, TranscriptScanFile>()
      if (budget <= 0) {
        complete = false
        handovers.push(...transcriptFolderHandoversOf(known, [...known.keys()], TRANSCRIPT_CONTINUED_IN_READ_BYTES))
        continue
      }
      const argv = shellArgv('transcript-continued-in', TRANSCRIPT_CONTINUED_IN_SCRIPT, 'sh', [
        folder,
        String(TRANSCRIPT_CONTINUED_IN_READ_BYTES),
        String(TRANSCRIPT_CONTINUED_IN_FILES_MAX),
        String(budget),
        String(TRANSCRIPT_CONTINUED_IN_PASS_SECONDS),
      ])
      // Never an empty stdin (a host may then leave the shell's own stdin open, and `cat` would wait on it): both
      // scripts skip a blank line.
      const result = await this.host
        .run(argv, { cwd: folder, stdin: transcriptScanInputOf(known) || '\n', timeoutMs: TRANSCRIPT_CONTINUED_IN_TIMEOUT_MS })
        .catch(() => null)
      if (result?.exitCode !== 0) {
        // Failed: what was known stands, and the look counts as one that found nothing new there.
        lookFailures.push(result ? `exit ${result.exitCode}` : 'stopped')
        handovers.push(...transcriptFolderHandoversOf(known, [...known.keys()], TRANSCRIPT_CONTINUED_IN_READ_BYTES))
        continue
      }
      const pass = transcriptFolderPassOf(result.stdout, known)
      this.scans.set(folder, pass.files)
      budget -= pass.spent
      if (!pass.complete) complete = false
      handovers.push(...transcriptFolderHandoversOf(pass.files, pass.order, TRANSCRIPT_CONTINUED_IN_READ_BYTES))
    }
    const line = transcriptContinuedLineOf(handovers, this.sessionId)
    // Not every file read yet: the next look goes on with the rest a moment later, and only a look that read them all
    // counts toward the looks' waits or settles what was found (the line may still grow).
    if (complete) this.looks += 1
    this.retryAt =
      now + (!complete ? TRANSCRIPT_CONTINUED_IN_RETRY_MS : this.looks >= TRANSCRIPT_CONTINUED_IN_LOOKS_MAX ? TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS : TRANSCRIPT_CONTINUED_IN_RETRY_MS * 2 ** (this.looks - 1))
    // Debug log only (#4208): whether this session found the one handed over to it, and if not, whether a look failed.
    // Ids and counts, never a path or a transcript's words.
    if (this.host.debug) {
      const took = (await this.host.now()) - now
      const outcome = line.length > 0 ? `continues ${line.join(', ')}` : 'nothing found'
      const failures = lookFailures.length > 0 ? `, ${lookFailures.length} failed (${lookFailures.join(', ')})` : ''
      const read = `${TRANSCRIPT_CONTINUED_IN_PASS_BYTES - budget} bytes read${complete ? '' : ', more to read'}`
      this.host.debug(`inbox: continued-in look ${this.passes} for ${this.sessionId}: ${outcome}; ${folders.length} folders (${read})${failures}; ${took} ms`)
    }
    this.found = line
    if (line.length === 0 || !complete) return
    this.settled = line
    // Settled: no look runs again, so what the looks knew of the files goes.
    this.scans.clear()
    this.folders = folders
    for (const handover of handovers) if (line.includes(handover.from)) this.latest.set(handover.from, handover)
    this.rejudge()
  }

  /** The hand-overs as the last records read say, never one that ended before. */
  private rejudge(): void {
    const handed = transcriptHandedOverOf([...this.latest.values()], this.sessionId, this.settled ?? [])
    for (const session of this.settled ?? []) if (!handed.includes(session)) this.notHanded.add(session)
    this.handed = handed.filter((session) => !this.notHanded.has(session))
  }

  /** Looks at each handed-over session's transcript again when its size changed (TRANSCRIPT_HANDED_WATCH_SCRIPT). */
  private async watch(cached: boolean): Promise<void> {
    if (this.watching) return
    this.watching = true
    try {
      const now = await this.host.now()
      if (now < this.watchAt) return
      this.watchAt = now + TRANSCRIPT_HANDED_WATCH_MS
      for (const from of [...this.handed]) {
        const seen = this.watched.get(from)
        const path = seen?.path ?? (await this.transcriptOf(from))
        const size = path === null ? null : await this.host.fileSize(path).catch(() => null)
        if (path === null || size === null) {
          // Not there to watch: the safe side, the old id keeps its own.
          this.latest.set(from, { ...(this.latest.get(from) ?? { from, to: this.sessionId }), wentBack: true })
          continue
        }
        if (seen && size === seen.size) continue
        // The first read of a transcript (its last bytes, whole) is the poll's; just before a delivery only appended bytes.
        const appended = seen !== undefined && size > seen.size
        if (!appended && cached) continue
        const result = await this.host
          .run(shellArgv('transcript-handed-watch', TRANSCRIPT_HANDED_WATCH_SCRIPT, 'sh', [path, appended ? `+${seen.size + 1}` : String(TRANSCRIPT_CONTINUED_IN_READ_BYTES)]), { ...transcriptCwdOf(path), timeoutMs: TRANSCRIPT_CONTINUED_IN_TIMEOUT_MS })
          .catch(() => null)
        // Failed: read again at the next poll, from the same place.
        if (result?.exitCode !== 0) continue
        this.watched.set(from, { path, size })
        const lines = result.stdout.split('\n').map((line) => line.trim())
        const record = transcriptHandoversOf(result.stdout).filter((handover) => handover.from === from).at(-1)
        // Appended bytes all come after the record: any real turn there is the person going back.
        if (appended && lines.includes(TRANSCRIPT_TURN_SEEN)) this.latest.set(from, { ...(record ?? this.latest.get(from) ?? { from, to: this.sessionId }), wentBack: true })
        else if (record) this.latest.set(from, record)
        else if (lines.includes(TRANSCRIPT_TURN_SEEN)) this.latest.set(from, { ...(this.latest.get(from) ?? { from, to: this.sessionId }), wentBack: true })
      }
      this.rejudge()
    } finally {
      this.watching = false
    }
  }

  /** `from`'s transcript (`<from>.jsonl`) in the folders the look found it in, or null. */
  private async transcriptOf(from: string): Promise<string | null> {
    for (const folder of this.folders) {
      const path = `${folder}/${from}.jsonl`
      if ((await this.host.fileSize(path).catch(() => null)) !== null) return path
    }
    return null
  }

  /** Of `read()`'s sessions, the ones Claude Code itself handed over to this session (INBOX_HANDED_OVER_POLL_FIELD), as the last read found them. */
  handedOver(): string[] {
    return [...this.handed]
  }
}

/**
 * `$.store` key: the last titles read from each session's transcript (`TranscriptTitle`), so a module reload, a
 * transcript not found yet or a first read whose region holds no title line never clears a known name. Only a title
 * line the transcript holds replaces one. Kept to the newest INBOX_SESSION_NAMES_MAX.
 */
export const STORE_INBOX_SESSION_TITLES = 'inboxSessionTitles'

/** What a session's transcript last said: its title (`custom-title`; `''` when it said none) and Claude Code's own (`ai-title`). */
export interface KnownTranscriptTitles {
  title: string | null
  generated: string | null
}

export type InboxSessionTitles = Record<string, KnownTranscriptTitles & { at: number }>

const titleOrNull = (value: unknown) => (typeof value === 'string' ? value : null)

/** The stored record: session id → its known titles and when they were kept, anything else dropped. */
export function readSessionTitles(value: unknown): InboxSessionTitles {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: InboxSessionTitles = {}
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    const { title, generated, at } = (entry ?? {}) as Record<string, unknown>
    if (id && typeof at === 'number' && Number.isFinite(at) && (titleOrNull(title) !== null || titleOrNull(generated) !== null)) out[id] = { title: titleOrNull(title), generated: titleOrNull(generated), at }
  }
  return out
}

/** The record with `sessionId`'s titles as `known` (both null: dropped), the newest INBOX_SESSION_NAMES_MAX kept. */
export function withSessionTitles(record: InboxSessionTitles, sessionId: string, known: KnownTranscriptTitles, now: number): InboxSessionTitles {
  const was = record[sessionId]
  if ((was?.title ?? null) === known.title && (was?.generated ?? null) === known.generated) return record
  const { [sessionId]: _old, ...rest } = record
  const entries = Object.entries(known.title === null && known.generated === null ? rest : { ...rest, [sessionId]: { ...known, at: now } }).sort((a, b) => b[1].at - a[1].at)
  return Object.fromEntries(entries.slice(0, INBOX_SESSION_NAMES_MAX))
}

/**
 * `$.store` key: each session's first start (epoch ms), so the link a module reload makes still tells the Inbox when
 * the session started (`InboxLinkOptions.firstStart`). Kept to the newest INBOX_SESSION_NAMES_MAX.
 */
export const STORE_INBOX_SESSION_STARTS = 'inboxSessionStarts'

/** The stored record: session id → its first start, anything else dropped. */
export function readSessionStarts(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((e): e is [string, number] => !!e[0] && typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] > 0))
}

/** The record with `sessionId` started at `startedAt` unless it started earlier, the newest INBOX_SESSION_NAMES_MAX kept. */
export function withSessionStart(record: Record<string, number>, sessionId: string, startedAt: number): Record<string, number> {
  const was = record[sessionId]
  if (was !== undefined && was <= startedAt) return record
  const entries = Object.entries({ ...record, [sessionId]: startedAt }).sort((a, b) => b[1] - a[1])
  return Object.fromEntries(entries.slice(0, INBOX_SESSION_NAMES_MAX))
}

/** Where a `TranscriptTitle` keeps what it read across module reloads (`STORE_INBOX_SESSION_TITLES`); a failure is nothing kept. */
export interface TranscriptTitleMemory {
  load(): Promise<KnownTranscriptTitles | null>
  save(known: KnownTranscriptTitles): Promise<void>
}

export class TranscriptTitle {
  private path: string | null = null
  private lookedAt = Number.NEGATIVE_INFINITY
  /** Nothing read from this file yet: the first read takes its end only. */
  private fresh = true
  /** Where the next read starts. */
  private offset = 0
  /** The size last read through (a partial last line included: it is read again once the file grows); -1: read. */
  private readThrough = -1
  /** The file's inode at the last read: another one is a rewrite (a new file under the same name). */
  private fileId: string | null = null
  /** Failed reads in a row of this region (reset when it is skipped), of any region (reset only by a read that works), and when the next may run. */
  private failures = 0
  private streak = 0
  private retryAt = Number.NEGATIVE_INFINITY
  private title: string | null = null
  private generated: string | null = null

  /** What `memory` held, read once before the first read. */
  private recalled: Promise<void> | null = null

  constructor(
    private readonly host: Pick<Host, 'fileSize' | 'run' | 'now'>,
    private readonly sessionId: string,
    /** Where the transcript may be (`claudeTranscriptPaths`), asked only while it is not found. */
    private readonly candidates: () => Promise<readonly string[]>,
    private readonly memory?: TranscriptTitleMemory,
  ) {}

  generatedTitle(): string | null {
    return this.generated
  }

  /** The latest title (`''`: the transcript says none), or null when the transcript says nothing or cannot be read. */
  async read(): Promise<string | null> {
    await (this.recalled ??= this.recall())
    const before = { title: this.title, generated: this.generated }
    const title = await this.readNow()
    if (this.memory && (this.title !== before.title || this.generated !== before.generated)) await this.memory.save({ title: this.title, generated: this.generated }).catch(() => undefined)
    return title
  }

  /** The titles a reader before this one kept (a module reload): known until the transcript says otherwise. */
  private async recall(): Promise<void> {
    const known = await this.memory?.load().catch(() => null)
    if (!known) return
    this.title ??= known.title
    this.generated ??= known.generated
  }

  private async readNow(): Promise<string | null> {
    const path = await this.locate()
    if (!path) return this.title
    const size = await this.host.fileSize(path).catch(() => null)
    if (size === null) {
      // Gone (moved, deleted): looked for again after the wait.
      this.path = null
      return this.title
    }
    if (size === this.readThrough) return this.title
    // A read failed (a timeout, no shell): wait before the next, longer each time.
    if ((await this.host.now()) < this.retryAt) return this.title
    return this.readFrom(path, size, true)
  }

  private async readFrom(path: string, size: number, again: boolean): Promise<string | null> {
    // A file that shrank was rewritten: read its end again, as if new. One that grew past a first read's worth is
    // read from its end too, so no read is ever longer than the first.
    if (size < this.offset || size - this.offset > TRANSCRIPT_TITLE_FIRST_READ_BYTES) this.fresh = true
    const start = this.fresh ? Math.max(0, size - TRANSCRIPT_TITLE_FIRST_READ_BYTES) : this.offset
    const length = size - start
    const argv = shellArgv('transcript-title', TRANSCRIPT_TITLE_SCRIPT, 'sh', [String(start + 1), path, String(length), this.sessionId])
    const result = await this.host.run(argv, { ...transcriptCwdOf(path), timeoutMs: 5_000 }).catch(() => null)
    const found = result && result.exitCode === 0 ? transcriptTitleOf(result.stdout, this.sessionId, start, length) : null
    if (!found) return this.failed(size)
    const id = transcriptFileIdOf(result!.stdout)
    const rewritten = id !== null && this.fileId !== null && id !== this.fileId
    if (id !== null) this.fileId = id
    if (rewritten) {
      // Another file under the same name (rewritten, at any size): the old file's title is not its title. Read its
      // end as new, once, when this read was not that already.
      this.title = null
      this.generated = null
      if (!this.fresh) {
        this.fresh = true
        return again ? this.readFrom(path, size, false) : this.title
      }
    }
    if (found.title !== undefined) this.title = found.title
    if (found.generated !== undefined) this.generated = found.generated
    this.fresh = false
    this.offset = found.next
    // Read through: a last line with no newline yet starts the next read (`offset`), but only once the file grows.
    this.readThrough = size
    this.failures = 0
    this.streak = 0
    this.retryAt = Number.NEGATIVE_INFINITY
    return this.title
  }

  /**
   * A read that failed keeps the last title. The wait doubles with every failure in a row (`streak`, which only a
   * read that works resets) up to TRANSCRIPT_TITLE_RETRY_MAX_MS, and a region that fails
   * TRANSCRIPT_TITLE_FAILURES_MAX times in a row (`failures`, reset when it is skipped) is skipped.
   */
  private async failed(size: number): Promise<string | null> {
    this.failures += 1
    this.streak += 1
    if (this.failures >= TRANSCRIPT_TITLE_FAILURES_MAX) {
      this.offset = size
      this.fresh = false
      this.readThrough = size
      this.failures = 0
    }
    const wait = Math.min(TRANSCRIPT_TITLE_RETRY_MAX_MS, TRANSCRIPT_TITLE_RETRY_MS * 2 ** Math.min(30, this.streak - 1))
    this.retryAt = (await this.host.now()) + wait
    return this.title
  }

  private async locate(): Promise<string | null> {
    if (this.path) return this.path
    const now = await this.host.now()
    if (now - this.lookedAt < TRANSCRIPT_TITLE_LOCATE_RETRY_MS) return null
    this.lookedAt = now
    for (const path of await this.candidates().catch(() => [] as string[])) {
      if ((await this.host.fileSize(path).catch(() => null)) === null) continue
      this.fresh = true
      this.offset = 0
      this.readThrough = -1
      this.fileId = null
      this.failures = 0
      this.path = path
      return path
    }
    return null
  }
}

/** Exit codes of `INBOX_CLAIM_SCRIPT`. */
export const INBOX_CLAIM_EXIT = { won: 0, lost: 3, failed: 4 } as const

/**
 * Claims one reply's delivery across processes: mkdir is atomic, so exactly
 * one process makes `$1`; the winner writes its id (`$2`) to `by`, so the same
 * instance whose process call lost its answer wins again on retry.
 */
export const INBOX_CLAIM_SCRIPT = [
  'd=$1; me=$2',
  'umask 077',
  'mkdir -p "$(dirname "$d")" || exit 4',
  `if mkdir "$d" 2>/dev/null; then printf '%s' "$me" > "$d/by"; exit 0; fi`,
  '[ "$(cat "$d/by" 2>/dev/null)" = "$me" ] && exit 0',
  '[ -d "$d" ] && exit 3',
  'exit 4',
].join('\n')

export function inboxClaimArgv(dir: string, claimant: string): string[] {
  return shellArgv('inbox-claim', INBOX_CLAIM_SCRIPT, 'plannotator-inbox-claim', [dir, claimant])
}

/**
 * Gives back a claim nothing was submitted under (the turn it was to go into
 * is busy, or Send now's row was refused): removes `$1` only while it is
 * still `$2`'s and neither delivered nor reported, so whichever process the
 * person works in can claim it again (exactly once still holds: mkdir has one
 * winner, and nothing went in under the claim given back).
 */
export const INBOX_RELEASE_SCRIPT = [
  'd=$1; me=$2',
  '[ "$(cat "$d/by" 2>/dev/null)" = "$me" ] || exit 0',
  '[ -e "$d/delivered" ] || [ -e "$d/reported" ] && exit 0',
  'rm -rf "$d"',
].join('\n')

export function inboxReleaseArgv(dir: string, claimant: string): string[] {
  return shellArgv('inbox-release', INBOX_RELEASE_SCRIPT, 'plannotator-inbox-release', [dir, claimant])
}

/**
 * The claim `$1` of a process that is gone (`$2`, the first line of `in_turn`), for the process `$3`, or given up when
 * that is empty. Two processes can resume the session at once and both find it: `over` lets one in at a time, and the
 * later one finds the claim no longer that process's (exit 3). Else it would give up the claim the first one made since.
 */
export const INBOX_TAKE_OVER_SCRIPT = [
  'd=$1; owner=$2; mine=$3; over=$d/over',
  'mkdir "$over" 2>/dev/null || exit 3',
  'now=; read -r now 2>/dev/null < "$d/in_turn"',
  'if [ "$now" != "$owner" ] || [ -e "$d/delivered" ] || [ -e "$d/reported" ]; then rmdir "$over"; exit 3; fi',
  `if [ -n "$mine" ]; then printf '%s\\n' "$mine" > "$d/in_turn"; rmdir "$over"; exit 0; fi`,
  'mv "$d" "$d.over-$$" 2>/dev/null || { rmdir "$over"; exit 4; }',
  'rm -rf "$d.over-$$"',
].join('\n')

export function inboxTakeOverArgv(dir: string, owner: string, mine = ''): string[] {
  return shellArgv('inbox-take-over', INBOX_TAKE_OVER_SCRIPT, 'plannotator-inbox-take-over', [dir, owner, mine])
}

async function mcpCall(host: Host, port: number, method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<{ result?: unknown; error?: { message?: string } } | null> {
  const response = await host.fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  })
  return mcpAnswerOfResponse(response.status, response.text)
}

/** The Inbox's own words, not the person's. */
const isOwnNote = (one: InboxReplyCommand): boolean => !!(one.note || one.ack_of || one.moved || one.tidy || one.handed_away)

/** Whether the Inbox took an event: 200, or a refusal that will not change (the reply is gone or not ours, an older Inbox). */
const answered = (response: HttpResult | null): boolean =>
  !!response && (response.status === 200 || (response.status >= 400 && response.status < 500 && response.status !== 401))

/** `work`'s answer, or null once `ms` passed first; the bounding sleep is aborted as soon as `work` settles. */
async function within<T>(host: Host, ms: number, work: Promise<T>): Promise<T | null> {
  const stop = new AbortController()
  const late = host.sleep(ms, stop.signal).then(
    () => null,
    () => null,
  )
  try {
    return await Promise.race([work, late])
  } finally {
    stop.abort()
  }
}

/**
 * The Inbox tools this session's `plannotator_inbox` tool carries, decided
 * once at session start. A running Inbox is asked (`tools/list`) and its
 * answer remembered; a stopped one is described by the list it last answered
 * with; with neither (this computer never ran the Inbox, or nothing was
 * remembered), the list bundled with the mod; either carries the writing style
 * config.json in `dataDir` says now (`inboxToolsWithStyle`). The first call
 * starts a stopped Inbox (`plannotator inbox --background`).
 */
export async function discoverInboxTools(host: Host, dataDir: string): Promise<InboxToolInfo[]> {
  const path = inboxRegistryPathOf(dataDir)
  const registry = (await host.exists(path)) ? parseInboxRegistry(await host.readFile(path).catch(() => null)) : null
  if (registry) {
    const answer = await within(host, INBOX_DISCOVER_TIMEOUT_MS, mcpCall(host, registry.port, 'tools/list', {})).catch(() => null)
    const tools = answer && 'result' in answer ? parseInboxToolList(answer.result) : []
    if (tools.length > 0) {
      await host.storeSet(STORE_INBOX_TOOLS, { tools }).catch(() => undefined)
      return tools
    }
  }
  // Not served now: the writing style this computer's config.json says (on by default), whatever the list was kept with.
  const remembered = parseInboxToolList(await host.storeGet(STORE_INBOX_TOOLS).catch(() => null))
  const configText = await host.readFile(`${dataDir}/config.json`).catch(() => null)
  return inboxToolsWithStyle(remembered.length > 0 ? remembered : INBOX_DEFAULT_TOOLS.map((tool) => ({ ...tool })), inboxWritingStyleOfConfigText(configText))
}

interface InboxLease {
  owner: string | null
  at: number
  touchedAt: number
}

function parseLease(text: string): InboxLease | null {
  try {
    const value = JSON.parse(text) as Record<string, unknown>
    if (typeof value.at !== 'number') return null
    return { owner: typeof value.owner === 'string' && value.owner ? value.owner : null, at: value.at, touchedAt: typeof value.touchedAt === 'number' ? value.touchedAt : 0 }
  } catch {
    return null
  }
}

export interface InboxLinkOptions {
  host: Host
  dataDir: string
  sessionId: string
  tools: readonly InboxToolInfo[]
  /** A turn is running (or a question of Ask this session is in flight). */
  isBusy: () => boolean
  /**
   * What the session waits on in its terminal now (terminal-prompts.ts): a permission prompt or a question, the kind
   * only. Asked every tick; a change goes to the Inbox as a `state` event, and every poll repeats it. Absent: never said.
   */
  blocked?: (now: number) => InboxBlockedKind | null
  /**
   * The main-loop turn running now when a Send now reply may go into it, else
   * null: never the turn of this session's own "Ask this session" question
   * (its answer streams to Plannotator), and null while that question is
   * queued with no turn running. Absent: Send now is never advertised.
   */
  steerableTurn?: () => string | null
  /**
   * The session's working folder now (a shell `cd` moves it): an agent's
   * relative `project_path` and a send's relative paths resolve against it.
   * Also the project folder's last fallback, when no root answers.
   */
  cwd?: () => Promise<string>
  /**
   * The session's root (`$.session.root()`: where it started; a shell `cd`
   * never moves it; `/cd`, a host's directory change or a worktree move
   * (EnterWorktree) does). Its first answer is sent as
   * `session_folder`: the folder `claude --resume` runs in, for the Inbox's
   * restart command. It is also the session's project folder
   * (`projectFolder`), asked again each time while
   * INBOX_PROJECT_FOLLOWS_SLASH_CD.
   */
  root?: () => Promise<string>
  /**
   * The name the person gave the session (`STORE_INBOX_SESSION_NAMES`), read
   * for every poll, so a `/rename` reaches the Inbox with the next one. `''`
   * says it has none, which clears it. A rejection says it is not known: the poll
   * repeats the last word, since sending nothing would clear the label too. Set
   * by the host, never by the model: it is no tool argument. Absent: no `label`.
   */
  label?: () => string | Promise<string>
  /** Set by the host, never by the model. */
  title?: () => string | Promise<string>
  model?: () => Promise<string | null>
  effort?: () => string | null
  contextPercent?: () => Promise<number | null>
  /** When the conversation's context last started fresh (INBOX_CONTEXT_SINCE_POLL_FIELD). */
  contextSince?: () => string | null
  /** How full the session's plan is. Empty: not on one, or no answer yet. */
  planLimits?: () => Promise<{ window: 'five_hour' | 'week'; used_percent: number; resets_at: string | null }[]>
  /**
   * The session's first start, given this link's (`STORE_INBOX_SESSION_STARTS`): earlier when an earlier link of the
   * same session kept one (a module reload makes a new link). Sent as INBOX_FIRST_STARTED_POLL_FIELD, so the Agents
   * list keeps the session's place. A rejection: this link's start.
   */
  firstStart?: (startedAt: number) => Promise<number>
  /**
   * The session ids this conversation continues (`TranscriptForkedFrom`), read
   * for every poll and sent as INBOX_CONTINUES_POLL_FIELD when there is one.
   * Set by the host, never by the model. Absent, empty or a rejection: nothing sent. `cached`: the poll just before
   * a delivery, which answers what is known and never looks over the transcripts.
   */
  continues?: (options?: { cached?: boolean }) => Promise<readonly string[]>
  /**
   * Which of `continues` Claude Code itself handed over to this session (`TranscriptContinuedIn.handedOver`), read
   * right after it for every poll and sent as INBOX_HANDED_OVER_POLL_FIELD when there is one (only ids `continues`
   * named). Set by the host, never by the model. Absent, empty or a throw: nothing sent (the `continues` rule holds).
   */
  handedOver?: () => readonly string[]
  /**
   * Where the session lives (`inboxPlaceFromEnv`: a Rex or Herdr pane's ids, Conductor, or a terminal's name), read for every poll and sent as
   * INBOX_PLACE_POLL_FIELD when there is one. Set by the host, never by the model. Absent, null or a rejection:
   * nothing sent.
   */
  place?: () => Promise<InboxSessionPlace | null>
  /**
   * The Orca chat this session is (`inboxOrcaChatFromEnv`), read for every poll and sent as
   * INBOX_ORCA_CHAT_POLL_FIELD when there is one: the Inbox wakes that chat through Orca while the session sleeps.
   * Set by the host, never by the model. Absent, null or a rejection: nothing sent.
   */
  orcaChat?: () => Promise<string | null>
  /** Names this process in the lease and the claims. */
  instanceId: string
  /** This Claude Code process's pid; null when it can't be known for sure. */
  hostPid?: () => Promise<number | null>
  /** Who the session is in the Inbox (a T3 Code thread); absent: the Claude Code session `sessionId`. */
  agent?: InboxAgentIdentity
  /**
   * Whether this process is the session's own (a T3 Code thread: its
   * `t3-code` tools or server, which reach it a few seconds after the start),
   * asked every INBOX_OWNER_PROBE_EVERY_MS for INBOX_OWNER_WAIT_MS from the
   * first ask or the last touch, then every INBOX_OWNER_REASK_EVERY_MS. Until
   * it says yes the link takes no lease, polls nothing and delivers nothing;
   * then a live lease another process holds stands until the person acts
   * here. A null answer (the engine cannot tell) makes it the session's own
   * at once. Absent: the session's own from the start.
   */
  owner?: () => Promise<InboxOwnerAnswer>
  /**
   * False: the tool sends and reads, and nothing polls (no reply wake, no
   * Inbox Ask): a session that may end with its turn (`SESSION_KIND_FEATURES`).
   */
  wake?: boolean
  /** The session's turns, which a question from Ask AI runs in. Absent: the connection never offers to answer one. */
  turns?: TurnTracker
  /**
   * The host tells `onMainTurnStart` each main-loop turn's words and whether it is the mod's own: a wake is delivered
   * only once its turn starts (inbox-taken-wake.ts). Absent: delivered as soon as `$.prompt.submit` resolves.
   */
  turnStarts?: boolean
  /**
   * Plannotator reloads itself after an update (auto-reload.ts): the poll says
   * so (`auto_reload`), each answered poll hands over the Inbox's word
   * (`reload`, or null) and is noted, and each tick lets it look. Absent: the
   * poll never asks, and the Inbox keeps the manual notice.
   */
  reload?: InboxLinkReload
  /**
   * The Inbox reminder for a launched session's first wake (`launched` on the command; approval
   * "inbox-launched-agent-note"): that turn is a prompt this plugin submits, and Claude Code raises no plugin
   * hook for it, so the first prompt's `prompt.submit` context never reaches it. Answers the reminder and what
   * to call once the turn was taken, or null when none is due (the reminder off, or this conversation had it).
   * Absent: no launched wake carries it.
   */
  launchReminder?: () => Promise<InboxLaunchReminder | null>
  owedSentence?: () => InboxLaunchReminder | null
}

/** The reminder a launched session's first wake carries, and its record once the turn was taken. */
export interface InboxLaunchReminder {
  text: string
  entered: () => Promise<void>
}

/** What the link drives of auto-reload.ts's AutoReload. */
export interface InboxLinkReload {
  setOffer(offer: InboxReloadOffer | null): void
  notePolled(): Promise<void>
  tick(): Promise<void>
}

/** Replies Send now put into a running turn. `stepped`: a request that carries them went out. `told`: the Inbox was asked to say so. `marked`: Delivered was said. */
interface InTurn {
  ids: readonly string[]
  stepped: boolean
  told?: boolean
  marked?: boolean
  asking?: Promise<unknown>
}

export class InboxLink {
  readonly tools: readonly InboxToolInfo[]
  private readonly host: Host
  private readonly dir: string
  private timer: { cancel: () => void } | null = null
  private disposed = false
  private ticking = false
  private polling = false
  private retryAt = 0
  private backoffMs = 0
  private madeDir = false
  private leader = false
  private leaseCheckedAt = Number.NEGATIVE_INFINITY
  /** When the person last acted in this process (created, typed, called the tool); the most recent touch wins the lease. */
  private touchedAt = 0
  /** Ticks in a row the session was idle; a reply goes in once it is idle for a whole tick. */
  private idleTicks = 0
  /** Replies handed out by the Inbox and not yet settled here, in arrival order. */
  private pending = new Map<string, InboxReplyCommand>()
  /** Replies settled here (delivered, dropped, claimed elsewhere, reported). */
  private settled = new Set<string>()
  /** Delivered here (or by a claimant that quit), not yet acknowledged to the Inbox. */
  private unacked = new Set<string>()
  /** For a reply not acknowledged yet: how many messages went in as its turn. */
  private readonly wentTogether = new Map<string, number>()
  /** The last poll's `continues`, named again in an acknowledgement (an item taken for one of them is recorded there). */
  private lastContinues: readonly string[] = []
  /** Claimed by another process, watched until delivered or reported. */
  private elsewhere = new Map<string, { command: InboxReplyCommand; since: number; missingSince?: number; unreadable?: true }>()
  /** The reply whose turn this process is submitting, kept alive in its claim. */
  private submitting: string | null = null
  /**
   * Every claim this process won and is submitting under (never one it waits
   * on: a claim it cannot use at once is given back, `release`). Each one's
   * `alive` is refreshed with the lease, so another process never reports a
   * reply this one is still delivering.
   */
  private readonly held = new Set<string>()
  /** The `alive` refresh in flight, which `release` waits for so no write lands in a claim it removed. */
  private aliveRefresh: Promise<void> = Promise.resolve()
  private delivering = false
  /** Replies for one subagent that could not be handed to it: the session gets them. */
  private readonly noDirect = new Set<string>()
  /**
   * Claude Code dropped a wake (`PromptDropped`, inbox-wake-hold.ts): `input` (the person stopped the session, or
   * a reason not known to pass) tries nothing until the person's own prompt or a turn start; `retry` (it left the
   * queue, or a compaction ran around it) tries again at `retryAt` or as the compaction ends.
   */
  private hold: WakeHold | null = null
  /** The delivery under way gave up what it asked the Inbox for (`giveBackHold`). */
  private nothingWentIn = false
  /** When the last tick ran (`startDelivery` reads a `retry` hold's time against it). */
  private tickAt = 0
  /** A compaction running since (`onCompactStart`), and when the last one ended. */
  private compactingSince: number | null = null
  private compactEndedAt: number | null = null
  /** The person stopped a main turn (`turn.complete` with `isAborted`) and has not given input since. */
  private personStopped = false
  private inboxOff = false
  private lastOff = false
  /** When this link started (the session, near enough), and the turn state last told the Inbox (step 8). */
  private startedAt = 0
  /** The session's first start (`InboxLinkOptions.firstStart`), asked once; 0 until known. */
  private firstStartedAt = 0
  /** The last title that was known; what a poll repeats when it is not. */
  private lastLabel = ''
  private busy: boolean | null = null
  private idleSince = 0
  /**
   * A reply Send now put into the running turn (`appendUserRow`), until that
   * turn ends: `stepped` once a main-loop model request went out after it
   * (that request carries it, and it is delivered then: a running tool holds
   * that request back, so until then the claims are held and the window says
   * it is handed over). A turn that ends with none read it, so a short turn
   * points Claude at it (`turnId` null meanwhile: the next request of any turn carries it).
   */
  private sentNow: (InTurn & { command: InboxReplyCommand; turnId: string | null })[] = []
  /** Send now's replies whose words wait in the engine for the running turn's next step. Delivered once they entered. */
  private entering = new Set<InTurn>()
  /** Read Delivered in the Inbox, but the engine refused their words after that: they go in from here, as the Inbox lists them no more. */
  private refusedAfterDelivered = new Set<string>()
  private personsWordsOk: boolean | null = null
  /** Whether this engine has `$.session.append` (decided once, `Host.sessionAppendAvailable`). */
  private appendOk: boolean | null = null
  /** What the Inbox was last told about Send now (`send_now` on the poll and the state events). */
  private lastSendNow: boolean | null = null
  /** What the Inbox was last told about `heldForInput` (`held` on the poll and the state events): its "Stopped" line. */
  private lastHeld = false
  /** What the Inbox was last told the session waits on in its terminal (`blocked` on the poll and the state events). */
  private lastBlocked: InboxBlockedKind | null = null
  /** When `lastBlocked` last changed (this host's clock; INBOX_BLOCKED_AT_FIELD): null until the first tick that read it. */
  private blockedAt: number | null = null
  /** Send now could not go into the running turn (the engine refused the row): these wait for idle, as before. */
  private noSteer = new Set<string>()
  /** The engine refused a row once (an engine without `$.session.append`): stop offering Send now. */
  private steerRefused = false
  /** The person's slash commands from the Inbox (inbox-commands.ts). */
  private readonly slashCommands: InboxSlashCommands
  /** What became of a message's command, not yet said to the Inbox: goes with its acknowledgement. */
  private readonly slashOutcomes = new Map<string, { name: string; ran: boolean }>()
  /** What this process loaded, read once (`loadedNow`). */
  private loaded: Promise<{ plugin: LoadedPluginInfo | null; engine: string | null }> | null = null
  /** Where the session started, read once (`folderNow`). */
  private folder: Promise<string | null> | null = null
  /** The Ask AI client, from a poll saying a question waits until it stops (`startAskClient`). */
  private askClient: BridgeHandle | null = null
  private stepsWanted = false
  /** This session's subagents, told to the Inbox while it asks (subagents.ts). */
  readonly subagents: SubagentFeed
  private stepQueue: InboxBridgeStep[] = []
  private stepSending = false
  /** Times the tick fired, and the count and time the self-heal last saw (`ensureTicking`). */
  private fires = 0
  private firesSeen = 0
  private firesSeenAt: number | null = null
  /** When each reason a reply was not submitted was last logged (`notDelivering`). */
  private notDeliveringLogged = new Map<string, number>()
  /** The hand-over awaiting `$.prompt.submit` (or Send now's row) now, watched by the tick (`watchHandover`). */
  private handover: { id: string; also: string[]; since: number; seenAt: number; idleMs: number } | null = null
  /** Each delivery's number: a delivery the tick gave up on (`watchHandover`) never clears a later one's `delivering`. */
  private deliveryRun = 0
  /**
   * Hand-overs given up on whose submit may still land (id → when handed over): written `delivered` and acknowledged
   * once if it does. The oldest is said on the poll (`handover_unsettled`) until the engine answers it.
   */
  private readonly stuckHandovers = new Map<string, number>()
  /** Wakes Claude Code took whose turn has not started, oldest first (inbox-taken-wake.ts). Their claims stay held. */
  private readonly taken: TakenWake[] = []
  private counting = false
  /** Replies handed to Claude Code before, here or (`adopt`) by another process of this session: a row may name one already. */
  private readonly handedOver = new Set<string>()
  /** The reply that keeps failing before its claim (`notDelivering`), said on the poll once past its bound. */
  private readonly failing = new RepeatedFailure()
  /** The always-on breadcrumbs (inbox-handover-watch.ts). */
  private readonly breadcrumbs: HandoverLog
  /** Whether this process is the session's own (`InboxLinkOptions.owner`); null while that is not known yet. */
  private owns: boolean | null
  private ownerAskedSince: number | null = null
  private ownerAskedAt = Number.NEGATIVE_INFINITY
  /** `start` asked for the touch that being made is, held while the owner is not known. */
  private startTouch = false

  constructor(private readonly options: InboxLinkOptions) {
    this.host = options.host
    this.slashCommands = new InboxSlashCommands(this.host, (id, slash) => {
      this.slashOutcomes.set(id, slash)
      this.unacked.add(id)
      void this.acknowledge(id)
    })
    this.tools = options.tools
    this.owns = options.owner ? null : true
    this.agent = options.agent ?? { host: INBOX_HOST, session: options.sessionId, name: INBOX_AGENT_NAME }
    this.dir = inboxSessionDirOf(options.dataDir, inboxSessionDirName(this.agent.session))
    this.breadcrumbs = new HandoverLog(this.host, `${this.dir}/${INBOX_HANDOVER_LOG}`)
    this.subagents = new SubagentFeed({
      now: () => this.host.now(),
      list: async () => (await this.host.listSubagents?.()) ?? [],
      tell: (id, text) => this.tellSubagent(id, text),
      stop: async ({ id, along, with: others }) => {
        if (!this.host.stopSubagent) throw new Error('not here')
        // Before it stops: Claude Code wakes the session for that, and the session must not start it again.
        if (!along) {
          const name = (await this.subagents.who(id))?.name ?? 'Subagent'
          await this.host.appendUserRow?.(inboxSubagentByPersonText({ id, name }, { stopped: true, along: others })).catch(() => undefined)
        }
        await this.host.stopSubagent(id)
      },
      send: async (body) => (await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: INBOX_BRIDGE_SUBAGENTS_EVENT, ...body }))?.status === 200,
    })
  }

  /** Who this session is in the Inbox: its sends, its polls and its Ask AI bridge name it. */
  readonly agent: InboxAgentIdentity

  get isDisposed(): boolean {
    return this.disposed
  }

  get isInboxOff(): boolean {
    return this.inboxOff
  }

  setInboxOff(off: boolean): void {
    this.inboxOff = off
  }

  /** The reminder a launched session's first wake carries (`launchReminder`), or null; a failure is none. */
  private async launchReminderOf(): Promise<InboxLaunchReminder | null> {
    return (await this.options.launchReminder?.().catch(() => null)) ?? null
  }

  /**
   * Inbox work this process has in flight: a reply handed out and not settled
   * here, a delivery or claim under way, a Send now reply its turn has not
   * read, an Ask AI client. Auto reload waits while any is true, so a reload
   * never lands in the middle of one.
   */
  get hasWorkInFlight(): boolean {
    return this.pending.size > 0 || this.delivering || this.submitting !== null || this.held.size > 0 || this.sentNow.length > 0 || this.entering.size > 0 || this.askClient !== null
  }

  /**
   * Start the tick. The person is in this process now, unless `touch` is
   * false (the self-heal made this link: the lease goes to it only when no
   * live process holds it).
   */
  start(options: { touch?: boolean } = {}): void {
    if (this.timer || this.disposed || this.options.wake === false) return
    void this.host.now().then((now) => {
      this.startedAt ||= now
      this.idleSince ||= now
    })
    // Being made is no touch where the session's own process is still to be found: that one takes a live lease
    // only when the person acts in it.
    this.startTouch = options.touch !== false
    if (this.startTouch && !this.options.owner) void this.touch()
    // Asked at once: an engine that cannot tell makes this the touch it is everywhere else.
    else if (this.options.owner) void this.ownsSession(true)
    this.arm()
  }

  /**
   * The self-heal's look (self-heal.ts): a tick that did not fire between
   * two looks at least INBOX_TICK_STALL_MS apart (the engine refused one
   * `$.clock.every` period, which ends the interval) is armed again. Never a touch.
   */
  async ensureTicking(): Promise<void> {
    if (this.disposed) return
    const now = await this.host.now()
    if (this.disposed) return
    if (this.fires !== this.firesSeen || this.firesSeenAt === null) {
      this.firesSeen = this.fires
      this.firesSeenAt = now
      return
    }
    if (this.timer && now - this.firesSeenAt < INBOX_TICK_STALL_MS) return
    this.host.debug(`inbox: the tick has not fired for ${Math.round((now - this.firesSeenAt) / 1000)} s; armed again`)
    this.timer?.cancel()
    this.timer = null
    this.firesSeenAt = now
    this.arm()
  }

  private arm(): void {
    this.timer = this.host.every(INBOX_TICK_MS, () => {
      this.fires++
      if (this.ticking) return
      this.ticking = true
      void this.tick()
        .catch((error: unknown) => this.host.debug(`inbox tick: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => {
          this.ticking = false
        })
    })
  }

  /** The session ended (`session.end`, `/clear`): stop, and let another process take the lease at once. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.timer?.cancel()
    this.timer = null
    this.slashCommands.stop()
    if (this.leader) void this.host.writeFile(this.leasePath, JSON.stringify({ owner: null, at: 0, touchedAt: 0 })).catch(() => undefined)
    this.leader = false
    for (const wake of this.taken.splice(0)) if (!wake.submitting && !wake.flagged) void this.leaveTaken(wake)
    for (const entry of this.sentNow.splice(0)) if (!entry.stepped && !entry.marked) void this.leaveUnread(entry.ids)
  }

  /** The person acted in this process: replies should land here, from now on. */
  async touch(): Promise<void> {
    this.touchedAt = await this.host.now()
    // The person typed or the agent sent: a "no" is asked again, with a whole wait of its own.
    if (this.owns === false) {
      this.owns = null
      this.ownerAskedSince = this.touchedAt
    }
    if (this.disposed || !(await this.ownsSession(true))) return
    // No Inbox has ever run here: nothing to deliver, so nothing is written;
    // the lease is taken on the first tick after a call starts the Inbox.
    if (!(await this.host.exists(this.registryPath))) this.leaseCheckedAt = Number.NEGATIVE_INFINITY
    else if (await this.ensureDir()) await this.holdLease(this.touchedAt)
    else this.leaseCheckedAt = Number.NEGATIVE_INFINITY
  }

  /** This session's inbox folder, owner-only, made once. */
  private async ensureDir(): Promise<boolean> {
    if (this.madeDir) return true
    const made = await this.script(privateDirArgv(this.dir)).catch(() => null)
    this.madeDir = made?.exitCode === 0
    return this.madeDir
  }

  /**
   * One of the link's own short scripts (the folder, a claim, a release), run in the data dir. Never in the
   * session's working folder: the agent may have `cd`'d into a worktree or scratch folder that was removed since,
   * and a process cannot start in a folder that is gone, so every claim would fail until the person typed.
   */
  private script(argv: readonly string[]): ReturnType<Host['run']> {
    return this.host.run(argv, { cwd: this.options.dataDir, timeoutMs: 5_000 })
  }

  /**
   * Someone else's prompt entered the session. At idle (no turn id) its turn
   * is about to start, so the idle count starts over; the person typing here
   * also pulls the lease to this process.
   */
  onForeignPrompt(prompt: { turnId?: string; originKind?: string }): void {
    if (!prompt.turnId) this.idleTicks = 0
    this.hold = null
    this.personStopped = false
    if (prompt.originKind === 'composer') void this.touch()
  }

  // --- The tool --------------------------------------------------------------

  /**
   * A `plannotator_inbox` call: the Inbox tool it stands for, through the
   * Inbox's `/mcp`. `cwd` is the session's working folder now; the project is
   * `projectFolder()`'s unless the agent named one.
   */
  async callTool(input: unknown, cwd: string, subagentId?: string): Promise<{ text: string } | { deny: string }> {
    if (this.inboxOff && inboxOffRefuses(input)) return { deny: INBOX_OFF_TOOL_TEXT }
    await this.touch()
    // A thread's first send can come before its own signal does: asked a little longer, so the poll starts
    // before the message lands. The send says the reply arrives either way, as a confirmed one does.
    // Waited in `$.process.run`, which a hook's budget does not count.
    for (let waited = 0; this.owns !== true && waited < INBOX_OWNER_SEND_WAIT_MS; waited += INBOX_OWNER_SEND_WAIT_STEP_MS) {
      await this.host.waitForAny([], INBOX_OWNER_SEND_WAIT_STEP_MS)
      // Confirmed while it waited: the send is the touch that takes the lease.
      if (await this.ownsSession(true)) await this.touch()
    }
    const project = (await this.projectFolder()) ?? cwd
    const call = inboxToolCall(input, this.tools, {
      project_path: project,
      agent_session: this.agent.session,
      agent_host: this.agent.host,
      agent_name: this.agent.name,
    })
    if ('error' in call) return { deny: call.error }
    let workingFolder: string | undefined
    if (call.projectPath !== undefined) {
      // The agent named the project: an existing folder, relative to the working folder, or nothing reaches the Inbox.
      // Its relative paths stay relative to that folder, as before.
      const named = isAbsolutePath(call.projectPath) ? call.projectPath : `${cwd}/${call.projectPath}`
      let resolved: string | null
      try {
        resolved = await this.host.folderRealPath(named)
      } catch (error) {
        return { deny: `plannotator_inbox could not check project_path ${call.projectPath}: ${statFailureText(error)}. Leave project_path out to file under your session's folder.` }
      }
      if (resolved === null) return { deny: `Invalid plannotator_inbox call: project_path ${call.projectPath} is not an existing folder.` }
      call.arguments.project_path = resolved
    } else if (isAbsolutePath(cwd) && cwd !== project && INBOX_WORKING_FOLDER_ACTIONS.has(call.name)) {
      // The project stays where the session started, the agent works here: its relative paths resolve here, as they did
      // when the project followed the cd. Attachments are made absolute here too, so an older Inbox that ignores the
      // working folder never resolves them against the project folder (a missing file, or another one of that name).
      workingFolder = cwd
      const attachments = call.arguments.attachments
      if (Array.isArray(attachments)) {
        call.arguments.attachments = attachments.map((path) => (typeof path === 'string' && path !== '' && !isAbsolutePath(path) ? `${cwd}/${path}` : path))
      }
    }
    const running = await this.ensureRunning()
    if ('error' in running) return { deny: running.error }
    const keyed = inboxKeyedCall(call.name, call.arguments, this.host.randomHex(16))
    let answer: Awaited<ReturnType<typeof mcpCall>>
    try {
      // This session's wake delivers the reply as a turn: the send tools say to end the turn. Without the wake
      // they say to read the thread later, as for any agent nothing wakes.
      const wakes = this.options.wake !== false
      // Which subagent made the call: what is only for the session is not told to it, and while the Inbox shows them its words carry its name. Signed by the session as before.
      const subagent = subagentId ? await this.subagents.who(subagentId) : null
      const params = inboxToolCallParams({ name: call.name, arguments: keyed.args }, { wakes, ...(workingFolder ? { workingFolder } : {}), ...(subagent ? { subagent } : {}) })
      answer = await mcpCall(this.host, running.port, 'tools/call', params, INBOX_CALL_TIMEOUT_MS)
    } catch {
      return { deny: inboxNoAnswerText(keyed.key) }
    }
    if (!answer) return { deny: inboxNoAnswerText(keyed.key) }
    if (answer.error) {
      const message = answer.error.message ?? 'unknown error'
      // An action this Inbox lost (a downgrade since session start).
      if (/not found|unknown tool/i.test(message)) return { deny: `This Plannotator Inbox has no ${call.name}; update Plannotator. (${message})` }
      return { deny: `The Plannotator Inbox refused the call: ${message}` }
    }
    const result = inboxToolResultText(answer.result)
    // A call the host could not parse, read again with a bare id quoted: the result says so.
    const text = inboxResultWithNote(result.text, call.note)
    return result.isError ? { deny: text } : { text }
  }

  private get registryPath(): string {
    return inboxRegistryPathOf(this.options.dataDir)
  }

  private async registry(): Promise<InboxRegistryView | null> {
    return parseInboxRegistry(await this.host.readFile(this.registryPath).catch(() => null))
  }

  /** Running: the registry's port answers health with the registry's serverSession. */
  private async isRunning(registry: InboxRegistryView): Promise<boolean> {
    const response = await this.host
      .fetch(`http://127.0.0.1:${registry.port}/api/inbox/health`, { method: 'GET', headers: {} })
      .catch(() => null)
    if (!response || response.status !== 200) return false
    try {
      return (JSON.parse(response.text) as { serverSession?: unknown }).serverSession === registry.serverSession
    } catch {
      return false
    }
  }

  /** The running Inbox, starting a stopped one detached (no browser) first. */
  private async ensureRunning(): Promise<InboxRegistryView | { error: string }> {
    const known = await this.registry()
    if (known && (await this.isRunning(known))) return known
    const started = await this.host
      .run(['plannotator', 'inbox', '--background'], { env: { PLANNOTATOR_DATA_DIR: this.options.dataDir }, timeoutMs: START_TIMEOUT_MS })
      .catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }))
    if (started.exitCode !== 0) {
      const why = started.stderr.trim() || started.stdout.trim() || `exit ${started.exitCode}`
      if (/unknown command/i.test(why)) return { error: 'The plannotator on PATH has no Inbox (an older version); update Plannotator.' }
      return { error: `The Plannotator Inbox did not start: ${why}` }
    }
    this.host.debug(`inbox: started with --background (${started.stdout.trim()})`)
    const now = await this.registry()
    return now ?? { error: 'The Plannotator Inbox started but wrote no registry.' }
  }

  // --- The wake --------------------------------------------------------------

  private get leasePath(): string {
    return `${this.dir}/watcher.json`
  }

  private claimDir(replyId: string): string {
    return `${this.dir}/claims/${replyId}`
  }

  /**
   * Whether this process is the session's own (`InboxLinkOptions.owner`),
   * asked at most every INBOX_OWNER_PROBE_EVERY_MS, or INBOX_OWNER_REASK_EVERY_MS
   * once settled on no (`force` asks at once), each ask bounded by
   * INBOX_OWNER_ASK_TIMEOUT_MS. A yes stays. The debug lines carry no id.
   */
  private async ownsSession(force = false): Promise<boolean> {
    if (this.owns === true) return true
    const now = await this.host.now()
    this.ownerAskedSince ??= now
    const every = this.owns === false ? INBOX_OWNER_REASK_EVERY_MS : INBOX_OWNER_PROBE_EVERY_MS
    if (!force && now - this.ownerAskedAt < every) return false
    this.ownerAskedAt = now
    const asked = this.options.owner!().catch((error: unknown): InboxOwnerAnswer => ({ yes: false, via: error instanceof Error ? error.message : String(error) }))
    const answer = (await within(this.host, INBOX_OWNER_ASK_TIMEOUT_MS, asked)) ?? { yes: false, via: `no answer in ${INBOX_OWNER_ASK_TIMEOUT_MS} ms` }
    // Another ask may have settled it meanwhile (the tick and a send ask side by side).
    const meanwhile = this.owns as boolean | null
    if (meanwhile === true || this.disposed) return meanwhile === true
    const after = (await this.host.now()) - this.ownerAskedSince
    if (answer.yes !== false) {
      this.owns = true
      this.leaseCheckedAt = Number.NEGATIVE_INFINITY
      this.host.debug(`inbox: ${this.agent.host} thread confirmed after ${after} ms via ${answer.via}`)
      // The engine cannot tell: the link is what it is without the option, made with a touch.
      if (answer.yes === null && this.startTouch) void this.touch()
    } else if (this.owns === null && now - this.ownerAskedSince >= INBOX_OWNER_WAIT_MS) {
      this.owns = false
      this.host.debug(`inbox: ${this.agent.host} thread not confirmed: ${answer.via}`)
    }
    return this.owns === true
  }

  private async tick(): Promise<void> {
    void this.sendSteps()
    if (!this.disposed && this.leader) void this.subagents.tick().catch(() => undefined)
    if (this.disposed || !(await this.ownsSession())) return
    // Silent until an Inbox exists (the first plannotator_inbox call starts one): no HTTP, no files.
    if (this.disposed || !(await this.host.exists(this.registryPath)) || !(await this.ensureDir())) return
    const busy = this.options.isBusy()
    this.idleTicks = busy ? 0 : this.idleTicks + 1
    const now = await this.host.now()
    // Whether a Send now reply could go in right now: never while this session's own Ask question holds it.
    const sendNow = await this.sendNowNow()
    this.tickAt = now
    const held = this.heldForInput
    const off = this.inboxOff
    const blocked = this.options.blocked?.(now) ?? null
    if (this.blockedAt === null) this.blockedAt = now
    else if (blocked !== this.lastBlocked) this.blockedAt = Math.max(now, this.blockedAt + 1)
    if (busy !== this.busy || sendNow !== this.lastSendNow || held !== this.lastHeld || off !== this.lastOff || blocked !== this.lastBlocked) {
      const known = this.busy !== null
      if (busy !== this.busy && !busy) this.idleSince = now
      this.busy = busy
      this.lastSendNow = sendNow
      this.lastHeld = held
      this.lastOff = off
      this.lastBlocked = blocked
      // A turn started or ended: the Inbox's live sessions say so (step 8), whether Send now can go in,
      // whether Claude Code holds this session's replies until the person types (the window's "Stopped"), and
      // what it waits on in its terminal (the Agents list's mark; the kind only).
      if (known && this.leader)
        void this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'state', busy, idle_since: this.idleSince, [INBOX_SEND_NOW_POLL_FIELD]: sendNow, [INBOX_HELD_POLL_FIELD]: held, [INBOX_OFF_POLL_FIELD]: off, ...inboxBlockedField(blocked, this.blockedAt) })
    }
    if (now - this.leaseCheckedAt >= LEASE_EVERY_MS) {
      await this.holdLease(now)
      this.aliveRefresh = (async () => {
        for (const id of this.held) await this.host.writeFile(`${this.claimDir(id)}/alive`, String(now)).catch(() => undefined)
      })()
      await this.aliveRefresh
      for (const id of [...this.elsewhere.keys()]) await this.watchElsewhere(id, now)
    } else {
      // Just found, or missed on one look: seen to on every tick, so a killed process's reply waits for no lease.
      for (const [id, entry] of [...this.elsewhere]) if (!entry.unreadable && (entry.missingSince !== undefined || now - entry.since < 2 * HOLDER_QUIET_MS)) await this.watchElsewhere(id, now)
    }
    for (const id of [...this.unacked]) await this.acknowledge(id)
    for (const entry of [...this.sentNow, ...this.entering]) this.sayInTurn(entry)
    await this.watchHandover(busy, now)
    await this.watchTaken(busy, now)
    if (!this.leader) return
    if (!this.polling && now >= this.retryAt) void this.poll()
    // Auto reload looks at the same idle state, outside any hook (this is a $.clock timer). Not awaited:
    // a queued /reload-plugins never holds the tick (it guards itself against a second look meanwhile).
    if (this.options.reload) void this.options.reload.tick().catch(() => undefined)
    this.startDelivery()
  }

  /**
   * Start delivering the oldest waiting reply when it may go now. Called by the tick and, the moment a held poll
   * hands out a new reply, by `poll`, so a reply for a session already idle for a whole tick goes in at once, not at
   * the next tick. The idle count is still the tick's alone: after a turn ends the session must be seen idle by two
   * ticks (a prompt the person typed during the turn starts first), and a turn that started since the last tick
   * stops it here (`isBusy`). `delivering` is set before anything is awaited, so the tick and a poll never both start one.
   */
  private startDelivery(): void {
    // A run of retries belongs to the replies it waited on: none left, and none still with Claude Code, it ends.
    if (this.pending.size === 0 && !this.delivering && this.stuckHandovers.size === 0 && this.hold?.kind === 'retry') this.hold = null
    if (this.disposed || !this.leader || this.delivering || this.inboxOff || this.pending.size === 0) return
    // For one subagent: it goes there at once, whatever the session itself does.
    const direct = [...this.pending.values()].find((command) => this.goesDirect(command))
    if (direct) {
      this.delivering = true
      const run = ++this.deliveryRun
      void this.deliverToSubagent(direct).finally(() => this.deliveryEnded(run))
      return
    }
    if (this.hold && !(this.hold.kind === 'retry' && this.tickAt >= this.hold.retryAt)) return
    // Send now (the person pressed it in the Inbox): the waiting replies go in without waiting for two
    // idle ticks, oldest first (an urgent reply never overtakes an older one), but only when there is a
    // turn they may go into or the session is idle: never into this session's own Ask question.
    const urgent =
      this.idleTicks < 2 &&
      [...this.pending.values()].some((command) => command.now === true && !this.noSteer.has(command.id)) &&
      (this.steerableTurn() !== null || !this.options.isBusy())
    if (!urgent && (this.idleTicks < 2 || this.options.isBusy())) return
    // A wake taken and not started yet goes first, as an unsettled hand-over does: the next one waits for its turn,
    // or until it is said not started (`watchTaken`). Send now into a running turn still goes.
    if (this.taken.some((one) => !one.flagged && !one.submitting) && !(urgent && this.steerableTurn() !== null)) return
    this.delivering = true
    const run = ++this.deliveryRun
    void this.deliverNext(urgent).finally(() => this.deliveryEnded(run))
  }

  private async deliveryEnded(run: number): Promise<void> {
    if (this.deliveryRun !== run) return
    await this.giveBackHold()
    if (this.deliveryRun === run) this.delivering = false
  }

  /**
   * Nothing went in: the ask just before it holds what waits here in the Inbox, and trying again renews that, so the
   * person could never take it back. Awaited before the next ask, whose hold it would end. An older Inbox refuses it.
   */
  private async giveBackHold(): Promise<void> {
    if (!this.nothingWentIn) return
    this.nothingWentIn = false
    await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'given_back', wake_id: this.options.instanceId }, 5_000)
  }

  /**
   * A hand-over still unsettled after INBOX_HANDOVER_STUCK_MS of idle (inbox-handover-watch.ts): the next reply may
   * go, and the poll says why this one has not landed (`handover_unsettled`). Its claim stays live (`alive` renewed,
   * never `reported`): the submit may still land, so the Inbox must not offer it to another session. Never
   * submitted again here (a pending submit cannot be withdrawn); `deliverNext` settles it once the engine answers.
   */
  private async watchHandover(busy: boolean, now: number): Promise<void> {
    const handover = this.handover
    if (!handover) return
    // Idle time counted tick by tick, each step bounded: a sleep or a clock jump is never a minute of idle.
    const step = idleStepOf(now - handover.seenAt)
    handover.seenAt = now
    handover.idleMs = busy ? 0 : handover.idleMs + step
    if (handover.idleMs < INBOX_HANDOVER_STUCK_MS) return
    this.handover = null
    for (const id of [handover.id, ...handover.also]) this.stuckHandovers.set(id, handover.since)
    if (this.submitting === handover.id) this.submitting = null
    // Not settled: it stays in `held`, so its `alive` is renewed while this process can still deliver it.
    for (const id of [handover.id, ...handover.also]) {
      this.pending.delete(id)
      this.settled.add(id)
    }
    this.deliveryRun += 1
    this.delivering = false
    this.host.debug(`inbox: ${handover.id} was handed to Claude Code ${now - handover.since} ms ago and not taken yet; the next reply may go`)
    void this.breadcrumbs.write('handover_stuck', { id: handover.id, session: this.agent.session, waited_ms: now - handover.since })
  }

  /**
   * A wake Claude Code took whose turn has not started after INBOX_TAKEN_NO_TURN_MS of idle (inbox-taken-wake.ts),
   * idle counted as `watchHandover` counts it, a compaction counted as busy: `no_turn` goes in its claims and the next
   * reply may go.
   */
  private async watchTaken(busy: boolean, now: number): Promise<void> {
    const quiet = !busy && !this.compacting(now)
    for (const wake of [...this.taken]) {
      if (wake.unread) {
        const ran = await this.ranAfterAll(wake.group)
        if (!ran) continue
        wake.unread = false
        await this.settleRan(wake, ran)
      }
      if (wake.submitting || wake.flagged) continue
      const step = idleStepOf(now - wake.seenAt)
      wake.seenAt = now
      wake.idleMs = quiet ? wake.idleMs + step : 0
      if (wake.idleMs < INBOX_TAKEN_NO_TURN_MS) {
        this.countBefore(wake)
        continue
      }
      const read = await this.ranOf(wake.group)
      if (this.disposed) continue
      const ran = (read ?? wake.group).filter((one) => wake.group.includes(one))
      if (ran.length > 0) {
        this.host.debug(`inbox: ${ran.map((one) => one.command.id).join(', ')} ${read ? 'is in the conversation' : 'may be in the conversation (not readable)'}; delivered`)
        await this.settleRan(wake, ran)
      }
      if (wake.group.length === 0) continue
      const ids = wake.group.map((one) => one.command.id)
      wake.flagged = true
      for (const id of ids) this.held.delete(id)
      await this.noteNoTurn(wake)
      this.host.debug(`inbox: ${ids.join(', ')} was taken by Claude Code ${now - wake.since} ms ago and started no turn; its claim is kept`)
      void this.breadcrumbs.write('taken_no_turn', { id: ids[0]!, session: this.agent.session, waited_ms: now - wake.since })
    }
  }

  /** How many rows of the conversation name each of these replies, in their order; null: it cannot be read. */
  private async rowsNaming(ids: readonly string[]): Promise<number[] | null> {
    const read = async () => (await this.host.messages()).filter((row) => row.role === 'user')
    const rows = await within(this.host, INBOX_CONVERSATION_TIMEOUT_MS, read()).catch(() => null)
    return rows && ids.map((id) => rows.filter((row) => namesReply(row.text, id)).length)
  }

  /** The count a wake went in without, taken as soon as the conversation can be read: one read at a time, never waited for. */
  private countBefore(wake: TakenWake): void {
    if (this.counting || wake.group.every((one) => one.before !== null)) return
    this.counting = true
    void this.ranOf(wake.group).finally(() => (this.counting = false))
  }

  /** Those of a taken wake the conversation shows ran; null: it cannot be told (not readable, or another conversation by now). */
  private async ranOf(group: readonly TakenReply[]): Promise<TakenReply[] | null> {
    const rows = await this.rowsNaming(group.map((one) => one.command.id))
    if (!rows) return null
    group.forEach((one, i) => (one.before ??= rows[i]!))
    return group.some((one, i) => rows[i]! < one.before!) ? null : group.filter((one, i) => rows[i]! > one.before!)
  }

  /** These of a taken wake ran: delivered, each once. The others go on waiting for a turn that names them. */
  /** As `ranOf`, for replies said not run: null only when the conversation can't be read, which proves nothing. */
  private async ranAfterAll(group: readonly TakenReply[]): Promise<TakenReply[] | null> {
    const rows = await this.rowsNaming(group.map((one) => one.command.id))
    if (!rows) return null
    group.forEach((one, i) => (one.before ??= rows[i]!))
    return group.filter((one, i) => rows[i]! > one.before!)
  }

  private async settleRan(wake: TakenWake, ran: readonly TakenReply[], began = false): Promise<void> {
    if (ran.length === 0) return
    this.keepTaken(wake, wake.group.filter((one) => !ran.includes(one)))
    // Its turn was seen only in the conversation: the slash command it announced runs after no turn here.
    if (!began) for (const { command: { id, slash } } of ran) if (slash) this.missedCommand(id, slash.name)
    await this.markDelivered(ran.map((one) => one.command.id), began)
  }

  private missedCommand(id: string, name: string): void {
    this.slashCommands.forget(id)
    this.slashOutcomes.set(id, { name, ran: false })
  }

  private async noteNoTurn(wake: TakenWake): Promise<void> {
    for (const { command, before } of wake.group) {
      const dir = this.claimDir(command.id)
      // Gone: the Inbox took it back meanwhile.
      if (await this.host.exists(dir)) await this.host.writeFile(`${dir}/no_turn`, `${wake.since} ${before ?? ''}`).catch(() => undefined)
    }
  }

  /** This link ends with a wake taken: its claims say what ran, for the Inbox and the session's next process. */
  private async leaveTaken(wake: TakenWake): Promise<void> {
    await this.settleRan(wake, (await this.ranOf(wake.group)) ?? wake.group)
    await this.noteNoTurn(wake)
  }

  /**
   * Replies another process of this session said not run (`no_turn` in their claims), all of `command`'s thread at
   * once: this one says so from now on, unless the conversation shows that one ran. False: `command`'s claim says no
   * such thing.
   */
  private async adopt(command: InboxReplyCommand): Promise<boolean> {
    const group: TakenReply[] = []
    let since = 0
    for (const one of [...this.pending.values()].filter((other) => other.thread_id === command.thread_id)) {
      const dir = this.claimDir(one.id)
      const said = await this.host.readFile(`${dir}/no_turn`).catch(() => null)
      if (said === null || (await this.host.exists(`${dir}/delivered`))) continue
      const [at, before] = said.split(' ')
      since ||= Number(at) || 0
      group.push({ command: one, before: before ? Number(before) : null })
    }
    if (!group.some((one) => one.command.id === command.id)) return false
    const now = await this.host.now()
    for (const { command: { id, slash } } of group) {
      // The process that held its slash command is gone: a late turn runs nothing after it.
      if (slash) this.slashOutcomes.set(id, { name: slash.name, ran: false })
      await this.host.writeFile(`${this.claimDir(id)}/by`, this.options.instanceId)
      this.pending.delete(id)
      this.settled.add(id)
      this.handedOver.add(id)
    }
    const wake: TakenWake = { group, since: since || now, seenAt: now, idleMs: 0, submitting: false, ran: new Set(), flagged: true, claimed: true }
    this.taken.push(wake)
    const ran = await this.ranAfterAll(group)
    if (ran) await this.settleRan(wake, ran)
    else wake.unread = true
    return true
  }

  /**
   * The person wrote again (never a note of the Inbox's own) in the thread of a reply that never ran: it goes in with
   * that one, first. Its claim is given back, so it is new here. Asked before each delivery, the one place a reply goes in as a turn.
   */
  private async takeAlong(): Promise<void> {
    for (const wake of this.taken.filter((one) => one.flagged)) {
      const thread = wake.group[0]?.command.thread_id
      let next = false
      for (const one of this.pending.values()) {
        if (one.thread_id === thread && !this.goesDirect(one) && !isOwnNote(one)) next ||= !(await this.host.exists(this.claimDir(one.id)))
      }
      if (!next) continue
      // It may have run since it was said not to. Not readable now: it stays, and goes along with a later one.
      const ran = await this.ranAfterAll(wake.group)
      if (!ran) continue
      await this.settleRan(wake, ran)
      const back: TakenReply[] = []
      for (const one of wake.group) {
        await this.release(one.command.id)
        // Not given back, or its turn started meanwhile: it stays as it is.
        if (wake.group.includes(one) && !(await this.host.exists(this.claimDir(one.command.id)))) back.push(one)
      }
      for (const one of back) this.settled.delete(one.command.id)
      this.keepTaken(wake, wake.group.filter((one) => !back.includes(one)))
      this.pending = new Map([...back.map((one) => [one.command.id, one.command] as const), ...this.pending])
    }
  }

  private keepTaken(wake: TakenWake, group: readonly TakenReply[]): void {
    wake.group = group
    if (group.length === 0) this.dropTaken(wake)
  }

  /** A taken wake no longer waited for here (its replies ran, or the Inbox took them back): the next reply may go. */
  private dropTaken(wake: TakenWake): void {
    const at = this.taken.indexOf(wake)
    if (at >= 0) this.taken.splice(at, 1)
  }

  /**
   * Every one is marked before the Inbox is told of any: a quit in between leaves none to go in twice. A group that
   * went in as one turn is one unit.
   */
  private async markDelivered(ids: readonly string[], began = false): Promise<void> {
    for (const id of ids) {
      await this.host.writeFile(`${this.claimDir(id)}/delivered`, String(await this.host.now())).catch(() => undefined)
      this.settle(id)
      this.unacked.add(id)
      if (ids.length > 1) this.wentTogether.set(id, ids.length)
    }
    for (const id of ids) await this.acknowledge(id, began)
  }

  private steerableTurn(): string | null {
    return this.options.steerableTurn?.() ?? null
  }

  /**
   * The folder this session files under in the Inbox: the `project_path` of
   * its tool calls (unless the agent names one), of every poll (so the
   * person's New message lands there too) and of the thread lists after a
   * compaction or a resume. It is the session's root, where it started: a
   * shell `cd` never moves it, so one session stays one project however far
   * the agent wanders. Claude Code's own `/cd`, a host's directory change or
   * a worktree move (EnterWorktree) moves the root, and the project with it
   * while INBOX_PROJECT_FOLLOWS_SLASH_CD; otherwise the first answer stands.
   * A root that no longer exists (a deleted scratch folder or worktree the
   * session started in) gives way to the working folder, as before this rule,
   * so plain sends and polls are not refused. With no root, the working
   * folder. Null when nothing answers with an absolute path.
   */
  async projectFolder(): Promise<string | null> {
    const live = INBOX_PROJECT_FOLLOWS_SLASH_CD && this.options.root ? await this.options.root().catch(() => null) : null
    const first = await this.folderNow()
    const cwd = this.options.cwd ? await this.options.cwd().catch(() => null) : null
    return sessionProjectFolder(this.host, live, first, cwd)
  }

  /** Where the session started, asked once (the first answer stands; a later /cd, host directory change or worktree move moves `$.session.root()`). */
  private async folderNow(): Promise<string | null> {
    this.folder ??= (async () => {
      if (!this.options.root) return this.options.cwd ? await this.options.cwd().catch(() => null) : null
      return (await this.options.root().catch(() => null)) ?? (this.options.cwd ? await this.options.cwd().catch(() => null) : null)
    })()
    return this.folder
  }

  /** What this process loaded (plugin and engine), asked once and remembered: it never changes while the process runs. */
  private async loadedNow(): Promise<{ plugin: LoadedPluginInfo | null; engine: string | null }> {
    this.loaded ??= (async () => ({
      plugin: this.host.loadedPlugin ? await this.host.loadedPlugin().catch(() => null) : null,
      engine: this.host.engineVersion ? await this.host.engineVersion().catch(() => null) : null,
    }))()
    return this.loaded
  }

  /**
   * A main-loop turn started: whatever held this session's input has let go. With `start` (`turnStarts`): a turn of
   * the mod's own (`ours`) delivers each taken reply it names (inbox-taken-wake.ts), once, and is the one after which a
   * reply's slash command runs (inbox-commands.ts).
   */
  onMainTurnStart(start?: { turnId: string; text: string; ours: boolean }): void {
    if (start?.ours) this.slashCommands.turnStarted(start.turnId, start.text)
    this.hold = null
    this.personStopped = false
    if (!start?.ours || !this.options.turnStarts) return
    for (const wake of [...this.taken]) {
      const ran = wake.group.filter((one) => namesReply(start.text, one.command.id))
      // Still submitting: `deliverNext` marks them once the submit answers.
      if (wake.submitting) for (const one of ran) wake.ran.add(one.command.id)
      else void this.settleRan(wake, ran, true)
    }
  }

  /** The person stopped a main turn: a refusal from now until their input waits for it, whatever its reason. */
  async onMainTurnAborted(): Promise<void> {
    this.personStopped = true
    const now = await this.host.now()
    // Their input arrived meanwhile: it lifted the stop, and the hold it cleared stays cleared.
    if (!this.personStopped) return
    const before = this.hold
    this.hold = holdAfterStop(before, now)
    if (this.hold !== before) this.host.debug(`inbox: the person stopped the turn; the reply Claude Code refused (${before?.reason}) waits for their next input`)
  }

  /** Only the person's input lifts it: the Inbox says "Stopped" for this one, never for a hold that retries. */
  private get heldForInput(): boolean {
    return this.hold?.kind === 'input'
  }

  /** Claude Code began installing a compaction (`session.compact`). */
  async onCompactStart(): Promise<void> {
    const now = await this.host.now()
    if (!this.compacting(now)) this.compactingSince = now
  }

  private compacting(now: number): boolean {
    return this.compactingSince !== null && now - this.compactingSince <= COMPACTING_MAX_MS
  }

  /** The compaction is installed: a wake it refused goes again now. */
  async onCompactEnd(): Promise<void> {
    const now = await this.host.now()
    this.compactingSince = null
    this.compactEndedAt = now
    const before = this.hold
    this.hold = holdAfterCompaction(this.hold, now)
    if (this.hold?.kind === 'retry' && this.hold !== before) this.host.debug(`inbox: a compaction ended; the reply Claude Code refused (${this.hold.reason}) is tried again now`)
  }

  /**
   * Says the replies are in the running turn, not read yet; asked again every tick until it is answered. An app that
   * cannot keep that (older, here or on the thread's computer) is told Delivered now, or they could be taken back and
   * still be read.
   */
  private sayInTurn(entry: InTurn): void {
    if (entry.told || entry.marked || entry.stepped) return
    entry.told = true
    entry.asking = this.askInTurn(entry)
  }

  private async askInTurn(entry: InTurn): Promise<void> {
    const pid = (await this.options.hostPid?.().catch(() => null)) ?? undefined
    const answers = await Promise.all(entry.ids.map((id) => this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: INBOX_BRIDGE_INTO_TURN_EVENT, id, pid })))
    const unanswered = (answer: HttpResult | null) => !answer || answer.status === 401 || answer.status >= 500
    if (answers.some((answer) => !unanswered(answer) && (!answer!.ok || answer!.text.includes('"handed":false')))) {
      if (!entry.stepped) await this.markRead(entry)
    } else if (answers.some(unanswered)) entry.told = false
  }

  /** The replies of a Send now are read, or cannot be said to wait: Delivered, once. */
  private async markRead(entry: InTurn): Promise<void> {
    if (entry.marked) return
    entry.marked = true
    await this.markDelivered(entry.ids)
  }

  /** A main-loop model request of `turnId` is going out: the replies put into that turn are in it. */
  onMainStep(turnId: string): void {
    for (const entry of this.sentNow) {
      if ((entry.turnId ?? turnId) !== turnId || entry.stepped) continue
      entry.stepped = true
      entry.turnId = turnId
      void this.markRead(entry)
    }
  }

  /**
   * A main-loop turn ended. A reply Send now put into it that no request
   * carried (the turn was making its last request when the row landed) has
   * not been read: a short turn of its own points Claude at it. The person's
   * slash command its turn announced runs now, unless the turn was stopped.
   */
  onMainTurnComplete(turnId: string, aborted: boolean): void {
    const ended = this.sentNow.filter((entry) => entry.turnId === turnId)
    this.sentNow = this.sentNow.filter((entry) => entry.turnId !== turnId)
    if (this.disposed) return
    for (const entry of ended) if (!entry.stepped) this.followUp(entry.command, entry.ids, entry)
    this.slashCommands.turnEnded(turnId, aborted)
  }

  /**
   * The person's words into the running turn, after the note that goes with them. The engine keeps them until the
   * turn's next step, or for a turn of their own when it ends first. Refused (Esc, a limit): none of them went in,
   * and the note alone asks nothing, so the reply waits again and goes in whole.
   */
  private enter(words: string, group: readonly InboxReplyCommand[]): void {
    const ids = group.map((one) => one.id)
    const entry: InTurn = { ids, stepped: false }
    this.entering.add(entry)
    this.sayInTurn(entry)
    void this.keepInTurn(ids, words).then(() => this.host.submitPersonsWords!(words)).then(
      async () => {
        entry.stepped = true
        this.entering.delete(entry)
        await this.markRead(entry)
      },
      async (error: unknown) => {
        entry.stepped = true
        this.entering.delete(entry)
        // Its give-back comes after the report it takes back.
        await entry.asking
        if (entry.marked) for (const id of ids) this.refusedAfterDelivered.add(id)
        this.host.debug(`inbox: ${ids.join(', ')} did not enter the running turn (${error instanceof Error ? error.message : String(error)}); it waits for idle`)
        if (!(error instanceof PromptDropped)) this.personsWordsOk = false
        for (const one of group) {
          this.settled.delete(one.id)
          this.noSteer.add(one.id)
          await this.release(one.id)
          this.pending.set(one.id, one)
          if (one === group[0] || one.now) void this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'send_now_failed', id: one.id })
        }
        // Its delivery is over, and the next one may be long off. One under way now gives back as it ends.
        if (this.delivering) return
        this.delivering = true
        await this.deliveryEnded(++this.deliveryRun)
      },
    )
  }

  /**
   * For the process that resumes this session if this one is killed first (`leftBehind`): who holds the reply, and the
   * person's words when they went apart from its note. Claude Code saves neither before the turn's next step.
   */
  private async keepInTurn(ids: readonly string[], words = ''): Promise<void> {
    const pid = (await this.options.hostPid?.().catch(() => null)) ?? null
    if (pid === null) return
    for (const id of ids) await this.host.writeFile(`${this.claimDir(id)}/in_turn`, `${pid}\n${words}`).catch(() => undefined)
  }

  /**
   * This link ends (the session closed, `/clear`) with replies in the conversation that no request carried: they wait
   * for the session again, and the process that resumes it looks (`leftBehind`).
   */
  private async leaveUnread(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      await this.host.writeFile(`${this.claimDir(id)}/in_turn`, `${LEFT_UNREAD}\n`).catch(() => undefined)
      await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'send_now_failed', id })
    }
  }

  /**
   * A Send now whose process was killed, or ended, before Claude read it. The conversation has it whole: Claude is
   * pointed at it. It does not on two looks, and that process is gone: the reply waits here again and goes in whole.
   * False when either can't be told (the conversation can't be read twice in a row, too): the person decides then.
   */
  private async leftBehind(id: string, entry: { command: InboxReplyCommand; missingSince?: number; unreadable?: true }, inTurn: string, now: number): Promise<boolean> {
    const read = async () => [...(await this.host.requestTexts!()), ...(await this.host.messages()).filter((row) => row.role === 'user').map((row) => row.text)]
    const rows = this.host.requestTexts ? await within(this.host, INBOX_CONVERSATION_TIMEOUT_MS, read()).catch(() => null) : null
    if (!rows) {
      if (entry.unreadable) return false
      entry.unreadable = true
      return true
    }
    entry.unreadable = undefined
    const dir = this.claimDir(id)
    const [, pid = '', words] = /^(\d+)\n([\s\S]*)$/.exec(inTurn) ?? []
    // Another process has it, or one ended half way through taking it: not waited for after a minute.
    const waitOn = (): boolean => now - (entry.missingSince ??= now) < INBOX_UNDELIVERED_AFTER_MS
    const takeOver = async (mine = '') => (await this.script(inboxTakeOverArgv(dir, pid, mine)).catch(() => null))?.exitCode ?? null
    if (rows.some((text) => namesReply(text, id) && !text.includes(INBOX_OWN_WORDS_NOTE_LEAD))) {
      const mine = (await this.options.hostPid?.().catch(() => null)) ?? null
      await this.host.writeFile(`${dir}/alive`, String(now)).catch(() => undefined)
      if (mine !== null && (await takeOver(String(mine))) === INBOX_CLAIM_EXIT.lost && waitOn()) return true
      this.elsewhere.delete(id)
      this.settled.add(id)
      this.held.add(id)
      // A command went into that turn as words only, and the process that would have said so is gone.
      if (entry.command.slash) this.missedCommand(id, entry.command.slash.name)
      this.followUp(entry.command, [id])
      return true
    }
    if (!pid || (words && rows.some((text) => text.trim() === words.trim()))) return false
    if (!(await this.goneFrom(dir, Number.POSITIVE_INFINITY))) return false
    entry.missingSince ??= now
    if (now - entry.missingSince < INBOX_LOOK_AGAIN_MS) return true
    // It waits again there first, asked every tick until it answers: a T3 thread is never listed what it was handed and
    // nobody claims, so a claim given up before that would lose the reply.
    if (!answered(await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'send_now_failed', id }))) return true
    const given = await takeOver()
    if (given === INBOX_CLAIM_EXIT.lost) return waitOn()
    if (given !== INBOX_CLAIM_EXIT.won) return false
    this.nothingWentIn = true
    this.host.debug(`inbox: ${id} was in the turn of a Claude Code process that is gone, and is not in the conversation; it goes in again`)
    this.elsewhere.delete(id)
    this.noSteer.add(id)
    this.pending.set(id, entry.command)
    return true
  }

  /** Whether nobody has the reply of `dir` in a turn any more: its process left it unread, or is gone. False when that can't be told. */
  private async goneFrom(dir: string, quietMs: number): Promise<boolean> {
    const pid = /^(\d+)\n/.exec(await this.host.readFile(`${dir}/in_turn`).catch(() => ''))?.[1]
    if (!pid || pid === LEFT_UNREAD) return !!pid
    if (quietMs < HOLDER_QUIET_MS) return false
    const alive = await this.script(aliveArgv(pid)).catch(() => null)
    return !!alive && alive.exitCode !== 0
  }

  private async takesPersonsWords(): Promise<boolean> {
    if (this.personsWordsOk === null) this.personsWordsOk = !!this.host.submitPersonsWords && ((await this.host.joinsTurnAvailable?.().catch(() => false)) ?? false)
    return this.personsWordsOk
  }

  /**
   * One short turn pointing Claude at a reply that went into the conversation but no request carried. Refused (Esc, a
   * limit): it is read with the next request, whoever's turn that is, and Delivered then.
   */
  private followUp(command: InboxReplyCommand, ids: readonly string[], entry: InTurn = { ids, stepped: false }): void {
    this.host.debug(`inbox: ${command.id} landed as the turn ended; pointing Claude at it`)
    const waiting = Object.assign(entry, { command, turnId: null })
    this.sentNow.push(waiting)
    void this.host.submit(inboxSentNowFollowUpText(command)).then(
      () => {
        entry.stepped = true
        this.sentNow = this.sentNow.filter((one) => one !== waiting)
        return this.markRead(entry)
      },
      () => undefined,
    )
  }

  /**
   * Whether this process polls and delivers: it holds the session's inbox
   * lease unless another live process does and the person touched that one
   * at least as recently.
   */
  private async holdLease(now: number): Promise<boolean> {
    this.leaseCheckedAt = now
    const lease = parseLease(await this.host.readFile(this.leasePath).catch(() => ''))
    const foreign = !!lease?.owner && lease.owner !== this.options.instanceId && Math.abs(now - lease.at) < INBOX_LEASE_STALE_MS
    if (foreign && lease && lease.touchedAt >= this.touchedAt) {
      if (this.leader) {
        // Stands down: from the next tick it neither polls nor delivers (the lease holder does), and says so once.
        this.host.debug('inbox: another Claude Code process on this session delivers replies now')
        void this.breadcrumbs.write('lease_lost', { session: this.agent.session, holder: lease.owner ?? '', me: this.options.instanceId })
        this.failing.clear()
      }
      this.leader = false
      return false
    }
    await this.host
      .writeFile(this.leasePath, JSON.stringify({ owner: this.options.instanceId, at: now, touchedAt: this.touchedAt }))
      .catch(() => undefined)
    this.leader = true
    return true
  }

  get wantsSteps(): boolean {
    return this.stepsWanted && this.leader && !this.disposed
  }

  // Words gather into one step and go at the tick; anything else goes at once.
  step(event: InboxBridgeStep): void {
    if (!this.wantsSteps) {
      this.stepQueue = []
      return
    }
    const last = this.stepQueue[this.stepQueue.length - 1]
    if (event.kind === 'words' && last?.kind === 'words' && last.as === event.as) last.text += event.text
    else this.stepQueue.push(event.kind === 'words' ? { ...event } : event)
    if (event.kind !== 'words') void this.sendSteps()
  }

  private async sendSteps(): Promise<void> {
    if (!this.wantsSteps) this.stepQueue = []
    if (this.stepSending || this.stepQueue.length === 0) return
    this.stepSending = true
    const events = this.stepQueue
    this.stepQueue = []
    let taken = false
    try {
      const sent = await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: INBOX_BRIDGE_STEPS_EVENT, events })
      taken = !!sent && sent.status === 200
    } finally {
      this.stepSending = false
      // Kept in order for the next tick: a restarting Inbox must not lose a turn's end.
      if (!taken) this.stepQueue = [...events, ...this.stepQueue]
    }
    if (taken && this.stepQueue.some((event) => event.kind !== 'words')) void this.sendSteps()
  }

  /** The turn's last words: the Inbox posts them in the thread whose item began the turn, if nothing was said there. */
  turnWords(text: string): void {
    if (!this.leader || this.disposed || !text.trim()) return
    void this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: INBOX_BRIDGE_WORDS_EVENT, text }).catch(() => undefined)
  }

  /** The session is a coordinator's chat, as the last poll answer said. */
  private messagesWanted = false

  /**
   * Another session's message is about to enter this one: whether the Inbox took it into the coordinator's own inbox.
   * False on anything else, so the message goes in.
   */
  async keepMessage(text: string): Promise<boolean> {
    if (!this.messagesWanted || this.disposed) return false
    const answer = await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: INBOX_BRIDGE_MESSAGE_EVENT, text })
    if (answer?.status !== 200) return false
    try {
      return (JSON.parse(answer.text) as { kept?: unknown }).kept === true
    } catch {
      return false
    }
  }

  private async bridge(path: string, body: Record<string, unknown>, timeoutMs?: number): Promise<HttpResult | null> {
    const registry = await this.registry()
    if (!registry) return null
    return this.host
      .fetch(`http://127.0.0.1:${registry.port}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${registry.token}` },
        body: JSON.stringify({ session: this.agent.session, host: this.agent.host, ...body }),
        ...(timeoutMs ? { timeoutMs } : {}),
      })
      .catch(() => null)
  }

  /** The name this poll sends: the host's word, or the last one when it cannot tell. Null: a link with no name source. */
  private async labelNow(): Promise<string | null> {
    if (!this.options.label) return null
    try {
      this.lastLabel = await this.options.label()
    } catch {
      // Not known now: the last word stands.
    }
    return this.lastLabel
  }

  /** The ids of `continues` the host handed over to this session (`InboxLinkOptions.handedOver`); none on a throw. */
  private handedOverOf(continues: readonly string[]): string[] {
    if (!this.options.handedOver || continues.length === 0) return []
    try {
      const ids = this.options.handedOver()
      return continues.filter((id) => ids.includes(id))
    } catch {
      return []
    }
  }

  /**
   * The replies and messages the Inbox has for this session now (waitMs 0),
   * or null when it did not answer. The poll says where the session works and
   * whether a turn runs, for New message's live sessions (step 8).
   */
  private async pendingNow(waitMs: number): Promise<InboxReplyCommand[] | null> {
    // The project folder, never the shell's cwd: New message files where this session's own sends do.
    const project = await this.projectFolder()
    const loaded = await this.loadedNow()
    const folder = await this.folderNow()
    const label = await this.labelNow()
    const title = this.options.title ? await Promise.resolve().then(this.options.title).catch(() => '') : null
    // The poll just before a delivery (waitMs 0) answers from what is known: no look over the transcripts there.
    const continues = this.options.continues ? await this.options.continues({ cached: waitMs <= 1 }).catch(() => [] as readonly string[]) : []
    if (continues.length > 0) this.lastContinues = [...continues]
    const handedOver = this.handedOverOf(continues)
    const model = this.options.model ? await this.options.model().catch(() => null) : null
    const effort = this.options.effort ? this.options.effort() : null
    const context = this.options.contextPercent ? await this.options.contextPercent().catch(() => null) : null
    const planLimits = this.options.planLimits ? await this.options.planLimits().catch(() => []) : []
    const place = this.options.place ? await this.options.place().catch(() => null) : null
    const orcaChat = this.options.orcaChat ? await this.options.orcaChat().catch(() => null) : null
    if (this.startedAt && !this.firstStartedAt && this.options.firstStart) {
      const started = this.startedAt
      this.firstStartedAt = await this.options.firstStart(started).catch(() => started)
    }
    const response = await this.bridge(INBOX_BRIDGE_POLL_PATH, {
      waitMs,
      wake_id: this.options.instanceId,
      // The session this conversation was branched from: the Inbox hands this one what waits for it once it is gone.
      ...(continues.length > 0 ? { [INBOX_CONTINUES_POLL_FIELD]: [...continues] } : {}),
      // Of those, the ones Claude Code handed over to it: the Inbox hands it their items even while the old id polls.
      ...(handedOver.length > 0 ? { [INBOX_HANDED_OVER_POLL_FIELD]: handedOver } : {}),
      // Where it lives: a hint the Inbox checks against Rex or Herdr before it shows a pane or closes one.
      ...(place ? { [INBOX_PLACE_POLL_FIELD]: place } : {}),
      // The Orca chat it is: the Inbox wakes that chat through Orca while this session sleeps.
      ...(orcaChat ? { [INBOX_ORCA_CHAT_POLL_FIELD]: orcaChat } : {}),
      // Its wakes' words carry the "rules changed" paragraph (inboxWakeText).
      [INBOX_RULES_CHANGED_POLL_FIELD]: true,
      ...(project ? { project_path: project } : {}),
      // The session's title (additive): the To picker's name for it; empty clears it.
      ...(label === null ? {} : { label }),
      ...(title === null ? {} : { [INBOX_TITLE_POLL_FIELD]: title }),
      ...(model === null ? {} : { [INBOX_MODEL_POLL_FIELD]: model }),
      ...(effort === null ? {} : { [INBOX_EFFORT_POLL_FIELD]: effort }),
      ...(context === null ? {} : { [INBOX_CONTEXT_POLL_FIELD]: context }),
      // When its context last started fresh: a coordinator is given its rules again after it (inbox-rules-told.ts).
      ...(this.options.contextSince?.() ? { [INBOX_CONTEXT_SINCE_POLL_FIELD]: this.options.contextSince() } : {}),
      ...(planLimits.length > 0 ? { [INBOX_PLAN_LIMITS_POLL_FIELD]: planLimits } : {}),
      ...(this.startedAt ? { started_at: this.startedAt } : {}),
      ...(this.firstStartedAt ? { [INBOX_FIRST_STARTED_POLL_FIELD]: this.firstStartedAt } : {}),
      ...(this.busy === null ? {} : { busy: this.busy, idle_since: this.idleSince }),
      // Send now: this engine can put a reply into a running turn (`$.session.append`).
      ...((await this.sendNowNow()) ? { [INBOX_SEND_NOW_POLL_FIELD]: true } : {}),
      // Claude Code refused a reply and holds them all until the person types there: the window says "Stopped".
      ...(this.heldForInput ? { [INBOX_HELD_POLL_FIELD]: true } : {}),
      // The reply it is to deliver next keeps failing before it is claimed (inbox-handover-watch.ts): said, with why.
      // Or a reply handed to Claude Code that has not landed after a minute of idle (`watchHandover`).
      ...this.undeliverableField(),
      [INBOX_OFF_POLL_FIELD]: this.inboxOff,
      // A prompt up in its terminal (the kind only): said again on every poll while it lasts.
      ...inboxBlockedField(this.lastBlocked, this.blockedAt ?? undefined),
      [INBOX_STEER_POLLS_POLL_FIELD]: true,
      ...(this.host.tellSubagent && this.host.stopSubagent && (await this.engineWrites()) ? { [INBOX_SUBAGENTS_DO_FIELD]: true } : {}),
      // Tags (approval "inbox-tag-agents"): this connection words a reply it was tagged in truthfully.
      [INBOX_TAGS_POLL_FIELD]: true,
      // What this process loaded (additive): the Inbox says when a restart would load a newer plugin.
      ...(loaded.plugin ? { plugin: loaded.plugin } : {}),
      ...(loaded.engine ? { engine: loaded.engine } : {}),
      ...(folder ? { session_folder: folder } : {}),
      // Ask AI: a question for this session can run here, and `ask_waits` will be read.
      ...(this.options.turns ? { [INBOX_ASK_POLL_FIELD]: true } : {}),
      // Auto reload: this connection reloads Plannotator itself when the answer says a reload loads a newer one.
      ...(this.options.reload ? { [INBOX_AUTO_RELOAD_POLL_FIELD]: true } : {}),
    })
    this.stepsWanted = !!response && response.status === 200 && parseInboxStepsWanted(response.text)
    if (!response || response.status !== 200) return null
    this.messagesWanted = parseInboxMessagesWanted(response.text)
    const told = parseInboxSubagentsWanted(response.text)
    this.subagents.wanted(parseInboxSubagentsWanted(response.text, INBOX_SUBAGENTS_SEEN_FIELD) ?? told, told !== null)
    this.subagents.order(parseInboxSubagentOrders(response.text))
    if (parseInboxAskWaits(response.text)) void this.startAskClient()
    if (this.options.reload) {
      this.options.reload.setOffer(parseInboxReloadOffer(response.text))
      void this.options.reload.notePolled().catch(() => undefined)
    }
    return parseInboxBridgeCommands(response.text)
  }

  /**
   * A question from Ask AI waits on this session: the same client as a review
   * server's "Ask this session", on the Inbox's own bridge for the session. It
   * runs in the lease holder, the only process that polls, and stays while its
   * process has a question running, so a lease move does not strand the answer.
   */
  private async startAskClient(): Promise<void> {
    const { turns } = this.options
    if (!turns) return
    const registry = await this.registry()
    // After the read: two polls can answer together, and the lease or the session can move.
    if (!registry || this.askClient || this.disposed || !this.leader) return
    const client = createBridge({
      host: this.host,
      baseUrl: `${bridgeBaseUrl(registry.port)}${inboxAskBridgeBase(this.agent.session)}`,
      token: registry.token,
      turns,
      isLive: () => !this.disposed && (this.leader || turns.askInFlight),
    })
    this.askClient = client
    this.host.debug('inbox: a question waits on this session; Ask AI client started')
    void client.run().then(async (end) => {
      this.host.debug(`inbox: Ask AI client stopped (${end.reason})`)
      // This process let go: the next question makes a new bridge, and the Inbox
      // tells the lease holder. Never when another client polls this bridge now.
      if (end.reason === 'ended' && end.connected && !end.superseded) await client.leave()
      if (this.askClient === client) this.askClient = null
    })
  }

  /** A turn started or ended: the Ask AI client says so now, not at its next poll. */
  pushAskStatus(): void {
    this.askClient?.pushStatus()
  }

  private async poll(): Promise<void> {
    this.polling = true
    let arrived = false
    try {
      const commands = await this.pendingNow(INBOX_POLL_WAIT_MS)
      if (this.disposed) return
      if (commands === null) {
        // No registry, a stopped Inbox, an older one without the route, a
        // rotated token: wait and try again, longer each time, never for good.
        this.backoffMs = this.backoffMs ? Math.min(this.backoffMs * 2, INBOX_RETRY_MS.max) : INBOX_RETRY_MS.first
        this.retryAt = (await this.host.now()) + this.backoffMs
        return
      }
      this.backoffMs = 0
      this.retryAt = 0
      // What the Inbox stopped handing out is done with here: handed out again (the reply moved back), it is new.
      const handedOut = new Set(commands.map((command) => command.id))
      // Not a taken reply: another session can stand in for this one a while, and only its claim says it is done with here.
      const taken = new Set(this.taken.flatMap((wake) => wake.group.map((one) => one.command.id)))
      for (const id of this.settled) if (!handedOut.has(id) && !taken.has(id)) this.settled.delete(id)
      // Still handed out with its claim gone: the Inbox sent it again (Try again) or moved it back, and that can come
      // while a poll is held, so no answer without it cleared it first. It is new here. (This process wins its own
      // claim again, so a claim that still stands keeps it settled.)
      for (const id of [...this.settled]) if (!(await this.host.exists(this.claimDir(id)))) this.settled.delete(id)
      // A taken reply whose claim the Inbox removed (Try again, moved back) is not waited for here; one whose claim was
      // never seen on disk, once it is no longer handed out.
      for (const wake of [...this.taken]) {
        if (wake.submitting) continue
        const kept = wake.group.filter(({ command: { id } }) => (wake.claimed ? this.settled.has(id) : handedOut.has(id)))
        for (const one of wake.group) if (!kept.includes(one) && !this.settled.has(one.command.id)) this.held.delete(one.command.id)
        for (const one of wake.group) {
          const { id, slash } = one.command
          if (!kept.includes(one)) {
            this.slashCommands.forget(id)
            this.slashOutcomes.delete(id)
            // Still waited for, but left out of this answer, so it may be another session's by now: a late turn runs nothing here.
          } else if (slash && !handedOut.has(id)) this.missedCommand(id, slash.name)
        }
        this.keepTaken(wake, kept)
      }
      for (const command of commands) {
        if (this.settled.has(command.id) || this.elsewhere.has(command.id)) continue
        // Handed to Claude Code and not answered yet: never submitted again, even if a poll left it out meanwhile.
        if (this.stuckHandovers.has(command.id) || this.held.has(command.id)) continue
        const known = this.pending.get(command.id)
        // A later poll carries `now` once the person pressed Send now: the newest command wins.
        if (known && known.now === command.now) continue
        // The session this link polls as (#4208: which of a conversation's ids was handed it).
        this.host.debug(`inbox: ${command.type} ${command.id} for this session (${this.agent.session})${command.now ? ' (send now)' : ''}`)
        this.pending.set(command.id, command)
        arrived = true
      }
    } finally {
      this.polling = false
    }
    // A new reply (or Send now on a waiting one): handed over now when it may go, not at the next tick.
    if (arrived) this.startDelivery()
  }

  private undeliverableField(): { [INBOX_UNDELIVERABLE_POLL_FIELD]?: InboxUndeliverable } {
    const failing = this.failing.current()
    // One per poll, for the Inbox's log. The window reads every reply that never ran from its claim (`no_turn`).
    const noTurn = this.taken.find((one) => one.flagged)
    if (noTurn) return { [INBOX_UNDELIVERABLE_POLL_FIELD]: { id: noTurn.group.at(-1)!.command.id, reason: 'taken_no_turn', since: noTurn.since } }
    if (failing) return { [INBOX_UNDELIVERABLE_POLL_FIELD]: failing }
    const stuck = this.stuckHandovers.entries().next().value as [string, number] | undefined
    return stuck ? { [INBOX_UNDELIVERABLE_POLL_FIELD]: { id: stuck[0], reason: 'handover_unsettled', since: stuck[1] } } : {}
  }

  private settle(id: string): void {
    this.refusedAfterDelivered.delete(id)
    this.pending.delete(id)
    this.settled.add(id)
    this.held.delete(id)
  }

  /**
   * Whether a Send now reply could go in right now: the engine can, and the
   * session is idle or runs a turn it may go into (not while this session's
   * own Ask question holds it, running or queued). What the poll and the
   * state events say, so the window offers Send now, and reads a pressed one
   * as "Sending now", only then.
   */
  private async sendNowNow(): Promise<boolean> {
    if (!(await this.canAppend())) return false
    return this.steerableTurn() !== null || !this.options.isBusy()
  }

  /** Whether Send now can work here: the engine has `$.session.append`, it never refused a row, and the session tells its turns apart. */
  private async canAppend(): Promise<boolean> {
    return !!this.host.appendUserRow && !!this.options.steerableTurn && !this.steerRefused && this.engineWrites()
  }

  /** Whether the engine has the calls that write into a conversation by themselves (`$.session.append`, `$.session.send`). */
  private async engineWrites(): Promise<boolean> {
    if (this.appendOk === null) this.appendOk = (await this.host.sessionAppendAvailable?.().catch(() => false)) ?? false
    return this.appendOk
  }

  /**
   * Deliver the oldest waiting reply as a turn, once; `urgent` (the person
   * pressed Send now, the session not idle for two ticks yet): at once, into
   * the running turn while one runs (`appendUserRow`), else as a turn.
   */
  private async deliverNext(urgent = false): Promise<void> {
    if (this.taken.length > 0) await this.takeAlong()
    const waiting = [...this.pending.values()].find((command) => !this.goesDirect(command))
    if (!waiting) return
    // Still waiting? An agent may have read it through the tool meanwhile, or
    // another process delivered it.
    const fresh = await this.pendingNow(0)
    const kept = this.refusedAfterDelivered.has(waiting.id) ? waiting : undefined
    if (fresh === null && !kept) return this.notDelivering(waiting.id, 'fresh_null', 'the Inbox did not say whether it still waits')
    // The same reply as this poll words it: a reply that waited through a turn says what the thread holds now.
    // What the Inbox says now is what goes in: a reply can have moved here since it was first handed out.
    const command = fresh?.find((candidate) => candidate.id === waiting.id) ?? kept
    if (!command) {
      // Not settled: nothing went in here, so if the reply moves back before the next poll, it goes in.
      this.pending.delete(waiting.id)
      this.held.delete(waiting.id)
      return this.notDelivering(waiting.id, 'not_listed', 'the Inbox no longer has it waiting here')
    }
    if (this.disposed) return this.notDelivering(command.id, 'disposed', 'this link was disposed')
    if (!(await this.holdLease(await this.host.now()))) return this.notDelivering(command.id, 'lease_lost', 'another process on this session holds the lease')
    const dir = this.claimDir(command.id)
    let refused = ''
    const claim = await this.script(inboxClaimArgv(dir, this.options.instanceId)).catch((error: unknown) => {
      // The engine's own words (a guard's refusal, a timeout), never the reply's: kept for the breadcrumb.
      refused = error instanceof Error ? error.message : String(error)
      return null
    })
    if (claim?.exitCode === INBOX_CLAIM_EXIT.lost) {
      this.failing.clear(command.id)
      if (this.options.turnStarts && (await this.adopt(command))) return
      this.pending.delete(command.id)
      this.elsewhere.set(command.id, { command, since: await this.host.now() })
      return this.notDelivering(command.id, 'claim_lost', 'another process claimed it')
    }
    if (claim?.exitCode !== INBOX_CLAIM_EXIT.won) {
      const detail = claim ? `exit ${claim.exitCode}${claim.stderr ? `: ${claim.stderr.trim().slice(0, 120)}` : ''}` : `no answer${refused ? `: ${refused.slice(0, 160)}` : ''}`
      return this.notDelivering(command.id, 'claim_failed', `the claim failed (${detail})`)
    }
    this.failing.clear(command.id)
    this.submitting = command.id
    this.held.add(command.id)
    await this.host.writeFile(`${dir}/alive`, String(await this.host.now())).catch(() => undefined)
    // Its claim seen on disk: one gone later was removed by the Inbox (Try again), so a taken wake is not waited for.
    const claimed = this.options.turnStarts ? await this.host.exists(dir) : false
    // A slash command needs a turn of its own (inbox-commands.ts): it runs when that turn ends.
    const slashOf = await this.slashCommands.forDelivery()
    const slash = slashOf(command)
    // The ones waiting after it in its thread go in with it, as one turn, each under its own claim.
    const together = inboxTogether((fresh ?? []).filter((one) => !this.goesDirect(one)), command, urgent).slice(1)
    const own = slash ? 0 : together.findIndex((one) => slashOf(one) !== null)
    const group = [command, ...(await this.claimTogether(own < 0 ? together : together.slice(0, own)))]
    const also = group.slice(1)
    const ids = group.map((one) => one.id)
    const before = this.options.turnStarts ? await this.rowsNaming(ids) : null
    // A launched session's first wake: the reminder rides in the turn's own words (no hook adds it here).
    const reminder = command.launched ? await this.launchReminderOf() : null
    const owed = this.options.owedSentence?.() ?? null
    const text = inboxWakeTogetherText(slash ? [commandStartsWake(command, slash)] : group)
    const words = reminder ? `${text}\n\n${reminder.text}` : text
    const wake = owed ? `${owed.text}\n\n${words}` : words
    // The engine puts all such words before all notes: with an earlier Send now still unread, this one goes in whole, so
    // no note stands by another reply's words and none overtakes it.
    const alone = this.entering.size === 0 && !this.sentNow.some((entry) => !entry.stepped)
    const parts = urgent && alone && (await this.takesPersonsWords()) ? inboxOwnWordsParts(group) : null
    // Decided HERE, after every await above: the turn may have ended (or one started) meanwhile. Into the
    // running turn only when the person asked, one runs that may take it, and the engine can; else as a
    // turn when idle; else (this session's own Ask question holds it) it waits, its claim given back.
    // A slash command never goes into a running turn: there it would be words, never a command.
    const turn = urgent && !slash && (await this.canAppend()) ? this.steerableTurn() : null
    // As a turn of its own, where the host tells turn starts: delivered once that turn starts (inbox-taken-wake.ts).
    let taken: TakenWake | null = null
    if (!turn && this.options.isBusy()) {
      // Nothing went in: give the claim back, so the process the person works in delivers it (this one
      // may lose the lease while the turn runs, and a claim it kept would leave the reply with nobody).
      this.submitting = null
      // A slash command's Send now waits for idle, not tried again at every tick of the turn.
      if (slash) this.noSteer.add(command.id)
      for (const id of ids) await this.release(id)
      return this.notDelivering(command.id, 'busy_at_claim', 'a turn runs; the claim is given back')
    }
    // What an earlier hand-over of it said (it never ran) is not this one's outcome.
    if (slash) this.slashOutcomes.delete(command.id)
    if (slash) this.slashCommands.hold(command.id, slash)
    // Not a command this session may run: words, and the thread says it did not run.
    else if (this.host.runCommand) for (const one of group) if (one.slash) this.slashOutcomes.set(one.id, { name: one.slash.name, ran: false })
    this.host.debug(`inbox: delivering ${command.type} ${ids.join(', ')}${turn ? ` into the running turn ${turn}` : ''}`)
    // Watched by the tick from here until the engine answers (`watchHandover`).
    const since = await this.host.now()
    this.handover = { id: command.id, also: also.map((one) => one.id), since, seenAt: since, idleMs: 0 }
    // After the engine answered: this hand-over is no longer watched, and `submitting` is cleared only while it is still this one's.
    const answered = (): boolean => {
      if (this.handover?.id === command.id) this.handover = null
      if (this.submitting === command.id) this.submitting = null
      const late = this.stuckHandovers.delete(command.id)
      for (const one of also) this.stuckHandovers.delete(one.id)
      return late
    }
    const first = ids.filter((id) => !this.handedOver.has(id))
    for (const id of first) this.handedOver.add(id)
    // Refused: nothing went in.
    const notHanded = () => first.forEach((id) => this.handedOver.delete(id))
    try {
      if (turn) {
        // Send now while Claude works: a user row in the running turn, read at its next model request.
        try {
          await this.host.appendUserRow!(parts ? [owed?.text, parts.note, reminder?.text].filter(Boolean).join('\n\n') : wake)
        } catch (error) {
          // Refused: nothing entered, so the claim is given back and it is delivered when the session is idle
          // (here or in the process the person moves to), the window reads it as queued again, and Send now
          // is no longer offered here.
          answered()
          notHanded()
          for (const id of ids) {
            await this.release(id)
            this.noSteer.add(id)
          }
          this.steerRefused = true
          for (const one of group) if (one === command || one.now) void this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'send_now_failed', id: one.id })
          this.host.debug(`inbox: ${command.id} could not go into the running turn (${error instanceof Error ? error.message : String(error)}); it waits for idle`)
          return
        }
        // The turn ended (or another began) while the row went in: no request of it will carry the row,
        // so point Claude at it now. Otherwise the turn's next request does, or its end sends the pointer.
        // One pointer for all of them, at the newest.
        const newest = group.at(-1)!
        for (const id of ids) {
          this.pending.delete(id)
          this.settled.add(id)
        }
        if (parts) {
          this.enter(parts.words, group)
        } else if (this.steerableTurn() === turn) {
          this.sentNow.push({ command: newest, ids, turnId: turn, stepped: false })
          this.sayInTurn(this.sentNow.at(-1)!)
          void this.keepInTurn(ids)
        } else {
          void this.keepInTurn(ids)
          this.followUp(newest, ids)
        }
        await this.host
          .appendNotice?.(`Plannotator Inbox: the person's ${group.length > 1 ? `${group.length} messages` : command.type === 'message' ? 'message' : 'reply'} (${command.subject ?? 'a thread'}) went into this turn.`)
          .catch(() => undefined)
      } else {
        if (this.options.turnStarts) {
          taken = { group: group.map((one, i) => ({ command: one, before: before?.[i] ?? (first.includes(one.id) ? 0 : null) })), since, seenAt: since, idleMs: 0, submitting: true, ran: new Set(), flagged: false, claimed }
          this.taken.push(taken)
        }
        // Resolves once Claude is idle and took the turn; the turn itself starts just after (or just before).
        await this.host.submit(wake)
      }
      await reminder?.entered().catch(() => undefined)
      await owed?.entered().catch(() => undefined)
    } catch (error) {
      const late = answered()
      if (late) void this.breadcrumbs.write('handover_answered_late', { id: command.id, outcome: error instanceof PromptDropped ? 'dropped' : 'failed' })
      // Its turn started before the engine answered: it went in, whatever the answer says.
      if (taken?.ran.size) return this.watchTurnOf(taken)
      if (taken) this.dropTaken(taken)
      // No turn went in: nothing runs after it (a dropped reply is delivered again, and decided again then).
      this.slashCommands.forget(command.id)
      for (const id of ids) this.slashOutcomes.delete(id)
      if (error instanceof PromptDropped) {
        notHanded()
        // Claude Code refused the turn: nothing went in, so the claim is given back and the reply stays pending.
        // Held BEFORE the release: input that arrives while it runs must clear the hold, not be overwritten by it.
        const now = Math.max(this.tickAt, since)
        const compaction = this.compacting(now) || (this.compactEndedAt !== null && this.compactEndedAt >= since - COMPACT_DROP_WINDOW_MS)
        const hold = holdAfterDrop(error.reason, { compaction, stopped: this.personStopped }, this.hold, now)
        this.hold = hold
        if (hold.kind === 'retry') {
          this.host.debug(`inbox: ${ids.join(', ')} was not taken (${error.reason}${compaction ? '; a compaction ran' : ''}); tried again in ${Math.round((hold.retryAt - now) / 1000)} s (try ${hold.tries + 1})`)
        } else if (hold.cause === 'gave_up') {
          this.host.debug(`inbox: ${ids.join(', ')} was not taken (${error.reason}) after every retry; it waits for the person's next input`)
          void this.breadcrumbs.write('wake_retry_gave_up', { id: command.id, session: this.agent.session, reason: error.reason })
        } else {
          this.host.debug(`inbox: ${ids.join(', ')} was not taken (${error.reason}); it waits for the person's next input`)
        }
        // Refused after the tick gave up on it: waiting again, as a reply refused on time does.
        if (late) {
          for (const one of group) {
            this.settled.delete(one.id)
            this.pending.set(one.id, one)
          }
        }
        for (const id of ids) await this.release(id)
        return
      }
      for (const id of ids) {
        this.settle(id)
        await this.host.writeFile(`${this.claimDir(id)}/reported`, '1').catch(() => undefined)
      }
      this.host.toast(
        `${group.length > 1 ? `${group.length} messages` : command.type === 'message' ? 'A message' : 'A reply'} in the Plannotator Inbox (${command.subject ?? 'a thread'}) could not be delivered to this session (${error instanceof Error ? error.message : String(error)}). Read it in the Inbox: ${command.url}`,
      )
      return
    }
    if (this.hold?.kind === 'retry') this.hold = null
    // Landed after the tick gave up on it: it went in once, and is recorded as delivered once, as on time.
    if (answered()) void this.breadcrumbs.write('handover_answered_late', { id: command.id, outcome: 'taken' })
    if (taken) return this.watchTurnOf(taken)
    if (!turn) await this.markDelivered(ids)
  }

  /**
   * Claude Code took a wake: what a turn named already is delivered, the rest is watched by the tick until one names it
   * (`watchTaken`), its claims held. Nothing is awaited before `settleRan`, so no turn start falls in between.
   */
  private async watchTurnOf(taken: TakenWake): Promise<void> {
    taken.submitting = false
    for (const { command } of taken.group) {
      this.pending.delete(command.id)
      this.settled.add(command.id)
    }
    await this.settleRan(taken, taken.group.filter((one) => taken.ran.has(one.command.id)), true)
    if (this.disposed) await this.leaveTaken(taken)
  }

  /** A reply for one subagent, handed to it and not to the session; one it could not be handed to goes to the session. */
  private goesDirect(command: InboxReplyCommand): boolean {
    return !!command.subagent && !!this.host.tellSubagent && !this.noDirect.has(command.id)
  }

  private async tellSubagent(id: string, text: string): Promise<void> {
    if (!this.host.tellSubagent) throw new Error('not here')
    await this.host.tellSubagent(id, text)
  }

  /** As `deliverNext`, for a reply one subagent gets: the same list, lease, claim and acknowledgement. */
  private async deliverToSubagent(waiting: InboxReplyCommand): Promise<void> {
    const fresh = await this.pendingNow(0)
    if (fresh === null) return this.notDelivering(waiting.id, 'fresh_null', 'the Inbox did not say whether it still waits')
    const command = fresh.find((candidate) => candidate.id === waiting.id)
    if (!command) {
      this.pending.delete(waiting.id)
      return this.notDelivering(waiting.id, 'not_listed', 'the Inbox no longer has it waiting here')
    }
    const to = command.subagent
    if (!to) {
      this.pending.set(command.id, command)
      return
    }
    if (this.disposed) return this.notDelivering(command.id, 'disposed', 'this link was disposed')
    if (!(await this.holdLease(await this.host.now()))) return this.notDelivering(command.id, 'lease_lost', 'another process on this session holds the lease')
    const dir = this.claimDir(command.id)
    const claim = await this.script(inboxClaimArgv(dir, this.options.instanceId)).catch(() => null)
    if (claim?.exitCode === INBOX_CLAIM_EXIT.lost) {
      this.pending.delete(command.id)
      this.elsewhere.set(command.id, { command, since: await this.host.now() })
      return this.notDelivering(command.id, 'claim_lost', 'another process claimed it')
    }
    if (claim?.exitCode !== INBOX_CLAIM_EXIT.won) return this.notDelivering(command.id, 'claim_failed', 'the claim failed')
    this.held.add(command.id)
    await this.host.writeFile(`${dir}/alive`, String(await this.host.now())).catch(() => undefined)
    try {
      await this.tellSubagent(to.id, inboxSubagentWakeText(command))
    } catch (error) {
      // It went nowhere: the session gets it instead, with whom it is for.
      this.noDirect.add(command.id)
      await this.release(command.id)
      this.host.debug(`inbox: ${command.id} could not go to subagent ${to.id} (${error instanceof Error ? error.message : String(error)}); the session gets it`)
      return
    }
    this.host.debug(`inbox: delivered ${command.type} ${command.id} to subagent ${to.id}`)
    await this.host.writeFile(`${dir}/delivered`, String(await this.host.now())).catch(() => undefined)
    this.settle(command.id)
    this.unacked.add(command.id)
    await this.host.appendUserRow?.(inboxSubagentByPersonText(to, { wrote: inboxWakeCommand(command).body })).catch(() => undefined)
    await this.acknowledge(command.id)
  }

  /**
   * Claim the messages that go in with the one just claimed. One another process took is left to it; one the person
   * took back, or the Inbox moved, since the list was read is given up again: a claim stops a Take back, so the list
   * is asked once more after the claims.
   */
  private async claimTogether(commands: readonly InboxReplyCommand[]): Promise<InboxReplyCommand[]> {
    const free = commands.filter((one) => !this.settled.has(one.id) && !this.elsewhere.has(one.id) && !this.held.has(one.id) && !this.stuckHandovers.has(one.id))
    const won: InboxReplyCommand[] = []
    for (const one of free) {
      const claim = await this.script(inboxClaimArgv(this.claimDir(one.id), this.options.instanceId)).catch(() => null)
      // Never out of order: the ones after one that could not be claimed wait with it.
      if (claim?.exitCode !== INBOX_CLAIM_EXIT.won) break
      this.held.add(one.id)
      await this.host.writeFile(`${this.claimDir(one.id)}/alive`, String(await this.host.now())).catch(() => undefined)
      won.push(one)
    }
    if (won.length === 0) return won
    // Not `0`: that asks to take what is listed, which holds it from Take back, and nothing more is taken here.
    const still = new Map((await this.pendingNow(1))?.map((one) => [one.id, one]) ?? [])
    const kept: InboxReplyCommand[] = []
    for (const one of won) {
      const now = still.get(one.id)
      if (now) kept.push(now)
      else await this.release(one.id)
    }
    return kept
  }

  /**
   * The Orca doorbell (#3869, `isInboxOrcaDoorbell`): the Inbox's mail woke this chat, and the oldest reply waiting
   * here goes into that very turn as its prompt's context, under the same lease, claim, `delivered` and
   * acknowledgement as a wake turn. Null when none waits (the person took it back), the Inbox does not answer, or a
   * delivery is under way here: the doorbell's note then ends the turn, and what waits goes in as any reply does.
   * `entered` says, once, whether the prompt went in; until then no other delivery starts here.
   */
  async takeForDoorbell(): Promise<{ words: string; entered: (ok: boolean) => Promise<void> } | null> {
    if (this.disposed || this.delivering || this.inboxOff || !(await this.ownsSession())) return null
    if (!(await this.host.exists(this.registryPath)) || !(await this.ensureDir()) || this.delivering) return null
    this.delivering = true
    let handed = false
    try {
      const fresh = await this.pendingNow(0)
      const command = fresh?.find((candidate) => !this.settled.has(candidate.id) && !this.elsewhere.has(candidate.id))
      if (!command || this.disposed || !(await this.holdLease(await this.host.now()))) return null
      const dir = this.claimDir(command.id)
      const claim = await this.script(inboxClaimArgv(dir, this.options.instanceId)).catch(() => null)
      if (claim?.exitCode === INBOX_CLAIM_EXIT.lost) {
        this.pending.delete(command.id)
        this.elsewhere.set(command.id, { command, since: await this.host.now() })
        return null
      }
      if (claim?.exitCode !== INBOX_CLAIM_EXIT.won) return null
      this.submitting = command.id
      this.held.add(command.id)
      await this.host.writeFile(`${dir}/alive`, String(await this.host.now())).catch(() => undefined)
      // No launch reminder here: the doorbell is a prompt of its own, and `prompt.submit` gives it the conversation's
      // first-prompt reminder itself (a second copy would be the same words twice).
      const words = inboxWakeText(command)
      this.host.debug(`inbox: delivering ${command.type} ${command.id} into the Orca doorbell's turn`)
      handed = true
      let said = false
      return {
        words,
        entered: async (ok) => {
          if (said) return
          said = true
          this.submitting = null
          try {
            // Not entered: the claim is given back, and it goes in as any reply does.
            if (!ok) return await this.release(command.id)
            await this.host.writeFile(`${dir}/delivered`, String(await this.host.now())).catch(() => undefined)
            this.settle(command.id)
            this.unacked.add(command.id)
            await this.acknowledge(command.id)
          } finally {
            await this.giveBackHold()
            this.delivering = false
          }
        },
      }
    } finally {
      if (!handed) {
        this.nothingWentIn = true
        await this.giveBackHold()
        this.delivering = false
      }
    }
  }

  /** One debug line for a reply not submitted now, at most once a minute per reason. */
  private async notDelivering(id: string, reason: string, why: string): Promise<void> {
    this.nothingWentIn = true
    const now = await this.host.now()
    // The same reply failing before its claim, tick after tick: past the bound the poll says so, and the
    // breadcrumbs have one line with the reason, whatever PLANNOTATOR_MOD_DEBUG says.
    if (reason === 'not_listed') this.failing.clear(id)
    else if (this.failing.note(id, reason, now)) {
      const since = this.failing.current()?.since ?? now
      void this.breadcrumbs.write('not_claimed', { id, session: this.agent.session, reason, for_ms: now - since, why })
    }
    const last = this.notDeliveringLogged.get(reason)
    if (last !== undefined && now - last < NOT_DELIVERING_LOG_EVERY_MS) return
    this.notDeliveringLogged.set(reason, now)
    this.host.debug(`inbox: not delivering ${id}: ${reason} (${why})`)
  }

  /** Give back a claim nothing was submitted under; it stays pending here, for a later claim. */
  private async release(id: string): Promise<void> {
    this.nothingWentIn = true
    this.held.delete(id)
    await this.aliveRefresh
    await this.script(inboxReleaseArgv(this.claimDir(id), this.options.instanceId)).catch(() => null)
  }

  /**
   * Tell the Inbox a reply was delivered (retried every tick until it answers). `began`: the turn that just started is
   * its own, also when the Inbox heard of that turn first.
   */
  private async acknowledge(id: string, began = false): Promise<void> {
    const together = this.wentTogether.get(id)
    const slash = this.slashOutcomes.get(id)
    // With the ids this conversation continues: an item taken for one of them is recorded for it even when the Inbox no
    // longer has this session standing in for it (it restarted, or another session stands in now). An older Inbox ignores it.
    const continues = this.lastContinues.length > 0 ? { [INBOX_CONTINUES_POLL_FIELD]: [...this.lastContinues] } : {}
    const response = await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'delivered', id, ...(began ? { began_turn: true } : {}), ...(together ? { [INBOX_TOGETHER_EVENT_FIELD]: together } : {}), ...(slash ? { slash } : {}), ...(this.host.runCommand ? { commands: true } : {}), ...continues })
    if (!answered(response)) return
    this.wentTogether.delete(id)
    // The command started while this was on its way: said by the next one.
    if (this.slashOutcomes.get(id) !== slash) return
    this.slashOutcomes.delete(id)
    this.unacked.delete(id)
  }

  /**
   * A reply another process claimed: acknowledged on its behalf once it says
   * delivered (its own acknowledgement may have been lost), and reported once,
   * with a toast, when its claimant stopped saying it is alive before it did.
   */
  private async watchElsewhere(id: string, now: number): Promise<void> {
    const entry = this.elsewhere.get(id)
    if (!entry) return
    const dir = this.claimDir(id)
    if (!(await this.host.exists(dir))) {
      // Its claimant gave it back without delivering it (`release`): it is pending here again.
      this.elsewhere.delete(id)
      if (!this.settled.has(id)) this.pending.set(id, entry.command)
      return
    }
    if (await this.host.exists(`${dir}/delivered`)) {
      this.elsewhere.delete(id)
      this.settled.add(id)
      this.unacked.add(id)
      return
    }
    if (await this.host.exists(`${dir}/reported`)) {
      this.elsewhere.delete(id)
      this.settled.add(id)
      return
    }
    const by = () => this.host.readFile(`${dir}/by`).catch(() => '')
    const claimant = await by()
    const inTurn = await this.host.readFile(`${dir}/in_turn`).catch(() => '')
    const alive = Number((await this.host.readFile(`${dir}/alive`).catch(() => '')).trim())
    const last = Number.isFinite(alive) && alive > 0 ? alive : entry.since
    if (!this.leader || (now - last < INBOX_UNDELIVERED_AFTER_MS && !(await this.goneFrom(dir, now - last)))) return
    if ((await this.leftBehind(id, entry, inTurn, now)) || (await by()) !== claimant) return
    this.elsewhere.delete(id)
    this.settled.add(id)
    await this.host.writeFile(`${dir}/reported`, '1').catch(() => undefined)
    this.host.toast(
      `${entry.command.type === 'message' ? 'A message' : 'A reply'} in the Plannotator Inbox (${entry.command.subject ?? 'a thread'}) arrived for this session but was not delivered (the Claude Code process that took it quit). Read it in the Inbox: ${entry.command.url}`,
    )
  }
}
