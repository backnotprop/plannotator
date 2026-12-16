/**
 * Code Review Server
 *
 * Provides a server implementation for code review with git diff rendering.
 * Follows the same patterns as the plan server.
 *
 * Environment variables:
 *   PLANNOTATOR_REMOTE - Set to "1"/"true" for remote, "0"/"false" for local
 *   PLANNOTATOR_PORT   - Fixed port or inclusive range (default: random locally, 19432 for remote)
 */

import { childPath } from "@plannotator/shared/child-env";
import { findCodexCli } from "@plannotator/shared/codex-cli";
import { createPackageChangesService, MAX_PACKAGE_FILE_BYTES, PACKAGE_CHECKOUT_WAIT_MS, prSettingsSource, REMOTE_PACKAGE_READS, waitAtMost } from "@plannotator/shared/package-changes-service";
import { parseDiffToFiles } from "@plannotator/core/diff-files";
import { homedir } from "node:os";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { decodePathSegment, MALFORMED_PATH_ERROR } from "@plannotator/shared/path-segment";
import { likelyAppHtmlEncoding, prewarmAppHtml } from "@plannotator/shared/app-html";
import { openPackedApp, packedAppResponse } from "@plannotator/shared/packed-app";
import {
  answerDiagramEngineRequest,
  createDiagramEngineAssets,
  isDiagramEngineRequest,
  type DiagramEngineSource,
} from "@plannotator/shared/diagram-engine-assets";
import {
  answerSemDiffRequest,
  createSemDiffAssets,
  isSemDiffRequest,
  type SemDiffSource,
} from "@plannotator/shared/sem-diff-assets";
import { answerSemDiffOpinionRequest, isSemDiffOpinionRequest } from "@plannotator/shared/sem-diff-opinion";
import { getPlannotatorDataDir as semDiffOpinionDataDir } from "@plannotator/shared/data-dir";
import { isRemoteSession, getServerHostname, startBunServerOnAvailablePort, buildAdvertisedUrl, getLocalUrlHostname } from "./remote";
import { isSshTunnelRequest, notePeer } from "./this-machine";
import { createRequestHostGuard } from "./request-host-guard";
import { withPlannotatorServerHeader } from "./plannotator-server-marker";
import { refuseCrossOriginWrite } from "./request-origin-guard";
import type { Origin } from "@plannotator/shared/agents";
import { type DiffType, type GitContext, runVcsDiff, getVcsFileContentsForDiff, getVcsFileBytesForDiff, listVcsFiles, getVcsDiffFingerprint, canStageFiles, stageFile, unstageFile, resolveVcsCwd, validateFilePath, getVcsContext, detectRemoteDefaultCompareTarget, resolveAvailableDiffType, vcsOwnsDiffType, vcsSupportsSnapshot, materializeVcsSnapshot, gitRuntime } from "./vcs";
import { basename, dirname, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { SingleFlight } from "@plannotator/shared/single-flight";
import {
  commitFamilyId,
  isSameCwdCommitSwitch,
  parseCommitDiffType,
  parseJjCommitDiffType,
  parseWorktreeDiffType,
  resolveBaseBranch,
  getSinceBaseSections,
  detectRemoteDefaultInfo,
  nextRemoteBaseCheckInterval,
  REMOTE_BASE_CHECK_INTERVAL_MS,
  isBinaryPatchFile,
  getFileBytesForDiff,
  listPatchFiles,
  STATIC_PATCH_DIFF_TYPE,
  type RemoteDefaultInfo,
  type SinceBaseSections,
} from "@plannotator/shared/review-core";
import {
  getGitButlerContextRevision,
  getGitButlerPatchFingerprint,
} from "@plannotator/shared/gitbutler-core";
import {
  getCommitDiffInfo,
  getJjCommitDiffInfo,
  listCommitHistory,
  listJjCommitHistory,
  resolveJjCommitRailBase,
  type CommitDiffInfo,
} from "@plannotator/shared/commit-history";
import { runtime as jjRuntime } from "./jj";
import { canonicalizeJjCommitDiffType } from "@plannotator/shared/jj-core";
import { resolvePoolCwd } from "@plannotator/shared/worktree-pool";
import {
  REVIEW_IMAGE_ENDPOINT,
  REVIEW_IMAGE_READ_CONCURRENCY,
  REVIEW_IMAGE_SIZES_ENDPOINT,
  createConcurrencyLimiter,
  handleReviewImageRequest,
  handleReviewImageSizesRequest,
  readPRImageSide,
  createLocalLfsImageReader,
  reviewImageSizesAdvert,
} from "@plannotator/shared/review-image";
import {
  REVIEW_MARKDOWN_IMAGE_ENDPOINT,
  handleReviewMarkdownImageRequest,
} from "@plannotator/shared/review-markdown-image";
import type { DiffSide, FileBytesRead } from "@plannotator/shared/review-core";
import { listGitSideFiles, readDiffSideBytes, resolveDiffSideSources, compareRepoPaths, type RepoFileListing } from "@plannotator/shared/review-core";
import {
  REPO_FILE_ENDPOINT,
  REPO_FILES_ENDPOINT,
  REPO_FILES_STREAM_ENDPOINT,
  REPO_FILES_SEARCH_ENDPOINT,
  createRepoListingCache,
  diffFileStates,
  findRepoOnDiskChanges,
  gitIgnoredEntries,
  gitLiveSignature,
  repoLiveMode,
  handleRepoFileRequest,
  handleRepoFilesRequest,
  handleRepoFilesSearchRequest,
  type RepoFileRead,
  type RepoFilesUnavailable,
} from "@plannotator/shared/repo-files";
import { createReviewRepoWatch } from "./review-repo-watch";
import { CallFlowService } from "@plannotator/shared/call-flow";
import { CallFlowInstallCoordinator, callFlowInstallOriginAllowed } from "@plannotator/shared/call-flow-install";
import type { CallFlowInstallCoordinatorOptions } from "@plannotator/shared/call-flow-install";
import { parseCallFlowInstallRequest, resolveCallFlowInstallTargets } from "@plannotator/shared/call-flow-languages";
import type { CallFlowResponse } from "@plannotator/shared/call-flow-types";
import {
  getPRDiffScopeOptions,
  getPRFullStackFingerprint,
  getPRStackInfo,
  resolveStackInfo,
  resolvePRFullStackBaseRef,
  runPRFullStackDiff,
  runPRLayerLocalDiff,
  checkoutPRHead,
  type PRDiffScope,
} from "@plannotator/shared/pr-stack";
import { type AgentJobInfo, REVIEW_OUTPUT_FAILED, getAgentJobAnnotationContext, markJobReviewFailed } from "@plannotator/shared/agent-jobs";
import { createCommitAvatarResolver } from "@plannotator/shared/commit-avatars";
import { detectGeneratedFiles, detectGeneratedFilesByName } from "@plannotator/shared/generated-files";
import { getRepoInfo } from "./repo";
import { createRefCardsWithLinear, refCardRouteResponse, refCardsTailnetAllowed, type RefRunner } from "./ref-cards";
import { handleImage, handleStarAsk, handleUsageCount, handleLaunchSwitch, handleUpload, handleAgents, handleServerReady, handleApiNotFound, handleFavicon, handleCustomThemesScript, customThemesPage, readDraftGenerationFromBody, readDraftGenerationFromUrl, missingDraftResponse, type OpencodeClient } from "./shared-handlers";
import { launchSwitchService } from "@plannotator/shared/launch-switch";
import { contentHash } from "./draft";
import { createReviewDraftSession, localGitDraftTargetKey, localReviewDraftKeys, prDraftTargetKey, type ReviewDraftKeys } from "@plannotator/shared/review-draft";
import { createReviewApproval, DECISION_IN_PROGRESS, SNAPSHOT_STALE, type ReviewSnapshot } from "@plannotator/shared/review-approval";
import { captureReviewProgress, handleReviewProgress } from "@plannotator/shared/review-progress";
import { createEditorAnnotationHandler } from "./editor-annotations";
import { createExternalAnnotationHandler } from "./external-annotations";
import { createAgentJobHandler } from "./agent-jobs";
import {
  composeCodexReviewPrompt,
  buildCodexCommand,
  generateOutputPath,
  parseCodexOutput,
  transformReviewFindings,
} from "./codex-review";
import { buildAgentReviewUserMessage, buildAgentReviewUserMessageForTarget, type WorkspaceReviewPromptContext } from "./agent-review-message";
import {
  composeClaudeReviewPrompt,
  buildClaudeCommand,
  parseClaudeStreamOutput,
  transformClaudeFindings,
} from "./claude-review";
import { createGuideSession, GUIDE_EMPTY_OUTPUT_ERROR } from "./guide/guide-review";
import { GuideShareError, shareGuide, unshareBeforeDelete, unshareGuide } from "./guide/guide-share";
import { createGuideStoreSession, normalizeGuideTitle, SAVED_GUIDE_ID_PREFIX, updateGuideShare } from "@plannotator/shared/guide-store";
import { assertReviewGuide, reviewReaderUrl } from "@plannotator/shared/review-guide-open";
import { resolveGuideShareUrl, resolveSharingEnabled } from "@plannotator/shared/config";
import {
  buildGuideSnapshot,
  createGuideHtml,
  detectGuideLanguages,
  guideExportFilename,
  resolveGuideViewerAssets,
  type GuideLaunchReview,
  type GuideSnapshot,
  type GuideSnapshotSource,
} from "@plannotator/shared/guide-format";
import { GUIDE_VIEWER_MANIFEST } from "@plannotator/shared/guide-viewer-manifest";
import {
  MARKER_ENGINES,
  resolveMarkerBinary,
  composeMarkerReviewPrompt,
  buildMarkerCommand,
  parseMarkerStreamOutput,
  reduceMarkerStream,
  transformMarkerFindings,
  makeMarkerNonce,
  extractMarkerNonce,
  type MarkerEngineId,
} from "./marker-review";
import { agentSwitchConfigToSave, agentToolSaveFailed, cookieHostConfigWrite, loadConfig, saveConfig, saveFirstRunSeen, detectGitUser, getServerConfig, parseDisplayOptionsConfig, parsePackageChangesConfig, parseReviewAnalysisConfig, resolveAIEnabled, resolvePackageLookup, resolveClaudeSandbox, resolveCursorSandbox, resolveFeedbackHistory, resolveGuideHistory, resolveGitRemoteCheck, resolveReviewProgress } from "./config";
import { getAutoUpdateAdvert, getUpdateAdvert, handleUpdateRoute } from "./auto-update";
import { appendFeedbackRecord, countChangedFiles, deriveFeedbackProject, type FeedbackDecision, type FeedbackReviewTarget } from "@plannotator/shared/feedback-archive";
import { isFaviconStyle, type FaviconStyle } from "@plannotator/shared/favicon";
import { type PRMetadata, type PRRef, type PRReviewFileComment, type PRStackTree, type PRListItem, fetchPR, fetchPRFileContent, fetchPRFileBytes, fetchPRTree, fetchPRContext, submitPRReview, parseFileLevelComments, parsePRReviewAction, fetchPRViewedFiles, markPRFilesViewed, fetchPRStack, fetchPRList, getPRUser, parsePRUrl, prRefFromMetadata, isSameProject, getDisplayRepo, getMRLabel, getMRNumberLabel, getPRNumber, prCommandRuntime } from "./pr";
import {
  PR_CONTEXT_HEARTBEAT_COMMENT,
  PR_CONTEXT_HEARTBEAT_INTERVAL_MS,
  createPRContextLiveCache,
  serializePRContextSSEEvent,
} from "@plannotator/shared/pr-context-live";
import {
  fetchPRArtifactContent,
  fetchPRArtifactDocument,
  PRArtifactDocumentError,
} from "@plannotator/shared/pr-artifact-document";
import { agentToolHostForServer, createAIRuntime } from "./ai-runtime";
import { assertTestHome } from "./test-home-guard";
import { handleHostControl, resolveHostControlToken, type HostControl } from "./host-control";
import { createReviewLiveRoute } from "./review-live-route";
import type { ReviewLiveTarget } from "@plannotator/shared/review-live";
import { refuseTailnetPeer, sessionTailnetAudience, sessionTailnetGate } from "./session-tailnet";
import { countUnsentDraftComments, hostSessionClosedEvent } from "@plannotator/shared/host-control";
import { agentRefusal, oneReviveAtATime, type AgentPresence, type ReviveAgent } from "@plannotator/shared/review-agent-gone";
import { checkServerSession, createServerSessionNonce, serverSessionMismatchBody } from "@plannotator/shared/server-session";
import { isAIEndpointPath, isLongLivedAIEndpointPath, type AIEndpoints, type SessionBridge } from "@plannotator/ai";
import { isWSL } from "./browser";
import { takePresentation } from "@plannotator/shared/presenter";
import type { ServerReadyOptions } from "./shared-handlers";
import { getExtraMarkdownExtensions } from "@plannotator/shared/resolve-file";
import { handleOpenInApps, handleOpenIn } from "./open-in";
import { resolveWorkspaceFilePath, type LocalWorkspaceReview, type WorkspaceDiffType } from "./review-workspace";
import { handleCodeNavResolve, handleCodeNavHover, extractChangedFiles } from "./code-nav";
import { readRepoFile, repoFileErrorBody, REPO_FILE_ERROR_STATUS } from "@plannotator/shared/repo-file";
import { readRepoWorkingTreeFile } from "@plannotator/shared/repo-files-node";
import { decodeBunText } from "./git";
import { describeEnableSkillError, resolveRequestedReviewProfile, listAllSkills, listReviewProfiles, enableReviewSkill, repoKeyOf } from "./review-skill-loader";
import { decodeSkillId, NO_REVIEW_SUBJECT, type ReviewSubject } from "@plannotator/shared/skill-sources";
import { readGuideInstructions, writeGuideInstructions } from "@plannotator/shared/guide-instructions-store";
import {
  BUILTIN_DEFAULT_PROFILE,
  profileHasCustomSection,
  type ReviewProfilesResponse,
} from "@plannotator/shared/review-profiles";

// Review ingestion completion semantics (REVIEW_OUTPUT_FAILED,
// markJobReviewFailed) now live in @plannotator/shared/agent-jobs.

// Re-export utilities
export { isRemoteSession, getServerPort } from "./remote";
export { openBrowser } from "./browser";
export { type DiffType, type DiffOption, type GitContext, type WorktreeInfo } from "./vcs";
export { type PRMetadata } from "./pr";
/** handleServerReady for a code review: an external presenter is told `kind: "review"`. */
export function handleReviewServerReady(
  url: string,
  isRemote: boolean,
  port: number,
  options: ServerReadyOptions = {},
): Promise<void> {
  return handleServerReady(url, isRemote, port, { ...options, kind: "review" });
}

// --- Types ---

export interface ReviewServerOptions {
  /** Tests only: how many paths All files sends whole before serving one folder at a time. */
  repoFilesLazyThreshold?: number;
  /** Tests only: how often a polled live listing looks (default `REPO_LIVE_POLL_MS`). */
  repoLivePollMs?: number;
  /** Tests only: the Call flow install and Node preflight, so a test never starts a real install. */
  callFlowInstall?: Pick<CallFlowInstallCoordinatorOptions, "install" | "preflight">;
  /** "Ask this session": the host bridge to the agent session that opened this review (see packages/ai/session-bridge.ts). */
  sessionBridge?: SessionBridge;
  /**
   * The token `/api/host/status` and `/api/host/close` accept (see
   * packages/shared/host-control.ts). Default: the pull-bridge token the host
   * launched the CLI with; off in remote mode either way.
   */
  hostControlToken?: string;
  /**
   * The session is loopback-bound but published across the user's tailnet
   * (--tailscale), so its browser may be on another device: the app page is
   * served compressed, as in remote mode (#1617).
   */
  tailnetPublished?: boolean;
  /** Tests: run the hover cards' `gh` / `glab` through this instead of the real ones (ref-cards.ts). */
  refRunner?: RefRunner;
  /** Raw git diff patch string */
  rawPatch: string;
  staticPatchSha256?: string;
  initialHideWhitespace?: boolean;
  /** Git ref used for the diff (e.g., "HEAD", "main..HEAD", "--staged") */
  gitRef: string;
  /** Error message if git diff failed */
  error?: string;
  /** `--patch-file` only: the directory the review was started from, scoping its durable viewed marks. */
  patchCwd?: string;
  /** The caller's `--title` (#2289): the whole tab title, in place of `<repo> · Code Review`. Absent: unchanged. */
  title?: string;
  /** HTML content to serve for the UI */
  htmlContent: string;
  /**
   * Code review's diagram engine files (apps/review/diagram-engine), or a
   * function that reads them on first need. With them the server advertises
   * `diagramEngine` on `/api/diff` and serves the files under
   * `/assets/diagram-engine/`, and Markdown previews and guide overviews draw
   * Mermaid and Graphviz fences; without them (absent, or the read answers
   * null) the fences show as code. See @plannotator/shared/diagram-engine-assets.
   */
  diagramEngine?: DiagramEngineSource;
  semDiff?: SemDiffSource;
  /** Origin identifier for UI customization */
  origin?: Origin;
  /** Current diff type being displayed */
  diffType?: DiffType | WorkspaceDiffType;
  /** Git context with branch info and available diff options */
  gitContext?: GitContext;
  /** Local parent directory containing multiple child VCS repositories. */
  workspace?: LocalWorkspaceReview;
  /**
   * Initial base branch the caller used to compute `rawPatch`. When a caller
   * overrides the detected default (e.g. Pi's `openCodeReview` accepting a
   * custom `defaultBranch`), this must be forwarded so the server's internal
   * `currentBase` state, the `/api/diff` response, and downstream agent
   * prompts stay consistent with the patch that's already on screen.
   */
  initialBase?: string;
  /**
   * The caller pinned `initialBase` deliberately (a `--base` flag / an
   * explicit programmatic choice), not merely as the base its initial patch
   * happened to use. Seeds `baseExplicitlyChosen`: canonicalization off,
   * startup upgrade suppressed. Additive and opt-in — Pi's plain
   * forward-the-local-name-and-let-it-upgrade behavior is unchanged without
   * it.
   */
  initialBaseExplicit?: boolean;
  /**
   * The caller pinned this session's opening diff type and/or base (CLI
   * flags). Echoed on `/api/diff` so the client must not auto-switch the diff
   * on mount, and must not self-heal the persisted panel-view pair: the caller
   * already answered that question for this session, and the answer is
   * deliberately not persisted.
   */
  openStatePinned?: boolean;
  /**
   * `review --guide <id>`: a guide saved for this review. Checked at start
   * (`ReviewGuideError` when it is not on this review's shelf); the URL
   * `onReady` gets then carries `?guide=<id>`, the returned `url` stays bare.
   */
  guide?: string;
  /** Freshness token captured atomically with the initial provider patch. */
  initialFingerprint?: string;
  initialFileIdentities?: Record<string, string>;
  /** Whether URL sharing is enabled (default: true) */
  sharingEnabled?: boolean;
  /**
   * Whether this session's decision consumer delivers approve-time feedback
   * (decision-control spec §6.4). Echoed as `approvalNotesSupported` on every
   * diff payload (`/api/diff`, `/api/diff/switch`, `/api/pr-diff-scope`,
   * `/api/pr-switch`) so the advert survives a diff switch; the client gates
   * its approve-carrying menu items on it. Default false — a caller that does
   * not pass it (an older consumer whose approved branch still discards
   * `result.feedback`) advertises "not capable" and the client renders no
   * approve-carrying items, exactly the pre-PR5 behavior.
   */
  approvalNotesSupported?: boolean;
  /** Custom base URL for share links (default: https://share.plannotator.ai) */
  shareBaseUrl?: string;
  /** Called when server starts with the URL the reader opens, remote status, and port */
  onReady?: (url: string, isRemote: boolean, port: number) => void | Promise<void>;
  /** OpenCode client for querying available agents (OpenCode only) */
  opencodeClient?: OpencodeClient;
  /** PR metadata when reviewing a pull request (PR mode) */
  prMetadata?: PRMetadata;
  /** Platform review writer override used by isolated runtime tests. */
  prReviewSubmitter?: typeof submitPRReview;
  /** In-place PR switch fetcher override used by isolated runtime tests. */
  prFetcher?: typeof fetchPR;
  /**
   * The initial layer patch is missing per-file content (platform APIs
   * withhold patches on very large PRs). Enables the local recompute upgrade
   * once a pool checkout is ready.
   */
  prPatchIncomplete?: boolean;
  /**
   * Detected project name, used to key the durable feedback archive
   * (`feedback/{project}/`). Mirrors the annotate server's `project` option.
   * Callers should pass `detectProjectName()`; without it the server falls
   * back to deriving a name from the review's working directory, which is
   * wrong in PR mode (no `gitContext`, and `--local` points `agentCwd` at a
   * `pool/pr-<n>` checkout, so records would bucket under `pr-123`).
   */
  project?: string;
  /** Return the active local directory with the decision for cross-directory feedback. */
  includeReviewDirectory?: boolean;
  /** Working directory for agent processes (e.g., --local worktree). Independent of diff pipeline. */
  agentCwd?: string;
  /** Per-PR worktree pool. When set, pr-switch creates worktrees instead of checking out. */
  worktreePool?: import("@plannotator/shared/worktree-pool").WorktreePool;
  /**
   * `false` when the caller passed `review --no-git-remote-check` (issue #1553).
   * Highest-priority input to `resolveGitRemoteCheck`; `undefined` leaves
   * PLANNOTATOR_GIT_REMOTE_CHECK / config.gitRemoteCheck to decide.
   */
  gitRemoteCheck?: boolean;
  /** Cleanup callback invoked when server stops (e.g., remove temp worktree) */
  onCleanup?: () => void | Promise<void>;
  liveReviewAgent?: ReviewLiveTarget | null;
  liveReviewDataDir?: string;
  liveReviewKey?: { key: string; title: string } | null;
  /**
   * Whether the agent that asked for this review can still receive its
   * decision (packages/shared/review-agent-gone.ts). Asked on every Send and
   * Approve: "gone" answers `410 agent_gone` and keeps the draft, unarchived.
   * Absent: the host cannot tell, and every decision is taken as before.
   */
  agentPresence?: () => AgentPresence;
  /**
   * A host that can bring its stopped agent back (a T3 Code thread whose
   * Claude T3 stopped): asked once before Send or Approve is refused, then
   * `agentPresence` is asked again (packages/shared/review-agent-gone.ts).
   */
  reviveAgent?: ReviveAgent;
}

export interface ReviewServerResult {
  /** The port the server is running on */
  port: number;
  /** The full URL to access the server */
  url: string;
  /** Whether running in remote mode */
  isRemote: boolean;
  /** Wait for user review decision */
  waitForDecision: () => Promise<{
    approved: boolean;
    snapshot?: ReviewSnapshot;
    feedback: string;
    reviewDirectory?: string;
    annotations: unknown[];
    agentSwitch?: string;
    exit?: boolean;
    /** The host closed the session (`POST /api/host/close`): an `exit` that keeps the draft. */
    closedBy?: "agent";
    /** With `closedBy`: the reviewer's unsent comments kept in the draft. */
    unsentAnnotations?: number;
    /** The review was posted to the PR platform (`POST /api/pr-action`); `feedback` is only its status line. */
    platform?: true;
    /**
     * What the decision is about, as the server shows it NOW: the active PR's
     * URL (after any in-place `/api/pr-switch`), the workspace root, or the
     * working tree the active diff reads (a worktree diff type moves it).
     * Absent for a static patch (the caller knows the file).
     */
    target?: string;
  }>;
  /** Stop the server; resolves once an external presentation is dismissed. */
  stop: () => Promise<void>;
  /** Host-only status and close, called in-process by a host that runs this server itself. */
  hostControl: HostControl;
  /**
   * Whether the agent that asked for this review is gone: tells the open
   * tabs, and every tab opened later, `agent-gone` (the page says nobody can
   * receive a decision, and keeps every comment). Settles nothing: the server
   * stays up and the draft keeps saving. False when the review was decided
   * already: the host must then leave it to deliver that decision.
   */
  setAgentGone: (gone: boolean) => boolean;
  /** How many tabs have the review open now (their event stream). */
  openTabs: () => number;
}

// --- Server Implementation ---

/**
 * Start the Code Review server
 *
 * Handles:
 * - Remote detection and port configuration
 * - API routes (/api/diff, /api/feedback)
 * - Port conflict retries
 */
export async function startReviewServer(
  options: ReviewServerOptions
): Promise<ReviewServerResult> {
  assertTestHome();
  const { htmlContent, origin, gitContext, sharingEnabled = true, shareBaseUrl, onReady } = options;
  // Session-constant capability advert; rides every diff payload (see the
  // option's doc). Absent option = false, so old callers advertise honestly.
  const approvalNotesSupported = options.approvalNotesSupported === true;
  // Stale-tab guard (packages/core/server-session.ts): advertised beside
  // approvalNotesSupported on every diff payload and echoed by every
  // decision; a different nonce is refused with 409 session_mismatch before
  // anything settles. Missing is accepted (older clients).
  const serverSession = createServerSessionNonce();
  // Static patch mode (`plannotator review --patch-file`): the diff is
  // caller-supplied bytes, so there is no repo, no working tree and no VCS
  // behind it. Advertised to the client as `sourceKind: "patch"` on every diff
  // payload (absent reads as "vcs"), and enforced here by 400ing the endpoints
  // that would otherwise resolve patch paths against whatever cwd the server
  // happens to run in.
  const isStaticPatchMode = options.diffType === STATIC_PATCH_DIFF_TYPE;
  // Image preview capability advert (#1598), beside approvalNotesSupported on
  // every diff payload. Off where nothing can be read: a static patch has
  // no repository, and P4 drops binary files from its patch entirely.
  const imagePreviewSupported = !isStaticPatchMode && gitContext?.vcsType !== "p4";
  // Markdown preview capability advert: the preview renders the full file, so
  // it is offered wherever /api/file-content can read one (never a static
  // patch). Its images (/api/review-markdown-image) follow imagePreviewSupported.
  const markdownPreviewSupported = !isStaticPatchMode;
  // All files (the review tree's whole repository) capability advert, beside
  // markdownPreviewSupported on every diff payload. A session that has it can
  // still answer `available: false` (a PR without a checkout whose platform
  // cannot list, a listing that failed); the tree then says why.
  const repoFilesSupported = !isStaticPatchMode && gitContext?.vcsType !== "p4";
  const runImageRead = createConcurrencyLimiter(REVIEW_IMAGE_READ_CONCURRENCY);
  const readLocalLfsImage = createLocalLfsImageReader(gitRuntime);
  const sourceKindAdvert = isStaticPatchMode
    ? ({ sourceKind: "patch" } as const)
    : ({} as Record<string, never>);
  const submitPlatformReview = options.prReviewSubmitter ?? submitPRReview;
  const aiEnabled = resolveAIEnabled();

  let prMetadata = options.prMetadata;
  const isPRMode = !!prMetadata;
  const workspace = options.workspace;
  const isWorkspaceMode = !!workspace;
  const hasLocalAccess = !!gitContext;
  const sessionVcsType = gitContext?.vcsType;
  // Git LFS previews read the local LFS object store: a PR checkout and a
  // workspace's child repositories are always git, even when the launch repo
  // is jj. Same condition as the Pi server.
  const lfsImagePreviewSupported = imagePreviewSupported && (isPRMode || !!workspace || !sessionVcsType || sessionVcsType === "git");
  let clientGitContext = gitContext;
  const liveRoute = createReviewLiveRoute({
    ...(options.liveReviewDataDir ? { dataDir: options.liveReviewDataDir } : {}),
    launchedBy: options.liveReviewAgent ?? null,
    projectPath: () => clientGitContext?.root ?? clientGitContext?.cwd ?? gitContext?.root ?? gitContext?.cwd ?? options.agentCwd ?? process.cwd(),
    review: () =>
      options.liveReviewKey ??
      (prMetadata?.url
        ? { key: `pr:${prMetadata.url}`, title: prMetadata.title || prMetadata.url }
        : clientGitContext?.currentBranch
          ? { key: `branch:${clientGitContext.currentBranch}`, title: clientGitContext.currentBranch }
          : null),
  });
  let draftKey = contentHash(options.rawPatch);
  const editorAnnotations = createEditorAnnotationHandler();
  const externalAnnotations = createExternalAnnotationHandler("review");

  const guide = createGuideSession();
  // Durable guide persistence (#1112): autosaves validated guides to
  // ${PLANNOTATOR_DATA_DIR}/guides/{repo-key}/ and serves them back through
  // the existing guide endpoints as `saved:{id}` pseudo job ids. All getters
  // are late-bound — prMetadata/currentDiffType can change mid-session.
  const guideStore = createGuideStoreSession({
    runGit: async (args, cwd) => {
      const result = await gitRuntime.runGit(args, { cwd });
      return result.exitCode === 0 ? result.stdout : null;
    },
    getGitCwd: () =>
      isPRMode || isWorkspaceMode
        ? undefined
        : gitContext
          ? resolveVcsCwd(currentDiffType as DiffType, gitContext.cwd) ?? gitContext.cwd ?? process.cwd()
          : undefined,
    getPRInfo: () =>
      prMetadata
        ? {
            url: prMetadata.url,
            headSha: prMetadata.headSha,
            label: `${getMRLabel(prMetadata)} ${getMRNumberLabel(prMetadata)}`,
          }
        : null,
    getBranchLabel: () => clientGitContext?.currentBranch || gitContext?.currentBranch,
    getFallbackDir: () => workspace?.root ?? options.agentCwd ?? process.cwd(),
    writesEnabled: () => resolveGuideHistory(loadConfig()),
  });

  /** Job fields the store persists for export provenance (engine/model already on the job). */
  const guideSaveJob = (job: AgentJobInfo) => ({
    id: job.id,
    engine: job.engine,
    model: job.model,
    generatedAt: job.endedAt ?? Date.now(),
  });

  /**
   * Snapshot for exporting a guide: `saved:{id}` → the store; a live job →
   * this session's launch review + guide (the persisted copy is the fallback,
   * e.g. when the in-memory review was evicted).
   */
  async function resolveGuideSnapshotForExport(jobId: string): Promise<GuideSnapshot | null> {
    if (jobId.startsWith(SAVED_GUIDE_ID_PREFIX)) {
      return guideStore.getSavedGuideSnapshot(jobId.slice(SAVED_GUIDE_ID_PREFIX.length));
    }
    const live = guide.getGuide(jobId);
    const launchReview = guide.getLaunchReview(jobId);
    if (live && launchReview) {
      const job = agentJobs.getJob(jobId);
      return buildGuideSnapshot({
        guide: live,
        reviewed: live.reviewed,
        review: launchReview,
        generator: {
          engine: job?.engine,
          model: job?.model,
          generatedAt: job?.endedAt ? new Date(job.endedAt).toISOString() : undefined,
        },
      });
    }
    return guideStore.getJobGuideSnapshot(jobId);
  }

  // Mutable state for diff switching
  let currentPatch = options.rawPatch;
  let currentFileIdentities = options.initialFileIdentities;
  let currentGitRef = options.gitRef;
  let currentDiffType: DiffType | WorkspaceDiffType = options.diffType || workspace?.diffType || "uncommitted";
  let currentError = options.error;
  let currentHideWhitespace = options.initialHideWhitespace ?? workspace?.hideWhitespace ?? loadConfig().diffOptions?.hideWhitespace ?? false;
  let originalPRPatch = options.rawPatch;
  let originalPRGitRef = options.gitRef;
  let originalPRError = options.error;
  let currentPRDiffScope: PRDiffScope = "layer";
  // `--guide <id>`: a wrong id stops the start before anything listens, and
  // gives back what the caller prepared (a PR's temp worktree). It runs after
  // the diff state above: the store's key getters read currentDiffType, so the
  // lookup uses the same shelf the running review lists.
  if (options.guide !== undefined) {
    try {
      await assertReviewGuide(options.guide, (jobId) => guideStore.locateEnvelope(jobId));
    } catch (error) {
      try { await options.onCleanup?.(); } catch { /* best effort */ }
      throw error;
    }
  }
  // Draft keys for the displayed snapshot (#1590). PR and local Git reviews
  // have stable targets; local identity is captured with the snapshot so a
  // subsequent checkout cannot silently redirect draft writes.
  const reviewDrafts = createReviewDraftSession();
  let localDraftTarget: string | null = null;
  const currentDraftKeys = (): ReviewDraftKeys => {
    const patchKey = draftKey;
    return isPRMode && prMetadata
      ? { patchKey, targetKey: prDraftTargetKey(prMetadata, currentPRDiffScope) }
      : localReviewDraftKeys(patchKey, localDraftTarget);
  };
  // Monotonic guard for PR scope/switch state writes. Scope requests now park
  // on long awaits (checkout warmup, full recompute) — a request that resumed
  // after a NEWER scope select or pr-switch must not overwrite their state.
  let prScopeEpoch = 0;
  // Monotonic guard for /api/diff/switch: concurrent switches mutate shared
  // state across awaits, so a slower earlier request could overwrite a newer
  // one's snapshot and hand the client a self-consistent-but-wrong diff. A
  // superseded request writes nothing and returns { superseded: true }.
  let diffSwitchEpoch = 0;
  // Analysis-setting requests can overlap each other and view switches. Older
  // responses must never re-advertise capabilities for a superseded view.
  let reviewAnalysisEpoch = 0;
  let reviewAnalysisMutationEpoch: number | null = null;
  // Platform APIs withhold per-file patches on very large PRs. When the layer
  // patch is incomplete, a local recompute (exact merge-base diff, no size
  // limits) becomes available once the checkout warmup finishes — the layer
  // fingerprint flips to drive the refresh notice, and the pr-diff-scope
  // "layer" branch performs the upgrade. Tracked per-PR across pr-switch.
  // Partiality is INFORMATION (the platform withheld content) and is always
  // reported; whether a local recompute can be OFFERED is a separate
  // capability, gated on the pool below (layerUpgradeAvailable).
  let layerPatchIncomplete = (options.prPatchIncomplete ?? false) && isPRMode;
  const layerUpgradeAvailable = !!options.worktreePool;
  let prListCache: PRListItem[] | null = null;
  let prListCacheTime = 0;
  const prSwitchCache = new Map<string, { metadata: PRMetadata; rawPatch: string; patchIncomplete?: boolean }>();
  if (isPRMode && prMetadata) {
    prSwitchCache.set(prMetadata.url, {
      metadata: prMetadata,
      rawPatch: options.rawPatch,
      patchIncomplete: layerPatchIncomplete,
    });
  }
  const prStackTreeCache = new Map<string, PRStackTree | null>();
  const prContextLive = createPRContextLiveCache({ fetchContext: fetchPRContext });
  const warmPRContext = (url: string, ref: PRRef): void => {
    prContextLive.warm(url, ref);
  };
  // Tracks the base branch the user picked from the UI. Agent review prompts
  // read this (not gitContext.defaultBranch) so they analyze the same diff
  // the reviewer is currently looking at. Honors an explicit initialBase from
  // the caller — e.g. programmatic Pi callers can request a non-detected base.
  const detectedCompareTarget = (): string => gitContext?.defaultBranch || gitContext?.compareTarget?.fallback || "main";
  let currentBase = options.initialBase || detectedCompareTarget();
  const isGitButlerCommittedView = (diffType: string = currentDiffType as string): boolean =>
    diffType.startsWith("gitbutler:stack:") || diffType.startsWith("gitbutler:branch:");
  let baseEverSwitched = false;
  // True once the user picks a base from the picker (explicitBase on the
  // switch body). Disables the bare-local-name → origin/* canonicalization:
  // the picker offers local and remote refs as distinct choices, so an
  // explicit local pick must be honored even when the two point at
  // different commits. A caller-pinned base (`--base` via
  // initialBaseExplicit) seeds it for the same reason.
  let baseExplicitlyChosen = options.initialBaseExplicit === true;
  // Session-wide opt-out: resolves once, before draft identity capture as well
  // as the startup network probes.
  const remoteCheckEnabled = resolveGitRemoteCheck(options.gitRemoteCheck === false, loadConfig());

  // --- PR local checkout resolution -----------------------------------------
  // The pool's initial entry may still be warming up: the checkout is built in
  // the background so the server can start on the platform diff alone. Three
  // states matter:
  //   ready entry      → use its path
  //   entry, not ready → the path does not exist on disk yet (or warmup
  //                      failed) — never hand it out; options.agentCwd points
  //                      at the same not-yet-created path
  //   no entry         → PR not in the pool (e.g. cross-repo pr-switch) —
  //                      legacy fallback to the initial checkout (agentCwd)
  // The initial checkout path is only trustworthy once it actually exists —
  // the warmup may not have created it yet, or may have failed and removed it.
  const agentCwdIfExists = (): string | undefined =>
    options.agentCwd && existsSync(options.agentCwd) ? options.agentCwd : undefined;
  const resolvePRLocalCwd = (meta: PRMetadata | undefined = prMetadata): string | undefined => {
    const pool = options.worktreePool;
    if (pool && meta) {
      const r = resolvePoolCwd(pool, meta.url);
      if (r.kind === "ready") return r.path;
      if (r.kind === "pending") return undefined; // warming up — don't fall back
    }
    return agentCwdIfExists();
  };
  // Failure memo: a persistently-failing checkout (network down, ref denied)
  // must not turn every code-nav hover / agent launch into a multi-second
  // re-fetch against origin. Failed URLs are skipped for a cooldown window.
  const prLocalFailureMemo = new Map<string, number>();
  const PR_LOCAL_RETRY_COOLDOWN_MS = 30_000;
  // Await the current PR's checkout: blocks on the in-flight warmup, retries
  // failed same-repo creations, returns undefined when no checkout can exist.
  const ensurePRLocalCwd = async (meta: PRMetadata | undefined = prMetadata): Promise<string | undefined> => {
    const pool = options.worktreePool;
    if (pool && meta) {
      const hadEntry = pool.has(meta.url);
      const failedAt = prLocalFailureMemo.get(meta.url);
      if (failedAt && Date.now() - failedAt < PR_LOCAL_RETRY_COOLDOWN_MS) {
        return hadEntry ? undefined : agentCwdIfExists();
      }
      try {
        const entry = await pool.ensure(gitRuntime, meta);
        prLocalFailureMemo.delete(meta.url);
        return entry.path;
      } catch {
        prLocalFailureMemo.set(meta.url, Date.now());
        return hadEntry ? undefined : agentCwdIfExists();
      }
    }
    return options.agentCwd;
  };
  const ensurePRCallFlowCwd = async (meta: PRMetadata | undefined = prMetadata): Promise<string | undefined> => {
    if (options.worktreePool && meta) {
      try {
        return (await options.worktreePool.ensure(gitRuntime, meta)).path;
      } catch {
        return undefined;
      }
    }
    return resolvePRLocalCwd(meta);
  };

  // --- Diff staleness fingerprint -------------------------------------------
  // Captured beside every patch snapshot (startup + every switch endpoint);
  // GET /api/diff/fresh recomputes and compares so the client can show a
  // "diff out of date — refresh" notice when files change mid-review (e.g. an
  // agent editing/committing while the user reviews). Best-effort everywhere:
  // null means "cannot fingerprint" and is reported as fresh, never stale.
  let currentFingerprint = options.initialFingerprint ?? getGitButlerPatchFingerprint(
      currentDiffType as DiffType,
      currentPatch,
      clientGitContext,
    );
  const computeDiffFingerprint = async (): Promise<string | null> => {
    try {
      if (workspace) return await workspace.getFingerprint();
      if (isPRMode) {
        if (currentPRDiffScope === "layer") {
          // Platform-computed diff — immutable locally. The :incomplete
          // suffix keeps the baseline honest across the local-recompute
          // upgrade (the upgrade recaptures without it); the upgrade notice
          // itself is client-driven via prPatchIncomplete, not this probe.
          // Recaptured on pr-switch; remote-side PR updates are out of scope.
          const suffix = layerPatchIncomplete ? ":incomplete" : "";
          return `pr-layer:${prMetadata?.url ?? ""}${suffix}`;
        }
        // Full-stack: three-dot diff against the local checkout — fingerprint
        // (merge-base, HEAD), which changes exactly when the patch can.
        const fullStackCwd = resolvePRLocalCwd();
        if (!prMetadata) return null;
        return await getPRFullStackFingerprint(gitRuntime, prMetadata, fullStackCwd);
      }
      if (!hasLocalAccess) return null;
      return await getVcsDiffFingerprint(currentDiffType as DiffType, currentBase, gitContext?.cwd, {
        hideWhitespace: currentHideWhitespace,
      });
    } catch {
      return null;
    }
  };
  // Fire-and-forget capture: never delays the snapshot response it describes.
  // Generation-guarded: two rapid switches can resolve their captures out of
  // order — only the LATEST capture may write the baseline, otherwise a stale
  // fingerprint would make /api/diff/fresh report stale forever.
  let fingerprintGeneration = 0;
  // All files (the review tree's whole repository): one listing per snapshot,
  // dropped when the snapshot changes or the disk does (live listings).
  const repoListing = createRepoListingCache();
  const repoWatch = createReviewRepoWatch();
  // When the diff on screen was taken: files modified after it are "changed on disk".
  let snapshotCapturedAt = Date.now();
  let pendingFingerprintCapture: Promise<string | null> | null = null;
  const fileContentFingerprintProbes = new SingleFlight<string | null>();
  const callFlowService = new CallFlowService();
  // In-app opt-in runtime install. Completion invalidates the service's
  // 30 second runtime probe cache so the very next capability advert
  // resolves available without a server restart.
  const callFlowInstall = new CallFlowInstallCoordinator({
    ...options.callFlowInstall,
    onSettled: (ok) => {
      if (ok) callFlowService.invalidateRuntimeState();
    },
  });
  // PLANNOTATOR_REVIEW_PROGRESS / config.reviewProgress: when off, no snapshot
  // exists, so the endpoint answers `available: false` without touching disk and
  // the client keeps viewed marks in the draft, as for unsupported modes.
  const captureProgress = () => !resolveReviewProgress(loadConfig()) ? Promise.resolve(null) : captureReviewProgress({
    patch: currentPatch,
    fileIdentities: currentFileIdentities,
    diffType: currentDiffType,
    base: currentBase,
    cwd: gitContext ? gitContext.cwd ?? process.cwd() : options.patchCwd,
    vcsType: sessionVcsType,
    prUrl: prMetadata?.url,
    prScope: currentPRDiffScope,
    workspaceRoot: workspace?.root,
  }, gitRuntime.runGit);
  // Captured once at startup: either by the initial fingerprint capture below
  // or, when the caller already supplied a fingerprint, right after it.
  let progressSnapshot: ReturnType<typeof captureProgress> = Promise.resolve(null);
  const captureDraftTarget = (base = currentBase) => isPRMode || isStaticPatchMode ? Promise.resolve(null) : localGitDraftTargetKey({
    diffType: currentDiffType,
    base,
    defaultBase: remoteCheckEnabled && !baseExplicitlyChosen ? detectedCompareTarget() : undefined,
    cwd: gitContext ? gitContext.cwd ?? process.cwd() : undefined,
    vcsType: sessionVcsType,
    workspaceRoot: workspace?.root,
  }, gitRuntime.runGit);
  const captureDiffFingerprint = (knownFingerprint?: string, knownDraftTarget?: string | null): void => {
    snapshotCapturedAt = Date.now();
    repoListing.invalidate();
    progressSnapshot = captureProgress();
    if (knownDraftTarget !== undefined) localDraftTarget = knownDraftTarget;
    // A fingerprint capture marks a committed review-view change. Stop work
    // for the prior snapshot even when the new view cannot run CallDiff.
    callFlowService.cancelAll();
    fileContentFingerprintProbes.clear();
    const generation = ++fingerprintGeneration;
    if (knownFingerprint !== undefined) {
      currentFingerprint = knownFingerprint;
      pendingFingerprintCapture = null;
      return;
    }
    // The previous snapshot's fingerprint must never be treated as the new
    // snapshot's baseline while this capture is in flight. File expansion can
    // await this exact promise when it needs a trustworthy baseline.
    currentFingerprint = null;
    const capture = computeDiffFingerprint();
    pendingFingerprintCapture = capture;
    void capture.then((fingerprint) => {
      if (generation === fingerprintGeneration) {
        currentFingerprint = fingerprint;
        pendingFingerprintCapture = null;
      }
    });
  };
  // Host control is synchronous too: resolve identity before serving, then
  // publish each new target atomically with its patch at a snapshot change.
  localDraftTarget = await captureDraftTarget();
  if (currentFingerprint === null) captureDiffFingerprint();
  else progressSnapshot = captureProgress();

  const resolveReviewBase = (
    requestedBase?: string,
    explicitlyChosen = baseExplicitlyChosen,
    activeBase = currentBase,
  ): string => {
    const resolved = resolveBaseBranch(requestedBase, detectedCompareTarget());
    // Canonicalize a bare local default name ("main") to its tracking ref
    // ("origin/main"). The startup upgrade races the first /api/diff, so a
    // client that loaded early re-sends the un-upgraded "main" on the next
    // switch/refresh; without this the server would revert to the stale local
    // branch and lose the upstream baseline. Only when the remote default is
    // known, the requested base is exactly its local name, AND the user has
    // never explicitly picked a base — an explicit local pick (and every
    // echo after it) is honored verbatim.
    const remoteBranch = remoteDefaultInfo?.branch;
    if (
      !explicitlyChosen &&
      remoteBranch &&
      remoteBranch.startsWith("origin/") &&
      resolved === remoteBranch.replace(/^origin\//, "")
    ) {
      return remoteBranch;
    }
    // Second rule, independent of remoteDefaultInfo: if the SESSION is
    // already on the upgraded tracking ref and a non-explicit request echoes
    // its bare local name, stay on the tracking ref. remoteDefaultInfo comes
    // from a SECOND probe that can lag the startup upgrade by seconds — in
    // that window the rule above is blind, and a diff-type/whitespace switch
    // echoing "main" would commit the session back onto the stale local
    // branch (and set baseEverSwitched, permanently blocking the upgrade).
    if (!explicitlyChosen && activeBase === `origin/${resolved}`) {
      return activeBase;
    }
    return resolved;
  };

  // --- Base staleness vs the remote ----------------------------------------
  // `origin/<default>` is GitHub's state as of the last fetch. The startup
  // ls-remote (below) also carries the remote tip SHA; comparing it to the
  // local tracking ref tells us whether the baseline is behind. Surfaced as
  // `baseBehindRemote` on diff payloads and the freshness probe, refreshed
  // lazily at most once a minute (it is a network call, unlike the 5s
  // fingerprint probe).
  let remoteDefaultInfo: RemoteDefaultInfo | null = null;
  let baseBehindRemote = false;
  let lastRemoteBaseCheck = 0;
  // Interval policy (base cadence + failure backoff) is shared with the Pi
  // runtime in review-core so the two cannot drift.
  let remoteBaseCheckIntervalMs = REMOTE_BASE_CHECK_INTERVAL_MS;
  // Session shape: a plain local git review, so a remote base exists to talk
  // about at all. Kept separate from the opt-out because an EXPLICIT Fetch is
  // the user asking for the network — the opt-out is about the automatic
  // probes, so `/api/fetch-base` stays reachable with the remote check off.
  const gitRemoteSessionApplies = (): boolean =>
    !!gitContext && !isPRMode && (!sessionVcsType || sessionVcsType === "git");
  const remoteBaseCheckApplies = (): boolean =>
    remoteCheckEnabled && gitRemoteSessionApplies();

  // The "behind GitHub" check is only meaningful for diff types that actually
  // compare against a base (since-base / branch / merge-base). Under
  // uncommitted/staged/last-commit/all the base ref is irrelevant, so the
  // banner must not show.
  const baseRelevantDiffType = (diffType: string = currentDiffType as string): boolean => {
    const t = parseWorktreeDiffType(diffType)?.subType ?? diffType;
    return t === "since-base" || t === "branch" || t === "merge-base";
  };

  // Local-only computation from the cached remote tip — no network. Parameters
  // let switch handlers evaluate a staged snapshot before committing it.
  const computeBaseBehindRemote = async (
    base: string = currentBase,
    diffType: string = currentDiffType as string,
    explicitlyChosen = baseExplicitlyChosen,
  ): Promise<boolean> => {
    // Capture once: a concurrent refreshRemoteBaseInfo can null
    // remoteDefaultInfo (transient ls-remote failure) during the rev-parse
    // await below — reading the global after it would throw.
    const remoteInfo = remoteDefaultInfo;
    if (!remoteBaseCheckApplies() || !baseRelevantDiffType(diffType) || !remoteInfo?.remoteHeadSha) {
      return false;
    }
    // Meaningful only when the base we're diffing against IS the remote default
    // branch — matched as either its local name ("main") or the tracking ref
    // ("origin/main"). Comparing by RESOLVED SHA (not ref-name string) is what
    // makes this correct when currentBase is the bare local name, which is the
    // case whenever origin/HEAD's local symref isn't set (Pi forwards that
    // local name as initialBase; the hook upgrades to origin/*).
    //
    // A local name the user EXPLICITLY picked is exempt: they chose the local
    // ref over origin/* on purpose, and Fetch advances origin/* — the banner
    // would be un-clearable nagging about a deliberate choice (same treatment
    // as any non-default base).
    const remoteBranch = remoteInfo.branch;
    const localName = remoteBranch.replace(/^origin\//, "");
    const matchesDefault =
      base === remoteBranch ||
      (base === localName && !explicitlyChosen);
    if (!matchesDefault) {
      return false;
    }
    // --verify: without it, `rev-parse --end-of-options <ref>` echoes the flag
    // as a literal first output line, so .trim() could never equal the SHA and
    // baseBehindRemote was stuck true on every repo with a remote.
    const local = await gitRuntime.runGit(
      ["--no-optional-locks", "rev-parse", "--verify", "--end-of-options", base],
      { cwd: gitContext?.cwd },
    );
    return local.exitCode === 0 && local.stdout.trim() !== remoteInfo.remoteHeadSha;
  };

  const recomputeBaseBehindRemote = async (): Promise<void> => {
    baseBehindRemote = await computeBaseBehindRemote();
  };

  const refreshRemoteBaseInfo = async (): Promise<void> => {
    if (!remoteBaseCheckApplies()) return;
    lastRemoteBaseCheck = Date.now();
    remoteDefaultInfo = await detectRemoteDefaultInfo(gitRuntime, gitContext?.cwd);
    // Negative caching (#1553). detectRemoteDefaultInfo returns null for every
    // failure mode — unreachable host, refused auth, the 5s timeout — and it
    // used to be retried on the same 60s cadence forever. Back off on failure
    // and reset the moment the remote answers, so a network that comes back
    // is picked up at the normal cadence.
    remoteBaseCheckIntervalMs = nextRemoteBaseCheckInterval(
      remoteBaseCheckIntervalMs,
      remoteDefaultInfo !== null,
    );
    await recomputeBaseBehindRemote();
  };

  const maybeRefreshRemoteBaseInfo = (): void => {
    if (!remoteBaseCheckApplies()) return;
    if (Date.now() - lastRemoteBaseCheck < remoteBaseCheckIntervalMs) return;
    lastRemoteBaseCheck = Date.now();
    void refreshRemoteBaseInfo().catch(() => {});
  };

  // Two independent startup probes (decoupled so a forwarded initialBase can't
  // suppress the staleness check — the Pi divergence):
  //  1. Always probe remote staleness once at boot.
  //  2. Upgrade currentBase to the upstream tracking ref ("origin/main") when
  //     no explicit base was requested, OR when the forwarded base is just the
  //     bare LOCAL name of that same default ("main"). Only origin/* is
  //     fetchable — leaving currentBase as bare "main" makes the "behind GitHub"
  //     banner un-clearable, since Fetch advances origin/main, not local main.
  //     Canonicalizing "main" -> "origin/main" is safe; it never overrides a
  //     deliberately-chosen different base (a feature branch is left as-is).
  //
  // Skipped entirely when the remote check is off (#1553):
  // detectRemoteDefaultCompareTarget itself runs an ls-remote, so the opt-out
  // would not be honest if only the staleness probe were suppressed. The base
  // then stays whatever local ref discovery resolved.
  if (gitContext && !isPRMode && remoteCheckEnabled) {
    detectRemoteDefaultCompareTarget(gitContext.cwd, sessionVcsType).then(
      async (remote) => {
        if (remote && !baseEverSwitched && currentBase !== remote) {
          const localName = remote.replace(/^origin\//, "");
          // An explicitly-pinned base (`--base main`) means the LOCAL ref on
          // purpose — never upgrade it, even when it is the default's bare
          // local name. Unpinned forwarded local names keep upgrading.
          if (!options.initialBaseExplicit && (!options.initialBase || currentBase === localName)) {
            // Rebuild the diff for the upgraded base BEFORE swapping it in, and
            // commit base+patch+ref+fingerprint together — otherwise the initial
            // patch (built against the old base by the caller) would be served
            // under the new base label: a mixed-base review. Skip if the user
            // switched meanwhile. The fingerprint change makes the client's
            // freshness poll pick up the rebuilt diff.
            try {
              const rebuilt = await runVcsDiff(
                currentDiffType as DiffType,
                remote,
                gitContext.cwd,
                { hideWhitespace: currentHideWhitespace, captureFileIdentities: true },
              );
              const rebuiltDraftTarget = await captureDraftTarget(remote);
              if (!baseEverSwitched) {
                currentBase = remote;
                currentPatch = rebuilt.patch;
                currentFileIdentities = rebuilt.fileIdentities;
                currentGitRef = rebuilt.label;
                currentError = rebuilt.error;
                // draftKey doubles as the snapshot id the freshness probe
                // compares against each client's echoed ?snapshot= — a client
                // that loaded the pre-upgrade patch mismatches and gets the
                // "Diff out of date · Refresh" banner; later loads carry the
                // new id and stay fresh. That per-client signal is what lets
                // the fingerprint re-baseline unconditionally here.
                draftKey = contentHash(currentPatch);
                captureDiffFingerprint(undefined, rebuiltDraftTarget);
              }
            } catch {
              /* keep the initial base+patch — they still match each other */
            }
          }
        }
        void refreshRemoteBaseInfo().catch(() => {});
      },
      () => {
        void refreshRemoteBaseInfo().catch(() => {});
      },
    );
  }

  // Commit-author avatar resolution for /api/commits — session-scoped so the
  // forge lookups (gh/glab) and their failures are paid at most once.
  const commitAvatars = createCommitAvatarResolver(prCommandRuntime);

  // --- Since-base sections sidecar ------------------------------------------
  // Groups the composite since-base patch's files by lifecycle state
  // (committed / changes / untracked) for the three-stack panel. Only
  // computed when the since-base mode (or its worktree variant) is active.
  const isSinceBaseActive = (diffType: string = currentDiffType as string): boolean => {
    if (isPRMode || workspace || !gitContext) return false;
    const effective = parseWorktreeDiffType(diffType)?.subType ?? diffType;
    return effective === "since-base";
  };
  // Base AND diff type are parameterized so callers can pin them to a
  // snapshot taken before an await — reading the globals inside would race
  // the startup base upgrade and concurrent diff-type switches.
  const buildSectionsSidecar = async (
    base: string = currentBase,
    diffType: string = currentDiffType as string,
  ): Promise<SinceBaseSections | undefined> => {
    if (!isSinceBaseActive(diffType)) return undefined;
    const cwd = resolveVcsCwd(diffType as DiffType, gitContext?.cwd);
    return (await getSinceBaseSections(gitRuntime, base, cwd)) ?? undefined;
  };

  // --- Commit metadata sidecar -----------------------------------------------
  // When a commit:<sha> diff is active, the full commit message (rendered as
  // markdown client-side) heads the all-files view. Same mode-conditional
  // shape as the sections sidecar; avatar enrichment reuses the session cache.
  // diffType parameterized for the same pin-before-await discipline as
  // buildSectionsSidecar.
  const buildCommitInfoSidecar = async (diffType: string = currentDiffType as string): Promise<CommitDiffInfo | undefined> => {
    if (isPRMode || workspace || !gitContext) return undefined;
    const effective = parseWorktreeDiffType(diffType)?.subType ?? diffType;
    const sha = parseCommitDiffType(effective as string)?.sha;
    const jjCommitId = parseJjCommitDiffType(effective as string)?.commitId;
    if (!sha && !jjCommitId) return undefined;
    const cwd = resolveVcsCwd(diffType as DiffType, gitContext.cwd);
    const info = jjCommitId
      ? await getJjCommitDiffInfo(jjRuntime, jjCommitId, cwd)
      : await getCommitDiffInfo(gitRuntime, sha!, cwd);
    if (!info) return undefined;
    const avatars = await commitAvatars.resolve(cwd, [info.authorEmail]);
    const avatarUrl = avatars.get(info.authorEmail);
    return avatarUrl ? { ...info, avatarUrl } : info;
  };

  // --- Generated-files sidecar (#1317) ---------------------------------------
  // Two-layer generated detection for the served patch's paths so the client
  // can collapse those diffs by default, GitHub-style: built-in name defaults
  // (lockfiles, minified assets — no git needed) refined by `.gitattributes`
  // `linguist-generated`, which wins in both directions (set marks, unset
  // un-marks even a built-in name, unspecified keeps the default).
  // Presentation-layer only: the patch is never filtered and snapshot/
  // fingerprint semantics are untouched. Attribute refinement runs for plain
  // local Git sessions only — PR worktrees, workspace multi-repo, jj,
  // GitButler, and P4 get the name-based defaults alone rather than guessing
  // attributes for a tree git can't authoritatively resolve here. Patch and
  // diff type are parameterized for the same pin-before-await discipline as
  // buildSectionsSidecar.
  const buildGeneratedFilesSidecar = async (
    patch: string = currentPatch,
    diffType: string = currentDiffType as string,
  ): Promise<string[] | undefined> => {
    const paths = listPatchFiles(patch).map((f) => f.path);
    const plainLocalGit =
      !isPRMode && !workspace && gitContext && (sessionVcsType ?? "git") === "git";
    const generated = plainLocalGit
      ? await detectGeneratedFiles(
          gitRuntime,
          resolveVcsCwd(diffType as DiffType, gitContext.cwd),
          paths,
        )
      : detectGeneratedFilesByName(paths);
    return generated.length > 0 ? generated : undefined;
  };

  // Agent jobs — background process manager (late-binds serverUrl via getter).
  // Spawned jobs run on this machine, so their API URL is pinned to loopback
  // and never inherits the advertised-URL host override (a tailnet-only
  // hostname must not break local agent jobs).
  let serverUrl = "";
  let agentApiUrl = "";
  /**
   * The review's target as it stands at decision time (named in every
   * decision a host delivers): the active PR's URL, the workspace root, or
   * the working tree the active diff reads. A static patch has none here.
   */
  const activeReviewTarget = (): string | undefined => {
    if (isPRMode) return prMetadata?.url;
    if (isStaticPatchMode) return undefined;
    if (workspace) return workspace.root;
    return resolveVcsCwd(currentDiffType as DiffType, gitContext?.cwd) ?? gitContext?.cwd ?? undefined;
  };
  const skillSubject = (): ReviewSubject => {
    if (isPRMode || isStaticPatchMode || workspace || !gitContext) return NO_REVIEW_SUBJECT;
    const tree = resolveVcsCwd(currentDiffType as DiffType, gitContext.cwd);
    if (!tree) return NO_REVIEW_SUBJECT;
    const repo = tree === gitContext.cwd ? gitContext.root ?? tree : tree;
    return { kind: "local", repo, key: repoKeyOf(repo) };
  };
  const resolveAgentCwd = (): string => {
    if (workspace) return workspace.root;
    if (options.worktreePool && prMetadata) {
      return resolvePRLocalCwd()
        ?? resolveVcsCwd(currentDiffType as DiffType, gitContext?.cwd)
        ?? process.cwd();
    }
    return options.agentCwd ?? resolveVcsCwd(currentDiffType as DiffType, gitContext?.cwd) ?? process.cwd();
  };
  // Strict launch root for /api/open-in: in PR pool mode only the PR's own
  // checkout is acceptable — never the launch-repo fallback resolveAgentCwd
  // uses, which would open a file from the wrong tree. Returns [] until the
  // checkout is ready so resolveOpenInTarget rejects (the button is gated off
  // then anyway); non-PR resolves to the working tree as usual.
  const resolveOpenInRoot = (): string | string[] => {
    if (workspace) return workspace.root;
    if (options.worktreePool && prMetadata) return resolvePRLocalCwd() ?? [];
    return options.agentCwd ?? resolveVcsCwd(currentDiffType as DiffType, gitContext?.cwd) ?? process.cwd();
  };
  // Async sibling of resolveAgentCwd: waits for the current PR's checkout
  // warmup instead of falling back while it is still being created.
  const resolveAgentCwdReady = async (): Promise<string> => {
    if (options.worktreePool && prMetadata) {
      const poolPath = await ensurePRLocalCwd();
      if (poolPath) return poolPath;
    }
    return resolveAgentCwd();
  };
  const getWorkspacePromptContext = (): WorkspaceReviewPromptContext | undefined => {
    if (!workspace) return undefined;
    return workspace.getPromptContext();
  };

  // GitButler's picker topology is live session state: stacks and branches can
  // change without changing the currently-rendered patch. Carry a compact
  // revision in the snapshot id so another tab cannot rebaseline the shared
  // fingerprint and make an old picker look fresh. Ordinary Git/JJ/P4 snapshot
  // ids remain byte-for-byte unchanged.
  let currentContextRevision = getGitButlerContextRevision(clientGitContext) ?? "";

  // The "changes under review" context for Ask AI, built from the CURRENT view
  // by the SAME machine the launchable review jobs use (buildCommand above) —
  // contextOnly=true so it carries only the changeset/how-to-inspect-it text, no
  // "provide findings" framing. Returned in the diff payloads so the chat can
  // latch it onto the user's messages; recomputed wherever the view changes so a
  // mid-session switch (diff type, base, whitespace, PR, scope) stays accurate.
  // Parameterized so response handlers that SNAPSHOT the served state before
  // an await can build the AI context from that same snapshot — reading the
  // live globals here would let the startup base upgrade hand Ask AI a
  // context for a different changeset than the rendered patch.
  // A committed refresh or switch changes the ID even for byte-identical patches.
  // The content-only draft key is independent.
  const currentSnapshotId = (): string =>
    `${serverSession}:${fingerprintGeneration}:${currentDiffType}${currentContextRevision ? `:${currentContextRevision}` : ""}`;

  // --- Durable feedback archive --------------------------------------------
  //
  // Code review was the headline gap: /api/feedback deleted the draft, settled
  // the decision promise, and persisted NOTHING. When the invoking agent had
  // already timed out, the review existed nowhere — the exact failure #678
  // fixed for annotate. Every submission now appends one record to
  // feedback/{project}/index.jsonl (plus a markdown sidecar when it carries
  // content) BEFORE the draft is deleted.
  //
  // Project bucketing: prefer the caller's detected project name. The cwd
  // fallback is only right for a plain local review — PR mode has no
  // gitContext, and `--local` sets agentCwd to a `pool/pr-<n>` checkout, so
  // deriving from cwd there would file every PR review under `pr-123`.
  //
  // Known limitation, deliberately not chased here: a caller that passes no
  // project AND reviews a moved/renamed working directory buckets under the
  // new directory name, exactly like the rest of the data dir does.
  const feedbackProject = (): string =>
    options.project?.trim()
      ? options.project
      : deriveFeedbackProject(gitContext?.cwd ?? options.agentCwd ?? process.cwd());

  // Diff IDENTITY only: refs, view, snapshot id, and size metadata. The patch
  // bytes are deliberately not archived (guide history already showed what
  // uncapped patch copies cost); the user can regenerate the diff from these.
  const feedbackReviewTarget = (): FeedbackReviewTarget => {
    const target: FeedbackReviewTarget = {
      diffType: String(currentDiffType),
      base: currentBase,
      gitRef: currentGitRef,
      snapshotId: currentSnapshotId(),
      changedFiles: countChangedFiles(currentPatch),
      patchBytes: currentPatch.length,
    };
    if (sessionVcsType) target.vcsType = sessionVcsType;
    else if (workspace) target.vcsType = "workspace";
    const cwd = gitContext?.cwd ?? options.agentCwd;
    if (cwd) target.cwd = cwd;
    if (prMetadata) {
      target.pr = {
        provider: prMetadata.platform,
        repo: getDisplayRepo(prMetadata),
        number: getPRNumber(prMetadata),
      };
    }
    return target;
  };

  /**
   * Append the archive record for one submission.
   *
   * Returns whether the draft delete may proceed: true when the record was
   * written, when the archive is switched off, or when there was no user
   * content to lose; false only when a durable write was expected and failed,
   * in which case the caller keeps the draft as the recovery copy.
   */
  const archiveReviewSubmission = (
    feedback: unknown,
    annotations: unknown,
    decision: FeedbackDecision,
  ): boolean => {
    if (!resolveFeedbackHistory(loadConfig())) return true;
    const feedbackText = typeof feedback === "string" ? feedback : "";
    const annotationList = Array.isArray(annotations) ? annotations : [];
    const hasContent = feedbackText.trim().length > 0 || annotationList.length > 0;
    const written = appendFeedbackRecord({
      project: feedbackProject(),
      origin,
      surface: "review",
      decision,
      target: { review: feedbackReviewTarget() },
      feedback: feedbackText,
      annotations: annotationList,
    });
    // A failed decision-only line has nothing to recover, so it must not
    // change the legacy draft behavior.
    return written !== null || !hasContent;
  };

  const buildCurrentAiReviewContext = (
    patch: string = currentPatch,
    base: string = currentBase,
    diffType: DiffType = currentDiffType as DiffType,
  ): string | undefined => {
    if (!aiEnabled) return undefined;
    const workspacePrompt = getWorkspacePromptContext();
    if (workspacePrompt) {
      return buildAgentReviewUserMessageForTarget(
        { kind: "workspace", patch, workspace: workspacePrompt },
        true,
      );
    }
    const hasLocalAccess = !!gitContext ||
      (options.worktreePool && prMetadata
        ? resolvePRLocalCwd(prMetadata) !== undefined
        : !!options.agentCwd);
    return buildAgentReviewUserMessage(
      patch,
      diffType,
      { defaultBranch: base, hasLocalAccess, prDiffScope: currentPRDiffScope },
      prMetadata,
      true,
    );
  };
  const callFlowEnabled = (): boolean => loadConfig().reviewAnalysis?.callFlow === true;

  const getCallFlowAdvert = (
    diffType: DiffType = currentDiffType as DiffType,
    enabled = callFlowEnabled(),
  ) =>
    callFlowService.getAdvert(enabled, {
      snapshotSupported: !workspace && (isPRMode || vcsSupportsSnapshot(sessionVcsType ?? "git", diffType)),
      rawPatch: currentPatch,
    });

  const getCallFlow = async (url: URL): Promise<CallFlowResponse> => {
    const requestedSnapshot = url.searchParams.get("snapshot");
    if (!requestedSnapshot || requestedSnapshot !== currentSnapshotId()) {
      return { status: "stale", reason: "snapshot-mismatch", message: "The review changed before call flow could start. Refresh and try again." };
    }
    if (!callFlowEnabled()) {
      return { status: "disabled", reason: "disabled", message: "Call flow is disabled in Settings → Reviews." };
    }
    if (workspace) {
      return { status: "unsupported", reason: "workspace-unsupported", message: "Call flow does not yet support multi-repository workspace reviews." };
    }
    const advert = await getCallFlowAdvert();
    if (advert.state === "unsupported") {
      return {
        status: "unsupported",
        reason: advert.reason ?? "view-unsupported",
        message: advert.message ?? "Call flow is not available for this review view.",
      };
    }

    let analysisCwd: string | undefined;
    let analysisDiffType = currentDiffType as string;
    let analysisBase = currentBase;
    let prCommitPair: { from: string; to: string } | undefined;
    if (isPRMode && prMetadata) {
      if (currentPRDiffScope === "layer" && layerPatchIncomplete) {
        return { status: "unsupported", reason: "incomplete-patch", message: "Call flow is unavailable until the complete PR layer diff is available locally." };
      }
      analysisCwd = await ensurePRCallFlowCwd();
      if (!analysisCwd) {
        return { status: "unavailable", reason: "checkout-unavailable", message: "Call flow needs a local PR checkout, which is not ready." };
      }
      if (currentPRDiffScope === "full-stack" && prMetadata.defaultBranch) {
        const baseRef = await resolvePRFullStackBaseRef(gitRuntime, prMetadata.defaultBranch, analysisCwd);
        if (!baseRef) return { status: "unavailable", reason: "base-unavailable", message: "The full-stack base commit is unavailable locally." };
        analysisDiffType = "merge-base";
        analysisBase = baseRef;
      } else {
        prCommitPair = { from: prMetadata.mergeBaseSha ?? prMetadata.baseSha, to: prMetadata.headSha };
      }
    } else {
      analysisCwd = resolveVcsCwd(currentDiffType as DiffType, gitContext?.cwd)
        ?? gitContext?.cwd
        ?? options.agentCwd
        ?? process.cwd();
    }
    if (!analysisCwd) {
      return { status: "unavailable", reason: "checkout-unavailable", message: "Call flow requires a local Git checkout." };
    }

    const baseline = pendingFingerprintCapture ? await pendingFingerprintCapture : currentFingerprint;
    const before = await computeDiffFingerprint();
    if (requestedSnapshot !== currentSnapshotId() || (baseline && before && baseline !== before)) {
      return { status: "stale", reason: "snapshot-stale", message: "The files changed before call flow could start. Refresh the review first." };
    }
    const analysisVcsType = isPRMode ? "git" : sessionVcsType ?? "git";
    return callFlowService.analyze({
      snapshotId: requestedSnapshot,
      rawPatch: currentPatch,
      snapshot: {
        materialize: ({ includedExtensions, signal }) => materializeVcsSnapshot(analysisVcsType, {
          cwd: analysisCwd,
          diffType: analysisDiffType as DiffType,
          base: analysisBase,
          rawPatch: currentPatch,
          includedExtensions,
          ...(prCommitPair && { prCommitPair }),
          signal,
        }),
      },
      verifySnapshot: async () => {
        const after = await computeDiffFingerprint();
        return requestedSnapshot === currentSnapshotId() && !(before && after && before !== after);
      },
    });
  };

  const agentJobs = createAgentJobHandler({
    mode: "review",
    getServerUrl: () => agentApiUrl,
    getCwd: resolveAgentCwd,
    serverSession,

    async buildCommand(provider, config) {
      // Snapshot ALL launch-relevant state before any await: waiting out the
      // checkout warmup below yields to other requests (e.g. pr-switch), and
      // the job's cwd, prompt, and PR attribution must describe the same PR.
      const launchMetadata = prMetadata;
      const launchPatch = currentPatch;
      const launchDiffType = currentDiffType;
      const launchBase = currentBase;
      const launchScope = currentPRDiffScope;
      const launchGitRef = currentGitRef;
      const launchSnapshotId = currentSnapshotId();
      const launchWorkspacePrompt = getWorkspacePromptContext();
      // Snapshotted WITH the patch it describes: layerPatchIncomplete is live
      // mutable state (a concurrent layer upgrade or pr-switch can flip it),
      // and the guide branch's recompute below must decide against the SAME
      // moment launchPatch was captured — positional same-sync-segment
      // coherence held today, but a future await inserted between here and
      // that read would silently break it.
      const launchLayerPatchIncomplete = layerPatchIncomplete;

      const requestedProfileId =
        typeof config?.reviewProfileId === "string" ? config.reviewProfileId : undefined;
      // Resolve the requested review, or throw a clear error. An unresolvable
      // non-default id (renamed/removed skill, stale cookie, malformed request)
      // never silently downgrades to the default — explicit selection is
      // authoritative at this boundary.
      const reviewProfile = resolveRequestedReviewProfile(requestedProfileId, skillSubject());

      // Agents run inside the PR checkout — wait out the background warmup so
      // the spawn-time getCwd() below resolves to a path that exists.
      let cwd: string;
      if (options.worktreePool && launchMetadata) {
        const checkout = await ensurePRLocalCwd(launchMetadata);
        if (!checkout) {
          // Fail fast: without the checkout the job would run in whatever
          // directory the CLI was launched from — possibly an unrelated repo.
          throw new Error(
            "Local PR checkout unavailable — the agent can't run against the PR files. Retry shortly (the checkout may still be recovering).",
          );
        }
        cwd = checkout;
      } else {
        cwd = await resolveAgentCwdReady();
      }
      const workspacePrompt = launchWorkspacePrompt;
      // Honest local-access claim: in PR mode the checkout must actually be
      // available (warmup done, not failed) — the prompt tells the agent it
      // can read PR files, so a bare pool/agentCwd existence check would have
      // it confidently reviewing whatever directory it landed in.
      const hasAgentLocalAccess = !!workspacePrompt || !!gitContext ||
        (options.worktreePool && launchMetadata
          ? resolvePRLocalCwd(launchMetadata) !== undefined
          : !!options.agentCwd);
      const userMessageOptions = {
        defaultBranch: launchBase,
        hasLocalAccess: hasAgentLocalAccess,
        prDiffScope: launchScope,
        ...(workspacePrompt && { workspace: workspacePrompt }),
      };

      // Snapshot the diff context at launch — stored on the job so
      // downstream "Copy All" produces the same markdown as /api/feedback
      // would right now, even if the reviewer switches modes/bases later.
      // Skipped in PR mode (prMetadata carries equivalent context).
      const worktreeParts = String(launchDiffType).startsWith("worktree:")
        ? parseWorktreeDiffType(launchDiffType as DiffType)
        : null;
      const launchPrUrl = launchMetadata?.url;
      const launchDiffScope = isPRMode ? launchScope : undefined;
      const diffContext: AgentJobInfo["diffContext"] | undefined = workspacePrompt
        ? { mode: String(launchDiffType), worktreePath: null }
        : launchMetadata
        ? undefined
        : {
            mode: (worktreeParts?.subType ?? launchDiffType) as string,
            base: launchBase,
            worktreePath: worktreeParts?.path ?? null,
            ...(String(launchDiffType).startsWith("gitbutler:") && {
              label: launchGitRef,
              snapshotId: launchSnapshotId,
            }),
          };

      if (provider === "guide") {
        // The changed-file list is derived from the same launch-time patch
        // snapshot as the rest of this closure — it's what the model plans
        // section placement against at generation time. The SAME list is
        // snapshotted onto the job (changedFilesSnapshot, below) and reused
        // by onJobComplete to validate refs, rather than re-deriving from
        // whatever patch/diff/base the reviewer has switched to by the time
        // the job finishes — a mid-generation diff/base switch would
        // otherwise invalidate every ref in an otherwise-valid guide.
        let changedFiles = listPatchFiles(launchPatch);
        // Very large PRs: the platform API withholds per-file patches
        // (layerPatchIncomplete) — but the PR-mode prompt tells the agent to
        // read the FULL local diff (git diff origin/<base>...HEAD in the
        // checkout). The changed-files block and the validation snapshot must
        // describe that SAME diff: derived from the partial API patch they
        // under-list files to the model and then validation drops its valid
        // refs (or fails the guide closed when no section survives).
        // Recompute names+counts locally when the checkout is ready; on any
        // failure fall back to the partial list — no worse than before.
        // Layer scope only: in full-stack scope launchPatch is already a LOCAL
        // full recompute (default branch...HEAD in the checkout — full-stack
        // is only offered when the checkout exists), so it's complete AND the
        // layer diff below would be the WRONG file set (it omits earlier
        // stack layers' files, dropping their refs at validation).
        if (launchLayerPatchIncomplete && launchScope !== "full-stack" && launchMetadata?.baseBranch) {
          const localCwd = resolvePRLocalCwd(launchMetadata);
          if (localCwd) {
            try {
              const res = await gitRuntime.runGit(
                ["diff", "--numstat", `origin/${launchMetadata.baseBranch}...HEAD`],
                { cwd: localCwd },
              );
              if (res.exitCode === 0) {
                const recomputed = res.stdout
                  .split("\n")
                  .filter((line) => line.trim())
                  .map((line) => {
                    const [a, d, ...rest] = line.split("\t");
                    const raw = rest.join("\t");
                    if (!raw) return null;
                    // numstat rename forms: "src/{old => new}/f" or "old => new"
                    // — refs use post-image paths, matching what the agent sees.
                    const brace = raw.match(/^(.*)\{.* => (.*)\}(.*)$/);
                    const path = brace
                      ? `${brace[1]}${brace[2]}${brace[3]}`.replace(/\/\//g, "/")
                      : raw.includes(" => ")
                        ? raw.split(" => ").pop()!
                        : raw;
                    // Binary files report "-\t-\tpath" — count as 0/0.
                    return { path, additions: Number(a) || 0, deletions: Number(d) || 0 };
                  })
                  .filter((f): f is { path: string; additions: number; deletions: number } => f !== null);
                if (recomputed.length > 0) changedFiles = recomputed;
              }
            } catch {
              // keep the partial-patch list
            }
          }
        }

        const repairOf = typeof config?.repairOf === "string" ? config.repairOf : undefined;
        let repair: { payload: string } | undefined;
        let guideConfig = config;
        if (repairOf) {
          const payload = guide.getFailedPayload(repairOf);
          if (!payload) {
            throw new Error("No captured output to repair for that job — run the guide again instead.");
          }
          // Prefer the failed job's OWN engine, marker or not, when its binary
          // is present on this machine: the failed job got far enough to
          // produce capturable output, so that engine is PROVABLY runnable
          // here — a fact no other candidate can claim. claude/codex are only
          // a FALLBACK (in that order) when the failed engine's binary is
          // missing, because binary presence alone means installed, not
          // authenticated/usable — a broken claude repair would itself become
          // the newest failed job and hijack the recovery panel next render,
          // a doom loop. Marker engines' binary name can differ from the
          // engine id (Cursor's CLI is `cursor-agent`, or Cursor's own
          // `agent`), so resolve via resolveMarkerBinary before falling back to
          // the engine id itself for claude/codex.
          const failedEngine = typeof config?.engine === "string" && config.engine ? config.engine : undefined;
          const failedMarker = failedEngine ? MARKER_ENGINES[failedEngine as MarkerEngineId] : undefined;
          // Codex: on PATH, else the ChatGPT or Codex app's own CLI (a job runs that one: agent-jobs.ts).
          const installed = (name: string) => !!(name === "codex" ? findCodexCli(Bun.which(name, { PATH: childPath() })) : Bun.which(name, { PATH: childPath() }));
          const failedEngineInstalled = failedMarker
            ? !!(await resolveMarkerBinary(failedMarker, (name) => Bun.which(name, { PATH: childPath() }) ?? null))
            : !!failedEngine && installed(failedEngine);
          const repairEngine =
            failedEngine && failedEngineInstalled
              ? failedEngine
              : installed("claude")
                ? "claude"
                : installed("codex")
                  ? "codex"
                  : (failedEngine ?? "claude");
          repair = { payload };
          guideConfig = { ...config, engine: repairEngine };
        }

        const built = await guide.buildCommand({
          cwd,
          patch: launchPatch,
          diffType: launchDiffType as DiffType,
          options: userMessageOptions,
          prMetadata: launchMetadata,
          changedFiles,
          config: guideConfig,
          ...(repair && { repair }),
        });
        // A repair job's payload is the FAILED job's previously-captured
        // output, not this launch's diff — its file refs were validated
        // (and, for onJobComplete, must be re-validated) against the failed
        // job's own recorded changed-file set. Falling back to this launch's
        // freshly-derived `changedFiles` here would validate a repair against
        // whatever diff/base happens to be on screen right now, reintroducing
        // the destroy-on-switch bug this snapshot exists to prevent — just
        // for repairs instead of the original launch. Fall back only if the
        // failed job's set was never recorded (defensive; shouldn't happen
        // since onJobComplete always records it before returning).
        const changedFilesSnapshot = repairOf
          ? guide.getLaunchChangedFiles(repairOf) ?? changedFiles.map((f) => f.path)
          : changedFiles.map((f) => f.path);
        // Snapshot the launch-time review-target context (#1112): guide jobs
        // run for minutes while the session supports mid-generation PR/diff
        // switching, so the persisted envelope must be labeled with the
        // context this guide is GENERATED against — captured now, carried on
        // the job (guideContext), and read back at completion instead of the
        // live session state. Repairs reuse the FAILED job's own snapshot,
        // same as changedFilesSnapshot above.
        const guideContext = (repairOf ? agentJobs.getJob(repairOf)?.guideContext : undefined)
          ?? await guideStore.captureLaunchContext();
        // The review this guide describes, for portable export (decision
        // record D6): captured from the SAME launch-time snapshot as the
        // patch the model is given, never re-read at export time. Repairs
        // reuse the FAILED job's own review, like changedFilesSnapshot.
        const commitSha = commitFamilyId(String(launchDiffType)) ?? undefined;
        const launchSource: GuideSnapshotSource = workspacePrompt
          ? { kind: "workspace", ...(repoInfo?.display && { repo: repoInfo.display }) }
          : launchMetadata
            ? {
                kind: "pr",
                repo: getDisplayRepo(launchMetadata),
                branch: launchMetadata.headBranch,
                headSha: launchMetadata.headSha,
                pr: {
                  url: launchMetadata.url,
                  number: getPRNumber(launchMetadata),
                  title: launchMetadata.title,
                  // The portable guide format names only github/gitlab; other
                  // platforms omit the optional field rather than widen it.
                  ...(launchMetadata.platform === "github" || launchMetadata.platform === "gitlab"
                    ? { platform: launchMetadata.platform }
                    : {}),
                },
              }
            : {
                kind: commitSha ? "commit" : "local",
                ...(repoInfo?.display && { repo: repoInfo.display }),
                ...(clientGitContext?.currentBranch && { branch: clientGitContext.currentBranch }),
                ...(guideContext.headSha && { headSha: guideContext.headSha }),
                ...(commitSha && { commitSha }),
              };
        const launchReview: GuideLaunchReview = (repairOf ? guide.getLaunchReview(repairOf) : null) ?? {
          rawPatch: launchPatch,
          gitRef: launchGitRef,
          diffType: String(launchDiffType),
          ...(launchBase && { base: launchBase }),
          source: launchSource,
          ...(typeof config?.instructions === "string" && config.instructions.trim() && { customInstructions: config.instructions }),
        };
        return {
          ...built,
          prUrl: launchPrUrl,
          diffScope: launchDiffScope,
          diffContext,
          reviewProfileId: reviewProfile.id,
          reviewProfileLabel: reviewProfile.label,
          changedFilesSnapshot,
          guideContext,
          launchReview,
        };
      }

      // A custom review skill carries its own instructions and becomes the whole
      // prompt; strip the default framing prose from the user message so only the
      // git/PR context remains. The default review keeps today's message verbatim.
      const isCustomReview = profileHasCustomSection(reviewProfile);
      const userMessage = workspacePrompt
        ? buildAgentReviewUserMessageForTarget({
            kind: "workspace",
            patch: launchPatch,
            workspace: workspacePrompt,
          }, isCustomReview)
        : buildAgentReviewUserMessage(launchPatch, launchDiffType as DiffType, userMessageOptions, launchMetadata, isCustomReview);
      const jobLabel = workspacePrompt ? "Workspace Review" : "Code Review";

      if (provider === "codex") {
        const model = typeof config?.model === "string" && config.model ? config.model : undefined;
        const reasoningEffort = typeof config?.reasoningEffort === "string" && config.reasoningEffort ? config.reasoningEffort : undefined;
        const fastMode = config?.fastMode === true;
        const outputPath = generateOutputPath();
        const prompt = composeCodexReviewPrompt(userMessage, reviewProfile);
        const command = await buildCodexCommand({ cwd, outputPath, prompt, model, reasoningEffort, fastMode });
        return { command, outputPath, prompt, cwd, label: jobLabel, model, reasoningEffort, fastMode: fastMode || undefined, prUrl: launchPrUrl, diffScope: launchDiffScope, diffContext, reviewProfileId: reviewProfile.id, reviewProfileLabel: reviewProfile.label };
      }

      if (provider === "claude") {
        const model = typeof config?.model === "string" && config.model ? config.model : undefined;
        const effort = typeof config?.effort === "string" && config.effort ? config.effort : undefined;
        const prompt = composeClaudeReviewPrompt(userMessage, reviewProfile);
        const { command, stdinPrompt } = buildClaudeCommand(prompt, model, effort, { sandbox: resolveClaudeSandbox(loadConfig()) });
        return { command, stdinPrompt, prompt, cwd, label: jobLabel, captureStdout: true, model, effort, prUrl: launchPrUrl, diffScope: launchDiffScope, diffContext, reviewProfileId: reviewProfile.id, reviewProfileLabel: reviewProfile.label };
      }

      // Marker engines (Cursor, OpenCode, Pi) — one branch, same shape as Claude.
      // None of the three has a schema flag, so composeMarkerReviewPrompt ALWAYS
      // appends the marker-block output contract (even for a custom profile —
      // it's the only thing that makes their prose output parseable). The
      // engine's buildArgv passes the prompt as the trailing positional arg and
      // threads the spawn cwd (--workspace for Cursor; OpenCode (#1609) and Pi have
      // no cwd flag — they use the process's actual cwd, which spawnJob
      // already sets from this same cwd).
      // captureStdout is required: the marker block comes back on stdout NDJSON.
      const markerEngine = MARKER_ENGINES[provider as MarkerEngineId];
      if (markerEngine) {
        const model = typeof config?.model === "string" && config.model ? config.model : undefined;
        const thinking = typeof config?.thinking === "string" && config.thinking ? config.thinking : undefined;
        // Per-job nonce embedded in the marker contract; recovered from job.prompt
        // at parse time so echoed/quoted bare tags can't be mistaken for the payload.
        const nonce = makeMarkerNonce();
        const prompt = composeMarkerReviewPrompt(reviewProfile, userMessage, nonce);
        const { command, stdinPrompt } = buildMarkerCommand(markerEngine, prompt, model, cwd, { thinking, cursorSandbox: resolveCursorSandbox(loadConfig()) });
        return { command, ...(stdinPrompt !== undefined && { stdinPrompt }), prompt, cwd, label: jobLabel, captureStdout: true, model, thinking, prUrl: launchPrUrl, diffScope: launchDiffScope, diffContext, reviewProfileId: reviewProfile.id, reviewProfileLabel: reviewProfile.label };
      }

      return null;
    },

    async onJobComplete(job, meta) {
      const cwd = meta.cwd ?? resolveAgentCwd();
      const jobPrUrl = job.prUrl;
      const jobDiffScope = job.diffScope;
      const jobPrMeta = jobPrUrl ? prSwitchCache.get(jobPrUrl)?.metadata : undefined;
      const jobPrContext = jobPrMeta ? {
        prUrl: jobPrUrl,
        prNumber: getPRNumber(jobPrMeta),
        prTitle: jobPrMeta.title,
        prRepo: getDisplayRepo(jobPrMeta),
      } : jobPrUrl ? { prUrl: jobPrUrl } : {};

      // Only tag annotations with a *custom* profile — the default review needs no tag.
      const profileLabel =
        job.reviewProfileId && job.reviewProfileId !== BUILTIN_DEFAULT_PROFILE.id
          ? job.reviewProfileLabel
          : undefined;

      // Map findings onto annotations and ingest. Shared by both engine branches;
      // no-ops on an empty set so a clean (zero-finding) review stays "done".
      const ingest = <T extends object>(transformed: readonly T[], logTag: string) => {
        if (transformed.length === 0) return undefined;
        const annotations = transformed.map((a) => ({
          ...a,
          ...jobPrContext,
          ...(jobDiffScope && { diffScope: jobDiffScope }),
          ...getAgentJobAnnotationContext(job.diffContext),
          ...(profileLabel && { reviewProfileLabel: profileLabel }),
        }));
        const result = externalAnnotations.addAnnotations({ annotations });
        if ("error" in result) console.error(`[${logTag}] addAnnotations error:`, result.error);
        return result;
      };

      // --- Codex path ---
      if (job.provider === "codex") {
        const output = meta.outputPath ? await parseCodexOutput(meta.outputPath) : null;
        if (!output) {
          // Process exited 0 but output is missing/unparseable — not a green run.
          markJobReviewFailed(job, REVIEW_OUTPUT_FAILED);
          return;
        }

        // Override verdict if there are blocking findings (P0/P1) — Codex's
        // freeform correctness string can say "mostly correct" with real bugs.
        const hasBlockingFindings = output.findings.some(f => f.priority !== null && f.priority <= 1);
        job.summary = {
          correctness: hasBlockingFindings ? "Issues Found" : output.overall_correctness,
          explanation: output.overall_explanation,
          confidence: output.overall_confidence_score,
        };

        ingest(
          transformReviewFindings(
            output.findings,
            job.source,
            cwd,
            "Codex",
            workspace ? (filePath) => workspace.normalizeAnnotationPath(filePath) : undefined,
          ),
          "codex-review",
        );
        return;
      }

      // --- Claude path ---
      if (job.provider === "claude") {
        const stdout = meta.stdout ?? "";
        const output = parseClaudeStreamOutput(stdout);
        if (!output) {
          console.error(`[claude-review] Failed to parse output (${stdout.length} bytes, last 200: ${stdout.slice(-200)})`);
          markJobReviewFailed(job, REVIEW_OUTPUT_FAILED);
          return;
        }

        // Recompute the verdict from the findings we actually render. Nothing is
        // dropped now (un-pinnable findings become file/general comments), so the
        // count reflects reality and the card can never claim more than it shows.
        const transformed = transformClaudeFindings(
          output.findings,
          job.source,
          cwd,
          workspace ? (filePath) => workspace.normalizeAnnotationPath(filePath) : undefined,
        );
        const counts = { important: 0, nit: 0, pre_existing: 0 };
        for (const a of transformed) counts[a.severity]++;
        const total = counts.important + counts.nit + counts.pre_existing;
        job.summary = {
          correctness: counts.important === 0 ? "Correct" : "Issues Found",
          explanation: `${counts.important} important, ${counts.nit} nit, ${counts.pre_existing} pre-existing`,
          confidence: total === 0 ? 1.0 : Math.max(0, 1.0 - (counts.important * 0.2)),
        };

        ingest(transformed, "claude-review");
        return;
      }

      // --- Marker path (Cursor, OpenCode, Pi) ---
      // FAIL-CLOSED: marker output is prompt-enforced (no schema flag), so any
      // missing/malformed/schema/transform/insertion failure must MUTATE the job
      // to failed — NEVER throw (agent-jobs.ts swallows throws, silently leaving
      // an exit-0 job marked done). Mirrors the guide fail-closed pattern below.
      // Findings carry nullable file/line, classified into line/whole-file/
      // general by transformMarkerFindings — nothing is dropped (same as Claude).
      const markerEngine = MARKER_ENGINES[job.provider as MarkerEngineId];
      if (markerEngine) {
        // Recover the per-job nonce embedded in the prompt; without it no block
        // can be trusted, so parse fails closed below.
        const nonce = extractMarkerNonce(job.prompt ?? "");
        const output = nonce && meta.stdout ? parseMarkerStreamOutput(meta.stdout, markerEngine, nonce) : null;
        if (!output) {
          job.status = "failed";
          const providerError = meta.stdout
            ? reduceMarkerStream(meta.stdout, markerEngine).providerError
            : null;
          job.error = providerError
            ?? `${markerEngine.author} review output missing or unparseable (no valid marker JSON).`;
          if (providerError) {
            console.error(`[${markerEngine.id}-review] Provider error for job ${job.id}: ${providerError}`);
          }
          return;
        }

        // Derive the verdict from finding severities (like Claude) rather than
        // trusting the model's free-form `correctness` string. Marker engines
        // have no schema flag, so a model value like "not correct" would be
        // stored verbatim and the detail panel (any string containing "correct"
        // except "incorrect" → green) would invert the displayed result.
        const hasImportant = output.findings.some((f) => f.severity === "important");
        job.summary = {
          correctness: hasImportant ? "Issues Found" : "Correct",
          explanation: output.summary.explanation,
          confidence: output.summary.confidence,
        };

        // Reuse the shared ingest() decoration (PR context, diff scope, profile
        // label); marker engines add a fail-closed check on the returned result.
        const result = ingest(
          transformMarkerFindings(
            output.findings,
            job.source,
            markerEngine.author,
            cwd,
            workspace ? (filePath) => workspace.normalizeAnnotationPath(filePath) : undefined,
          ),
          `${markerEngine.id}-review`,
        );
        if (result && "error" in result) {
          job.status = "failed";
          job.error = `${markerEngine.author} annotation insertion failed: ${result.error}`;
          return;
        }
        return;
      }

      // --- Guide path ---
      if (job.provider === "guide") {
        // Validate refs against the LAUNCH-time changed-file set (snapshotted
        // on the job at buildCommand time), not the current patch — the model
        // planned section placement against that exact file set, and the
        // client already degrades stale refs per-file if the reviewer has
        // since switched diff/base/PR. Re-deriving from the current patch
        // here would spuriously invalidate every ref in an otherwise-valid
        // guide the moment the view changes mid-generation. Falls back to the
        // current patch only if the snapshot is missing (defensive; should
        // not happen in practice — see agent-jobs.ts's changedFilesSnapshot).
        const changedFiles = meta.changedFilesSnapshot ?? listPatchFiles(currentPatch).map((f) => f.path);
        const { summary, error } = await guide.onJobComplete({ job, meta, changedFiles, launchReview: meta.launchReview });
        if (summary) {
          job.summary = summary;
          // Autosave (#1112): only guides that passed validateGuideOutput ever
          // reach guideResults, so a getGuide hit here IS the validation gate.
          // Failed/invalid guides never write. The job's launch-time context
          // snapshot labels the envelope — never the live session state, which
          // may have PR/diff-switched while the job ran. The launch-time review
          // (the diff the guide describes) is stored beside it for export.
          const validated = guide.getGuide(job.id);
          if (validated) await guideStore.saveForJob(guideSaveJob(job), validated, job.guideContext, meta.launchReview);
        } else {
          // Fail closed: an exit-0 job with empty,
          // malformed, or fully-invalidated output must not look like a
          // successful card that 404s on /api/guide/:id.
          job.status = "failed";
          job.error = error ?? GUIDE_EMPTY_OUTPUT_ERROR;
        }
        return;
      }
    },
  });

  // AI provider setup (graceful — capabilities report unavailable if no provider is registered)
  // Set once bound: "Ask this session" answers only a loopback Host with this port.
  let boundPort: number | undefined;
  // The localhost subdomain this session is advertised at (#2184), read once:
  // the one extra name the loopback Host checks accept.
  const localHostname = getLocalUrlHostname();
  const aiRuntime = aiEnabled ? await createAIRuntime({ getCwd: resolveAgentCwd, sessionBridge: options.sessionBridge, getServerPort: () => boundPort, localHostname, ...(options.tailnetPublished === true ? { tailnet: sessionTailnetGate } : {}) }) : null;

  const isRemote = isRemoteSession();
  // Hover cards for issue, PR and MR links (ref-cards.ts): nothing runs until a card is asked for, and
  // never in remote mode. In a `--tailscale` session only this machine's tabs and the tailnet owner's get
  // them (`refCardsTailnetAllowed`): other devices must not drive the user's gh / glab.
  const refCards = createRefCardsWithLinear(options.refRunner);
  // The app page is served compressed only to sessions reachable from another
  // device: remote mode or --tailscale (#1617). Local sessions are unchanged.
  const compressAppHtml = isRemote || options.tailnetPublished === true;
  const app = openPackedApp(htmlContent, { page: (html) => customThemesPage(html) });
  // Hashed off the request path, so `/api/diff` finds it ready.
  const diagramEngineAssets = createDiagramEngineAssets(options.diagramEngine);
  diagramEngineAssets.warm();
  const semDiffAssets = createSemDiffAssets(options.semDiff);
  semDiffAssets.warm();
  const wslFlag = await isWSL();
  const gitUser = detectGitUser(workspace?.root ?? gitContext?.cwd);

  // Detect repo info (cached for this session)
  // In PR mode, derive from metadata instead of local git
  // Static patch: the session has no repository. Whatever repo the process
  // happens to sit in is NOT the patch's origin, and advertising it would put
  // an unrelated repo and branch in the review header.
  let repoInfo = isStaticPatchMode
    ? undefined
    : isPRMode && prMetadata
    ? { display: getDisplayRepo(prMetadata), branch: `${getMRLabel(prMetadata)} ${getMRNumberLabel(prMetadata)}` }
    : workspace
      ? { display: basename(workspace.root), branch: "Workspace" }
    : await getRepoInfo(gitContext?.cwd);
  if (!isStaticPatchMode && gitContext?.repository?.displayFallback) {
    repoInfo = {
      ...repoInfo,
      display: repoInfo?.display || gitContext.repository.displayFallback,
    };
  }

  // Fetch current platform user (for own-PR/MR detection)
  let prRef = isPRMode && prMetadata ? prRefFromMetadata(prMetadata) : null;
  if (prRef && prMetadata) {
    warmPRContext(prMetadata.url, prRef);
  }
  const platformUser = prRef ? await getPRUser(prRef) : null;
  let prStackInfo = prMetadata ? getPRStackInfo(prMetadata) : null;
  let prDiffScopeOptions = prMetadata
    ? getPRDiffScopeOptions(prMetadata, !!(options.worktreePool || options.agentCwd))
    : [];

  // Fetch full stack tree (best-effort — always try in PR mode so root PRs
  // that target the default branch can still discover descendant PRs)
  let prStackTree: PRStackTree | null = null;
  if (prRef && prMetadata) {
    try {
      prStackTree = await fetchPRStack(prRef, prMetadata);
    } catch {
      // Non-fatal: client falls back to buildMinimalStackTree()
    }
    prStackTreeCache.set(prMetadata.url, prStackTree);
    const resolved = resolveStackInfo(prMetadata, prStackTree, prStackInfo);
    if (resolved && !prStackInfo) {
      prStackInfo = resolved;
      prDiffScopeOptions = getPRDiffScopeOptions(prMetadata, !!(options.worktreePool || options.agentCwd));
    }
  }

  // Fetch GitHub viewed file state (non-blocking — errors are silently ignored)
  let initialViewedFiles: string[] = [];
  if (isPRMode && prRef) {
    try {
      const viewedMap = await fetchPRViewedFiles(prRef);
      initialViewedFiles = Object.entries(viewedMap)
        .filter(([, isViewed]) => isViewed)
        .map(([path]) => path);
    } catch {
      // Non-fatal: viewed state is best-effort
    }
  }

  // Decision promise
  let reviewDecided = false;
  const reviveAgent = options.reviveAgent ? oneReviveAtATime(options.reviveAgent) : undefined;
  let resolveDecision: (result: {
    approved: boolean;
    snapshot?: ReviewSnapshot;
    feedback: string;
    reviewDirectory?: string;
    annotations: unknown[];
    agentSwitch?: string;
    exit?: boolean;
    /** The host closed the session (`POST /api/host/close`): an `exit` that keeps the draft. */
    closedBy?: "agent";
    /** With `closedBy`: the reviewer's unsent comments kept in the draft. */
    unsentAnnotations?: number;
    /** The review was posted to the PR platform (`POST /api/pr-action`); `feedback` is only its status line. */
    platform?: true;
    /**
     * What the decision is about, as the server shows it NOW: the active PR's
     * URL (after any in-place `/api/pr-switch`), the workspace root, or the
     * working tree the active diff reads (a worktree diff type moves it).
     * Absent for a static patch (the caller knows the file).
     */
    target?: string;
  }) => void;
  const decisionPromise = new Promise<{
    approved: boolean;
    snapshot?: ReviewSnapshot;
    feedback: string;
    reviewDirectory?: string;
    annotations: unknown[];
    agentSwitch?: string;
    exit?: boolean;
    /** The host closed the session (`POST /api/host/close`): an `exit` that keeps the draft. */
    closedBy?: "agent";
    /** With `closedBy`: the reviewer's unsent comments kept in the draft. */
    unsentAnnotations?: number;
    /** The review was posted to the PR platform (`POST /api/pr-action`); `feedback` is only its status line. */
    platform?: true;
    /**
     * What the decision is about, as the server shows it NOW: the active PR's
     * URL (after any in-place `/api/pr-switch`), the workspace root, or the
     * working tree the active diff reads (a worktree diff type moves it).
     * Absent for a static patch (the caller knows the file).
     */
    target?: string;
  }>((resolve) => {
    resolveDecision = (result) => {
      reviewDecided = true;
      const target = result.target ?? activeReviewTarget();
      resolve(target ? { ...result, target } : result);
    };
  });

  const reviewAlreadyDecided = () =>
    Response.json({ error: "This review session has already been decided.", code: "already_decided" }, { status: 409 });

  const approval = createReviewApproval(currentSnapshotId, () => reviewDecided);
  const serveSnapshotId = () => approval.serve(() => {
    if (prMetadata) return { kind: "pr", headSha: prMetadata.headSha };
    if (isStaticPatchMode || (!hasLocalAccess && !workspace)) {
      return { kind: "patch", patch: currentPatch, sha256: options.staticPatchSha256 };
    }
    const diffType = currentDiffType;
    const hideWhitespace = currentHideWhitespace;
    const base = currentBase;
    const recompute = workspace
      ? () => workspace.recomputePatch(diffType as WorkspaceDiffType, hideWhitespace)
      : async () => {
        const result = await runVcsDiff(diffType as DiffType, base, gitContext?.cwd, { hideWhitespace, captureFileIdentities: sessionVcsType === "git" });
        return result.error ? null : result.patch;
      };
    return { kind: "vcs", diffType, patch: currentPatch, recompute };
  });

  // Host-only session control (packages/shared/host-control.ts). Closing is
  // the reviewer's Close, marked closedBy "agent", WITHOUT settling the draft
  // or archiving a decision the reviewer never made.
  const hostControlToken = resolveHostControlToken(options.hostControlToken);
  const unsentReviewComments = (): number => {
    const loaded = reviewDrafts.load(currentDraftKeys());
    return loaded.found ? countUnsentDraftComments(loaded.draft) : 0;
  };
  const hostControl: HostControl = {
    status: () => ({
      kind: "review",
      documents: isPRMode && prMetadata ? [prMetadata.url] : [],
      unsentAnnotations: unsentReviewComments(),
      decided: reviewDecided,
    }),
    close: () => {
      if (reviewDecided) return { closed: false, reason: "decided" };
      const unsentAnnotations = unsentReviewComments();
      resolveDecision({ approved: false, feedback: "", annotations: [], exit: true, closedBy: "agent", unsentAnnotations });
      externalAnnotations.broadcast(hostSessionClosedEvent(unsentAnnotations));
      return { closed: true, unsentAnnotations };
    },
  };

  /**
   * Both sides of one path for the current diff, read the way the diff was
   * made (workspace, full-stack PR checkout, local VCS, or the PR platform).
   * Shared by /api/file-content and the package changes route.
   */
  const readDiffFileContents = async (
    filePath: string,
    oldPath: string | undefined,
    requestedBase: string | undefined,
  ): Promise<{ oldContent: string | null; newContent: string | null } | { error: string }> => {
    if (isBinaryPatchFile(currentPatch, filePath)) {
      return { oldContent: null, newContent: null };
    }

    if (workspace) {
      try {
        return await workspace.getFileContents(filePath, oldPath);
      } catch (error) {
        return { error: error instanceof Error ? error.message : "No file access available" };
      }
    }

    // Full-stack PR mode uses local git for file expansion because
    // the patch is no longer the platform's layer diff.
    const fileContentCwd = resolvePRLocalCwd();
    if (
      isPRMode &&
      currentPRDiffScope === "full-stack" &&
      fileContentCwd &&
      prMetadata?.defaultBranch
    ) {
      const baseRef = await resolvePRFullStackBaseRef(
        gitRuntime,
        prMetadata!.defaultBranch,
        fileContentCwd,
      );
      if (!baseRef) return { oldContent: null, newContent: null };
      return getVcsFileContentsForDiff(
        "merge-base",
        baseRef,
        filePath,
        oldPath,
        fileContentCwd,
      );
    }

    // Local review: read file contents from local git
    if (hasLocalAccess) {
      const base = resolveReviewBase(requestedBase);
      const defaultCwd = gitContext?.cwd;
      return getVcsFileContentsForDiff(
        currentDiffType as DiffType,
        base,
        filePath,
        oldPath,
        defaultCwd,
      );
    }

    // PR mode: fetch from platform API using merge-base/head SHAs.
    // The diff is computed against the merge-base (common ancestor), not the
    // base branch tip. File contents must match the diff for hunk expansion.
    if (isPRMode && prMetadata) {
      const oldSha = prMetadata.mergeBaseSha ?? prMetadata.baseSha;
      const [oldContent, newContent] = await Promise.all([
        fetchPRFileContent(prRef!, oldSha, oldPath || filePath),
        fetchPRFileContent(prRef!, prMetadata.headSha, filePath),
      ]);
      return { oldContent, newContent };
    }

    return { error: "No file access available" };
  };

  // Where the current mode reads one side of a repository path, as
  // bytes: shared by /api/review-image (#1598) and the Markdown
  // preview's /api/review-markdown-image, in the same priority order
  // as /api/file-content below.
  const readReviewSide = async (
    side: DiffSide,
    filePath: string,
    oldPath: string | undefined,
    maxBytes: number,
    signal?: AbortSignal,
    requestedBase?: string,
  ): Promise<FileBytesRead> => {
    if (workspace) return workspace.getFileBytes(filePath, oldPath, side, maxBytes);
    const prCwd = resolvePRLocalCwd();
    if (isPRMode && currentPRDiffScope === "full-stack" && prCwd && prMetadata?.defaultBranch) {
      const baseRef = await resolvePRFullStackBaseRef(gitRuntime, prMetadata.defaultBranch, prCwd);
      if (!baseRef) return { kind: "missing" };
      return getFileBytesForDiff(gitRuntime, "merge-base", baseRef, filePath, oldPath, side, maxBytes, prCwd);
    }
    if (hasLocalAccess) {
      return getVcsFileBytesForDiff(
        currentDiffType as DiffType,
        requestedBase !== undefined ? resolveReviewBase(requestedBase) : currentBase,
        filePath,
        oldPath,
        side,
        maxBytes,
        gitContext?.cwd,
      );
    }
    if (isPRMode && prMetadata && prRef) {
      const ref = prRef;
      return readPRImageSide({
        gitRuntime,
        poolCwd: prCwd,
        oldSha: prMetadata.mergeBaseSha ?? prMetadata.baseSha,
        headSha: prMetadata.headSha,
        side,
        filePath,
        oldPath,
        maxBytes,
        fetchBytes: (sha, path, max) => fetchPRFileBytes(ref, sha, path, max),
        signal,
      });
    }
    return { kind: "unavailable" };
  };
  const readReviewLfs: NonNullable<Parameters<typeof handleReviewImageRequest>[0]["readLfsSide"]> = async (pointer, side, filePath, oldPath, signal) => {
    if (workspace) {
      const target = workspace.resolveFileTarget(filePath, oldPath);
      const sources = await resolveDiffSideSources(gitRuntime, target.diffType, target.defaultBranch, target.filePath, target.oldPath, target.cwd);
      return readLocalLfsImage({ cwd: sources?.cwd ?? target.cwd, pointer, worktreePath: sources?.[side]?.kind === "worktree" ? sources[side]!.path : undefined, signal });
    }
    if (isPRMode) {
      const cwd = resolvePRLocalCwd();
      if (!cwd) return { kind: "missing" };
      const head = side === "new" ? await gitRuntime.runGit(["rev-parse", "HEAD"], { cwd }) : null;
      return readLocalLfsImage({ cwd, pointer, worktreePath: head?.stdout.trim() === prMetadata?.headSha ? filePath : undefined, signal });
    }
    const sources = await resolveDiffSideSources(gitRuntime, currentDiffType as DiffType, currentBase, filePath, oldPath, gitContext?.cwd);
    return readLocalLfsImage({ cwd: sources?.cwd ?? gitContext?.cwd, pointer, worktreePath: sources?.[side]?.kind === "worktree" ? sources[side]!.path : undefined, signal });
  };
  // One function for the session: the image sizes keep the LFS objects it verified by it.
  const readLfsSide: Parameters<typeof handleReviewImageRequest>[0]["readLfsSide"] = lfsImagePreviewSupported
    ? (pointer, side, path, oldPath, signal) => runImageRead(() => readReviewLfs(pointer, side, path, oldPath, signal), signal)
    : undefined;
  const imageSizesAdvert = (patch: string) =>
    reviewImageSizesAdvert({
      available: imagePreviewSupported,
      patch,
      readSide: (side, filePath, oldPath, maxBytes, signal) => runImageRead(() => readReviewSide(side, filePath, oldPath, maxBytes, signal), signal),
      readLfsSide,
    });

  // Package changes under package.json and lockfile diffs. The server reads
  // the files and works out every name a lookup would send; the lookup itself
  // runs only when config.json allows it (see package-changes-service.ts).
  let packageRepoRoot: { cwd: string | undefined; root: Promise<string | null> } | null = null;
  const packageChanges = createPackageChangesService({
    snapshotId: () => currentSnapshotId(),
    diffFiles: () => parseDiffToFiles(currentPatch),
    readSide: async (side, path, oldPath, base) => {
      try { validateFilePath(path); if (oldPath) validateFilePath(oldPath); } catch { return { kind: "unreadable", reason: "invalid path" }; }
      const read = await readReviewSide(side, path, oldPath, MAX_PACKAGE_FILE_BYTES, undefined, base);
      if (read.kind === "ok") return { kind: "ok", text: new TextDecoder().decode(read.bytes) };
      if (read.kind === "missing") return { kind: "missing" };
      if (read.kind === "too-large") return { kind: "unreadable", reason: "too large" };
      // No byte reader for this mode: the text reader, whose null cannot tell
      // absent from unreadable, so it counts as unreadable.
      const text = await readDiffFileContents(path, oldPath, base);
      const value = "error" in text ? null : side === "old" ? text.oldContent : text.newContent;
      return value == null ? { kind: "unreadable", reason: "could not be read" } : { kind: "ok", text: value };
    },
    settings: () => {
      if (workspace) {
        const session = workspace;
        return {
          kind: "local",
          dirOf: async (path) => {
            const target = resolveWorkspaceFilePath(session.repos, path);
            return target ? dirname(join(target.repo.cwd, target.repoRelativePath)) : null;
          },
        };
      }
      if (isPRMode) {
        if (!prMetadata || !prRef) return { kind: "none" };
        const ref = prRef;
        return prSettingsSource({
          git: gitRuntime,
          checkout: resolvePRLocalCwd(),
          headSha: prMetadata.headSha,
          fetchBytes: (sha, path, max) => fetchPRFileBytes(ref, sha, path, max),
        });
      }
      if (!hasLocalAccess || isStaticPatchMode) return { kind: "none" };
      return {
        kind: "local",
        dirOf: async (path) => {
          // Patch paths are relative to the repository top level of the
          // directory the diff ran in (a worktree mode runs elsewhere).
          const cwd = resolveVcsCwd(currentDiffType as DiffType, gitContext?.cwd) ?? gitContext?.cwd;
          if (!packageRepoRoot || packageRepoRoot.cwd !== cwd) {
            const known = cwd === gitContext?.cwd ? gitContext?.root : undefined;
            packageRepoRoot = {
              cwd,
              root: known
                ? Promise.resolve(known)
                : gitRuntime.runGit(["rev-parse", "--show-toplevel"], { cwd })
                  .then((r) => (r.exitCode === 0 && r.stdout.trim() ? r.stdout.trim() : null))
                  .catch(() => null),
            };
          }
          const root = await packageRepoRoot.root;
          return root ? dirname(join(root, path)) : null;
        },
      };
    },
    homeDir: () => {
      try { return homedir(); } catch { return null; }
    },
    // A PR review reads from its checkout: wait for it (it is usually still
    // being prepared on first load), and use the platform API only when no
    // checkout can exist, or for now after a timeout (that result is not kept).
    prepare: async () => {
      if (!isPRMode || !prMetadata) return { final: true };
      const meta = prMetadata;
      let checkout = resolvePRLocalCwd(meta);
      let final = true;
      if (!checkout && options.worktreePool) {
        const waited = await waitAtMost(ensurePRLocalCwd(meta), PACKAGE_CHECKOUT_WAIT_MS);
        if (waited.timedOut) final = false;
        else checkout = waited.value;
      }
      if (checkout) return { final };
      return { final, remote: { key: `${meta.mergeBaseSha ?? meta.baseSha}:${meta.headSha}`, budget: REMOTE_PACKAGE_READS } };
    },
    lookupEnabled: () => resolvePackageLookup(loadConfig()),
    env: process.env,
  });

  const requestHostGuard = createRequestHostGuard();
  // The launch switch's reader (packages/shared/launch-switch.ts): in the background, never awaited.
  launchSwitchService().start();
  const server = await startBunServerOnAvailablePort((port) =>
    Bun.serve(withPlannotatorServerHeader({
        hostname: getServerHostname(),
        port,
        // Bun's default 10s idleTimeout kills requests that legitimately park:
        // PR-mode endpoints await the background checkout warmup (a clone that
        // can take minutes) and AI SSE streams can stall between bytes.
        idleTimeout: 0,

        async fetch(req, server) {
          // Who sent it (an SSH session answers its own tunnel as local: this-machine.ts).
          notePeer(req, server);
          // Host allowlist first, before any route (request-host-guard.ts).
          const hostRefusal = requestHostGuard.check(req);
          if (hostRefusal) return hostRefusal;
          // Published over the tailnet: only this computer's owner gets past here (single player; session-tailnet.ts).
          if (options.tailnetPublished === true) {
            const notOwner = refuseTailnetPeer(req);
            if (notOwner) return notOwner;
          }
          // Then no write from another site, before any route (request-origin-guard.ts).
          const originRefusal = refuseCrossOriginWrite(req);
          if (originRefusal) return originRefusal;

          const url = new URL(req.url);

          const hostControlResponse = handleHostControl(req, url, {
            token: hostControlToken,
            getServerPort: () => boundPort,
            control: hostControl,
            ...(options.tailnetPublished === true ? { fromThisMachine: (r: Request) => sessionTailnetAudience(r) === "local" } : {}),
          });
          if (hostControlResponse) return hostControlResponse;
          const live = await liveRoute(req, url);
          if (live) return live;

          // API: Get guide result — live job ids, or `saved:{id}` for a
          // persisted guide loaded from the on-disk store (#1112).
          if (url.pathname.match(/^\/api\/guide\/[^/]+$/) && req.method === "GET") {
            const jobId = decodePathSegment(url.pathname.slice("/api/guide/".length));
            if (jobId === null) return Response.json({ error: MALFORMED_PATH_ERROR }, { status: 400 });
            if (jobId.startsWith(SAVED_GUIDE_ID_PREFIX)) {
              const saved = await guideStore.getSavedGuideData(jobId.slice(SAVED_GUIDE_ID_PREFIX.length));
              if (!saved) return Response.json({ error: "Guide not found" }, { status: 404 });
              return Response.json(saved);
            }
            const result = guide.getGuide(jobId);
            if (!result) return Response.json({ error: "Guide not found" }, { status: 404 });
            return Response.json({ ...result, ...(guideStore.isJobSaved(jobId) ? { saved: true } : {}) });
          }

          // API: Save guide reviewed state. Live job ids also write through to
          // the job's autosaved file; `saved:{id}` ids persist directly.
          const reviewedMatch = url.pathname.match(/^\/api\/guide\/([^/]+)\/reviewed$/);
          if (reviewedMatch && req.method === "PUT") {
            const jobId = decodePathSegment(reviewedMatch[1]);
            if (jobId === null) return Response.json({ error: MALFORMED_PATH_ERROR }, { status: 400 });
            try {
              const body = await req.json() as { reviewed: boolean[] };
              if (Array.isArray(body.reviewed)) {
                if (jobId.startsWith(SAVED_GUIDE_ID_PREFIX)) {
                  const ok = await guideStore.updateSavedReviewed(jobId.slice(SAVED_GUIDE_ID_PREFIX.length), body.reviewed);
                  if (!ok) return Response.json({ error: "Guide not found" }, { status: 404 });
                } else {
                  guide.saveReviewed(jobId, body.reviewed);
                  await guideStore.writeThroughReviewed(jobId, body.reviewed);
                }
              }
              return Response.json({ ok: true });
            } catch {
              return Response.json({ error: "Invalid JSON" }, { status: 400 });
            }
          }

          // API: Portable export of a guide (decision record D1/D9). Resolves
          // `saved:{id}` from the store and live ids from this session's
          // launch review (persisted copy as fallback). No size gate: the file
          // is as big as the diff, and that is the user's call.
          const guideExportMatch = url.pathname.match(/^\/api\/guide\/([^/]+)\/(export|export-info)$/);
          if (guideExportMatch && req.method === "GET") {
            const jobId = decodePathSegment(guideExportMatch[1]);
            if (jobId === null) return Response.json({ error: MALFORMED_PATH_ERROR }, { status: 400 });
            const snapshot = await resolveGuideSnapshotForExport(jobId);
            if (!snapshot) {
              return Response.json({ error: "This guide cannot be exported: its diff was not retained." }, { status: 404 });
            }
            const viewer = resolveGuideViewerAssets(GUIDE_VIEWER_MANIFEST, { baseUrl: process.env.PLANNOTATOR_GUIDE_VIEWER_URL });
            const html = createGuideHtml(snapshot, { viewer });
            const filename = guideExportFilename(snapshot.guide.title);
            if (guideExportMatch[2] === "export-info") {
              return Response.json({
                bytes: new TextEncoder().encode(html).byteLength,
                filename,
                languages: detectGuideLanguages(snapshot.review.rawPatch),
              });
            }
            return new Response(html, {
              status: 200,
              headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Content-Disposition": `attachment; filename="${filename}"`,
                "Cache-Control": "no-store",
              },
            });
          }

          // API: Share a guide on the guide host (guide share hosting
          // contract §7). POST uploads (encrypted unless `public`) and records
          // the link on the saved envelope; DELETE removes it with the stored
          // token; share-info tells the UI whether sharing is on and whether a
          // link already exists. The mutating verbs carry the same
          // cross-origin guard as the other state-changing endpoints: an
          // upload publishes the diff off-machine.
          const guideShareMatch = url.pathname.match(/^\/api\/guide\/([^/]+)\/(share|share-info)$/);
          if (guideShareMatch && guideShareMatch[2] === "share-info" && req.method === "GET") {
            const jobId = decodePathSegment(guideShareMatch[1]);
            if (jobId === null) return Response.json({ error: MALFORMED_PATH_ERROR }, { status: 400 });
            const config = loadConfig();
            const existing = (await guideStore.locateEnvelope(jobId))?.envelope.share;
            return Response.json({
              enabled: resolveSharingEnabled(config),
              serviceUrl: resolveGuideShareUrl(config),
              ...(existing ? { existing: { url: existing.url, createdAt: existing.createdAt } } : {}),
            });
          }
          if (guideShareMatch && guideShareMatch[2] === "share" && (req.method === "POST" || req.method === "DELETE")) {
            if (!callFlowInstallOriginAllowed(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
              return Response.json({ error: "Cross-origin share requests are not allowed" }, { status: 403 });
            }
            const jobId = decodePathSegment(guideShareMatch[1]);
            if (jobId === null) return Response.json({ error: MALFORMED_PATH_ERROR }, { status: 400 });
            const config = loadConfig();
            const serviceUrl = resolveGuideShareUrl(config);
            if (req.method === "POST") {
              if (!resolveSharingEnabled(config)) return Response.json({ error: "sharing disabled" }, { status: 403 });
              // Every body field is optional, so no body at all means the defaults.
              let body: { public?: unknown; ttlSeconds?: unknown };
              try {
                const raw = await req.text();
                const parsed: unknown = raw.trim() === "" ? {} : JSON.parse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
                body = parsed as { public?: unknown; ttlSeconds?: unknown };
              } catch {
                return Response.json({ error: "Invalid JSON" }, { status: 400 });
              }
              if (body.public !== undefined && typeof body.public !== "boolean") return Response.json({ error: "public must be a boolean" }, { status: 400 });
              if (body.ttlSeconds !== undefined && (typeof body.ttlSeconds !== "number" || !Number.isSafeInteger(body.ttlSeconds) || body.ttlSeconds <= 0)) {
                return Response.json({ error: "ttlSeconds must be a positive integer" }, { status: 400 });
              }
              // One link per guide: the envelope is the only place the delete
              // token lives, so a second upload would orphan the first on the
              // host. Remove the existing link before creating another.
              const located = await guideStore.locateEnvelope(jobId);
              const existing = located?.envelope.share;
              if (existing) {
                return Response.json({ error: "This guide already has a share link. Remove it before creating another.", url: existing.url }, { status: 409 });
              }
              const snapshot = await resolveGuideSnapshotForExport(jobId);
              if (!snapshot) {
                return Response.json({ error: "This guide cannot be shared: its diff was not retained." }, { status: 404 });
              }
              try {
                const shared = await shareGuide(snapshot, {
                  serviceUrl,
                  mode: body.public === true ? "plain" : "encrypted",
                  ...(body.ttlSeconds !== undefined ? { ttlSeconds: body.ttlSeconds } : {}),
                  viewer: GUIDE_VIEWER_MANIFEST,
                });
                // `recorded` tells the client whether this Plannotator can
                // remove the link later; without an envelope (guide history
                // off, or an autosave that never happened) only the one-time
                // token can.
                const recorded = located
                  ? updateGuideShare(located.repoKey, located.id, {
                      id: shared.id,
                      url: shared.url,
                      createdAt: new Date().toISOString(),
                      deleteToken: shared.deleteToken,
                      serviceUrl,
                    })
                  : false;
                return Response.json({ ...shared, recorded });
              } catch (e) {
                if (e instanceof GuideShareError) return Response.json({ error: e.message }, { status: 502 });
                throw e;
              }
            }
            // DELETE: the record is the only place the delete token lives, and
            // it names the host the link was created on; the configured share
            // URL may have changed since (or differ from the CLI shell that
            // created the link), and a 404 from the wrong host would forget a
            // link that is still live.
            const located = await guideStore.locateEnvelope(jobId);
            const record = located?.envelope.share;
            if (!located || !record) return Response.json({ error: "No share link for this guide" }, { status: 404 });
            try {
              await unshareGuide(record.id, record.deleteToken, { serviceUrl: record.serviceUrl });
            } catch (e) {
              // Already gone on the host (expired or removed elsewhere): the
              // link is dead either way, so forget it here too.
              if (!(e instanceof GuideShareError && e.status === 404)) {
                if (e instanceof GuideShareError) return Response.json({ error: e.message }, { status: 502 });
                throw e;
              }
            }
            updateGuideShare(located.repoKey, located.id, null);
            return new Response(null, { status: 204 });
          }

          // API: List saved guides for the current repo (#1112)
          if (url.pathname === "/api/guides" && req.method === "GET") {
            return Response.json(await guideStore.listSaved());
          }

          // API: Delete a saved guide (#1112). Its share link goes with it,
          // best effort: the envelope is the only copy of the delete token.
          const savedGuideDeleteMatch = url.pathname.match(/^\/api\/guides\/([^/]+)$/);
          if (savedGuideDeleteMatch && req.method === "DELETE") {
            const savedId = decodePathSegment(savedGuideDeleteMatch[1]);
            if (savedId === null) return Response.json({ error: MALFORMED_PATH_ERROR }, { status: 400 });
            await unshareBeforeDelete((await guideStore.locateEnvelope(`${SAVED_GUIDE_ID_PREFIX}${savedId}`))?.envelope.share);
            const ok = await guideStore.deleteSaved(savedId);
            if (!ok) return Response.json({ error: "Guide not found" }, { status: 404 });
            return Response.json({ ok: true });
          }

          if (savedGuideDeleteMatch && req.method === "PATCH") {
            const savedId = decodePathSegment(savedGuideDeleteMatch[1]);
            if (savedId === null) return Response.json({ error: MALFORMED_PATH_ERROR }, { status: 400 });
            let body: { title?: unknown };
            try {
              body = (await req.json()) as { title?: unknown };
            } catch {
              return Response.json({ error: "Invalid JSON" }, { status: 400 });
            }
            if (!normalizeGuideTitle(body?.title)) return Response.json({ error: "A title is 1 to 200 characters." }, { status: 400 });
            const ok = await guideStore.renameSaved(savedId, body.title as string);
            if (!ok) return Response.json({ error: "Guide not found" }, { status: 404 });
            return Response.json({ ok: true });
          }

          // API: Get a failed guide job's captured raw output for manual repair
          const guideOutputMatch = url.pathname.match(/^\/api\/guide\/([^/]+)\/output$/);
          if (guideOutputMatch && req.method === "GET") {
            const jobId = guideOutputMatch[1];
            const payload = guide.getFailedPayload(jobId);
            if (payload === null) return Response.json({ error: "No captured output" }, { status: 404 });
            return Response.json({ payload });
          }

          // API: Manually submit corrected guide JSON for a failed job
          const guideSubmitMatch = url.pathname.match(/^\/api\/guide\/([^/]+)\/submit$/);
          if (guideSubmitMatch && req.method === "POST") {
            const jobId = guideSubmitMatch[1];
            const existingJob = agentJobs.getJob(jobId);
            if (!existingJob) return Response.json({ error: "Job not found" }, { status: 404 });
            if (existingJob.status !== "failed" && existingJob.status !== "killed") {
              return Response.json({ error: "This job already has a guide" }, { status: 409 });
            }
            try {
              const body = await req.json() as { payload?: string };
              const payload = typeof body.payload === "string" ? body.payload : "";
              // Fallback only — submitManualOutput prefers the job's own
              // launch-time changed-file set (guide.launchChangedFiles,
              // recorded by onJobComplete) over this current-patch derivation.
              const changedFiles = listPatchFiles(currentPatch).map((f) => f.path);
              const result = guide.submitManualOutput(jobId, payload, changedFiles);
              if ("error" in result) return Response.json({ error: result.error }, { status: 400 });
              const { sections, files } = result;
              agentJobs.completeJobExternally(jobId, {
                correctness: "Guide Generated",
                explanation: `${sections} section${sections !== 1 ? "s" : ""}, ${files} file${files !== 1 ? "s" : ""} placed (manually repaired)`,
                confidence: 1,
              });
              // A manually repaired guide passed the same validateGuideOutput
              // gate as an automatic one — persist it too (#1112), labeled
              // with the job's own launch-time context snapshot.
              const repaired = guide.getGuide(jobId);
              if (repaired) await guideStore.saveForJob(guideSaveJob(existingJob), repaired, existingJob.guideContext, guide.getLaunchReview(jobId) ?? undefined);
              return Response.json({ ok: true, sections, files });
            } catch {
              return Response.json({ error: "Invalid JSON" }, { status: 400 });
            }
          }

          // API: Get diff content
          if (url.pathname === "/api/diff" && req.method === "GET") {
            maybeRefreshRemoteBaseInfo();
            // Snapshot the served state BEFORE the sidecar await: the startup
            // base upgrade can land mid-await, and reading the globals after
            // it would pair a rebuilt patch with sections computed from the
            // old base — a misgrouped panel. snapshotId travels with the
            // patch it identifies: a mid-await upgrade bumps draftKey, and
            // this client's next freshness probe (echoing the OLD id) raises
            // the Refresh banner for the consistent old snapshot served here.
            const servedPatch = currentPatch;
            const servedPRMetadata = prMetadata;
            const servedBase = currentBase;
            const servedGitRef = currentGitRef;
            const servedError = currentError;
            const servedDiffType = currentDiffType;
            const servedHideWhitespace = currentHideWhitespace;
            const servedPRDiffScope = currentPRDiffScope;
            const servedSnapshotId = serveSnapshotId();
            const servedGitContext = clientGitContext;
            const servedDraftTarget = localDraftTarget;
            const sections = await buildSectionsSidecar(servedBase, servedDiffType as string);
            const commitInfo = await buildCommitInfoSidecar(servedDiffType as string);
            const generatedFiles = await buildGeneratedFilesSidecar(servedPatch, servedDiffType as string);
            return Response.json({
              rawPatch: servedPatch,
              aiReviewContext: buildCurrentAiReviewContext(servedPatch, servedBase, servedDiffType as DiffType),
              aiEnabled,
              gitRef: servedGitRef,
              snapshotId: servedSnapshotId,
              localDraftTarget: servedDraftTarget,
              origin,
              mode: isWorkspaceMode ? "workspace" : undefined,
              diffType: hasLocalAccess || isWorkspaceMode || isStaticPatchMode ? servedDiffType : undefined,
              // Echo the active base so a page refresh or reconnect rehydrates
              // the picker to what the server is actually using — not the
              // detected default.
              base: hasLocalAccess ? servedBase : undefined,
              hideWhitespace: servedHideWhitespace,
              ...(workspace && { diffOptions: workspace.diffOptions }),
              gitContext: hasLocalAccess ? servedGitContext : undefined,
              sharingEnabled,
              approvalNotesSupported,

              serverSession,
              imagePreviewSupported,
              lfsImagePreviewSupported,
              ...(await imageSizesAdvert(servedPatch)),
              markdownPreviewSupported,
              repoFilesSupported,
              // Session-constant, read once by the page at mount.
              diagramEngine: await diagramEngineAssets.advert(),
              semDiff: await semDiffAssets.advert(),
              ...sourceKindAdvert,
              // Mount is the only place the pin matters, so it rides /api/diff
              // alone (not the switch endpoints).
              ...(options.openStatePinned && { openStatePinned: true }),
              // `--title` (#2289): session-constant, read by the page at mount.
              ...(options.title && { title: options.title }),
              shareBaseUrl,
              repoInfo,
              isWSL: wslFlag,
              // config.json `markdownExtensions`: extra extensions the review
              // UI's Markdown preview treats as Markdown.
              markdownExtensions: getExtraMarkdownExtensions(),
              // PR mode advertises the ready PR checkout (null while warming), so
              // the Open-in button gates correctly from the initial load — not
              // the launch repo. Non-PR keeps the workspace/local cwd.
              ...(isPRMode
                ? { agentCwd: resolvePRLocalCwd() ?? null }
                : workspace
                  ? { agentCwd: workspace.root }
                  : options.agentCwd
                    ? { agentCwd: options.agentCwd }
                    : {}),
              ...(isPRMode && {
                prMetadata: servedPRMetadata,
                platformUser,
                prStackInfo,
                prStackTree,
                prDiffScope: servedPRDiffScope,
                prDiffScopeOptions,
              }),
              ...(isPRMode && layerPatchIncomplete && { prPatchIncomplete: true, prPatchUpgradeAvailable: layerUpgradeAvailable }),
              ...(isPRMode && initialViewedFiles.length > 0 && { viewedFiles: initialViewedFiles }),
              ...(sections && { sections }),
              ...(commitInfo && { commitInfo }),
              ...(generatedFiles && { generatedFiles }),
              ...(baseBehindRemote && { baseBehindRemote: true }),
              ...(servedError && { error: servedError }),
              callFlow: await getCallFlowAdvert(servedDiffType as DiffType),
              serverConfig: getServerConfig(gitUser, agentToolHostForServer(options.sessionBridge), { cookieHost: !isRemote && options.tailnetPublished !== true }),
              ...getAutoUpdateAdvert(),
              ...getUpdateAdvert(origin, { exposed: isRemote || options.tailnetPublished === true }),
            });
          }

          // API: List apps the host can open a file in (Open in App control).
          if (url.pathname === "/api/open-in/apps" && req.method === "GET") {
            // Static patch mode has no tree the patch's paths belong to, so
            // advertise no apps: the client hides the control rather than
            // offering to open a same-named file from an unrelated checkout.
            if (isStaticPatchMode) return Response.json({ available: false, apps: [] });
            return handleOpenInApps({ exposed: options.tailnetPublished === true });
          }

          // API: Open a file in an app. Resolves the repo-relative `git diff`
          // path against the VCS root server-side (resolveAgentCwd folds in
          // workspace.root, the PR local checkout, resolveVcsCwd(gitContext.cwd),
          // and process.cwd()) — not the client `base`, which is wrong when
          // review runs from a subdirectory — then containment-checks it.
          if (url.pathname === "/api/open-in" && req.method === "POST") {
            if (isGitButlerCommittedView()) {
              return Response.json(
                { error: "Open in app is unavailable for committed GitButler views" },
                { status: 400 },
              );
            }
            // A static patch's paths are relative to whatever tree produced
            // the patch, which this process cannot know — resolving them
            // against process.cwd() would open an unrelated file with the
            // same name. Refuse instead of guessing.
            if (isStaticPatchMode) {
              return Response.json(
                { error: "Open in app is unavailable for a static patch review" },
                { status: 400 },
              );
            }
            return handleOpenIn(req, { resolveRoot: resolveOpenInRoot, serverSession, exposed: options.tailnetPublished === true });
          }

          // API: cheap staleness probe — has the underlying VCS state changed
          // since the current diff snapshot was computed? Best-effort: anything
          // that cannot be fingerprinted reports fresh (no banner).
          if (url.pathname === "/api/diff/fresh" && req.method === "GET") {
            // In PR review the local checkout can appear (pool warmup) or change
            // (in-place PR switch) after the initial /api/diff, so re-advertise it
            // on every probe — the Open-in control tracks the current checkout
            // without a page reload. resolvePRLocalCwd() is null until a usable
            // checkout exists. Non-PR sessions never carry this field.
            const prCwdAdvert = isPRMode ? { agentCwd: resolvePRLocalCwd() ?? null } : {};
            const baseline = currentFingerprint;
            // Carry baseBehindRemote on EVERY response — the client sets the flag
            // unconditionally on each probe, so omitting it here clears the
            // "behind GitHub" banner for that poll (a flicker) until the next one.
            const behind = baseBehindRemote ? { baseBehindRemote: true } : {};
            // Per-CLIENT staleness: the client echoes the snapshotId it is
            // rendering; a mismatch means the SERVER's snapshot moved under it
            // (startup base upgrade, a switch from another tab, an in-place PR
            // switch) regardless of what the VCS fingerprint says. This is what
            // lets one server serve multiple tabs holding different snapshots
            // without lying to any of them. The "snapshot:" fingerprint keys
            // the client's dismissal to the server snapshot that made it stale.
            const clientSnapshot = url.searchParams.get("snapshot");
            const serverSnapshot = currentSnapshotId();
            if (clientSnapshot && clientSnapshot !== serverSnapshot) {
              return Response.json({
                fresh: false,
                fingerprint: `snapshot:${serverSnapshot}`,
                ...behind,
                ...prCwdAdvert,
              });
            }
            if (baseline == null) return Response.json({ fresh: true, ...behind, ...prCwdAdvert });
            const probe = await computeDiffFingerprint();
            // A diff switch landing mid-probe replaces the snapshot (and its
            // fingerprint); report fresh and let the next poll compare
            // against the new baseline.
            if (currentFingerprint !== baseline) return Response.json({ fresh: true, ...behind, ...prCwdAdvert });
            const fresh = probe == null || probe === baseline;
            // Deliberately NO maybeRefreshRemoteBaseInfo() here (#1553). This
            // endpoint is polled every 5s for as long as the page is open, so
            // hanging the 60s remote probe off it made an idle review contact
            // the remote once a minute forever — one hardware-key touch prompt
            // per minute on a smartcard-backed SSH setup, with no visible UI
            // activity. The remote is now queried on the interactions that can
            // actually change the answer: startup, /api/diff, /api/diff/switch
            // (which backs the Refresh button and the base/diff pickers), and
            // the explicit Fetch. `baseBehindRemote` still rides every
            // response below, from the cached value, so the banner neither
            // flickers nor disappears between refreshes.
            // The probe fingerprint lets the client distinguish "still the
            // same staleness I dismissed" from "ANOTHER change landed since".
            return Response.json({
              fresh,
              ...(fresh ? {} : { fingerprint: probe }),
              ...(baseBehindRemote && { baseBehindRemote: true }),
              ...prCwdAdvert,
            });
          }

          // API: fetch the remote default branch so the local baseline catches
          // up with GitHub. Client re-runs /api/diff/switch afterwards.
          if (url.pathname === "/api/fetch-base" && req.method === "POST") {
            if (!gitRemoteSessionApplies()) {
              return Response.json({ error: "Not available in this mode" }, { status: 400 });
            }
            const branchRef =
              remoteDefaultInfo?.branch ??
              (currentBase.startsWith("origin/") ? currentBase : null);
            if (!branchRef) {
              return Response.json({ error: "No remote-tracking base to fetch" }, { status: 400 });
            }
            const branchName = branchRef.replace(/^origin\//, "");
            const result = await gitRuntime.runGit(
              ["fetch", "--end-of-options", "origin", branchName],
              { cwd: gitContext?.cwd, timeoutMs: 30_000 },
            );
            if (result.exitCode !== 0) {
              return Response.json(
                { error: result.stderr.trim() || "git fetch failed" },
                { status: 500 },
              );
            }
            // Re-query the remote (fresh ls-remote) and recompute, rather than
            // trusting a cached tip: a narrow/single-branch fetch refspec can
            // exit 0 without advancing refs/remotes/origin/<branch>, so we must
            // observe the actual post-fetch state. If the ref didn't move, the
            // banner honestly stays instead of silently clearing. With the remote
            // check off (#1553) this is a no-op, which is consistent: that
            // session never shows the banner in the first place.
            await refreshRemoteBaseInfo();
            return Response.json({ ok: true, baseBehindRemote });
          }


          // API: Snapshot-bound call-stack impact analysis.
          if (url.pathname === "/api/call-flow" && req.method === "GET") {
            // A hard VCS failure before analyze() (e.g. patch materialization
            // hitting an unreadable file) must still produce the JSON error
            // envelope the client's quiet-failure UX parses, never a bare 500.
            let result: CallFlowResponse;
            try {
              result = await getCallFlow(url);
            } catch (error) {
              result = {
                status: "error",
                reason: "analysis-failed",
                message: error instanceof Error ? error.message : String(error),
              };
            }
            return Response.json(result, {
              status: result.status === "stale" ? 409 : 200,
              headers: { "Cache-Control": "no-store" },
            });
          }

          // API: Opt-in CallDiff runtime install. Single-flighted: concurrent
          // POSTs join the in-flight install. Node preflight runs before any
          // download, and a cross-origin POST is rejected because this
          // endpoint starts a native runtime download and build.
          if (url.pathname === "/api/call-flow/install" && req.method === "POST") {
            if (!callFlowInstallOriginAllowed(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
              return Response.json({ error: "Cross-origin install requests are not allowed" }, { status: 403 });
            }
            let request: ReturnType<typeof parseCallFlowInstallRequest>;
            try {
              request = parseCallFlowInstallRequest(await req.json());
            } catch {
              request = null;
            }
            if (!request) return Response.json({ error: "Invalid call-flow install request" }, { status: 400 });
            const advert = await getCallFlowAdvert(currentDiffType as DiffType, true);
            const languageIds = resolveCallFlowInstallTargets(
              request.languageIds,
              advert.installPlan?.languageIds,
              advert.available,
            );
            if (!advert.installable || languageIds.length === 0) {
              return Response.json({ error: advert.message ?? "No call-flow language support needs installation." }, { status: 409 });
            }
            const status = await callFlowInstall.start(languageIds);
            return Response.json(status, { headers: { "Cache-Control": "no-store" } });
          }

          // API: Poll the in-app runtime install. done persists until the
          // runtime advert resolves available; error persists until the next
          // install POST retries.
          if (url.pathname === "/api/call-flow/install-status" && req.method === "GET") {
            return Response.json(callFlowInstall.getStatus(), { headers: { "Cache-Control": "no-store" } });
          }

          // Read-only capability refresh. It deliberately does not share the
          // settings mutation epoch, so install completion cannot supersede a
          // concurrent toggle write.
          if (url.pathname === "/api/review-analysis" && req.method === "GET") {
            if (reviewAnalysisMutationEpoch !== null) {
              return Response.json({ superseded: true }, { headers: { "Cache-Control": "no-store" } });
            }
            const analysisEpoch = reviewAnalysisEpoch;
            const viewEpoch = diffSwitchEpoch;
            const scopeEpoch = prScopeEpoch;
            const callFlow = await getCallFlowAdvert();
            if (
              analysisEpoch !== reviewAnalysisEpoch
              || reviewAnalysisMutationEpoch !== null
              || viewEpoch !== diffSwitchEpoch
              || scopeEpoch !== prScopeEpoch
            ) {
              return Response.json({ superseded: true });
            }
            return Response.json({ callFlow }, { headers: { "Cache-Control": "no-store" } });
          }

          // API: Persist analysis toggles and immediately re-advertise both
          // independent capabilities. This makes enabling a layer live in the
          // current review instead of requiring a reload.
          if (url.pathname === "/api/review-analysis" && req.method === "POST") {
            const analysisEpoch = ++reviewAnalysisEpoch;
            reviewAnalysisMutationEpoch = analysisEpoch;
            const viewEpoch = diffSwitchEpoch;
            const scopeEpoch = prScopeEpoch;
            try {
              const reviewAnalysis = parseReviewAnalysisConfig(await req.json());
              if (!reviewAnalysis) {
                return Response.json({ error: "Invalid analysis settings" }, { status: 400 });
              }
              if (analysisEpoch !== reviewAnalysisEpoch) {
                return Response.json({ superseded: true });
              }
              const nextCallFlowEnabled = reviewAnalysis.callFlow ?? callFlowEnabled();
              const callFlow = await getCallFlowAdvert(currentDiffType as DiffType, nextCallFlowEnabled);
              if (
                analysisEpoch !== reviewAnalysisEpoch
                || viewEpoch !== diffSwitchEpoch
                || scopeEpoch !== prScopeEpoch
              ) {
                return Response.json({ superseded: true });
              }
              if (!saveConfig({ reviewAnalysis })) return Response.json({ error: "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it." }, { status: 500 });
              if (!nextCallFlowEnabled) callFlowService.cancelAll();
              return Response.json({ callFlow });
            } catch {
              return Response.json({ error: "Invalid request" }, { status: 400 });
            } finally {
              // A read-only advert refresh that began during this mutation
              // must not publish capabilities computed from the old config
              // after the mutation response. The second transition marks the
              // write as settled without allowing GET to supersede it.
              if (reviewAnalysisEpoch === analysisEpoch) reviewAnalysisEpoch++;
              if (reviewAnalysisMutationEpoch === analysisEpoch) reviewAnalysisMutationEpoch = null;
            }
          }

          // API: Linear commit history for the Commits panel. Local git and
          // jj sessions only — PR/workspace/GitButler/p4 don't offer the view
          // (same gate the client's commitsCapable applies). Computed against
          // the same cwd as the active diff so worktree sessions list the
          // worktree's history, and against the active base so the divider
          // matches the review baseline (jj: the compare target, see
          // resolveJjCommitRailBase).
          if (url.pathname === "/api/commits" && req.method === "GET") {
            const commitsVcs = sessionVcsType ?? "git";
            if (!gitContext || isPRMode || workspace || (commitsVcs !== "git" && commitsVcs !== "jj")) {
              return Response.json(
                { error: "Commit history is only available for local git and jj reviews" },
                { status: 400 },
              );
            }
            const limitParam = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
            const before = url.searchParams.get("before") ?? undefined;
            const commitsCwd = resolveVcsCwd(currentDiffType as DiffType, gitContext.cwd);
            const pageOptions = {
              ...(Number.isFinite(limitParam) && { limit: limitParam }),
              ...(before !== undefined && { before }),
            };
            let page;
            try {
              if (commitsVcs === "jj") {
                const railBase = resolveJjCommitRailBase(currentBase, clientGitContext ?? gitContext);
                page = await listJjCommitHistory(jjRuntime, railBase.target, commitsCwd, {
                  ...pageOptions,
                  baseLabel: railBase.label,
                });
              } else {
                page = await listCommitHistory(gitRuntime, currentBase, commitsCwd, pageOptions);
              }
            } catch (err) {
              return Response.json(
                { error: err instanceof Error ? err.message : "Could not read commit history" },
                { status: 500 },
              );
            }
            if (!page) {
              return Response.json({ error: "Could not read commit history" }, { status: 500 });
            }
            // Best-effort author avatars from the origin forge (memoized per
            // session; misses just render the initials fallback client-side).
            const avatars = await commitAvatars.resolve(
              commitsCwd,
              page.commits.map((c) => c.authorEmail),
            );
            for (const c of page.commits) {
              const avatarUrl = avatars.get(c.authorEmail);
              if (avatarUrl) c.avatarUrl = avatarUrl;
            }
            return Response.json(page);
          }

          // API: Switch diff type (requires local file access)
          if (url.pathname === "/api/diff/switch" && req.method === "POST") {
            // Capture the ordering token BEFORE any await. Body delivery can
            // finish out of arrival order under network jitter, so capturing the
            // epoch after `await req.json()` let a slow-body OLDER request bump
            // last and overwrite a newer, already-confirmed switch.
            const switchEpoch = ++diffSwitchEpoch;
            // The remote probe moved here from the 5s freshness poll (#1553).
            // This endpoint backs the diff-type and base pickers AND the
            // "Diff out of date · Refresh" button, so it fires exactly when the
            // reviewer asks for a fresh answer rather than on a timer. Kicked
            // off fire-and-forget: a hanging remote must never make a diff
            // switch wait on the network, so this response still reports the
            // cached staleness and the next one carries the refreshed value.
            maybeRefreshRemoteBaseInfo();
            if (!hasLocalAccess && !workspace) {
              return Response.json(
                { error: "Not available without local file access" },
                { status: 400 },
              );
            }
            try {
              const body = (await req.json()) as { diffType: DiffType | WorkspaceDiffType; base?: string; hideWhitespace?: boolean; explicitBase?: boolean };
              let newDiffType = body.diffType;

              if (typeof newDiffType !== "string" || !newDiffType) {
                return Response.json(
                  { error: "Missing diffType" },
                  { status: 400 }
                );
              }

              // Don't commit hideWhitespace to shared state yet — a request that
              // ends up superseded must not leave its value behind. Compute the
              // diff with a local, then commit only if we win the epoch check.
              const effectiveHideWhitespace = typeof body.hideWhitespace === "boolean"
                ? body.hideWhitespace
                : currentHideWhitespace;

              if (workspace) {
                const snapshot = await workspace.rebuild({
                  diffType: newDiffType,
                  hideWhitespace: effectiveHideWhitespace,
                });
                if (switchEpoch !== diffSwitchEpoch) {
                  return Response.json({ superseded: true });
                }
                currentHideWhitespace = effectiveHideWhitespace;
                currentPatch = snapshot.rawPatch;
                currentFileIdentities = undefined;
                currentGitRef = snapshot.gitRef;
                currentDiffType = workspace.diffType;
                currentError = snapshot.error;
                draftKey = contentHash(currentPatch);
                captureDiffFingerprint();

                return Response.json({
                  rawPatch: currentPatch,
                  // Snapshot arg: robust against a future await sneaking in
                  // between the epoch check and this response.
                  aiReviewContext: buildCurrentAiReviewContext(snapshot.rawPatch),
                  gitRef: currentGitRef,
                  snapshotId: serveSnapshotId(),
                  approvalNotesSupported,

                  serverSession,
                  imagePreviewSupported,
                  lfsImagePreviewSupported,
                  ...(await imageSizesAdvert(currentPatch)),
                  markdownPreviewSupported,
                  repoFilesSupported,
                  ...sourceKindAdvert,
                  diffType: currentDiffType,
                  diffOptions: workspace.diffOptions,
                  hideWhitespace: currentHideWhitespace,
                  ...(currentError && { error: currentError }),
                  callFlow: await getCallFlowAdvert(),
                });
              }

              if (sessionVcsType && !vcsOwnsDiffType(sessionVcsType, newDiffType as string)) {
                return Response.json(
                  { error: `Diff type is not available in this ${sessionVcsType} session` },
                  { status: 400 },
                );
              }

              // Guard against non-string payloads — resolveBaseBranch calls
              // string methods and would throw a TypeError otherwise. Mirrors
              // Pi's guard so both runtimes validate identically.
              const requestedBase = typeof body.base === "string" ? body.base : undefined;
              // An explicit pick from the base picker is honored verbatim —
              // the local/remote groups are distinct choices, so "main" must
              // not be canonicalized to "origin/main" when the user chose the
              // local ref on purpose. Sticky: later echoes of that choice
              // (diff-type switches, refreshes) must not re-canonicalize it.
              const nextBaseExplicitlyChosen = baseExplicitlyChosen ||
                (body.explicitBase === true && !!requestedBase);
              const requestedDiffType = newDiffType as DiffType;
              const availability = clientGitContext
                ? resolveAvailableDiffType(clientGitContext, requestedDiffType, nextBaseExplicitlyChosen)
                : { diffType: requestedDiffType };
              newDiffType = availability.diffType;
              // A jj revision rewritten since it was opened (the working copy
              // on every save) resolves to its change's current version, so
              // Refresh and rail clicks never serve a frozen snapshot.
              if (sessionVcsType === "jj") {
                newDiffType = await canonicalizeJjCommitDiffType(jjRuntime, newDiffType as string, gitContext?.cwd) as DiffType;
              }
              const base = resolveReviewBase(
                requestedBase,
                nextBaseExplicitlyChosen,
                currentBase,
              );
              const defaultCwd = gitContext?.cwd;

              // Run the new diff
              const result = await runVcsDiff(newDiffType as DiffType, base, defaultCwd, {
                hideWhitespace: effectiveHideWhitespace,
                captureFileIdentities: sessionVcsType === "git",
              });
              const resultContext = sessionVcsType === "gitbutler" && result.gitContext?.vcsType === "gitbutler"
                ? result.gitContext
                : undefined;
              const resultBase = resultContext?.defaultBranch ?? base;

              // A newer switch started while we computed — abandon before
              // touching shared state so we never clobber the latest request.
              if (switchEpoch !== diffSwitchEpoch) {
                return Response.json({ superseded: true });
              }

              // Stage every field locally. No shared review state is written
              // until the final epoch guard, so a newer invalid request cannot
              // strand a patch/fingerprint from this request beside the prior
              // GitButler context revision.
              const previousDiffType = currentDiffType;

              // Recompute gitContext for the effective cwd so the client's
              // sidebar (current branch, default branch, diff-mode options)
              // reflects the worktree we're now reviewing — not the main
              // repo's startup state. Best-effort: on failure the client
              // keeps its existing context.
              //
              // Skipped for same-cwd commit:<sha> switches — the commit-rail
              // hot path (three git enumerations dominated click latency; a
              // historical commit's diff can't change any of it). The client
              // keeps its existing context when the field is absent.
              let updatedContext = resultContext;
              let updatedContextRevision = resultContext
                ? getGitButlerContextRevision(resultContext) ?? ""
                : undefined;
              if (!updatedContext && gitContext && !isSameCwdCommitSwitch(previousDiffType as string, newDiffType as string)) {
                try {
                  const effectiveCwd = resolveVcsCwd(newDiffType as DiffType, gitContext.cwd);
                  updatedContext = await getVcsContext(effectiveCwd, sessionVcsType);
                  updatedContextRevision = getGitButlerContextRevision(updatedContext) ?? "";
                } catch {
                  /* best-effort */
                }
              }

              // Base may have changed — re-evaluate behind-ness from the
              // cached remote tip (cheap, local-only).
              // Await (not fire-and-forget) so the switch response carries the
              // freshly-recomputed baseBehindRemote — otherwise the banner lags a
              // poll cycle switching INTO a base-relative mode, or lingers stale
              // switching AWAY from one. Local rev-parse only; cheap.
              const nextBase = updatedContext && sessionVcsType === "gitbutler"
                ? updatedContext.defaultBranch
                : resultBase;
              const nextBaseBehindRemote = await computeBaseBehindRemote(
                nextBase,
                newDiffType as string,
                nextBaseExplicitlyChosen,
              ).catch(() => false);
              const sections = await buildSectionsSidecar(nextBase, newDiffType as string);
              const commitInfo = await buildCommitInfoSidecar(newDiffType as string);
              const generatedFiles = await buildGeneratedFilesSidecar(result.patch, newDiffType as string);
              const [switchCallFlow, nextDraftTarget] = await Promise.all([
                getCallFlowAdvert(newDiffType as DiffType),
                isPRMode ? null : localGitDraftTargetKey({
                  diffType: newDiffType, base: nextBase, cwd: gitContext?.cwd ?? process.cwd(),
                  defaultBase: remoteCheckEnabled && !nextBaseExplicitlyChosen ? detectedCompareTarget() : undefined,
                  vcsType: sessionVcsType,
                }, gitRuntime.runGit),
              ]);
              // Final guard: if a newer switch took over during the trailing
              // awaits, don't emit — the client would misapply our stale body
              // over the newer one (which has its own response inbound).
              if (switchEpoch !== diffSwitchEpoch) {
                return Response.json({ superseded: true });
              }
              currentHideWhitespace = effectiveHideWhitespace;
              currentPatch = result.patch;
              currentFileIdentities = result.fileIdentities;
              currentGitRef = result.label;
              currentDiffType = newDiffType;
              currentBase = nextBase;
              baseEverSwitched = true;
              baseExplicitlyChosen = nextBaseExplicitlyChosen;
              baseBehindRemote = nextBaseBehindRemote;
              currentError = result.error;
              draftKey = contentHash(currentPatch);
              // Session-context adoption is provider-scoped: gitbutler (as
              // before this change) because its stack topology is the
              // context, and jj so the jj-line availability/fallback stays
              // fresh across reloads. Plain git keeps the launch-frozen
              // session context — currentBranch labels the launch cwd in
              // WorktreePicker and the feedback branch label, and adopting a
              // switched worktree's recomputed context here would repoint
              // those on the next reload.
              const adoptContext =
                updatedContext !== undefined &&
                (sessionVcsType === "gitbutler" || sessionVcsType === "jj");
              const nextClientContext = adoptContext
                ? updatedContext
                : clientGitContext;
              if (nextClientContext) {
                clientGitContext = {
                  ...nextClientContext,
                  diffFallback: availability.fallback
                    ? {
                        requestedDiffType,
                        effectiveDiffType: newDiffType,
                        message: availability.fallback.message,
                        candidates: availability.fallback.candidates,
                      }
                    : undefined,
                };
              }
              if (updatedContext && sessionVcsType === "gitbutler") {
                currentContextRevision = updatedContextRevision ?? "";
              }
              captureDiffFingerprint(result.fingerprint, nextDraftTarget);
              return Response.json({
                rawPatch: currentPatch,
                // Snapshot args: robust against a future await sneaking in
                // between the epoch check and this response.
                aiReviewContext: buildCurrentAiReviewContext(result.patch, currentBase),
                gitRef: currentGitRef,
                snapshotId: serveSnapshotId(),
                localDraftTarget: nextDraftTarget,
                ...(nextDraftTarget && { draftState: reviewDrafts.state({ ...localReviewDraftKeys(draftKey, nextDraftTarget), legacyPatchKey: undefined }) }),
                approvalNotesSupported,

                serverSession,
                imagePreviewSupported,
                lfsImagePreviewSupported,
                ...(await imageSizesAdvert(currentPatch)),
                markdownPreviewSupported,
                repoFilesSupported,
                ...sourceKindAdvert,
                diffType: currentDiffType,
                // Echo the base the server actually used. resolveBaseBranch
                // trusts the caller verbatim; this echo lets the client
                // confirm the request landed (and pick it up when the client
                // didn't supply one and we fell back to detected default).
                base: currentBase,
                hideWhitespace: currentHideWhitespace,
                ...(sections && { sections }),
                ...(commitInfo && { commitInfo }),
                ...(generatedFiles && { generatedFiles }),
                ...(baseBehindRemote && { baseBehindRemote: true }),
                // The response still carries a transiently recomputed context
                // (worktree switches on plain git) even when the session did
                // not adopt it — matching the pre-jj-line behavior.
                // Emitted only when a context was actually recomputed: on a
                // same-cwd commit:<sha> switch (recompute skipped) the client
                // keeps what it has. Echoing the launch-frozen session context
                // here would revert the base picker and commit-baseline list
                // on every Commits-rail click.
                ...(updatedContext
                  ? {
                      gitContext: {
                        ...updatedContext,
                        diffFallback: clientGitContext?.diffFallback,
                      },
                    }
                  : {}),
                ...(currentError && { error: currentError }),
                callFlow: switchCallFlow,
              });
            } catch (err) {
              const message =
                err instanceof Error ? err.message : "Failed to switch diff";
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // API: Switch PR diff scope between the platform layer diff and a local full-stack diff.
          if (url.pathname === "/api/pr-diff-scope" && req.method === "POST") {
            if (!isPRMode || !prMetadata) {
              return Response.json({ error: "Not in PR mode" }, { status: 400 });
            }

            try {
              const body = (await req.json()) as { scope?: PRDiffScope };
              if (body.scope !== "layer" && body.scope !== "full-stack") {
                return Response.json({ error: "Invalid PR diff scope" }, { status: 400 });
              }

              const scopeEpoch = ++prScopeEpoch;
              // A newer scope select or pr-switch landed while this request
              // was parked on an await: drop this request's writes and return
              // the newest state so the client converges on it.
              const supersededResponse = async () => {
                const callFlow = await getCallFlowAdvert();
                return Response.json({
                  rawPatch: currentPatch,
                  aiReviewContext: buildCurrentAiReviewContext(),
                  gitRef: currentGitRef,
                  snapshotId: serveSnapshotId(),
                  prMetadata,
                  draftState: reviewDrafts.state(currentDraftKeys()),
                  approvalNotesSupported,

                  serverSession,
                  imagePreviewSupported,
                  lfsImagePreviewSupported,
                  ...(await imageSizesAdvert(currentPatch)),
                  markdownPreviewSupported,
                  repoFilesSupported,
                  ...sourceKindAdvert,
                  prDiffScope: currentPRDiffScope,
                  ...(layerPatchIncomplete && { prPatchIncomplete: true, prPatchUpgradeAvailable: layerUpgradeAvailable }),
                  ...(currentError && { error: currentError }),
                  callFlow,
                });
              };

              if (body.scope === "layer") {
                // Upgrade path: the platform withheld per-file content for
                // this PR (too large). Once the local checkout is ready,
                // recompute the exact layer diff locally and replace the
                // truncated API reconstruction. Snapshot the PR before the
                // await — a pr-switch landing mid-recompute must not have its
                // patch overwritten with the previous PR's diff.
                const upgradeMetadata = prMetadata;
                let upgradeError: string | undefined;
                if (layerPatchIncomplete && options.worktreePool && upgradeMetadata) {
                  const upgradeCwd = await ensurePRLocalCwd(upgradeMetadata);
                  if (upgradeCwd && prMetadata === upgradeMetadata) {
                    const result = await runPRLayerLocalDiff(gitRuntime, upgradeMetadata, upgradeCwd);
                    if (prMetadata === upgradeMetadata) {
                      if (!result.error) {
                        originalPRPatch = result.patch;
                        originalPRError = undefined;
                        layerPatchIncomplete = false;
                        prSwitchCache.set(upgradeMetadata.url, {
                          metadata: upgradeMetadata,
                          rawPatch: result.patch,
                          patchIncomplete: false,
                        });
                      } else {
                        upgradeError = `Could not recompute the full diff locally: ${result.error}`;
                        console.error(`Local PR diff recompute failed: ${result.error}`);
                      }
                    }
                  }
                }
                if (scopeEpoch !== prScopeEpoch) return supersededResponse();
                currentPatch = originalPRPatch;
                currentFileIdentities = undefined;
                currentGitRef = originalPRGitRef;
                currentError = originalPRError;
                currentPRDiffScope = "layer";
                // INVARIANT: every commit point re-keys — draftKey doubles as
                // the snapshotId clients echo on freshness probes AND the
                // draft-storage key, so it must always identify currentPatch.
                // (This was previously conditional on !layerPatchIncomplete,
                // which only stayed consistent because the full-stack branch
                // never re-keyed at all.)
                draftKey = contentHash(currentPatch);
                captureDiffFingerprint();
                return Response.json({
                  rawPatch: currentPatch,
                  aiReviewContext: buildCurrentAiReviewContext(),
                  gitRef: currentGitRef,
                  snapshotId: serveSnapshotId(),
                  prMetadata,
                  draftState: reviewDrafts.state(currentDraftKeys()),
                  approvalNotesSupported,

                  serverSession,
                  imagePreviewSupported,
                  lfsImagePreviewSupported,
                  ...(await imageSizesAdvert(currentPatch)),
                  markdownPreviewSupported,
                  repoFilesSupported,
                  ...sourceKindAdvert,
                  prDiffScope: currentPRDiffScope,
                  ...(layerPatchIncomplete && { prPatchIncomplete: true, prPatchUpgradeAvailable: layerUpgradeAvailable }),
                  ...((currentError ?? upgradeError) && { error: currentError ?? upgradeError }),
                  callFlow: await getCallFlowAdvert(),
                });
              }

              const fullStackOption = prDiffScopeOptions.find((option) => option.id === "full-stack");
              if (!fullStackOption?.enabled || !(options.worktreePool || options.agentCwd)) {
                return Response.json(
                  { error: "Full stack diff requires a stacked PR and a local checkout" },
                  { status: 400 },
                );
              }

              // Blocks on the background checkout warmup if it's still running.
              const fullStackCwd = await ensurePRLocalCwd();
              if (!fullStackCwd) {
                return Response.json(
                  { error: "Local checkout is unavailable — full stack diff cannot run" },
                  { status: 400 },
                );
              }
              const result = await runPRFullStackDiff(gitRuntime, prMetadata, fullStackCwd);

              if (result.error) {
                return Response.json({ error: result.error }, { status: 400 });
              }

              if (scopeEpoch !== prScopeEpoch) return supersededResponse();
              currentPatch = result.patch;
              currentFileIdentities = undefined;
              currentGitRef = result.label;
              currentError = undefined;
              currentPRDiffScope = "full-stack";
              // INVARIANT: every commit point re-keys (see the layer branch).
              // Skipping this advertised the LAYER snapshot id for the
              // full-stack patch — stale layer tabs never got the banner and
              // full-stack drafts collided with layer drafts.
              draftKey = contentHash(currentPatch);
              captureDiffFingerprint();

              return Response.json({
                rawPatch: currentPatch,
                aiReviewContext: buildCurrentAiReviewContext(),
                gitRef: currentGitRef,
                snapshotId: serveSnapshotId(),
                prMetadata,
                draftState: reviewDrafts.state(currentDraftKeys()),
                approvalNotesSupported,

                serverSession,
                imagePreviewSupported,
                lfsImagePreviewSupported,
                ...(await imageSizesAdvert(currentPatch)),
                markdownPreviewSupported,
                repoFilesSupported,
                ...sourceKindAdvert,
                prDiffScope: currentPRDiffScope,
                callFlow: await getCallFlowAdvert(),
              });
            } catch (err) {
              const message =
                err instanceof Error ? err.message : "Failed to switch PR diff scope";
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // API: List PRs for the current repo (cached for 30s)
          if (url.pathname === "/api/pr-list" && req.method === "GET") {
            if (!isPRMode || !prRef) {
              return Response.json({ error: "Not in PR mode" }, { status: 400 });
            }
            try {
              const now = Date.now();
              if (prListCache && now - prListCacheTime < 30_000) {
                return Response.json({ prs: prListCache });
              }
              const prs = await fetchPRList(prRef);
              prListCache = prs;
              prListCacheTime = now;
              return Response.json({ prs });
            } catch (err) {
              return Response.json({ error: "Failed to fetch PR list" }, { status: 500 });
            }
          }

          // API: Switch to a different PR in the stack (in-place navigation)
          if (url.pathname === "/api/pr-switch" && req.method === "POST") {
            if (!isPRMode || !prRef) {
              return Response.json({ error: "Not in PR mode" }, { status: 400 });
            }

            try {
              const body = (await req.json()) as { url?: string };
              if (!body.url) {
                return Response.json({ error: "Missing PR URL" }, { status: 400 });
              }

              const newRef = parsePRUrl(body.url);
              if (!newRef) {
                return Response.json({ error: "Invalid PR URL" }, { status: 400 });
              }
              if (!isSameProject(newRef, prRef!)) {
                return Response.json({ error: "Cannot switch to a PR in a different repository" }, { status: 400 });
              }

              const cached = prSwitchCache.get(body.url);
              const pr = cached ?? await (options.prFetcher ?? fetchPR)(newRef);
              if (!cached) prSwitchCache.set(body.url, pr);

              // Update mutable server state. Bump the scope epoch so a scope
              // request parked on a long await cannot overwrite this switch.
              prScopeEpoch++;
              prMetadata = pr.metadata;
              prRef = prRefFromMetadata(pr.metadata);
              warmPRContext(pr.metadata.url, prRef);
              currentPatch = pr.rawPatch;
              currentFileIdentities = undefined;
              currentGitRef = `${getMRLabel(pr.metadata)} ${getMRNumberLabel(pr.metadata)}`;
              currentError = undefined;
              originalPRPatch = pr.rawPatch;
              originalPRGitRef = currentGitRef;
              originalPRError = undefined;
              currentPRDiffScope = "layer";
              layerPatchIncomplete = pr.patchIncomplete ?? false;
              draftKey = contentHash(pr.rawPatch);
              prListCache = null;
              captureDiffFingerprint();

              // Recompute stack info
              prStackInfo = getPRStackInfo(pr.metadata);

              // Fetch stack tree (cached per PR for the session)
              if (prStackTreeCache.has(body.url)) {
                prStackTree = prStackTreeCache.get(body.url) ?? null;
              } else {
                try {
                  prStackTree = await fetchPRStack(prRef, pr.metadata);
                } catch {
                  prStackTree = null;
                }
                prStackTreeCache.set(body.url, prStackTree);
              }

              // Ensure worktree for the new PR (pool creates a fresh one, no shared-state mutation)
              let hasLocalForNewPR = false;
              if (options.worktreePool) {
                try {
                  await options.worktreePool.ensure(gitRuntime, pr.metadata);
                  hasLocalForNewPR = true;
                } catch {
                  // Pool creation failed — full-stack will be disabled
                }
              } else if (options.agentCwd) {
                hasLocalForNewPR = await checkoutPRHead(gitRuntime, pr.metadata, options.agentCwd);
              }

              prStackInfo = resolveStackInfo(pr.metadata, prStackTree, prStackInfo);

              prDiffScopeOptions = prStackInfo
                ? getPRDiffScopeOptions(pr.metadata, hasLocalForNewPR)
                : [];

              // Fetch viewed files for the new PR
              let switchedViewedFiles: string[] = [];
              try {
                const viewedMap = await fetchPRViewedFiles(prRef);
                switchedViewedFiles = Object.entries(viewedMap)
                  .filter(([, isViewed]) => isViewed)
                  .map(([path]) => path);
              } catch {
                // Non-fatal
              }
              if (prMetadata !== pr.metadata) return Response.json({ superseded: true });
              initialViewedFiles = switchedViewedFiles;

              repoInfo = {
                display: getDisplayRepo(pr.metadata),
                branch: `${getMRLabel(pr.metadata)} ${getMRNumberLabel(pr.metadata)}`,
              };

              return Response.json({
                rawPatch: currentPatch,
                aiReviewContext: buildCurrentAiReviewContext(),
                gitRef: currentGitRef,
                snapshotId: serveSnapshotId(),
                draftState: reviewDrafts.state(currentDraftKeys()),
                approvalNotesSupported,

                serverSession,
                imagePreviewSupported,
                lfsImagePreviewSupported,
                ...(await imageSizesAdvert(currentPatch)),
                markdownPreviewSupported,
                repoFilesSupported,
                ...sourceKindAdvert,
                prMetadata: pr.metadata,
                // The new PR's checkout (null while warming) so Open-in re-roots
                // immediately on switch instead of waiting for the 5s probe.
                agentCwd: resolvePRLocalCwd(pr.metadata) ?? null,
                prStackInfo,
                prStackTree,
                prDiffScope: currentPRDiffScope,
                prDiffScopeOptions,
                ...(layerPatchIncomplete && { prPatchIncomplete: true, prPatchUpgradeAvailable: layerUpgradeAvailable }),
                repoInfo,
                ...(switchedViewedFiles.length > 0 && { viewedFiles: switchedViewedFiles }),
                ...(currentError ? { error: currentError } : {}),
                callFlow: await getCallFlowAdvert(),
              });
            } catch (err) {
              const message = err instanceof Error ? err.message : "Failed to switch PR";
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // API: Fetch PR context (comments, checks, merge status) — PR mode only
          if (url.pathname === "/api/pr-context" && req.method === "GET") {
            if (!isPRMode || !prRef || !prMetadata) {
              return Response.json(
                { error: "Not in PR mode" },
                { status: 400 },
              );
            }
            try {
              const context = await prContextLive.getContext(prMetadata.url, prRef);
              return Response.json(context);
            } catch (err) {
              const message =
                err instanceof Error ? err.message : "Failed to fetch PR context";
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // API: Fetch a context-referenced HTML/Markdown artifact through the
          // authenticated provider session. The shared helper owns URL and
          // redirect validation so this never becomes an open proxy.
          if (url.pathname === "/api/pr-artifact-document" && req.method === "GET") {
            if (!isPRMode || !prRef || !prMetadata) {
              return Response.json({ error: "Not in PR mode" }, { status: 400 });
            }
            const artifactUrl = url.searchParams.get("url");
            if (!artifactUrl) {
              return Response.json({ error: "Missing artifact URL" }, { status: 400 });
            }
            try {
              const context = await prContextLive.getContext(prMetadata.url, prRef);
              const document = await fetchPRArtifactDocument(
                prCommandRuntime,
                prMetadata,
                context,
                artifactUrl,
              );
              return new Response(document.content, {
                headers: {
                  "Content-Type": "text/plain; charset=utf-8",
                  "Cache-Control": "private, max-age=300",
                  "Content-Security-Policy": "sandbox; default-src 'none'",
                  "X-Content-Type-Options": "nosniff",
                },
              });
            } catch (error) {
              const status = error instanceof PRArtifactDocumentError ? error.status : 500;
              const message = error instanceof Error ? error.message : "Failed to fetch artifact document";
              return Response.json({ error: message }, { status });
            }
          }

          // API: Serve provider media and resources derived from a referenced
          // artifact document. The helper validates both the source document
          // and target URL before forwarding provider credentials.
          if (url.pathname === "/api/pr-artifact-content" && req.method === "GET") {
            if (!isPRMode || !prRef || !prMetadata) {
              return Response.json({ error: "Not in PR mode" }, { status: 400 });
            }
            const artifactUrl = url.searchParams.get("url");
            if (!artifactUrl) {
              return Response.json({ error: "Missing artifact URL" }, { status: 400 });
            }
            try {
              const context = await prContextLive.getContext(prMetadata.url, prRef);
              const content = await fetchPRArtifactContent(
                prCommandRuntime,
                prMetadata,
                context,
                artifactUrl,
                {
                  sourceUrl: url.searchParams.get("source") ?? undefined,
                  range: req.headers.get("range") ?? undefined,
                },
              );
              return new Response(Uint8Array.from(content.content).buffer, {
                status: content.status,
                headers: {
                  "Content-Type": content.contentType,
                  "Cache-Control": "private, max-age=300",
                  "Content-Security-Policy": "sandbox",
                  "X-Content-Type-Options": "nosniff",
                  "Content-Length": String(content.content.byteLength),
                  ...(content.contentRange ? { "Content-Range": content.contentRange } : {}),
                  ...(content.acceptRanges ? { "Accept-Ranges": content.acceptRanges } : {}),
                },
              });
            } catch (error) {
              const status = error instanceof PRArtifactDocumentError ? error.status : 500;
              const message = error instanceof Error ? error.message : "Failed to fetch artifact content";
              return Response.json({ error: message }, { status });
            }
          }


          // API: An image a reviewed Markdown file shows, read at that side's
          // revision. Every decision is in the shared handler.
          if (url.pathname === REVIEW_MARKDOWN_IMAGE_ENDPOINT && req.method === "GET") {
            const result = await handleReviewMarkdownImageRequest({
              params: url.searchParams,
              ifNoneMatch: req.headers.get("if-none-match"),
              available: imagePreviewSupported,
              patch: currentPatch,
              markdownExtensions: getExtraMarkdownExtensions(),
              isCurrentSnapshot: (snapshot) => snapshot === currentSnapshotId(),
              signal: req.signal,
              readSide: (side, filePath, oldPath, maxBytes, signal) =>
                runImageRead(() => readReviewSide(side, filePath, oldPath, maxBytes, signal), signal),
            });
            return new Response(result.body as BodyInit | null, {
              status: result.status,
              headers: result.headers,
            });
          }

          // API: One side of a changed image, as bytes (#1598). Every decision
          // (eligibility, caps, sniffing, headers) is in the shared handler;
          // readReviewSide only says where the current mode reads a side from.
          if (url.pathname === REVIEW_IMAGE_SIZES_ENDPOINT && req.method === "GET") {
            const result = await handleReviewImageSizesRequest({
              params: url.searchParams,
              available: imagePreviewSupported,
              patch: currentPatch,
              isCurrentSnapshot: (snapshot) => snapshot === currentSnapshotId(),
              signal: req.signal,
              readLfsSide,
              readSide: (side, filePath, oldPath, maxBytes, signal) =>
                runImageRead(() => readReviewSide(side, filePath, oldPath, maxBytes, signal), signal),
            });
            return new Response(result.body as BodyInit | null, { status: result.status, headers: result.headers });
          }

          if (url.pathname === REVIEW_IMAGE_ENDPOINT && req.method === "GET") {
            const result = await handleReviewImageRequest({
              params: url.searchParams,
              ifNoneMatch: req.headers.get("if-none-match"),
              available: imagePreviewSupported,
              patch: currentPatch,
              isCurrentSnapshot: (snapshot) => snapshot === currentSnapshotId(),
              signal: req.signal,
              readLfsSide,
              readSide: (side, filePath, oldPath, maxBytes, signal) =>
                runImageRead(() => readReviewSide(side, filePath, oldPath, maxBytes, signal), signal),
            });
            return new Response(result.body as BodyInit | null, {
              status: result.status,
              headers: result.headers,
            });
          }

          // --- All files: the repository at the diff's new side ------------
          // Where this mode lists and reads: the local VCS, the PR's checkout
          // (or the platform's tree API without one), or the workspace's repos.
          const repoFilesUnavailable = (): RepoFilesUnavailable | null => {
            if (isStaticPatchMode) {
              return { reason: "static-patch", message: "A patch file has no repository to list." };
            }
            if (sessionVcsType === "p4") {
              return { reason: "unsupported", message: "All files is not available for Perforce reviews." };
            }
            if (!isPRMode && !workspace && !hasLocalAccess) {
              return { reason: "unsupported", message: "This review has no repository to list." };
            }
            return null;
          };
          // A PR review lists and reads its local checkout once it is ready.
          // While a --local clone is still being made, the platform's tree API
          // answers instead of waiting for it ("pending"); the listing cache
          // key names the source, so the checkout takes over once it exists.
          const prListingCwd = async (): Promise<string | "pending" | undefined> => {
            const pool = options.worktreePool;
            if (pool && prMetadata) {
              const entry = pool.get(prMetadata.url);
              if (entry?.ready) return entry.path;
              if (prRef) return "pending";
              return ensurePRLocalCwd();
            }
            return agentCwdIfExists();
          };
          const loadRepoListing = async (): Promise<RepoFileListing | null> => {
            const prCwd = isPRMode && prMetadata && !workspace ? await prListingCwd() : undefined;
            const source = prCwd === "pending" ? "platform" : "local";
            return repoListing.get(`${currentSnapshotId()}:${source}`, async () => {
              if (workspace) return workspace.listFiles();
              if (isPRMode && prMetadata) {
                const meta = prMetadata;
                if (prCwd && prCwd !== "pending") return listGitSideFiles(gitRuntime, { kind: "commit", rev: meta.headSha, cwd: prCwd });
                if (!prRef) return null;
                const tree = await fetchPRTree(prRef, meta.headSha);
                if (!tree) return null;
                return {
                  paths: [...tree.paths].sort(compareRepoPaths),
                  revision: { kind: "commit", label: meta.headSha.slice(0, 7) },
                  live: false,
                  truncated: tree.truncated || undefined,
                };
              }
              if (!hasLocalAccess) return null;
              return listVcsFiles(currentDiffType as DiffType, currentBase, gitContext?.cwd);
            });
          };
          const readListedRepoFile = async (path: string, maxBytes: number): Promise<RepoFileRead> => {
            if (workspace) return workspace.getFileBytes(path, undefined, "new", maxBytes);
            if (isPRMode && prMetadata) {
              const prCwd = await prListingCwd();
              if (prCwd && prCwd !== "pending") return readDiffSideBytes(gitRuntime, { kind: "object", rev: prMetadata.headSha, path }, maxBytes, prCwd);
              if (!prRef) return { kind: "unavailable" };
              // Capped and as bytes, so a binary file is said to be one.
              return fetchPRFileBytes(prRef, prMetadata.headSha, path, maxBytes);
            }
            return getVcsFileBytesForDiff(currentDiffType as DiffType, currentBase, path, undefined, "new", maxBytes, gitContext?.cwd);
          };

          // API: The repository's files at the diff's new side (the tree's All files).
          if (url.pathname === REPO_FILES_ENDPOINT && req.method === "GET") {
            const result = await handleRepoFilesRequest({
              params: url.searchParams,
              unavailable: repoFilesUnavailable(),
              isCurrentSnapshot: (snapshot) => snapshot === currentSnapshotId(),
              loadListing: loadRepoListing,
              loadOnDisk: (listing) =>
                listing.root
                  ? findRepoOnDiskChanges(gitRuntime, listing.root, diffFileStates(currentPatch), snapshotCapturedAt)
                  : Promise.resolve(null),
              lazyThreshold: options.repoFilesLazyThreshold,
              signal: req.signal,
            });
            return Response.json(result.body, { status: result.status });
          }

          // API: Go to File over the listing (the client searches a listing it
          // holds itself; past the lazy threshold it asks here).
          if (url.pathname === REPO_FILES_SEARCH_ENDPOINT && req.method === "GET") {
            const result = await handleRepoFilesSearchRequest({
              params: url.searchParams,
              unavailable: repoFilesUnavailable(),
              isCurrentSnapshot: (snapshot) => snapshot === currentSnapshotId(),
              loadListing: loadRepoListing,
              preferred: new Set(diffFileStates(currentPatch).keys()),
            });
            return Response.json(result.body, { status: result.status });
          }

          // API: Live updates for a working-tree listing (one event per settled burst of writes).
          if (url.pathname === REPO_FILES_STREAM_ENDPOINT && req.method === "GET") {
            const snapshot = url.searchParams.get("snapshot");
            if (!snapshot) return Response.json({ error: "Missing snapshot", reason: "bad-request" }, { status: 400 });
            const unavailable = repoFilesUnavailable();
            if (unavailable) return Response.json({ error: unavailable.message, reason: unavailable.reason }, { status: 400 });
            if (snapshot !== currentSnapshotId()) return Response.json({ error: "Diff snapshot is stale; refresh first", reason: "stale" }, { status: 409 });
            const listing = await loadRepoListing();
            if (!listing?.live || !listing.root) {
              return Response.json({ error: "This listing does not change while the review is open", reason: "not-live" }, { status: 400 });
            }
            const root = listing.root;
            const liveWorkspace = workspace;
            return repoWatch.stream(root, {
              mode: repoLiveMode(listing, { workspace: !!liveWorkspace, lazyThreshold: options.repoFilesLazyThreshold }),
              signature: liveWorkspace
                ? async () => (await liveWorkspace.listFiles())?.paths.join("\n") ?? null
                : () => gitLiveSignature(gitRuntime, root),
              ignored: liveWorkspace ? undefined : () => gitIgnoredEntries(gitRuntime, root),
              onChange: () => repoListing.invalidate(),
              pollMs: options.repoLivePollMs,
              signal: req.signal,
            }, () => server.timeout(req, 0));
          }

          // API: One file of the listing, as text (any file, changed or not).
          if (url.pathname === REPO_FILE_ENDPOINT && req.method === "GET") {
            const result = await handleRepoFileRequest({
              params: url.searchParams,
              unavailable: repoFilesUnavailable(),
              isCurrentSnapshot: (snapshot) => snapshot === currentSnapshotId(),
              loadListing: loadRepoListing,
              read: readListedRepoFile,
              readWorkingTree: readRepoWorkingTreeFile,
            });
            return Response.json(result.body, { status: result.status });
          }

          // API: Get file content for expandable diff context
          if (url.pathname === "/api/file-content" && req.method === "GET") {
            // No working tree behind a static patch: the patch IS the whole
            // content of the session, so there is nothing to expand into.
            if (isStaticPatchMode) {
              return Response.json(
                { error: "File content is unavailable for a static patch review" },
                { status: 400 },
              );
            }
            const filePath = url.searchParams.get("path");
            if (!filePath) {
              return Response.json({ error: "Missing path" }, { status: 400 });
            }
            try { validateFilePath(filePath); } catch {
              return Response.json({ error: "Invalid path" }, { status: 400 });
            }
            const oldPath = url.searchParams.get("oldPath") || undefined;
            if (oldPath) {
              try { validateFilePath(oldPath); } catch {
                return Response.json({ error: "Invalid path" }, { status: 400 });
              }
            }

            // File expansion must describe the exact patch the requesting tab
            // rendered. Reject cross-tab switches and mutable VCS changes
            // instead of combining an old patch with newly-resolved contents.
            const requestedSnapshot = url.searchParams.get("snapshot");
            if (requestedSnapshot) {
              if (requestedSnapshot !== currentSnapshotId()) {
                return Response.json({ error: "Diff snapshot is stale; refresh before expanding context" }, { status: 409 });
              }
              const baselineGeneration = fingerprintGeneration;
              let baseline = currentFingerprint;
              const pendingCapture = pendingFingerprintCapture;
              if (baseline == null && pendingCapture) {
                baseline = await pendingCapture;
              }
              if (
                requestedSnapshot !== currentSnapshotId() ||
                baselineGeneration !== fingerprintGeneration
              ) {
                return Response.json({ error: "Diff snapshot is stale; refresh before expanding context" }, { status: 409 });
              }
              if (baseline != null) {
                const probe = await fileContentFingerprintProbes.run(
                  `${requestedSnapshot}:${baselineGeneration}`,
                  computeDiffFingerprint,
                );
                if (
                  requestedSnapshot !== currentSnapshotId() ||
                  currentFingerprint !== baseline ||
                  (probe != null && probe !== baseline)
                ) {
                  return Response.json({ error: "Diff snapshot is stale; refresh before expanding context" }, { status: 409 });
                }
              }
            }

            const result = await readDiffFileContents(filePath, oldPath, url.searchParams.get("base") ?? undefined);
            if ("error" in result) return Response.json(result, { status: 400 });
            return Response.json(result);
          }

          // API: Package changes under package.json and lockfile diffs. Read
          // only: the lookup below is the one route that reaches npm.
          if (url.pathname === "/api/package-changes" && req.method === "GET") {
            if (isStaticPatchMode) {
              return Response.json({ error: "Package changes need the files behind the diff" }, { status: 400 });
            }
            const out = await packageChanges.get({
              snapshot: url.searchParams.get("snapshot"),
              base: url.searchParams.get("base") ?? undefined,
            });
            return Response.json(out.body, { status: out.status, headers: { "Cache-Control": "no-store" } });
          }

          // API: npm details for one package card. POST, so the cross-origin
          // write guard refuses another site's request; 403 until the
          // reviewer turned the lookup on.
          if (url.pathname === "/api/package-changes/lookup" && req.method === "POST") {
            if (isStaticPatchMode) {
              return Response.json({ error: "Package changes need the files behind the diff" }, { status: 400 });
            }
            let body: unknown;
            try { body = await req.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
            const out = await packageChanges.lookup(body);
            return Response.json(out.body, { status: out.status, headers: { "Cache-Control": "no-store" } });
          }

          // API: Code navigation (search-based symbol resolution)
          if (url.pathname === "/api/code-nav/resolve" && req.method === "POST") {
            if (isGitButlerCommittedView()) {
              return Response.json(
                { error: "Code navigation is unavailable for committed GitButler views" },
                { status: 400 },
              );
            }
            const hasCodeNavAccess = !!workspace || !!gitContext || !!options.agentCwd || !!options.worktreePool;
            if (!hasCodeNavAccess) {
              return Response.json(
                { error: "Code navigation requires local access" },
                { status: 400 },
              );
            }
            // PR mode: the checkout must actually exist — ripgrep over a
            // fallback directory returns confidently-wrong results.
            const navCwd = options.worktreePool && prMetadata
              ? await ensurePRLocalCwd()
              : await resolveAgentCwdReady();
            if (!navCwd) {
              return Response.json({ error: "Local checkout unavailable" }, { status: 400 });
            }
            const changedFiles = extractChangedFiles(currentPatch);
            return handleCodeNavResolve(req, navCwd, changedFiles);
          }

          // API: Code navigation hover card (same guards as /resolve — the
          // hover pipeline reads exactly what Cmd+click reads).
          if (url.pathname === "/api/code-nav/hover" && req.method === "POST") {
            if (isGitButlerCommittedView()) {
              return Response.json(
                { error: "Code navigation is unavailable for committed GitButler views" },
                { status: 400 },
              );
            }
            const hasCodeNavAccess = !!workspace || !!gitContext || !!options.agentCwd || !!options.worktreePool;
            if (!hasCodeNavAccess) {
              return Response.json(
                { error: "Code navigation requires local access" },
                { status: 400 },
              );
            }
            // PR mode: the checkout must actually exist — ripgrep over a
            // fallback directory returns confidently-wrong results.
            const navCwd = options.worktreePool && prMetadata
              ? await ensurePRLocalCwd()
              : await resolveAgentCwdReady();
            if (!navCwd) {
              return Response.json({ error: "Local checkout unavailable" }, { status: 400 });
            }
            const changedFiles = extractChangedFiles(currentPatch);
            return handleCodeNavHover(req, navCwd, changedFiles);
          }

          // API: Code navigation file preview (read file from working tree)
          if (url.pathname === "/api/code-nav/file" && req.method === "GET") {
            if (isGitButlerCommittedView()) {
              return Response.json(
                { error: "Code navigation is unavailable for committed GitButler views" },
                { status: 400 },
              );
            }
            const hasCodeNavAccess = !!workspace || !!gitContext || !!options.agentCwd || !!options.worktreePool;
            if (!hasCodeNavAccess) {
              return Response.json({ error: "Code navigation requires local access" }, { status: 400 });
            }
            const navCwd = options.worktreePool && prMetadata
              ? await ensurePRLocalCwd()
              : await resolveAgentCwdReady();
            if (!navCwd) {
              return Response.json({ error: "Local checkout unavailable" }, { status: 400 });
            }
            // Links followed like an editor; 5 MB cap and no FIFO hang
            // (packages/shared/repo-file.ts, the Pi server uses the same).
            const read = await readRepoFile(navCwd, url.searchParams.get("path"), { decode: decodeBunText });
            if (!read.ok) {
              return Response.json(repoFileErrorBody(read), { status: REPO_FILE_ERROR_STATUS[read.reason] });
            }
            return Response.json({ content: read.content });
          }

          // API: Stage / unstage a file (disabled when VCS doesn't support it)
          if (url.pathname === "/api/git-add" && req.method === "POST") {
            if (isStaticPatchMode) {
              return Response.json(
                { error: "Staging is unavailable for a static patch review" },
                { status: 400 },
              );
            }
            try {
              const body = (await req.json()) as { filePath?: unknown; undo?: boolean };
              if (typeof body.filePath !== "string" || !body.filePath) {
                return Response.json({ error: "Missing filePath" }, { status: 400 });
              }
              try { validateFilePath(body.filePath); } catch {
                return Response.json({ error: "Invalid path" }, { status: 400 });
              }

              if (workspace) {
                try {
                  await workspace.stageFile(body.filePath, body.undo);
                  return Response.json({ ok: true });
                } catch (error) {
                  return Response.json(
                    { error: error instanceof Error ? error.message : "Failed to stage file" },
                    { status: 400 },
                  );
                }
              }

              const stageCwd = resolveVcsCwd(currentDiffType as DiffType, gitContext?.cwd);
              if (
                isPRMode ||
                (sessionVcsType && !vcsOwnsDiffType(sessionVcsType, currentDiffType as string)) ||
                !(await canStageFiles(currentDiffType as DiffType, stageCwd))
              ) {
                return Response.json(
                  { error: "Staging not available" },
                  { status: 400 },
                );
              }

              if (body.undo) {
                await unstageFile(currentDiffType as DiffType, body.filePath, stageCwd);
              } else {
                await stageFile(currentDiffType as DiffType, body.filePath, stageCwd);
              }

              return Response.json({ ok: true });
            } catch (err) {
              const message = err instanceof Error ? err.message : "Failed to stage file";
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // API: Update now (the update toast and the Options menu): the install script, once.

          const updateRoute = handleUpdateRoute(req, url, { port: boundPort, exposed: isRemote || options.tailnetPublished === true, serverSession, localHostname });

          if (updateRoute) return updateRoute;

          // API: a hover card's data for an issue, PR or MR link (GET /api/ref, ref-cards.ts).
          const refRoute = await refCardRouteResponse(req, url, refCards, {
            // Remote mode: only an SSH session's own tunnel (isSshTunnelRequest) may drive gh / glab here.
            enabled: isRemote ? isSshTunnelRequest : options.tailnetPublished === true ? refCardsTailnetAllowed : true,
            serverSession,
          });
          if (refRoute) return refRoute;


          // API: Update user config (write-back to ~/.plannotator/config.json)
          if (url.pathname === "/api/config" && req.method === "POST") {
            if (!isSameOriginOrNoOrigin(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
              return Response.json({ error: "Cross-origin config writes are not allowed" }, { status: 403 });
            }
            try {
              const body = (await req.json()) as { agentSwitch?: unknown; displayName?: string; diffOptions?: Record<string, unknown>; displayOptions?: unknown; reviewDefaults?: Record<string, { defaultDiffType?: string }>; theme?: Record<string, unknown>; favicon?: FaviconStyle; autoUpdate?: unknown; updateCheck?: unknown; agentTool?: unknown; reviewAnalysis?: Record<string, unknown>; packageChanges?: unknown; conventionalComments?: boolean; conventionalLabels?: unknown[] | null };
              const toSave: Record<string, unknown> = {};
              // OpenCode's agent switch (#1390): a known shape or nothing is saved.
              const agentSwitch = agentSwitchConfigToSave(body);
              if (agentSwitch === null) return Response.json({ error: "Invalid agentSwitch" }, { status: 400 });
              if (agentSwitch !== undefined) toSave.agentSwitch = agentSwitch;
              if (body.displayName !== undefined) toSave.displayName = body.displayName;
              if (body.diffOptions !== undefined) toSave.diffOptions = body.diffOptions;
              // The plan / annotate Display settings and the markdown selection mode: a plain object or nothing is saved.
              if (body.displayOptions !== undefined) {
                const displayOptions = parseDisplayOptionsConfig(body.displayOptions);
                if (!displayOptions) return Response.json({ error: "Invalid displayOptions" }, { status: 400 });
                toSave.displayOptions = displayOptions;
              }
              if (body.reviewDefaults !== undefined) toSave.reviewDefaults = body.reviewDefaults;
              if (body.theme !== undefined) toSave.theme = body.theme;
              if (isFaviconStyle(body.favicon)) toSave.favicon = body.favicon;
              if (typeof body.autoUpdate === "boolean") toSave.autoUpdate = body.autoUpdate;
              if (typeof body.updateCheck === "boolean") toSave.updateCheck = body.updateCheck;
              // The agent tool switch: boolean only; it applies to the next session.
              if (typeof body.agentTool === "boolean") toSave.agentTool = body.agentTool;
              if (body.reviewAnalysis !== undefined) {
                const reviewAnalysis = parseReviewAnalysisConfig(body.reviewAnalysis);
                if (!reviewAnalysis) {
                  return Response.json({ error: "Invalid analysis settings" }, { status: 400 });
                }
                toSave.reviewAnalysis = reviewAnalysis;
                if (reviewAnalysis.callFlow === false) callFlowService.cancelAll();
              }
              // Package changes: the card switch and the npm lookup consent, booleans only.
              if (body.packageChanges !== undefined) {
                const packageChangesConfig = parsePackageChangesConfig(body.packageChanges);
                if (!packageChangesConfig) return Response.json({ error: "Invalid packageChanges" }, { status: 400 });
                toSave.packageChanges = packageChangesConfig;
              }
              if (body.conventionalComments !== undefined) toSave.conventionalComments = body.conventionalComments;
              if (body.conventionalLabels !== undefined) toSave.conventionalLabels = body.conventionalLabels;
              // The cookie switch (#2184): its own write, which never replaces another urlHost;
              // refused in remote mode and --tailscale sessions.
              const cookieHostWrite = cookieHostConfigWrite((body as { cookieHost?: unknown }).cookieHost, isRemote || options.tailnetPublished === true);
              if (cookieHostWrite && cookieHostWrite.status !== 200) return Response.json(cookieHostWrite.body, { status: cookieHostWrite.status });
              if (Object.keys(toSave).length > 0 && !saveConfig(toSave as Parameters<typeof saveConfig>[0])) return Response.json({ error: "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it." }, { status: 500 });
              if (agentToolSaveFailed(toSave)) return Response.json({ error: "Could not save the setting to config.json." }, { status: 500 });
              // The one-time dialogs seen (#1052), after the settings: a failure only warns, never fails the request.
              saveFirstRunSeen((body as { firstRunSeen?: unknown }).firstRunSeen);
              return Response.json(cookieHostWrite ? cookieHostWrite.body : { ok: true });
            } catch {
              return Response.json({ error: "Invalid request" }, { status: 400 });
            }
          }

          // The "Star the repo" ask on the done screen (packages/shared/star-ask.ts).
          if (url.pathname.startsWith("/api/star-ask/")) {
            return (await handleStarAsk(req, url, "review", { remote: isRemote })) ?? handleApiNotFound(url.pathname);
          }
          // The toolbar's counts for the anonymous usage totals (packages/shared/usage-report.ts).
          const usageCounted = await handleUsageCount(req, url, "review");
          if (usageCounted) return usageCounted;

          // The launch switch's one-time dialog (packages/shared/launch-switch.ts).
          if (url.pathname.startsWith("/api/launch-switch/")) {
            return (await handleLaunchSwitch(req, url)) ?? handleApiNotFound(url.pathname);
          }

          // API: Serve images (local paths or temp uploads)
          if (url.pathname === "/api/image") {
            return handleImage(req);
          }

          // API: Upload image -> save to temp -> return path
          if (url.pathname === "/api/upload" && req.method === "POST") {
            return handleUpload(req);
          }

          // API: Get available agents (OpenCode only)
          if (url.pathname === "/api/agents") {
            return handleAgents(options.opencodeClient);
          }

          // AI-disabled review sessions expose no agent discovery or launch
          // surface. The exact endpoint above is feedback routing, not a job.
          if (!aiEnabled && url.pathname.startsWith("/api/agents/")) {
            if (
              url.pathname.slice("/api/agents/".length) === "capabilities" &&
              req.method === "GET"
            ) {
              return Response.json({ mode: "review", providers: [], available: false });
            }
            return Response.json({ error: "AI features disabled" }, { status: 503 });
          }

          // API: Review profiles (custom reviews discovery). Reloaded per
          // request, no file watching. Profiles come from the user dir plus
          // builtins.
          if (url.pathname === "/api/agents/review-profiles" && req.method === "GET") {
            // Catalog only — directory listing, no SKILL.md bodies read here.
            // Bodies are read at launch, for the one selected skill.
            const body: ReviewProfilesResponse = { profiles: listReviewProfiles(skillSubject()) };
            return Response.json(body);
          }

          // API: All discovered skills, for the "add a review" picker. Each is
          // flagged with whether it is already enabled as a review.
          if (url.pathname === "/api/agents/skills" && req.method === "GET") {
            return Response.json({ skills: listAllSkills(skillSubject()) });
          }

          // API: Enable a skill as a review (curation write to review-skills.json).
          if (url.pathname === "/api/agents/review-skills" && req.method === "POST") {
            let id: unknown;
            try {
              ({ id } = (await req.json()) as { id?: unknown });
            } catch {
              return Response.json({ error: "Invalid JSON" }, { status: 400 });
            }
            const decoded = typeof id === "string" ? decodeSkillId(id) : null;
            if (!decoded?.ok) {
              return Response.json({ error: "`id` must be a skill id from /api/agents/skills." }, { status: 400 });
            }
            const result = enableReviewSkill(decoded.id, skillSubject());
            return result.ok
              ? Response.json({ enabled: result.enabled })
              : Response.json({ error: describeEnableSkillError(result.error) }, { status: 400 });
          }

          // API: Guided Review standing instructions (#1265) — server-owned,
          // stored in the data dir like review-skills.json. Guide launches
          // apply the stored text when the launch body carries none.
          if (url.pathname === "/api/agents/guide-instructions") {
            if (req.method === "GET") {
              return Response.json({ instructions: readGuideInstructions() });
            }
            if (req.method === "PUT") {
              let instructions: unknown;
              try {
                ({ instructions } = (await req.json()) as { instructions?: unknown });
              } catch {
                return Response.json({ error: "Invalid JSON" }, { status: 400 });
              }
              if (typeof instructions !== "string") {
                return Response.json({ error: "`instructions` must be a string." }, { status: 400 });
              }
              return Response.json({ instructions: writeGuideInstructions(instructions) });
            }
          }

          // API: Durable viewed-file progress
          if (url.pathname === "/api/review-progress") {
            if (req.method === "POST" && !callFlowInstallOriginAllowed(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
              return Response.json({ error: "Cross-origin progress updates are not allowed" }, { status: 403 });
            }
            let body: unknown;
            if (req.method === "POST") {
              try {
                body = await req.json();
              } catch {
                return Response.json({ error: "Invalid JSON" }, { status: 400 });
              }
            }
            const result = await handleReviewProgress({
              method: req.method, snapshotId: url.searchParams.get("snapshot"),
              currentSnapshotId, progress: progressSnapshot, currentProgress: () => progressSnapshot,
              body, platformViewed: isPRMode ? initialViewedFiles : [],
            });
            return Response.json(result.body, { status: result.status });
          }

          // API: Annotation draft persistence
          if (url.pathname === "/api/draft") {
            const keys = currentDraftKeys();
            if (url.searchParams.has("target") && url.searchParams.get("target") !== keys.targetKey) {
              return Response.json({ code: "draft_target_changed", error: "Review draft target changed" }, { status: 409 });
            }
            if (req.method === "POST") {
              try {
                const saved = reviewDrafts.save(keys, await req.json(), url.searchParams.get("client"));
                // Target-backed drafts report stale saves; unsupported surfaces
                // retain the historical always-ok response.
                if (!saved && keys.targetKey) {
                  return Response.json(
                    { ok: false, error: "stale draft generation", ...reviewDrafts.state(keys) },
                    { status: 409 },
                  );
                }
                return Response.json({ ok: true });
              } catch (err) {
                const message = err instanceof Error ? err.message : "Failed to save draft";
                console.error(`[draft] save failed: ${message}`);
                return Response.json({ error: message }, { status: 500 });
              }
            }
            if (req.method === "DELETE") {
              reviewDrafts.remove(keys, readDraftGenerationFromUrl(req), url.searchParams.get("client"));
              return Response.json({ ok: true });
            }
            const loaded = reviewDrafts.load(keys, url.searchParams.get("client"));
            if (loaded.found) return Response.json(loaded.draft);
            return missingDraftResponse(loaded.draftGeneration);
          }

          // API: Editor annotations (VS Code extension)
          if (isGitButlerCommittedView() && url.pathname === "/api/editor-annotations" && req.method === "GET") {
            return Response.json({ annotations: [] });
          }
          if (isGitButlerCommittedView() && url.pathname === "/api/editor-annotation" && req.method === "POST") {
            return Response.json(
              { error: "Editor annotations are unavailable for committed GitButler views" },
              { status: 400 },
            );
          }
          const editorResponse = await editorAnnotations.handle(req, url);
          if (editorResponse) return editorResponse;

          // API: Live PR context stream (comments, checks, merge state)
          if (url.pathname === "/api/pr-context/stream" && req.method === "GET") {
            if (!isPRMode || !prRef || !prMetadata) {
              return Response.json(
                { error: "Not in PR mode" },
                { status: 400 },
              );
            }

            server.timeout(req, 0);

            const encoder = new TextEncoder();
            const activeRef = prRef;
            const activeUrl = prMetadata.url;
            let unsubscribe: (() => void) | null = null;
            let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

            const stream = new ReadableStream({
              start(controller) {
                unsubscribe = prContextLive.watch(activeUrl, activeRef, (event) => {
                  controller.enqueue(encoder.encode(serializePRContextSSEEvent(event)));
                });

                heartbeatTimer = setInterval(() => {
                  try {
                    controller.enqueue(encoder.encode(PR_CONTEXT_HEARTBEAT_COMMENT));
                  } catch {
                    if (heartbeatTimer) clearInterval(heartbeatTimer);
                    heartbeatTimer = null;
                    unsubscribe?.();
                    unsubscribe = null;
                  }
                }, PR_CONTEXT_HEARTBEAT_INTERVAL_MS);
              },
              cancel() {
                if (heartbeatTimer) clearInterval(heartbeatTimer);
                heartbeatTimer = null;
                unsubscribe?.();
                unsubscribe = null;
              },
            });

            return new Response(stream, {
              headers: {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                Connection: "keep-alive",
              },
            });
          }

          // API: External annotations (SSE-based, for any external tool)
          const externalResponse = await externalAnnotations.handle(req, url, {
            disableIdleTimeout: () => server.timeout(req, 0),
          });
          if (externalResponse) return externalResponse;

          // API: Agent jobs (background review agents)
          const agentResponse = await agentJobs.handle(req, url, {
            disableIdleTimeout: () => server.timeout(req, 0),
          });
          if (agentResponse) return agentResponse;

          // API: Exit review session without feedback
          if (url.pathname === "/api/exit" && req.method === "POST") {
            // Already decided (the host closed it, or another tab decided):
            // archiving or settling now would delete a draft the close kept.
            // Exit posts carry no body: the nonce rides the query string.
            if (checkServerSession({ serverSession: url.searchParams.get("serverSession") ?? undefined }, serverSession) === "mismatch") {
              return Response.json(serverSessionMismatchBody(), { status: 409 });
            }
            if (reviewDecided) return reviewAlreadyDecided();
            // Decision-only line: a dismissal carries no content, and how
            // often reviews are closed without feedback is exactly the
            // behavior data the archive exists to answer.
            archiveReviewSubmission("", [], "dismissed");
            reviewDrafts.settle(currentDraftKeys(), readDraftGenerationFromUrl(req), url.searchParams.get("client"));
            resolveDecision({ approved: false, feedback: "", annotations: [], exit: true });
            return Response.json({ ok: true });
          }

          // API: Submit review feedback
          if (url.pathname === "/api/feedback" && req.method === "POST") {
            try {
              const body = (await req.json()) as {
                approved?: boolean;
                snapshotId?: string;
                feedback: string;
                annotations: unknown[];
                agentSwitch?: string;
                draftGeneration?: number;
                platform?: unknown;
              };
              if (checkServerSession(body, serverSession) === "mismatch") {
                return Response.json(serverSessionMismatchBody(), { status: 409 });
              }

              // Checked after the body is read: a host close can land while
              // it streams. A decided session must not archive, delete the
              // draft, or answer ok for feedback nobody will receive.
              if (reviewDecided) return reviewAlreadyDecided();
              if (approval.isInProgress()) return Response.json(DECISION_IN_PROGRESS, { status: 409 });
              // Nobody left to receive it: keep the draft, archive nothing.
              // A host that can bring it back tries first, once at a time.
              const ensureRecipient = async () => {
                let refusal = agentRefusal(body, options.agentPresence);
                if (refusal && reviveAgent) {
                  await reviveAgent();
                  refusal = agentRefusal(body, options.agentPresence);
                }
                return refusal;
              };

              const approved = body.approved === true;
              const feedbackValue = body.feedback || "";
              const annotationsValue = body.annotations || [];
              const hasContent =
                (typeof feedbackValue === "string" && feedbackValue.trim().length > 0) ||
                (Array.isArray(annotationsValue) && annotationsValue.length > 0);
              const settle = (snapshot?: ReviewSnapshot) => {
                if (snapshot) {
                  const refusal = agentRefusal(body, options.agentPresence);
                  if (refusal) return Response.json(refusal.body, { status: refusal.status });
                }
                // Keep the draft if writing the archive fails.
                const durable = archiveReviewSubmission(
                  feedbackValue,
                  annotationsValue,
                  approved ? (hasContent ? "approved-with-notes" : "lgtm") : "feedback",
                );
                if (durable) reviewDrafts.settle(currentDraftKeys(), readDraftGenerationFromBody(body), url.searchParams.get("client"));
                resolveDecision({
                  approved,
                  ...(snapshot && { snapshot }),
                  feedback: feedbackValue,
                  ...(options.includeReviewDirectory && !isPRMode && !isStaticPatchMode
                    ? { reviewDirectory: resolveAgentCwd() } : {}),
                  annotations: annotationsValue,
                  agentSwitch: body.agentSwitch,
                  ...(body.platform === true && { platform: true as const }),
                });
              };
              if (approved) {
                let deliveryRefusal: Response | undefined;
                const recipient = { refusal: null as ReturnType<typeof agentRefusal> };
                const failure = await approval.approve(body.snapshotId, async () => {
                  recipient.refusal = await ensureRecipient();
                  return !recipient.refusal;
                }, snapshot => { deliveryRefusal = settle(snapshot); });
                if (deliveryRefusal) return deliveryRefusal;
                if (failure === "stale") return Response.json(SNAPSHOT_STALE, { status: 409 });
                if (failure === "in-progress") return Response.json(DECISION_IN_PROGRESS, { status: 409 });
                if (failure === "decided") return reviewAlreadyDecided();
                if (recipient.refusal) return Response.json(recipient.refusal.body, { status: recipient.refusal.status });
              } else {
                const refusal = await ensureRecipient();
                if (reviewDecided) return reviewAlreadyDecided();
                if (approval.isInProgress()) return Response.json(DECISION_IN_PROGRESS, { status: 409 });
                if (refusal) return Response.json(refusal.body, { status: refusal.status });
                settle();
              }

              return Response.json({ ok: true });
            } catch (err) {
              const message =
                err instanceof Error ? err.message : "Failed to process feedback";
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // API: Submit PR review directly to GitHub (PR mode only)
          if (url.pathname === "/api/pr-action" && req.method === "POST") {
            if (!isPRMode || !prMetadata) {
              return Response.json({ error: "Not in PR mode" }, { status: 400 });
            }
            try {
              const body = (await req.json()) as {
                action: unknown;
                body: string;
                fileComments: PRReviewFileComment[];
                fileLevelComments?: unknown;
                targetPrUrl?: string;
              };
              // Stale-tab guard: a tab of an earlier session on this port must
              // not post a review to the platform as if it were this one's.
              if (checkServerSession(body, serverSession) === "mismatch") {
                return Response.json(serverSessionMismatchBody(), { status: 409 });
              }
              const action = parsePRReviewAction(body.action);
              if (!action) {
                return Response.json(
                  { error: "action must be one of approve, comment, request_changes" },
                  { status: 400 },
                );
              }
              const fileLevelComments = parseFileLevelComments(body.fileLevelComments);

              // Resolve target PR — either explicit target or current.
              // When targetPrUrl is provided, the client has already filtered
              // annotations by diffScope, so we skip the server-side scope guard.
              let targetRef = prRef!;
              let targetHeadSha = prMetadata.headSha;
              let targetUrl = prMetadata.url;

              if (body.targetPrUrl) {
                const cached = prSwitchCache.get(body.targetPrUrl);
                if (!cached) {
                  return Response.json({ error: "Target PR not found in session" }, { status: 400 });
                }
                targetRef = prRefFromMetadata(cached.metadata);
                targetHeadSha = cached.metadata.headSha;
                targetUrl = cached.metadata.url;
              } else if (currentPRDiffScope !== "layer") {
                return Response.json(
                  { error: "Switch to Layer diff before posting a platform review" },
                  { status: 400 },
                );
              }

              console.error(`[pr-action] ${action} with ${body.fileComments.length} line comment(s) and ${fileLevelComments.length} file-level comment(s), target=${targetUrl} headSha=${targetHeadSha}`);

              const submission = await submitPlatformReview(
                targetRef,
                targetHeadSha,
                action,
                body.body,
                body.fileComments,
                fileLevelComments,
              );

              console.error(`[pr-action] ${submission.status === "complete" ? "Success" : "Partial success"}`);
              prContextLive.refreshAfterWrite(targetUrl, targetRef);
              return Response.json({ ok: true, prUrl: targetUrl, submission });
            } catch (err) {
              const message =
                err instanceof Error ? err.message : "Failed to submit PR review";
              console.error(`[pr-action] Failed: ${message}`);
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // API: Mark/unmark PR files as viewed on GitHub (PR mode, GitHub only)
          if (url.pathname === "/api/pr-viewed" && req.method === "POST") {
            if (!isPRMode || !prMetadata) {
              return Response.json({ error: "Not in PR mode" }, { status: 400 });
            }
            if (prMetadata.platform !== "github") {
              return Response.json({ error: "Viewed sync only supported for GitHub" }, { status: 400 });
            }
            const prNodeId = prMetadata.prNodeId;
            if (!prNodeId) {
              return Response.json({ error: "PR node ID not available" }, { status: 400 });
            }
            try {
              const body = (await req.json()) as {
                filePaths: string[];
                viewed: boolean;
              };
              // `failed`: the files GitHub did not change (the rest did).
              const { failed } = await markPRFilesViewed(prRef!, prNodeId, body.filePaths, body.viewed);
              if (failed.length > 0) console.error(`[plannotator] /api/pr-viewed: GitHub did not change ${failed.length} of ${body.filePaths.length} files`);
              return Response.json({ ok: true, failed });
            } catch (err) {
              const message =
                err instanceof Error ? err.message : "Failed to update viewed state";
              console.error("[plannotator] /api/pr-viewed error:", message);
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // AI endpoints
          if (url.pathname.startsWith("/api/ai/")) {
            if (!aiRuntime) {
              if (!isAIEndpointPath(url.pathname)) {
                return handleApiNotFound(url.pathname);
              }
              if (url.pathname.slice("/api/ai/".length) === "capabilities" && req.method === "GET") {
                return Response.json({ available: false, providers: [] });
              }
              return Response.json({ error: "AI backend not available" }, { status: 503 });
            }
            const handler = aiRuntime.endpoints[url.pathname as keyof AIEndpoints];
            if (handler) {
              // AI sessions pin their cwd at creation — wait out the PR
              // checkout warmup so a session opened in the first seconds
              // isn't rooted in a transient fallback directory for life.
              // If the checkout can't be produced (warmup failed), refuse
              // instead of starting a session in the wrong directory.
              if (req.method === "POST" && url.pathname === "/api/ai/session" && options.worktreePool && prMetadata) {
                const checkout = await ensurePRLocalCwd();
                if (!checkout) {
                  return Response.json(
                    { error: "Local PR checkout unavailable — Ask AI can't read the PR files right now. Retry shortly." },
                    { status: 503 },
                  );
                }
              }
              if (isLongLivedAIEndpointPath(url.pathname)) {
                server.timeout(req, 0);
              }
              return handler(req);
            }
            return handleApiNotFound(url.pathname);
          }

          // Favicon
          if (url.pathname === "/favicon.png" || url.pathname === "/favicon.ico") return handleFavicon(url.pathname);
          if (url.pathname === "/plannotator-themes.js" && req.method === "GET") return handleCustomThemesScript(url.searchParams);

          // Code review's diagram engine, fetched by the page only for a
          // preview or guide overview that holds a diagram fence.
          if (isDiagramEngineRequest(url.pathname)) {
            const answer = await answerDiagramEngineRequest(
              diagramEngineAssets,
              url.pathname,
              req.method,
              req.headers.get("accept-encoding"),
              compressAppHtml,
            );
            return new Response(answer.body as BodyInit, { status: answer.status, headers: answer.headers });
          }

          if (isSemDiffRequest(url.pathname)) {
            const answer = await answerSemDiffRequest(
              semDiffAssets,
              url.pathname,
              req.method,
              req.headers.get("accept-encoding"),
              compressAppHtml,
            );
            return new Response(answer.body as BodyInit, { status: answer.status, headers: answer.headers });
          }

          if (isSemDiffOpinionRequest(url.pathname)) {
            const answer = await answerSemDiffOpinionRequest(url.pathname, req.method, () => req.json(), semDiffOpinionDataDir());
            return Response.json(answer.body, { status: answer.status, headers: { "Cache-Control": "no-store" } });
          }

          // API 404 guard: unknown /api/* routes should return JSON, not HTML
          if (url.pathname.startsWith("/api/")) {
            return handleApiNotFound(url.pathname);
          }

          // Serve the app for all other routes (SPA): the page or a packed asset
          return packedAppResponse(app, req, url.pathname, compressAppHtml);
        },

        error(err) {
          console.error("[plannotator] Server error:", err);
          return new Response(
            `Internal Server Error: ${err instanceof Error ? err.message : String(err)}`,
            { status: 500, headers: { "Content-Type": "text/plain" } },
          );
        },
    })),
  );

  const port = server.port!;
  boundPort = port;
  serverUrl = buildAdvertisedUrl(port);
  agentApiUrl = `http://127.0.0.1:${port}`;
  const exitHandler = () => agentJobs.killAll();
  process.once("exit", exitHandler);

  let stopPromise: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    // Taken synchronously, before the port is released: a later server on the
    // same URL must not have its presentation dismissed by this stop.
    const presentation = takePresentation(serverUrl);
    process.removeListener("exit", exitHandler);
    agentJobs.killAll();
    callFlowService.cancelAll();
    aiRuntime?.dispose();
    repoWatch.closeAll();
    server.stop();
    // Invoke cleanup callback (e.g., remove temp worktree)
    if (options.onCleanup) {
      try {
        const result = options.onCleanup();
        if (result instanceof Promise) result.catch(() => {});
      } catch { /* best effort */ }
    }
    // The external presentation (if any) closes last; awaiting stop() waits
    // for it, a caller that does not await loses nothing else.
    stopPromise = presentation ? presentation.dismiss().then(() => {}) : Promise.resolve();
    return stopPromise;
  };

  // Start the likely encoding now (gzip for plain-http remote mode, brotli
  // behind tailscale serve) so the first load does not wait for it.
  if (compressAppHtml) {
    prewarmAppHtml(app.page(), likelyAppHtmlEncoding(options.tailnetPublished === true));
  }

  // Notify caller that server is ready. An async ready handler that rejects
  // (e.g. --tailscale publishing failed) must stop the server and propagate:
  // firing-and-forgetting it would leave an unhandled rejection while the
  // loopback server keeps listening and the session hangs forever.
  if (onReady) {
    try {
      // The reader's URL (with `?guide=` when asked); the returned url stays bare.
      await onReady(reviewReaderUrl(serverUrl, options.guide), isRemote, port);
    } catch (error) {
      stop();
      throw error;
    }
  }

  return {
    port,
    url: serverUrl,
    isRemote,
    waitForDecision: () => decisionPromise,
    stop,
    hostControl,
    setAgentGone: (gone) => {
      if (reviewDecided) return false;
      externalAnnotations.setAgentGone(gone);
      return true;
    },
    openTabs: () => externalAnnotations.openStreams(),
  };
}
