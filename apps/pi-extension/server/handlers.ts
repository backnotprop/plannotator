/**
 * Shared request handlers reused across plan, review, and annotate servers.
 * handleImageRequest, handleUploadRequest, handleDraftRequest, handleFavicon
 */

import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { pipeline } from "node:stream";
import { join, resolve as resolvePath } from "node:path";
import { saveDraft, loadDraft, deleteDraft, getDraftGeneration, missingDraftHeaders, draftKeyOf, draftKeyRefusal, DRAFT_KEY_HEADER, type DraftIdentity } from "../generated/draft.ts";
import { type createReviewDraftSession, type ReviewDraftKeys } from "../generated/review-draft.ts";
import { faviconBody, faviconIcoBody } from "../generated/favicon.ts";
import { loadConfig } from "../generated/config.ts";
import { getPlannotatorDataDir } from "../generated/data-dir.ts";
import { customThemesAnswer, pageWithCustomThemes } from "../generated/theme-files.ts";
import { listReferenceSkills, readReferenceSkillContent } from "../generated/review-skill-loader.ts";

import { crossOriginRefusalBody } from "../generated/request-origin.ts";
import { checkServerSession, serverSessionMismatchBody } from "../generated/server-session.ts";
import { localImageContentType, localImageResponseHeaders } from "../generated/local-image.ts";
import { annotateMediaAnswer } from "../generated/html-assets-node.ts";
import { starAskRoute, starAskService, type StarAskSurface } from "../generated/star-ask.ts";
import { countToolUsage, USAGE_TOOL_COUNT_PATH } from "../generated/usage-report.ts";
import type { UsageToolGroup } from "../generated/usage-metrics.ts";
import { launchSwitchRoute, launchSwitchService } from "../generated/launch-switch.ts";
import { piPingVersion } from "./daily-ping.ts";
import { json, parseBody, send, toWebRequest } from "./helpers.ts";
import { isSameOriginRequest } from "./request-origin-guard.ts";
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
} from "./integrations.ts";

type Res = import("node:http").ServerResponse;

const ALLOWED_IMAGE_EXTENSIONS = new Set([
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"svg",
	"bmp",
	"ico",
	"tiff",
	"tif",
	"avif",
]);

const UPLOAD_DIR = join(tmpdir(), "plannotator");

function getExtension(filePath: string): string {
	const lastDot = filePath.lastIndexOf(".");
	if (lastDot === -1) return "";
	return filePath.slice(lastDot + 1).toLowerCase();
}

function validateImagePath(rawPath: string, cwd?: string): {
	valid: boolean;
	resolved: string;
	error?: string;
} {
	const resolved = cwd ? resolvePath(cwd, rawPath) : resolvePath(rawPath);
	const ext = getExtension(resolved);

	if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
		return {
			valid: false,
			resolved,
			error: "Path does not point to a supported image file",
		};
	}

	return { valid: true, resolved };
}

function validateUploadExtension(fileName: string): {
	valid: boolean;
	ext: string;
	error?: string;
} {
	const ext = getExtension(fileName) || "png";
	if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
		return {
			valid: false,
			ext,
			error: `File extension ".${ext}" is not a supported image type`,
		};
	}

	return { valid: true, ext };
}

/**
 * `/api/annotate-media` (packages/server/shared-handlers.ts
 * `handleAnnotateMedia`): the same answer, its byte span streamed from disk.
 */
export function handleAnnotateMediaRequest(req: IncomingMessage, res: Res, url: URL, servedDocuments: ReadonlySet<string>): void {
	if (!isSameOriginRequest(req)) return send(res, "Access denied", 403);
	const range = typeof req.headers.range === "string" ? req.headers.range : null;
	const answer = annotateMediaAnswer(url.searchParams.get("path"), url.searchParams.get("base"), servedDocuments, range);
	if (!("headers" in answer)) return send(res, "Video unavailable", answer.status);
	res.writeHead(answer.status, answer.headers);
	if (!("path" in answer) || answer.end < answer.start) {
		res.end();
		return;
	}
	pipeline(createReadStream(answer.path, { start: answer.start, end: answer.end }), res, () => {});
}

// Every /api/image answer carries the sandbox CSP, nosniff and CORP (see
// generated/local-image.ts): an SVG opened directly must not run script on the
// session origin.
const TEXT_HEADERS = localImageResponseHeaders("text/plain; charset=utf-8");

/** `cwd`: the folder a relative `path` resolves against (the Pi session's); absent, the process's. */
export function handleImageRequest(res: Res, url: URL, cwd?: string): void {
	const imagePath = url.searchParams.get("path");
	if (!imagePath) {
		send(res, "Missing path parameter", 400, TEXT_HEADERS);
		return;
	}

	const tryServePath = (candidate: string): boolean => {
		const validation = validateImagePath(candidate, cwd);
		if (!validation.valid) return false;
		try {
			if (!existsSync(validation.resolved)) return false;
			const data = readFileSync(validation.resolved);
			send(
				res,
				data,
				200,
				localImageResponseHeaders(localImageContentType(validation.resolved)),
			);
			return true;
		} catch {
			return false;
		}
	};

	if (tryServePath(imagePath)) return;

	const base = url.searchParams.get("base");
	if (
		base &&
		!imagePath.startsWith("/") &&
		tryServePath(resolvePath(base, imagePath))
	) {
		return;
	}

	const validation = validateImagePath(imagePath, cwd);
	if (!validation.valid) {
		send(res, validation.error || "Invalid image path", 403, TEXT_HEADERS);
		return;
	}

	send(res, "File not found", 404, TEXT_HEADERS);
}

export async function handleUploadRequest(
	req: IncomingMessage,
	res: Res,
): Promise<void> {
	try {
		const request = toWebRequest(req);
		const formData = await request.formData();
		const file = formData.get("file");
		if (
			!file ||
			typeof file !== "object" ||
			!("arrayBuffer" in file) ||
			!("name" in file)
		) {
			json(res, { error: "No file provided" }, 400);
			return;
		}

		const upload = file as File;
		const extResult = validateUploadExtension(upload.name);
		if (!extResult.valid) {
			json(res, { error: extResult.error }, 400);
			return;
		}

		mkdirSync(UPLOAD_DIR, { recursive: true });
		const tempPath = join(UPLOAD_DIR, `${randomUUID()}.${extResult.ext}`);
		const bytes = Buffer.from(await upload.arrayBuffer());
		writeFileSync(tempPath, bytes);
		json(res, { path: tempPath, originalName: upload.name });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Upload failed";
		json(res, { error: message }, 500);
	}
}

/** A save or delete a page left open on this address means for another review's draft: answered 409 (draft.ts `draftKeyRefusal`). */
export function refuseDraftKey(url: URL, res: Res, keys: DraftIdentity): boolean {
	const refusal = draftKeyRefusal(url, keys);
	if (refusal) json(res, refusal, 409);
	return refusal !== null;
}

/** Say which draft a GET /api/draft answer is. */
export function sayDraftKey(res: Res, keys: DraftIdentity): void {
	res.setHeader(DRAFT_KEY_HEADER, draftKeyOf(keys));
}

export function handleDraftRequest(
	req: IncomingMessage,
	res: Res,
	draftKey: string,
): Promise<void> | void {
	if (req.method === "POST") {
		return parseBody(req)
			.then((body) => {
				saveDraft(draftKey, body);
				json(res, { ok: true });
			})
			.catch((err: unknown) => {
				const message = err instanceof Error ? err.message : "Failed to save draft";
				console.error(`[draft] save failed: ${message}`);
				json(res, { error: message }, 500);
			});
	} else if (req.method === "DELETE") {
		deleteDraft(draftKey, readDraftGenerationFromUrl(req));
		json(res, { ok: true });
	} else {
		const draft = loadDraft(draftKey);
		if (!draft) {
			sendMissingDraft(res, getDraftGeneration(draftKey));
			return;
		}
		json(res, draft);
	}
}

/**
 * Code-review /api/draft (#1590). Mirrors the Bun review route: unsupported
 * surfaces carry only the patch hash and every call degrades to the
 * plain draft functions, byte-identical to handleDraftRequest.
 */
export function handleReviewDraftRequest(
	req: IncomingMessage,
	res: Res,
	keys: ReviewDraftKeys,
	drafts: ReturnType<typeof createReviewDraftSession>,
): Promise<void> | void {
	const clientId = new URL(req.url ?? "/", "http://localhost").searchParams.get("client");
	if (req.method === "POST") {
		return parseBody(req)
			.then((body) => {
				const saved = drafts.save(keys, body, clientId);
				// Target-backed drafts report stale saves; unsupported surfaces
				// retain the historical always-ok response.
				if (!saved && keys.targetKey) {
					json(res, { ok: false, error: "stale draft generation", ...drafts.state(keys) }, 409);
					return;
				}
				json(res, { ok: true });
			})
			.catch((err: unknown) => {
				const message = err instanceof Error ? err.message : "Failed to save draft";
				console.error(`[draft] save failed: ${message}`);
				json(res, { error: message }, 500);
			});
	} else if (req.method === "DELETE") {
		drafts.remove(keys, readDraftGenerationFromUrl(req), clientId);
		json(res, { ok: true });
	} else {
		const loaded = drafts.load(keys, clientId);
		if (loaded.found) {
			json(res, loaded.draft);
			return;
		}
		sendMissingDraft(res, loaded.draftGeneration);
	}
}

export function sendMissingDraft(res: Res, draftGeneration: number | null): void {
	res.writeHead(204, missingDraftHeaders(draftGeneration));
	res.end();
}

function readDraftGenerationFromUrl(req: IncomingMessage): number | undefined {
	const url = new URL(req.url ?? "/", "http://localhost");
	const raw = url.searchParams.get("generation") ?? url.searchParams.get("draftGeneration");
	if (raw === null) return undefined;
	const value = Number(raw);
	return Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function readDraftGenerationFromBody(body: unknown): number | undefined {
	if (!body || typeof body !== "object") return undefined;
	const value = (body as { draftGeneration?: unknown }).draftGeneration;
	return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export { readDraftGenerationFromUrl };

/**
 * Serve the app favicon. Mirrors packages/server/shared-handlers.ts
 * handleFavicon() exactly: one icon for everybody, `/favicon.ico` the .ico and
 * `/favicon.png` the PNG, not cached. See that file.
 */
export function handleFavicon(res: Res, pathname = "/favicon.png"): void {
	const { body, contentType } = pathname === "/favicon.ico" ? faviconIcoBody() : faviconBody();
	send(res, Buffer.from(body), 200, {
		"Content-Type": contentType,
		"Cache-Control": "no-cache",
	});
}

/**
 * `/plannotator-themes.js`: the person's own themes for the page's first
 * frame, and with `?syntax=<id>` that theme's code colours. Mirrors
 * packages/server/shared-handlers.ts handleCustomThemesScript() (the answer
 * itself is packages/shared/theme-files.ts, vendored).
 */
/** The page with the person's themes written in (mirrors shared-handlers.ts customThemesPage). */
export function customThemesPage(html: string): string {
	return pageWithCustomThemes(html, getPlannotatorDataDir(), loadConfig({ quiet: true }).theme);
}

export function handleCustomThemesScript(res: Res, search: URLSearchParams = new URLSearchParams()): void {
	const answer = customThemesAnswer(getPlannotatorDataDir(), search);
	send(res, Buffer.from(answer.body), answer.status, answer.headers);
}

/**
 * List global agent skills for comment skill references. Used by plan +
 * annotate servers. Takes no client input (fixed roots only) and degrades to an
 * empty catalog on any failure so the composer never breaks.
 */
export function handleReferenceSkillsRequest(res: Res): void {
	try {
		json(res, { skills: listReferenceSkills() });
	} catch (err) {
		console.error(
			`[plannotator] Skill catalog failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		json(res, { skills: [] });
	}
}

/**
 * Serve a referenced skill's SKILL.md contents for feedback injection
 * (`?name=<skill>`). Used by plan + annotate servers. The name is matched
 * against discovered skills only — it is never used as a path — so traversal
 * and absolute-path inputs answer 404, never a file outside the skill roots.
 */
export function handleReferenceSkillContentRequest(res: Res, url: URL): void {
	try {
		const name = url.searchParams.get("name") ?? "";
		const skill = readReferenceSkillContent(name);
		if (!skill) {
			json(res, { error: "Skill not found" }, 404);
			return;
		}
		json(res, { skill });
	} catch (err) {
		console.error(
			`[plannotator] Skill content failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		json(res, { error: "Skill content failed" }, 500);
	}
}

/**
 * Save to external note apps (Obsidian, Bear, Octarine, Notion). Used by plan + annotate servers.
 * Mirrors packages/server/shared-handlers.ts handleSaveNotes: another site's
 * page is refused (403) and a stale tab's `serverSession` (409) before
 * anything is written or opened.
 */
export async function handleSaveNotesRequest(
	req: IncomingMessage,
	res: Res,
	options: { serverSession?: string; notion?: boolean } = {},
): Promise<void> {
	if (!isSameOriginRequest(req)) {
		json(res, crossOriginRefusalBody(), 403);
		return;
	}
	const results: {
		obsidian?: IntegrationResult;
		bear?: IntegrationResult;
		octarine?: IntegrationResult;
		notion?: IntegrationResult;
	} = {};
	try {
		const body = await parseBody(req);
		if (options.serverSession !== undefined && checkServerSession(body, options.serverSession) === "mismatch") {
			json(res, serverSessionMismatchBody(), 409);
			return;
		}
		const promises: Promise<void>[] = [];
		const obsConfig = body.obsidian as ObsidianConfig | undefined;
		const bearConfig = body.bear as BearConfig | undefined;
		const octConfig = body.octarine as OctarineConfig | undefined;
		const notionConfig = body.notion as NotionConfig | undefined;
		if (obsConfig?.vaultPath && obsConfig?.plan) {
			promises.push(
				saveToObsidian(obsConfig).then((r) => {
					results.obsidian = r;
				}),
			);
		}
		if (bearConfig?.plan) {
			promises.push(
				saveToBear(bearConfig).then((r) => {
					results.bear = r;
				}),
			);
		}
		if (octConfig?.plan && octConfig?.workspace) {
			promises.push(
				saveToOctarine(octConfig).then((r) => {
					results.octarine = r;
				}),
			);
		}
		if (options.notion && notionConfig?.plan && notionConfig?.parentPageId) {
			promises.push(
				saveToNotion(notionConfig).then((r) => {
					results.notion = r;
				}),
			);
		}
		await Promise.allSettled(promises);
		for (const [name, result] of Object.entries(results)) {
			if (!result?.success && result)
				console.error(`[${name}] Save failed: ${result.error}`);
		}
	} catch (err) {
		console.error(`[Save Notes] Error:`, err);
		json(res, { error: "Save failed" }, 500);
		return;
	}
	json(res, { ok: true, results });
}

/**
 * The "Star the repo" ask on the done screen (generated/star-ask.ts, the Bun servers' `handleStarAsk`):
 * `POST /api/star-ask/claim`, `/shown` and `/answer`. False for any other path. A release is the published package
 * (release CI's `release.json`, as for the daily ping). In remote mode it never shows: gh there is the server
 * machine's login, not the person's own.
 */
export async function handleStarAskRequest(
	req: IncomingMessage,
	res: import("node:http").ServerResponse,
	url: URL,
	surface: StarAskSurface,
	remote: boolean,
): Promise<boolean> {
	if (!url.pathname.startsWith("/api/star-ask/")) return false;
	const body = req.method === "POST" ? await parseBody(req) : undefined;
	const answered = await starAskRoute(starAskService(() => piPingVersion() !== undefined), surface, req.method ?? "GET", url.pathname, body, { remote });
	if (!answered) return false;
	json(res, answered.body, answered.status);
	return true;
}

/** The largest `/api/usage-count` body read (the Bun servers' USAGE_COUNT_MAX_BODY_BYTES). */
const USAGE_COUNT_MAX_BODY_BYTES = 4096;

/**
 * The body as text, or null once it passes `max` bytes: the read stops there (the rest flows by unkept), so a body
 * with no Content-Length (a chunked one) is never held whole. Never rejects.
 */
function readCappedBody(req: IncomingMessage, max: number): Promise<string | null> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let done = false;
		const finish = (text: string | null) => {
			if (done) return;
			done = true;
			chunks.length = 0;
			resolve(text);
		};
		req.on("data", (chunk: Buffer | string) => {
			if (done) return;
			const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			size += bytes.byteLength;
			if (size > max) return finish(null);
			chunks.push(bytes);
		});
		req.on("end", () => finish(Buffer.concat(chunks).toString("utf-8")));
		req.on("error", () => finish(null));
	});
}

/**
 * The toolbar's counts for the anonymous usage totals (generated/usage-report.ts, the Bun servers' `handleUsageCount`):
 * `POST /api/usage-count`, 204. Same origin only (another site's POST gets 403 and counts nothing); a body over
 * USAGE_COUNT_MAX_BODY_BYTES is not read. Never throws; nothing at exit waits on it. False for any other path.
 */
export async function handleUsageCountRequest(req: IncomingMessage, res: import("node:http").ServerResponse, url: URL, group: UsageToolGroup): Promise<boolean> {
	if (url.pathname !== USAGE_TOOL_COUNT_PATH) return false;
	try {
		if (req.method === "POST") {
			if (!isSameOriginRequest(req)) {
				json(res, crossOriginRefusalBody(), 403);
				return true;
			}
			const declared = Number(req.headers["content-length"] ?? "0");
			if (declared <= USAGE_COUNT_MAX_BODY_BYTES) {
				// Never more than the cap is read, with or without a Content-Length (a chunked body included).
				const text = await readCappedBody(req, USAGE_COUNT_MAX_BODY_BYTES);
				if (text !== null) countToolUsage(group, JSON.parse(text));
			}
		}
		res.writeHead(204);
		res.end();
	} catch {
		// A count is never worth an error.
		if (!res.headersSent) {
			res.writeHead(204);
			res.end();
		}
	}
	return true;
}

/** This process's launch switch (generated/launch-switch.ts): a release is the published package (release CI's `release.json`). */
export const piLaunchSwitch = () => launchSwitchService(() => piPingVersion() !== undefined);

/**
 * The launch switch's one-time dialog (generated/launch-switch.ts, the Bun servers' `handleLaunchSwitch`):
 * `POST /api/launch-switch/claim`, `/shown` and `/answer`, answered from the kept copy only. False for any other path.
 */
export async function handleLaunchSwitchRequest(req: IncomingMessage, res: import("node:http").ServerResponse, url: URL): Promise<boolean> {
	if (!url.pathname.startsWith("/api/launch-switch/")) return false;
	const body = req.method === "POST" ? await parseBody(req) : undefined;
	const answered = launchSwitchRoute(piLaunchSwitch(), req.method ?? "GET", url.pathname, body);
	if (!answered) return false;
	json(res, answered.body, answered.status);
	return true;
}
