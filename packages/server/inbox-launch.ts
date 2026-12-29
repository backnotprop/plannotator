/**
 * Launch agents from the Inbox, PR 1 (PLAN `.ops/work/launch-plan/PLAN.md`):
 * the person picks "New Claude Code session" in compose's To, writes and
 * sends; the agent starts in the project with the person's own setup, and
 * the thread is an ordinary thread with one quiet run line.
 *
 * This file is the engine, the same for every agent. What one agent does
 * (its CLI, its settings, trust, how it connects, its permission transport)
 * is its `LaunchHost` (inbox-launch-host.ts), held in `hosts` by the agent's
 * id: `claude-code` is inbox-launch-claude.ts. A record whose agent has no
 * host here (a downgrade) gets no line, no sweep and `404 launch_not_found`.
 *
 * We start nothing that lives on its own: the agent's own background host
 * keeps the session (`claude --bg`). Messages move over the links the Inbox
 * already has (Claude Code: the mod's bridge poll). Behind
 * `inboxLaunch.enabled` (on unless it is false; Settings → Agents' "Start
 * agents from New message" switch, read live): off, every route here but the
 * settings one answers 404 and nothing else changes.
 *
 * The flow (compose's Send, packages/server/inbox-compose.ts):
 *  1. `prepare`: the project's folder must be there (422 folder_missing) and
 *     the agent available (409 agent_unavailable). Nothing is written. A
 *     scratch launch (PR 3) then makes `<scratch root>/<thread-name slug>`
 *     (`-2`, `-3` when taken, never through a link); Delete purges and
 *     removes that folder, and only while it is still the one it made.
 *  2. Compose writes the thread addressed to a placeholder
 *     `{ <agent>, launch:<id> }` with `launch` on the root. No poll can
 *     claim a placeholder, and a replayed key never starts a second agent.
 *  3. `begin`: the host's `start` in the background; the answer comes at
 *     once. The host's id moves the root to the real session
 *     (`store.settleLaunch`), which then takes it as its first turn through
 *     the existing new-thread wake. A failed start sets `launch.error`.
 *
 * The run line is computed on read (`inboxRunOf`, packages/core/inbox-run-line.ts)
 * from the launch record, the host's `live` state, and its `sessions`, read
 * at most every 10 s and only while a window watches and a line could
 * change (a turn runs, or the host last said it waits on a prompt). A
 * person's reply to a launched session that is not live restarts it (the
 * host's `resume`), once per reply; one that does not take reads failed, and
 * on boat is tried again for as long as a message waits (inbox-start-retry.ts).
 *
 * The person's login shell is read once when the Inbox starts, ahead each
 * time the composer picks "Start Claude Code" and for Settings → Agents when
 * stale (while the switch was never set: what it follows), and by each start
 * for its own env, after the Send answered. A Send decides from the last
 * finished read and waits only for one under way, or when none ever finished. Every other host
 * call runs with the Inbox's own env through the launch filter
 * (`launchPlainEnv`), and none of them kills a process group.
 *
 * Window routes (same origin and `serverSession`; never over the tailnet for
 * the settings):
 *   GET  /api/inbox/launch/:id/steps     its agent's steps in this turn or the last (the rolling lines), in memory only; `?detail=1` adds each step's output, patch and thought
 *   POST /api/inbox/launch/:id/stop      the host's stop (`claude stop`)
 *   POST /api/inbox/launch/:id/open      Terminal: the host's attach command (or what trusts the folder); macOS and Windows. From
 *                                        another computer's window or a phone, only `claude attach` to a running session
 *   POST /api/inbox/launch/:id/delete    stop, remove, and the launch folder; the thread stays
 *   POST /api/inbox/launch/:id/retry     Try again after a failed start, restart or connection
 *   POST /api/inbox/launch/:id/trust     Trust folder: the host saves the trust, then Try again (owner only, tailnet too)
 *   POST /api/inbox/launch/settings      `{ full_permissions }`, `{ scratch_dir }` or `{ start_in }` (Settings → Agents)
 *   POST /api/inbox/launch/choose-folder macOS's folder dialog on this computer ("Choose in Finder…"; its own window only)
 *   GET  /api/inbox/launch/settings      the switch as it stands (never set: what the login shell says)
 *
 * And one route for a launched session's own permission hook, guarded like
 * the bridge (Claude Code's: inbox-launch-claude-permission.ts):
 *   POST /api/inbox/launch/:id/permission  the hook's long poll; the answer is the person's, from the thread
 *   POST /api/inbox/launch/:id/waiting     its Stop hook: the background work the turn left running
 */

import {
  checkNewHomeFolder,
  folderIdentity,
  folderPlacesFor,
  folderRefusalMessage,
  isHomeItself,
  listHomeFolders,
  makeHomeFolder,
  noStartMessage,
  resolveHomeFolder,
  sameFolderIdentity,
  shownParent,
  type FolderPlaces,
  type HomeFolder,
  type HomeFolderListing,
  type HomeFolderRefusal,
} from "./inbox-home-folders";
import { createFolderReader, outsideHome } from "./inbox-folder-reader";
import type { InboxFolderGate } from "./inbox-folder-gate";
import { createDriveList } from "./inbox-drives";
import { checkGitRemote, cloneTarget, defaultCloneFolder, originKeyOf, readLastCloneFolder, runGitClone, tildeOf, writeLastCloneFolder, type CloneRun } from "./inbox-launch-clone";
import { COORDINATOR_CAPS } from "@plannotator/shared/inbox/coordinator-fields";
import { parseInboxGitUrl } from "@plannotator/core/inbox-git-url";
import { inboxLaunchNotReadyWords } from "@plannotator/core/inbox-launch-ready";
import { LaunchChoiceError, launchChoicesReadable, parseLaunchChoice, type InboxLaunchChoice } from "@plannotator/core/inbox-launch-choice";
import { readLastLaunchChoice, withinLaunchWait, writeLastLaunchChoice } from "./inbox-launch-choice";
import { claudeSettingsFilePath, readClaudeSettingsFile } from "./inbox-launch-claude-settings-file";
import { accessSync, appendFileSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { InboxPlace } from "@plannotator/shared/inbox/connection";
import type { InboxRex, InboxRexStatus } from "./inbox-rex";
import { INBOX_REX_RESUME_AFTER_BOOT_MS, inboxListingSessionAgents, inboxProcessListing, inboxRexResumeHeld, type InboxRexHeld } from "./inbox-rex-resume";
import { inboxCardStartTitle } from "@plannotator/core/inbox-types";
import { INBOX_ANTIGRAVITY_HOST, inboxHandoffOwner, inboxHostName, inboxId, isInboxAssistantRelay, isInboxNote, isT3ThreadId, inboxLaunchInRex, inboxLaunchInOrca, inboxLaunchInT3, inboxLaunchRexUnstoppable, inboxSavedResume, type InboxComposeLaunch, type InboxLaunchInner, type InboxLaunchAgent, type InboxLaunchFrom, type InboxLaunchRecord, type InboxLaunchTrust, type InboxLaunchUntrusted, type InboxListRow, type InboxMessage, type InboxProject, type InboxRun, type InboxWaitingOn, isAgentAuthor, isPersonAuthor } from "@plannotator/core/inbox-types";
import { inboxLaunchedSession, inboxRunOf, INBOX_REX_MAY_RUN, INBOX_REX_NOT_HERE_AGAIN, INBOX_REX_REFUSED_AGAIN, INBOX_REX_SERVER_AWAY_AGAIN, INBOX_REX_SHARED_AGAIN, INBOX_REX_STILL_RUNS, INBOX_RUN_IN_REX_COULDNT, INBOX_RUN_IN_REX_ELSEWHERE, INBOX_RUN_IN_REX_NO_ANSWER, INBOX_RUN_IN_REX_NO_TAB, INBOX_RUN_IN_REX_OPEN, INBOX_RUN_IN_REX_STOP, INBOX_RUN_IN_T3_AGAIN, INBOX_RUN_IN_T3_OPEN, INBOX_RUN_IN_T3_STOP, INBOX_RUN_SILENT_AFTER_MS, INBOX_RUN_START_GRACE_MS, type InboxRunHostState } from "@plannotator/core/inbox-run-line";
import { INBOX_T3_DRIVERS } from "@plannotator/core/inbox-launch-choice";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { derivePersonThreadSubject } from "@plannotator/core/inbox-questions";
import { INBOX_SCRATCH_PICK, inboxScratchCandidate, inboxScratchSlug } from "@plannotator/core/inbox-scratch";
import { loadConfig, resolveInboxLaunch, saveConfig } from "@plannotator/shared/config";
import { terminalWindowArgv } from "./inbox-launch-terminal-window";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { askFolders, folderHeld } from "@plannotator/shared/inbox/folder-asks";
import { inboxDir, InboxError } from "@plannotator/shared/inbox/schema";
import { INBOX_CLOUD_PLACES_DIR } from "@plannotator/core/inbox-cloud";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxSectionWhileRoutineRuns } from "@plannotator/shared/inbox/list";
import { createAgentEnvironmentFor, type AgentEnvironment, type AgentRunResult } from "./inbox-agents";
import { createClaudeLaunchHost } from "./inbox-launch-claude";
import { claudeWithBoat, createClaudeBoatLaunchHost } from "./inbox-launch-claude-boat";
import { createPiLaunchHost } from "./inbox-launch-pi";
import { createOhMyPiLaunchHost } from "./inbox-launch-omp";
import { BOAT_FROM_NAME, boatBranch, BoatNotLinked, type LaunchBoat } from "./inbox-launch-boat";
import { BOAT_NOT_LINKED_START } from "./inbox-launch-boat-linked";
import { boatFrom } from "./inbox-launch-boat-work";
import { createConductorLaunchHost, type ConductorHostOptions } from "./inbox-launch-conductor";
import { createCodexLaunchHost } from "./inbox-launch-codex";
import { createOpenCodeLaunchHost } from "./inbox-launch-opencode";
import { createVibeLaunchHost } from "./inbox-launch-vibe";
import { createAntigravityLaunchHost } from "./inbox-launch-antigravity";
import { createMuseLaunchHost } from "./inbox-launch-muse";
import { createGrokLaunchHost } from "./inbox-launch-grok";
import { createAcpTableLaunchHosts } from "./inbox-launch-acp-agents";
import { createT3LaunchHost, t3LaunchWriterOf, t3TitleOf } from "./inbox-launch-t3";
import { createOrcaLaunchHost } from "./inbox-launch-orca";
import { INBOX_ORCA_AGENTS, INBOX_RUN_IN_ORCA_AGAIN, INBOX_RUN_IN_ORCA_OPEN, INBOX_RUN_IN_ORCA_STOP } from "@plannotator/core/inbox-launch-choice";
import { LOGIN_ENV_FALLBACKS, launchPlainEnv, launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { pathFoldersOf } from "./env-path";
import type { LaunchAvailability, LaunchDelivery, LaunchHost, LaunchHostDelivery, LaunchHostContext, LaunchHostPermissions, LaunchHostResult, LaunchLive, LaunchSessions, LaunchStartFailure, LaunchStartWhy, LaunchSuperReader, LaunchTrustOffer, LaunchTurnError, LaunchTurnText } from "./inbox-launch-host";
import { createStartRetries } from "./inbox-start-retry";
import { openPermissionSince } from "./inbox-launch-permission";
import { INBOX_CROSS_SITE_BODY, INBOX_FULL_WINDOW_ONLY_BODY, INBOX_MACHINE_WINDOW_ONLY_BODY, INBOX_OPEN_WINDOW_ONLY_BODY, INBOX_WINDOW_ONLY_BODY, isCrossSiteRequest, isWindowRequest } from "./inbox-cross-site";
import { samePlace } from "./agent-files";
import { launchTurnErrorNote, writeLaunchNote } from "./inbox-launch-host";
import { clearAcpTurn } from "./inbox-launch-acp-cut";
import { createLimitWaits, limitRow, type LimitReading } from "./inbox-limit-waits";
import { createRunSteps, type RunSteps } from "./inbox-run-steps";
import { createRunStepFeeds } from "./inbox-run-steps-feed";
import { feedsWithEdits, type FileEdits } from "./inbox-file-edits";
import { createWaitingJobs, type WaitingJobs } from "./inbox-waiting-jobs";
import { boatNotLinked, checkStartInPair, composeStartIn, startInTakes, startsOnBoat } from "./inbox-launch-start-in";
import { createStartPlaces, gitBranches, gitBranchThere, START_PLACES_WAIT_MS, startOfTarget, startPlaceRecord } from "./inbox-launch-places";
import { runtime as gitRuntime } from "./git";
import { createKeptAnswer, type KeptAnswer } from "./inbox-launch-kept-answer";
import { commandByOf } from "./inbox-command-by";
import type { InboxCloudFacts, InboxStartIn, InboxStartInPlace, InboxStartPlace } from "@plannotator/core/inbox-types";
import type { CloudFacts } from "./inbox-cloud-facts";
import type { CoordinatorWorkerOffers } from "@plannotator/shared/inbox/coordinator-types";

/** The run line's words after a Stop by command (`stopped_by_command`), after "<agent> stopped.". */
const INBOX_STOPPED_BY_COMMAND = "Stopped by command, not by you. A reply starts it again.";
const START_LOG_MAX = 256 * 1024;

/** A Super Thread reader's launch, kept in its launch folder until it is stopped (`startEphemeral`, `stopEphemeral`). */
type EphemeralReader = { via: "own" | "rex" | "t3" | "orca"; ref: string; launch: InboxLaunchRecord; project_id: string; session?: string; assistant?: true };
const EPHEMERAL_READER_FILE = "super-reader.json";

const AVAILABLE_TTL_MS = 30_000;
const HOST_TTL_MS = 10_000;
const STOP_SETTLE_MS = 3_000;
/**
 * New message's sessions read never waits on an agent's own check (its `--version`, its sign-in read: up to 10 s
 * each) or on `ps`: it says the last answer and asks again in the background, one check per agent however many
 * windows read. An agent that could not start is asked again this often (the person may have just installed, updated
 * or signed in to it): New message reads every 5 s (`COMPOSE_SESSIONS_REFRESH_MS`), so it shows a read or two later.
 * One that could start is asked again every `AVAILABLE_TTL_MS`, as before.
 */
export const OFFER_RECHECK_MS = 5_000;
/**
 * What a read says for an agent whose first check failed or ran past its time-out (`KEPT_ANSWER_TIMEOUT_MS`), as a failed
 * check always said. Every read before an agent's first answer waits on that one check until it settles (four places
 * act on the first To list they get, so it never silently lacks an agent whose check is merely slow); the checks start
 * when the first window watches (`warmOffers`), so a first read rarely waits at all.
 */
const COULD_NOT_CHECK: LaunchAvailability = { ok: false, missing: false, reason: "could not check" };
/** A `ps` that could not run (or hung) is tried again by New message's read after this long, not on every read. */
export const LISTING_RETRY_MS = 10_000;

/** Why a start in Rex couldn't ask Rex for its tab (`startInRex`). */
type RexAway = "absent" | "server" | "shared" | "refused";
/** A failed line's cause for a start in Rex that can't go to the background (a reply's restart, a place picked in Rex). */
function rexAwayText(away: RexAway): string {
  return away === "refused" ? INBOX_REX_REFUSED_AGAIN : away === "server" ? INBOX_REX_SERVER_AWAY_AGAIN : away === "shared" ? INBOX_REX_SHARED_AGAIN : INBOX_REX_NOT_HERE_AGAIN;
}
/** The longest a thread read waits for a host read when it has no last answer to draw from (`runOf`); otherwise it never waits. */
export const RUN_FIRST_READ_WAIT_MS = 250;

/**
 * Compose's `to.launch`: a project's folder, or a new scratch folder. `trust`: the person pressed Trust and start on
 * this reading of it; the press is the consent, so the Send saves the trust ("Trusting a folder").
 */
export type InboxLaunchTarget = (
  // `resume`: the saved line's Resume (`resumeTarget` only, never a request's `to`): the ended session, resumed as itself (`adopted_session`).
  | { agent: InboxLaunchAgent; project_id: string; resume?: string }
  | { agent: InboxLaunchAgent; scratch: true }
  | { agent: InboxLaunchAgent; folder: string; create?: true; clone?: { url: string; branch?: string } }
) & {
  trust?: InboxLaunchTrust;
  choice?: InboxLaunchChoice;
  /** New coordinator's other ticked projects: the session may open files there too (`InboxLaunchRecord.also_folders`). */
  also?: InboxLaunchAlso[];
  /** New message's "Starts in" for this message only (inbox-launch-start-in.ts); absent: Settings → Agents' "Start new agents in". */
  start_in?: Exclude<InboxStartIn, `own:${string}`>;
  /** With a runtime `start_in`: the place in it for this message only (inbox-launch-places.ts); absent: its default place. */
  place?: InboxStartPlace;
};

/** One more project a start may open files in: this Inbox's project, or a folder that becomes one ("Add a folder…"). */
export type InboxLaunchAlso = { project_id: string } | { folder: string };
/** As many as a coordinator may look after. */
export const LAUNCH_ALSO_MAX = COORDINATOR_CAPS.looks_after;
/** The agents that can open `also_folders`: their host hands them to the session, and Pi opens any folder by itself. */
const LAUNCH_ALSO_AGENTS: ReadonlySet<string> = new Set(["claude-code", "codex", "opencode", "pi", INBOX_ANTIGRAVITY_HOST]);

function alsoOfTarget(value: Record<string, unknown>): { also?: InboxLaunchAlso[] } {
  if (value.also === undefined) return {};
  const refuse = () => new InboxError("validation_error", `to.launch.also: up to ${LAUNCH_ALSO_MAX} of { project_id } or { folder }.`, { field: "to.launch.also" });
  if (!Array.isArray(value.also) || value.also.length > LAUNCH_ALSO_MAX) throw refuse();
  const also = value.also.map((entry: unknown): InboxLaunchAlso => {
    const one = entry as { project_id?: unknown; folder?: unknown } | null;
    if (one && typeof one === "object") {
      if (typeof one.project_id === "string" && one.folder === undefined) return { project_id: one.project_id };
      if (typeof one.folder === "string" && one.project_id === undefined) return { folder: one.folder };
    }
    throw refuse();
  });
  return also.length > 0 ? { also } : {};
}

function choiceOfTarget(value: Record<string, unknown>): { choice?: InboxLaunchChoice } {
  try {
    const choice = parseLaunchChoice(value, null);
    return choice.model || choice.effort || choice.primary_agent ? { choice } : {};
  } catch (error) {
    const field = error instanceof LaunchChoiceError ? error.field : "model";
    throw new InboxError("validation_error", (error as Error).message, { field: `to.launch.${field}` });
  }
}

/** The reading a press was made on, or nothing when the press came without one. */
function trustOfTarget(value: Record<string, unknown>): { trust?: InboxLaunchTrust } {
  const trust = value.trust as { folder?: unknown; facts?: unknown } | null | undefined;
  if (trust === undefined) return {};
  const folder = trust?.folder;
  const facts = trust?.facts;
  if (typeof folder !== "string" || !Array.isArray(facts) || !facts.every((fact) => typeof fact === "string")) {
    throw new InboxError("validation_error", "to.launch.trust: { folder, facts }, the reading the person pressed on.", { field: "to.launch.trust" });
  }
  return { trust: { folder, facts } };
}

/** Where the Inbox started a session (`launchedSessions`). */
export interface InboxLaunchedSession {
  in: "rex" | "t3" | "orca" | "background";
  block: string | null;
  ref: string | null;
}

/** How many `-N` names a scratch folder tries before it gives up. */
const SCRATCH_TRIES = 999;

/** The Stop a launch record keeps over a restart (the person's, else a coordinator's), or null. */
const stopOnRecord = (launch: InboxLaunchRecord): { at: string; by: "person" | "coordinator" } | null =>
  launch.stopped_by_person_at ? { at: launch.stopped_by_person_at, by: "person" } : launch.stopped_by_coordinator_at ? { at: launch.stopped_by_coordinator_at, by: "coordinator" } : null;

/**
 * What the Inbox remembers about a launch while it runs (never stored: a restart forgets it, and the line still reads
 * right). Except a Stop, whose it was, and the reply it held: the record keeps those (`stopped_by_person_at` or
 * `stopped_by_coordinator_at`, `held_reply`).
 */
interface Memo {
  startedAt: number;
  again: boolean;
  stoppedAt: number | null;
  /** The latest Stop was a coordinator's (`stopThread`), not the person's: the line never says "You stopped". */
  stoppedByCoordinator?: boolean;
  waitingSince: number | null;
  /** The session's state was known here at least once (a host read had it). */
  known?: boolean;
  /**
   * The wait in `waitingSince` was already there the first time this Inbox knew the session, for a launch from before
   * it started: a restart, not a new prompt (the Inbox list's Hide does not read it as new activity).
   */
  waitedFromBefore?: boolean;
  /**
   * In Rex, or in the background right after a boot, a reply waiting to start the session again: the last look at whether its old process may still run
   * (inbox-rex-resume.ts), `pending` while it reads; `held` is what the line says meanwhile.
   */
  rexCheck?: { at: number; held: InboxRexHeld | null; pending: boolean };
  /** In Rex, a reply waiting on a session that still reads live: the last look at whether its own pane closed. */
  paneCheck?: { at: number; pending: boolean };
  /** Rex said its own pane closed since the latest start: no start grace to wait out (its program ended with it). */
  paneClosed?: boolean;
  /** The session read live (a poll past `quietPolls`) since the latest start. */
  seenLive?: boolean;
  /** Only consecutive awake sweeps count toward a lost connection during a limit wait. */
  limitGap?: { last: number; awake: number };
  /**
   * After Stop or a respawn, the session's earlier polls keep it "live" for a
   * while: it counts as live again only once it starts a poll past this count.
   */
  quietPolls: number | null;
  /**
   * The respawn a person's reply caused: once per reply (`for`, the newest
   * pending reply's id). `connected` once it polled again; `failed` when it
   * exited non-zero. Retried by itself on boat alone (`startRetries`); here, Try again or a new reply.
   */
  respawn: { for: string; connected: boolean; failed: string | null; untrusted?: boolean } | null;
  /**
   * The session polled busy since the latest start or respawn. Until then a
   * turn it took (delivered) has not visibly begun: the line stays Starting
   * instead of blinking out between taking the turn and its next poll.
   */
  busySeen: boolean;
  /**
   * The newest reply still waiting when the person pressed Stop: it does not start the session again (that
   * would undo the Stop); the person's next reply does, and takes it along.
   */
  heldReply: string | null;
  /** The newest reply waiting when the person pressed Open in Terminal: held the same way if Codex could not take it before it ended. */
  openReply?: string | null;
  /**
   * The session's last turn ended in an error it wrote down (`LaunchHost.turnError`), while it is idle: the run line
   * says it couldn't answer, with Try again. `noted`: the entry whose note is in the thread (one per entry).
   * `tried`: the entry Try again sent the message past, which stands for nothing any more. `item`: the person's
   * message in this thread the failed turn was for, which Try again sends again; null when it was for none (a Ship
   * note, another thread's item, nothing the host could name): no Try again. Absent: the host can't tell (Claude Code).
   */
  turnError?: { key: string; at: number; item?: string | null; limit?: boolean; line?: string } | null;
  turnErrorNoted?: string | null;
  turnErrorTried?: string | null;
  /**
   * The last read of the host's turn error while the session was idle: what it found, when, the idle spell it was
   * read in (`spell`) and how long until the next read in that spell (`wait`, TURN_ERROR_READ_MS doubling to
   * TURN_ERROR_READ_MAX_MS). Cleared while the session is busy or away.
   */
  turnErrorRead?: { found: LaunchTurnError | null; at: number; spell: string; wait: number } | null;
  /** Clone from a git URL: the reply that started the clone again last (once per reply, as a respawn). */
  cloneFor?: string | null;
  /** When the running clone began: its percent shows only after a few seconds (E2). */
  cloneStartedAt?: number;
  /**
   * A `turnEnded` host (T3 Code): its app's last word on whether the session's turn ended (`value`, null when it
   * couldn't be asked), and when it was asked; `asking` while a question runs.
   */
  ended?: { at: number; value: boolean | "failed" | null } | null;
  endedAsking?: boolean;
  /** A T3 start the Inbox closed during, whose agent wrote since: its thread was looked for (`settleWritten`). */
  t3Settling?: boolean;
  /** An Orca start the Inbox closed during: asked again under its launch id once in this Inbox. */
  orcaReplayed?: boolean;
}

/** A host To offers: an agent of its own (every host but T3 Code's, which runs a launch's agent there). */
type AgentHost = LaunchHost & { readonly agent: InboxLaunchAgent };

/**
 * An idle launched session's turn error (`LaunchHost.turnError`, Claude Code's transcript, a few file calls in the
 * person's folder and Claude's) is read on the sweep that sees something happen (a turn ended, the session took an
 * item, a line in its thread: `readTurnError`), then again after 1 s, 2 s, 4 s, 8 s and every 10 s while nothing
 * more happens. A turn the Inbox saw end is read at once, and one too short to be said busy (an error that returns
 * at once) by the next second, as before; only a turn nothing in the Inbox started or saw (the agent going on by
 * itself, too briefly to be said busy) waits up to 10 s. Before, every second, for every idle launch (#2788).
 */
const TURN_ERROR_READ_MS = 1_000;
const TURN_ERROR_READ_MAX_MS = 10_000;

/** The clone percent shows once a clone has run this long (E2: a big repo, not every clone). */
const CLONE_PCT_AFTER_MS = 3_000;
/** How long the quiet check's answer for a URL is kept (`clone-check`). */
const CLONE_REACH_KEEP_MS = 60_000;
/** How old a start on boat that the Inbox closed during may be and still go on by itself; its line until then, or after. */
const BOAT_CUT_RESUMES_MS = 24 * 60 * 60_000;
/** How old words from a linked computer may be and still start an agent whose process ended. */
const FAR_STARTS_MS = 24 * 60 * 60_000;
const BOAT_START_CUT = "The Inbox closed before the agent was started on its boat machine.";

/** What the engine keeps per host: its availability (30 s), its sessions view (10 s), its permission transport. */
interface HostState {
  availability: { at: number; value: Promise<LaunchAvailability> } | null;
  /** The last answer, without waiting (null before the first). */
  lastAvailable: LaunchAvailability | null;
  /** New message's answer (`OFFER_RECHECK_MS`): `available`, or for a plugin on only in a project, `availableIn` the projects named. */
  offer: KeptAnswer<void, LaunchAvailability>;
  view: { at: number; sessions: LaunchSessions | null } | null;
  fetching: Promise<void> | null;
  permissions: LaunchHostPermissions;
}

/** What a launch adds to its thread's row: see `launchedRow`. */
export interface InboxLaunchRowWords {
  run: InboxRun["state"] | null;
  turn_error: boolean;
  limit: InboxListRow["plan_limit"] | null;
  waiting: InboxWaitingOn | null;
  /** The launch is a routine's run. */
  routine: boolean;
}

/** A list row with its launch's run word, and a session blocked on a prompt placed in Stopped on you. */
export function launchedRow<T extends InboxListRow>(row: T, words: InboxLaunchRowWords | null): T {
  if (!words) return row;
  if (words.limit) row = { ...row, plan_limit: words.limit };
  // A prompt in the window or Terminal, a permission question too: the session is blocked on the person (screen 09).
  if ((words.run === "waiting_terminal" || words.run === "waiting_answer") && row.resolved_at === null) return { ...row, section: "stopped", unread: true, run: null };
  const word = words.run === "starting" || words.run === "working" || words.run === "cloning" ? words.run : null;
  // The person's item waits on the start, not on a session that ended: the row says "Starting", no tick.
  // A start that failed, or an agent that is gone, uses the existing "not delivered" tick (screens 14, 15).
  const pending = row.delivery && row.delivery.state !== "delivered" ? row.delivery : null;
  const delivery = !pending
    ? row.delivery
    : word
      ? null
      : (words.run === "failed" && !words.turn_error) || words.run === "missing"
        ? { ...pending, state: "undelivered" as const, reason: "undelivered" as const, send_now: false }
        : row.delivery;
  // A routine's run going (its newest divider's own launch): New at least until it ends (list.ts), and the window
  // brings the row in at once (`scheduled_running`). Counts and `unread` stay the rules' own.
  if (words.routine && word) return { ...row, run: word, delivery, section: inboxSectionWhileRoutineRuns(row), scheduled_running: true };
  return { ...row, run: word, delivery, ...(words.waiting ? { waiting_on: words.waiting } : {}) };
}

export function createInboxLaunch(options: {
  limitLatest?: (host: "codex" | "claude-code", login?: string) => LimitReading | null;
  limitRead?: (host: "codex" | "claude-code") => Promise<LimitReading | null>;
  store: InboxStore;
  /** The mod's bridge poll: Claude Code's sessions say through it whether they are live and busy. */
  live: { runStateOf(session: string): LaunchLive | null; lastHeardOf?(session: string): number | null };
  /** Whether a turn runs in a T3 Code thread, as T3's own state says (inbox-t3-turns.ts): a launch in T3 Code's. */
  t3BusyOf?: (thread: string) => boolean | null;
  runSteps?: RunSteps;
  /** `LaunchHostContext.codexLimits`. */
  codexLimits?: (params: unknown) => void;
  /** The files its agents say they edit, for the windows that show them. */
  fileEdits?: FileEdits;
  /** `LaunchHostContext.hostFacts`. */
  hostFacts?: LaunchHostContext["hostFacts"];
  /** Background work a launched agent at rest still waits on (inbox-waiting-jobs.ts); its own by default. */
  waitingJobs?: WaitingJobs;
  /** A started Antigravity session named itself (ACP's title update): the session's name, as the agentapi path names one. */
  sessionTitle?: (session: string, title: string) => void;
  dataDir: string;
  serverSession: string;
  homeDir: string;
  platform: NodeJS.Platform;
  /** The person's login-shell env (inbox-launch-env.ts `createLoginEnv`): read for a launch, and for Settings → Agents while the switch was never set. */
  loginEnv: () => Promise<LaunchEnv>;
  /** The Inbox's own env (the plain calls: status, stop, respawn, rm). */
  ownEnv: () => Readonly<Record<string, string | undefined>>;
  /** Folders agents install themselves in (Claude Code's), searched after the Inbox's PATH (none in a sandboxed test). */
  installDirs: readonly string[];
  displayFolder: (path: string) => string;
  /** When a session's subagent ended (ms); null while it goes on or is not known (inbox-subagents.ts). */
  subagentEndedAt?: (session: string, subagent: string) => number | null;
  /** What waits here for started agents from threads of a linked computer (inbox-far-host-wakes.ts). */
  far?: {
    waiting: (sessions: ReadonlySet<string>) => Map<string, InboxMessage[]>;
    item: (id: string) => InboxMessage | null;
  };
  /** Commands the person allowed, remembered as rule lines (inbox-permission-scope.ts). */
  rememberedPermissions?: { lines: () => readonly string[]; remember: (line: string) => void };
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** The windows should read the list and open thread again (a start settled, a stop). */
  onChange: () => void;
  /**
   * The wakes that deliver through `deliver` should look again now: a session starts again here (a respawn), or what an
   * Open in Terminal held goes on here after Terminal did not open. A delivery cut off by Stop or Open answered `hold`,
   * which drops the wake's claim with no retry of its own, and a respawn the engine began itself writes no line.
   * `started`: this session is up again after a failed start, so what it did not take then waits no longer.
   */
  lookAgain?: (started?: string) => void;
  /**
   * A thread's agent begins starting, by any path: a first start, Try again, Trust folder, a clone, a reply's (or a
   * note's) respawn. Called before the start is known to take (inbox.ts: a coordinator chat's "not running" goes, and
   * the ACP agents' wakes look again, since what waits for a start is not retried by itself).
   */
  onStart?: (threadId: string) => void;
  /** The argv that runs this Plannotator (the permission hook's command): the Inbox's own `selfCommand`. */
  selfCommand: readonly string[];
  /** What passes by of the agents in the cloud (inbox-cloud-facts.ts). Absent: nothing is kept of it. */
  facts?: Pick<CloudFacts, "conversation" | "turnEnded" | "of">;
  /** Runs the process of a launch with `boat` on the person's boat account (inbox-launch-boat.ts). Absent: none has it. */
  boat?: (launchDir: (id: string) => string) => LaunchBoat;
  /**
   * Whether this computer has a boat account linked now (Settings → Cloud agents, `cloudAccounts.isLinked("boat")`): New
   * message's "Starts in" and Settings → Agents offer boat only then, and a start there is refused while it isn't.
   * Read from a file, never from boat. Absent: never (or no `boat`).
   */
  boatLinked?: () => boolean;
  /** The `cloud-agents` switch. Off: a start setting that says boat reads as none, and boat is named nowhere. Absent: on. */
  boatOn?: () => boolean;
  /**
   * A launch on boat: "seating" while its machine is being made or woken (boat may hold starts back), else when it was
   * ready, else null (inbox-launch-boat-linked.ts). Its start's grace counts from then: a start boat made wait is a
   * start that takes longer, never one that failed.
   */
  boatSeating?: (launchId: string) => number | "seating" | null;
  /** Agents in Conductor's cloud, with the person's linked Conductor account (inbox-launch-conductor.ts). Absent: none. */
  conductor?: ConductorHostOptions;
  /** More agents beside Claude Code, made with the engine's context (a test's fake host). Each is held by its own `agent`. */
  hosts?: (context: LaunchHostContext) => LaunchHost[];
  /**
   * The wake text a launched message's session would get from its agent's own wake (inbox.ts: the bridge command,
   * as `codexQueueMessage` words it), for a host that must send it as the session's first turn (`startsWithTurn`,
   * T3 Code). Without it such a host gets the message's own words.
   */
  firstTurn?: (root: InboxMessage) => string;
  /** This Inbox was started over SSH (`SSH_CONNECTION` at start): macOS keeps Claude Code's login locked there, so the launch block names that cause. */
  startedOverSsh?: boolean;
  /** How long a start in T3 Code (`t3 thread start`) may take before its line says it didn't answer (a test makes it short). */
  t3StartTimeoutMs?: number;
  /** How long a start in Orca (`orca agent launch`) may take before its line says it didn't answer (a test makes it short). */
  orcaStartTimeoutMs?: number;
  /** How long "Starts in"'s list of a runtime's places waits for it (START_PLACES_WAIT_MS; a test makes it short). */
  placesWaitMs?: number;
  /**
   * The Claude Code sessions whose polls already named this Orca chat (the Orca wake's `sessionsOf`): a start that
   * settles on the chat links them at once, as their next poll would (their Claude may already sleep).
   */
  orcaSessionsOf?: (chat: string) => readonly string[];
  /** This computer's name as linked machines know it: a launch another machine sends is refused in words that name it. */
  machineName?: () => string | null;
  /** The release this Inbox runs: New message's held start names it (`InboxLaunchHeld.plannotator`). Absent: "dev". */
  version?: string;
  /** The machine's system and drive folders (`folderPlacesFor`; tests name their own). */
  folderPlaces?: FolderPlaces;
  /** The folders macOS asks the person about (inbox-folder-gate.ts): a start waits for its own. */
  folderGate?: InboxFolderGate | null;
  /** How long a read of a folder outside home may take (`FOLDER_READ_TIMEOUT_MS`; tests shorten it). */
  folderReadTimeoutMs?: number;
  /** macOS's folder dialog ("Choose in Finder…"): the folder picked, or null when the person cancelled (tests stand in). */
  chooseFolder?: () => Promise<string | null>;
  /**
   * This computer's Rex (inbox-rex.ts): where a new agent starts when Settings → Agents' "Start new agents in" says
   * Rex (a tab of the Inbox's own Rex session for the project), `appAttachedNow` for that setting's row and
   * `attachedKnown` for New message's "Starts in" (no read of its own); Stop closes its pane, and a reply finds out at
   * once when that pane is gone. Absent: no Rex.
   */
  rex?: Pick<InboxRex, "open" | "appAttachedNow" | "paneGone" | "closePane"> & Partial<Pick<InboxRex, "shared" | "attachedKnown" | "sessions">> & { headless?: boolean };
  /** Where a live session says it runs (its polls' place hint): Stop of a launch in Rex finds out whether it is still in its own pane. */
  placeOf?: (session: string) => InboxPlace | null;
  /** What a session's confirmed Rex pane says it is doing (inbox-rex.ts `statuses`), for a launch that runs in Rex. */
  rexStatus?: (session: string) => InboxRexStatus | null;
  /** The thread's agent works in other open threads too: its line shows no work here (`InboxRun.quiet`). */
  quiet?: (threadId: string) => boolean;
  /** Every process's command line (`ps`), for whether a Rex tab still runs a session (inbox-rex-resume.ts); tests stand in. */
  processListing?: () => Promise<string | null>;
  /** How long New message's agent check or `ps` may run before it is given up (`KEPT_ANSWER_TIMEOUT_MS`; tests shorten it). */
  offerTimeoutMs?: number;
  /** Ends one process (SIGTERM): Stop of an agent in a Rex pane the Inbox did not open; tests stand in. */
  endProcess?: (pid: number) => boolean;
  now?: () => number;
  log?: (line: string) => void;
}) {
  const { store, json } = options;
  const runSteps = options.runSteps ?? createRunSteps();
  const waitingJobs = options.waitingJobs ?? createWaitingJobs({ now: options.now });
  const stepFeeds = feedsWithEdits(createRunStepFeeds(runSteps, waitingJobs), (launchId, said) =>
    options.fileEdits?.take(launchId, () => {
      const root = sessionIndex().byLaunch.get(launchId)?.[0];
      return root ? { host: root.launch!.agent, name: launchNameOf(root), cwd: root.launch!.folder } : null;
    }, said),
  );
  // A job started or ended: the list's rows say so (`decorate`).
  // Only a launch at rest shows its jobs: a job that starts or ends mid-turn changes nothing on its row (it reads
  // Working, and the turn's end changes it anyway), so no list change goes out for it, whatever the count of agents.
  waitingJobs.subscribe((launchId, atRest) => {
    const turn = runSteps.read(launchId);
    if (atRest || !turn || turn.ended_at !== undefined) options.onChange();
  });
  const now = options.now ?? Date.now;
  /**
   * When this Inbox started: a launch from before it may have been waiting already (`waitedFromBefore`), and a wait
   * counted from a launch's start counts from here after a restart (what it heard before is gone).
   */
  const bootAt = now();
  const log = options.log ?? (() => {});
  // config.json, parsed again only when the file changed: the list, the sweep and every route ask, flag off included.
  let configCache: { key: string; value: ReturnType<typeof resolveInboxLaunch> } | null = null;
  const config = () => {
    let key = "absent";
    try {
      const stat = statSync(join(getPlannotatorDataDir(), "config.json"));
      key = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch {
      // No config.json: the defaults.
    }
    if (configCache?.key !== key) {
      configCache = { key, value: resolveInboxLaunch(loadConfig()) };
    }
    return configCache.value;
  };
  /** "Start new agents in" as it counts now: boat only while its switch is on. */
  const startInSet = () => (config().startIn === "boat" && options.boatOn?.() === false ? "inbox" : config().startIn);
  const enabled = () => config().enabled;

  /**
   * Folders outside home (approval "inbox-launch-any-folder"): any folder but a system or hidden one, so a folder on
   * another drive works. Read off this process with a short timeout (`inbox-folder-reader.ts`), so a drive that
   * doesn't answer never freezes the Inbox; folders in home are read here, as always.
   */
  const places = options.folderPlaces ?? folderPlacesFor(options.platform);
  const drives = createDriveList({ platform: options.platform });
  const reader = createFolderReader({ home: options.homeDir, platform: options.platform, places, timeoutMs: options.folderReadTimeoutMs, drives: () => drives.known().map((d) => d.path) });
  const resolveFolder = (typed: string): HomeFolder => resolveHomeFolder(options.homeDir, typed, places);
  /** A typed folder, read where it is: in process in home, off it outside home (a slow drive answers `slow` with its name). */
  const resolveFolderAnywhere = async (typed: string): Promise<{ ok: true; value: HomeFolder } | { ok: false; slow: string }> => {
    if (outsideHome(options.homeDir, typed)) return reader.resolve(typed);
    const slow = await askFolders([pathInHome(typed)]);
    return slow ? { ok: false, slow } : { ok: true, value: resolveFolder(typed) };
  };
  /** A typed folder in home as a path (`~/code`, `code`). */
  const pathInHome = (typed: string): string => resolve(options.homeDir, typed.trim().replace(/^~\/*/, ""));
  /** A refused listing's answer: the same words here and through a linked machine's forward. */
  const refusedListing = (refused: HomeFolderRefusal): Response =>
    refused === "hidden"
      ? json({ error: "Hidden folders aren't listed.", code: "folder_hidden" }, 422)
      : refused === "system"
        ? json({ error: "System folders aren't listed.", code: "folder_system" }, 422)
        : refused === "home_only"
          ? json({ error: "Only folders inside the home folder.", code: "folder_outside_home" }, 422)
          : json({ error: "That isn't a full path.", code: "folder_bad_path" }, 422);
  const slowAnswer = (name: string): Response => json({ error: `${name} isn't responding.`, code: "folder_slow", drive: name }, 504);

  /**
   * Every call but a start: the Inbox's env through the launch filter, its PATH
   * followed by the last login shell's and the agents' own install folders
   * (`installDirs`), so a CLI the Inbox's PATH lacks is still found
   * without running a shell.
   */
  let loginPath: string[] = [];

  /**
   * The person's login shell: read the first time it is needed (`warmLogin`: New message's sessions read, never at
   * Inbox start; nothing runs on Windows), for Settings → Agents and the
   * composer's "Start Claude Code" while the switch was never set (what it follows), and by each start for
   * its own env, after the Send answered. One read at a time: callers meanwhile share it. Of a read only its
   * PATH (for the plain env) and the names the hosts keep (`shellNames`: Claude Code's skip-permissions
   * export and CLAUDE_CONFIG_DIR) are kept here. A start never uses a held env: each start reads its own. The
   * whole env goes to the hosts' `loginRead`; only OpenCode's keeps it, in memory, for its model-list reads (a key
   * exported in the shell rc decides which providers OpenCode lists), never for a start.
   */
  let shell: { kept: LaunchEnv; at: number } | null = null;
  /** Settings → Agents reads the shell again only when its last read is older than this. */
  const SHELL_READ_FRESH_MS = 60_000;
  const shellFresh = () => shell !== null && now() - shell.at < SHELL_READ_FRESH_MS;
  let reading: Promise<LaunchEnv> | null = null;
  const readLogin = (): Promise<LaunchEnv> => {
    reading ??= (async () => {
      try {
        // Windows has no login shell to read (`$SHELL -ilc`): the Inbox's own env stands in, through the same filter a
        // login read gets (`launchPlainEnv`: no PLANNOTATOR_*, no per-session Claude names), and nothing runs. Never `{}`:
        // a start with an empty env, or the Claude supervisor it starts, has no PATH, no USERPROFILE and no sign-in env.
        const login = options.platform === "win32" ? launchPlainEnv(options.ownEnv(), [], "win32") : await options.loginEnv();
        // A stand-in from a login shell that did not answer (`LOGIN_ENV_FALLBACKS`) carries only the Inbox's own PATH:
        // keep the last good one, or agents found only on the login PATH (Codex, Pi) read as missing until the next read.
        if (login.PATH && !LOGIN_ENV_FALLBACKS.has(login)) loginPath = pathFoldersOf(login.PATH, options.platform);
        const kept: LaunchEnv = {};
        for (const name of hostList.flatMap((host) => host.shellNames)) if (login[name] !== undefined) kept[name] = login[name]!;
        // Only whether these are set (a sign-in token, a cloud provider's switch): never the value.
        for (const name of hostList.flatMap((host) => host.shellFlags ?? [])) if (login[name]) kept[name] = "1";
        shell = { kept, at: now() };
        for (const host of hostList) {
          // A host's own hook: one that throws never fails the login read (or the start waiting on it).
          try {
            host.loginRead?.(login);
          } catch {}
        }
        return login;
      } finally {
        reading = null;
      }
    })();
    return reading;
  };

  /**
   * The login shell read ahead, so a Send rarely waits on it: the first time it is needed (New message's sessions read),
   * never at Inbox start, which hooks do often (its rc files are the person's, and may prompt or start agents).
   */
  const warmLogin = () => {
    if (enabled() && shell === null && !reading) void readLogin().catch(() => {});
  };

  // ── Scratch folders (PR 3): `<root>/<thread-name slug>`, then `-2`, `-3` when taken ──

  /** Where new scratch folders go: Settings → Agents' `inboxLaunch.scratchDir`, else `<dataDir>/scratch`. Moving it applies to new folders only. */
  const scratchRoot = () => config().scratchDir ?? join(options.dataDir, "scratch");
  /** A folder's identity (`<dev>:<ino>[:<birth>]`, `folderIdentity`), or null when it is not there. */
  const inodeOf = folderIdentity;
  /**
   * A scratch folder is still the one the Inbox made: a real folder named as a slug, with no symbolic link
   * anywhere on its path, so it is still right inside the root's real path it was made in (the record holds
   * that real path), and the same folder (`inode`, recorded when it was made), never one made at that path
   * since. Only then may Delete purge and remove it; anything else (a link swapped in, pointing out of the
   * root, another folder, or none) is left alone.
   */
  const scratchIntact = (folder: string, inode: string | undefined): boolean => {
    try {
      return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(basename(folder)) && lstatSync(folder).isDirectory() && realpathSync(folder) === folder && sameFolderIdentity(inodeOf(folder), inode);
    } catch {
      return false;
    }
  };
  /**
   * Create a folder, undone (a thread that was never written): the folder goes only while it is still the one the Send
   * made (no link swapped in, the same inode) and still empty, so nothing anyone put there is ever removed.
   */
  const removeMadeFolder = (folder: string, inode: string): void => {
    try {
      if (!lstatSync(folder).isDirectory() || realpathSync(folder) !== folder || !sameFolderIdentity(inodeOf(folder), inode)) return;
      rmdirSync(folder);
    } catch {
      // Not empty, or gone: left as it is.
    }
  };
  /** `path` with its links resolved: the real path of the nearest folder that exists, then the rest as given. */
  const realPathOf = (path: string): string => {
    const rest: string[] = [];
    for (let dir = resolve(path); ; dir = dirname(dir)) {
      try {
        return join(realpathSync(dir), ...rest.reverse());
      } catch {
        if (dirname(dir) === dir) return resolve(path);
        rest.push(basename(dir));
      }
    }
  };
  /**
   * The git repository holding `path` (a `.git` in it or a folder above it, as given or through a link), or null. A
   * scratch root is never in one: each folder would join that repository's project, not its own.
   */
  const repositoryHolding = (path: string): string | null => {
    for (const start of new Set([resolve(path), realPathOf(path)])) {
      for (let dir = start; ; dir = dirname(dir)) {
        if (existsSync(join(dir, ".git"))) return dir;
        if (dirname(dir) === dir) break;
      }
    }
    return null;
  };
  const scratchRefused = (text: string) => new InboxError("scratch_unavailable", `${text} Nothing was sent.`, { field: "to.launch" });
  /** Make the new scratch folder for a thread name: the first free `<slug>`, `<slug>-2`, … under the root's real path. Never follows a link. */
  const makeScratch = (name: string | null): { folder: string; inode: string } => {
    const root = scratchRoot();
    const repository = repositoryHolding(root);
    if (repository) throw scratchRefused(`${options.displayFolder(root)} is inside the git repository ${options.displayFolder(repository)}. Pick a scratch folder outside any repository in Settings → Agents.`);
    let realRoot: string;
    try {
      mkdirSync(root, { recursive: true });
      realRoot = realpathSync(root);
    } catch (error) {
      throw scratchRefused(`A scratch folder can't be made in ${options.displayFolder(root)} (${(error as NodeJS.ErrnoException).code ?? "error"}). Change it in Settings → Agents.`);
    }
    // A path any launch (a deleted one too) was given is never given again: one folder path, one launch.
    const given = new Set(roots().flatMap((m) => (m.launch!.scratch ? [m.launch!.folder] : [])));
    const slug = inboxScratchSlug(name);
    for (let n = 1; n <= SCRATCH_TRIES; n++) {
      const folder = join(realRoot, inboxScratchCandidate(slug, n));
      if (given.has(folder)) continue;
      try {
        // Not recursive: a name already there (a folder, a file, a link, a dangling link) is taken, never followed.
        mkdirSync(folder);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw scratchRefused(`A scratch folder can't be made in ${options.displayFolder(root)} (${(error as NodeJS.ErrnoException).code ?? "error"}).`);
      }
      const inode = inodeOf(folder);
      if (!inode || !scratchIntact(folder, inode)) {
        rmSync(folder, { recursive: true, force: true });
        throw scratchRefused(`The new scratch folder isn't inside ${options.displayFolder(root)}.`);
      }
      return { folder, inode };
    }
    throw scratchRefused(`Every scratch folder name for this thread is taken in ${options.displayFolder(root)}. Rename the thread.`);
  };
  /**
   * Delete's last step for a scratch launch: the host's purge (that folder's sessions and transcripts) and
   * the folder itself, only while it is intact. Never for a project folder.
   */
  const removeScratch = async (host: LaunchHost, launch: InboxLaunchRecord): Promise<boolean> => {
    if (!launch.scratch) return false;
    const kept = () => {
      log(`Inbox launch ${launch.id}: scratch folder ${launch.folder} kept (not the folder the Inbox made: a link, another folder, or gone)`);
      return false;
    };
    if (!scratchIntact(launch.folder, launch.scratch_inode)) return kept();
    const purge = await host.purge(launch.folder);
    // The purge took a while: the folder is looked at again right before it goes.
    if (!scratchIntact(launch.folder, launch.scratch_inode)) return kept();
    rmSync(launch.folder, { recursive: true, force: true });
    log(`Inbox launch ${launch.id}: scratch folder removed (${purge.skipped ? `purge skipped: ${purge.skipped}` : `purge ${purge.exitCode}`})`);
    return true;
  };
  const environment = async (): Promise<AgentEnvironment> =>
    createAgentEnvironmentFor({
      platform: options.platform,
      homeDir: options.homeDir,
      env: launchPlainEnv(options.ownEnv(), [...loginPath, ...options.installDirs], options.platform),
    });

  const launchDir = (id: string) => join(store.dir, "launch", id);
  /** An agent that fails for days never fills the disk: past `START_LOG_MAX` the older half goes. */
  const trimLog = (file: string) => {
    if (!existsSync(file) || statSync(file).size <= START_LOG_MAX) return;
    const text = readFileSync(file, "utf8").slice(-START_LOG_MAX / 2);
    writeFileSync(file, text.slice(text.indexOf("── ")), { mode: 0o600 });
  };
  const startLog = (id: string, text: string) => {
    try {
      mkdirSync(launchDir(id), { recursive: true, mode: 0o700 });
      trimLog(join(launchDir(id), "start.log"));
      appendFileSync(join(launchDir(id), "start.log"), `── ${new Date(now()).toISOString()}\n${text.trimEnd()}\n`, { mode: 0o600 });
    } catch {
      // Best effort: the log is for the person reading it by hand.
    }
  };

  const startRetries = createStartRetries({ launchDir, now });

  // ── The hosts: one per agent ──
  const context: LaunchHostContext = {
    dataDir: options.dataDir,
    homeDir: options.homeDir,
    platform: options.platform,
    selfCommand: options.selfCommand,
    ownEnv: options.ownEnv,
    environment,
    shell: () => shell?.kept ?? null,
    loginEnv: () => readLogin(),
    config,
    launchDir,
    startLog,
    displayFolder: options.displayFolder,
    bridge: options.live,
    ...(options.t3BusyOf ? { t3BusyOf: options.t3BusyOf } : {}),
    steps: stepFeeds,
    ...(options.facts ? { facts: options.facts } : {}),
    ...(options.codexLimits ? { codexLimits: options.codexLimits } : {}),
    ...(options.hostFacts ? { hostFacts: options.hostFacts } : {}),
    ...(options.boat ? { boat: options.boat(launchDir) } : {}),
    sessionElsewhere: (session, launchId) => sessionElsewhere(session, launchId),
    sessionHeld: (session, launchId) => sessionHeld(session, launchId),
    skipRmPrompts: (launchId, on) => {
      for (const root of roots()) {
        if (root.launch!.id !== launchId || root.launch!.deleted_at || (root.launch!.skip_rm_prompts === true) === on) continue;
        store.settleLaunch(root.id, { skip_rm_prompts: on });
      }
    },
    branchThere: (folder, branch) => gitBranchThere(gitRuntime, folder, branch, START_PLACES_WAIT_MS),
    t3StartingBeside: (launchId, folder, title) =>
      roots().some((m) => {
        const other = m.launch!;
        return other.id !== launchId && starting.has(other.id) && !other.session_ref && !other.deleted_at && other.folder === folder && inboxLaunchInT3(other) && t3TitleOf(launchNameOf(m)) === title;
      }),
    log,
  };
  /** A deleted launch's own folder, and its boat machine, which that folder names. */
  /** One timer for every machine that could not go yet, its agent's work first. */
  let goneAgain: ReturnType<typeof setTimeout> | null = null;
  let goneTries = 0;
  const GONE_MS = [10_000, 30_000, 60_000, 300_000];
  const removeLaunchDir = async (id: string) => {
    try {
      await context.boat?.remove(id);
    } catch (error) {
      // Its folder says which machine: kept, so it is tried again (`threadsGone`: in a while, at each start, and when boat is linked again).
      if (!(error instanceof BoatNotLinked)) goneAgain ??= setTimeout(() => ((goneAgain = null), void api.threadsGone()), GONE_MS[Math.min(goneTries++, GONE_MS.length - 1)]!);
      return log(`Inbox launch ${id}: its boat machine was not deleted: ${error instanceof Error ? error.message : String(error)}`);
    }
    rmSync(launchDir(id), { recursive: true, force: true });
  };
  // A launch with `boat` runs Claude Code on its machine (inbox-launch-claude-boat.ts); every other one as before.
  const claude = claudeWithBoat(createClaudeLaunchHost(context), createClaudeBoatLaunchHost(context));
  /** The agents the Inbox can start, one per line. */
  const ownHosts: AgentHost[] = [
    claude,
    createPiLaunchHost(context),
    createOhMyPiLaunchHost(context),
    createCodexLaunchHost(context),
    createOpenCodeLaunchHost(context),
    createVibeLaunchHost(context),
    createAntigravityLaunchHost({ ...context, ...(options.sessionTitle ? { sessionTitle: options.sessionTitle } : {}) }),
    createMuseLaunchHost(context),
    createGrokLaunchHost(context),
    ...createAcpTableLaunchHosts(context),
    ...(options.conductor ? [createConductorLaunchHost(context, options.conductor)] : []),
  ];
  /**
   * Start in T3 Code (Settings → Agents' "Start new agents in" T3 Code): it runs a launch that asked for T3 Code, as a
   * T3 thread on the launch's own agent. No agent of its own: To never offers it, and a Send never names it.
   */
  const t3 = createT3LaunchHost(context, options.t3StartTimeoutMs ? { startTimeoutMs: options.t3StartTimeoutMs } : {});
  /** Start in Orca (Settings → Agents' "Start new agents in" Orca), as T3 Code: an Orca chat on the launch's own agent. */
  const orca = createOrcaLaunchHost(context, options.orcaStartTimeoutMs ? { startTimeoutMs: options.orcaStartTimeoutMs } : {});
  /** New message's "Starts in" places (inbox-launch-places.ts): each runtime's list, read only when the person opens it. */
  const startPlaces = createStartPlaces({
    orca,
    rex: options.rex?.sessions ? { sessions: (key, ms) => options.rex!.sessions!(key, ms) } : null,
    branches: (folder, ms) => gitBranches(gitRuntime, folder, ms),
    branchThere: (folder, branch, ms) => gitBranchThere(gitRuntime, folder, branch, ms),
    outsideHome: (path) => outsideHome(options.homeDir, path),
    ...(options.placesWaitMs ? { waitMs: options.placesWaitMs } : {}),
  });
  /** The apps that run a launch's agent in their own window (T3 Code, Orca): no agent of their own. */
  const isAppHost = (host: LaunchHost): boolean => host === t3 || host === orca;
  /** By each host's own `agent`, so the key a record is looked up by is the agent the host writes. */
  const hosts = Object.fromEntries([...ownHosts, ...(options.hosts?.(context) ?? [])].map((host) => [host.agent, host])) as Record<string, AgentHost>;
  const hostList: AgentHost[] = Object.values(hosts);
  /**
   * The hosts a new start may name now (`offered`): every lookup for a person or an agent (To, a Send, a routine, the
   * refusals that list the agents) goes through these. `hosts`, `hostList` and `hostOf` stay whole, for the sessions
   * already started (wake, resume, Stop, their line).
   */
  const offeredHere = (host: AgentHost): boolean => host.offered?.() !== false;
  const offeredHosts = (): AgentHost[] => hostList.filter(offeredHere);
  const offeredHost = (agent: string): AgentHost | null => (Object.hasOwn(hosts, agent) && offeredHere(hosts[agent]!) ? hosts[agent]! : null);
  /** Whose trust a folder needs: the launch's own agent's, also when T3 Code runs it (the same agent runs in that folder). */
  const trustHostOf = (launch: InboxLaunchRecord, host: LaunchHost): LaunchHost => (isAppHost(host) && Object.hasOwn(hosts, launch.agent) ? hosts[launch.agent]! : host);
  /** The host of a launch's agent; null for an agent with no host here. One that asked for T3 Code and didn't fall back: T3 Code's. */
  const hostOf = (launch: InboxLaunchRecord): LaunchHost | null => {
    if (inboxLaunchInT3(launch) && Object.hasOwn(INBOX_T3_DRIVERS, launch.agent)) return t3;
    if (inboxLaunchInOrca(launch) && Object.hasOwn(INBOX_ORCA_AGENTS, launch.agent)) return orca;
    return Object.hasOwn(hosts, launch.agent) ? hosts[launch.agent]! : null;
  };
  /** Every launch: each launched root and reply that started a new session, and each scheduled run's divider (one launch per run, many in that one thread). */
  // Read again only once a launched message changed: a delivery, a list read and a sweep each ask, per agent.
  let rootsRead: { at: number; all: readonly InboxMessage[] } | null = null;
  /** Every session a launched message is addressed to. */
  let rootSessionsRead: { at: number; sessions: ReadonlySet<string> } | null = null;
  let sessionIndexRead: {
    at: number;
    sessions: Map<string, InboxLaunchedSession>;
    claude: Map<string, string>;
    byThread: Map<string, InboxMessage[]>;
    byLaunch: Map<string, InboxMessage[]>;
  } | null = null;
  const roots = (): readonly InboxMessage[] => {
    const at = store.launchesVersion();
    if (rootsRead?.at !== at) rootsRead = { at, all: [...store.launchedRoots(), ...store.scheduledRunLaunches()] };
    return rootsRead.all;
  };
  // A take-back the last Inbox did not get through (`callOffStarts`): the reply still stands, so its agent has its line, with Stop.
  for (const root of roots()) if (root.launch!.ending_at) store.settleLaunch(root.id, { deleted_at: null, error: root.launch!.error ?? null, stop_failed: true });
  const rootSessions = (): ReadonlySet<string> => {
    const at = store.launchesVersion();
    if (rootSessionsRead?.at !== at) rootSessionsRead = { at, sessions: new Set(roots().flatMap((root) => (root.to ? [root.to.session] : []))) };
    return rootSessionsRead.sessions;
  };
  /** The launches not deleted with a host here, whole and by that host, as of the same change. */
  let hostedRead: { at: number; all: InboxMessage[]; byHost: Map<LaunchHost, InboxMessage[]> } | null = null;
  const hosted = () => {
    const at = store.launchesVersion();
    if (hostedRead?.at === at) return hostedRead;
    const all: InboxMessage[] = [];
    const byHost = new Map<LaunchHost, InboxMessage[]>();
    for (const root of roots()) {
      const host = root.launch!.deleted_at ? null : hostOf(root.launch!);
      if (!host) continue;
      all.push(root);
      const mine = byHost.get(host);
      if (mine) mine.push(root);
      else byHost.set(host, [root]);
    }
    return (hostedRead = { at, all, byHost });
  };
  const sessionIndex = () => {
    const at = store.launchesVersion();
    if (sessionIndexRead?.at === at) return sessionIndexRead;
    const sessions = new Map<string, InboxLaunchedSession>();
    const claude = new Map<string, string>();
    const byThread = new Map<string, InboxMessage[]>();
    const byLaunch = new Map<string, InboxMessage[]>();
    for (const root of store.launchedRoots()) {
      const list = byThread.get(root.thread_id);
      if (list) list.push(root);
      else byThread.set(root.thread_id, [root]);
    }
    for (const root of roots()) {
      const launch = root.launch!;
      const same = byLaunch.get(launch.id);
      if (same) same.push(root);
      else byLaunch.set(launch.id, [root]);
      const session = inboxLaunchedSession(root);
      if (launch.deleted_at || !session) continue;
      if (launch.agent === "claude-code" && !claude.has(session)) claude.set(session, launch.id);
      if (hostOf(launch)) {
        sessions.set(session, {
          in: inboxLaunchInT3(launch) ? "t3" : inboxLaunchInOrca(launch) ? "orca" : inboxLaunchInRex(launch) ? "rex" : "background",
          block: ownPaneOf(launch)?.block ?? null,
          ref: launch.session_ref ?? null,
        });
      }
    }
    sessionIndexRead = { at, sessions, claude, byThread, byLaunch };
    return sessionIndexRead;
  };
  /** A thread's launched messages, oldest first: its root, when New message launched it, then each reply sent to a new session. */
  const launchesOf = (threadId: string): InboxMessage[] => sessionIndex().byThread.get(threadId) ?? [];
  /**
   * A session that is not launch `launchId`'s to take: another launch (deleted or not) started it, or its first message
   * here (one it wrote, or a person's that went to it) is in another thread than that launch's.
   */
  function sessionElsewhere(session: string, launchId: string): boolean {
    if (sessionHeld(session, launchId)) return true;
    const first = store.firstThreadsBySession().get(session);
    return !!first && first.id !== roots().find((m) => m.launch!.id === launchId)?.thread_id;
  }
  /** Whether another launch than `launchId` (deleted or not) started `session` or took it as its own. */
  function sessionHeld(session: string, launchId: string): boolean {
    return roots().some((m) => m.launch!.id !== launchId && (m.launch!.session_ref === session || m.launch!.session === session));
  }
  /**
   * What a coordinator's chat says of the agent this switch's start put in (`t3WriterOf`): the note is in the middle of a
   * thread others wrote in, so never a session that wrote there before it, nor words that answer another switch's note.
   * Its first turn says to answer its own note: while another start of the same agent is in the chat, only that tells.
   */
  const switchedWords = (note: InboxMessage, all: readonly InboxMessage[]): InboxMessage[] => {
    const at = all.findIndex((m) => m.id === note.id);
    const before = new Set(all.slice(0, at).flatMap((m) => (m.author.kind === "agent" && m.author.session ? [m.author.session] : [])));
    const rivals = all.filter((m) => m.id !== note.id && m.launch?.agent === note.launch!.agent && isAppOwned(m.launch));
    // The first of its kind to answer the note, and new to the Inbox, is it, whoever answers later (Claude Code in T3 Code
    // writes as its T3 thread). A worker with a thread of its own may answer the note too: never it.
    const ofKind = (host: string | null | undefined) => host === note.launch!.agent || (note.launch!.agent === "claude-code" && host === t3.agent);
    const answered = all.find((m) => m.author.kind === "agent" && m.reply_to === note.id && ofKind(m.author.host) && !!m.author.session && !before.has(m.author.session) && !sessionElsewhere(m.author.session, note.launch!.id))?.author;
    const it = answered?.kind === "agent" ? answered.session : null;
    return all.filter((m) => !isAgentAuthor(m.author) || !m.author.session || (it ? m.author.session === it : rivals.length === 0 && !before.has(m.author.session)));
  };
  /** The agent a T3 start of this root's launch put in its thread, once it wrote there (`t3LaunchWriterOf`); null otherwise. */
  const t3WriterOf = (root: InboxMessage): { host: string; session: string } | null => {
    const launch = root.launch!;
    // In Orca the chat's Claude writes as its own Claude Code session, as Codex does in T3 Code.
    if (!inboxLaunchInT3(launch) && !inboxLaunchInOrca(launch)) return null;
    const firsts = store.firstThreadsBySession();
    const all = store.threadMessageIds(root.thread_id).flatMap((id) => store.message(id) ?? []);
    const messages = root.coordinator_note?.kind === "switch" ? switchedWords(root, all) : all;
    const own = launch.session_ref && root.to && !root.to.session.startsWith("launch:") ? root.to.session : null;
    return t3LaunchWriterOf(messages, { threadId: root.thread_id, agent: launch.agent, since: Date.parse(launch.started_at), own }, (session) => firsts.get(session)?.id ?? null, (session) => sessionElsewhere(session, launch.id));
  };
  /**
   * The launch a thread's run line, row and reply follow: a routine's newest run, else its latest launched message, else the thread's root.
   * A coordinator's chat given to another agent (store `switchCoordinatorAgent`): never the launch of an agent that has
   * not taken it yet, and once one did, that agent's own or a later one; its note itself when nothing launched that agent.
   */
  const threadLaunch = (threadId: string): InboxMessage | undefined => {
    const run = store.scheduledRunOf(threadId);
    if (run) return run;
    // An agent a reply started beside the thread's own (`started_with`) has its line under that reply.
    const launches = launchesOf(threadId).filter((m) => !m.started_with && (m.coordinator_note?.kind !== "switch" || (m.handoff && !m.handoff.undone_at)));
    const switched = store.coordinatorSwitchOf(threadId);
    if (!switched) return launches.at(-1) ?? store.message(threadId) ?? undefined;
    const after = store.messageCursor(switched.id) ?? 0;
    const since = launches.filter((m) => (store.messageCursor(m.id) ?? 0) >= after).at(-1);
    if (since) return since;
    // Given back to an agent this thread launched before: that launch is its own again.
    const now = new Set([switched.to?.session, inboxHandoffOwner(switched)?.session]);
    return launches.filter((m) => !m.launch!.deleted_at && now.has(m.launch!.session ?? m.to?.session)).at(-1) ?? switched;
  };
  /** Each thread's launch (`threadLaunch`), in one pass over the launches for a whole list read. */
  const latestLaunches = (): Map<string, InboxMessage> => {
    const latest = new Map(roots().filter((m) => !m.started_with).map((m) => [m.thread_id, m]));
    for (const threadId of latest.keys()) {
      if (!store.hasCoordinatorSwitch(threadId)) continue;
      const own = threadLaunch(threadId);
      if (own?.launch) latest.set(threadId, own);
      else latest.delete(threadId);
    }
    return latest;
  };
  /** The thread's root, when it was launched (not deleted) by a host of this Inbox. */
  const rootLaunchOf = (threadId: string): InboxMessage | undefined => {
    const root = store.message(threadId);
    return root?.thread_id === threadId && root.launch && !root.launch.deleted_at && hostOf(root.launch) ? root : undefined;
  };
  const states = new Map<LaunchHost, HostState>();
  const stateOf = (host: LaunchHost): HostState => states.get(host)!;
  /** The host's last word on a session (its cached `sessions`), or null when not read. */
  const sessionIn = (host: LaunchHost, ref: string | null): InboxRunHostState | null => {
    const sessions = stateOf(host).view?.sessions;
    return ref && sessions ? sessions(ref) : null;
  };
  for (const host of [...hostList, t3, orca]) {
    const mine = (root: InboxMessage) => !root.launch!.deleted_at && hostOf(root.launch!) === host;
    states.set(host, {
      availability: null,
      lastAvailable: null,
      // An answer that changed (the background re-check found it installed, signed out…): windows hear it at once.
      offer: createKeptAnswer(() => offerCheck(host), {
        now,
        dueAfter: (value) => (value.ok ? AVAILABLE_TTL_MS : OFFER_RECHECK_MS),
        timeoutMs: options.offerTimeoutMs,
        changed: () => options.onChange(),
      }),
      view: null,
      fetching: null,
      permissions: host.permissions({
        store,
        launchDir,
        rootOf: (launchId) => sessionIndex().byLaunch.get(launchId)?.find(mine) ?? null,
        roots: () => hosted().byHost.get(host) ?? [],
        displayFolder: options.displayFolder,
        host: { stateOf: (ref) => sessionIn(host, ref), readAt: () => stateOf(host).view?.at ?? 0 },
        sessionIdle: (launchId) => {
          const session = (roots().find((root) => root.launch!.id === launchId && mine(root)))?.to?.session;
          const live = session ? options.live.runStateOf(session) : null;
          return live ? live.busy === false : null;
        },
        subagentEndedAt: (launchId, subagent) => {
          const session = sessionIndex().byLaunch.get(launchId)?.find(mine)?.to?.session;
          return session ? (options.subagentEndedAt?.(session, subagent) ?? null) : null;
        },
        onChange: options.onChange,
        turnOver: () => options.lookAgain?.(),
        now,
        log,
        remembered: options.rememberedPermissions,
      }),
    });
  }

  // ── Availability: the host's own check, at most every 30 s ──
  const available = (host: LaunchHost, fresh = false): Promise<LaunchAvailability> => {
    const state = stateOf(host);
    if (!state.availability || fresh || now() - state.availability.at > AVAILABLE_TTL_MS) {
      state.availability = { at: now(), value: host.available().catch(() => ({ ok: false, missing: false, reason: "could not check" }) as LaunchAvailability) };
    }
    return state.availability.value;
  };
  const refreshAvailable = (host: LaunchHost) => void available(host).then((value) => (stateOf(host).lastAvailable = value));
  /** Whether it can start in at least one of these folders, by their own settings (never cached: a Send's folder, To's projects). */
  const availableIn = (host: LaunchHost, folders: readonly string[]): Promise<LaunchAvailability> =>
    host.available(folders).catch(() => ({ ok: false, missing: false, reason: "could not check" }) as LaunchAvailability);
  /** The folders of this computer's projects that are there, in home, not on a network drive: where To's check looks for a plugin turned on. */
  const offerProjects = async (): Promise<string[]> => {
    const mounted = options.platform === "win32" ? [] : await drives.list();
    return store
      .listProjects()
      .filter((p) => !outsideHome(options.homeDir, p.root) && !folderHeld(p.root) && !onNetworkDrive(p.root, mounted) && isFolder(p.root))
      .map((p) => p.root);
  };
  /** New message's check of `host` (kept in `offer`: waited on only for its first answer). */
  const offerCheck = async (host: LaunchHost): Promise<LaunchAvailability> => {
    const state = stateOf(host);
    // Not available last time: look again (the person may have just installed or updated it). Available: a shared check
    // only when it started in the last `OFFER_RECHECK_MS`, so the kept answer (30 s) never sits on a 30 s-old check
    // (up to a minute stale).
    const recent = state.availability !== null && now() - state.availability.at < OFFER_RECHECK_MS;
    let ok = await available(host, (state.lastAvailable !== null && !state.lastAvailable.ok) || !recent);
    // Its plugin (or Codex's Inbox tool) is off for the machine but maybe on in a project's own settings: offered when
    // one of the projects turns it on (Send checks the folder picked). A project on another drive is never read here.
    if (!ok.ok && (ok.code === "plugin_off" || (ok.code === "tool_off" && host.agent === "codex"))) {
      const local = await offerProjects();
      if (local.length > 0) ok = await availableIn(host, local);
    }
    state.lastAvailable = ok;
    return ok;
  };
  /**
   * A Send's or a respawn's fresh answer goes into To's kept answer too, so To stops offering an agent a Send just found
   * down (and offers one it found up). Only an answer that holds for the whole computer: a plugin off (or Codex's tool
   * off) may be on in a project's settings, and "could not check" in one folder says nothing of the others. Can start
   * only from the computer's own check (`machineWide`): one folder's settings may turn a plugin on for it alone.
   */
  const keepOfferAnswer = (host: LaunchHost, ok: LaunchAvailability, machineWide: boolean) => {
    if ((ok.ok && machineWide) || (!ok.ok && (ok.code === "missing" || ok.code === "too_old" || ok.code === "signed_out"))) stateOf(host).offer.put(ok);
  };
  /** An agent's answer for New message's read: the kept one (only its first waited on), or with `fresh` a check now. */
  const offerAnswer = (host: LaunchHost, fresh: boolean): Promise<LaunchAvailability> =>
    fresh ? stateOf(host).offer.read().catch(() => COULD_NOT_CHECK) : stateOf(host).offer.first(undefined, COULD_NOT_CHECK);
  /**
   * The checks started ahead, once, when the first window watches (mirrors `warmLogin`; never at Inbox start, which
   * hooks do often): the login shell first, whose PATH finds an agent installed only there, then every agent's check
   * and `ps`, so New message's first read finds the answers there.
   */
  let offersWarmed = false;
  const warmOffers = () => {
    if (offersWarmed || !enabled()) return;
    offersWarmed = true;
    warmLogin();
    void (reading ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        if (closed) return;
        const named = offeredHosts();
        for (const host of named) stateOf(host).offer.peek();
        if (named.some((h) => h.adopts)) listing.peek();
      });
  };

  // ── The host's view: one `sessions` read per host, shared, at most every 10 s, only while something needs it ──
  const refreshHost = (host: LaunchHost): Promise<void> => {
    const state = stateOf(host);
    if (state.fetching) return state.fetching;
    state.fetching = host
      .sessions()
      .then((sessions) => {
        state.view = { at: now(), sessions };
      })
      .catch(() => {
        state.view = { at: now(), sessions: null };
      })
      .finally(() => {
        state.fetching = null;
        options.onChange();
      });
    return state.fetching;
  };
  /** Stale after 10 s, or once an answer settled since the last read (one read then says where the session is). */
  const hostStale = (host: LaunchHost) => {
    const state = stateOf(host);
    return !state.view || now() - state.view.at > HOST_TTL_MS || state.permissions.readDue?.(state.view.at) === true;
  };

  const memos = new Map<string, Memo>();
  const memoOf = (launch: InboxLaunchRecord): Memo => {
    let memo = memos.get(launch.id);
    if (!memo) {
      // A Stop outlives a restart (the record keeps it, whose it was, and the reply it held). Poll counts start again
      // with this Inbox, so any poll of the session here means it started again since.
      const stop = stopOnRecord(launch);
      const stopped = stop ? Date.parse(stop.at) || null : null;
      memo = {
        startedAt: Date.parse(launch.started_at),
        again: false,
        stoppedAt: stopped,
        ...(stopped !== null && stop?.by === "coordinator" ? { stoppedByCoordinator: true } : {}),
        waitingSince: null,
        quietPolls: stopped !== null ? 0 : null,
        respawn: null,
        busySeen: false,
        heldReply: stopped !== null ? (launch.held_reply ?? null) : null,
      };
      memos.set(launch.id, memo);
    }
    return memo;
  };

  /**
   * A reply Stop (or Open in Terminal) held: the newest that waited then, or one written before it (an earlier time: a reply in the same millisecond reads as newer). The person may take
   * the newest back; an older one that waited with it is still held (a taken-back message keeps its time in the store).
   */
  const heldBy = (memo: Memo, reply: InboxMessage): boolean => {
    // Words from elsewhere can get here after a Stop they were written before.
    if (memo.stoppedAt !== null && !store.message(reply.id) && Date.parse(reply.created_at) < memo.stoppedAt) return true;
    if (!memo.heldReply) return false;
    if (reply.id === memo.heldReply) return true;
    const held = itemOf(memo.heldReply);
    return !!held && reply.created_at < held.created_at;
  };

  /** The session starts again: the kept Stop, and the reply it held, are no longer so. */
  const forgetStop = (rootId: string) => {
    const launch = store.message(rootId)?.launch;
    if (launch && (stopOnRecord(launch) || launch.held_reply)) store.settleLaunch(rootId, { stopped: null });
  };

  /** A busy session's last output and open call from the host's `output` (Claude Code's transcript), when its `live` can't tell them; none found: still can't tell. */
  const withOutput = (host: LaunchHost, root: InboxMessage, state: LaunchLive | null, at: number): LaunchLive | null => {
    if (state?.busy !== true || state.lastOutputAt !== undefined || !host.output) return state;
    const out = host.output(root.launch!, root.to!.session, at - INBOX_RUN_SILENT_AFTER_MS);
    return out === null ? state : { ...state, lastOutputAt: out.at, callOpen: out.callOpen };
  };

  /** The host's live state of a launched root's session, with Stop counted at once. */
  const liveOf = (host: LaunchHost, root: InboxMessage, memo: Memo) => {
    const session = root.to?.session;
    if (!session || session.startsWith("launch:")) return null;
    const state = host.live(session, root.launch!);
    if (state && memo.quietPolls !== null) {
      if (state.polls <= memo.quietPolls) return null;
      // It polled since: started again (a respawn, or by hand in a terminal).
      memo.quietPolls = null;
      memo.stoppedAt = null;
      memo.stoppedByCoordinator = false;
      // Read while a line is drawn: the record is written after it.
      queueMicrotask(() => forgetStop(root.id));
    }
    if (state && memo.respawn) memo.respawn.connected = true;
    if (state) memo.seenLive = true;
    if (state?.busy === true || state?.turned) memo.busySeen = true;
    return state;
  };

  /** Why the reply's respawn did not take, or null: it failed, or it never polled within the grace. */
  const respawnFailedOf = (memo: Memo): string | null => {
    // Stopped by the person: "You stopped", never a failure.
    if (!memo.respawn || memo.respawn.connected || memo.stoppedAt !== null) return null;
    if (memo.respawn.failed) return memo.respawn.failed;
    return now() - memo.startedAt >= INBOX_RUN_START_GRACE_MS ? "It started again but did not connect to the Inbox." : null;
  };

  /** The reply's restart was refused because the agent does not trust the folder. */
  const respawnUntrustedOf = (memo: Memo): boolean => memo.respawn?.untrusted === true && respawnFailedOf(memo) !== null;

  type Pending = (session: string) => InboxMessage[];
  const itemOf = (id: string): InboxMessage | null => store.message(id) ?? options.far?.item(id) ?? null;
  /** By when each was written: words from a linked computer can get here after newer ones written here. */
  const withFar = (own: InboxMessage[], far: InboxMessage[] = []): InboxMessage[] => (far.length === 0 ? own : [...own, ...far].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)));
  const pendingEach: Pending = (session) => withFar(store.pendingReplies(session, { tags: true }), options.far?.waiting(new Set([session])).get(session));
  const pendingOnePass = (): Pending => {
    let found: { sessions: ReadonlySet<string>; bySession: Map<string, InboxMessage[]> } | null = null;
    return (session) => {
      if (!found) {
        const sessions = rootSessions();
        found = { sessions, bySession: store.pendingRepliesFor(sessions, { tags: true }) };
        for (const [one, items] of options.far?.waiting(sessions) ?? []) found.bySession.set(one, withFar(found.bySession.get(one) ?? [], items));
      }
      return found.sessions.has(session) ? (found.bySession.get(session) ?? []) : pendingEach(session);
    };
  };
  let pass: Pending | null = null;
  const pendingOf: Pending = (session) => (pass ?? pendingEach)(session);
  const inOnePass = <T>(read: () => T, pending: Pending = pendingOnePass()): T => {
    if (pass) return read();
    pass = pending;
    try {
      return read();
    } finally {
      pass = null;
    }
  };

  /**
   * What waits for `session` from the person, oldest first: never the note that its questions moved (resolve_message's
   * `moved_to`), nor Ship's stop or closed line (`ship_note` `stop`), nor the Done list's reminder (`done`). Those go to a session that comes on its own; they
   * never start or respawn one. Ship's watch notes do: the agent's job is not done until the PR is merged. Nor the
   * notice to an agent a thread or a coordinator's chat was taken from, nor a reply that may have gone: no start sends it again.
   */
  const personPending = (session: string): InboxMessage[] => pendingOf(session).filter((m) => !m.moved_note && !m.tags?.some((t) => t.session === session && t.handed_away) && !store.unsure(m.id, session) && m.ship_note?.kind !== "stop" && m.ship_note?.kind !== "done" && !(m.coordinator_note?.kind === "switch" && m.to?.session !== session));

  /** Those that start an agent whose process ended. Words from a linked computer older than a day do not: they go in with its next start. */
  const startsFor = (session: string): InboxMessage[] => personPending(session).filter((m) => store.message(m.id) || now() - Date.parse(m.created_at) < FAR_STARTS_MS);

  /**
   * A turn waits for the session: the root or a reply is not taken yet, or it
   * was taken since the latest start but the session has neither polled busy
   * nor answered.
   */
  const turnWaitingOf = (root: InboxMessage, memo: Memo): boolean => {
    if (!root.delivery) return true;
    if (root.to && startsFor(root.to.session).length > 0) return true;
    // A resumed session (the saved line's Resume) that took the answer: it was delivered, never "Starting" until a busy poll.
    if (memo.busySeen || root.launch?.adopted_session) return false;
    // The note that the session's questions moved is not the person's: the latest is the message before it.
    const last = store.threadTurnLast(root.thread_id);
    // The person's latest, unless it went to another session (re-addressed), or is a routine's skip line or a run that didn't start.
    return !!last?.person && (!last.to || last.to === root.to?.session) && !(last.scheduledRun && !last.to);
  };

  /** The launched message of a thread whose launch started this session, the launch not deleted (the switch off too: it governs new starts only). */
  const launchedRootOf = (threadId: string, session: string | null | undefined): InboxMessage | null => {
    if (!session) return null;
    const run = store.scheduledRunOf(threadId);
    return [...launchesOf(threadId), ...(run ? [run] : [])].filter((m) => !m.launch!.deleted_at && (inboxLaunchedSession(m) === session || m.launch!.lost_sessions?.includes(session))).at(-1) ?? null;
  };

  /** Whether a launched root's session has reached the Inbox: polled, called a tool, or wrote in the thread. */
  const heardFrom = (root: InboxMessage): boolean => {
    const session = root.to?.session;
    if (!session || session.startsWith("launch:")) return false;
    if (options.live.runStateOf(session) || (options.live.lastHeardOf?.(session) ?? null) !== null) return true;
    const wrote = store.threadMessageIds(root.thread_id).some((id) => {
      const message = store.message(id);
      return message?.author.kind === "agent" && message.author.session === session;
    });
    // In T3 Code only Claude reaches the Inbox as the thread: Codex, OpenCode and Pi write under their own sessions.
    return wrote || t3WriterOf(root) !== null;
  };

  /**
   * A Claude Code poll that named its Orca chat (INBOX_ORCA_CHAT_POLL_FIELD), or a start that settled on a chat whose
   * session polled before (`orcaSessionsOf`): the launch that started that chat moves its root, and what the person
   * wrote to it since, to this session, as a background start's root is its session's (the chat's Claude reaches the
   * Inbox as itself, never as the chat). Its mod, or the Orca wake while Orca has it asleep, then puts the message in
   * as its next turn. Once per launch: a root already delivered, held by another connection, or moved before is left
   * as it is.
   */
  const orcaChat = (session: string, chat: string | null): void => {
    if (!chat || !session) return;
    for (const root of roots()) {
      const launch = root.launch!;
      if (launch.deleted_at || !inboxLaunchInOrca(launch) || launch.session_ref !== chat) continue;
      if (root.to?.host !== orca.agent || root.to.session !== chat || root.delivery) continue;
      if (store.handover.handedTo(chat).includes(root.id) || sessionHeld(session, launch.id)) continue;
      store.settleLaunch(root.id, { to: { host: "claude-code", session }, session_ref: chat, rebind: true });
      startLog(launch.id, `Orca chat ${chat}: its Claude Code session ${session} reached the Inbox; the message is that session's`);
      log(`Inbox launch ${launch.id}: Orca chat ${chat} is Claude Code ${session}`);
      options.onChange();
    }
  };

  /**
   * A Codex started as an Orca chat (no mod there names the chat, as Claude Code's does): its first prompt names the
   * message, and the chat's Codex reads it and answers as its own Codex thread. Once that thread wrote in the launch's
   * thread (`t3WriterOf`, as a Codex started in T3 Code is found), the root, and what the person wrote to the chat
   * meanwhile, move to that thread, delivered (it read the message to answer it), and the Codex wake takes the replies.
   * Orca's id stays the launch's `session_ref`. Once per launch: a root already delivered or moved is left as it is.
   */
  const orcaWrote = (root: InboxMessage): void => {
    const launch = root.launch;
    if (!launch || launch.deleted_at || launch.agent === "claude-code" || !inboxLaunchInOrca(launch) || !launch.session_ref) return;
    if (root.to?.host !== orca.agent || root.to.session !== launch.session_ref || root.delivery) return;
    const writer = t3WriterOf(root);
    if (!writer || writer.host !== launch.agent) return;
    store.settleLaunch(root.id, { to: { host: writer.host, session: writer.session }, session_ref: launch.session_ref, rebind: true, delivered: true });
    startLog(launch.id, `Orca chat ${launch.session_ref}: its ${writer.host} session ${writer.session} wrote in the thread; the message is that session's`);
    log(`Inbox launch ${launch.id}: Orca chat ${launch.session_ref} is ${writer.host} ${writer.session}`);
    options.onChange();
  };

  /** It runs (or starts) in T3 Code or Orca: the Inbox can neither stop it nor start it again. */
  const isAppOwned = (launch: InboxLaunchRecord): boolean => inboxLaunchInT3(launch) || inboxLaunchInOrca(launch);

  /** How often a `turnEnded` host's app is asked again while its session has not reached the Inbox. */
  const TURN_ENDED_TTL_MS = 60_000;
  /**
   * Whether the session's turn has ended by its app's last word (true; "failed": its run failed), or the app can't be
   * asked (null, which counts as ended). Not asked yet, or a turn that runs: false. Asks again in the background once
   * the word is a minute old, but never after the app said the turn ended: that word can't change the line any more.
   * No `turnEnded` member: true.
   */
  const quietTurnEnded = (host: LaunchHost, launch: InboxLaunchRecord, memo: Memo): boolean | "failed" => {
    if (!host.turnEnded) return true;
    const ref = launch.session_ref;
    if (!ref) return false;
    if (memo.ended?.value === true || memo.ended?.value === "failed") return memo.ended.value;
    if (!memo.endedAsking && (!memo.ended || now() - memo.ended.at >= TURN_ENDED_TTL_MS)) {
      memo.endedAsking = true;
      void host
        .turnEnded(ref)
        .catch(() => null)
        .then((value) => {
          memo.ended = { at: now(), value };
          memo.endedAsking = false;
          options.onChange();
        });
    }
    return memo.ended ? memo.ended.value !== false : false;
  };

  /** The run line of a launched root; null for an agent with no host here. */
  /** The run lines of an agent that has ended: what a Delete that is not the person's press may remove. */
  const ENDED_RUNS: ReadonlySet<string> = new Set(["stopped", "failed", "missing", "clone_failed", "clone_cancelled"]);
  let runsRead: Map<InboxMessage, InboxRun | null> | null = null;
  const runOfRoot = (root: InboxMessage): InboxRun | null => {
    if (!runsRead) return runOfRootNow(root);
    let run = runsRead.get(root);
    if (run === undefined) runsRead.set(root, (run = runOfRootNow(root)));
    return run;
  };
  const runOfRootNow = (root: InboxMessage): InboxRun | null => {
    // Read again after an await: a saved reply's Resume a move or a take-back dropped meanwhile has no launch (no line).
    const launch = root.launch;
    const host = launch ? hostOf(launch) : null;
    if (!launch || launch.deleted_at || !host) return null;
    // The saved line's Resume (inbox-resume-saved.ts): no run line until the start succeeded. Starting, the busy Resume
    // button is the only sign; failed, the saved line says why, with its buttons. Started: the ordinary line.
    if (inboxSavedResume(launch)) return null;
    const state = stateOf(host);
    const memo = memoOf(launch);
    let live = liveOf(host, root, memo);
    // A host whose start delivers the first turn itself (T3 Code): connected once its session reached the Inbox (a
    // poll, a tool call, a message in the thread). Not by then, `connectWaitMs` after the start: the "not connected" line.
    // The wait counts from the start, or from this Inbox's own start after a restart (what it heard before is gone);
    // and the line shows only once the agent's app says the turn ended (or can't be asked): a session at work in a
    // long first turn is never called not connected.
    // A run its app says failed (an agent not signed in there) never reached the Inbox and won't: the line at once.
    const heard = host.connectWaitMs ? heardFrom(root) : null;
    if (heard === false && live && !live.busy) {
      const due = now() - Math.max(memo.startedAt, bootAt) >= host.connectWaitMs!;
      // Orca is asked (`orca agent show`) only once the line is due; T3 Code also earlier, for a run that failed.
      const ended = due || host !== orca ? quietTurnEnded(host, launch, memo) : false;
      if (ended === "failed" || (ended && due)) live = null;
    }
    // In Rex: the host has no word on it (Rex runs it); its Rex pane's status says when it waits on the person.
    const inRex = inboxLaunchInRex(launch);
    const rexStatus = inRex && root.to ? (options.rexStatus?.(root.to.session) ?? null) : null;
    const rexWaiting = rexStatus?.state === "blocked" ? (rexStatus.kind ?? "other") : null;
    // A host read from before the last answer settled still shows our own prompt: never "waiting on Terminal".
    const settled = state.permissions.settledAfter?.(launch.id) ?? null;
    const hostState: InboxRunHostState | null = inRex
      ? rexWaiting
        ? { status: "waiting", state: "running", waitingFor: rexWaiting }
        : null
      : settled !== null && (state.view?.at ?? 0) < settled
        ? null
        : sessionIn(host, launch.session_ref);
    const firstKnown = !!hostState && !memo.known;
    if (hostState) memo.known = true;
    if (hostState && hostState !== "absent" && hostState.status === "waiting" && hostState.waitingFor) {
      if (memo.waitingSince === null) memo.waitedFromBefore = firstKnown && memo.startedAt < bootAt;
      memo.waitingSince ??= now();
    } else {
      memo.waitingSince = null;
      memo.waitedFromBefore = false;
    }
    const limitStalled = !!launch.boat && launch.limit_pause?.phase === "sending" && !live && !!memo.respawn && !respawning.has(launch.id);
    const project = store.project(root.project_id)?.name ?? launch.folder;
    const last = state.lastAvailable;
    // A start the Inbox closed during (no session, no error, and none runs now): the host's own words, with Try again.
    const interrupted = launch.boat ? BOAT_START_CUT : host.interruptedStart;
    const cut = interrupted && !launch.session_ref && !launch.error && !starting.has(launch.id) && (!launch.boat || Date.parse(launch.started_at) < bootAt) ? { code: "failed" as const, text: interrupted, at: launch.started_at } : null;
    // Its agent wrote in the thread since: that start made the thread, so it settles as started by itself.
    if (cut && host === t3) settleWritten(root, memo);
    // In Orca, a cut start that reached `agent launch` is asked again under its own id (once per Inbox): Orca gives back
    // the chat it made then, or starts it now if it never got the call. Never a second chat.
    if (cut && host === orca && !memo.orcaReplayed && orca.replayable(launch.id)) {
      memo.orcaReplayed = true;
      startLog(launch.id, "The Inbox closed during this start: Orca is asked again under the same launch id");
      queueMicrotask(() => {
        const current = store.message(root.id);
        if (current?.launch?.id === launch.id && !current.launch.session_ref && !current.launch.error && !current.launch.deleted_at && !starting.has(launch.id)) void run(current, host, true);
      });
    }
    const at = now();
    return inboxRunOf({
      launch: cut ? { ...launch, error: cut } : launch,
      project,
      now: at,
      startedAt: startedFor(launch, memo),
      again: memo.again,
      // On boat the agent's CLI is the machine's: whether it is installed here says nothing of it.
      cliAvailable: launch.boat || last === null ? null : !(last.ok === false && last.missing),
      live: withOutput(host, root, live, at),
      turnWaiting: turnWaitingOf(root, memo),
      seenLive: heard ?? !!root.delivery,
      host: hostState,
      waitingSince: memo.waitingSince,
      respawnFailed: limitStalled ? (memo.respawn!.failed ?? "It started again but did not stay running.") : respawnFailedOf(memo),
      limitStalled,
      respawnUntrusted: respawnUntrustedOf(memo),
      turnErrorAt: memo.turnError ? memo.turnError.at : null,
      turnErrorNoRetry: memo.turnError?.item === null,
      turnErrorLine: memo.turnError?.line ?? null,
      turnErrorLimit: memo.turnError?.limit === true && (launch.agent === "claude-code" || (launch.agent === "codex" && !launch.boat)) ? launch.agent : null,
      stoppedByPersonAt: memo.stoppedByCoordinator ? null : memo.stoppedAt,
      stoppedNote: memo.stoppedByCoordinator && launch.stopped_by_command ? INBOX_STOPPED_BY_COMMAND : inRex ? null : (host.stoppedNote?.(launch) ?? null),
      heldAfterBoot: !inRex && memo.rexCheck?.held === "may_run",
      // In Orca the chat's agent reaches the Inbox as it does from the background (a Codex through its Inbox MCP server).
      connector: host === orca && Object.hasOwn(hosts, launch.agent) ? hosts[launch.agent]!.connector : host.connector,
      restartable: !isAppOwned(launch),
      // In Rex its tab is the way in: no command opens it elsewhere.
      attachCommand: inRex ? null : host.attach(launch),
      ...(launch.t3 ? { t3: { ...(inboxLaunchInT3(launch) && launch.session_ref ? { started: true as const } : {}), ...(launch.t3.unavailable ? { unavailable: true as const } : {}), ...(launch.t3.refused ? { refused: true as const } : {}), ...(launch.t3.why ? { why: launch.t3.why } : {}), ...(launch.t3.declined ? { declined: launch.t3.declined } : {}), ...(launch.t3.declined_effort ? { declined_effort: launch.t3.declined_effort } : {}) } } : {}),
      ...(launch.orca ? { orca: { ...(inboxLaunchInOrca(launch) && launch.session_ref ? { started: true as const } : {}), ...(launch.orca.unavailable ? { unavailable: true as const } : {}), ...(launch.orca.refused ? { refused: true as const } : {}), ...(launch.orca.missing ? { missing: true as const } : {}) } } : {}),
      ...(launch.rex ? { rex: { line: launch.rex.line ?? null, ...(launch.rex.unavailable ? { unavailable: true as const, ...(launch.rex.why === "server" || launch.rex.why === "shared" ? { why: launch.rex.why } : {}) } : {}), ...(launch.rex.refused ? { refused: true as const } : {}), ...(rexWaiting ? { waiting: rexWaiting } : {}), ...(inRex && memo.rexCheck?.held ? { held: memo.rexCheck.held } : {}), ...(inRex && ownPaneOf(launch) ? { stops: true as const } : {}) } } : {}),
      permissionSince: openPermissionSince(store, root),
      ...(launch.made_folder || launch.clone ? { shownFolder: options.displayFolder(launch.folder) } : {}),
      ...(launch.clone?.state === "cloning"
        ? {
            cloneRunning: clones.has(launch.id) || starting.has(launch.id),
            clonePct: now() - (memo.cloneStartedAt ?? now()) >= CLONE_PCT_AFTER_MS ? (clones.get(launch.id)?.pct() ?? null) : null,
          }
        : {}),
    });
  };

  /**
   * Who stopped its session: a Stop on record, or a turn that was cut and does not go on. A `stopped` line alone does
   * not say so: an idle session reads stopped after every Inbox restart, and one `held` may still be running.
   */
  const stoppedBy = (root: InboxMessage, run = runOfRoot(root)): "you" | "other" | null => {
    if (run?.state !== "stopped" || run.held || run.rex?.held) return null;
    if (memoOf(root.launch!).stoppedAt !== null) return run.stopped_by_person ? "you" : "other";
    return hostOf(root.launch!)?.turnLost?.(root.launch!) ? "other" : null;
  };

  /**
   * Whether the host's view could change this root's line: it last said it
   * waits on a prompt (until it says otherwise), a turn runs (a prompt may
   * block it), or it is not live past the start.
   */
  const needsHost = (host: LaunchHost, root: InboxMessage): boolean => {
    const launch = root.launch!;
    if (launch.deleted_at || launch.error || !launch.session_ref) return false;
    // In Rex: the host has no word on it (Rex runs it).
    if (inboxLaunchInRex(launch)) return false;
    // A permission question waits: the host says whether the person answered it in Terminal meanwhile.
    const permissions = stateOf(host).permissions;
    if (permissions.holds?.(launch.id)) return true;
    // An answer not yet read past: the host says whether the session went on or waits on its own dialog.
    const settled = permissions.settledAfter?.(launch.id) ?? null;
    if (settled !== null && (stateOf(host).view?.at ?? 0) < settled) return true;
    const cached = sessionIn(host, launch.session_ref);
    if (cached && cached !== "absent" && cached.status === "waiting") return true;
    const memo = memoOf(launch);
    const live = liveOf(host, root, memo);
    if (live) return live.busy === true;
    if (now() - startedFor(launch, memo) < INBOX_RUN_START_GRACE_MS) return false;
    const state = sessionIn(host, launch.session_ref);
    return !(state === "absent" || (state && (state.state === "stopped" || state.state === "done")));
  };

  /** When a launch's start began, for its grace to connect: on boat, from when its machine was ready (`boatSeating`). */
  const startedFor = (launch: InboxLaunchRecord, memo: { startedAt: number }): number => {
    // Started under an earlier Inbox, whose process for it ended with it (its host says so): nothing is starting now.
    if (memo.startedAt < bootAt && launch.session_ref && !inboxLaunchInRex(launch) && !starting.has(launch.id) && hostOf(launch)?.processEnded?.(launch.session_ref) === true) return memo.startedAt - INBOX_RUN_START_GRACE_MS;
    if (folderWaits.has(launch.id)) return now();
    const seat = launch.boat ? (options.boatSeating?.(launch.id) ?? null) : null;
    return seat === "seating" ? now() : Math.max(memo.startedAt, seat ?? 0);
  };

  /** A launch the routes act on: its root and host. An agent with no host here reads as no launch. */
  const launchById = (launchId: string): { root: InboxMessage; host: LaunchHost } => {
    const root = roots().find((m) => m.launch!.id === launchId);
    const host = root ? hostOf(root.launch!) : null;
    if (!root || !host) throw new InboxError("launch_not_found", `No launch ${launchId}.`);
    return { root, host };
  };

  /**
   * The host's turn error for an idle session: read again only when something happened (`spell`) or its wait passed
   * (TURN_ERROR_READ_MS); otherwise the last read stands, with no file call. Something happened: a turn ended (a new
   * idle spell), the session took an item as a turn (`taken`: a reply, a tag, Send now, a routine's message, even a
   * turn too short to be said busy), a line in the launch's thread (a reply, its delivery, Try again, the agent's
   * answer), or the session came back (the read is dropped while it is busy or away).
   */
  const readTurnError = (host: LaunchHost, root: InboxMessage, session: string, live: LaunchLive, memo: Memo): LaunchTurnError | null => {
    const launch = root.launch!;
    const spell = `${session}:${live.busy}:${live.idleSince ?? ""}:${live.taken ?? 0}:${store.threadVersion(root.thread_id)}`;
    const last = memo.turnErrorRead;
    const at = now();
    // A clock set back reads at once.
    if (last && last.spell === spell && at >= last.at && at - last.at < last.wait) return last.found;
    const found = host.turnError!(launch, session);
    memo.turnErrorRead = { found, at, spell, wait: last && last.spell === spell ? Math.min(last.wait * 2, TURN_ERROR_READ_MAX_MS) : TURN_ERROR_READ_MS };
    return found;
  };

  /**
   * A launched session whose host says how its last turn ended (`LaunchHost.turnError`): once it is idle, the error
   * that turn ended in is the run line's "couldn't answer" with Try again, and (Claude Code, which writes it only in
   * its transcript) one note in the thread, from the session, in the words Codex's and Pi's failed turns use; a host
   * that wrote its own note when the turn ended (`noted`) gets no second one. A turn that runs, or a last turn that ended well, clears the line;
   * the note stays. Only a session this Inbox started, never one it did not.
   */
  // The person's next words take precedence over a saved turn. A watch notice does not.
  const supersedesWait = (root: InboxMessage, message: InboxMessage | undefined) => {
    const wait = root.launch?.limit_pause;
    if (wait?.phase !== "waiting" || !message || !isPersonAuthor(message.author) || isInboxNote(message) ||
        message.thread_id !== root.thread_id || wait.items.some(i => i.id === message.id)) return false;
    // On boat what waited goes in with them: what the refused turn left in the conversation is known only there.
    if (root.launch!.boat) limits.retry(root);
    else limits.cancel(root);
    return true;
  };

  const watchTurnError = (root: InboxMessage) => {
    const launch = root.launch!;
    const host = hostOf(launch);
    const session = inboxLaunchedSession(root);
    if (!host?.turnError || launch.error || !session || session.startsWith("launch:") || root.to?.session !== session) return;
    const memo = memoOf(launch);
    const live = liveOf(host, root, memo);
    const pause = launch.limit_pause;
    if (pause?.phase !== "waiting") delete memo.limitGap;
    if (pause?.phase === "waiting") {
      if (personPending(session).some(m => supersedesWait(root, m))) return;
      // On boat it waits with no process: its machine sleeps, and the next one starts it (`maybeRespawn`).
      if (!live && launch.boat) return;
      if (!live && memo.seenLive) {
        const at = now();
        const gap = memo.limitGap ?? { last: at, awake: 0 };
        const step = at - gap.last;
        // A suspended computer misses many sweeps. Give its bridge time to reconnect on wake.
        memo.limitGap = { last: at, awake: step < 0 || step > 10_000 ? 0 : gap.awake + step };
        if (memo.limitGap.awake >= 60_000 || memo.paneClosed || (launch.session_ref && host.processEnded?.(launch.session_ref))) limits.cancel(root);
        return;
      }
      if (live && memo.limitGap) delete memo.limitGap;
      // A turn of its own, at a background job's end, is not the one that waits.
      if ((live?.busy && !launch.boat) || (live?.tookAt != null && live.tookAt > Date.parse(pause.since))) {
        limits.cancel(root);
        memo.turnError = null;
        return;
      }
    }
    const was = memo.turnError ?? null;
    // Not connected (stopped, or not yet back): the stopped line says what it is. A turn runs: its end decides.
    let found = !live || live.busy === true ? null : readTurnError(host, root, session, live, memo);
    if (!live || live.busy === true) memo.turnErrorRead = null;
    if (found && found.key === memo.turnErrorTried) found = null;
    if (pause?.phase === "waiting" && launch.boat && (!found || found.limit)) return void (memo.turnError = null);
    if (pause?.phase === "waiting" && live && !found && live.idleSince != null && live.idleSince > Date.parse(pause.since)) {
      limits.cancel(root);
      return;
    }
    if (found?.limit && found.promptOutsideTail && launch.agent === "claude-code" && live?.turnItem && live.tookAt != null && live.tookAt <= found.at) {
      found = { ...found, item: live.turnItem };
    }
    // Refused so soon that the wake has not recorded its message yet: once it has, the limit is waited for. Never for a tag.
    const refused = found?.limit && launch.boat && !found.noted && found.item ? store.message(found.item) : null;
    if (refused && store.isOwner(refused, session) && !refused.delivery) return;
    if (found?.limit && !isAppOwned(launch) && !stopping.has(launch.id) && !deleting.has(launch.id) && limits.pause(root, session, found)) {
      memo.turnError = null;
      // The same message starts it again after this wait.
      memo.respawn = null;
      return;
    }
    memo.turnError = found ? { key: found.key, at: found.at, ...(found.limit ? { limit: true } : {}), ...(found.line ? { line: found.line } : {}), ...(found.item !== undefined ? { item: sendableAgain(root, session, found.item) } : {}) } : null;
    // A host that wrote the note itself when the turn ended (`noted`) gets no second one: only the line follows it.
    if (found && memo.turnErrorNoted !== found.key && !found.noted) {
      memo.turnErrorNoted = found.key;
      startLog(launch.id, `${launch.agent} ${session}: the turn ended with an error: ${found.text.slice(0, 2000)}`);
      log(`Inbox launch ${launch.id}: a ${host.name} turn ended with an error: ${found.text.slice(0, 200)}`);
      writeLaunchNote(
        { store, onChange: options.onChange },
        root,
        { author: { host: launch.agent, session, name: host.name }, body: launchTurnErrorNote(host.name, found.text), key: `${launch.agent}-error-${launch.id}-${found.key}`, turnError: true },
        log,
      );
    }
    if ((was?.key ?? null) !== (memo.turnError?.key ?? null) || was?.item !== memo.turnError?.item) options.onChange();
  };

  /**
   * The item a host's failed turn was for, when Try again may send it again: the person's own message in this
   * launch's thread that this session took (as `store.sendAgain` takes it). Anything else (a Ship note, the
   * Inbox's notes, another thread's reply or tag, an id the store doesn't know, none): null, and no Try again.
   */
  const sendableAgain = (root: InboxMessage, session: string, item: string | null): string | null => {
    const message = item ? store.message(item) : null;
    if (!message || message.thread_id !== root.thread_id || !isPersonAuthor(message.author) || isInboxNote(message)) return null;
    return message.delivery?.session === session ? message.id : null;
  };

  /**
   * Look at every launch: respawn a stopped session someone wrote to, and,
   * only while a window watches (`watched`), keep each host's check and
   * view fresh where a line could change. An agent with no host is skipped.
   */
  const sweep = (watched: boolean) => {
    // A window watches: New message's checks start ahead, once.
    if (watched) warmOffers();
    // The switch off governs new starts only: an agent already started keeps its line, its questions and its respawn.
    const { all, byHost } = hosted();
    if (all.length === 0) return;
    inOnePass(() => {
      for (const root of all) maybeRespawn(root);
    });
    for (const root of all) watchTurnError(root);
    limits.sweep(all.filter(root => root.launch?.limit_pause && root.launch.limit_pause.phase !== "cancelled").map(root => store.message(root.id)!), all);
    for (const host of hostList) stateOf(host).permissions.sweep();
    for (const host of hostList) if (stateOf(host).permissions.limitDue?.(stateOf(host).view?.at ?? 0)) void refreshHost(host);
    if (!watched) return;
    for (const host of hostList) {
      const mine = byHost.get(host);
      if (!mine) continue;
      const state = stateOf(host);
      if (state.lastAvailable === null || (state.availability && now() - state.availability.at > AVAILABLE_TTL_MS)) refreshAvailable(host);
      if (hostStale(host) && mine.some((root) => needsHost(host, root))) void refreshHost(host);
    }
  };

  // ── Start ──

  /** Launches whose start is running now: Try again waits, and Delete leaves the new session to `run` to remove. */
  const starting = new Set<string>();
  /** Removes under way (`removeStart`), by launch id: a second press waits for the first and answers the same. */
  const removing = new Map<string, Promise<void>>();
  /** Background runs (`startEphemeral`) by launch id: their sessions are no place for a person's message. */
  const ephemeral = new Map<string, { session: string; assistant: boolean }>();
  /** A Delete under way, by launch id: a second one (a double click) waits for it and answers the same. */
  const deleting = new Map<string, Promise<Record<string, unknown>>>();
  /** A Trust folder under way, by launch: a double click waits for it and answers the same. */
  const trusting = new Map<string, Promise<Record<string, unknown>>>();
  /** A Stop under way, by launch id: no reply starts the session again until it is done. */
  const stopping = new Set<string>();
  const limits = createLimitWaits({
    store, now, changed: options.onChange,
    latest: options.limitLatest,
    read: options.limitRead ?? (async () => null),
    blocked: root => {
      const l = root.launch!;
      const host = hostOf(l);
      return !host || closed || stopping.has(l.id) || deleting.has(l.id) || starting.has(l.id) || respawning.has(l.id) ||
        delivering.has(l.id) || !!memoOf(l).limitGap || !!liveOf(host, root, memoOf(l))?.busy;
    },
    wake: () => options.lookAgain?.(),
  });
  const limitCount = (host: string) => roots().filter(root => {
    const l = root.launch!;
    return l.agent === host && !l.boat && !!l.limit_pause && l.limit_pause.phase === "waiting" && !l.deleted_at && !l.stopped_by_person_at && !l.stopped_by_coordinator_at;
  }).length;
  /** A reply's `deliver` under way, by launch id: a Stop or Delete stops it at its next step and waits for it. */
  const delivering = new Map<string, Set<{ controller: AbortController; done: Promise<unknown> }>>();
  /** Before a Stop or Delete stops the session: no delivery under way starts a turn after it. */
  const settleDeliveries = async (launchId: string) => {
    const under = [...(delivering.get(launchId) ?? [])];
    for (const one of under) one.controller.abort();
    await Promise.all(under.map((one) => one.done.catch(() => undefined)));
  };
  /**
   * After the Inbox's stop, before its process ends or the next Inbox starts: every delivery under way has its answer and
   * its wake wrote it down. The next Inbox reads a claim with no answer as one that may have gone, and never sends it.
   * `STOP_SETTLE_MS` at most: an agent on boat goes on without this Inbox, so its answer may never come.
   */
  const settled = async () => {
    const under = [...delivering.values()].flatMap((all) => [...all].map((one) => one.done));
    if (under.length === 0) return;
    await Promise.race([Promise.allSettled(under), Bun.sleep(STOP_SETTLE_MS)]);
    await Bun.sleep(0);
  };

  /**
   * Create a folder (q-d2512542): a folder the Send just made, still empty, is trusted as one the person trusted by
   * hand (the same store, through the host's offer), so the agent starts at once, with no Trust folder step. Only while
   * it is still that folder (a real folder at that path, the identity recorded when it was made) and still empty: a
   * folder with anything in it is read and trusted by the person, as any other.
   */
  const trustMadeFolder = async (launch: InboxLaunchRecord, host: LaunchHost): Promise<void> => {
    if (!launch.made_folder || !launch.made_inode || launch.scratch || host.trusts(launch.folder)) return;
    try {
      if (!lstatSync(launch.folder).isDirectory() || realpathSync(launch.folder) !== launch.folder || !sameFolderIdentity(inodeOf(launch.folder), launch.made_inode)) return;
      if (readdirSync(launch.folder).length > 0) return;
    } catch {
      return;
    }
    const offer = host.trustOffer?.({ folder: launch.folder, scratch: false });
    if (!offer) return;
    try {
      await offer.accept();
      log(`Inbox launch ${launch.id}: trusted ${launch.folder} (made by this Send, empty)`);
    } catch (error) {
      // Not saved: the start says it needs trust, with Trust folder, as before.
      startLog(launch.id, `made folder: trust not saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /**
   * Start in Rex (Settings → Agents' "Start new agents in", fixed on the record at Send): the host's own interactive
   * command in a new tab of the Rex session the Inbox made for the project, through the person's login shell. Rex owns
   * that process from then on. Null when Rex is not here (on a Mac, no app attached over this computer's socket; a
   * headless Rex, no server answering; or it went
   * before the tab was asked for), or Rex said no to the ask (`refused`: an error answer, so it made nothing): the
   * caller starts it in the background. A tab asked for whose answer never came may be running: counted as started,
   * with no line (it connects, or the line says to look in Rex). A place picked in Rex for that message ("Starts in")
   * is never `away`: the start fails instead, and nothing starts in the background. `restart`: a reply's or a wake's
   * start again of an agent that started once (`resumeInRex`), never a first start or its Try again.
   */
  type RexStart = { ok: true; session: string; ref: string; line: string | null; pane: InboxPlace | null } | ({ ok: false } & LaunchStartFailure) | { away: RexAway };
  const startInRex = async (root: Pick<InboxMessage, "project_id">, host: LaunchHost, launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; resume: boolean; fresh?: boolean; superReader?: LaunchSuperReader }, restart = false): Promise<RexStart> => {
    const asked = await askRex(root, host, launch, input, restart);
    // A place the person picked in Rex for this message ("Starts in"): there or not at all, never the background. The
    // line says why in a reply's restart's words (nothing claims it started elsewhere); a restart's failure is main's.
    return launch.rex?.place && "away" in asked ? { ok: false, code: "failed", text: rexAwayText(asked.away) } : asked;
  };
  const askRex = async (root: Pick<InboxMessage, "project_id">, host: LaunchHost, launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; resume: boolean; fresh?: boolean; superReader?: LaunchSuperReader }, restart: boolean): Promise<RexStart> => {
    // Why Rex is not here: a Mac's app is not open; a headless Rex's server is not running.
    const absent = options.rex?.headless ? ("server" as const) : ("absent" as const);
    if (!options.rex || !host.rexCommand) return { away: absent };
    const made = await host.rexCommand(launch, input);
    if (!made.ok) return made;
    const request = {
      project: store.project(root.project_id)?.name ?? basename(launch.folder),
      projectKey: root.project_id ?? launch.folder,
      tab: host.name,
      command: made.command,
      pathPrepend: [...loginPath, ...options.installDirs],
    };
    // The session the person picked for this message, or a new one ("Starts in"); none: the Inbox's own. A restart goes
    // to the session it last ran in (Rex's answer to its last start, `rex.session`); with none recorded (Rex sent no
    // pane, or never answered), to the pick: for a "new" pick, another new session.
    const place = launch.rex?.place ? (restart && launch.rex.session ? launch.rex.session : launch.rex.place) : null;
    let opened = await options.rex.open({ ...request, ...(place ? { place } : {}) });
    // A restart whose session closed since (the person closed it after the agent ended): as the Inbox's own session
    // gone, a new session runs it, and its record (`resumeInRex`) is where later restarts go. A first start never.
    if (restart && place && !opened.opened && opened.gone) {
      log(`Inbox launch ${launch.id}: the Rex session it ran in is gone: a new session`);
      opened = await options.rex.open({ ...request, place: "new" });
    }
    log(`Inbox launch ${launch.id}: Rex ${opened.opened ? "made the tab" : opened.sent ? "was asked, no answer" : !opened.opened && opened.refused ? "said no" : "is not here"}`);
    if (opened.opened) return { ok: true, session: made.session, ref: made.ref, line: opened.line, pane: opened.block ? { kind: "rex", session: opened.session, block: opened.block } : null };
    if (opened.sent) return { ok: true, session: made.session, ref: made.ref, line: null, pane: null };
    // The session picked for this message closed since the Send's check: it starts nowhere else. The message is in its
    // thread already, so the line says only what is true: Rex didn't open a tab for it.
    if (opened.gone) return { ok: false, code: "failed", text: INBOX_REX_REFUSED_AGAIN };
    return { away: opened.refused ? "refused" : opened.shared ? "shared" : absent };
  };

  /** A launch's Rex record once Rex made its tab: where, and the pane (for Stop). */
  const rexRecord = (line: string, pane: InboxPlace | null): InboxLaunchRecord["rex"] => ({ line, ...(pane ? { session: pane.session, block: pane.block } : {}) });

  /**
   * A reply's Resume row: why the ended session must not start again now, or null. Never while a process still runs it
   * (the person reopened it in a terminal, or `ps` could not tell): two writers on one session would interleave.
   */
  const adoptHeld = async (launch: InboxLaunchRecord, host: LaunchHost): Promise<LaunchStartFailure | null> => {
    const found = await sessionPidsOf(launch, host);
    // No process list (no `ps` here): whether it runs elsewhere can't be known, so it is not resumed (`adoptsHere`).
    if (found === null) return { code: "failed", text: resumeRefusedText(host) };
    return found.wrapped || found.pids.length > 0 ? { code: "failed", text: `${host.name} is still running this session somewhere else. Quit it there, then try again.` } : null;
  };
  /** The saved line's Resume refused where it can't be done: an agent that doesn't resume from outside, or no process list. */
  const resumeRefusedText = (host: LaunchHost) => `${host.name} can't resume that session from the Inbox.`;
  /**
   * Whether a process list can be read here (`ps`): only then is a session known not to run elsewhere. Once read, kept.
   * New message's read waits for the first answer (`listing.first`, a `ps` is killed after 5 s) and then takes the last
   * one, and asks a `ps` that failed again after `LISTING_RETRY_MS`.
   */
  const listing = createKeptAnswer(async (_: void) => (await (options.processListing ?? inboxProcessListing)()) !== null, {
    now,
    dueAfter: (readable) => (readable ? Infinity : LISTING_RETRY_MS),
    timeoutMs: options.offerTimeoutMs,
  });
  /** A Send's Resume: a readable list kept, else `ps` now (or the one already running), never a failure kept. */
  const listingHere = async (): Promise<boolean> => listing.last() === true || (await listing.read().catch(() => false));
  /** The saved line's Resume still stands for `root`: its launch `launchId` is on it, and it is still only saved (not moved, taken back or delivered elsewhere). */
  const savedResumeStands = (rootId: string, launchId: string): boolean => {
    const now = store.message(rootId);
    return now?.launch?.id === launchId && !now.taken_back_at && !now.to && (!now.delivery || now.delivery.session === now.launch.adopted_session);
  };
  /** A reply's Resume row, in the background: the host resumes the ended session as itself. */
  const adopt = async (launch: InboxLaunchRecord, host: LaunchHost): ReturnType<LaunchHost["start"]> => {
    const session = launch.session_ref!;
    const resumed = await host.resume(launch);
    startLog(launch.id, `resume ${session}: exit ${resumed.exitCode}\n${resumed.text}`);
    return resumed.failure ? { ok: false, code: resumed.failure.code === "untrusted" ? "untrusted" : "failed", text: resumed.failure.text } : { ok: true, session, ref: session, ...(resumed.notFull ? { notFull: true as const } : {}) };
  };

  /** The name a launch's agent starts under: its thread's (a reply's launch takes its thread's name). */
  const launchNameOf = (root: InboxMessage): string => {
    const head = root.id === root.thread_id ? root : (store.message(root.thread_id) ?? root);
    return inboxCardStartTitle(head.body) ?? head.thread_name ?? head.subject ?? "Inbox";
  };

  /**
   * A T3 start the Inbox closed during, whose agent has since written in the thread: that start made the thread, so
   * the launch settles on it as a start that took (no Try again). Claude Code writes as the thread itself; another
   * agent's thread is found among T3's threads (`adopt`). Asked once per launch while this Inbox runs; until then, or
   * when T3 can't say, the line stays as it is and its Try again takes the thread (it never starts a second).
   */
  const settleWritten = (root: InboxMessage, memo: Memo): void => {
    const launch = root.launch!;
    if (memo.t3Settling || starting.has(launch.id)) return;
    const writer = t3WriterOf(root);
    if (!writer) return;
    memo.t3Settling = true;
    starting.add(launch.id);
    void (async () => {
      // Only a Claude Code launch's agent writes as its T3 thread (taken once T3 lists it under the launch's title); any
      // other's thread is found among T3's.
      const thread = launch.agent === "claude-code" && writer.host === t3.agent ? await t3.adopt(launch, launchNameOf(root), writer.session) : await t3.adopt(launch, launchNameOf(root));
      const at = store.message(root.id)?.launch;
      if (!thread || !at || at.session_ref || at.error || at.deleted_at) return;
      startLog(launch.id, `T3 thread ${thread}: its agent (${writer.host} ${writer.session}) wrote in the thread after the Inbox closed during its start: taken as started`);
      // Started in T3 Code: an agent other than Claude Code runs with its own settings there (`run`'s `inApp`).
      store.settleLaunch(root.id, { to: { host: t3.agent, session: thread }, session_ref: thread, delivered: true, ...(launch.agent !== "claude-code" && at.full_permissions ? { not_full: true as const } : {}) });
      log(`Inbox launch ${launch.id}: started ${thread} (its agent wrote first)`);
    })()
      .catch(() => {})
      .finally(() => {
        starting.delete(launch.id);
        options.onChange();
      });
  };

  /** A start of a thread's agent begins (`onStart`): `run`, `cloneThenRun` and `respawn` say so here, before they wait on anything. */
  const startsNow = (root: InboxMessage) => {
    try {
      options.onStart?.(root.thread_id);
    } catch (error) {
      log(`Inbox launch ${root.launch?.id}: onStart failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /** Launches whose folder hasn't answered: nothing of them runs, and what the person wrote to them stays here. */
  const folderWaits = new Set<string>();
  /** Its folder, or its project's (a worktree elsewhere), while one hasn't answered. */
  const waitsFor = (root: InboxMessage) => [root.launch?.folder, store.project(root.project_id)?.root].find((folder) => folderHeld(folder)) ?? null;
  /** Every start and restart waits here for its folder, however long that takes. True when it had to: is it still wanted? */
  const folderAnswered = async (root: InboxMessage, off: () => boolean): Promise<true> => {
    const launch = root.launch!;
    folderWaits.add(launch.id);
    try {
      for (let folder = waitsFor(root); folder && !off(); folder = waitsFor(root)) await options.folderGate?.answered(folder, off);
    } finally {
      folderWaits.delete(launch.id);
    }
    memoOf(launch).startedAt = now();
    if (!off()) setTimeout(() => options.lookAgain?.(), 0);
    return true;
  };

  /** Start (or start again after a failed start) the agent for a launched root: in Rex when it asked for Rex and Rex is here, else in the background. */
  const run = async (root: InboxMessage, host: LaunchHost, again: boolean): Promise<void> => {
    const launch = root.launch!;
    const memo = memoOf(launch);
    memo.startedAt = now();
    memo.again = again;
    memo.stoppedAt = null;
    memo.stoppedByCoordinator = false;
    forgetStop(root.id);
    memo.respawn = null;
    memo.busySeen = false;
    memo.heldReply = null;
    memo.openReply = null;
    memo.paneClosed = false;
    memo.paneCheck = undefined;
    memo.seenLive = false;
    starting.add(launch.id);
    startsNow(root);
    try {
      const off = () => closed || !!store.message(root.id)?.launch?.deleted_at || !!store.message(root.id)?.launch?.ending_at || (!!launch.adopted_session && !savedResumeStands(root.id, launch.id));
      if (waitsFor(root) && (await folderAnswered(root, off)) && off()) {
        if (store.message(root.id)?.launch?.deleted_at) {
          await removeScratch(host, launch);
          await removeLaunchDir(launch.id);
        }
        return;
      }
      // The person's login env, read for this start (after the Send answered). This start never uses an older one; the
      // read also reaches the hosts' `loginRead` (OpenCode keeps it in memory for its model lists only).
      const login = await readLogin();
      await trustMadeFolder(launch, trustHostOf(launch, host));
      const name = launchNameOf(root);
      const wantsRex = !!launch.rex && !!host.rexCommand;
      // A reply's Resume row: the session it answers, resumed as itself (never a new one).
      const adopted = launch.adopted_session ? { ...launch, session_ref: launch.adopted_session } : null;
      const held = adopted ? await adoptHeld(adopted, host) : null;
      const asked = wantsRex && !held ? await startInRex(root, host, adopted ?? launch, { name, login, resume: !!adopted }) : null;
      const away = asked && "away" in asked ? asked.away : null;
      const viaRex = asked && !("away" in asked) ? asked : null;
      // Start in T3 Code (`host` is T3 Code's): the T3 wake's own text for the message is the thread's first turn.
      const firstTurn = !viaRex && host.startsWithTurn ? (options.firstTurn?.(store.message(root.id) ?? root) ?? root.body) : undefined;
      // In T3 Code the agent is still the person's own: a folder it doesn't trust yet (a clone that brings hooks) waits
      // for its Trust folder, as its own start, or Rex's, would (decision 4a). Trust folder starts it again.
      const unTrusted = isAppHost(host) && !viaRex && !trustHostOf(launch, host).trusts(launch.folder);
      let result = held ? { ok: false as const, ...held } : (viaRex ?? (adopted ? await adopt(adopted, host) : unTrusted ? { ok: false as const, code: "untrusted" as const, text: `${launch.folder} isn't a trusted folder yet.` } : await host.start(launch, { name, login, ...(firstTurn !== undefined ? { firstTurn } : {}), ...(host === t3 && t3WriterOf(store.message(root.id) ?? root) ? { wrote: true } : {}), ...(host === orca ? { message: root.id } : {}) })));
      // T3 Code not open here, or it said no (it made nothing): the agent's own host starts it in the background, and
      // the line says why, as for Rex.
      let used = host;
      // Orca's the same way: not open here, or it said no.
      const appAway = isAppHost(host) && !result.ok && "away" in result && result.away ? result.away : null;
      const t3Away = host === t3 ? appAway : null;
      // What T3 refused rides along (the line says it): why, and the person's model or effort it didn't take.
      const said = result as { why?: LaunchStartWhy; declined?: string; declined_effort?: string };
      const declinedOf = { ...(said.declined ? { declined: said.declined } : {}), ...(said.declined_effort ? { declined_effort: said.declined_effort } : {}) };
      // A place the person picked in that app for this message ("Starts in"): it starts there or not at all.
      const pickedThere = (host === orca && !!launch.orca?.workspace) || (host === t3 && !!launch.t3?.worktree);
      const own = appAway && !pickedThere && Object.hasOwn(hosts, launch.agent) ? hosts[launch.agent]! : null;
      if (appAway && !pickedThere) {
        startLog(launch.id, `${host.name} ${appAway === "absent" ? "isn't open" : appAway === "missing" ? "isn't on this computer" : "said no"} (${result.ok ? "" : result.text}): starting in the background`);
        if (own) {
          used = own;
          result = await own.start(launch, { name, login });
        }
      }
      // A pick that couldn't start records no fallback (nothing started elsewhere): the record keeps the pick as it is.
      const t3Record: InboxLaunchRecord["t3"] = t3Away && !pickedThere
        ? t3Away === "absent"
          ? { unavailable: true }
          : { refused: true, ...(said.why ? { why: said.why } : {}), ...declinedOf }
        : host === t3 && result.ok && Object.keys(declinedOf).length > 0
          ? declinedOf
          : undefined;
      const orcaRecord: InboxLaunchRecord["orca"] = host === orca && appAway && !pickedThere ? (appAway === "absent" ? { unavailable: true } : { refused: true, ...(appAway === "missing" ? { missing: true as const } : {}) }) : undefined;
      // Rex not here, or it said no: it started in the background, and the line says why.
      const rex = !wantsRex ? undefined : away === "refused" ? { refused: true as const } : away ? { unavailable: true as const, ...(away === "server" || away === "shared" ? { why: away } : {}) } : viaRex?.ok && viaRex.line ? rexRecord(viaRex.line, viaRex.pane) : undefined;
      // Deleted while it started: the session it made goes too (one in Rex is Rex's: left), and the thread stays as the person left it.
      // In the cloud also when its whole thread went: no one could reach its machine or workspace any more.
      const left = store.message(root.id);
      if (left?.launch?.deleted_at || ((launch.boat || used.threadsGone) && !left)) {
        if (result.ok && viaRex === null) {
          const stop = await used.stop(result.ref);
          // A resumed session is the person's own (`adopted_session`): only the Inbox's process for it stops.
          const rm = launch.adopted_session ? null : await used.remove(result.ref);
          log(`Inbox launch ${launch.id}: deleted while starting; ${rm ? "removed" : "stopped"} ${result.ref} (stop ${stop.exitCode}${rm ? `, rm ${rm.exitCode}` : ""})`);
        }
        await removeScratch(used, launch);
        await removeLaunchDir(launch.id);
        return;
      }
      // The saved line's Resume, and the reply moved or taken back while it started: the move or take-back stands (it
      // dropped this launch); nothing is written, and a session started in the background for it only is stopped.
      if (adopted && !savedResumeStands(root.id, launch.id)) {
        if (result.ok && viaRex === null) log(`Inbox launch ${launch.id}: its reply was ${store.message(root.id)?.taken_back_at ? "taken back" : "moved"} while it started; stopped ${result.ref} (${(await used.stop(result.ref)).exitCode})`);
        return;
      }
      if (result.ok) {
        // The start put the message in as the session's first turn: delivered in the same snapshot that moves it,
        // so no wake ever sees it on the session undelivered (an Inbox stopped right after included).
        // In T3 Code the session is a T3 thread (`to.host` "t3", so the T3 wake sends the replies), and what T3 runs it on is kept.
        // Oh My Pi's sessions poll as host `pi` (`sessionHost`), so its root's `to` names `pi`.
        // The agent refused full permissions and runs without them (Codex), or it really started in T3 Code or Orca,
        // which start an agent other than Claude Code with its own settings (no flag reaches it; fallen back to the
        // background, its own host started it with them): the record no longer says Full permissions.
        const inApp = used === host && isAppHost(host) && !viaRex && launch.agent !== "claude-code" && launch.full_permissions === true;
        store.settleLaunch(root.id, { to: { host: used.sessionHost ?? used.agent, session: result.session }, session_ref: result.ref, ...(("notFull" in result && result.notFull) || inApp ? { not_full: true as const } : {}), ...(!viaRex && used.startsWithTurn ? { delivered: true } : {}), ...(rex ? { rex } : {}), ...(t3Record ? { t3: t3Record } : {}), ...(orcaRecord ? { orca: orcaRecord } : {}), ...("inner" in result && result.inner ? { inner: result.inner } : {}) });
        // The chat's Claude polled before this settled (a slow start and Try again, a restart, a fast first turn) and
        // may sleep now: it is linked here, so the message goes to it as its next poll's link would send it.
        if (used === orca) for (const session of options.orcaSessionsOf?.(result.ref) ?? []) orcaChat(session, result.ref);
        // A chat's Codex that wrote before this settled (a slow start and Try again) is linked here too.
        if (used === orca) orcaWrote(store.message(root.id) ?? root);
      } else store.settleLaunch(root.id, { error: { code: result.code, text: result.text, at: new Date(now()).toISOString() }, ...(rex ? { rex } : {}), ...(t3Record ? { t3: t3Record } : {}), ...(orcaRecord ? { orca: orcaRecord } : {}) });
      log(`Inbox launch ${launch.id}: ${result.ok ? `started ${result.ref}` : `did not start (${result.code})`}`);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      startLog(launch.id, `error: ${text}`);
      const current = store.message(root.id)?.launch;
      if (current?.id === launch.id && !current.deleted_at) store.settleLaunch(root.id, { error: { code: "failed", text, at: new Date(now()).toISOString() } });
    } finally {
      starting.delete(launch.id);
      stateOf(host).view = null;
      options.onChange();
    }
  };

  // ── Clone from a git URL (approval "launch-create-clone", E1-E11) ──

  /** The clones running now, by launch id: their percent for the line, and Cancel. */
  const clones = new Map<string, CloneRun>();
  /** The last percent the windows were told of, by launch: they hear again every 5 points, never on every line git writes. */
  const clonePctSaid = new Map<string, number>();

  /** What a cloned repo brings that the person trusts first (decision 4a): read from the trust reading's facts. */
  const bringsOf = (facts: readonly string[]): string[] => {
    const text = facts.join(" ");
    const brings: string[] = [];
    if (/\bhooks?\b/.test(text)) brings.push("hooks");
    if (/MCP server/.test(text)) brings.push("MCP servers");
    if (/helper command|env settings|without asking|outside folders|couldn't be read/.test(text)) brings.push("settings");
    return brings;
  };

  /**
   * Clone, then start (E1, E3): `git clone` into the folder the Send made, its percent on the line after a few seconds
   * (E2). Done: a repo that brings no hooks, MCP servers or settings is trusted and started without asking; one that
   * does waits for the person's trust (E10, decision 4a), as any untrusted folder's start does. Failed: the line says
   * why (E4-E6) and the message is kept; the folder the Send made goes, as on Cancel (E7).
   */
  const cloneThenRun = async (root: InboxMessage, host: LaunchHost): Promise<void> => {
    const launch = root.launch!;
    const clone = launch.clone!;
    const memo = memoOf(launch);
    memo.startedAt = now();
    memo.cloneStartedAt = now();
    clonePctSaid.delete(launch.id);
    starting.add(launch.id);
    startsNow(root);
    let started = false;
    // Cancel and Delete find this run from the first moment (the line shows Cancel at once), not only once git runs:
    // pressed while the login shell is read, git is never started.
    type CloneResult = Awaited<CloneRun["done"]>;
    let git: CloneRun | null = null;
    let calledOff = false;
    let settle!: (result: CloneResult) => void;
    const handle: CloneRun = {
      done: new Promise<CloneResult>((resolveDone) => (settle = resolveDone)),
      pct: () => git?.pct() ?? null,
      cancel: () => {
        calledOff = true;
        if (git) git.cancel();
        else settle({ ok: false, error: "failed", text: "", cancelled: true });
      },
    };
    clones.set(launch.id, handle);
    options.onChange();
    try {
      // A Cancel during the shell read ends the wait too: the line says cancelled at once.
      const shellRead = await Promise.race([readLogin(), handle.done.then(() => null)]);
      if (shellRead && !calledOff && !store.message(root.id)?.launch?.deleted_at) {
        const login = launchSpawnEnv(shellRead);
        git = runGitClone({
          url: clone.url,
          ...(clone.branch ? { branch: clone.branch } : {}),
          folder: launch.folder,
          env: login,
          onProgress: (pct) => {
            const said = clonePctSaid.get(launch.id) ?? -100;
            if (pct - said >= 5 || pct === 100) {
              clonePctSaid.set(launch.id, pct);
              options.onChange();
            }
          },
        });
        git.done.then(settle);
      } else settle({ ok: false, error: "failed", text: "", cancelled: true });
      const result = await handle.done;
      if (clones.get(launch.id) === handle) clones.delete(launch.id);
      const current = store.message(root.id);
      if (!current?.launch || current.launch.deleted_at) return;
      const ended_at = new Date(now()).toISOString();
      if (!result.ok) {
        // The folder the Send made goes (while it is still that folder), and its identity with it: a folder made at
        // that path later is never taken for the Inbox's.
        const removed = removeClonedFolder(current.launch);
        if (result.cancelled) {
          // E7: nothing is kept on that machine.
          store.settleLaunch(root.id, { clone: { ...clone, state: "cancelled", ended_at }, ...(removed ? { made_inode: null } : {}) });
        } else {
          // E4-E6: git leaves the folder empty; it goes too, so Try again or a changed URL clones into that name again.
          startLog(launch.id, `clone ${clone.url}: ${result.error}
${result.text}`);
          store.settleLaunch(root.id, {
            clone: { ...clone, state: "failed", error: result.error, ...(result.error === "failed" && result.text ? { error_text: result.text.slice(0, 300) } : {}), ended_at },
            ...(removed ? { made_inode: null } : {}),
          });
        }
        log(`Inbox launch ${launch.id}: clone ${result.cancelled ? "cancelled" : `failed (${result.error})`}`);
        return;
      }
      // Done. What it brings decides whether it starts without asking (decision 4a).
      let brings: string[] = [];
      // Started in T3 Code, the agent inside is still the person's own: its trust decides, as for any start.
      const trusting = trustHostOf(launch, host);
      if (!trusting.trusts(launch.folder)) {
        const offer = trusting.trustOffer?.({ folder: launch.folder, scratch: false }) ?? null;
        if (offer) {
          const reading = offer.read();
          if (reading.warns) brings = bringsOf(reading.facts);
          else {
            try {
              await offer.accept();
            } catch (error) {
              startLog(launch.id, `clone: trust not saved: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }
      }
      const settled = store.settleLaunch(root.id, { clone: { ...clone, state: "done", ...(brings.length > 0 ? { brings } : {}) } });
      log(`Inbox launch ${launch.id}: cloned ${clone.slug}`);
      starting.delete(launch.id);
      started = true;
      await run(settled, host, false);
    } catch (error) {
      if (clones.get(launch.id) === handle) clones.delete(launch.id);
      const text = error instanceof Error ? error.message : String(error);
      startLog(launch.id, `clone error: ${text}`);
      if (store.message(root.id)?.launch && !store.message(root.id)!.launch!.deleted_at) {
        const removed = removeClonedFolder(store.message(root.id)!.launch!);
        store.settleLaunch(root.id, { clone: { ...clone, state: "failed", error: "failed", error_text: text.slice(0, 300), ended_at: new Date(now()).toISOString() }, ...(removed ? { made_inode: null } : {}) });
      }
    } finally {
      if (!started) {
        starting.delete(launch.id);
        stateOf(host).view = null;
        options.onChange();
      }
    }
  };

  /**
   * Cancel, Delete or a failed clone: the partly cloned folder goes while it is still the one the Send made (E7): a
   * real folder at that path, with the identity (inode and birth time) recorded when the Inbox made it. True when the
   * record should drop that identity: the folder is removed or gone, or what is there now isn't the Inbox's.
   */
  const removeClonedFolder = (launch: InboxLaunchRecord): boolean => {
    if (!launch.made_folder || !launch.made_inode) return false;
    try {
      if (!lstatSync(launch.folder).isDirectory() || realpathSync(launch.folder) !== launch.folder || !sameFolderIdentity(inodeOf(launch.folder), launch.made_inode)) return true;
      rmSync(launch.folder, { recursive: true, force: true });
      return true;
    } catch {
      // Gone already.
      return true;
    }
  };

  /**
   * Try again, Clone again or a reply after a failed or cancelled clone: the folder made again (empty), and the clone
   * run again. A folder at that path now that the Inbox didn't make (the person's own) is cloned into as it is, and
   * never removed: the record holds no identity for it.
   */
  const cloneAgain = (root: InboxMessage, host: LaunchHost): void => {
    const launch = root.launch!;
    // A partly cloned folder of the Inbox's left there (a restart cut its clone off): it goes first, so git gets an empty one.
    removeClonedFolder(launch);
    let madeInode: string | null = null;
    if (!isFolder(launch.folder)) {
      try {
        mkdirSync(launch.folder);
      } catch (error) {
        throw new InboxError("folder_unavailable", `${options.displayFolder(launch.folder)} can't be made again: ${error instanceof Error ? error.message : String(error)}`);
      }
      madeInode = inodeOf(launch.folder);
    }
    const { error: _error, error_text: _text, ended_at: _ended, ...clone } = launch.clone!;
    const settled = store.settleLaunch(root.id, { clone: { ...clone, state: "cloning" }, made_inode: madeInode });
    void cloneThenRun(settled, host);
  };

  // ── Respawn on reply: a person's message for a launched session that is not live ──
  const respawning = new Set<string>();
  /**
   * The session went on under another id (Oh My Pi resumed a newer copy of its conversation): the thread moves to it in
   * one step, the launch's record and the root's `to`, and the person's messages still waiting for the old id with it.
   */
  const moveLaunch = (root: InboxMessage, from: string | null, to: string) => {
    const now = store.message(root.id);
    if (!from || !now?.launch || !now.to || now.launch.deleted_at || now.launch.session_ref !== from) return;
    // Never onto a session another thread has: two threads would then share one conversation.
    const taken = roots().find((other) => other.id !== root.id && [other.to?.session, other.launch?.session, other.launch?.session_ref].includes(to));
    if (taken) {
      log(`Inbox launch ${root.launch!.id}: not moved to ${to}, which thread ${taken.thread_id} already has`);
      return;
    }
    const waiting = personPending(now.to.session).filter((m) => m.thread_id === root.thread_id && m.id !== root.id && store.message(m.id));
    const at = { host: now.to.host, session: to };
    store.settleLaunch(root.id, { to: at, session_ref: to });
    for (const message of waiting) {
      try {
        store.readdressMessage(message.id, at, { askerEnded: true });
      } catch (error) {
        log(`Inbox launch ${root.launch!.id}: ${message.id} stays with ${from}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    log(`Inbox launch ${root.launch!.id}: its session goes on as ${to} (was ${from})`);
  };

  /**
   * The session again, or, once its conversation is known to be gone from this computer or its boat machine, a new one in its
   * place: the same launch (agent, folder, settings, machine), and what waits goes to it, told to read the thread first. Null:
   * called off meanwhile.
   */
  const resumeOrStartOver = async (root: InboxMessage, host: LaunchHost, calledOff: () => boolean): Promise<Awaited<ReturnType<LaunchHost["resume"]>> | null> => {
    const launch = root.launch!;
    const resumed = await host.resume(launch);
    const code = resumed.failure?.code;
    if (launch.boat && !resumed.failure) startRetries.found(launch.id);
    if (code !== "gone" && !(launch.boat && code === "lost" && startRetries.lostLong(launch.id))) return resumed;
    if (calledOff()) return null;
    startLog(launch.id, `${launch.session_ref}: its conversation is gone (${resumed.failure!.text}); a new one starts`);
    const made = await host.start(launch, { name: launchNameOf(root), login: await readLogin() });
    if (!made.ok) return { exitCode: 1, text: made.text, failure: { code: launch.boat ? "lost" : made.code === "untrusted" ? "untrusted" : "failed", text: made.text } };
    if (calledOff()) {
      await host.stop(made.ref);
      return null;
    }
    if (made.ref !== launch.session_ref) store.settleLaunch(root.id, { to: { host: host.sessionHost ?? host.agent, session: made.session }, session_ref: made.ref, lost: true, ...(made.notFull ? { not_full: true as const } : {}) });
    memoOf(launch).quietPolls = null;
    log(`Inbox launch ${launch.id}: its conversation ${launch.session_ref} is gone; it starts over as ${made.ref}`);
    return { exitCode: 0, text: `started over as ${made.ref}`, failure: null };
  };

  /** The host's `resume` once; a failure is kept (and the CLI looked at again, for screen 15). */
  const respawn = (root: InboxMessage, host: LaunchHost, forReply: string) => {
    const launch = root.launch!;
    // T3 Code runs it: never "started again" here, and its polls never counted as quiet (that would read it stopped
    // while it runs).
    if (isAppOwned(launch)) return;
    const memo = memoOf(launch);
    respawning.add(launch.id);
    // The process that ran them is gone.
    waitingJobs.forget(launch.id);
    memo.startedAt = now();
    memo.again = true;
    memo.stoppedAt = null;
    memo.stoppedByCoordinator = false;
    forgetStop(root.id);
    memo.quietPolls = host.live(root.to!.session)?.polls ?? memo.quietPolls;
    memo.respawn = { for: forReply, connected: false, failed: null };
    if (launch.boat) startRetries.begins(launch.id, forReply);
    memo.busySeen = false;
    memo.heldReply = null;
    memo.openReply = null;
    memo.paneClosed = false;
    memo.paneCheck = undefined;
    memo.seenLive = false;
    const attempt = memo.respawn;
    startsNow(root);
    options.onChange();
    // What waits for it goes in now, in order: a start no new line asked for (the engine's own sweep, after Terminal
    // did not open) would otherwise wait for the next line, as a cut-off delivery answered `hold`.
    setTimeout(() => options.lookAgain?.(), 0);
    // One that runs in Rex starts again in a new Rex tab, as the same session. A resumed session of the person's
    // (`adopted_session`) in the background: never while a process still runs it elsewhere, as at its first start
    // (`adoptHeld`). Not in Rex: its own tab's process can't be told from another (the launch keeps only its pane),
    // and Rex's own check (`rexHeld`, before every restart there) already holds it while any process runs it.
    const inRex = inboxLaunchInRex(launch) && !!host.rexCommand;
    // Stopped, deleted or the Inbox closed while that check read the processes: nothing starts.
    const calledOff = () => closed || stopping.has(launch.id) || memo.stoppedAt !== null || deleting.has(launch.id) || !!store.message(root.id)?.launch?.deleted_at || !!store.message(root.id)?.launch?.ending_at;
    const adopts = () => (launch.adopted_session && !inRex ? adoptHeld(launch, host) : null);
    const waited = waitsFor(root) ? folderAnswered(root, calledOff) : null;
    void (waited ? waited.then(() => (calledOff() ? null : adopts())) : Promise.resolve(adopts()))
      .then((held) => (held ? { exitCode: 1, text: `held: ${held.text}`, failure: { code: "failed" as const, text: held.text } } : (waited || (launch.adopted_session && !inRex)) && calledOff() ? null : inRex ? resumeInRex(root, host, launch) : resumeOrStartOver(root, host, calledOff)))
      // A host whose resume throws is a failed restart, never an unhandled rejection (it would end the Inbox).
      .catch((error: unknown) => ({ exitCode: 1, text: `error: ${error instanceof Error ? error.message : String(error)}`, failure: { code: "failed" as const, text: "It did not start again." } }))
      .then(async (result) => {
        if (!result) return;
        const news = !result.failure || !launch.boat || startRetries.failed(launch.id, result.failure.text, result.failure.code === "failed" ? "passes" : result.failure.code === "lost" || result.failure.code === "gone" ? "lost" : "lasts");
        if (news) startLog(launch.id, `respawn ${launch.session_ref}: exit ${result.exitCode}\n${result.text}`);
        const movedTo = !result.failure && "session" in result && typeof result.session === "string" ? result.session : null;
        if (movedTo && movedTo !== launch.session_ref) moveLaunch(root, launch.session_ref, movedTo);
        // The agent refused full permissions on this resume (Codex): the record stops saying Full permissions, as for a start.
        if (!result.failure && "notFull" in result && result.notFull) {
          const now = store.message(root.id);
          if (now?.launch?.full_permissions && now.to && now.launch.session_ref && !now.launch.deleted_at) store.settleLaunch(root.id, { to: now.to, session_ref: now.launch.session_ref, not_full: true });
        }
        if (!result.failure) return void options.lookAgain?.((store.message(root.id) ?? root).to!.session);
        attempt.failed = result.failure.text;
        // Its host reads live while its machine wakes: that was no connection.
        if (launch.boat) attempt.connected = false;
        // The agent may check trust before a restart too (a scratch folder that became its own repository needs its own).
        attempt.untrusted = result.failure.code === "untrusted";
        const fresh = await available(host, true);
        stateOf(host).lastAvailable = fresh;
        keepOfferAnswer(host, fresh, true);
      })
      .finally(() => {
        options.onChange();
        respawning.delete(launch.id);
        stateOf(host).view = null;
      });
  };
  /**
   * A reply to a session that ran in Rex and ended: a new tab of Rex runs it again, as the same session. One that never
   * took a turn (it never connected: stopped at a prompt in its tab) has nothing to resume: it starts on its own id as a
   * first start does (`fresh`), and takes the root, then the reply.
   */
  const resumeInRex = async (root: InboxMessage, host: LaunchHost, launch: InboxLaunchRecord): Promise<LaunchHostResult & { failure: { code: "untrusted" | "failed"; text: string } | null }> => {
    const login = await readLogin();
    const made = await startInRex(root, host, launch, { name: launchNameOf(root), login, resume: true, ...(root.delivery ? {} : { fresh: true }) }, true);
    if ("away" in made) return { exitCode: 1, text: `rex: ${made.away}`, failure: { code: "failed", text: rexAwayText(made.away) } };
    if (made.ok) {
      // Its new tab is where it runs now (Stop closes that pane), in a new session if the one it ran in closed: later
      // restarts go to that one (`askRex`). No answer: the old pane is not it any more.
      const now = store.message(root.id);
      if (now?.launch && now.to && now.launch.session_ref && !now.launch.deleted_at) {
        store.settleLaunch(root.id, { to: now.to, session_ref: now.launch.session_ref, rex: made.line ? rexRecord(made.line, made.pane) : {} });
      }
      return { exitCode: 0, text: `rex: ${made.line ?? "asked"}`, failure: null };
    }
    return { exitCode: 1, text: made.text, failure: { code: made.code === "untrusted" ? "untrusted" : "failed", text: made.text } };
  };
  /**
   * How long after a start in Rex an agent that has not connected yet is looked for in its own pane (a prompt there,
   * such as its own trust question, waits on the person): past it, its tab is no longer read for it.
   */
  const INBOX_REX_UNCONNECTED_MS = 15 * 60_000;
  /** How often a reply waiting on a Rex session whose old process may still run is looked at again. */
  const REX_HELD_RECHECK_MS = 5_000;
  /** This Inbox heard from, started or stopped the session since it booted, or the person's own Stop is on record. */
  const heardSinceBoot = (memo: Memo) => memo.seenLive === true || memo.startedAt >= bootAt || (memo.stoppedAt ?? Number.NEGATIVE_INFINITY) >= bootAt || (memo.stoppedAt !== null && memo.stoppedByCoordinator !== true);
  /** In the background after a boot: whether a copy may still run, which none can once no agent runs here (inbox-rex-resume.ts). */
  const bootHeld = (host: LaunchHost): Promise<InboxRexHeld | null> => inboxRexResumeHeld({ session: null, now: now(), bootAt, listing: options.processListing, programs: [host.agent] });
  /** Why a Rex session must not get a new tab now (its old process may still run), or null (inbox-rex-resume.ts). */
  const rexHeld = async (launch: InboxLaunchRecord): Promise<InboxRexHeld | null> => {
    const host = hostOf(launch);
    // A hand-resumed `claude --resume` has no id in `ps`, so only a session heard from since boot skips the boot wait.
    const pane = heardSinceBoot(memoOf(launch)) ? ownPaneOf(launch) : null;
    const gone = pane && options.rex ? await options.rex.paneGone(pane).catch(() => null) : null;
    return inboxRexResumeHeld({ session: launch.session ?? launch.session_ref, now: now(), bootAt: gone === true ? Number.NEGATIVE_INFINITY : bootAt, listing: options.processListing, runs: host?.runsSession ? (listing, session) => host.runsSession!(session, listing) : undefined, programs: host ? [host.agent] : [] });
  };
  /**
   * The Rex pane the Inbox had Rex make for a launch (Rex's own answer to the start, renewed by each start again in
   * Rex). A pane keeps its id when the person moves it to another tab, so this is the agent's own pane wherever it is;
   * any other pane (a shell the person resumed it in) is never the Inbox's to close.
   */
  const ownPaneOf = (launch: InboxLaunchRecord): InboxPlace | null =>
    launch.rex?.session && launch.rex.block ? { kind: "rex", session: launch.rex.session, block: launch.rex.block } : null;
  let rexPanesRead: { at: number; panes: ReadonlyMap<string, InboxPlace | null> } | null = null;
  /** Each session the Inbox started in Rex, with its own pane (`ownPaneOf`); null with launch off. */
  const rexPanesNow = (): ReadonlyMap<string, InboxPlace | null> | null => {
    if (!enabled()) return null;
    const at = store.launchesVersion();
    if (rexPanesRead?.at === at) return rexPanesRead.panes;
    const out = new Map<string, InboxPlace | null>();
    for (const root of roots()) {
      const launch = root.launch!;
      const session = inboxLaunchedSession(root);
      if (!launch.deleted_at && session && inboxLaunchInRex(launch)) out.set(session, ownPaneOf(launch));
    }
    rexPanesRead = { at, panes: out };
    return out;
  };
  /**
   * The agent processes that run a launch's session now (its own program whose argv names it, or its host's own check:
   * Pi's claims), and whether only a shell or wrapper names it (`wrapped`); null when `ps` could not be read.
   */
  const sessionPidsOf = async (launch: InboxLaunchRecord, host: LaunchHost): Promise<{ pids: number[]; wrapped: boolean } | null> => {
    const session = launch.session ?? launch.session_ref;
    if (!session) return { pids: [], wrapped: false };
    const listing = await (options.processListing ?? inboxProcessListing)();
    if (listing === null) return null;
    const byArgv = inboxListingSessionAgents(listing, session, [host.agent]);
    const pids = new Set([...byArgv.agents, ...((await host.sessionPids?.(session, listing)) ?? [])]);
    pids.delete(process.pid);
    return { pids: [...pids], wrapped: pids.size === 0 && byArgv.wrapped };
  };
  const endProcess = options.endProcess ?? ((pid: number) => {
    try {
      process.kill(pid, "SIGTERM");
      return true;
    } catch {
      return false;
    }
  });
  /** The session's live connection says it runs in a pane other than `own` (the person resumed it in a shell of theirs). */
  const runsElsewhere = (session: string | null | undefined, own: InboxPlace): boolean => {
    const reported = session ? (options.placeOf?.(session) ?? null) : null;
    return !!reported && (reported.session !== own.session || reported.block !== own.block);
  };
  /** The live session's connection places it in `own`, or its host's connections never say where they run. */
  const placedIn = (host: LaunchHost, session: string | null | undefined, own: InboxPlace): boolean => {
    const reported = session ? (options.placeOf?.(session) ?? null) : null;
    return reported ? reported.session === own.session && reported.block === own.block : !host.reportsPlace;
  };
  /**
   * Stop of a launch in Rex. In its own pane (the one the Inbox had Rex make, `ownPaneOf`): Rex closes that pane, which
   * ends the program in it. In a pane the Inbox did not open (the person resumed it in a shell of theirs), or when its
   * own pane is gone: only the agent's own process ends (SIGTERM), so their shell, its jobs and scrollback stay. Throws
   * the words when nothing was stopped; `kept` says the held reply stays (Rex may have closed it after all).
   */
  const stopInRex = async (launch: InboxLaunchRecord, host: LaunchHost, own: InboxPlace): Promise<LaunchHostResult> => {
    const elsewhere = runsElsewhere(launch.session ?? launch.session_ref, own);
    if (!elsewhere) {
      const closed = await options.rex!.closePane(own);
      if (closed === "closed") return { exitCode: 0, text: `rex: closed ${own.block}` };
      if (closed === "refused") throw new InboxError("launch_in_rex", INBOX_RUN_IN_REX_STOP);
      if (closed === "no_answer") {
        // No answer in time: Rex may have closed it anyway. Its pane gone counts as closed; otherwise the reply
        // written before the Stop stays held (`kept`), so it never reopens an agent the person stopped.
        if ((await options.rex!.paneGone(own).catch(() => null)) === true) return { exitCode: 0, text: `rex: closed ${own.block}` };
        throw Object.assign(new InboxError("launch_in_rex", INBOX_RUN_IN_REX_NO_ANSWER), { kept: true });
      }
    }
    // Its own pane is gone (it may run on elsewhere), or it runs in a pane the Inbox did not open.
    // Nothing counts as stopped unless it was: `ps` unread, only a wrapper naming it (a `tmux` client: the agent runs
    // where `ps` cannot tell), or every signal refused says it couldn't.
    const found = await sessionPidsOf(launch, host);
    if (found === null || found.wrapped) throw new InboxError("launch_in_rex", INBOX_RUN_IN_REX_COULDNT);
    if (found.pids.length === 0) {
      if (elsewhere) throw new InboxError("launch_in_rex", INBOX_RUN_IN_REX_ELSEWHERE);
      return { exitCode: 0, text: `rex: ${own.block} already gone` };
    }
    const ended = found.pids.filter((pid) => endProcess(pid));
    if (ended.length === 0) throw new InboxError("launch_in_rex", INBOX_RUN_IN_REX_COULDNT);
    return { exitCode: 0, text: `rex: ended ${ended.join(", ")}` };
  };
  /** Try again on a Rex launch: refused while its old process may still run (the words say why). */
  const refuseIfRexHeld = async (launch: InboxLaunchRecord) => {
    if (launch.error || !inboxLaunchInRex(launch)) return;
    const held = await rexHeld(launch);
    if (held) throw new InboxError("launch_in_rex", held === "may_run" ? INBOX_REX_MAY_RUN : INBOX_REX_STILL_RUNS);
  };
  /** The Inbox stopped (`stop`): a Rex check that answers after it starts nothing. */
  let closed = false;
  const maybeRespawn = (root: InboxMessage) => {
    // Queued (a microtask, a Rex check): a saved reply's Resume a move or a take-back dropped meanwhile has no launch.
    const launch = root.launch;
    if (!launch || launch.ending_at || launch.limit_pause?.phase === "waiting") return;
    const host = hostOf(launch);
    if (folderWaits.has(launch.id)) return;
    // A clone that failed or was cancelled: the person's reply clones again (E7: "Your reply starts it again"), once per reply.
    if (host && !launch.deleted_at && launch.clone && (launch.clone.state === "failed" || launch.clone.state === "cancelled") && root.to && !starting.has(launch.id)) {
      const memo = memoOf(launch);
      // A reply the person wrote after the clone ended: never the thread's own first message (it waits for the agent
      // too), nor one the clone already had (E7: Cancel stays cancelled, a failure stays failed, a restart included).
      const ended = launch.clone.ended_at ?? null;
      // A clone the person cancelled is cloned again by their own reply or Clone again, never by their assistant's note.
      const cancelled = launch.clone.state === "cancelled";
      const newest = startsFor(root.to.session)
        .filter((reply) => reply.id !== root.id && ended !== null && reply.created_at > ended && !(cancelled && isInboxAssistantRelay(reply)))
        .at(-1);
      if (newest && memo.cloneFor !== newest.id) {
        memo.cloneFor = newest.id;
        try {
          cloneAgain(root, host);
        } catch (error) {
          log(`Inbox launch ${launch.id}: a reply's clone did not start: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return;
    }
    if (!host || launch.deleted_at || launch.error || !launch.session_ref || !root.to || respawning.has(launch.id) || starting.has(launch.id)) return;
    // T3 Code runs it: a reply goes in through the T3 wake, and nothing here starts it again.
    if (isAppOwned(launch)) return;
    // Only a session that connected once: one that never did is "not connected", and respawning it would not help.
    // A host that owns the process is the exception once that process ended (its line says a reply continues it).
    // One in Rex: Rex owns its process, so only once it connected, or once the person stopped it (Stop closed its
    // tab, and its line says "Your reply starts it again"): it starts again on its own id (`fresh`, `resumeInRex`).
    if (!root.delivery && (inboxLaunchInRex(launch) ? memoOf(launch).stoppedAt === null : host.processEnded?.(launch.session_ref) !== true)) return;
    // A Stop or a Delete under way: the session is going, never started again meanwhile (a host's `live` may
    // read null as soon as its stop begins).
    if (stopping.has(launch.id) || deleting.has(launch.id)) return;
    if (launch.lost_sessions) store.moveFromLost(root.id);
    const memo = memoOf(launch);
    const waiting = () => {
      // Nothing waits on a Rex session any more (it came back, or the reply went): its line says so no longer.
      if (memo.rexCheck && !memo.rexCheck.pending) {
        memo.rexCheck = undefined;
        options.onChange();
      }
    };
    const live = liveOf(host, root, memo);
    // The person's reply starts it again: from this computer or over the tailnet. Their assistant's note (inbox-assistant-relay.ts)
    // does too, unless the person stopped the session: then it waits for their own reply or Resume.
    const stoppedByPerson = memo.stoppedAt !== null && !memo.stoppedByCoordinator;
    const newest = startsFor(root.to.session)
      .filter((reply) => !(stoppedByPerson && isInboxAssistantRelay(reply)))
      .at(-1);
    if (!newest && launch.boat) startRetries.clear(launch.id);
    const early = now() - startedFor(launch, memo) < INBOX_RUN_START_GRACE_MS;
    if (live || (early && !memo.paneClosed)) {
      // In Rex, its own pane closed (by the person, or Rex's API): the program went with it, while its last polls
      // still read live, or its start's grace runs, for up to a minute. A reply waiting on it asks Rex every few
      // seconds, so it starts again at once.
      // A live one that reports another pane, or none, runs there: its own pane closing ends nothing.
      const own = inboxLaunchInRex(launch) ? ownPaneOf(launch) : null;
      const check = memo.paneCheck;
      if (own && (live ? placedIn(host, root.to.session, own) : !runsElsewhere(root.to.session, own)) && options.rex && newest && memo.respawn?.for !== newest.id && !heldBy(memo, newest) && !check?.pending && (!check || now() - check.at >= REX_HELD_RECHECK_MS)) {
        const polls = live?.polls ?? null;
        memo.paneCheck = { at: now(), pending: true };
        void options.rex
          .paneGone(own)
          .catch(() => null)
          .then((gone) => {
            memo.paneCheck = { at: now(), pending: false };
            // The Inbox stopped meanwhile: nothing starts (a pane check outlives no Inbox).
            if (gone !== true || closed || stopping.has(launch.id)) return;
            memo.paneClosed = true;
            // From now it counts as live only once it polls anew (as after a Stop).
            if (polls !== null && memo.quietPolls === null) memo.quietPolls = polls;
            options.onChange();
            maybeRespawn(store.message(root.id) ?? root);
          });
      }
      return live ? waiting() : undefined;
    }
    if (!newest || heldBy(memo, newest)) return waiting();
    const failed = launch.boat ? startRetries.of(launch.id) : null;
    // An Inbox before this one tried it: the line says why it failed, as it did then.
    if (failed?.text && !memo.respawn) {
      memo.respawn = { for: failed.for, connected: false, failed: failed.text };
      options.onChange();
    }
    // boat not linked, or cloud agents switched off: nothing starts, and its line says so. Linked again, it goes in.
    if (launch.boat && options.boatLinked?.() === false) {
      if (memo.respawn?.for !== newest.id && !store.message(root.thread_id)?.resolved_at) {
        memo.respawn = { for: newest.id, connected: false, failed: BOAT_NOT_LINKED_START };
        options.onChange();
      }
      return waiting();
    }
    // Once per reply: one that did not take waits for Try again or the person's next reply. On boat a start fails for
    // what passes (a machine slow to wake, a line that dropped), so there it is tried again for as long as one waits.
    if ((memo.respawn?.for ?? failed?.for) === newest.id) {
      if (!launch.boat || store.message(root.thread_id)?.resolved_at) return waiting();
      if (failed && !startRetries.due(launch.id)) return waiting();
    }
    // What waited before this Inbox started: not every machine at once, and none for an archived thread.
    else if (launch.boat && !memo.respawn && Date.parse(newest.created_at) < bootAt && (store.message(root.thread_id)?.resolved_at || !startRetries.bootDue(launch.id))) return waiting();
    // Never a second process on the session. In Rex, not before its connection could have come back since this Inbox
    // started, and never while a process still runs it (its tab's). In the background, the same wait after a boot, as
    // a hand-resumed `claude --resume` has no id in `ps`. The reply waits, looked at every few seconds without
    // blocking the server, and its line says why meanwhile.
    const inRex = inboxLaunchInRex(launch);
    if (inRex || (!heardSinceBoot(memo) && now() - bootAt < INBOX_REX_RESUME_AFTER_BOOT_MS && host.processEnded?.(launch.session_ref) !== true)) {
      const check = memo.rexCheck;
      if (check?.pending) return;
      if (!check || now() - check.at >= REX_HELD_RECHECK_MS) {
        memo.rexCheck = { at: now(), held: check?.held ?? null, pending: true };
        void (inRex ? rexHeld(launch) : bootHeld(host))
          .catch((): InboxRexHeld => "still_runs")
          .then((held) => {
            const was = memo.rexCheck?.held ?? null;
            memo.rexCheck = { at: now(), held, pending: false };
            if (closed) return;
            if (held !== was) options.onChange();
            if (!held) maybeRespawn(store.message(root.id) ?? root);
          });
        return;
      }
      if (check.held) return;
      memo.rexCheck = undefined;
    }
    respawn(root, host, newest.id);
  };
  const unsubscribe = store.subscribe((line) => {
    if (line.kind !== "message") return;
    const message = line.record;
    // Words in a ghost thread (Swarm): a launched member that rests is started again, as the person's reply starts it.
    if (store.ghostParentOf(message.thread_id)) {
      const waits = new Set(line.at === message.created_at ? store.ghostWaitsFor(message) : []);
      if (waits.size > 0) for (const root of roots()) if (root.to && waits.has(root.to.session)) queueMicrotask(() => maybeRespawn(store.message(root.id) ?? root));
      return;
    }
    // An agent's words in a launched thread: a Codex chat in Orca may have answered its message (`orcaWrote`).
    if (message.author.kind === "agent") for (const root of launchesOf(message.thread_id)) queueMicrotask(() => orcaWrote(store.message(root.id) ?? root));
    if (!isPersonAuthor(message.author) || message.id === message.thread_id || message.delivery) return;
    const run = store.scheduledRunOf(message.thread_id);
    for (const root of [...launchesOf(message.thread_id), ...(run ? [run] : [])]) if (root.id !== message.id) queueMicrotask(() => maybeRespawn(store.message(root.id) ?? root));
  });

  /** The background work a live session at rest waits on (inbox-waiting-jobs.ts); null when none, or not known live. */
  const waitingOf = (root: InboxMessage): InboxWaitingOn | null => {
    const launch = root.launch;
    const host = launch && !launch.deleted_at ? hostOf(launch) : null;
    if (!launch || !host) return null;
    const waiting = waitingJobs.of(launch.id);
    if (!waiting) return null;
    const live = liveOf(host, root, memoOf(launch));
    // Gone quiet: a list it said before holds no more, also when the same session is started again by hand.
    if (!live) waitingJobs.doubt(launch.id);
    return live && live.busy === false ? waiting : null;
  };

  /** What a launch adds to its thread's row now, plain values: `launchedRow` reads nothing else beside the row. */
  const rowWordsOf = (root: InboxMessage | null): InboxLaunchRowWords | null => {
    if (!root?.launch) return null;
    const runLine = runOfRoot(root);
    return {
      run: runLine?.state ?? null,
      turn_error: runLine?.turn_error === true,
      limit: limitRow(root.launch, now()) ?? null,
      // At rest (no line) in a session that is live, with background work it started still running: what it waits on.
      waiting: runLine === null ? waitingOf(root) : null,
      routine: !!root.scheduled_run,
    };
  };
  const decorate = <T extends InboxListRow>(row: T, root: InboxMessage | null): T => launchedRow(row, rowWordsOf(root));

  /** Whether the host says, asked now, that the session runs no more: a stop that failed on it is no failure. */
  const knownEnded = async (host: LaunchHost, ref: string): Promise<boolean> => {
    if (host.processEnded) return host.processEnded(ref);
    const state = (await host.sessions().catch(() => null))?.(ref) ?? null;
    return state === "absent" || state?.state === "stopped" || state?.state === "done";
  };

  /** Stop: the host's stop (or Cancel during a clone). The line it leaves. */
  const stopLaunch = async (root: InboxMessage, host: LaunchHost, by: "person" | "coordinator" | "command" = "person", mustEnd = false): Promise<InboxRun | null> => {
    const launch = root.launch!;
    const state = stateOf(host);
    // T3 Code runs it: nothing to stop from here, and the line stays as it is.
    if (isAppOwned(launch)) return runOfRoot(root);
    // Cancel during a clone (E1, E7): git is stopped, and the partly cloned folder goes.
    const cloning = clones.get(launch.id);
    if (cloning) {
      cloning.cancel();
      await cloning.done;
      // Its own end settles the record; wait for that, so the answer is the cancelled line.
      for (let i = 0; i < 50 && store.message(root.id)?.launch?.clone?.state === "cloning"; i++) await new Promise((r) => setTimeout(r, 20));
      return runOfRoot(store.message(root.id)!);
    }
    // A clone a restart cut off (no git runs for it now): Cancel still ends it, and its partly cloned folder goes.
    if (launch.clone?.state === "cloning") {
      const removed = removeClonedFolder(launch);
      store.settleLaunch(root.id, { clone: { ...launch.clone, state: "cancelled", ended_at: new Date(now()).toISOString() }, ...(removed ? { made_inode: null } : {}) });
      options.onChange();
      return runOfRoot(store.message(root.id)!);
    }
    if (!launch.session_ref) throw new InboxError("launch_not_found", "That session never started.");
    // In Rex: Stop closes its own pane (Rex ends the program in it), or ends just its process elsewhere (`stopInRex`).
    // With no pane of its own known (an older record), the words say to stop it there.
    const inRex = inboxLaunchInRex(launch);
    const pane = inRex ? ownPaneOf(launch) : null;
    if (inRex && !pane) throw new InboxError("launch_in_rex", INBOX_RUN_IN_REX_NO_TAB);
    const memo = memoOf(launch);
    // What waits now was written before the Stop: it stays for the person's next reply.
    memo.heldReply = root.to ? (personPending(root.to.session).at(-1)?.id ?? null) : null;
    // An Open in Terminal under way that then fails leaves this as it is.
    memo.openReply = null;
    stopping.add(launch.id);
    let result: LaunchHostResult;
    try {
      await settleDeliveries(launch.id);
      if (pane) result = await stopInRex(launch, host, pane);
      else result = await host.stop(launch.session_ref);
    } catch (error) {
      if (pane && !(error as { kept?: boolean }).kept) memo.heldReply = null;
      throw error;
    } finally {
      stopping.delete(launch.id);
    }
    startLog(launch.id, `stop ${launch.session_ref}: exit ${result.exitCode}\n${result.text}`);
    // A coordinator's `close` says what ended: a stop that failed leaves the launch as it runs. A host that ran the
    // process answers with its exit code (143 on SIGTERM, 1 from Claude Code): it ended all the same.
    if (mustEnd && result.exitCode !== 0 && (pane || !(await knownEnded(host, launch.session_ref)))) {
      memo.heldReply = null;
      throw new InboxError("close_failed", "Its agent could not be stopped. Nothing was closed.");
    }
    // A coordinator's stop never relabels the person's: theirs stands while the session stays stopped.
    if (by === "person") memo.stoppedByCoordinator = false;
    else if (memo.stoppedAt === null) memo.stoppedByCoordinator = true;
    memo.stoppedAt = now();
    waitingJobs.forget(launch.id);
    // Kept on the record, so after an Inbox restart it still reads stopped, as whose, and holds the same reply.
    store.settleLaunch(root.id, { stopped: { at: new Date(memo.stoppedAt).toISOString(), by: !memo.stoppedByCoordinator ? "person" : by === "command" ? "command" : "coordinator", held_reply: memo.heldReply } });
    memo.startedAt = Math.min(memo.startedAt, now() - INBOX_RUN_START_GRACE_MS);
    // Nothing waits on a stopped session's prompt: its questions are withdrawn at once.
    state.permissions.withdrawAll(root);
    // Its last polls still read as live for a while: from now it counts as live only once it polls anew.
    if (root.to) memo.quietPolls = host.live(root.to.session)?.polls ?? memo.quietPolls;
    state.view = null;
    options.onChange();
    return runOfRoot(store.message(root.id)!);
  };

  /** Delete: the session is stopped and removed, with the launch's own folder; its thread stays. One at a time per launch. */
  const deleteLaunch = async (root: InboxMessage, host: LaunchHost, mustEnd = false): Promise<Record<string, unknown>> => {
    const launch = root.launch!;
    const under = deleting.get(launch.id);
    if (under) return under;
    const state = stateOf(host);
    const done = (async (): Promise<Record<string, unknown>> => {
      // Still cloning: the clone is called off and its folder goes (the record says deleted first, so it stays so).
      const cloning = clones.get(launch.id);
      if (cloning) {
        store.settleLaunch(root.id, { deleted_at: new Date(now()).toISOString() });
        cloning.cancel();
        await cloning.done;
        removeClonedFolder(launch);
      } else if (launch.clone?.state === "cloning") removeClonedFolder(launch);
      // Still starting: `run` removes the session it makes once it sees `deleted_at`.
      // One in Rex is Rex's: its tab and session stay (the Inbox forgets it).
      const inRex = inboxLaunchInRex(launch);
      if (launch.session_ref && !inRex) {
        await settleDeliveries(launch.id);
        const stop = await host.stop(launch.session_ref);
        if (mustEnd && stop.exitCode !== 0 && !(await knownEnded(host, launch.session_ref))) throw new Error(`stop ${stop.exitCode}: ${stop.text.trim().slice(0, 200)}`);
        if (mustEnd && closed) throw new Error("the Inbox closed first");
        // A resumed session is the person's own (`adopted_session`): only the Inbox's process for it stops.
        const rm = launch.adopted_session ? null : await host.remove(launch.session_ref);
        log(`Inbox launch ${launch.id}: deleted (stop ${stop.exitCode}${rm ? `, rm ${rm.exitCode}` : ""})`);
      }
      state.permissions.withdrawAll(root);
      state.permissions.forget?.(launch.id);
      // A project folder: never purged (it clears every session of the folder, and this is the person's
      // project). A scratch folder the Inbox made: purged and removed, by `run` when it still starts.
      // In Rex the agent may still run there: its scratch folder stays.
      const scratchRemoved = starting.has(launch.id) ? null : inRex ? false : await removeScratch(host, launch);
      // On boat its work may have to come first, and boat may be out of reach: the Delete doesn't wait for that.
      const gone = removeLaunchDir(launch.id);
      if (!launch.boat) await gone;
      // A saved reply's Resume a move or a take-back dropped meanwhile has no launch left to mark.
      if (store.message(root.id)?.launch?.id === launch.id) store.settleLaunch(root.id, { deleted_at: new Date(now()).toISOString() });
      memos.delete(launch.id);
      options.onChange();
      // `scratch_removed: false`: the folder was kept (not the one the Inbox made). Still starting: `run` removes it.
      runSteps.forget(launch.id);
      waitingJobs.drop(launch.id);
      return { ok: true, ...(launch.scratch && scratchRemoved !== null ? { scratch_removed: scratchRemoved } : {}) };
    })();
    deleting.set(launch.id, done);
    try {
      return await done;
    } finally {
      deleting.delete(launch.id);
    }
  };

  // ── Routes ──

  /**
   * Settings → Agents: the "Start agents from New message" switch (`enabled`), and while it is on the full-permissions
   * switch (Claude Code's words, `settingsState`) and the scratch root. Off, those rows are hidden, so nothing else is
   * read (no Claude settings, no login shell).
   */
  const settingsState = (rexHere?: boolean, rexShared?: boolean, t3Here?: { installed: boolean; open: boolean }, orcaHere?: { installed: boolean; open: boolean | null; old?: true }): { enabled: boolean; full_permissions: boolean } & Record<string, unknown> => ({
    ...(enabled()
      ? {
          enabled: true,
          ...claude.settingsState(),
          // Settings → Agents' "Scratch folders": where new ones go.
          scratch_dir: scratchRoot(),
          scratch_dir_shown: options.displayFolder(scratchRoot()),
          // "Start new agents in": the Inbox (in the background) or Rex; `rex_here` while Rex's app is attached on this
          // computer (the row's Rex choice shows then, or while it is the choice); `rex_agents` the ones that can.
          // Rex is asked only for this computer's own Settings → Agents read (`rexHere`): never for a routine's tick, New
          // message's agent pick, a save's answer or another reader, so with the default setting nothing else contacts it.
          start_in: startInSet(),
          ...(rexHere !== undefined ? { rex_here: rexHere } : {}),
          // Rex there is a server with no app beside it: "not here" means its server is not running (the row's words).
          ...(options.rex?.headless ? { rex_headless: true as const } : {}),
          // Not here because the Rex server that answered is another account's (a shared server): the row says that, not "isn't running".
          ...(rexShared ? { rex_shared: true as const } : {}),
          rex_agents: hostList.filter((host) => host.rexCommand).map((host) => host.agent),
          // T3 Code: offered while it is on this computer (`t3_here`, its `t3` is there) or while it is the choice;
          // `t3_open` whether it runs now (the row says new agents start in the background until it does). Read for
          // Settings → Agents' own read from any window of this Inbox, as Rex is (files only: nothing is run or contacted).
          ...(t3Here ? { t3_here: t3Here.installed, t3_open: t3Here.open } : {}),
          t3_agents: hostList.filter((host) => Object.hasOwn(INBOX_T3_DRIVERS, host.agent)).map((host) => host.agent),
          // Orca, the same way: `orca_here` its command is on this computer, `orca_open` Orca answers `orca status` now.
          // `orca_open` only when known: a slow first `orca status`, or no command, says nothing of whether Orca is open.
          // `orca_old`: its Orca is too old for the commands a reply to its chat needs (the row says to update it).
          ...(orcaHere ? { orca_here: orcaHere.installed, ...(orcaHere.open !== null ? { orca_open: orcaHere.open } : {}), ...(orcaHere.old ? { orca_old: true as const } : {}) } : {}),
          orca_agents: hostList.filter((host) => Object.hasOwn(INBOX_ORCA_AGENTS, host.agent)).map((host) => host.agent),
          // boat: offered while this computer has it linked (`boat_here`, a file read, never boat) or while it is the choice.
          ...((here) => (here || startInSet() === "boat" ? { boat_here: here, boat_agents: hostList.filter((host) => startInTakes("boat", host)).map((host) => host.agent) } : {}))(!!options.boat && options.boatLinked?.() === true),
        }
      : { enabled: false, full_permissions: false }),
  });
  /**
   * "Another folder on <machine>…": the folder names in one folder (`listHomeFolders`): in home here, outside home off
   * this process (a drive that doesn't answer in time is `504 folder_slow`, "<drive> isn't responding."). The person's
   * window only: an agent's call, MCP and the CLI (no same-origin fetch) and a linked
   * machine without the window's mark get `window_only`; a phone's door never reaches it (a machine-only door route).
   */
  const homeFolders = async (req: Request, _via: string, door: { platform: string; window: boolean } | null): Promise<Response> => {
    if (req.method !== "GET") return json({ error: "Use GET." }, 405);
    const window = door ? door.window : req.headers.get("sec-fetch-site") === "same-origin";
    if (!window) return json({ error: "Folders are listed in the Inbox window only.", code: "window_only" }, 403);
    const query = new URL(req.url).searchParams;
    const typed = query.get("path") ?? "~";
    let listed: HomeFolderListing | { refused: HomeFolderRefusal };
    if (outsideHome(options.homeDir, typed)) {
      // `fresh`: the window's Try again after a drive didn't answer.
      const off = await reader.list(typed, query.get("fresh") === "1");
      if (!off.ok) return slowAnswer(off.slow);
      listed = off.value;
    } else {
      const slow = await askFolders([pathInHome(typed)]);
      if (slow) return slowAnswer(slow);
      // One macOS still asks about is listed without looking whether it opens.
      listed = listHomeFolders(options.homeDir, typed, places, (folder) => folderHeld(folder, true));
    }
    if ("refused" in listed) return refusedListing(listed.refused);
    return json(listed);
  };

  /**
   * "Choose in Finder…" (approval "inbox-launch-any-folder"): macOS's own folder dialog, on this computer, for this
   * computer's own window only (never over the tailnet, a linked machine's forward or an agent's call). The
   * folder picked comes back as a path; the window then reads it as any typed path, so the same rules apply.
   */
  let choosing: Promise<string | null> | null = null;
  const chooseFolderRoute = async (req: Request, via: string, door: { platform: string; window: boolean } | null): Promise<Response> => {
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    if (options.platform !== "darwin") return json({ error: "Finder is on macOS only.", code: "unsupported" }, 404);
    if (door || via !== "local" || req.headers.get("sec-fetch-site") !== "same-origin") {
      return json({ error: "Finder opens from this computer's own Inbox window only.", code: "window_only" }, 403);
    }
    const body = await options.readBody(req);
    if (checkServerSession(body, options.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    choosing ??= (options.chooseFolder ?? chooseFolderInFinder)().finally(() => {
      choosing = null;
    });
    try {
      const path = await choosing;
      return json(path ? { path } : { cancelled: true });
    } catch {
      return json({ error: "Finder couldn't be opened.", code: "finder_failed" }, 500);
    }
  };

  /** The folder reads' guard (`homeFolders`): the owner's window only, here or through a linked machine's forward. */
  const windowRead = (req: Request, _via: string, door: { platform: string; window: boolean } | null): Response | null => {
    if (req.method !== "GET") return json({ error: "Use GET." }, 405);
    const window = door ? door.window : req.headers.get("sec-fetch-site") === "same-origin";
    if (!window) return json({ error: "Folders are read in the Inbox window only.", code: "window_only" }, 403);
    return null;
  };

  /**
   * New message's "Starts in" list (`GET /api/inbox/launch/places?start_in=orca|rex|t3&project=<id>`): that runtime's
   * places for the project, read now and only now (inbox-launch-places.ts), waited on at most START_PLACES_WAIT_MS.
   * The person's window only, as the folder listing (a linked machine's window through its forward, with the mark).
   */
  const placesRoute = async (req: Request, _via: string, door: { platform: string; window: boolean } | null): Promise<Response> => {
    if (req.method !== "GET") return json({ error: "Use GET." }, 405);
    const window = door ? door.window : req.headers.get("sec-fetch-site") === "same-origin";
    if (!window) return json({ error: "Places are listed in the Inbox window only.", code: "window_only" }, 403);
    const query = new URL(req.url).searchParams;
    const runtime = query.get("start_in");
    if (runtime !== "orca" && runtime !== "rex" && runtime !== "t3") return json({ error: 'start_in: "orca", "rex" or "t3".', code: "validation_error" }, 422);
    const project = store.project(query.get("project") ?? "");
    if (!project) return json({ error: `No project ${query.get("project") ?? ""}.`, code: "project_not_found" }, 404);
    // A project on another drive: that drive answers first (off this process), or the list is quietly unread.
    if (outsideHome(options.homeDir, project.root) && !(await reader.resolve(project.root)).ok) return json({ start_in: runtime, places: [], unavailable: true });
    return json(await startPlaces.list(runtime, { key: project.id, folder: project.root, name: project.name }));
  };

  /** Where a clone goes on this machine with no setting (C1, C1b, C1c). */
  const defaultCloneInto = (): string =>
    defaultCloneFolder({
      home: realOrSelf(options.homeDir),
      last: readLastCloneFolder(options.dataDir),
      projectRoots: store.listProjects().map((p) => p.root),
      isFolder,
    });

  /**
   * Clone from a git URL: where `url` would be cloned on this machine (`GET /api/inbox/launch/clone?url=…&into=~/…`).
   * `into` absent: the default clone folder. Answers `{ into, path, name, state: "clone" | "already", taken, writable }`,
   * each path as `~/…`; a URL that isn't a repo `422 validation_error`, a folder the listing refuses its `422`.
   */
  const cloneTargetRoute = async (req: Request, via: string, door: { platform: string; window: boolean } | null): Promise<Response> => {
    const refused = windowRead(req, via, door);
    if (refused) return refused;
    const query = new URL(req.url).searchParams;
    const repo = parseInboxGitUrl(query.get("url") ?? "");
    if (!repo || repo.kind !== "repo") return json({ error: "Not a git repo's URL.", code: "validation_error" }, 422);
    const home = realOrSelf(options.homeDir);
    const typedInto = query.get("into");
    let into: string;
    if (typedInto) {
      const read = await resolveFolderAnywhere(typedInto);
      if (!read.ok) return slowAnswer(read.slow);
      const at = read.value;
      if (!at.ok) return refusedListing(at.refused);
      if (!at.exists || !at.real) return json({ error: `${at.shown} isn't there.`, code: "folder_missing" }, 422);
      into = at.real;
    } else {
      into = defaultCloneInto();
      const slow = await askFolders([into]);
      if (slow) return slowAnswer(slow);
    }
    const key = `${repo.host}/${repo.slug}`.toLowerCase();
    // The folder named is itself a clone of that repo (C9): it starts there.
    const target = originKeyOf(into) === key ? { path: into, name: basename(into), state: "already" as const, taken: null } : cloneTarget({ into, repo: repo.repo, key, exists: existsSync, originOf: originKeyOf });
    if (!target) return json({ error: `Every name for ${repo.repo} is taken in ${tildeOf(home, into)}.`, code: "folder_unavailable" }, 422);
    let writable = true;
    try {
      accessSync(into, fsConstants.W_OK | fsConstants.X_OK);
    } catch {
      writable = false;
    }
    return json({ into: tildeOf(home, into), path: tildeOf(home, target.path), name: target.name, state: target.state, taken: target.taken ? tildeOf(home, target.taken) : null, writable });
  };

  /** The quiet check after a paste (`GET /api/inbox/launch/clone-check?url=…`): `{ reach: "ok" | "auth" | "not_found" | "network" | "failed" }`, from this machine's git. */
  const cloneCheck = async (req: Request, via: string, door: { platform: string; window: boolean } | null): Promise<Response> => {
    const refused = windowRead(req, via, door);
    if (refused) return refused;
    const repo = parseInboxGitUrl(new URL(req.url).searchParams.get("url") ?? "");
    if (!repo || repo.kind !== "repo") return json({ error: "Not a git repo's URL.", code: "validation_error" }, 422);
    // Asked a moment ago (another window, the same URL typed again): that answer, with no git run.
    const known = reachKnown.get(repo.url);
    if (known && now() - known.at < CLONE_REACH_KEEP_MS) return json({ reach: known.reach });
    // The Inbox's own env, with the login PATH after it: no login shell is read for a check. A window that stopped
    // asking (it typed on) ends git at once.
    const env = launchPlainEnv(options.ownEnv(), loginPath);
    const reach = await checkGitRemote({ url: repo.url, env, signal: req.signal });
    if (req.signal.aborted) return json({ reach: "failed" });
    reachKnown.delete(repo.url);
    reachKnown.set(repo.url, { at: now(), reach });
    if (reachKnown.size > 64) reachKnown.delete(reachKnown.keys().next().value!);
    return json({ reach });
  };
  /** The quiet check's answers by URL, for a minute: typing on, or a second window, asks git once. */
  const reachKnown = new Map<string, { at: number; reach: Awaited<ReturnType<typeof checkGitRemote>> }>();

  /**
   * `door`: the request
   * came through the device door (a linked machine's Stop, Try again, Trust folder or Delete; remote launch). A
   * machine is the owner's, and acts only for a press in a window there (`window`), never for an agent's bare call.
   */
  const route = async (
    req: Request,
    path: string,
    via: "local" | "tailnet" | string,
    door: { platform: string; window: boolean } | null = null,
  ): Promise<Response | null> => {
    if (path === "/api/inbox/launch/folders") {
      if (!enabled()) return json({ error: "Launch is off.", code: "launch_off" }, 404);
      return await homeFolders(req, via, door);
    }
    if (path === "/api/inbox/launch/places") {
      if (!enabled()) return json({ error: "Launch is off.", code: "launch_off" }, 404);
      return await placesRoute(req, via, door);
    }
    if (path === "/api/inbox/launch/choose-folder") {
      if (!enabled()) return json({ error: "Launch is off.", code: "launch_off" }, 404);
      return await chooseFolderRoute(req, via, door);
    }
    if (path === "/api/inbox/launch/clone" || path === "/api/inbox/launch/clone-check") {
      if (!enabled()) return json({ error: "Launch is off.", code: "launch_off" }, 404);
      return path.endsWith("check") ? await cloneCheck(req, via, door) : await cloneTargetRoute(req, via, door);
    }
    const stepsOf = /^\/api\/inbox\/launch\/((?:lch|msg)_[0-9A-HJKMNP-TV-Z]{26})\/steps$/.exec(path);
    if (stepsOf && req.method === "GET") {
      if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
      return json({ steps: runSteps.read(stepsOf[1]!, new URL(req.url).searchParams.get("detail") === "1") });
    }
    const match = /^\/api\/inbox\/launch\/(settings|lch_[0-9A-HJKMNP-TV-Z]{26})(?:\/(stop|open|delete|retry|trust))?$/.exec(path);
    if (!match) return null;
    // The switch governs new starts only (the folder list above, compose's `to.launch` and block): an agent already
    // started keeps Stop, Open, Delete, Try again and Trust folder while it is off, and Settings → Agents' read and switch answer.
    // Settings → Agents, shown: the switch as it stands; never set, the login shell read again when stale.
    if (req.method === "GET" && match[1] === "settings" && !match[2]) {
      // Never another site's page: a read here may start the person's login shell.
      if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
      // `ahead=1` (the composer picked "Start Claude Code"): read now, off the Send's path, so a change to the
      // person's rc counts for that Send. One read at a time either way.
      const ahead = new URL(req.url).searchParams.get("ahead") === "1";
      if (enabled() && config().fullPermissions === null && (ahead || !shellFresh())) await readLogin();
      // Settings → Agents' own read (not New message's `ahead`): whether Rex is here on this Inbox's computer (on a
      // Mac its app attached over this computer's socket, inbox-rex.ts; a headless Rex, its server answering), read
      // now if stale. Asked for any window of this Inbox, this computer's own or the tailnet's: a Send from either
      // starts in Rex here, and the row has to show where the person is for Rex to be chosen at all (a window on
      // this computer opened on its tailnet address too). Never for the device door (a phone's or a linked machine's read).
      // Orca's command, and whether Orca answers `orca status`: asked first, so it runs beside the reads below, and
      // waited on at most ORCA_SETTINGS_WAIT_MS (a slower answer reads as the last one), for the same read only.
      const orcaAsked = !door && !ahead && enabled() ? orca.here() : undefined;
      const rexHere = !door && !ahead && enabled() ? (await options.rex?.appAttachedNow()) === true : undefined;
      // T3 Code's `t3` and its server, read from files: shown where Rex's row is, for the same reason (a Send from either window starts in T3 Code here).
      const t3Here = !door && !ahead && enabled() ? await t3.here() : undefined;
      const orcaHere = await orcaAsked;
      return json({ launch: settingsState(rexHere, rexHere === false && options.rex?.shared?.() === true, t3Here, orcaHere) });
    }
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await options.readBody(req);
    if (checkServerSession(body, options.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (match[1] === "settings") {
      if (match[2]) return null;
      if ("enabled" in body) {
        // Settings → Agents' "Start agents from New message": written either way (an explicit true outlives a change
        // of default), and read live, so New message offers or drops its New session rows without a restart.
        if (typeof body.enabled !== "boolean") throw new InboxError("validation_error", "enabled: a boolean.", { field: "enabled" });
        // Only this key: saveConfig merges `inboxLaunch` key by key under its lock, so a change made at once elsewhere stays.
        saveConfig({ inboxLaunch: { enabled: body.enabled } });
        if (config().enabled !== body.enabled) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed.");
        return json({ launch: settingsState() });
      }
      if (!enabled()) return json({ error: "Launch is off.", code: "launch_off" }, 404);
      if ("scratch_dir" in body) {
        // Settings → Agents' "Scratch folders": a full path (`~/` is the person's home); empty or null is the default.
        const raw = body.scratch_dir;
        if (raw !== null && typeof raw !== "string") throw new InboxError("validation_error", "scratch_dir: a folder path, or null.", { field: "scratch_dir" });
        const typed = (raw ?? "").trim();
        // Windows also takes `~\scratch`, and refuses any drive's root, not only the current one.
        const homeRelative = typed.startsWith("~/") || (options.platform === "win32" && typed.startsWith("~\\"));
        const path = typed === "~" ? options.homeDir : homeRelative ? join(options.homeDir, typed.slice(2)) : typed;
        const root = path && (resolve(path) === resolve("/") || (options.platform === "win32" && /^[A-Za-z]:[\\/]*$/.test(path)));
        if (path && (!isAbsolute(path) || root)) throw new InboxError("validation_error", "Give a full path, such as ~/scratch.", { field: "scratch_dir" });
        const repository = path ? repositoryHolding(path) : null;
        if (repository) {
          throw new InboxError("validation_error", `That folder is inside the git repository ${options.displayFolder(repository)}. Pick one outside any repository.`, { field: "scratch_dir" });
        }
        // Undefined drops the key (the default) when config.json is written.
        saveConfig({ inboxLaunch: { scratchDir: path ? resolve(path) : undefined } as { scratchDir?: string } });
        if (config().scratchDir !== (path ? resolve(path) : null)) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed.");
        return json({ launch: settingsState() });
      }
      if ("start_in" in body) {
        // Settings → Agents' "Start new agents in": new starts only; one already started stays where it runs.
        if (body.start_in !== "inbox" && body.start_in !== "rex" && body.start_in !== "t3" && body.start_in !== "orca" && body.start_in !== "boat") throw new InboxError("validation_error", 'start_in: "inbox", "rex", "t3", "orca" or "boat".', { field: "start_in" });
        // boat while it is linked here (or it is the setting already, so it can be turned back).
        if (body.start_in === "boat" && startInSet() !== "boat" && !(options.boat && options.boatLinked?.() === true)) throw boatNotLinked(null);
        saveConfig({ inboxLaunch: { startIn: body.start_in === "inbox" ? undefined : body.start_in } as { startIn?: "rex" | "t3" | "orca" | "boat" } });
        if (config().startIn !== body.start_in) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed.");
        return json({ launch: settingsState() });
      }
      if ("settings_file" in body) {
        // Checked now so a typo is said here rather than at the next start.
        const raw = body.settings_file;
        if (raw !== null && typeof raw !== "string") throw new InboxError("validation_error", "settings_file: a file path, or null.", { field: "settings_file" });
        const typed = (raw ?? "").trim();
        if (typed && !(typed === "~" || typed.startsWith("~/") || isAbsolute(typed))) throw new InboxError("validation_error", "Give a full path, such as ~/.claude/gateway.json.", { field: "settings_file" });
        if (typed) {
          const path = claudeSettingsFilePath(typed, options.homeDir);
          const read = readClaudeSettingsFile(path, options.displayFolder(path));
          if (!read.ok) throw new InboxError("validation_error", read.text.replace(/ Fix it in Settings → Agents, or clear it there\.$/, ""), { field: "settings_file" });
        }
        saveConfig({ inboxLaunch: { settingsFile: typed || undefined } as { settingsFile?: string } });
        if (config().settingsFile !== (typed || null)) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed.");
        return json({ launch: settingsState() });
      }
      if (typeof body.full_permissions !== "boolean") throw new InboxError("validation_error", "full_permissions: a boolean.", { field: "full_permissions" });
      // The person's press in a window, here or on a linked computer (its coordinator card): an agent's bare call never turns it on.
      if (door ? !door.window : !isWindowRequest(req, body, options.serverSession)) return json(door ? INBOX_MACHINE_WINDOW_ONLY_BODY : INBOX_FULL_WINDOW_ONLY_BODY, 403);
      saveConfig({ inboxLaunch: { fullPermissions: body.full_permissions } });
      if (config().fullPermissions !== body.full_permissions) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed.");
      return json({ launch: settingsState() });
    }
    const { root, host } = launchById(match[1]!);
    const launch = root.launch!;
    // From another machine: only what a person pressed in a window there (its Inbox checked; this door trusts its token),
    // or a command's Stop, Try again or Delete there, which carries who ran it (`by`; that Inbox's forward, `commandSendsNow`).
    const byCommand = commandByOf(body);
    if (door && !door.window && !(byCommand && (match[2] === "stop" || match[2] === "retry" || match[2] === "delete"))) return json(INBOX_MACHINE_WINDOW_ONLY_BODY, 403);
    switch (match[2]) {
      case "stop":
        // An agent T3 Code runs: the Inbox can't stop it, and saying "stopped" would be false. Said in words an older
        // linked window (which still offers Stop) shows as it is.
        // Orca's chat the same (its code is T3's: an app runs it), in Orca's words.
        if (isAppOwned(launch)) throw new InboxError("launch_in_t3", inboxLaunchInOrca(launch) ? INBOX_RUN_IN_ORCA_STOP : INBOX_RUN_IN_T3_STOP);
        // A command's Stop is never the person's: recorded and shown as by command, here and on a linked computer.
        return json({ run: await stopLaunch(root, host, byCommand ? "command" : "person", launch.stop_failed) });
      case "open": {
        // In Rex its tab is the way in: Terminal would run a second copy (or a command that fails).
        if (inboxLaunchInRex(launch)) throw new InboxError("launch_in_rex", INBOX_RUN_IN_REX_OPEN);
        // In T3 Code its thread is the way in.
        if (isAppOwned(launch)) throw new InboxError("launch_in_t3", inboxLaunchInOrca(launch) ? INBOX_RUN_IN_ORCA_OPEN : INBOX_RUN_IN_T3_OPEN);
        const e = await environment();
        // Asked first: `terminal` may hand a session over, and a refused Open must change nothing.
        if (launch.boat) throw new InboxError("open_unavailable", "It runs on your boat machine; there is no session of it on this computer to open.");
        const away = !!door || via === "tailnet";
        // From another computer or a phone: a press in a window, and only `claude attach` to a session that runs here now.
        // Any other command starts an agent or takes a session from the Inbox, so it stays this computer's.
        if (away) {
          if (!door && !isWindowRequest(req, body, options.serverSession)) return json(INBOX_OPEN_WINDOW_ONLY_BODY, 403);
          if (launch.agent !== "claude-code" || !launch.session_ref) return json({ error: "Only from this computer.", code: "owner_only" }, 403);
        }
        if (!terminalWindowArgv("", options.platform, e.which)) throw new InboxError("open_unavailable", options.platform === "darwin" ? "osascript is not on PATH; copy the command instead." : "Open in Terminal is for macOS and Windows; copy the command instead.");
        if (away) {
          const session = inboxLaunchedSession(root);
          const stoppedAt = memoOf(launch).stoppedAt;
          const runs = !!session && (await host.runsNow?.(launch.session_ref!, session).catch(() => false));
          // The list took a moment: the launch is looked at again, with nothing awaited between here and the window.
          const latest = latestLaunches().get(root.thread_id);
          const same = latest?.launch?.id === launch.id && latest.launch.session_ref === launch.session_ref && inboxLaunchedSession(latest) === session && !latest.launch.deleted_at;
          if (!runs || !same || stopping.has(launch.id) || deleting.has(launch.id) || memoOf(launch).stoppedAt !== stoppedAt) throw new InboxError("open_unavailable", "Its session isn't running, so there is no window to open.");
        }
        // A start or restart the agent refused for trust: the host's command where trust is accepted.
        const untrusted = !away && (!!launch.error || respawnUntrustedOf(memoOf(launch)));
        const memo = memoOf(launch);
        const held = memo.heldReply;
        memo.openReply = root.to ? (personPending(root.to.session).at(-1)?.id ?? null) : null;
        const command = host.terminal(launch, untrusted);
        const result = await e.run(terminalWindowArgv(command, options.platform, e.which)!, { timeoutMs: 15_000 });
        if (result.exitCode !== 0) {
          host.terminalFailed?.(launch, command);
          // Nothing runs it there: what waited goes on here, unless the person pressed Stop meanwhile (it clears `openReply`).
          const back = !!memo.openReply;
          if (back) memo.heldReply = held;
          memo.openReply = null;
          if (back) options.lookAgain?.();
        }
        if (result.exitCode !== 0) throw new InboxError("open_unavailable", `Terminal did not open: ${(result.stderr || result.stdout).trim().slice(0, 200)}`);
        return json({ ok: true, command });
      }
      case "delete": {
        // A Delete under way (a double click): the same answer, once it is done.
        const under = deleting.get(launch.id);
        if (under) return json(await under);
        // Deleted already (a second Delete, from a stale window): nothing more. Its folder path may be another launch's now.
        if (launch.deleted_at) return json({ ok: true });
        // Not the person's press (a command's, a bare call, another computer's without a window): only an agent that has
        // ended goes. One at work or waiting is refused, whatever the caller read before.
        if (byCommand || (door ? !door.window : !isWindowRequest(req, body, options.serverSession))) {
          const run = runOfRoot(root)?.state ?? null;
          if (!run || !ENDED_RUNS.has(run)) throw new InboxError("not_ended", "That agent has not ended: only an ended agent's record is deleted this way. Nothing changed.");
        }
        return json(await deleteLaunch(root, host));
      }
      case "retry":
        return json({ run: await retryLaunch(root, host) });
      case "trust": {
        if (!door?.window && !isWindowRequest(req, body, options.serverSession)) return json(INBOX_WINDOW_ONLY_BODY, 403);
        // A click under way (a double click): the same answer, once it is done.
        const under = trusting.get(launch.id);
        if (under) return json(await under);
        const done = (async (): Promise<Record<string, unknown>> => {
          const runNow = () => ({ run: runOfRoot(store.message(root.id)!) });
          // Nothing refused now (a second click, a stale window): the line as it stands, never a second start.
          if (!refusedForTrust(root)) return runNow();
          if (!isFolder(launch.folder)) throw new InboxError("folder_missing", `${options.displayFolder(launch.folder)} isn't there any more.`);
          const offer = trustOfferOf(trustHostOf(launch, host), launch);
          // The person agreed to the line they read: a folder that changed since gets a new read, and a new click.
          const { warning } = offer.read();
          if ((body.warning ?? null) !== warning) throw new InboxError("trust_warning_changed", `This folder changed, so nothing was saved. ${warning ?? "It no longer has anything to warn about."} Click Trust folder again if that's fine.`);
          await saveTrust(offer);
          // The write can wait on the agent's own lock: a Delete may have come through meanwhile.
          const current = store.message(root.id)!;
          if (refusedForTrust(current)) {
            await refuseIfRexHeld(current.launch!);
            tryAgain(current, host);
          }
          return runNow();
        })();
        trusting.set(launch.id, done);
        try {
          return json(await done);
        } finally {
          trusting.delete(launch.id);
        }
      }
    }
    return null;
  };

  /**
   * The folders of `to.launch.also`, checked as the folder a start runs in is: there, not on a drive that doesn't
   * answer, never home or above it. No trust is asked: only their files are opened, nothing of theirs runs or loads.
   */
  const alsoFolders = async (also: readonly InboxLaunchAlso[]): Promise<{ folder: string; project: boolean }[]> => {
    const found: { folder: string; project: boolean }[] = [];
    for (const one of also) {
      const project = "project_id" in one ? store.project(one.project_id) : null;
      if ("project_id" in one && !project) throw new InboxError("project_not_found", `No project ${one.project_id}.`);
      const typed = project ? project.root : (one as { folder: string }).folder;
      const read = await resolveFolderAnywhere(typed);
      if (!read.ok) throw new InboxError("folder_unavailable", `${read.slow} isn't responding. Nothing was sent.`, { field: "to.launch.also" });
      const at = read.value;
      // A project is one already, wherever it is (a hidden folder too): only whether it is still there.
      if (project) {
        if (!isFolder(project.root)) throw new InboxError("folder_missing", `${options.displayFolder(project.root)} isn't there any more. Untick it. Nothing was sent.`, { field: "to.launch.also" });
        found.push({ folder: project.root, project: true });
        continue;
      }
      if (!at.ok) throw new InboxError("validation_error", folderRefusalMessage(at.refused), { field: "to.launch.also" });
      if (at.state !== "folder" || !at.real) throw new InboxError("folder_missing", `${at.shown} isn't there. Pick another folder. Nothing was sent.`, { field: "to.launch.also" });
      if (!at.start) throw new InboxError("validation_error", noStartMessage(isHomeItself(options.homeDir, at.real) ? "~" : at.shown), { field: "to.launch.also" });
      found.push({ folder: at.real, project: false });
    }
    return found;
  };

  /** A press that needs an offer, on a folder that has none now: nothing is saved. */
  const trustOfferOf = (host: LaunchHost, target: { folder: string; scratch: boolean }): LaunchTrustOffer => {
    const offer = host.trustOffer?.(target);
    if (!offer) throw new InboxError("trust_failed", `${host.name} can't trust this folder from here.`);
    return offer;
  };
  const saveTrust = async (offer: LaunchTrustOffer, allowed?: () => boolean): Promise<void> => {
    try {
      await offer.accept(allowed);
    } catch (error) {
      throw new InboxError("trust_failed", error instanceof Error ? error.message : String(error));
    }
  };

  /**
   * The trust a Send has to save, from the reading it was pressed on: the offer compared, so what is saved is what
   * was compared. A folder that changed since the reading saves and sends nothing (`trust_warning_changed`: the window
   * reads it again and opens the details). A folder trusted since has nothing to save. Reads the folder's files now, so
   * a scratch root is read before anything is made.
   */
  const pressedTrust = (host: LaunchHost, folder: string, reading: InboxLaunchTrust | undefined): LaunchTrustOffer | null => {
    if (!reading || host.trusts(folder)) return null;
    const offer = trustOfferOf(host, { folder, scratch: false });
    const { facts } = offer.read();
    const same = offer.folder === reading.folder && facts.length === reading.facts.length && facts.every((fact, i) => fact === reading.facts[i]);
    if (!same) throw new InboxError("trust_warning_changed", "This folder changed. Nothing was trusted or sent.");
    return offer;
  };

  /** The start or restart waiting on Try again was refused for trust, and nothing is under way. */
  const refusedForTrust = (root: InboxMessage): boolean => {
    const launch = root.launch;
    if (!launch || launch.deleted_at || starting.has(launch.id) || respawning.has(launch.id)) return false;
    return runOfRoot(root)?.untrusted === true;
  };

  /**
   * A start on boat this computer's last Inbox quit during: copying a project there can take minutes, and an update
   * restarts the Inbox. Nothing ran there yet, so it starts again by itself, on the machine it has. One that is a day
   * old, or whose thread was archived or given to another agent, is left as it is: nobody expects it any more. So is a
   * routine's later run (`launchedRoots` has none): its next one comes.
   */
  const resumeCutOnBoat = (): void => {
    if (!options.boat || options.boatLinked?.() !== true) return;
    for (const root of store.launchedRoots()) {
      const launch = root.launch!;
      const began = Date.parse(launch.started_at);
      if (!launch.boat || launch.session_ref || launch.error || launch.deleted_at || launch.stopped_by_person_at || launch.stopped_by_coordinator_at || deleting.has(launch.id)) continue;
      // A reply, or a coordinator's switch, may have started it: its thread was archived, or has another agent by now.
      if (store.message(root.thread_id)?.resolved_at || threadLaunch(root.thread_id)?.id !== root.id) continue;
      if (began >= bootAt || now() - began > BOAT_CUT_RESUMES_MS || (launch.clone && launch.clone.state !== "done") || starting.has(launch.id)) continue;
      const host = hostOf(launch);
      if (!host) continue;
      startLog(launch.id, "The Inbox closed during this start: it starts again");
      void run(root, host, false);
    }
  };

  /**
   * Turns this computer's last Inbox closed (or died) during, on agents it runs over its own stdio (ACP: Antigravity,
   * Vibe, Muse Code, Grok Build): each session is started again at once and goes on, as a reply would start it ("Starting … again").
   * Not one the person or a coordinator stopped, a deleted one, or one whose thread has another agent by now.
   */
  const resumeCutTurns = (): void => {
    if (closed) return;
    // A routine's run is not picked up: its record is dropped, so none stays behind.
    for (const run of store.scheduledRunLaunches()) if (hostOf(run.launch!)?.turnCut) clearAcpTurn(launchDir(run.launch!.id));
    for (const root of store.launchedRoots()) {
      const launch = root.launch!;
      const host = hostOf(launch);
      if (!host?.turnCut) continue;
      // Every record is read once, at this start: one skipped now is never picked up by a later start.
      const skip =
        !launch.session_ref || !root.to || launch.error || launch.deleted_at || launch.stopped_by_person_at || launch.stopped_by_coordinator_at || launch.boat || isAppOwned(launch) || inboxLaunchInRex(launch) ||
        threadLaunch(root.thread_id)?.id !== root.id || starting.has(launch.id) || respawning.has(launch.id);
      if (skip) clearAcpTurn(launchDir(launch.id));
      if (skip || !host.turnCut(launch)) continue;
      startLog(launch.id, "The Inbox closed during a turn: it starts again and goes on");
      respawn(root, host, root.id);
    }
  };

  /** Try again (the run line's, and a coordinator's `restart` of a failed start): the line it leaves. */
  const retryLaunch = async (root: InboxMessage, host: LaunchHost): Promise<InboxRun | null> => {
    const launch = root.launch!;
    if (starting.has(launch.id) || respawning.has(launch.id) || trusting.has(launch.id)) throw new InboxError("validation_error", "It is starting already.");
    // A clone that failed or was cancelled (or cut off by a restart): clone again, then start.
    if (launch.clone && (launch.clone.state === "failed" || launch.clone.state === "cancelled" || (launch.clone.state === "cloning" && !clones.has(launch.id)))) {
      cloneAgain(root, host);
      return runOfRoot(store.message(root.id)!);
    }
    if (!isFolder(launch.folder)) throw new InboxError("folder_missing", `${options.displayFolder(launch.folder)} isn't there any more.`);
    // A limit retry goes to the same live session. It does not start a second process in Rex.
    const pause = launch.limit_pause;
    if (pause && pause.phase !== "cancelled") {
      const live = liveOf(host, root, memoOf(launch));
      if ((live ? !live.busy : launch.boat) && pause.phase === "waiting" && !personPending(pause.session).some(m => supersedesWait(root, m))) limits.retry(root);
      const waits = launch.boat && !live && store.message(root.id)?.launch?.limit_pause?.phase === "sending" ? personPending(pause.session).at(-1) : undefined;
      if (waits) respawn(root, host, waits.id);
      return runOfRoot(store.message(root.id)!);
    }
    // In Rex: never a second process on the session (a tab still runs it, or may: this Inbox just started).
    await refuseIfRexHeld(launch);
    if (starting.has(launch.id) || respawning.has(launch.id)) throw new InboxError("validation_error", "It is starting already.");
    // A saved reply's Resume a move or a take-back dropped meanwhile: nothing to try again.
    if (store.message(root.id)?.launch?.id !== launch.id) return null;
    tryAgain(root, host);
    return runOfRoot(store.message(root.id)!);
  };

  /** Try again, for a launch that failed. */
  const tryAgain = (root: InboxMessage, host: LaunchHost): void => {
    const launch = root.launch!;
    const memo = memoOf(launch);
    // A turn that ended in an error: the person's message it was for goes to the session once more. A turn that was
    // for nothing Try again may send (its line offers none; an older window's press): nothing is sent.
    if (launch.limit_pause && launch.limit_pause.phase !== "cancelled") return;
    if (!launch.error && memo.turnError && runOfRoot(root)?.turn_error) {
      if (memo.turnError.item !== null) sendAgain(root, memo);
      return;
    }
    // A reply's respawn that did not take: respawn once more (the session exists; a new start would make a second).
    if (!launch.error && launch.session_ref && root.to && respawnFailedOf(memo)) {
      respawn(root, host, memo.respawn!.for);
      return;
    }
    if (!launch.error) {
      // Started but never connected (or cut off by an Inbox restart): respawn the session it made, or start anew without one.
      if (runOfRoot(root)?.state !== "failed") throw new InboxError("validation_error", "That launch did not fail.");
      // T3 Code runs the thread it made: nothing here starts it again, and the line stays as it reads (an older window
      // still offers Try again; it is told why, and nothing changes).
      if (isAppOwned(launch) && launch.session_ref) throw new InboxError("launch_in_t3", inboxLaunchInOrca(launch) ? INBOX_RUN_IN_ORCA_AGAIN : INBOX_RUN_IN_T3_AGAIN);
      // Reading the line just began taking the thread its agent wrote from (`settleWritten`): that is the start.
      if (starting.has(launch.id)) return;
      if (launch.session_ref && root.to && !root.to.session.startsWith("launch:")) respawn(root, host, memo.respawn?.for ?? root.id);
      // No session was made: a first start, not "again".
      else void run(root, host, false);
      return;
    }
    // The start never ran (untrusted, failed): Try again is its first real start, never "Starting … again".
    void run(store.settleLaunch(root.id, { error: null }), host, false);
  };

  /** The person's messages that went in as one turn with `newest` (`delivery.together`) go to the session again, oldest first; one that went alone, alone. */
  const sendTurnAgain = (newest: string, session: string): void => {
    const count = store.message(newest)?.delivery?.together ?? 1;
    const took = store
      .threadMessageIds(store.message(newest)?.thread_id ?? newest)
      .filter((id) => id === newest || (count > 1 && store.message(id)?.delivery?.session === session && store.message(id)?.delivery?.together === count));
    for (const id of took.slice(0, took.indexOf(newest) + 1).slice(-count)) store.sendAgain(id, session);
  };

  /**
   * Try again on a turn that ended in an error: the person's message that turn was for (`turnError.item`), or, from a
   * host that can't tell (Claude Code), their latest message the session took, goes to it again (`store.sendAgain`),
   * unless something of theirs still waits for it (that goes in anyway). The error's entry stands for nothing after
   * this: the line goes until the session's next turn ends.
   */
  const sendAgain = (root: InboxMessage, memo: Memo): void => {
    const session = inboxLaunchedSession(root)!;
    const item = memo.turnError?.item;
    if (personPending(session).length === 0 && item) sendTurnAgain(item, session);
    else if (personPending(session).length === 0) {
      const last = store
        .threadMessageIds(root.thread_id)
        .map((id) => store.message(id))
        // The person's own words: never the note that the session's questions moved.
        .filter((m): m is InboxMessage => !!m && isPersonAuthor(m.author) && !m.moved_note && !m.ship_note && m.delivery?.session === session)
        .at(-1);
      if (!last) throw new InboxError("validation_error", "That launch did not fail.");
      sendTurnAgain(last.id, session);
    }
    memo.turnErrorTried = memo.turnError?.key ?? null;
    memo.turnError = null;
    // The message goes in again: its turn's end is read from the next sweep on, as at any turn's start.
    memo.turnErrorRead = null;
    // "Starting <agent> again…" until its turn begins.
    memo.busySeen = false;
    memo.startedAt = now();
    memo.again = true;
    log(`Inbox launch ${root.launch!.id}: Try again sent the message to ${session} again`);
    options.onChange();
  };

  const realOrSelf = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };

  const isFolder = (path: string) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  };

  /**
   * Whether a project's folder is there, for the folder menu. A project on a network drive is looked at off this
   * process, in the background: the menu has the last answer (there, until one comes), and `slow` while the drive
   * doesn't answer. Any other folder is looked at here, as always (a drive that isn't plugged in is simply not there).
   */
  const networkSeen = new Map<string, { at: number; exists: boolean; slow: boolean; reading: boolean }>();
  const NETWORK_LOOK_MS = 10_000;
  /** `root` is on a network drive (one that may not answer: never read in process). */
  const onNetworkDrive = (root: string, mounted: readonly { path: string; network?: true }[]) => mounted.some((d) => d.network && (root === d.path || root.startsWith(`${d.path}/`)));
  const projectThere = (root: string, mounted: readonly { path: string; network?: true }[]): { exists: boolean; slow?: true } => {
    const drive = mounted.find((d) => d.network && (root === d.path || root.startsWith(`${d.path}/`)));
    if (!drive) return { exists: isFolder(root) };
    const seen = networkSeen.get(root) ?? { at: 0, exists: true, slow: false, reading: false };
    if (!seen.reading && now() - seen.at > NETWORK_LOOK_MS) {
      seen.reading = true;
      networkSeen.set(root, seen);
      void reader.resolve(root).then(
        (read) => {
          const next = { at: now(), reading: false, slow: !read.ok, exists: read.ok ? read.value.ok && read.value.exists : seen.exists };
          networkSeen.set(root, next);
          if (next.slow !== seen.slow || next.exists !== seen.exists) options.onChange();
        },
        () => networkSeen.set(root, { ...seen, at: now(), reading: false }),
      );
    }
    return { exists: seen.exists, ...(seen.slow ? { slow: true as const } : {}) };
  };

  const api = {
    enabled,
    settingsState,
    /** The login shell read ahead (`warmLogin`), at most once: a no-op once read or while launch is off. */
    warm(): void {
      warmLogin();
    },
    /** The last login shell's PATH folders (empty until it was read, and on Windows): the installer's extra PATH on Update now. */
    loginPath: (): string[] => [...loginPath],
    /** The plain env launch finds and asks its agents in (the Inbox's PATH, the last login PATH, the install folders): Settings → Agents asks Claude Code's version there. */
    environment,
    /** The home folder the folder opener reads `~/…` from. */
    home: options.homeDir,
    /**
     * A folder picked in the folder opener outside compose (Reviews' "On this computer" +, "Another folder…"): its real
     * path when the opener offers to start in it, by the opener's own rules (`resolveHomeFolder`, read off the process
     * outside home); null while launch is off, or for a folder it refuses, can't open, isn't there or never starts in.
     */
    async pickedFolder(typed: string): Promise<string | null> {
      if (!enabled()) return null;
      const read = await resolveFolderAnywhere(typed);
      if (!read.ok || !read.value.ok) return null;
      const folder = read.value;
      return folder.exists && folder.start && folder.real ? folder.real : null;
    },
    route,
    sweep,
    limitCount,
    supersedesWait,
    observeLimits: limits.observe,
    settled,
    stop: () => {
      closed = true;
      if (goneAgain) clearTimeout(goneAgain);
      unsubscribe();
      for (const host of hostList) host.close?.();
    },

    /**
     * A launched session's permission hook (`POST /api/inbox/launch/:id/permission`), after the
     * caller's connection guard: null for any other path. Answered with the switch off too: it governs new starts only.
     * The launch's host answers; an id no thread has goes to the host that takes such calls, which refuses its key.
     */
    async permissionRoute(req: Request, path: string): Promise<Response | null> {
      const match = /^\/api\/inbox\/launch\/(lch_[0-9A-HJKMNP-TV-Z]{26})\/permission$/.exec(path);
      if (!match) return null;
      const root = roots().find((m) => m.launch!.id === match[1]);
      const host = root ? hostOf(root.launch!) : hostList.find((h) => stateOf(h).permissions.handle);
      const permissions = host ? stateOf(host).permissions : null;
      if (!permissions?.handle) throw new InboxError("launch_not_found", `No launch ${match[1]}.`);
      return permissions.handle(req, match[1]!);
    },

    /**
     * A launched Claude Code session's Stop hook (`POST /api/inbox/launch/:id/waiting`, behind the same guard): the
     * background work its turn left running, the whole list. Checked by the launch's own key alone: no thread is looked up.
     */
    async waitingRoute(req: Request, path: string): Promise<Response | null> {
      const launchId = /^\/api\/inbox\/launch\/(lch_[0-9A-HJKMNP-TV-Z]{26})\/waiting$/.exec(path)?.[1];
      if (!launchId || req.method !== "POST") return null;
      const body = (await req.json().catch(() => null)) as { key?: unknown; jobs?: unknown; at?: unknown } | null;
      if (!hostList.some((host) => stateOf(host).permissions.keyMatches?.(launchId, body?.key))) {
        return Response.json({ error: "Not this launch's key.", code: "wrong_key" }, { status: 403 });
      }
      const jobs = (Array.isArray(body!.jobs) ? body!.jobs : []) as ({ id?: unknown; what?: unknown } | null)[];
      waitingJobs.replace(launchId, jobs.flatMap((job) => (typeof job?.id === "string" ? [{ id: job.id, what: job.what }] : [])), typeof body!.at === "number" ? body!.at : undefined);
      return Response.json({ ok: true });
    },

    /**
     * The Claude Code mod asks, before it answers a removal-check prompt itself (`POST /api/inbox/launch/:id/skip-rm-prompts`,
     * behind the same guard): is this session the Inbox's launch, and is the person's skip-rm-prompts switch on in its
     * record? Checked by the launch's own key; the answer is the launch's record (`skip_rm_prompts`), never the session's
     * env, which a repo's settings or an .envrc can set, nor the launch's settings file, which the session can write.
     */
    async skipRmPromptsRoute(req: Request, path: string): Promise<Response | null> {
      const launchId = /^\/api\/inbox\/launch\/(lch_[0-9A-HJKMNP-TV-Z]{26})\/skip-rm-prompts$/.exec(path)?.[1];
      if (!launchId || req.method !== "POST") return null;
      const body = (await req.json().catch(() => null)) as { key?: unknown; session?: unknown } | null;
      const host = hostList.find((h) => stateOf(h).permissions.keyMatches?.(launchId, body?.key));
      if (!host) return Response.json({ error: "Not this launch's key.", code: "wrong_key" }, { status: 403 });
      const root = roots().find((m) => m.launch!.id === launchId && !m.launch!.deleted_at);
      const own = !!root && typeof body?.session === "string" && body.session === inboxLaunchedSession(root);
      return Response.json({ skip_rm_prompts: own && root.launch!.full_permissions === true && root.launch!.skip_rm_prompts === true });
    },

    /**
     * Compose's `to.launch`, when launch is on: `{ agent, project_id }` or `{ agent, scratch: true }`; null for any other
     * `to`, and for any `to.launch` while the switch is off (compose refuses it with `launch_off` in its own words, which
     * know whether a linked machine asked).
     */
    target(to: unknown): InboxLaunchTarget | null {
      if (!to || typeof to !== "object" || !("launch" in to)) return null;
      if (!enabled()) return null;
      const value = (to as { launch: unknown }).launch as Record<string, unknown> | null;
      const host = value && typeof value === "object" && typeof value.agent === "string" ? offeredHost(value.agent) : null;
      if (host && value!.scratch === true && value!.project_id === undefined) return { agent: host.agent, scratch: true, ...trustOfTarget(value!), ...choiceOfTarget(value!), ...alsoOfTarget(value!), ...startOfTarget(value!) };
      // "Another folder on <machine>…": a folder under home that is not a project yet (`~/…`).
      // `create: true` (Create a folder): its last folder may not be there yet; the Send makes it.
      if (host && typeof value!.folder === "string" && value!.project_id === undefined && value!.scratch === undefined) {
        // `clone` (Clone from a git URL): `{ url, branch? }`, the URL checked again here; the folder is where it goes.
        const clone = value!.clone as { url?: unknown; branch?: unknown } | undefined;
        if (clone !== undefined) {
          const repo = clone && typeof clone === "object" && typeof clone.url === "string" ? parseInboxGitUrl(clone.url) : null;
          if (!repo || repo.kind !== "repo" || (clone.branch !== undefined && (typeof clone.branch !== "string" || clone.branch.startsWith("-") || !/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(clone.branch)))) {
            throw new InboxError("validation_error", "to.launch.clone: { url: an https or ssh git URL, branch? }.", { field: "to.launch.clone" });
          }
          return { agent: host.agent, folder: value!.folder, clone: { url: clone.url as string, ...(typeof clone.branch === "string" ? { branch: clone.branch } : {}) }, ...trustOfTarget(value!), ...choiceOfTarget(value!), ...alsoOfTarget(value!), ...startOfTarget(value!) };
        }
        return { agent: host.agent, folder: value!.folder, ...(value!.create === true ? { create: true as const } : {}), ...trustOfTarget(value!), ...choiceOfTarget(value!), ...alsoOfTarget(value!), ...startOfTarget(value!) };
      }
      if (!host || typeof value!.project_id !== "string") {
        const agent = offeredHosts().map((h) => `"${h.agent}"`).join(" | ");
        throw new InboxError("validation_error", `to.launch: { agent: ${agent}, project_id }, { agent: ${agent}, folder } or { agent: ${agent}, scratch: true }.`, { field: "to.launch" });
      }
      return { agent: host.agent, project_id: value!.project_id, ...trustOfTarget(value!), ...choiceOfTarget(value!), ...alsoOfTarget(value!), ...startOfTarget(value!) };
    },

    /**
     * The saved line's Resume's own target (inbox-resume-saved.ts; never from a request's `to`): the ended `session`
     * resumed as itself in `project_id`, with its own model and agent (no choice, no trust press). Null while the switch
     * is off. Refused, in the agent's name, where it can't be done: an agent that doesn't resume a session it never
     * started, or no process list here (`adoptsHere`).
     */
    async resumeTarget(agent: string, project_id: string, session: string): Promise<InboxLaunchTarget | null> {
      if (!enabled()) return null;
      const host = offeredHost(agent);
      if (!host) throw new InboxError("agent_unavailable", `${inboxHostName(agent)} can't be started here. Nothing was sent.`);
      if (!host.adopts?.(session) || !(await listingHere())) throw new InboxError("validation_error", `${resumeRefusedText(host)} Nothing was sent.`);
      return { agent: host.agent, project_id, resume: session };
    },

    /** A project's folder for a start this engine does not run itself (Claude cloud): there, and the trust pressed on it as it is now. */
    async projectFolder(agent: InboxLaunchAgent, value: Record<string, unknown>): Promise<{ project: InboxProject; trust: LaunchTrustOffer | null }> {
      const host = offeredHost(agent);
      if (!host) throw new InboxError("agent_unavailable", `${inboxHostName(agent)} can't be started here. Nothing was sent.`);
      const project = store.project(String(value.project_id));
      if (!project) throw new InboxError("project_not_found", `No project ${String(value.project_id)}.`);
      const there = outsideHome(options.homeDir, project.root) ? await reader.resolve(project.root) : null;
      const waits = there && !there.ok ? there.slow : await askFolders([project.root]);
      if (waits) throw new InboxError("folder_unavailable", `${waits} isn't responding. Nothing was sent.`, { field: "to.launch" });
      if (!isFolder(project.root)) throw new InboxError("folder_missing", `${options.displayFolder(project.root)} isn't there any more. Pick another project. Nothing was sent.`, { field: "to.launch" });
      return { project, trust: pressedTrust(host, project.root, trustOfTarget(value).trust) };
    },

    /**
     * Check before anything is written: the folder is there, the agent can start, and a press of Trust and start was
     * made on the folder as it is now (`trust`: the Send has a trust to save, with `acceptTrust`, once every check
     * passed). A scratch launch makes its folder last (after those checks), named from the thread's name (`name`,
     * else the subject of `body`), and `resolveProject` makes it a project as usual; `abandon` removes it when the
     * thread is then not written.
     */
    async prepare(
      target: InboxLaunchTarget,
      // `ownBranch`: a coordinator's; on boat it works on a branch of its own. `startAt`: the branch or commit that starts from.
      input: { name: string | null; body: string; resolveProject: (path: string) => Promise<InboxProject>; from?: InboxLaunchFrom | null; background?: boolean; keepLastChoice?: boolean; inOrca?: boolean; ownBranch?: boolean; startAt?: string; notOnBoat?: boolean },
    ): Promise<{ project: InboxProject; to: { host: string; session: string }; launch: InboxLaunchRecord; trust: LaunchTrustOffer | null }> {
      const host = offeredHost(target.agent);
      // A reply that starts a new session in place of an Orca chat's: in Orca, whatever "Start new agents in" says.
      const inOrca = input.inOrca === true && !!host && Object.hasOwn(INBOX_ORCA_AGENTS, host.agent) && input.background !== true && !("resume" in target && target.resume);
      if (!host) throw new InboxError("agent_unavailable", `${target.agent} can't be started here. Nothing was sent.`);
      // New message's "Starts in" for this message, else the setting. A pair that can't work is refused, never moved.
      checkStartInPair(target.start_in, host);
      const startIn = target.start_in ?? startInSet();
      // On boat (inbox-launch-boat.ts): this message's choice, or the setting for an agent boat runs. Only a new session:
      // a saved session's Resume, an Orca chat's reply and a routine's run start here as before. Nothing of the agent's
      // own is needed on this computer: it runs on its machine, so its install and sign-in here are never asked about.
      const boatLinked = !!options.boat && options.boatLinked?.() === true;
      const boatAsked = target.start_in === "boat";
      // A coordinator's own agent (the owner, 2026-12-20): it waits on this computer's Inbox, so boat only adds sleeps and wakes.
      if (boatAsked && input.notOnBoat) throw new InboxError("validation_error", "A coordinator runs on a computer, not on boat. Its workers can still start on boat.", { field: "to.launch.start_in" });
      if (boatAsked && !boatLinked) throw boatNotLinked(input.from ? (options.machineName?.() ?? null) : null);
      const boatFits = !input.notOnBoat && !("resume" in target && target.resume) && !inOrca && (boatAsked || input.background !== true);
      let onBoat = boatFits && startsOnBoat(target.start_in, startInSet(), host.agent, boatLinked);
      // A place picked in that runtime ("Starts in"'s list): only for a project. The runtime is asked whether it has it
      // below, once the project's drive answered, before anything is written.
      const placed = target.place ? ("project_id" in target && !target.resume ? store.project(target.project_id) : null) : null;
      if (target.place && !placed) throw new InboxError("validation_error", "to.launch.place: only for a project's folder.", { field: "to.launch.place" });
      const placeRecord = startPlaceRecord(target.place);
      // A folder (not a project yet): by the folder listing's rules; it becomes a project below. Outside home it is
      // read off this process first: a drive that doesn't answer is said, and nothing more of it is touched.
      const read = "folder" in target ? await resolveFolderAnywhere(target.folder) : null;
      if (read && !read.ok) throw new InboxError("folder_unavailable", `${read.slow} isn't responding. Nothing was sent.`, { field: "to.launch" });
      const typed = read?.ok ? read.value : null;
      if (typed && !typed.ok) throw new InboxError("validation_error", folderRefusalMessage(typed.refused), { field: "to.launch" });
      // Home itself, a folder above it, `/` and a drives folder are listed, never started in: an agent there reaches
      // every folder under it, hidden ones too.
      if (typed?.ok && typed.state === "folder" && !typed.start) {
        throw new InboxError("validation_error", noStartMessage(typed.real && isHomeItself(options.homeDir, typed.real) ? "~" : typed.shown), { field: "to.launch" });
      }
      // Clone from a git URL: the folder named is where the clone goes. The same repo there already is started in as it
      // is (C9); a name taken by anything else since the pick moves to the next free one, and the line says so (E11).
      const cloneOf = "folder" in target && target.clone ? (parseInboxGitUrl(target.clone.url) as import("@plannotator/core/inbox-git-url").InboxGitRepo) : null;
      let cloneRenamedFrom: string | null = null;
      let cloneFolder = "folder" in target ? target.folder : null;
      if (cloneOf && typed?.ok && typed.state !== "missing") {
        const key = `${cloneOf.host}/${cloneOf.slug}`.toLowerCase();
        if (!(typed.state === "folder" && typed.real && originKeyOf(typed.real) === key)) {
          const segments = typed.shown.split("/");
          const parentShown = shownParent(typed.shown);
          const parent = resolveFolder(parentShown);
          const free = parent.ok && parent.real ? cloneTarget({ into: parent.real, repo: segments[segments.length - 1]!, key, exists: existsSync, originOf: originKeyOf }) : null;
          if (!free) throw new InboxError("folder_unavailable", `${typed.shown} is taken. Pick another folder. Nothing was sent.`, { field: "to.launch" });
          cloneRenamedFrom = typed.shown;
          cloneFolder = tildeOf(realOrSelf(options.homeDir), free.path);
        }
      }
      const cloneTyped = cloneOf && cloneFolder !== null && cloneRenamedFrom ? resolveFolder(cloneFolder) : null;
      if (cloneTyped && !cloneTyped.ok) throw new InboxError("validation_error", folderRefusalMessage(cloneTyped.refused), { field: "to.launch" });
      const pathTyped = (cloneTyped ?? typed) as Extract<NonNullable<typeof typed>, { ok: true }> | null;
      const cloning = !!cloneOf && pathTyped?.ok === true && pathTyped.state !== "folder";
      // Create a folder (`create`), or a clone's folder: a path whose last folder isn't there is checked now and made last, after every check.
      const creating =
        pathTyped?.ok && pathTyped.state !== "folder" && "folder" in target && (target.create === true || cloning) ? checkNewHomeFolder(options.homeDir, cloneFolder ?? target.folder, places) : null;
      if (creating && !creating.ok) throw new InboxError(creating.code, creating.message, { field: "to.launch" });
      if (pathTyped?.ok && pathTyped.state === "locked") throw new InboxError("folder_unavailable", `Can't open ${pathTyped.shown}: no permission. Nothing was sent.`, { field: "to.launch" });
      if (pathTyped && !creating && (!pathTyped.exists || !pathTyped.real)) throw new InboxError("folder_missing", `${pathTyped.shown} isn't there. Pick another folder. Nothing was sent.`, { field: "to.launch" });
      const toMake = creating?.ok && creating.real === null ? creating : null;
      let folderTarget = pathTyped?.ok && pathTyped.real ? pathTyped.real : null;
      const chosen = "project_id" in target ? store.project(target.project_id) : folderTarget ? (store.listProjects().find((p) => p.root === folderTarget) ?? null) : null;
      if ("project_id" in target && !chosen) throw new InboxError("project_not_found", `No project ${target.project_id}.`);
      // A project on another drive is looked at off this process: a drive that doesn't answer is said, never waited on.
      if (chosen && outsideHome(options.homeDir, chosen.root)) {
        const there = await reader.resolve(chosen.root);
        if (!there.ok) throw new InboxError("folder_unavailable", `${there.slow} isn't responding. Nothing was sent.`, { field: "to.launch" });
      }
      const waits = await askFolders([chosen?.root]);
      if (waits) throw new InboxError("folder_unavailable", `${waits} isn't responding. Nothing was sent.`, { field: "to.launch" });
      if (chosen && !isFolder(chosen.root)) {
        throw new InboxError("folder_missing", `${options.displayFolder(chosen.root)} isn't there any more. Pick another project. Nothing was sent.`, { field: "to.launch" });
      }
      // New coordinator's other ticked projects: each there now, read as the one it starts in is; one gone refuses the Send.
      const also = await alsoFolders(target.also ?? []);
      // The pick, asked of its runtime now (never a list the window showed earlier): refused if it's gone.
      if (target.place && placed) await startPlaces.check(target.place, { key: placed.id, folder: placed.root, name: placed.name });
      // In the folder it will start in, with that folder's own settings (a project can turn Claude Code's plugin on or
      // off for itself). A scratch folder or one still to be made has none: the machine's own setup.
      const startsIn = chosen ? chosen.root : toMake ? null : folderTarget;
      // The login shell first when no read ever finished (a routine's run, a start nothing warmed): the check reads where
      // the agent's files are and how it signs in (CLAUDE_CONFIG_DIR, a token exported there) from it, as the start will.
      if (shell === null) await readLogin();
      const ok = onBoat ? null : startsIn ? await availableIn(host, [startsIn]) : await available(host, true);
      if (ok) {
        stateOf(host).lastAvailable = ok;
        keepOfferAnswer(host, ok, !startsIn);
      }
      // Can't start here, nothing was asked for this message, and boat runs it: there, as New message shows it ("Starts in").
      if (ok && !ok.ok && target.start_in === undefined && boatFits && boatLinked && startInTakes("boat", host)) onBoat = true;
      else if (ok && !ok.ok) {
        // An Inbox started over SSH reads "signed out" for any start, a routine's included: the SSH cause, said wherever
        // the thread is read, so with this machine's name when it has one. Sent from another machine: that name, as
        // that machine's start row does.
        const overSsh = ok.code === "signed_out" && options.startedOverSsh === true;
        const machine = input.from || overSsh ? (options.machineName?.() ?? null) : null;
        if ((machine || overSsh) && ok.code) {
          const words = inboxLaunchNotReadyWords({ agent: host.name, code: ok.code, machine, overSsh });
          throw new InboxError("agent_unavailable", `${words.line}.${words.fix ? ` ${words.fix}` : ""} Nothing was sent.`, {
            not_ready: ok.code,
            ...(overSsh ? { over_ssh: true } : {}),
            ...(words.command ? { command: words.command } : {}),
          });
        }
        throw new InboxError("agent_unavailable", `${host.name} can't be started here: ${ok.reason}. Nothing was sent.`);
      }
      // Lists not read yet (a slow CLI) check the tokens only: a slow CLI never refuses the start.
      const lists = host.choices ? launchChoicesReadable(await withinLaunchWait(host.choices())) : null;
      if (target.choice && !host.choices) throw new InboxError("validation_error", `${host.name} takes no model or effort from the Inbox. Nothing was sent.`, { field: "to.launch.model" });
      if (target.choice?.effort && lists && !lists.efforts.includes(target.choice.effort)) {
        const message =
          lists.efforts.length === 0
            ? `${host.name} has no ${lists.effort_word.toLowerCase()} level to set from the Inbox. Nothing was sent.`
            : `${host.name} takes ${lists.effort_word.toLowerCase()} ${lists.efforts.join(", ")}. Nothing was sent.`;
        throw new InboxError("validation_error", message, { field: "to.launch.effort" });
      }
      const modelEfforts = target.choice?.model ? lists?.model_efforts?.[target.choice.model] : undefined;
      if (target.choice?.effort && modelEfforts && !modelEfforts.includes(target.choice.effort)) {
        throw new InboxError("validation_error", `${target.choice.model} takes ${lists!.effort_word.toLowerCase()} ${modelEfforts.join(", ")}. Nothing was sent.`, { field: "to.launch.effort" });
      }
      // OpenCode's own agent (build, plan, …): one it lists, and only for an agent CLI that lists them.
      const primaryAgent = target.choice?.primary_agent;
      if (primaryAgent && lists && !lists.primary_agents) throw new InboxError("validation_error", `${host.name} takes no agent from the Inbox. Nothing was sent.`, { field: "to.launch.primary_agent" });
      if (primaryAgent && lists?.primary_agents && !lists.primary_agents.includes(primaryAgent)) {
        throw new InboxError("validation_error", `${host.name} has no agent ${primaryAgent}: ${lists.primary_agents.join(", ") || "none listed"}. Nothing was sent.`, { field: "to.launch.primary_agent" });
      }
      const model = target.choice?.model;
      const effort = target.choice?.effort;
      const id = inboxId("lch");
      // How it starts, fixed for this launch (the host's `startOf`: for Claude Code the switch, the person's own
      // setup with this folder's settings, and the last finished shell read, however old; the start reads the
      // shell again for its own env). Send waits on the shell only to finish a read already under way (the
      // composer's read ahead, or another launch's start), or when no read ever finished (`warm` reads one at
      // Inbox start).
      if (reading || shell === null) await readLogin();
      // After the shell read (it says where the agent's own files are), and before a scratch folder is made. A folder
      // still to be made has nothing in it to trust or read: plain Send.
      // On boat the agent works in its machine's own copy of the folder (its host trusts that copy): nothing here to trust.
      // Where a coordinator's agent on boat starts: settled now, so the answer can say it.
      const ownFolder = onBoat && input.ownBranch && !toMake ? (chosen?.root ?? folderTarget) : null;
      const boat_from = ownFolder && (input.startAt === undefined || BOAT_FROM_NAME.test(input.startAt)) ? await boatFrom(ownFolder, input.startAt ?? null) : null;
      if (input.startAt !== undefined && !boat_from) {
        throw new InboxError("validation_error", onBoat ? `from: no branch or commit ${input.startAt.slice(0, 80)} in this repository or on its origin. Nothing was started.` : "from: only for an agent on boat, which works on a branch of its own. Start it with --in boat, or say in its words what to check out. Nothing was started.", { field: "from" });
      }
      const trust = toMake || onBoat ? null : pressedTrust(host, chosen ? chosen.root : (folderTarget ?? scratchRoot()), target.trust);
      // Create a folder: made now, after every check (one level, never its parents).
      let createdFolder: { real: string; made: boolean; inode: string } | null = null;
      if (toMake) {
        try {
          createdFolder = makeHomeFolder(toMake.parent, toMake.name);
        } catch {
          throw new InboxError("folder_unavailable", `Can't make ${toMake.shown}. Nothing was sent.`, { field: "to.launch" });
        }
        // A clone goes only into a folder this Send made: one made there since the checks (a second Send of the same
        // URL, from another window) is that clone's, and two gits never share a folder.
        if (cloneOf && !createdFolder.made) throw new InboxError("folder_unavailable", `${toMake.shown} was just made by another start. Pick the folder again. Nothing was sent.`, { field: "to.launch" });
        folderTarget = createdFolder.real;
      }
      const made = chosen || folderTarget ? null : makeScratch(input.name?.trim() || derivePersonThreadSubject(input.body));
      const folder = made ? made.folder : chosen ? chosen.root : folderTarget!;
      let project: InboxProject;
      try {
        project = chosen ?? (await input.resolveProject(folder));
        // "Add a folder…": each becomes a project as the folder it starts in does, so the coordinator can look after it.
        for (const one of also) if (!one.project) await input.resolveProject(one.folder);
      } catch (error) {
        if (made) rmSync(folder, { recursive: true, force: true });
        if (createdFolder?.made) removeMadeFolder(createdFolder.real, createdFolder.inode);
        throw error;
      }
      const start = host.startOf(folder);
      const launch: InboxLaunchRecord = {
        id,
        agent: host.agent,
        session_ref: null,
        folder,
        ...(target.also ? { also_folders: [...new Set(also.map((one) => one.folder))].filter((one) => one !== folder) } : {}),
        scratch: !!made,
        ...(made ? { scratch_inode: made.inode } : {}),
        // Create a folder: the Send made it (the failed line says it stays; a thread never written removes it again).
        ...(createdFolder?.made ? { made_folder: true as const, made_inode: createdFolder.inode } : {}),
        // Clone from a git URL: cloned into the folder just made, before the agent starts.
        ...(cloneOf && createdFolder
          ? {
              clone: {
                url: cloneOf.url,
                host: cloneOf.host,
                slug: cloneOf.slug,
                ...("folder" in target && target.clone?.branch ? { branch: target.clone.branch } : {}),
                state: "cloning" as const,
                ...(cloneRenamedFrom ? { renamed_from: cloneRenamedFrom } : {}),
              },
            }
          : {}),
        started_at: new Date(now()).toISOString(),
        ...(start.full ? { full_permissions: true } : {}),
        ...(start.ownMode ? { own_mode: true } : {}),
        ...(start.bypass ? { bypass_available: true } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(primaryAgent ? { primary_agent: primaryAgent } : {}),
        ...("resume" in target && target.resume ? { adopted_session: target.resume } : {}),
        ...(input.from ? { from: { machine: input.from.machine, name: input.from.name } } : {}),
        // Its process runs on a boat machine; the thread and every record stay here. Kept by every restart of this launch.
        ...(onBoat ? { boat: true as const, ...(input.ownBranch ? { boat_branch: boatBranch(input.name, id), ...(boat_from ? { boat_from } : {}) } : {}) } : {}),
        // Start new agents in Rex (or this message's "Starts in"): asked for now, decided at the start (Rex may not be here then), wherever the Send
        // came from (this computer's window, a phone, the tailnet, a linked machine). A routine's run (`background`)
        // always runs in the background: no new tab per run.
        ...(startIn === "rex" && host.rexCommand && input.background !== true && !inOrca && !onBoat ? { rex: placeRecord.rex } : {}),
        // Start new agents in T3 Code: the same, for an agent T3 Code runs (Claude Code, Codex, OpenCode, Pi). Never the
        // saved line's Resume: T3 Code takes no session it did not make, so the agent's own host resumes it.
        ...(startIn === "t3" && Object.hasOwn(INBOX_T3_DRIVERS, host.agent) && input.background !== true && !("resume" in target && target.resume) && !inOrca && !onBoat ? { t3: placeRecord.t3 } : {}),
        // Start new agents in Orca: the same, for an agent Orca runs as a chat for the Inbox (Claude Code). Also a
        // reply in place of an Orca chat whose chat is gone (`inOrca`): it starts as a new chat in Orca, never outside.
        ...((startIn === "orca" && Object.hasOwn(INBOX_ORCA_AGENTS, host.agent) && input.background !== true && !("resume" in target && target.resume) && !onBoat) || inOrca ? { orca: inOrca ? {} : placeRecord.orca } : {}),
      };
      // Default sent while the lists were being read or could not be read (no menu to pick from): the saved pick stays.
      const picked = !!(target.choice?.model || target.choice?.effort || target.choice?.primary_agent);
      // A resume picks nothing: the menu's saved pick stays.
      if (host.choices && input.keepLastChoice !== true && !launch.adopted_session && (lists || picked)) {
        try {
          writeLastLaunchChoice(options.dataDir, host.agent, target.choice ?? {});
        } catch {
          // Only where the menu starts: never worth failing a Send.
        }
      }
      // C1c: the next clone on this machine goes where this one went.
      if (launch.clone) {
        try {
          writeLastCloneFolder(options.dataDir, dirname(folder));
        } catch {
          // Only a default: the next clone offers the projects' folder instead.
        }
      }
      return { project, to: { host: host.agent, session: `launch:${id}` }, launch, trust };
    },

    /** "Add a folder…" on a coordinator's setup page: the folder's real path, refused as a Send's `also` is; `create` makes it first, as a Send does. */
    async folderToOpen(folder: string, create = false): Promise<string> {
      try {
        if (create) {
          const checked = checkNewHomeFolder(options.homeDir, folder, places);
          if (!checked.ok) throw new InboxError(checked.code, checked.message);
          return checked.real ?? makeHomeFolder(checked.parent, checked.name).real;
        }
        return (await alsoFolders([{ folder }]))[0]!.folder;
      } catch (error) {
        if (!(error instanceof InboxError)) throw error;
        throw new InboxError(error.code, error.message.replace(/ Nothing was sent\.$/, ""), { field: "add_folder" });
      }
    },

    /**
     * The folders a thread's own launch opens (`threadLaunch`: after a switch, its agent's now; its own folder first),
     * the sessions that are its agent, and whether that agent is given the others (`also`: it has some on record):
     * `LAUNCH_ALSO_AGENTS`, not one T3 Code or Orca runs. Null with no launch (a session the person started).
     */
    openFolders(threadId: string): { folders: string[]; also: boolean; sessions: string[]; given: boolean } | null {
      const message = threadLaunch(threadId);
      const launch = message?.launch;
      if (!message || !launch || launch.deleted_at) return null;
      const sessions = [message.to?.session, launch.session, inboxHandoffOwner(message)?.session].filter((one): one is string => !!one);
      return { also: !!launch.also_folders, sessions, folders: [launch.folder, ...(launch.also_folders ?? [])], given: LAUNCH_ALSO_AGENTS.has(launch.agent) && !inboxLaunchInT3(launch) && !inboxLaunchInOrca(launch) };
    },

    /** The folders the thread's last launch with others beside its own had, whoever is its agent now: what was picked of each project. */
    lastFolders(threadId: string): string[] {
      const launch = launchesOf(threadId).filter((m) => m.launch!.also_folders).at(-1)?.launch;
      return launch ? [launch.folder, ...launch.also_folders!] : [];
    },

    /**
     * A coordinator's projects changed: the folders its chat's agent opens besides its own, from its next start on, and
     * those of an agent a switch is still starting. True when its agent's changed.
     */
    setAlsoFolders(threadId: string, folders: readonly string[]): boolean {
      const set = (message: InboxMessage | null | undefined): boolean => {
        const launch = message?.launch;
        if (!message || !launch || launch.deleted_at) return false;
        const also = [...new Set(folders)].filter((folder) => folder !== launch.folder);
        // None before and none now: an ordinary launch stays as it is.
        if (JSON.stringify(also) === JSON.stringify(launch.also_folders ?? [])) return false;
        store.settleLaunch(message.id, { also_folders: also });
        return true;
      };
      const own = threadLaunch(threadId);
      const starting = store.coordinatorSwitchWaiting(threadId);
      if (starting && starting.id !== own?.id) set(starting);
      return set(own);
    },

    /**
     * Trust and start: saves `prepare`'s `trust`, after every check and before the thread is written, so `trust_failed`
     * sends nothing. `allowed`: the checks that can go stale during the host's lock wait, asked again once it holds it.
     */
    acceptTrust: saveTrust,

    /**
     * The thread was not written after `prepare` (a failed write, or a replay that landed meanwhile): the scratch
     * folder it made goes, and the project made for it while no thread is in it.
     */
    abandon(launch: InboxLaunchRecord, project: InboxProject): void {
      // Create a folder: the folder this Send made goes again while it is the same one and still empty.
      if (launch.made_folder && launch.made_inode) {
        removeMadeFolder(launch.folder, launch.made_inode);
        if (project.root === launch.folder && store.project(project.id) && store.listRows({ projectId: project.id }).length === 0) store.deleteProject(project.id);
        return;
      }
      if (!launch.scratch) return;
      if (scratchIntact(launch.folder, launch.scratch_inode)) rmSync(launch.folder, { recursive: true, force: true });
      if (project.root === launch.folder && store.project(project.id) && store.listRows({ projectId: project.id }).length === 0) store.deleteProject(project.id);
    },

    /**
     * The saved line's Resume pressed again (inbox-resume-saved.ts): after a start that failed, start once more; while one
     * is under way, nothing (a second press never starts a second process). True when a start is under way now.
     */
    resumeAgain(root: InboxMessage): boolean {
      const launch = root.launch!;
      const host = hostOf(launch);
      if (!host || launch.session_ref) return false;
      if (starting.has(launch.id)) return true;
      if (!launch.error) return false;
      // The start never ran (as `tryAgain`'s): its first real start, never "Starting … again".
      void run(store.settleLaunch(root.id, { error: null }), host, false);
      return true;
    },

    /** The thread is written: start the agent in the background. */
    begin(root: InboxMessage): void {
      const host = hostOf(root.launch!);
      if (!host) return;
      if (root.launch!.clone?.state === "cloning") void cloneThenRun(root, host);
      else void run(root, host, false);
    },

    /**
     * `GET /api/inbox/sessions`'s `launch` block: the agents To offers, the projects the folder menu lists.
     * `owner`: the owner's window asks, so each agent says which folders it would Trust and start. That read is
     * cheap (the host's cached `trusts`); only `owner.pick`, the folder picked in To, has its files read (Trust and
     * start's facts, and OpenCode's project config for its default's name). Null (another site, the device door): none.
     * `fresh`: every agent checked now (an automatic start acts on the answer), never a kept one.
     */
    async composeBlock(owner: { pick: { agent: string; project: string } | null } | null = null, read: { fresh?: boolean } = {}): Promise<InboxComposeLaunch | undefined> {
      if (!enabled()) return undefined;
      // New message is open: the first time, the login shell read ahead of a Send.
      warmLogin();
      const root = scratchRoot();
      const recency = new Map<string, string>();
      for (const row of store.listRows()) if ((recency.get(row.project.id) ?? "") < row.last_at) recency.set(row.project.id, row.last_at);
      // A scratch folder Delete removed is not offered again (it would only be listed struck through).
      const removed = new Set(roots().filter((root) => root.launch!.scratch && root.launch!.deleted_at).map((root) => root.launch!.folder));
      // The drives mounted now: the folder menu's drive rows, and how a project on a network drive is looked at.
      const mounted = options.platform === "win32" ? [] : await drives.list();
      // A cloud agent's own place holds its threads and is no folder to start in.
      const cloudPlaces = join(realPathOf(inboxDir(options.dataDir)), INBOX_CLOUD_PLACES_DIR);
      const projects = store
        .listProjects()
        .filter((p) => !p.root.startsWith(`${cloudPlaces}${sep}`))
        .map((p) => ({ id: p.id, name: p.name, root: p.root, ...projectThere(p.root, mounted) }))
        .filter((p) => p.exists || !removed.has(p.root))
        .sort((a, b) => (recency.get(b.id) ?? "").localeCompare(recency.get(a.id) ?? "") || a.name.localeCompare(b.name));
      /** The folders `host` does not trust and could from here, by project id (`INBOX_SCRATCH_PICK`: the scratch root). */
      const untrustedOf = (host: LaunchHost, pick: { agent: string; project: string } | null) => {
        const untrusted: Record<string, InboxLaunchUntrusted> = {};
        const look = (id: string, folder: string) => {
          if (host.trusts(folder)) return;
          const offer = host.trustOffer?.({ folder, scratch: false });
          if (!offer) return;
          if (pick?.agent !== host.agent || pick.project !== id) untrusted[id] = { folder: offer.folder };
          else {
            const { facts, warns } = offer.read();
            untrusted[id] = { folder: offer.folder, facts, warns };
          }
        };
        for (const project of projects) if (project.exists) look(project.id, project.root);
        look(INBOX_SCRATCH_PICK, root);
        return untrusted;
      };
      // The saved line's Resume only where a session is known not to run elsewhere (a process list here).
      const named = offeredHosts();
      // Each agent's kept answer and `ps`'s (re-checked in the background, `OFFER_RECHECK_MS`): only a first answer is waited on.
      const [answers, listed] = await Promise.all([Promise.all(named.map((host) => offerAnswer(host, read.fresh === true))), named.some((h) => h.adopts) ? listing.first(undefined, false) : false]);
      const adoptable = listed === true;
      // boat linked here: Claude Code and Codex start on its machines also when they aren't installed or signed in here.
      const boatHere = !!options.boat && options.boatLinked?.() === true;
      const boatOnly = (host: AgentHost, i: number) => boatHere && !answers[i]!.ok && startInTakes("boat", host);
      const offered = await Promise.all(
        named.map(async (host, i) => {
          const ok = answers[i]!;
          // Only on boat: offered with nothing of this computer's (no lists, no trust: it starts in its machine's copy).
          if (boatOnly(host, i)) return [{ agent: host.agent, name: host.name, scratch_trusted: true }];
          // `scratch_trusted`: whether it starts in the scratch root without a trust prompt (the trust-once row).
          if (!ok.ok) return [];
          // Its default model is named for the folder picked in To, for the owner's own window only (`owner.pick`, as
          // Trust and start's facts): a project here (in home, there, not on a network drive, whose config files are
          // read as data) or the scratch pick (the home folder: the scratch folder is not made yet). Any other folder,
          // another site's page, the device door, or none picked: no default, so no name that may be wrong.
          const namedHere = owner?.pick?.agent === host.agent ? owner.pick.project : null;
          const namedProject =
            namedHere && namedHere !== INBOX_SCRATCH_PICK
              ? projects.find((p) => p.id === namedHere && p.exists && !p.slow && !onNetworkDrive(p.root, mounted) && !outsideHome(options.homeDir, p.root))
              : null;
          const defaultIn = namedHere === INBOX_SCRATCH_PICK ? null : namedProject ? namedProject.root : undefined;
          // A list still being read past the wait, or one that could not be read: compose has Default and says so
          // (OpenCode), with no last pick (Default stays picked).
          const lists = host.choices ? await withinLaunchWait(host.choices(defaultIn === undefined ? {} : { defaultIn }), undefined, host.choicesWhileReading ?? null) : null;
          const last = launchChoicesReadable(lists) ? readLastLaunchChoice(options.dataDir, host.agent) : null;
          const choices = lists
            ? { ...lists, ...(lists.default_model && namedHere ? { default_for: namedHere } : {}), ...(last && (last.model || last.effort || last.primary_agent) ? { last } : {}) }
            : null;
          return [{ agent: host.agent, name: host.name, scratch_trusted: host.trusts(root), ...(owner ? { untrusted: untrustedOf(host, owner.pick) } : {}), ...(choices ? { choices } : {}), ...(host.adopts && adoptable ? { adopts: true as const } : {}) }];
        }),
      );
      const lastStarted = store.launchedRoots().findLast((m) => m.author.kind === "person" && !m.scheduled_run && !m.launch!.adopted_session)?.launch?.agent;
      // Why the others can't start now, for a linked machine's window to say with this machine's name (remote launch).
      const notReady = named.flatMap((host, i) => {
        const last = answers[i];
        if (!last || last.ok || boatOnly(host, i)) return [];
        const code = last.code ?? "unknown";
        // Too old for the plugin that carries its messages: New message offers it and holds Start, with these facts.
        const held = last.held ? { held: { ...last.held, plannotator: options.version ?? "dev" } } : {};
        return [{ agent: host.agent, name: host.name, code, ...(code === "signed_out" && options.startedOverSsh ? { over_ssh: true as const } : {}), ...held }];
      });
      return {
        agents: offered.flat(),
        ...(lastStarted ? { last_agent: lastStarted } : {}),
        projects,
        scratch: { root },
        clone: { into: defaultCloneInto() },
        ...(notReady.length > 0 ? { not_ready: notReady } : {}),
        drives: mounted.map((d) => ({ path: d.path, name: d.name, ...(d.network ? { network: true as const } : {}), ...(d.shortcut === false ? { shortcut: false as const } : {}) })),
        ...(options.platform === "darwin" ? { finder: true as const } : {}),
        // New message's "Starts in": the setting, and where each agent can start. Nothing is run or opened to know it:
        // Rex's last read as it stands (no read is started; null when none has come back since the Inbox started),
        // T3 Code's and Orca's commands found.
        // boat while it is linked here (a file read, never boat itself), for the agents it runs.
        start_in: composeStartIn(
          startInSet(),
          named,
          { rex: options.rex?.attachedKnown ? options.rex.attachedKnown() : false, t3: (await t3.here()).installed, orca: (await orca.available()).ok },
          boatHere ? { only: named.filter(boatOnly).map((host) => host.agent) } : null,
        ),
      };
    },

    /**
     * The thread route's `run`. Null (no line) for an agent with no host here. `owner`: the machine's owner reads it, so
     * a line refused for trust carries the host's offer.
     *
     * Opening a thread never waits on the agent's CLI (#4207: Claude Code's `agents --json --all` can use its whole
     * 15 s): a read that is due starts in the background and the line is drawn from the host's last answer. When the
     * read lands, `onChange` and the delivery watch (its run-line signature) send `event: deliveries`, and the window
     * reads the open launched thread again. Only a host with no last answer to draw from (not read yet, or read before
     * an answer settled) is waited on, and at most `RUN_FIRST_READ_WAIT_MS`.
     */
    async runOf(threadId: string, owner: boolean = false): Promise<InboxRun | null | undefined> {
      const root = store.message(threadId)?.thread_id === threadId ? threadLaunch(threadId) : undefined;
      if (!root?.launch) return undefined;
      const host = hostOf(root.launch);
      if (!host) return null;
      const state = stateOf(host);
      // No last answer to draw from: none yet, or one from before an answer in the window settled (the line leaves such
      // a read out, so the session would read as working while its own dialog may wait in Terminal).
      const noLastAnswer = !state.view || state.permissions.readDue?.(state.view.at) === true;
      const reads: Promise<unknown>[] = [];
      if (state.lastAvailable === null) reads.push(available(host).then((value) => (state.lastAvailable ??= value)));
      if (hostStale(host) && needsHost(host, root)) reads.push(refreshHost(host));
      if (noLastAnswer && reads.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(reads), new Promise<void>((done) => (timer = setTimeout(done, RUN_FIRST_READ_WAIT_MS)))]);
        clearTimeout(timer);
      }
      const runLine = runOfRoot(store.message(root.id)!);
      // Trust that would cover home, or `/`: the how-to says to start in a project with its own repository.
      // The home folder is never trusted: the how-to says to start in a folder inside it. Home in a repository rooted
      // there carries both: this window reads the first, and a window from before it, which knows only the second, keeps
      // that sentence rather than "run it here".
      const line = !runLine?.untrusted
        ? runLine
        : {
            ...runLine,
            ...(trustHostOf(root.launch, host).trustCoversHome?.(root.launch) ? { trust_covers_home: true as const } : {}),
            ...(samePlace(root.launch.folder, options.homeDir) ? { home_folder: true as const } : {}),
          };
      const offer = owner && line?.untrusted ? trustHostOf(root.launch, host).trustOffer?.(root.launch) : null;
      return offer ? { ...line!, trust: { warning: offer.read().warning } } : line;
    },

    /**
     * The Codex wake's text for a person's item to `session` of `agent` (asked before `codex queue`): a launched
     * session's host takes it as a turn (`deliver`). A session no launch here owns goes the wake's own way (`queue`).
     * A session that is not running and is not being started again for a reply holds it: only the owner's new
     * reply starts it again (`maybeRespawn`, so a Stop holds across an Inbox restart too), and a deleted launch's
     * session never gets it.
     */
    async deliver(agent: string, session: string, text: string | LaunchTurnText, item?: string, how?: { now?: boolean; again?: string; queued?: (turn: string) => void }): Promise<LaunchDelivery> {
      if (!Object.hasOwn(hosts, agent)) return "queue";
      const host = hosts[agent]!;
      if (!host.deliver) return "queue";
      // A Codex thread an Orca chat runs (`orcaWrote`) is Orca's, not the background host's: the wake's own way.
      const ofSession = roots().filter((m) => m.launch!.agent === agent && m.to?.host === agent && m.to.session === session && m.launch!.session_ref && !inboxLaunchInOrca(m.launch!));
      const root = ofSession.find((m) => !m.launch!.deleted_at) ?? ofSession[0];
      if (!root) return "queue";
      const launch = root.launch!;
      if (launch.deleted_at || stopping.has(launch.id) || deleting.has(launch.id)) return "hold";
      if (launch.limit_pause?.phase === "waiting" && (!item || !supersedesWait(root, itemOf(item) ?? undefined))) return "hold";
      if (launch.limit_pause?.phase === "sending" && !launch.limit_pause.items.some(m => m.id === item)) return "hold";
      if (folderWaits.has(launch.id) || (!liveOf(host, root, memoOf(launch)) && !respawning.has(launch.id))) return "hold";
      const controller = new AbortController();
      const call = host.deliver(launch, text, controller.signal, item, how).catch((error: unknown): LaunchHostDelivery => ({ failed: error instanceof Error ? error.message : String(error) }));
      const one = { controller, done: call };
      const under = delivering.get(launch.id) ?? delivering.set(launch.id, new Set()).get(launch.id)!;
      under.add(one);
      let result: LaunchHostDelivery;
      try {
        result = await call;
      } finally {
        under.delete(one);
        if (under.size === 0) delivering.delete(launch.id);
      }
      if (typeof result === "object") startLog(launch.id, "failed" in result ? `deliver: ${result.failed}` : `deliver: may have gone, not sent again: ${result.uncertain}`);
      // Opened in Terminal meanwhile: what waited at that press stays for the person's next reply, as after a Stop.
      // Starting it here now would run a second agent on the session Terminal has. A reply written after it goes on here.
      if (result === "handoff") {
        const memo = memoOf(launch);
        if (memo.openReply) memo.heldReply = memo.openReply;
      }
      options.onChange();
      // One Send now was putting into the turn stays a failure, so that its mark goes.
      if (result === "handoff" && how?.now) return { failed: "opened in Terminal" };
      // Otherwise cut off by Open in Terminal or a Stop: held, never a failure tried again on its own clock. It goes with
      // what waits, in order, once the session starts again (`lookAgain`, `onStart`): a retry's wait would put it last.
      if (result === "handoff" || (!how?.now && controller.signal.aborted && typeof result === "object" && "failed" in result)) return "hold";
      return result;
    },

    /**
     * A Board card gets a turn of its own, so "Picked up" is that turn beginning: put into a running turn it would only
     * have been read, and a Stop could not take it back. It waits in the Inbox (`lookAgain` when the turn is over).
     */
    cardWaitsForTurn(agent: string, item: InboxMessage, session: string): boolean {
      return inboxCardStartTitle(item.body) !== null && hosts[agent]?.live(session)?.busy === true;
    },

    /** When a launched session was stopped (ms), while it stays stopped. */
    stoppedAt(session: string): number | null {
      const root = roots().find((m) => !m.launch!.deleted_at && inboxLaunchedSession(m) === session);
      return root && stoppedBy(root) ? memoOf(root.launch!).stoppedAt : null;
    },

    /** Whether Send now can put an item into the running turn of `agent`'s launched `session` (its host's `steerable`). */
    steerable(agent: string, session: string): boolean {
      return (Object.hasOwn(hosts, agent) && hosts[agent]!.steerable?.(session)) || false;
    },

    /**
     * Welcome uses the same checks as New message, without asking for models, folders or trust. A cold check runs
     * in the background so neither this computer's projects nor a linked computer's have to wait for the agent.
     */
    coordinatorWorkers(connected: ReadonlyMap<string, string>): CoordinatorWorkerOffers {
      if (!enabled()) return { launchOff: true, workers: [] };
      const workers: NonNullable<CoordinatorWorkerOffers["workers"]> = [];
      const boatHere = !!options.boat && options.boatOn?.() !== false && options.boatLinked?.() === true;
      let pending = false;
      for (const host of offeredHosts()) {
        if (host.agent === "conductor") continue; // Its own question, with boat.
        const last = stateOf(host).offer.peek();
        if (!last) {
          pending = true;
          continue;
        }
        const worker = { agent: host.agent, name: host.name };
        if (last.ok) workers.push(worker);
        else if (boatHere && startInTakes("boat", host)) workers.push({ ...worker, boatOnly: true });
        else {
          const code = last.missing ? "missing" : last.code ?? "unknown";
          if (code === "missing" && !connected.has(host.agent)) continue;
          workers.push({ ...worker, code, ...(code === "signed_out" && options.startedOverSsh ? { over_ssh: true } : {}) });
        }
      }
      for (const [agent, name] of connected) {
        if (!offeredHost(agent)) workers.push({ agent, name, notStartable: true });
      }
      const full = claude.settingsState();
      const on = full.full_permissions && !full.follows;
      const note = on && (full.bypass_off ? "bypass_off" : full.needs_consent ? "needs_consent" : null);
      return { workers, ...(pending ? { workersPending: true } : {}), asksFirst: !on, ...(note ? { fullNote: note } : {}) };
    },

    /** Whether `agent` can start here now (its host's own check, the 30 s answer New message uses); null for no such host, or one not offered. */
    availableFor(agent: string): Promise<LaunchAvailability> | null {
      const host = offeredHost(agent);
      return host ? available(host) : null;
    },

    /** Runs `agent`'s own usage read (its host's `usageRun`); null for no such host, one not offered, or one with no usage read. */
    usageRunFor(agent: string, hardLimitMs: number): Promise<AgentRunResult | "old" | null> | null {
      return offeredHost(agent)?.usageRun?.(hardLimitMs) ?? null;
    },

    /** Whether `agent` starts in `folder` without a trust prompt (a coordinator's `start` asks first); null for no such host, or one not offered. */
    trustsFolder(agent: string, folder: string): boolean | null {
      return offeredHost(agent)?.trusts(folder) ?? null;
    },

    /** Whether `trustsFolder` says what the person trusted: the agent keeps a list of its own. */
    keepsTrust(agent: string): boolean {
      return offeredHost(agent)?.keepsTrust === true;
    },

    /** Whether a new start may name `agent` now (its host's `offered()`, read each time): a coordinator's `start` asks. */
    offers(agent: string): boolean {
      return offeredHost(agent) !== null;
    },

    /**
     * Whether `place` can run `agent` (`startInTakes` of its offered host): a coordinator's `start` asks before it names
     * its own place. boat: also while boat isn't linked (the start then says so, and how to link it).
     */
    startsIn(place: InboxStartInPlace | "boat", agent: string): boolean {
      const host = place === "boat" ? (Object.hasOwn(hosts, agent) ? hosts[agent]! : null) : offeredHost(agent);
      return !!host && startInTakes(place, host);
    },

    /** When boat is off for a coordinator, retain its computer's default runtime if the agent can run there. */
    localStartIn(agent: string): InboxStartInPlace | "inbox" {
      const place = startInSet();
      const host = offeredHost(agent);
      return place !== "boat" && place !== "inbox" && host && startInTakes(place, host) ? place : "inbox";
    },

    /**
     * A thread, or a project with its threads, was deleted; asked at the Inbox's start too. An agent on boat whose thread
     * is gone, or that was deleted while boat could not be told, has a machine no one can reach any more: its work comes
     * back and it goes.
     */
    async threadsGone(): Promise<void> {
      resumeCutOnBoat();
      const root = join(store.dir, "launch");
      const standing = () => new Set(store.launchedRoots().flatMap(({ launch }) => (launch!.deleted_at ? [] : [launch!.id])));
      for (const host of ownHosts) for (const id of (await host.threadsGone?.(standing())) ?? []) rmSync(launchDir(id), { recursive: true, force: true });
      if (!context.boat) return;
      const ids = existsSync(root) ? readdirSync(root).filter((id) => existsSync(join(launchDir(id), "boat.json"))) : [];
      if (ids.length === 0) return;
      const kept = standing();
      for (const id of ids) if (kept.has(id)) context.boat.catchUp(id);
      await Promise.all(ids.filter((id) => !kept.has(id)).map((id) => removeLaunchDir(id)));
      if (!goneAgain) goneTries = 0;
    },

    /** A boat account was linked: what waited for one goes on. */
    async boatIsLinked(): Promise<void> {
      for (const host of hostList) host.takeUpAgain?.();
      await this.threadsGone();
    },

    /** The person linked a boat account just now: what failed there is tried at once. */
    boatLinkedNow(): void {
      startRetries.linked(roots().flatMap((root) => (root.launch?.boat && !root.launch.deleted_at ? [root.launch.id] : [])));
    },

    /** Whether boat is linked on this computer now and runs launches here (`boatLinked`). */
    boatLinked(): boolean {
      return !!options.boat && options.boatLinked?.() === true;
    },

    /** A folder a routine runs in, by a typed folder's rules (home, `/` and hidden folders refused): its real path. */
    async startFolder(typed: string): Promise<string> {
      const read = await resolveFolderAnywhere(typed);
      if (!read.ok) throw new InboxError("folder_unavailable", `${read.slow} isn't responding.`, { field: "folder" });
      const folder = read.value;
      if (!folder.ok) throw new InboxError("validation_error", folderRefusalMessage(folder.refused).replace(" Nothing was sent.", ""), { field: "folder" });
      if (folder.state === "folder" && !folder.start) throw new InboxError("validation_error", noStartMessage(folder.real && isHomeItself(options.homeDir, folder.real) ? "~" : folder.shown).replace(" Nothing was sent.", ""), { field: "folder" });
      if (folder.state !== "folder" || !folder.real) throw new InboxError("folder_missing", `${folder.shown} isn't there.`, { field: "folder" });
      return folder.real;
    },

    /** The session the agent a T3 Code or Orca start put in writes as, once it wrote in the thread (`t3LaunchWriterOf`); null for any other start. */
    appWriterOf(messageId: string): string | null {
      return this.appWriter(messageId)?.session ?? null;
    },
    /** The same with its host. */
    appWriter(messageId: string): { host: string; session: string } | null {
      const message = store.message(messageId);
      return message?.launch && !message.launch.deleted_at ? t3WriterOf(message) : null;
    },

    /** A scheduled run's line, from its divider's own launch (null: no line, or no host for its agent). */
    runOfMessage(messageId: string): InboxRun | null {
      const message = store.message(messageId);
      return message?.launch && !message.launch.deleted_at && hostOf(message.launch) ? runOfRoot(message) : null;
    },

    /** Why the session started for `root` never got its message (a start that failed or was removed), or null while it may. */
    notStarted(root: InboxMessage): string | null {
      const launch = root.launch;
      if (!launch || root.delivery) return null;
      if (launch.deleted_at) return "It was removed before it started.";
      if (launch.error) return launch.error.text.trim() || "It did not start.";
      return runOfRoot(root)?.state === "failed" ? "It did not start." : null;
    },

    /**
     * A session whose message is taken back, or goes to another. In this step: refused when its agent may have it, and
     * from then on it gets nothing (`deleted_at`). Answers what is left to do: its start called off, or it is stopped and removed.
     */
    callOff(messageId: string): () => Promise<void> {
      const root = store.message(messageId);
      const host = root?.launch && !root.launch.deleted_at ? hostOf(root.launch) : null;
      if (!root || !host) return async () => {};
      if (isAppOwned(root.launch!) || store.heldBy(root) || store.handover.holder(root)) throw new InboxError("agent_has_it", "The agent already has this message.");
      store.settleLaunch(root.id, { deleted_at: new Date(now()).toISOString() });
      return async () => void (await deleteLaunch(root, host));
    },

    /**
     * The agents a reply started, as it is taken back: from here on none gets a message (`ending_at`, saved), and each is
     * stopped, one still starting once it has started. `deleted_at` only once it ended. When one won't stop it throws,
     * and each has its line again: that one with Stop, an ended one with Try again. When the Inbox ends first, the next
     * one undoes it at its start. Answers how to undo it, for a take-back refused after all.
     */
    async callOffStarts(messageIds: readonly string[], its?: true): Promise<() => void> {
      const starts = messageIds.flatMap((id) => {
        const root = store.message(id);
        if (!root?.launch || root.launch.deleted_at) return [];
        const host = hostOf(root.launch);
        if (!host) throw new InboxError("cannot_take_back", "A new agent it started can't be stopped from here. Nothing was taken back.");
        return [{ id, launchId: root.launch.id, host }];
      });
      const at = new Date(now()).toISOString();
      for (const { id } of starts) store.settleLaunch(id, { ending_at: at });
      options.onChange();
      const hadIt = (error: unknown) => error instanceof InboxError && error.code === "agent_has_it";
      const ended = await Promise.allSettled(
        starts.map(async ({ id, launchId, host }) => {
          while (starting.has(launchId) && !clones.has(launchId) && !closed) await new Promise((r) => setTimeout(r, 20));
          if (closed) throw new Error("the Inbox closed first");
          const root = store.message(id)!;
          if (root.launch!.deleted_at) return;
          // Conductor's cloud is given the words with the start.
          if (store.heldBy(root, its)) throw new InboxError("agent_has_it", "The agent already has this message.");
          // Delete leaves one in Rex to Rex: here its tab is closed first.
          if (root.launch!.session_ref && inboxLaunchInRex(root.launch!)) await stopLaunch(root, host, "person", true);
          await deleteLaunch(root, host, true);
        }),
      );
      const failed = ended.find((one) => one.status === "rejected");
      const refused = () => new InboxError("cannot_take_back", "A new agent it started could not be stopped, so nothing was taken back. Try again.");
      // The next Inbox may have this folder already: nothing more is written.
      if (closed) throw refused();
      const restore = () => {
        starts.forEach(({ id }, i) => {
          const one = ended[i]!;
          if (one.status === "fulfilled") store.settleLaunch(id, { deleted_at: null, ended: true, error: { code: "failed", text: "Take back stopped it.", at } });
          else store.settleLaunch(id, { deleted_at: null, error: store.message(id)!.launch!.error ?? null, ...(hadIt(one.reason) ? {} : { stop_failed: true }) });
        });
        options.onChange();
      };
      if (failed) {
        log(`Inbox: a take-back's new agent was not ended: ${failed.reason instanceof Error ? failed.reason.message : String(failed.reason)}`);
        restore();
        throw hadIt(failed.reason) ? failed.reason : refused();
      }
      return restore;
    },

    /**
     * Remove on an agent that has no words yet: it is stopped, one still starting once it has started. It throws and
     * leaves it as it was when the agent has the words, or would not stop.
     */
    async removeStart(messageId: string): Promise<void> {
      const root = store.message(messageId);
      if (!root?.launch) return;
      if (isAppOwned(root.launch) || store.heldBy(root, true) || store.handover.holder(root)) throw new InboxError("agent_has_it", "The agent already has this message.");
      const { id } = root.launch;
      const under = removing.get(id);
      if (under) return under;
      const done = (async () => {
        try {
          await this.callOffStarts([messageId], true);
        } catch (cause) {
          if (cause instanceof InboxError && cause.code === "cannot_take_back") throw new InboxError("close_failed", "Its agent did not stop. Try again.");
          throw cause;
        }
      })().finally(() => removing.delete(id));
      removing.set(id, done);
      return done;
    },

    /** Stop a scheduled run's session (or the previous run's, idle, when the next one starts): the run line's own Stop. */
    async stopMessage(messageId: string): Promise<void> {
      const message = store.message(messageId);
      const host = message?.launch ? hostOf(message.launch) : null;
      if (!message?.launch || !host || message.launch.deleted_at || (!message.launch.session_ref && !message.launch.clone)) return;
      await stopLaunch(message, host);
    },

    /**
     * A coordinator's reach into a thread's launch (inbox-coordinator-stop.ts): the thread's newest launch, as its run
     * line reads it (`run` null: its agent is live and idle); the person's own Stop, read on the line as not theirs; and
     * their Try again. Null: no launch here. `session`: the newest launch of that session in the thread instead.
     */
    threadRun(threadId: string, session?: string): { run: InboxRun | null } | null {
      const root = session === undefined ? threadLaunch(threadId) : launchesOf(threadId).filter((m) => inboxLaunchedSession(m) === session).at(-1);
      return root?.launch && !root.launch.deleted_at && hostOf(root.launch) ? { run: runOfRoot(root) } : null;
    },
    /** The launches a person's message starts again (`maybeRespawn` above), not only the newest. */
    threadRuns(threadId: string): { run: InboxRun | null }[] {
      const run = store.scheduledRunOf(threadId);
      return [...launchesOf(threadId), ...(run ? [run] : [])].flatMap((root) => (root.launch && !root.launch.deleted_at && hostOf(root.launch) ? [{ run: runOfRoot(root) }] : []));
    },
    /**
     * The launch of the thread's root itself (the message whose id is the thread's): the one a coordinator started.
     * Never a later launch in the thread, such as a session the person started there with a reply: `taken_over` when
     * one is the thread's newest launch. `to`: the root's own session.
     */
    rootRun(threadId: string): { run: InboxRun | null; taken_over: boolean; to: { host: string; session: string } | null } | null {
      const root = rootLaunchOf(threadId);
      if (!root) return null;
      const to = root.to?.host && root.to.session && !root.to.session.startsWith("launch:") ? { host: root.to.host, session: root.to.session } : null;
      return { run: runOfRoot(root), taken_over: threadLaunch(threadId)?.id !== root.id, to };
    },
    async stopThread(threadId: string): Promise<InboxRun | null> {
      const root = rootLaunchOf(threadId);
      const host = root ? hostOf(root.launch!) : null;
      if (!root || !host) throw new InboxError("launch_not_found", "The Inbox did not start this thread's agent, so it cannot stop it.");
      // An app runs it (T3 Code, Orca): the Inbox cannot stop it, and saying "stopped" would be false.
      if (isAppOwned(root.launch!)) throw new InboxError("launch_in_t3", inboxLaunchInOrca(root.launch!) ? INBOX_RUN_IN_ORCA_STOP : INBOX_RUN_IN_T3_STOP);
      if (!root.launch!.session_ref && !root.launch!.clone && starting.has(root.launch!.id)) throw new InboxError("still_starting", "It is still starting; try again in a moment.");
      return stopLaunch(root, host, "coordinator");
    },
    /**
     * Every session the Inbox started (its newest launch, not deleted) and where: one pass over the launches, no run
     * read, for what each agent runs in (inbox-runs-in.ts) and for a coordinator's `close` (inbox-agent-close.ts).
     * `block`: its own Rex pane, when the Inbox had Rex make one; `ref`: its host's own id for it (`claude attach <ref>`).
     */
    launchedSessions(): Map<string, InboxLaunchedSession> {
      return new Map(sessionIndex().sessions);
    },
    /** O(1) membership check equivalent to `launchedSessions().has(session)` without copying the map. */
    hasLaunchedSession(session: string): boolean {
      return sessionIndex().sessions.has(session);
    },
    /** A finished session's Stop, as a coordinator's (`stopThread`): whichever launch runs it. The same session starts again on a reply. */
    async stopSession(session: string): Promise<InboxRun | null> {
      const root = roots().filter((m) => !m.launch!.deleted_at && inboxLaunchedSession(m) === session && hostOf(m.launch!)).at(-1);
      const host = root ? hostOf(root.launch!) : null;
      if (!root || !host || isAppOwned(root.launch!)) throw new InboxError("launch_not_found", "The Inbox did not start this agent, so it cannot stop it.");
      return stopLaunch(root, host, "coordinator", true);
    },
    /** Whether a turn of a session the Inbox started runs, as its host says now; null when it says nothing. */
    busyOf(session: string): boolean | null {
      const root = roots().filter((m) => !m.launch!.deleted_at && inboxLaunchedSession(m) === session).at(-1);
      return (root && hostOf(root.launch!)?.live(session, root.launch!)?.busy) ?? null;
    },
    /** Whether a session the Inbox started is not running and its last start failed: what waits for it goes in once one works. */
    startFailed(session: string): boolean {
      const root = roots().filter((m) => !m.launch!.deleted_at && inboxLaunchedSession(m) === session).at(-1);
      const host = root ? hostOf(root.launch!) : null;
      if (!root || !host) return false;
      const memo = memoOf(root.launch!);
      return !liveOf(host, root, memo) && respawnFailedOf(memo) !== null;
    },
    /** Whether the Inbox's own process runs this session (not Rex, T3 Code or Orca). */
    inBackground(session: string): boolean {
      const root = roots().filter((m) => !m.launch!.deleted_at && inboxLaunchedSession(m) === session).at(-1);
      return !!root && !isAppOwned(root.launch!) && !inboxLaunchInRex(root.launch!);
    },
    /** The processes `agent`'s own host finds for a session (Pi's claims); none for a host that has no such check. */
    /** The Claude folder the person's shell sets, as last read; null when it sets none. */
    shellClaudeDir: (): string | null => shell?.kept?.CLAUDE_CONFIG_DIR ?? null,
    async hostPids(agent: string, session: string, listing: string): Promise<number[]> {
      return (await hostList.find((host) => host.agent === agent)?.sessionPids?.(session, listing)) ?? [];
    },
    /** T3 Code's word on a thread of its own: whether its turn is over (`turnEnded`), and settling it (`settle`). */
    t3Thread: { ended: (thread: string) => t3.turnEnded(thread), settle: (thread: string) => t3.settle(thread) },
    /** The thread's launch as its run line follows it (`threadLaunch`), deleted or not; null when its agent was not launched here. */
    launchOfThread(threadId: string): InboxLaunchRecord | null {
      return threadLaunch(threadId)?.launch ?? null;
    },
    /** Try again for the launch the thread's run line follows (a coordinator's chat after a switch: its agent now), not its root's. */
    async retryLatest(threadId: string): Promise<InboxRun | null> {
      const message = threadLaunch(threadId);
      const host = message?.launch && !message.launch.deleted_at ? hostOf(message.launch) : null;
      if (!message || !host) throw new InboxError("launch_not_found", "The Inbox did not start this thread's agent, so it cannot start it again.");
      return retryLaunch(message, host);
    },
    async retryThread(threadId: string): Promise<InboxRun | null> {
      const root = rootLaunchOf(threadId);
      const host = root ? hostOf(root.launch!) : null;
      if (!root || !host) throw new InboxError("launch_not_found", "The Inbox did not start this thread's agent, so it cannot start it again.");
      return retryLaunch(root, host);
    },

    /** Whether a launch of this Inbox (not deleted) owns `session` of `agent`, so its host can take an item. */
    launched(agent: string, session: string): boolean {
      return roots().some((m) => m.launch!.agent === agent && !m.launch!.deleted_at && m.to?.host === agent && m.to.session === session);
    },

    /** The launch ended before its agent wrote: it failed, its CLI is gone, or it was stopped or went away (the thread's own line says which). */
    didNotStart(threadId: string): boolean {
      const root = store.message(threadId)?.thread_id === threadId ? threadLaunch(threadId) : undefined;
      if (!root?.launch) return false;
      const run = runOfRoot(root);
      // A failed turn is no failed start: its session runs on.
      return (run?.state === "failed" && !run.turn_error) || run?.state === "missing" || run?.state === "stopped";
    },

    /** A launched thread's attach command (the ⋯ menu's Copy, also while the agent rests and has no line), or null. */
    attachOf(threadId: string): string | null {
      const launch = threadLaunch(threadId)?.launch;
      const host = launch ? hostOf(launch) : null;
      // In Rex its tab is the way in: no command opens it elsewhere (Claude's is not a background session; Pi's would be a second one).
      return host && launch!.session_ref && !launch!.deleted_at && !launch!.error && !inboxLaunchInRex(launch!) ? host.attach(launch!) : null;
    },

    /** The launched session's window can be brought to the front on this computer: Rex's app (`inRex` says), or a terminal (macOS, Windows). */
    opensOf(threadId: string, inRex: (session: string) => boolean): boolean {
      const launch = threadLaunch(threadId)?.launch;
      if (!launch?.session_ref || launch.deleted_at || launch.boat || isAppOwned(launch)) return false;
      if (inboxLaunchInRex(launch)) return inRex(launch.session_ref);
      return options.platform === "darwin" || options.platform === "win32" || !!Bun.which("osascript", { PATH: options.ownEnv().PATH ?? "" });
    },

    /** The list's row decorator (a launched row gets its run word, the switch off too: it governs new starts only). */
    rowDecorator(): <T extends InboxListRow>(row: T) => T {
      // One pass over the launches per list read, not one per row.
      const latest = latestLaunches();
      const pending = pendingOnePass();
      return (row) => inOnePass(() => decorate(row, latest.get(row.thread_id) ?? null), pending);
    },

    onePass<T>(read: () => T): T {
      return inOnePass(read);
    },

    /** Each listed thread's launch words (`InboxLaunchRowWords`), for `launchedRow`. One pass over the launches. */
    rowWords(): (threadId: string) => InboxLaunchRowWords | null {
      const latest = latestLaunches();
      return (threadId) => rowWordsOf(latest.get(threadId) ?? null);
    },

    /** `onePass` for a read that writes nothing: each launch's run line is worked out once for its row, its agent and its replies. */
    oneRead<T>(read: () => T): T {
      if (runsRead) return read();
      runsRead = new Map();
      try {
        return inOnePass(read);
      } finally {
        runsRead = null;
      }
    },

    /**
     * When each launched thread's agent last asked something of the person through its run line: a prompt in the
     * window or Terminal, a stop or a failure (`since`). The Inbox list's Hide (inbox-pull-hidden.ts) reads it as new
     * activity, which brings a thread hidden for its PRs back. Not the person's own Stop, and not a Terminal wait that
     * was there already when this Inbox started (its time is when this Inbox first saw it: a restart alone must not bring
     * a hidden thread back). One pass over the launches per list read.
     */
    attentionSince(): (threadId: string) => string | null {
      const latest = latestLaunches();
      return (threadId) => {
        const root = latest.get(threadId);
        const run = root ? runOfRoot(root) : null;
        if (!run || !root) return null;
        const memo = memoOf(root.launch!);
        if (run.state === "stopped" && memo.stoppedAt !== null) return null;
        if (run.state === "waiting_terminal" && memo.waitedFromBefore) return null;
        return run.state === "waiting_answer" || run.state === "waiting_terminal" || run.state === "stopped" || run.state === "failed" ? run.since : null;
      };
    },

    /**
     * Whether a reply to this session starts it again: the session this thread's launch started, and an agent that is
     * neither gone nor without a host here. It has not ended, whatever its liveness says (the window's `launchResumes`).
     */
    resumes(threadId: string, session: string | null | undefined): boolean {
      const root = launchedRootOf(threadId, session);
      if (!root || !hostOf(root.launch!)) return false;
      const run = runOfRoot(root);
      // A failed turn is no failed start: its session runs on and takes the reply.
      return run?.state !== "missing" && (run?.state !== "failed" || run.turn_error === true);
    },

    /** Whether the session this thread's launch started is gone (the line's "missing"), however recently it was heard from. */
    gone(threadId: string, session: string | null | undefined): boolean {
      const root = launchedRootOf(threadId, session);
      return !!root && runOfRoot(root)?.state === "missing";
    },

    /** A launched row with its run word, and a session blocked on a prompt placed in Stopped on you (through `rowDecorator`). */
    decorateLaunched<T extends InboxListRow>(row: T): T {
      return decorate(row, threadLaunch(row.thread_id) ?? null);
    },

    orcaChat,

    /**
     * Every launched session not deleted, as the Agents section reads it (packages/server/inbox-agents-list.ts): its
     * run line's state (null: no line, which is live and idle, or resting with nothing waiting on it). An agent with
     * no host here (a downgrade) is left out, as it has no line. `adopted`: a session the Inbox only resumed (the saved
     * line's Resume), which it did not start. `turn_error`: its `failed` line is a turn that ended in an error, not a
     * failed start (its session runs on).
     */
    agents(): { boat?: { machine: string | null }; context?: number; launch_id: string; session: string; thread_id: string; host: string; project_id: string; started_at: string; started: boolean; connected: boolean; run: InboxRun["state"] | null; turn_error: boolean; stopped: "you" | "other" | null; scratch: string | null; scheduled: boolean; inner?: InboxLaunchInner; rex: boolean; t3: boolean; t3_thread?: string; orca: boolean; adopted: boolean }[] {
      return inOnePass(() =>
        roots().flatMap((root) => {
          const launch = root.launch!;
          const session = inboxLaunchedSession(root);
          if (launch.deleted_at || !session || !hostOf(launch)) return [];
          const run = runOfRoot(root);
          const holds = launch.boat ? options.facts?.of(launch.id)?.conversation : null;
          const t3 = inboxLaunchInT3(launch);
          return [{ ...(launch.boat ? { boat: { machine: context.boat?.machineOf(launch.id) ?? null } } : {}), ...(holds?.window ? { context: Math.min(100, Math.round((holds.tokens / holds.window) * 100)) } : {}), launch_id: launch.id, session, thread_id: root.thread_id, host: launch.agent, project_id: root.project_id, started_at: launch.started_at, started: !!launch.session_ref, connected: !!root.delivery, run: run?.state ?? null, turn_error: run?.turn_error === true, stopped: stoppedBy(root, run), scratch: launch.scratch ? basename(launch.folder) : null, scheduled: !!root.scheduled_run, ...(launch.inner ? { inner: launch.inner } : {}), rex: inboxLaunchRexUnstoppable(launch), t3, ...(t3 && launch.session_ref && isT3ThreadId(launch.session_ref) ? { t3_thread: launch.session_ref } : {}), orca: inboxLaunchInOrca(launch), adopted: !!launch.adopted_session }];
        }),
      );
    },

    /** What is known of a launched session without asking anyone (`InboxCloudFacts`); null: nothing. */
    cloudOf(session: string): InboxCloudFacts | null {
      const root = roots().find((m) => !m.launch!.deleted_at && inboxLaunchedSession(m) === session);
      if (!root) return null;
      const launch = root.launch!;
      const host = hostOf(launch);
      const machine = host?.cloudMachine?.(launch) ?? null;
      // While it works, its work is of course still there.
      const busy = host?.live(session, launch)?.busy === true;
      const away = launch.boat ? (context.boat?.notHere?.(launch.id) ?? []).filter((where) => where !== "machine" || !busy) : [];
      const facts: InboxCloudFacts = { ...options.facts?.of(launch.id), ...(machine ? { machine } : {}), ...(away.length > 0 ? { not_here: away } : {}) };
      return Object.keys(facts).length > 0 ? facts : null;
    },

    /** The thread of that launch (`claudeLaunchOf`), or null. */
    claudeLaunchThread(session: string): string | null {
      for (const root of roots()) if (!root.launch!.deleted_at && root.launch!.agent === "claude-code" && inboxLaunchedSession(root) === session) return root.thread_id;
      return null;
    },
    claudeLaunchOf(session: string): string | null {
      return sessionIndex().claude.get(session) ?? null;
    },

    claudeSteps(launchId: string, events: unknown): void {
      stepFeeds.claude(launchId, events);
    },

    /** The `orca` an Orca start runs, with its env (the Orca wake sends a reply through the same one); null when none. */
    orcaCall(): Promise<{ command: string; env: Record<string, string> } | null> {
      return orca.call();
    },

    /** "Start new agents in" is Rex: every agent of this computer's in a Rex pane gets its place line, marks and Show. */
    startsInRex(): boolean {
      return enabled() && startInSet() === "rex";
    },

    /**
     * The sessions the Inbox started in Rex, whatever the setting says now: they keep their place line, marks and Show
     * until they end. Null with launch off. No run is read (the list's runs ask Rex's word through this Inbox, which asks this).
     */
    rexSessions(): ReadonlySet<string> | null {
      const panes = rexPanesNow();
      return panes ? new Set(panes.keys()) : null;
    },

    /**
     * The same sessions, each with the pane the Inbox had Rex make for it (null when not known): the place of an agent
     * whose own connection reports none (Pi, OpenCode). Null with launch off.
     */
    rexPanes(): ReadonlyMap<string, InboxPlace | null> | null {
      return rexPanesNow();
    },

    /**
     * The sessions started in Rex that have not connected since their latest start (a first message not taken yet, or
     * a reply's restart), with that start's time: their own pane is where they are (a pane closes with its program), so
     * its status shows before they connect (a trust or permission prompt in the tab, which no connection reports). The
     * Inbox drops any its bridge heard from since that start.
     */
    rexUnconnected(): ReadonlyMap<string, number> {
      const out = new Map<string, number>();
      if (!enabled()) return out;
      for (const root of roots()) {
        const launch = root.launch!;
        const session = inboxLaunchedSession(root);
        const host = hostOf(launch);
        if (!host || launch.deleted_at || launch.error || !session || !inboxLaunchInRex(launch) || !ownPaneOf(launch)) continue;
        const memo = memoOf(launch);
        if (memo.stoppedAt !== null || now() - memo.startedAt >= INBOX_REX_UNCONNECTED_MS) continue;
        if (!liveOf(host, root, memo) && !memo.seenLive) out.set(session, memo.startedAt);
      }
      return out;
    },

    /**
     * The sessions the Inbox started in the background (never in Rex): none of them is in a Rex pane, whatever its
     * connection reports (a Claude Code supervisor started from the person's Rex pane hands its sessions that pane).
     */
    backgroundSessions(): ReadonlySet<string> {
      const out = new Set<string>();
      if (!enabled()) return out;
      for (const root of roots()) {
        const launch = root.launch!;
        const session = inboxLaunchedSession(root);
        if (!launch.deleted_at && session && launch.session_ref && !inboxLaunchInRex(launch)) out.add(session);
      }
      return out;
    },

    /**
     * Each launch's run line now (`threadId`: that thread's only), as a string that changes when what the thread shows
     * of it would, and its thread. Two parts move without news: `last_output_at`, with every output (`silent` says what the line draws of it), and a
     * clone's percent, which counts here as the windows were last told of it (every 5 points: at most 21 a clone).
     */
    lines(threadId?: string): { thread_id: string; line: string }[] {
      return inOnePass(() => {
        const waiting = new Map<string, number>();
        const waits = (agent: string) => {
          if (!waiting.has(agent)) waiting.set(agent, limitCount(agent));
          return waiting.get(agent)!;
        };
        const asked = threadId === undefined ? roots() : roots().filter((root) => root.thread_id === threadId);
        return asked.map((root) => {
          const id = root.launch!.id;
          const run = runOfRoot(root);
          if (!run) return { thread_id: root.thread_id, line: `${id}:-` };
          const { last_output_at: _, clone, ...line } = run;
          const shown = {
            ...line,
            ...(clone ? { clone: { ...clone, pct: clone.pct === null ? null : (clonePctSaid.get(id) ?? 0) } } : {}),
            ...(run.state === "waiting_limit" ? { waiting_agents: waits(run.agent) } : {}),
            ...(run.state === "working" && options.quiet?.(root.thread_id) ? { quiet: true } : {}),
          };
          return { thread_id: root.thread_id, line: `${id}:${JSON.stringify(shown)}` };
        });
      });
    },
    /** Changes when any launched thread's line would: part of the windows' delivery signature. */
    signature(): string {
      return api.lines().map(({ line }) => line).join(",");
    },

    /**
     * Start a Super Thread reader for one event: an ordinary launch (`prepare`, the person's own settings, plugins, MCP
     * servers and permission setting, any agent and "Starts in" place) with no InboxStore thread. Its one addition is
     * `superReader` (a host that can pre-allow commands also allows the two verdict commands). The prompt is the first
     * turn of a host that starts with one; any other is woken with it by the curate engine (`deliveredFirstTurn`).
     */
    async startEphemeral(input: {
      superThreadId?: string;
      target: InboxLaunchTarget;
      name: string;
      promptText: string;
      resolveProject: (path: string) => Promise<InboxProject>;
      /** The Inbox assistant's run (inbox-assistant-router.ts), not a Super Thread reader. */
      assistant?: true;
      /**
       * A scheduled watch's check (inbox-super-watch.ts), with its notes folder: a reader that may also run
       * `plannotator inbox composio` and read and edit that folder.
       */
      watch?: string;
    }): Promise<
      | { ok: true; launchId: string; session: string; host: string; deliveredFirstTurn: boolean }
      | { ok: false; code: string; error: string }
    > {
      if (!enabled()) {
        return { ok: false, code: "launch_off", error: "Starting agents from the Inbox is off." };
      }
      let prepared: Awaited<ReturnType<typeof api.prepare>>;
      try {
        // The person's own choice, as New message starts it: agent, model, effort, folder (none: a scratch folder, as
        // any launch) and "Starts in" (none or "inbox": the background, as a routine's run).
        prepared = await api.prepare(input.target, {
          name: input.name,
          body: input.promptText,
          resolveProject: input.resolveProject,
          background: !input.target.start_in || input.target.start_in === "inbox",
          keepLastChoice: true,
        });
      } catch (error) {
        const code = error instanceof InboxError ? error.code : "prepare_failed";
        const msg = (error instanceof Error ? error.message : String(error)).replace(/\s*Nothing was sent\.$/, "");
        return { ok: false, code, error: msg };
      }
      const { launch, project } = prepared;
      const discard = () => {
        api.abandon(launch, project);
        rmSync(launchDir(launch.id), { recursive: true, force: true });
      };
      const host = hostOf(launch);
      if (!host) {
        discard();
        return { ok: false, code: "agent_unavailable", error: `Agent ${launch.agent} is not available.` };
      }
      try {
        const login = await readLogin();
        const trustHost = trustHostOf(launch, host);
        // A background run has no window to ask in: the scratch folder made for it just now, still empty, is trusted as
        // Create a folder's is (`trustMadeFolder`), so it starts on a fresh install too. A folder the person chose is not.
        await trustMadeFolder(launch.scratch && launch.scratch_inode ? { ...launch, scratch: false, made_folder: true, made_inode: launch.scratch_inode } : launch, trustHost);
        if (!trustHost.trusts(launch.folder)) {
          discard();
          return { ok: false, code: "untrusted", error: `${launch.folder} isn't a trusted folder yet.` };
        }
        const name = input.name;
        const superReader: LaunchSuperReader = input.assistant ? "assistant" : input.watch ? { watch: input.watch } : true;
        let used = host;
        let viaRex = false;
        let result: Awaited<ReturnType<LaunchHost["start"]>> | null = null;
        // Start in Rex, as `run` does: a place picked there starts there or not at all; Rex not here, in the background.
        if (launch.rex && host.rexCommand) {
          const asked = await startInRex({ project_id: project.id }, host, launch, { name, login, resume: false, superReader });
          if (!("away" in asked)) {
            viaRex = asked.ok;
            result = asked.ok ? { ok: true, session: asked.session, ref: asked.ref } : asked;
          }
        }
        if (!result) {
          result = await host.start(launch, { name, login, superReader, ...(host.startsWithTurn ? { firstTurn: input.promptText } : {}) });
          // T3 Code or Orca not open, or it said no: the agent's own host starts it in the background, as `run` does.
          const pickedThere = (host === orca && !!launch.orca?.workspace) || (host === t3 && !!launch.t3?.worktree);
          if (isAppHost(host) && !result.ok && "away" in result && result.away && !pickedThere && Object.hasOwn(hosts, launch.agent)) {
            used = hosts[launch.agent]!;
            result = await used.start(launch, { name, login, superReader, ...(used.startsWithTurn ? { firstTurn: input.promptText } : {}) });
          }
        }
        if (!result.ok) {
          discard();
          return { ok: false, code: result.code, error: result.text };
        }
        // Kept with the launch's own files, so a stop after an Inbox restart still finds the session and its folder.
        const kept: EphemeralReader = { via: viaRex ? "rex" : used === t3 ? "t3" : used === orca ? "orca" : "own", ref: result.ref, launch, project_id: project.id, session: result.session, ...(input.assistant ? { assistant: true as const } : {}) };
        mkdirSync(launchDir(launch.id), { recursive: true, mode: 0o700 });
        writeFileSync(join(launchDir(launch.id), EPHEMERAL_READER_FILE), `${JSON.stringify(kept)}\n`, { mode: 0o600 });
        ephemeral.set(launch.id, { session: result.session, assistant: input.assistant === true });
        // A host the Inbox wakes itself (Codex: no plugin poll) gets the prompt as its turn now, as a reply's would go.
        let delivered = !viaRex && !!used.startsWithTurn;
        if (!delivered && !viaRex && used.deliver) {
          const sent = await used.deliver({ ...launch, session_ref: result.ref }, input.promptText, new AbortController().signal).catch(() => null);
          delivered = sent === "delivered";
        }
        return { ok: true, launchId: launch.id, session: result.session, host: used.sessionHost ?? used.agent, deliveredFirstTurn: delivered };
      } catch (error) {
        discard();
        return { ok: false, code: "start_failed", error: error instanceof Error ? error.message : String(error) };
      }
    },

    /**
     * At the Inbox's start: the Inbox assistant's runs a restart left going (each is one-shot, and nothing waits on them
     * now) are hidden at once and stopped. A Super Thread reader's are left to Super Threads.
     */
    async stopKeptAssistantRuns(): Promise<void> {
      let ids: string[];
      try {
        ids = readdirSync(join(store.dir, "launch"));
      } catch {
        return;
      }
      const runs = ids.flatMap((id) => {
        try {
          const kept = JSON.parse(readFileSync(join(launchDir(id), EPHEMERAL_READER_FILE), "utf8")) as EphemeralReader;
          return kept.assistant === true && typeof kept.session === "string" ? [{ id, session: kept.session }] : [];
        } catch {
          return [];
        }
      });
      for (const run of runs) ephemeral.set(run.id, { session: run.session, assistant: true });
      await Promise.all(runs.map((run) => api.stopEphemeral(run.id).catch(() => {})));
    },

    /** The sessions of the background runs going now, and of the Inbox assistant's ended ones (`assistant`: its only). */
    ephemeralSessions(only?: "assistant"): Set<string> {
      return new Set([...ephemeral.values()].filter((run) => only !== "assistant" || run.assistant).map((run) => run.session));
    },

    /**
     * A reader's verdict came, or it timed out, or its Super Thread stopped needing it: its session is stopped and
     * removed (so readers never pile up in the agent's list), and its launch files and the scratch folder it was given
     * go, as `abandon` removes them. A folder the person chose is never touched.
     */
    async stopEphemeral(launchId: string): Promise<void> {
      runSteps.forget(launchId);
      waitingJobs.drop(launchId);
      // A reader's session leaves the list as before; the assistant's stays out of it once ended too (kept, the newest 200).
      if (!ephemeral.get(launchId)?.assistant) ephemeral.delete(launchId);
      for (const id of [...ephemeral.keys()].slice(0, Math.max(0, ephemeral.size - 200))) ephemeral.delete(id);
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(launchId)) return;
      let kept: EphemeralReader;
      try {
        kept = JSON.parse(readFileSync(join(launchDir(launchId), EPHEMERAL_READER_FILE), "utf8")) as EphemeralReader;
      } catch {
        return;
      }
      const host = kept.via === "t3" ? t3 : kept.via === "orca" ? orca : Object.hasOwn(hosts, kept.launch.agent) ? hosts[kept.launch.agent]! : null;
      if (host) {
        for (const step of ["stop", "remove"] as const) {
          try {
            await host[step](kept.ref);
          } catch {
            // Best effort: the files go below either way.
          }
        }
      }
      const project = store.project(kept.project_id);
      if (project) api.abandon(kept.launch, project);
      else if (kept.launch.scratch && scratchIntact(kept.launch.folder, kept.launch.scratch_inode)) rmSync(kept.launch.folder, { recursive: true, force: true });
      rmSync(launchDir(launchId), { recursive: true, force: true });
    },
  };
  // Once every host is wired (its permissions, its threads): turns the last Inbox cut short go on.
  setTimeout(resumeCutTurns, 0);
  return api;
}

export type InboxLaunch = ReturnType<typeof createInboxLaunch>;

/** How long macOS's folder dialog may stay open before the Inbox stops waiting on it. */
const FINDER_WAIT_MS = 10 * 60_000;

/**
 * macOS's own folder dialog ("Choose in Finder…"), shown in front: the full path of the folder picked, or null when
 * the person cancelled. The sandbox stands one in (`PLANNOTATOR_TEST_CHOOSE_FOLDER`, the test sandbox only), so no
 * dialog ever opens there.
 */
async function chooseFolderInFinder(): Promise<string | null> {
  const stub = process.env.PLANNOTATOR_TEST_SANDBOX ? process.env.PLANNOTATOR_TEST_CHOOSE_FOLDER : undefined;
  if (stub !== undefined) {
    await Bun.sleep(600);
    return stub === "" ? null : stub;
  }
  // windows-hide-guard: macOS only (osascript).
  const child = Bun.spawn(["/usr/bin/osascript", "-e", "activate", "-e", 'POSIX path of (choose folder with prompt "Pick a folder to start the agent in")'], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: "/usr/bin:/bin" },
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), FINDER_WAIT_MS);
  try {
    const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (exit === 0 && out.trim()) return out.trim();
    // Cancel is AppleScript's error -128.
    if (/-128/.test(err)) return null;
    throw new Error(err.trim() || `osascript ended with ${exit}`);
  } finally {
    clearTimeout(timer);
  }
}
