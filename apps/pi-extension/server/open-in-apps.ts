/**
 * Open-in-App launcher — Node.js equivalent of packages/server/open-in-apps.ts.
 *
 * Launches a file in a chosen desktop app (editor / file manager / terminal)
 * using node:child_process execFile with argv arrays (never shell strings) to
 * avoid command injection. The app catalog is the runtime-agnostic single
 * source of truth shared with the Bun server and the UI
 * (packages/shared/open-in-apps.ts, vendored into generated/).
 */

import { execFileSync, spawn } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";

import { resolveOpenInTarget } from "../generated/html-assets-node.ts";
import { locateOpenInApp } from "../generated/open-in-locate.ts";
import {
	OPEN_IN_APPS,
	checkOpenInAppId,
	openInFileArgv,
	openInLinuxTerminalArgv,
	openInMacArgv,
	parseOpenInLine,
	resolveRevealIcon,
	resolveRevealLabel,
	type OpenInApp,
	type OpenInKind,
	type OpenInPlatform,
} from "../generated/open-in-apps.ts";
import { isSameOriginOrNoOrigin } from "../generated/request-origin.ts";
import { checkServerSession, serverSessionMismatchBody } from "../generated/server-session.ts";
import { json, parseJsonBody } from "./helpers.ts";

function currentPlatform(): OpenInPlatform {
	switch (process.platform) {
		case "win32":
			return "win";
		case "darwin":
			return "mac";
		default:
			return "linux";
	}
}

/** which()-equivalent: the path a binary resolves to on PATH, or null. */
function whichPath(bin: string): string | null {
	try {
		const finder = process.platform === "win32" ? "where" : "which";
		const out = execFileSync(finder, [bin], {
			env: process.env,
			windowsHide: true,
			encoding: "utf-8",
			stdio: ["pipe", "pipe", "pipe"],
		});
		// `where` lists every match, one per line: the first is what runs.
		const first = out.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
		return first || null;
	} catch {
		return null;
	}
}

/** Where `app` is installed here (shared with Bun): see locateOpenInApp. */
function locateApp(app: OpenInApp): string | null {
	return locateOpenInApp(app, { platform: currentPlatform(), which: whichPath });
}

/**
 * Is the given catalog app launchable on THIS host? mac: one of its `.app`
 * bundles exists (we launch via `open -a`); win/linux: one of its bins is on
 * PATH (an `exeOnly` app: a real `.exe`, on PATH or in an install folder).
 * Matches the Bun runtime.
 */
function isAppAvailable(app: OpenInApp): boolean {
	// reveal is always available.
	if (app.id === "reveal") return true;
	return locateApp(app) !== null;
}

/**
 * The catalog filtered to apps launchable on this host (always including
 * `reveal`), in catalog order, with `reveal`'s label and
 * icon resolved per host platform. Used by GET /api/open-in/apps.
 */
export function getAvailableOpenInApps(): Array<{
	id: string;
	label: string;
	kind: OpenInKind;
	icon: string;
}> {
	const platform = currentPlatform();
	return OPEN_IN_APPS.filter(isAppAvailable).map((app) => {
		if (app.id === "reveal") {
			return {
				id: app.id,
				label: resolveRevealLabel(platform),
				kind: app.kind,
				icon: resolveRevealIcon(platform),
			};
		}
		return { id: app.id, label: app.label, kind: app.kind, icon: app.icon };
	});
}

/**
 * How long a launch may take to fail before we call it launched (ms). Mirrors
 * the Bun runtime (packages/server/open-in.ts).
 */
const LAUNCH_GRACE_MS = 2000;

/** Cap on captured stderr; the stream keeps draining beyond it. */
const LAUNCH_STDERR_CAP_BYTES = 8192;

/**
 * Run an argv launcher and surface ENOENT (app not found) as a friendly error.
 *
 * Mirrors the Bun runtime's runArgv semantics exactly: the child is spawned
 * DETACHED (its own process group) so an editor cold-started by a launcher CLI
 * can never be taken down by a signal aimed at this server's group, the wait
 * is BOUNDED so a launcher CLI that stays attached to the app it started
 * cannot hold the HTTP request hostage, and stderr is drained from spawn time
 * so a chatty child can never fill the pipe and deadlock inside the grace
 * window.
 */
function run(
	cmd: string,
	args: string[],
	notFoundLabel: string,
	opts?: { cwd?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
	return new Promise((resolve) => {
		const failure = (msg: string): { ok: false; error: string } =>
			/ENOENT|not found/i.test(msg)
				? { ok: false, error: `${notFoundLabel} was not found on this system.` }
				: { ok: false, error: msg };

		let child: ReturnType<typeof spawn>;
		try {
			// windows-hide-guard: starts the app window the person asked for, which windowsHide would start hidden.
			child = spawn(cmd, args, {
				detached: true,
				stdio: ["ignore", "ignore", "pipe"],
				...(opts?.cwd ? { cwd: opts.cwd } : {}),
			});
		} catch (err) {
			resolve(failure(err instanceof Error ? err.message : String(err)));
			return;
		}

		let stderr = "";
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < LAUNCH_STDERR_CAP_BYTES) stderr += chunk.toString();
		});

		let settled = false;
		let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null =
			null;
		const finish = (result: { ok: true } | { ok: false; error: string }) => {
			if (settled) return;
			settled = true;
			clearTimeout(deadline);
			resolve(result);
		};

		const concludeExit = () => {
			if (!exitInfo) return;
			if (/not found|ENOENT/i.test(stderr)) {
				finish({ ok: false, error: `${notFoundLabel} was not found on this system.` });
				return;
			}
			const status = exitInfo.code ?? exitInfo.signal ?? "unknown";
			finish({
				ok: false,
				error: `Failed to open ${notFoundLabel} (exit ${status})${stderr ? `: ${stderr.trim()}` : ""}`,
			});
		};

		// Still running at the deadline: it launched. A failure observed just
		// before the deadline still reports as a failure.
		const deadline = setTimeout(() => {
			if (exitInfo) concludeExit();
			else finish({ ok: true });
		}, LAUNCH_GRACE_MS);

		child.once("error", (err) => {
			finish(failure(err instanceof Error ? err.message : String(err)));
		});

		child.once("exit", (code, signal) => {
			if (code === 0) {
				finish({ ok: true });
				return;
			}
			exitInfo = { code, signal };
			// Give the stderr pipe a beat to flush before reporting; "close" (all
			// stdio ended) concludes immediately when it arrives first. close alone
			// is not enough: a grandchild inheriting the pipe can hold it open.
			setTimeout(concludeExit, 50);
		});

		child.once("close", (code, signal) => {
			if (code === 0) {
				finish({ ok: true });
				return;
			}
			exitInfo = { code, signal };
			concludeExit();
		});

		// The launcher runs on its own; never keep this process alive for it.
		child.unref();
	});
}

/**
 * Spawn a launcher we can't meaningfully await — e.g. Windows `explorer`, which
 * exits non-zero even on success. Returns ok immediately; an async spawn failure
 * (missing binary) is swallowed so it can't crash the server. Mirrors the Bun
 * runtime's spawnDetached (packages/server/open-in.ts).
 */
function spawnDetached(
	cmd: string,
	args: string[],
): Promise<{ ok: true } | { ok: false; error: string }> {
	try {
		// windows-hide-guard: starts the app window the person asked for, which windowsHide would start hidden.
		const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
		child.on("error", () => {}); // fire-and-forget; ignore async spawn failure
		child.unref();
		return Promise.resolve({ ok: true });
	} catch (err) {
		return Promise.resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
	}
}

/**
 * Launch `absPath` in the app identified by `appId`. A missing or unknown id
 * is a failure, never a launch: there is deliberately no fallback to the OS
 * default handler, which could execute the file (see checkOpenInAppId).
 * Mirrors the Bun-side launch semantics exactly.
 */
export function openFileInApp(
	absPath: string,
	appId: string,
	line?: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
	const platform = currentPlatform();
	const checked = checkOpenInAppId(appId);
	if (!checked.ok) return Promise.resolve({ ok: false, error: checked.error });
	const app = checked.app;

	if (app.kind === "file-manager") {
		// Reveal the file in the OS file manager.
		if (platform === "mac") return run("open", ["-R", absPath], "Finder");
		// explorer.exe exits non-zero even on success; launch fire-and-forget so
		// a successful reveal doesn't report failure.
		if (platform === "win") return spawnDetached("explorer", [`/select,${absPath}`]);
		return run("xdg-open", [dirname(absPath)], "File manager");
	}

	if (app.kind === "terminal") {
		// Terminals open the file's parent directory.
		const dir = dirname(absPath);
		if (platform === "mac") {
			if (!app.mac?.appName)
				return Promise.resolve({ ok: false, error: `${app.label} is not available on this platform.` });
			return run("open", ["-a", app.mac.appName, dir], app.label);
		}
		if (platform === "win") {
			if (!app.win?.bin)
				return Promise.resolve({ ok: false, error: `${app.label} is not available on this platform.` });
			// Open a new console window for the terminal. The directory is passed
			// via cwd (NOT a cmd argument) so a repo-controlled path never reaches
			// cmd's parser; `start` inherits that cwd. bin is a trusted catalog value.
			return run("cmd", ["/c", "start", "", app.win.bin], app.label, { cwd: dir });
		}
		if (!app.linux?.bin)
			return Promise.resolve({ ok: false, error: `${app.label} is not available on this platform.` });
		const terminal = locateApp(app);
		if (!terminal) return Promise.resolve({ ok: false, error: `${app.label} was not found on this system.` });
		return run(terminal, openInLinuxTerminalArgv(terminal, dir), app.label, { cwd: dir });
	}

	// editor -> open the file itself, at `line` when its launcher can.
	if (platform === "mac") {
		if (!app.mac?.appName)
			return Promise.resolve({ ok: false, error: `${app.label} is not available on this platform.` });
		// The installed bundle's name; a line rides a URL scheme or the launcher's `--line`.
		const appName = locateApp(app) ?? app.mac.appName;
		return run("open", openInMacArgv(app, appName, absPath, line), app.label);
	}
	if (platform === "win") {
		if (!app.win?.bin)
			return Promise.resolve({ ok: false, error: `${app.label} is not available on this platform.` });
		// An `exeOnly` app runs only its own .exe, by absolute path: never a
		// .cmd/.bat, which cmd.exe would run with the file path on its command line.
		const winBin = app.win.exeOnly ? locateApp(app) : app.win.bin;
		if (!winBin) return Promise.resolve({ ok: false, error: `${app.label} was not found on this system.` });
		return run(winBin, openInFileArgv(app, absPath, line), app.label);
	}
	if (!app.linux?.bin)
		return Promise.resolve({ ok: false, error: `${app.label} is not available on this platform.` });
	// The first of its names on PATH (a snap command, say); else its catalog bin.
	return run(locateApp(app) ?? app.linux.bin, openInFileArgv(app, absPath, line), app.label);
}

/**
 * POST /api/open-in for the Pi annotate and review servers, mirroring
 * handleOpenIn in packages/server/open-in.ts. The caller has already refused
 * the session shapes that have no local file (remote, URL source, static
 * patch, committed GitButler view). In order: another site's page (including
 * the sandboxed annotated-HTML frame, which sends `Origin: null`) is 403, a
 * stale tab's `serverSession` is 409, a missing `filePath` or a missing or
 * unknown `appId` is 400, a path outside `resolveRoot` is 403; then the app
 * launches and the result rides a 200.
 */
export async function handleOpenInRequest(
	req: IncomingMessage,
	res: ServerResponse,
	options: { serverSession: string; resolveRoot: () => string | string[] },
): Promise<void> {
	if (!isSameOriginOrNoOrigin(req.headers.origin ?? null, req.headers.host ?? "", req.headers["sec-fetch-site"])) {
		json(res, { ok: false, error: "Cross-origin requests are not allowed" }, 403);
		return;
	}
	try {
		let body: unknown;
		try {
			body = await parseJsonBody(req);
		} catch {
			json(res, { ok: false, error: "Invalid request" }, 400);
			return;
		}
		if (!body || typeof body !== "object") {
			json(res, { ok: false, error: "Invalid request" }, 400);
			return;
		}
		// Stale-tab guard: a tab left open on a reused port must not launch apps
		// for a session it never showed. Missing is accepted.
		if (checkServerSession(body, options.serverSession) === "mismatch") {
			json(res, serverSessionMismatchBody(), 409);
			return;
		}
		const { filePath, appId, line } = body as { filePath?: unknown; appId?: unknown; line?: unknown };
		if (typeof filePath !== "string" || !filePath) {
			json(res, { ok: false, error: "Missing filePath" }, 400);
			return;
		}
		const app = checkOpenInAppId(appId);
		if (!app.ok) {
			json(res, { ok: false, error: app.error }, 400);
			return;
		}
		// Resolve against the server-supplied roots only (never a client `base`),
		// then containment-check.
		const abs = resolveOpenInTarget(filePath, null, options.resolveRoot);
		if (abs == null) {
			json(res, { ok: false, error: "Path is outside the allowed directory" }, 403);
			return;
		}
		json(res, await openFileInApp(abs, app.app.id, parseOpenInLine(line)), 200);
	} catch (err) {
		json(res, { ok: false, error: err instanceof Error ? err.message : "Failed to open file" }, 500);
	}
}
