/**
 * The Plannotator mod: non-blocking plan review, annotate, code review and
 * annotate-last for Claude Code, plus "Ask this session".
 *
 * ON BY DEFAULT (enabled.ts). With `PLANNOTATOR_CLAUDE_MOD=0` (or
 * `{ "claudeCodeMod": false }` in config.json) every hook below passes straight
 * through and nothing is registered or set, so the classic hook and skills
 * run exactly as they do without mods.
 *
 * Loaded from `hooks/hooks.json` ("modules") only where Claude Code runs
 * hooks modules (function hooks, CLI; Claude Code 2.1.287 and later). It names
 * no `tool.run`, which Claude Code before 2.1.326 refuses: from 2.1.329 that
 * event reaches only a hook registered by its name (#3915), and that one hook
 * lives in the companion plugin `plannotator-run` (apps/hook-run), which calls
 * back into this module (openForCompanion). Where no module runs, the same
 * plugin's classic command hooks and the `/plannotator-*` skills behave exactly
 * as before. It runs in every session, interactive or not (what it does in each
 * kind of session: `SESSION_KIND_FEATURES` in enabled.ts), and stands down in
 * Plannotator's own Ask AI children and where it finds no shell for its
 * scripts (shell.ts), leaving those classic paths in place.
 *
 * What it does:
 * - ExitPlanMode (`tool.call`): answers `deny` with "waiting for review" text
 *   at once and starts `plannotator claude-mod-plan` detached. A revision
 *   while the review is open goes into the same tab. The decision arrives
 *   later as a plugin turn (`$.prompt.submit`, origin `plannotator`). On
 *   approval Claude calls ExitPlanMode again; the call whose plan matches the
 *   approved text passes, and `classic.PermissionRequest` allows it with the
 *   reviewer's permission mode. Because modules sit above the settings hooks
 *   in that chain, the plugin's classic PermissionRequest command hook is
 *   never reached for it: no second review. Where an organization's guard
 *   plugin (Claude Code's `cc-plugin-sec-default` on Team/Enterprise
 *   accounts) sends `classic.PermissionRequest` past this mod, the command
 *   hook is reached; it finds the approval the mod recorded for the call in
 *   flight (plan.ts `PLAN_APPROVALS_DIR`) and allows it without a review (#2007).
 *   With plan review off (`PLANNOTATOR_PLAN_REVIEW=0` / `{ "planReview": false }`),
 *   the two ExitPlanMode hooks call next and Claude Code shows its own dialog.
 * - `/plannotator-review`, `/plannotator-annotate`, `/plannotator-last`
 *   (`command.run`): the user's skills keep their names; the mod answers the
 *   command itself, starting the CLI detached with the same arguments, and
 *   returns the "Opened …" line. It registers a name only where no skill holds it.
 * - `/plannotator-inbox` (`command.run`, the same rule): runs
 *   `plannotator inbox --open` (the Inbox opens in the browser, started
 *   detached when stopped) and answers with its address.
 * - The `plannotator` tool (`$.tool.register`, tool.ts): when Claude itself is
 *   asked to open something in Plannotator it calls this tool instead of the
 *   CLI; the call goes through the same detached launch and returns at once.
 *   Not registered when the user turned the agent tool off
 *   (`PLANNOTATOR_AGENT_TOOL=0` / `{ "agentTool": false }`, read once with the
 *   mod switch). A main-loop Bash call that runs the CLI in a form the tool
 *   can represent (`plannotator annotate|review|last ...`, take-over.ts) is
 *   answered the same way instead of running, with or without the tool: the
 *   take-over adds nothing to Claude's context, it only changes what a
 *   command Claude already chose to run does. Where Claude Code's guard
 *   refuses that launch until the call is allowed (2.1.326+, early-run.ts),
 *   the call goes on to the session's permission check and opens at `tool.run`.
 * - "Ask this session": each launched server gets a pull-bridge token; the
 *   mod polls it and runs the reviewer's questions as turns (bridge.ts).
 * - The Plannotator Inbox (inbox.ts): where the inbox tool switch allows it
 *   (on by default, `PLANNOTATOR_INBOX_TOOL=0` / `{ "inboxTool": false }`),
 *   the `plannotator_inbox` tool, whose actions are the Inbox's own MCP tools
 *   (read once from its `/mcp`, else the list it last answered with, else the
 *   list bundled with the mod, so the tool is there before the Inbox ever
 *   ran; the first call starts it), and the reply wake: the person's Send in
 *   the Inbox reaches the session that asked as a turn once it is idle. With
 *   the tool, and once the Inbox has run here (`inbox/inbox.json` at session
 *   start), a one-line reminder naming the tool's full name rides the
 *   conversation's first prompt as `prompt.submit` context, unless
 *   `{ "inboxReminder": false }` turns it off; a resumed conversation's first
 *   prompt carries the session's open Inbox threads instead. The reminder
 *   needs no `prompt.context` or `classic.SessionStart` hook (#2243): a guard
 *   plugin seated above the mod skips both, and Claude Code then prints a
 *   "hook was skipped" line every session. After a compaction the plugin's
 *   `SessionStart` `compact` command hook (hooks.json) prints the reminder
 *   again from `PLANNOTATOR_INBOX_REMINDER`, which session.start sets and each
 *   `session.compact` sets again with the session's open Inbox threads.
 * - The session's name for the Inbox's To picker: a session named with
 *   `/rename` shows it, an unnamed one reads as it always did (owner's decision
 *   on #2450, 2026-11-01). No classic hook: `session_title`, the only input that
 *   carries a title, costs a "hook was skipped" line under
 *   `cc-plugin-sec-default` (#2243). `command.run` on `/rename` and `/clear` keeps
 *   the name in `$.store` by session id, and each Inbox poll reads it.
 * - `PLANNOTATOR_SESSION_TAG=claude-code:<session id>` (`t3:<thread id>` in a
 *   T3 Code thread) in the environment every process the session starts
 *   inherits, so a Plannotator server can be matched to the session that
 *   started it. Beside it,
 *   `PLANNOTATOR_SESSION_PROJECT=claude-code:<session id>:<folder>`, the
 *   folder the session files under in the Inbox, so its shell's
 *   `plannotator inbox call` and `plannotator card` land where its
 *   `plannotator_inbox` tool does, whatever folder the shell is in.
 *
 * Every `$` call is in this file (`claude plugin validate` follows `$`); the
 * logic lives behind `Host` in controller.ts.
 */

import { stepTap, stepThrough, type StepSink } from './run-steps'
import { AUTO_RELOAD_ARGS, AUTO_RELOAD_COMMAND, hidesReloadOutput } from './auto-reload'
import { PlannotatorMod } from './controller'
import {
  isPanelSession,
  promptOriginKind,
  sessionKindOf,
  SESSION_KIND_FEATURES,
  t3ThreadOf,
  isT3ThreadOwnTools,
  T3_ENTRYPOINT,
  T3_THREAD_SERVER,
  type SessionKind,
  resolveAgentToolEnabled,
  resolveAutoReloadEnabled,
  resolveClaudeModEnabled,
  resolveInboxReminderCustom,
  resolveInboxReminderEnabled,
  resolveInboxReminderRules,
  inboxAgentWordsOf,
  resolveInboxToolEnabled,
  resolvePlanReviewEnabled,
  isPanelEntrypoint,
  isDesktopCodeTabEntrypoint,
  isDesktopCodeTabSession,
  panelHostOwnsPlanMode,
  planSwitchAction,
  HOST_PLAN_CARD_ENV,
  HOST_PLAN_CARD_MARKER,
} from './enabled'
import { claudeSessionNoteFile, currentRules, reminderRulesWithNote } from './inbox-note-rules'
import { submitOrThrow, type Host, type LoadedPluginInfo } from './host'
import {
  claudeTranscriptPaths,
  conversationResumed,
  requestTextsOf,
  discoverInboxTools,
  engineAtLeast,
  engineHasSessionAppend,
  effortLevelOf,
  PERSONS_WORDS_MIN_ENGINE,
  SESSION_USAGE_MIN_ENGINE,
  inboxFirstPromptContext,
  inboxRegistryPathOf,
  inboxT3Agent,
  type InboxOwnerAnswer,
  inboxReminderEnvValue,
  inboxReminderWithThreads,
  INBOX_SESSION_NAME_COMMANDS,
  pluginVersionOf,
  readReminderSessions,
  readSessionNames,
  readSessionStarts,
  readSessionTitles,
  sessionNamesAfterCommand,
  readSessionThreads,
  STORE_INBOX_REMINDER_SESSIONS,
  STORE_INBOX_SESSION_NAMES,
  STORE_INBOX_SESSION_STARTS,
  STORE_INBOX_SESSION_TITLES,
  TranscriptContinuedIn,
  TranscriptForkedFrom,
  TranscriptTitle,
  type InboxLaunchReminder,
  withReminderSession,
  withSessionStart,
  withSessionTitles,
} from './inbox'
import { inboxAgentTool, inboxOrcaChatFromEnv, inboxOrcaDoorbellContext, inboxPlaceFromEnv, inboxReminderFor, inboxSubagentNote, isInboxOrcaDoorbell, type InboxAgentWords, type InboxSessionPlace, type InboxToolInfo } from './inbox-contract'
import { INBOX_OFF_AGENT_TEXT, INBOX_OFF_NOTICE, INBOX_ON_AGENT_TEXT, INBOX_ON_NOTICE, inboxOffArgument, inboxOffCarriesAcrossClear } from './inbox-contract'
import { inboxOffState } from './inbox-off-state'
import { endInboxSilence, inboxSilent, readInboxStartOff } from './inbox-start-off'
import { inboxMarkOnNow, inboxTurnedOnHere } from './inbox-turned-on'
import { INBOX_DEFAULT_TOOLS } from './inbox-default-tools'
import { COMMANDS, debugAppendArgv, hostPidArgv, INBOX_COMMAND, isModCommand, privateDirArgv, resolveDataDir, waitArgv } from './launch'
import { isAbsolutePath } from './paths'
import { PLAN_TOOL } from './plan'
import { pickShell, useShell, type ModShell } from './shell'
import { disposesOnSessionEnd, healAction, MOD_HEAL_EVERY_MS } from './self-heal'
import { answerAtRun, COMPANION_HEARS_INBOX, guardProbeArgv, isEarlyRunRefusal, isServedAtRun, RUN_EVENT } from './early-run'
import { folderRealPath } from './folder-stat'
import { ASK_QUESTION_TOOL } from './terminal-prompts'
import { answerRememberedPrompt } from './remembered-permission'
import { answerRemovalPrompt, askInboxForLaunch, isEnvOn, launchOfFlagSettings, removalAskKey, RemovalAsks } from './skip-rm-prompts'
import { answerShellCall, SHELL_TOOL, shellTakeOver } from './take-over'
import { markRunLive, newModuleLoadToken, noteTaken, replacedInThisProcess, takenElsewhere, type RunLiveMark, type RunLiveStore } from './run-live'
import { PLANNOTATOR_TOOL_NAME, PLANNOTATOR_TOOL_TAILSCALE_DESCRIPTION, PLANNOTATOR_TOOL_TAILSCALE_INPUT_SCHEMA } from './tool'

// Minimal local types: the engine's declarations are written by `/plugin-types`
// and not vendored here.
type Engine = any
type Next = any
type On = (event: string, ...args: unknown[]) => void

function hexOf(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/** Folders seen there (the data dir and its own folders are not removed while the mod runs). */
const foldersThere = new Set<string>()
/**
 * The cwd for one of the mod's own scripts that needs none of its own: `folder` once it exists, else none (the engine's
 * default, the session's working folder). Never left to that folder when another is known: the agent may have `cd`'d
 * into a worktree that was removed since, and a process cannot start in a folder that is gone.
 */
async function cwdIn($: Engine, folder: string | null): Promise<{ cwd?: string }> {
  if (!folder) return {}
  if (!foldersThere.has(folder)) {
    if (!(await Promise.resolve($.fs.exists(folder)).catch(() => false))) return {}
    foldersThere.add(folder)
  }
  return { cwd: folder }
}

/** Debug lines waiting to be appended; at most this many are kept while an append runs. */
const DEBUG_PENDING_MAX = 500
let debugPending: { at: string; text: string }[] = []
let debugAppending = false
/** Tells this module load's lines apart from another's in the shared log (a reload makes a new one). */
let debugTag: string | null = null
/**
 * The pid of the Claude Code process this module runs in, beside the tag (#4208): the same pid under two tags is a
 * reloaded module, two pids are two processes. Asked of the shell twice, as `knowHostPid` (controller.ts) does: `?`
 * when the answers differ or there is none (Git Bash).
 */
let debugPid: Promise<string> | null = null
function debugPidOf($: Engine, folder: string | null): Promise<string> {
  debugPid ??= (async () => {
    const ask = async () => {
      const result = await $.process.run(hostPidArgv(), { ...(await cwdIn($, folder)), timeoutMs: 5_000 }).catch(() => null)
      const text = result && result.exitCode === 0 ? String(result.stdout).trim() : ''
      return /^\d+$/.test(text) && text !== '1' ? text : null
    }
    const first = await ask()
    return first !== null && first === (await ask()) ? first : '?'
  })()
  return debugPid
}

/** This plugin's name: what `$.prompt.submit` stamps as the origin of our prompts. */
const PLUGIN_NAME = 'plannotator'

/**
 * When this module loaded: the plugin a restart would replace was loaded then.
 * The Inbox compares it with the plugin registry's `lastUpdated`, which is the
 * only sign of an update that kept the version and the folder.
 */
const MODULE_LOADED_AT = Date.now()

/** The plugin this process loaded (plugin.json's version, its folder, the load time), read once. */
let loadedPlugin: Promise<LoadedPluginInfo> | null = null
/** When this conversation's context last started fresh: this process's start, then each compaction or resume (INBOX_CONTEXT_SINCE_POLL_FIELD). */
let contextSince = new Date().toISOString()
// Never null: a mod of this release always reports `plugin`, with `root` or `version` null when it could not
// read them, so a poll without the field only ever means an older mod (the Inbox flags that as outdated).
function readLoadedPlugin($: Engine): Promise<LoadedPluginInfo> {
  loadedPlugin ??= (async () => {
    let root: string | null = null
    try {
      const raw: unknown = $.plugin.root
      root = typeof raw === 'string' && raw ? raw.replace(/\/+$/, '') || null : null
    } catch {
      root = null
    }
    if (!root) return { version: null, root: null, loaded_at: MODULE_LOADED_AT }
    // `$.plugin.root` is the folder holding `.claude-plugin/plugin.json`.
    const text = (await $.fs.read(`${root}/.claude-plugin/plugin.json`).catch(() => null)) ?? (await $.fs.read(`${root}/plugin.json`).catch(() => null))
    return { version: pluginVersionOf(typeof text === 'string' ? text : null), root, loaded_at: MODULE_LOADED_AT }
  })()
  return loadedPlugin
}

/** Claude Code's own version, read once (`$.session.version()`'s `base`). */
let engineVersion: Promise<string | null> | null = null
function readEngineVersion($: Engine): Promise<string | null> {
  engineVersion ??= (async () => {
    try {
      const version = await $.session.version()
      const base = version?.base ?? version?.version
      return typeof base === 'string' && base ? base : null
    } catch {
      return null
    }
  })()
  return engineVersion
}

async function readModel($: Engine): Promise<string | null> {
  const model = await $.session.model()
  return typeof model === 'string' && model ? model : null
}

let mainEffort: string | null = null

async function readContextPercent($: Engine): Promise<number | null> {
  if (!engineAtLeast(await readEngineVersion($), SESSION_USAGE_MIN_ENGINE)) return null
  const usage = await $.session.usage()
  const percent = usage?.context?.percent
  return typeof percent === 'number' && Number.isFinite(percent) ? Math.min(100, Math.max(0, Math.round(percent))) : null
}

/** The plan's windows as the last answer reported them. The plain call: nothing is asked of anyone. */
async function readPlanLimits($: Engine): Promise<{ window: 'five_hour' | 'week'; used_percent: number; resets_at: string | null }[]> {
  if (!engineAtLeast(await readEngineVersion($), SESSION_USAGE_MIN_ENGINE)) return []
  const limits: unknown = (await $.session.usage())?.rateLimits
  if (!Array.isArray(limits)) return []
  return limits.flatMap((one: { kind?: unknown; percentUsed?: unknown; resetsAt?: unknown } | null) => {
    const window = one?.kind === 'five_hour' ? ('five_hour' as const) : one?.kind === 'seven_day' ? ('week' as const) : null
    if (!window || typeof one?.percentUsed !== 'number' || !Number.isFinite(one.percentUsed)) return []
    return [{ window, used_percent: one.percentUsed, resets_at: typeof one.resetsAt === 'string' ? one.resetsAt : null }]
  })
}

/** Every closure over `$` the logic uses. `debugPath` set: lines go to that file. `dataDir`: the cwd of its waits. */
function hostOf($: Engine, debugPath: string | null, dataDir: string | null = null): Host {
  const debugFolder = debugPath ? debugPath.replace(/[\\/][^\\/]*$/, '') : null
  return {
    now: () => $.clock.now(),
    sleep: (ms, signal) => $.clock.sleep(ms, signal ? { signal } : undefined),
    waitForAny: async (paths, timeoutMs) => {
      await $.process.run(waitArgv(paths, timeoutMs), { ...(await cwdIn($, dataDir)), timeoutMs: timeoutMs + 5_000 }).catch(() => undefined)
    },
    every: (ms, fn) => $.clock.every(ms, fn),
    run: (argv, init) => $.process.run(argv, init),
    readFile: (path) => $.fs.read(path),
    writeFile: (path, text) => $.fs.write(path, text),
    exists: (path) => $.fs.exists(path),
    folderRealPath: (path) => folderRealPath((at, options) => (options ? $.fs.stat(at, options) : $.fs.stat(at)), path),
    fileSize: async (path) => {
      const stat = await $.fs.stat(path)
      return stat && stat.kind === 'file' ? Number(stat.size) : null
    },
    storeGet: (key) => $.store.get(key),
    storeSet: (key, value) => $.store.set(key, value),
    // The engine resolves `{ drop }` for a prompt it refused (Host.submit): that rejects, never reads as a turn.
    submit: (text) => submitOrThrow(() => $.prompt.submit({ text })),
    submitPersonsWords: (text) => submitOrThrow(() => $.prompt.submit({ text, wait: false, asUser: true })),
    personsWordsAvailable: async () => {
      try {
        const version = await $.session.version()
        return engineAtLeast(version?.base ?? version?.version, PERSONS_WORDS_MIN_ENGINE)
      } catch {
        return false
      }
    },
    // Called only where `sessionAppendAvailable` said the engine has it; a refusal stops Send now here (inbox.ts).
    appendUserRow: async (text) => {
      const stored = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
      if (stored && typeof stored.deny === 'string') throw new Error(stored.deny)
    },
    appendNotice: async (text) => {
      const stored = await $.session.append({ message: { type: 'system', content: [{ type: 'text', text }] } })
      if (stored && typeof stored.deny === 'string') throw new Error(stored.deny)
    },
    // Decided from the engine's version (validate refuses `typeof $.session.append`): an older engine never offers Send now.
    sessionAppendAvailable: async () => {
      try {
        const version = await $.session.version()
        return engineHasSessionAppend(version?.base ?? version?.version)
      } catch {
        return false
      }
    },
    listSubagents: () => $.agent.list(),
    tellSubagent: async (id, text) => {
      const sent = await $.session.send({ to: { agentId: id }, text })
      if (sent?.isDelivered !== true) throw new Error(String(sent?.reason ?? 'not delivered'))
    },
    stopSubagent: async (id) => {
      const stopped = await $.tool.call({ tool: 'TaskStop', task_id: id })
      if (stopped && typeof stopped.deny === 'string') throw new Error(stopped.deny)
    },
    // Beside PLANNOTATOR_SESSION_TAG: the session's Inbox project folder (INBOX_SESSION_PROJECT_ENV in inbox.ts).
    setSessionProject: async (value) => {
      await $.env.set('PLANNOTATOR_SESSION_PROJECT', value)
    },
    loadedPlugin: () => readLoadedPlugin($),
    engineVersion: () => readEngineVersion($),
    readPrompt: async () => {
      const box = await $.prompt.read()
      return box && typeof box.text === 'string' ? box.text : ''
    },
    // From the Inbox tick's timer only (auto-reload.ts): never from a hook a turn waits on, never --force.
    runReload: () => $.command.run({ command: AUTO_RELOAD_COMMAND, args: AUTO_RELOAD_ARGS }),
    suggest: async (text) => {
      await $.prompt.suggest({ text })
    },
    status: (text) => $.ui.status(text),
    log: (text) => $.ui.log(text),
    toast: (text) => $.ui.toast(text),
    messages: async () => {
      const messages = await $.session.messages()
      // Not read is not the same as empty: a reply missing from an empty conversation goes in again.
      if (!Array.isArray(messages)) throw new Error('The conversation could not be read.')
      return messages.map((message: { role: 'user' | 'assistant'; text: string }) => ({
        role: message.role,
        text: typeof message.text === 'string' ? message.text : '',
      }))
    },
    requestTexts: async () => requestTextsOf(await $.session.messages({ as: 'api' })),
    fetch: (url, init) => $.http.fetch(url, init),
    abortTurn: (turnId) => $.turn.abort({ turnId }),
    randomHex: (bytes) => hexOf(crypto.getRandomValues(new Uint8Array(bytes))),
    debug: (text) => {
      if (!debugPath) return
      debugTag ??= hexOf(crypto.getRandomValues(new Uint8Array(3)))
      debugPending.push({ at: new Date().toISOString(), text })
      if (debugPending.length > DEBUG_PENDING_MAX) debugPending.splice(0, debugPending.length - DEBUG_PENDING_MAX)
      if (debugAppending) return
      // Appended (O_APPEND, launch.ts DEBUG_APPEND_SCRIPT), one batch at a
      // time: several Claude Code processes share this log, and rewriting the
      // whole file from each one's buffer clobbered the other's lines.
      debugAppending = true
      void (async () => {
        try {
          const tag = `[${debugTag} pid ${await debugPidOf($, debugFolder).catch(() => '?')}]`
          while (debugPending.length > 0) {
            const batch = debugPending.map(({ at, text }) => `${at} ${tag} ${text}`)
            debugPending = []
            const cwd = await cwdIn($, debugFolder)
            await $.process.run(debugAppendArgv(debugPath), { ...cwd, stdin: `${batch.join('\n')}\n`, timeoutMs: 5_000 }).catch(() => undefined)
          }
        } finally {
          debugAppending = false
        }
      })()
    },
    sha256: async (text) => hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))),
  }
}

/** What session.start found: the mod may run in this process. Null: inert. */
interface Allowed {
  dataDir: string
  debugPath: string | null
  /** Register Claude's `plannotator` tool (the agent tool switch, on by default). */
  agentTool: boolean
  /** Review ExitPlanMode (`planReview`, on by default). Off: Claude Code's own dialog. */
  planReview: boolean
  /**
   * The plan review may offer "Decide in Claude Code instead" (the mod then
   * passes the next call on to Claude Code's own plan dialog): a `terminal`
   * session the Plannotator Inbox did not launch (`PLANNOTATOR_LAUNCH`, from a
   * `claude --bg` launch's settings file: nobody may be watching it). Not a
   * panel (VS Code: unverified; Orca draws its own card), T3, the desktop app
   * or headless: the mod reviews no plan in the last three, and the classic
   * hook decides there (`apps/hook/server/claude-code-dialog.ts`).
   * Whether `$.env.get` sees the settings file's env is unproven, so the
   * review CLI checks again from the environment it inherits (the one the
   * classic hook reads, `claudeCodeDialogHere`: only `cli`, no launch), and
   * where either says no the row is not offered; a hand-over that still
   * reaches such a session gets a fresh review (`onPlanCall`, `takeModPlanApproval`).
   */
  planHostDialog: boolean
  /** Connect to the Plannotator Inbox (the inbox tool switch, on by default). */
  inboxTool: boolean
  /** Only the mark kept the Inbox off at `session.start` (every switch allows it, and a session with the wake): a later turn may link (`linkLateInbox`). */
  inboxLater: boolean
  /** Reload Plannotator by itself after an update (`autoReload`, on by default). Off: the manual notice. */
  autoReload: boolean
  /** With the Inbox tool: the one-line reminder at the start of each conversation (`inboxReminder`, on by default). */
  inboxReminder: boolean
  /** The person's own reminder text (config.json `prompts.inbox`), or null: the built-in line. */
  inboxReminderCustom: string | null
  /** The person's rules (config.json, read at session start and again with the note: freshReminderRules), before the note check. */
  inboxRulesSet: string | null
  /** The rules the reminder carries now: `inboxRulesSet`, or null while Claude Code's rules file holds them (freshReminderRules). */
  inboxReminderRules: string | null
  /** This computer's agent words (`inboxAgentWordsOf`, the contract's one resolver): the agent tool's lead and actions. */
  inboxWords: InboxAgentWords
  /** A panel host's chat (`isPanelSession`: VS Code, Orca): not interactive, a person reading it. */
  panel: boolean
  /**
   * The host draws its own plan card (`panelHostOwnsPlanMode`: Orca's entrypoint, whatever the panel guard said):
   * ExitPlanMode is left to it.
   */
  hostPlanMode: boolean
  /** What `session.start` does with the plan review switch (`planSwitchAction`), and this session's marker value. */
  planSwitch: 'set' | 'clear' | 'keep'
  /** The T3 Code thread this session is (`t3ThreadOf`), or null. */
  t3Thread: string | null
  kind: SessionKind
  /** `CLAUDE_CODE_ENTRYPOINT`, read for a panel session only (null otherwise): which panel host, for the note check (claudeSessionNoteFile). */
  entrypoint: unknown
  /** The non-blocking reviews: the slash commands, the `plannotator` tool, the Bash take-over (`SESSION_KIND_FEATURES`). */
  reviews: boolean
  /** The Inbox reply wake: the link polls and delivers replies as turns. */
  wake: boolean
}

/** The session the Inbox files this one under: the T3 Code thread, else the Claude Code session itself. */
function inboxSessionOf(settings: Allowed | null, sessionId: string): string {
  return settings?.t3Thread ?? sessionId
}

// One plugin instance per Claude Code process.
let allowed: Allowed | null = null
/** session.start has decided whether the mod runs (`allowed`) in this module. */
let modDecided = false
/**
 * The Inbox tools registered as `plannotator_inbox` at the first session.start,
 * or at `/plannotator-inbox on` in a session started with the Inbox off
 * (PLANNOTATOR_INBOX); null: no Inbox connection.
 */
let inboxTools: readonly InboxToolInfo[] | null = null
/** `mcp__<plugin server>__plannotator_inbox` as the engine registered it; null until then. */
let inboxToolName: string | null = null
let silentInboxSpec: ReturnType<typeof inboxAgentTool> = null
/** `inbox/inbox.json` existed at the first session.start: the person has run the Inbox here (the reminder's gate). */
let inboxRanHere = false
let mod: PlannotatorMod | null = null
/** Recent Bash calls' verdicts, read at their permission prompt (skip-rm-prompts.ts). */
const removalAsks = new RemovalAsks()
let switching: Promise<PlannotatorMod | null> | null = null
/**
 * The self-heal's timer (self-heal.ts), started at the first session.start the
 * mod runs in, and when it last fired (or was armed): the engine ends an
 * interval at a refused period, so a turn's end arms it again once it has been
 * silent for two periods (`startSelfHeal`).
 */
let healTimer: { cancel?: () => void } | null = null
let healFiredAt = 0
let healing = false
/** When this session's own `session.end` disposed the instance; null: it did not. */
let endedAt: number | null = null

/**
 * The reminder is on in this process: the switch, an Inbox that has run here,
 * and plannotator_inbox registered (its full name is in the text). Fixed after
 * the first session.start.
 */
function reminderOn(): boolean {
  return !!allowed?.inboxReminder && inboxRanHere && !!inboxToolName
}

/** The subagents told of the Inbox: each once, at its first turn. */
const subagentsTold = new Set<string>()

/** An engine that cannot add to a subagent's conversation refuses: it then works as before. */
async function tellSubagent($: Engine, agentId: string): Promise<void> {
  if (!inboxToolName || allowed?.inboxWords.reviewOnly || subagentsTold.has(agentId)) return
  subagentsTold.add(agentId)
  await Promise.resolve($.session.append({ agentId, message: { type: 'user', content: [{ type: 'text', text: inboxSubagentNote(inboxToolName, engineHasSessionAppend(await readEngineVersion($))) }] } })).catch(() => undefined)
}

function reminderAfterOn(settings: Allowed | null): boolean {
  return !!settings?.inboxReminder && inboxRanHere && !!silentInboxSpec
}

/**
 * Settles with `reminderOn()` once the first session.start has decided it
 * (the switch, inbox.json, plannotator_inbox registered), or with false on its
 * early returns (`-p`, the mod off). The engine may raise a conversation's
 * first events BEFORE session.start finishes (seen live on 2.1.310: the Inbox
 * tool was registered about 230 ms after the first prompt.context returned),
 * so the first prompt's context waits on this, bounded, instead of reading
 * the not-yet-set module state.
 */
let reminderGateValue: boolean | null = null
let resolveReminderGate: (on: boolean) => void = () => undefined
const reminderGate = new Promise<boolean>((resolve) => {
  resolveReminderGate = resolve
})
function settleReminderGate(on: boolean): void {
  if (reminderGateValue !== null) return
  reminderGateValue = on
  resolveReminderGate(on)
}
/** The longest the first prompt's context waits for session.start's decision. */
const REMINDER_GATE_WAIT_MS = 2_500
/**
 * The decision, waiting at most REMINDER_GATE_WAIT_MS for session.start;
 * `null` when it has not decided by then (the caller then knows nothing).
 */
async function reminderGateDecided($: Engine): Promise<boolean | null> {
  if (reminderGateValue !== null) return reminderGateValue
  const controller = new AbortController()
  const waited = Promise.resolve()
    .then(() => $.clock.sleep(REMINDER_GATE_WAIT_MS, { signal: controller.signal }))
    .then(
      () => null,
      () => null,
    )
  try {
    return await Promise.race([reminderGate, waited])
  } finally {
    controller.abort()
  }
}

/** The longest a resumed conversation's first prompt waits for its thread list. */
const SESSION_THREADS_RESUME_MS = 1_500

/** How long a `/rename` or `/clear` that already ran waits for its name to be kept: the person is waiting on the prompt. */
const SESSION_NAME_WRITE_MS = 500

/**
 * PLANNOTATOR_INBOX_REMINDER holds the reminder plus the thread list (ids and
 * subjects), set for one compaction's SessionStart `compact` command hook: the
 * plain reminder it was, once that has run. Every child process (a Bash call)
 * inherits the session's environment, and thread ids and subjects have no
 * business there longer than the hook needs them.
 */
let reminderWithThreadsSet = false

/** Back to the plain reminder after a compaction's list (the hook has printed it by the next main-loop step or turn). */
async function plainReminderAgain($: Engine): Promise<void> {
  if (!reminderWithThreadsSet) return
  reminderWithThreadsSet = false
  if (!allowed) return
  await Promise.resolve($.env.set('PLANNOTATOR_INBOX_REMINDER', reminderEnvNow())).catch(() => undefined)
}

function reminderEnvNow(): string | undefined {
  if (inboxOffState().off) return inboxSilent() ? undefined : INBOX_OFF_AGENT_TEXT
  return allowed ? inboxReminderEnvValue(reminderOn(), inboxToolName, allowed.inboxReminderCustom, allowed.inboxReminderRules) : undefined
}

async function noteSessionOff($: Engine, instance: PlannotatorMod, off: boolean): Promise<void> {
  inboxOffState().off = off
  instance.inbox?.setInboxOff(off)
  await Promise.resolve($.env.set('PLANNOTATOR_INBOX_REMINDER', reminderEnvNow())).catch(() => undefined)
}

async function answerInboxOff($: Engine, instance: PlannotatorMod, word: 'off' | 'on'): Promise<{ text: string; context: string[] }> {
  if (inboxSilent()) {
    if (word === 'off' || !(await registerSilentInboxTool($))) return { text: INBOX_OFF_NOTICE, context: [] }
    endInboxSilence()
  }
  const sentence = word === 'off' ? INBOX_OFF_AGENT_TEXT : INBOX_ON_AGENT_TEXT
  const state = inboxOffState()
  state.owed = instance.turns.busy ? sentence : null
  state.told = word === 'off' ? new Set([String(instance.session.sessionId)]) : new Set()
  await noteSessionOff($, instance, word === 'off')
  return { text: word === 'off' ? INBOX_OFF_NOTICE : INBOX_ON_NOTICE, context: [sentence] }
}

function owedSentenceNow(): { text: string; entered: () => Promise<void> } | null {
  const state = inboxOffState()
  const text = state.owed
  if (!text) return null
  return {
    text,
    entered: async () => {
      if (state.owed === text) state.owed = null
    },
  }
}

/**
 * The longest a hook waits for PLANNOTATOR_SESSION_PROJECT to be exported
 * (`exportSessionProject`: the session's root, a folder check, `$.env.set`).
 * A hang never holds a Bash call or a turn; the export goes on behind it.
 */
const SESSION_PROJECT_EXPORT_MS = 250

/** `work`'s answer, or null once `ms` passed first (the bounding sleep is aborted when `work` settles). */
async function withinMs<T>($: Engine, ms: number, work: () => Promise<T>): Promise<T | null> {
  const controller = new AbortController()
  const late = Promise.resolve()
    .then(() => $.clock.sleep(ms, { signal: controller.signal }))
    .then(
      () => null,
      () => null,
    )
  try {
    return await Promise.race([work().catch(() => null), late])
  } finally {
    controller.abort()
  }
}

/**
 * Per conversation (session id), in this process: `delivered`, its first
 * prompt here went in with its context, so no later prompt carries it;
 * `resumed`, whether it already had a model turn when this process first saw
 * it (conversationResumed), read once at its first `prompt.submit` or
 * main-loop `turn.start` here, whatever session.start has decided by then.
 */
interface ReminderConversation {
  delivered: boolean
  resumed: Promise<boolean> | null
}
const reminderConversations = new Map<string, ReminderConversation>()
/** The conversation the main loop was last seen in: coming back to an earlier one is an in-process `/resume`. */
let lastConversationId: string | null = null
function reminderConversation(sessionId: string): ReminderConversation {
  let state = reminderConversations.get(sessionId)
  if (!state || (lastConversationId !== null && lastConversationId !== sessionId)) {
    // A session this process already saw, back again (`/resume` to it): a resumed conversation, its threads again.
    state = state ? { delivered: false, resumed: Promise.resolve(true) } : { delivered: false, resumed: null }
    reminderConversations.set(sessionId, state)
  }
  lastConversationId = sessionId
  return state
}

/** Reads, once per conversation, whether it was resumed: before its first prompt here enters, so that prompt is not counted. */
function noteConversationStart($: Engine, state: ReminderConversation): Promise<boolean> {
  state.resumed ??= Promise.resolve()
    .then(() => $.session.messages())
    .then(conversationResumed, () => false)
  return state.resumed
}

/** Whether this session id's first prompt got the reminder, in any process (`$.store` STORE_INBOX_REMINDER_SESSIONS), read when asked. */
async function reminderRecorded($: Engine, sessionId: string): Promise<boolean> {
  const stored = await Promise.resolve($.store.get(STORE_INBOX_REMINDER_SESSIONS)).catch(() => undefined)
  return Object.hasOwn(readReminderSessions(stored), sessionId)
}

/** Records that this session id's first prompt got the reminder (read again before the write: another process may have added one). */
async function recordReminder($: Engine, sessionId: string): Promise<void> {
  const stored = await Promise.resolve($.store.get(STORE_INBOX_REMINDER_SESSIONS)).catch(() => undefined)
  const now = Number(await Promise.resolve($.clock.now()).catch(() => Date.now()))
  await $.store.set(STORE_INBOX_REMINDER_SESSIONS, withReminderSession(readReminderSessions(stored), sessionId, now))
}

/** The longest a launched session's first wake waits to learn whether it carries the reminder. */
const LAUNCH_REMINDER_MS = 1_500

/**
 * The reminder a launched session's first wake carries (approval "inbox-launched-agent-note"): that turn is the
 * plugin's own prompt, which Claude Code never raises this module's `prompt.submit` for, so it carries the same
 * text a typed first prompt would, under the same gate (`reminderOn`, decided at the first session.start), once
 * per conversation: none when this conversation's first prompt had it (here or, by the store's record, in
 * another process). Taken, it counts as that first prompt's, so a prompt the person types later carries none.
 */
async function launchReminderFor($: Engine, sessionId: string): Promise<InboxLaunchReminder | null> {
  const settings = allowed
  const toolName = inboxToolName
  if (!settings || !toolName || reminderGateValue !== true) return null
  const state = reminderConversation(sessionId)
  if (state.delivered) return null
  const recorded = await withinMs($, LAUNCH_REMINDER_MS, () => reminderRecorded($, sessionId))
  if (recorded !== false) return null
  return {
    text: inboxReminderFor(settings.inboxReminderCustom, toolName, { rules: settings.inboxReminderRules }),
    entered: async () => {
      state.delivered = true
      await recordReminder($, sessionId).catch(() => undefined)
    },
  }
}

/**
 * The folder this session files under in the Inbox, for its thread lists
 * after a compaction or a resume: the session's own link's project folder
 * (`InboxLink.projectFolder`, where its sends and New message land), else the
 * session's root, else `fallback` or the working folder. Never the shell's
 * cwd while a root answers: after a `cd` the list would name another project.
 */
async function inboxProjectFolderOf($: Engine, fallback?: string): Promise<string> {
  const sessionId = String(await $.session.id())
  const link = mod && !mod.isDisposed && mod.session.sessionId === sessionId ? mod.inbox : null
  const folder = link ? await link.projectFolder().catch(() => null) : null
  if (folder) return folder
  const root = await Promise.resolve($.session.root()).then(String, () => '')
  if (isAbsolutePath(root)) return root
  return fallback ?? String(await $.session.cwd())
}

/**
 * Keeps what a `/rename` or `/clear` did to the session's name
 * (`sessionNamesAfterCommand`), after it ran. By session id and in `$.store`, not
 * on the instance: `session.start` does not fire for `/clear` or an in-process
 * resume, and a `--resume` is another process that has to find the name again.
 * Never fails the command over a label. Writes only a change: the record is
 * read and written back whole, so a write that changed nothing could only put
 * back what another session's command just replaced.
 */
async function noteSessionName($: Engine, e: { command?: unknown; args?: unknown }, before: string): Promise<void> {
  try {
    const after = String(await $.session.id())
    const stored = readSessionNames(await $.store.get(STORE_INBOX_SESSION_NAMES))
    const updated = sessionNamesAfterCommand(stored, { command: e.command, args: e.args, before, after }, await $.clock.now())
    if (updated !== stored) await $.store.set(STORE_INBOX_SESSION_NAMES, updated)
  } catch {
    // The poll says the last word it had.
  }
}

/** The name kept for `sessionId`; `''` when it has none. Rejects when the store cannot say, and the poll then repeats its last word. */
async function sessionNameOf($: Engine, sessionId: string): Promise<string> {
  return readSessionNames(await $.store.get(STORE_INBOX_SESSION_NAMES))[sessionId]?.name ?? ''
}

/**
 * The session's title from its transcript (`TranscriptTitle`): what Claude Code
 * shows as its name, however it was set. Found in Claude Code's own layout,
 * `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<folder>/<session id>.jsonl`,
 * for the folder the session started in (its first root), its root now, or its
 * working folder. Its null (no transcript, no title in it, no `/bin/sh`) leaves
 * the label to the `/rename` store. What it read is kept in `$.store`
 * (STORE_INBOX_SESSION_TITLES), so the instance a module reload makes starts
 * from the last titles instead of none.
 */
function sessionTitleOf($: Engine, host: Host, sessionId: string): TranscriptTitle {
  return new TranscriptTitle(host, sessionId, transcriptCandidatesOf($, sessionId), {
    load: async () => readSessionTitles(await $.store.get(STORE_INBOX_SESSION_TITLES))[sessionId] ?? null,
    save: async (known) => {
      const stored = readSessionTitles(await $.store.get(STORE_INBOX_SESSION_TITLES))
      const updated = withSessionTitles(stored, sessionId, known, await $.clock.now())
      if (updated !== stored) await $.store.set(STORE_INBOX_SESSION_TITLES, updated)
    },
  })
}

/** `sessionId`'s first start: the one kept in `$.store` (STORE_INBOX_SESSION_STARTS), else `startedAt`, which is kept. */
async function sessionFirstStartOf($: Engine, sessionId: string, startedAt: number): Promise<number> {
  const stored = readSessionStarts(await $.store.get(STORE_INBOX_SESSION_STARTS))
  const updated = withSessionStart(stored, sessionId, startedAt)
  if (updated !== stored) await $.store.set(STORE_INBOX_SESSION_STARTS, updated)
  return Math.min(stored[sessionId] ?? startedAt, startedAt)
}

/** Where `sessionId`'s transcript may be, asked when needed: the folder it started in (its first root), its root now, its working folder. */
function transcriptCandidatesOf($: Engine, sessionId: string): () => Promise<string[]> {
  let firstRoot: string | null = null
  const folder = (read: () => unknown) => Promise.resolve().then(read).then(String, () => '')
  return async () => {
    const configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await homeOf($)) ?? ''}/.claude`
    const root = await folder(() => $.session.root())
    if (firstRoot === null && isAbsolutePath(root)) firstRoot = root
    const cwd = await folder(() => $.session.cwd())
    return isAbsolutePath(configDir) ? claudeTranscriptPaths(configDir, [firstRoot ?? '', root, cwd], sessionId) : []
  }
}

/**
 * The instance for the session the process is in NOW. `session.start` does
 * not fire for `/clear` or an in-process resume (the process goes on under
 * another session id), so the id is checked here and a new instance is made
 * (restoring that session's open reviews) when it changed. The old one was
 * disposed at `session.end`, so its decisions never land in another session.
 */
async function currentMod($: Engine, options: { healed?: boolean } = {}): Promise<PlannotatorMod | null> {
  const settings = allowed
  if (!settings) return null
  const sessionId = await $.session.id()
  if (mod && !mod.isDisposed && mod.session.sessionId === sessionId) {
    // Every hook that reaches the mod looks at the launch timer too.
    void mod.ensureLaunchTicking().catch(() => undefined)
    return mod
  }
  if (switching) return switching
  switching = (async () => {
    // `session.end` has usually disposed it already; its tracker is read after (carryQueued below).
    const previous = mod
    mod?.dispose()
    await $.env.set('PLANNOTATOR_SESSION_TAG', settings.t3Thread ? `t3:${settings.t3Thread}` : `claude-code:${sessionId}`)
    // The switch's marker follows the session id (`/clear`, a resume): a binary honors a marked `0` only in its session's hook.
    if (settings.planSwitch === 'set') await Promise.resolve($.env.set('PLANNOTATOR_PLAN_REVIEW_SET_BY', `claude-code:${sessionId}`)).catch(() => undefined)
    const host = hostOf($, settings.debugPath, settings.dataDir)
    // Auto reload off (`autoReload`): a host that cannot run the reload never reloads itself.
    if (!settings.autoReload) delete host.runReload
    const title = sessionTitleOf($, host, String(sessionId))
    // A branched conversation (a new session id) says which session it continues: the Inbox hands it that one's replies.
    const forkedFrom = new TranscriptForkedFrom(host, String(sessionId), transcriptCandidatesOf($, String(sessionId)))
    // So does a conversation handed over to this session: the old transcript ends with a record that names it.
    const continuedIn = new TranscriptContinuedIn(host, String(sessionId), transcriptCandidatesOf($, String(sessionId)))
    const offState = inboxOffState()
    offState.off = inboxOffCarriesAcrossClear(offState.off)
    // Before the instance is reachable: this load is the live one in the process (run-live.ts), so a module a reload
    // replaced stops opening calls, and this one opens after `/clear`, a resume or a fork.
    await markLiveHere($)
    const instance = new PlannotatorMod(host, {
      sessionId,
      dataDir: settings.dataDir,
      interactive: true,
      ...(settings.planHostDialog ? { planHostDialog: true } : {}),
      cwd: async () => String(await $.session.cwd()),
      // The session's root (where it started; a shell cd does not move it, a /cd,
      // a host directory change or a worktree move does): its
      // `claude --resume` folder, its Inbox project folder (InboxLink.projectFolder),
      // and where a plan's history chain is also looked for (#2197).
      root: async () => String(await $.session.root()),
      label: async () => (await title.read().catch(() => null)) ?? sessionNameOf($, String(sessionId)),
      title: () => title.generatedTitle() ?? '',
      model: () => readModel($),
      effort: () => mainEffort,
      contextPercent: () => readContextPercent($),
      contextSince: () => contextSince,
      planLimits: () => readPlanLimits($),
      firstStart: (startedAt) => sessionFirstStartOf($, String(sessionId), startedAt),
      continues: async (options) => [...new Set([...(await forkedFrom.read(options)), ...(await continuedIn.read(options))])],
      // Of those, the ones Claude Code itself handed over to this session (no turn in them since): the Inbox gives
      // this session their items even while their old id still polls.
      handedOver: () => continuedIn.handedOver(),
      place: () => placeOf($),
      // The Orca chat this session is: only Orca's own chat session (`panel` sorts out a nested run's inherited id).
      ...(settings.panel && settings.entrypoint === 'orca' ? { orcaChat: () => orcaChatOf($) } : {}),
      ...(inboxTools ? { inboxTools } : {}),
      ...(settings.t3Thread ? { inboxAs: inboxT3Agent(settings.t3Thread), inboxOwner: () => t3ThreadOwnHere($) } : {}),
      ...(settings.wake ? {} : { inboxWake: false }),
      launchReminder: () => launchReminderFor($, String(sessionId)),
      owedSentence: owedSentenceNow,
      ...(options.healed ? { healed: true } : {}),
    })
    // A question queued behind the old session's turn still enters as a turn of the new one: the new instance drops it.
    instance.carryQueued(previous)
    instance.inbox?.setInboxOff(offState.off)
    mod = instance
    // Debug log only (#4208): the session this module serves now and before. Each line carries its module's tag, so
    // two processes on one conversation, or one process moving between its ids, read apart.
    if (settings.debugPath) host.debug(`inbox: this module serves session ${String(sessionId)} now (before: ${previous ? previous.session.sessionId : 'none'})`)
    if (offState.off) await noteSessionOff($, instance, true)
    // Beside the tag, for the same session: the project its shell's `plannotator inbox call` / `card` file under.
    // Not awaited: every hook (ExitPlanMode included) waits on this switch, and the turn start and each Bash call export again.
    void instance.exportSessionProject()
    await instance.restore().catch(() => undefined)
    return instance
  })()
  try {
    return await switching
  } finally {
    switching = null
  }
}

/** Once yes, for the process: T3's `t3-code` server stays for the thread's Claude while it runs. */
let t3ThreadOwn: InboxOwnerAnswer | null = null

/**
 * Whether this process is its T3 thread's own Claude: its tools include T3's
 * `t3-code` ones (`isT3ThreadOwnTools`), or, where tool schemas load on demand
 * and the list may leave them out, its context names a `t3-code` server
 * (`$.session.usage`'s `mcpTools`, which lists a tool not searched for yet
 * too). A Claude Code whose `$.tool.list` is missing or throws cannot tell:
 * null, and the link runs as it did before the check.
 */
async function t3ThreadOwnHere($: Engine): Promise<InboxOwnerAnswer> {
  if (t3ThreadOwn) return t3ThreadOwn
  let tools: unknown
  try {
    tools = await $.tool.list()
  } catch (error) {
    return { yes: null, via: `no $.tool.list here (${error instanceof Error ? error.message : String(error)})` }
  }
  if (!Array.isArray(tools)) return { yes: null, via: 'no $.tool.list here' }
  if (isT3ThreadOwnTools(tools.map((tool: { name?: unknown }) => tool?.name))) return (t3ThreadOwn = { yes: true, via: 'tools' })
  const usage = await Promise.resolve()
    .then(() => $.session.usage({ breakdown: 'summary' }))
    .catch(() => null)
  const servers = usage?.context?.breakdown?.mcpTools
  if (Array.isArray(servers) && servers.some((tool: { serverName?: unknown }) => tool?.serverName === T3_THREAD_SERVER)) return (t3ThreadOwn = { yes: true, via: 'mcp server' })
  return { yes: false, via: `no t3-code tools or server among ${tools.length} tools` }
}

/**
 * The self-heal (self-heal.ts): every MOD_HEAL_EVERY_MS while the mod runs
 * here, rebuild an instance that is gone or disposed (a quiet one: no touch),
 * else re-arm its Inbox tick if that stopped. One timer per process: called
 * again, it arms a new one only when the last has not fired for two periods
 * (the engine ended it), cancelling that one first.
 */
async function startSelfHeal($: Engine): Promise<void> {
  const armedAt = await $.clock.now()
  // No await from here to the arm: two callers never both arm.
  if (healTimer && armedAt - healFiredAt < 2 * MOD_HEAL_EVERY_MS) return
  if (healTimer) {
    healTimer.cancel?.()
    if (allowed?.debugPath) hostOf($, allowed.debugPath).debug('self-heal: its timer had stopped firing; armed again')
  }
  healTimer = null
  healFiredAt = armedAt
  healTimer = $.clock.every(MOD_HEAL_EVERY_MS, () => {
    void Promise.resolve($.clock.now()).then(
      (now) => {
        healFiredAt = Math.max(healFiredAt, Number(now))
      },
      () => undefined,
    )
    if (healing || !allowed) return
    healing = true
    void (async () => {
      const action = healAction(mod, endedAt, await $.clock.now())
      if (action === 'wait') return
      // Live and still this session's: only its tick is looked at. A session id that moved with no hook is rebuilt.
      if (action === 'check' && mod && mod.session.sessionId === (await $.session.id())) {
        await mod.ensureLaunchTicking().catch(() => undefined)
        return await mod.inbox?.ensureTicking()
      }
      const previous = mod
      const instance = await currentMod($, { healed: true })
      if (instance && instance !== previous && allowed?.debugPath) {
        hostOf($, allowed.debugPath).debug(`self-heal: made the instance for ${instance.session.sessionId} again (${previous ? 'it was disposed' : 'there was none'})`)
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        healing = false
      })
  })
}

/**
 * The person's rules for this session's reminder (every place it goes: the first prompt, a launched
 * session's first wake, the compact hook), unless Claude Code's own rules file already holds them in the
 * Inbox's note and this session is one proven to load that file (claudeSessionNoteFile: not a T3 Code
 * thread): the file is read only when there are rules.
 */
async function reminderRulesOf($: Engine, session: { kind: SessionKind; entrypoint: unknown }, rules: string | null): Promise<string | null> {
  if (rules === null) return null
  return reminderRulesWithNote(rules, claudeSessionNoteFile(session, await $.env.get('CLAUDE_CONFIG_DIR'), await homeOf($)), (path) => $.fs.read(path))
}

/**
 * Read the rules and the note file again (a conversation's first prompt, a compaction: Claude Code reads its
 * memory files again then) and keep the answer: the current rules against the note, since the Inbox rewrites
 * the note when the person saves new rules.
 */
async function freshReminderRules($: Engine, settings: Allowed): Promise<string | null> {
  settings.inboxRulesSet = await currentRules(settings.inboxRulesSet, `${settings.dataDir}/config.json`, (path) => $.fs.read(path), (path) => $.fs.exists(path))
  settings.inboxReminderRules = await reminderRulesOf($, settings, settings.inboxRulesSet).catch(() => settings.inboxReminderRules)
  return settings.inboxReminderRules
}

/**
 * The user's home folder, as the CLI's `homedir()` finds it: `USERPROFILE` on
 * Windows (where `HOME`, when set at all, may name another folder), else `HOME`.
 */
async function homeOf($: Engine): Promise<string | undefined> {
  const profile = await $.env.get('USERPROFILE')
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  const home = (windows && profile) || (await $.env.get('HOME')) || profile
  return typeof home === 'string' && home ? home : undefined
}

/**
 * Where this session lives (INBOX_PLACE_POLL_FIELD), from the environment Claude Code started with: a Rex or Herdr
 * pane's ids, Conductor, or its terminal's name (`inboxPlaceFromEnv`). Each variable named as a literal
 * (env-get-literal.test.ts).
 */
async function placeOf($: Engine): Promise<InboxSessionPlace | null> {
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  return inboxPlaceFromEnv({
    TERM_PROGRAM: text(await $.env.get('TERM_PROGRAM')),
    REX_SESSION: text(await $.env.get('REX_SESSION')),
    REX_BLOCK: text(await $.env.get('REX_BLOCK')),
    HERDR_ENV: text(await $.env.get('HERDR_ENV')),
    HERDR_PANE_ID: text(await $.env.get('HERDR_PANE_ID')),
    HERDR_SOCKET_PATH: text(await $.env.get('HERDR_SOCKET_PATH')),
    CONDUCTOR_WORKSPACE_ID: text(await $.env.get('CONDUCTOR_WORKSPACE_ID')),
    NODE_ENV: text(await $.env.get('NODE_ENV')),
    PLANNOTATOR_TEST_SANDBOX: text(await $.env.get('PLANNOTATOR_TEST_SANDBOX')),
  })
}

/**
 * The Orca chat this session is (INBOX_ORCA_CHAT_POLL_FIELD): Orca's ORCA_AGENT_SESSION_ID under Orca's entrypoint
 * (`inboxOrcaChatFromEnv`). Each variable named as a literal (env-get-literal.test.ts).
 */
async function orcaChatOf($: Engine): Promise<string | null> {
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  return inboxOrcaChatFromEnv({
    CLAUDE_CODE_ENTRYPOINT: text(await $.env.get('CLAUDE_CODE_ENTRYPOINT')),
    ORCA_AGENT_SESSION_ID: text(await $.env.get('ORCA_AGENT_SESSION_ID')),
  })
}

/** How long the Orca doorbell's prompt waits for what the Inbox has for it; past that its note goes in alone. */
const ORCA_DOORBELL_WAIT_MS = 2_500

type DoorbellTake = { words: string; entered: (ok: boolean) => Promise<void> }

/**
 * The Orca doorbell (#3869, `isInboxOrcaDoorbell`): in Orca's own chat session, the Inbox's mail woke the chat, and
 * the reply waiting here goes into the mail's own turn (`InboxLink.takeForDoorbell`). Null: this prompt is not the
 * doorbell. `take` null: nothing in hand (none waits, the Inbox did not answer in time). A take that lands after the
 * wait is given back, so it goes in as any reply does.
 */
const PEER_ORIGINS: ReadonlySet<string> = new Set(['peer', 'peer-send-message'])
/** How long another session's message waits for the Inbox to say it has it. */
const KEEP_MESSAGE_MS = 2_000
/** Claude Code shows it in the transcript, after "Prompt dropped by a hook:". */
const KEPT_MESSAGE_TEXT = "A message from an agent you coordinate is in your Plannotator inbox; it comes with the next batch."

async function orcaDoorbellOf($: Engine, text: unknown): Promise<{ take: DoorbellTake | null } | null> {
  if (!isInboxOrcaDoorbell(text)) return null
  if (!modDecided) await reminderGateDecided($)
  if (!allowed?.panel || allowed.entrypoint !== 'orca' || !(await orcaChatOf($).catch(() => null))) return null
  const instance = await currentMod($).catch(() => null)
  if (!instance) return { take: null }
  const taking = instance.takeInboxForDoorbell().catch(() => null)
  const take = await withinMs($, ORCA_DOORBELL_WAIT_MS, () => taking)
  if (!take) void taking.then((late) => late?.entered(false))
  return { take }
}

/**
 * The variables `resolveShell` reads. Each is named as a literal: Claude Code
 * refuses to load a hooks module whose `$.env.get` takes anything else
 * (env-get-literal.test.ts).
 */
async function shellEnvOf($: Engine): Promise<Record<string, string | undefined>> {
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  return {
    OS: text(await $.env.get('OS')),
    // Which Windows shell: PLANNOTATOR_MOD_SHELL, then where findGitBash looks, then where powershell.exe is.
    // Windows matches variable names in any case, so PROGRAMFILES reads ProgramFiles.
    PLANNOTATOR_MOD_SHELL: text(await $.env.get('PLANNOTATOR_MOD_SHELL')),
    CLAUDE_CODE_GIT_BASH_PATH: text(await $.env.get('CLAUDE_CODE_GIT_BASH_PATH')),
    PATH: text(await $.env.get('PATH')),
    PROGRAMFILES: text(await $.env.get('PROGRAMFILES')),
    LOCALAPPDATA: text(await $.env.get('LOCALAPPDATA')),
    SYSTEMROOT: text(await $.env.get('SYSTEMROOT')),
    WINDIR: text(await $.env.get('WINDIR')),
  }
}

/** The session's shell (shell.ts `pickShell`), with its pin in the session's folder. */
async function pickShellOf($: Engine, dataDir: string): Promise<ModShell | null> {
  const env = await shellEnvOf($)
  const sessionDir = `${dataDir}/claude-code-mod/${String(await $.session.id()).replace(/[^A-Za-z0-9._-]/g, '_')}`
  const pinPath = `${sessionDir}/shell`
  return pickShell(
    { exists: async (path) => Boolean(await $.fs.exists(path)), env: async (name) => env[name] },
    {
      readPin: async () => {
        const text = await $.fs.read(pinPath).catch(() => null)
        return typeof text === 'string' ? text : null
      },
      writePin: async (shell) => {
        if (!(await $.fs.exists(sessionDir))) {
          useShell(shell)
          await $.process.run(privateDirArgv(sessionDir), { ...(await cwdIn($, dataDir)), timeoutMs: 5_000 })
        }
        await $.fs.write(pinPath, `${shell.name}\n`)
      },
      run: async (argv) => $.process.run(argv, { ...(await cwdIn($, dataDir)), timeoutMs: 5_000 }),
    },
  )
}

/**
 * Which SDK host this non-interactive session is: a panel host's chat (VS
 * Code, Orca: `isPanelSession`), whether its host draws its own plan card
 * (`panelHostOwnsPlanMode`), a Code tab of the Claude desktop app
 * (`isDesktopCodeTabSession`), or a T3 Code thread (`t3ThreadOf`), all in
 * enabled.ts. Each variable is named as a literal (env-get-literal.test.ts).
 */
async function sdkHostOf($: Engine): Promise<{ panel: boolean; hostPlanMode: boolean; desktop: boolean; t3Thread: string | null }> {
  const none = { panel: false, hostPlanMode: false, desktop: false, t3Thread: null }
  const entrypoint = await $.env.get('CLAUDE_CODE_ENTRYPOINT')
  // Read the rest only for a panel host's, the desktop app's or T3's entrypoint: every other session decides on the first read.
  if (!isPanelEntrypoint(entrypoint) && !isDesktopCodeTabEntrypoint(entrypoint) && entrypoint !== T3_ENTRYPOINT) return none
  const env = {
    entrypoint,
    claudecode: await $.env.get('CLAUDECODE'),
    childSession: await $.env.get('CLAUDE_CODE_CHILD_SESSION'),
    sessionTag: await $.env.get('PLANNOTATOR_SESSION_TAG'),
  }
  if (isPanelEntrypoint(entrypoint)) {
    const panel = isPanelSession(env, String(await $.session.id()))
    // Whatever the guard said: a process with Orca's entrypoint that is not the
    // panel (an inherited tag, a nested run) still sits under Orca's card.
    return { ...none, panel, hostPlanMode: panelHostOwnsPlanMode(entrypoint) }
  }
  if (isDesktopCodeTabEntrypoint(entrypoint)) return { ...none, desktop: isDesktopCodeTabSession(env, String(await $.session.id())) }
  // T3 owns Plan mode and draws its own plan card (SESSION_KIND_FEATURES): the same switch as Orca's.
  const t3Thread = t3ThreadOf({ ...env, thread: await $.env.get('T3CODE_THREAD_ID') })
  return { ...none, t3Thread, hostPlanMode: t3Thread !== null }
}

/** Why the mod passes an ExitPlanMode on, for the debug log. */
function planPassReason(settings: Allowed | null): string {
  if (!settings) return 'the mod is not running here'
  if (settings.hostPlanMode) return `the host draws its own plan card (${settings.kind}); the classic hook gives no decision`
  if (!SESSION_KIND_FEATURES[settings.kind].planReview) return `a ${settings.kind} session keeps the classic hook`
  if (!settings.planReview) return 'plan review is turned off'
  return 'a subagent keeps the classic hook'
}

/**
 * The plan review switch in the session's environment (`planSwitchAction`).
 * `set`: where the host draws its own plan card (Orca), `PLANNOTATOR_PLAN_REVIEW=0`
 * beside the marker naming this session: when the mod passes ExitPlanMode on,
 * Claude Code runs the plugin's classic PermissionRequest command hook
 * (hooks.json), which inherits the environment and exits with no decision,
 * leaving the host's card to decide. `clear`: another session's `0` reached
 * this one (it inherited it through a server, an "Open in" terminal, a tmux
 * server): both go, so this session's hooks review plans again. Names as
 * literals: Claude Code refuses to load a module whose `$.env.set` takes
 * anything else (env-get-literal.test.ts).
 */
async function applyPlanSwitch($: Engine, settings: Allowed): Promise<void> {
  const log = (text: string) => settings.debugPath && hostOf($, settings.debugPath).debug(text)
  if (settings.planSwitch === 'set') {
    await Promise.resolve($.env.set('PLANNOTATOR_PLAN_REVIEW', HOST_PLAN_CARD_ENV.value)).catch(() => undefined)
    await Promise.resolve($.env.set('PLANNOTATOR_PLAN_REVIEW_SET_BY', `claude-code:${String(await $.session.id())}`)).catch(() => undefined)
    log(`plan review: the host draws its own plan card (${settings.kind}); ${HOST_PLAN_CARD_ENV.name}=${HOST_PLAN_CARD_ENV.value} set for the session's hooks`)
  } else if (settings.planSwitch === 'clear') {
    await Promise.resolve($.env.set('PLANNOTATOR_PLAN_REVIEW', '')).catch(() => undefined)
    await Promise.resolve($.env.set('PLANNOTATOR_PLAN_REVIEW_SET_BY', '')).catch(() => undefined)
    log(`plan review: ${HOST_PLAN_CARD_ENV.name}=${HOST_PLAN_CARD_ENV.value} came from another session (${HOST_PLAN_CARD_MARKER}); cleared`)
  } else if (settings.hostPlanMode) {
    log(`plan review: the host draws its own plan card (${settings.kind}), but the person's own ${HOST_PLAN_CARD_ENV.name} stays`)
  }
}

/** Whether the mod runs here (on unless the user turned it off), in which kind of session, and where its data dir is; null: stay inert. */
async function resolveAllowed($: Engine, e: { isInteractive?: unknown }): Promise<Allowed | null> {
  // A `claude` Plannotator's Ask AI started (`isAskAiChild` in packages/shared/child-env.ts): the mod
  // there would hand Plannotator's own agent Plannotator's tools and the person's Inbox.
  if ((await $.env.get('PLANNOTATOR_ASK_AI_CHILD')) === '1') return null
  const isInteractive = e.isInteractive === true
  const host = isInteractive ? { panel: false, hostPlanMode: false, desktop: false, t3Thread: null } : await sdkHostOf($)
  const kind = sessionKindOf({ isInteractive, ...host })
  const entrypoint = kind === 'panel' ? await $.env.get('CLAUDE_CODE_ENTRYPOINT') : null
  const features = SESSION_KIND_FEATURES[kind]
  const dataDir = await resolveDataDir(
    {
      home: await homeOf($),
      dataDir: await $.env.get('PLANNOTATOR_DATA_DIR'),
      xdgDataHome: await $.env.get('XDG_DATA_HOME'),
    },
    async (path) => Boolean(await $.fs.exists(path)),
  )
  if (!dataDir) return null
  // On by default; nothing happens when the user turned the mod off.
  const read = await $.fs.read(`${dataDir}/config.json`).catch(() => null)
  const configText = typeof read === 'string' ? read : null
  if (!resolveClaudeModEnabled(await $.env.get('PLANNOTATOR_CLAUDE_MOD'), configText)) {
    return null
  }
  const shell = await pickShellOf($, dataDir)
  if (!shell) return null
  useShell(shell)
  const debug = await $.env.get('PLANNOTATOR_MOD_DEBUG')
  const planSwitchValue = await $.env.get('PLANNOTATOR_PLAN_REVIEW')
  const planSwitch = planSwitchAction({
    hostPlanCard: host.hostPlanMode,
    value: planSwitchValue,
    setBy: await $.env.get('PLANNOTATOR_PLAN_REVIEW_SET_BY'),
    sessionId: String(await $.session.id()),
  })
  const debugPath = debug && debug !== '0' ? `${dataDir}/claude-code-mod/debug.log` : null
  // The Inbox only once the person turned it on here (inbox-turned-on.ts), and only where its switch allows it.
  // A test run's knob, or the test sandbox for a scratch data dir (in the temp folder) only (turned-on.ts testRunCountsOn).
  const testKnob = await $.env.get('PLANNOTATOR_TEST_INBOX_ON')
  const tmp = (await $.env.get('TMPDIR'))?.replace(/\/+$/, '')
  const scratch = /^(?:\/private)?\/(?:tmp|var\/folders)\//.test(dataDir) || (!!tmp && dataDir.startsWith(`${tmp}/`))
  const testOn = testKnob === '1' || (testKnob !== '0' && !!(await $.env.get('PLANNOTATOR_TEST_SANDBOX')) && scratch)
  const inboxAllowed = features.inboxTool && resolveInboxToolEnabled(await $.env.get('PLANNOTATOR_INBOX_TOOL'), configText)
  const inboxOn = inboxAllowed && (await inboxTurnedOnHere(hostOf($, debugPath), dataDir, testOn).catch(() => true))
  return {
    dataDir,
    debugPath,
    agentTool: features.reviews && resolveAgentToolEnabled(await $.env.get('PLANNOTATOR_AGENT_TOOL'), configText),
    // Another session's `0` (its marker names that session) counts as unset here.
    planReview: features.planReview && !host.hostPlanMode && resolvePlanReviewEnabled(planSwitch === 'clear' ? undefined : planSwitchValue, configText),
    planHostDialog: kind === 'terminal' && !(await $.env.get('PLANNOTATOR_LAUNCH')),
    inboxTool: inboxOn,
    inboxLater: inboxAllowed && !inboxOn && features.wake,
    autoReload: resolveAutoReloadEnabled(await $.env.get('PLANNOTATOR_AUTO_RELOAD'), configText),
    inboxReminder: features.reminder && inboxOn && resolveInboxReminderEnabled(await $.env.get('PLANNOTATOR_INBOX_TOOL'), configText),
    inboxReminderCustom: resolveInboxReminderCustom(configText),
    inboxRulesSet: resolveInboxReminderRules(configText),
    inboxReminderRules: await reminderRulesOf($, { kind, entrypoint }, resolveInboxReminderRules(configText)),
    inboxWords: inboxAgentWordsOf(configText),
    panel: host.panel,
    hostPlanMode: host.hostPlanMode,
    planSwitch,
    t3Thread: host.t3Thread,
    kind,
    entrypoint,
    reviews: features.reviews,
    wake: features.wake,
  }
}

/** Register the slash commands no one holds (the user's own skills keep theirs; command.run answers them). */
async function registerCommands($: Engine): Promise<void> {
  const listed = await $.command.list().catch(() => [])
  const taken = new Set((Array.isArray(listed) ? listed : []).map((command: { name: string }) => command.name))
  for (const [name, spec] of Object.entries(COMMANDS)) {
    if (taken.has(name)) continue
    await $.command
      .register({ name, description: spec.description, ...(spec.argumentHint ? { argumentHint: spec.argumentHint } : {}), immediate: true })
      .catch(() => undefined)
  }
  if (!taken.has(INBOX_COMMAND.name)) {
    await $.command.register({ name: INBOX_COMMAND.name, description: INBOX_COMMAND.description, immediate: true }).catch(() => undefined)
  }
}

/**
 * The `plannotator` tool's full name as the engine registered it
 * (`mcp__<plugin server>__plannotator`); null until registered, and never set
 * while the mod is off.
 */
let toolName: string | null = null

/** Register Claude's `plannotator` tool (tool.ts): agent-initiated opens get the slash commands' launch. */
async function registerTool($: Engine): Promise<void> {
  try {
    const registered = await $.tool.register({
      // The tailscale variant: the mod's CLI launch can publish over the tailnet (#2166).
      name: PLANNOTATOR_TOOL_NAME,
      description: PLANNOTATOR_TOOL_TAILSCALE_DESCRIPTION,
      inputSchema: PLANNOTATOR_TOOL_TAILSCALE_INPUT_SCHEMA,
    })
    toolName = registered && typeof registered.tool === 'string' ? registered.tool : null
  } catch (error) {
    // A session with no built-in tools, --bare, or a host without a tool
    // registrar: Claude keeps the CLI through the plannotator skill.
    toolName = null
    $.ui.log(`Plannotator: the plannotator tool is not available in this session (${error instanceof Error ? error.message : String(error)}).`)
  }
}

/**
 * Register `plannotator_inbox` (inbox.ts), once the person turned the Inbox on
 * here (resolveAllowed): its actions are the tools the Inbox offers, so an
 * older Inbox gives fewer actions; before any Inbox ran here, the list bundled
 * with the mod (the first call starts the Inbox).
 */
async function registerInboxTool($: Engine, settings: Allowed): Promise<void> {
  const host = hostOf($, settings.debugPath, settings.dataDir)
  // The reminder speaks only for an Inbox that has run here; the tool is there either way.
  inboxRanHere = await host.exists(inboxRegistryPathOf(settings.dataDir)).catch(() => false)
  const tools = await discoverInboxTools(host, settings.dataDir).catch(() => INBOX_DEFAULT_TOOLS.map((tool) => ({ ...tool })))
  const spec = tools.length > 0 ? inboxAgentTool(tools, { words: settings.inboxWords }) : null
  if (!spec) return
  if (inboxSilent()) {
    silentInboxSpec = spec
    inboxTools = tools
    return
  }
  await registerInboxSpec($, spec, tools)
}

/** A late link in flight: two turn starts never make two. */
let lateLink: Promise<void> | null = null

/**
 * A running session whose `session.start` found the Inbox off here only for want of its mark: at each main turn's
 * start, one read of the mark (nothing once linked or when a switch keeps the Inbox off). Once it says on, the session
 * links as a start would have: `plannotator_inbox` registered (or kept for `/plannotator-inbox on` while a
 * PLANNOTATOR_INBOX=off start lasts) and the session's link made, so the reply wake, Ask AI and auto reload work.
 * The link takes the process's off state as a start's does: an off session polls as off and delivers nothing.
 * A refused registration links nothing and is not tried again, as at a start.
 * The first prompt's reminder is not given: that prompt is past.
 */
async function linkLateInbox($: Engine): Promise<void> {
  const settings = allowed
  if (!settings?.inboxLater) return
  lateLink ??= (async () => {
    if (!(await inboxMarkOnNow(hostOf($, settings.debugPath), settings.dataDir))) return
    settings.inboxLater = false
    settings.inboxTool = true
    await registerInboxTool($, settings)
    const instance = inboxTools ? await currentMod($) : null
    if (!instance || !inboxTools) return
    instance.linkInbox(inboxTools)
    // Off stays off: a session started with PLANNOTATOR_INBOX=off (or turned off since) polls as off, as at start.
    instance.inbox?.setInboxOff(inboxOffState().off)
  })().finally(() => {
    lateLink = null
  })
  return lateLink
}

async function registerInboxSpec($: Engine, spec: NonNullable<ReturnType<typeof inboxAgentTool>>, tools: readonly InboxToolInfo[]): Promise<void> {
  try {
    const registered = await $.tool.register(spec)
    inboxToolName = registered && typeof registered.tool === 'string' ? registered.tool : null
    if (inboxToolName) inboxTools = tools
  } catch (error) {
    inboxToolName = null
    $.ui.log(`Plannotator: the plannotator_inbox tool is not available in this session (${error instanceof Error ? error.message : String(error)}).`)
  }
}

async function registerSilentInboxTool($: Engine): Promise<boolean> {
  const spec = silentInboxSpec
  if (!spec || !inboxTools) return false
  await registerInboxSpec($, spec, inboxTools)
  if (!inboxToolName) return false
  silentInboxSpec = null
  return true
}

/** A tool call's arguments: the event minus the keys the engine reserves (and `requestMeta`, which a hook may set). */
function toolArgsOf(e: Record<string, unknown>): Record<string, unknown> {
  const { tool: _tool, tool_use_id: _id, agentId: _agent, consent: _consent, requestMeta: _meta, ...args } = e
  return args
}

/** Claude's `plannotator` tool, answered with the slash commands' detached launch (at `tool.call`, or at `tool.run`). */
async function answerModTool($: Engine, e: any): Promise<{ result: string } | { deny: string }> {
  const instance = await currentMod($)
  if (!instance) return { deny: 'Plannotator is not available in this session; run the plannotator CLI instead.' }
  return answerModToolWith(instance, e)
}

/** answerModTool with the session's instance already in hand (the companion's path has no `$` of this module). */
async function answerModToolWith(instance: PlannotatorMod, e: any): Promise<{ result: string } | { deny: string }> {
  // `last` reads the main session's transcript, so from a subagent it
  // would annotate a message the subagent never wrote.
  if (e.agentId && e.action === 'last') {
    return { deny: 'Invalid plannotator call: action "last" annotates the main session\'s last message and is not available to a subagent.' }
  }
  const answer = await instance.runTool(toolArgsOf(e))
  return 'deny' in answer ? { deny: answer.deny } : { result: answer.text }
}

/**
 * A launch Claude Code's guard refused because the call is not allowed yet
 * (early-run.ts): pass the call on, so the session decides it, and open it at
 * `tool.run`. Only for a tool that hook hears; any other refusal stands.
 */
function heldUntilAllowed($: Engine, e: any, answer: { deny: string } | object): boolean {
  if (!('deny' in answer) || !isEarlyRunRefusal(answer.deny) || !isServedAtRun(e.tool)) return false
  if (allowed?.debugPath) hostOf($, allowed.debugPath).debug(`${e.tool} call: Claude Code's guard holds it until it is allowed; passed on, opened at ${RUN_EVENT}`)
  return true
}

/** A `plannotator_inbox` call: the Inbox tool it names, through the Inbox's /mcp, from `cwd` (inbox.ts). */
async function answerInboxCallWith(instance: PlannotatorMod, e: any, cwd: string): Promise<{ result: string } | { deny: string }> {
  if (!instance.inbox) return { deny: 'The Plannotator Inbox is not connected in this session; use the plannotator inbox mcp server instead.' }
  const answer = await instance.inbox.callTool(toolArgsOf(e), cwd, typeof e.agentId === 'string' ? e.agentId : undefined)
  return 'deny' in answer ? { deny: answer.deny } : { result: answer.text }
}

/**
 * Whether Claude Code's guard holds this process's model calls: null until the guard probe ran
 * (inboxCallWaitsForCheck), then its answer for the rest of this module load.
 */
let guardSeated: boolean | null = null
/** The companion said its `tool.run` hook hears the Inbox tool; asked again while it has not. */
let companionHearsInbox = false

/**
 * Behind Claude Code's guard, an Inbox call goes to the session's check and is answered at `tool.run`
 * (early-run.ts): only where the companion's hook hears the Inbox tool, the guard refused the probe, and the
 * session's own rules allow the call without asking.
 */
async function inboxCallWaitsForCheck($: Engine, e: any): Promise<boolean> {
  if (guardSeated === false) return false
  if (!companionHearsInbox) {
    try {
      const hears = await $.plannotatorRunCompanion.hears({})
      companionHearsInbox = Array.isArray(hears) && hears.includes(COMPANION_HEARS_INBOX)
    } catch {
      // No companion, or one from before it heard the Inbox tool.
      companionHearsInbox = false
    }
    if (!companionHearsInbox) return false
  }
  if (guardSeated === null) {
    const word = typeof e.action === 'string' ? e.action.trim() : ''
    if (!word) return false
    guardSeated = await $.process.run(guardProbeArgv(word), { timeoutMs: 5_000 }).then(
      () => false,
      (error: unknown) => isEarlyRunRefusal(error instanceof Error ? error.message : String(error)),
    )
    if (allowed?.debugPath) hostOf($, allowed.debugPath).debug(`guard probe: ${guardSeated ? "Claude Code's guard holds model calls; Inbox calls are answered at " + RUN_EVENT : 'no guard refused it'}`)
  }
  return guardSeated === true && (await allowedWithoutAsking($, e))
}

/** The session's rules let this call run with no question. `$.tool.check` runs nothing and asks nobody. */
async function allowedWithoutAsking($: Engine, e: any): Promise<boolean> {
  try {
    return (await $.tool.check({ tool: e.tool, input: toolArgsOf(e) })).decision === 'allow'
  } catch {
    return false
  }
}

/**
 * Calls already taken at `tool.run`, by `tool_use_id` (by the event object
 * when it has none), with the first taker's answer. Calls reach this module
 * there only through the companion plugin `plannotator-run`'s `tool.run`
 * hook (apps/hook-run, 2.1.326+), via openForCompanion. Should one call be
 * handed over more than once (a second copy of the companion in the chain, a
 * repeat while the first open runs), the first opens it and every other gets
 * the same answer back without launching anything. The check and the mark
 * happen with no await between them, so a review is never opened twice.
 */
const takenAtRun = new Map<string, { at: number; answer: Promise<object | undefined> }>()
const takenAtRunByEvent = new WeakMap<object, Promise<object | undefined>>()
const TAKEN_AT_RUN_KEEP_MS = 10 * 60_000
const TAKEN_AT_RUN_MAX = 500

function openAtRunOnce(e: any, open: () => Promise<object | undefined>): Promise<object | undefined> {
  const id = typeof e?.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : null
  if (!id) {
    const known = e && typeof e === 'object' ? takenAtRunByEvent.get(e) : undefined
    if (known) return known
    const answer = open()
    if (e && typeof e === 'object') takenAtRunByEvent.set(e, answer)
    return answer
  }
  const now = Date.now()
  const known = takenAtRun.get(id)
  if (known && now - known.at < TAKEN_AT_RUN_KEEP_MS) return known.answer
  const answer = open()
  takenAtRun.set(id, { at: now, answer })
  if (takenAtRun.size > TAKEN_AT_RUN_MAX) {
    for (const [key, entry] of takenAtRun) if (now - entry.at >= TAKEN_AT_RUN_KEEP_MS) takenAtRun.delete(key)
    // Still full: the oldest go first (a Map keeps insertion order).
    for (const key of takenAtRun.keys()) {
      if (takenAtRun.size <= TAKEN_AT_RUN_MAX) break
      takenAtRun.delete(key)
    }
  }
  return answer
}

/**
 * This module load's live mark (run-live.ts), and the store and mark of the `$` its last new instance was made with
 * (`$` itself can't be kept: the engine refuses a module that binds it). `markedLive`: that write went through, so a
 * mark naming another load means this one was replaced.
 */
const MODULE_LOAD = newModuleLoadToken()
let runStore: RunLiveStore | null = null
let runLive: RunLiveMark | null = null
let markedLive = false

/** `$.store` for run-live.ts (the engine refuses `$.store` passed as a value). */
function runStoreOf($: Engine): RunLiveStore {
  return { get: (key) => $.store.get(key), set: (key, value) => $.store.set(key, value) }
}

/** The process's live mark for run-live.ts, in its environment (each variable named as a literal). */
function runLiveMarkOf($: Engine): RunLiveMark {
  return { read: () => $.env.get('PLANNOTATOR_RUN_LOAD'), write: (token) => $.env.set('PLANNOTATOR_RUN_LOAD', token) }
}

/** This load takes the process's live mark: each new instance (session.start, `/clear`, a resume, a fork). */
async function markLiveHere($: Engine): Promise<void> {
  runStore = runStoreOf($)
  runLive = runLiveMarkOf($)
  markedLive = await markRunLive(runLive, MODULE_LOAD)
}

/**
 * The call has a `tool_use_id` another module load (before a reload) already took at `tool.run`: that load's hook
 * answers it in its own chain, so this one opens nothing. Asked only for calls this module would open.
 */
async function takenByAnotherLoad(store: RunLiveStore | null, e: any): Promise<boolean> {
  const id = typeof e?.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : null
  if (!store || !id || takenAtRun.has(id)) return false
  return takenElsewhere(store, id, Date.now())
}

/** Note a call this load opened, off its path. */
function noteTakenHere(store: RunLiveStore | null, e: any): void {
  const id = typeof e?.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : null
  if (store && id) void noteTaken(store, id, Date.now())
}

/** This module would open the call at `tool.run` (its tool, its Inbox tool, or a Bash command it takes over). */
function servesAtRun(e: any): boolean {
  if (toolName && e.tool === toolName) return true
  if (inboxToolName && e.tool === inboxToolName) return true
  return !!allowed?.reviews && e.tool === SHELL_TOOL && !!shellTakeOver(e.command, !!e.agentId)
}

/**
 * The named action `$.plannotatorRun.open({ e, sessionId })` that this module
 * adds in `engine.create` for the companion plugin `plannotator-run`, whose one
 * hook is `tool.run` by name (this module hooks no `tool.run`, #3915, #4752).
 * Each plugin's module has its own global, so the engine's `$` is the only way
 * across. The call is opened through the once-only gate (openAtRunOnce), with
 * the instance of the session the call is in, and its run is reported to that
 * instance (`onToolRan`: a Bash permission prompt is over). The
 * answer is `undefined` (the companion passes the call on) when the mod is
 * off, has no instance for that session, or does not serve the call. The
 * instance exists: the call reached `tool.call` first, which made it. Asked
 * with no `e` (the companion's first step, which finds out the action is
 * here), it answers `undefined` and does nothing.
 */
async function openForCompanion(input: any): Promise<object | undefined> {
  const e = input && typeof input === 'object' ? input.e : null
  if (!e || typeof e !== 'object') return undefined
  const current = mod
  const instance = allowed && current && !current.isDisposed && String(current.session.sessionId) === String(input.sessionId) ? current : null
  if (!instance) return undefined
  if (typeof e.tool_use_id === 'string' && e.tool_use_id) instance.onToolRan(e.tool_use_id)
  if (!servesAtRun(e)) return undefined
  // A module a reload replaced (the engine kept its action): the process's mark names the newer load, so this one
  // opens nothing from its old state and the companion passes the call on. Any doubt opens (run-live.ts).
  if (markedLive && runLive && (await replacedInThisProcess(runLive, MODULE_LOAD))) return undefined
  const store = runStore
  if (await takenByAnotherLoad(store, e)) return undefined
  noteTakenHere(store, e)
  return openAtRunOnce(e, async () => {
    if (toolName && e.tool === toolName) return answerAtRun(await answerModToolWith(instance, e))
    // An Inbox call passed on behind the guard, answered as at tool.call (the call may have cd'd the session since).
    if (inboxToolName && e.tool === inboxToolName) {
      const cwd = instance.session.cwd ? await instance.session.cwd().catch(() => '') : ''
      return answerInboxCallWith(instance, e, cwd)
    }
    if (allowed?.reviews && e.tool === SHELL_TOOL) {
      const command = shellTakeOver(e.command, !!e.agentId)
      if (!command) return undefined
      return answerAtRun(await answerShellCall(instance, command))
    }
    return undefined
  })
}

export function register(on: On) {
  // The named action for the companion plugin (openForCompanion). An engine
  // with no `tool.run` (before 2.1.326) loads this too; nothing calls it there.
  on('engine.create', async ($: Engine, e: any, next: Next) => {
    const built = await next(e)
    return { ...built, plannotatorRun: { open: openForCompanion } }
  })
  on('session.start', async ($: Engine, e: any, next: Next) => {
    // A resumed or cleared conversation reads its context anew.
    if (e?.source === 'resume' || e?.source === 'clear') contextSince = new Date().toISOString()
    const result = await next(e)
    if (e?.source === 'compact' && allowed && mod && !mod.isDisposed) await mod.inbox?.onCompactEnd().catch(() => undefined)
    if (allowed) return result
    try {
      const decided = await resolveAllowed($, e)
      // First, before any request of the mod's own: the plan review switch.
      if (decided) await applyPlanSwitch($, decided)
      // Before `allowed` is set: a turn.start that beats this hook (a
      // --reply-on-resume launch) would build the instance without the Inbox link.
      if (decided) readInboxStartOff(await $.env.get('PLANNOTATOR_INBOX'))
      if (decided?.inboxTool) await registerInboxTool($, decided)
      allowed = decided
      modDecided = true
      if (!allowed) return result
      // The reminder for the plugin's SessionStart `compact` command hook
      // (hooks.json), which prints it after a compaction: the conversation then
      // holds it again after the summary replaced the first prompt's copy. Unset
      // when the reminder is off (a value inherited from a parent Claude Code
      // must not speak for this session).
      await Promise.resolve($.env.set('PLANNOTATOR_INBOX_REMINDER', inboxReminderEnvValue(reminderOn(), inboxToolName, allowed.inboxReminderCustom, allowed.inboxReminderRules))).catch(() => undefined)
    } finally {
      // Decided (or inert): a first prompt the engine may already be raising
      // gets its context now, without waiting for the commands and tools below.
      settleReminderGate(reminderOn() || reminderAfterOn(allowed))
    }
    const instance = await currentMod($)
    if (!instance) return result
    // A module the auto reload loaded says so first (auto-reload.ts); off the hook's path.
    const checkedIn = instance.checkInAfterReload()
    // A headless session keeps the `/plannotator-*` skills: their CLI waits for the decision inside the run.
    if (allowed.reviews) await registerCommands($)
    // Decided once per process, here: the tool list is part of Claude's
    // prompt, so this tool never changes under a running session.
    if (allowed.agentTool) await registerTool($)
    void checkedIn.then((reloaded) => {
      if (!reloaded || !allowed) return
      const registered = (!allowed.agentTool || toolName !== null) && (!allowed.inboxTool || inboxToolName !== null || silentInboxSpec !== null)
      return instance.autoReload?.noteTools(registered)
    }).catch(() => undefined)
    // After the commands and the tool, and never holding them: a safety net only (a
    // refusal leaves no timer, and the next turn's end tries again).
    void startSelfHeal($).catch(() => undefined)
    return result
  })

  on('session.end', async ($: Engine, e: any, next: Next) => {
    // Stop delivering for the session that ended; its open reviews stay in
    // the store and reattach if it is resumed. Only this instance's own
    // session, defensively: an end naming another session or a subagent
    // (none on 2.1.318, whose session.end names this session) would leave it
    // disposed with nothing polling the Inbox until the next turn.
    // Decided from the event first, so the dispose (the lease release, the
    // hand-off writes) goes out at once, inside the hook's time bound; the
    // process's own id is asked only when the event names another one.
    const current = mod && !mod.isDisposed ? mod : null
    let disposes = disposesOnSessionEnd(current ? current.session : null, e)
    if (current && !disposes && !e?.agentId && typeof e?.sessionId === 'string') {
      const processSessionId = await Promise.resolve()
        .then(() => $.session.id())
        .then(String, () => '')
      disposes = disposesOnSessionEnd(current.session, e, processSessionId)
    }
    if (current && disposes && !current.isDisposed) {
      current.dispose()
      endedAt = await Promise.resolve()
        .then(() => $.clock.now())
        .then(Number, () => Date.now())
    }
    if (allowed?.debugPath) {
      hostOf($, allowed.debugPath).debug(
        `session.end: sessionId ${String(e?.sessionId ?? 'none')}, agentId ${String(e?.agentId ?? 'none')}, reason ${String(e?.reason ?? 'none')}; ${current ? (disposes ? `disposed ${current.session.sessionId}` : `kept ${current.session.sessionId}`) : 'no live instance'}`,
      )
    }
    return next(e)
  })

  // The session's open Inbox threads after a compaction: the plugin's
  // SessionStart `compact` command hook prints PLANNOTATOR_INBOX_REMINDER, so
  // the value is made fresh here, before the compaction installs, as the
  // reminder plus the thread list (inboxReminderWithThreads), or the reminder
  // alone when there is none or the Inbox did not answer in time. The ids then
  // come from the Inbox, not from the summary the model wrote for itself. Not
  // for `precompute` (it installs nothing; the compaction that uses it comes
  // through here again) nor a subagent's compaction. Claude Code 2.1.314's
  // cc-plugin-sec-default sends this event past user plugins too, so guarded
  // users get the plain reminder session.start set, without the list, and
  // Claude Code prints "its session.compact hook was skipped" at the first
  // compaction of a session (#2243, a known gap). Bounded (INBOX_SESSION_THREADS_TIMEOUT_MS); never
  // starts the Inbox; never fails the compaction. The list leaves the
  // environment at the next main-loop step or turn (plainReminderAgain): the
  // hook runs as the compaction installs, before either. Read before next(e),
  // not alongside it: whether the command hook runs inside next(e) is the
  // engine's, and a reused precomputed summary installs at once.
  on('session.compact', async ($: Engine, e: any, next: Next) => {
    const main = e?.trigger !== 'precompute' && !e?.agentId
    // A wake refused around a compaction is tried again once it is installed (inbox-wake-hold.ts).
    const inbox = main && allowed && mod && !mod.isDisposed ? mod.inbox : null
    if (inbox) await inbox.onCompactStart().catch(() => undefined)
    // Its context starts fresh: a coordinator is given its rules again (INBOX_CONTEXT_SINCE_POLL_FIELD).
    if (main) contextSince = new Date().toISOString()
    if (e?.trigger !== 'precompute' && !e?.agentId && allowed && inboxOffState().off) {
      if (!inboxSilent()) await Promise.resolve($.env.set('PLANNOTATOR_INBOX_REMINDER', INBOX_OFF_AGENT_TEXT)).catch(() => undefined)
    } else if (e?.trigger !== 'precompute' && !e?.agentId && reminderOn() && allowed && inboxToolName) {
      try {
        const reminder = inboxReminderEnvValue(true, inboxToolName, allowed.inboxReminderCustom, await freshReminderRules($, allowed))
        if (reminder) {
          const threads = await readSessionThreads(
            hostOf($, allowed.debugPath),
            allowed.dataDir,
            inboxSessionOf(allowed, String(await $.session.id())),
            await inboxProjectFolderOf($),
            inboxToolName,
          )
          await Promise.resolve($.env.set('PLANNOTATOR_INBOX_REMINDER', inboxReminderWithThreads(reminder, threads))).catch(() => undefined)
          reminderWithThreadsSet = threads !== null
        }
      } catch {
        // The reminder session.start set stays.
      }
    }
    try {
      return await next(e)
    } finally {
      // Also when the compaction failed: a start left open would count every later refusal as the compaction's.
      if (inbox) await inbox.onCompactEnd().catch(() => undefined)
      // A timer the engine ended around the compaction: the self-heal is armed again (never a second one).
      if (main && allowed && healTimer) void startSelfHeal($).catch(() => undefined)
    }
  })

  // Matched by name: an unmatched hook makes the engine credit Plannotator on every plugin's command answer.
  on('command.run', { command: [...Object.keys(COMMANDS), INBOX_COMMAND.name] }, async ($: Engine, e: any, next: Next) => {
    const name: string = typeof e.command === 'string' ? e.command : ''
    if (name === INBOX_COMMAND.name && allowed && !inboxToolName && !silentInboxSpec && inboxSilent() && inboxOffArgument(e.args) === 'on') {
      endInboxSilence()
      inboxOffState().off = false
    }
    const offWord = name === INBOX_COMMAND.name && allowed && (inboxToolName || silentInboxSpec) ? inboxOffArgument(e.args) : null
    if (offWord) {
      const instance = await currentMod($)
      if (instance) return await answerInboxOff($, instance, offWord)
    }
    if (!allowed?.reviews || (!isModCommand(name) && name !== INBOX_COMMAND.name)) return next(e)
    const instance = await currentMod($)
    if (!instance) return next(e)
    // `/plannotator-inbox`: open the Inbox and say where it is; no review opens.
    // Opened, the model also gets the Inbox briefing as hidden context (no
    // turn starts; the person sees only the address): people type the command
    // to teach their agent the Inbox. `context` on a hook's own answer is on
    // every engine the mod loads on (checked in the 2.1.287 binary). A former
    // gap, the mod's own command typed while Claude works dropping `context`
    // on the mid-turn path, is on 2.1.287 through 2.1.312 only (the mod loads
    // there again; inbox-foundation.md). The installer's skill holds the name,
    // so a queued command takes the normal path.
    if (!isModCommand(name)) return await instance.openInbox(inboxToolName, !inboxSilent())
    const spec = COMMANDS[name]
    const text = await instance.runCommand(spec.kind, typeof e.args === 'string' ? e.args : '')
    return { text }
  })

  // The session's name (see the header). Matched by name, as above, so at most
  // these two commands' answers are touched. It hands the engine's answer back as
  // it is, and a real session on 2.1.316, the one version this was watched on,
  // showed no credit line on `/rename` or `/clear`. The engine's command runs and
  // answers whatever `$` does: a read that throws or a store that never settles
  // costs the label, never `/clear`. After `next`: a command that threw named
  // nothing, and `/clear` has moved the session id by then. Before session.start
  // has decided too, since a first `/rename` can beat it; once it said no (the mod
  // off, `-p`) nothing polls, so nothing is written.
  // Auto reload (auto-reload.ts): our own `/reload-plugins plannotator` run's plain "Reloaded: …" row
  // draws as nothing. The echo above it stays: Claude Code never asks a plugin's render hook about a row
  // its own code raised (seen live on 2.1.319: "ui.render skipped: re-entry"). A warning, an error or a
  // reload the person typed draws as always. The row is drawn by the module the reload loaded, often
  // before its session.start has decided, so it is hidden until a decision says the mod is off.
  on('ui.render', { component: 'CommandOutput', props: { command: 'reload-plugins' } }, ($: Engine, e: any, next: Next) =>
    (allowed || !modDecided) && hidesReloadOutput(e?.props ?? {}) ? { type: 'Box' } : next(e),
  )

  on('command.run', { command: [...INBOX_SESSION_NAME_COMMANDS] }, async ($: Engine, e: any, next: Next) => {
    const before = await Promise.resolve()
      .then(() => $.session.id())
      .then(String, () => '')
    const result = await next(e)
    if (before && (allowed || reminderGateValue === null)) await withinMs($, SESSION_NAME_WRITE_MS, () => noteSessionName($, e, before))
    return result
  })

  // What waits on the person where the session runs (terminal-prompts.ts), for the Inbox's Agents list, read only
  // from hooks the mod has anyway and never changing an answer (no wildcard, no hook on another tool's permission):
  // an AskUserQuestion call is a question until its `tool.call` settles (the dialog is inside it); a Bash call whose
  // `tool.check` (the Bash-matched hook below) said `ask` is a permission until it runs (`tool.run`, which the
  // companion plugin's hook reports through openForCompanion, 2.1.326+) or settles. No other tool's permission prompt
  // is seen, so none is told.
  // The body stays inline: Claude Code's check of this module follows `$` only into functions at the top of the file.
  // Rolling lines: the main loop's steps, where a subagent is the one step of its call; a subagent has lines of its
  // own while the Inbox shows subagents (subagents.ts).
  const stepLink = () => (allowed && mod && !mod.isDisposed && mod.inbox?.wantsSteps ? mod.inbox : null)
  const subagentLink = (id: unknown): StepSink | null => {
    const feed = allowed && mod && !mod.isDisposed && typeof id === 'string' && id ? mod.inbox?.subagents : null
    return feed?.on ? { step: (event) => feed.step(id as string, event) } : null
  }
  on('tool.call', async ($: Engine, e: any, passOn: Next) => {
    const step = stepThrough(e?.agentId ? subagentLink(e.agentId) : stepLink(), e, passOn)
    const next = step.next
    const callId = typeof e?.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : null
    const candidate = allowed && callId && (e.tool === ASK_QUESTION_TOOL || e.tool === SHELL_TOOL) ? mod : null
    const watching = candidate && !candidate.isDisposed ? candidate : null
    if (watching && callId && e.tool === ASK_QUESTION_TOOL) await watching.onQuestionAsked(callId, typeof e.agentId === 'string' ? e.agentId : undefined).catch(() => undefined)
    // A subagent's start: the Inbox ids its prompt names tell the Inbox which thread it works for (subagents.ts).
    if (allowed && mod && !mod.isDisposed && (e?.tool === 'Agent' || e?.tool === 'Task')) mod.inbox?.subagents.prompted(e.description, e.prompt)
    try {
      // Claude's `plannotator` tool: answered here, with the same detached
      // launch the slash commands use. No other hook or core runs for it,
      // unless Claude Code's guard holds the launch until the call is allowed:
      // then it goes on to the session's permission check and opens at tool.run.
      if (allowed && toolName && e.tool === toolName) {
        const answer = await answerModTool($, e)
        return heldUntilAllowed($, e, answer) ? await next(e) : answer
      }
      // `plannotator_inbox`: the Inbox tool the call names, through the Inbox's
      // /mcp, with this session's working folder and id filled in (inbox.ts).
      // Behind Claude Code's guard it goes to the session's check instead and is answered at tool.run, where the
      // guard has forgotten it; answered here, the guard would hold it until the person types (early-run.ts).
      if (allowed && inboxToolName && e.tool === inboxToolName) {
        if (await inboxCallWaitsForCheck($, e)) return await next(e)
        const instance = await currentMod($)
        if (!instance) return { deny: 'The Plannotator Inbox is not connected in this session; use the plannotator inbox mcp server instead.' }
        return await answerInboxCallWith(instance, e, String(await $.session.cwd()))
      }
      // Claude running `plannotator annotate|review|last` in Bash on the main
      // loop: the same launch and result as the tool (take-over.ts); anything
      // the tool cannot represent, and every subagent's command, runs as written.
      if (allowed?.reviews && e.tool === SHELL_TOOL) {
        // A worktree move in this turn moved the project: the command's `plannotator inbox call` / `card` follow it
        // (written only on a change).
        const current = mod
        if (current && !current.isDisposed) await withinMs($, SESSION_PROJECT_EXPORT_MS, () => current.exportSessionProject())
        const input = shellTakeOver(e.command, !!e.agentId)
        if (!input) return await next(e)
        const instance = await currentMod($)
        if (!instance) return await next(e)
        const answer = await answerShellCall(instance, input)
        // Held by Claude Code's guard until allowed: the session checks the command, tool.run opens it (it never runs).
        return heldUntilAllowed($, e, answer) ? await next(e) : answer
      }
      // Only the main loop's ExitPlanMode: a subagent's keeps the classic flow.
      if (!allowed?.planReview || e.tool !== PLAN_TOOL || e.agentId) {
        if (allowed?.debugPath && e.tool === PLAN_TOOL) hostOf($, allowed.debugPath).debug(`ExitPlanMode (${e.agentId ? 'subagent' : 'main'}): passed on (${planPassReason(allowed)})`)
        return await next(e)
      }
      const instance = await currentMod($)
      if (!instance) return await next(e)
      const answer = await instance.onPlanCall({ tool_use_id: e.tool_use_id, plan: e.plan, planFilePath: e.planFilePath })
      if (allowed.debugPath) hostOf($, allowed.debugPath).debug(`ExitPlanMode (main): ${'deny' in answer ? "the mod's review (denied while it waits)" : 'an approved plan; passed on'}`)
      if ('deny' in answer) return { deny: answer.deny }
      try {
        return await next(e)
      } finally {
        await instance.onPlanCallSettled(e.tool_use_id)
      }
    } finally {
      if (watching && callId) watching.onToolSettled(callId)
      step.settled()
    }
  })

  // No `tool.run` hook here, and no glob (`tool.*`, `*`): this module names no
  // `tool.run`, which Claude Code before 2.1.326 refuses (the whole module),
  // and a glob puts the module in the chain of every event it matches, so
  // where Claude Code's guard sends an organization's `tool.describe` or
  // `tool.offer` past the user tier, every session printed "plannotator: its
  // tool.describe hook was skipped" (#4752). A held call is opened at
  // `tool.run` by the companion plugin `plannotator-run` (apps/hook-run),
  // whose one hook is `tool.run` by name, through `$.plannotatorRun.open`
  // (openForCompanion). Without the companion, on Claude Code 2.1.326-2.1.328
  // as from 2.1.329, a held call of the tool gets "no hook answered this call"
  // and a held Bash take-over runs as written (claude-code-mod.md, "Behind
  // Claude Code's guard").

  // Matched on ExitPlanMode alone (#2159): a plugin seated above that sends
  // classic.PermissionRequest past this mod (cc-plugin-sec-default) makes the
  // engine print "its classic.PermissionRequest hook was skipped" for every
  // tool the hook is selected for. Unmatched, that was every permission prompt
  // of every tool. Matched, the engine never selects it for another tool, and
  // a skip during a plan approval is answered by the record plan.ts writes.
  on('classic.PermissionRequest', { tool_name: PLAN_TOOL }, async ($: Engine, e: any, next: Next) => {
    const instance = mod
    // A subagent's ExitPlanMode keeps the classic hook (its tool.call was not ours).
    if (!instance || instance.isDisposed || !allowed?.planReview || e.tool_name !== PLAN_TOOL || e.agent_id) {
      if (allowed?.debugPath && e.tool_name === PLAN_TOOL) hostOf($, allowed.debugPath).debug(`ExitPlanMode permission request (${e.agent_id ? 'subagent' : 'main'}): passed on (${planPassReason(allowed)})`)
      return next(e)
    }
    const decision = instance.onPlanPermission(typeof e.tool_use_id === 'string' ? e.tool_use_id : undefined, e.tool_input)
    if (allowed.debugPath) hostOf($, allowed.debugPath).debug(`ExitPlanMode permission request (main): ${decision ? `${String(decision.behavior)}, the approved plan` : 'no approved plan; passed on'}`)
    // Answered here, without next(e): the plugin's own classic command hook
    // below never runs for this call, so it cannot open a second review.
    return decision ? { decision } : next(e)
  })

  // CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS (skip-rm-prompts.ts):
  // Plannotator's plan hook turns the variable off, so where it would have
  // waived a removal prompt in bypass mode, the mod answers that prompt with
  // allow. The `tool.check` hook only watches the call's own verdict (which
  // rule, hook or plugin asked); the person's own rules, a hook that asked on
  // the call, and every PermissionRequest hook that could run for Bash (the
  // person's or an enabled plugin's) win.
  on('tool.check', { tool: SHELL_TOOL }, async ($: Engine, e: any, next: Next) => {
    const verdict = await next(e)
    if (!allowed || typeof e.tool_use_id !== 'string') return verdict
    removalAsks.note(removalAskKey(e.agentId, e.input), verdict)
    // A permission prompt for this Bash call (terminal-prompts.ts): the verdict is read, never changed.
    const watching = mod
    if (verdict?.decision === 'ask' && watching && !watching.isDisposed && !answeredByUs(e)) await watching.onToolAsked(e.tool_use_id, typeof e.agentId === 'string' ? e.agentId : undefined).catch(() => undefined)
    if (allowed.debugPath && verdict?.decision === 'ask' && isEnvOn(await $.env.get('CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'))) {
      const by = ['rule', 'hook', 'setting', 'plugin'].filter((key) => verdict[key]).map((key) => `${key} ${verdict[key]}`)
      hostOf($, allowed.debugPath).debug(`Bash ask (${e.agentId ? 'subagent' : 'main'}): ${String(verdict.reason ?? '').slice(0, 80)}${by.length ? ` [${by.join(', ')}]` : ''}`)
    }
    return verdict
  })

  // A call one of our own hooks answers, however long that takes, is not a prompt in the terminal: ExitPlanMode (the
  // plan review opens in the browser, through the mod or the classic hook), the mod's own tools, and a Bash command the
  // mod takes over. Never noted as a permission prompt.
  function answeredByUs(e: any): boolean {
    const tool = typeof e?.tool === 'string' ? e.tool : ''
    if (tool === PLAN_TOOL || (toolName && tool === toolName) || (inboxToolName && tool === inboxToolName)) return true
    if (tool === SHELL_TOOL) {
      const command = typeof e?.input?.command === 'string' ? e.input.command : typeof e?.command === 'string' ? e.command : ''
      return !!command && !!shellTakeOver(command, !!e.agentId)
    }
    return false
  }

  on('classic.PermissionRequest', { tool_name: SHELL_TOOL }, async ($: Engine, e: any, next: Next) => {
    if (!allowed || e.tool_name !== SHELL_TOOL) return next(e)
    let why = ''
    const flag = () => $.settings.read({ source: 'flag' })
    const readText = async (path: string) => {
      if (!(await $.fs.exists(path))) return null
      const text = await $.fs.read(path)
      if (typeof text !== 'string') throw new Error(`unreadable: ${path}`)
      return text
    }
    const configDir = async () => {
      const home = await homeOf($)
      return (await $.env.get('CLAUDE_CONFIG_DIR')) || (home ? `${home.replace(/[\\/]+$/, '')}/.claude` : null)
    }
    const removal = await answerRemovalPrompt(e, removalAsks, {
      // The Inbox's own record decides in its launches: never the session's env, which a repo or an .envrc can set.
      launch: () => askInboxForLaunch({ flag, session: () => $.session.id(), readText, fetch: (url, init) => $.http.fetch(url, init) }),
      variable: () => $.env.get('CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'),
      childSession: () => $.env.get('CLAUDE_CODE_CHILD_SESSION'),
      settings: () => $.settings.read(),
      configDir,
      readText,
      // Claude Code's own verdict for one part of a several-parts command; nothing runs.
      check: (command) => $.tool.check({ tool: SHELL_TOOL, input: { command } }),
    }, (reason) => {
      why = reason
    })
    // A command the person chose "Always allow" for in this repo, on an Inbox card (remembered-permission.ts).
    const remembered = removal ? null : await answerRememberedPrompt(e, { dataDir: allowed.dataDir, folder: () => inboxProjectFolderOf($).catch(() => null), settings: () => $.settings.read(), configDir, readText, fetch: (url, init) => $.http.fetch(url, init) })
    const answer = removal ?? remembered
    const debugPath = allowed.debugPath
    if (debugPath && remembered) hostOf($, debugPath).debug(`Bash prompt (${e.agent_id ? 'subagent' : 'main'}): allowed, the person's Always allow for this repo`)
    if (debugPath && (removal || isEnvOn(await $.env.get('CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS')) || launchOfFlagSettings(await flag().catch(() => null)))) {
      hostOf($, debugPath).debug(`removal prompt (${e.agent_id ? 'subagent' : 'main'}, ${String(e.permission_mode)}): ${removal ? 'allowed, as the switch asks' : `left to the dialog${why ? `: ${why}` : ''}`}`)
    }
    return answer ? { decision: answer } : next(e)
  })

  on('prompt.submit', async ($: Engine, e: any, next: Next) => {
    const instance = allowed ? mod : null
    const live = !!instance && !instance.isDisposed
    // A prompt typed (or delivered) while a turn ran carries that turn's id:
    // when the turn is a question's and a person sent it, the rest of the turn
    // answers this prompt instead (turns.ts, take-over). Streaming stops HERE,
    // before the hooks beneath run, so a slow one cannot let the next step
    // through; it resumes if one of them drops the prompt.
    const origin = e.origin
    const ref = {
      fromUs: !!origin && origin.kind === 'plugin' && origin.name === PLUGIN_NAME,
      ...(typeof e.turnId === 'string' ? { turnId: e.turnId } : {}),
      ...(origin && typeof origin.kind === 'string' ? { originKind: promptOriginKind(origin.kind, !!allowed?.panel || !!allowed?.t3Thread || allowed?.kind === 'desktop') } : {}),
    }
    // A coordinator hears of its agents in batches: what one of them wrote with SendMessage waits in its inbox
    // (inbox-coordinator-outside.ts), once the Inbox has it for good. In any doubt it goes in as always.
    if (live && PEER_ORIGINS.has(ref.originKind ?? '') && typeof e.text === 'string' && instance.inbox) {
      const asked = instance.inbox.keepMessage(e.text).catch(() => false)
      if (await withinMs($, KEEP_MESSAGE_MS, () => asked)) return { drop: KEPT_MESSAGE_TEXT }
    }
    if (live) instance.onPromptSubmitting(ref)
    // The Inbox reminder (#2243): the conversation's first prompt here carries
    // it as context; a resumed conversation's first prompt carries the
    // session's open Inbox threads, plus the reminder when no record says its
    // first prompt had it. Once per conversation in this process, counted once
    // the prompt entered.
    let entering = e
    let reminderFor: ReminderConversation | null = null
    let recordFor: string | null = null
    const offNow = inboxOffState()
    const owedSent = !ref.fromUs && allowed && inboxToolName && e.isMeta !== true ? offNow.owed : null
    const offId = !ref.fromUs && allowed && inboxToolName && offNow.off && e.isMeta !== true && !e.command ? await Promise.resolve($.session.id()).then(String, () => null) : null
    const toldId = offId && !offNow.told.has(offId) && owedSent !== INBOX_OFF_AGENT_TEXT ? offId : null
    const offTexts = [...(owedSent ? [owedSent] : []), ...(toldId ? [INBOX_OFF_AGENT_TEXT] : [])]
    let reminderTexts: string[] = []
    // Classified at first sight, whatever session.start has decided yet: a
    // first prompt that outwaits the gate must not leave the conversation to
    // be read as resumed once its first answer exists.
    const sightId = !ref.fromUs && reminderGateValue !== false ? await Promise.resolve($.session.id()).then(String, () => null) : null
    const sight = sightId ? reminderConversation(sightId) : null
    const sightResumed = sight ? noteConversationStart($, sight) : null
    // A prompt typed while session.start is still deciding waits for it (bounded).
    if (sight && sightId && sightResumed && (await reminderGateDecided($)) === true && inboxToolName && allowed) {
      try {
        const sessionId = sightId
        const state = sight
        const resumed = await sightResumed
        const settings = allowed
        const toolName = inboxToolName
        const isMeta = e.isMeta === true
        const command = !!e.command
        // The store is read only for a resumed conversation's first prompt here.
        const recorded = resumed && !state.delivered && !isMeta && !command ? await reminderRecorded($, sessionId) : false
        const carries = inboxFirstPromptContext({ delivered: state.delivered, resumed, recorded, isMeta, command })
        const off = offNow.off
        const texts: string[] = []
        if (carries?.reminder && !off) texts.push(inboxReminderFor(settings.inboxReminderCustom, toolName, { rules: await freshReminderRules($, settings) }))
        if (carries?.threads && !off) {
          const threads = await withinMs($, SESSION_THREADS_RESUME_MS, async () =>
            readSessionThreads(hostOf($, settings.debugPath), settings.dataDir, inboxSessionOf(settings, sessionId), await inboxProjectFolderOf($), toolName),
          )
          if (threads) texts.push(threads)
        }
        if (carries && !off) reminderFor = state
        if (carries?.reminder && !off) recordFor = sessionId
        reminderTexts = texts
      } catch {
        reminderTexts = []
        reminderFor = null
        recordFor = null
      }
    }
    // The Orca doorbell: the reply waiting here goes in with it, and the note says the mail needs no answer.
    const doorbell = !ref.fromUs && e.isMeta !== true && !e.command ? await orcaDoorbellOf($, e.text) : null
    const added = [...offTexts, ...reminderTexts, ...(doorbell ? [inboxOrcaDoorbellContext(doorbell.take?.words ?? null)] : [])]
    if (added.length > 0) entering = { ...e, context: [...(Array.isArray(e.context) ? e.context : []), ...added] }
    let result
    try {
      result = await next(entering)
    } catch (error) {
      await doorbell?.take?.entered(false)
      if (live) instance.onPromptDropped(ref)
      throw error
    }
    // Not awaited: the turn never waits on the Inbox's acknowledgement.
    void doorbell?.take?.entered(!!result && typeof result.text === 'string')
    // Entered: the conversation has its first prompt's context now (a dropped prompt does not), or, resumed with no open thread, needs none.
    if (offTexts.length > 0 && result && typeof result.text === 'string') {
      if (owedSent && offNow.owed === owedSent) offNow.owed = null
      if (toldId) offNow.told.add(toldId)
      if (owedSent === INBOX_OFF_AGENT_TEXT && offId) offNow.told.add(offId)
    }
    if (reminderFor && result && typeof result.text === 'string') {
      reminderFor.delivered = true
      if (recordFor) await recordReminder($, recordFor).catch(() => undefined)
    }
    if (!live || instance.isDisposed) return result
    if (result && typeof result.text === 'string') {
      // Every prompt seen here is someone else's (the engine skips our hooks
      // for prompts our own code submitted): its turn is never a question's.
      instance.onPromptEntered({ ...ref, text: result.text })
    } else {
      instance.onPromptDropped(ref)
    }
    return result
  })

  on('turn.start', async ($: Engine, e: any, next: Next) => {
    if (!e.agentId) await plainReminderAgain($)
    ;(e.agentId ? subagentLink(e.agentId) : stepLink())?.step({ kind: 'turn_start' })
    if (e.agentId && subagentLink(e.agentId) && mod?.inbox?.subagents.told && reminderOn()) await tellSubagent($, e.agentId)
    // A main turn no prompt.submit of ours saw start (our own plugin turns):
    // the conversation is classified here, before its first answer exists,
    // whatever session.start has decided yet.
    if (!e.agentId && reminderGateValue !== false) {
      await Promise.resolve($.session.id())
        .then((id: unknown) => noteConversationStart($, reminderConversation(String(id))))
        .catch(() => undefined)
    }
    // The Inbox turned on here since this session started: it links now, before the turn's first request.
    if (!e.agentId) await linkLateInbox($).catch(() => undefined)
    if (allowed && typeof e.turnId === 'string') {
      const instance = await currentMod($).catch(() => null)
      // A subagent's start carries its id: the controller counts only the main loop's turns.
      if (instance) await instance.onTurnStart(e.turnId, typeof e.text === 'string' ? e.text : '', typeof e.agentId === 'string' ? e.agentId : undefined)
      // A /cd since the last turn moved the project: the shell's Inbox commands follow it.
      if (instance && !e.agentId) await withinMs($, SESSION_PROJECT_EXPORT_MS, () => instance.exportSessionProject())
    }
    return next(e)
  })

  on('turn.step', async function* ($: Engine, e: any, next: Next) {
    if (!e.agentId) {
      mainEffort = effortLevelOf(e.effort)
      await plainReminderAgain($)
    }
    const instance = allowed ? mod : null
    // A model request of this loop: whatever it waited on in the terminal was answered (terminal-prompts.ts).
    if (instance && !instance.isDisposed) instance.onLoopStep(typeof e.agentId === 'string' ? e.agentId : undefined)
    // A main-loop model request is going out: a reply Send now put into the turn is in it (inbox.ts).
    if (instance && !instance.isDisposed && !e.agentId && typeof e.turnId === 'string') instance.onMainStep(e.turnId)
    const tap = stepTap(e.agentId ? subagentLink(e.agentId) : stepLink())
    if (!instance || !instance.turns.ownsTurn(e.turnId)) {
      if (!instance || instance.isDisposed || e.agentId || typeof e.turnId !== 'string') return yield* tap(next(e))
      // A main-loop response: only its stop reason is read (a safety classifier's stop is `refusal`); every chunk passes on as it came.
      const stream = tap(next(e))
      let step = await stream.next()
      try {
        while (!step.done) {
          const chunk = step.value
          if (chunk && chunk.kind === 'stop') instance.onMainStepStop(e.turnId, typeof chunk.stopReason === 'string' ? chunk.stopReason : null)
          yield chunk
          step = await stream.next()
        }
      } finally {
        // Closed early (the turn was interrupted): the engine's stream is closed too, as `yield*` would.
        if (!step.done) await stream.return?.(undefined)
      }
      return step.value
    }
    // A question's turn that someone else's prompt entered settles here: this
    // request carries their prompt, so nothing it says is the question's answer.
    instance.onTurnStep(e.turnId)
    if (!instance.turns.ownsTurn(e.turnId)) return yield* tap(next(e))
    const stream = tap(next(e))
    let step = await stream.next()
    while (!step.done) {
      const chunk = step.value
      if (chunk && chunk.kind === 'text' && typeof chunk.text === 'string') instance.turns.onText(e.turnId, chunk.text)
      else if (chunk && chunk.kind === 'tool' && typeof chunk.name === 'string') instance.turns.onTool(e.turnId, chunk.name)
      else if (chunk && chunk.kind === 'stop') instance.onTurnStepStop(e.turnId, typeof chunk.stopReason === 'string' ? chunk.stopReason : null)
      yield chunk
      step = await stream.next()
    }
    return step.value
  })

  on('turn.complete', async ($: Engine, e: any, next: Next) => {
    ;(e.agentId ? subagentLink(e.agentId) : stepLink())?.step({ kind: 'turn_end' })
    // A subagent's last words are what it hands back. Not from `agent.report`: before 2.1.329 an engine refuses the
    // whole module for naming it. One that only waits ends its turn too; its next end's words take the place of these.
    if (e.agentId && typeof e.answer === 'string' && e.isAborted !== true && allowed && mod && !mod.isDisposed) mod.inbox?.subagents.report(String(e.agentId), e.answer)
    if (allowed && mod && !mod.isDisposed && !e.agentId && typeof e.turnId === 'string') {
      await mod.onTurnComplete(e.turnId, typeof e.answer === 'string' ? e.answer : '', e.isAborted === true)
    }
    // The session goes idle: a self-heal timer the engine ended is armed again (never a second one).
    if (allowed && healTimer) void startSelfHeal($).catch(() => undefined)
    return next(e)
  })
}
