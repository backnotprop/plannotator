import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createWorktreePool, type WorktreePool } from "./generated/worktree-pool.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	prepareLocalReviewDiff,
	reviewRuntime,
	detectManagedVcs,
	getVcsContext,
	getVcsDiffFingerprint,
	getVcsFileContentsForDiff,
	getVcsFileBytesForDiff,
	listVcsFiles,
	canStageFiles,
	runVcsDiff,
	stageFile,
	startAnnotateServer,
	startPlanReviewServer,
	startReviewServer,
	type DiffType,
	type PlanServerResult,
	type VcsSelection,
	unstageFile,
} from "./server.ts";
import { BROWSER_SESSION_STOPPED } from "./browser-session-error.ts";
import { hasCurrentPiSession, isCtxAlive } from "./current-pi-session.ts";
import type { SessionBridge } from "./generated/ai/session-bridge.ts";
import type { HostControl } from "./generated/host-control.ts";
import type { AnnotateBundleFile } from "./generated/annotate-bundle.ts";
import { openBrowser, isRemoteSession } from "./server/network.ts";
import {
	dismissPresentation,
	presentUrl,
	presenterDebug,
	trackPresentation,
	type PresentationKind,
	type PresentUrlResult,
} from "./generated/presenter.ts";
import { resolveBrowserIntent } from "./generated/browser-intent.ts";
import { detectProjectName } from "./server/project.ts";
import { parsePRUrl, checkPRAuth, fetchPR } from "./server/pr.ts";
import { reviewRuntimeWithEnv } from "./server/vcs.ts";
import {
	getMRLabel,
	getMRNumberLabel,
	getDisplayRepo,
	getCliName,
	getCliInstallUrl,
	getPlatformLabel,
	getPRNumber,
	getPRHeadFetchSpec,
	getPRCloneCommand,
} from "./generated/pr-provider.ts";
import { parseRemoteUrl } from "./generated/repo.ts";
import { fetchRef, createWorktree, removeWorktree, ensureObjectAvailable } from "./generated/worktree.ts";
import { loadConfig, resolveDefaultDiffType, resolveDefaultDiffTypeFor, resolveSharingEnabled } from "./generated/config.ts";
import {
	WorkspaceReviewSession,
	type WorkspaceDiffType,
} from "./generated/review-workspace.ts";
import {
	getPlanBrowserHtml,
	getReviewBrowserHtml,
	getStartupErrorMessage,
	hasPlanBrowserHtml,
	hasReviewBrowserHtml,
	reviewDiagramEngineDirectory,
	reviewSemDiffDirectory,
} from "./plannotator-browser-runtime.ts";
import { diagramEngineSourcesFromDir, type DiagramEngineSources } from "./generated/diagram-engine-assets.ts";
import { semDiffSourcesFromDir, type SemDiffSources } from "./generated/sem-diff-assets.ts";

/** The diagram engine files, read once per extension process (the first review that needs them). */
let reviewDiagramEngineSources: Promise<DiagramEngineSources | null> | undefined;
const readReviewDiagramEngine = () =>
	(reviewDiagramEngineSources ??= diagramEngineSourcesFromDir(reviewDiagramEngineDirectory)());
let reviewSemDiffSources: Promise<SemDiffSources | null> | undefined;
const readReviewSemDiff = () => (reviewSemDiffSources ??= semDiffSourcesFromDir(reviewSemDiffDirectory)());
export { getLastAssistantMessageText } from "./assistant-message.ts";
export {
	getStartupErrorMessage,
	hasPlanBrowserHtml,
	hasReviewBrowserHtml,
} from "./plannotator-browser-runtime.ts";

export type AnnotateMode = "annotate" | "annotate-folder" | "annotate-last" | "annotate-app" | "annotate-bundle";
export interface PlanReviewDecision {
	approved: boolean;
	feedback?: string;
	savedPath?: string;
	agentSwitch?: string;
	permissionMode?: string;
	/** The reviewer only answered the plan's questions (`answersOnly: true` on /api/deny). */
	answersOnly?: boolean;
	/** The exact plan text an approval was made on (the revision on screen). */
	plan?: string;
}

export interface BrowserDecisionSession<T> {
	url: string;
	waitForDecision: () => Promise<T>;
	stop: () => void;
	/**
	 * The server's in-process host control (packages/shared/host-control.ts):
	 * the `plannotator` tool's list reads `status()`, its close calls `close()`
	 * (the reviewer's Close marked closedBy "agent", draft kept).
	 */
	hostControl?: HostControl;
}

/** Set on a decision the agent's own close produced (host control), with the unsent count kept in the draft. */
interface AgentClosedFields {
	closedBy?: "agent";
	unsentAnnotations?: number;
}

export type AnnotateDecision = {
	feedback: string;
	annotations?: unknown[];
	exit?: boolean;
	approved?: boolean;
	selectedMessageId?: string;
	feedbackScope?: "message" | "messages";
	nothingToSend?: boolean;
} & Omit<AgentClosedFields, "closedBy"> & {
	/** "agent" as above; "tab": a gated session whose tab closed with no decision (client lease expired, draft kept). */
	closedBy?: "agent" | "tab";
};

type CodeReviewOptions = {
	/** "Ask this session": the bridge to the Pi session that opened this review. */
	sessionBridge?: SessionBridge;
	cwd?: string;
	includeReviewDirectory?: boolean;
	defaultBranch?: string;
	diffType?: DiffType;
	prUrl?: string;
	vcsType?: VcsSelection;
	useLocal?: boolean;
	/**
	 * Path to a unified-diff file to review without a repo — the file is read
	 * once at call time (resolved relative to the caller's cwd, not ctx.cwd).
	 * Mutually exclusive with `prUrl` and local/VCS modes. The path doubles as
	 * the display label in the review header.
	 */
	patchFile?: string;
	/**
	 * `defaultBranch` / `diffType` came from user CLI flags (`--base` /
	 * `--diff-type` on /plannotator-review): validate strictly (provider
	 * matrix, PR/workspace refusal, rev-parse base probe), seed the server's
	 * explicit-base bit, and pin the open state on /api/diff. Programmatic
	 * callers omit it and keep the legacy forward-and-let-it-upgrade behavior.
	 */
	openStateFromFlags?: boolean;
	/**
	 * `false` when the invocation carried `--no-git-remote-check` (#1553): this
	 * session makes no `git ls-remote` call at all. Forwarded verbatim to the
	 * review server, which resolves it against PLANNOTATOR_GIT_REMOTE_CHECK and
	 * `config.gitRemoteCheck`.
	 */
	gitRemoteCheck?: boolean;
	/** `--guide <id>`: the page opens on that saved guide (checked by the server at start). */
	guide?: string;
	/** The caller shows the URL in its own in-turn message (`sessionOpenedMessage`). */
	announcedInTurn?: boolean;
	/** Cancels startup before a browser is announced, or stops an open session. */
	signal?: AbortSignal;
};

export type CodeReviewDecision = {
	approved: boolean;
	feedback?: string;
	reviewDirectory?: string;
	annotations?: unknown[];
	agentSwitch?: string;
	exit?: boolean;
	/** The PR-platform status post (the review went to GitHub/GitLab/Bitbucket); `feedback` is only its status line. */
	platform?: true;
	/** What the decision is about as the server shows it at decision time (the active PR URL or working tree). */
	target?: string;
} & AgentClosedFields;

const CODE_REVIEW_PROGRESS_STATUS = "plannotator-review";
// stop -> registration timestamp. The timestamp lets self-preemption skip
// sessions registered after the failing start began (a concurrent sibling's
// fresh bind, not a stale leftover).
const activeBrowserSessionStops = new Map<() => void, number>();

function registerSessionStop(stop: () => void): () => void {
	activeBrowserSessionStops.set(stop, Date.now());
	return () => activeBrowserSessionStops.delete(stop);
}

// Exception-safe: one broken stop must not shield the remaining sessions.
function runSessionStops(stops: Iterable<() => void>): void {
	for (const stop of [...stops]) {
		try {
			stop();
		} catch (err) {
			console.error(
				`Plannotator: failed to stop a browser session: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}
}

export function stopAllBrowserDecisionSessions(): void {
	runSessionStops(activeBrowserSessionStops.keys());
}

/** Test seam: number of live tracked browser sessions. */
export function getActiveBrowserSessionCount(): number {
	return activeBrowserSessionStops.size;
}

const createStoppedError = () => {
	const e = new Error("Plannotator browser session was stopped.");
	e.name = BROWSER_SESSION_STOPPED;
	return e;
};

function setCodeReviewProgress(ctx: ExtensionContext, message?: string): void {
	ctx.ui.setStatus(
		CODE_REVIEW_PROGRESS_STATUS,
		message ? ctx.ui.theme.fg("accent", message) : undefined,
	);
}

export interface PlanReviewBrowserSession extends BrowserDecisionSession<PlanReviewDecision> {
	reviewId: string;
	onDecision: (listener: (result: PlanReviewDecision) => void | Promise<void>) => () => void;
	/** Push a revised plan into the open tab; null once decided (open a new review). */
	updatePlan: PlanServerResult["updatePlan"];
	/**
	 * The session that opened the review is going away: tell the open tab it
	 * was closed (draft kept) and refuse later decisions. Call `stop()` after.
	 * Optional so a host's own session object may omit it.
	 */
	closeKeepingDraft?: PlanServerResult["closeKeepingDraft"];
}

function delay(ms: number): Promise<void> {
	return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

// Both fixed-port bind failures from listenOnPort: a single busy port and an
// exhausted explicit range.
const PORT_IN_USE_PATTERN = /\bPort \d+ in use\b|\bPort selection .+ exhausted\b/;

// A fixed-port session (remote mode) abandoned without a decision keeps its
// server listening forever in this long-lived pi process, so the next
// command's bind fails (#1159). Live tracked sessions are the only thing
// self-preemption may stop, and only those registered before the failing
// start began: a session registered after that is a concurrent sibling's
// fresh bind, not a stale leftover. Returns whether anything was stopped.
function stopBrowserSessionsRegisteredBefore(startedAt: number): boolean {
	const stale = [...activeBrowserSessionStops]
		.filter(([, registeredAt]) => registeredAt < startedAt)
		.map(([stop]) => stop);
	if (stale.length === 0) return false;
	runSessionStops(stale);
	return true;
}

export async function startServerWithSelfPreemption<T>(
	start: () => Promise<T>,
	stopPrevious: (startedAt: number) => boolean = stopBrowserSessionsRegisteredBefore,
): Promise<T> {
	const startedAt = Date.now();
	try {
		return await start();
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (!PORT_IN_USE_PATTERN.test(message) || !stopPrevious(startedAt)) throw err;
		// A fresh command is the user asking for a new review surface, so stale
		// same-process sessions lose the port. Random-port local sessions never
		// collide, so concurrent local sessions are untouched; a port held by
		// another process still fails after the retry.
		await delay(150);
		return await start();
	}
}

/**
 * Open the browser, then tell the person what they need after the turn.
 *
 * Slash commands, the `plannotator` tool and plan review show the URL in
 * their in-turn "opened" message (`sessionOpenedMessage`), so for them this
 * only speaks up when the launch failed. The archive and the event API have
 * no in-turn message, so they get the URL here.
 */
async function openBrowserForServer(
	serverUrl: string,
	ctx: ExtensionContext,
	announcedInTurn = false,
	presentation: { kind?: PresentationKind; isStopped?: () => boolean } = {},
): Promise<void> {
	// An external presenter (a terminal host's browser pane, generated/presenter.ts)
	// goes first when one is configured; the session's stop dismisses it. One
	// that fails or times out falls back to the browser below, quietly.
	// PLANNOTATOR_BROWSER=none opens nothing, the presenter included.
	const presented: PresentUrlResult = resolveBrowserIntent(process.env).kind === "none"
		? { attempted: false, opened: false }
		: await presentUrl(serverUrl, presentation.kind ?? "plan");
	if (presented.opened) {
		if (presentation.isStopped?.()) {
			// The session stopped while the presenter was opening: close it now.
			void presented.presentation.dismiss();
			return;
		}
		trackPresentation(serverUrl, presented.presentation);
		if (!announcedInTurn) ctx.ui.notify(`Plannotator session ready: ${serverUrl}`, "info");
		return;
	}
	if (presented.attempted) {
		presenterDebug(`External presenter failed; opening the default browser: ${presented.error}`);
	}

	const browserResult = await openBrowser(serverUrl);
	// PLANNOTATOR_BROWSER=none is a choice, not a failure: the in-turn message
	// already said so, and a caller without one says it here.
	const notOpening = browserResult.notOpening;
	const failedLocally = !notOpening && !isRemoteSession() && !browserResult.opened;
	if (!announcedInTurn) {
		const suffix = notOpening
			? ` — ${notOpening}`
			: failedLocally ? " (could not open a browser automatically; open this URL)" : "";
		ctx.ui.notify(`Plannotator session ready: ${serverUrl}${suffix}`, "info");
	} else if (failedLocally) {
		ctx.ui.notify(`Could not open a browser automatically. Open ${serverUrl} to review.`, "info");
	}
}

async function buildLocalWorkspaceReview(
	root: string,
	options: { requestedDiffType?: DiffType | WorkspaceDiffType; configuredDiffType?: DiffType; hideWhitespace?: boolean } = {},
): Promise<WorkspaceReviewSession> {
	return WorkspaceReviewSession.create({
		async detectVcsType(cwd?: string) {
			return (await detectManagedVcs(cwd))?.id;
		},
		getVcsContext,
		runVcsDiff,
		getVcsFileContentsForDiff,
		getVcsFileBytesForDiff,
		listVcsFiles,
		getVcsDiffFingerprint,
		canStageFiles,
		stageFile,
		unstageFile,
	}, root, options);
}

async function openBrowserAndWait<T>(
	server: { url: string; stop: () => void },
	ctx: ExtensionContext,
	waitForResult: () => Promise<T>,
): Promise<T> {
	// The archive path never goes through startBrowserDecisionSession, so track
	// its stop here for the session's lifetime: an abandoned archive tab would
	// otherwise hold its fixed port beyond self-preemption's reach (#1159).
	const stop = () => {
		server.stop();
		void dismissPresentation(server.url);
	};
	const unregister = registerSessionStop(stop);
	try {
		await openBrowserForServer(server.url, ctx, false, { kind: "archive" });
		return await waitForDecisionWithCleanup({ url: server.url, stop }, waitForResult);
	} finally {
		unregister();
	}
}

async function waitForDecisionWithCleanup<T>(
	server: { url: string; stop: () => void },
	waitForResult: () => Promise<T>,
): Promise<T> {
	try {
		const result = await waitForResult();
		await delay(1500);
		return result;
	} finally {
		server.stop();
	}
}

export function startBrowserDecisionSession<T>(
	server: { url: string; stop: () => void; hostControl?: HostControl },
	ctx: ExtensionContext,
	waitForResult: () => Promise<T>,
	signal?: AbortSignal,
	options: { announcedInTurn?: boolean; kind?: PresentationKind } = {},
): BrowserDecisionSession<T> {
	let stopped = false;
	let stopReject: ((err: Error) => void) | undefined;
	let decisionPromise: Promise<T> | undefined;
	const stop = () => {
		if (stopped) return;
		stopped = true;
		unregister();
		signal?.removeEventListener("abort", stop);
		server.stop();
		// The external presentation (if any) closes with its session.
		void dismissPresentation(server.url);
		stopReject?.(createStoppedError());
		stopReject = undefined;
	};
	const unregister = registerSessionStop(stop);
	if (signal?.aborted) {
		// An already-cancelled tool must never open a tab: stop before launch.
		stop();
	} else {
		signal?.addEventListener("abort", stop, { once: true });
		// Fire-and-forget so the caller's turn is not blocked on a browser launch.
		// Nothing may escape: an unhandled rejection here (a launcher that failed,
		// or a `ctx` invalidated by a session replacement while the browser was
		// opening) is an uncaught error that kills the whole pi process.
		void openBrowserForServer(server.url, ctx, options.announcedInTurn === true, {
			kind: options.kind,
			isStopped: () => stopped,
		}).catch((err: unknown) => {
			console.error(
				`Plannotator: could not announce the browser URL ${server.url} (${err instanceof Error ? err.message : String(err)})`,
			);
		});
	}

	return {
		url: server.url,
		waitForDecision: () => {
			if (decisionPromise) return decisionPromise;
			if (stopped) return Promise.reject(createStoppedError());
			decisionPromise = (async () => {
				const stoppedPromise = new Promise<never>((_, reject) => {
					stopReject = reject;
				});
				try {
					const result = await Promise.race([waitForResult(), stoppedPromise]);
					stopReject = undefined;
					await delay(1500);
					return result;
				} finally {
					stop();
				}
			})();
			return decisionPromise;
		},
		stop,
		...(server.hostControl ? { hostControl: server.hostControl } : {}),
	};
}

export async function startPlanReviewBrowserSession(
	ctx: ExtensionContext,
	planContent: string,
	signal?: AbortSignal,
	options: { sessionBridge?: SessionBridge; planRevisions?: boolean; announcedInTurn?: boolean } = {},
): Promise<PlanReviewBrowserSession> {
	if (!ctx.hasUI) {
		throw new Error("Plannotator browser review is unavailable in this session.");
	}
	const planHtmlContent = getPlanBrowserHtml();
	if (!planHtmlContent) {
		throw new Error("Plannotator browser review is unavailable in this session.");
	}

	const server = await startServerWithSelfPreemption(() => startPlanReviewServer({
		plan: planContent,
		htmlContent: planHtmlContent,
		origin: "pi",
		sharingEnabled: resolveSharingEnabled(loadConfig()),
		shareBaseUrl: process.env.PLANNOTATOR_SHARE_URL || undefined,
		pasteApiUrl: process.env.PLANNOTATOR_PASTE_URL || undefined,
		sessionBridge: options.sessionBridge,
		planRevisions: options.planRevisions,
		// The session's folder, not the one Pi was started in (#2438).
		agentCwd: ctx.cwd,
		// Pi delivers an approval's notes (deliverPlanDecision's approved-with-
		// notes prompt; the event API's review result carries `feedback`).
		approvalNotesSupported: true,
	}));

	const session = startBrowserDecisionSession(server, ctx, server.waitForDecision, signal, {
		announcedInTurn: options.announcedInTurn,
	});
	server.onDecision(() => {
		setTimeout(() => session.stop(), 1500);
	});

	return {
		...session,
		reviewId: server.reviewId,
		onDecision: server.onDecision,
		updatePlan: server.updatePlan,
		closeKeepingDraft: server.closeKeepingDraft,
	};
}

export async function openPlanReviewBrowser(
	ctx: ExtensionContext,
	planContent: string,
	signal?: AbortSignal,
): Promise<PlanReviewDecision> {
	const session = await startPlanReviewBrowserSession(ctx, planContent, signal);
	return session.waitForDecision();
}

export function shouldUseLocalPrCheckout(options: { useLocal?: boolean }): boolean {
	return options.useLocal !== false;
}

export async function openCodeReview(
	ctx: ExtensionContext,
	options: CodeReviewOptions = {},
): Promise<CodeReviewDecision> {
	const session = await startCodeReviewBrowserSession(ctx, options);
	return session.waitForDecision();
}

export function piLiveReviewAgent(ctx: unknown): { host: "pi"; session: string } | null {
	const session = (ctx as { sessionManager?: { getSessionId?: () => string | undefined } } | null)?.sessionManager?.getSessionId?.();
	return typeof session === "string" && session ? { host: "pi", session } : null;
}

export async function startCodeReviewBrowserSession(
	ctx: ExtensionContext,
	options: CodeReviewOptions = {},
): Promise<BrowserDecisionSession<CodeReviewDecision>> {
	let session: BrowserDecisionSession<CodeReviewDecision> | undefined;
	try {
		session = await createCodeReviewBrowserSession(ctx, options);
		return session;
	} finally {
		try {
			setCodeReviewProgress(ctx);
		} catch (error) {
			session?.stop();
			throw error;
		}
	}
}

async function createCodeReviewBrowserSession(
	ctx: ExtensionContext,
	options: CodeReviewOptions,
): Promise<BrowserDecisionSession<CodeReviewDecision>> {
	options.signal?.throwIfAborted();
	if (!ctx.hasUI) {
		throw new Error("Plannotator code review browser is unavailable in this session.");
	}
	const reviewHtmlContent = getReviewBrowserHtml();
	if (!reviewHtmlContent) {
		throw new Error("Plannotator code review browser is unavailable in this session.");
	}

	const urlArg = options.prUrl;
	const isPRMode = urlArg?.startsWith("http://") || urlArg?.startsWith("https://");
	const openStateFromFlags =
		options.openStateFromFlags === true &&
		(options.defaultBranch !== undefined || options.diffType !== undefined);

	let rawPatch: string;
	let gitRef: string;
	let diffError: string | undefined;
	let gitCtx: Awaited<ReturnType<typeof prepareLocalReviewDiff>>["gitContext"] | undefined;
	let prMetadata: Awaited<ReturnType<typeof fetchPR>>["metadata"] | undefined;
	let prPatchIncomplete = false;
	let diffType: DiffType | WorkspaceDiffType | undefined;
	let agentCwd: string | undefined;
	let initialBase: string | undefined;
	let initialBaseExplicit = false;
	let initialFingerprint: string | undefined;
	let initialFileIdentities: Record<string, string> | undefined;
	let worktreeCleanup: (() => void | Promise<void>) | undefined;
	let worktreePool: WorktreePool | undefined;
	let exitHandler: (() => void) | undefined;
	let workspace: WorkspaceReviewSession | undefined;

	if (isPRMode && urlArg) {
		// --- PR Review Mode ---
		// The base comes from the pull request — the open-state flags always
		// error here, before any auth check or platform fetch.
		if (openStateFromFlags) {
			const { resolveReviewOpenState } = await import("./generated/review-open-state.ts");
			const openState = resolveReviewOpenState({
				parsed: { base: options.defaultBranch, diffType: options.diffType },
				isPRMode: true,
				isWorkspace: false,
				resolvedDefaultDiffType: resolveDefaultDiffType(loadConfig()),
			});
			if (openState.error) throw new Error(openState.error);
		}
		const prRef = parsePRUrl(urlArg);
		if (!prRef) {
			throw new Error(
				`Invalid PR/MR URL: ${urlArg}\n` +
				"Supported formats:\n" +
				"  GitHub: https://github.com/owner/repo/pull/123\n" +
				"  GitLab: https://gitlab.com/group/project/-/merge_requests/42\n" +
				"  Bitbucket Cloud: https://bitbucket.org/workspace/repo/pull-requests/7\n" +
				"  Forgejo / Gitea: https://codeberg.org/owner/repo/pulls/5",
			);
		}

		const cliName = getCliName(prRef);
		const cliUrl = getCliInstallUrl(prRef);

		// For a GitHub PR the active gh account can't see, another signed-in
		// account that can is used for this review only (#2157): its gh calls
		// go through the provider's per-repo override, and the checkout's
		// clone and fork fetch below get its token as well.
		let ghAccountEnv: Record<string, string> | undefined;
		try {
			const access = await checkPRAuth(prRef);
			if (access.notice) ctx.ui.notify(access.notice, "info");
			ghAccountEnv = access.childEnv;
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			// REST-only platforms (Bitbucket, Forgejo) have no CLI to be missing; their auth
			// error already names the env vars and token scopes to set.
			if (cliName && (msg.includes("not found") || msg.includes("ENOENT"))) {
				throw new Error(`${getPlatformLabel(prRef)} CLI (${cliName}) is not installed. Install it from ${cliUrl}`);
			}
			throw err;
		}

		setCodeReviewProgress(
			ctx,
			`Fetching ${getMRLabel(prRef)} ${getMRNumberLabel(prRef)} from ${getDisplayRepo(prRef)}...`,
		);
		const pr = await fetchPR(prRef);
		rawPatch = pr.rawPatch;
		gitRef = `${getMRLabel(prRef)} ${getMRNumberLabel(prRef)}`;
		prMetadata = pr.metadata;
		prPatchIncomplete = pr.patchIncomplete ?? false;

		if (shouldUseLocalPrCheckout(options)) {
			// Create local worktree for agent file access (--local is the default for PR reviews)
			let localPath: string | undefined;
			let sessionDir: string | undefined;
			try {
				const repoDir = options.cwd ?? ctx.cwd;
				// This PR's checkout fetches run as the gh account chosen for it (#2157).
				const checkoutRuntime = ghAccountEnv ? reviewRuntimeWithEnv(ghAccountEnv) : reviewRuntime;
				const identifier = `${getDisplayRepo(prMetadata).replace(/\//g, "-")}-${getPRNumber(prMetadata)}`;
				const suffix = Math.random().toString(36).slice(2, 8);
				const prNumber = getPRNumber(prMetadata);
				sessionDir = join(realpathSync(tmpdir()), `plannotator-pr-${identifier}-${suffix}`);
				localPath = join(sessionDir, "pool", `pr-${prNumber}`);
				// GitHub/GitLab: the PR head ref on origin. Bitbucket: the source
				// branch, from the fork's URL when the PR comes from one.
				const headFetch = getPRHeadFetchSpec(prMetadata);
				const fetchRefStr = headFetch.ref;
				const headRemote = headFetch.remote ?? "origin";
				// A fork URL fetch must never stop to prompt for credentials.
				const fetchHead = async (args: string[], cwd: string) => {
					if (!headFetch.remote) return checkoutRuntime.runGit(args, { cwd });
					const r = spawnSync("git", args, { cwd, encoding: "utf-8", env: { ...process.env, ...ghAccountEnv, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true });
					return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", exitCode: r.status ?? 1 };
				};

				// Validate inputs from platform API to prevent git flag/path injection
				if (prMetadata.baseBranch.includes('..') || prMetadata.baseBranch.startsWith('-')) throw new Error(`Invalid base branch: ${prMetadata.baseBranch}`);
				if (!/^[0-9a-f]{40,64}$/i.test(prMetadata.baseSha)) throw new Error(`Invalid base SHA: ${prMetadata.baseSha}`);

				// Detect same-repo vs cross-repo (must match both owner/repo AND host)
				let isSameRepo = false;
				try {
					const remoteResult = await checkoutRuntime.runGit(["remote", "get-url", "origin"], { cwd: repoDir });
					if (remoteResult.exitCode === 0) {
						const remoteUrl = remoteResult.stdout.trim();
						const currentRepo = parseRemoteUrl(remoteUrl);
						const prRepo = getDisplayRepo(prMetadata);
						const repoMatches = !!currentRepo && currentRepo.toLowerCase() === prRepo.toLowerCase();
						const sshHost = remoteUrl.match(/^[^@]+@([^:]+):/)?.[1];
						const httpsHost = (() => { try { return new URL(remoteUrl).hostname; } catch { return null; } })();
						const remoteHost = (sshHost || httpsHost || "").toLowerCase();
						const prHost = prMetadata.host.toLowerCase();
						isSameRepo = repoMatches && remoteHost === prHost;
					}
				} catch { /* not in a git repo — cross-repo path */ }

				if (isSameRepo) {
					// ── Same-repo: fast worktree path ──
					setCodeReviewProgress(ctx, `Preparing local ${getMRLabel(prRef)} checkout...`);
					await fetchRef(checkoutRuntime, prMetadata.baseBranch, { cwd: repoDir });
					await ensureObjectAvailable(checkoutRuntime, prMetadata.baseSha, { cwd: repoDir });
					if (headFetch.remote) {
						const res = await fetchHead(["fetch", headRemote, "--", fetchRefStr], repoDir);
						if (res.exitCode !== 0) throw new Error(`git fetch ${headRemote} ${fetchRefStr} failed: ${res.stderr.trim()}`);
					} else {
						await fetchRef(checkoutRuntime, fetchRefStr, { cwd: repoDir });
					}

					await createWorktree(checkoutRuntime, {
						ref: "FETCH_HEAD",
						path: localPath,
						detach: true,
						cwd: repoDir,
					});

					const wtRepoDir = repoDir;
					exitHandler = () => {
						try {
							for (const entry of worktreePool?.entries() ?? []) {
								spawnSync("git", ["worktree", "remove", "--force", entry.path], { cwd: wtRepoDir, env: process.env, windowsHide: true });
							}
						} catch {}
						if (sessionDir) try { rmSync(sessionDir, { recursive: true, force: true }); } catch {}
					};
					worktreeCleanup = async () => {
						if (exitHandler) { process.removeListener("exit", exitHandler); exitHandler = undefined; }
						if (worktreePool) await worktreePool.cleanup(reviewRuntime);
						if (sessionDir) try { rmSync(sessionDir, { recursive: true, force: true }); } catch {}
					};
					process.once("exit", exitHandler);
				} else {
					// ── Cross-repo: shallow clone + fetch PR head ──
					const prRepo = getDisplayRepo(prMetadata);
					if (/^-/.test(prRepo)) throw new Error(`Invalid repository identifier: ${prRepo}`);
					// gh/glab repo clone doesn't accept --hostname, so the clone
					// command carries GH_HOST/GITLAB_HOST env overrides instead.
					const cloneCommand = getPRCloneCommand(prMetadata, localPath);
					const cloneEnv = cloneCommand.env || ghAccountEnv ? { ...process.env, ...ghAccountEnv, ...cloneCommand.env } : undefined;
					const [cloneCmd, ...cloneArgs] = cloneCommand.argv;

					setCodeReviewProgress(ctx, `Cloning ${prRepo}...`);
					const cloneResult = spawnSync(cloneCmd, cloneArgs, { encoding: "utf-8", env: cloneEnv ?? process.env, windowsHide: true });
					if ((cloneResult.status ?? 1) !== 0) {
						throw new Error(`${cloneCmd === "git" ? "git clone" : `${cloneCmd} repo clone`} failed: ${(cloneResult.stderr ?? "").trim()}`);
					}

					setCodeReviewProgress(ctx, `Fetching ${getMRLabel(prRef)} branch...`);
					const fetchResult = await fetchHead(["fetch", "--depth=200", headRemote, fetchRefStr], localPath);
					if (fetchResult.exitCode !== 0) throw new Error(`Failed to fetch PR head ref: ${fetchResult.stderr.trim()}`);

					const checkoutResult = await checkoutRuntime.runGit(["checkout", "FETCH_HEAD"], { cwd: localPath });
					if (checkoutResult.exitCode !== 0) {
						throw new Error(`git checkout FETCH_HEAD failed: ${checkoutResult.stderr.trim()}`);
					}

					// Best-effort: create base refs so agent diffs work
					const baseFetch = await checkoutRuntime.runGit(["fetch", "--depth=200", "origin", prMetadata.baseSha], { cwd: localPath });
					if (baseFetch.exitCode !== 0) {
						ctx.ui.notify("Failed to fetch the PR base commit; agent diffs may be inaccurate.", "warning");
					}
					await checkoutRuntime.runGit(["branch", "--", prMetadata.baseBranch, prMetadata.baseSha], { cwd: localPath });
					await checkoutRuntime.runGit(["update-ref", `refs/remotes/origin/${prMetadata.baseBranch}`, prMetadata.baseSha], { cwd: localPath });

					exitHandler = () => {
						if (sessionDir) try { rmSync(sessionDir, { recursive: true, force: true }); } catch {}
					};
					worktreeCleanup = () => {
						if (exitHandler) { process.removeListener("exit", exitHandler); exitHandler = undefined; }
						if (sessionDir) try { rmSync(sessionDir, { recursive: true, force: true }); } catch {}
					};
					process.once("exit", exitHandler);
				}

				agentCwd = localPath;
				worktreePool = createWorktreePool(
					{ sessionDir: sessionDir!, repoDir, isSameRepo },
					{ path: localPath, prUrl: prMetadata.url, number: prNumber, ready: true },
				);
				setCodeReviewProgress(ctx, "Starting code review...");
			} catch (err) {
				const detail = err instanceof Error ? err.message : String(err);
				ctx.ui.notify(`Local checkout failed; using the remote diff instead: ${detail}`, "warning");
				setCodeReviewProgress(ctx, "Starting code review from remote diff...");
				if (exitHandler) { process.removeListener("exit", exitHandler); exitHandler = undefined; }
				if (sessionDir) try { rmSync(sessionDir, { recursive: true, force: true }); } catch {}
				agentCwd = undefined;
				worktreePool = undefined;
				worktreeCleanup = undefined;
			}
		}
	} else if (options.patchFile !== undefined) {
		// --- Static Patch Mode ---
		// Caller-supplied unified diff, reviewed without any repository: the
		// server serves rawPatch as-is, workspace undefined, gitContext undefined,
		// diffType "static-patch" — identical to the direct CLI's --patch-file
		// path. No refresh: there is no live tree to recompute against; the
		// initial patch is the session's whole content.
		// `-` means stdin, which only the direct CLI has: this host reaches the
		// review through an extension event with no stdin of its own, so refuse
		// rather than reading a file literally named "-".
		if (options.patchFile === "-") {
			throw new Error(
				"--patch-file - (stdin) is not available here; pass a file path instead",
			);
		}
		rawPatch = readFileSync(resolve(options.cwd ?? ctx.cwd, options.patchFile), "utf-8");
		if (!rawPatch.trim()) {
			throw new Error("Static patch review requires non-empty unified-diff content.");
		}
		gitRef = options.patchFile;
		diffType = "static-patch";
	} else {
		// --- Local Review Mode ---
		let cwd = options.cwd ?? ctx.cwd;
		const config = loadConfig();
		const managedVcs = await detectManagedVcs(cwd, options.vcsType);
		if (options.includeReviewDirectory) cwd = await managedVcs?.getRoot?.(cwd) ?? cwd;
		const forcedVcs = !!options.vcsType && options.vcsType !== "auto";
		// Flag-sourced open state: validate strictly before any diff work, and
		// resolve the effective requested base/diff type (promotion included).
		// Programmatic callers keep the verbatim pass-through below.
		let requestedBase = options.defaultBranch;
		let requestedDiffType = options.diffType;
		if (openStateFromFlags) {
			const { resolveReviewOpenState } = await import("./generated/review-open-state.ts");
			if (managedVcs || forcedVcs) {
				const providerId = (managedVcs?.id ?? options.vcsType) as
					| "git"
					| "gitbutler"
					| "jj"
					| "p4"
					| undefined;
				let baseResolves: boolean | undefined;
				if (requestedBase !== undefined && providerId === "git") {
					// --end-of-options blocks flag injection through hostile refs;
					// the probe is what keeps a typo'd base from producing a
					// confidently-mislabelled merge-base→HEAD diff.
					const probe = await reviewRuntime.runGit(
						["rev-parse", "--verify", "--quiet", "--end-of-options", `${requestedBase}^{commit}`],
						{ cwd },
					);
					baseResolves = probe.exitCode === 0;
				}
				const openState = resolveReviewOpenState({
					parsed: { base: requestedBase, diffType: requestedDiffType },
					isPRMode: false,
					isWorkspace: false,
					providerId,
					resolvedDefaultDiffType: resolveDefaultDiffType(config),
					baseResolves,
				});
				if (openState.error) throw new Error(openState.error);
				for (const notice of openState.notices) ctx.ui.notify(notice, "info");
				requestedBase = openState.requestedBase;
				requestedDiffType = openState.requestedDiffType;
			} else {
				const openState = resolveReviewOpenState({
					parsed: { base: requestedBase, diffType: requestedDiffType },
					isPRMode: false,
					isWorkspace: true,
					resolvedDefaultDiffType: resolveDefaultDiffType(config),
				});
				if (openState.error) throw new Error(openState.error);
			}
		}
		if (managedVcs || forcedVcs) {
			const result = await prepareLocalReviewDiff({
				cwd,
				vcsType: options.vcsType,
				requestedDiffType,
				requestedBase,
				configuredDiffType: resolveDefaultDiffTypeFor(config, managedVcs?.id),
				hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
			});
			gitCtx = result.gitContext;
			diffType = result.diffType;
			rawPatch = result.rawPatch;
			gitRef = result.gitRef;
			diffError = result.error;
			initialFingerprint = result.fingerprint;
			initialFileIdentities = result.fileIdentities;
			// Remember which base the initial diff was computed against so it can
			// be forwarded to the server below. Only matters when the caller
			// overrode the detected default; otherwise it matches gitCtx already.
			initialBase = result.base;
			// A flag-sourced base is a user-picked base: canonicalization off,
			// startup upgrade suppressed (server-side explicit bit).
			initialBaseExplicit = openStateFromFlags && requestedBase !== undefined;
		} else {
			workspace = await buildLocalWorkspaceReview(cwd, {
				requestedDiffType: options.diffType,
				configuredDiffType: resolveDefaultDiffType(config),
				hideWhitespace: config.diffOptions?.hideWhitespace ?? false,
			});
			if (workspace.repos.length === 0) {
				throw new Error("Not in a VCS repo and no nested Git/JJ/GitButler repositories were found.");
			}
			rawPatch = workspace.rawPatch;
			gitRef = workspace.gitRef;
			diffError = workspace.error;
			diffType = workspace.diffType;
			agentCwd = workspace.root;
		}
	}

	if (options.signal?.aborted) {
		await worktreeCleanup?.();
		options.signal.throwIfAborted();
	}
	const server = await startServerWithSelfPreemption(() => startReviewServer({
		sessionBridge: options.sessionBridge,
		// The decision goes to the session that opened the review, or to the
		// one Pi switched to since (index.ts). With neither (the moment between
		// two sessions) Send is refused as "away" and the draft kept; sending
		// again a moment later works. The server lives in Pi's process, so it
		// never outlives Pi itself.
		agentPresence: () => (isCtxAlive(ctx) || hasCurrentPiSession() ? "here" : "away"),
		liveReviewAgent: piLiveReviewAgent(ctx),
		rawPatch,
		gitRef,
		patchCwd: options.patchFile !== undefined ? options.cwd ?? ctx.cwd : undefined,
		error: diffError,
		origin: "pi",
		project: detectProjectName(options.includeReviewDirectory ? gitCtx?.cwd ?? workspace?.root ?? options.cwd : options.cwd),
		includeReviewDirectory: options.includeReviewDirectory,
		diffType,
		gitContext: gitCtx,
		initialBase,
		initialBaseExplicit,
		openStatePinned: openStateFromFlags,
		gitRemoteCheck: options.gitRemoteCheck,
		initialFingerprint,
		initialFileIdentities,
		prMetadata,
		prPatchIncomplete,
		workspace,
		agentCwd,
		worktreePool,
		htmlContent: reviewHtmlContent,
		diagramEngine: readReviewDiagramEngine,
		semDiff: readReviewSemDiff,
		sharingEnabled: resolveSharingEnabled(loadConfig()),
		// Pi's review consumer (index.ts) sends approve-time feedback after the
		// approved prompt, so the advert is unconditional — same shape as the
		// annotate session's advert below (spec §6.4).
		approvalNotesSupported: true,
		shareBaseUrl: process.env.PLANNOTATOR_SHARE_URL || undefined,
		pasteApiUrl: process.env.PLANNOTATOR_PASTE_URL || undefined,
		onCleanup: worktreeCleanup,
		guide: options.guide,
	}));
	if (options.signal?.aborted) {
		server.stop();
		options.signal.throwIfAborted();
	}

	// The browser and the agent get the reader's URL (`?guide=` when asked).
	return startBrowserDecisionSession({ url: server.readerUrl, stop: server.stop, hostControl: server.hostControl }, ctx, server.waitForDecision, undefined, {
		announcedInTurn: options.announcedInTurn,
		kind: "review",
	});
}

export async function openMarkdownAnnotation(
	ctx: ExtensionContext,
	filePath: string,
	markdown: string,
	mode: AnnotateMode,
	folderPath?: string,
	sourceInfo?: string,
	sourceConverted?: boolean,
	gate?: boolean,
): Promise<AnnotateDecision> {
	const session = await startMarkdownAnnotationSession(
		ctx,
		filePath,
		markdown,
		mode,
		folderPath,
		sourceInfo,
		sourceConverted,
		gate,
	);
	return session.waitForDecision();
}

export async function startMarkdownAnnotationSession(
	ctx: ExtensionContext,
	filePath: string,
	markdown: string,
	mode: AnnotateMode,
	folderPath?: string,
	sourceInfo?: string,
	sourceConverted?: boolean,
	gate?: boolean,
	rawHtml?: string,
	renderHtml?: boolean,
	convertHtml?: boolean,
	recentMessages?: { messageId: string; text: string; timestamp?: string }[],
	/** Live app session (mode "annotate-app"): the loopback dev-server URL to
	 * proxy. The bridge sources are loaded here from the vendored
	 * bridge-script module, mirroring how the Bun CLI supplies them. */
	liveTargetUrl?: string,
	/** "Ask this session": the bridge to the Pi session that opened this annotation. */
	sessionBridge?: SessionBridge,
	/** Several files reviewed as one (mode "annotate-bundle"), in review order. */
	bundleFiles?: AnnotateBundleFile[],
	/** The caller shows the URL in its own in-turn message (`sessionOpenedMessage`). */
	announcedInTurn?: boolean,
	/**
	 * Whether a gated local session gets the blocking CLI's client lease (a
	 * closed tab settles as dismissed after 30 s, #1143). On for callers that
	 * await the decision (the event bus, `openMarkdownAnnotation`). The tool and
	 * the slash commands pass false: they return at once, and the review must
	 * stay open after tab loss until an explicit decision or close.
	 */
	clientLease = true,
): Promise<BrowserDecisionSession<AnnotateDecision>> {
	if (!ctx.hasUI) {
		throw new Error("Plannotator annotation browser is unavailable in this session.");
	}
	const planHtmlContent = getPlanBrowserHtml();
	if (!planHtmlContent) {
		throw new Error("Plannotator annotation browser is unavailable in this session.");
	}

	// Live sessions serve the page through the proxy; the bridge constants are
	// lazy-imported so plain annotate sessions never pay for the ~large
	// string module.
	let liveApp:
		| { targetUrl: string; bridgeScript: string; bridgeBootstrap: string; annotationCss: string }
		| undefined;
	if (mode === "annotate-app" && liveTargetUrl) {
		const bridge = await import("./generated/bridge-script.ts");
		liveApp = {
			targetUrl: liveTargetUrl,
			bridgeScript: bridge.BRIDGE_SCRIPT,
			bridgeBootstrap: bridge.LIVE_BRIDGE_BOOTSTRAP,
			annotationCss: bridge.ANNOTATION_HIGHLIGHT_CSS,
		};
	}

	let resolvedMarkdown = markdown;
	if (!renderHtml && !resolvedMarkdown.trim() && existsSync(filePath)) {
		try {
			const fileStat = statSync(filePath);
			if (!fileStat.isDirectory()) {
				resolvedMarkdown = readFileSync(filePath, "utf-8");
			}
		} catch {
			// fall back to provided markdown
		}
	}

	const server = await startServerWithSelfPreemption(() => startAnnotateServer({
		sessionBridge,
		markdown: resolvedMarkdown,
		filePath,
		origin: "pi",
		mode,
		liveApp,
		folderPath,
		bundleFiles,
		recentMessages,
		sourceInfo,
		sourceConverted,
		gate,
		approvalNotesSupported: true,
		clientLeaseSupported: clientLease && gate === true && !isRemoteSession(),
		rawHtml,
		renderHtml,
		convertHtml,
		htmlContent: planHtmlContent,
		sharingEnabled: resolveSharingEnabled(loadConfig()),
		shareBaseUrl: process.env.PLANNOTATOR_SHARE_URL || undefined,
		pasteApiUrl: process.env.PLANNOTATOR_PASTE_URL || undefined,
		agentCwd: ctx.cwd,
		project: detectProjectName(),
	}));

	if (liveTargetUrl && server.liveProxyPort !== undefined) {
		ctx.ui.notify(`Live app: ${liveTargetUrl} (proxy port ${server.liveProxyPort})`, "info");
	}

	return startBrowserDecisionSession(server, ctx, server.waitForDecision, undefined, { announcedInTurn, kind: "annotate" });
}

export async function openLastMessageAnnotation(
	ctx: ExtensionContext,
	lastText: string,
	gate?: boolean,
	recentMessages?: { messageId: string; text: string; timestamp?: string }[],
): Promise<AnnotateDecision> {
	const session = await startLastMessageAnnotationSession(ctx, lastText, gate, recentMessages);
	return session.waitForDecision();
}

export async function startLastMessageAnnotationSession(
	ctx: ExtensionContext,
	lastText: string,
	gate?: boolean,
	recentMessages?: { messageId: string; text: string; timestamp?: string }[],
	sessionBridge?: SessionBridge,
	/** The caller shows the URL in its own in-turn message (`sessionOpenedMessage`). */
	announcedInTurn?: boolean,
	/** See `startMarkdownAnnotationSession`: false from the tool and commands. */
	clientLease = true,
): Promise<BrowserDecisionSession<AnnotateDecision>> {
	return startMarkdownAnnotationSession(
		ctx,
		"last-message",
		lastText,
		"annotate-last",
		undefined,
		undefined,
		undefined,
		gate,
		undefined,
		undefined,
		undefined,
		recentMessages,
		undefined,
		sessionBridge,
		undefined,
		announcedInTurn,
		clientLease,
	);
}

export async function openArchiveBrowserAction(
	ctx: ExtensionContext,
	customPlanPath?: string,
): Promise<{ opened: boolean }> {
	if (!ctx.hasUI) {
		throw new Error("Plannotator archive browser is unavailable in this session.");
	}
	const planHtmlContent = getPlanBrowserHtml();
	if (!planHtmlContent) {
		throw new Error("Plannotator archive browser is unavailable in this session.");
	}

	const server = await startServerWithSelfPreemption(() => startPlanReviewServer({
		plan: "",
		htmlContent: planHtmlContent,
		origin: "pi",
		mode: "archive",
		customPlanPath,
		sharingEnabled: resolveSharingEnabled(loadConfig()),
		shareBaseUrl: process.env.PLANNOTATOR_SHARE_URL || undefined,
		pasteApiUrl: process.env.PLANNOTATOR_PASTE_URL || undefined,
	}));

	return openBrowserAndWait(server, ctx, async () => {
		if (server.waitForDone) {
			await server.waitForDone();
		}
		return { opened: true };
	});
}
