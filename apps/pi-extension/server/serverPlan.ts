import { piUpdateAdvert } from "./update-advert.ts";
import { schedulePiDailyPing } from "./daily-ping.ts";
import { crossOriginRefusalBody, isSameOriginOrNoOrigin } from "../generated/request-origin.ts";
import { randomUUID } from "node:crypto";
import { likelyAppHtmlEncoding, prewarmAppHtml } from "../generated/app-html.ts";
import { openPackedApp } from "../generated/packed-app.ts";
import { createServer } from "node:http";

import { contentHash, deleteDraft, loadDraft } from "../generated/draft.ts";
import { createDocumentDraftStore, documentDraftIndexKey, loadSessionDraftWithDocuments } from "../generated/annotate-draft.ts";
import { getAllowedRootPaths, isDocServeAllowed } from "../generated/doc-resolve.ts";
import { countUnsentDraftComments, hostSessionClosedEvent, type HostCloseOutcome } from "../generated/host-control.ts";
import { checkServerSession, createServerSessionNonce, serverSessionMismatchBody } from "../generated/server-session.ts";
import { handleHostControl, resolveHostControlToken, type HostControl } from "./host-control.ts";
import { createPiRefCards, handleRefCards, type RefRunner } from "./ref-cards.ts";
import { createRequestHostGuard } from "./request-host-guard.ts";
import { isSameOriginRequest, refuseCrossOriginWrite } from "./request-origin-guard.ts";
import {
	type ArchivedPlan,
	generateSlug,
	resolveHistorySlug,
	rememberDeniedPlanPort,
	takeDeniedPlanPort,
	getPlanVersion,
	getPlanVersionPath,
	getVersionCount,
	listArchivedPlans,
	listVersions,
	readArchivedPlan,
	saveAnnotations,
	saveFinalSnapshot,
	saveToHistory,
	samePlanText,
} from "../generated/storage.ts";
import { createEditorAnnotationHandler } from "./annotations.ts";
import { createExternalAnnotationHandler } from "./external-annotations.ts";
import {
	handleDraftRequest,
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
	handleSaveNotesRequest,
	handleUploadRequest,
} from "./handlers.ts";
import { handleApiNotFound, serveApp, json, parseBody, requestUrl } from "./helpers.ts";
import { createPiAIRuntime, handlePiAIRequest } from "./ai-runtime.ts";
import { openEditorDiff } from "./ide.ts";
import {
	type BearConfig,
	type IntegrationResult,
	type ObsidianConfig,
	type OctarineConfig,
	type NotionConfig,
	saveToBear,
	saveToObsidian,
	saveToOctarine,
	saveToNotion,
	isNotionAvailable,
} from "./integrations.ts";
import { buildAdvertisedUrl, isRemoteSession, listenOnPort } from "./network.ts";

import { agentSwitchConfigToSave, agentToolSaveFailed, cookieHostConfigWrite, loadConfig, saveConfig, saveFirstRunSeen, permissionModeToSave, detectGitUser, getServerConfig, parseDisplayOptionsConfig, resolveAIEnabled, resolveFeedbackHistory, resolveSharingEnabled, resolveShareBaseUrl, resolvePasteApiUrl } from "../generated/config.ts";
import { currentPiHost } from "../pi-host.ts";
import { appendFeedbackRecord, type FeedbackDecision } from "../generated/feedback-archive.ts";
import { isFaviconStyle, type FaviconStyle } from "../generated/favicon.ts";
import { readImprovementHook, getImprovementHookExpectedPath } from "../generated/improvement-hooks.ts";
import { composeImproveContext } from "../generated/pfm-reminder.ts";
import { detectProjectName, getRepoInfo } from "./project.ts";
import { isThisMachineRequest } from "./this-machine.ts";
import {
	refuseReferenceRead,
	handleDocRequest,
	handleDocExistsRequest,
	handleFileBrowserRequest,
	handleObsidianDocRequest,
	handleObsidianFilesRequest,
	handleObsidianVaultsRequest,
} from "./reference.ts";
import { closeAllFileBrowserWatchers, handleFileBrowserStreamRequest } from "./file-browser-watch.ts";
import { warmFileListCache } from "../generated/resolve-file.ts";
import { isArchiveDocumentMutation } from "../generated/archive-mode.ts";
import type { SessionBridge } from "../generated/ai/session-bridge.ts";

export interface PlanReviewDecision {
	approved: boolean;
	feedback?: string;
	savedPath?: string;
	agentSwitch?: string;
	permissionMode?: string;
	/** The reviewer only answered the plan's questions (`answersOnly: true` on /api/deny). */
	answersOnly?: boolean;
	/**
	 * The exact plan text the decision was made on (the revision on screen;
	 * revisions pushed by `updatePlan` change it). Execution works from this
	 * snapshot, never from the plan file, which may hold unreviewed edits.
	 */
	plan?: string;
}

/** What `updatePlan` did with a revised plan pushed into the open review. */
export interface PlanRevisionResult {
	/** Revision counter the browser tab compares against (0 = the plan the server started with). */
	revision: number;
	/** History version number of the plan now under review. */
	version: number;
	/** The pushed plan matched the one already under review: nothing changed. */
	unchanged: boolean;
}

export interface PlanServerResult {
	reviewId: string;
	port: number;
	portSource: "env" | "remote-default" | "random";
	url: string;
	waitForDecision: () => Promise<PlanReviewDecision>;
	onDecision: (listener: (result: PlanReviewDecision) => void | Promise<void>) => () => void;
	/**
	 * Push a revised plan into this still-open review (non-blocking Pi plan
	 * review). Saved to version history like a resubmission; the open tab
	 * picks it up through `/api/plan/revision`. Returns null once a decision
	 * has settled (or in archive mode): the caller opens a new review instead.
	 */
	updatePlan: (plan: string) => PlanRevisionResult | null;
	waitForDone?: () => Promise<void>;
	stop: () => void;
	/** Host-only status (no close: a plan review ends with the reviewer's decision). */
	hostControl: HostControl;
	/**
	 * In-process only (over HTTP a plan review stays unclosable): the Pi
	 * session that opened this review is going away (/reload, a session
	 * switch, leaving plan mode), so nothing could deliver a decision. Tells
	 * open tabs over the external-annotation stream (`session-closed` with
	 * `by: "session"`: the tab says the agent session ended and keeps its saved draft)
	 * and refuses any later decision. The caller stops the server afterwards.
	 */
	closeKeepingDraft: () => HostCloseOutcome;
}

export async function startPlanReviewServer(options: {
	/** Tests: run the hover cards' `gh` / `glab` through this instead of the real ones (ref-cards.ts). */
	refRunner?: RefRunner;
	/** Turns on `/api/host/status` for a caller in another process (never in remote mode or archive mode). */
	hostControlToken?: string;
	plan: string;
	htmlContent: string;
	origin?: string;
	permissionMode?: string;
	sharingEnabled?: boolean;
	shareBaseUrl?: string;
	pasteApiUrl?: string;
	mode?: "archive";
	customPlanPath?: string | null;
	/** "Ask this session": the in-process bridge to the Pi session that submitted this plan. */
	sessionBridge?: SessionBridge;
	/**
	 * The caller pushes revised plans into this open review (`updatePlan`).
	 * Advertised to the tab as `planRevision` on /api/plan, which makes it poll
	 * /api/plan/revision; off by default so a review nobody revises never polls.
	 */
	planRevisions?: boolean;
	/**
	 * The host delivers notes sent with an approval to the agent. Advertised on
	 * /api/plan as `approvalNotesSupported` (mirrors the Bun plan server's
	 * option); absent reads as false in the tab.
	 */
	approvalNotesSupported?: boolean;
	/**
	 * The Pi session's folder (`ctx.cwd`), which can differ from the folder Pi
	 * was started in (#2438). The Files tab, relative links and images, the
	 * repo badge and the plan's project resolve against it; absent, the
	 * process's folder, as before.
	 */
	agentCwd?: string;
}): Promise<PlanServerResult> {
	const sessionRoot = (): string => options.agentCwd ?? process.cwd();
	const sessionRootPaths = (): string[] => getAllowedRootPaths({ rootPath: sessionRoot() });
	// The daily ping (server/daily-ping.ts): in the background, never awaited.
	// The archive browser is not plan review: it sends nothing, as in the CLI.
	if (options.mode !== "archive") schedulePiDailyPing("plan");
	const gitUser = detectGitUser();
	const sharingEnabled = resolveSharingEnabled(loadConfig(), process.env, options.sharingEnabled);
	const shareBaseUrl = resolveShareBaseUrl(options.shareBaseUrl);
	const pasteApiUrl = resolvePasteApiUrl(options.pasteApiUrl);

	// --- Archive mode setup ---
	let archivePlans: ArchivedPlan[] = [];
	let initialArchivePlan = "";
	let resolveDone: (() => void) | undefined;
	let donePromise: Promise<void> | undefined;

	if (options.mode === "archive") {
		archivePlans = listArchivedPlans(options.customPlanPath ?? undefined);
		initialArchivePlan =
			archivePlans.length > 0
				? (readArchivedPlan(
						archivePlans[0].filename,
						options.customPlanPath ?? undefined,
					) ?? "")
				: "";
		donePromise = new Promise<void>((resolve) => {
			resolveDone = resolve;
		});
	}

	// --- Plan review mode setup (skip in archive mode) ---
	// The plan under review, its history slot and the version diff are `let`:
	// a non-blocking Pi plan review stays open while the agent revises, and
	// `updatePlan` swaps all of them for the revised plan (see below).
	let currentPlan = options.plan;
	// Bumped by every accepted `updatePlan`. The tab polls it and echoes the
	// revision it shows on approve/deny, so a decision on a plan the agent has
	// since replaced is refused (409) instead of approving unseen text.
	let planRevision = 0;
	const repoInfo = options.mode !== "archive" ? getRepoInfo(sessionRoot()) : null;
	// `slug` dates the archive files under plans/ (today's date, as always);
	// `historySlug` keys history/{project}/ and stays on the chain this plan
	// already started, so a review spanning midnight keeps its version diff
	// (#1679; the Bun server does the same).
	let slug = options.mode !== "archive" ? generateSlug(options.plan) : "";
	const project = options.mode !== "archive" ? detectProjectName(sessionRoot()) : "";
	let historySlug = options.mode !== "archive" ? resolveHistorySlug(project, slug) : "";
	let historyResult =
		options.mode !== "archive"
			? saveToHistory(project, historySlug, options.plan)
			: { version: 0, path: "", isNew: false };
	let previousPlan =
		options.mode !== "archive" && historyResult.version > 1
			? getPlanVersion(project, historySlug, historyResult.version - 1)
			: null;
	let versionInfo =
		options.mode !== "archive"
			? {
					version: historyResult.version,
					totalVersions: getVersionCount(project, historySlug),
					project,
				}
			: null;

	// Durable feedback archive (Node mirror of packages/server/index.ts).
	// Appends the decision to feedback/{project}/index.jsonl at settlement
	// time, independent of the client-side planSave setting, and names the
	// history version file rather than copying the plan text. Plan policy on
	// failure: log and proceed — an approval is never blocked on the archive.
	//
	// Data-dir asymmetry worth knowing: getPlanVersionPath resolves against the
	// data directory generated/storage.ts captured at import time, while the
	// archive resolves it per call. They agree in every real run and can only
	// disagree if PLANNOTATOR_DATA_DIR changes mid-process, in which case
	// planVersionFile names where the version file was actually written.
	const archivePlanDecision = (decision: FeedbackDecision, feedback?: string): void => {
		if (options.mode === "archive") return;
		if (!resolveFeedbackHistory(loadConfig())) return;
		const version = versionInfo?.version ?? 0;
		appendFeedbackRecord({
			project,
			origin: options.origin ?? "pi",
			surface: "plan",
			decision,
			target: {
				slug: historySlug,
				...(version > 0
					? {
							planVersion: version,
							planVersionFile: getPlanVersionPath(project, historySlug, version) ?? undefined,
						}
					: {}),
			},
			feedback,
		});
	};

	const reviewId = randomUUID();
	let resolveDecision!: (result: PlanReviewDecision) => void;
	const decisionListeners = new Set<(result: PlanReviewDecision) => void | Promise<void>>();
	let decisionSettled = false;
	// What settled it, told to a later decision from another tab (`duplicate`), as the Bun server does.
	let settledAs: "approved" | "denied" | undefined;
	// Hold the revision while a decision awaits note integrations. Count claims
	// so one failed save cannot release another request still in progress.
	let decisionClaims = 0;
	const planSaveFailed = (res: Parameters<typeof json>[0], error: unknown): void => {
		decisionClaims -= 1;
		console.error("[plannotator] Failed to save plan:", error);
		json(res, { error: "Could not save the plan. Check the plan save directory and retry." }, 500);
	};
	// Stale-tab guard (packages/core/server-session.ts): advertised on
	// /api/plan, echoed by every decision; a different nonce (a tab left open
	// on a port a new server now owns) is refused with 409 session_mismatch.
	// A body without it (an older client) is accepted.
	const serverSession = createServerSessionNonce();
	// Save to Notion uses the server's NOTION_TOKEN, so it is offered only on this computer.
	const notionAvailable = isNotionAvailable(isRemoteSession());
	// Hover cards for issue, PR and MR links (ref-cards.ts): nothing runs until a card is asked for.
	const refCards = createPiRefCards(options.refRunner);
	const decisionPromise = new Promise<PlanReviewDecision>((r) => {
		resolveDecision = r;
	});
	// Set by closeKeepingDraft: the session that opened the review is gone.
	let closedByHost = false;
	const publishDecision = (result: PlanReviewDecision): boolean => {
		if (decisionSettled) return false;
		decisionSettled = true;
		settledAs = result.approved ? "approved" : "denied";
		resolveDecision(result);
		for (const listener of decisionListeners) {
			// Each listener runs on a microtask, so a SYNCHRONOUS throw becomes a
			// rejection the catch below logs. This runs inside an HTTP handler: a
			// listener that throws there (a replaced Pi runtime's stale-ctx emit,
			// #1864) must never escape into it, where it kills the Pi process.
			Promise.resolve()
				.then(() => listener(result))
				.catch((error) => {
					console.error("[Plan Review] Decision listener failed:", error);
				});
		}
		return true;
	};

	// Draft key for annotation persistence
	const draftKey = options.mode !== "archive" ? contentHash(options.plan) : "";
	// Linked documents this review served: their folders may play local videos.
	const servedMediaDocuments = new Set<string>();
	// Per-document draft copies of the plan's linked documents, plus the index
	// that lets a reload offer them all: mirror of packages/server/index.ts
	// (#1545, annotate-draft.ts). A document may be saved exactly when this
	// server's /api/doc serves it: inside the project.
	const planDocumentDrafts = options.mode !== "archive"
		? createDocumentDraftStore({
				isAllowed: (path, anyPath) => isDocServeAllowed(path, null, sessionRootPaths(), anyPath),
				indexKey: documentDraftIndexKey(draftKey),
			})
		: null;
	const countPlanUnsent = () =>
		draftKey
			? countUnsentDraftComments(loadDraft(draftKey)) + (planDocumentDrafts?.countUnsent(countUnsentDraftComments) ?? 0)
			: 0;

	// Host-only status: mirrors packages/server/index.ts.
	const hostControlToken = options.mode === "archive" ? undefined : resolveHostControlToken(options.hostControlToken);
	const hostControl: HostControl = {
		status: () => ({
			kind: "plan",
			documents: [],
			unsentAnnotations: countPlanUnsent(),
			decided: decisionSettled || decisionClaims > 0,
		}),
	};

	// Editor annotations (in-memory, VS Code integration — skip in archive mode)
	const editorAnnotations = options.mode !== "archive" ? createEditorAnnotationHandler() : null;
	const externalAnnotations = options.mode !== "archive" ? createExternalAnnotationHandler("plan") : null;
	const reusePort = options.mode !== "archive" && !isRemoteSession() && !process.env.PLANNOTATOR_PORT;
	// Set once bound: "Ask this session" answers only a loopback Host with this port.
	let boundPort: number | undefined;
	const aiRuntime = options.mode !== "archive" && resolveAIEnabled()
		? await createPiAIRuntime({ cwd: sessionRoot(), sessionBridge: options.sessionBridge, getServerPort: () => boundPort })
		: null;

	/**
	 * A decision body names the revision the tab was showing. A number that
	 * differs from the live one means the agent revised the plan after the tab
	 * last loaded it: refuse, so the reviewer sees the new text first. A body
	 * without the field (an older client, or a host that never revises) passes.
	 */
	const isStaleRevision = (body: Record<string, unknown>): boolean =>
		typeof body.planRevision === "number" && body.planRevision !== planRevision;
	const refuseClosed = (res: Parameters<typeof json>[0]): void => {
		json(res, { error: "This review was closed: the session that opened it ended.", code: "already_decided" }, 409);
	};
	const refuseStaleRevision = (res: Parameters<typeof json>[0]): void => {
		json(res, {
			error: "The plan was revised while you were reviewing it. Review the new version, then decide again.",
			code: "plan_revised",
			planRevision,
		}, 409);
	};

	// Lazy cache for in-session archive tab
	let cachedArchive: { customPath?: string; plans: ArchivedPlan[] } | null = null;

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
		if (refuseReferenceRead(req, res, url, sessionRootPaths)) return;

		if (url.pathname === "/api/done" && req.method === "POST") {
			resolveDone?.();
			json(res, { ok: true });
		} else if (
			options.mode === "archive" &&
			isArchiveDocumentMutation(req.method ?? "GET", url.pathname)
		) {
			json(res, { error: "Archive is read-only" }, 403);
		} else if (url.pathname === "/api/archive/plans" && req.method === "GET") {
			const customPath = url.searchParams.get("customPath") || undefined;
			if (!cachedArchive || cachedArchive.customPath !== customPath) {
				cachedArchive = { customPath, plans: listArchivedPlans(customPath) };
			}
			json(res, { plans: cachedArchive.plans });
		} else if (url.pathname === "/api/archive/plan" && req.method === "GET") {
			const filename = url.searchParams.get("filename");
			const customPath = url.searchParams.get("customPath") || undefined;
			if (!filename) {
				json(res, { error: "Missing filename" }, 400);
				return;
			}
			const markdown = readArchivedPlan(filename, customPath);
			if (markdown === null) {
				json(res, { error: "Not found" }, 404);
				return;
			}
			json(res, { markdown, filepath: filename });
		} else if (url.pathname === "/api/plan/version") {
			const vParam = url.searchParams.get("v");
			if (!vParam) {
				json(res, { error: "Missing v parameter" }, 400);
				return;
			}
			const v = parseInt(vParam, 10);
			if (Number.isNaN(v) || v < 1) {
				json(res, { error: "Invalid version number" }, 400);
				return;
			}
			const content = getPlanVersion(project, historySlug, v);
			if (content === null) {
				json(res, { error: "Version not found" }, 404);
				return;
			}
			json(res, { plan: content, version: v });
		} else if (url.pathname === "/api/plan/revision" && req.method === "GET" && options.mode !== "archive") {
			json(res, { revision: planRevision, decided: decisionSettled });
		} else if (url.pathname === "/api/plan/versions") {
			json(res, { project, slug: historySlug, versions: listVersions(project, historySlug) });
		} else if (url.pathname === "/api/plan") {
			if (options.mode === "archive") {
				json(res, {
					plan: initialArchivePlan,
					origin: options.origin ?? "pi",
					mode: "archive",
					archivePlans,
					sharingEnabled,
					shareBaseUrl,
					serverConfig: getServerConfig(gitUser, currentPiHost(), { cookieHost: !isRemoteSession() }),
				});
			} else {
				json(res, {
					plan: currentPlan,
					// Advertises that this review receives revised plans while open;
					// the tab then polls /api/plan/revision.
					...(options.planRevisions ? { planRevision } : {}),
					serverSession,
					...(planDocumentDrafts ? { documentDrafts: true } : {}),
					origin: options.origin ?? "pi",
					permissionMode: options.permissionMode,
					approvalNotesSupported: options.approvalNotesSupported === true,
					previousPlan,
					versionInfo,
					// The history file holding this exact plan, so Ask AI can name it by path.
					...(historyResult.path ? { planPath: historyResult.path } : {}),
					sharingEnabled,
					shareBaseUrl,
					pasteApiUrl,
					repoInfo,
					projectRoot: sessionRoot(),
					...(notionAvailable ? { notion: true } : {}),
					serverConfig: getServerConfig(gitUser, currentPiHost(), { cookieHost: !isRemoteSession() }),
					...piUpdateAdvert(options.origin),
				});
			}
		} else if (url.pathname === "/api/hooks/status" && req.method === "GET") {
			const config = loadConfig();
			const hook = readImprovementHook("enterplanmode-improve");
			const pfmEnabled = config.pfmReminder === true;
			const composed = composeImproveContext({ pfmEnabled, improvementHookContent: hook?.content ?? null });
			json(res, {
				pfmReminder: { enabled: pfmEnabled },
				improvementHook: {
					present: !!hook,
					filePath: hook?.filePath ?? getImprovementHookExpectedPath("enterplanmode-improve"),
					fileSize: hook?.content?.length ?? null,
					content: hook?.content ?? null,
				},
				composedLength: composed?.length ?? null,
			});
		} else if (url.pathname === "/api/config" && req.method === "POST") {
			if (!isSameOriginOrNoOrigin(req.headers.origin ?? null, req.headers.host ?? "", req.headers["sec-fetch-site"])) {
				json(res, { error: "Cross-origin config writes are not allowed" }, 403);
				return;
			}
			try {
				const body = (await parseBody(req)) as { agentSwitch?: unknown; displayName?: string; diffOptions?: Record<string, unknown>; displayOptions?: unknown; theme?: Record<string, unknown>; favicon?: FaviconStyle; autoUpdate?: unknown; updateCheck?: unknown; agentTool?: unknown; conventionalComments?: boolean; conventionalLabels?: unknown[] | null; quickLabels?: unknown[] | null; pfmReminder?: boolean };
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
				if (body.conventionalLabels !== undefined) toSave.conventionalLabels = body.conventionalLabels;
				if (body.quickLabels !== undefined) toSave.quickLabels = body.quickLabels;
				if (body.pfmReminder !== undefined) toSave.pfmReminder = body.pfmReminder;
				// The permission mode chosen for after approval (#1052): a known mode or nothing is saved.
				const permissionMode = permissionModeToSave(body);
				if (permissionMode) toSave.permissionMode = permissionMode;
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
			if (!(await handleStarAskRequest(req, res, url, "plan", isRemoteSession()))) handleApiNotFound(res, url.pathname);
		} else if (await handleUsageCountRequest(req, res, url, "plan")) {
			// The toolbar's counts for the anonymous usage totals (generated/usage-report.ts).
		} else if (url.pathname.startsWith("/api/launch-switch/")) {
			// The launch switch's one-time dialog (generated/launch-switch.ts).
			if (!(await handleLaunchSwitchRequest(req, res, url))) handleApiNotFound(res, url.pathname);
		} else if (url.pathname === "/api/image") {
			handleImageRequest(res, url, sessionRoot());
		} else if (url.pathname === "/api/upload" && req.method === "POST") {
			await handleUploadRequest(req, res);
		} else if (url.pathname === "/api/draft") {
			if (req.method === "GET" && planDocumentDrafts) {
				// The plan's draft, plus every linked document's saved comments
				// by path (`documents`) when the index lists any.
				const loaded = loadSessionDraftWithDocuments({ patchKey: draftKey }, planDocumentDrafts);
				if (loaded.found) json(res, loaded.draft);
				else sendMissingDraft(res, loaded.draftGeneration);
			} else {
				await handleDraftRequest(req, res, draftKey);
			}
		} else if (url.pathname === "/api/draft/document") {
			// Per-document draft copies of the plan's linked documents.
			if (!planDocumentDrafts) {
				json(res, { error: "Not available" }, 404);
			} else if (req.method === "GET") {
				// A read lists the copy in the plan's index (a decision then
				// clears it), so it gets the writes' cross-site guard.
				if (!isSameOriginOrNoOrigin(req.headers.origin ?? null, req.headers.host ?? "", req.headers["sec-fetch-site"])) {
					json(res, crossOriginRefusalBody(), 403);
					return;
				}
				const result = planDocumentDrafts.loadDocument(url.searchParams.get("path"), url.searchParams.get("client"), isThisMachineRequest(req));
				json(res, result.body, result.status);
			} else if (req.method === "POST") {
				let body: unknown;
				try {
					body = await parseBody(req);
				} catch {
					json(res, { ok: false, error: "Invalid JSON" }, 400);
					return;
				}
				const result = planDocumentDrafts.saveDocuments(body, url.searchParams.get("client"), isThisMachineRequest(req));
				json(res, result.body, result.status);
			} else {
				json(res, { error: "Method not allowed" }, 405);
			}
		} else if (editorAnnotations && (await editorAnnotations.handle(req, res, url))) {
			return;
		} else if (externalAnnotations && (await externalAnnotations.handle(req, res, url))) {
			return;
		} else if (url.pathname.startsWith("/api/ai/") && await handlePiAIRequest(req, res, url, aiRuntime)) {
			return;
		} else if (url.pathname === "/api/doc" && req.method === "GET") {
			// A tab on this machine reads any path (#2291), so no other site may.
			if (!isSameOriginRequest(req)) {
				json(res, crossOriginRefusalBody(), 403);
				return;
			}
			await handleDocRequest(res, url, { rootPaths: sessionRootPaths(), anyPath: isThisMachineRequest(req), onDocumentServed: (path) => servedMediaDocuments.add(path) });
		} else if (url.pathname === "/api/annotate-media" && req.method === "GET") {
			// A linked document's local <video> (HtmlBlock rewrites its src here).
			handleAnnotateMediaRequest(req, res, url, servedMediaDocuments);
		} else if (url.pathname === "/api/doc/exists" && req.method === "POST") {
			await handleDocExistsRequest(res, req, { rootPaths: sessionRootPaths() });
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
		} else if (
			url.pathname === "/api/plan/vscode-diff" &&
			req.method === "POST"
		) {
			// Opens an editor on this machine: another site's page and a stale tab are refused.
			if (!isSameOriginRequest(req)) {
				json(res, crossOriginRefusalBody(), 403);
				return;
			}
			try {
				const body = await parseBody(req);
				if (checkServerSession(body, serverSession) === "mismatch") {
					json(res, serverSessionMismatchBody(), 409);
					return;
				}
				const baseVersion = body.baseVersion as number;
				if (!baseVersion) {
					json(res, { error: "Missing baseVersion" }, 400);
					return;
				}
				const basePath = getPlanVersionPath(project, historySlug, baseVersion);
				if (!basePath) {
					json(res, { error: `Version ${baseVersion} not found` }, 404);
					return;
				}
				const result = await openEditorDiff(basePath, historyResult.path);
				if ("error" in result) {
					json(res, { error: result.error }, 500);
					return;
				}
				json(res, { ok: true });
			} catch (err) {
				json(
					res,
					{
						error:
							err instanceof Error
								? err.message
								: "Failed to open VS Code diff",
					},
					500,
				);
			}
		} else if (url.pathname === "/api/agents" && req.method === "GET") {
			json(res, { agents: [] });
		} else if (url.pathname === "/favicon.png" || url.pathname === "/favicon.ico") {
			handleFavicon(res, url.pathname);
		} else if (url.pathname === "/plannotator-themes.js" && req.method === "GET") {
			// The person's own themes, for the page's first frame (packages/shared/theme-files.ts).
			handleCustomThemesScript(res, url.searchParams);
		} else if (url.pathname === "/api/save-notes" && req.method === "POST") {
			await handleSaveNotesRequest(req, res, { serverSession, notion: notionAvailable });
		} else if (url.pathname === "/api/approve" && req.method === "POST") {
			let body: Record<string, unknown> = {};
			try {
				body = await parseBody(req);
			} catch {
				body = {};
			}
			if (checkServerSession(body, serverSession) === "mismatch") {
				json(res, serverSessionMismatchBody(), 409);
				return;
			}
			if (decisionSettled) {
				json(res, { ok: true, duplicate: true, ...(settledAs ? { decision: settledAs } : {}) });
				return;
			}
			if (closedByHost) {
				refuseClosed(res);
				return;
			}
			let feedback: string | undefined;
			let agentSwitch: string | undefined;
			let requestedPermissionMode: string | undefined;
			let planSaveEnabled = true;
			let planSaveCustomPath: string | undefined;
			let draftGeneration: number | undefined;
			if (isStaleRevision(body)) {
				refuseStaleRevision(res);
				return;
			}
			decisionClaims += 1;
			try {
				draftGeneration = readDraftGenerationFromBody(body);
				if (body.feedback) feedback = body.feedback as string;
				if (body.agentSwitch) agentSwitch = body.agentSwitch as string;
				if (body.permissionMode)
					requestedPermissionMode = body.permissionMode as string;
				if (body.planSave !== undefined) {
					const ps = body.planSave as { enabled: boolean; customPath?: string };
					planSaveEnabled = ps.enabled;
					planSaveCustomPath = ps.customPath;
				}
				// Run note integrations in parallel
				const integrationResults: Record<string, IntegrationResult> = {};
				const integrationPromises: Promise<void>[] = [];
				const obsConfig = body.obsidian as ObsidianConfig | undefined;
				const bearConfig = body.bear as BearConfig | undefined;
				const octConfig = body.octarine as OctarineConfig | undefined;
				const notionConfig = body.notion as NotionConfig | undefined;
				if (obsConfig?.vaultPath && obsConfig?.plan) {
					integrationPromises.push(
						saveToObsidian(obsConfig).then((r) => {
							integrationResults.obsidian = r;
						}),
					);
				}
				if (bearConfig?.plan) {
					integrationPromises.push(
						saveToBear(bearConfig).then((r) => {
							integrationResults.bear = r;
						}),
					);
				}
				if (octConfig?.plan && octConfig?.workspace) {
					integrationPromises.push(
						saveToOctarine(octConfig).then((r) => {
							integrationResults.octarine = r;
						}),
					);
				}
				if (notionAvailable && notionConfig?.plan && notionConfig?.parentPageId) {
					integrationPromises.push(
						saveToNotion(notionConfig).then((r) => {
							integrationResults.notion = r;
						}),
					);
				}
				await Promise.allSettled(integrationPromises);
				for (const [name, result] of Object.entries(integrationResults)) {
					if (!result?.success && result)
						console.error(`[${name}] Save failed: ${result.error}`);
				}
			} catch (err) {
				console.error(`[Integration] Error:`, err);
			}
			// Save annotations and final snapshot
			let savedPath: string | undefined;
			if (planSaveEnabled) {
				try {
					const annotations = feedback || "";
					if (annotations) saveAnnotations(slug, annotations, planSaveCustomPath);
					savedPath = saveFinalSnapshot(
						slug,
						"approved",
						currentPlan,
						annotations,
						planSaveCustomPath,
					);
				} catch (error) {
					return planSaveFailed(res, error);
				}
			}
			// Archive before the draft delete (#678 ordering, generalized).
			archivePlanDecision(
				typeof feedback === "string" && feedback.trim() ? "approved-with-notes" : "approved",
				feedback,
			);
			deleteDraft(draftKey, draftGeneration);
			planDocumentDrafts?.settle(url.searchParams.get("client"));
			const effectivePermissionMode = requestedPermissionMode || options.permissionMode;
			publishDecision({
				approved: true,
				plan: currentPlan,
				feedback,
				savedPath,
				agentSwitch,
				permissionMode: effectivePermissionMode,
			});
			json(res, { ok: true, savedPath });
		} else if (url.pathname === "/api/deny" && req.method === "POST") {
			let body: Record<string, unknown> = {};
			try {
				body = await parseBody(req);
			} catch {
				body = {};
			}
			if (checkServerSession(body, serverSession) === "mismatch") {
				json(res, serverSessionMismatchBody(), 409);
				return;
			}
			if (decisionSettled) {
				json(res, { ok: true, duplicate: true, ...(settledAs ? { decision: settledAs } : {}) });
				return;
			}
			if (closedByHost) {
				refuseClosed(res);
				return;
			}
			let feedback = "Plan rejected by user";
			let planSaveEnabled = true;
			let planSaveCustomPath: string | undefined;
			let draftGeneration: number | undefined;
			let answersOnly = false;
			if (isStaleRevision(body)) {
				refuseStaleRevision(res);
				return;
			}
			decisionClaims += 1;
			try {
				draftGeneration = readDraftGenerationFromBody(body);
				feedback = (body.feedback as string) || feedback;
				answersOnly = body.answersOnly === true;
				if (body.planSave !== undefined) {
					const ps = body.planSave as { enabled: boolean; customPath?: string };
					planSaveEnabled = ps.enabled;
					planSaveCustomPath = ps.customPath;
				}
			} catch {
				/* use default feedback */
			}
			let savedPath: string | undefined;
			if (planSaveEnabled) {
				try {
					saveAnnotations(slug, feedback, planSaveCustomPath);
					savedPath = saveFinalSnapshot(
						slug,
						"denied",
						currentPlan,
						feedback,
						planSaveCustomPath,
					);
				} catch (error) {
					return planSaveFailed(res, error);
				}
			}
			archivePlanDecision("denied", feedback);
			deleteDraft(draftKey, draftGeneration);
			planDocumentDrafts?.settle(url.searchParams.get("client"));
			if (reusePort && boundPort) rememberDeniedPlanPort(project, historySlug, boundPort);
			publishDecision({ approved: false, feedback, savedPath, ...(answersOnly ? { answersOnly: true } : {}) });
			json(res, { ok: true, savedPath });
		} else if (url.pathname === "/api/host-dialog" && req.method === "POST") {
			// "Decide in Claude Code instead" (the Bun plan server's
			// `hostDialogApproval`): Pi never hosts Claude Code, so it never
			// advertises the row and answers this as the Bun server does then.
			handleApiNotFound(res, url.pathname);
		} else if (url.pathname.startsWith("/api/")) {
			handleApiNotFound(res, url.pathname);
		} else {
			await serveApp(app, req, res, url.pathname, isRemoteSession());
		}
	});

	requestHostGuard.attach(server);
	const { port, portSource } = await listenOnPort(server, reusePort ? takeDeniedPlanPort(project, historySlug) : undefined);
	boundPort = port;
	// Remote sessions serve the app page compressed (#1617); start gzip (what
	// browsers ask for over plain http) now so the first load does not wait.
	if (isRemoteSession()) prewarmAppHtml(app.page(), likelyAppHtmlEncoding(false));

	// Mirror the Bun server: bind first, then warm through the async shared walk.
	void warmFileListCache(sessionRoot(), "code");

	return {
		reviewId,
		port,
		portSource,
		url: buildAdvertisedUrl(port),
		waitForDecision: () => decisionPromise,
		hostControl,
		closeKeepingDraft: () => {
			if (decisionSettled || decisionClaims > 0) return { closed: false, reason: "decided" };
			if (options.mode === "archive") return { closed: false, reason: "not-closable" };
			closedByHost = true;
			// updatePlan refuses from here on, as after a decision.
			decisionClaims += 1;
			const unsentAnnotations = countPlanUnsent();
			externalAnnotations?.broadcast(hostSessionClosedEvent(unsentAnnotations, "session"));
			return { closed: true, unsentAnnotations };
		},
		onDecision: (listener) => {
			decisionListeners.add(listener);
			return () => {
				decisionListeners.delete(listener);
			};
		},
		updatePlan: (plan) => {
			if (options.mode === "archive" || decisionSettled || decisionClaims > 0) return null;
			if (samePlanText(plan, currentPlan)) {
				return { revision: planRevision, version: versionInfo?.version ?? 0, unchanged: true };
			}
			// Same bookkeeping a resubmission gets from a fresh server: slug from
			// the revised heading, a new history version, and the previous
			// version of that slug as the diff base. A revision that keeps its
			// heading stays on this session's history chain.
			// Keep the current plan's names if writing the new version fails.
			const nextSlug = generateSlug(plan);
			const nextHistorySlug = resolveHistorySlug(project, nextSlug, { current: historySlug });
			historyResult = saveToHistory(project, nextHistorySlug, plan);
			slug = nextSlug;
			historySlug = nextHistorySlug;
			previousPlan = historyResult.version > 1 ? getPlanVersion(project, historySlug, historyResult.version - 1) : null;
			versionInfo = {
				version: historyResult.version,
				totalVersions: getVersionCount(project, historySlug),
				project,
			};
			currentPlan = plan;
			planRevision += 1;
			return { revision: planRevision, version: historyResult.version, unchanged: false };
		},
		...(donePromise && { waitForDone: () => donePromise }),
		stop: () => {
			// try/finally: a throwing dispose must never leave the listener bound.
			try {
				closeAllFileBrowserWatchers();
				aiRuntime?.dispose();
			} finally {
				// Before closeAllConnections, or a session-closed just sent is lost.
				externalAnnotations?.endStreams();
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
