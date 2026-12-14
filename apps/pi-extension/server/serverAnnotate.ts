import { piUpdateAdvert } from "./update-advert.ts";
import { schedulePiDailyPing } from "./daily-ping.ts";
import { crossOriginRefusalBody, isSameOriginOrNoOrigin } from "../generated/request-origin.ts";
import { annotateDocumentRenderKind, isSecretEnvPath } from "../generated/annotatable.ts";
import { likelyAppHtmlEncoding, prewarmAppHtml } from "../generated/app-html.ts";
import { openPackedApp } from "../generated/packed-app.ts";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { dirname, resolve as resolvePath } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

import {
	buildLiveAppUrl,
	buildLiveEditorOrigins,
	composeLiveBridgeJs,
	liveAppDraftIdentity,
} from "../generated/live-proxy-core.ts";
import { startLiveAppProxyNode } from "../generated/live-proxy-node.ts";
import type { LiveAppProxy } from "../generated/live-proxy-core.ts";

import { annotateDraftFilePath, annotateSessionHasRootlessDocuments, createAnnotateDraftSession } from "../generated/annotate-draft.ts";
import { isDocServeAllowed, isPathAllowed } from "../generated/doc-resolve.ts";
import { countUnsentDraftComments, hostSessionClosedEvent } from "../generated/host-control.ts";
import { checkServerSession, createServerSessionNonce, serverSessionMismatchBody } from "../generated/server-session.ts";
import { handleHostControl, resolveHostControlToken, type HostControl } from "./host-control.ts";
import { createPiRefCards, handleRefCards, type RefRunner } from "./ref-cards.ts";
import { createRequestHostGuard } from "./request-host-guard.ts";
import { isSameOriginRequest, refuseCrossOriginWrite } from "./request-origin-guard.ts";
import { getPlanVersion, getVersionCount, listVersions } from "../generated/storage.ts";
import { computeAnnotateHistory, deriveAnnotateHistorySlug, persistAnnotateSubmission, type AnnotateHistoryResult } from "../generated/annotate-history.ts";
import { ANNOTATE_LIVE_VERSION_PATH, annotateLiveVersionFilePath, saveAnnotateLiveVersion } from "../generated/annotate-live-version.ts";
import { annotateVscodeDiffFiles } from "../generated/annotate-vscode-diff.ts";
import { openEditorDiff } from "./ide.ts";
import { htmlDiff } from "../generated/html-diff.ts";
import { agentSwitchConfigToSave, agentToolSaveFailed, cookieHostConfigWrite, saveConfig, saveFirstRunSeen, detectGitUser, getServerConfig, parseDisplayOptionsConfig, isAgentTerminalSide, loadConfig, resolveAIEnabled, resolveSharingEnabled, resolveAnnotateHistory, resolveFeedbackHistory, resolveHtmlStartsInInteract, type PromptRuntime } from "../generated/config.ts";
import { currentPiHost } from "../pi-host.ts";
import { appendFeedbackRecord, type FeedbackDecision, type FeedbackSurface } from "../generated/feedback-archive.ts";
import { isFaviconStyle, type FaviconStyle } from "../generated/favicon.ts";
import { getAnnotateFileFeedbackTemplate, getAnnotateMessageFeedbackTemplate } from "../generated/prompts.ts";
import {
	disabledSourceSave,
	sourceSaveCrossOriginResponse,
	sourceSaveDecidedResponse,
	type SourceSaveRequest,
} from "../generated/source-save.ts";
import { getAnnotateReferenceRootPaths } from "../generated/annotate-reference-roots-node.ts";
import {
	createSourceSaveCapability,
	createSourceSaveCapabilityFromText,
	readSourceFileSnapshot,
	resolveBundleSourceSavePaths,
	resolveBundleSourceSaveTarget,
	resolveFolderSourceFile,
	resolveFolderSourceFileForSave,
	saveSourceFileAtomic,
} from "../generated/source-save-node.ts";

import {
	handleCustomThemesScript,
	customThemesPage,
	handleFavicon,
	handleAnnotateMediaRequest,
	handleImageRequest,
	handleStarAskRequest,
	handleUsageCountRequest,
	handleLaunchSwitchRequest,
	piLaunchSwitch,
	handleReferenceSkillsRequest,
	handleReferenceSkillContentRequest,
	readDraftGenerationFromBody,
	sendMissingDraft,
	readDraftGenerationFromUrl,
	handleSaveNotesRequest,
	handleUploadRequest,
} from "./handlers.ts";
import { handleApiNotFound, serveApp, json, parseBody, requestUrl } from "./helpers.ts";
import { createPiAIRuntime, handlePiAIRequest } from "./ai-runtime.ts";
import type { SessionBridge } from "../generated/ai/session-bridge.ts";

import { buildAdvertisedUrl, isRemoteSession, listenOnPort } from "./network.ts";
import { isNotionAvailable } from "./integrations.ts";
import { getAvailableOpenInApps, handleOpenInRequest } from "./open-in-apps.ts";

import { getSourceRepoInfo } from "./project.ts";
import { isThisMachineRequest } from "./this-machine.ts";
import {
	refuseReferenceRead,
	handleDocRequest,
	handleDocExistsRequest,
	handleFileBrowserRequest,
	handleObsidianVaultsRequest,
	handleObsidianFilesRequest,
	handleObsidianDocRequest,
	resolveAllowedDocPath,
	type FolderAnnotateHistory,
} from "./reference.ts";
import { closeAllFileBrowserWatchers, handleFileBrowserStreamRequest } from "./file-browser-watch.ts";
import { getExtraMarkdownExtensions, isAnnotatableTextPath, MAX_ANNOTATABLE_FILE_BYTES, resolveUserPath, warmFileListCache } from "../generated/resolve-file.ts";
import { annotateBundleDocumentCounts, annotateBundleRoot, type AnnotateBundleFile } from "../generated/annotate-bundle.ts";
import { createExternalAnnotationHandler } from "./external-annotations.ts";
import { createNodeAgentTerminalBridge } from "./agent-terminal.ts";
import {
	HTML_ASSET_DOCUMENT_CSP,
	HTML_ASSET_ERROR_CSP,
	HTML_ASSET_ROUTE_PREFIX,
	prependNoNetworkMarker,
	buildHtmlAssetErrorDocument,
	encodeHtmlAssetPath,
	htmlAssetBaseHref,
	htmlAssetDocumentHeaders,
	htmlAssetHeaders,
	isFramedEmbeddedDocumentRequest,
	resolveHtmlAssetRoute,
	rewriteHtmlAssetReferences,
} from "../generated/html-assets.ts";
import { folderSessionAssetAllowed, htmlAssetContext, htmlAssetFileState, htmlAssetPathRefused, inlineHtmlLocalAssets, isWithinDirectory, MAX_HTML_ASSET_BYTES, OUTSIDE_ROOT_HTML_DOCUMENT_CSP, outsideRootAssetAllowsCors, refusesOutsideRootHtmlAsset } from "../generated/html-assets-node.ts";
import {
	supportsAnnotateAgentTerminalMode,
	type AgentTerminalCapability,
} from "../generated/agent-terminal.ts";
import {
	ANNOTATE_CLIENT_LEASE_GRACE_MS,
	ANNOTATE_CLIENT_LEASE_HEARTBEAT_MS,
	ANNOTATE_CLIENT_LEASE_STREAM_PATH,
	createAnnotateClientLeaseStreamSession,
	createAnnotateClientLeaseTracker,
} from "../generated/annotate-client-lease.ts";
import { createAnnotateDecisionSettler, isNothingToSendFeedbackBody } from "../generated/annotate-decision.ts";

export interface AnnotateServerResult {
	port: number;
	/** The live proxy port, when annotating a running app. */
	liveProxyPort?: number;
	portSource: "env" | "remote-default" | "random";
	url: string;
	waitForDecision: () => Promise<{ feedback: string; annotations: unknown[]; exit?: boolean; approved?: boolean; selectedMessageId?: string; feedbackScope?: "message" | "messages"; closedBy?: "agent" | "tab"; unsentAnnotations?: number }>;
	stop: () => void;
	/** Host-only status and close (packages/shared/host-control.ts), for Pi to call in-process. */
	hostControl: HostControl;
}

export function parseOptionalApprovalBody(req: IncomingMessage): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		// Bytes are joined before decoding: a UTF-8 character split across two chunks stays whole.
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer | string) => {
			chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
		});
		req.on("error", reject);
		req.on("end", () => {
			const data = Buffer.concat(chunks).toString("utf-8");
			if (!data.trim()) {
				resolve({});
				return;
			}
			try {
				const parsed = JSON.parse(data);
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
					throw new Error("Expected a JSON object.");
				}
				resolve(parsed as Record<string, unknown>);
			} catch (err) {
				reject(err);
			}
		});
	});
}

/** node:http repeats some headers; the asset route only ever wants the first. */
function firstHeader(value: string | string[] | undefined): string | null {
	if (Array.isArray(value)) return value[0] ?? null;
	return value ?? null;
}

/**
 * `isInsideRoots`: whether an HTML file sits inside the session's roots. One
 * that does not (#2291) gets a root that serves only render types, never
 * hidden paths or data files, with CORS for fonts only and no network for its
 * documents; it answers only a page on this machine (`isThisMachine`). Mirrors
 * the Bun registry's options.
 */
function createHtmlAssetRegistry(
	folderPath?: string,
	isInsideRoots?: (htmlFilePath: string) => boolean,
	isThisMachine?: (req: import("node:http").IncomingMessage) => boolean,
) {
	const rootsByToken = new Map<string, string>();
	const tokensByScope = new Map<string, string>();
	/** Folder-session tokens: one per (selected folder, document directory), as in the Bun registry. */
	const docDirByToken = new Map<string, string>();
	/** Tokens of roots outside the session's roots. */
	const outsideTokens = new Set<string>();
	const isOutside = (htmlFilePath: string) => (isInsideRoots ? !isInsideRoots(htmlFilePath) : false);

	function register(baseDir: string, docDir: string | null = null, outside = false): string {
		const root = resolvePath(baseDir);
		const scope = `${outside ? "outside\0" : ""}${docDir ? `${root}\0${docDir}` : root}`;
		const existing = tokensByScope.get(scope);
		if (existing) return existing;
		const token = randomUUID().replace(/-/g, "").slice(0, 16);
		tokensByScope.set(scope, token);
		rootsByToken.set(token, root);
		if (docDir) docDirByToken.set(token, docDir);
		if (outside) outsideTokens.add(token);
		return token;
	}

	function rewriteHtml(htmlContent: string, htmlFilePath: string): string {
		if (/^https?:\/\//i.test(htmlFilePath)) return htmlContent;
		// Outside the session's roots the viewer's srcdoc frame gets no network
		// either (HTML_NO_NETWORK_MARKER), as the asset route's document does (mirrors the Bun registry).
		const outside = isOutside(htmlFilePath);
		try {
			const { root, basePath, docDir } = htmlAssetContext(htmlFilePath, folderPath);
			const token = register(root, docDir, outside);
			return rewriteHtmlAssetReferences(
				htmlContent,
				(assetPath) => `${HTML_ASSET_ROUTE_PREFIX}/${token}/${encodeHtmlAssetPath(assetPath)}`,
				// Root-relative on purpose: a srcdoc document resolves its own
				// <base href> against the PARENT's URL, which is this server.
				{ baseHref: htmlAssetBaseHref(token) + (basePath ? `${encodeHtmlAssetPath(basePath)}/` : ""), assetBasePath: basePath, noNetwork: outside },
			);
		} catch {
			return outside ? prependNoNetworkMarker(htmlContent) : htmlContent;
		}
	}

	function inlineHtml(htmlContent: string, htmlFilePath: string): string {
		return inlineHtmlLocalAssets(htmlContent, htmlFilePath, folderPath, isOutside(htmlFilePath) ? refusesOutsideRootHtmlAsset : undefined);
	}

	function assetError(
		res: import("node:http").ServerResponse,
		status: number,
		message: string,
		asDocument: boolean,
		name?: string,
	): void {
		if (!asDocument) {
			json(res, { error: message }, status);
			return;
		}
		res.writeHead(status, htmlAssetDocumentHeaders(HTML_ASSET_ERROR_CSP));
		res.end(buildHtmlAssetErrorDocument(status, message, name));
	}

	function handle(
		req: import("node:http").IncomingMessage,
		res: import("node:http").ServerResponse,
		url: URL,
	): boolean {
		const decision = resolveHtmlAssetRoute(
			{ pathname: url.pathname, secFetchDest: firstHeader(req.headers["sec-fetch-dest"]) },
			(token) => rootsByToken.get(token),
		);
		if (decision.kind === "not-asset-route") return false;
		if (decision.kind === "error") {
			assetError(res, decision.status, decision.message, decision.asDocument, decision.name);
			return true;
		}

		const { token, root, assetPath, contentType, document, asDocument, maxBytes } = decision;
		const resolved = resolvePath(root, assetPath);
		if (!isWithinDirectory(resolved, root)) {
			assetError(res, 403, "Access denied", asDocument, assetPath);
			return true;
		}
		// A folder session: the page's own directory as before, the rest of the
		// folder minus hidden paths and the dotenv family (mirrors the Bun route).
		const docDir = docDirByToken.get(token);
		const outside = outsideTokens.has(token);
		if (
			(outside && !(isThisMachine?.(req) ?? false)) ||
			(docDir && !folderSessionAssetAllowed(root, docDir, assetPath)) ||
			(outside && htmlAssetPathRefused(root, assetPath, refusesOutsideRootHtmlAsset))
		) {
			assetError(res, 404, "Not found", asDocument, assetPath);
			return true;
		}

		try {
			// A regular file by its real path: a FIFO or device would block the read (and the server).
			const state = htmlAssetFileState(resolved, Math.min(maxBytes, MAX_HTML_ASSET_BYTES));
			if (state === "missing" || state === "not-file") {
				assetError(res, 404, "Not found", asDocument, assetPath);
				return true;
			}
			if (state === "too-large") {
				assetError(res, 413, "Asset too large", asDocument, assetPath);
				return true;
			}
			// A root outside the session's roots: only fonts are readable by script.
			const cors: Record<string, string> = !outside || outsideRootAssetAllowsCors(assetPath) ? { "Access-Control-Allow-Origin": "*" } : {};
			res.writeHead(
				200,
				document
					? {
							// Outside the session's roots a page gets no network (connect-src 'none').
							...htmlAssetDocumentHeaders(outside ? OUTSIDE_ROOT_HTML_DOCUMENT_CSP : HTML_ASSET_DOCUMENT_CSP),
							...cors,
						}
					: {
							// Sandboxed: an SVG or XML asset opened as a document never runs script on this origin (mirrors the Bun route).
							...htmlAssetHeaders(contentType),
							...cors,
						},
			);
			res.end(readFileSync(resolved));
		} catch {
			assetError(res, 500, "Failed to read asset", asDocument, assetPath);
		}
		return true;
	}

	return { rewriteHtml, inlineHtml, handle };
}

export async function startAnnotateServer(options: {
	/** Tests: run the hover cards' `gh` / `glab` through this instead of the real ones (ref-cards.ts). */
	refRunner?: RefRunner;
	/** "Ask this session": the in-process bridge to the Pi session that opened this annotation. */
	sessionBridge?: SessionBridge;
	/** Turns on `/api/host/status` and `/api/host/close` for a caller in another process (never in remote mode). */
	hostControlToken?: string;
	markdown: string;
	filePath: string;
	htmlContent: string;
	origin?: string;
	mode?: string;
	folderPath?: string;
	/** `annotate-bundle`: the files in review order (mirrors packages/server/annotate.ts). */
	bundleFiles?: AnnotateBundleFile[];
	recentMessages?: { messageId: string; text: string; timestamp?: string }[];
	sharingEnabled?: boolean;
	shareBaseUrl?: string;
	pasteApiUrl?: string;
	sourceInfo?: string;
	sourceConverted?: boolean;
	gate?: boolean;
	approvalNotesSupported?: boolean;
	clientLeaseSupported?: boolean;
	/** @internal Test-only timing overrides for the client-lease grace/heartbeat intervals — never sleeps real 30s in tests. */
	clientLeaseTestOverrides?: { graceMs?: number; heartbeatMs?: number };
	rawHtml?: string;
	renderHtml?: boolean;
	convertHtml?: boolean;
	/**
	 * The Pi session's folder (`ctx.cwd`), which can differ from the folder Pi
	 * was started in (#2438): the agent terminal, the Files tab, relative links
	 * and images resolve against it; absent, the process's folder.
	 */
	agentCwd?: string;
	/** Project name for keying per-file version history (powers the annotate version diff). */
	project?: string;
	/**
	 * Live local app annotation (mode "annotate-app"): the server starts a
	 * loopback reverse proxy (node:http transport over the shared core)
	 * mirroring targetUrl and serves the composed bridge body from it. The
	 * caller supplies the bridge sources; the server owns the per-session
	 * token. Refused outright in remote mode.
	 */
	liveApp?: {
		targetUrl: string;
		bridgeScript: string;
		bridgeBootstrap: string;
		annotationCss: string;
	};
}): Promise<AnnotateServerResult> {
	const sessionRoot = (): string => options.agentCwd ?? process.cwd();
	// The daily ping (server/daily-ping.ts): in the background, never awaited.
	schedulePiDailyPing(options.mode === "annotate-last" ? "last" : "annotate");
	// Remote hard-off, defense in depth behind the command-side check: a live
	// proxy relays the user's authenticated dev app, so it must never coexist
	// with a beyond-loopback annotate bind. No override env var exists on
	// purpose (mirrors packages/server/annotate.ts).
	if (options.liveApp && isRemoteSession()) {
		throw new Error("Live app annotation is unavailable in remote mode");
	}

	// Several files reviewed as one: mirror of packages/server/annotate.ts.
	const bundleFiles = options.mode === "annotate-bundle" ? [...(options.bundleFiles ?? [])] : null;
	if (bundleFiles && bundleFiles.length < 2) {
		throw new Error("An annotate bundle needs at least two files");
	}
	const bundlePaths = bundleFiles ? bundleFiles.map((file) => file.path) : [];
	const bundleRoot = bundleFiles ? annotateBundleRoot(bundlePaths) : null;

	const gitUser = detectGitUser();
	const sharingEnabled =
		options.sharingEnabled ?? resolveSharingEnabled(loadConfig());
	const shareBaseUrl =
		(options.shareBaseUrl ?? process.env.PLANNOTATOR_SHARE_URL) || undefined;
	const pasteApiUrl =
		(options.pasteApiUrl ?? process.env.PLANNOTATOR_PASTE_URL) || undefined;

	let resolveDecision!: (result: {
		feedback: string;
		annotations: unknown[];
		exit?: boolean;
		approved?: boolean;
		selectedMessageId?: string;
		feedbackScope?: "message" | "messages";
		/** A Done with nothing to send (see isNothingToSendFeedbackBody). */
		nothingToSend?: boolean;
		/** An `exit` that keeps the draft: the host closed the session ("agent"),
		 *  or the gate's tab went away with no decision and the client lease
		 *  expired ("tab"). */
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
		/** A Done with nothing to send (see isNothingToSendFeedbackBody). */
		nothingToSend?: boolean;
		/** An `exit` that keeps the draft: the host closed the session ("agent"),
		 *  or the gate's tab went away with no decision and the client lease
		 *  expired ("tab"). */
		closedBy?: "agent" | "tab";
		/** With `closedBy`: the reviewer's unsent comments kept in the draft. */
		unsentAnnotations?: number;
	}>((r) => {
		resolveDecision = r;
	});

	// Every decision producer goes through this: connected tabs and the client
	// lease below race, and a producer that loses must not delete the reviewer's
	// draft or report success for an outcome the caller never received.
	const decision = createAnnotateDecisionSettler(resolveDecision);
	// Stale-tab guard (packages/core/server-session.ts): advertised on
	// /api/plan and echoed by every decision; a different nonce is refused
	// with 409 session_mismatch before anything settles. Missing is accepted.
	const serverSession = createServerSessionNonce();
	// Save to Notion uses the server's NOTION_TOKEN, so it is offered only on this computer.
	const notionAvailable = isNotionAvailable(isRemoteSession());
	// Hover cards for issue, PR and MR links (ref-cards.ts): nothing runs until a card is asked for.
	const refCards = createPiRefCards(options.refRunner);
	const sendAlreadyDecided = (res: import("node:http").ServerResponse): void => {
		json(res, { error: "This review session has already been decided.", code: "already_decided" }, 409);
	};

	// Last-client abandonment lease: once the tab's client-lease stream
	// disconnects (as reported by the transport) and stays disconnected for the
	// grace period with no reconnect, the decision resolves as dismissed
	// instead of hanging the Pi orchestration forever. Grace timing is bounded
	// only for clean disconnects; abrupt/half-open connection loss is detected
	// on a best-effort basis by the transport and can take longer than
	// graceMs to be noticed at all. See packages/shared/annotate-client-lease.ts
	// (vendored to generated/annotate-client-lease.ts by vendor.sh).
	const clientLeaseGraceMs = options.clientLeaseTestOverrides?.graceMs ?? ANNOTATE_CLIENT_LEASE_GRACE_MS;
	const clientLeaseHeartbeatMs = options.clientLeaseTestOverrides?.heartbeatMs ?? ANNOTATE_CLIENT_LEASE_HEARTBEAT_MS;

	// Diagram sources (.mmd/.mermaid/.dot/.gv) and AsciiDoc (.adoc) render
	// through their own engine rather than the markdown pipeline: the document body stays the
	// raw file text and /api/plan names the engine in `renderAs`. Mirrors
	// packages/server/annotate.ts; the decision itself is shared and pure.
	const documentRenderKind = annotateDocumentRenderKind({
		filePath: options.filePath,
		mode: options.mode || "annotate",
		renderHtml: options.renderHtml,
		sourceConverted: options.sourceConverted,
	});
	// Marked closedBy "tab", as on Bun: an accidental close, not the reviewer's Close.
	const clientLease = createAnnotateClientLeaseTracker(
		() => decision.settle({ feedback: "", annotations: [], exit: true, closedBy: "tab" }),
		{ graceMs: clientLeaseGraceMs },
	);

	// Draft identity. Content-derived for the modes that HAVE content, and
	// path-derived for the modes that do not: a live app session resolves
	// `markdown` to "" by construction (the page lives behind the proxy), so
	// its target is its identity — hashing the empty body would give every
	// live session on the machine one shared draft slot. Folder sessions key
	// by folder path for the same reason. liveAppDraftIdentity is the shared
	// normalization, so Bun and Pi sessions key the same target identically.
	const draftSource =
		options.mode === "annotate-app" && options.liveApp
			? `annotate-app\0${liveAppDraftIdentity(options.liveApp.targetUrl)}`
			: options.mode === "annotate-folder" && options.folderPath
				? `folder:${resolvePath(options.folderPath)}`
				: bundleFiles
					? `bundle:\0${bundlePaths.join("\0")}`
					: options.renderHtml && options.rawHtml ? options.rawHtml : options.markdown;
	// Drafts follow the file as well as its text: mirror of the Bun server
	// (packages/server/annotate.ts), logic in annotate-draft.ts. Not governed
	// by PLANNOTATOR_ANNOTATE_HISTORY: drafts are crash recovery.
	const draftFilePath = annotateDraftFilePath({
		mode: options.mode || "annotate",
		filePath: options.filePath,
	});
	// A URL or the last message has no file of its own, but its linked
	// documents do: per-document copies (with the index, #1545), as on Bun.
	const rootlessDocuments = annotateSessionHasRootlessDocuments({
		mode: options.mode || "annotate",
		filePath: options.filePath,
	});
	const annotateDrafts = createAnnotateDraftSession({
		draftSource,
		filePath: draftFilePath,
		documents:
			draftFilePath !== null || (options.mode === "annotate-folder" && options.folderPath) || bundleFiles || rootlessDocuments
				? {
						isAllowed: (path, anyPath) => isDocServeAllowed(path, null, getReferenceRootPaths(), anyPath),
					}
				: null,
	});

	// Host-only session control: mirrors packages/server/annotate.ts. Closing
	// is the reviewer's Close, marked closedBy "agent", WITHOUT deleting the
	// draft or archiving a decision the reviewer never made.
	const hostControlToken = resolveHostControlToken(options.hostControlToken);
	const hostDocuments = (): string[] =>
		options.mode === "annotate-last"
			? []
			: options.mode === "annotate-folder" && options.folderPath
				? [options.folderPath]
				: bundleFiles
					? [...bundlePaths]
					: options.mode === "annotate-app" && options.liveApp
					? [options.liveApp.targetUrl]
					: options.filePath ? [options.filePath] : [];
	const hostControl: HostControl = {
		status: () => ({
			kind: options.mode === "annotate-last" ? "annotate-last" : "annotate",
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

	// Per-file version history → powers the native version diff in annotate mode.
	// Unlike the plan flow (slug = first-heading + date), annotate keys history by
	// file path so re-opening the same file groups its versions across edits even
	// when headings change. Diff content is the markdown, or the raw HTML source
	// when rendering HTML. Only single local files (not URLs/folders/messages).
	const annotateProjectName = options.project ?? "_unknown";
	// A `.env` file the person named (isSecretEnvPath) keeps nothing in the data
	// dir: no version copy, no submit record, no feedback archive entry.
	const annotateHistoryEnabled = resolveAnnotateHistory(loadConfig()) && !((options.mode ?? "annotate") === "annotate" && isSecretEnvPath(options.filePath));
	// Single local file sessions are the only ones this eager gate covers.
	// URL, agent-message, and live-app sessions never write session content to
	// the data dir. Folder sessions do participate in per-file version history,
	// but lazily through /api/doc (see computeFolderAnnotateHistory below), not
	// here. The durable submit records stay single-local-file only. The
	// mode === "annotate" check is deliberate and explicit: "annotate-app"
	// (whose filePath is URL-shaped anyway) must never become history-eligible
	// by accident.
	const singleFileLocalAnnotate =
		(options.mode || "annotate") === "annotate" && !/^https?:\/\//i.test(options.filePath);
	let annotateHistory: AnnotateHistoryResult | null = null;
	{
		const historyContent = options.renderHtml && options.rawHtml ? options.rawHtml : options.markdown;
		const eligible =
			singleFileLocalAnnotate &&
			historyContent.length > 0 &&
			annotateHistoryEnabled;
		// History is an enhancement, never a gate: a read-only/full data dir
		// must degrade to stateless annotate (no version diff), not fail the
		// whole session before the UI ever opens. (computeAnnotateHistory never
		// throws — it logs and returns null on any storage error.)
		if (eligible) {
			annotateHistory = computeAnnotateHistory(annotateProjectName, resolvePath(options.filePath), historyContent);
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
		// Leave an empty file uncached so its first content can still become version one.
		if (content.length === 0) return null;
		const full = computeAnnotateHistory(annotateProjectName, resolvedFilePath, content);
		const result: FolderAnnotateHistory | null = full
			? { slug: full.slug, previousPlan: full.previousPlan, versionInfo: full.versionInfo }
			: null;
		folderAnnotateHistoryCache.set(resolvedFilePath, result);
		return result;
	}
	// A bundle saves each text file's version history when it opens (mirrors
	// packages/server/annotate.ts).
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
	// --- Durable feedback archive (Node mirror of packages/server/annotate.ts) ---
	//
	// Unlike the legacy #678 record above, the archive covers EVERY annotate
	// session type: it stores what the reviewer submitted, not a copy of the
	// annotated document. Both gates apply — PLANNOTATOR_ANNOTATE_HISTORY=0
	// still means "no annotate content in the data dir at all", and submitted
	// feedback quotes that content, so the fully-stateless annotate promise
	// stays verbatim true.
	const annotateFeedbackSurface: FeedbackSurface =
		options.mode === "annotate-app"
			? "annotate-app"
			: options.mode === "annotate-last"
				? "annotate-last"
				: options.mode === "annotate-folder"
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
		const isUrlTarget = /^https?:\/\//i.test(options.filePath);
		return (
			appendFeedbackRecord({
				project: annotateProjectName,
				origin: options.origin,
				surface: annotateFeedbackSurface,
				decision,
				target:
					options.mode === "annotate-app" && options.liveApp
						? { url: options.liveApp.targetUrl }
						: bundleFiles
							? { documents: annotateBundleDocumentCounts(bundlePaths, annotationList) }
							: isUrlTarget
							? { url: options.filePath }
							: options.mode === "annotate-last"
								? { filePath: options.filePath }
								: { filePath: resolvePath(options.filePath) },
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
					sessionPath: resolvePath(options.filePath),
					feedback: feedbackText,
					annotations: annotationList,
					approved,
				}) !== null;
		}
		// A failed write only holds the draft back when there was content to lose.
		return legacyDurable && (archived || !hasContent);
	};

	// Repo identity follows the annotated source when it is on disk and in a repo.
	// A source outside any repo and rootless sessions (URLs, agent messages, live
	// apps) keep the session's folder.
	const repoInfoCwd =
		options.mode === "annotate-folder" && options.folderPath
			? options.folderPath
			: bundleRoot ?? (draftFilePath ? dirname(draftFilePath) : undefined);
	const repoInfo = getSourceRepoInfo(repoInfoCwd, sessionRoot());

	const externalAnnotations = createExternalAnnotationHandler("plan");
	// Set once bound: "Ask this session" answers only a loopback Host with this port.
	let boundPort: number | undefined;
	const aiRuntime = resolveAIEnabled() ? await createPiAIRuntime({ cwd: sessionRoot(), sessionBridge: options.sessionBridge, getServerPort: () => boundPort, ...(options.liveApp ? { localHostname: null } : {}) }) : null;
	const htmlAssets = createHtmlAssetRegistry(
		options.mode === "annotate-folder" ? options.folderPath : undefined,
		(htmlFilePath) => isPathAllowed(htmlFilePath, getReferenceRootPaths()),
		isThisMachineRequest,
	);
	let agentTerminalCapability: AgentTerminalCapability = {
		enabled: false,
		reason: "unsupported-runtime",
	};
	// Per request once the bridge exists: an SSH session offers the terminal to its own tunnel only.
	let agentTerminalCapabilityFor = (_req: IncomingMessage): AgentTerminalCapability => agentTerminalCapability;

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
		options.renderHtml && options.rawHtml && !/^https?:\/\//i.test(options.filePath)
			? resolvePath(options.filePath)
			: null;
	type RootHtmlRead =
		| { kind: "current"; html: string }
		| { kind: "snapshot"; reason: "missing" | "too-large" | "unreadable" };
	function readRootHtml(): RootHtmlRead | null {
		if (!rootHtmlSourcePath) return null;
		// A present-but-unreadable root (permissions revoked, the path replaced
		// by a directory) is the same fallback as a missing one: the startup
		// snapshot, with its version diff. The read must never throw out of the
		// request handler: an unhandled rejection there leaves /api/plan
		// unanswered and the tab hangs on reload.
		try {
			if (!existsSync(rootHtmlSourcePath)) return { kind: "snapshot", reason: "missing" };
			if (statSync(rootHtmlSourcePath).size > MAX_ANNOTATABLE_FILE_BYTES) {
				return { kind: "snapshot", reason: "too-large" };
			}
			return { kind: "current", html: readFileSync(rootHtmlSourcePath, "utf-8") };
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
							? { diffHtml: htmlAssets.rewriteHtml(htmlDiff(rootHistory.previousPlan, currentHtml), options.filePath) }
							: {}),
					}),
			  }
			: undefined;

	/** `thisMachine`: the reader may share an HTML document from anywhere, as /api/doc serves it (#2291). */
	function handleShareHtml(res: import("node:http").ServerResponse, url: URL, thisMachine: boolean): void {
		if (/^https?:\/\//i.test(options.filePath)) {
			json(res, { error: "Raw HTML sharing is unavailable for URL annotations" }, 400);
			return;
		}

		const sourcePath = resolvePath(options.filePath);
		const requestedPath = url.searchParams.get("path")
			? resolvePath(url.searchParams.get("path")!)
			: sourcePath;
		if (!/\.html?$/i.test(requestedPath)) {
			json(res, { error: "Share HTML is only available for HTML documents" }, 400);
			return;
		}
		const isRoot = rootHtmlSourcePath !== null && requestedPath === rootHtmlSourcePath;
		// The same gate as /api/doc: the reference roots for a reader off this
		// machine, a document anywhere for a page on it, the real file's type.
		if (!isRoot && !isDocServeAllowed(requestedPath, null, getReferenceRootPaths(), thisMachine)) {
			json(res, { error: "Access denied" }, 403);
			return;
		}

		try {
			let htmlContent: string;
			if (isRoot) {
				const read = readRootHtml();
				if (read?.kind === "snapshot" && read.reason === "too-large") {
					json(res, { error: "File too large to share (max 2MB)" }, 413);
					return;
				}
				htmlContent = read?.kind === "current" ? read.html : options.rawHtml!;
			} else {
				const state = htmlAssetFileState(requestedPath, MAX_ANNOTATABLE_FILE_BYTES);
				if (state === "missing") return json(res, { error: "File not found" }, 404);
				if (state === "not-file") return json(res, { error: "Not a regular file" }, 403);
				if (state === "too-large") return json(res, { error: "File too large to share (max 2MB)" }, 413);
				htmlContent = readFileSync(requestedPath, "utf-8");
			}
			json(res, { shareHtml: htmlAssets.inlineHtml(htmlContent, requestedPath) });
		} catch {
			json(res, { error: "Failed to prepare share HTML" }, 500);
		}
	}

	const sourceMode = options.mode || "annotate";
	const singleFileSourceSaveEligible =
		sourceMode === "annotate" &&
		!options.sourceConverted &&
		!(options.renderHtml && options.rawHtml) &&
		!/^https?:\/\//i.test(options.filePath);
	const initialSingleFileSourceSave = singleFileSourceSaveEligible
		? createSourceSaveCapability("single-file", options.filePath)
		: null;
	const initialSingleFileSourcePath = singleFileSourceSaveEligible
		? initialSingleFileSourceSave?.enabled
			? initialSingleFileSourceSave.path
			: resolveUserPath(options.filePath)
		: null;
	// The file a live version save (#2037) reads and keys history by: the same
	// resolved path the open-time save used, so both land in one history.
	const liveVersionFilePath = annotateLiveVersionFilePath({
		sourceSaveEligible: singleFileSourceSaveEligible && singleFileLocalAnnotate,
		resolvedFilePath: resolvePath(options.filePath),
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
		const mode = options.mode || "annotate";
		if (mode === "annotate-last") {
			return { plan: options.markdown, sourceSave: disabledSourceSave("message-mode") };
		}
		if (mode === "annotate-folder" || bundleFiles) {
			return { plan: options.markdown, sourceSave: disabledSourceSave("folder-mode") };
		}
		if (options.renderHtml && options.rawHtml) {
			return { plan: options.markdown, sourceSave: disabledSourceSave("html-render") };
		}
		if (options.sourceConverted) {
			return { plan: options.markdown, sourceSave: disabledSourceSave("converted-source") };
		}
		if (/^https?:\/\//i.test(options.filePath)) {
			return { plan: options.markdown, sourceSave: disabledSourceSave("not-local-file") };
		}

		const sourceSave = createSourceSaveCapability("single-file", initialSingleFileSourcePath ?? options.filePath);
		if (!sourceSave.enabled) {
			if (sourceSave.reason === "missing-file" && initialSingleFileSourcePath) {
				const missingSourceSave = createSourceSaveCapabilityFromText("single-file", initialSingleFileSourcePath, options.markdown);
				if (missingSourceSave.enabled) {
					return { plan: options.markdown, sourceSave: missingSourceSave };
				}
			}
			return { plan: options.markdown, sourceSave };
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
			return { plan: options.markdown, sourceSave: disabledSourceSave("unreadable-file") };
		}
	};

	const getReferenceRootPaths = () => getAnnotateReferenceRootPaths({
		cwd: sessionRoot(),
		mode: options.mode || "annotate",
		filePath: options.filePath,
		folderPath: options.folderPath,
		initialSingleFileSourcePath,
		bundlePaths,
	});

	// Live app session state, populated after the annotate port is known (the
	// editor origins carry the port) and before the URL is returned to the
	// caller for advertisement.
	let liveProxy: LiveAppProxy | null = null;
	let liveSessionToken = "";
	let liveAppUrl = "";

	const app = openPackedApp(options.htmlContent, { page: (html) => customThemesPage(html) });
	const requestHostGuard = createRequestHostGuard();
	// The launch switch's reader (generated/launch-switch.ts): in the background, never awaited.
	piLaunchSwitch().start();
	const server = createServer(async (req, res) => {
		// Host allowlist first, before any route (request-host-guard.ts).
		if (requestHostGuard.refuse(req, res)) return;
		// Then no write from another site, before any route (request-origin-guard.ts).
		if (refuseCrossOriginWrite(req, res)) return;
		const url = requestUrl(req);

		if (handleHostControl(req, res, url, { token: hostControlToken, getServerPort: () => boundPort, control: hostControl })) return;
		if (await handleRefCards(req, res, url, refCards, serverSession)) return;
		if (refuseReferenceRead(req, res, url, getReferenceRootPaths)) return;
		if (await externalAnnotations.handle(req, res, url)) return;
		if (url.pathname.startsWith("/api/ai/") && await handlePiAIRequest(req, res, url, aiRuntime)) return;

		// API: Client-lease SSE — see generated/annotate-client-lease.ts.
		// Only local direct structured annotate gates advertise and serve
		// this; other sessions get a 404.
		if (url.pathname === ANNOTATE_CLIENT_LEASE_STREAM_PATH && req.method === "GET") {
			if (!options.clientLeaseSupported) {
				res.writeHead(404);
				res.end("Client lease unavailable");
				return;
			}

			res.writeHead(200, {
				"Content-Type": "text/event-stream",
				"Cache-Control": "no-cache",
				Connection: "keep-alive",
			});
			res.setTimeout(0);

			const session = createAnnotateClientLeaseStreamSession({
				tracker: clientLease,
				heartbeatMs: clientLeaseHeartbeatMs,
				write: (chunk) => {
					res.write(chunk);
				},
				endStream: () => res.end(),
			});

			// `req.on("close")` reliably fires on client disconnect; `res.on("close")`
			// is registered too as defense-in-depth for Node runtimes/versions where
			// only the response object emits it. `session.close()` is idempotent so a
			// double-fire is harmless.
			req.on("close", () => session.close());
			res.on("close", () => session.close());

			return;
		}

		if (url.pathname === "/api/plan" && req.method === "GET" && options.mode === "annotate-app" && options.liveApp) {
			// Live app session: no rawHtml, no renderAs, no version fields,
			// sharing off. The client frames appUrl (the loopback proxy) and
			// authenticates the bridge with liveToken. Mirrors the Bun
			// server's annotate-app payload (packages/server/annotate.ts).
			json(res, {
				plan: "",
				origin: options.origin ?? "pi",
				mode: options.mode,
				filePath: options.filePath,
				sourceInfo: options.sourceInfo ?? options.liveApp.targetUrl,
				appUrl: liveAppUrl,
				targetUrl: options.liveApp.targetUrl,
				liveToken: liveSessionToken,
				serverSession,
				gate: options.gate ?? false,
				approvalNotesSupported: options.approvalNotesSupported ?? false,
				clientLease: options.clientLeaseSupported
					? { enabled: true as const, reconnectGraceMs: clientLeaseGraceMs }
					: { enabled: false as const },
				sharingEnabled: false,
				convertHtml: false,
				repoInfo,
				projectRoot: sessionRoot(),
				serverConfig: getServerConfig(gitUser, currentPiHost(), { cookieHost: !isRemoteSession() }),
				...piUpdateAdvert(options.origin),
				agentTerminal: agentTerminalCapabilityFor(req),
				feedbackTemplates: {
					fileFeedback: getAnnotateFileFeedbackTemplate(
						(options.origin ?? "pi") as PromptRuntime,
					),
					messageFeedback: getAnnotateMessageFeedbackTemplate(
						(options.origin ?? "pi") as PromptRuntime,
					),
				},
			});
		} else if (url.pathname === "/api/plan" && req.method === "GET") {
			// Local rendered-HTML roots serve their current bytes (see
			// readRootHtml); every other session serves what it started with.
			const rootRead = readRootHtml();
			const servedHtml = rootRead?.kind === "current" ? rootRead.html : options.rawHtml;
			// The version-diff fields describe the SAVED baseline: previousPlan
			// and versionInfo name the version history saved at startup, which
			// stays the correct "previous version" however often the file is
			// edited afterwards. When the served bytes differ from the startup
			// snapshot the diff is RECOMPUTED against them (htmlDiff is pure,
			// and a GET never writes history), so a tab reload after an agent
			// edit keeps the "Show changes" toggle instead of losing it for
			// the rest of the session. The in-app Refresh reads the same
			// fields off /api/doc (rootHtmlVersionDiff), so refresh and
			// reload converge on the same state. Mirrors packages/server/annotate.ts.
			const servedIsSnapshot = servedHtml === options.rawHtml;
			const displayRawHtml = options.renderHtml && servedHtml
				? htmlAssets.rewriteHtml(servedHtml, options.filePath)
				: undefined;
			// For HTML, render the version diff as the real page with inline
			// <ins>/<del> highlights (tag-aware htmlDiff), asset-rewritten the
			// same way as the live page so it renders identically.
			const diffHtml =
				options.renderHtml && servedHtml && annotateHistory?.previousPlan
					? htmlAssets.rewriteHtml(htmlDiff(annotateHistory.previousPlan, servedHtml), options.filePath)
					: undefined;
			const primarySource = getPrimarySource();
			json(res, {
				plan: primarySource.plan,
				origin: options.origin ?? "pi",
				mode: options.mode || "annotate",
				filePath: options.filePath,
				sourceInfo: options.sourceInfo,
				sourceConverted: options.sourceConverted ?? false,
				sourceSave: primarySource.sourceSave,
				serverSession,
				gate: options.gate ?? false,
				approvalNotesSupported: options.approvalNotesSupported ?? false,
				clientLease: options.clientLeaseSupported
					? { enabled: true as const, reconnectGraceMs: clientLeaseGraceMs }
					: { enabled: false as const },
				renderAs: displayRawHtml ? 'html' : documentRenderKind ?? 'markdown',
				...(displayRawHtml ? { rawHtml: displayRawHtml } : {}),
				...(diffHtml ? { diffHtml } : {}),
				convertHtml: options.convertHtml ?? false,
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
				projectRoot: options.folderPath || bundleRoot || sessionRoot(),
				// The bundle's files in review order (annotate-bundle only).
				...(bundleFiles ? { bundle: bundleFiles } : {}),
				...(notionAvailable ? { notion: true } : {}),
				// Extra extensions the user registered as markdown (#1307).
				// The renderer needs them to linkify relative/wiki links to
				// sibling docs the same way it linkifies .md ones.
				markdownExtensions: getExtraMarkdownExtensions(),
				...(annotateDrafts.documentsEnabled ? { documentDrafts: true } : {}),
				serverConfig: getServerConfig(gitUser, currentPiHost(), { cookieHost: !isRemoteSession() }),
				...piUpdateAdvert(options.origin),
				agentTerminal: agentTerminalCapabilityFor(req),
				...(options.recentMessages ? { recentMessages: options.recentMessages } : {}),
				// Resolved copy-wrapper templates (config-aware, placeholders
				// intact) so clipboard Copy matches what Send Feedback produces
				// instead of the plan-deny wrap (#1107). Resolved per request so
				// config edits mid-session behave like Send Feedback (which
				// resolves at submit time).
				feedbackTemplates: {
					fileFeedback: getAnnotateFileFeedbackTemplate(
						(options.origin ?? "pi") as PromptRuntime,
					),
					messageFeedback: getAnnotateMessageFeedbackTemplate(
						(options.origin ?? "pi") as PromptRuntime,
					),
				},
			});
		} else if (url.pathname === "/api/plan/version" && req.method === "GET") {
			// Reads a stored copy of any document /api/doc serves, so the same site rule.
			if (!isSameOriginRequest(req)) {
				json(res, crossOriginRefusalBody(), 403);
				return;
			}
			// fetch a specific version of the annotated file (version diff base picker)
			//
			// Folder sessions pass `?path=` (optionally `&base=`) to identify which
			// file's history to read, resolved and containment-checked exactly like
			// /api/doc; the slug is always derived server-side from that resolved
			// path — a client-supplied slug is never accepted, since the history
			// lookup joins it into a filesystem path unsanitized. Without `path`,
			// behavior is unchanged: the single session's own history is used.
			const pathParam = url.searchParams.get("path");
			let slug: string;
			if (pathParam !== null) {
				const resolved = resolveAllowedDocPath(pathParam, url.searchParams.get("base"), {
					rootPaths: getReferenceRootPaths(),
					anyPath: isThisMachineRequest(req),
				});
				if (resolved.kind === "denied") {
					json(res, { error: "Access denied: path is outside project root" }, 403);
					return;
				}
				slug = deriveAnnotateHistorySlug(resolved.path);
				if (getVersionCount(annotateProjectName, slug) === 0) {
					json(res, { error: "No version history" }, 404);
					return;
				}
			} else {
				if (!annotateHistory) {
					json(res, { error: "No version history" }, 404);
					return;
				}
				slug = annotateHistory.slug;
			}
			const vParam = url.searchParams.get("v");
			const v = vParam ? parseInt(vParam, 10) : NaN;
			if (isNaN(v) || v < 1) {
				json(res, { error: "Invalid version number" }, 400);
				return;
			}
			const content = getPlanVersion(annotateProjectName, slug, v);
			if (content === null) {
				json(res, { error: "Version not found" }, 404);
				return;
			}
			json(res, { plan: content, version: v });
		} else if (url.pathname === "/api/plan/versions" && req.method === "GET") {
			if (!isSameOriginRequest(req)) {
				json(res, crossOriginRefusalBody(), 403);
				return;
			}
			// list all stored versions of the annotated file (Version Browser)
			// Same `?path=`/`&base=` parameterization as /api/plan/version above.
			const pathParam = url.searchParams.get("path");
			if (pathParam !== null) {
				const resolved = resolveAllowedDocPath(pathParam, url.searchParams.get("base"), {
					rootPaths: getReferenceRootPaths(),
					anyPath: isThisMachineRequest(req),
				});
				if (resolved.kind === "denied") {
					json(res, { error: "Access denied: path is outside project root" }, 403);
					return;
				}
				const slug = deriveAnnotateHistorySlug(resolved.path);
				const versions = listVersions(annotateProjectName, slug);
				json(res, {
					project: annotateProjectName,
					slug: versions.length > 0 ? slug : null,
					versions,
				});
				return;
			}
			if (!annotateHistory) {
				json(res, { project: annotateProjectName, slug: null, versions: [] });
				return;
			}
			json(res, {
				project: annotateProjectName,
				slug: annotateHistory.slug,
				versions: listVersions(annotateProjectName, annotateHistory.slug),
			});
		} else if (url.pathname === "/api/plan/vscode-diff" && req.method === "POST") {
			// Open the version diff in VS Code (#4853); mirrors the Bun annotate
			// server. Opens an editor on this machine: another site's page and a
			// stale tab are refused.
			if (!isSameOriginRequest(req)) {
				json(res, crossOriginRefusalBody(), 403);
				return;
			}
			const body = await parseBody(req);
			if (checkServerSession(body, serverSession) === "mismatch") {
				json(res, serverSessionMismatchBody(), 409);
				return;
			}
			let slug: string | null = annotateHistory?.slug ?? null;
			if (typeof body.path === "string") {
				const resolved = resolveAllowedDocPath(body.path, typeof body.base === "string" ? body.base : null, {
					rootPaths: getReferenceRootPaths(),
					anyPath: isThisMachineRequest(req),
				});
				if (resolved.kind === "denied") {
					json(res, { error: "Access denied: path is outside project root" }, 403);
					return;
				}
				slug = deriveAnnotateHistorySlug(resolved.path);
			}
			const files = annotateVscodeDiffFiles(annotateProjectName, slug, body.baseVersion);
			if (!files.ok) {
				json(res, { error: files.error }, files.status);
				return;
			}
			const result = await openEditorDiff(files.basePath, files.currentPath);
			if ("error" in result) {
				json(res, { error: result.error }, 500);
				return;
			}
			json(res, { ok: true });
		} else if (url.pathname === ANNOTATE_LIVE_VERSION_PATH && req.method === "POST") {
			// Save the file as it is on disk now as a version (#2037); mirrors
			// the Bun annotate server (annotate-live-version.ts decides).
			const outcome = saveAnnotateLiveVersion(await parseBody(req), {
				serverSession,
				historyEnabled: annotateHistoryEnabled,
				resolvedFilePath: liveVersionFilePath,
				project: annotateProjectName,
			});
			if (outcome.status === 200) annotateHistory = outcome.history;
			json(res, outcome.body, outcome.status);
		} else if (url.pathname === "/api/share-html" && req.method === "GET") {
			// A page on this machine shares from anywhere (#2291), so no other site may.
			if (!isSameOriginRequest(req)) {
				json(res, crossOriginRefusalBody(), 403);
				return;
			}
			handleShareHtml(res, url, isThisMachineRequest(req));
		} else if (url.pathname === "/api/config" && req.method === "POST") {
			if (!isSameOriginOrNoOrigin(req.headers.origin ?? null, req.headers.host ?? "", req.headers["sec-fetch-site"])) {
				json(res, { error: "Cross-origin config writes are not allowed" }, 403);
				return;
			}
			try {
				const body = (await parseBody(req)) as { agentSwitch?: unknown; displayName?: string; diffOptions?: Record<string, unknown>; displayOptions?: unknown; theme?: Record<string, unknown>; favicon?: FaviconStyle; autoUpdate?: unknown; updateCheck?: unknown; agentTool?: unknown; conventionalComments?: boolean; quickLabels?: unknown[] | null; agentTerminalSide?: unknown; agentTerminalDefaultAgent?: unknown };
				const toSave: Record<string, unknown> = {};
				// OpenCode's agent switch (#1390): a known shape or nothing is saved.
				const agentSwitch = agentSwitchConfigToSave(body);
				if (agentSwitch === null) return json(res, { error: "Invalid agentSwitch" }, 400);
				if (agentSwitch !== undefined) toSave.agentSwitch = agentSwitch;
				if (body.displayName !== undefined) toSave.displayName = body.displayName;
				if (body.diffOptions !== undefined) toSave.diffOptions = body.diffOptions;
				// The plan / annotate Display settings and the markdown selection mode: a plain object or nothing is saved.
				if (body.displayOptions !== undefined) {
					const displayOptions = parseDisplayOptionsConfig(body.displayOptions);
					if (!displayOptions) return json(res, { error: "Invalid displayOptions" }, 400);
					toSave.displayOptions = displayOptions;
				}
				if (body.theme !== undefined) toSave.theme = body.theme;
				if (isFaviconStyle(body.favicon)) toSave.favicon = body.favicon;
				if (typeof body.autoUpdate === "boolean") toSave.autoUpdate = body.autoUpdate;
				if (typeof body.updateCheck === "boolean") toSave.updateCheck = body.updateCheck;
				// The agent tool switch: boolean only; it applies to the next session.
				if (typeof body.agentTool === "boolean") toSave.agentTool = body.agentTool;
				if (body.conventionalComments !== undefined) toSave.conventionalComments = body.conventionalComments;
				if (body.quickLabels !== undefined) toSave.quickLabels = body.quickLabels;
				if (isAgentTerminalSide(body.agentTerminalSide)) toSave.agentTerminalSide = body.agentTerminalSide;
				if (typeof body.agentTerminalDefaultAgent === "string") toSave.agentTerminalDefaultAgent = body.agentTerminalDefaultAgent;
				// The cookie switch (#2184): its own write, which never replaces another urlHost;
				// refused in remote mode.
				const cookieHostWrite = cookieHostConfigWrite((body as { cookieHost?: unknown }).cookieHost, isRemoteSession());
				if (cookieHostWrite && cookieHostWrite.status !== 200) return json(res, cookieHostWrite.body, cookieHostWrite.status);
				if (Object.keys(toSave).length > 0 && !saveConfig(toSave as Parameters<typeof saveConfig>[0])) return json(res, { error: "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it." }, 500);
				if (agentToolSaveFailed(toSave)) return json(res, { error: "Could not save the setting to config.json." }, 500);
				// The one-time dialogs seen (#1052), after the settings: a failure only warns, never fails the request.
				saveFirstRunSeen((body as { firstRunSeen?: unknown }).firstRunSeen);
				json(res, cookieHostWrite ? cookieHostWrite.body : { ok: true });
			} catch {
				json(res, { error: "Invalid request" }, 400);
			}
		} else if (url.pathname.startsWith("/api/star-ask/")) {
			// The "Star the repo" ask on the done screen (generated/star-ask.ts).
			if (!(await handleStarAskRequest(req, res, url, "annotate", isRemoteSession()))) handleApiNotFound(res, url.pathname);
		} else if (await handleUsageCountRequest(req, res, url, "annotate")) {
			// The toolbar's counts for the anonymous usage totals (generated/usage-report.ts).
		} else if (url.pathname.startsWith("/api/launch-switch/")) {
			// The launch switch's one-time dialog (generated/launch-switch.ts).
			if (!(await handleLaunchSwitchRequest(req, res, url))) handleApiNotFound(res, url.pathname);
		} else if (url.pathname === "/api/image") {
			handleImageRequest(res, url, sessionRoot());
		} else if (url.pathname === "/api/annotate-media" && req.method === "GET") {
			handleAnnotateMediaRequest(req, res, url, servedMediaDocuments);
		} else if (htmlAssets.handle(req, res, url)) {
			return;
		} else if (url.pathname === "/api/upload" && req.method === "POST") {
			await handleUploadRequest(req, res);
		} else if (url.pathname === "/api/open-in/apps" && req.method === "GET") {
			// Remote/headless sessions can't open apps on the user's machine, and
			// URL annotations have no local file to reveal — report unavailable so
			// the UI hides the control entirely.
			const urlSource = /^https?:\/\//i.test(options.filePath);
			if (isRemoteSession() || urlSource) {
				json(res, { available: false, apps: [] });
				return;
			}
			json(res, { available: true, apps: getAvailableOpenInApps() });
		} else if (url.pathname === "/api/open-in" && req.method === "POST") {
			if (isRemoteSession() || /^https?:\/\//i.test(options.filePath)) {
				json(res, { ok: false, error: "Open in app is unavailable for this source" }, 400);
				return;
			}
			// Confine opens to the same reference roots /api/doc serves from,
			// so any linked doc the user can view can also be opened.
			await handleOpenInRequest(req, res, { serverSession, resolveRoot: getReferenceRootPaths });
		} else if (url.pathname === "/api/draft") {
			if (req.method === "POST") {
				try {
					const result = annotateDrafts.saveRequest(await parseBody(req));
					json(res, result.body, result.status);
				} catch (err) {
					const message = err instanceof Error ? err.message : "Failed to save draft";
					console.error(`[draft] save failed: ${message}`);
					json(res, { error: message }, 500);
				}
			} else if (req.method === "DELETE") {
				annotateDrafts.remove(readDraftGenerationFromUrl(req));
				json(res, { ok: true });
			} else {
				const loaded = annotateDrafts.load();
				if (loaded.found) json(res, loaded.draft);
				else sendMissingDraft(res, loaded.draftGeneration);
			}
		} else if (url.pathname === "/api/draft/document") {
			if (req.method === "GET") {
				// A read marks the copy as this session's (and lists it in a
				// rootless session's index): a decision then clears it, so it
				// gets the writes' cross-site guard.
				if (!isSameOriginOrNoOrigin(req.headers.origin ?? null, req.headers.host ?? "", req.headers["sec-fetch-site"])) {
					json(res, crossOriginRefusalBody(), 403);
					return;
				}
				const result = annotateDrafts.loadDocument(url.searchParams.get("path"), url.searchParams.get("client"), isThisMachineRequest(req));
				json(res, result.body, result.status);
			} else if (req.method === "POST") {
				let body: unknown;
				try {
					body = await parseBody(req);
				} catch {
					json(res, { ok: false, error: "Invalid JSON" }, 400);
					return;
				}
				const result = annotateDrafts.saveDocuments(body, url.searchParams.get("client"), isThisMachineRequest(req));
				json(res, result.body, result.status);
			} else {
				json(res, { error: "Method not allowed" }, 405);
			}
		} else if (url.pathname === "/api/doc" && req.method === "GET") {
			// A tab on this machine reads any path (#2291), so no other site may.
			if (!isSameOriginRequest(req)) {
				json(res, crossOriginRefusalBody(), 403);
				return;
			}
			// Inject source file's directory as base for relative path resolution.
			// Skip for URL annotations — there's no local directory to resolve against.
			if (!url.searchParams.has("base") && options.filePath && !/^https?:\/\//i.test(options.filePath)) {
				url.searchParams.set(
					"base",
					options.mode === "annotate-folder" && options.folderPath
						? options.folderPath
						: bundleRoot ?? dirname(resolvePath(options.filePath)),
				);
			}
			if (options.convertHtml && !url.searchParams.has("convert")) {
				url.searchParams.set("convert", "1");
			}
			await handleDocRequest(res, url, {
				rewriteHtml: htmlAssets.rewriteHtml,
				sourceSaveFilePath: singleFileSourceSaveEligible
					? initialSingleFileSourcePath ?? options.filePath
					: undefined,
				sourceSaveFolderPath: options.mode === "annotate-folder" ? options.folderPath : undefined,
				sourceSaveBundlePaths: bundleSourceSavePaths ?? undefined,
				onSourceDocumentServed: (path) => openedSourceFilePaths.add(path),
				onDocumentServed: (path) => servedMediaDocuments.add(path),
				rootPaths: getReferenceRootPaths(),
				anyPath: isThisMachineRequest(req),
				annotateHistory:
					(options.mode === "annotate-folder" || bundleFiles) && annotateHistoryEnabled
						? { compute: computeFolderAnnotateHistory }
						: undefined,
				rootHtmlVersionDiff,
			});
		} else if (url.pathname === "/api/source/save" && req.method === "POST") {
			// Edit Mode writes the reviewer's files, so a page on another site
			// must never reach this (a preflight-free text/plain POST would).
			if (!isSameOriginOrNoOrigin(req.headers.origin ?? null, req.headers.host ?? "", req.headers["sec-fetch-site"])) {
				json(res, sourceSaveCrossOriginResponse(), 403);
				return;
			}
			let body: SourceSaveRequest;
			try {
				body = (await parseBody(req)) as unknown as SourceSaveRequest;
			} catch {
				json(res, { ok: false, code: "invalid-request", message: "Invalid JSON body." }, 400);
				return;
			}
			// Stale-tab guard: a tab left open on a reused port must not write
			// files for a session it never showed. Missing is accepted.
			if (checkServerSession(body, serverSession) === "mismatch") {
				json(res, serverSessionMismatchBody(), 409);
				return;
			}
			// Once the review is decided (feedback, approve, Close, or the
			// agent's close) a tab left open can no longer write the files:
			// the agent may already be editing them itself.
			if (decision.isSettled()) {
				json(res, sourceSaveDecidedResponse(), 409);
				return;
			}

			if (typeof body.text !== "string" || typeof body.baseHash !== "string") {
				json(res, { ok: false, code: "invalid-request", message: "Expected text and baseHash." }, 400);
				return;
			}

			let targetPath: string | null = null;
			if (singleFileSourceSaveEligible) {
				const capability = createSourceSaveCapability("single-file", initialSingleFileSourcePath ?? options.filePath);
				targetPath = capability.enabled ? capability.path : initialSingleFileSourcePath;
			} else if (options.mode === "annotate-folder" && options.folderPath && typeof body.path === "string") {
				targetPath = body.allowMissingBase
					? resolveFolderSourceFileForSave(body.path, options.folderPath)
					: resolveFolderSourceFile(body.path, options.folderPath);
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
				json(res, { ok: false, code: "not-writable", message: "This document cannot be saved to a file." }, 403);
				return;
			}

			const result = saveSourceFileAtomic(targetPath, body.text, body.baseHash, {
				allowMissingBase: body.allowMissingBase === true,
				missingBaseEol: body.baseEol,
				allowedRoot: options.mode === "annotate-folder" ? options.folderPath : undefined,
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
			json(res, result, status);
		} else if (url.pathname === "/api/doc/exists" && req.method === "POST") {
			await handleDocExistsRequest(res, req, { rootPaths: getReferenceRootPaths() });
		} else if (url.pathname === "/api/obsidian/vaults") {
			handleObsidianVaultsRequest(res);
		} else if (url.pathname === "/api/skills" && req.method === "GET") {
			handleReferenceSkillsRequest(res);
		} else if (url.pathname === "/api/skills/content" && req.method === "GET") {
			handleReferenceSkillContentRequest(res, url);
		} else if (url.pathname === "/api/reference/obsidian/files" && req.method === "GET") {
			handleObsidianFilesRequest(res, url);
		} else if (url.pathname === "/api/reference/obsidian/doc" && req.method === "GET") {
			handleObsidianDocRequest(res, url, isThisMachineRequest(req));
		} else if (url.pathname === "/api/reference/files" && req.method === "GET") {
			await handleFileBrowserRequest(res, url);
		} else if (url.pathname === "/api/reference/files/stream" && req.method === "GET") {
			handleFileBrowserStreamRequest(req, res, url);
			return;
		} else if (url.pathname === "/favicon.png" || url.pathname === "/favicon.ico") {
			handleFavicon(res, url.pathname);
		} else if (url.pathname === "/plannotator-themes.js" && req.method === "GET") {
			// The person's own themes, for the page's first frame (packages/shared/theme-files.ts).
			handleCustomThemesScript(res, url.searchParams);
		} else if (url.pathname === "/api/exit" && req.method === "POST") {
			// Exit posts carry no body: the nonce rides the query string.
			if (checkServerSession({ serverSession: url.searchParams.get("serverSession") ?? undefined }, serverSession) === "mismatch") {
				json(res, serverSessionMismatchBody(), 409);
				return;
			}
			if (!decision.settle({ feedback: "", annotations: [], exit: true })) {
				sendAlreadyDecided(res);
				return;
			}
			// Decision-only line — a dismissal has no content, so a failed
			// write must not change the legacy draft behavior.
			archiveAnnotateDecision("", [], "dismissed");
			annotateDrafts.settle(readDraftGenerationFromUrl(req), url.searchParams.get("client"));
			clientLease.cancel();
			json(res, { ok: true });
		} else if (url.pathname === "/api/approve" && req.method === "POST") {
			try {
				const body = await parseOptionalApprovalBody(req);
				if (
					(body.feedback !== undefined && typeof body.feedback !== "string") ||
					(body.annotations !== undefined && !Array.isArray(body.annotations)) ||
					(body.codeAnnotations !== undefined && !Array.isArray(body.codeAnnotations)) ||
					(body.draftGeneration !== undefined && typeof body.draftGeneration !== "number")
				) {
					json(res, { error: "Invalid approval body." }, 400);
					return;
				}
				if (checkServerSession(body, serverSession) === "mismatch") {
					json(res, serverSessionMismatchBody(), 409);
					return;
				}

				const approvalWon = decision.settle({
					feedback: (body.feedback as string | undefined) || "",
					annotations: (body.annotations as unknown[] | undefined) || [],
					approved: true,
					// Approval notes carry the same message scoping as /api/feedback —
					// without it, approve-with-notes in a multi-message annotate-last
					// session anchors to the last message instead of the one the
					// reviewer picked.
					selectedMessageId: typeof body.selectedMessageId === "string" ? body.selectedMessageId : undefined,
					feedbackScope: body.feedbackScope === "messages" ? "messages" : body.feedbackScope === "message" ? "message" : undefined,
				});
				if (!approvalWon) {
					sendAlreadyDecided(res);
					return;
				}
				// Approve-with-notes carries user content — make it durable before
				// the draft (the reviewer's only other copy) is deleted (#678).
				const approvalDurable = persistSubmittedDecision(
					(body.feedback as string | undefined) || "",
					(body.annotations as unknown[] | undefined) || [],
					true,
				);
				if (approvalDurable) annotateDrafts.settle(readDraftGenerationFromBody(body), url.searchParams.get("client"));
				clientLease.cancel();
				json(res, { ok: true });
			} catch (err) {
				json(res, { error: err instanceof Error ? err.message : "Invalid JSON body." }, 400);
			}
		} else if (url.pathname === "/api/feedback" && req.method === "POST") {
			try {
				const body = await parseBody(req);
				if (checkServerSession(body, serverSession) === "mismatch") {
					json(res, serverSessionMismatchBody(), 409);
					return;
				}
				const feedbackWon = decision.settle({
					feedback: (body.feedback as string) || "",
					annotations: (body.annotations as unknown[]) || [],
					selectedMessageId: typeof body.selectedMessageId === "string" ? body.selectedMessageId : undefined,
					feedbackScope: body.feedbackScope === "messages" ? "messages" : body.feedbackScope === "message" ? "message" : undefined,
					...(isNothingToSendFeedbackBody(body) && { nothingToSend: true }),
				});
				if (!feedbackWon) {
					sendAlreadyDecided(res);
					return;
				}
				// Make the submitted feedback durable BEFORE deleting the draft:
				// the decision promise's consumer may have timed out, and this
				// record is then the only surviving copy (#678).
				const feedbackDurable = persistSubmittedDecision(
					(body.feedback as string) || "",
					(body.annotations as unknown[]) || [],
					false,
				);
				if (feedbackDurable) annotateDrafts.settle(readDraftGenerationFromBody(body), url.searchParams.get("client"));
				clientLease.cancel();
				json(res, { ok: true });
			} catch (err) {
				const message = err instanceof Error ? err.message : "Failed to process feedback";
				json(res, { error: message }, 500);
			}
		} else if (url.pathname === "/api/save-notes" && req.method === "POST") {
			await handleSaveNotesRequest(req, res, { serverSession, notion: notionAvailable });
		} else if (url.pathname.startsWith("/api/")) {
			handleApiNotFound(res, url.pathname);
		} else if (isFramedEmbeddedDocumentRequest(firstHeader(req.headers["sec-fetch-dest"]), url.pathname)) {
			// Nested-document guard: a request the browser will render inside a
			// frame AND whose path names a file must never receive the editor
			// app. Relative embeds are anchored at their own directory by the
			// asset-route <base href>, so anything reaching here names a file
			// that genuinely is not there. The path condition keeps the app
			// document itself (`/`, which is how the VS Code extension frames a
			// session) out of the guard — see pathNamesEmbeddedDocument.
			const name = url.pathname.split("/").filter(Boolean).pop();
			res.writeHead(404, htmlAssetDocumentHeaders(HTML_ASSET_ERROR_CSP));
			res.end(buildHtmlAssetErrorDocument(404, "Not found", name));
		} else {
			await serveApp(app, req, res, url.pathname, isRemoteSession());
		}
	});
	// Startup failures must not leave anything behind in the long-lived Pi
	// process: every step guarded so the original error is what propagates.
	// File browser watchers are process-wide (other open sessions own some),
	// so only a failure after this server may have served requests closes them.
	const disposeFailedStart = (extra: Array<() => void> = []) => {
		for (const dispose of [
			() => {
				clientLease.cancel();
				clientLease.closeSessions();
			},
			() => aiRuntime?.dispose(),
			...extra,
		]) {
			try {
				dispose();
			} catch {
				// startup failure cleanup: best effort
			}
		}
		server.close();
		(server as { closeAllConnections?: () => void }).closeAllConnections?.();
	};

	let listened: Awaited<ReturnType<typeof listenOnPort>>;
	try {
		requestHostGuard.attach(server);
		listened = await listenOnPort(server);
	} catch (error) {
		disposeFailedStart();
		throw error;
	}
	const { port, portSource } = listened;
	boundPort = port;

	// Attach the agent terminal only once the port is ours. Its WebSocket
	// server re-emits every http server "error" as its own and has no handler
	// for it, so attached before listen, a busy fixed port (PLANNOTATOR_PORT in
	// a local session) turned the first EADDRINUSE into an unhandled "error"
	// that killed the whole Pi process before the port-in-use retry and the
	// self-preemption that takes the port over could run.
	let agentTerminal: Awaited<ReturnType<typeof createNodeAgentTerminalBridge>>;
	try {
		agentTerminal = await createNodeAgentTerminalBridge({
			enabled: supportsAnnotateAgentTerminalMode(options.mode || "annotate"),
			cwd: sessionRoot(),
			server,
		});
	} catch (error) {
		disposeFailedStart();
		throw error;
	}
	agentTerminalCapability = agentTerminal.capability;
	agentTerminalCapabilityFor = agentTerminal.capabilityFor;
	// Remote sessions serve the app page compressed (#1617); start gzip (what
	// browsers ask for over plain http) now so the first load does not wait.
	if (isRemoteSession()) prewarmAppHtml(app.page(), likelyAppHtmlEncoding(false));

	if (options.liveApp) {
		// Compose the proxy-served bridge body via the shared assembly (config
		// prelude with the token this server owns, both editor origin forms
		// with the localhost one first to match the advertised URL, then the
		// bootstrap that installs the CSS, then the bridge itself). A proxy
		// startup failure must not leave the annotate listener hanging.
		try {
			liveSessionToken = randomBytes(16).toString("hex");
			const editorOrigins = buildLiveEditorOrigins(port);
			liveProxy = await startLiveAppProxyNode({
				targetUrl: options.liveApp.targetUrl,
				editorOrigins,
				bridgeJs: composeLiveBridgeJs({
					token: liveSessionToken,
					editorOrigins,
					annotationCss: options.liveApp.annotationCss,
					bridgeBootstrap: options.liveApp.bridgeBootstrap,
					bridgeScript: options.liveApp.bridgeScript,
					// Each page load starts in the mode Settings → Display names.
					startInteract: resolveHtmlStartsInInteract(loadConfig()),
				}),
			});
			// Advertise the proxy under the LOCALHOST spelling, carrying the
			// target URL's own path and query (see buildLiveAppUrl in the
			// shared core for the same-site/cookie rationale).
			// PLANNOTATOR_URL_HOST is never applied here.
			liveAppUrl = buildLiveAppUrl(liveProxy.port, options.liveApp.targetUrl);
		} catch (error) {
			// Same disposal set the normal stop() runs, each step guarded so
			// the original startup error is what propagates.
			disposeFailedStart([() => closeAllFileBrowserWatchers(), () => agentTerminal.dispose()]);
			throw error;
		}
	}

	// Mirror the Bun server: bind first, then warm through the async shared walk.
	void warmFileListCache(sessionRoot(), "code");

	return {
		port,
		liveProxyPort: liveProxy?.port,
		portSource,
		// Keep live annotation same-site with the localhost app proxy.
		url: options.liveApp ? `http://localhost:${port}` : buildAdvertisedUrl(port),
		waitForDecision: () => decisionPromise,
		hostControl,
		stop: () => {
			// Per-step guard (mirrors the Bun server's runGuardedShutdown): one
			// throwing disposal must not skip the steps after it — agent-terminal
			// teardown is historically fragile (#1314) — and must never leave the
			// listener bound.
			const disposals: Array<[string, () => void]> = [
				// First: watchers hold the embedded host process alive, and a
				// throwing disposal below must not strand them.
				["file browser watchers", () => closeAllFileBrowserWatchers()],
				// Long-lived host process: an unclosed lease stream would keep its
				// heartbeat timer and socket alive past the session, and would keep
				// server.close() from ever completing.
				["client lease", () => {
					clientLease.cancel();
					clientLease.closeSessions();
				}],
				["AI runtime", () => aiRuntime?.dispose()],
				["agent terminal", () => agentTerminal.dispose()],
				// Live proxy last, mirroring the Bun server's guarded order: a
				// throw in the historically fragile agent-terminal teardown
				// (#1314) must never orphan the proxy's listener or its
				// upstream sockets.
				["live proxy", () => liveProxy?.stop()],
			];
			try {
				for (const [name, dispose] of disposals) {
					try {
						dispose();
					} catch (error) {
						console.error(`[plannotator] annotate shutdown: ${name} disposal failed:`, error);
					}
				}
			} finally {
				// Before closeAllConnections, or a session-closed just sent is lost.
				externalAnnotations.endStreams();
				server.close();
				// close() only stops the listener; drain browser keep-alive sockets so a
				// stopped session's connections die immediately instead of at the
				// browser's whim (parity with Bun's server.stop(), which closes idle
				// connections). Guarded: jiti can run under hosts whose node:http lacks
				// closeAllConnections.
				server.closeAllConnections?.();
			}
		},
	};
}
