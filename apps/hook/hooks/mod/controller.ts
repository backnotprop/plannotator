/**
 * The Plannotator mod's state for one Claude Code session: the reviews it has
 * open, the plan approval waiting for Claude's next ExitPlanMode, delivery of
 * decisions as plugin turns, and the "Ask this session" bridges.
 *
 * Every engine call goes through `Host` (built from `$` in register.ts), so
 * bun tests drive this class with a host made of memory.
 */

import { AutoReload } from './auto-reload'
import { BRIDGE_HOST, BRIDGE_MODES, bridgeBaseUrl, createBridge, type BridgeEnd, type BridgeHandle, type BridgeSendCommand } from './bridge'
import { deliveryFor, legacyResult, parseHostResult, sendDeliveryFor, type HostResultRecord, type SessionKind } from './delivery'
import { isEarlyRunRefusal } from './early-run'
import { PromptDropped, type Host, type HttpResult } from './host'
import { inboxAgentProjectEnvValue, InboxLink, inboxSessionProjectEnvValue, sessionProjectFolder, type InboxAgentIdentity, type InboxLaunchReminder, type InboxOwnerAnswer } from './inbox'
import { isAbsolutePath } from './paths'
import { inboxCommandBriefing, type InboxPlace, type InboxToolInfo } from './inbox-contract'
import {
  aliveArgv,
  hostPidArgv,
  CLAIM_EXIT,
  claimArgv,
  cleanupArgv,
  rearmArgv,
  takeResultArgv,
  stopArgv,
  STOP_EXIT,
  cliArgvFor,
  failedText,
  fileIn,
  INBOX_OPEN_TIMEOUT_MS,
  inboxOpenAnswer,
  inboxOpened,
  inboxOpenArgv,
  isSeveralFilePaths,
  launchArgv,
  launchDirOf,
  modTargetFor,
  openedText,
  parseReadyFile,
  pickerFile,
  planApprovalPathOf,
  privateDirArgv,
  pruneArgvs,
  RECENT_MESSAGES_SUBJECT,
  removeFileArgv,
  recentAssistantTexts,
  SETTLED_BY,
  SETTLED_DIR,
  SETTLED_RESULT,
  subjectFor,
  subjectFromServerTarget,
  wordsOf,
} from './launch'
import {
  approvedPermissionDecision,
  CLASSIC_PLAN_RETRY_TEXT,
  CLASSIC_PLAN_REVIEW_TEXT,
  cliLacksModPlan,
  decidingDenyText,
  isTrustablePlanPath,
  MAX_PLAN_FILE_BYTES,
  normalizePlanForHash,
  planApprovalRecord,
  planCallAction,
  planWaitingStatus,
  revisedDenyText,
  revisionPendingDenyText,
  unchangedDenyText,
  waitingDenyText,
  type OpenPlanReview,
  type PendingApproval,
} from './plan'
import {
  isOlderCliBundleRefusal,
  isOlderCliTailscaleRefusal,
  parsePlannotatorToolInput,
  parsePlannotatorToolLoopInput,
  plannotatorToolRepliedText,
  PLANNOTATOR_TOOL_LOOP_UNAVAILABLE_TEXT,
  type PlannotatorToolLoopInput,
  plannotatorDecisionSubject,
  plannotatorDistinctSubjects,
  plannotatorSameTarget,
  plannotatorBundleSubject,
  plannotatorSessionId,
  plannotatorToolArgs,
  plannotatorToolCloseText,
  plannotatorToolListText,
  plannotatorToolOpenedText,
  plannotatorToolTargets,
  plannotatorUnknownSessionText,
  PLANNOTATOR_TOOL_BUNDLE_UNAVAILABLE_TEXT,
  PLANNOTATOR_TOOL_TAILSCALE_UNAVAILABLE_TEXT,
  PLANNOTATOR_TOOL_CLOUDFLARE_ACCESS_UNAVAILABLE_TEXT,
  scriptOnlyAnnotateFlag,
  scriptOnlyAnnotateFlagText,
  type PlannotatorCloseOutcome,
  type PlannotatorSessionSummary,
  type PlannotatorTarget,
} from './tool'
import { TurnTracker, type EnteredPrompt } from './turns'
import { TerminalPrompts } from './terminal-prompts'

/** Persisted in `$.store` so open reviews reattach after a restart or `--resume`. */
export interface LaunchRecord {
  id: string
  sessionId: string
  kind: SessionKind
  dir: string
  /** How the launch is named now: `baseSubject`, told apart from same-named open launches. */
  subject: string
  /** The subject before same-named launches were told apart (`plannotatorDistinctSubjects`). */
  baseSubject?: string
  /**
   * What the launch shows, in full. From the ready file when the CLI names it
   * (`targetFromServer`), else the mod's own resolution of the words: the
   * fallback a decision from an older CLI (no `target` in its record) is named by.
   */
  target?: string | string[]
  /** `target` came from the server's ready file, not the mod's guess. */
  targetFromServer?: boolean
  startedAt: number
  url?: string
  port?: number
  /** Plan: the version shown in the copy. */
  version?: number
  /** Plan: the last revision sequence written to revision.json. */
  revisionSeq?: number
  /** The pull-bridge token this launch's server was started with. */
  bridgeToken?: string
  /**
   * Opened by Claude's `plannotator` tool with `gate: true`: Claude was told
   * to wait for the sign-off, so a bare approval is delivered as a turn (the
   * slash command's bare approval only logs).
   */
  deliverApproval?: boolean
  /**
   * Claude closed this review (the `plannotator` tool's `close`): nothing is
   * delivered for it, and it is gone from `list` and the status line while
   * the server shuts down.
   */
  closedByAgent?: boolean
  /** The ready file's `tailnet` (a `--tailscale` session of a CLI that keeps Ask this session there, #2166). */
  tailnet?: { ask: boolean }
  /** Opened by the tool with `tailscale: true`: a ready line without `tailnet` means a CLI too old for it. */
  tailscaleAsked?: boolean
  /**
   * The review loop: the person ended this review (its decision is Claude's)
   * and its server stays up while its tab may reopen it (`reopenable` on the
   * record). Watched still, for the bridge and its next decision, but no
   * longer open: not in `list` or the status line. A `reopen` send opens it
   * again; its server stopping is the quiet end.
   */
  ended?: boolean
}

/** What the mod says when a tool `tailscale` launch came up late from a CLI too old for it. */
export const TAILSCALE_LATE_OLDER_CLI_TEXT = (subject: string): string =>
  `${subject} opened, but the installed Plannotator is too old to keep "Ask this session" over the tailnet. Update Plannotator (\`plannotator update\`).`

/** The `pn-` session id of a launch: the six hex digits that end its launch id. */
export function sessionIdOf(launch: { id: string }): string {
  const hex = /([0-9a-f]{6})$/i.exec(launch.id)?.[1] ?? '000000'
  return plannotatorSessionId(hex)
}

/** The host-only endpoints of the CLI's server (packages/shared/host-control.ts). */
export const HOST_STATUS_PATH = '/api/host/status'
export const HOST_CLOSE_PATH = '/api/host/close'
/** The code a current CLI's 404 carries while host control is off (packages/shared/host-control.ts). */
export const HOST_CONTROL_DISABLED_CODE = 'host_control_disabled'
/**
 * The review loop's host paths and the code they answer while it is off for a
 * review (copies of packages/shared/review-loop.ts; controller.test.ts keeps
 * them equal).
 */
export const HOST_THREADS_PATH = '/api/host/threads'
export const HOST_THREADS_REPLY_PATH = '/api/host/threads/reply'
export const HOST_MESSAGES_PATH = '/api/host/messages'
export const REVIEW_LOOP_OFF_CODE = 'review_loop_off'

/** `reply` or `threads` on a review that has no comment threads (a code review, or the loop off for it). */
function loopOffText(session: string): string {
  return `${session} has no comment threads: the person did not send its comments in rounds. Answer in chat.`
}

function jsonObjectOf(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** What `POST /api/host/close` told the mod. */
export type HostCloseAnswer =
  | { kind: 'closed'; unsent: number }
  | { kind: 'decided' }
  /** A Plannotator without the endpoint answered: a JSON 404 (0.24+) or its app page (0.19.24–0.23.x). */
  | { kind: 'older' }
  /** A Plannotator WITH the endpoint, turned off (remote mode): `404 { code: "host_control_disabled" }`. */
  | { kind: 'disabled' }
  | { kind: 'refused'; status: number }
  /** Nothing answered on the port. */
  | { kind: 'unreachable' }

/**
 * Reads the close answer. Only a JSON body with a numeric `unsentAnnotations`
 * is a close: a CLI before the `/api/*` 404 guard (#748) serves its app page
 * with 200 for any path, which must not read as closed (the reviewer's later
 * decision would be swallowed as the agent's close).
 */
export function classifyHostCloseAnswer(response: HttpResult | null): HostCloseAnswer {
  if (!response) return { kind: 'unreachable' }
  const body = jsonObjectOf(response.text)
  if (body) {
    if (response.ok && typeof body.unsentAnnotations === 'number') return { kind: 'closed', unsent: body.unsentAnnotations }
    if (response.status === 409 && body.code === 'already_decided') return { kind: 'decided' }
    if (response.status === 404 && body.code === HOST_CONTROL_DISABLED_CODE) return { kind: 'disabled' }
    if (response.status === 404 && typeof body.error === 'string') return { kind: 'older' }
    return { kind: 'refused', status: response.status }
  }
  if (response.status === 200 && /<html|<!doctype html/i.test(response.text)) return { kind: 'older' }
  return { kind: 'refused', status: response.status }
}

export const STORE_LAUNCHES = 'launches'
export const STORE_APPROVALS = 'approvals'

const TICK_MS = 1_000
/** Liveness check of a launch whose server has not decided yet. */
const PID_CHECK_EVERY_TICKS = 15
const PID_MISSES_BEFORE_STOPPED = 3
const READY_WAIT_MS = { review: 45_000, other: 15_000 }
const REVISION_ACK_WAIT_MS = 4_000
/**
 * A bridge loop that ended because the server stopped answering is started
 * again after `first`, doubling up to `max` while it keeps failing. A loop
 * that got through at least once starts the next wait at `first` again.
 */
export const BRIDGE_RETRY_MS = { first: 5_000, max: 60_000 } as const
/**
 * The watcher lease (`watcher.json` in the launch directory): when two Claude
 * Code processes hold the same session (`claude --continue` while the first
 * still runs), one of them watches a launch, runs its bridge and delivers its
 * decision. The process the person last acted in wins it (`touchedAt`:
 * restore, a typed prompt, a command, the tool, ExitPlanMode); the holder
 * renews it every `LEASE_EVERY_TICKS`, and anyone takes it over once it is
 * `LEASE_STALE_MS` old (the holder exited, slept, or hung). Delivery is also
 * claimed once per launch (`claimArgv`), so a lease race can never deliver
 * twice.
 */
const LEASE_EVERY_TICKS = 5
export const LEASE_STALE_MS = 20_000
/** A launch timer silent this long while it has work is re-armed (`ensureLaunchTicking`). */
export const LAUNCH_TICK_STALL_MS = 10_000
/**
 * The minimum age of a stored record `pruneStoredLaunches` looks at: a
 * younger one's wrapper may not have written its pid yet.
 */
export const LAUNCH_SETTLED_AGE_MS = 60_000
/** Another session's launch this old whose server is gone is pruned even with a decision waiting. */
export const LAUNCH_EXPIRED_MS = 14 * 24 * 60 * 60_000
/** The review CLI's exit code when it ended a review whose session was gone (apps/hook/server/review-agent-watch.ts `AGENT_GONE_EXIT_CODE`). */
export const REVIEW_AGENT_GONE_EXIT_CODE = 3
/**
 * A claimed decision whose claimant has not renewed its watcher lease for
 * this long (or released it at `session.end`) and never marked it delivered
 * is reported as undelivered: the claimant quit (or crashed) while
 * `$.prompt.submit` waited for Claude to go idle.
 */
export const UNDELIVERED_AFTER_MS = 60_000
export const SETTLED_DELIVERED = `${SETTLED_DIR}/delivered`
export const SETTLED_REPORTED = `${SETTLED_DIR}/reported`

/** A stored record minus the in-memory watch state. */
function recordOf(launch: LiveLaunch): LaunchRecord {
  const {
    pidMisses: _misses,
    ticks: _ticks,
    settling: _settling,
    starting: _starting,
    bridge: _bridge,
    bridgeRetryAt: _retryAt,
    bridgeBackoffMs: _backoff,
    bridgeOff: _off,
    leader: _leader,
    leaseTick: _leaseTick,
    touchedAt: _touchedAt,
    checking: _checking,
    messagePushed: _messagePushed,
    sendStates: _sendStates,
    keptWatched: _keptWatched,
    ...record
  } = launch
  return record
}

interface LiveLaunch extends LaunchRecord {
  pidMisses: number
  ticks: number
  settling: boolean
  /**
   * A hook is still waiting in `awaitReady` for this launch to come up or
   * fail: that hook reports the outcome, so the timer leaves the launch alone.
   */
  starting: boolean
  /** A tick is checking this launch now: the next tick skips it (ticks are not awaited). */
  checking: boolean
  bridge: BridgeHandle | null
  /** No new bridge before this time (after a loop gave up on a silent server). */
  bridgeRetryAt: number
  /** The last retry wait, doubled while loops keep failing. */
  bridgeBackoffMs: number
  /** The server refused the bridge (an older CLI, a wrong token, AI off) or is closing: never again. */
  bridgeOff: boolean
  /** This instance holds the watcher lease: it runs the bridge and delivers. */
  leader: boolean
  /** The tick the lease was last looked at; null: never. */
  leaseTick: number | null
  /**
   * When the person last acted on this launch from this process (restored it,
   * typed here, ran a command or tool, ExitPlanMode); 0: never. The more
   * recent touch wins the watcher lease.
   */
  touchedAt: number
  /** `last` under the review loop: the newest message id its server was last handed (`/api/host/messages`). */
  messagePushed?: string
  /** The review loop: what became of each send this process took for the review, across bridge loops. */
  sendStates?: Map<string, 'received' | 'delivered'>
  /**
   * The review loop: the decision being settled leaves the review watched (its tab may reopen it). The bridge keeps
   * polling while it goes in, whatever a `reopen` does to `ended` meanwhile; cleared once rearmed.
   */
  keptWatched?: boolean
}

interface WatcherLease {
  owner: string | null
  /** Heartbeat. */
  at: number
  /** The holder's `touchedAt` for this launch. */
  touchedAt: number
}

function parseWatcherLease(text: string): WatcherLease | null {
  const body = jsonObjectOf(text)
  if (!body || typeof body.at !== 'number') return null
  return {
    owner: typeof body.owner === 'string' && body.owner ? body.owner : null,
    at: body.at,
    touchedAt: typeof body.touchedAt === 'number' ? body.touchedAt : 0,
  }
}

export interface SessionInfo {
  sessionId: string
  dataDir: string
  interactive: boolean
  /**
   * The Plannotator Inbox tools this process registered as `plannotator_inbox`
   * at its first session start (inbox.ts); absent: no Inbox connection.
   */
  inboxTools?: readonly InboxToolInfo[]
  /** Who the session is in the Inbox (a T3 Code thread); absent: this Claude Code session. */
  inboxAs?: InboxAgentIdentity
  /** False: the Inbox tool without the reply wake (`InboxLinkOptions.wake`). */
  inboxWake?: boolean
  /** Whether this process is the session's own (a T3 Code thread's Claude; `InboxLinkOptions.owner`). */
  inboxOwner?: () => Promise<InboxOwnerAnswer>
  /** The session's working folder, read when asked (the Inbox link's polls say where the session works). */
  cwd?: () => Promise<string>
  /** The session's root folder (`$.session.root()`), read once at the link's start: where `claude --resume` runs. */
  root?: () => Promise<string>
  /** The name the person gave the session, read for each Inbox poll (`InboxLinkOptions.label`). */
  label?: () => string | Promise<string>
  title?: () => string | Promise<string>
  model?: () => Promise<string | null>
  effort?: () => string | null
  contextPercent?: () => Promise<number | null>
  /** The session's first start, given the link's (`InboxLinkOptions.firstStart`). */
  firstStart?: (startedAt: number) => Promise<number>
  /** The session ids this conversation continues, read for each Inbox poll (`InboxLinkOptions.continues`). */
  continues?: () => Promise<readonly string[]>
  /** Where the session lives (a Rex pane), read for each Inbox poll (`InboxLinkOptions.place`). */
  place?: () => Promise<InboxPlace | null>
  /** The Orca chat the session is, read for each Inbox poll (`InboxLinkOptions.orcaChat`). */
  orcaChat?: () => Promise<string | null>
  /** The Inbox reminder a launched session's first wake carries (`InboxLinkOptions.launchReminder`). */
  launchReminder?: () => Promise<InboxLaunchReminder | null>
  owedSentence?: () => InboxLaunchReminder | null
  /**
   * Made by the self-heal (self-heal.ts), not by anything the person did: the
   * Inbox link starts without a touch, so a live lease another process holds stands.
   */
  healed?: boolean
  /**
   * The review loop of the screens (experimental "persistent-comments"): the
   * bridges take a screen's sends and put them in the session, the tool
   * answers `reply` and `threads`, and an open `last` screen gets the next
   * messages. `toolReply`: the `plannotator` tool, with those actions, is
   * registered. Absent: off.
   */
  reviewLoop?: { toolReply: () => boolean }
}

export class PlannotatorMod {
  readonly turns = new TurnTracker()
  /** What the session waits on in its terminal now (terminal-prompts.ts), for the Inbox's Agents list. */
  readonly prompts = new TerminalPrompts()
  private launches = new Map<string, LiveLaunch>()
  private approval: PendingApproval | null = null
  /** ExitPlanMode calls passed through as the approved plan, by tool_use_id. */
  private passing = new Map<string, PendingApproval>()
  private planVersion = 0
  /** The session root, read once: names the plan history project (see planHistoryRoot). */
  private historyRoot: Promise<string | null> | null = null
  /**
   * The CLI has no `claude-mod-plan` (it is older than the plugin): every
   * ExitPlanMode of this session takes Claude Code's own flow, and the
   * plugin's classic hook reviews it, blocking, as before the mod.
   */
  private classicPlanReview = false
  private timer: { cancel: () => void } | null = null
  private delivering: Promise<void> = Promise.resolve()
  /** Decisions Claude Code dropped (`PromptDropped`), waiting for the next prompt, turn start or dispose to try again. */
  private inputWaiters: (() => void)[] = []
  private sequence = 0
  private disposed = false
  /** Launch ids this instance settled or dropped: kept out of the store even if another process re-adds them. */
  private forgotten = new Set<string>()
  /** Names this instance in a launch's watcher lease and settlement claim. */
  private readonly instanceId: string
  /** The store housekeeping started at restore (awaited by tests only). */
  pruning: Promise<void> = Promise.resolve()
  /**
   * Launches this instance claimed whose decision waits for Claude to go idle
   * (`$.prompt.submit`): their records stay in the store and their lease is
   * renewed until `settled/delivered` is written, so another process can tell
   * a claimant still waiting from one that quit.
   */
  private awaitingIdle = new Map<string, LaunchRecord>()
  /** Launches another process claimed: watched until delivered, or reported once its claimant is gone. */
  private claimedElsewhere = new Map<string, LaunchRecord>()
  private tickCount = 0
  /** When the launch timer last ticked, or was armed (the host's clock): a timer the engine ended is re-armed (`ensureLaunchTicking`). */
  private lastTickAt = 0
  /**
   * The Claude Code process this instance runs in, as the review CLI checks it
   * (`hostPidArgv`); written into every launch lease so a CLI can tell a quit
   * session from a live one whose timer stalled. Undefined until asked, null
   * when it could not be known for sure.
   */
  private hostPid: number | null | undefined = undefined
  /** This session's connection to the Plannotator Inbox (the tool and the reply wake); null without one. */
  readonly inbox: InboxLink | null
  /**
   * Plannotator reloads itself after an update (auto-reload.ts), told by the
   * Inbox link's polls; null without an Inbox link, or a host that cannot read
   * the prompt box or run a command.
   */
  readonly autoReload: AutoReload | null

  constructor(
    private readonly host: Host,
    readonly session: SessionInfo,
  ) {
    this.instanceId = host.randomHex(8)
    const { readPrompt, runReload, loadedPlugin } = host
    this.autoReload =
      session.inboxTools && readPrompt && runReload && loadedPlugin
        ? new AutoReload({
            sessionId: session.sessionId,
            now: () => host.now(),
            storeGet: (key) => host.storeGet(key),
            storeSet: (key, value) => host.storeSet(key, value),
            loaded: () => loadedPlugin.call(host),
            promptText: () => readPrompt.call(host),
            run: () => runReload.call(host),
            busyReason: () => this.reloadBusyReason(),
            after: (ms, fn) => {
              const timer = host.every(ms, () => {
                timer.cancel()
                fn()
              })
            },
            debug: (text) => host.debug(text),
          })
        : null
    this.inbox = session.inboxTools
      ? new InboxLink({
          host,
          dataDir: session.dataDir,
          sessionId: session.sessionId,
          tools: session.inboxTools,
          isBusy: () => this.turns.busy,
          blocked: (now) => this.prompts.kind(now),
          // Send now goes into a running main turn, never into this session's own Ask question, and
          // never into a turn another plugin's prompt started (that plugin may read its answer as its own).
          steerableTurn: () => {
            const turn = this.turns.runningTurn
            return turn !== null && !this.turns.ownsTurn(turn) && !this.turns.isOtherPluginTurn(turn) ? turn : null
          },
          ...(session.cwd ? { cwd: session.cwd } : {}),
          ...(session.root ? { root: session.root } : {}),
          ...(session.label ? { label: session.label } : {}),
          ...(session.title ? { title: session.title } : {}),
          ...(session.model ? { model: session.model } : {}),
          ...(session.effort ? { effort: session.effort } : {}),
          ...(session.contextPercent ? { contextPercent: session.contextPercent } : {}),
          ...(session.firstStart ? { firstStart: session.firstStart } : {}),
          ...(session.continues ? { continues: session.continues } : {}),
          ...(session.place ? { place: session.place } : {}),
          ...(session.orcaChat ? { orcaChat: session.orcaChat } : {}),
          instanceId: this.instanceId,
          ...(session.inboxAs ? { agent: session.inboxAs } : {}),
          ...(session.inboxWake === false ? { wake: false } : {}),
          ...(session.inboxOwner ? { owner: session.inboxOwner } : {}),
          turns: this.turns,
          ...(this.autoReload ? { reload: this.autoReload } : {}),
          ...(session.launchReminder ? { launchReminder: session.launchReminder } : {}),
          ...(session.owedSentence ? { owedSentence: session.owedSentence } : {}),
        })
      : null
    this.inbox?.start({ touch: !session.healed })
  }

  /**
   * Why Plannotator should not reload itself now, or null: a main-loop turn
   * or this session's own Ask question, an open review or a decision waiting
   * to go in, Inbox work in flight. The prompt box is read by AutoReload
   * itself. Background agents and subagents never hold it: `/reload-plugins`
   * leaves them running (owner, "it should never stop work").
   */
  reloadBusyReason(): string | null {
    if (this.disposed) return 'the instance was disposed'
    if (this.turns.busy) return 'a turn runs'
    if (this.launches.size > 0 || this.awaitingIdle.size > 0) return 'a Plannotator review is open'
    if (this.inbox?.hasWorkInFlight) return 'Inbox work is in flight'
    return null
  }

  /** The first instance of a freshly loaded module: if this session's reload made it, say so (auto-reload.ts). */
  async checkInAfterReload(): Promise<boolean> {
    return (await this.autoReload?.checkIn().catch(() => null)) != null
  }

  /** The PLANNOTATOR_SESSION_PROJECT value last exported (null: none yet, or the write failed). */
  private exportedProject: string | null = null

  /** The Orca doorbell's turn: what waits in the Inbox goes into it (`InboxLink.takeForDoorbell`), from register.ts. */
  takeInboxForDoorbell(): Promise<{ words: string; entered: (ok: boolean) => Promise<void> } | null> {
    return !this.inbox || this.disposed ? Promise.resolve(null) : this.inbox.takeForDoorbell()
  }

  /**
   * Exports the folder this session files under in the Inbox
   * (PLANNOTATOR_SESSION_PROJECT, beside PLANNOTATOR_SESSION_TAG), so a
   * `plannotator inbox call` or `plannotator card` its shell runs lands in the
   * same project as its `plannotator_inbox` tool, wherever the shell has
   * `cd`'d to. The Inbox link's own folder when there is one, else the same
   * rule on the session's root and working folder. Called when the instance
   * starts, at each main-loop turn start and before each Bash call (a `/cd`
   * or a worktree move changes it); written only when it changed. Never
   * throws.
   */
  async exportSessionProject(): Promise<void> {
    if (!this.host.setSessionProject || this.disposed) return
    try {
      const folder = this.inbox
        ? await this.inbox.projectFolder()
        : await sessionProjectFolder(
            this.host,
            this.session.root ? await this.session.root().catch(() => null) : null,
            null,
            this.session.cwd ? await this.session.cwd().catch(() => null) : null,
          )
      if (!folder) return
      const agent = this.inbox?.agent ?? this.session.inboxAs
      const value = agent ? inboxAgentProjectEnvValue(agent, folder) : inboxSessionProjectEnvValue(this.session.sessionId, folder)
      if (value === null || value === this.exportedProject) return
      this.exportedProject = value
      await this.host.setSessionProject(value)
    } catch {
      // Not exported now: the next call tries again.
      this.exportedProject = null
    }
  }

  // --- Lifecycle -----------------------------------------------------------

  /**
   * Reattach the reviews this session left open (restart, `--resume`,
   * `--continue`). Restoring is the strongest sign the person now works in
   * THIS process, so its launches are touched: when another process still
   * runs on the same session, this one takes over watching them
   * (`holdLease`), and their decisions land in the conversation in use.
   */
  async restore(): Promise<void> {
    const stored = await this.host.storeGet(STORE_LAUNCHES)
    const records = (Array.isArray(stored) ? (stored as LaunchRecord[]) : []).filter(
      (record) => record && record.sessionId === this.session.sessionId && typeof record.dir === 'string',
    )
    const now = await this.host.now()
    const mine: LaunchRecord[] = []
    for (const record of records) {
      // Already settled: delivered, still on its way, or stranded (reported).
      if (await this.host.exists(`${record.dir}/${SETTLED_DIR}`)) {
        await this.watchClaimedElsewhere(record)
        continue
      }
      // Cleaned up: nothing to reattach.
      if (!(await this.host.exists(fileIn(record.dir, 'stdin')))) continue
      mine.push(record)
    }
    // Watched from here from now on (the lease is written at once, so a
    // decision arriving before the first tick lands here too).
    for (const record of mine) await this.holdLease(this.adopt(record, now), true).catch(() => false)
    this.refreshSubjects()
    await this.loadApproval()
    for (const launch of this.launches.values()) {
      if (launch.kind === 'plan') this.planVersion = Math.max(this.planVersion, launch.version ?? 0)
    }
    if (mine.length > 0) {
      const names = mine.map((record) => record.subject).join(', ')
      this.host.log(`Reattached ${mine.length} open ${mine.length === 1 ? 'session' : 'sessions'} (${names}).`)
      this.refreshStatus()
    }
    this.ensureTimer()
    // Housekeeping off the session-start path.
    this.pruning = this.pruneStoredLaunches().catch(() => undefined)
  }

  /**
   * The approval waiting for this session's next ExitPlanMode, from the store:
   * another Claude Code process on the session may have received it, or
   * already used it.
   */
  private async loadApproval(): Promise<void> {
    const approvals = await this.host.storeGet(STORE_APPROVALS)
    const approval = approvals && typeof approvals === 'object' ? (approvals as Record<string, PendingApproval>)[this.session.sessionId] : undefined
    this.approval = approval && typeof approval.hash === 'string' ? approval : null
  }

  /**
   * Adopt this session's launches another Claude Code process on the same
   * session started after this one restored, so a plan review, `list` and
   * `close` see them here too.
   */
  private async adoptNewStoredLaunches(): Promise<void> {
    const stored = await this.host.storeGet(STORE_LAUNCHES)
    const records = Array.isArray(stored) ? (stored as LaunchRecord[]) : []
    const now = await this.host.now()
    let adopted = 0
    for (const record of records) {
      if (!record || record.sessionId !== this.session.sessionId || typeof record.dir !== 'string') continue
      if (this.launches.has(record.id) || this.forgotten.has(record.id) || this.claimedElsewhere.has(record.id)) continue
      if (await this.host.exists(`${record.dir}/${SETTLED_DIR}`)) {
        await this.watchClaimedElsewhere(record)
        continue
      }
      if (!(await this.host.exists(fileIn(record.dir, 'stdin')))) continue
      const live = this.adopt(record, now)
      if (live.kind === 'plan') this.planVersion = Math.max(this.planVersion, live.version ?? 0)
      adopted += 1
    }
    if (adopted > 0) this.refreshStatus()
    this.ensureTimer()
  }

  /**
   * Where a claimed launch's decision stands: delivered (or nothing to
   * deliver), on its way (its claimant renews its lease, or it is this
   * instance's own), or stranded (its claimant quit while waiting for Claude to
   * go idle), with the file holding the decision.
   */
  private async claimedState(record: LaunchRecord): Promise<'done' | 'waiting' | { stranded: string; later: string | null }> {
    const dir = record.dir
    if (!(await this.host.exists(`${dir}/${SETTLED_DIR}`))) return 'done'
    if (await this.host.exists(`${dir}/${SETTLED_DELIVERED}`)) return 'done'
    if (await this.host.exists(`${dir}/${SETTLED_REPORTED}`)) return 'done'
    if (!(await this.host.exists(fileIn(dir, 'stdin')))) return 'done'
    let decision: string | null = null
    // A reopenable review's decision is taken under its claim (`takeResultArgv`); a later one may wait in `result.json`.
    let later: string | null = null
    if (await this.host.exists(`${dir}/${SETTLED_RESULT}`)) {
      decision = `${dir}/${SETTLED_RESULT}`
      if (await this.host.exists(fileIn(dir, 'result'))) later = fileIn(dir, 'result')
    } else if (await this.host.exists(fileIn(dir, 'result'))) decision = fileIn(dir, 'result')
    else if ((await this.host.readFile(fileIn(dir, 'exit')).catch(() => '')).trim() === '0') decision = fileIn(dir, 'stdout')
    // A claim on a server that stopped without a decision: nothing was lost.
    if (!decision) return 'done'
    const by = (await this.host.readFile(`${dir}/${SETTLED_BY}`).catch(() => '')).trim()
    if (by === this.instanceId) return this.awaitingIdle.has(record.id) ? 'waiting' : 'done'
    const lease = parseWatcherLease(await this.host.readFile(fileIn(dir, 'watcher')).catch(() => ''))
    const now = await this.host.now()
    if (lease?.owner && lease.owner === by && now - lease.at < UNDELIVERED_AFTER_MS) return 'waiting'
    return { stranded: decision, later }
  }

  /**
   * A launch another process claimed: report it now if its decision was
   * stranded, else watch it until it is delivered or stranded. Never
   * delivered from here: the claimant may still be waiting to deliver it, so
   * only a report is strictly at most once.
   */
  private async watchClaimedElsewhere(record: LaunchRecord): Promise<void> {
    const state = await this.claimedState(record)
    if (state === 'done') {
      this.claimedElsewhere.delete(record.id)
      return
    }
    if (state === 'waiting') {
      this.claimedElsewhere.set(record.id, record)
      this.ensureTimer()
      return
    }
    this.claimedElsewhere.delete(record.id)
    await this.host.writeFile(`${record.dir}/${SETTLED_REPORTED}`, String(await this.host.now())).catch(() => undefined)
    this.host.log(`A decision for ${record.subject} arrived but wasn't delivered — it's saved in ${state.stranded}${state.later ? `, and a later one in ${state.later}` : ''}.`)
    this.host.toast(`${record.subject}: a decision wasn't delivered; it is saved on disk`)
  }

  /**
   * The person acts in this process (a prompt typed here, a slash command,
   * Claude's tool, ExitPlanMode): its launches should be watched from here,
   * so the lease is taken at once.
   */
  private async touchLaunches(): Promise<void> {
    if (this.launches.size === 0) return
    const now = await this.host.now()
    for (const launch of [...this.launches.values()]) {
      launch.touchedAt = now
      if (!launch.settling) await this.holdLease(launch, true).catch(() => false)
    }
  }

  /**
   * The session this instance serves ended (`/clear`, an in-process resume,
   * exit). Stop watching and polling so nothing is delivered into whatever
   * session the process goes on with; open reviews stay in the store under
   * this session id and reattach when it is resumed.
   */
  dispose(): void {
    this.disposed = true
    this.autoReload?.dispose()
    this.timer?.cancel()
    this.timer = null
    this.inbox?.dispose()
    this.inputMoved()
    this.host.status(undefined)
    // Hand the launches this instance watched to any other process on the session at once.
    for (const launch of this.launches.values()) {
      if (!launch.leader) continue
      launch.leader = false
      void this.host.writeFile(fileIn(launch.dir, 'watcher'), this.leaseText(null, 0, 0)).catch(() => undefined)
    }
    // A decision still waiting for Claude to go idle: say at once that nobody waits for it any more.
    for (const record of this.awaitingIdle.values()) {
      void this.host.writeFile(fileIn(record.dir, 'watcher'), this.leaseText(null, 0, 0)).catch(() => undefined)
    }
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  /**
   * The process moved here from `previous`'s session (`/clear`, an in-process
   * resume): question prompts still waiting in the engine run as turns of
   * THIS session, so this instance aborts them when they start
   * (`TurnTracker.queuedPrompts`). `previous` is usually disposed already
   * (`session.end`): reading its tracker then is intended, and stays safe
   * only while `dispose()` leaves `turns` alone. register.ts `currentMod` and
   * `ClaudeSession.clear` both call this.
   */
  carryQueued(previous: PlannotatorMod | null): void {
    if (previous && previous !== this) this.turns.dropQueued(previous.turns.queuedPrompts())
  }

  /**
   * Re-arms the launch timer when the engine ended it (it ends an interval
   * at a refused period, as it did the Inbox tick): without its ticks no
   * lease is renewed and no decision delivered. Called from every hook that
   * reaches the mod and from the 30 s self-heal look.
   */
  async ensureLaunchTicking(): Promise<void> {
    if (this.disposed || !this.hasWork()) return
    if (!this.timer) {
      this.ensureTimer()
      return
    }
    const now = await this.host.now()
    if (this.lastTickAt > 0 && now - this.lastTickAt > LAUNCH_TICK_STALL_MS) {
      this.host.debug(`launch timer silent for ${now - this.lastTickAt} ms: armed again`)
      this.timer.cancel()
      this.timer = null
      this.lastTickAt = now
      this.ensureTimer()
    }
  }

  /** Records that the launch timer is alive now (not awaited: a tick's work does not wait on the clock). */
  private noteTick(): void {
    void Promise.resolve()
      .then(() => this.host.now())
      .then(
        (now) => {
          this.lastTickAt = Math.max(this.lastTickAt, Number(now))
        },
        () => undefined,
      )
  }

  /** `watcher.json`'s text: the holder, when it was renewed, the person's last touch, and this process's pid when known. */
  private leaseText(owner: string | null, at: number, touchedAt: number): string {
    return JSON.stringify({ owner, at, touchedAt, ...(typeof this.hostPid === 'number' ? { pid: this.hostPid } : {}) })
  }

  /**
   * Asks the shell for this process's pid, twice: a script's parent that
   * differs between two runs is a per-call helper, not Claude Code, and is
   * not recorded (no pid: the CLI then never ends the review on its own).
   */
  private async knowHostPid(): Promise<void> {
    if (this.hostPid !== undefined) return
    const ask = async () => {
      const result = await this.host.run(hostPidArgv(), { timeoutMs: 5_000 }).catch(() => null)
      const text = result && result.exitCode === 0 ? result.stdout.trim() : ''
      return /^\d+$/.test(text) ? Number(text) : null
    }
    const first = await ask()
    const second = first === null ? null : await ask()
    this.hostPid = first !== null && first > 1 && first === second ? first : null
  }

  private adopt(record: LaunchRecord, touchedAt = 0): LiveLaunch {
    const live: LiveLaunch = {
      ...record,
      pidMisses: 0,
      ticks: 0,
      settling: false,
      starting: false,
      checking: false,
      bridge: null,
      bridgeRetryAt: 0,
      bridgeBackoffMs: 0,
      bridgeOff: false,
      leader: false,
      leaseTick: null,
      touchedAt,
    }
    this.launches.set(record.id, live)
    return live
  }

  /**
   * Drops stored records nothing is left of (all sessions older than a
   * minute, whose wrapper has surely written its pid):
   * - settled or cleaned-up launches (a `settled/` claim, no `stdin`);
   * - other sessions' servers that died without a decision;
   * - other sessions' launches older than `LAUNCH_EXPIRED_MS` whose server is
   *   gone, decision or not (a session nobody resumed).
   * A live server always keeps its record; this session's dead servers are
   * left to the timer, which reports them. The store is read again before the
   * write, so a record another process added meanwhile is kept.
   */
  private async pruneStoredLaunches(): Promise<void> {
    const stored = await this.host.storeGet(STORE_LAUNCHES)
    const records = (Array.isArray(stored) ? (stored as LaunchRecord[]) : []).filter(
      (record) => record && typeof record.dir === 'string' && typeof record.sessionId === 'string',
    )
    const now = await this.host.now()
    const age = (record: LaunchRecord) => now - (Number(record.startedAt) || 0)
    const old = records.filter((record) => age(record) > LAUNCH_SETTLED_AGE_MS)
    if (old.length === 0) return
    const mine = (record: LaunchRecord) => record.sessionId === this.session.sessionId
    const groups = {
      cleaned: old.filter(mine).map((record) => record.dir),
      dead: old.filter((record) => !mine(record) && age(record) <= LAUNCH_EXPIRED_MS).map((record) => record.dir),
      expired: old.filter((record) => !mine(record) && age(record) > LAUNCH_EXPIRED_MS).map((record) => record.dir),
    }
    const gone = new Set<string>()
    for (const argv of pruneArgvs(groups)) {
      const result = await this.host.run(argv, { timeoutMs: 5_000 }).catch(() => null)
      if (!result || result.exitCode !== 0) continue
      for (const line of result.stdout.split('\n')) if (line.trim()) gone.add(line.trim())
    }
    if (gone.size === 0) return
    const current = await this.host.storeGet(STORE_LAUNCHES)
    const all = Array.isArray(current) ? (current as LaunchRecord[]) : []
    const kept = all.filter((record) => !record || typeof record.dir !== 'string' || !gone.has(record.dir) || this.launches.has(record.id))
    this.host.debug(`pruned ${all.length - kept.length} stored launch record(s)`)
    await this.host.storeSet(STORE_LAUNCHES, kept)
  }

  /**
   * Writes this instance's launches for this session. Records of this session
   * this instance does not know (another Claude Code process on the same
   * session launched them) are kept, unless this instance settled them.
   */
  private async persist(): Promise<void> {
    const stored = await this.host.storeGet(STORE_LAUNCHES)
    const all = (Array.isArray(stored) ? (stored as LaunchRecord[]) : []).filter((record) => !!record)
    const others = all.filter(
      (record) =>
        record.sessionId !== this.session.sessionId ||
        (!this.launches.has(record.id) && !this.awaitingIdle.has(record.id) && !this.forgotten.has(record.id)),
    )
    // A decision waiting for Claude to go idle keeps its record: if this
    // process quits first, the next restore finds and reports it.
    const mine: LaunchRecord[] = [...[...this.launches.values()].map(recordOf), ...[...this.awaitingIdle.values()].filter((record) => !this.launches.has(record.id))]
    await this.host.storeSet(STORE_LAUNCHES, [...others, ...mine])
  }

  private async persistApproval(): Promise<void> {
    const stored = await this.host.storeGet(STORE_APPROVALS)
    const all = stored && typeof stored === 'object' ? { ...(stored as Record<string, PendingApproval>) } : {}
    if (this.approval) all[this.session.sessionId] = this.approval
    else delete all[this.session.sessionId]
    await this.host.storeSet(STORE_APPROVALS, all)
  }

  private hasWork(): boolean {
    return this.launches.size > 0 || this.awaitingIdle.size > 0 || this.claimedElsewhere.size > 0
  }

  private ensureTimer(): void {
    if (this.disposed || this.timer || !this.hasWork()) return
    this.timer = this.host.every(TICK_MS, () => {
      void this.tick()
    })
    this.noteTick()
  }

  private stopTimerIfIdle(): void {
    if (!this.hasWork() && this.timer) {
      this.timer.cancel()
      this.timer = null
    }
  }

  /** A launch id whose last six hex digits (its `pn-` session id) no open launch of this session uses. */
  private async newLaunchId(): Promise<string> {
    this.sequence += 1
    const used = new Set([...this.launches.values()].map((launch) => sessionIdOf(launch)))
    let value = Number.parseInt(this.host.randomHex(3), 16) || 0
    let hex = value.toString(16).padStart(6, '0')
    while (used.has(plannotatorSessionId(hex))) {
      value = (value + 1) % 0x1000000
      hex = value.toString(16).padStart(6, '0')
    }
    return `${await this.host.now()}-${this.sequence}-${hex}`
  }

  // --- Launch --------------------------------------------------------------

  private async launch(
    kind: SessionKind,
    cliArgv: string[],
    subject: string,
    stdin: string | ((dir: string) => string),
    extra: Partial<LaunchRecord> = {},
    side: { messages?: string } = {},
  ): Promise<LiveLaunch | { error: string }> {
    const id = await this.newLaunchId()
    const dir = launchDirOf(this.session.dataDir, this.session.sessionId, id)
    const bridgeToken = this.host.randomHex(32)
    let cwd: string | undefined
    try {
      // Owner-only before anything lands in it (stdin holds the plan or message).
      const made = await this.host.run(privateDirArgv(dir), { timeoutMs: 5_000 })
      if (made.exitCode !== 0) return { error: made.stderr.trim() || `could not create ${dir}` }
      // The session's working directory (the CLI runs there too): what the
      // mod's fallback target resolves relative words against.
      cwd = made.stdout.trim().split('\n').pop()?.trim() || undefined
      await this.host.writeFile(fileIn(dir, 'stdin'), typeof stdin === 'function' ? stdin(dir) : stdin)
      // `last`'s picker list. A CLI that predates the variable ignores it and
      // opens the newest message from stdin, as before.
      if (side.messages !== undefined) await this.host.writeFile(fileIn(dir, 'messages'), side.messages)
      const result = await this.host.run(launchArgv(dir, cliArgv), {
        env: {
          PLANNOTATOR_READY_FILE: fileIn(dir, 'ready'),
          PLANNOTATOR_HOST_RESULT_FILE: fileIn(dir, 'result'),
          ...(side.messages !== undefined ? { PLANNOTATOR_HOST_MESSAGES_FILE: fileIn(dir, 'messages') } : {}),
          PLANNOTATOR_SESSION_BRIDGE_TOKEN: bridgeToken,
          PLANNOTATOR_SESSION_BRIDGE_HOST: BRIDGE_HOST,
          PLANNOTATOR_SESSION_BRIDGE_MODES: BRIDGE_MODES,
          // The review's pn- id, for the `sessions/` registry (`plannotator sessions`).
          PLANNOTATOR_HOST_REVIEW_ID: sessionIdOf({ id }),
        },
        timeoutMs: 15_000,
      })
      if (result.exitCode !== 0) return { error: result.stderr.trim() || `launcher exited ${result.exitCode}` }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // Claude Code's guard held the start until the call is allowed (early-run.ts): nothing
      // started, and the call opens again at tool.run in a launch of its own.
      if (isEarlyRunRefusal(message)) await this.host.run(cleanupArgv(dir), { timeoutMs: 5_000 }).catch(() => undefined)
      return { error: message }
    }
    const target = extra.target ?? modTargetFor(kind, cliArgv.slice(2), cwd)
    const record: LaunchRecord = {
      id,
      sessionId: this.session.sessionId,
      kind,
      dir,
      subject,
      baseSubject: subject,
      startedAt: await this.host.now(),
      bridgeToken,
      ...extra,
      ...(target !== undefined ? { target } : {}),
    }
    // Launched from here: the person is in this process.
    const live = this.adopt(record, record.startedAt)
    this.refreshSubjects()
    this.host.debug(`launched ${kind} ${id}: ${cliArgv.join(' ')}`)
    await this.persist()
    this.ensureTimer()
    return live
  }

  /**
   * Wait until the server is listening or the CLI exited, up to `ms`. Called
   * from hooks, so the waiting happens in `waitForAny` (a process call), never
   * in a `$.clock` wait that would spend the hook's budget.
   */
  private async awaitReady(launch: LiveLaunch, ms: number): Promise<'ready' | 'exited' | 'timeout'> {
    launch.starting = true
    try {
      return await this.waitReadyOrExit(launch, ms)
    } finally {
      launch.starting = false
    }
  }

  private async waitReadyOrExit(launch: LiveLaunch, ms: number): Promise<'ready' | 'exited' | 'timeout'> {
    const ready = fileIn(launch.dir, 'ready')
    const exit = fileIn(launch.dir, 'exit')
    const deadline = (await this.host.now()) + ms
    for (;;) {
      if (await this.readReady(launch)) return 'ready'
      if (await this.host.exists(exit)) {
        // A last look: the CLI may have become ready and exited at once.
        return (await this.readReady(launch)) ? 'ready' : 'exited'
      }
      const left = deadline - (await this.host.now())
      if (left <= 0) return 'timeout'
      // The ready file appears before its JSON line is complete; re-check shortly.
      await this.host.waitForAny([ready, exit], (await this.host.exists(ready)) ? 200 : left)
    }
  }

  private async readReady(launch: LiveLaunch): Promise<boolean> {
    if (launch.url) return true
    const path = fileIn(launch.dir, 'ready')
    if (!(await this.host.exists(path))) return false
    const ready = parseReadyFile(await this.host.readFile(path).catch(() => ''))
    if (!ready) return false
    launch.url = ready.url
    launch.port = ready.port
    if (ready.tailnet) launch.tailnet = ready.tailnet
    else if (launch.tailscaleAsked && !launch.starting) {
      // The tool answered "starting" and the CLI came up later: the tool can
      // no longer refuse, so say it here (the review stays open).
      this.host.log(TAILSCALE_LATE_OLDER_CLI_TEXT(launch.subject))
      this.host.toast(TAILSCALE_LATE_OLDER_CLI_TEXT(launch.subject))
    }
    if (ready.target !== undefined) {
      // The server's own answer: it may have found a bare name elsewhere in the project.
      if (launch.target !== undefined && !plannotatorSameTarget(launch.target, ready.target)) {
        this.host.debug(`ready ${launch.id}: the server opened ${JSON.stringify(ready.target)}, not ${JSON.stringify(launch.target)}`)
      }
      launch.target = ready.target
      launch.targetFromServer = true
      // Named by what the CLI opened, not the typed words: it drops a stray
      // `.` or prose beside a file (`annotate . a.md` opens a.md alone).
      const named = subjectFromServerTarget(launch.kind, launch.baseSubject ?? launch.subject, ready.target)
      if (named !== null) launch.baseSubject = named
      this.refreshSubjects()
    }
    await this.persist()
    this.refreshStatus()
    return true
  }

  private async startupFailure(launch: LiveLaunch): Promise<string> {
    const read = (name: 'stderr' | 'stdout' | 'exit') => this.host.readFile(fileIn(launch.dir, name)).catch(() => '')
    const code = Number.parseInt((await read('exit')).trim(), 10)
    const text = failedText(launch.subject, await read('stderr'), await read('stdout'), Number.isFinite(code) ? code : null)
    await this.forget(launch)
    return text
  }

  /**
   * Not a failure to report each time: an older CLI. Say so once, and leave
   * this instance's plans to the classic review (a resumed session probes
   * once more, so a CLI updated in between is picked up).
   */
  private async fallBackToClassicPlans(launch: LiveLaunch): Promise<void> {
    this.classicPlanReview = true
    await this.forget(launch)
    await this.host.run(cleanupArgv(launch.dir), { timeoutMs: 5_000 }).catch(() => undefined)
    this.host.log(CLASSIC_PLAN_REVIEW_TEXT)
  }

  /** The plan launch exited because the CLI has no `claude-mod-plan`. */
  private async lacksModPlan(launch: LiveLaunch): Promise<boolean> {
    const stderr = await this.host.readFile(fileIn(launch.dir, 'stderr')).catch(() => '')
    return cliLacksModPlan(stderr)
  }

  // --- Commands ------------------------------------------------------------

  /** `/plannotator-inbox`: open the person's Inbox (starting it detached when stopped) and say its address. */
  /**
   * `/plannotator-inbox`'s answer: the address for the person and, once the
   * Inbox opened, the Inbox briefing for the model as the command's hidden
   * `context` (no turn starts). `toolName` is `plannotator_inbox` as this
   * session registered it, when it did.
   */
  async openInbox(toolName?: string | null, brief = true): Promise<{ text: string; context?: string[] }> {
    const result = await this.host
      .run(inboxOpenArgv(), { env: { PLANNOTATOR_DATA_DIR: this.session.dataDir }, timeoutMs: INBOX_OPEN_TIMEOUT_MS })
      .catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }))
    const text = inboxOpenAnswer(result)
    return brief && inboxOpened(result) ? { text, context: [inboxCommandBriefing(toolName ?? undefined)] } : { text }
  }

  /** `/plannotator-review`, `/plannotator-annotate`, `/plannotator-last`: open and return at once. */
  async runCommand(kind: Exclude<SessionKind, 'plan'>, rawArgs: string): Promise<string> {
    await this.touchLaunches()
    const opened = await this.open(kind, rawArgs, subjectFor(kind, rawArgs))
    switch (opened.state) {
      case 'error':
        // Several file paths given to a CLI that predates reviews of several
        // files: say to update instead of showing its "pick one" error.
        if (kind === 'annotate' && isOlderCliBundleRefusal(opened.text) && isSeveralFilePaths(wordsOf(rawArgs))) {
          return PLANNOTATOR_TOOL_BUNDLE_UNAVAILABLE_TEXT
        }
        return opened.text
      case 'starting':
        // Neutral on purpose: PLANNOTATOR_BROWSER=none opens no browser.
        return `Starting Plannotator for ${opened.subject}… \`plannotator sessions\` lists its link once it is up, and your feedback comes back here as a message.`
      case 'ready':
        return openedText(kind, opened.subject, opened.url, opened.extra)
    }
  }

  /**
   * Claude's `plannotator` tool: the same launch as the slash command, with
   * the call's validated arguments (never re-split). `{ deny }` is an error
   * result for Claude (a bad call, or the CLI's startup error); `{ text }`
   * tells Claude the page is open and to end its turn and wait.
   */
  async runTool(input: unknown): Promise<{ text: string } | { deny: string }> {
    await this.adoptNewStoredLaunches()
    await this.touchLaunches()
    // The review loop's `reply` and `threads`, registered only with it on.
    const loop = this.session.reviewLoop ? parsePlannotatorToolLoopInput(input) : null
    if (loop) return loop.ok ? this.runLoopAction(loop.input) : { deny: loop.error }
    // The mod's launch can publish over the tailnet, so `tailscale` is accepted (#2166).
    const parsed = parsePlannotatorToolInput(input, { tailscale: true })
    if (!parsed.ok) return { deny: parsed.error }
    const call = parsed.input
    switch (call.action) {
      case 'list':
        return { text: await this.listText() }
      case 'close':
        return this.closeSessions(call.session as string)
      case 'annotate':
      case 'review':
      case 'last':
        break
    }
    const action = call.action
    const gate = call.gate === true
    const targets = plannotatorToolTargets(call)
    // A list of files is one review of all of them (a bundle), named as such.
    const bundle = Array.isArray(call.target)
    const subject = bundle ? plannotatorBundleSubject(targets) : subjectFor(action, targets)
    const tailscale = call.tailscale === true || call.cloudflareAccess === true
    const unavailable = call.cloudflareAccess === true ? PLANNOTATOR_TOOL_CLOUDFLARE_ACCESS_UNAVAILABLE_TEXT : PLANNOTATOR_TOOL_TAILSCALE_UNAVAILABLE_TEXT
    const opened = await this.open(action, plannotatorToolArgs(call), subject, {
      ...(gate ? { deliverApproval: true } : {}),
      ...(tailscale ? { tailscaleAsked: true } : {}),
    })
    switch (opened.state) {
      case 'error':
        // An older CLI answers several paths with its ambiguity error.
        if (bundle && isOlderCliBundleRefusal(opened.text)) return { deny: PLANNOTATOR_TOOL_BUNDLE_UNAVAILABLE_TEXT }
        // A CLI from before `--tailscale` refuses the word (an unknown flag or
        // file). A current CLI's publish failure (`--tailscale: Tailscale is
        // not running`, signed out, port routed) is shown as it is.
        if (tailscale && isOlderCliTailscaleRefusal(opened.text)) return { deny: unavailable }
        return { deny: opened.text }
      case 'starting':
        return { text: plannotatorToolOpenedText(opened.subject, undefined, gate, opened.sessionId, opened.target) }
      case 'ready':
        if (tailscale && !opened.tailnet) {
          // The CLI opened it without the tailnet's Ask this session (it
          // predates #2166) or not on the tailnet at all (it ignored the
          // flag): say so and do not leave it open, never a silent downgrade.
          await this.abandonLaunch(opened.sessionId)
          return { deny: unavailable }
        }
        return {
          text: plannotatorToolOpenedText(
            opened.subject,
            opened.url,
            gate,
            opened.sessionId,
            opened.target,
            tailscale ? opened.tailnet : undefined,
          ),
        }
    }
  }

  /**
   * Stop a review the tool just opened and must not leave running (a CLI too
   * old for `tailscale`): TERM its process when the pid still names a
   * plannotator process (`STOP_SCRIPT`), then forget it. Nothing is delivered.
   */
  private async abandonLaunch(sessionId: string): Promise<void> {
    const launch = [...this.launches.values()].find((candidate) => sessionIdOf(candidate) === sessionId)
    if (!launch) return
    launch.settling = true
    const pid = (await this.host.readFile(fileIn(launch.dir, 'pid')).catch(() => '')).trim()
    if (/^\d+$/.test(pid)) {
      await this.host.run(stopArgv(pid, [fileIn(launch.dir, 'result'), fileIn(launch.dir, 'exit')]), { timeoutMs: 5_000 }).catch(() => null)
    }
    await this.forget(launch)
    await this.host.run(cleanupArgv(launch.dir), { timeoutMs: 5_000 }).catch(() => undefined)
    this.host.debug(`abandoned ${launch.id}: the CLI cannot serve the tailnet session the tool asked for`)
  }

  // --- The review loop: Claude's replies and reads (reply, threads) -------

  /**
   * The tool's `reply` and `threads` on a review this session opened: its
   * server's host paths (`/api/host/threads/reply`, `/api/host/threads`,
   * packages/shared/review-loop.ts) write the replies under the person's
   * comments and read the threads, never a resolution.
   */
  private async runLoopAction(call: PlannotatorToolLoopInput): Promise<{ text: string } | { deny: string }> {
    const launch = this.openLaunches().find((candidate) => sessionIdOf(candidate) === call.session)
    if (!launch) return { deny: plannotatorUnknownSessionText(call.session) }
    // A code review has no comment threads, whatever the CLI.
    if (launch.kind === 'review') return { deny: loopOffText(call.session) }
    if (!launch.port || !launch.bridgeToken) return { deny: `Plannotator is still opening ${call.session}; there is nothing to reply to yet.` }
    const base = bridgeBaseUrl(launch.port)
    let response: HttpResult
    try {
      response =
        call.action === 'reply'
          ? await this.host.fetch(`${base}${HOST_THREADS_REPLY_PATH}`, {
              method: 'POST',
              headers: { ...this.hostHeaders(launch), 'content-type': 'application/json' },
              // The same call again (a retry after a timeout) writes nothing new.
              body: JSON.stringify({ replies: call.replies, idempotency_key: `tool:${await this.host.sha256(JSON.stringify([call.session, call.replies]))}` }),
            })
          : await this.host.fetch(`${base}${HOST_THREADS_PATH}`, { method: 'GET', headers: this.hostHeaders(launch) })
    } catch (error) {
      return { deny: `Plannotator did not answer for ${call.session} (${error instanceof Error ? error.message : String(error)}).` }
    }
    const body = jsonObjectOf(response.text)
    if (response.ok && body) {
      if (call.action === 'threads') return { text: `Session: ${call.session}\n${typeof body.text === 'string' ? body.text : ''}` }
      const replies = Array.isArray(body.replies) ? (body.replies as { re?: unknown }[]) : []
      const ids = [...new Set(replies.map((reply) => (typeof reply.re === 'string' ? reply.re : '')).filter(Boolean))]
      return { text: plannotatorToolRepliedText(call.session, ids) }
    }
    // An older CLI answers an unknown /api path with a 404 that names no code (or its page).
    if (!body || (response.status === 404 && typeof body.code !== 'string')) return { deny: PLANNOTATOR_TOOL_LOOP_UNAVAILABLE_TEXT }
    if (body.code === REVIEW_LOOP_OFF_CODE) return { deny: loopOffText(call.session) }
    return { deny: typeof body.error === 'string' && body.error ? body.error : `Plannotator refused the call (HTTP ${response.status}).` }
  }

  // --- The review loop: a screen's sends, and last's next messages ---------

  /**
   * A send a screen's server handed over (the bridge's `send`): one plugin
   * turn, in order with the decisions, headed with the review's id and round.
   * Resolves once the turn is in the session.
   */
  private async deliverSend(launch: LiveLaunch, command: BridgeSendCommand): Promise<void> {
    const delivery = sendDeliveryFor(command, {
      subject: launch.subject,
      sessionId: sessionIdOf(launch),
      // One file per send: a later send or the decision never overwrites one Claude has not read yet.
      overflowPath: /^snd_[0-9A-Z]{26}$/.test(command.sendId) ? `${launch.dir}/send-${command.sendId}.md` : fileIn(launch.dir, 'overflow'),
      plan: launch.kind === 'plan',
    })
    const turn = this.delivering.then(async () => {
      if (delivery.overflow) await this.host.writeFile(delivery.overflow.path, delivery.overflow.text)
      await this.host.submit(delivery.text)
    })
    this.delivering = turn.catch(() => undefined)
    this.host.debug(`send ${command.sendId} for ${launch.id}: round ${command.round} (${command.mode})`)
    if (command.mode === 'reopen' && launch.ended) {
      // The person took the review up again: it is open, in `list` and the status line.
      launch.ended = false
      await this.persist()
      this.refreshStatus()
    }
    await turn
  }

  /**
   * A main turn ended: each open `last` review this process watches gets the
   * session's recent messages, the newest first, so the agent's answer joins
   * its picker (`/api/host/messages`). Only when the newest changed; a
   * server with the loop off refuses it, and nothing else happens.
   */
  private async pushLastMessages(): Promise<void> {
    const launches = this.openLaunches().filter((launch) => launch.kind === 'last' && launch.port && launch.bridgeToken && launch.leader)
    if (launches.length === 0) return
    const picker = await pickerFile(recentAssistantTexts(await this.host.messages(), undefined, { skipRounds: true }), (value) => this.host.sha256(value))
    const newest = picker.messages[0]?.messageId
    if (!newest) return
    for (const launch of launches) {
      if (launch.messagePushed === newest) continue
      try {
        const response = await this.host.fetch(`${bridgeBaseUrl(launch.port!)}${HOST_MESSAGES_PATH}`, {
          method: 'POST',
          headers: { ...this.hostHeaders(launch), 'content-type': 'application/json' },
          body: picker.json,
        })
        // Pushed, or refused for good (the loop off, an older CLI): not asked again for this message.
        launch.messagePushed = newest
        if (!response.ok) this.host.debug(`last messages for ${launch.id}: HTTP ${response.status}`)
      } catch {
        // The server did not answer: the next turn's end tries again.
      }
    }
  }

  // --- The agent's own sessions (list, close) ------------------------------

  /** The reviews this Claude session opened that are still open (not settling, not closed by Claude). */
  private openLaunches(): LiveLaunch[] {
    return [...this.launches.values()].filter((launch) => !launch.settling && !launch.closedByAgent && !launch.ended)
  }

  private hostHeaders(launch: LiveLaunch): Record<string, string> {
    return { authorization: `Bearer ${launch.bridgeToken ?? ''}` }
  }

  /** `GET /api/host/status`, or null when the server cannot say (not up yet, an older CLI). */
  private async hostStatus(launch: LiveLaunch): Promise<{ unsent: number; decided: boolean } | null> {
    if (!launch.port || !launch.bridgeToken) return null
    try {
      const response = await this.host.fetch(`${bridgeBaseUrl(launch.port)}${HOST_STATUS_PATH}`, {
        method: 'GET',
        headers: this.hostHeaders(launch),
      })
      if (!response.ok) return null
      // An older CLI answers its app page (200 text/html) or a JSON 404: no count.
      const body = jsonObjectOf(response.text)
      if (!body || typeof body.unsentAnnotations !== 'number') return null
      return { unsent: body.unsentAnnotations, decided: body.decided === true }
    } catch {
      return null
    }
  }

  /** The tool's `list`: every open review of THIS Claude session (the launch store is per session). */
  async listText(): Promise<string> {
    const now = await this.host.now()
    const sessions: PlannotatorSessionSummary[] = []
    for (const launch of this.openLaunches()) {
      if (!launch.url) await this.readReady(launch).catch(() => false)
      const status = launch.url ? await this.hostStatus(launch) : null
      sessions.push({
        id: sessionIdOf(launch),
        kind: launch.kind,
        subject: launch.subject,
        ...(launch.url ? { url: launch.url } : {}),
        ageMs: now - launch.startedAt,
        state: !launch.url ? 'starting' : status?.decided ? 'decided' : 'open',
        unsent: status ? status.unsent : null,
      })
    }
    return plannotatorToolListText(sessions)
  }

  /** The tool's `close`: one id or "all", only among this Claude session's reviews. */
  private async closeSessions(session: string): Promise<{ text: string } | { deny: string }> {
    if (session === 'all') {
      const outcomes: PlannotatorCloseOutcome[] = []
      for (const launch of this.openLaunches()) outcomes.push(await this.closeLaunch(launch))
      return { text: plannotatorToolCloseText(outcomes) }
    }
    const launch = this.openLaunches().find((candidate) => sessionIdOf(candidate) === session)
    if (!launch) return { deny: plannotatorUnknownSessionText(session) }
    const outcome = await this.closeLaunch(launch)
    const text = plannotatorToolCloseText([outcome])
    return outcome.closed ? { text } : { deny: text }
  }

  /**
   * Close one review: the server's host close (the reviewer's Close, draft
   * kept, the tab told), or for a CLI without it a TERM to the process (which
   * never deletes a draft). Plan reviews end only with a decision.
   */
  private async closeLaunch(launch: LiveLaunch): Promise<PlannotatorCloseOutcome> {
    const id = sessionIdOf(launch)
    const subject = launch.subject
    if (launch.kind === 'plan') return { id, subject, closed: false, reason: 'plan' }
    if (!launch.port) {
      return { id, subject, closed: false, reason: 'failed', detail: 'its server has not started yet; try again in a moment' }
    }
    const response = await this.host
      .fetch(`${bridgeBaseUrl(launch.port)}${HOST_CLOSE_PATH}`, {
        method: 'POST',
        headers: { ...this.hostHeaders(launch), 'content-type': 'application/json' },
        body: '{}',
      })
      .catch(() => null)
    const answer = classifyHostCloseAnswer(response)
    switch (answer.kind) {
      case 'closed':
        await this.markClosedByAgent(launch)
        return { id, subject, closed: true, unsent: answer.unsent }
      case 'decided':
        // The reviewer decided first: that decision is on its way.
        return { id, subject, closed: false, reason: 'decided' }
      case 'unreachable':
        // Nothing answers on its port: the server is gone (the timer reports
        // that) or the pid is stale. Never signal a pid on a guess.
        return { id, subject, closed: false, reason: 'failed', detail: 'its server is not answering' }
      case 'refused':
        return { id, subject, closed: false, reason: 'failed', detail: `its server refused the close (HTTP ${answer.status})` }
      case 'disabled':
        // A current CLI that turned host control off (remote mode): its
        // process is not ours to signal.
        return {
          id,
          subject,
          closed: false,
          reason: 'failed',
          detail: 'it runs in remote mode, where Plannotator turns host close off; close it from the tab',
        }
      case 'older':
        return this.stopOlderCli(launch, id, subject)
    }
  }

  /**
   * An older Plannotator (no host close) answered on the launch's port: TERM
   * its process, unless the reviewer's decision is already on disk or the pid
   * no longer names a plannotator process (`STOP_SCRIPT`). A decision such a
   * CLI is still publishing (it waits 1.5 s after the reviewer decides) cannot
   * be seen and is lost; see "Version skew" in
   * docs/agent-guides/claude-code-mod.md.
   */
  private async stopOlderCli(launch: LiveLaunch, id: string, subject: string): Promise<PlannotatorCloseOutcome> {
    const pid = (await this.host.readFile(fileIn(launch.dir, 'pid')).catch(() => '')).trim()
    if (!/^\d+$/.test(pid)) return { id, subject, closed: false, reason: 'failed', detail: 'its server has not started yet; try again in a moment' }
    const stopped = await this.host
      .run(stopArgv(pid, [fileIn(launch.dir, 'result'), fileIn(launch.dir, 'exit')]), { timeoutMs: 5_000 })
      .catch(() => null)
    switch (stopped?.exitCode) {
      case STOP_EXIT.stopped:
        await this.markClosedByAgent(launch)
        return { id, subject, closed: true, unsent: null }
      case STOP_EXIT.decided:
        return { id, subject, closed: false, reason: 'decided' }
      case STOP_EXIT.notPlannotator:
        return { id, subject, closed: false, reason: 'failed', detail: 'its server process is gone' }
      case STOP_EXIT.cannotVerify:
        return {
          id,
          subject,
          closed: false,
          reason: 'failed',
          detail: "this system's ps could not verify the review's process, so it was left running; close it from the tab",
        }
      default:
        return { id, subject, closed: false, reason: 'failed', detail: 'its server could not be stopped' }
    }
  }

  private async markClosedByAgent(launch: LiveLaunch): Promise<void> {
    launch.closedByAgent = true
    await this.persist()
    this.refreshStatus()
    this.ensureTimer()
  }

  /** A review Claude closed has exited (or published its dismissal): forget it, log one line, deliver nothing. */
  private async finishAgentClose(launch: LiveLaunch, record: HostResultRecord | null): Promise<void> {
    launch.settling = true
    await this.forget(launch)
    const unsent = record?.unsentAnnotations
    const saved = typeof unsent === 'number' && unsent > 0 ? ` ${unsent} unsent ${unsent === 1 ? 'comment' : 'comments'} kept in the draft.` : ''
    this.host.log(`Claude closed ${launch.subject} (${sessionIdOf(launch)}).${saved} Nothing was sent to Claude.`)
    await this.markDelivered(launch.dir)
    await this.host.run(cleanupArgv(launch.dir), { timeoutMs: 5_000 }).catch(() => undefined)
  }

  /** The launch both entry points share: detached CLI, result later as a plugin turn, bridge, cleanup. */
  private async open(
    kind: Exclude<SessionKind, 'plan'>,
    args: string | readonly string[],
    subject: string,
    record: Partial<LaunchRecord> = {},
  ): Promise<
    | { state: 'error'; text: string }
    | { state: 'starting'; subject: string; sessionId: string; target?: PlannotatorTarget }
    | { state: 'ready'; subject: string; url: string; sessionId: string; extra?: string; target?: PlannotatorTarget; tailnet?: { ask: boolean } }
  > {
    if (kind === 'annotate') {
      // Strict gates and --hook answer on the CLI's exit code, stdout or result
      // file, which nothing reads under a detached launch: refuse up front.
      const flag = scriptOnlyAnnotateFlag(wordsOf(args))
      if (flag) return { state: 'error', text: scriptOnlyAnnotateFlagText(flag) }
    }
    let stdin = ''
    let extra: string | undefined
    const side: { messages?: string } = {}
    if (kind === 'last') {
      // The review loop on: what the agent wrote in a round's turn is no message to pick.
      const texts = recentAssistantTexts(await this.host.messages(), undefined, { skipRounds: this.session.reviewLoop !== undefined })
      const text = texts[0]
      if (!text) return { state: 'error', text: 'There is no assistant message to annotate yet.' }
      // stdin always carries the newest text: all an older CLI reads.
      stdin = text
      const picker = await pickerFile(texts, (value) => this.host.sha256(value))
      if (picker.messages.length > 1) {
        side.messages = picker.json
        subject = RECENT_MESSAGES_SUBJECT
        extra = `${picker.messages.length} messages, newest first`
      } else {
        const words = text.trim().split(/\s+/).length
        extra = `${words} ${words === 1 ? 'word' : 'words'}`
      }
    }
    const started = await this.launch(kind, cliArgvFor(kind, args), subject, stdin, record, side)
    if ('error' in started) return { state: 'error', text: `Plannotator could not start: ${started.error}` }

    const outcome = await this.awaitReady(started, kind === 'review' ? READY_WAIT_MS.review : READY_WAIT_MS.other)
    if (outcome === 'exited') return { state: 'error', text: await this.startupFailure(started) }
    const sessionId = sessionIdOf(started)
    // The launch's subject, told apart from a same-named open review, and its full target.
    const named = { subject: started.subject, ...(started.target !== undefined ? { target: started.target } : {}) }
    if (outcome === 'timeout') return { state: 'starting', sessionId, ...named }
    return {
      state: 'ready',
      url: started.url as string,
      sessionId,
      ...named,
      ...(extra ? { extra } : {}),
      ...(started.tailnet ? { tailnet: started.tailnet } : {}),
    }
  }

  // --- Plan review -------------------------------------------------------------

  /** Resolve the plan an ExitPlanMode call carries: the plan file when trustworthy (#1667), else the inline plan. */
  async resolvePlan(input: { plan?: unknown; planFilePath?: unknown }): Promise<string> {
    const inline = typeof input.plan === 'string' ? input.plan : ''
    const path = input.planFilePath
    if (!isTrustablePlanPath(path)) return inline
    try {
      const size = await this.host.fileSize(path)
      if (size === null || size > MAX_PLAN_FILE_BYTES) return inline
      return (await this.host.readFile(path)) || inline
    } catch {
      return inline
    }
  }

  private openPlanReview(): (LiveLaunch & { version: number }) | null {
    for (const launch of this.launches.values()) {
      if (launch.kind === 'plan' && !launch.settling) return launch as LiveLaunch & { version: number }
    }
    return null
  }

  /**
   * The `tool.call` hook on ExitPlanMode. `pass` lets the call through (the
   * approved plan, or a fallback to Claude Code's own flow); otherwise the
   * call is answered with `deny` text Claude reads.
   */
  async onPlanCall(input: { tool_use_id: string; plan?: unknown; planFilePath?: unknown }): Promise<{ pass: true } | { deny: string }> {
    // Another Claude Code process on this session may have received the
    // approval (or used it), or opened the plan review this call revises.
    await this.loadApproval()
    await this.adoptNewStoredLaunches()
    await this.touchLaunches()
    const plan = await this.resolvePlan(input)
    if (!plan.trim()) return { pass: true }
    const hash = await this.host.sha256(normalizePlanForHash(plan))
    const open = this.openPlanReview()
    const openState: OpenPlanReview | null = open
      ? { launchId: open.id, dir: open.dir, version: open.version, revisionSeq: open.revisionSeq ?? 0, url: open.url }
      : null
    const action = planCallAction(hash, { approval: this.approval, open: openState })

    if (action.kind === 'pass-approved') {
      this.passing.set(input.tool_use_id, action.approval)
      this.approval = null
      await this.persistApproval()
      await this.recordPassingApproval(input.tool_use_id, action.approval)
      return { pass: true }
    }

    // A different plan than the approved one needs its own review.
    if (this.approval) {
      this.approval = null
      await this.persistApproval()
    }

    if (action.kind === 'revise' && open) return this.revisePlan(open, plan)
    return this.startPlanReview(plan, typeof input.planFilePath === 'string' ? input.planFilePath : undefined)
  }

  private async startPlanReview(plan: string, planFilePath?: string): Promise<{ pass: true } | { deny: string }> {
    if (this.classicPlanReview) return { pass: true }
    const version = this.planVersion + 1
    const subject = subjectFor('plan', '', version)
    const projectRoot = await this.planHistoryRoot()
    const stdin = (dir: string) =>
      JSON.stringify({ plan, planFilePath, revisionFile: fileIn(dir, 'revision'), ...(projectRoot ? { projectRoot } : {}) })
    const started = await this.launch('plan', ['plannotator', 'claude-mod-plan'], subject, stdin, {
      version,
      revisionSeq: 0,
      ...(planFilePath ? { target: planFilePath } : {}),
    })
    if ('error' in started) {
      // Fall back to Claude Code's own flow (and the classic hook) rather than strand the plan.
      this.host.log(`Could not open the plan review (${started.error}).`)
      return { pass: true }
    }
    this.planVersion = version
    const outcome = await this.awaitReady(started, READY_WAIT_MS.other)
    if (outcome === 'exited') {
      if (await this.lacksModPlan(started)) {
        this.planVersion = version - 1
        await this.fallBackToClassicPlans(started)
        return { pass: true }
      }
      this.host.log(await this.startupFailure(started))
      return { pass: true }
    }
    this.host.toast(planWaitingStatus(version))
    return { deny: waitingDenyText(version, started.url) }
  }

  /**
   * The session's root (`$.session.root()`), read once per session: the CLI
   * also looks for the plan's history chain under its project, besides its
   * cwd's (which a shell `cd` moves), so a resubmit from another repository
   * keeps its version chain (#2197). Null when the engine cannot say.
   */
  private planHistoryRoot(): Promise<string | null> {
    this.historyRoot ??= (async () => {
      const root = this.session.root ? await this.session.root().catch(() => null) : null
      return root && isAbsolutePath(root) ? root : null
    })()
    return this.historyRoot
  }

  private async revisePlan(open: LiveLaunch & { version: number }, plan: string): Promise<{ deny: string }> {
    const seq = (open.revisionSeq ?? 0) + 1
    open.revisionSeq = seq
    await this.host.writeFile(fileIn(open.dir, 'revision'), JSON.stringify({ seq, plan }))
    await this.persist()
    const ackPath = `${fileIn(open.dir, 'revision')}.ack`
    const deadline = (await this.host.now()) + REVISION_ACK_WAIT_MS
    while ((await this.host.now()) < deadline) {
      await this.host.waitForAny([ackPath], 250)
      if (await this.host.exists(ackPath)) {
        try {
          const ack = JSON.parse(await this.host.readFile(ackPath)) as { seq?: number; accepted?: boolean; unchanged?: boolean }
          if (ack.seq === seq) {
            if (!ack.accepted) return { deny: decidingDenyText() }
            if (ack.unchanged) return { deny: unchangedDenyText(open.version) }
            const version = this.planVersion + 1
            this.planVersion = version
            open.version = version
            open.subject = subjectFor('plan', '', version)
            open.baseSubject = open.subject
            this.refreshSubjects()
            await this.persist()
            this.refreshStatus()
            this.host.toast(`Plan v${version} replaced v${version - 1} in the open tab`)
            return { deny: revisedDenyText(version) }
          }
        } catch {
          // An older ack or one being written; look again.
        }
      }
    }
    return { deny: revisionPendingDenyText(open.version) }
  }

  /** `classic.PermissionRequest` for ExitPlanMode: the decision, or null to defer. */
  onPlanPermission(toolUseId: string | undefined, toolInput: unknown): ReturnType<typeof approvedPermissionDecision> | null {
    const approval = toolUseId ? this.passing.get(toolUseId) : undefined
    if (!approval) {
      // The PermissionRequest input may not carry tool_use_id: take the one
      // approved call in flight, if exactly one.
      if (this.passing.size !== 1) return null
      const [only] = this.passing.values()
      return only ? approvedPermissionDecision(toolInput, only) : null
    }
    return approvedPermissionDecision(toolInput, approval)
  }

  /** The approved ExitPlanMode call finished (allowed or not). */
  async onPlanCallSettled(toolUseId: string): Promise<void> {
    this.passing.delete(toolUseId)
    // Its record for the classic hook goes with it: answered or not, the call is over.
    const { path } = planApprovalPathOf(this.session.dataDir, this.session.sessionId, toolUseId)
    await this.host.run(removeFileArgv(path), { timeoutMs: 5_000 }).catch(() => undefined)
  }

  /**
   * The approved call, recorded for the plugin's own PermissionRequest command
   * hook while it is in flight (plan.ts `PLAN_APPROVALS_DIR`, #2007). Where an
   * organization's guard plugin sends `classic.PermissionRequest` past this
   * mod, that hook answers the call with this approval instead of opening a
   * second review. Elsewhere this mod answers first and the record is only
   * removed. A record that cannot be written leaves the call as it was.
   */
  private async recordPassingApproval(toolUseId: string, approval: PendingApproval): Promise<void> {
    try {
      const { dir, path } = planApprovalPathOf(this.session.dataDir, this.session.sessionId, toolUseId)
      const made = await this.host.run(privateDirArgv(dir), { timeoutMs: 5_000 })
      if (made.exitCode !== 0) {
        this.host.debug(`plan approval record: could not make ${dir} (exit ${made.exitCode})`)
        return
      }
      await this.host.writeFile(path, JSON.stringify(planApprovalRecord(approval, await this.host.now())))
    } catch (error) {
      this.host.debug(`plan approval record not written: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // --- Watching and delivery -------------------------------------------------

  private async tick(): Promise<void> {
    if (this.disposed) return
    this.noteTick()
    this.tickCount += 1
    if (this.tickCount % LEASE_EVERY_TICKS === 0) {
      const now = await this.host.now()
      // Still waiting for Claude to go idle: keep saying so.
      for (const record of this.awaitingIdle.values()) {
        await this.host.writeFile(fileIn(record.dir, 'watcher'), this.leaseText(this.instanceId, now, 0)).catch(() => undefined)
      }
      for (const record of [...this.claimedElsewhere.values()]) await this.watchClaimedElsewhere(record).catch(() => undefined)
    }
    for (const launch of [...this.launches.values()]) {
      if (launch.settling || launch.starting || launch.checking) continue
      launch.ticks += 1
      launch.checking = true
      try {
        await this.check(launch)
      } catch {
        // A transient read failure: next tick.
      } finally {
        launch.checking = false
      }
    }
    this.stopTimerIfIdle()
  }

  private async check(launch: LiveLaunch): Promise<void> {
    if (!launch.url) await this.readReady(launch)
    // Another Claude Code process on this session settled it (claimed, or delivered and cleaned up).
    if (await this.settledElsewhere(launch)) {
      await this.forgetSettledElsewhere(launch)
      return
    }
    // Another process watches it: that one runs the bridge and delivers.
    if (!(await this.holdLease(launch))) return
    // Started from the timer, never from inside a hook: the loop outlives any one dispatch.
    if (launch.port && !launch.bridge && !launch.bridgeOff && (await this.host.now()) >= launch.bridgeRetryAt) this.startBridge(launch)
    const resultPath = fileIn(launch.dir, 'result')
    // An ended review's server stopped with no new decision: its tab can no longer reopen it. Nothing to say.
    if (launch.ended && !(await this.host.exists(resultPath)) && (await this.host.exists(fileIn(launch.dir, 'exit')))) {
      await this.endQuietly(launch)
      return
    }
    if (launch.closedByAgent) {
      // Only a record marked closedBy "agent" (or an exit with no decision) is
      // Claude's close. A record without it, or an older CLI that exited 0, is
      // the reviewer's decision that won the race against a TERM: deliver it.
      const record = (await this.host.exists(resultPath)) ? parseHostResult(await this.host.readFile(resultPath)) : null
      if (record) {
        if (!(await this.claimSettlement(launch))) return
        if (record.closedBy === 'agent') {
          await this.finishAgentClose(launch, record)
          return
        }
        this.host.debug(`result ${launch.id}: ${record.surface} ${record.decision} after Claude's close; delivering it`)
        launch.closedByAgent = false
        await this.settle(launch, record)
        return
      }
      const exitPath = fileIn(launch.dir, 'exit')
      if (await this.host.exists(exitPath)) {
        const code = (await this.host.readFile(exitPath).catch(() => '')).trim()
        if (code !== '0' || launch.kind === 'plan') {
          if (!(await this.claimSettlement(launch))) return
          await this.finishAgentClose(launch, null)
          return
        }
        // Exit 0 with no record: fall through to the legacy stdout path below.
        launch.closedByAgent = false
      } else {
        if (launch.ticks % PID_CHECK_EVERY_TICKS === 0) await this.checkAlive(launch)
        return
      }
    }
    if (await this.host.exists(resultPath)) {
      let record = parseHostResult(await this.host.readFile(resultPath))
      if (record) {
        // Before the claim: the bridge keeps polling while it is delivered, so the review stays reopenable.
        if (this.reopens(record)) launch.ended = launch.keptWatched = true
        if (!(await this.claimSettlement(launch))) return
        if (launch.keptWatched) {
          // Its record moves under the claim: the next decision, written to the same file meanwhile, stays for the rearm.
          await this.host.run(takeResultArgv(launch.dir), { timeoutMs: 5_000 }).catch(() => undefined)
          record = parseHostResult(await this.host.readFile(`${launch.dir}/${SETTLED_RESULT}`).catch(() => ''))
          if (!record) {
            // Not moved: the next tick tries again (this instance's claim wins again).
            launch.settling = false
            return
          }
        }
        this.host.debug(`result ${launch.id}: ${record.surface} ${record.decision}${record.noop ? ' (no-op)' : ''}${launch.ended ? ' (reopenable)' : ''}`)
        // Claude closed it from another process on this session: nothing to deliver.
        if (record.closedBy === 'agent') {
          await this.finishAgentClose(launch, record)
          return
        }
        await this.settle(launch, record)
        return
      }
    }
    if (await this.host.exists(fileIn(launch.dir, 'exit'))) {
      const code = (await this.host.readFile(fileIn(launch.dir, 'exit')).catch(() => '')).trim()
      if (!(await this.claimSettlement(launch))) return
      // A CLI older than the host result file still prints the decision the
      // skill would have shown Claude. (A plan never exits 0 without a record.)
      if (code === '0' && launch.kind !== 'plan') {
        const printed = (await this.host.readFile(fileIn(launch.dir, 'stdout')).catch(() => '')).trim()
        await this.settle(launch, legacyResult(launch.kind, printed))
        return
      }
      // An old CLI that took longer to refuse claude-mod-plan than the hook
      // waited: Claude was told a review is open and is waiting on nothing.
      if (launch.kind === 'plan' && (await this.lacksModPlan(launch))) {
        await this.fallBackToClassicPlans(launch)
        this.delivering = this.delivering
          // Dropped (Claude Code holds plugins' input): tried again after the next input, as a decision is.
          .then(() => this.submitDecision(launch.subject, `Plannotator: ${launch.subject} — not opened.\n\n${CLASSIC_PLAN_RETRY_TEXT}`, { quiet: true }))
          .then(() => undefined, () => undefined)
        await this.delivering
        return
      }
      // The CLI ended a review whose session was gone (no Claude Code process held its lease, and no tab had it open): no decision was taken.
      // The words are a copy of `REVIEW_AGENT_GONE_MOD_LOG` in packages/shared/review-agent-gone-words.ts (this folder imports nothing outside it).
      if (code === String(REVIEW_AGENT_GONE_EXIT_CODE) && launch.kind === 'review') {
        this.host.log(`The review of ${launch.subject} ended while no Claude Code session was open for it. Your comments are saved as a draft; open a review of the same changes to get them back.`)
        await this.forget(launch)
        return
      }
      // Exited without a decision: a crash, a kill, or a startup failure we did not wait for.
      this.host.log(`The review server for ${launch.subject} stopped${code ? ` (exit ${code})` : ''} without a decision. Your draft is saved.`)
      await this.forget(launch)
      return
    }
    if (launch.ticks % PID_CHECK_EVERY_TICKS === 0) await this.checkAlive(launch)
  }

  private async checkAlive(launch: LiveLaunch): Promise<void> {
    const pid = (await this.host.readFile(fileIn(launch.dir, 'pid')).catch(() => '')).trim()
    if (!/^\d+$/.test(pid)) return
    const probe = await this.host.run(aliveArgv(pid), { timeoutMs: 5_000 }).catch(() => null)
    if (!probe) return
    if (probe.exitCode === 0) {
      launch.pidMisses = 0
      return
    }
    launch.pidMisses += 1
    // Gone and never wrote an exit code: the whole process group was killed.
    if (launch.pidMisses >= PID_MISSES_BEFORE_STOPPED && !(await this.host.exists(fileIn(launch.dir, 'exit')))) {
      if (!(await this.claimSettlement(launch))) return
      if (launch.closedByAgent) {
        await this.finishAgentClose(launch, null)
        return
      }
      if (launch.ended) {
        await this.endQuietly(launch)
        return
      }
      this.host.log(`The review server for ${launch.subject} is no longer running. Your draft is saved.`)
      await this.forget(launch)
    }
  }

  // --- Several Claude Code processes on one session ---------------------------

  /**
   * Claims the right to settle a launch: ONE claim per launch (`claimArgv`,
   * the `settled/` directory) whichever file settles it, so one process can
   * never deliver the result record while another delivers the exit code's
   * stdout copy. True: this instance settles it (marked settling). False:
   * another process got there first (the launch is forgotten here, nothing
   * said), or the claim could not be made or its answer was lost (tried again
   * next tick; the claim names this instance, so a claim it already made wins
   * again). A process that quits or dies between the claim and the delivery
   * takes the delivery with it (the claim stays, nobody else delivers it), and
   * `$.prompt.submit` waits for Claude to be idle, so that window is the whole
   * of Claude's current turn. Such a decision is reported, never re-delivered:
   * see `watchClaimedElsewhere`.
   */
  private async claimSettlement(launch: LiveLaunch): Promise<boolean> {
    // The lease read every few ticks may be stale by now: the person may have
    // moved to another process on this session, which then delivers.
    if (!(await this.holdLease(launch, true))) return false
    launch.settling = true
    const claimed = await this.host.run(claimArgv(launch.dir, this.instanceId), { timeoutMs: 5_000 }).catch(() => null)
    if (claimed?.exitCode === CLAIM_EXIT.won) return true
    if (claimed?.exitCode === CLAIM_EXIT.lost) {
      await this.forgetSettledElsewhere(launch)
      return false
    }
    launch.settling = false
    return false
  }

  /**
   * Another process claimed it (a `settled/` claim not naming this instance),
   * or delivered it and cleaned the launch directory up: `stdin` is written by
   * the mod before the launch is recorded and removed only by `cleanupArgv`.
   */
  private async settledElsewhere(launch: LiveLaunch): Promise<boolean> {
    if (await this.host.exists(`${launch.dir}/${SETTLED_DIR}`)) {
      const by = (await this.host.readFile(`${launch.dir}/${SETTLED_BY}`).catch(() => '')).trim()
      // Our own claim whose answer was lost: settle it now.
      return by !== this.instanceId
    }
    return !(await this.host.exists(fileIn(launch.dir, 'stdin')))
  }

  private async forgetSettledElsewhere(launch: LiveLaunch): Promise<void> {
    launch.settling = true
    this.host.debug(`launch ${launch.id}: settled by another Claude Code process on this session`)
    await this.forget(launch)
    // Watched (quietly) until delivered; reported if its claimant quits first.
    await this.watchClaimedElsewhere(recordOf(launch))
  }

  /** `settled/delivered`: this claim's decision reached Claude (or there was none to send). */
  private async markDelivered(dir: string): Promise<void> {
    await this.host.writeFile(`${dir}/${SETTLED_DELIVERED}`, String(await this.host.now())).catch(() => undefined)
  }

  /**
   * Whether this instance watches the launch (runs its bridge, delivers its
   * decision): it holds the watcher lease, renewed every few ticks, unless
   * another live process holds it. See `LEASE_STALE_MS`.
   */
  private async holdLease(launch: LiveLaunch, fresh = false): Promise<boolean> {
    if (!fresh && launch.leaseTick !== null && launch.ticks - launch.leaseTick < LEASE_EVERY_TICKS) return launch.leader
    launch.leaseTick = launch.ticks
    const path = fileIn(launch.dir, 'watcher')
    const now = await this.host.now()
    const lease = parseWatcherLease(await this.host.readFile(path).catch(() => ''))
    const foreign = !!lease?.owner && lease.owner !== this.instanceId && Math.abs(now - lease.at) < LEASE_STALE_MS
    // A live holder keeps it unless the person touched the launch here more recently.
    if (foreign && lease && lease.touchedAt >= launch.touchedAt) {
      if (launch.leader) this.host.debug(`launch ${launch.id}: another Claude Code process watches it now`)
      launch.leader = false
      return false
    }
    await this.knowHostPid()
    await this.host.writeFile(path, this.leaseText(this.instanceId, now, launch.touchedAt)).catch(() => undefined)
    if (!launch.leader) this.host.debug(`launch ${launch.id}: watching it (lease ${this.instanceId})`)
    launch.leader = true
    return true
  }


  private async settle(launch: LiveLaunch, record: HostResultRecord): Promise<void> {
    if (record.surface === 'plan' && record.decision === 'approved' && typeof record.approvedPlan === 'string') {
      this.approval = {
        hash: await this.host.sha256(normalizePlanForHash(record.approvedPlan)),
        plan: record.approvedPlan,
        permissionMode: record.permissionMode,
        version: launch.version ?? this.planVersion,
      }
      await this.persistApproval()
    }
    if (record.target !== undefined && launch.target !== undefined && !plannotatorSameTarget(record.target, launch.target)) {
      // The decision's own server names the target, and its message says so.
      // A difference means the mod's idea of this review was wrong: say it.
      const text = (target: PlannotatorTarget) => (typeof target === 'string' ? target : target.join(', '))
      this.host.log(
        `The decision for ${launch.subject} (${sessionIdOf(launch)}) is about ${text(record.target)}, not ${text(launch.target)} as recorded when it opened. The message to Claude names ${text(record.target)}.`,
      )
    }
    const stored = recordOf(launch)
    this.awaitingIdle.set(launch.id, stored)
    // The review loop: a review its tab may reopen stays watched (its bridge, its next decision).
    const reopenable = launch.keptWatched === true && this.reopens(record)
    if (reopenable) this.refreshStatus()
    else await this.forget(launch)
    await this.host
      .writeFile(fileIn(launch.dir, 'watcher'), this.leaseText(this.instanceId, await this.host.now(), 0))
      .catch(() => undefined)
    const delivery = deliveryFor(record, {
      // A review switched in place to another PR is named after that PR.
      subject: plannotatorDecisionSubject(launch.subject, launch.target, record.target),
      sessionId: sessionIdOf(launch),
      overflowPath: fileIn(launch.dir, 'overflow'),
      deliverApproval: launch.deliverApproval === true,
      ...(launch.target !== undefined ? { target: launch.target } : {}),
    })
    // Several decisions are delivered one by one, in the order they arrived.
    let delivered = true
    this.delivering = this.delivering.then(async () => {
      if (delivery.action === 'log') {
        this.host.log(delivery.text)
        if (delivery.suggest) await this.host.suggest(delivery.suggest).catch(() => undefined)
        return
      }
      if (delivery.overflow) await this.host.writeFile(delivery.overflow.path, delivery.overflow.text)
      this.host.toast(`${launch.subject} — feedback received`)
      delivered = await this.submitDecision(launch.subject, delivery.text)
    }).catch(() => undefined)
    // `$.prompt.submit` resolves once Claude was idle and took the turn: a long
    // turn means a long wait, which this process may not survive (quit, crash).
    await this.delivering
    // Ended while a dropped decision waited for input: the claim stays undelivered, and a restore reports it.
    if (!delivered) return
    if (reopenable) {
      // Ready for its next decision: the claim goes, with the record taken under it, so the next one is claimed afresh.
      await this.host.run(rearmArgv(launch.dir), { timeoutMs: 5_000 }).catch(() => undefined)
      this.awaitingIdle.delete(launch.id)
      launch.settling = launch.keptWatched = false
      await this.persist()
      return
    }
    await this.markDelivered(launch.dir)
    this.awaitingIdle.delete(launch.id)
    await this.persist()
    this.stopTimerIfIdle()
    // The launch's copies of the plan/message and feedback are not kept once
    // delivered (feedback.md stays: Claude reads it after this turn).
    await this.host.run(cleanupArgv(launch.dir), { timeoutMs: 5_000 }).catch(() => undefined)
  }

  /** A decision this mod keeps watching the review after (the review loop's reopen; its server says `reopenable`). */
  private reopens(record: HostResultRecord): boolean {
    return record.reopenable === true && this.session.reviewLoop !== undefined && record.closedBy === undefined
  }

  /** An ended review that can no longer be reopened: forgotten, its launch files gone, nothing said. */
  private async endQuietly(launch: LiveLaunch): Promise<void> {
    if (!(await this.claimSettlement(launch))) return
    this.host.debug(`launch ${launch.id}: ended, its server stopped`)
    await this.forget(launch)
    await this.host.run(cleanupArgv(launch.dir), { timeoutMs: 5_000 }).catch(() => undefined)
  }

  /**
   * A decision's turn. One Claude Code dropped (`PromptDropped`: the person
   * stopped the session and nobody has typed since) is tried again after the
   * next prompt or turn start, so it goes in at the idle after the person's
   * input. False: the instance was disposed while it waited, nothing went in.
   * `quiet`: a failure is not logged (the classic-plan retry never logged one).
   */
  private async submitDecision(subject: string, text: string, options: { quiet?: boolean } = {}): Promise<boolean> {
    for (;;) {
      try {
        await this.host.submit(text)
        return true
      } catch (error) {
        if (!(error instanceof PromptDropped)) {
          if (!options.quiet) this.host.log(`Could not send the ${subject} decision to Claude (${error instanceof Error ? error.message : String(error)}).`)
          return true
        }
        if (this.disposed) return false
        this.host.debug(`decision for ${subject} was not taken (${error.reason}); it waits for the next input`)
        await new Promise<void>((resolve) => this.inputWaiters.push(resolve))
        if (this.disposed) return false
      }
    }
  }

  /** Input moved (a prompt entered, a turn started) or the instance ended: dropped decisions try again. */
  private inputMoved(): void {
    for (const resolve of this.inputWaiters.splice(0)) resolve()
  }

  private async forget(launch: LiveLaunch): Promise<void> {
    this.launches.delete(launch.id)
    this.forgotten.add(launch.id)
    await this.persist()
    this.refreshStatus()
    this.stopTimerIfIdle()
  }

  // --- Ask this session ------------------------------------------------------

  private startBridge(launch: LiveLaunch): void {
    if (launch.bridge || !launch.port || !launch.bridgeToken) return
    const reviewLoop = this.session.reviewLoop
    const bridge = createBridge({
      host: this.host,
      baseUrl: bridgeBaseUrl(launch.port),
      token: launch.bridgeToken,
      turns: this.turns,
      isLive: () =>
        !this.disposed && this.launches.get(launch.id) === launch && (!launch.settling || launch.keptWatched === true) && !launch.closedByAgent && launch.leader,
      // The review loop: this server's sends become turns of this session.
      ...(reviewLoop
        ? { sends: { toolReply: reviewLoop.toolReply, deliver: (command: BridgeSendCommand) => this.deliverSend(launch, command), states: (launch.sendStates ??= new Map()) } }
        : {}),
    })
    launch.bridge = bridge
    this.host.debug(`bridge ${launch.id}: started`)
    void bridge.run().then((end) => this.bridgeEnded(launch, bridge, end))
  }

  /**
   * A bridge loop ended. The handle is cleared so the timer can start another:
   * after a wait when the server stopped answering (a sleeping laptop, a
   * paused server), never when it refused the bridge or is closing.
   */
  private async bridgeEnded(launch: LiveLaunch, bridge: BridgeHandle, end: BridgeEnd): Promise<void> {
    if (launch.bridge !== bridge) return
    launch.bridge = null
    switch (end.reason) {
      case 'failures': {
        const wait =
          end.connected || !launch.bridgeBackoffMs ? BRIDGE_RETRY_MS.first : Math.min(BRIDGE_RETRY_MS.max, launch.bridgeBackoffMs * 2)
        launch.bridgeBackoffMs = wait
        launch.bridgeRetryAt = (await this.host.now()) + wait
        this.host.debug(`bridge ${launch.id}: the server stopped answering; starting again in ${wait} ms`)
        return
      }
      case 'refused':
      case 'closing':
        launch.bridgeOff = true
        this.host.debug(`bridge ${launch.id}: ${end.reason}${end.status ? ` (HTTP ${end.status})` : ''}; not started again`)
        return
      case 'ended':
        return
    }
  }

  /** A prompt entered the session (prompt.submit), from register.ts. */
  onPromptEntered(prompt: EnteredPrompt): void {
    const { text, fromUs, turnId, originKind } = prompt
    this.host.debug(
      `prompt.submit${fromUs ? ' (ours)' : ''}${originKind ? ` [${originKind}]` : ''}${turnId ? ` into ${turnId}` : ''}: ${JSON.stringify(text.slice(0, 160))}`,
    )
    const wasOurs = !!turnId && this.turns.ownsTurn(turnId)
    this.turns.onPromptEntered(prompt)
    // Auto reload: a prompt into a turn already running gets no turn.start of its own (that turn keeps the
    // session busy); a new one counts as on its way in until its turn.start.
    this.autoReload?.notePromptLeft(turnId ? 'into-turn' : 'new-turn')
    if (!fromUs) this.inbox?.onForeignPrompt(prompt)
    if (!fromUs) this.inputMoved()
    if (wasOurs && turnId && this.turns.isTakenOver(turnId)) this.host.debug(`ask turn ${turnId} taken over`)
    // The person typed here: decisions should arrive in this conversation.
    if (originKind === 'composer') void this.touchLaunches()
  }

  /** A prompt reached prompt.submit, before the hooks beneath it ran, from register.ts. */
  onPromptSubmitting(prompt: Omit<EnteredPrompt, 'text'>): void {
    this.turns.onPromptSubmitting(prompt)
    // Between Enter and turn.start no turn is counted yet: auto reload waits while the prompt is submitted.
    this.autoReload?.notePromptSubmitting()
  }

  /** A prompt announced by onPromptSubmitting did not enter, from register.ts. */
  onPromptDropped(prompt: Omit<EnteredPrompt, 'text'>): void {
    this.turns.onPromptDropped(prompt)
    this.autoReload?.notePromptLeft('dropped')
  }

  /** A main-loop model request is about to go out (every turn.step without an agent id), from register.ts. */
  onMainStep(turnId: string): void {
    this.inbox?.onMainStep(turnId)
  }

  /** `tool.check` answered `ask` for a call: a permission prompt is up in the terminal (terminal-prompts.ts). */
  async onToolAsked(callId: string, agentId?: string): Promise<void> {
    this.prompts.asked(callId, agentId, await this.host.now())
  }

  /** An `AskUserQuestion` call started: a question is up in the terminal. */
  async onQuestionAsked(callId: string, agentId?: string): Promise<void> {
    this.prompts.question(callId, agentId, await this.host.now())
  }

  /** The call was allowed and runs (`tool.run`): its permission prompt is over. */
  onToolRan(callId: string): void {
    this.prompts.ran(callId)
  }

  /** The call settled (its `tool.call` returned): nothing of it waits. */
  onToolSettled(callId: string): void {
    this.prompts.settled(callId)
  }

  /** A model request of a loop is about to go out (every turn.step): what that loop waited on was answered. */
  onLoopStep(agentId?: string): void {
    this.prompts.stepped(agentId)
  }

  /** A model request of a turn is about to go out (turn.step), from register.ts. */
  onTurnStep(turnId: string): void {
    this.turns.onStep(turnId)
  }

  /** A model response of a turn finished (turn.step's `stop` chunk), from register.ts. */
  onTurnStepStop(turnId: string, stopReason: string | null): void {
    this.turns.onStepStop(turnId, stopReason)
  }

  /** Turn events, from register.ts. */
  async onTurnStart(turnId: string, text: string, agentId?: string): Promise<void> {
    // The main loop's turns only. Every hook hears a subagent's start (a
    // background one included), but its end is not counted (register.ts
    // filters turn.complete by agent id), so counting the start left the
    // session busy after the main turn ended, and the Inbox's replies waited.
    // Auto reload does not wait for subagents either.
    if (agentId) return
    this.host.debug(`turn.start ${turnId}: ${JSON.stringify(text.slice(0, 160))}`)
    this.inbox?.onMainTurnStart()
    this.autoReload?.onInputMoved()
    this.inputMoved()
    const drop = this.turns.onTurnStart(turnId, text)
    if (drop) await this.host.abortTurn(drop).catch(() => undefined)
    this.pushBridgeStatus()
  }

  onTurnComplete(turnId: string, answer: string, aborted: boolean): void {
    this.host.debug(`turn.complete ${turnId}${aborted ? ' (aborted)' : ''}: ${answer.length} chars`)
    this.turns.onTurnComplete(turnId, answer, aborted)
    this.prompts.ended()
    this.inbox?.onMainTurnComplete(turnId)
    this.pushBridgeStatus()
    // The review loop: the agent's answer joins an open `last` screen's picker.
    if (this.session.reviewLoop && !aborted) void this.pushLastMessages().catch(() => undefined)
  }

  private pushBridgeStatus(): void {
    for (const launch of this.launches.values()) launch.bridge?.pushStatus()
    this.inbox?.pushAskStatus()
  }

  // --- Names ----------------------------------------------------------------------

  /**
   * Tell same-named open reviews apart (two `QUESTIONS.md` in different
   * folders become `a/QUESTIONS.md` and `b/QUESTIONS.md`) in the status line,
   * toasts and decision headings. Recomputed whenever a launch opens, learns
   * its server's target, or is renamed; the full path is always in the
   * message's Target line.
   */
  private refreshSubjects(): void {
    const launches = [...this.launches.values()].filter((launch) => !launch.closedByAgent)
    const subjects = plannotatorDistinctSubjects(
      launches.map((launch) => ({ subject: launch.baseSubject ?? launch.subject, ...(launch.target !== undefined ? { target: launch.target } : {}) })),
    )
    launches.forEach((launch, index) => {
      launch.baseSubject ??= launch.subject
      launch.subject = subjects[index] ?? launch.subject
    })
  }

  // --- Status line ---------------------------------------------------------------

  private refreshStatus(): void {
    const open = this.openLaunches()
    if (open.length === 0) {
      this.host.status(undefined)
      return
    }
    if (open.length === 1) {
      const [only] = open
      const state = !only?.url ? 'starting review server…' : only.kind === 'plan' ? 'waiting for your review' : 'waiting for you'
      this.host.status(`${only?.subject} · ${state}`)
      return
    }
    this.host.status(`${open.length} open · ${open.map((launch) => launch.subject).join(' · ')}`)
  }
}
