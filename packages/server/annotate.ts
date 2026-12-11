/**
 * Annotate Server
 *
 * Provides a server for annotating arbitrary files, URLs, and folders.
 * Follows the same patterns as the review server but serves
 * annotation-session content via /api/plan so the plan editor UI can
 * render it without separate app bundles.
 *
 * Environment variables:
 *   PLANNOTATOR_REMOTE - Set to "1"/"true" for remote, "0"/"false" for local
 *   PLANNOTATOR_PORT   - Fixed port or inclusive range (default: random locally, 19432 for remote)
 */

import { crossOriginRefusalBody, isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { likelyAppHtmlEncoding, prewarmAppHtml } from "@plannotator/shared/app-html";
import { openPackedApp, packedAppResponse } from "@plannotator/shared/packed-app";
import { isRemoteSession, getServerHostname, startBunServerOnAvailablePort, buildAdvertisedUrl, getLocalUrlHostname } from "./remote";
import { createRequestHostGuard } from "./request-host-guard";
import { withPlannotatorServerHeader } from "./plannotator-server-marker";
import { isSameOriginRequest, refuseCrossOriginWrite } from "./request-origin-guard";
import { getSourceRepoInfo } from "./repo";
import { createRefCardsWithLinear, refCardRouteResponse, refCardsTailnetAllowed, type RefRunner } from "./ref-cards";
import type { Origin } from "@plannotator/shared/agents";
import { handleAnnotateMedia, handleImage, handleStarAsk, handleUsageCount, handleLaunchSwitch, handleUpload, handleServerReady, handleApiNotFound, handleFavicon, handleCustomThemesScript, customThemesPage, handleReferenceSkills, handleReferenceSkillContent, handleSaveNotes, readDraftGenerationFromBody, readDraftGenerationFromUrl, missingDraftResponse } from "./shared-handlers";
import { launchSwitchService } from "@plannotator/shared/launch-switch";
import { handleDoc, handleDocExists, handleFileBrowserFiles, handleObsidianVaults, handleObsidianFiles, handleObsidianDoc, resolveAllowedDocPath, type FolderAnnotateHistory } from "./reference-handlers";
import { closeAllFileBrowserWatchers, handleFileBrowserFilesStream } from "./reference-watch";
import { getExtraMarkdownExtensions, isAnnotatableTextPath, MAX_ANNOTATABLE_FILE_BYTES, resolveUserPath, warmFileListCache } from "@plannotator/shared/resolve-file";
import { annotateDraftFilePath, annotateSessionHasRootlessDocuments, createAnnotateDraftSession } from "@plannotator/shared/annotate-draft";
import { isDocServeAllowed, isPathAllowed } from "@plannotator/shared/doc-resolve";
import { isSshTunnelRequest, isThisMachineRequest, notePeer } from "./this-machine";
import { isReferenceReadPath, referenceReadRefusal } from "@plannotator/shared/reference-reader";
import { getPlanVersion, getVersionCount, listVersions } from "@plannotator/shared/storage";
import { computeAnnotateHistory, deriveAnnotateHistorySlug, persistAnnotateSubmission, type AnnotateHistoryResult } from "@plannotator/shared/annotate-history";
import { ANNOTATE_LIVE_VERSION_PATH, annotateLiveVersionFilePath, saveAnnotateLiveVersion } from "@plannotator/shared/annotate-live-version";
import { annotateVscodeDiffFiles } from "@plannotator/shared/annotate-vscode-diff";
import { openEditorDiff } from "./ide";
import { htmlDiff } from "@plannotator/shared/html-diff";
import {
  disabledSourceSave,
  sourceSaveCrossOriginResponse,
  sourceSaveDecidedResponse,
  type SourceSaveRequest,
} from "@plannotator/shared/source-save";
import { getAnnotateReferenceRootPaths } from "@plannotator/shared/annotate-reference-roots-node";
import { getAnnotateFileFeedbackTemplate, getAnnotateMessageFeedbackTemplate } from "@plannotator/shared/prompts";
import {
	createSourceSaveCapability,
	createSourceSaveCapabilityFromText,
	readSourceFileSnapshot,
	resolveBundleSourceSavePaths,
	resolveBundleSourceSaveTarget,
	resolveFolderSourceFile,
	resolveFolderSourceFileForSave,
	saveSourceFileAtomic,
} from "@plannotator/shared/source-save-node";
import { createExternalAnnotationHandler } from "./external-annotations";
import {
  ANNOTATE_CLIENT_LEASE_GRACE_MS,
  ANNOTATE_CLIENT_LEASE_HEARTBEAT_MS,
  ANNOTATE_CLIENT_LEASE_STREAM_PATH,
  createAnnotateClientLeaseStreamSession,
  createAnnotateClientLeaseTracker,
  type AnnotateClientLeaseStreamSession,
} from "@plannotator/shared/annotate-client-lease";
import { createAnnotateDecisionSettler, isNothingToSendFeedbackBody } from "@plannotator/shared/annotate-decision";
import { agentSwitchConfigToSave, agentToolSaveFailed, cookieHostConfigWrite, saveConfig, saveFirstRunSeen, detectGitUser, getServerConfig, parseDisplayOptionsConfig, isAgentTerminalSide, loadConfig, resolveAIEnabled, resolveAnnotateHistory, resolveFeedbackHistory, resolveHtmlStartsInInteract, resolvePasteApiUrl, resolveShareBaseUrl, resolveSharingEnabled } from "./config";
import { getAutoUpdateAdvert, getUpdateAdvert, handleUpdateRoute } from "./auto-update";
import { appendFeedbackRecord, type FeedbackDecision, type FeedbackSurface } from "@plannotator/shared/feedback-archive";
import { isFaviconStyle, type FaviconStyle } from "@plannotator/shared/favicon";
import { existsSync } from "fs";
import { dirname, resolve as resolvePath } from "path";
import { htmlAssetFileState } from "@plannotator/shared/html-assets-node";
import { isWSL } from "./browser";
import { takePresentation } from "@plannotator/shared/presenter";
import type { ServerReadyOptions } from "./shared-handlers";
import { isNotionAvailable } from "./integrations";
import { handleOpenInApps, handleOpenIn } from "./open-in";
import { agentToolHostForServer, createAIRuntime } from "./ai-runtime";
import { handleHostControl, resolveHostControlToken, type HostControl } from "./host-control";
import { refuseTailnetPeer, sessionTailnetAudience, sessionTailnetGate } from "./session-tailnet";
import { countUnsentDraftComments, hostSessionClosedEvent } from "@plannotator/shared/host-control";
import { checkServerSession, createServerSessionNonce, serverSessionMismatchBody } from "@plannotator/shared/server-session";
import { isAIEndpointPath, isLongLivedAIEndpointPath, type AIEndpoints, type SessionBridge } from "@plannotator/ai";
import { createHtmlAssetRegistry, framedDocumentNotFound } from "./html-assets";
import { createBunAgentTerminalBridge, type AgentTerminalSocketData } from "./agent-terminal";
import { startLiveAppProxy, type LiveAppProxy } from "./live-proxy";
import {
  buildLiveAppUrl,
  buildLiveEditorOrigins,
  composeLiveBridgeJs,
  liveAppDraftIdentity,
} from "@plannotator/shared/live-proxy-core";
import { randomBytes } from "node:crypto";
import { isAgentTerminalWsRoute, supportsAnnotateAgentTerminalMode } from "@plannotator/shared/agent-terminal";
import { annotateDocumentRenderKind, isSecretEnvPath } from "@plannotator/shared/annotatable";
import {
  annotateBundleDocumentCounts,
  annotateBundleRoot,
  type AnnotateBundleFile,
} from "@plannotator/shared/annotate-bundle";
import { readFileSync } from "fs";

// Re-export utilities
export { isRemoteSession, getServerPort } from "./remote";
export { openBrowser } from "./browser";
/** handleServerReady for an annotate session: an external presenter is told `kind: "annotate"`. */
export function handleAnnotateServerReady(
  url: string,
  isRemote: boolean,
  port: number,
  options: ServerReadyOptions = {},
): Promise<void> {
  return handleServerReady(url, isRemote, port, { ...options, kind: "annotate" });
}

// --- Types ---

export interface AnnotateServerOptions {
  /** "Ask this session": the host bridge to the agent session that opened this annotation (see packages/ai/session-bridge.ts). */
  sessionBridge?: SessionBridge;
  /**
   * The token `/api/host/status` and `/api/host/close` accept (see
   * packages/shared/host-control.ts). Default: the pull-bridge token the host
   * launched the CLI with; off in remote mode either way.
   */
  hostControlToken?: string;
  /** Markdown content of the file to annotate. Empty when rendering raw HTML. */
  markdown: string;
  /** Original file path (for display purposes) */
  filePath: string;
  /** HTML content to serve for the UI */
  htmlContent: string;
  /** Origin identifier for UI customization */
  origin?: Origin;
  /** UI mode: "annotate" for files, "annotate-last" for last agent message,
   *  "annotate-folder" for folders, "annotate-app" for live local apps,
   *  "annotate-bundle" for several files reviewed as one (`bundleFiles`) */
  mode?: "annotate" | "annotate-last" | "annotate-folder" | "annotate-app" | "annotate-bundle";
  /**
   * `annotate-bundle`: the files, in the order they should be read (two or
   * more, absolute paths; resolveAnnotateBundleFiles builds this). The
   * session is folder-like but restricted to this explicit list: /api/plan
   * carries it as `bundle`, and `/api/doc` serves these files and what they
   * link to under the single-file rule (each file's own directory plus the
   * working directory). `filePath` should be the bundle root.
   */
  bundleFiles?: AnnotateBundleFile[];
  /**
   * Live local app annotation (mode "annotate-app"): the server starts a
   * loopback reverse proxy mirroring targetUrl and serves the composed
   * bridge body from it. The caller supplies the bridge sources (this
   * package deliberately does not import @plannotator/ui); the server owns
   * the per-session token. Refused outright in remote mode.
   */
  liveApp?: {
    targetUrl: string;
    bridgeScript: string;
    bridgeBootstrap: string;
    annotationCss: string;
  };
  /** Folder path when annotating a directory (used as projectRoot for file browser) */
  folderPath?: string;
  /**
   * Recent assistant messages for `annotate-last` mode (newest-first). When
   * provided with more than one entry, the editor renders a picker so users
   * can choose which message to annotate; index 0 is the default selection
   * and matches the legacy "last message" behavior.
   */
  recentMessages?: { messageId: string; text: string; timestamp?: string }[];
  /** Whether URL sharing is enabled (default: true) */
  sharingEnabled?: boolean;
  /** Custom base URL for share links */
  shareBaseUrl?: string;
  /** Base URL of the paste service API for short URL sharing */
  pasteApiUrl?: string;
  /** Source attribution: original URL or filename (e.g. "https://..." or "index.html") */
  sourceInfo?: string;
  /**
   * The caller's `--title` (#2289): the whole tab title, and the desktop
   * header's name, in place of the ones the page builds. Absent: unchanged.
   */
  title?: string;
  /** True when `markdown` was produced by Turndown/Jina (HTML or URL) —
   *  feedback line numbers won't match the original source. */
  sourceConverted?: boolean;
  /** Enable review-gate UX: adds an Approve button alongside Close/Send Annotations */
  gate?: boolean;
  /** Whether this transport can deliver feedback attached to an approval. */
  approvalNotesSupported?: boolean;
  /**
   * Whether this transport can safely resolve an abandoned gate automatically.
   * Only local direct structured annotate gates (`--gate --json`, not `--hook`,
   * not remote/shared) qualify — see supportsAnnotateClientLease in
   * apps/hook/server/annotate-output.ts. The server additionally forces this
   * off while `tailnetPublished` is set: `--tailscale` counts as local to the
   * CLI predicate, but the session is reached through the serve proxy, whose
   * disconnects would read as abandonment exactly like a remote tunnel's.
   */
  clientLeaseSupported?: boolean;
  /**
   * @internal Test-only timing overrides for the client-lease grace/heartbeat
   * period. Production always uses the real 30s/5s defaults; tests inject
   * short values so they don't have to sleep for the real grace period.
   */
  clientLeaseTestOverrides?: { graceMs?: number; heartbeatMs?: number };
  /** Raw HTML content for direct iframe rendering. */
  rawHtml?: string;
  /** Render HTML as-is in an iframe. */
  renderHtml?: boolean;
  /** Session-level force-markdown preference (`--markdown`). Exposed in /api/plan so the
   *  frontend appends `&convert=1` when navigating folder/linked HTML files. */
  convertHtml?: boolean;
  /** CWD where the optional annotate agent terminal should launch. Defaults to process.cwd(). */
  agentCwd?: string;
  /**
   * The session is loopback-bound but published across the user's tailnet
   * (--tailscale). Gates the agent terminal behind the same
   * PLANNOTATOR_AGENT_TERMINAL_REMOTE opt-in remote mode uses: the PTY token
   * is not an auth boundary against network peers (wsPath ships in the
   * /api/plan capability payload), so tailnet reachability implies terminal
   * reachability.
   */
  tailnetPublished?: boolean;
  /** Tests: run the hover cards' `gh` / `glab` through this instead of the real ones (ref-cards.ts). */
  refRunner?: RefRunner;
  /** Project name for keying per-file version history (powers the annotate version diff). */
  project?: string;
  /** Called when server starts with the URL, remote status, and port */
  onReady?: (url: string, isRemote: boolean, port: number) => void | Promise<void>;
}

export interface AnnotateServerResult {
  /** The port the server is running on */
  port: number;
  /** The live proxy port, when annotating a running app. */
  liveProxyPort?: number;
  /** The full URL to access the server */
  url: string;
  /** Whether running in remote mode */
  isRemote: boolean;
  /** Wait for user feedback submission */
  waitForDecision: () => Promise<{
    feedback: string;
    annotations: unknown[];
    exit?: boolean;
    approved?: boolean;
    selectedMessageId?: string;
    feedbackScope?: "message" | "messages";
    /** A Done with nothing to send (see isNothingToSendFeedbackBody): the
     *  feedback is still the legacy zero-state sentence. */
    nothingToSend?: boolean;
    /** An `exit` that keeps the draft: the host closed the session
     *  (`POST /api/host/close`, "agent"), or the gate's tab went away with no
     *  decision and the client lease expired ("tab"). */
    closedBy?: "agent" | "tab";
    /** With `closedBy`: the reviewer's unsent comments kept in the draft. */
    unsentAnnotations?: number;
  }>;
  /** Stop the server; resolves once an external presentation is dismissed. */
  stop: () => Promise<void>;
  /** Host-only status and close, called in-process by a host that runs this server itself. */
  hostControl: HostControl;
}

// --- Server Implementation ---

/**
 * Run shutdown disposal steps with per-step isolation, then close the
 * listener. One throwing step (agent-terminal teardown is historically
 * fragile, #1314) must never skip the steps after it — before this guard, a
 * throw mid-sequence orphaned the live proxy's listener and its upstream
 * WebSockets. Failures are reported through `log` (stderr by default) with
 * the step's name; `closeListener` runs unconditionally, even against a
 * pathological throw outside the steps.
 */
export function runGuardedShutdown(
  steps: ReadonlyArray<readonly [name: string, dispose: () => void]>,
  closeListener: () => void,
  log: (message: string, error: unknown) => void = (message, error) =>
    console.error(message, error),
): void {
  try {
    for (const [name, dispose] of steps) {
      try {
        dispose();
      } catch (error) {
        log(`[plannotator] annotate shutdown: ${name} disposal failed:`, error);
      }
    }
  } finally {
    closeListener();
  }
}

// Stable identity for a live app session's annotation draft — moved to the
// shared live-proxy core so the Pi mirror keys drafts identically; re-exported
// here for existing import sites.
export { liveAppDraftIdentity } from "@plannotator/shared/live-proxy-core";

/**
 * Start the Annotate server
 *
 * Handles:
 * - Remote detection and port configuration
 * - API routes (/api/plan with mode:"annotate", /api/feedback)
 * - Port conflict retries
 */
export async function startAnnotateServer(
  options: AnnotateServerOptions
): Promise<AnnotateServerResult> {
  const {
    markdown,
    filePath,
    htmlContent,
    origin,
    mode = "annotate",
    folderPath,
    recentMessages,
    sourceInfo,
    title,
    sourceConverted,
    sharingEnabled: requestedSharing = true,
    shareBaseUrl: requestedShareBaseUrl,
    pasteApiUrl: requestedPasteApiUrl,
    gate = false,
    approvalNotesSupported = false,
    clientLeaseTestOverrides,
    rawHtml,
    renderHtml = false,
    convertHtml = false,
    agentCwd,
    project,
    liveApp,
    onReady,
  } = options;
  // Managed settings win over what the caller passed (packages/shared/config.ts, "Managed settings").
  const sharingEnabled = resolveSharingEnabled(loadConfig(), process.env, requestedSharing);
  const shareBaseUrl = resolveShareBaseUrl(requestedShareBaseUrl);
  const pasteApiUrl = resolvePasteApiUrl(requestedPasteApiUrl);

  // Several files reviewed as one (`annotate-bundle`): the explicit, ordered
  // list, and the deepest directory containing them all (labels and the
  // `base` for /api/doc). Every other mode has no bundle.
  const bundleFiles = mode === "annotate-bundle" ? [...(options.bundleFiles ?? [])] : null;
  if (bundleFiles && bundleFiles.length < 2) {
    throw new Error("An annotate bundle needs at least two files");
  }
  const bundlePaths = bundleFiles ? bundleFiles.map((file) => file.path) : [];
  const bundleRoot = bundleFiles ? annotateBundleRoot(bundlePaths) : null;

  // Effective client-lease capability. A --tailscale session forces local
  // mode, so the CLI-side supportsAnnotateClientLease predicate reads it as
  // local — but every client reaches it through the tailscale serve proxy,
  // and a proxy/network disconnect longer than the grace period would
  // auto-dismiss a live review. Same rationale that keeps the capability off
  // for remote/shared sessions; this is the single decision point both the
  // /api/plan advert and the SSE endpoint below read.
  const clientLeaseSupported =
    (options.clientLeaseSupported ?? false) && options.tailnetPublished !== true;

  // Remote hard-off, defense in depth behind the CLI check: a live proxy
  // relays the user's authenticated dev app, so it must never coexist with a
  // beyond-loopback annotate bind. No override env var exists on purpose.
  // A --tailscale session forces local mode but is reachable across the
  // tailnet through the serve proxy, so it is exposure all the same (the
  // annotate agent terminal treats tailnet publication identically).
  if (liveApp && (isRemoteSession() || options.tailnetPublished === true)) {
    throw new Error(
      options.tailnetPublished === true && !isRemoteSession()
        ? "Live app annotation is unavailable in tailnet-published sessions"
        : "Live app annotation is unavailable in remote mode",
    );
  }

  const isRemote = isRemoteSession();
  // The localhost subdomain this session is advertised at (#2184), read once:
  // the one extra name the loopback Host checks accept. A live app session
  // stays on localhost (see serverUrl below), so it accepts none.
  const localHostname = liveApp ? null : getLocalUrlHostname();
  // Hover cards for issue, PR and MR links (ref-cards.ts): nothing runs until a card is asked for, and
  // never in remote mode. In a `--tailscale` session only this machine's tabs and the tailnet owner's get
  // them (`refCardsTailnetAllowed`): other devices must not drive the user's gh / glab.
  const refCards = createRefCardsWithLinear(options.refRunner);
  // The app page is served compressed only to sessions reachable from another
  // device: remote mode or --tailscale (#1617). Local sessions are unchanged.
  const compressAppHtml = isRemote || options.tailnetPublished === true;
  const app = openPackedApp(htmlContent, { page: (html) => customThemesPage(html) });
  // Save to Notion uses the server's NOTION_TOKEN: never for a session another device can open.
  const notionAvailable = isNotionAvailable(isRemote || options.tailnetPublished === true);
  const wslFlag = await isWSL();
  const gitUser = detectGitUser();

  // Diagram sources (.mmd/.mermaid/.dot/.gv) and AsciiDoc (.adoc) render
  // through their own engine rather than the markdown pipeline: the document
  // body stays the raw file text and /api/plan names the engine in `renderAs`. Session-level and
  // path-only (see annotateDocumentRenderKind), so raw-HTML, converted, URL,
  // folder, message and live-app sessions are untouched.
  const documentRenderKind = annotateDocumentRenderKind({
    filePath,
    mode,
    renderHtml,
    sourceConverted,
  });

  // Per-file version history → powers the native version diff in annotate mode.
  // Unlike the plan flow (slug = first-heading + date), annotate keys history by
  // file path so re-opening the same file groups its versions across edits even
  // when headings change. Diff content is the markdown, or the raw HTML source
  // when rendering HTML. Only single local files (not URLs/folders/messages).
  const annotateProjectName = project ?? "_unknown";
  // A `.env` file the person named (isSecretEnvPath) keeps nothing in the data
  // dir: no version copy, no submit record, no feedback archive entry.
  const annotateHistoryEnabled = resolveAnnotateHistory(loadConfig()) && !(mode === "annotate" && isSecretEnvPath(filePath));
  // Single local file sessions are the only ones this eager gate covers.
  // URL, agent-message, and live-app sessions never write session content to
  // the data dir. Folder sessions do participate in per-file version history,
  // but lazily through /api/doc (see computeFolderAnnotateHistory below), not
  // here. The durable submit records stay single-local-file only. The
  // mode === "annotate" check is deliberate and explicit: "annotate-app"
  // (whose filePath is URL-shaped anyway) must never become history-eligible
  // by accident.
  const singleFileLocalAnnotate = mode === "annotate" && !/^https?:\/\//i.test(filePath);
  let annotateHistory: AnnotateHistoryResult | null = null;
  {
    const historyContent = renderHtml && rawHtml ? rawHtml : markdown;
    const eligible =
      singleFileLocalAnnotate &&
      historyContent.length > 0 &&
      annotateHistoryEnabled;
    // History is an enhancement, never a gate: a read-only/full data dir
    // must degrade to v0.22.0's stateless annotate (no version diff), not
    // fail the whole session before the UI ever opens. (computeAnnotateHistory
    // never throws — it logs and returns null on any storage error.)
    if (eligible) {
      annotateHistory = computeAnnotateHistory(annotateProjectName, resolvePath(filePath), historyContent);
    }
  }

  // Folder annotate: the same per-file version history, but run lazily the
  // first time a folder file is opened via /api/doc (not eagerly for every
  // file in the folder) and memoized per resolved absolute path for the life
  // of this server — reopening the same file in this session never re-snapshots.
  // The memo drops `diffCurrent` (it always equals the request's own content
  // and the client never reads it off /api/doc) — only slug/previousPlan/
  // versionInfo are retained.
  const folderAnnotateHistoryCache = new Map<string, FolderAnnotateHistory | null>();
  function computeFolderAnnotateHistory(resolvedFilePath: string, content: string): FolderAnnotateHistory | null {
    const cached = folderAnnotateHistoryCache.get(resolvedFilePath);
    if (cached !== undefined) return cached;
    const full = computeAnnotateHistory(annotateProjectName, resolvedFilePath, content);
    const result: FolderAnnotateHistory | null = full
      ? { slug: full.slug, previousPlan: full.previousPlan, versionInfo: full.versionInfo }
      : null;
    folderAnnotateHistoryCache.set(resolvedFilePath, result);
    return result;
  }
  // A bundle saves each file's version history when the review opens (the
  // same per-file pipeline and memo folder sessions run on first view), so a
  // file the reviewer never opens still gets its version. Text files only,
  // as in folder sessions: raw HTML and converted HTML keep no history here.
  if (bundleFiles && annotateHistoryEnabled) {
    for (const file of bundleFiles) {
      if (file.renderAs === "html" || !isAnnotatableTextPath(file.path)) continue;
      try {
        computeFolderAnnotateHistory(file.path, readFileSync(file.path, "utf-8"));
      } catch {
        // Unreadable now: /api/doc reports the problem when it is opened.
      }
    }
  }
  // Draft identity. Content-derived for the modes that HAVE content, and
  // path-derived for the modes that do not.
  //
  // A live app session has no document body at all: annotate-app resolves
  // `markdown` to "" by construction, because the page lives behind the
  // proxy rather than in a string the server holds. Hashing that empty body
  // gave EVERY live session on the machine the one hash of "", so two
  // sessions against different dev servers shared a single draft slot and
  // deterministically overwrote each other's in-progress annotations. The
  // session's target is its identity here, exactly as the folder path is the
  // folder session's identity.
  const draftSource =
    mode === "annotate-app" && liveApp
      ? `annotate-app\0${liveAppDraftIdentity(liveApp.targetUrl)}`
      : mode === "annotate-folder" && folderPath
        ? `folder:${resolvePath(folderPath)}`
        : bundleFiles
          // A bundle is its ordered list: the same files in the same order
          // reopen the same session draft (bundle-level notes), and each
          // file's comments also follow the file through its path copy.
          ? `bundle:\0${bundlePaths.join("\0")}`
          : renderHtml && rawHtml ? rawHtml : markdown;
  // Drafts follow the file as well as its text (annotate-draft.ts): a single
  // local file is also saved under its path, and the documents a local-file
  // or folder session holds comments on are each saved under their own path,
  // so the comments come back after an agent edits the file and the review
  // is reopened, and are listed in an index so a reload offers them all
  // (#1545). URL, live-app and agent-message sessions have no file path.
  // Drafts are crash recovery, not history, so PLANNOTATOR_ANNOTATE_HISTORY
  // does not govern them (it never governed the content-keyed draft either).
  const draftFilePath = annotateDraftFilePath({ mode, filePath });
  // A URL or the last message has no file of its own, but its linked
  // documents do: they get per-document copies too, as in plan review.
  const rootlessDocuments = annotateSessionHasRootlessDocuments({ mode, filePath });
  const annotateDrafts = createAnnotateDraftSession({
    draftSource,
    filePath: draftFilePath,
    documents:
      draftFilePath !== null || (mode === "annotate-folder" && folderPath) || bundleFiles || rootlessDocuments
        ? {
            isAllowed: (path, anyPath) => isDocServeAllowed(path, null, getReferenceRootPaths(), anyPath),
          }
        : null,
  });

  // Durable submit records (#678): the caller consuming waitForDecision() may
  // be gone (agent-side timeout) by the time the reviewer clicks submit —
  // settling the promise then deleting the draft would leave the submitted
  // feedback existing nowhere. persistAnnotateSubmission writes the record to
  // {DATA_DIR}/history/{project}/{slug}/submissions/{timestamp}.md (next to
  // the file's annotate version history) BEFORE the draft delete.
  //
  // annotateHistory opt-out policy: PLANNOTATOR_ANNOTATE_HISTORY=0 means "do
  // not write annotated content to the data dir", and submitted feedback
  // quotes that content, so the record is skipped and the legacy submit
  // behavior (draft deleted) is preserved unchanged. A missing/timed-out
  // consumer is not detectable in-process (the server cannot know its caller
  // stopped reading), so there is no narrower condition to key off.
  //
  // Scope: identical to the version-history gate above — single local files
  // only. annotate-last / URL / folder sessions never wrote submit
  // records and still do not: their submissions quote agent messages or
  // fetched pages, which this record was never meant to persist. (Folder
  // sessions do write lazy per-file version history via /api/doc; that is
  // a separate, documented pipeline with its own gate.)
  //
  // Returns whether the draft delete may proceed: true when the record was
  // written, when there was no user content to lose, or when the session
  // does not persist; false only when a durable write was expected and
  // failed — the draft then stays behind as the recovery copy.
  // --- Durable feedback archive --------------------------------------------
  //
  // Unlike the legacy #678 record above, the archive covers EVERY annotate
  // session type (single file, folder, URL, live app, agent message): it
  // stores what the reviewer submitted, not a copy of the annotated document.
  // That is a deliberate, release-noted behavior change — with defaults, URL /
  // annotate-last / live-app / folder submissions now leave a durable record
  // for the first time.
  //
  // Both gates apply. PLANNOTATOR_ANNOTATE_HISTORY=0 still means "no annotate
  // content in the data dir at all", and submitted feedback quotes that
  // content, so it suppresses archive records for every annotate surface and
  // the documented fully-stateless annotate session stays verbatim true.
  const annotateFeedbackSurface: FeedbackSurface =
    mode === "annotate-app"
      ? "annotate-app"
      : mode === "annotate-last"
        ? "annotate-last"
        : mode === "annotate-folder"
          ? "annotate-folder"
          : bundleFiles
            ? "annotate-bundle"
            : singleFileLocalAnnotate
            ? "annotate"
            : "annotate-url";

  const archiveAnnotateDecision = (
    feedbackText: string,
    annotationList: unknown[],
    decision: FeedbackDecision,
  ): boolean => {
    if (!resolveFeedbackHistory(loadConfig())) return true;
    if (!annotateHistoryEnabled) return true;
    const isUrlTarget = /^https?:\/\//i.test(filePath);
    return (
      appendFeedbackRecord({
        project: annotateProjectName,
        origin,
        surface: annotateFeedbackSurface,
        decision,
        target:
          mode === "annotate-app" && liveApp
            ? { url: liveApp.targetUrl }
            : bundleFiles
              ? { documents: annotateBundleDocumentCounts(bundlePaths, annotationList) }
              : isUrlTarget
              ? { url: filePath }
              : mode === "annotate-last"
                ? { filePath }
                : { filePath: resolvePath(filePath) },
        feedback: feedbackText,
        annotations: annotationList,
      }) !== null
    );
  };

  const persistSubmittedDecision = (
    feedback: unknown,
    annotations: unknown,
    approved: boolean,
  ): boolean => {
    // Defensive: /api/feedback does not type-validate its body (unlike
    // /api/approve), and a malformed value must degrade to the legacy
    // behavior (settle + delete draft + 200), never throw into a 500.
    const feedbackText = typeof feedback === "string" ? feedback : "";
    const annotationList = Array.isArray(annotations) ? annotations : [];
    const hasContent = feedbackText.trim().length > 0 || annotationList.length > 0;
    const archived = archiveAnnotateDecision(
      feedbackText,
      annotationList,
      approved ? (hasContent ? "approved-with-notes" : "approved") : "feedback",
    );
    // Legacy #678 record: unchanged scope (single local files with content).
    let legacyDurable = true;
    if (hasContent && annotateHistoryEnabled && singleFileLocalAnnotate) {
      legacyDurable =
        persistAnnotateSubmission({
          project: annotateProjectName,
          sessionPath: resolvePath(filePath),
          feedback: feedbackText,
          annotations: annotationList,
          approved,
        }) !== null;
    }
    // A failed write only holds the draft back when there was content to lose.
    return legacyDurable && (archived || !hasContent);
  };
  const externalAnnotations = createExternalAnnotationHandler("plan");
  // Set once bound: "Ask this session" answers only a loopback Host with this port.
  let boundPort: number | undefined;
  const aiRuntime = resolveAIEnabled() ? await createAIRuntime({ sessionBridge: options.sessionBridge, getServerPort: () => boundPort, localHostname, ...(options.tailnetPublished === true ? { tailnet: sessionTailnetGate } : {}) }) : null;
  const htmlAssets = createHtmlAssetRegistry({
    folderPath: mode === "annotate-folder" ? folderPath : undefined,
    // An HTML document opened outside the roots (#2291) gets a narrow asset root.
    isInsideRoots: (htmlFilePath) => isPathAllowed(htmlFilePath, getReferenceRootPaths()),
    isThisMachine: isThisMachineRequest,
  });
  const agentTerminal = await createBunAgentTerminalBridge({
    enabled: supportsAnnotateAgentTerminalMode(mode),
    cwd: agentCwd ?? process.cwd(),
    tailnetPublished: options.tailnetPublished === true,
  });

  // The fallback is silent to the reviewer, so the reason is logged once per
  // process: a genuine bug in the read must not hide behind the snapshot.
  let rootHtmlUnreadableWarned = false;
  const warnRootHtmlUnreadable = (path: string, err: unknown) => {
    if (rootHtmlUnreadableWarned) return;
    rootHtmlUnreadableWarned = true;
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[plannotator] could not read the HTML root ${path}; serving the startup snapshot instead: ${message}`);
  };

  // A local rendered-HTML root is served from its CURRENT bytes, not the
  // startup snapshot: the reviewer can Refresh in-app or reload the tab after
  // an agent edits the file, and both /api/plan and /api/share-html must then
  // describe the page the annotations were placed on. The snapshot is only
  // the fallback when the file is gone or has grown past the annotate cap.
  const rootHtmlSourcePath =
    renderHtml && rawHtml && !/^https?:\/\//i.test(filePath) ? resolvePath(filePath) : null;
  type RootHtmlRead =
    | { kind: "current"; html: string }
    | { kind: "snapshot"; reason: "missing" | "too-large" | "unreadable" };
  async function readRootHtml(): Promise<RootHtmlRead | null> {
    if (!rootHtmlSourcePath) return null;
    // A present-but-unreadable root (permissions revoked, the path replaced
    // by a directory) is the same fallback as a missing one: the startup
    // snapshot, with its version diff. The read must never throw out of a
    // request handler, which would turn a tab reload into a 500.
    try {
      const file = Bun.file(rootHtmlSourcePath);
      if (!(await file.exists())) return { kind: "snapshot", reason: "missing" };
      if (file.size > MAX_ANNOTATABLE_FILE_BYTES) return { kind: "snapshot", reason: "too-large" };
      return { kind: "current", html: await file.text() };
    } catch (err) {
      warnRootHtmlUnreadable(rootHtmlSourcePath, err);
      return { kind: "snapshot", reason: "unreadable" };
    }
  }

  // The in-app Refresh re-reads the root through /api/doc. For the ROOT
  // document only (linked docs are unchanged), the response also carries the
  // version-diff fields /api/plan serves, recomputed against the bytes just
  // read, so a refresh keeps the "Show changes" toggle exactly like a reload.
  const rootHistory = annotateHistory;
  const rootHtmlVersionDiff =
    rootHtmlSourcePath && rootHistory
      ? {
          path: rootHtmlSourcePath,
          compute: (currentHtml: string) => ({
            previousPlan: rootHistory.previousPlan,
            versionInfo: rootHistory.versionInfo,
            ...(rootHistory.previousPlan
              ? { diffHtml: htmlAssets.rewriteHtml(htmlDiff(rootHistory.previousPlan, currentHtml), filePath) }
              : {}),
          }),
        }
      : undefined;

  /** `thisMachine`: the reader may share an HTML document from anywhere, as /api/doc serves it (#2291). */
  async function loadShareHtml(pathParam: string | null, thisMachine: boolean): Promise<Response> {
    if (/^https?:\/\//i.test(filePath)) {
      return Response.json({ error: "Raw HTML sharing is unavailable for URL annotations" }, { status: 400 });
    }

    const sourcePath = resolvePath(filePath);
    const requestedPath = pathParam ? resolvePath(pathParam) : sourcePath;
    if (!/\.html?$/i.test(requestedPath)) {
      return Response.json({ error: "Share HTML is only available for HTML documents" }, { status: 400 });
    }
    const isRoot = rootHtmlSourcePath !== null && requestedPath === rootHtmlSourcePath;
    // The same gate as /api/doc: the reference roots for a reader off this
    // machine, a document anywhere for a page on it, the real file's type.
    if (!isRoot && !isDocServeAllowed(requestedPath, null, getReferenceRootPaths(), thisMachine)) {
      return Response.json({ error: "Access denied" }, { status: 403 });
    }

    try {
      let html: string;
      if (isRoot) {
        const read = await readRootHtml();
        if (read?.kind === "snapshot" && read.reason === "too-large") {
          return Response.json({ error: "File too large to share (max 2MB)" }, { status: 413 });
        }
        html = read?.kind === "current" ? read.html : rawHtml!;
      } else {
        const state = htmlAssetFileState(requestedPath, MAX_ANNOTATABLE_FILE_BYTES);
        if (state === "missing") return Response.json({ error: "File not found" }, { status: 404 });
        if (state === "not-file") return Response.json({ error: "Not a regular file" }, { status: 403 });
        if (state === "too-large") return Response.json({ error: "File too large to share (max 2MB)" }, { status: 413 });
        html = await Bun.file(requestedPath).text();
      }
      return Response.json({ shareHtml: htmlAssets.inlineHtml(html, requestedPath) });
    } catch {
      return Response.json({ error: "Failed to prepare share HTML" }, { status: 500 });
    }
  }

  const singleFileSourceSaveEligible = mode === "annotate" && !sourceConverted && !(renderHtml && rawHtml) && !/^https?:\/\//i.test(filePath);
  const initialSingleFileSourceSave = singleFileSourceSaveEligible
    ? createSourceSaveCapability("single-file", filePath)
    : null;
  const initialSingleFileSourcePath = singleFileSourceSaveEligible
    ? initialSingleFileSourceSave?.enabled
      ? initialSingleFileSourceSave.path
      : resolveUserPath(filePath)
    : null;
  // The file a live version save (#2037) reads and keys history by: the same
  // resolved path the open-time save used, so both land in one history.
  const liveVersionFilePath = annotateLiveVersionFilePath({
    sourceSaveEligible: singleFileSourceSaveEligible && singleFileLocalAnnotate,
    resolvedFilePath: resolvePath(filePath),
    realFilePath: initialSingleFileSourcePath,
  });
  // A review of several files: Edit Mode may write exactly the bundle's own
  // files (real paths, captured now, as a single-file session captures its
  // one file), never a document they link to.
  const bundleSourceSavePaths = bundleFiles ? resolveBundleSourceSavePaths(bundlePaths) : null;
  const openedSourceFilePaths = new Set<string>();
  if (initialSingleFileSourcePath) openedSourceFilePaths.add(initialSingleFileSourcePath);
  const servedMediaDocuments = new Set<string>();
  if (initialSingleFileSourcePath) servedMediaDocuments.add(initialSingleFileSourcePath);
  const getPrimarySource = () => {
    if (mode === "annotate-last") {
      return { plan: markdown, sourceSave: disabledSourceSave("message-mode") };
    }
    if (mode === "annotate-folder" || bundleFiles) {
      return { plan: markdown, sourceSave: disabledSourceSave("folder-mode") };
    }
    if (renderHtml && rawHtml) {
      return { plan: markdown, sourceSave: disabledSourceSave("html-render") };
    }
    if (sourceConverted) {
      return { plan: markdown, sourceSave: disabledSourceSave("converted-source") };
    }
    if (/^https?:\/\//i.test(filePath)) {
      return { plan: markdown, sourceSave: disabledSourceSave("not-local-file") };
    }

    const sourceSave = createSourceSaveCapability("single-file", initialSingleFileSourcePath ?? filePath);
    if (!sourceSave.enabled) {
      if (sourceSave.reason === "missing-file" && initialSingleFileSourcePath) {
        const missingSourceSave = createSourceSaveCapabilityFromText("single-file", initialSingleFileSourcePath, markdown);
        if (missingSourceSave.enabled) {
          return { plan: markdown, sourceSave: missingSourceSave };
        }
      }
      return { plan: markdown, sourceSave };
    }

    try {
      const snapshot = readSourceFileSnapshot(sourceSave.path);
      return {
        plan: snapshot.text,
        sourceSave: {
          ...sourceSave,
          hash: snapshot.hash,
          mtimeMs: snapshot.mtimeMs,
          size: snapshot.size,
          eol: snapshot.eol,
        },
      };
    } catch {
      return { plan: markdown, sourceSave: disabledSourceSave("unreadable-file") };
    }
  };

  const getReferenceRootPaths = () => getAnnotateReferenceRootPaths({
    mode,
    filePath,
    folderPath,
    initialSingleFileSourcePath,
    bundlePaths,
  });

  // Repo identity follows the annotated source when it is on disk and in a repo.
  // A source outside any repo and rootless sessions (URLs, agent messages, live
  // apps) keep the launch directory.
  const repoInfoCwd =
    mode === "annotate-folder" && folderPath
      ? folderPath
      : bundleRoot ?? (draftFilePath ? dirname(draftFilePath) : undefined);
  const repoInfo = await getSourceRepoInfo(repoInfoCwd);

  // Decision promise
  let resolveDecision: (result: {
    feedback: string;
    annotations: unknown[];
    exit?: boolean;
    approved?: boolean;
    selectedMessageId?: string;
    feedbackScope?: "message" | "messages";
    /** A Done with nothing to send (see isNothingToSendFeedbackBody): the
     *  feedback is still the legacy zero-state sentence. */
    nothingToSend?: boolean;
    /** An `exit` that keeps the draft: the host closed the session
     *  (`POST /api/host/close`, "agent"), or the gate's tab went away with no
     *  decision and the client lease expired ("tab"). */
    closedBy?: "agent" | "tab";
    /** With `closedBy`: the reviewer's unsent comments kept in the draft. */
    unsentAnnotations?: number;
  }) => void;
  const decisionPromise = new Promise<{
    feedback: string;
    annotations: unknown[];
    exit?: boolean;
    approved?: boolean;
    selectedMessageId?: string;
    feedbackScope?: "message" | "messages";
    /** A Done with nothing to send (see isNothingToSendFeedbackBody): the
     *  feedback is still the legacy zero-state sentence. */
    nothingToSend?: boolean;
    /** An `exit` that keeps the draft: the host closed the session
     *  (`POST /api/host/close`, "agent"), or the gate's tab went away with no
     *  decision and the client lease expired ("tab"). */
    closedBy?: "agent" | "tab";
    /** With `closedBy`: the reviewer's unsent comments kept in the draft. */
    unsentAnnotations?: number;
  }>((resolve) => {
    resolveDecision = resolve;
  });

  // Every decision producer goes through this: connected tabs and the client
  // lease below race, and a producer that loses must not delete the reviewer's
  // draft or report success for an outcome the caller never received.
  const decision = createAnnotateDecisionSettler(resolveDecision!);
  // Stale-tab guard (packages/core/server-session.ts): advertised on
  // /api/plan and echoed by every decision; a different nonce is refused with
  // 409 session_mismatch before anything settles. Missing is accepted.
  const serverSession = createServerSessionNonce();
  const sessionMismatch = () => Response.json(serverSessionMismatchBody(), { status: 409 });
  const alreadyDecided = () =>
    Response.json({ error: "This review session has already been decided.", code: "already_decided" }, { status: 409 });

  // Last-client abandonment lease: once the tab's client-lease stream
  // disconnects (as reported by the transport) and stays disconnected for the
  // grace period with no reconnect, the decision resolves as dismissed
  // instead of hanging the CLI/hook caller forever. Only meaningful once at
  // least one client connects. Grace timing is bounded only for clean
  // disconnects; abrupt/half-open connection loss is detected on a
  // best-effort basis by the transport (e.g. a failing heartbeat write) and
  // can take longer than graceMs to be noticed at all — see
  // packages/shared/annotate-client-lease.ts.
  const clientLeaseGraceMs = clientLeaseTestOverrides?.graceMs ?? ANNOTATE_CLIENT_LEASE_GRACE_MS;
  const clientLeaseHeartbeatMs = clientLeaseTestOverrides?.heartbeatMs ?? ANNOTATE_CLIENT_LEASE_HEARTBEAT_MS;
  // The expiry is marked closedBy "tab" so the agent can tell an accidental
  // close (nothing decided, draft kept) from the reviewer's Close.
  const clientLease = createAnnotateClientLeaseTracker(
    () => decision.settle({ feedback: "", annotations: [], exit: true, closedBy: "tab" }),
    { graceMs: clientLeaseGraceMs },
  );

  // Host-only session control (packages/shared/host-control.ts): the agent
  // that opened this session can ask what it holds and close it. Closing is
  // the reviewer's Close, marked closedBy "agent", WITHOUT deleting the draft
  // or archiving a decision the reviewer never made.
  const hostControlToken = resolveHostControlToken(options.hostControlToken);
  const hostDocuments = (): string[] =>
    mode === "annotate-last"
      ? []
      : mode === "annotate-folder" && folderPath
        ? [folderPath]
        : bundleFiles
          ? [...bundlePaths]
          : mode === "annotate-app" && liveApp
          ? [liveApp.targetUrl]
          : filePath ? [filePath] : [];
  const hostControl: HostControl = {
    status: () => ({
      kind: mode === "annotate-last" ? "annotate-last" : "annotate",
      documents: hostDocuments(),
      unsentAnnotations: annotateDrafts.countUnsent(countUnsentDraftComments),
      decided: decision.isSettled(),
    }),
    close: () => {
      const unsentAnnotations = annotateDrafts.countUnsent(countUnsentDraftComments);
      if (!decision.settle({ feedback: "", annotations: [], exit: true, closedBy: "agent", unsentAnnotations })) {
        return { closed: false, reason: "decided" };
      }
      // Nothing is deleted, and a save still in flight from the tab lands:
      // the draft, its path copy and the document copies are all kept.
      annotateDrafts.closeKeepingDraft();
      clientLease.cancel();
      externalAnnotations.broadcast(hostSessionClosedEvent(unsentAnnotations));
      return { closed: true, unsentAnnotations };
    },
  };

  // Live app session state, populated after the annotate port is known (the
  // editor origins carry the port) and before onReady advertises the URL.
  let liveProxy: LiveAppProxy | null = null;
  let liveSessionToken = "";
  let liveAppUrl = "";

  const requestHostGuard = createRequestHostGuard();
  // The launch switch's reader (packages/shared/launch-switch.ts): in the background, never awaited.
  launchSwitchService().start();
  const server = await startBunServerOnAvailablePort((port) =>
    Bun.serve<AgentTerminalSocketData>(withPlannotatorServerHeader({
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

          if (agentTerminal.matches(url.pathname)) {
            if (agentTerminal.capability.enabled && agentTerminal.upgrade(req, server)) {
              return;
            }
            return new Response("Agent terminal is unavailable", { status: 404 });
          }
          if (isAgentTerminalWsRoute(url.pathname)) {
            return new Response("Agent terminal is unavailable", { status: 404 });
          }

          // API: Get plan content (reuse /api/plan so the plan editor UI works)
          if (url.pathname === "/api/plan" && req.method === "GET" && mode === "annotate-app" && liveApp) {
            // Live app session: no rawHtml, no renderAs, no version fields,
            // sharing off. The client frames appUrl (the loopback proxy) and
            // authenticates the bridge with liveToken.
            return Response.json({
              plan: "",
              origin,
              mode,
              filePath,
              sourceInfo: sourceInfo ?? liveApp.targetUrl,
              ...(title ? { title } : {}),
              appUrl: liveAppUrl,
              targetUrl: liveApp.targetUrl,
              liveToken: liveSessionToken,
              serverSession,
              gate,
              approvalNotesSupported,
              clientLease: clientLeaseSupported
                ? { enabled: true as const, reconnectGraceMs: clientLeaseGraceMs }
                : { enabled: false as const },
              sharingEnabled: false,
              convertHtml: false,
              repoInfo,
              projectRoot: process.cwd(),
              isWSL: wslFlag,
              serverConfig: getServerConfig(gitUser, agentToolHostForServer(options.sessionBridge), { cookieHost: !isRemote && options.tailnetPublished !== true }),
              ...getAutoUpdateAdvert(),
              ...getUpdateAdvert(origin, { exposed: isRemote || options.tailnetPublished === true }),
              agentTerminal: agentTerminal.capabilityFor(req),
              feedbackTemplates: {
                fileFeedback: getAnnotateFileFeedbackTemplate(origin),
                messageFeedback: getAnnotateMessageFeedbackTemplate(origin),
              },
            });
          }

          if (url.pathname === "/api/plan" && req.method === "GET") {
            // Local rendered-HTML roots serve their current bytes (see
            // readRootHtml); every other session serves what it started with.
            const rootRead = await readRootHtml();
            const servedHtml = rootRead?.kind === "current" ? rootRead.html : rawHtml;
            // The version-diff fields describe the SAVED baseline: previousPlan
            // and versionInfo name the version history saved at startup, which
            // stays the correct "previous version" however often the file is
            // edited afterwards. When the served bytes differ from the startup
            // snapshot the diff is RECOMPUTED against them (htmlDiff is pure,
            // and a GET never writes history), so a tab reload after an agent
            // edit keeps the "Show changes" toggle instead of losing it for
            // the rest of the session. The in-app Refresh reads the same
            // fields off /api/doc (rootHtmlVersionDiff), so refresh and
            // reload converge on the same state.
            const servedIsSnapshot = servedHtml === rawHtml;
            const displayRawHtml = renderHtml && servedHtml ? htmlAssets.rewriteHtml(servedHtml, filePath) : undefined;
            // For HTML, render the version diff as the real page with inline
            // <ins>/<del> highlights (tag-aware htmlDiff), asset-rewritten the
            // same way as the live page so it renders identically.
            const diffHtml =
              renderHtml && servedHtml && annotateHistory?.previousPlan
                ? htmlAssets.rewriteHtml(htmlDiff(annotateHistory.previousPlan, servedHtml), filePath)
                : undefined;
            const primarySource = getPrimarySource();
            return Response.json({
              plan: primarySource.plan,
              origin,
              mode,
              filePath,
              sourceInfo,
              ...(title ? { title } : {}),
              sourceConverted: sourceConverted ?? false,
              sourceSave: primarySource.sourceSave,
              serverSession,
              gate,
              approvalNotesSupported,
              clientLease: clientLeaseSupported
                ? { enabled: true as const, reconnectGraceMs: clientLeaseGraceMs }
                : { enabled: false as const },
              renderAs: displayRawHtml ? 'html' as const : documentRenderKind ?? ('markdown' as const),
              ...(displayRawHtml ? { rawHtml: displayRawHtml } : {}),
              ...(diffHtml ? { diffHtml } : {}),
              convertHtml,
              ...(annotateHistory
                ? {
                    previousPlan: annotateHistory.previousPlan,
                    versionInfo: annotateHistory.versionInfo,
                    diffCurrent: servedIsSnapshot || !servedHtml ? annotateHistory.diffCurrent : servedHtml,
                  }
                : {}),
              // The editor may save a disk change as a version (#2037); absent
              // when history is off or the file is not Markdown/text.
              ...(liveVersionFilePath && annotateHistoryEnabled ? { liveVersions: true } : {}),
              sharingEnabled,
              shareBaseUrl,
              pasteApiUrl,
              repoInfo,
              projectRoot: folderPath || bundleRoot || process.cwd(),
              // The bundle's files in review order (annotate-bundle only).
              ...(bundleFiles ? { bundle: bundleFiles } : {}),
              isWSL: wslFlag,
              ...(notionAvailable ? { notion: true } : {}),
              // Extra extensions the user registered as markdown (#1307).
              // The renderer needs them to linkify relative/wiki links to
              // sibling docs the same way it linkifies .md ones.
              markdownExtensions: getExtraMarkdownExtensions(),
              // Per-document draft copies (/api/draft/document): absent means
              // the client keeps every comment in the session draft only.
              ...(annotateDrafts.documentsEnabled ? { documentDrafts: true } : {}),
              serverConfig: getServerConfig(gitUser, agentToolHostForServer(options.sessionBridge), { cookieHost: !isRemote && options.tailnetPublished !== true }),
              ...getAutoUpdateAdvert(),
              ...getUpdateAdvert(origin, { exposed: isRemote || options.tailnetPublished === true }),
              agentTerminal: agentTerminal.capabilityFor(req),
              ...(recentMessages ? { recentMessages } : {}),
              // Resolved copy-wrapper templates (config-aware, placeholders
              // intact) so clipboard Copy matches what Send Feedback produces
              // instead of the plan-deny wrap (#1107). Resolved per request so
              // config edits mid-session behave like Send Feedback (which
              // resolves at submit time).
              feedbackTemplates: {
                fileFeedback: getAnnotateFileFeedbackTemplate(origin),
                messageFeedback: getAnnotateMessageFeedbackTemplate(origin),
              },
            });
          }

          // API: fetch a specific version of the annotated file (version diff base picker)
          //
          // Folder sessions pass `?path=` (optionally `&base=`) to identify which
          // file's history to read, resolved and containment-checked exactly like
          // /api/doc; the slug is always derived server-side from that resolved
          // path — a client-supplied slug is never accepted, since getHistoryDir
          // joins it into a filesystem path unsanitized. Without `path`, behavior
          // is unchanged: the single session's own history is used.
          if (url.pathname === "/api/plan/version" && req.method === "GET") {
            // Reads a stored copy of any document /api/doc serves, so the same site rule.
            if (!isSameOriginRequest(req)) return Response.json(crossOriginRefusalBody(), { status: 403 });
            const pathParam = url.searchParams.get("path");
            let slug: string;
            if (pathParam !== null) {
              const resolved = resolveAllowedDocPath(pathParam, url.searchParams.get("base"), {
                rootPaths: getReferenceRootPaths(),
                anyPath: isThisMachineRequest(req),
              });
              if (resolved.kind === "denied") {
                return Response.json({ error: "Access denied: path is outside project root" }, { status: 403 });
              }
              slug = deriveAnnotateHistorySlug(resolved.path);
              if (getVersionCount(annotateProjectName, slug) === 0) {
                return Response.json({ error: "No version history" }, { status: 404 });
              }
            } else {
              if (!annotateHistory) {
                return Response.json({ error: "No version history" }, { status: 404 });
              }
              slug = annotateHistory.slug;
            }
            const vParam = url.searchParams.get("v");
            const v = vParam ? parseInt(vParam, 10) : NaN;
            if (isNaN(v) || v < 1) {
              return new Response("Invalid version number", { status: 400 });
            }
            const content = getPlanVersion(annotateProjectName, slug, v);
            if (content === null) {
              return Response.json({ error: "Version not found" }, { status: 404 });
            }
            return Response.json({ plan: content, version: v });
          }

          // API: list all stored versions of the annotated file (Version Browser)
          // Same `?path=`/`&base=` parameterization as /api/plan/version above.
          if (url.pathname === "/api/plan/versions" && req.method === "GET") {
            if (!isSameOriginRequest(req)) return Response.json(crossOriginRefusalBody(), { status: 403 });
            const pathParam = url.searchParams.get("path");
            if (pathParam !== null) {
              const resolved = resolveAllowedDocPath(pathParam, url.searchParams.get("base"), {
                rootPaths: getReferenceRootPaths(),
                anyPath: isThisMachineRequest(req),
              });
              if (resolved.kind === "denied") {
                return Response.json({ error: "Access denied: path is outside project root" }, { status: 403 });
              }
              const slug = deriveAnnotateHistorySlug(resolved.path);
              const versions = listVersions(annotateProjectName, slug);
              return Response.json({
                project: annotateProjectName,
                slug: versions.length > 0 ? slug : null,
                versions,
              });
            }
            if (!annotateHistory) {
              return Response.json({ project: annotateProjectName, slug: null, versions: [] });
            }
            return Response.json({
              project: annotateProjectName,
              slug: annotateHistory.slug,
              versions: listVersions(annotateProjectName, annotateHistory.slug),
            });
          }

          // API: open the version diff in VS Code (#4853): the stored base
          // version against the newest stored version. Same `path`/`base`
          // parameterization as /api/plan/version above, in the JSON body.
          if (url.pathname === "/api/plan/vscode-diff" && req.method === "POST") {
            // Opens an editor on this machine: another site's page and a stale tab are refused.
            if (!isSameOriginRequest(req)) return Response.json(crossOriginRefusalBody(), { status: 403 });
            let body: { baseVersion?: unknown; path?: unknown; base?: unknown; serverSession?: unknown };
            try {
              body = (await req.json()) as typeof body;
            } catch {
              body = {};
            }
            if (checkServerSession(body, serverSession) === "mismatch") return sessionMismatch();
            let slug: string | null = annotateHistory?.slug ?? null;
            if (typeof body.path === "string") {
              const resolved = resolveAllowedDocPath(body.path, typeof body.base === "string" ? body.base : null, {
                rootPaths: getReferenceRootPaths(),
                anyPath: isThisMachineRequest(req),
              });
              if (resolved.kind === "denied") {
                return Response.json({ error: "Access denied: path is outside project root" }, { status: 403 });
              }
              slug = deriveAnnotateHistorySlug(resolved.path);
            }
            const files = annotateVscodeDiffFiles(annotateProjectName, slug, body.baseVersion);
            if (!files.ok) return Response.json({ error: files.error }, { status: files.status });
            const result = await openEditorDiff(files.basePath, files.currentPath);
            if ("error" in result) return Response.json({ error: result.error }, { status: 500 });
            return Response.json({ ok: true });
          }

          // API: save the file as it is on disk now as a version (#2037).
          // The editor posts here once an agent's edit to the open file has
          // settled, naming the source hash of the text it shows; the server
          // reads the file itself and saves it only when the bytes still have
          // that hash. Single local Markdown/text sessions only, and never
          // with PLANNOTATOR_ANNOTATE_HISTORY=0 (annotate-live-version.ts).
          if (url.pathname === ANNOTATE_LIVE_VERSION_PATH && req.method === "POST") {
            // A body that is not JSON reads as {} (Pi's parseBody does the
            // same), so both runtimes answer it with one 400.
            let body: unknown;
            try {
              body = await req.json();
            } catch {
              body = {};
            }
            const outcome = saveAnnotateLiveVersion(body, {
              serverSession,
              historyEnabled: annotateHistoryEnabled,
              resolvedFilePath: liveVersionFilePath,
              project: annotateProjectName,
            });
            // Later /api/plan reads (a tab reload) describe the new version.
            if (outcome.status === 200) annotateHistory = outcome.history;
            return Response.json(outcome.body, { status: outcome.status });
          }

          if (url.pathname === "/api/share-html" && req.method === "GET") {
            // A page on this machine shares from anywhere (#2291), so no other site may.
            if (!isSameOriginRequest(req)) return Response.json(crossOriginRefusalBody(), { status: 403 });
            return loadShareHtml(url.searchParams.get("path"), isThisMachineRequest(req));
          }

          // API: List apps the host can open a file in (Open in App control).
          if (url.pathname === "/api/open-in/apps" && req.method === "GET") {
            // A URL annotation source has no local file to open — mirror Pi and
            // report unavailable so the UI hides the control entirely.
            if (/^https?:\/\//i.test(filePath)) {
              return Response.json({ available: false, apps: [] });
            }
            return handleOpenInApps({ exposed: options.tailnetPublished === true });
          }

          // API: Open the annotated file in an app. A URL source has no local
          // file; any other open is confined to the same reference roots
          // /api/doc serves from, so any linked doc the user can view can also
          // be opened — and nothing outside the session can.
          if (url.pathname === "/api/open-in" && req.method === "POST") {
            if (/^https?:\/\//i.test(filePath)) {
              return Response.json(
                { ok: false, error: "Open in app is unavailable for this source" },
                { status: 400 },
              );
            }
            return handleOpenIn(req, { resolveRoot: getReferenceRootPaths, serverSession, exposed: options.tailnetPublished === true });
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
              const body = (await req.json()) as { agentSwitch?: unknown; displayName?: string; diffOptions?: Record<string, unknown>; displayOptions?: unknown; theme?: Record<string, unknown>; favicon?: FaviconStyle; autoUpdate?: unknown; updateCheck?: unknown; agentTool?: unknown; conventionalComments?: boolean; conventionalLabels?: unknown[] | null; quickLabels?: unknown[] | null; agentTerminalSide?: unknown; agentTerminalDefaultAgent?: unknown };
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
              if (isFaviconStyle(body.favicon)) toSave.favicon = body.favicon;
              if (typeof body.autoUpdate === "boolean") toSave.autoUpdate = body.autoUpdate;
              if (typeof body.updateCheck === "boolean") toSave.updateCheck = body.updateCheck;
              // The agent tool switch: boolean only; it applies to the next session.
              if (typeof body.agentTool === "boolean") toSave.agentTool = body.agentTool;
              if (body.conventionalComments !== undefined) toSave.conventionalComments = body.conventionalComments;
              if (body.conventionalLabels !== undefined) toSave.conventionalLabels = body.conventionalLabels;
              if (body.quickLabels !== undefined) toSave.quickLabels = body.quickLabels;
              if (isAgentTerminalSide(body.agentTerminalSide)) toSave.agentTerminalSide = body.agentTerminalSide;
              if (typeof body.agentTerminalDefaultAgent === "string") toSave.agentTerminalDefaultAgent = body.agentTerminalDefaultAgent;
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
            return (await handleStarAsk(req, url, "annotate", { remote: isRemote })) ?? handleApiNotFound(url.pathname);
          }
          // The toolbar's counts for the anonymous usage totals (packages/shared/usage-report.ts).
          const usageCounted = await handleUsageCount(req, url, "annotate");
          if (usageCounted) return usageCounted;

          // The launch switch's one-time dialog (packages/shared/launch-switch.ts).
          if (url.pathname.startsWith("/api/launch-switch/")) {
            return (await handleLaunchSwitch(req, url)) ?? handleApiNotFound(url.pathname);
          }

          // API: Serve images (local paths or temp uploads)
          if (url.pathname === "/api/image") {
            return handleImage(req);
          }

          if (url.pathname === "/api/annotate-media" && req.method === "GET") {
            return handleAnnotateMedia(req, url, servedMediaDocuments);
          }

          const htmlAssetResponse = await htmlAssets.handle(req, url);
          if (htmlAssetResponse) {
            return htmlAssetResponse;
          }

          // API: Serve a linked markdown document. The annotate session owns the
          // source-file base and --markdown preference, so enforce both here.
          if (url.pathname === "/api/doc" && req.method === "GET") {
            // A tab on this machine reads any path (#2291), so no other site may.
            if (!isSameOriginRequest(req)) return Response.json(crossOriginRefusalBody(), { status: 403 });
            const docUrl = new URL(req.url);
            let changed = false;
            if (!docUrl.searchParams.has("base") && !/^https?:\/\//i.test(filePath)) {
              docUrl.searchParams.set(
                "base",
                mode === "annotate-folder" && folderPath ? folderPath : bundleRoot ?? dirname(filePath),
              );
              changed = true;
            }
            if (convertHtml && !docUrl.searchParams.has("convert")) {
              docUrl.searchParams.set("convert", "1");
              changed = true;
            }
            const docReq = changed ? new Request(docUrl.toString()) : req;
            return handleDoc(docReq, {
              rewriteHtml: htmlAssets.rewriteHtml,
              sourceSaveFilePath: singleFileSourceSaveEligible
                ? initialSingleFileSourcePath ?? filePath
                : undefined,
              sourceSaveFolderPath: mode === "annotate-folder" ? folderPath : undefined,
              sourceSaveBundlePaths: bundleSourceSavePaths ?? undefined,
              onSourceDocumentServed: (path) => openedSourceFilePaths.add(path),
              onDocumentServed: (path) => servedMediaDocuments.add(path),
              rootPaths: getReferenceRootPaths(),
              anyPath: isThisMachineRequest(req),
              annotateHistory:
                (mode === "annotate-folder" || bundleFiles) && annotateHistoryEnabled
                  ? { compute: computeFolderAnnotateHistory }
                  : undefined,
              rootHtmlVersionDiff,
            });
          }

          if (url.pathname === "/api/source/save" && req.method === "POST") {
            // Edit Mode writes the reviewer's files, so a page on another site
            // must never reach this (a preflight-free text/plain POST would).
            if (!isSameOriginOrNoOrigin(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
              return Response.json(sourceSaveCrossOriginResponse(), { status: 403 });
            }
            let body: SourceSaveRequest;
            try {
              body = (await req.json()) as SourceSaveRequest;
            } catch {
              return Response.json(
                { ok: false, code: "invalid-request", message: "Invalid JSON body." },
                { status: 400 },
              );
            }
            // Stale-tab guard: a tab left open on a reused port must not write
            // files for a session it never showed. Missing is accepted.
            if (checkServerSession(body, serverSession) === "mismatch") return sessionMismatch();
            // Once the review is decided (feedback, approve, Close, or the
            // agent's close) a tab left open can no longer write the files:
            // the agent may already be editing them itself.
            if (decision.isSettled()) {
              return Response.json(sourceSaveDecidedResponse(), { status: 409 });
            }

            if (typeof body.text !== "string" || typeof body.baseHash !== "string") {
              return Response.json(
                { ok: false, code: "invalid-request", message: "Expected text and baseHash." },
                { status: 400 },
              );
            }

            let targetPath: string | null = null;
            if (singleFileSourceSaveEligible) {
              const capability = createSourceSaveCapability("single-file", initialSingleFileSourcePath ?? filePath);
              targetPath = capability.enabled ? capability.path : initialSingleFileSourcePath;
            } else if (mode === "annotate-folder" && folderPath && typeof body.path === "string") {
              targetPath = body.allowMissingBase
                ? resolveFolderSourceFileForSave(body.path, folderPath)
                : resolveFolderSourceFile(body.path, folderPath);
              if (
                body.allowMissingBase &&
                targetPath &&
                !existsSync(targetPath) &&
                !openedSourceFilePaths.has(targetPath)
              ) {
                targetPath = null;
              }
            } else if (bundleSourceSavePaths && typeof body.path === "string") {
              targetPath = resolveBundleSourceSaveTarget(body.path, bundleSourceSavePaths);
            }

            if (!targetPath) {
              return Response.json(
                { ok: false, code: "not-writable", message: "This document cannot be saved to a file." },
                { status: 403 },
              );
            }

            const result = saveSourceFileAtomic(targetPath, body.text, body.baseHash, {
              allowMissingBase: body.allowMissingBase === true,
              missingBaseEol: body.baseEol,
              allowedRoot: mode === "annotate-folder" ? folderPath : undefined,
              allowedFiles: bundleSourceSavePaths ?? undefined,
            });
            const status = result.ok
              ? 200
              : result.code === "conflict"
                ? 409
                : result.code === "invalid-request"
                  ? 400
                  : result.code === "not-writable"
                    ? 403
                    : 500;
            return Response.json(result, { status });
          }

          // API: Batch existence check for code-file paths the renderer detected
          if (url.pathname === "/api/doc/exists" && req.method === "POST") {
            return handleDocExists(req, { rootPaths: getReferenceRootPaths() });
          }

          // The Files sidebar and Obsidian routes: never for another site, and
          // a reader off this machine keeps the roots and Obsidian's own vaults.
          if (isReferenceReadPath(url.pathname)) {
            if (!isSameOriginRequest(req)) return Response.json(crossOriginRefusalBody(), { status: 403 });
            const refusal = referenceReadRefusal(url, { thisMachine: isThisMachineRequest(req), roots: getReferenceRootPaths() });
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

          // API: Upload image -> save to temp -> return path
          if (url.pathname === "/api/upload" && req.method === "POST") {
            return handleUpload(req);
          }

          // API: Annotation draft persistence
          if (url.pathname === "/api/draft") {
            if (req.method === "POST") {
              try {
                // Refusals (decided, or stale with a path copy) are shaped by
                // annotate-draft.ts; see saveRequest.
                const result = annotateDrafts.saveRequest(await req.json());
                return Response.json(result.body, { status: result.status });
              } catch (err) {
                const message = err instanceof Error ? err.message : "Failed to save draft";
                console.error(`[draft] save failed: ${message}`);
                return Response.json({ error: message }, { status: 500 });
              }
            }
            if (req.method === "DELETE") {
              annotateDrafts.remove(readDraftGenerationFromUrl(req));
              return Response.json({ ok: true });
            }
            const loaded = annotateDrafts.load();
            if (loaded.found) return Response.json(loaded.draft);
            return missingDraftResponse(loaded.draftGeneration);
          }

          // API: per-document draft copies (annotate-draft.ts). GET one
          // document's saved comments; POST the session's documents.
          if (url.pathname === "/api/draft/document") {
            if (req.method === "GET") {
              // A read marks the copy as this session's (and lists it in a
              // rootless session's index): a decision then clears it, so it
              // gets the writes' cross-site guard.
              if (!isSameOriginOrNoOrigin(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
                return Response.json(crossOriginRefusalBody(), { status: 403 });
              }
              const result = annotateDrafts.loadDocument(url.searchParams.get("path"), url.searchParams.get("client"), isThisMachineRequest(req));
              return Response.json(result.body, { status: result.status });
            }
            if (req.method === "POST") {
              let body: unknown;
              try {
                body = await req.json();
              } catch {
                return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
              }
              const result = annotateDrafts.saveDocuments(body, url.searchParams.get("client"), isThisMachineRequest(req));
              return Response.json(result.body, { status: result.status });
            }
            return Response.json({ error: "Method not allowed" }, { status: 405 });
          }

          // API: Client-lease SSE — see packages/shared/annotate-client-lease.ts.
          // Only local direct structured annotate gates (--gate --json) advertise
          // and serve this; other transports get a 404 (idleTimeout is already 0
          // for the whole server above, so no per-connection opt-out is needed).
          if (url.pathname === ANNOTATE_CLIENT_LEASE_STREAM_PATH && req.method === "GET") {
            if (!clientLeaseSupported) {
              return new Response("Client lease unavailable", { status: 404 });
            }

            const encoder = new TextEncoder();
            let session: AnnotateClientLeaseStreamSession | null = null;

            const stream = new ReadableStream({
              start(controller) {
                session = createAnnotateClientLeaseStreamSession({
                  tracker: clientLease,
                  heartbeatMs: clientLeaseHeartbeatMs,
                  write: (chunk) => controller.enqueue(encoder.encode(chunk)),
                  endStream: () => controller.close(),
                });
              },
              cancel() {
                session?.close();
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

          // API: Exit annotation session without feedback
          if (url.pathname === "/api/exit" && req.method === "POST") {
            // Exit posts carry no body: the nonce rides the query string.
            if (checkServerSession({ serverSession: url.searchParams.get("serverSession") ?? undefined }, serverSession) === "mismatch") {
              return sessionMismatch();
            }
            if (!decision.settle({ feedback: "", annotations: [], exit: true })) {
              return alreadyDecided();
            }
            // Decision-only line — a dismissal has no content, so a failed
            // write must not change the legacy draft behavior.
            archiveAnnotateDecision("", [], "dismissed");
            annotateDrafts.settle(readDraftGenerationFromUrl(req), url.searchParams.get("client"));
            clientLease.cancel();
            return Response.json({ ok: true });
          }

          // API: Approve the annotation session (review-gate UX)
          if (url.pathname === "/api/approve" && req.method === "POST") {
            const rawBody = await req.text();
            let body: Record<string, unknown> = {};
            if (rawBody.trim()) {
              try {
                const parsed = JSON.parse(rawBody);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                  throw new Error("Expected a JSON object.");
                }
                body = parsed as Record<string, unknown>;
              } catch (err) {
                return Response.json(
                  { error: err instanceof Error ? err.message : "Invalid JSON body." },
                  { status: 400 },
                );
              }
            }
            if (
              (body.feedback !== undefined && typeof body.feedback !== "string") ||
              (body.annotations !== undefined && !Array.isArray(body.annotations)) ||
              (body.codeAnnotations !== undefined && !Array.isArray(body.codeAnnotations)) ||
              (body.draftGeneration !== undefined && typeof body.draftGeneration !== "number")
            ) {
              return Response.json({ error: "Invalid approval body." }, { status: 400 });
            }
            if (checkServerSession(body, serverSession) === "mismatch") return sessionMismatch();

            const approvalWon = decision.settle({
              feedback: (body.feedback as string | undefined) || "",
              annotations: (body.annotations as unknown[] | undefined) || [],
              approved: true,
              // Approval notes carry the same message scoping as /api/feedback —
              // without it, approve-with-notes in a multi-message annotate-last
              // session anchors to the last message instead of the one the
              // reviewer picked.
              selectedMessageId:
                typeof body.selectedMessageId === "string" ? body.selectedMessageId : undefined,
              feedbackScope:
                body.feedbackScope === "messages"
                  ? "messages"
                  : body.feedbackScope === "message"
                    ? "message"
                    : undefined,
            });
            if (!approvalWon) return alreadyDecided();
            // Approve-with-notes carries user content — make it durable before
            // the draft (the reviewer's only other copy) is deleted (#678).
            const approvalDurable = persistSubmittedDecision(
              (body.feedback as string | undefined) || "",
              (body.annotations as unknown[] | undefined) || [],
              true,
            );
            if (approvalDurable) annotateDrafts.settle(readDraftGenerationFromBody(body), url.searchParams.get("client"));
            clientLease.cancel();
            return Response.json({ ok: true });
          }

          // API: Submit annotation feedback
          if (url.pathname === "/api/feedback" && req.method === "POST") {
            try {
              const body = (await req.json()) as {
                feedback: string;
                annotations: unknown[];
                selectedMessageId?: string;
                feedbackScope?: "message" | "messages";
                draftGeneration?: number;
              };
              if (checkServerSession(body, serverSession) === "mismatch") return sessionMismatch();

              const feedbackWon = decision.settle({
                feedback: body.feedback || "",
                annotations: body.annotations || [],
                selectedMessageId: body.selectedMessageId,
                feedbackScope: body.feedbackScope,
                ...(isNothingToSendFeedbackBody(body) && { nothingToSend: true }),
              });
              if (!feedbackWon) return alreadyDecided();
              // Make the submitted feedback durable BEFORE deleting the draft:
              // the decision promise's consumer may have timed out, and this
              // record is then the only surviving copy (#678).
              const feedbackDurable = persistSubmittedDecision(
                body.feedback || "",
                body.annotations || [],
                false,
              );
              if (feedbackDurable) annotateDrafts.settle(readDraftGenerationFromBody(body), url.searchParams.get("client"));
              clientLease.cancel();

              return Response.json({ ok: true });
            } catch (err) {
              const message =
                err instanceof Error
                  ? err.message
                  : "Failed to process feedback";
              return Response.json({ error: message }, { status: 500 });
            }
          }

          // API: Save notes to external integrations (Obsidian, Bear, Octarine)
          if (url.pathname === "/api/save-notes" && req.method === "POST") {
            return handleSaveNotes(req, { serverSession, notion: notionAvailable });
          }

          // Favicon
          if (url.pathname === "/favicon.png" || url.pathname === "/favicon.ico") return handleFavicon(url.pathname);
          if (url.pathname === "/plannotator-themes.js" && req.method === "GET") return handleCustomThemesScript(url.searchParams);

          // API 404 guard: unknown /api/* routes should return JSON, not HTML
          if (url.pathname.startsWith("/api/")) {
            return handleApiNotFound(url.pathname);
          }

          // Nested-document guard: a request the browser will render inside a
          // frame must never receive the editor app. Relative embeds are
          // anchored at their own directory by the asset-route <base href>, so
          // anything reaching here names a file that genuinely is not there.
          const framedMiss = framedDocumentNotFound(req, url);
          if (framedMiss) return framedMiss;

          // Serve the app for all other routes (SPA): the page or a packed asset
          return packedAppResponse(app, req, url.pathname, compressAppHtml);
        },
        websocket: agentTerminal.websocket,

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
  // Live annotation must stay same-site with the localhost app proxy.
  const serverUrl = liveApp ? `http://localhost:${port}` : buildAdvertisedUrl(port);

  // The cache warm must never gate the listening socket. Its async filesystem
  // walk yields between directories while requests remain serviceable.
  void warmFileListCache(process.cwd(), "code");

  let stopPromise: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    // Taken synchronously, before the port is released: a later server on the
    // same URL must not have its presentation dismissed by this stop.
    const presentation = takePresentation(serverUrl);
    // Every disposal step is guarded individually (runGuardedShutdown):
    // agent-terminal teardown is historically fragile (#1314), and in a flat
    // sequence one throwing step would skip everything after it — notably
    // liveProxy.stop(), orphaning the live proxy's listener and its upstream
    // WebSockets. A failed step is reported and the rest still run; the
    // listener itself closes regardless.
    runGuardedShutdown(
      [
        ["file browser watchers", () => closeAllFileBrowserWatchers()],
        ["client lease", () => {
          clientLease.cancel();
          clientLease.closeSessions();
        }],
        ["AI runtime", () => aiRuntime?.dispose()],
        ["agent terminal", () => agentTerminal.dispose()],
        ["live proxy", () => liveProxy?.stop()],
      ],
      () => server.stop(),
    );
    // The external presentation (if any) closes last; awaiting stop() waits
    // for it, a caller that does not await loses nothing else.
    stopPromise = presentation ? presentation.dismiss().then(() => {}) : Promise.resolve();
    return stopPromise;
  };

  if (liveApp) {
    // Compose the proxy-served bridge body via the shared assembly (config
    // prelude with the token this server owns, both editor origin forms
    // with the localhost one first to match the advertised URL, then the
    // bootstrap that installs the CSS, then the bridge itself).
    liveSessionToken = randomBytes(16).toString("hex");
    const editorOrigins = buildLiveEditorOrigins(port);
    try {
      liveProxy = startLiveAppProxy({
        targetUrl: liveApp.targetUrl,
        editorOrigins,
        bridgeJs: composeLiveBridgeJs({
          token: liveSessionToken,
          editorOrigins,
          annotationCss: liveApp.annotationCss,
          bridgeBootstrap: liveApp.bridgeBootstrap,
          bridgeScript: liveApp.bridgeScript,
          // Each page load starts in the mode Settings → Display names.
          startInteract: resolveHtmlStartsInInteract(loadConfig()),
        }),
      });
    } catch (error) {
      stop();
      throw error;
    }
    // Advertise the proxy under the LOCALHOST spelling, carrying the target
    // URL's own path and query (see buildLiveAppUrl in live-proxy-core for
    // the same-site/cookie rationale). PLANNOTATOR_URL_HOST is still never
    // applied here.
    liveAppUrl = buildLiveAppUrl(liveProxy.port, liveApp.targetUrl);
  }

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
      await onReady(serverUrl, isRemote, port);
    } catch (error) {
      stop();
      throw error;
    }
  }

  return {
    port,
    liveProxyPort: liveProxy?.port,
    url: serverUrl,
    isRemote,
    waitForDecision: () => decisionPromise,
    stop,
    hostControl,
  };
}
