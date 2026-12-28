/**
 * Plannotator Shared Server
 *
 * Provides a consistent server implementation for both Claude Code and OpenCode plugins.
 *
 * Environment variables:
 *   PLANNOTATOR_REMOTE - Set to "1"/"true" for remote, "0"/"false" for local
 *   PLANNOTATOR_PORT   - Fixed port or inclusive range (default: random locally, 19432 for remote)
 *   PLANNOTATOR_ORIGIN - Explicit origin override; validated against AGENT_CONFIG
 *                        in packages/shared/agents.ts. Supported values:
 *                        "claude-code", "amp", "droid", "kiro-cli", "mistral-vibe",
 *                        "opencode", "codex", "copilot-cli", "gemini-cli", "pi", "oh-my-pi",
 *                        "qwen-code", "dsh".
 */

import { rememberDeniedPlanPort, takeDeniedPlanPort } from "@plannotator/shared/storage";
import { crossOriginRefusalBody, isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { likelyAppHtmlEncoding, prewarmAppHtml } from "@plannotator/shared/app-html";
import { openPackedApp, packedAppResponse } from "@plannotator/shared/packed-app";
import type { Origin } from "@plannotator/shared/agents";
import { isAbsolute, resolve } from "path";
import { statSync } from "node:fs";
import { isRemoteSession, getServerHostname, startBunServerOnAvailablePort, buildAdvertisedUrl, getLocalUrlHostname } from "./remote";
import { createRequestHostGuard } from "./request-host-guard";
import { withPlannotatorServerHeader } from "./plannotator-server-marker";
import { isSameOriginRequest, refuseCrossOriginWrite } from "./request-origin-guard";
import { openEditorDiff } from "./ide";
import {
  saveToObsidian,
  saveToBear,
  saveToOctarine,
  saveToNotion,
  isNotionAvailable,
  type ObsidianConfig,
  type BearConfig,
  type OctarineConfig,
  type NotionConfig,
  type IntegrationResult,
} from "./integrations";
import {
  generateSlug,
  resolveHistoryChain,
  resolveHistorySlug,
  savePlan,
  saveAnnotations,
  saveFinalSnapshot,
  saveToHistory,
  samePlanText,
  getPlanVersion,
  getPlanVersionPath,
  getVersionCount,
  listVersions,
  listArchivedPlans,
  readArchivedPlan,
  type ArchivedPlan,
} from "./storage";
import { getRepoInfo } from "./repo";
import { createRefCardsWithLinear, refCardRouteResponse, type RefRunner } from "./ref-cards";
import { detectProjectName } from "./project";
import { agentSwitchConfigToSave, agentToolSaveFailed, cookieHostConfigWrite, loadConfig, saveConfig, saveFirstRunSeen, permissionModeToSave, detectGitUser, getServerConfig, parseDisplayOptionsConfig, resolveAIEnabled, resolveFeedbackHistory, resolvePasteApiUrl, resolveShareBaseUrl, resolveSharingEnabled } from "./config";
import { getAutoUpdateAdvert, getUpdateAdvert, handleUpdateRoute } from "./auto-update";
import { appendFeedbackRecord, type FeedbackDecision } from "@plannotator/shared/feedback-archive";
import { readImprovementHook, getImprovementHookExpectedPath } from "@plannotator/shared/improvement-hooks";
import { composeImproveContext } from "@plannotator/shared/pfm-reminder";
import { handleAnnotateMedia, handleImage, handleStarAsk, handleUsageCount, handleLaunchSwitch, handleUpload, handleAgents, handleServerReady, handleDraftSave, handleDraftLoad, handleDraftDelete, missingDraftResponse, draftKeyRefused, withDraftKey, handleApiNotFound, handleFavicon, handleCustomThemesScript, customThemesPage, handleReferenceSkills, handleReferenceSkillContent, handleSaveNotes, readDraftGenerationFromBody, type OpencodeClient } from "./shared-handlers";
import { launchSwitchService } from "@plannotator/shared/launch-switch";
import { contentHash, deleteDraft, loadDraft } from "./draft";
import type { CodeFilePrerender } from "./code-file-prerender";
import { handleDoc, handleDocExists, handleObsidianVaults, handleObsidianFiles, handleObsidianDoc, handleFileBrowserFiles } from "./reference-handlers";
import { closeAllFileBrowserWatchers, handleFileBrowserFilesStream } from "./reference-watch";
import { warmFileListCache } from "@plannotator/shared/resolve-file";
import { createEditorAnnotationHandler } from "./editor-annotations";
import { createExternalAnnotationHandler } from "./external-annotations";
import { isWSL } from "./browser";
import { takePresentation } from "@plannotator/shared/presenter";
import { agentToolHostForServer, createAIRuntime } from "./ai-runtime";
import { handleHostControl, resolveHostControlToken, type HostControl } from "./host-control";
import { countUnsentDraftComments } from "@plannotator/shared/host-control";
import { isAIEndpointPath, isLongLivedAIEndpointPath, type AIEndpoints, type SessionBridge } from "@plannotator/ai";
import { isArchiveDocumentMutation } from "@plannotator/shared/archive-mode";
import { isSshTunnelRequest, isThisMachineRequest, notePeer } from "./this-machine";
import { getAllowedRootPaths, isDocServeAllowed, isPlanLinkedDocPath, readPlanFile } from "@plannotator/shared/doc-resolve";
import { isReferenceReadPath, referenceReadRefusal } from "@plannotator/shared/reference-reader";
import { createDocumentDraftStore, documentDraftIndexKey, loadSessionDraftWithDocuments } from "@plannotator/shared/annotate-draft";
import { checkServerSession, createServerSessionNonce, serverSessionMismatchBody } from "@plannotator/shared/server-session";

// Re-export utilities
export { isRemoteSession, getServerPort } from "./remote";
export { openBrowser } from "./browser";
export * from "./integrations";
export * from "./storage";
export { handleServerReady, setServerReadyTailnet, setServerReadyTarget, SESSION_READY_LINE_PREFIX } from "./shared-handlers";
export { type VaultNode, buildFileTree } from "@plannotator/shared/reference-common";

// --- Types ---

export interface ServerOptions {
  /** "Ask this session": the host bridge to the agent session (see packages/ai/session-bridge.ts). A host whose plan flow blocks the session must report `blocked`. */
  sessionBridge?: SessionBridge;
  /**
   * The token `/api/host/status` accepts (packages/shared/host-control.ts).
   * Default: the pull-bridge token the host launched the CLI with; off in
   * remote mode. A plan review has no host close: it ends with a decision.
   */
  hostControlToken?: string;
  /** The plan markdown content */
  plan: string;
  /** Origin identifier (e.g., "claude-code", "opencode") */
  origin: Origin;
  /**
   * The OpenCode host can register the `plannotator` agent tool, so the
   * serverConfig advert names it. Set by the OpenCode 2 plugin's in-process
   * plan review; a CLI it launches carries OPENCODE_TOOL_CAPABLE_ENV instead
   * (packages/server/ai-runtime.ts).
   */
  opencodeToolCapable?: boolean;
  /** HTML content to serve for the UI */
  htmlContent: string;
  /** Highlights a code file for `/api/doc` (see code-file-prerender.ts). Absent: the page highlights it itself. */
  prerenderCodeFile?: CodeFilePrerender;
  /** Current permission mode to preserve (Claude Code only) */
  permissionMode?: string;
  /** Whether URL sharing is enabled (default: true) */
  sharingEnabled?: boolean;
  /** Custom base URL for share links (default: https://share.plannotator.ai) */
  shareBaseUrl?: string;
  /** Base URL of the paste service API for short URL sharing */
  pasteApiUrl?: string;
  /** Called when server starts with the URL, remote status, and port */
  onReady?: (url: string, isRemote: boolean, port: number) => void | Promise<void>;
  /** Tests: run the hover cards' `gh` / `glab` through this instead of the real ones (ref-cards.ts). */
  refRunner?: RefRunner;
  /** OpenCode client for querying available agents (OpenCode only) */
  opencodeClient?: OpencodeClient;
  /** When set to "archive", server runs in read-only archive browser mode */
  mode?: "archive";
  /** Custom plan save path — used by archive mode to find saved plans */
  customPlanPath?: string | null;
  /**
   * A second folder whose history project (`history/{project}/`) this plan
   * may continue: the agent session's root, which a shell `cd` does not move
   * (#2197).Set by the Claude Code hosts only (the
   * mod's `$.session.root()`, the classic hook's CLAUDE_PROJECT_DIR). A plan
   * continues a chain the root's project holds when the current folder's has
   * none; a new chain still starts under the current folder's project. Only
   * the history project key (and the feedback archive, which names the same
   * history version) follows it; plan file trust, linked docs, `/api/doc`
   * and `projectRoot` keep the process's cwd. Ignored unless it is an
   * existing absolute folder.
   */
  historyRoot?: string;
  /** The plan's file on disk as the harness reported it, trusted only when it holds `plan` */
  planFilePath?: string;
  /**
   * The host may push revised plans into this open review (`updatePlan`), as
   * Pi's non-blocking plan review does. Advertised to the tab as `planRevision`
   * on /api/plan, which makes it poll /api/plan/revision. Off by default: a
   * host that never revises keeps a tab that never polls.
   */
  planRevisions?: boolean;
  /**
   * Whether the host that launched this review delivers notes sent WITH an
   * approval (`feedback` on /api/approve) to the agent. Advertised on
   * /api/plan as `approvalNotesSupported`, which gates the decision control's
   * "Approve with notes" / "Approve with a note…" rows and words the Approve
   * warning. Set per host, never from the origin's name: the Claude Code mod
   * (`claude-mod-plan`), OpenCode and Pi deliver them; the classic Claude
   * Code hook, Gemini CLI, Codex, Copilot CLI and Mistral Vibe drop them.
   * Default false, so an unknown host is never offered a row that loses text.
   */
  approvalNotesSupported?: boolean;
  /**
   * Claude Code only: the host can leave the decision to Claude Code's own
   * plan dialog. Advertised on /api/plan as `hostDialogApproval: true`, which
   * offers "Decide in Claude Code instead"; `POST /api/host-dialog` then
   * closes the review with no decision (`toHostDialog`): nothing approved,
   * nothing archived. Absent reads as false (every other host, and the Pi
   * server, which never hosts Claude Code): the route answers 404.
   */
  hostDialogApproval?: boolean;
}

/** What `updatePlan` did with a revised plan pushed into the open review. */
export interface PlanRevisionResult {
  /** Revision counter the tab compares against (0 = the plan the server started with). */
  revision: number;
  /** History version number of the plan now under review. */
  version: number;
  /** The pushed plan matched the one already under review: nothing changed. */
  unchanged: boolean;
}

export interface ServerResult {
  /** The port the server is running on */
  port: number;
  /** The full URL to access the server */
  url: string;
  /** Whether running in remote mode */
  isRemote: boolean;
  /** Wait for user decision (approve/deny) */
  waitForDecision: () => Promise<{
    approved: boolean;
    feedback?: string;
    savedPath?: string;
    agentSwitch?: string;
    permissionMode?: string;
    /** The reviewer's only feedback was answers to the plan's questions
     *  (`answersOnly: true` on /api/deny). Consumers pick the
     *  `plan.answered` prompt through `composePlanDeniedMessage`. */
    answersOnly?: boolean;
    /** "Decide in Claude Code instead" (`approved` false): not a decision.
     *  The host leaves it to Claude Code's own plan dialog. */
    toHostDialog?: true;
  }>;
  /** Wait for user to close (archive mode only) */
  waitForDone?: () => Promise<void>;
  /**
   * Push a revised plan into this still-open review. Saved to version history
   * like a resubmission; the tab picks it up through /api/plan/revision when
   * `planRevisions` is on. Null once a decision settled (or in archive mode):
   * the caller opens a new review instead.
   */
  updatePlan: (plan: string) => PlanRevisionResult | null;
  /** Stop the server and close active browser connections. */
  stop: () => Promise<void>;
  /** Host-only status (no close: a plan review ends with the reviewer's decision). */
  hostControl: HostControl;
}

// --- Server Implementation ---

/**
 * The history projects a plan may belong to, in resolveHistoryChain's order:
 * the current folder's project (where an existing chain is looked for first,
 * and where a new chain starts, exactly as before #2197), then the session
 * root's (a chain started there is continued after a shell cd). No usable
 * root: the current folder alone.
 */
async function historyProjects(historyRoot: string | undefined): Promise<string[]> {
  const cwdProject = (await detectProjectName()) ?? "_unknown";
  if (!historyRoot || !isAbsolute(historyRoot) || resolve(historyRoot) === process.cwd()) return [cwdProject];
  try {
    if (!statSync(historyRoot).isDirectory()) return [cwdProject];
  } catch {
    return [cwdProject];
  }
  return [cwdProject, (await detectProjectName(historyRoot)) ?? "_unknown"];
}

/**
 * Start the Plannotator server
 *
 * Handles:
 * - Remote detection and port configuration
 * - All API routes (/api/plan, /api/approve, /api/deny, etc.)
 * - Obsidian/Bear integrations
 * - Port conflict retries
 */
export async function startPlannotatorServer(
  options: ServerOptions
): Promise<ServerResult> {
  const { origin, htmlContent, permissionMode, onReady, mode, customPlanPath, planFilePath } = options;
  // Managed settings win over what the caller passed (packages/shared/config.ts, "Managed settings").
  const sharingEnabled = resolveSharingEnabled(loadConfig(), process.env, options.sharingEnabled ?? true);
  const shareBaseUrl = resolveShareBaseUrl(options.shareBaseUrl);
  const pasteApiUrl = resolvePasteApiUrl(options.pasteApiUrl);
  const approvalNotesSupported = options.approvalNotesSupported === true;
  const hostDialogApproval = options.hostDialogApproval === true;
  // `plan`, its slug, file trust and version diff are `let`: a host with
  // `planRevisions` pushes revised plans into the open review (updatePlan).
  let plan = options.plan;
  let planFile = mode === "archive" ? null : readPlanFile(planFilePath, plan);
  // Linked documents this review served: their folders may play local videos.
  const servedMediaDocuments = new Set<string>();
  // Bumped by every accepted updatePlan; decisions echo the revision the tab
  // shows and a stale one is refused (409), so nobody approves unseen text.
  let planRevision = 0;
  let decisionSettled = false;
  // What settled it: a later decision from another tab is told (`duplicate`), so its page shows what really happened.
  let settledAs: "approved" | "denied" | "handed-over" | undefined;
  const duplicateBody = () => ({ ok: true, duplicate: true, ...(settledAs ? { decision: settledAs } : {}) });
  // Hold the revision while a decision awaits note integrations. Count claims
  // so one failed save cannot release another request still in progress.
  let decisionClaims = 0;
  const planSaveFailed = (error: unknown): Response => {
    decisionClaims -= 1;
    console.error("[plannotator] Failed to save plan:", error);
    return Response.json({ error: "Could not save the plan. Check the plan save directory and retry." }, { status: 500 });
  };
  // Stale-tab guard (packages/core/server-session.ts): advertised on
  // /api/plan, echoed by every decision; a different nonce is a tab left open
  // on a port a NEW server now owns, refused with 409 session_mismatch. A
  // body without it (an older client) is accepted.
  const serverSession = createServerSessionNonce();

  // Host-only status (packages/shared/host-control.ts). Never in archive mode.
  const hostControlToken = mode === "archive" ? undefined : resolveHostControlToken(options.hostControlToken);
  const hostControl: HostControl = {
    status: () => ({
      kind: "plan",
      documents: [],
      unsentAnnotations: draftKey
        ? countUnsentDraftComments(loadDraft(draftKey)) + (planDocumentDrafts?.countUnsent(countUnsentDraftComments) ?? 0)
        : 0,
      decided: decisionSettled || decisionClaims > 0,
    }),
  };

  const isRemote = isRemoteSession();
  const app = openPackedApp(htmlContent, { page: (html) => customThemesPage(html) });
  // The localhost subdomain this session is advertised at (#2184), read once:
  // the one extra name the loopback Host checks accept.
  const localHostname = getLocalUrlHostname();
  // Save to Notion uses the server's NOTION_TOKEN, so it is offered only on this computer.
  const notionAvailable = isNotionAvailable(isRemote);
  // Hover cards for issue, PR and MR links (ref-cards.ts): nothing runs until a card is asked for,
  // and never in remote mode, where anyone who reaches the URL could drive the user's gh / glab.
  const refCards = createRefCardsWithLinear(options.refRunner);
  const wslFlag = await isWSL();
  const gitUser = detectGitUser();

  // --- Archive mode setup ---
  let archivePlans: ArchivedPlan[] = [];
  let initialArchivePlan = "";
  let resolveDone: (() => void) | undefined;
  let donePromise: Promise<void> | undefined;

  if (mode === "archive") {
    archivePlans = listArchivedPlans(customPlanPath ?? undefined);
    initialArchivePlan = archivePlans.length > 0
      ? readArchivedPlan(archivePlans[0].filename, customPlanPath ?? undefined) ?? ""
      : "";
    donePromise = new Promise<void>((resolve) => { resolveDone = resolve; });
  }

  // --- Plan review mode setup (skip in archive mode) ---
  const draftKey = mode !== "archive" ? contentHash(plan) : "";
  // Comments on the documents the plan links are saved per document, under
  // each file's path, and listed in an index beside the plan's draft, so a
  // reload offers every document's comments on its own document (#1545,
  // annotate-draft.ts). The plan's own draft is unchanged (/api/draft below).
  // A document may be saved exactly when /api/doc serves it: inside the
  // project, or a file the plan links beside its own plan file.
  const planDocumentDrafts = mode !== "archive"
    ? createDocumentDraftStore({
        isAllowed: (path, anyPath) => isDocServeAllowed(path, null, getAllowedRootPaths(), anyPath) || isPlanLinkedDocPath(path, planFile),
        indexKey: documentDraftIndexKey(draftKey),
      })
    : null;
  const editorAnnotations = mode !== "archive" ? createEditorAnnotationHandler() : null;
  const externalAnnotations = mode !== "archive" ? createExternalAnnotationHandler("plan") : null;
  // Set once bound: "Ask this session" answers only a loopback Host with this port.
  let boundPort: number | undefined;
  const aiRuntime = mode !== "archive" && resolveAIEnabled() ? await createAIRuntime({ sessionBridge: options.sessionBridge, getServerPort: () => boundPort, localHostname }) : null;
  // `slug` dates the archive files under ~/.plannotator/plans/, which is where
  // listArchivedPlans reads the date back out of the filename. `historySlug`
  // keys history/{project}/ and deliberately stays on the chain this plan
  // already started, so a review spanning midnight keeps its version diff.
  let slug = mode !== "archive" ? generateSlug(plan) : "";
  let historySlug = "";

  // Lazy cache for in-session archive browsing (plan review sidebar tab)
  let cachedArchive: { customPath?: string; plans: ArchivedPlan[] } | null = null;

  // Plan-specific: repo info, version history, decision promise
  let repoInfo: Awaited<ReturnType<typeof getRepoInfo>> | null = null;
  let project = "";
  let currentPlanPath = "";
  let previousPlan: string | null = null;
  let versionInfo = { version: 0, totalVersions: 0, project: "" };

  let resolveDecision: (result: {
    approved: boolean;
    feedback?: string;
    savedPath?: string;
    agentSwitch?: string;
    permissionMode?: string;
    answersOnly?: boolean;
    toHostDialog?: true;
  }) => void;
  let decisionPromise: Promise<{
    approved: boolean;
    feedback?: string;
    savedPath?: string;
    agentSwitch?: string;
    permissionMode?: string;
    answersOnly?: boolean;
    toHostDialog?: true;
  }>;

  if (mode !== "archive") {
    repoInfo = await getRepoInfo();
    ({ project, slug: historySlug } = resolveHistoryChain(await historyProjects(options.historyRoot), slug));
    const historyResult = saveToHistory(project, historySlug, plan);
    currentPlanPath = historyResult.path;
    previousPlan =
      historyResult.version > 1
        ? getPlanVersion(project, historySlug, historyResult.version - 1)
        : null;
    versionInfo = {
      version: historyResult.version,
      totalVersions: getVersionCount(project, historySlug),
      project,
    };

    decisionPromise = new Promise((resolve) => {
      resolveDecision = resolve;
    });
  } else {
    // Never-resolving promise — archive mode uses waitForDone instead
    decisionPromise = new Promise(() => {});
  }

  // Durable feedback archive: append the decision (and any notes the reviewer
  // attached) to feedback/{project}/index.jsonl at settlement time.
  //
  // Deliberately independent of the client-sent `planSave` setting: that one
  // is off for some users, writes only while enabled, and keys its snapshot by
  // slug — so approve → deny → approve on one plan keeps a single file per
  // status and is not a timeline. The archive appends, so every decision on a
  // plan survives in order.
  //
  // The plan TEXT is not copied into the archive. The record names the exact
  // `history/{project}/{slug}/NNN.md` version this decision was made on, which
  // storage.ts already wrote before the UI opened, so an analyzer joins the
  // record to the plan content already on disk.
  //
  // Plan policy on failure (design §3.4): log and proceed. A plan approval is
  // never blocked on the archive, and the plan draft delete is unchanged.
  //
  // Data-dir asymmetry worth knowing: getPlanVersionPath resolves against the
  // data directory storage.ts captured at import time, while the archive
  // resolves it per call. They agree in every real run (the env var is fixed
  // before the process starts); they can disagree only if PLANNOTATOR_DATA_DIR
  // is changed mid-process, in which case planVersionFile names the original
  // location. That is the honest answer anyway — it is where the version file
  // actually was written — so this is documented rather than "fixed".
  const archivePlanDecision = (decision: FeedbackDecision, feedback?: string): void => {
    if (mode === "archive") return;
    if (!resolveFeedbackHistory(loadConfig())) return;
    appendFeedbackRecord({
      project,
      origin,
      surface: "plan",
      decision,
      target: {
        slug: historySlug,
        ...(versionInfo.version > 0
          ? {
              planVersion: versionInfo.version,
              planVersionFile:
                getPlanVersionPath(project, historySlug, versionInfo.version) ?? undefined,
            }
          : {}),
      },
      feedback,
    });
  };

  /**
   * A decision body names the revision the tab was showing; a number that
   * differs from the live one means the plan was revised after the tab loaded
   * it. A body without the field (an older client) passes.
   */
  const isStaleRevision = (body: unknown): boolean =>
    !!body && typeof body === "object" &&
    typeof (body as { planRevision?: unknown }).planRevision === "number" &&
    (body as { planRevision: number }).planRevision !== planRevision;
  const staleRevisionResponse = () =>
    Response.json({
      error: "The plan was revised while you were reviewing it. Review the new version, then decide again.",
      code: "plan_revised",
      planRevision,
    }, { status: 409 });

  const requestHostGuard = createRequestHostGuard();
  // The launch switch's reader (packages/shared/launch-switch.ts): in the background, never awaited.
  launchSwitchService().start();
  const reusePort = mode !== "archive" && !isRemote && !process.env.PLANNOTATOR_PORT;
  const server = await startBunServerOnAvailablePort((port) =>
    Bun.serve(withPlannotatorServerHeader({
        hostname: getServerHostname(),
        port,
        // Bun's default 10s idleTimeout kills AI SSE streams that stall
        // between bytes (e.g. while a permission prompt waits on the user).
        idleTimeout: 0,

        async fetch(req, server) {
          // Who sent it (an SSH session answers its own tunnel as local: this-machine.ts).
          notePeer(req, server);
          // Host allowlist first, before any route (request-host-guard.ts).
          const hostRefusal = requestHostGuard.check(req);
          if (hostRefusal) return hostRefusal;
          // Then no write from another site, before any route (request-origin-guard.ts).
          const originRefusal = refuseCrossOriginWrite(req);
          if (originRefusal) return originRefusal;

          const url = new URL(req.url);

          const hostControlResponse = handleHostControl(req, url, {
            token: hostControlToken,
            getServerPort: () => boundPort,
            control: hostControl,
          });
          if (hostControlResponse) return hostControlResponse;

          // API: Get a specific plan version from history
          if (url.pathname === "/api/plan/version") {
            const vParam = url.searchParams.get("v");
            if (!vParam) {
              return new Response("Missing v parameter", { status: 400 });
            }
            const v = parseInt(vParam, 10);
            if (isNaN(v) || v < 1) {
              return new Response("Invalid version number", { status: 400 });
            }
            const content = getPlanVersion(project, historySlug, v);
            if (content === null) {
              return Response.json({ error: "Version not found" }, { status: 404 });
            }
            return Response.json({ plan: content, version: v });
          }

          // API: List all versions for the current plan
          if (url.pathname === "/api/plan/versions") {
            return Response.json({
              project,
              slug: historySlug,
              versions: listVersions(project, historySlug),
            });
          }

          // API: List archived plans (from ~/.plannotator/plans/)
          // Keep just the last directory. Clients can have different plan save settings.
          if (url.pathname === "/api/archive/plans" && req.method === "GET") {
            const customPath = url.searchParams.get("customPath") || undefined;
            if (!cachedArchive || cachedArchive.customPath !== customPath) {
              cachedArchive = { customPath, plans: listArchivedPlans(customPath) };
            }
            return Response.json({ plans: cachedArchive.plans });
          }

          // API: Get a specific archived plan
          if (url.pathname === "/api/archive/plan" && req.method === "GET") {
            const filename = url.searchParams.get("filename");
            if (!filename) {
              return Response.json({ error: "Missing filename parameter" }, { status: 400 });
            }
            const customPath = url.searchParams.get("customPath") || undefined;
            const content = readArchivedPlan(filename, customPath);
            if (content === null) {
              return Response.json({ error: "Plan not found" }, { status: 404 });
            }
            return Response.json({ markdown: content, filepath: filename });
          }

          // API: Close archive browser (archive mode only)
          if (url.pathname === "/api/done" && req.method === "POST") {
            resolveDone?.();
            return Response.json({ ok: true });
          }

          if (mode === "archive" && isArchiveDocumentMutation(req.method, url.pathname)) {
            return Response.json({ error: "Archive is read-only" }, { status: 403 });
          }

          // API: Get plan content
          if (url.pathname === "/api/plan") {
            if (mode === "archive") {
              return Response.json({
                plan: initialArchivePlan,
                origin,
                mode: "archive",
                archivePlans,
                sharingEnabled,
                shareBaseUrl,
                isWSL: wslFlag,
                serverConfig: getServerConfig(gitUser, agentToolHostForServer(options.sessionBridge, options.opencodeToolCapable), { cookieHost: !isRemote }),
                ...getAutoUpdateAdvert(),
                ...getUpdateAdvert(origin, { exposed: isRemote }),
              });
            }
            return Response.json({ plan, origin, permissionMode, approvalNotesSupported, ...(hostDialogApproval ? { hostDialogApproval: true } : {}), sharingEnabled, shareBaseUrl, pasteApiUrl, repoInfo, previousPlan, versionInfo, serverSession, ...(planDocumentDrafts ? { documentDrafts: true } : {}),...(options.planRevisions ? { planRevision } : {}), ...(currentPlanPath ? { planPath: currentPlanPath } : {}), projectRoot: process.cwd(), planDir: planFile?.dir, ...(planFile ? { planFilePath: planFile.path } : {}), isWSL: wslFlag, ...(notionAvailable ? { notion: true } : {}), serverConfig: getServerConfig(gitUser, agentToolHostForServer(options.sessionBridge, options.opencodeToolCapable), { cookieHost: !isRemote }), ...getAutoUpdateAdvert(), ...getUpdateAdvert(origin, { exposed: isRemote }) });
          }

          // API: The live plan revision (open reviews that receive revised plans)
          if (url.pathname === "/api/plan/revision" && req.method === "GET" && mode !== "archive") {
            return Response.json({ revision: planRevision, decided: decisionSettled });
          }

          // API: Serve a linked markdown document
          if (url.pathname === "/api/doc" && req.method === "GET") {
            // A tab on this machine reads any path (#2291), so no other site may.
            if (!isSameOriginRequest(req)) return Response.json(crossOriginRefusalBody(), { status: 403 });
            return handleDoc(req, {
              prerenderCodeFile: options.prerenderCodeFile,
              planFile,
              onDocumentServed: (path) => servedMediaDocuments.add(path),
              anyPath: isThisMachineRequest(req),
            });
          }

          // API: A linked document's local <video> (HtmlBlock rewrites its src here)
          if (url.pathname === "/api/annotate-media" && req.method === "GET") {
            return handleAnnotateMedia(req, url, servedMediaDocuments);
          }

          // API: Batch existence check for code-file paths the renderer detected
          if (url.pathname === "/api/doc/exists" && req.method === "POST") {
            return handleDocExists(req);
          }

          // API: Hook status for the Settings Hooks tab
          if (url.pathname === "/api/hooks/status" && req.method === "GET") {
            const config = loadConfig();
            const hook = readImprovementHook("enterplanmode-improve");
            const pfmEnabled = config.pfmReminder === true;
            const composed = composeImproveContext({
              pfmEnabled,
              improvementHookContent: hook?.content ?? null,
            });
            return Response.json({
              pfmReminder: { enabled: pfmEnabled },
              improvementHook: {
                present: !!hook,
                filePath: hook?.filePath ?? getImprovementHookExpectedPath("enterplanmode-improve"),
                fileSize: hook?.content?.length ?? null,
                content: hook?.content ?? null,
              },
              composedLength: composed?.length ?? null,
            });
          }

          // API: Update now (the update toast and the Options menu): the install script, once.

          const updateRoute = handleUpdateRoute(req, url, { port: boundPort, exposed: isRemote, serverSession, localHostname });

          if (updateRoute) return updateRoute;

          // API: a hover card's data for an issue, PR or MR link (GET /api/ref, ref-cards.ts).
          const refRoute = await refCardRouteResponse(req, url, refCards, { enabled: isRemote ? isSshTunnelRequest : true, serverSession });
          if (refRoute) return refRoute;

          // API: Update user config (write-back to ~/.plannotator/config.json)
          if (url.pathname === "/api/config" && req.method === "POST") {
            if (!isSameOriginOrNoOrigin(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
              return Response.json({ error: "Cross-origin config writes are not allowed" }, { status: 403 });
            }
            try {
              const body = (await req.json()) as { agentSwitch?: unknown; displayName?: string; diffOptions?: Record<string, unknown>; displayOptions?: unknown; theme?: Record<string, unknown>; autoUpdate?: unknown; updateCheck?: unknown; agentTool?: unknown; conventionalComments?: boolean; conventionalLabels?: unknown[] | null; quickLabels?: unknown[] | null; pfmReminder?: boolean };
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
              if (body.theme !== undefined) toSave.theme = body.theme;
              if (typeof body.autoUpdate === "boolean") toSave.autoUpdate = body.autoUpdate;
              if (typeof body.updateCheck === "boolean") toSave.updateCheck = body.updateCheck;
              // The agent tool switch: boolean only; it applies to the next session.
              if (typeof body.agentTool === "boolean") toSave.agentTool = body.agentTool;
              if (body.conventionalComments !== undefined) toSave.conventionalComments = body.conventionalComments;
              if (body.conventionalLabels !== undefined) toSave.conventionalLabels = body.conventionalLabels;
              if (body.quickLabels !== undefined) toSave.quickLabels = body.quickLabels;
              if (body.pfmReminder !== undefined) toSave.pfmReminder = body.pfmReminder;
              // The permission mode chosen for after approval (#1052): a known mode or nothing is saved.
              const permissionMode = permissionModeToSave(body);
              if (permissionMode) toSave.permissionMode = permissionMode;
              // The cookie switch (#2184): its own write, which never replaces another urlHost;
              // refused in remote mode and --tailscale sessions.
              const cookieHostWrite = cookieHostConfigWrite((body as { cookieHost?: unknown }).cookieHost, isRemote);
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
            return (await handleStarAsk(req, url, "plan", { remote: isRemote })) ?? handleApiNotFound(url.pathname);
          }
          // The toolbar's counts for the anonymous usage totals (packages/shared/usage-report.ts).
          const usageCounted = await handleUsageCount(req, url, "plan");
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

          // API: Open plan diff in VS Code
          if (url.pathname === "/api/plan/vscode-diff" && req.method === "POST") {
            // Opens an editor on this machine: another site's page and a stale tab are refused.
            if (!isSameOriginRequest(req)) {
              return Response.json(crossOriginRefusalBody(), { status: 403 });
            }
            try {
              const body = (await req.json()) as { baseVersion: number };
              if (checkServerSession(body, serverSession) === "mismatch") {
                return Response.json(serverSessionMismatchBody(), { status: 409 });
              }

              if (!body.baseVersion) {
                return Response.json({ error: "Missing baseVersion" }, { status: 400 });
              }

              const basePath = getPlanVersionPath(project, historySlug, body.baseVersion);
              if (!basePath) {
                return Response.json({ error: `Version ${body.baseVersion} not found` }, { status: 404 });
              }

              const result = await openEditorDiff(basePath, currentPlanPath);
              if ("error" in result) {
                return Response.json({ error: result.error }, { status: 500 });
              }
              return Response.json({ ok: true });
            } catch (err) {
              const message = err instanceof Error ? err.message : "Failed to open VS Code diff";
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // The Files sidebar and Obsidian routes: never for another site, and
          // a reader off this machine keeps the roots and Obsidian's own vaults.
          if (isReferenceReadPath(url.pathname)) {
            if (!isSameOriginRequest(req)) return Response.json(crossOriginRefusalBody(), { status: 403 });
            const refusal = referenceReadRefusal(url, { thisMachine: isThisMachineRequest(req), roots: getAllowedRootPaths() });
            if (refusal) return Response.json({ error: refusal.error }, { status: refusal.status });
          }

          // API: Detect Obsidian vaults
          if (url.pathname === "/api/obsidian/vaults") {
            return handleObsidianVaults();
          }

          // API: Global skill catalog for comment skill references
          if (url.pathname === "/api/skills" && req.method === "GET") {
            return handleReferenceSkills();
          }

          // API: SKILL.md contents for a referenced human-only skill
          if (url.pathname === "/api/skills/content" && req.method === "GET") {
            return handleReferenceSkillContent(req);
          }

          // API: List Obsidian vault files as a tree
          if (url.pathname === "/api/reference/obsidian/files" && req.method === "GET") {
            return handleObsidianFiles(req);
          }

          // API: Read an Obsidian vault document
          if (url.pathname === "/api/reference/obsidian/doc" && req.method === "GET") {
            return handleObsidianDoc(req, isThisMachineRequest(req));
          }

          // API: List markdown files in a directory as a tree
          if (url.pathname === "/api/reference/files" && req.method === "GET") {
            return handleFileBrowserFiles(req);
          }

          // API: Watch file browser roots and refresh the tree/status snapshot on changes
          if (url.pathname === "/api/reference/files/stream" && req.method === "GET") {
            return handleFileBrowserFilesStream(req, {
              disableIdleTimeout: () => server.timeout(req, 0),
            });
          }

          // API: Get available agents (OpenCode only)
          if (url.pathname === "/api/agents") {
            return handleAgents(options.opencodeClient);
          }

          // API: Annotation draft persistence
          if (url.pathname === "/api/draft") {
            const keys = { patchKey: draftKey };
            const refused = draftKeyRefused(url, keys);
            if (refused) return refused;
            if (req.method === "POST") return handleDraftSave(req, draftKey);
            if (req.method === "DELETE") return handleDraftDelete(draftKey, req);
            // The plan's draft, plus every linked document's saved comments
            // by path (`documents`) when the index lists any.
            if (!planDocumentDrafts) return withDraftKey(handleDraftLoad(draftKey), keys);
            const loaded = loadSessionDraftWithDocuments(keys, planDocumentDrafts);
            return withDraftKey(loaded.found ? Response.json(loaded.draft) : missingDraftResponse(loaded.draftGeneration), keys);
          }

          // API: per-document draft copies of the plan's linked documents
          // (annotate-draft.ts). GET one document's saved comments; POST the
          // session's documents.
          if (url.pathname === "/api/draft/document") {
            if (!planDocumentDrafts) return Response.json({ error: "Not available" }, { status: 404 });
            if (req.method === "GET") {
              // A read lists the copy in the plan's index (a decision then
              // clears it), so it gets the writes' cross-site guard.
              if (!isSameOriginOrNoOrigin(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
                return Response.json(crossOriginRefusalBody(), { status: 403 });
              }
              const result = planDocumentDrafts.loadDocument(url.searchParams.get("path"), url.searchParams.get("client"), isThisMachineRequest(req));
              return Response.json(result.body, { status: result.status });
            }
            if (req.method === "POST") {
              let body: unknown;
              try {
                body = await req.json();
              } catch {
                return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
              }
              const result = planDocumentDrafts.saveDocuments(body, url.searchParams.get("client"), isThisMachineRequest(req));
              return Response.json(result.body, { status: result.status });
            }
            return Response.json({ error: "Method not allowed" }, { status: 405 });
          }

          // API: Editor annotations (VS Code extension)
          const editorResponse = await editorAnnotations?.handle(req, url);
          if (editorResponse) return editorResponse;

          // API: External annotations (SSE-based, for any external tool)
          const externalResponse = await externalAnnotations?.handle(req, url, {
            disableIdleTimeout: () => server.timeout(req, 0),
          });
          if (externalResponse) return externalResponse;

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
              if (isLongLivedAIEndpointPath(url.pathname)) {
                server.timeout(req, 0);
              }
              return handler(req);
            }
            return handleApiNotFound(url.pathname);
          }

          // API: Save to notes (decoupled from approve/deny)
          if (url.pathname === "/api/save-notes" && req.method === "POST") {
            return handleSaveNotes(req, { serverSession, notion: notionAvailable });
          }

          // API: Approve plan
          if (url.pathname === "/api/approve" && req.method === "POST") {
            // Check for note integrations and optional feedback
            let feedback: string | undefined;
            let agentSwitch: string | undefined;
            let requestedPermissionMode: string | undefined;
            let planSaveEnabled = true; // default to enabled for backwards compat
            let planSaveCustomPath: string | undefined;
            let draftGeneration: number | undefined;
            const rawApproveBody = (await req.json().catch(() => ({}))) as Record<string, unknown> | null;
            if (checkServerSession(rawApproveBody, serverSession) === "mismatch") return Response.json(serverSessionMismatchBody(), { status: 409 });
            // Match Pi: a retry before shutdown must not archive a second decision.
            if (decisionSettled) return Response.json(duplicateBody());
            if (isStaleRevision(rawApproveBody)) return staleRevisionResponse();
            decisionClaims += 1;
            try {
              const body = (rawApproveBody ?? {}) as {
                obsidian?: ObsidianConfig;
                bear?: BearConfig;
                octarine?: OctarineConfig;
                notion?: NotionConfig;
                feedback?: string;
                agentSwitch?: string;
                planSave?: { enabled: boolean; customPath?: string };
                permissionMode?: string;
                draftGeneration?: number;
              };
              draftGeneration = readDraftGenerationFromBody(body);

              // Capture feedback if provided (for "approve with notes")
              if (body.feedback) {
                feedback = body.feedback;
              }

              // Capture agent switch setting for OpenCode
              if (body.agentSwitch) {
                agentSwitch = body.agentSwitch;
              }

              // Capture permission mode from client request (Claude Code)
              if (body.permissionMode) {
                requestedPermissionMode = body.permissionMode;
              }

              // Capture plan save settings
              if (body.planSave !== undefined) {
                planSaveEnabled = body.planSave.enabled;
                planSaveCustomPath = body.planSave.customPath;
              }

              // Run integrations in parallel — they're independent
              const integrationResults: Record<string, IntegrationResult> = {};
              const integrationPromises: Promise<void>[] = [];
              if (body.obsidian?.vaultPath && body.obsidian?.plan) {
                integrationPromises.push(saveToObsidian(body.obsidian).then(r => { integrationResults.obsidian = r; }));
              }
              if (body.bear?.plan) {
                integrationPromises.push(saveToBear(body.bear).then(r => { integrationResults.bear = r; }));
              }
              if (body.octarine?.plan && body.octarine?.workspace) {
                integrationPromises.push(saveToOctarine(body.octarine).then(r => { integrationResults.octarine = r; }));
              }
              if (notionAvailable && body.notion?.plan && body.notion?.parentPageId) {
                integrationPromises.push(saveToNotion(body.notion).then(r => { integrationResults.notion = r; }));
              }
              await Promise.allSettled(integrationPromises);

              for (const [name, result] of Object.entries(integrationResults)) {
                if (!result?.success && result) {
                  console.error(`[${name}] Save failed: ${result.error}`);
                }
              }
            } catch (err) {
              // Don't block approval on integration errors
              console.error(`[Integration] Error:`, err);
            }

            // Save annotations and final snapshot (if enabled)
            let savedPath: string | undefined;
            if (planSaveEnabled) {
              try {
                const annotations = feedback || "";
                if (annotations) {
                  saveAnnotations(slug, annotations, planSaveCustomPath);
                }
                savedPath = saveFinalSnapshot(slug, "approved", plan, annotations, planSaveCustomPath);
              } catch (error) {
                return planSaveFailed(error);
              }
            }

            // Archive the submission BEFORE the draft (the reviewer's other
            // copy) is deleted — the #678 ordering, generalized.
            archivePlanDecision(
              typeof feedback === "string" && feedback.trim() ? "approved-with-notes" : "approved",
              feedback,
            );

            // Clean up draft on successful submit
            deleteDraft(draftKey, draftGeneration);
            planDocumentDrafts?.settle(url.searchParams.get("client"));

            // Use permission mode from client request if provided, otherwise fall back to hook input
            const effectivePermissionMode = requestedPermissionMode || permissionMode;
            decisionSettled = true;
            settledAs = "approved";
            resolveDecision({ approved: true, feedback, savedPath, agentSwitch, permissionMode: effectivePermissionMode });
            return Response.json({ ok: true, savedPath });
          }

          // API: "Decide in Claude Code instead": close with no decision; the
          // host leaves it to Claude Code's own plan dialog. Not an approval:
          // no plan snapshot, no feedback-archive line, no integrations. The
          // draft goes (the tab warned about unsent comments first), as with Close.
          if (url.pathname === "/api/host-dialog" && req.method === "POST" && hostDialogApproval) {
            const rawBody = (await req.json().catch(() => null)) as Record<string, unknown> | null;
            if (checkServerSession(rawBody, serverSession) === "mismatch") return Response.json(serverSessionMismatchBody(), { status: 409 });
            // An Approve or Deny already saving (another tab) decides: wait for it, then say which.
            while (decisionClaims > 0 && !decisionSettled) await Bun.sleep(50);
            if (decisionSettled) return Response.json(duplicateBody());
            if (isStaleRevision(rawBody)) return staleRevisionResponse();
            deleteDraft(draftKey, readDraftGenerationFromBody(rawBody ?? {}));
            planDocumentDrafts?.settle(url.searchParams.get("client"));
            decisionSettled = true;
            settledAs = "handed-over";
            resolveDecision({ approved: false, toHostDialog: true });
            return Response.json({ ok: true });
          }

          // API: Deny with feedback
          if (url.pathname === "/api/deny" && req.method === "POST") {
            let feedback = "Plan rejected by user";
            let planSaveEnabled = true; // default to enabled for backwards compat
            let planSaveCustomPath: string | undefined;
            let draftGeneration: number | undefined;
            let answersOnly = false;
            const rawDenyBody = (await req.json().catch(() => null)) as Record<string, unknown> | null;
            if (checkServerSession(rawDenyBody, serverSession) === "mismatch") return Response.json(serverSessionMismatchBody(), { status: 409 });
            if (decisionSettled) return Response.json(duplicateBody());
            if (isStaleRevision(rawDenyBody)) return staleRevisionResponse();
            decisionClaims += 1;
            try {
              if (!rawDenyBody || typeof rawDenyBody !== "object") throw new Error("no body");
              const body = rawDenyBody as {
                feedback?: string;
                planSave?: { enabled: boolean; customPath?: string };
                draftGeneration?: number;
                answersOnly?: unknown;
              };
              draftGeneration = readDraftGenerationFromBody(body);
              feedback = body.feedback || feedback;
              answersOnly = body.answersOnly === true;

              // Capture plan save settings
              if (body.planSave !== undefined) {
                planSaveEnabled = body.planSave.enabled;
                planSaveCustomPath = body.planSave.customPath;
              }
            } catch {
              // Use default feedback
            }

            // Save annotations and final snapshot (if enabled)
            let savedPath: string | undefined;
            if (planSaveEnabled) {
              try {
                saveAnnotations(slug, feedback, planSaveCustomPath);
                savedPath = saveFinalSnapshot(slug, "denied", plan, feedback, planSaveCustomPath);
              } catch (error) {
                return planSaveFailed(error);
              }
            }

            archivePlanDecision("denied", feedback);

            deleteDraft(draftKey, draftGeneration);
            planDocumentDrafts?.settle(url.searchParams.get("client"));
            decisionSettled = true;
            settledAs = "denied";
            if (reusePort && boundPort) rememberDeniedPlanPort(project, historySlug, boundPort);
            resolveDecision({ approved: false, feedback, savedPath, ...(answersOnly ? { answersOnly: true } : {}) });
            return Response.json({ ok: true, savedPath });
          }

          // Favicon
          if (url.pathname === "/favicon.png" || url.pathname === "/favicon.ico") return handleFavicon(url.pathname);
          if (url.pathname === "/plannotator-themes.js" && req.method === "GET") return handleCustomThemesScript(url.searchParams);

          // API 404 guard: unknown /api/* routes should return JSON, not HTML
          if (url.pathname.startsWith("/api/")) {
            return handleApiNotFound(url.pathname);
          }

          // Serve the app for all other routes (SPA): the page or a packed asset
          return packedAppResponse(app, req, url.pathname, isRemote);
        },

        error(err) {
          console.error("[plannotator] Server error:", err);
          return new Response(
            `Internal Server Error: ${err instanceof Error ? err.message : String(err)}`,
            { status: 500, headers: { "Content-Type": "text/plain" } },
          );
        },
    })),
    reusePort ? takeDeniedPlanPort(project, historySlug) : undefined,
  );

  const port = server.port!;
  boundPort = port;
  const serverUrl = buildAdvertisedUrl(port);
  let stopPromise: Promise<void> | undefined;
  const stop = () => {
    if (stopPromise) return stopPromise;
    // Taken synchronously, before the port is released: a later server on the
    // same URL must not have its presentation dismissed by this stop.
    const presentation = takePresentation(serverUrl);
    stopPromise = (async () => {
      try {
        closeAllFileBrowserWatchers();
        aiRuntime?.dispose();
      } finally {
        try {
          await server.stop(true);
        } finally {
          await presentation?.dismiss();
        }
      }
    })();
    return stopPromise;
  };

  // Remote sessions serve the app page compressed (#1617); start the likely
  // encoding (gzip over plain http) now so the first load does not wait.
  if (isRemote) prewarmAppHtml(app.page(), likelyAppHtmlEncoding(false));

  // The cache warm must never gate the listening socket. Its async filesystem
  // walk yields between directories while requests remain serviceable.
  void warmFileListCache(process.cwd(), "code");

  // Notify caller that server is ready
  if (onReady) {
    try {
      await onReady(serverUrl, isRemote, port);
    } catch (error) {
      await stop();
      throw error;
    }
  }

  return {
    port,
    url: serverUrl,
    isRemote,
    waitForDecision: () => decisionPromise,
    ...(donePromise && { waitForDone: () => donePromise }),
    updatePlan: (next) => {
      if (mode === "archive" || decisionSettled || decisionClaims > 0) return null;
      if (samePlanText(next, plan)) return { revision: planRevision, version: versionInfo.version, unchanged: true };
      // A failed history write must leave both names attached to the plan still on screen.
      const nextSlug = generateSlug(next);
      const nextHistorySlug = resolveHistorySlug(project, nextSlug, { current: historySlug });
      const historyResult = saveToHistory(project, nextHistorySlug, next);
      slug = nextSlug;
      historySlug = nextHistorySlug;
      currentPlanPath = historyResult.path;
      previousPlan = historyResult.version > 1 ? getPlanVersion(project, historySlug, historyResult.version - 1) : null;
      versionInfo = { version: historyResult.version, totalVersions: getVersionCount(project, historySlug), project };
      plan = next;
      planFile = readPlanFile(planFilePath, plan);
      planRevision += 1;
      return { revision: planRevision, version: historyResult.version, unchanged: false };
    },
    stop,
    hostControl,
  };
}
