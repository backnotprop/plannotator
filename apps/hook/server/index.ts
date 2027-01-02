/**
 * Plannotator CLI for Claude Code, Droid, Codex, Gemini CLI, Copilot CLI, and
 * DeepSeek Harness
 *
 * Supports fifteen modes:
 *
 * 1. Plan Review (default, no args):
 *    - Spawned by Claude/Gemini/Codex hook entrypoints
 *    - Reads hook event from stdin, extracts plan content
 *    - Serves UI, returns approve/deny decision to stdout
 *
 * 2. Code Review (`plannotator review`, `plannotator review --git`, `plannotator review --gitbutler`):
 *    - Triggered by /review slash command
 *    - Runs git diff, opens review UI
 *    - Outputs feedback to stdout (captured by slash command)
 *
 * 3. Annotate (`plannotator annotate <file.md | file.txt>`):
 *    - Triggered by /plannotator-annotate slash command
 *    - Opens any markdown file in the annotation UI
 *    - Outputs structured feedback to stdout
 *
 * 4. Archive (`plannotator archive`):
 *    - Opens read-only browser for saved plan decisions
 *    - Lists plans from ~/.plannotator/plans/ with status badges
 *    - Done button closes the browser
 *
 * 5. Sessions (`plannotator sessions`):
 *    - Lists active Plannotator server sessions
 *    - `--open [N]` reopens a session in the browser
 *    - `--clean` removes stale session files
 *
 * 6. Copilot Plan (`plannotator copilot-plan`):
 *    - Spawned by preToolUse hook (Copilot CLI)
 *    - Intercepts exit_plan_mode, reads plan.md from session state
 *    - Outputs permissionDecision JSON to stdout
 *
 * 7. Copilot Last (`plannotator copilot-last`):
 *    - Annotate the last assistant message from a Copilot CLI session
 *    - Parses events.jsonl from session state
 *
 * 8. Goal Setup (`plannotator setup-goal interview|facts <bundle.json>`, `plannotator setup-goal dir <slug>`):
 *    - Opens the bundled question or facts acceptance UI
 *    - Outputs structured JSON for setup-goal workflows
 *
 * 9. OpenCode Plan (`plannotator opencode-plan`):
 *    - Internal bridge mode used by the OpenCode plugin CLI fallback
 *    - Reads `{ plan, timeoutSeconds, sharingEnabled, agents }` from stdin
 *    - Outputs structured JSON for the plugin
 *
 * 10. OpenCode Review (`plannotator opencode-review`):
 *    - Internal structured review bridge used by the OpenCode plugin CLI fallback
 *
 * 11. OpenCode Last (`plannotator opencode-annotate-last`):
 *    - Internal structured last-message annotation bridge for OpenCode
 *
 * 12. DeepSeek Harness Plan (`plannotator dsh-plan`):
 *    - Internal bridge mode used by the @plannotator/dsh plugin (apps/dsh-plugin)
 *    - Reads `{ plan, timeoutSeconds?, cwd? }` from stdin
 *    - Outputs `{ approved, feedback?, message?, savedPath?, answersOnly? }`,
 *      with `message` composed from the `dsh` prompt templates (dsh-plan.ts)
 *
 * 13. Improve Context (`plannotator improve-context`):
 *    - Spawned by PreToolUse hook on EnterPlanMode
 *    - Reads improvement hook file from ~/.plannotator/hooks/
 *    - Returns additionalContext or silently passes through
 *
 * 14. Uninstall (`plannotator uninstall`):
 *    - Removes recognized installer-owned components across supported hosts
 *    - Preserves local data by default; `--purge` removes known local data
 *
 * 15. Guide tools (`plannotator guide list|export|share|unshare`):
 *    - List saved Guided Reviews; export one (or a snapshot JSON) as a portable
 *      HTML file whose viewer loads from guides.show; share one as a link on
 *      guides.show (encrypted by default) and remove it again
 *
 * Global flags:
 *   --help             - Show top-level usage information
 *   --version, -v      - Print version and exit
 *   --browser <name>   - Override which browser to open (e.g. "Google Chrome")
 *
 * Environment variables:
 *   PLANNOTATOR_REMOTE - Set to "1"/"true" for remote, "0"/"false" for local
 *   PLANNOTATOR_PORT   - Fixed port to use (default: random locally, 19432 for remote)
 */

// First import: the allowed Plannotator settings from the start folder's `.env`
// files reach process.env before any module reads it (project-env-load.ts).
import "./project-env-load";
import "./managed-env-load";
// Second: loopback requests ignore a proxy from here on (loopback-no-proxy.ts).
import "./loopback-no-proxy";
import { postReviewLiveDecision, reviewLiveDecisionWords, reviewLiveSessionOf, reviewLiveTargetOf, reviewLiveTargetOfOpenCode, takeReviewLiveKey } from "@plannotator/shared/review-live";
import { childEnv, GIT_REPO_ENV, isAskAiChild } from "@plannotator/shared/child-env";
import {
  startPlannotatorServer as startPlannotatorServerUnguarded,
  handleServerReady,
  setServerReadyTailnet,
  setServerReadyTarget,
} from "@plannotator/server";
import {
  startReviewServer as startReviewServerUnguarded,
  handleReviewServerReady,
} from "@plannotator/server/review";
import { runGuideCli } from "@plannotator/server/guide-cli";
import { reviewReaderUrl } from "@plannotator/shared/review-guide-open";
import { runUpdateCommand } from "./update-command";
import { runUpdatePrepareCommand } from "@plannotator/server/update-prepare";
import { runInboxCompactCommand } from "@plannotator/server/inbox-compact";
import { runInboxIndexCommand } from "@plannotator/server/inbox-index";
import { runUpdateStageCommand } from "@plannotator/server/update-stage";
import { takeUpdateHint } from "@plannotator/shared/update-check";
import { cliDailyPingTool, scheduleDailyPing } from "@plannotator/shared/daily-ping";
import { noteUsageGroup, scheduleUsageReport, usageGroupOfTool } from "@plannotator/shared/usage-report";
import {
  startAnnotateServer as startAnnotateServerUnguarded,
  handleAnnotateServerReady,
  isRemoteSession,
} from "@plannotator/server/annotate";
import {
  startGoalSetupServer as startGoalSetupServerUnguarded,
  handleGoalSetupServerReady,
} from "@plannotator/server/goal-setup";
import { type DiffType, detectManagedVcs, prepareLocalReviewDiff, gitRuntime } from "@plannotator/server/vcs";
import { loadConfig, saveConfig, resolveAIEnabled, resolvePlanReview, resolveSessionTailscale, sessionTailscaleOptOut, resolveDefaultDiffType, resolveDefaultDiffTypeFor, resolveSharingEnabled, resolveShareBaseUrl, resolvePasteApiUrl, resolveUpdateCheck } from "@plannotator/shared/config";
import { formatIgnoredReviewWords, parseReviewArgs, resolveReviewTarget, withReviewDirectory, type ParsedReviewArgs } from "@plannotator/shared/review-args";
import { resolveReviewOpenState, type ReviewOpenState } from "@plannotator/shared/review-open-state";
import { listBranches, type AvailableBranches } from "@plannotator/shared/review-core";
import {
  normalizeGoalSetupBundle,
  type GoalSetupStage,
} from "@plannotator/shared/goal-setup";
import { ensureGoalDir } from "@plannotator/shared/goal-dir";
import {
  ANNOTATE_BUNDLE_HINT,
  buildAmbiguousAnnotateArgsMessage,
  annotatePathExists,
  buildMissingAnnotateFilesMessage,
  buildUnresolvedAnnotateArgsMessage,
  probeAnnotateBundlePath,
  probeAnnotateToken,
  resolveAnnotateBundleFiles,
  selectAnnotateTokenTarget,
} from "@plannotator/shared/annotate-target";
import { annotateBundleRoot } from "@plannotator/shared/annotate-bundle";
import { stripAtPrefix } from "@plannotator/shared/at-reference";
import { plannotatorBundleSubject } from "@plannotator/shared/plannotator-tool";
import { createWorktreePool, type WorktreePool, type PoolEntry } from "@plannotator/shared/worktree-pool";
import { parsePRUrl, checkPRAuth, fetchPR, type PRAuthResult, getCliName, getCliInstallUrl, getMRLabel, getMRNumberLabel, getDisplayRepo, getPlatformLabel, getPRNumber, getPRHeadFetchSpec, getPRCloneCommand } from "@plannotator/server/pr";
import { writeRemoteShareLink } from "@plannotator/server/share-url";
import { announceTailscaleSession, enableTailscaleServe } from "@plannotator/server/tailscale-serve";
import { takeEnvPullSessionBridgeConfig } from "@plannotator/server/ai-runtime";
import { createAntigravityCliSessionBridge, type AntigravitySessionBridge } from "@plannotator/server/antigravity-session-bridge";
import { agyPrintRunAbove } from "./inbox-antigravity-command";
import { readTailnetOwners, setSessionTailnetOwners, setSessionTailnetServedUrl } from "@plannotator/server/session-tailnet";
import { CF_ACCESS_SESSION_LINE, openSessionDoor } from "@plannotator/server/session-cf-access";
import { resolveCfAccess } from "@plannotator/shared/inbox/cf-access";
import { allowIgnoredLine } from "@plannotator/shared/inbox/tailnet-refusal";
import { planReviewEnvFor, scrubModSessionEnv } from "./mod-session-env";
import { resolveAnnotateTarget } from "./annotate-resolution";
import { annotateDecisionTarget, reviewDecisionTarget, takeHostReviewId, targetText } from "./decision-target";
import { formatSessionsJson, formatSessionsTable } from "./sessions-output";
import {
  annotateContextLine,
  annotateHostResult,
  type AnnotateHostContext,
  planHostResult,
  publishHostResult,
  reviewHostResult,
  takeHostResultPath,
} from "./host-result";
import { readHostMessages, takeHostMessagesPath } from "./host-messages";
import { exitOnPortInUse } from "./port-in-use";
import { exitWhenParentGone } from "./orphan-plan-review";
import { cliReviewAgentWatch, endReviewWhenAgentGone, noTabMsFromEnv } from "./review-agent-watch";
import { reviewT3Wake } from "./review-t3-wake";
import { parseModPlanInput, readModPlanRevision, writeModPlanRevisionAck } from "./claude-mod-plan";
import { LIVE_APP_REMOTE_MESSAGE, LIVE_APP_REQUIRES_URL_MESSAGE } from "@plannotator/shared/live-probe";
// Bridge sources for live app sessions: the CLI supplies them so
// @plannotator/server never imports @plannotator/ui (mirrors the existing
// htmlContent precedent).
import {
  ANNOTATION_HIGHLIGHT_CSS,
  BRIDGE_SCRIPT,
  LIVE_BRIDGE_BOOTSTRAP,
} from "@plannotator/ui/components/html-viewer/bridge-script";
import { rmSync, realpathSync, existsSync, readFileSync } from "fs";
import { parseRemoteUrl } from "@plannotator/shared/repo";
import {
  composePlanDeniedMessage,
  getPlanToolName,
  buildPlanFileRule,
} from "@plannotator/shared/prompts";
import { buildReviewOutput, supportsReviewApprovalNotes } from "./review-output";
import { registerSession, unregisterSession, listSessions, listInProcessSessions, type SessionInfo } from "@plannotator/server/sessions";
import { enableAutoUpdateNotice, isManagedBinary, runUpdateHost, scheduleAutoUpdateCheck, updatePrepareInvocation } from "@plannotator/server/auto-update";
import { openBrowser } from "@plannotator/server/browser";
import { inlineHtmlLocalAssets } from "@plannotator/server/html-assets";
import { installCallFlowRuntime } from "@plannotator/shared/call-flow";
import {
  createDefaultUninstallEnvironment,
  formatPurgeWarning,
  formatUninstallResult,
  runPlannotatorUninstall,
} from "@plannotator/server/uninstall";
import { detectProjectName } from "@plannotator/server/project";
import { hostnameOrFallback } from "@plannotator/shared/project";
import { readImprovementHook } from "@plannotator/shared/improvement-hooks";
import { composeImproveContext } from "@plannotator/shared/pfm-reminder";
import {
  waitForPlanReviewCloseDelay,
  waitForPlanReviewDecision,
} from "@plannotator/shared/plan-review-lifecycle";
import type { Origin } from "@plannotator/shared/agents";
import { detectOrigin, takeOriginFlag } from "./detect-origin";
import {
  findDroidSessionLogsByAncestorWalk,
  findDroidSessionLogsForCwd,
  findSessionLogsByAncestorWalk,
  findSessionLogsForCwd,
  getRecentRenderedMessages,
  getRecentVibeMessages,
  resolveDroidSessionLogForCwd,
  describeClaudeSessionResolutionFailure,
  resolveClaudeSessionLog,
  resolveVibeSessionLogForCwd,
  type RenderedMessage,
} from "./session-log";
import {
  findCodexRolloutsByThreadId,
  getRecentCodexMessages,
  logCodexStopSkip,
  logCodexStopTurnIdFallback,
  resolveCodexStopPlan,
} from "./codex-session";
import { findCopilotPlanContent, findCopilotSessionByAncestorPids, findCopilotSessionForCwd, getRecentCopilotMessages } from "./copilot-session";
import { findDshSessionLog, getRecentDshMessages, resolveDshHome } from "./dsh-session";
import { composeDshPlanOutput, dshPlanTimeoutFeedback, parseDshPlanInput } from "./dsh-plan";
import { resolveLatestVibePlan } from "./vibe-plan";
import { findQwenSessionLog, getRecentQwenMessages } from "./qwen-session";
import { isQwenPlanPermissionRequest, qwenPlanFromEvent, qwenPlanHookOutput } from "./qwen-plan";
import { zcodePlanHookOutput } from "./zcode-plan";
import { readZcodeRecentMessages, recordZcodeStopMessage, zcodeSessionStartOutput } from "./zcode-session";
import { resolveClaudePlan } from "./claude-plan";
import { takeModPlanApproval } from "./mod-plan-approval";
import { claudeCodeDialogHere } from "./claude-code-dialog";
import {
  DATA_DIR_COMMAND_USAGE,
  formatInteractiveNoArgClarification,
  formatSubcommandHelp,
  formatTopLevelHelp,
  formatVersion,
  getCliVersion,
  isInteractiveNoArgInvocation,
  isSubcommandHelpInvocation,
  isTopLevelHelpInvocation,
  isVersionInvocation,
  parseStrictAnnotateOptions,
  parseTitleOption,
  isUninstallConfirmationAccepted,
  parseUninstallOptions,
  hasHelpFlag,
} from "./cli";
import { exitOnUnknownSubcommand } from "./unknown-subcommand";
import { completeAnnotateCommand } from "./annotate-command";
import { createSignalExit } from "./server-shutdown";
import { ensureInboxRunning, runInboxCommand, selfCommand as inboxSelfCommand } from "./inbox-command";
import { runCardCommand } from "./card-command";
import { inboxHelpTopic } from "./inbox-help-before-after";
import { inboxPairedRouteFetch, runInboxCallCommand } from "./inbox-call-command";
import { isInboxTurnedOn } from "@plannotator/shared/inbox/turned-on";
import { runRoutineCommand } from "./routine-command";
import { runInboxStepsCommand } from "./inbox-steps-command";
import { runInboxApprovalsCommand } from "./inbox-approvals-command";
import { localRouteFetch } from "./inbox-route-fetch";
import { runInboxCapabilityCommand } from "./inbox-capability-command";
import { runInboxLaterCommand } from "./inbox-later-command";
import { runInboxSwarmCommand } from "./inbox-swarm-command";
import { runInboxCanvasCommand } from "./inbox-canvas-command";
import { runInboxPullsCommand } from "./inbox-pulls-command";
import { runInboxExportDecisionsCommand } from "./inbox-export-decisions-command";
import { runFeedbackCommand } from "./feedback-command";
import { inboxHelpText } from "./inbox-help-text";
import { writeWholeToStdout } from "./write-whole-stdout";
import { INBOX_CARD_ACTION_ON } from "@plannotator/core/inbox-types";
import { getPlannotatorDataDir, getUnusedPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { runClaimedRunCompanion, runCompanionOptions, startRunCompanionFromCli } from "@plannotator/server/claude-run-companion";
import { createAgentEnvironment } from "@plannotator/server/inbox-agents";
import { isAgentSdkEntrypoint } from "@plannotator/shared/t3-hook-command";
import {
  annotateStartupFailureExitCode,
  isStrictAnnotateInvocation,
  assertResultPathAvailable,
  resolveResultFilePath,
  STRICT_GATE_ERROR_EXIT_CODE,
} from "./strict-annotate-result";
import path from "path";
import { tmpdir } from "os";
import { createInterface } from "node:readline/promises";
import { buildLocalWorkspaceReview, type WorkspaceDiffType } from "@plannotator/server/review-workspace";
import {
  createAnnotateOutcomeEmitter,
  supportsAnnotateApprovalNotes,
  supportsAnnotateClientLease,
} from "./annotate-output";

// The built pages, embedded at compile time as files and read into a string
// when a server first needs one (then kept). Not `type: "text"`: from Bun 1.4
// that stores each page as its own embedded file, in UTF-16 when it holds any
// character past Latin-1 (these do), so the three ~20 MB pages cost twice
// their size in the binary (+64 MB, #2215). Stored zstd-compressed
// (build/compress-embedded.ts): 91 MB of pages embed as 21 MB, which every
// update downloads, unpacks, checksums and has macOS scan before first run.
// The read is from the binary's embedded files, which Bun holds from startup:
// replacing the binary (the installer renames a new one over it) does not
// change what a running process reads (smoke-binaries checks this).
// @ts-ignore - Bun import attribute for file
import planHtmlPath from "../dist/embedded-pages/index.html.zst" with { type: "file" };
// @ts-ignore - Bun import attribute for file
import reviewHtmlPath from "../dist/embedded-pages/review.html.zst" with { type: "file" };
// @ts-ignore - Bun import attribute for file
import inboxHtmlPath from "../dist/embedded-pages/inbox.html.zst" with { type: "file" };

function embeddedPage(path: unknown): () => string {
  let html: string | undefined;
  return () => (html ??= Bun.zstdDecompressSync(readFileSync(path as string)).toString("utf8"));
}
const planHtmlContent = embeddedPage(planHtmlPath);
const reviewHtmlContent = embeddedPage(reviewHtmlPath);
const inboxHtmlContent = embeddedPage(inboxHtmlPath);

// Code review's diagram engine: embedded too, read on first need.
import { loadEmbeddedDiagramEngine } from "./diagram-engine";
import { loadEmbeddedSemDiff } from "./sem-diff";
// The code-file popout's highlighting: embedded too, a worker started on first need.
import { embeddedHighlighter } from "./code-highlighter";

// The optional T3 Code hook (`t3-hook` with no arguments) runs on EVERY Bash
// call of a Claude session that loads it. Only an Agent SDK session can be a
// T3 conversation; answer every other one first, before any startup work.
// (The installed command's shell gate usually answers before this binary
// starts at all; this covers a hook registered without it.)
if (process.argv[2] === "t3-hook" && process.argv.length === 3 && !isAgentSdkEntrypoint(process.env.CLAUDE_CODE_ENTRYPOINT)) {
  process.stdout.write("{}\n");
  process.exit(0);
}

// Check for subcommand
// "Ask this session" pull-bridge secret: take it out of process.env before
// ANYTHING spawns (git/gh/sem before the server starts, the auto-update
// wrapper, archive mode), so no child inherits it.
// The config stays cached for createAIRuntime.
takeEnvPullSessionBridgeConfig();
// Detached-host result side channel (the Claude Code mod): same treatment, so
// nothing the server spawns inherits the path.
takeHostResultPath();
// The Claude Code mod's recent-messages file for `annotate-last --stdin`.
takeHostMessagesPath();
// The `pn-` id a host gave this review, for the `sessions/` registry.
const hostReviewId = takeHostReviewId();
// What the Claude Code mod sets for its plugin's own hooks (the Inbox reminder,
// its marked plan review switch): nothing this process starts, Claude agent
// jobs included, may inherit it. The switch is kept for this process's own plan hook.
const modPlanReviewSwitch = scrubModSessionEnv();

// `--origin <agent>` names the calling agent explicitly. ZCode's plugin hooks
// and slash commands pass it because the app is a GUI process whose PATH and
// environment are not the shell's; it also works on Windows without a POSIX
// env prefix. Read only in the first position, and removed before every
// subcommand parser sees the arguments.
const { args: rawArgs, origin: originFlag } = takeOriginFlag(process.argv.slice(2));
// The Board's cards from a shell (unreleased, HIDDEN_SUBCOMMANDS): a thin
// client over the Inbox's `card` tool, starting a stopped Inbox like the shim.
// Before the strict-annotate parse, which takes `--json` and other flags for itself.
{
  const args = rawArgs;
  if (args[0] === "card") {
    const cardDataDir = getPlannotatorDataDir();
    process.exit(
      await runCardCommand(args.slice(1), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        env: process.env,
        ensureRunning: () => ensureInboxRunning(cardDataDir),
      }),
    );
  }
}
// `plannotator zcode-install …` (internal): the installers' one writer for
// ZCode's user-scope commands, hooks and MCP server. Loaded only when asked
// for, so a normal run does not read the installer's fs helpers.
{
  const args = rawArgs;
  if (args[0] === "zcode-install") {
    const { runZcodeInstall } = await import("./zcode-install");
    process.exit(runZcodeInstall(args.slice(1)));
  }
}
// ZCode's Stop hook: cache the reply before ZCode deletes the temporary
// transcript. Stop hooks run inline, so a failed write must never fail the
// turn; it exits 0 either way and logs to stderr only.
{
  const args = rawArgs;
  if (args[0] === "zcode-stop-cache") {
    try {
      recordZcodeStopMessage(JSON.parse(await Bun.stdin.text()), {
        dataDir: getPlannotatorDataDir(),
      });
    } catch (error) {
      console.error(`zcode-stop-cache: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exit(0);
  }
}
// ZCode's SessionStart `compact` reminder: additionalContext only while the
// Inbox is on, empty otherwise.
{
  const args = rawArgs;
  if (args[0] === "zcode-session-start") {
    await Bun.stdin.text();
    const output = zcodeSessionStartOutput(getPlannotatorDataDir());
    if (output) console.log(output);
    process.exit(0);
  }
}
{
  const args = rawArgs;
  if (args[0] === "diagram") {
    const { runDiagramCommand } = await import("./diagram-command");
    process.exit(await runDiagramCommand(args.slice(1), process.env.PLANNOTATOR_CWD || process.cwd(), getPlannotatorDataDir()));
  }
}
// `plannotator system …`: System's drawing of a project (system-command.ts;
// unreleased, HIDDEN_SUBCOMMANDS), for the agents that draw it and the launchd
// job that keeps it current. Before the strict-annotate parse: it takes its own
// flags and its own --help. Loaded only when asked for, as t3 is.
{
  const args = rawArgs;
  if (args[0] === "system") {
    const { runSystemCommand } = await import("./system-command");
    process.exit(
      await runSystemCommand(args.slice(1), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        dataDir: getPlannotatorDataDir(),
        env: process.env,
        self: inboxSelfCommand(),
      }),
    );
  }
}
// `plannotator inbox call …`: the Inbox tool from a script (inbox-call-command.ts).
// Here, like the card command: it takes its own flags, and JSON is not ours to scan.
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "call") {
    const callDataDir = getPlannotatorDataDir();
    process.exit(
      await runInboxCallCommand(args.slice(2), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        dataDir: callDataDir,
        ensureRunning: () => ensureInboxRunning(callDataDir),
      }),
    );
  }
}
{
  const args = rawArgs;
  if (args[0] === "inbox" && (args[1] === "off" || args[1] === "on")) {
    const { inboxOffDeps, runInboxOffCommand } = await import("./inbox-off-command");
    process.exit(await runInboxOffCommand(args[1], args.slice(2), inboxOffDeps()));
  }
}
// `plannotator inbox antigravity`: an Antigravity CLI conversation hands its agent API to the Inbox (inbox-antigravity-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "antigravity") {
    const { runInboxAntigravityCommand } = await import("./inbox-antigravity-command");
    process.exit(await runInboxAntigravityCommand(args.slice(2), { env: process.env, dataDir: getPlannotatorDataDir(), cwd: process.env.PLANNOTATOR_CWD || process.cwd() }));
  }
}
// `plannotator inbox antigravity-hook <event>`: Antigravity's hooks send its steps while a window shows its thread (inbox-antigravity-hook.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "antigravity-hook") {
    const { antigravityHook } = await import("./inbox-antigravity-hook");
    await antigravityHook(args[2] ?? "", { stdin: () => new Response(Bun.stdin.stream()).text(), env: process.env, dataDir: args[3] || getPlannotatorDataDir(), print: (text) => process.stdout.write(text) });
    process.exit(0);
  }
}
// `plannotator routine <command> [options]`: sugar over `inbox call routine` (routine-command.ts). Its --help needs no Inbox.
{
  const args = rawArgs;
  if (args[0] === "routine") {
    const routineDataDir = getPlannotatorDataDir();
    process.exit(
      await runRoutineCommand(args.slice(1), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        ensureRunning: () => ensureInboxRunning(routineDataDir),
      }),
    );
  }
}
// `plannotator inbox pulls ls|rm <thread> [<ref>...]`: the old forms, sugar over `inbox call thread_pulls` (inbox-pulls-command.ts).
// Every other `pulls` verb is the command table's (inbox-cli/pulls.ts), through `runInboxCommand`.
{
  const args = rawArgs;
  const op = args.slice(2).filter((arg, i, all) => !arg.startsWith("-") && all[i - 1] !== "--session")[0];
  if (args[0] === "inbox" && args[1] === "pulls" && (op === "ls" || op === "rm")) {
    const pullsDataDir = getPlannotatorDataDir();
    process.exit(
      await runInboxPullsCommand(args.slice(2), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        ensureRunning: () => ensureInboxRunning(pullsDataDir),
      }),
    );
  }
}
// `plannotator inbox export-decisions --thread <id> [--format md|html] [--out <file>] [--pr <ref>]`: a thread's
// decisions as a file, or posted on one of its PRs (inbox-export-decisions-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "export-decisions") {
    const exportDataDir = getPlannotatorDataDir();
    // A paired cloud agent's machine has no Inbox: the person's, through the agent door (inbox-call-command.ts).
    const pairedRoute = process.env.PLANNOTATOR_PAIRING && !isInboxTurnedOn(exportDataDir) ? inboxPairedRouteFetch({ env: process.env }) : null;
    if (pairedRoute && "code" in pairedRoute) {
      process.stderr.write(`${pairedRoute.code}: ${pairedRoute.message}\n`);
      process.exit(1);
    }
    process.exit(
      await runInboxExportDecisionsCommand(args.slice(2), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        ensureRunning: () => ensureInboxRunning(exportDataDir),
        ...(pairedRoute ? { fetchRoute: pairedRoute } : {}),
      }),
    );
  }
}
// `plannotator inbox capability [<capability> on|off]`: the capability switches, a thin client over the Inbox's `/api/inbox/capability` (inbox-capability-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "capability") {
    const capabilityDataDir = getPlannotatorDataDir();
    process.exit(
      await runInboxCapabilityCommand(args.slice(2), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        ensureRunning: () => ensureInboxRunning(capabilityDataDir),
      }),
    );
  }
}
// `plannotator inbox later …`: Send later from a shell, a thin client over the Inbox's `/api/inbox/later` (inbox-later-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "later") {
    const laterDataDir = getPlannotatorDataDir();
    process.exit(await runInboxLaterCommand(args.slice(2), { env: process.env, ensureRunning: () => ensureInboxRunning(laterDataDir) }));
  }
}
// `plannotator inbox swarm <join|say|doing|status|leave>`: a swarm's agents, a thin client over the Inbox's `/api/inbox/swarm` (inbox-swarm-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "swarm") {
    const swarmDataDir = getPlannotatorDataDir();
    process.exit(
      await runInboxSwarmCommand(args.slice(2), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        ensureRunning: () => ensureInboxRunning(swarmDataDir),
      }),
    );
  }
}
// `plannotator inbox join [<name>]` (inbox-join-command.ts). With one Inbox there is no such command: it goes on below, as any unknown word does.
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "join") {
    const { runInboxJoinCommand } = await import("./inbox-join-command");
    const joinDataDir = getPlannotatorDataDir();
    const code = await runInboxJoinCommand(args.slice(2), {
      cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
      env: process.env,
      askAiChild: isAskAiChild(process.env),
      ensureRunning: () => ensureInboxRunning(joinDataDir),
    });
    if (code !== null) process.exit(code);
  }
}
// `plannotator inbox bring|quiet <event-id> --why "..."`: Super Threads reading-agent verdicts (inbox-super-verdict-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && (args[1] === "bring" || args[1] === "quiet")) {
    const superDataDir = getPlannotatorDataDir();
    const { runInboxSuperVerdictCommand } = await import("./inbox-super-verdict-command");
    process.exit(
      await runInboxSuperVerdictCommand(args[1], args.slice(2), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        ensureRunning: () => ensureInboxRunning(superDataDir),
      }),
    );
  }
}
// `plannotator inbox composio <run> list|run …`: a scheduled watch's app tools, through the Inbox (inbox-super-composio-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "composio") {
    const superDataDir = getPlannotatorDataDir();
    const { runInboxSuperComposioCommand } = await import("./inbox-super-composio-command");
    process.exit(await runInboxSuperComposioCommand(args.slice(2), { askAiChild: isAskAiChild(process.env), ensureRunning: () => ensureInboxRunning(superDataDir) }));
  }
}
// `plannotator inbox assistant <ticket> …`: the Inbox assistant's one decision (inbox-assistant-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "assistant") {
    const assistantDataDir = getPlannotatorDataDir();
    const { runInboxAssistantCommand } = await import("./inbox-assistant-command");
    process.exit(await runInboxAssistantCommand(args.slice(2), { ensureRunning: () => ensureInboxRunning(assistantDataDir) }));
  }
}
// `plannotator inbox coordinator <verb>`: a coordinator chat's agent, a thin client over the Inbox's `/api/inbox/coordinator` (inbox-coordinator-command.ts). `plannotator inbox coordinators`: any agent or script reads them all. `plannotator inbox machines`: the computers, how busy each is and who works on it.
{
  const args = rawArgs;
  if (args[0] === "inbox" && (args[1] === "coordinator" || args[1] === "coordinators" || args[1] === "machines")) {
    const coordinatorDataDir = getPlannotatorDataDir();
    const { runInboxCoordinatorCommand } = await import("./inbox-coordinator-command");
    process.exit(
      await runInboxCoordinatorCommand(args.slice(args[1] === "coordinator" ? 2 : 1), {
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        ensureRunning: () => ensureInboxRunning(coordinatorDataDir),
      }),
    );
  }
}
// `plannotator inbox approvals …`: the record of what the person said yes to (inbox-approvals-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "approvals") {
    const approvalsDataDir = getPlannotatorDataDir();
    process.exit(
      await runInboxApprovalsCommand(args.slice(2), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        route: async () => localRouteFetch((await ensureInboxRunning(approvalsDataDir)).port, 60_000),
        out: (text) => void process.stdout.write(text),
        err: (text) => void process.stderr.write(text),
      }),
    );
  }
}
// `plannotator inbox canvas <thread> …`: a thread's canvas, a thin client over the Inbox's `/api/inbox/canvas/agent` (inbox-canvas-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "canvas") {
    const canvasDataDir = getPlannotatorDataDir();
    process.exit(
      await runInboxCanvasCommand(args.slice(2), {
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        ensureRunning: () => ensureInboxRunning(canvasDataDir),
      }),
    );
  }
}
// `plannotator inbox steps <thread> --json '<list>'`: an agent's thread steps, sugar over `inbox call steps` (inbox-steps-command.ts).
{
  const args = rawArgs;
  if (args[0] === "inbox" && args[1] === "steps") {
    const stepsDataDir = getPlannotatorDataDir();
    process.exit(
      await runInboxStepsCommand(args.slice(2), {
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        env: process.env,
        askAiChild: isAskAiChild(process.env),
        ensureRunning: () => ensureInboxRunning(stepsDataDir),
      }),
    );
  }
}
// `plannotator theme …`: the person's own theme files (theme-command.ts). Reads and writes the data dir
// only, so it works with nothing running. Before the strict-annotate parse: it takes its own flags and --help.
{
  const args = rawArgs;
  if (args[0] === "theme") {
    const { runThemeCommand } = await import("./theme-command");
    process.exit(
      await runThemeCommand(args.slice(1), {
        dataDir: getPlannotatorDataDir(),
        cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
        loadTheme: () => {
          const theme = loadConfig({ quiet: true }).theme;
          return theme && typeof theme === "object" ? theme : undefined;
        },
        saveTheme: (theme) => saveConfig({ theme }),
      }),
    );
  }
}
// `plannotator login | logout | whoami`: this computer's sign-in to a Plannotator account (account-command.ts;
// unreleased, HIDDEN_SUBCOMMANDS). Before the strict-annotate parse: they take their own flags, and their own --help.
{
  const args = rawArgs;
  if (args[0] === "login" || args[0] === "logout" || args[0] === "whoami") {
    const { runAccountCommand } = await import("./account-command");
    process.exit(await runAccountCommand(args[0], args.slice(1), { dataDir: getPlannotatorDataDir(), env: process.env }));
  }
}
// `plannotator space <action>`: the hosted service's agent tools (space-command.ts; unreleased, HIDDEN_SUBCOMMANDS).
{
  const args = rawArgs;
  if (args[0] === "space") {
    const { runSpaceCommand } = await import("./space-command");
    process.exit(await runSpaceCommand(args.slice(1), { dataDir: getPlannotatorDataDir(), env: process.env, version: getCliVersion() ?? "dev" }));
  }
}
// `plannotator feedback --stdin`: the person's feedback about Plannotator,
// sent to the feedback Worker (feedback-command.ts). Before the strict-annotate
// parse: it takes its own flags, and its own --help.
{
  const args = rawArgs;
  if (args[0] === "feedback") {
    process.exit(await runFeedbackCommand(args.slice(1), { env: process.env, version: getCliVersion() ?? "dev" }));
  }
}
// T3 Code (opt-in, unreleased; HIDDEN_SUBCOMMANDS): `t3` is the connection's
// CLI and worker, `t3-hook` the Claude Bash hook and its settings helper.
// Loaded only when asked for, so no other subcommand evaluates any of it.
{
  // Before the strict-annotate parse: these take their own flags.
  const args = rawArgs;
  if (args[0] === "t3" || args[0] === "t3-hook") {
    const script = process.argv[1];
    const selfCommand = script && /\.(?:[cm]?[jt]s)$/.test(script) && existsSync(script) ? [process.execPath, script] : [process.execPath];
    try {
      if (args[0] === "t3-hook") {
        const { runT3Hook } = await import("@plannotator/t3-code/hook");
        await runT3Hook(args.slice(1), selfCommand);
      } else {
        const { runT3Command } = await import("@plannotator/t3-code/cli");
        await runT3Command(args.slice(1), selfCommand);
      }
    }
    catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); }
    process.exit(0);
  }
}
let parsedStrictAnnotateOptions;
try {
  parsedStrictAnnotateOptions = parseStrictAnnotateOptions(
    rawArgs,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  // Usage error: the gate was misconfigured, not a reviewer decision.
  process.exit(STRICT_GATE_ERROR_EXIT_CODE);
}
const args = parsedStrictAnnotateOptions.remainingArgs;
const requireApprovalFlag =
  parsedStrictAnnotateOptions.requireApproval;
const resultFile = parsedStrictAnnotateOptions.resultFile
  ? resolveResultFilePath(
      parsedStrictAnnotateOptions.resultFile,
      process.env.PLANNOTATOR_CWD || process.cwd(),
    )
  : undefined;

// An occupied port (remote mode's fixed 19432, or PLANNOTATOR_PORT) is a
// startup failure: one clean stderr line, no stack. Exit 2 under a strict
// annotate gate, 1 otherwise, like every other startup failure.
function exitPortInUse(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(annotateStartupFailureExitCode({ requireApproval: requireApprovalFlag, resultFile }));
}
const startPlannotatorServer = exitOnPortInUse(
  (options: Omit<Parameters<typeof startPlannotatorServerUnguarded>[0], "highlighter">) => startPlannotatorServerUnguarded({ ...options, highlighter: embeddedHighlighter }),
  exitPortInUse,
);
const startReviewServer = exitOnPortInUse(startReviewServerUnguarded, exitPortInUse);
const startAnnotateServer = exitOnPortInUse(
  (options: Omit<Parameters<typeof startAnnotateServerUnguarded>[0], "highlighter">) => startAnnotateServerUnguarded({ ...options, highlighter: embeddedHighlighter }),
  exitPortInUse,
);
const startGoalSetupServer = exitOnPortInUse(startGoalSetupServerUnguarded, exitPortInUse);

// Global flag: --browser <name>
const browserIdx = args.indexOf("--browser");
if (browserIdx !== -1 && args[browserIdx + 1]) {
  process.env.PLANNOTATOR_BROWSER = args[browserIdx + 1];
  args.splice(browserIdx, 2);
}

// Session flag: --title <text> (review / annotate / annotate-last) — the whole
// tab title, and the annotate header's name, chosen by the caller (#2289).
// Before the boolean flags, so a title can never be read as one of them.
let sessionTitle: string | undefined;
try {
  const parsedTitle = parseTitleOption(args);
  sessionTitle = parsedTitle.title;
  args.splice(0, args.length, ...parsedTitle.remainingArgs);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(annotateStartupFailureExitCode({ requireApproval: requireApprovalFlag, resultFile }));
}

// Transport flag: --tailscale (review / annotate / annotate-last) — publish
// the session over the user's tailnet via `tailscale serve`. The server stays
// LOOPBACK-bound: serve provides reachability plus TLS, so remote mode's wide
// bind is redundant and would only broaden exposure. Forcing local mode here
// (before any port/bind decision) is the safer resolution of the
// --tailscale + PLANNOTATOR_REMOTE combination; it also restores the random
// local port, so simultaneous sessions get distinct serve mappings.
const TAILSCALE_COMMANDS = new Set(["review", "annotate", "annotate-last", "last"]);
// `plannotator inbox --tailscale` is the Inbox's own flag (inbox-command.ts):
// a long-lived, owner-only publication, never this per-session transport.
const cloudflareAccessIdx = args[0] === "inbox" ? -1 : args.indexOf("--cloudflare-access");
if (cloudflareAccessIdx !== -1) {
  args.splice(cloudflareAccessIdx, 1);
  if (!TAILSCALE_COMMANDS.has(args[0] ?? "")) {
    console.error("--cloudflare-access is only supported with: plannotator review, annotate, annotate-last (last)");
    process.exit(1);
  }
}
const cloudflareAccessFlag = cloudflareAccessIdx !== -1;
const tailscaleIdx = args[0] === "inbox" ? -1 : args.indexOf("--tailscale");
if (tailscaleIdx !== -1) {
  args.splice(tailscaleIdx, 1);
  if (!TAILSCALE_COMMANDS.has(args[0] ?? "")) {
    console.error(
      "--tailscale is only supported with: plannotator review, annotate, annotate-last (last)",
    );
    process.exit(1);
  }
}
// PLANNOTATOR_TAILSCALE / config.json "tailscale" make the flag the default
// for the same subcommands (every other subcommand ignores them), so a host
// or agent need not pass it on every call.
if (cloudflareAccessFlag && tailscaleIdx !== -1) {
  console.error("Use --tailscale or --cloudflare-access, not both.");
  process.exit(1);
}
if (cloudflareAccessFlag) {
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_URL_HOST = "";
  process.env.PLANNOTATOR_PUBLIC_URL = "";
}
const tailscaleResolved = TAILSCALE_COMMANDS.has(args[0] ?? "") && !cloudflareAccessFlag
  ? resolveSessionTailscale(loadConfig(), process.env, tailscaleIdx !== -1)
  : { on: false, source: "default" as const };
const tailscaleFlag = tailscaleResolved.on;
const tailscaleOptOut = sessionTailscaleOptOut(tailscaleResolved.source);
if (tailscaleFlag) {
  if (tailscaleResolved.source !== "flag") {
    process.stderr.write(
      `[plannotator] Publishing over your tailnet (${tailscaleResolved.source === "env" ? "PLANNOTATOR_TAILSCALE" : 'config.json "tailscale"'}).\n`,
    );
  }
  if (isRemoteSession()) {
    process.stderr.write(
      "[plannotator] --tailscale keeps the server loopback-bound behind `tailscale serve`; ignoring remote mode (PLANNOTATOR_REMOTE/SSH detection) for this session.\n",
    );
  }
  process.env.PLANNOTATOR_REMOTE = "0";
  // urlHost and publicUrl are irrelevant here — the advertised URL comes from
  // tailscale serve, and the session is local-bound. An empty-but-set env var
  // also suppresses the config-file key, avoiding the misleading
  // "set PLANNOTATOR_REMOTE=1" local-session warning mid --tailscale run.
  process.env.PLANNOTATOR_URL_HOST = "";
  process.env.PLANNOTATOR_PUBLIC_URL = "";
  // "Ask this session" stays ON (#2166): the host's bridge config is kept
  // (taken at the top of this file). Over the tailnet the session opens only
  // for the Tailscale login that owns this machine (or, where Tailscale names
  // no owner, an inboxTailscaleAllow login; packages/server/session-tailnet.ts);
  // every other account gets the refusal page. Remote mode is unchanged: it
  // still turns the bridge off.
}

/**
 * --tailscale ready path: publish the loopback port over the tailnet, print
 * the HTTPS URL (with a QR for the device hop), and hand the reachable URL to
 * the ready-file side channel. Never opens a local browser. Publishing
 * failures resolve HERE with a clean actionable message and a nonzero exit —
 * under the bang-prefix skill a hanging session blocks the whole Claude Code
 * prompt, so this path must never leave the loopback server waiting. (The
 * server APIs also await ready handlers and stop the server on rejection,
 * which covers any other async onReady user.)
 *
 * A publish failure is a STARTUP failure: no reviewer ever saw the session.
 * Under a strict annotate gate (--require-approval / --result-file) exit 1
 * is reserved for "the reviewer did not approve, decision record published",
 * so this exits through annotateStartupFailureExitCode with the strict flags
 * the invocation parsed — exit 2 for strict gates, the documented exit 1
 * otherwise (review and non-strict annotate; strict flags only parse on the
 * annotate subcommand, so review sessions always take the exit-1 leg).
 */
async function handleTailscaleReady(port: number, guide?: string, hasSessionBridge = false): Promise<void> {
  // Who counts as the owner over the tailnet (the owner of this machine, or
  // the inboxTailscaleAllow logins when Tailscale names no owner), read before
  // the address exists: the session opens over the tailnet for them alone
  // (single player), so with nobody to open it for it is not published.
  const owners = readTailnetOwners();
  const failStartup = (lines: string[]): never => {
    for (const line of lines) process.stderr.write(`${line}\n`);
    process.stderr.write(`To keep working on this computer, ${tailscaleOptOut}.\n`);
    return process.exit(
      annotateStartupFailureExitCode({
        requireApproval: requireApprovalFlag,
        resultFile,
      }),
    );
  };
  if ("reason" in owners) {
    failStartup([`Over Tailscale, Plannotator opens only for the Tailscale account that owns this computer, and it cannot tell which account that is: ${owners.reason}.`]);
    return;
  }
  if (owners.ignored && owners.logins[0]) process.stderr.write(`[plannotator] ${allowIgnoredLine(owners.logins[0])}\n`);
  setSessionTailnetOwners(owners.logins);
  const bridged = resolveAIEnabled() && (hasSessionBridge || takeEnvPullSessionBridgeConfig() !== undefined);
  if (bridged) {
    process.stderr.write(
      `[plannotator] Ask this session: on here, and over your tailnet for ${owners.logins.join(", ")}${owners.source === "allowlist" ? " (inboxTailscaleAllow: Tailscale names no owner for this machine)" : ""}.\n`,
    );
  }
  let url = "";
  try {
    ({ url } = enableTailscaleServe(port));
  } catch (error) {
    failStartup([error instanceof Error ? error.message : String(error)]);
  }
  setSessionTailnetServedUrl(url);
  setServerReadyTailnet({ ask: bridged });
  // `review --guide`: the served address stays bare; the reader's URL carries the guide.
  await announceTailscaleSession(reviewReaderUrl(url, guide), port);
}

async function handleCloudflareAccessReady(port: number, guide?: string, hasSessionBridge = false): Promise<void> {
  const failStartup = (line: string): never => {
    process.stderr.write(`${line}\nTo keep working on this computer, run the same command without --cloudflare-access.\n`);
    return process.exit(annotateStartupFailureExitCode({ requireApproval: requireApprovalFlag, resultFile }));
  };
  const resolved = resolveCfAccess(loadConfig());
  if (!resolved.configured) return failStartup("Cloudflare Access is not set up: run plannotator inbox cloudflare-access setup.");
  if (!resolved.on) return failStartup("Cloudflare Access is turned off (PLANNOTATOR_INBOX_CF_ACCESS).");
  if (!resolved.settings) return failStartup(`Cloudflare Access: ${resolved.error}`);
  if (!resolved.settings.sessionHost) return failStartup("Cloudflare Access is set up for the Inbox only: sessions need the sessions' address that plannotator inbox cloudflare-access setup creates.");
  const sessionHost = resolved.settings.sessionHost;
  const dataDir = getPlannotatorDataDir();
  let entry: Awaited<ReturnType<typeof ensureInboxRunning>>;
  try {
    entry = await ensureInboxRunning(dataDir);
  } catch (error) {
    return failStartup(`Cloudflare Access is served by the Inbox, and it could not start: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!entry.cloudflare_access?.url) return failStartup(`Cloudflare Access is not open in the running Inbox${entry.cloudflare_access?.error ? `: ${entry.cloudflare_access.error}` : "; restart it with plannotator inbox restart"}.`);
  const { url } = openSessionDoor(dataDir, port, sessionHost);
  setServerReadyTailnet({ ask: resolveAIEnabled() && (hasSessionBridge || takeEnvPullSessionBridgeConfig() !== undefined) });
  await announceTailscaleSession(reviewReaderUrl(url, guide), port, CF_ACCESS_SESSION_LINE);
}

/**
 * Build an in-process "Ask this session" bridge for a CLI session (`review`,
 * `annotate`, `last`) launched from Antigravity (`agy`), when no outer host
 * pull bridge was passed. Blocking plan review hooks stay unbridged so
 * standalone Ask AI providers remain available while the hook holds the turn.
 */
function createCliSessionBridge(origin: string): AntigravitySessionBridge | undefined {
  return createAntigravityCliSessionBridge({
    origin,
    hasOuterPullBridge: takeEnvPullSessionBridgeConfig() !== undefined,
    env: process.env,
    isPrintRun: () => agyPrintRunAbove(process.ppid),
  });
}

// Global flag: --no-jina (disables Jina Reader for URL annotation)
const noJinaIdx = args.indexOf("--no-jina");
const cliNoJina = noJinaIdx !== -1;
if (cliNoJina) args.splice(noJinaIdx, 1);

// Annotate review-gate flags: --gate adds an Approve button, --json
// switches stdout to structured decision output, --hook emits hook-native
// JSON that works directly with Claude Code and Codex PostToolUse/Stop
// hook protocols.
const gateIdx = args.indexOf("--gate");
let gateFlag = gateIdx !== -1;
if (gateFlag) args.splice(gateIdx, 1);
const jsonIdx = args.indexOf("--json");
const jsonFlag = jsonIdx !== -1;
if (jsonFlag) args.splice(jsonIdx, 1);
const hookIdx = args.indexOf("--hook");
const hookFlag = hookIdx !== -1;
if (hookFlag) args.splice(hookIdx, 1);
if (hookFlag) gateFlag = true;
const renderHtmlIdx = args.indexOf("--render-html");
const renderHtmlFlag = renderHtmlIdx !== -1;
if (renderHtmlFlag) args.splice(renderHtmlIdx, 1);
const renderMarkdownIdx = args.indexOf("--markdown");
const renderMarkdownFlag = renderMarkdownIdx !== -1;
if (renderMarkdownFlag) args.splice(renderMarkdownIdx, 1);
// Live app annotation flags (annotate, loopback URLs): --app forces live
// mode, --static forces the classic conversion pipeline. Transport-shape
// flags: never echoed in the tolerant handoff's re-run flag list.
const appFlagIdx = args.indexOf("--app");
const appFlag = appFlagIdx !== -1;
if (appFlag) args.splice(appFlagIdx, 1);
const staticFlagIdx = args.indexOf("--static");
const staticFlag = staticFlagIdx !== -1;
if (staticFlag) args.splice(staticFlagIdx, 1);

// Stdout matrix for annotate / annotate-last / copilot annotate-last.
//
// --hook (recommended for hooks):
//   Approve/Close → empty stdout (hook passes, agent proceeds).
//   Annotate → {"decision":"block","reason":"<feedback>"} (hook blocks).
//   Works with both Claude Code and Codex hook protocols.
//
// --json (structured decisions for wrapper scripts):
//   Emits {"decision":"approved|dismissed|annotated","feedback":"..."}.
//
// Plaintext (default):
//   Close → empty. Approve → "The user approved." (an approval with a note
//   prints the approved-with-notes prompt instead). Annotate → feedback.
//
const emitAnnotateOutcome = createAnnotateOutcomeEmitter({
  hook: hookFlag,
  json: jsonFlag,
});

/** Directory target (absolute) or undefined; exits 1 on a typo'd/ambiguous target. */
function resolveCliReviewDirectory(reviewArgs: ParsedReviewArgs, cwd: string): string | undefined {
  try {
    const target = resolveReviewTarget(reviewArgs, cwd);
    const notice = formatIgnoredReviewWords(target);
    if (notice) console.error(notice);
    // The named directory is the repository under review: a GIT_DIR the
    // calling shell exported (a git hook, a script) would send every git run
    // of the session, and the processes it starts, to another repository.
    if (target.directory) for (const name of GIT_REPO_ENV) delete process.env[name];
    return target.directory;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

/**
 * Resolve the `--base` / `--diff-type` open-state seed for a review
 * invocation: probe the requested base ref with git (in `cwd`), validate
 * against the provider/PR/workspace matrix, print notices on stderr, and exit
 * 1 on a fatal error (reviews have no strict-gate mode, so every failure here
 * is exit 1 like the other review startup failures). Returns the seed to
 * thread into `prepareLocalReviewDiff`. A flagless invocation is a no-op.
 */
async function resolveCliReviewOpenState(
  reviewArgs: ParsedReviewArgs,
  options: {
    isPRMode: boolean;
    isWorkspace: boolean;
    providerId?: "git" | "gitbutler" | "jj" | "p4";
    resolvedDefaultDiffType: DiffType;
    cwd?: string;
  },
): Promise<ReviewOpenState> {
  if (reviewArgs.base === undefined && reviewArgs.diffType === undefined) {
    return { notices: [] };
  }
  let baseResolves: boolean | undefined;
  let availableBranches: AvailableBranches | undefined;
  if (
    reviewArgs.base !== undefined &&
    !options.isPRMode &&
    !options.isWorkspace &&
    options.providerId === "git"
  ) {
    // The probe is the whole point of CLI-side resolution: without it a
    // typo'd base produces a confidently-mislabelled merge-base→HEAD diff
    // (review-core's since-base degrade). --end-of-options blocks flag
    // injection through hostile ref names.
    const probe = await gitRuntime.runGit(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${reviewArgs.base}^{commit}`],
      { cwd: options.cwd },
    );
    baseResolves = probe.exitCode === 0;
    if (!baseResolves) {
      // Near-match suggestions: cheap (one for-each-ref) and the single most
      // useful thing an agent caller can act on.
      availableBranches = await listBranches(gitRuntime, options.cwd);
    }
  }
  const openState = resolveReviewOpenState({
    parsed: reviewArgs,
    isPRMode: options.isPRMode,
    isWorkspace: options.isWorkspace,
    providerId: options.providerId,
    resolvedDefaultDiffType: options.resolvedDefaultDiffType,
    baseResolves,
    availableBranches,
  });
  if (openState.error) {
    console.error(openState.error);
    process.exit(1);
  }
  for (const notice of openState.notices) console.error(notice);
  return openState;
}

async function loadGoalSetupBundle(
  stage: GoalSetupStage,
  bundlePath: string
) {
  const raw =
    bundlePath === "-"
      ? await Bun.stdin.text()
      : await Bun.file(path.resolve(bundlePath)).text();
  return normalizeGoalSetupBundle(JSON.parse(raw), stage);
}

if (isVersionInvocation(args)) {
  console.log(formatVersion());
  process.exit(0);
}

/** The person turned the Inbox's Board on (config.json `inboxBoard`): only then does the top-level help mention cards. */
const boardOnForHelp = () => INBOX_CARD_ACTION_ON && loadConfig().inboxBoard === true;
/** The person turned routines on (config.json `inboxScheduledThreads`): only then does the top-level help name them. */
// Read quietly: a broken config.json is routines off, and the help's other read already warns once.
const scheduledOnForHelp = () => loadConfig({ quiet: true }).inboxScheduledThreads === true;

if (isTopLevelHelpInvocation(args)) {
  console.log(formatTopLevelHelp({ board: boardOnForHelp(), scheduled: scheduledOnForHelp() }));
  process.exit(0);
}

// Per-subcommand help must be handled before the subcommand branches below —
// otherwise `plannotator review --help` (commonly run by agents probing the
// CLI) falls through to local review mode and launches the browser UI,
// spawning a stray tab whose close injects a bogus "no feedback" signal.
// `inbox --help before-after` (inbox-help-before-after.ts): one topic of the guide, printed alone.
const inboxTopic = args[0] === "inbox" ? inboxHelpTopic(args.slice(1)) : null;
if (inboxTopic) {
  await writeWholeToStdout(`${inboxTopic}\n`);
  process.exit(0);
}
const helpSubcommand = isSubcommandHelpInvocation(args);
if (helpSubcommand) {
  // `inbox --help` is the Plannotator Inbox guide for agents (inbox-help.ts).
  const help =
    helpSubcommand === "inbox"
      ? inboxHelpText(inboxSelfCommand())!
      : formatSubcommandHelp(helpSubcommand);
  await writeWholeToStdout(`${help}\n`);
  process.exit(0);
}

exitOnUnknownSubcommand(args);

// `plannotator data-dir`: print the data directory and exit, creating
// nothing. Skills ask this instead of naming ~/.plannotator (#2305).
if (args[0] === "data-dir") {
  if (args.length > 1) {
    console.error(`plannotator data-dir takes no arguments.\n\n${DATA_DIR_COMMAND_USAGE}`);
    process.exit(2);
  }
  console.log(getPlannotatorDataDir());
  const unused = getUnusedPlannotatorDataDir();
  // Worded so no agent reads it as a folder to clean up: it may hold the
  // person's older plans and history.
  if (unused) {
    console.error(
      `Note: ${unused} also exists. It may hold older Plannotator data, so leave it alone: do not delete, move or write to it. Plannotator uses the folder above.`,
    );
  }
  process.exit(0);
}

// Read a caller-supplied unified diff for static patch mode (`--patch-file`).
/**
 * The active gh account could not see the PR and another signed-in account
 * can (#2157): say which one on stderr and answer that account's token env,
 * which this PR's own checkout steps (clone, git fetches) add to their env.
 * It is never put in process.env: the review's gh calls get it per repo from
 * the provider, and agent jobs from their launch PR (agent-jobs.ts), so the
 * browser opener, the update wrapper, Ask AI providers and gh calls for
 * another repo never see it. gh's own setting is never changed.
 */
function noteGhAccountForThisRun(access: PRAuthResult): Record<string, string> | undefined {
  if (access.notice) console.error(access.notice);
  return access.childEnv;
}

// "-" means stdin; file paths resolve against the given cwd. A read failure
// is a startup failure: exit 1 like every other review startup failure.
async function readStaticPatch(patchFile: string, cwd: string): Promise<{ rawPatch: string; gitRef: string }> {
  try {
    const rawPatch = patchFile === "-"
      ? await Bun.stdin.text()
      : await Bun.file(path.resolve(cwd, patchFile)).text();
    if (!rawPatch.trim()) {
      console.error("Static patch review requires non-empty unified-diff content.");
      process.exit(1);
    }
    return { rawPatch, gitRef: patchFile === "-" ? "stdin patch" : patchFile };
  } catch (err) {
    console.error(`Failed to read patch file: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

if (args[0] === "uninstall") {
  let options: ReturnType<typeof parseUninstallOptions>;
  try {
    options = parseUninstallOptions(rawArgs.slice(1));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error("Run 'plannotator uninstall --help' for usage.");
    process.exit(1);
  }

  const environment = createDefaultUninstallEnvironment();

  if (!options.dryRun && !options.yes) {
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
      console.error(
        "Uninstall requires confirmation. Re-run with --yes in a non-interactive shell.",
      );
      process.exit(1);
    }

    if (options.purge) {
      console.error(formatPurgeWarning(environment.dataDir));
    } else {
      console.error(
        `Local Plannotator data in ${environment.dataDir} will be preserved.`,
      );
    }

    const prompt = options.purge
      ? "Type 'purge' to permanently uninstall and delete local data: "
      : "Remove Plannotator-installed components? [y/N] ";
    const readline = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    let answer = "";
    try {
      answer = await readline.question(prompt);
    } finally {
      readline.close();
    }

    if (!isUninstallConfirmationAccepted(answer, options.purge)) {
      console.log("Uninstall cancelled.");
      process.exit(0);
    }
  } else if (options.purge && !options.dryRun) {
    console.error(formatPurgeWarning(environment.dataDir));
  }

  const result = await runPlannotatorUninstall(
    {
      purge: options.purge,
      dryRun: options.dryRun,
    },
    environment,
  );
  const formatted = formatUninstallResult(result);
  if (formatted) console.log(formatted);

  if (options.dryRun) {
    console.log("Dry run complete; no changes were made.");
  } else if (options.purge && result.ok) {
    console.log(`Known local Plannotator data was purged from ${result.dataDir}.`);
  } else if (!options.purge) {
    console.log(`Local Plannotator data was preserved in ${result.dataDir}.`);
  }

  process.exit(result.ok ? 0 : 1);
}

// `plannotator update [--check]`: the install script for the newest release,
// in the foreground (update-command.ts). Before the session registry and the
// auto-update trigger: it is not a session.
if (args[0] === "update") {
  process.exit(await runUpdateCommand(rawArgs.slice(rawArgs.indexOf("update") + 1), { currentVersion: getCliVersion() }));
}

// Internal: the POSIX update wrapper's download step (safe updates, step 1).
// This binary's own fetch downloads the install script and the expected
// checksums into a private temp dir and prints the dir (update-prepare.ts).
if (args[0] === "update-prepare") {
  process.exit(await runUpdatePrepareCommand(args.slice(1), { platform: process.platform }));
}

// Internal: the Inbox's compaction of one project's record files, at low
// priority (inbox-compact.ts). The name is INBOX_COMPACT_COMMAND.
if (args[0] === "inbox-compact") {
  process.exit(await runInboxCompactCommand(getCliVersion() ?? "dev"));
}

// Internal: the Inbox's saved index, written at low priority (inbox-index.ts). The name is INBOX_INDEX_COMMAND.
if (args[0] === "inbox-index") {
  process.exit(await runInboxIndexCommand());
}

// Internal: the Inbox's background download of a newer release, at low
// priority (update-stage.ts). The name is UPDATE_STAGE_COMMAND.
if (args[0] === "update-stage") {
  process.exit(await runUpdateStageCommand(args.slice(1), { platform: process.platform, dataDir: getPlannotatorDataDir() }));
}

// Internal: the detached Windows update's host. It runs the update wrapper in
// Windows PowerShell with a console that has no window (runUpdateHost). The
// name is UPDATE_HOST_COMMAND, spelled out for unknown-subcommand.test.ts.
if (args[0] === "update-host") {
  process.exit(await runUpdateHost());
}

// Internal: the daily check for Claude Code's companion plugin, in the detached
// child a CLI session started after claiming the day (claude-run-companion.ts).
// The name is RUN_COMPANION_COMMAND, spelled out for unknown-subcommand.test.ts.
if (args[0] === "claude-run-companion") {
  await runClaimedRunCompanion(runCompanionOptions(getPlannotatorDataDir(), createAgentEnvironment)).catch(() => undefined);
  process.exit(0);
}

if (args[0] === "install-runtime") {
  // Older installer scripts still make this call after replacing the binary.
  if (args[1] === "agent-terminal") process.exit(0);
  if (args[1] !== "call-flow") {
    console.error("Usage: plannotator install-runtime call-flow");
    process.exit(1);
  }
  const result = await installCallFlowRuntime();
  console.log(result.message);
  process.exit(result.ok ? 0 : 1);
}

// The Plannotator Inbox: a long-lived local server with its own registry
// (inbox/inbox.json). Dispatched before the session registry and the
// auto-update trigger below, which belong to review sessions.
if (args[0] === "inbox") {
  await runInboxCommand(args.slice(1), { htmlContent: inboxHtmlContent, json: jsonFlag });
}

if (isInteractiveNoArgInvocation(args, process.stdin.isTTY)) {
  console.log(formatInteractiveNoArgClarification());
  process.exit(0);
}

// Ensure session cleanup on exit
process.on("exit", () => unregisterSession());

// Opt-in auto-update (#1634). Only this compiled-CLI entry point arms it; the
// OpenCode and Pi servers never do. Both calls are no-ops for a dev/source run
// (no __CLI_VERSION__), and the check itself is scheduled, never awaited.
enableAutoUpdateNotice(getCliVersion());
// One stderr line after an interactive session when the machine knows of a
// newer release (update-check.ts, read from the cache: no network here), at
// most once a day. Only for a person at a terminal: never under --json or
// --hook, never when stderr is not a TTY (an agent's Bash call, a hook, the
// Claude Code mod's detached launch), and never inside an agent session.
let updateHintArmed = false;
process.on("exit", () => {
  if (!updateHintArmed || !process.stderr.isTTY) return;
  if (rawArgs.includes("--json") || rawArgs.includes("--hook")) return;
  if (process.env.CLAUDECODE || process.env.PLANNOTATOR_SESSION_TAG) return;
  try {
    const line = takeUpdateHint({
      current: getCliVersion(),
      enabled: resolveUpdateCheck(loadConfig()),
      now: Date.now(),
      managed: isManagedBinary(process.execPath),
    });
    if (line) process.stderr.write(`${line}\n`);
  } catch {}
});

function registerCliSession(info: SessionInfo): void {
  updateHintArmed = ["review", "annotate", "annotate-last", "last", "archive"].includes(args[0] ?? "");
  // The Claude Code mod tags its session (`claude-code:<session id>`) in the
  // environment every process it starts inherits, so a session it launched can
  // be matched back to it.
  const hostSession = process.env.PLANNOTATOR_SESSION_TAG;
  registerSession({
    ...info,
    ...(hostSession ? { hostSession } : {}),
    ...(hostReviewId ? { reviewId: hostReviewId } : {}),
  });
  scheduleAutoUpdateCheck(getCliVersion());
  // Claude Code's companion plugin, added by itself at most once a day, in a detached child (claude-run-companion.ts).
  startRunCompanionFromCli({
    ...runCompanionOptions(getPlannotatorDataDir(), createAgentEnvironment),
    version: getCliVersion(),
    invocation: updatePrepareInvocation(),
  });
  // The daily ping (packages/shared/daily-ping.ts): one per tool per UTC day,
  // in the background, never delaying the session. Archive and goal setup are
  // not counted.
  const pingTool = cliDailyPingTool(info.mode, args[0]);
  if (pingTool) {
    scheduleDailyPing({ version: getCliVersion(), tool: pingTool });
    // Usage totals (packages/shared/usage-report.ts): this tool ran today; send any past day's report in the background.
    noteUsageGroup(usageGroupOfTool(pingTool), { version: getCliVersion() });
    scheduleUsageReport({ version: getCliVersion() });
  }
}

// Route fatal signals through process.exit() so "exit" handlers run — by
// default a SIGINT/SIGTERM death skips them, leaking background-warmup
// children and stale `git worktree` registrations (the --local PR checkout
// cleanup below is registered on "exit"). `once` keeps a second Ctrl-C as a
// force-quit escape hatch if cleanup ever hangs. SIGHUP is deliberately NOT
// routed here: installing any SIGHUP listener overrides the ignored
// disposition `nohup` depends on, so a plain `nohup plannotator review &`
// must end up with no listener and survive terminal close. The --tailscale
// path installs its own SIGHUP→exit handler only once a serve mapping
// actually exists (enableTailscaleServe in
// packages/server/tailscale-serve.ts), which is the only case where terminal
// close would otherwise leak tailnet state.
//
// A session shown by an external presenter (packages/shared/presenter.ts)
// has its presentation dismissed first, bounded (server-shutdown.ts); with
// none open the first signal exits at once, as before. A second signal
// always exits at once, which keeps the force-quit escape hatch.
const signalExit = createSignalExit({ exit: (code) => process.exit(code) });
process.on("SIGINT", () => void signalExit("SIGINT"));
process.on("SIGTERM", () => void signalExit("SIGTERM"));

// Check if URL sharing is enabled (default: true)
const sharingEnabled = resolveSharingEnabled(loadConfig());

// Custom share portal URL for self-hosting
const shareBaseUrl = resolveShareBaseUrl();

// Paste service URL for short URL sharing
const pasteApiUrl = resolvePasteApiUrl();

// Detect calling agent from environment variables set by agent runtimes.
// The priority chain (and how to add an agent) is documented on detectOrigin.
const detectedOrigin: Origin = detectOrigin(process.env, originFlag);

type OpenCodeBridgeAgent = {
  name: string;
  description?: string;
  mode: string;
  hidden?: boolean;
};

type OpenCodeBridgeInput = {
  sharingEnabled?: unknown;
  shareBaseUrl?: unknown;
  pasteApiUrl?: unknown;
  agents?: unknown;
};

function parseOpenCodeBridgeInput<T extends object>(
  mode: string,
  inputJson: string,
): T & OpenCodeBridgeInput {
  try {
    return JSON.parse(inputJson) as T & OpenCodeBridgeInput;
  } catch (error) {
    console.error(`Failed to parse ${mode} input: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

function getBridgeSharingEnabled(input: OpenCodeBridgeInput): boolean {
  return typeof input.sharingEnabled === "boolean" ? resolveSharingEnabled(loadConfig(), process.env, input.sharingEnabled) : sharingEnabled;
}

function getBridgeShareBaseUrl(input: OpenCodeBridgeInput): string | undefined {
  return resolveShareBaseUrl(typeof input.shareBaseUrl === "string" ? input.shareBaseUrl : undefined);
}

function getBridgePasteApiUrl(input: OpenCodeBridgeInput): string | undefined {
  return resolvePasteApiUrl(typeof input.pasteApiUrl === "string" ? input.pasteApiUrl : undefined);
}

function normalizeOpenCodeBridgeAgents(value: unknown): OpenCodeBridgeAgent[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const agents = value
    .map((agent): OpenCodeBridgeAgent | null => {
      if (!agent || typeof agent !== "object") return null;
      const record = agent as Record<string, unknown>;
      if (typeof record.name !== "string" || !record.name) return null;
      return {
        name: record.name,
        ...(typeof record.description === "string" && { description: record.description }),
        mode: typeof record.mode === "string" ? record.mode : "primary",
        ...(typeof record.hidden === "boolean" && { hidden: record.hidden }),
      };
    })
    .filter((agent): agent is OpenCodeBridgeAgent => agent !== null);

  return agents.length > 0 ? agents : undefined;
}

function makeOpenCodeBridgeClient(agents: unknown) {
  const data = normalizeOpenCodeBridgeAgents(agents);
  if (!data) return undefined;

  return {
    app: {
      agents: async () => ({ data }),
    },
  };
}

function emitOpenCodeAnnotateOutcome(result: {
  feedback: string;
  exit?: boolean;
  approved?: boolean;
  selectedMessageId?: string;
  feedbackScope?: "message" | "messages";
  nothingToSend?: boolean;
  annotations?: unknown[];
}): void {
  // Additive: the plugin's decision heading names the count ("· 3 comments").
  const count = Array.isArray(result.annotations) ? { annotationCount: result.annotations.length } : {};
  if (result.approved) {
    console.log(JSON.stringify({
      decision: "approved",
      ...(result.feedback ? { feedback: result.feedback } : {}),
      // Approve-with-notes is about a message too: the plugin reads which one
      // to route the notes to the agent that wrote it (#1612).
      ...(result.selectedMessageId && { selectedMessageId: result.selectedMessageId }),
      ...(result.feedbackScope && { feedbackScope: result.feedbackScope }),
      ...count,
    }));
    return;
  }
  if (result.exit) {
    console.log(JSON.stringify({ decision: "dismissed" }));
    return;
  }
  console.log(JSON.stringify({
    decision: "annotated",
    feedback: result.feedback || "",
    ...(result.selectedMessageId && { selectedMessageId: result.selectedMessageId }),
    ...(result.feedbackScope && { feedbackScope: result.feedbackScope }),
    // Additive: a Done with nothing to send, which the bridge delivers as no turn (#1701).
    ...(result.nothingToSend === true && { nothingToSend: true }),
    ...count,
  }));
}

if (args[0] === "sessions") {
  // ============================================
  // SESSION DISCOVERY MODE
  // ============================================

  // Both lists remove stale entries as they read. OpenCode's in-process
  // servers are listed too, newest first with the rest.
  const sessions = [...listSessions(), ...(await listInProcessSessions("opencode"))].sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
  );

  if (args.includes("--clean")) {
    console.error(`Cleaned up stale sessions. ${sessions.length} active session(s) remain.`);
    process.exit(0);
  }

  const sessionsJson = jsonFlag;

  if (sessions.length === 0) {
    // --json: an empty list on stdout, so a script never parses a sentence.
    if (sessionsJson) console.log("[]");
    else console.error("No active Plannotator sessions.");
    process.exit(0);
  }

  const openIdx = args.indexOf("--open");
  if (openIdx !== -1) {
    // Open a session in the browser
    const nArg = args[openIdx + 1];
    const n = nArg ? parseInt(nArg, 10) : 1;
    const session = sessions[n - 1];
    if (!session) {
      console.error(`Session #${n} not found. ${sessions.length} active session(s).`);
      process.exit(1);
    }
    // false when nothing opened (PLANNOTATOR_BROWSER=none says why on its own
    // line, a failed launch is left to the URL): never claim a tab that isn't there.
    const opened = await openBrowser(session.url);
    console.error(opened
      ? `Opened ${session.mode} session in browser: ${session.url}`
      : `${session.mode} session: ${session.url}`);
    process.exit(0);
  }

  if (sessionsJson) {
    console.log(formatSessionsJson(sessions));
    process.exit(0);
  }

  // List sessions as a table (stderr, as before): mode, pn- id, project,
  // url, age and the FULL target, so same-named files are told apart.
  console.error(formatSessionsTable(sessions));
  process.exit(0);

} else if (args[0] === "setup-goal") {
  // ============================================
  // GOAL SETUP MODE
  // ============================================

  if (args[1] === "dir") {
    // Print the goal folder, made if missing. stdout carries the path alone, for $(...).
    try {
      console.log(ensureGoalDir(args[2] ?? ""));
    } catch (err) {
      console.error(
        `plannotator setup-goal dir: ${err instanceof Error ? err.message : String(err)}\n` +
          "Usage: plannotator setup-goal dir <slug>"
      );
      process.exit(1);
    }
    process.exit(0);
  }

  const stage = args[1] as GoalSetupStage | undefined;
  const bundlePath = args[2];

  if ((stage !== "interview" && stage !== "facts") || !bundlePath) {
    console.error(
      "Usage: plannotator setup-goal <interview|facts> <bundle.json | -> [--json]\n" +
        "       plannotator setup-goal dir <slug>"
    );
    process.exit(1);
  }

  let bundle: Awaited<ReturnType<typeof loadGoalSetupBundle>>;
  try {
    bundle = await loadGoalSetupBundle(stage, bundlePath);
  } catch (err) {
    console.error(
      `Failed to load goal setup bundle: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }

  const goalProject = (await detectProjectName()) ?? "_unknown";

  const server = await startGoalSetupServer({
    bundle,
    origin: detectedOrigin,
    htmlContent: planHtmlContent(),
    onReady: (url, isRemote, port) => handleGoalSetupServerReady(url, isRemote, port),
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "goal-setup",
    project: goalProject,
    startedAt: new Date().toISOString(),
    label: `goal-setup-${bundle.stage}-${bundle.goalSlug || goalProject}`,
  });

  const result = await server.waitForDecision();
  await Bun.sleep(800);
  // Awaited: an external presentation (packages/shared/presenter.ts) closes
  // before the process exits.
  await server.stop();

  if (result.exit) {
    console.log(JSON.stringify({ decision: "dismissed", stage: bundle.stage }));
  } else if (result.result) {
    const output = {
      decision: "submitted",
      stage: result.result.stage,
      result: result.result,
    };
    console.log(jsonFlag ? JSON.stringify(output) : JSON.stringify(output, null, 2));
  }
  process.exit(0);

} else if (args[0] === "review") {
  // ============================================
  // CODE REVIEW MODE
  // ============================================

  const reviewArgs = parseReviewArgs(args.slice(1));
  // Argument-shape failures (unknown/typo'd flags) refuse to start a session:
  // silently dropping them is how `--bse main` used to open a review as if
  // nothing happened. Review has no strict-gate mode, so this is exit 1 like
  // every other review startup failure.
  if (reviewArgs.errors.length > 0) {
    for (const parseError of reviewArgs.errors) console.error(parseError);
    console.error("Run 'plannotator review --help' for usage.");
    process.exit(1);
  }
  const urlArg = reviewArgs.prUrl;
  const reviewDirectory = resolveCliReviewDirectory(reviewArgs, process.env.PLANNOTATOR_CWD || process.cwd());
  let reviewCwd = reviewDirectory ?? process.cwd();
  const isPRMode = urlArg !== undefined;
  const useLocal = isPRMode && reviewArgs.useLocal;
  // Caller-pinned open state: `--base` / `--diff-type` seed this session only
  // (nothing is persisted). Pinned sessions advertise openStatePinned so the
  // client's mount effects don't auto-switch the diff away from the flags.
  const openStatePinned = reviewArgs.base !== undefined || reviewArgs.diffType !== undefined;
  let initialBaseFromFlags: string | undefined;
  let initialBaseExplicit = false;

  let rawPatch: string;
  let gitRef: string;
  let diffError: string | undefined;
  let initialFingerprint: Awaited<ReturnType<typeof prepareLocalReviewDiff>>["fingerprint"];
  let initialFileIdentities: Record<string, string> | undefined;
  let gitContext: Awaited<ReturnType<typeof prepareLocalReviewDiff>>["gitContext"] | undefined;
  let prMetadata: Awaited<ReturnType<typeof fetchPR>>["metadata"] | undefined;
  let prPatchIncomplete = false;
  let initialDiffType: DiffType | WorkspaceDiffType | undefined;
  let agentCwd: string | undefined;
  let worktreePool: WorktreePool | undefined;
  let worktreeCleanup: (() => void | Promise<void>) | undefined;
  let workspace: Awaited<ReturnType<typeof buildLocalWorkspaceReview>> | undefined;

  if (reviewArgs.patchFile) {
    const patch = await readStaticPatch(reviewArgs.patchFile, process.env.PLANNOTATOR_CWD || process.cwd());
    rawPatch = patch.rawPatch;
    gitRef = patch.gitRef;
    initialDiffType = "static-patch";
  } else if (isPRMode) {
    // --- PR Review Mode ---
    // The base comes from the pull request — the open-state flags always
    // error here (validated before any auth check or platform fetch).
    await resolveCliReviewOpenState(reviewArgs, {
      isPRMode: true,
      isWorkspace: false,
      resolvedDefaultDiffType: resolveDefaultDiffType(loadConfig()),
    });
    const prRef = parsePRUrl(urlArg);
    if (!prRef) {
      console.error(`Invalid PR/MR URL: ${urlArg}`);
      console.error("Supported formats:");
      console.error("  GitHub: https://github.com/owner/repo/pull/123");
      console.error("  GitLab: https://gitlab.com/group/project/-/merge_requests/42");
      console.error("  Bitbucket Cloud: https://bitbucket.org/workspace/repo/pull-requests/7");
      console.error("  Forgejo / Gitea: https://codeberg.org/owner/repo/pulls/5");
      process.exit(1);
    }

    const cliName = getCliName(prRef);
    const cliUrl = getCliInstallUrl(prRef);

    // The token of the gh account chosen for this PR, for its checkout steps below (#2157).
    let ghAccountEnv: Record<string, string> | undefined;
    try {
      ghAccountEnv = noteGhAccountForThisRun(await checkPRAuth(prRef));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // REST-only platforms (Bitbucket, Forgejo) have no CLI to be missing; their auth
      // error already names the env vars and token scopes to set.
      if (cliName && (msg.includes("not found") || msg.includes("ENOENT"))) {
        console.error(`${getPlatformLabel(prRef)} CLI (${cliName}) is not installed.`);
        console.error(`Install it from ${cliUrl}`);
      } else {
        console.error(msg);
      }
      process.exit(1);
    }

    console.error(`Fetching ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)} from ${getDisplayRepo(prRef)}...`);
    try {
      const pr = await fetchPR(prRef);
      rawPatch = pr.rawPatch;
      gitRef = `${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`;
      prMetadata = pr.metadata;
      prPatchIncomplete = pr.patchIncomplete ?? false;
    } catch (err) {
      console.error(err instanceof Error ? err.message : "Failed to fetch PR");
      process.exit(1);
    }

    // --local: create a local checkout with the PR head for full file access.
    // The checkout is built in the BACKGROUND — the platform diff is already
    // in hand, so the review server starts immediately. The pool entry starts
    // ready:false and flips to ready when the warmup completes; consumers that
    // need real files (agent jobs, full-stack diff, code-nav) await it via
    // pool.ensure().
    if (useLocal && prMetadata) {
      // Hoisted so catch block can clean up partially-created directories
      let localPath: string | undefined;
      let sessionDir: string | undefined;
      try {
        const repoDir = process.cwd();
        const identifier = `${getDisplayRepo(prMetadata).replace(/\//g, "-")}-${getPRNumber(prMetadata)}`;
        const suffix = Math.random().toString(36).slice(2, 8);
        // Resolve tmpdir to its real path — on macOS, tmpdir() returns /var/folders/...
        // but processes report /private/var/folders/... which breaks path stripping.
        sessionDir = path.join(realpathSync(tmpdir()), `plannotator-pr-${identifier}-${suffix}`);
        const prNumber = getPRNumber(prMetadata);
        localPath = path.join(sessionDir, "pool", `pr-${prNumber}`);
        // GitHub/GitLab: the PR head ref on origin. Forgejo: refs/pull/N/head on origin. Bitbucket: the source
        // branch, from the fork's URL when the PR comes from one.
        const headFetch = getPRHeadFetchSpec(prMetadata);
        const fetchRefStr = headFetch.ref;
        const headRemote = headFetch.remote ?? "origin";

        // Validate inputs from platform API to prevent git flag/path injection
        if (prMetadata.baseBranch.includes('..') || prMetadata.baseBranch.startsWith('-')) throw new Error(`Invalid base branch: ${prMetadata.baseBranch}`);
        if (!/^[0-9a-f]{40,64}$/i.test(prMetadata.baseSha)) throw new Error(`Invalid base SHA: ${prMetadata.baseSha}`);

        // Detect same-repo vs cross-repo (must match both owner/repo AND host)
        let isSameRepo = false;
        try {
          const remoteResult = await gitRuntime.runGit(["remote", "get-url", "origin"]);
          if (remoteResult.exitCode === 0) {
            const remoteUrl = remoteResult.stdout.trim();
            const currentRepo = parseRemoteUrl(remoteUrl);
            const prRepo = getDisplayRepo(prMetadata);
            const repoMatches = !!currentRepo && currentRepo.toLowerCase() === prRepo.toLowerCase();
            // Extract host from remote URL to avoid cross-instance false positives (GHE)
            const sshHost = remoteUrl.match(/^[^@]+@([^:]+):/)?.[1];
            const httpsHost = (() => { try { return new URL(remoteUrl).hostname; } catch { return null; } })();
            const remoteHost = (sshHost || httpsHost || "").toLowerCase();
            const prHost = prMetadata.host.toLowerCase();
            isSameRepo = repoMatches && remoteHost === prHost;
          }
        } catch { /* not in a git repo — cross-repo path */ }

        // Capture closure values — the warmup outlives this block.
        const warmupPath = localPath;
        const warmupSessionDir = sessionDir;
        const { baseBranch, baseSha, url: prUrl } = prMetadata;
        const prRepo = getDisplayRepo(prMetadata);
        const cloneCommand = getPRCloneCommand(prMetadata, localPath);
        // Validate repo identifier to prevent flag injection via crafted URLs
        if (/^-/.test(prRepo)) throw new Error(`Invalid repository identifier: ${prRepo}`);

        // Async spawn for background steps — spawnSync would block the event
        // loop and freeze the review server while cloning. Children are
        // tracked so a process exit mid-warmup can kill them instead of
        // letting an orphaned clone/fetch resurrect the removed session dir
        // or register a stale worktree after we're gone.
        const warmupProcs = new Set<ReturnType<typeof Bun.spawn>>();
        const runStep = async (
          cmd: string[],
          opts: { cwd?: string; env?: Record<string, string> } = {},
        ): Promise<{ exitCode: number; stderr: string }> => {
          const proc = Bun.spawn(cmd, {
            cwd: opts.cwd,
            // The chosen gh account's token goes last, so a GH_TOKEN the
            // person exported can't override it for this PR's checkout.
            env: ghAccountEnv ? childEnv({ ...opts.env, ...ghAccountEnv }) : (opts.env ?? childEnv()),
            stdout: "ignore",
            stderr: "pipe",
            windowsHide: true,
          });
          warmupProcs.add(proc);
          try {
            const [stderr, exitCode] = await Promise.all([
              new Response(proc.stderr).text(),
              proc.exited,
            ]);
            return { exitCode, stderr };
          } finally {
            warmupProcs.delete(proc);
          }
        };

        const warmup: Promise<PoolEntry> = isSameRepo
          ? (async () => {
              // ── Same-repo: fast worktree path (tracked spawns — see above) ──
              // Fetch base branch so origin/<baseBranch> is current for agent
              // diffs. Ensure baseSha is available (may fetch, which overwrites
              // FETCH_HEAD). Both MUST happen before the PR head fetch since
              // FETCH_HEAD is what worktree add uses — PR head fetch is last.
              const baseFetchRes = await runStep(["git", "fetch", "origin", "--", baseBranch], { cwd: repoDir });
              if (baseFetchRes.exitCode !== 0) throw new Error(`git fetch origin ${baseBranch} failed: ${baseFetchRes.stderr.trim()}`);
              // Best-effort baseSha availability — mirrors ensureObjectAvailable
              const catRes = await runStep(["git", "cat-file", "-t", baseSha], { cwd: repoDir });
              if (catRes.exitCode !== 0) await runStep(["git", "fetch", "origin", "--", baseSha], { cwd: repoDir });
              const headFetchRes = await runStep(["git", "fetch", headRemote, "--", fetchRefStr], {
                cwd: repoDir,
                // A fork URL fetch runs in the background: never prompt for credentials.
                ...(headFetch.remote ? { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } as Record<string, string> } : {}),
              });
              if (headFetchRes.exitCode !== 0) throw new Error(`git fetch ${headRemote} ${fetchRefStr} failed: ${headFetchRes.stderr.trim()}`);

              const addRes = await runStep(["git", "worktree", "add", "--detach", warmupPath, "FETCH_HEAD"], { cwd: repoDir });
              if (addRes.exitCode !== 0) throw new Error(`git worktree add failed: ${addRes.stderr.trim()}`);
              return { path: warmupPath, prUrl, number: prNumber, ready: true };
            })()
          : (async () => {
              // ── Cross-repo: shallow clone + fetch PR head ──
              // gh/glab repo clone doesn't accept --hostname, so the clone
              // command carries GH_HOST/GITLAB_HOST env overrides instead.
              const cloneEnv = cloneCommand.env
                ? { ...process.env, ...cloneCommand.env } as Record<string, string>
                : undefined;

              // Step 1: Fast skeleton clone (no checkout, depth 1 — minimal data transfer)
              const cloneResult = await runStep(cloneCommand.argv, { env: cloneEnv });
              if (cloneResult.exitCode !== 0) {
                throw new Error(`${cloneCommand.argv[0] === "git" ? "git clone" : `${cloneCommand.argv[0]} repo clone`} failed: ${cloneResult.stderr.trim()}`);
              }

              // Step 2: Fetch only the PR head ref (targeted, much faster than full fetch)
              const fetchResult = await runStep(
                ["git", "fetch", "--depth=200", headRemote, fetchRefStr],
                { cwd: warmupPath, ...(cloneCommand.env ? { env: cloneEnv } : {}) },
              );
              if (fetchResult.exitCode !== 0) throw new Error(`Failed to fetch PR head ref: ${fetchResult.stderr.trim()}`);

              // Step 3: Checkout PR head (critical — if this fails, worktree is empty)
              const checkoutResult = await runStep(["git", "checkout", "FETCH_HEAD"], { cwd: warmupPath });
              if (checkoutResult.exitCode !== 0) {
                throw new Error(`git checkout FETCH_HEAD failed: ${checkoutResult.stderr.trim()}`);
              }

              // Best-effort: create base refs so `git diff main...HEAD` and `git diff origin/main...HEAD` work
              const baseFetch = await runStep(["git", "fetch", "--depth=200", "origin", baseSha], { cwd: warmupPath });
              if (baseFetch.exitCode !== 0) console.error("Warning: failed to fetch baseSha, agent diffs may be inaccurate");
              await runStep(["git", "branch", "--", baseBranch, baseSha], { cwd: warmupPath });
              await runStep(["git", "update-ref", `refs/remotes/origin/${baseBranch}`, baseSha], { cwd: warmupPath });

              return { path: warmupPath, prUrl, number: prNumber, ready: true };
            })();

        // --local only provides a sandbox path for agent processes.
        // Do NOT set gitContext — that would contaminate the diff pipeline.
        agentCwd = localPath;

        // Pool starts with the initial PR as a not-ready entry; the seeded
        // warmup flips it to ready (or leaves it not-ready on failure).
        worktreePool = createWorktreePool(
          { sessionDir, repoDir, isSameRepo },
          { path: localPath, prUrl, number: prNumber, ready: false },
          warmup,
        );

        worktreeCleanup = async () => {
          if (isSameRepo && worktreePool) await worktreePool.cleanup(gitRuntime);
          try { rmSync(warmupSessionDir, { recursive: true, force: true }); } catch {}
        };
        process.once("exit", () => {
          // Best-effort sync cleanup: kill in-flight warmup children first so
          // an orphaned clone/fetch can't write into the dir we're removing,
          // then remove each pool worktree from git, then rm session dir.
          for (const proc of warmupProcs) { try { proc.kill(); } catch {} }
          if (isSameRepo) {
            try {
              for (const entry of worktreePool?.entries() ?? []) {
                Bun.spawnSync(["git", "worktree", "remove", "--force", entry.path], { cwd: repoDir, env: childEnv(), windowsHide: true });
              }
            } catch {}
            // Clear any registration left by a worktree add that completed
            // after the kill (or by a not-ready entry the loop can't see).
            try { Bun.spawnSync(["git", "worktree", "prune"], { cwd: repoDir, env: childEnv(), windowsHide: true }); } catch {}
          }
          try { Bun.spawnSync(["rm", "-rf", warmupSessionDir], { env: childEnv(), windowsHide: true }); } catch {}
        });

        console.error(isSameRepo
          ? "Preparing local worktree in the background..."
          : `Cloning ${prRepo} (shallow) in the background...`);
        warmup.then(
          () => console.error(`Local checkout ready at ${warmupPath}`),
          (err) => {
            console.error("Warning: local checkout failed — features needing local files (agents, full-stack diff) are limited");
            console.error(err instanceof Error ? err.message : String(err));
            try { rmSync(warmupSessionDir, { recursive: true, force: true }); } catch {}
          },
        );
      } catch (err) {
        console.error(`Warning: --local failed, falling back to remote diff`);
        console.error(err instanceof Error ? err.message : String(err));
        if (sessionDir) try { rmSync(sessionDir, { recursive: true, force: true }); } catch {}
        agentCwd = undefined;
        worktreePool = undefined;
        worktreeCleanup = undefined;
      }
    }
  } else {
    // --- Local Review Mode ---
    const config = loadConfig();
    const managedVcs = await detectManagedVcs(reviewCwd, reviewArgs.vcsType);
    if (reviewDirectory) reviewCwd = await managedVcs?.getRoot?.(reviewCwd) ?? reviewCwd;
    const forcedVcs = !!reviewArgs.vcsType && reviewArgs.vcsType !== "auto";

    if (managedVcs || forcedVcs) {
      const providerId = (managedVcs?.id ?? reviewArgs.vcsType) as
        | "git"
        | "gitbutler"
        | "jj"
        | "p4"
        | undefined;
      const openState = await resolveCliReviewOpenState(reviewArgs, {
        isPRMode: false,
        isWorkspace: false,
        providerId,
        resolvedDefaultDiffType: resolveDefaultDiffType(config),
        cwd: reviewCwd,
      });
      const diffResult = await prepareLocalReviewDiff({
        cwd: reviewCwd,
        vcsType: reviewArgs.vcsType,
        requestedDiffType: openState.requestedDiffType,
        requestedBase: openState.requestedBase,
        configuredDiffType: resolveDefaultDiffTypeFor(config, managedVcs?.id),
        hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
      });
      gitContext = diffResult.gitContext;
      initialDiffType = diffResult.diffType;
      rawPatch = diffResult.rawPatch;
      gitRef = diffResult.gitRef;
      diffError = diffResult.error;
      initialFingerprint = diffResult.fingerprint;
      // Forward the base the patch was actually computed against — without it
      // the server would serve this patch under the detected default: a
      // mixed-base review (wrong file-content fetches, wrong agent prompts).
      // Evolution diff opens on the change's previous state, not the line base.
      if (openState.requestedBase !== undefined || diffResult.diffType === "jj-evolog") initialBaseFromFlags = diffResult.base;
      initialBaseExplicit = openState.requestedBase !== undefined;
      initialFileIdentities = diffResult.fileIdentities;
    } else {
      // Multi-repo workspace review has no base parameter — the open-state
      // flags always error here.
      await resolveCliReviewOpenState(reviewArgs, {
        isPRMode: false,
        isWorkspace: true,
        resolvedDefaultDiffType: resolveDefaultDiffType(config),
      });
      workspace = await buildLocalWorkspaceReview(reviewCwd, {
        configuredDiffType: resolveDefaultDiffType(config),
        hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
      });
      if (workspace.repos.length === 0) {
        console.error("Not in a VCS repo and no nested Git/JJ/GitButler repositories were found.");
        process.exit(1);
      }
      rawPatch = workspace.rawPatch;
      gitRef = workspace.gitRef;
      diffError = workspace.error;
      initialDiffType = workspace.diffType;
      agentCwd = workspace.root;
    }
  }

  const reviewProject = (await detectProjectName(reviewCwd)) ?? "_unknown";
  // What this review is of, in full: named by the ready file, the registry
  // and every decision record, so a host never guesses it from words.
  const reviewTarget = reviewDecisionTarget({
    prUrl: urlArg,
    patchFile: reviewArgs.patchFile,
    cwd: reviewCwd,
    invocationCwd: process.env.PLANNOTATOR_CWD || process.cwd(),
  });
  setServerReadyTarget(reviewTarget);

  // Start review server (even if empty - user can switch diff types in local mode)
  const liveSession = reviewLiveSessionOf(process.env);
  const liveReviewKey = takeReviewLiveKey(process.env, !!reviewArgs.patchFile);
  // Who reads the decision, and whether they are gone (review-agent-watch.ts).
  // A review the Inbox opened from a live thread answers into that thread:
  // no agent to lose.
  const cliWatch = liveSession ? null : cliReviewAgentWatch();
  // In a T3 Code thread whose Claude T3 stopped, Send wakes the thread first
  // (review-t3-wake.ts).
  const t3Wake = reviewT3Wake(cliWatch);
  const agentWatch = t3Wake?.watch ?? cliWatch;
  const cliSessionBridge = createCliSessionBridge(detectedOrigin);
  const server = await startReviewServer({
    sessionBridge: cliSessionBridge,
    agentPresence: agentWatch ? () => agentWatch.presence() : undefined,
    reviveAgent: t3Wake?.revive,
    liveReviewAgent: reviewLiveTargetOf(process.env.PLANNOTATOR_SESSION_TAG),
    liveReviewKey,
    rawPatch,
    gitRef,
    patchCwd: reviewArgs.patchFile ? process.env.PLANNOTATOR_CWD || process.cwd() : undefined,
    error: diffError,
    origin: detectedOrigin,
    project: reviewProject,
    // `--title`: the tab names what the caller chose (#2289).
    title: sessionTitle,
    includeReviewDirectory: !!reviewDirectory,
    diffType: workspace ? (initialDiffType ?? workspace.diffType) : gitContext ? (initialDiffType ?? "unstaged") : initialDiffType,
    gitContext,
    initialBase: initialBaseFromFlags,
    initialBaseExplicit,
    openStatePinned,
    // `--no-git-remote-check` (#1553): session-only, and only ever a disable —
    // undefined leaves PLANNOTATOR_GIT_REMOTE_CHECK / config.gitRemoteCheck deciding.
    gitRemoteCheck: reviewArgs.gitRemoteCheck,
    // `--guide <id>`: checked at start; only the reader's URL carries it.
    guide: reviewArgs.guide,
    agentOnly: reviewArgs.agentOnly,
    initialFingerprint,
    initialFileIdentities,
    prMetadata,
    prPatchIncomplete,
    workspace,
    agentCwd,
    worktreePool,
    sharingEnabled,
    shareBaseUrl,
    // The approved branch below prints result.feedback after the prompt, so
    // this CLI's origins may see approve-carrying menu items (spec §6.4).
    approvalNotesSupported: supportsReviewApprovalNotes(detectedOrigin),
    htmlContent: reviewHtmlContent(),
    diagramEngine: loadEmbeddedDiagramEngine,
    semDiff: loadEmbeddedSemDiff,
    tailnetPublished: tailscaleFlag || cloudflareAccessFlag,
    onCleanup: worktreeCleanup,
    onReady: async (url, isRemote, port) => {
      if (cloudflareAccessFlag) {
        await handleCloudflareAccessReady(port, reviewArgs.guide, !!cliSessionBridge);
        return;
      }
      if (tailscaleFlag) {
        await handleTailscaleReady(port, reviewArgs.guide, !!cliSessionBridge);
        return;
      }
      await handleReviewServerReady(url, isRemote, port);

      if (isRemote && sharingEnabled && rawPatch) {
        await writeRemoteShareLink(rawPatch, shareBaseUrl, "review changes", "diff only").catch(() => {});
      }
    },
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "review",
    project: reviewProject,
    startedAt: new Date().toISOString(),
    label: isPRMode ? `${getMRLabel(prMetadata!).toLowerCase()}-review-${getDisplayRepo(prMetadata!)}${getMRNumberLabel(prMetadata!)}` : `review-${reviewProject}`,
    ...(reviewTarget ? { target: reviewTarget } : {}),
  });

  // Once its agent is gone the page says so and keeps every comment; a local
  // review ends when no tab has had it open for a while, keeping its draft.
  // A PR review never ends that way, unless it is agent-only: it can still post to GitHub/GitLab.
  // In a T3 thread the page is not told (a Send wakes the thread), but the
  // review still ends with no tab open (review-t3-wake.ts `endServer`).
  const stopAgentWatch = agentWatch
    ? endReviewWhenAgentGone(agentWatch, t3Wake ? t3Wake.endServer(server) : server, { noTabMs: isPRMode && !reviewArgs.agentOnly ? Infinity : noTabMsFromEnv(process.env) })
    : () => {};

  // Wait for user feedback
  const result = await server.waitForDecision();
  // A decision was taken: it is delivered below, whatever the agent does now.
  stopAgentWatch();

  // Give browser time to receive response and update UI
  await Bun.sleep(1500);

  // Cleanup (awaited: an external presentation closes before the exit)
  await server.stop();

  if (liveSession) {
    const words = reviewLiveDecisionWords(result);
    if (words) await postReviewLiveDecision(getPlannotatorDataDir(), liveSession, words);
  }

  // Output feedback (captured by slash command)
  result.feedback = withReviewDirectory(result.feedback, result.reviewDirectory);
  const output = buildReviewOutput(result, detectedOrigin);
  // The server names the target as it stands at decision time (an in-place
  // PR switch or a worktree diff moves it); a static patch keeps the file.
  publishHostResult(reviewHostResult(result, output, { target: result.target ?? reviewTarget }));
  console.log(jsonFlag ? JSON.stringify(output) : output.message);
  process.exit(0);

} else if (args[0] === "annotate") {
  // ============================================
  // ANNOTATE MODE
  // ============================================

  // Startup failures below fire after flag parsing, so under a strict flag they
  // must not exit 1 — that code means "the reviewer requested changes".
  function exitAnnotateStartupFailure(message: string): never {
    console.error(message);
    process.exit(
      annotateStartupFailureExitCode({
        requireApproval: requireApprovalFlag,
        resultFile,
      }),
    );
  }

  if (appFlag && staticFlag) {
    exitAnnotateStartupFailure("--app and --static are mutually exclusive");
  }

  const rawFilePath = args[1];
  if (!rawFilePath) {
    exitAnnotateStartupFailure("Usage: plannotator annotate <file.md | file.txt | file.html | https://... | folder/>  [--markdown] [--no-jina] [--app] [--static] [--gate] [--json] [--hook] [--require-approval] [--result-file <path>]");
  }

  // Use PLANNOTATOR_CWD if set (original working directory before script cd'd)
  const projectRoot = process.env.PLANNOTATOR_CWD || process.cwd();

  if (resultFile) {
    try {
      await assertResultPathAvailable(resultFile);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      // Startup validation error: the gate could not start.
      process.exit(STRICT_GATE_ERROR_EXIT_CODE);
    }
  }

  // Strict invocations (--require-approval / --result-file) take one target,
  // or only existing file paths (a review of several files); stdout carries
  // only the decision record. Same predicate as the exit-code path, so the
  // two cannot drift.
  const strictAnnotate = isStrictAnnotateInvocation({
    requireApproval: requireApprovalFlag,
    resultFile,
  });

  // Several arguments (#1182 tolerance, 0.29 bundles): slash-command hosts
  // forward raw user words verbatim, so with several tokens each one is
  // probed instead of blindly taking args[1]. The shared selection decides:
  // several existing file paths are ONE review in the typed order (a bundle);
  // a list of file paths with a missing one fails naming it; exactly one
  // token naming an existing target proceeds with it; several is an error
  // naming every candidate (never guess); two or more unresolvable words
  // become a handoff for the agent reading this output. Single-token
  // invocations run the unchanged pipeline and keep every legacy error (a
  // lone typo'd path stays "File not found" with exit 1), and unrecognized
  // dash-prefixed tokens disable tolerance entirely so a typo'd flag errors
  // the way it always did instead of being silently skipped.
  const targetTokens = args.slice(1);
  // Bare directory names only count as targets when they are the sole
  // argument; in multi-token mode a stray word matching a directory (or `.`)
  // must not hijack the fast path.
  const annotateProbe = (token: string) =>
    probeAnnotateToken(token, projectRoot, { bareDirectories: false });
  const resolveOne = (raw: string) =>
    resolveAnnotateTarget({
      rawFilePath: raw,
      projectRoot,
      noJina: cliNoJina,
      renderMarkdown: renderMarkdownFlag,
      forceApp: appFlag,
      forceStatic: staticFlag,
    });

  let resolution: Awaited<ReturnType<typeof resolveAnnotateTarget>> | null = null;
  if (targetTokens.length > 1) {
    const bundlePath = (token: string) => probeAnnotateBundlePath(token, projectRoot);
    const selection = selectAnnotateTokenTarget(targetTokens, annotateProbe, {
      bundlePath,
      pathExists: (token) => annotatePathExists(token, projectRoot),
    });
    if (selection.kind === "bundle") {
      // --app needs a URL, exactly as for a single file.
      if (appFlag) exitAnnotateStartupFailure(LIVE_APP_REQUIRES_URL_MESSAGE);
      const checked = resolveAnnotateBundleFiles(
        selection.files.map((file) => file.value),
        { convertHtml: renderMarkdownFlag },
      );
      if (!checked.ok) exitAnnotateStartupFailure(checked.message);
      console.error(`Files (${checked.files.length}): ${checked.files.map((file) => file.path).join(", ")}`);
      resolution = {
        ok: true,
        markdown: "",
        absolutePath: annotateBundleRoot(checked.files.map((file) => file.path)),
        annotateMode: "annotate-bundle",
        bundleFiles: checked.files,
        sourceConverted: false,
        isUrl: false,
      };
    } else if (selection.kind === "missing") {
      // A list of files with a typo in it: never review fewer files than
      // were named.
      exitAnnotateStartupFailure(buildMissingAnnotateFilesMessage(selection.missing));
    } else if (strictAnnotate) {
      if (selection.kind === "single" && targetTokens.every((token) => bundlePath(token) !== null)) {
        // The same file named twice (`a.md ./a.md`): that one file.
        resolution = await resolveOne(selection.candidate.value);
      } else {
        // Anything else is refused (extra words used to be ignored). Decided
        // by probe and stat only: nothing is fetched, probed live, or
        // reported as resolved before the refusal.
        if (annotateProbe(rawFilePath) === null) {
          exitAnnotateStartupFailure(`File not found: ${stripAtPrefix(rawFilePath)}`);
        }
        exitAnnotateStartupFailure(
          [
            `A strict annotate gate takes one target, or only existing file paths to review several files together. These arguments are neither: ${targetTokens.join(" ")}`,
            ANNOTATE_BUNDLE_HINT,
          ].join("\n"),
        );
      }
    } else if (!strictAnnotate && selection.kind === "single") {
      resolution = await resolveOne(selection.candidate.value);
    } else if (!strictAnnotate && selection.kind === "multiple") {
      // This CLI opens several file paths as one review; the hint says so
      // (and its presence is how a host tells this CLI from an older one).
      exitAnnotateStartupFailure(buildAmbiguousAnnotateArgsMessage(selection.candidates, { bundleHint: true }));
    } else if (!strictAnnotate && selection.kind === "none" && selection.words.length > 1) {
      // Content flags only: transport flags (--gate/--json/--hook) describe
      // this invocation's plumbing, and suggesting them would tell an agent
      // to start a blocking interactive gate from a plain re-run.
      const handoffFlags = [
        ...(renderMarkdownFlag ? ["--markdown"] : []),
        ...(cliNoJina ? ["--no-jina"] : []),
        ...(renderHtmlFlag ? ["--render-html"] : []),
      ];
      const message = buildUnresolvedAnnotateArgsMessage({
        words: selection.words,
        flags: handoffFlags,
        agentHandoff: true,
      });
      if (jsonFlag || hookFlag) {
        // Machine-readable stdout stays reserved for decision records; the
        // droid wrapper forwards stderr on failure.
        exitAnnotateStartupFailure(message);
      }
      // Plain mode: a non-zero exit from Claude Code's bash-substitution
      // skill prefix aborts the prompt before the model runs, so the handoff
      // must land on stdout with exit 0 to reach the agent at all.
      console.log(message);
      process.exit(0);
    }
    // "flagged" (unrecognized dash tokens) or a single unresolvable word:
    // fall through to the unchanged pipeline on args[1] so its legacy
    // failure surfaces verbatim.
  }

  if (resolution === null) {
    resolution = await resolveAnnotateTarget({
      rawFilePath,
      projectRoot,
      noJina: cliNoJina,
      renderMarkdown: renderMarkdownFlag,
      forceApp: appFlag,
      forceStatic: staticFlag,
    });
  }

  if (!resolution.ok) {
    exitAnnotateStartupFailure(resolution.message);
  }

  const {
    markdown,
    rawHtml,
    absolutePath,
    folderPath,
    annotateMode,
    sourceInfo,
    sourceConverted,
    isUrl,
    liveApp: liveAppResolved,
    bundleFiles,
  } = resolution;
  const bundlePaths = bundleFiles?.map((file) => file.path);

  // Remote hard-off (layer 1 of 3; the server throw and the proxy's
  // unconditional loopback bind are the others). No override env var exists
  // on purpose: a live proxy relays the user's authenticated dev app.
  if (liveAppResolved && isRemoteSession()) {
    exitAnnotateStartupFailure(LIVE_APP_REMOTE_MESSAGE);
  }

  // --tailscale is the same exposure in different clothes: the annotate
  // server stays loopback-bound but is published across the tailnet through
  // the serve proxy, so a live proxy would relay the user's authenticated
  // dev app to every tailnet peer. The server also enforces this.
  if (liveAppResolved && cloudflareAccessFlag) {
    exitAnnotateStartupFailure("Live app annotation is unavailable with --cloudflare-access. Run the same command without --cloudflare-access, or use --static to annotate a converted snapshot of the page.");
  }
  if (liveAppResolved && tailscaleFlag) {
    exitAnnotateStartupFailure(
      `Live app annotation is unavailable with --tailscale (the session is reachable across your tailnet). To annotate it live, ${tailscaleOptOut}; or use --static to annotate a converted snapshot of the page.`,
    );
  }

  const annotateProject = (await detectProjectName()) ?? "_unknown";
  // What this session is of, in full: named by the ready file, the registry,
  // the --json record and the host result, never guessed from the words.
  const annotateTarget = annotateDecisionTarget({ bundlePaths, folderPath, absolutePath });
  setServerReadyTarget(annotateTarget);

  // Start the annotate server (reuses plan editor HTML)
  const cliSessionBridge = createCliSessionBridge(detectedOrigin);
  const server = await startAnnotateServer({
    sessionBridge: cliSessionBridge,
    markdown,
    filePath: absolutePath,
    origin: detectedOrigin,
    mode: liveAppResolved ? "annotate-app" : annotateMode,
    liveApp: liveAppResolved
      ? {
          targetUrl: absolutePath,
          bridgeScript: BRIDGE_SCRIPT,
          bridgeBootstrap: LIVE_BRIDGE_BOOTSTRAP,
          annotationCss: ANNOTATION_HIGHLIGHT_CSS,
        }
      : undefined,
    folderPath,
    bundleFiles,
    sourceInfo,
    sourceConverted,
    // `--title`: the tab and the header name what the caller chose (#2289).
    title: sessionTitle,
    sharingEnabled,
    shareBaseUrl,
    pasteApiUrl,
    gate: gateFlag,
    approvalNotesSupported: supportsAnnotateApprovalNotes({
      gate: gateFlag,
      hook: hookFlag,
    }),
    clientLeaseSupported: supportsAnnotateClientLease({
      gate: gateFlag,
      json: jsonFlag,
      hook: hookFlag,
      isRemote: isRemoteSession(),
    }),
    rawHtml,
    renderHtml: !!rawHtml,
    convertHtml: renderMarkdownFlag,
    project: annotateProject,
    htmlContent: planHtmlContent(),
    tailnetPublished: tailscaleFlag || cloudflareAccessFlag,
    onReady: async (url, isRemote, port) => {
      if (cloudflareAccessFlag) {
        await handleCloudflareAccessReady(port, undefined, !!cliSessionBridge);
        return;
      }
      if (tailscaleFlag) {
        await handleTailscaleReady(port, undefined, !!cliSessionBridge);
        return;
      }
      await handleAnnotateServerReady(url, isRemote, port);

      if (isRemote && sharingEnabled) {
        if (rawHtml) {
          await writeRemoteShareLink("", shareBaseUrl, "annotate", "HTML document only", {
            rawHtml: inlineHtmlLocalAssets(rawHtml, absolutePath),
            pasteApiUrl,
          }).catch(() => {});
        } else if (markdown) {
          await writeRemoteShareLink(markdown, shareBaseUrl, "annotate", "document only").catch(() => {});
        }
      }
    },
  });

  if (server.liveProxyPort !== undefined) {
    console.error(`Live app: ${absolutePath} (proxy port ${server.liveProxyPort})`);
  }

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "annotate",
    project: annotateProject,
    startedAt: new Date().toISOString(),
    label: bundlePaths
      ? `annotate-${plannotatorBundleSubject(bundlePaths)}`
      : folderPath
        ? `annotate-${path.basename(folderPath)}`
        : `annotate-${isUrl ? hostnameOrFallback(absolutePath) : path.basename(absolutePath)}`,
    ...(targetText(annotateTarget) ? { target: targetText(annotateTarget) } : {}),
  });

  await completeAnnotateCommand({
    waitForDecision: server.waitForDecision,
    settleAfterDecision: () => Bun.sleep(1500),
    stopServer: server.stop,
    requireApproval: requireApprovalFlag,
    resultFile,
    target: annotateTarget,
    emitLegacyOutcome: (outcome) => {
      const hostContext: AnnotateHostContext = bundlePaths
        ? { kind: "bundle", bundlePaths, origin: detectedOrigin }
        : {
            kind: folderPath ? "folder" : isUrl ? "url" : "file",
            target: folderPath ?? absolutePath,
            origin: detectedOrigin,
          };
      publishHostResult(annotateHostResult(outcome, hostContext));
      emitAnnotateOutcome(outcome, { runtime: detectedOrigin, context: annotateContextLine(hostContext), target: annotateTarget });
    },
  });

} else if (args[0] === "annotate-last" || args[0] === "last") {
  // ============================================
  // ANNOTATE LAST MESSAGE MODE
  // ============================================

  const projectRoot = process.env.PLANNOTATOR_CWD || process.cwd();
  const stdinIdx = args.indexOf("--stdin");
  const stdinFlag = stdinIdx !== -1;
  if (stdinFlag) args.splice(stdinIdx, 1);
  const codexThreadId = process.env.CODEX_THREAD_ID;
  const isCodex = !!codexThreadId;
  const isDroid = detectedOrigin === "droid";
  const isCopilot = detectedOrigin === "copilot-cli";
  const isVibe = detectedOrigin === "mistral-vibe";
  const isDsh = detectedOrigin === "dsh";
  // DSH_SHELL is inherited by anything started from a DSH terminal, so only an
  // explicit PLANNOTATOR_ORIGIN=dsh skips the Copilot ancestor check below.
  const isExplicitDsh = isDsh && process.env.PLANNOTATOR_ORIGIN === "dsh";
  const isQwen = detectedOrigin === "qwen-code";
  const isZcode = detectedOrigin === "zcode";

  // Collect up to N recent assistant messages so the user can pick the right
  // one — defaults to the same selection as the legacy "last message"
  // behavior (index 0). Necessary because the newest transcript entry isn't
  // always the message the user intended to annotate (e.g., after /rewind).
  // 25 covers long conversations worth of rewinds without flooding the
  // picker; the list scrolls past this if more are shown.
  const RECENT_MESSAGES_LIMIT = 25;
  let lastMessage: RenderedMessage | null = null;
  let recentMessages: RenderedMessage[] = [];

  // Copilot CLI sets no env fingerprint, so detection matches ancestor pids
  // against session-state inuse locks (spawns ps). Only attempted when no
  // earlier branch claims the invocation.
  let copilotLockSessionDir: string | null = null;
  let copilotSessionDir: string | null = null;
  if (!stdinFlag && !isCodex && !isDroid && !isVibe && !isExplicitDsh && !isQwen && !isZcode) {
    copilotLockSessionDir = findCopilotSessionByAncestorPids();
    copilotSessionDir = copilotLockSessionDir ??
      (isCopilot ? findCopilotSessionForCwd(projectRoot) : null);
  }
  const copilotDetected = isCopilot || copilotSessionDir !== null;

  const hostMessagesPath = stdinFlag ? takeHostMessagesPath() : undefined;
  if (hostMessagesPath) {
    // A detached host (the Claude Code mod) wrote its recent assistant
    // messages, newest first, so the picker shows as on the transcript path.
    // stdin still carries the newest text for a CLI that predates the file.
    const loaded = readHostMessages(hostMessagesPath);
    if (!loaded.ok) {
      console.error(`Plannotator: ${loaded.error}.`);
      process.exit(1);
    }
    recentMessages = loaded.messages.map((m) => ({ ...m, lineNumbers: [] }));
    lastMessage = recentMessages[0] ?? null;
  } else if (stdinFlag) {
    const text = (await Bun.stdin.text()).trim();
    if (text) {
      lastMessage = { messageId: "stdin", text, lineNumbers: [] };
    }
  } else if (isDsh && !copilotLockSessionDir) {
    // DeepSeek Harness path: DSH_SESSION_ID names the calling agent's session;
    // its log lives under $DSH_HOME/sessions/<project>/<session>/. Checked
    // before Codex so PLANNOTATOR_ORIGIN=dsh wins over an inherited
    // CODEX_THREAD_ID. A Copilot CLI among our ancestors was started from a
    // DSH terminal and is the real caller, so its lock wins.
    const dshSessionId = process.env.DSH_SESSION_ID;
    const dshLog = dshSessionId ? findDshSessionLog(dshSessionId) : null;
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] DSH detected, session ID: ${dshSessionId ?? "(none)"}`);
      console.error(`[DEBUG] DSH selected log: ${dshLog ?? "(none)"}`);
    }
    if (dshLog) {
      recentMessages = getRecentDshMessages(dshLog, RECENT_MESSAGES_LIMIT);
      lastMessage = recentMessages[0] ?? null;
    } else {
      console.error(dshSessionId
        ? `No DeepSeek Harness session log for DSH_SESSION_ID=${dshSessionId} under ${path.join(resolveDshHome(), "sessions")}.`
        : "DSH_SESSION_ID is not set: run plannotator last from a DeepSeek Harness agent shell, or pass the message with --stdin.");
    }
  } else if (codexThreadId) {
    // Codex path: find rollout by thread ID
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Codex detected, thread ID: ${codexThreadId}`);
    }
    // A thread can span multiple rollout files; the newest segment may be
    // empty or aborted, so fall back until one yields a message (#1367).
    for (const rolloutPath of findCodexRolloutsByThreadId(codexThreadId)) {
      if (process.env.PLANNOTATOR_DEBUG) {
        console.error(`[DEBUG] Rollout: ${rolloutPath}`);
      }
      const recent = getRecentCodexMessages(rolloutPath, RECENT_MESSAGES_LIMIT, { beforeActiveTurn: true })
        .map((m) => ({ messageId: m.messageId, text: m.text, lineNumbers: [], timestamp: m.timestamp }));
      if (recent.length > 0) {
        recentMessages = recent;
        lastMessage = recent[0];
        break;
      }
    }
  } else if (isDroid) {
    // Droid/Factory path: resolve the current repo's session log from
    // ~/.factory/sessions/<cwd-slug>/*.jsonl. Factory does not expose the same
    // per-process session metadata files as Claude Code, so the best available
    // selector is "newest current-session candidate for this cwd", with an
    // ancestor walk fallback for users who `cd` into a subdirectory after
    // session start.
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Droid detected, project root: ${projectRoot}`);
    }

    const cwdLogs = findDroidSessionLogsForCwd(projectRoot);
    const ancestorLogs = cwdLogs.length === 0
      ? findDroidSessionLogsByAncestorWalk(projectRoot)
      : [];

    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Droid CWD session logs (mtime): ${cwdLogs.length ? cwdLogs.join(", ") : "(none)"}`);
      if (cwdLogs.length === 0) {
        console.error(`[DEBUG] Droid ancestor walk: ${ancestorLogs.length ? ancestorLogs.join(", ") : "(none)"}`);
      }
    }

    const droidLog = resolveDroidSessionLogForCwd(projectRoot);
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Droid selected log: ${droidLog ?? "(none)"}`);
    }
    if (droidLog) {
      recentMessages = getRecentRenderedMessages(droidLog, RECENT_MESSAGES_LIMIT);
      lastMessage = recentMessages[0] ?? null;
    }
  } else if (copilotDetected) {
    // Copilot path: prefer the session whose inuse lock an ancestor copilot
    // process holds; with the origin override and no lock match, fall back
    // to the cwd heuristic.
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Copilot detected, project root: ${projectRoot}`);
      console.error(`[DEBUG] Copilot ancestor lock session: ${copilotLockSessionDir ?? "(none)"}`);
      console.error(`[DEBUG] Copilot selected session: ${copilotSessionDir ?? "(none)"}`);
    }
    if (copilotSessionDir) {
      recentMessages = getRecentCopilotMessages(copilotSessionDir, RECENT_MESSAGES_LIMIT)
        .map((m) => ({ messageId: m.messageId, text: m.text, lineNumbers: [], timestamp: m.timestamp }));
      lastMessage = recentMessages[0] ?? null;
    }
  } else if (isVibe) {
    // Mistral Vibe path: resolve the session log for the current cwd from
    // $VIBE_HOME/logs/session/ (indexed by .session_index.json), then read
    // the most recent rendered assistant messages from messages.jsonl.
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Vibe detected, project root: ${projectRoot}`);
    }
    const vibeLog = resolveVibeSessionLogForCwd(projectRoot);
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Vibe selected log: ${vibeLog ?? "(none)"}`);
    }
    if (vibeLog) {
      recentMessages = getRecentVibeMessages(vibeLog, RECENT_MESSAGES_LIMIT)
        .map((m) => ({ messageId: m.messageId, text: m.text, lineNumbers: [], timestamp: m.timestamp }));
      lastMessage = recentMessages[0] ?? null;
    }
  } else if (isQwen) {
    // Qwen Code path: QWEN_CODE_PROJECT_DIR + QWEN_CODE_SESSION_ID (set for
    // the shell tool that runs this) name the session's log directly; the
    // fallback is the newest chat of the cwd's project (qwen-session.ts).
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Qwen Code detected, project root: ${projectRoot}`);
    }
    const qwenLog = findQwenSessionLog({ cwd: projectRoot });
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Qwen selected log: ${qwenLog ?? "(none)"}`);
    }
    if (qwenLog) {
      recentMessages = getRecentQwenMessages(qwenLog, RECENT_MESSAGES_LIMIT);
      lastMessage = recentMessages[0] ?? null;
    }
  } else if (isZcode) {
    // ZCode deletes the hook's transcript_path with the hook, so the Stop
    // hook's cache is the only durable copy (zcode-session.ts). A known
    // session never borrows an older session's reply.
    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] ZCode detected, project root: ${projectRoot}`);
    }
    recentMessages = readZcodeRecentMessages({
      dataDir: getPlannotatorDataDir(),
      cwd: projectRoot,
      sessionId: process.env.ZCODE_SESSION_ID,
      limit: RECENT_MESSAGES_LIMIT,
    });
    lastMessage = recentMessages[0] ?? null;
  } else {
    // Claude Code path: resolve session log
    //
    // Prefer precise session metadata. Heuristic cwd/ancestor fallbacks are
    // only safe when no metadata identifies the invoking session.

    if (process.env.PLANNOTATOR_DEBUG) {
      console.error(`[DEBUG] Project root: ${projectRoot}`);
      console.error(`[DEBUG] PPID: ${process.ppid}`);
    }

    /** Try each log path, return the first that yields a message. */
    function tryLogCandidates(label: string, getPaths: () => string[]): void {
      if (lastMessage) return;
      const paths = getPaths();
      if (process.env.PLANNOTATOR_DEBUG) {
        console.error(`[DEBUG] ${label}: ${paths.length ? paths.join(", ") : "(none)"}`);
      }
      for (const logPath of paths) {
        // Claude Code transcripts are trees: `/rewind` re-parents the next
        // message rather than truncating, so a file-order read returns
        // orphaned messages. Follow the id chain instead.
        const recent = getRecentRenderedMessages(logPath, RECENT_MESSAGES_LIMIT, {
          activeBranchOnly: true,
        });
        if (recent.length > 0) {
          recentMessages = recent;
          lastMessage = recent[0];
          return;
        }
      }
    }

    const resolution = resolveClaudeSessionLog({ cwd: projectRoot });
    if (resolution.status === "identified") {
      tryLogCandidates(
        `Claude session metadata (${resolution.source})`,
        () => resolution.logPath ? [resolution.logPath] : [],
      );
    } else if (resolution.status === "unavailable") {
      tryLogCandidates("CWD slug match (mtime)", () => findSessionLogsForCwd(projectRoot));
      tryLogCandidates("Directory ancestor walk", () => findSessionLogsByAncestorWalk(projectRoot));
    }
    if (!lastMessage) {
      const reason = describeClaudeSessionResolutionFailure(resolution);
      if (reason) console.error(reason);
    }
  }

  if (!lastMessage) {
    console.error(stdinFlag
      ? "No message content received on stdin."
      : isZcode
        ? "No ZCode assistant message cached yet. The ZCode Stop hook writes it after the agent finishes a reply; check that the Plannotator ZCode hooks are enabled, then run this again after the next reply."
        : "No rendered assistant message found in session logs.");
    process.exit(1);
  }

  if (process.env.PLANNOTATOR_DEBUG) {
    console.error(`[DEBUG] Found message ${lastMessage.messageId} (${lastMessage.text.length} chars)`);
  }

  const annotatedMessage = lastMessage;
  const annotateProject = (await detectProjectName()) ?? "_unknown";

  // Only ship the picker list when there's a choice to make. The client uses
  // its presence (length > 1) as the signal to render the picker UI.
  const pickerMessages = recentMessages.length > 1
    ? recentMessages.map((m) => ({ messageId: m.messageId, text: m.text, timestamp: m.timestamp }))
    : undefined;

  const lastOrigin = copilotDetected ? "copilot-cli" : detectedOrigin;
  const cliSessionBridge = createCliSessionBridge(lastOrigin);
  const server = await startAnnotateServer({
    sessionBridge: cliSessionBridge,
    markdown: annotatedMessage.text,
    filePath: "last-message",
    origin: lastOrigin,
    mode: "annotate-last",
    title: sessionTitle,
    sharingEnabled,
    shareBaseUrl,
    pasteApiUrl,
    gate: gateFlag,
    approvalNotesSupported: supportsAnnotateApprovalNotes({
      gate: gateFlag,
      hook: hookFlag,
    }),
    clientLeaseSupported: supportsAnnotateClientLease({
      gate: gateFlag,
      json: jsonFlag,
      hook: hookFlag,
      isRemote: isRemoteSession(),
    }),
    htmlContent: planHtmlContent(),
    recentMessages: pickerMessages,
    tailnetPublished: tailscaleFlag || cloudflareAccessFlag,
    onReady: async (url, isRemote, port) => {
      if (cloudflareAccessFlag) {
        await handleCloudflareAccessReady(port, undefined, !!cliSessionBridge);
        return;
      }
      if (tailscaleFlag) {
        await handleTailscaleReady(port, undefined, !!cliSessionBridge);
        return;
      }
      await handleAnnotateServerReady(url, isRemote, port);

      if (isRemote && sharingEnabled) {
        await writeRemoteShareLink(annotatedMessage.text, shareBaseUrl, "annotate", "message only").catch(() => {});
      }
    },
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "annotate",
    project: annotateProject,
    startedAt: new Date().toISOString(),
    label: `annotate-last`,
  });

  const result = await server.waitForDecision();

  await Bun.sleep(1500);

  await server.stop();

  publishHostResult(annotateHostResult(result, { kind: "last", origin: detectedOrigin }));
  emitAnnotateOutcome(result, { runtime: detectedOrigin });
  process.exit(0);

} else if (args[0] === "guide") {
  // ============================================
  // GUIDE TOOLS: list saved guides, export portable HTML, share links
  // ============================================
  // The guide CLI parses its own flags, and `--json` is one of them; `args`
  // had the annotate gate flags (`--json` included) stripped above, so hand
  // it everything after "guide" from the raw argv instead.
  const result = await runGuideCli(rawArgs.slice(rawArgs.indexOf("guide") + 1), process.env, process.env.PLANNOTATOR_CWD || process.cwd());
  // `guide export --out -` prints the whole Guided Review as HTML.
  if (result.stdout) await writeWholeToStdout(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.code);

} else if (args[0] === "archive") {
  // ============================================
  // ARCHIVE BROWSER MODE
  // ============================================

  const archiveProject = (await detectProjectName()) ?? "_unknown";

  const server = await startPlannotatorServer({
    plan: "",
    origin: detectedOrigin,
    mode: "archive",
    sharingEnabled,
    shareBaseUrl,
    htmlContent: planHtmlContent(),
    onReady: (url, isRemote, port) => handleServerReady(url, isRemote, port, { kind: "archive" }),
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "archive",
    project: archiveProject,
    startedAt: new Date().toISOString(),
    label: `archive-${archiveProject}`,
  });

  await server.waitForDone!();

  await Bun.sleep(500);
  await server.stop();
  process.exit(0);

} else if (args[0] === "opencode-plan") {
  // ============================================
  // OPENCODE PLUGIN PLAN REVIEW MODE
  // ============================================
  //
  // Internal CLI bridge used when the OpenCode plugin is running in a host
  // that cannot import Bun-only server modules directly.

  const inputJson = await Bun.stdin.text();
  const input = parseOpenCodeBridgeInput<{ plan?: unknown; timeoutSeconds?: unknown }>(
    "opencode-plan",
    inputJson,
  );

  const planContent = typeof input.plan === "string" ? input.plan : "";
  if (!planContent.trim()) {
    console.error("No plan content in opencode-plan input");
    process.exit(1);
  }

  const timeoutSeconds = input.timeoutSeconds === null
    ? null
    : typeof input.timeoutSeconds === "number" && Number.isFinite(input.timeoutSeconds) && input.timeoutSeconds > 0
      ? input.timeoutSeconds
      : null;

  const planProject = (await detectProjectName()) ?? "_unknown";
  const bridgeSharingEnabled = getBridgeSharingEnabled(input);
  const bridgeShareBaseUrl = getBridgeShareBaseUrl(input);
  const bridgePasteApiUrl = getBridgePasteApiUrl(input);
  const server = await startPlannotatorServer({
    plan: planContent,
    origin: "opencode",
    // The plugin's submit_plan executor turns an approval's feedback into the
    // approved-with-notes prompt (every plugin version that calls this).
    approvalNotesSupported: true,
    sharingEnabled: bridgeSharingEnabled,
    shareBaseUrl: bridgeShareBaseUrl,
    pasteApiUrl: bridgePasteApiUrl,
    htmlContent: planHtmlContent(),
    opencodeClient: makeOpenCodeBridgeClient(input.agents),
    onReady: async (url, isRemote, port) => {
      await handleServerReady(url, isRemote, port);

      if (isRemote && bridgeSharingEnabled) {
        await writeRemoteShareLink(planContent, bridgeShareBaseUrl, "review the plan", "plan only").catch(() => {});
      }
    },
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "plan",
    project: planProject,
    startedAt: new Date().toISOString(),
    label: `plan-${planProject}`,
  });

  let result: Awaited<ReturnType<typeof server.waitForDecision>>;
  try {
    result = await waitForPlanReviewDecision({
      waitForDecision: server.waitForDecision,
      timeoutMs: timeoutSeconds === null ? null : timeoutSeconds * 1000,
      timeoutResult: {
        approved: false,
        feedback: `[Plannotator] No response within ${timeoutSeconds} seconds. Port released automatically. Please call submit_plan again.`,
      },
    });
    await waitForPlanReviewCloseDelay(1500);
  } finally {
    await server.stop();
  }

  console.log(JSON.stringify({
    approved: result.approved,
    ...(result.feedback && { feedback: result.feedback }),
    ...(result.savedPath && { savedPath: result.savedPath }),
    ...(result.agentSwitch && { agentSwitch: result.agentSwitch }),
    ...(result.answersOnly && { answersOnly: true }),
  }));
  process.exit(0);

} else if (args[0] === "dsh-plan") {
  // ============================================
  // DEEPSEEK HARNESS PLAN REVIEW MODE
  // ============================================
  //
  // Internal CLI bridge used by the @plannotator/dsh plugin to answer DSH's
  // exit_plan_mode review. The stdin/stdout contract and the message
  // composition live in dsh-plan.ts.

  const parsed = parseDshPlanInput(await Bun.stdin.text());
  if (!parsed.ok) {
    console.error(parsed.error);
    process.exit(1);
  }
  const { plan: planContent, timeoutSeconds, cwd: planCwd } = parsed.input;
  if (planCwd) {
    try {
      process.chdir(planCwd);
    } catch (error) {
      console.error(`dsh-plan cannot use cwd ${planCwd}: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }

  const planProject = (await detectProjectName()) ?? "_unknown";
  const server = await startPlannotatorServer({
    plan: planContent,
    origin: "dsh",
    // The plugin steers the approved-with-notes message dsh-plan composes
    // into the agent after approving.
    approvalNotesSupported: true,
    sharingEnabled,
    shareBaseUrl,
    pasteApiUrl,
    htmlContent: planHtmlContent(),
    onReady: async (url, isRemote, port) => {
      await handleServerReady(url, isRemote, port);

      if (isRemote && sharingEnabled) {
        await writeRemoteShareLink(planContent, shareBaseUrl, "review the plan", "plan only").catch(() => {});
      }
    },
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "plan",
    project: planProject,
    startedAt: new Date().toISOString(),
    label: `plan-${planProject}`,
  });

  let result: Awaited<ReturnType<typeof server.waitForDecision>>;
  try {
    result = await waitForPlanReviewDecision({
      waitForDecision: server.waitForDecision,
      timeoutMs: timeoutSeconds === null ? null : timeoutSeconds * 1000,
      timeoutResult: {
        approved: false,
        feedback: dshPlanTimeoutFeedback(timeoutSeconds ?? 0),
      },
    });
    await waitForPlanReviewCloseDelay(1500);
  } finally {
    await server.stop();
  }

  console.log(JSON.stringify(composeDshPlanOutput(result)));
  process.exit(0);

} else if (args[0] === "opencode-review" || args[0] === "opencode-review-directory") {
  // ============================================
  // OPENCODE PLUGIN CODE REVIEW MODE
  // ============================================
  //
  // Internal structured CLI bridge used when the OpenCode plugin is running
  // in a host that cannot import Bun-only server modules directly.

  const inputJson = await Bun.stdin.text();
  const input = parseOpenCodeBridgeInput<{ arguments?: unknown; supportsApprovalNotes?: unknown; inboxSession?: unknown }>(
    "opencode-review",
    inputJson,
  );
  const reviewArgs = parseReviewArgs(typeof input.arguments === "string" ? input.arguments : "");
  // Same refusal as the direct `review` branch. Errors go to stderr so the
  // bridge's machine-readable stdout contract stays untouched.
  if (reviewArgs.errors.length > 0) {
    for (const parseError of reviewArgs.errors) console.error(parseError);
    console.error("Run 'plannotator review --help' for usage.");
    process.exit(1);
  }
  const urlArg = reviewArgs.prUrl;
  const reviewDirectory = resolveCliReviewDirectory(reviewArgs, process.env.PLANNOTATOR_CWD || process.cwd());
  let reviewCwd = reviewDirectory ?? (process.env.PLANNOTATOR_CWD || process.cwd());
  const isPRMode = urlArg !== undefined;
  // Caller-pinned open state (--base/--diff-type through the plugin's
  // verbatim rawArgs forward) — session-only seed, mirrors the direct
  // `review` branch.
  const openStatePinned = reviewArgs.base !== undefined || reviewArgs.diffType !== undefined;
  let initialBaseFromFlags: string | undefined;
  let initialBaseExplicit = false;

  let rawPatch: string;
  let gitRef: string;
  let diffError: string | undefined;
  let initialFingerprint: Awaited<ReturnType<typeof prepareLocalReviewDiff>>["fingerprint"];
  let initialFileIdentities: Record<string, string> | undefined;
  let userDiffType: DiffType | WorkspaceDiffType | undefined;
  let gitContext: Awaited<ReturnType<typeof prepareLocalReviewDiff>>["gitContext"] | undefined;
  let prMetadata: Awaited<ReturnType<typeof fetchPR>>["metadata"] | undefined;
  let prPatchIncomplete = false;
  let workspace: Awaited<ReturnType<typeof buildLocalWorkspaceReview>> | undefined;
  let agentCwd: string | undefined;

  if (reviewArgs.patchFile) {
    if (reviewArgs.patchFile === "-") {
      // The bridge's stdin carries the input JSON; a stdin patch has no
      // channel. Direct `plannotator review --patch-file -` remains the way.
      console.error("--patch-file - (stdin) is not available through the OpenCode bridge; pass a file path");
      process.exit(1);
    }
    const patch = await readStaticPatch(reviewArgs.patchFile, process.env.PLANNOTATOR_CWD || process.cwd());
    rawPatch = patch.rawPatch;
    gitRef = patch.gitRef;
    userDiffType = "static-patch";
  } else if (isPRMode) {
    await resolveCliReviewOpenState(reviewArgs, {
      isPRMode: true,
      isWorkspace: false,
      resolvedDefaultDiffType: resolveDefaultDiffType(loadConfig()),
    });
    const prRef = parsePRUrl(urlArg);
    if (!prRef) {
      console.error(`Invalid PR/MR URL: ${urlArg}`);
      process.exit(1);
    }

    console.error(`Fetching ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)} from ${getDisplayRepo(prRef)}...`);

    try {
      noteGhAccountForThisRun(await checkPRAuth(prRef));
    } catch (err) {
      const cliName = getCliName(prRef);
      console.error(err instanceof Error ? err.message : `${cliName} auth check failed`);
      process.exit(1);
    }

    try {
      const pr = await fetchPR(prRef);
      rawPatch = pr.rawPatch;
      gitRef = `${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`;
      prMetadata = pr.metadata;
      prPatchIncomplete = pr.patchIncomplete ?? false;
    } catch (err) {
      console.error(err instanceof Error ? err.message : `Failed to fetch ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`);
      process.exit(1);
    }
  } else {
    console.error("Opening code review UI...");

    const config = loadConfig();
    const managedVcs = await detectManagedVcs(reviewCwd, reviewArgs.vcsType);
    if (reviewDirectory) reviewCwd = await managedVcs?.getRoot?.(reviewCwd) ?? reviewCwd;
    const cwd = reviewCwd;
    const forcedVcs = !!reviewArgs.vcsType && reviewArgs.vcsType !== "auto";

    if (managedVcs || forcedVcs) {
      const providerId = (managedVcs?.id ?? reviewArgs.vcsType) as
        | "git"
        | "gitbutler"
        | "jj"
        | "p4"
        | undefined;
      const openState = await resolveCliReviewOpenState(reviewArgs, {
        isPRMode: false,
        isWorkspace: false,
        providerId,
        resolvedDefaultDiffType: resolveDefaultDiffType(config),
        cwd,
      });
      const diffResult = await prepareLocalReviewDiff({
        cwd,
        vcsType: reviewArgs.vcsType,
        requestedDiffType: openState.requestedDiffType,
        requestedBase: openState.requestedBase,
        configuredDiffType: resolveDefaultDiffTypeFor(config, managedVcs?.id),
        hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
      });
      gitContext = diffResult.gitContext;
      userDiffType = diffResult.diffType;
      rawPatch = diffResult.rawPatch;
      gitRef = diffResult.gitRef;
      diffError = diffResult.error;
      initialFingerprint = diffResult.fingerprint;
      // Evolution diff opens on the change's previous state, not the line base.
      if (openState.requestedBase !== undefined || diffResult.diffType === "jj-evolog") initialBaseFromFlags = diffResult.base;
      initialBaseExplicit = openState.requestedBase !== undefined;
      initialFileIdentities = diffResult.fileIdentities;
    } else {
      await resolveCliReviewOpenState(reviewArgs, {
        isPRMode: false,
        isWorkspace: true,
        resolvedDefaultDiffType: resolveDefaultDiffType(config),
        cwd,
      });
      workspace = await buildLocalWorkspaceReview(cwd, {
        configuredDiffType: resolveDefaultDiffType(config),
        hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
      });
      if (workspace.repos.length === 0) {
        console.error("Not in a VCS repo and no nested Git/JJ/GitButler repositories were found.");
        process.exit(1);
      }
      rawPatch = workspace.rawPatch;
      gitRef = workspace.gitRef;
      diffError = workspace.error;
      userDiffType = workspace.diffType;
      agentCwd = workspace.root;
    }
  }

  const bridgeSharingEnabled = getBridgeSharingEnabled(input);
  const bridgeShareBaseUrl = getBridgeShareBaseUrl(input);
  const reviewProject = (await detectProjectName(reviewDirectory ? reviewCwd : undefined)) ?? "_unknown";
  // What this review is of, in full: the ready file and the JSON record name
  // it, so the plugin's decision message never guesses it from words.
  const reviewTarget = reviewDecisionTarget({
    prUrl: urlArg,
    patchFile: reviewArgs.patchFile,
    cwd: reviewCwd,
    invocationCwd: process.env.PLANNOTATOR_CWD || process.cwd(),
  });
  setServerReadyTarget(reviewTarget);

  // The OpenCode plugin reads the decision off this process's stdout.
  const agentWatch = cliReviewAgentWatch();
  const cliSessionBridge = createCliSessionBridge(detectedOrigin);
  const server = await startReviewServer({
    sessionBridge: cliSessionBridge,
    agentPresence: agentWatch ? () => agentWatch.presence() : undefined,
    rawPatch,
    gitRef,
    patchCwd: reviewArgs.patchFile ? process.env.PLANNOTATOR_CWD || process.cwd() : undefined,
    error: diffError,
    origin: "opencode",
    liveReviewAgent: reviewLiveTargetOfOpenCode(input.inboxSession),
    project: reviewProject,
    includeReviewDirectory: !!reviewDirectory,
    diffType: isPRMode ? undefined : userDiffType,
    gitContext,
    initialBase: initialBaseFromFlags,
    initialBaseExplicit,
    openStatePinned,
    // `--no-git-remote-check` (#1553): session-only, and only ever a disable —
    // undefined leaves PLANNOTATOR_GIT_REMOTE_CHECK / config.gitRemoteCheck deciding.
    gitRemoteCheck: reviewArgs.gitRemoteCheck,
    guide: reviewArgs.guide,
    agentOnly: reviewArgs.agentOnly,
    initialFingerprint,
    initialFileIdentities,
    prMetadata,
    prPatchIncomplete,
    workspace,
    agentCwd,
    sharingEnabled: bridgeSharingEnabled,
    shareBaseUrl: bridgeShareBaseUrl,
    // Fail-closed approval-notes handshake: this branch's JSON record already
    // carries feedback on approve, but DELIVERY to the agent lives in the
    // independently-versioned plugin (buildReviewPromptFromBridgeOutcome,
    // spec §6.3 #3), so the advert requires the plugin's own stdin
    // declaration. An old plugin omits `supportsApprovalNotes`, the advert
    // stays false, and no approve-carrying item renders — a new binary can
    // never trick an old bridge into dropping a reviewer's note.
    approvalNotesSupported:
      supportsReviewApprovalNotes("opencode") && input.supportsApprovalNotes === true,
    htmlContent: reviewHtmlContent(),
    diagramEngine: loadEmbeddedDiagramEngine,
    semDiff: loadEmbeddedSemDiff,
    opencodeClient: makeOpenCodeBridgeClient(input.agents),
    onReady: (url, isRemote, port) => handleReviewServerReady(url, isRemote, port),
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "review",
    project: reviewProject,
    startedAt: new Date().toISOString(),
    label: isPRMode && prMetadata
      ? `${getMRLabel(prMetadata).toLowerCase()}-review-${getDisplayRepo(prMetadata)}${getMRNumberLabel(prMetadata)}`
      : `review-${reviewProject}`,
    ...(reviewTarget ? { target: reviewTarget } : {}),
  });

  const stopAgentWatch = agentWatch
    ? endReviewWhenAgentGone(agentWatch, server, { noTabMs: isPRMode && !reviewArgs.agentOnly ? Infinity : noTabMsFromEnv(process.env) })
    : () => {};

  const result = await server.waitForDecision();
  stopAgentWatch();
  await Bun.sleep(1500);
  await server.stop();

  console.log(JSON.stringify({
    decision: result.exit
      ? "dismissed"
      : result.approved
        ? "approved"
        : "annotated",
    approved: result.approved,
    isPRMode,
    // Always a boolean, so the plugin can tell "not a platform post" from an
    // older CLI that never sends the field (it then falls back to isPRMode).
    platform: result.platform === true,
    ...(result.feedback && { feedback: withReviewDirectory(result.feedback, result.reviewDirectory) }),
    ...(result.agentSwitch && { agentSwitch: result.agentSwitch }),
    // Additive: the plugin's decision heading names the count ("· 3 comments").
    ...(!result.exit && Array.isArray(result.annotations) && { annotationCount: result.annotations.length }),
    // Additive: what was reviewed, in full, for the decision message's Target
    // line, as the server shows it at decision time (after any PR switch).
    ...((result.target ?? reviewTarget) ? { target: result.target ?? reviewTarget } : {}),
  }));
  process.exit(0);

} else if (args[0] === "opencode-annotate-last") {
  // ============================================
  // OPENCODE PLUGIN ANNOTATE LAST MESSAGE MODE
  // ============================================

  const inputJson = await Bun.stdin.text();
  const input = parseOpenCodeBridgeInput<{
    gate?: unknown;
    recentMessages?: unknown;
  }>("opencode-annotate-last", inputJson);

  const recentMessages = Array.isArray(input.recentMessages)
    ? input.recentMessages
        .map((message): { messageId: string; text: string; timestamp?: string } | null => {
          if (!message || typeof message !== "object") return null;
          const record = message as Record<string, unknown>;
          if (typeof record.text !== "string" || !record.text.trim()) return null;
          return {
            messageId: typeof record.messageId === "string" && record.messageId
              ? record.messageId
              : crypto.randomUUID(),
            text: record.text,
            ...(typeof record.timestamp === "string" && { timestamp: record.timestamp }),
          };
        })
        .filter((message): message is { messageId: string; text: string; timestamp?: string } => message !== null)
    : [];

  const lastMessage = recentMessages[0] ?? null;
  if (!lastMessage) {
    console.error("No assistant message found in opencode-annotate-last input.");
    process.exit(1);
  }

  console.error("Opening annotation UI for last message...");

  const bridgeSharingEnabled = getBridgeSharingEnabled(input);
  const bridgeShareBaseUrl = getBridgeShareBaseUrl(input);
  const bridgePasteApiUrl = getBridgePasteApiUrl(input);
  const annotateProject = (await detectProjectName()) ?? "_unknown";
  const pickerMessages = recentMessages.length > 1 ? recentMessages : undefined;

  const server = await startAnnotateServer({
    markdown: lastMessage.text,
    filePath: "last-message",
    origin: "opencode",
    mode: "annotate-last",
    recentMessages: pickerMessages,
    sharingEnabled: bridgeSharingEnabled,
    shareBaseUrl: bridgeShareBaseUrl,
    pasteApiUrl: bridgePasteApiUrl,
    gate: input.gate === true,
    approvalNotesSupported: input.gate === true,
    // Same predicate as the CLI-flag branches, with this transport's inputs
    // mapped onto it: `gate` arrives on stdin JSON (cli-bridge.ts forwards
    // parseAnnotateArgs' `gate`); `json` is unconditionally true because
    // emitOpenCodeAnnotateOutcome is this branch's only output path and always
    // writes a structured decision record the bridge parses back; `hook` is
    // false because no flags are parsed here and no hook decision protocol is
    // emitted. Without this, `/plannotator-last --gate` under OpenCode hangs on
    // waitForDecision() forever once every review tab is abandoned — the exact
    // hang #1143 closed for the other three call sites.
    clientLeaseSupported: supportsAnnotateClientLease({
      gate: input.gate === true,
      json: true,
      hook: false,
      isRemote: isRemoteSession(),
    }),
    htmlContent: planHtmlContent(),
    onReady: (url, isRemote, port) => handleAnnotateServerReady(url, isRemote, port),
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "annotate",
    project: annotateProject,
    startedAt: new Date().toISOString(),
    label: "annotate-last",
  });

  const result = await server.waitForDecision();
  await Bun.sleep(1500);
  await server.stop();

  emitOpenCodeAnnotateOutcome(result);
  process.exit(0);

} else if (args[0] === "copilot-plan") {
  // ============================================
  // COPILOT CLI PLAN INTERCEPTION MODE
  // ============================================
  //
  // Called by preToolUse hook on EVERY tool call in Copilot CLI.
  // Must filter quickly and only activate for exit_plan_mode.
  // No output = allow the tool call to proceed.

  const eventJson = await Bun.stdin.text();
  let event: { toolName: string; toolArgs: string; cwd: string; timestamp: number; sessionId?: string };

  try {
    event = JSON.parse(eventJson);
  } catch {
    // Can't parse input — allow the tool call
    process.exit(0);
  }

  // FILTER: Only intercept exit_plan_mode
  if (event.toolName !== "exit_plan_mode") {
    process.exit(0); // No output = allow
  }

  // Find plan.md content (sessionId primary, newest plan.md fallback)
  const planContent = findCopilotPlanContent(event.sessionId);

  if (!planContent) {
    // No plan.md found — allow exit_plan_mode to proceed normally
    process.exit(0);
  }

  const planProject = (await detectProjectName()) ?? "_unknown";

  const server = await startPlannotatorServer({
    plan: planContent,
    origin: "copilot-cli",
    sharingEnabled,
    shareBaseUrl,
    pasteApiUrl,
    htmlContent: planHtmlContent(),
    onReady: async (url, isRemote, port) => {
      await handleServerReady(url, isRemote, port);

      if (isRemote && sharingEnabled) {
        await writeRemoteShareLink(planContent, shareBaseUrl, "review the plan", "plan only").catch(() => {});
      }
    },
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "plan",
    project: planProject,
    startedAt: new Date().toISOString(),
    label: `plan-${planProject}`,
  });

  const result = await server.waitForDecision();
  await Bun.sleep(1500);
  await server.stop();

  // Output Copilot CLI permission decision format
  if (result.approved) {
    console.log(JSON.stringify({
      permissionDecision: "allow",
    }));
  } else {
    const feedback = composePlanDeniedMessage("copilot-cli", undefined, {
      toolName: getPlanToolName("copilot-cli"),
      planFileRule: "",
      feedback: result.feedback || "Plan changes requested",
    }, { answersOnly: result.answersOnly });
    console.log(JSON.stringify({
      permissionDecision: "deny",
      permissionDecisionReason: feedback,
    }));
  }

  process.exit(0);

} else if (args[0] === "copilot-last") {
  // ============================================
  // COPILOT CLI ANNOTATE LAST MESSAGE MODE
  // ============================================

  const projectRoot = process.env.PLANNOTATOR_CWD || process.cwd();

  if (process.env.PLANNOTATOR_DEBUG) {
    console.error(`[DEBUG] Copilot CLI detected, project root: ${projectRoot}`);
  }

  // Prefer the session locked by an ancestor copilot process; the cwd
  // heuristic can pick a stale session when several exist for one repo.
  const lockSessionDir = findCopilotSessionByAncestorPids();
  if (process.env.PLANNOTATOR_DEBUG) {
    console.error(`[DEBUG] Ancestor lock session: ${lockSessionDir ?? "(none)"}`);
  }

  const sessionDir = lockSessionDir ?? findCopilotSessionForCwd(projectRoot);

  if (!sessionDir) {
    console.error("No Copilot CLI session found.");
    process.exit(1);
  }

  if (process.env.PLANNOTATOR_DEBUG) {
    console.error(`[DEBUG] Session dir: ${sessionDir}`);
  }

  const recent = getRecentCopilotMessages(sessionDir, 25);
  const msg = recent[0] ?? null;
  if (!msg) {
    console.error("No assistant message found in Copilot CLI session.");
    process.exit(1);
  }

  if (process.env.PLANNOTATOR_DEBUG) {
    console.error(`[DEBUG] Found message (${msg.text.length} chars)`);
  }

  const annotateProject = (await detectProjectName()) ?? "_unknown";
  const pickerMessages = recent.length > 1 ? recent : undefined;

  const server = await startAnnotateServer({
    markdown: msg.text,
    filePath: "last-message",
    origin: "copilot-cli",
    mode: "annotate-last",
    recentMessages: pickerMessages,
    sharingEnabled,
    shareBaseUrl,
    gate: gateFlag,
    approvalNotesSupported: supportsAnnotateApprovalNotes({
      gate: gateFlag,
      hook: hookFlag,
    }),
    clientLeaseSupported: supportsAnnotateClientLease({
      gate: gateFlag,
      json: jsonFlag,
      hook: hookFlag,
      isRemote: isRemoteSession(),
    }),
    htmlContent: planHtmlContent(),
    onReady: async (url, isRemote, port) => {
      await handleAnnotateServerReady(url, isRemote, port);

      if (isRemote && sharingEnabled) {
        await writeRemoteShareLink(msg.text, shareBaseUrl, "annotate", "message only").catch(() => {});
      }
    },
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "annotate",
    project: annotateProject,
    startedAt: new Date().toISOString(),
    label: `annotate-last`,
  });

  const result = await server.waitForDecision();
  await Bun.sleep(1500);
  await server.stop();

  emitAnnotateOutcome(result, { runtime: "copilot-cli" });
  process.exit(0);

} else if (args[0] === "improve-context") {
  // ============================================
  // IMPROVEMENT HOOK CONTEXT INJECTION MODE
  // ============================================
  //
  // Called by PreToolUse hook on EnterPlanMode.
  // Composes any enabled context sources (compound improvement hook,
  // PFM reminder) into a single additionalContext payload.
  // Nothing enabled = exit 0 silently (passthrough).

  await Bun.stdin.text();

  const hook = readImprovementHook("enterplanmode-improve");
  const pfmEnabled = loadConfig().pfmReminder === true;

  const context = composeImproveContext({
    pfmEnabled,
    improvementHookContent: hook?.content ?? null,
  });

  if (context === null) process.exit(0);

  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      additionalContext: context,
    },
  }));

  process.exit(0);

} else if (args[0] === "claude-mod-plan") {
  // ============================================
  // CLAUDE CODE MOD PLAN REVIEW (internal)
  // ============================================
  //
  // Started DETACHED by the Claude Code mod (apps/hook/hooks/mod/) after it
  // answered ExitPlanMode without blocking. Reads { plan, planFilePath?,
  // permissionMode?, revisionFile? } on stdin, accepts revisions through
  // `revisionFile` while the review is open, and publishes the decision
  // through the host result file (PLANNOTATOR_HOST_RESULT_FILE).

  const input = parseModPlanInput(await Bun.stdin.text());
  if (!input) {
    console.error("claude-mod-plan: expected { plan, planFilePath?, permissionMode?, revisionFile? } JSON on stdin");
    process.exit(1);
  }

  const planProject = (await detectProjectName()) ?? "_unknown";
  let currentPlan = input.plan;
  setServerReadyTarget(input.planFilePath);
  const server = await startPlannotatorServer({
    plan: input.plan,
    origin: "claude-code",
    planFilePath: input.planFilePath,
    permissionMode: input.permissionMode,
    // A chain under the session root's project is continued after a shell cd (#2197).
    historyRoot: input.projectRoot,
    planRevisions: true,
    // The mod delivers an approval's notes (planHostResult composes the
    // approved-with-notes prompt). The classic PermissionRequest hook below
    // cannot: its allow decision carries no message.
    approvalNotesSupported: true,
    // "Decide in Claude Code instead": only when the mod opts in (a session
    // where a person sees that dialog, and a mod that passes the call on) AND
    // the environment this CLI inherited from the session agrees (the one the
    // classic hook reads: the terminal CLI, not launched by the Inbox). Where
    // either cannot tell, no row.
    ...(input.hostDialog && claudeCodeDialogHere(process.env) ? { hostDialogApproval: true } : {}),
    sharingEnabled,
    shareBaseUrl,
    pasteApiUrl,
    htmlContent: planHtmlContent(),
    onReady: async (url, isRemote, port) => {
      await handleServerReady(url, isRemote, port);
      if (isRemote && sharingEnabled) {
        await writeRemoteShareLink(input.plan, shareBaseUrl, "review the plan", "plan only").catch(() => {});
      }
    },
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "plan",
    project: planProject,
    startedAt: new Date().toISOString(),
    label: `plan-${planProject}`,
    ...(input.planFilePath ? { target: input.planFilePath } : {}),
  });

  let lastRevisionSeq = 0;
  const revisionFile = input.revisionFile;
  const revisionTimer = revisionFile
    ? setInterval(() => {
        const revision = readModPlanRevision(revisionFile, lastRevisionSeq);
        if (!revision) return;
        lastRevisionSeq = revision.seq;
        const pushed = server.updatePlan(revision.plan);
        if (pushed) currentPlan = revision.plan;
        writeModPlanRevisionAck(revisionFile, pushed
          ? { seq: revision.seq, accepted: true, revision: pushed.revision, version: pushed.version, unchanged: pushed.unchanged }
          : { seq: revision.seq, accepted: false });
      }, 500)
    : null;

  const result = await server.waitForDecision();
  if (revisionTimer) clearInterval(revisionTimer);
  await Bun.sleep(1500);
  await server.stop();

  // updatePlan refuses once a decision is claimed, so `currentPlan` is the
  // exact text the reviewer decided on.
  const record = planHostResult(result, { approvedPlan: currentPlan, planFilePath: input.planFilePath });
  publishHostResult(record);
  console.log(JSON.stringify(record));
  process.exit(0);

} else {
  // ============================================
  // PLAN REVIEW MODE (default)
  // ============================================

  // Read hook event from stdin
  const eventJson = await Bun.stdin.text();
  if (!eventJson.trim()) {
    process.exit(0);
  }

  // An agent Plannotator's Ask AI started (PLANNOTATOR_ASK_AI_CHILD=1): no one
  // is there to review a plan. Every plan hook (Claude Code's ExitPlanMode,
  // the Codex Stop hook, Qwen Code, Gemini, Mistral Vibe) passes through with
  // no answer: no server, no browser, no Inbox.
  if (isAskAiChild(process.env)) {
    process.exit(0);
  }

  let event: Record<string, any>;
  try {
    event = JSON.parse(eventJson);
  } catch (e: any) {
    console.error(`Failed to parse hook event from stdin: ${e?.message || e}`);
    process.exit(1);
  }

  // The agent that ran this hook reads the decision from stdout: if it dies,
  // stop instead of holding the port open forever (orphan-plan-review.ts).
  exitWhenParentGone(takeHostResultPath() !== undefined);

  if (event.hook_event_name === "Stop") {
    const transcriptPath = typeof event.transcript_path === "string" && event.transcript_path
      ? event.transcript_path
      : null;
    // A thread can span multiple rollout files, but the Stop hook asks a
    // TURN-level question and the current turn can only live in the newest
    // segment. Take the first existing candidate only — never fall back to an
    // older segment: older segments routinely end with an already-decided
    // <proposed_plan>, so a fallback file's plan is stale by construction and
    // would reopen a settled plan review. resolveCodexStopPlan refuses a turn
    // id it cannot anchor in the file it was given, so this is belt and
    // braces — but it keeps the hook from even looking. Contrast the
    // annotate-last leg above, which asks a thread-level question and
    // correctly falls back across segments (#1367).
    const rolloutPaths = transcriptPath
      ? [transcriptPath]
      : process.env.CODEX_THREAD_ID
        ? findCodexRolloutsByThreadId(process.env.CODEX_THREAD_ID)
        : [];
    const rolloutPath = rolloutPaths.find((path) => existsSync(path)) ?? null;

    if (!rolloutPath) {
      process.exit(0);
    }

    // Absent `turn_id` means an older Codex (the field arrived in rust-v0.117.0)
    // and hands the lookup its rollout fallback; a PRESENT but unusable value is
    // a truncated or foreign payload and must still fail closed, so it is passed
    // through as a blank string rather than collapsed to "absent".
    const rawTurnId = event.turn_id;
    const { plan: latestPlan, skipReason, fallbackTurnId } = resolveCodexStopPlan(rolloutPath, {
      turnId: rawTurnId === undefined ? undefined : typeof rawTurnId === "string" ? rawTurnId : "",
      stopHookActive: !!event.stop_hook_active,
    });
    if (skipReason) {
      logCodexStopSkip(skipReason, { debug: process.env.PLANNOTATOR_DEBUG });
    }
    if (fallbackTurnId) {
      logCodexStopTurnIdFallback(fallbackTurnId);
    }

    if (!latestPlan?.text) {
      process.exit(0);
    }

    const planProject = (await detectProjectName()) ?? "_unknown";
    const server = await startPlannotatorServer({
      plan: latestPlan.text,
      origin: "codex",
      sharingEnabled,
      shareBaseUrl,
      pasteApiUrl,
      htmlContent: planHtmlContent(),
      onReady: async (url, isRemote, port) => {
        await handleServerReady(url, isRemote, port);

        if (isRemote && sharingEnabled) {
          await writeRemoteShareLink(latestPlan.text, shareBaseUrl, "review the plan", "plan only").catch(() => {});
        }
      },
    });

    registerCliSession({
      pid: process.pid,
      port: server.port,
      url: server.url,
      mode: "plan",
      project: planProject,
      startedAt: new Date().toISOString(),
      label: `plan-${planProject}`,
    });

    const result = await server.waitForDecision();
    await Bun.sleep(1500);
    await server.stop();

    if (result.approved) {
      console.log("{}");
    } else {
      console.log(
        JSON.stringify({
          decision: "block",
          reason: composePlanDeniedMessage("codex", undefined, {
            toolName: getPlanToolName("codex"),
            planFileRule: "",
            feedback: result.feedback || "Plan changes requested",
          }, { answersOnly: result.answersOnly }),
        })
      );
    }

    process.exit(0);
  }

  // Mistral Vibe: pre_tool hook matching exit_plan_mode. Vibe's tool takes
  // no args, so the plan is not in the payload — the pre_tool payload carries
  // transcript_path, and the resolver pins the plan this session wrote by
  // scanning that transcript (newest-by-mtime within a freshness window as
  // the fallback, else fail open). Detection is payload-based (pre_tool +
  // exit_plan_mode is unambiguous vs Claude/Gemini); PLANNOTATOR_ORIGIN=
  // mistral-vibe remains the manual override above.
  const isVibeExitPlanMode =
    event.hook_event_name === "pre_tool" && event.tool_name === "exit_plan_mode";
  if (isVibeExitPlanMode) {
    const vibeTranscript =
      typeof event.transcript_path === "string" ? event.transcript_path : undefined;
    const vibePlanContent = resolveLatestVibePlan({ transcriptPath: vibeTranscript });
    if (!vibePlanContent) {
      console.error(
        "No plan file found in $VIBE_HOME/plans. Vibe may not have written the plan yet, or VIBE_HOME is set to a non-default location."
      );
      // Fail open: empty stdout + exit 0 lets Vibe pass the tool through.
      process.exit(0);
    }

    const vibePlanProject = (await detectProjectName()) ?? "_unknown";
    const vibeServer = await startPlannotatorServer({
      plan: vibePlanContent,
      origin: "mistral-vibe",
      sharingEnabled,
      shareBaseUrl,
      pasteApiUrl,
      htmlContent: planHtmlContent(),
      onReady: async (url, isRemote, port) => {
        await handleServerReady(url, isRemote, port);
        if (isRemote && sharingEnabled) {
          await writeRemoteShareLink(vibePlanContent, shareBaseUrl, "review the plan", "plan only").catch(() => {});
        }
      },
    });

    registerCliSession({
      pid: process.pid,
      port: vibeServer.port,
      url: vibeServer.url,
      mode: "plan",
      project: vibePlanProject,
      startedAt: new Date().toISOString(),
      label: `plan-${vibePlanProject}`,
    });

    const vibeResult = await vibeServer.waitForDecision();
    await Bun.sleep(1500);
    await vibeServer.stop();

    if (vibeResult.approved) {
      console.log(JSON.stringify({ decision: "allow" }));
    } else {
      console.log(
        JSON.stringify({
          decision: "deny",
          reason: composePlanDeniedMessage("mistral-vibe", undefined, {
            toolName: getPlanToolName("mistral-vibe"),
            planFileRule: "",
            feedback: vibeResult.feedback || "Plan changes requested",
          }, { answersOnly: vibeResult.answersOnly }),
        })
      );
    }

    process.exit(0);
  }

  // Claude Code with the mod: an ExitPlanMode the mod already approved, whose
  // classic.PermissionRequest hook was skipped (an organization's plugin guard
  // seated above it, #2007). Answer the approval; never open a second review.
  // A record from "Decide in Claude Code instead" is no approval: no decision,
  // so Claude Code shows its own plan dialog (the mod passed the call on to
  // it); where nobody sees that dialog (`claudeCodeDialogHere` false, e.g.
  // resumed in an Inbox-launched background session), the review below.
  const modApproval = takeModPlanApproval(event, { dataDir: getPlannotatorDataDir(), now: Date.now() });
  if (modApproval && "toHostDialog" in modApproval) {
    if (claudeCodeDialogHere(process.env)) process.exit(0);
  } else if (modApproval) {
    console.log(
      JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: modApproval } })
    );
    process.exit(0);
  }

  // Plan review turned off for Claude Code: no decision, so Claude Code shows
  // its own dialog (or, where the host draws its own plan card, the mod's
  // marked `0` for this session: the host's card decides).
  if (
    event.hook_event_name === "PermissionRequest" &&
    event.tool_name === "ExitPlanMode" &&
    !resolvePlanReview(loadConfig(), planReviewEnvFor(modPlanReviewSwitch, event.session_id))
  ) {
    process.exit(0);
  }

  let planContent = "";
  let permissionMode = "default";
  let isGemini = false;
  let planFilename = "";

  // Qwen Code: PermissionRequest on exit_plan_mode, the plan inline (qwen-plan.ts).
  const isQwen = isQwenPlanPermissionRequest(event);

  // Detect harness: Gemini sends plan_filename (file on disk), Claude Code sends plan (inline)
  planFilename = isQwen ? "" : event.tool_input?.plan_filename || event.tool_input?.plan_path || "";
  isGemini = !!planFilename;

  // ZCode: the same PermissionRequest/ExitPlanMode pair and inline plan as
  // Claude Code; its origin comes from ZCODE_* or `--origin zcode`. A payload
  // that names another host (Qwen's exit_plan_mode, Gemini's plan_filename)
  // wins: a Qwen or Gemini session started from a ZCode terminal inherits the
  // ZCODE_* variables, and its own decision shape must stay its own.
  const isZcode = detectedOrigin === "zcode" && !isQwen && !isGemini;

  if (isQwen) {
    planContent = qwenPlanFromEvent(event);
  } else if (isGemini) {
    // Reconstruct full plan path from transcript_path and session_id:
    // transcript_path = <projectTempDir>/chats/session-...json
    // plan lives at   = <projectTempDir>/<session_id>/plans/<plan_filename>
    const projectTempDir = path.dirname(path.dirname(event.transcript_path));
    const planFilePath = path.join(projectTempDir, event.session_id, "plans", planFilename);
    planContent = await Bun.file(planFilePath).text();
  } else {
    planContent = resolveClaudePlan(event.tool_input);
  }

  // ZCode's mode vocabulary (plan/build/edit/yolo/guarded) does not map to
  // Claude Code's setMode values, and this hook never changes the host mode.
  permissionMode = isZcode ? "default" : event.permission_mode || "default";

  if (!planContent) {
    console.error("No plan content in hook event");
    process.exit(1);
  }

  const planProject = (await detectProjectName()) ?? "_unknown";

  const claudeCodeDialogHereNow =
    !isQwen &&
    !isGemini &&
    detectedOrigin === "claude-code" &&
    event.hook_event_name === "PermissionRequest" &&
    event.tool_name === "ExitPlanMode" &&
    claudeCodeDialogHere(process.env);

  // Start the plan review server
  const server = await startPlannotatorServer({
    plan: planContent,
    origin: isQwen ? "qwen-code" : isGemini ? "gemini-cli" : detectedOrigin,
    // No approvalNotesSupported: Claude Code's PermissionRequest allow carries
    // no message, Gemini CLI shows a systemMessage to the person, not the
    // model, Qwen Code ignores a hook's allow on exit_plan_mode, and ZCode's
    // allow carries no message, so notes sent with an approval would be lost.
    // Claude Code writes the plan to disk before the hook fires.
    planFilePath: isGemini || isQwen ? undefined : event.tool_input?.planFilePath,
    // Claude Code sets CLAUDE_PROJECT_DIR (the session's project root) for
    // hooks; a shell cd does not move it, so a chain under its project is
    // continued (#2197). Gemini CLI and Qwen Code set the same variable as an
    // alias: left out of the Claude Code check. Qwen's own QWEN_PROJECT_DIR
    // (the session's working directory) plays the same part for Qwen.
    historyRoot: isQwen
      ? process.env.QWEN_PROJECT_DIR || undefined
      : isZcode
        ? process.env.ZCODE_PROJECT_DIR || (typeof event.cwd === "string" ? event.cwd : undefined)
        : !isGemini && detectedOrigin === "claude-code" ? process.env.CLAUDE_PROJECT_DIR : undefined,
    permissionMode,
    // "Decide in Claude Code instead": this hook can give no decision, so
    // Claude Code shows its own plan dialog. Only for Claude Code's
    // ExitPlanMode in a session where a person sees that dialog
    // (`claudeCodeDialogHere`: not `claude -p`, an Agent SDK app, T3, the
    // desktop app, a panel host or an Inbox-launched background session).
    ...(claudeCodeDialogHereNow ? { hostDialogApproval: true } : {}),
    sharingEnabled,
    shareBaseUrl,
    pasteApiUrl,
    htmlContent: planHtmlContent(),
    onReady: async (url, isRemote, port) => {
      await handleServerReady(url, isRemote, port);

      if (isRemote && sharingEnabled) {
        await writeRemoteShareLink(planContent, shareBaseUrl, "review the plan", "plan only").catch(() => {});
      }
    },
  });

  registerCliSession({
    pid: process.pid,
    port: server.port,
    url: server.url,
    mode: "plan",
    project: planProject,
    startedAt: new Date().toISOString(),
    label: `plan-${planProject}`,
  });

  // Wait for user decision (blocks until approve/deny)
  const result = await server.waitForDecision();

  // Give browser time to receive response and update UI
  await Bun.sleep(1500);

  // Cleanup (awaited: an external presentation closes before the exit)
  await server.stop();

  // Output decision in the appropriate format for the harness
  if (isZcode) {
    // ZCode stops the turn on a denied ExitPlanMode; the deny message carries
    // the reviewer's feedback to the agent. No feedback file is written. An
    // approval is a bare allow (no updatedInput: unverified against ZCode; a
    // plan file edited after ZCode took its copy is approved as ZCode holds it).
    console.log(zcodePlanHookOutput(result));
  } else if (isQwen) {
    console.log(qwenPlanHookOutput(result));
  } else if (isGemini) {
    if (result.approved) {
      console.log(result.feedback ? JSON.stringify({ systemMessage: result.feedback }) : "{}");
    } else {
      console.log(
        JSON.stringify({
          decision: "deny",
          reason: composePlanDeniedMessage("gemini-cli", undefined, {
            toolName: getPlanToolName("gemini-cli"),
            planFileRule: buildPlanFileRule(getPlanToolName("gemini-cli"), planFilename),
            feedback: result.feedback || "Plan changes requested",
          }, { answersOnly: result.answersOnly }),
        })
      );
    }
  } else {
    // Claude Code: PermissionRequest hook decision
    if (result.toHostDialog) {
      // "Decide in Claude Code instead": no decision and no words, so Claude
      // Code shows its own plan dialog for this call (as with plan review off).
    } else if (result.approved) {
      const updatedPermissions = [];
      if (result.permissionMode) {
        updatedPermissions.push({
          type: "setMode",
          mode: result.permissionMode,
          destination: "session",
        });
      }

      console.log(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PermissionRequest",
            decision: {
              behavior: "allow",
              // Echo the original tool_input as updatedInput. Claude Code
              // >= 2.1.199 silently drops an allow decision for ExitPlanMode
              // (a tool requiring user interaction) when updatedInput is
              // absent, falling back to the built-in approval dialog. Carry
              // the reviewed plan so the approval names the version the user
              // saw, not a stale inline snapshot.
              updatedInput: { ...event.tool_input, plan: planContent },
              ...(updatedPermissions.length > 0 && { updatedPermissions }),
            },
          },
        })
      );
    } else {
      console.log(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PermissionRequest",
            decision: {
              behavior: "deny",
              message: composePlanDeniedMessage(detectedOrigin, undefined, {
                toolName: getPlanToolName(detectedOrigin),
                planFileRule: "",
                feedback: result.feedback || "Plan changes requested",
              }, { answersOnly: result.answersOnly }),
            },
          },
        })
      );
    }
  }

  process.exit(0);
}
