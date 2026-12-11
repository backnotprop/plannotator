/**
 * Command Handlers for OpenCode Plugin
 *
 * Handles /plannotator-review, /plannotator-annotate, and /plannotator-last
 * slash commands. Extracted from the event hook for modularity.
 */

import { diagramEngineSourcesFromDir } from "@plannotator/shared/diagram-engine-assets";
import {
  startReviewServer,
  handleReviewServerReady,
} from "@plannotator/server/review";
import {
  startAnnotateServer,
  handleAnnotateServerReady,
} from "@plannotator/server/annotate";
import { type DiffType, prepareLocalReviewDiff, detectManagedVcs, gitRuntime } from "@plannotator/server/vcs";
import { resolveReviewOpenState } from "@plannotator/shared/review-open-state";
import { detectProjectName } from "@plannotator/server/project";
import { parsePRUrl, checkPRAuth, fetchPR, getCliName, getMRLabel, getMRNumberLabel, getDisplayRepo } from "@plannotator/server/pr";
import { loadConfig, resolveDefaultDiffType, resolveDefaultDiffTypeFor, resolveUseJina } from "@plannotator/shared/config";
import { withReviewedSnapshot } from "@plannotator/shared/review-approval";
import {
  composeReviewApprovedMessage,
  getAnnotateApprovedWithNotesPrompt,
  getReviewDeniedSuffix,
  getAnnotateFileFeedbackPrompt,
} from "@plannotator/shared/prompts";
import { resolveMarkdownFile, resolveUserPath, hasMarkdownFiles, getAnnotatableDocRegex, MAX_ANNOTATABLE_FILE_BYTES } from "@plannotator/shared/resolve-file";
import { FILE_BROWSER_EXCLUDED } from "@plannotator/shared/reference-common";
import { htmlToMarkdown } from "@plannotator/shared/html-to-markdown";
import { parseAnnotateArgs } from "@plannotator/shared/annotate-args";
import {
  annotateInputNamesExistingTarget,
  annotatePathExists,
  buildAmbiguousAnnotateArgsMessage,
  buildMissingAnnotateFilesMessage,
  buildUnresolvedAnnotateArgsMessage,
  probeAnnotateBundlePath,
  probeAnnotateToken,
  resolveAnnotateBundleFiles,
  selectAnnotateTokenTarget,
} from "@plannotator/shared/annotate-target";
import {
  annotateBundleRoot,
  annotateBundleTargetText,
  type AnnotateBundleFile,
} from "@plannotator/shared/annotate-bundle";
import { formatIgnoredReviewWords, parseReviewArgs, resolveReviewTarget, withReviewDirectory } from "@plannotator/shared/review-args";
import { urlToMarkdown, isConvertedSource } from "@plannotator/shared/url-to-markdown";
import { buildLocalWorkspaceReview, type WorkspaceDiffType } from "@plannotator/server/review-workspace";
import { statSync } from "fs";
import path from "path";
import { resolveValidatedTargetAgent } from "./agent-switch";
import { deliverOpenCodePrompt } from "./prompt-delivery-error";
import { announceSessionUrl } from "./session-url";
import { scheduleOpenCodeDailyPing } from "./daily-ping";
import { decideListed } from "./session-registry";
import {
  readLastUserAgent,
  resolveAddressableAgent,
  resolveAnnotatedMessageAgent,
} from "./message-agent";
import { pickRecentAssistantMessages } from "./recent-messages";

/** Shared dependencies injected by the plugin */
export interface CommandDeps {
  client: any;
  htmlContent: string;
  reviewHtmlContent: string;
  /** Code review's diagram engine folder (shipped beside review-editor.html);
   *  absent or missing, diagram fences in the review show as code. */
  reviewDiagramEngineDir?: string;
  getSharingEnabled: () => Promise<boolean>;
  getShareBaseUrl: () => string | undefined;
  getPasteApiUrl: () => string | undefined;
  directory?: string;
  /**
   * Annotate server starter. Injectable so tests can supply a stub without a
   * global `mock.module` (which Bun cannot scope per-file or unset, and which
   * would leak into other suites). Defaults to the real annotate server.
   */
  startAnnotateServer?: typeof startAnnotateServer;
  /** Review server starter — injectable for the same reason. */
  startReviewServer?: typeof startReviewServer;
}

export async function handleReviewCommand(
  event: any,
  deps: CommandDeps
) {
  const { client, reviewHtmlContent, getSharingEnabled, getShareBaseUrl, directory } = deps;

  // @ts-ignore - Event properties contain arguments
  const reviewArgs = parseReviewArgs(event.properties?.arguments || "");
  // Argument-shape failures refuse to start a session (same contract as the
  // CLI's exit 1) — surfaced through the plugin's existing log path.
  if (reviewArgs.errors.length > 0) {
    for (const parseError of reviewArgs.errors) {
      client.app.log({ level: "error", message: `[Plannotator] ${parseError}` });
    }
    return;
  }
  const urlArg = reviewArgs.prUrl;
  let reviewDirectory: string | undefined;
  try {
    const target = resolveReviewTarget(reviewArgs, directory ?? process.cwd());
    reviewDirectory = target.directory;
    const notice = formatIgnoredReviewWords(target);
    if (notice) client.app.log({ level: "info", message: `[Plannotator] ${notice}` });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    client.app.log({ level: "error", message });
    // app.log never reaches the TUI; toast so a refused target is visible.
    try {
      const result = client.tui?.showToast?.({ body: { title: "Plannotator", message, variant: "error" } });
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {
      // Toast delivery is best-effort.
    }
    return;
  }
  let reviewCwd = reviewDirectory ?? directory ?? process.cwd();
  const isPRMode = urlArg !== undefined;
  // Caller-pinned open state (--base/--diff-type): session-only seed, same
  // contract as the CLI. Fatal validation failures surface through the
  // plugin's existing log path and refuse to start a session.
  const openStatePinned = reviewArgs.base !== undefined || reviewArgs.diffType !== undefined;
  let initialBaseFromFlags: string | undefined;
  let initialBaseExplicit = false;

  let rawPatch: string;
  let gitRef: string;
  let diffError: string | undefined;
  let initialFingerprint: string | undefined;
  let initialHideWhitespace: boolean | undefined;
  let initialFileIdentities: Record<string, string> | undefined;
  let userDiffType: DiffType | WorkspaceDiffType | undefined;
  let gitContext: Awaited<ReturnType<typeof prepareLocalReviewDiff>>["gitContext"] | undefined;
  let prMetadata: Awaited<ReturnType<typeof fetchPR>>["metadata"] | undefined;
  let workspace: Awaited<ReturnType<typeof buildLocalWorkspaceReview>> | undefined;
  let agentCwd: string | undefined;

  if (isPRMode) {
    if (openStatePinned) {
      const openState = resolveReviewOpenState({
        parsed: reviewArgs,
        isPRMode: true,
        isWorkspace: false,
        resolvedDefaultDiffType: resolveDefaultDiffType(loadConfig()),
      });
      if (openState.error) {
        client.app.log({ level: "error", message: `[Plannotator] ${openState.error}` });
        return;
      }
    }
    const prRef = parsePRUrl(urlArg);
    if (!prRef) {
      client.app.log({ level: "error", message: `Invalid PR/MR URL: ${urlArg}` });
      return;
    }

    client.app.log({ level: "info", message: `Fetching ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)} from ${getDisplayRepo(prRef)}...` });

    try {
      // A GitHub PR the active gh account can't see runs as another signed-in
      // account that can (#2157); the provider scopes its gh calls to this repo.
      const access = await checkPRAuth(prRef);
      if (access.notice) client.app.log({ level: "info", message: `[Plannotator] ${access.notice}` });
    } catch (err) {
      const cliName = getCliName(prRef);
      client.app.log({ level: "error", message: err instanceof Error ? err.message : `${cliName} auth check failed` });
      return;
    }

    try {
      const pr = await fetchPR(prRef);
      rawPatch = pr.rawPatch;
      gitRef = `${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`;
      prMetadata = pr.metadata;
    } catch (err) {
      client.app.log({ level: "error", message: err instanceof Error ? err.message : `Failed to fetch ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}` });
      return;
    }
  } else {
    client.app.log({ level: "info", message: "Opening code review UI..." });

    const config = loadConfig();
    initialHideWhitespace = config.diffOptions?.hideWhitespace ?? false;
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
      let baseResolves: boolean | undefined;
      if (openStatePinned && reviewArgs.base !== undefined && providerId === "git") {
        // --end-of-options blocks flag injection; the probe keeps a typo'd
        // base from producing a mislabelled merge-base→HEAD diff.
        const probe = await gitRuntime.runGit(
          ["rev-parse", "--verify", "--quiet", "--end-of-options", `${reviewArgs.base}^{commit}`],
          { cwd },
        );
        baseResolves = probe.exitCode === 0;
      }
      const openState = resolveReviewOpenState({
        parsed: reviewArgs,
        isPRMode: false,
        isWorkspace: false,
        providerId,
        resolvedDefaultDiffType: resolveDefaultDiffType(config),
        baseResolves,
      });
      if (openState.error) {
        client.app.log({ level: "error", message: `[Plannotator] ${openState.error}` });
        return;
      }
      for (const notice of openState.notices) {
        client.app.log({ level: "info", message: `[Plannotator] ${notice}` });
      }
      try {
        const diffResult = await prepareLocalReviewDiff({
          cwd,
          vcsType: reviewArgs.vcsType,
          requestedDiffType: openState.requestedDiffType,
          requestedBase: openState.requestedBase,
          configuredDiffType: resolveDefaultDiffTypeFor(config, managedVcs?.id),
          hideWhitespace: initialHideWhitespace,
        });
        gitContext = diffResult.gitContext;
        userDiffType = diffResult.diffType;
        rawPatch = diffResult.rawPatch;
        gitRef = diffResult.gitRef;
        diffError = diffResult.error;
        initialFingerprint = diffResult.fingerprint;
        // Forward the base the patch was computed against — without it the
        // server serves this patch under the detected default: a mixed-base
        // review. Evolution diff opens on the change's previous state.
        if (openState.requestedBase !== undefined || diffResult.diffType === "jj-evolog") initialBaseFromFlags = diffResult.base;
        initialBaseExplicit = openState.requestedBase !== undefined;
        initialFileIdentities = diffResult.fileIdentities;
      } catch (err) {
        client.app.log({ level: "error", message: err instanceof Error ? err.message : "Failed to prepare local review diff" });
        return;
      }
    } else {
      if (openStatePinned) {
        const openState = resolveReviewOpenState({
          parsed: reviewArgs,
          isPRMode: false,
          isWorkspace: true,
          resolvedDefaultDiffType: resolveDefaultDiffType(config),
        });
        if (openState.error) {
          client.app.log({ level: "error", message: `[Plannotator] ${openState.error}` });
          return;
        }
      }
      workspace = await buildLocalWorkspaceReview(cwd, {
        configuredDiffType: resolveDefaultDiffType(config),
        hideWhitespace: initialHideWhitespace,
      });
      if (workspace.repos.length === 0) {
        client.app.log({ level: "error", message: "Not in a VCS repo and no nested Git/JJ/GitButler repositories were found." });
        return;
      }
      rawPatch = workspace.rawPatch;
      gitRef = workspace.gitRef;
      diffError = workspace.error;
      userDiffType = workspace.diffType;
      agentCwd = workspace.root;
    }
  }

  // @ts-ignore - Event properties contain sessionID
  const sessionId = event.properties?.sessionID;

  const startServer = deps.startReviewServer ?? startReviewServer;
  // The daily ping (daily-ping.ts): in the background, never awaited.
  scheduleOpenCodeDailyPing("review");
  const reviewProject = (await detectProjectName(reviewDirectory ? reviewCwd : undefined)) ?? undefined;
  const server = await startServer({
    rawPatch,
    gitRef,
    error: diffError,
    origin: "opencode",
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
    initialFingerprint,
    initialHideWhitespace,
    initialFileIdentities,
    prMetadata,
    workspace,
    agentCwd,
    sharingEnabled: await getSharingEnabled(),
    shareBaseUrl: getShareBaseUrl(),
    // Approve-time notes are delivered below only when there is a session to
    // prompt into — same per-session gating as the annotate command's advert.
    approvalNotesSupported: Boolean(sessionId),
    // The decision is delivered below into the command's session, and this
    // server runs inside OpenCode, so it never outlives it. With no session
    // nothing could receive it: Send says so and keeps the draft.
    agentPresence: sessionId ? undefined : () => "no-session" as const,
    htmlContent: reviewHtmlContent,
    diagramEngine: deps.reviewDiagramEngineDir ? diagramEngineSourcesFromDir(deps.reviewDiagramEngineDir) : undefined,
    opencodeClient: client,
    onReady: async (url, isRemote, port) => {
      // announce: false. The embedded runtime shares stderr with OpenCode's
      // TUI renderer; announceSessionUrl is its visible channel for the URL,
      // shown at once, before the wait for an external presenter (if any).
      const ready = handleReviewServerReady(url, isRemote, port, { announce: false });
      announceSessionUrl(client, "code review", url);
      await ready;
    },
  });

  const result = await decideListed(server, "review", reviewProject);
  result.feedback = withReviewDirectory(result.feedback, result.reviewDirectory);

  if (result.exit) {
    return;
  }

  // An approval must be delivered even with an empty feedback string: the
  // old feedback-only gate rode on the removed LGTM placeholder making
  // `feedback` truthy on every approval — with the placeholder gone (PR5,
  // spec §6.4), gating on feedback alone would silently drop bare approvals.
  if (result.feedback || result.approved) {
    if (sessionId) {
      const targetAgent = await resolveValidatedTargetAgent({
        client,
        targetAgent: result.agentSwitch,
        directory,
      });

      // Append the verification-only suffix to everything the reviewer sent
      // (PR mode included, and feedback with no code annotations: PR
      // description, PR comment and editor comments ride only in `feedback`).
      // The platform path's status post, which the review server marks
      // `platform: true`, goes through verbatim, no suffix.
      // Approvals carry the reviewer's approve-time notes after the prompt.
      const message = result.approved
        ? withReviewedSnapshot(composeReviewApprovedMessage("opencode", result.feedback), result.snapshot)
        : result.platform === true
          ? result.feedback
          : `${result.feedback}${getReviewDeniedSuffix("opencode")}`;

      try {
        await client.session.prompt({
          path: { id: sessionId },
          body: {
            ...(targetAgent && { agent: targetAgent }),
            parts: [{ type: "text", text: message }],
          },
        });
      } catch {
        // Session may not be available
      }
    }
  }
}

export async function handleAnnotateCommand(
  event: any,
  deps: CommandDeps
) {
  const { client, htmlContent, getSharingEnabled, getShareBaseUrl, getPasteApiUrl, directory } = deps;
  const startServer = deps.startAnnotateServer ?? startAnnotateServer;
  scheduleOpenCodeDailyPing("annotate");

  // @ts-ignore - Event properties contain arguments
  const rawArgs = event.properties?.arguments || event.arguments || "";
  // Split known annotate flags out of the args; rest is the file path.
  // --json is accepted silently (OpenCode writes to session, not stdout).
  // parseAnnotateArgs strips leading @ on filePath (reference-mode convention).
  // `rawFilePath` preserves it for the scoped-package markdown fallback.
  let { filePath, rawFilePath, gate, renderHtml: renderHtmlFlag, renderMarkdown: renderMarkdownFlag, noJina } = parseAnnotateArgs(rawArgs);
  // @ts-ignore - Event properties contain sessionID
  const sessionId = event.properties?.sessionID;

  if (!filePath) {
    client.app.log({ level: "error", message: "Usage: /plannotator-annotate <file.md | file.txt | file.html | https://... | folder/> [--markdown] [--no-jina] [--gate] [--json]" });
    return;
  }

  // Tolerant fallback (#1182): when the whole argument string names nothing,
  // probe each token; exactly one existing target proceeds, several is an
  // error, several unresolvable words get an actionable message instead of
  // "File not found: the". Bare directory names only count in the sole-arg
  // pre-pass, and unrecognized dash-prefixed tokens disable tolerance so a
  // typo'd flag errors the way it always did.
  const tolerantRoot = directory || process.cwd();
  // Several existing file paths (every word one) open as one review, in the
  // typed order: the shared bundle rule, same as the CLI.
  let bundleFiles: AnnotateBundleFile[] | undefined;
  if (!annotateInputNamesExistingTarget(rawFilePath, tolerantRoot)) {
    const selection = selectAnnotateTokenTarget(
      rawFilePath,
      (token) => probeAnnotateToken(token, tolerantRoot, { bareDirectories: false }),
      { bundlePath: (token) => probeAnnotateBundlePath(token, tolerantRoot), pathExists: (token) => annotatePathExists(token, tolerantRoot) },
    );
    if (selection.kind === "missing") {
      // A list of files with a typo: never review fewer than were named.
      client.app.log({ level: "error", message: buildMissingAnnotateFilesMessage(selection.missing) });
      return;
    } else if (selection.kind === "bundle") {
      const checked = resolveAnnotateBundleFiles(
        selection.files.map((file) => file.value),
        { convertHtml: renderMarkdownFlag },
      );
      if (!checked.ok) {
        client.app.log({ level: "error", message: checked.message });
        return;
      }
      bundleFiles = checked.files;
    } else if (selection.kind === "single") {
      filePath = selection.candidate.value;
      rawFilePath = selection.candidate.value;
    } else if (selection.kind === "multiple") {
      client.app.log({ level: "error", message: buildAmbiguousAnnotateArgsMessage(selection.candidates, { bundleHint: true }) });
      return;
    } else if (selection.kind === "none" && selection.words.length > 1) {
      // Content flags only; --gate is transport for this invocation, not a
      // property of the target.
      const flags = [
        ...(renderMarkdownFlag ? ["--markdown"] : []),
        ...(noJina ? ["--no-jina"] : []),
        ...(renderHtmlFlag ? ["--render-html"] : []),
      ];
      client.app.log({ level: "error", message: buildUnresolvedAnnotateArgsMessage({ words: selection.words, flags }) });
      return;
    }
    // "flagged" (unrecognized dash tokens) or a single unresolvable word
    // falls through to the existing pipeline so its specific errors
    // ("File not found", unsupported type) stay verbatim.
  }

  let markdown: string;
  let rawHtml: string | undefined;
  let absolutePath: string;
  let folderPath: string | undefined;
  let annotateMode: "annotate" | "annotate-folder" | "annotate-bundle" = "annotate";
  let isFolder = false;
  let sourceInfo: string | undefined;
  let sourceConverted = false;
  const agentCwd = directory || process.cwd();

  // --- URL annotation ---
  const isUrl = !bundleFiles && /^https?:\/\//i.test(filePath);

  if (bundleFiles) {
    // The deepest directory holding every file stands in for the session's
    // path; the files ride the server's `bundleFiles`.
    markdown = "";
    absolutePath = annotateBundleRoot(bundleFiles.map((file) => file.path));
    annotateMode = "annotate-bundle";
    client.app.log({ level: "info", message: `Opening annotation UI for ${bundleFiles.length} files...` });
  } else if (isUrl) {
    const useJina = resolveUseJina(noJina, loadConfig());
    client.app.log({ level: "info", message: `Fetching: ${filePath}${useJina ? " (via Jina Reader)" : " (via fetch+Turndown)"}...` });
    try {
      const result = await urlToMarkdown(filePath, { useJina });
      markdown = result.markdown;
      sourceConverted = isConvertedSource(result.source);
    } catch (err) {
      client.app.log({ level: "error", message: `Failed to fetch URL: ${err instanceof Error ? err.message : String(err)}` });
      return;
    }
    absolutePath = filePath;
    sourceInfo = filePath;
  } else {
    const projectRoot = agentCwd;
    const resolvedArg = resolveUserPath(filePath, projectRoot);

    try {
      isFolder = statSync(resolvedArg).isDirectory();
    } catch {
      // Not a directory, fall through to file resolution.
    }

    if (isFolder) {
      if (!hasMarkdownFiles(resolvedArg, FILE_BROWSER_EXCLUDED, getAnnotatableDocRegex())) {
        client.app.log({ level: "error", message: `No annotatable files (markdown, plain-text, config, or HTML) found in ${resolvedArg}` });
        return;
      }
      folderPath = resolvedArg;
      absolutePath = resolvedArg;
      markdown = "";
      annotateMode = "annotate-folder";
      client.app.log({ level: "info", message: `Opening annotation UI for folder ${resolvedArg}...` });
    } else if (/\.html?$/i.test(resolvedArg)) {
      try {
        statSync(resolvedArg);
      } catch {
        client.app.log({ level: "error", message: `File not found: ${filePath}` });
        return;
      }
      const html = await Bun.file(resolvedArg).text();
      const renderHtmlForFile = !renderMarkdownFlag;
      if (renderHtmlForFile) {
        rawHtml = html;
        markdown = "";
      } else {
        markdown = htmlToMarkdown(html);
        sourceConverted = true;
      }
      absolutePath = resolvedArg;
      sourceInfo = path.basename(resolvedArg);
      client.app.log({ level: "info", message: `${renderHtmlForFile ? "Raw HTML" : "Converted"}: ${absolutePath}` });
    } else {
      // Markdown file annotation
      client.app.log({ level: "info", message: `Opening annotation UI for ${filePath}...` });
      // Strip-first with literal-@ fallback (scoped-package-style names).
      let resolved = await resolveMarkdownFile(filePath, projectRoot);
      if (resolved.kind === "not_found" && rawFilePath !== filePath) {
        resolved = await resolveMarkdownFile(rawFilePath, projectRoot);
      }

      if (resolved.kind === "ambiguous") {
        client.app.log({
          level: "error",
          message: `Ambiguous filename "${resolved.input}" — found ${resolved.matches.length} matches:\n${resolved.matches.map((m) => `  ${m}`).join("\n")}`,
        });
        return;
      }
      if (resolved.kind === "not_found") {
        client.app.log({ level: "error", message: `File not found: ${resolved.input}` });
        return;
      }

      absolutePath = resolved.path;
      if (Bun.file(absolutePath).size > MAX_ANNOTATABLE_FILE_BYTES) {
        client.app.log({ level: "error", message: `File too large to annotate (max 2MB): ${absolutePath}` });
        return;
      }
      client.app.log({ level: "info", message: `Resolved: ${absolutePath}` });
      markdown = await Bun.file(absolutePath).text();
    }
  }

  // Per-project scoping for the annotate version history — matches the hook
  // and Pi runtimes, which both pass it (otherwise history lands in the
  // shared "_unknown" bucket).
  const annotateProject = (await detectProjectName()) ?? undefined;
  const server = await startServer({
    markdown,
    filePath: absolutePath,
    origin: "opencode",
    mode: annotateMode,
    project: annotateProject,
    folderPath,
    bundleFiles,
    sourceInfo,
    sourceConverted,
    rawHtml,
    renderHtml: !!rawHtml,
    convertHtml: renderMarkdownFlag,
    sharingEnabled: await getSharingEnabled(),
    shareBaseUrl: getShareBaseUrl(),
    pasteApiUrl: getPasteApiUrl(),
    gate,
    approvalNotesSupported: Boolean(sessionId),
    agentCwd,
    htmlContent,
    onReady: async (url, isRemote, port) => {
      // announce: false. The embedded runtime shares stderr with OpenCode's
      // TUI renderer; announceSessionUrl is its visible channel for the URL,
      // shown at once, before the wait for an external presenter (if any).
      const ready = handleAnnotateServerReady(url, isRemote, port, { announce: false });
      announceSessionUrl(client, "annotation UI", url);
      await ready;
    },
  });

  const result = await decideListed(server, "annotate", annotateProject);

  // A Done with nothing to send (#1701) carries the zero-state sentence as
  // feedback; it is not something the agent should act on.
  if (result.exit || (result.approved && !result.feedback) || result.nothingToSend === true) {
    return;
  }

  if (result.feedback) {
    if (sessionId) {
      // The agent the user is talking to reads the feedback, not OpenCode's
      // default agent (#1612). Unknown leaves the prompt unnamed as before.
      let sessionAgent: string | undefined;
      try {
        const response = await client.session?.messages?.({ path: { id: sessionId } });
        sessionAgent = readLastUserAgent(response?.data);
      } catch {
        sessionAgent = undefined;
      }
      const agent = await resolveAddressableAgent({ client, agent: sessionAgent, directory });
      // A bundle names every file of the review, in order.
      const fileHeader = bundleFiles ? "Files" : isFolder ? "Folder" : "File";
      const targetText = bundleFiles
        ? annotateBundleTargetText(bundleFiles.map((file) => file.path))
        : absolutePath;
      const text = result.approved
        ? getAnnotateApprovedWithNotesPrompt("opencode", undefined, {
            context: `${fileHeader}: ${targetText}`,
            feedback: result.feedback,
          })
        : getAnnotateFileFeedbackPrompt("opencode", undefined, {
            fileHeader,
            filePath: targetText,
            feedback: result.feedback,
          });
      await deliverOpenCodePrompt({
        client,
        prompt: {
          path: { id: sessionId },
          body: {
            ...(agent && { agent }),
            parts: [{
              type: "text",
              text,
            }],
          },
        },
        failureMessage: result.approved
          ? "Could not deliver approved annotation notes to the OpenCode session."
          : "Could not deliver annotation feedback to the OpenCode session.",
      });
    }
  }
}

/**
 * Handle /plannotator-last command.
 * Called from command.execute.before — returns approval-aware feedback so the
 * caller can choose the correct prompt semantics before injecting it.
 */
export async function handleAnnotateLastCommand(
  event: any,
  deps: CommandDeps
): Promise<{ approved: boolean; feedback: string; agent?: string } | null> {
  const { client, htmlContent, getSharingEnabled, getShareBaseUrl, getPasteApiUrl, directory } = deps;
  const startServer = deps.startAnnotateServer ?? startAnnotateServer;
  scheduleOpenCodeDailyPing("last");

  // @ts-ignore - Event properties contain arguments
  const rawArgs = event.properties?.arguments || event.arguments || "";
  // Support --gate on /plannotator-last (Stop-hook review-gate pattern).
  const { gate } = parseAnnotateArgs(rawArgs);

  // @ts-ignore - Event properties contain sessionID
  const sessionId = event.properties?.sessionID;
  if (!sessionId) {
    client.app.log({ level: "error", message: "No active session." });
    return null;
  }

  // Fetch messages from session
  const messagesResponse = await client.session.messages({
    path: { id: sessionId },
  });
  const messages = messagesResponse.data;

  const picked = pickRecentAssistantMessages(messages);
  const recentMessages = picked.map(({ agent: _agent, ...message }) => message);
  // Who wrote each candidate message (#1612), kept beside the payload rather
  // than in it: the annotate server has no use for it.
  const messageAgents = picked.map(({ messageId, agent }) => ({ messageId, agent }));

  const lastText = recentMessages[0]?.text ?? null;
  if (!lastText) {
    client.app.log({ level: "error", message: "No assistant message found in session." });
    return null;
  }

  client.app.log({ level: "info", message: "Opening annotation UI for last message..." });

  const pickerMessages = recentMessages.length > 1 ? recentMessages : undefined;

  const lastProject = (await detectProjectName()) ?? undefined;
  const server = await startServer({
    markdown: lastText,
    filePath: "last-message",
    origin: "opencode",
    mode: "annotate-last",
    project: lastProject,
    recentMessages: pickerMessages,
    sharingEnabled: await getSharingEnabled(),
    shareBaseUrl: getShareBaseUrl(),
    pasteApiUrl: getPasteApiUrl(),
    gate,
    approvalNotesSupported: true,
    htmlContent,
    onReady: async (url, isRemote, port) => {
      // announce: false. The embedded runtime shares stderr with OpenCode's
      // TUI renderer; announceSessionUrl is its visible channel for the URL,
      // shown at once, before the wait for an external presenter (if any).
      const ready = handleAnnotateServerReady(url, isRemote, port, { announce: false });
      announceSessionUrl(client, "annotation UI", url);
      await ready;
    },
  });

  const result = await decideListed(server, "annotate", lastProject);

  if (result.exit || (result.approved && !result.feedback) || result.nothingToSend === true) {
    return null;
  }

  if (!result.feedback) return null;

  // The agent that wrote the annotated message answers the feedback (#1612);
  // unknown or no longer addressable leaves the prompt unnamed as before.
  const agent = await resolveAddressableAgent({
    client,
    agent: resolveAnnotatedMessageAgent(messageAgents, result),
    directory,
  });
  return {
    approved: Boolean(result.approved),
    feedback: result.feedback,
    ...(agent && { agent }),
  };
}
