/**
 * Reference/document route handlers for the plan server.
 *
 * Handles /api/doc, /api/obsidian/vaults, /api/reference/obsidian/files,
 * /api/reference/obsidian/doc, and /api/reference/files. Extracted from index.ts for modularity.
 */

import { existsSync, statSync } from "fs";
import { resolve } from "path";
import { buildFileTree, isFileBrowserExcludedPath } from "@plannotator/shared/reference-common";
import { listFileBrowserFiles } from "@plannotator/shared/file-browser-files";
import {
	filterWorkspaceStatusForDirectory,
	getWorkspaceStatusForDirectory,
	getWorkspaceStatusRelativePaths,
	type WorkspaceFileChange,
} from "@plannotator/shared/workspace-status";
import { parseCodePath, type ParsedCodePath } from "@plannotator/shared/code-file";
import { detectObsidianVaults } from "./integrations";
import {
	resolveUserPath,
	warmFileListCache,
	getAnnotatableDocRegex,
	MAX_ANNOTATABLE_FILE_BYTES,
	isAnnotatableTextPath,
} from "@plannotator/shared/resolve-file";
import { documentRenderKindForPath, isDocumentRenderKind } from "@plannotator/shared/annotatable";
import {
	DOC_ACCESS_DENIED,
	DOC_TOO_LARGE,
	docResolutionError,
	getAllowedRootPaths,
	getTrustedBaseDir,
	isDocServeAllowed,
	isPathAllowed,
	isPlanDirBase,
	relativizeToAllowedRoots,
	resolveAllowedDocPath,
	resolvePlanLinkedDoc,
	resolveCodeFileInRoots,
	resolveDocTarget,
	type PlanFile,
	type DocErrorPayload,
	type ResolveAllowedDocPathResult,
} from "@plannotator/shared/doc-resolve";
import { htmlToMarkdown } from "@plannotator/shared/html-to-markdown";
import { vaultDocRefusal } from "@plannotator/shared/reference-reader";
import { disabledSourceSave, type SourceFileSnapshot, type SourceSaveCapability } from "@plannotator/shared/source-save";
import {
	createBundleSourceSaveCapability,
	createSourceSaveCapability,
	createSourceSaveCapabilityFromSnapshot,
	readSourceFileSnapshot,
	resolveExistingSourceSaveFile,
} from "@plannotator/shared/source-save-node";
import type { AnnotateHistoryResult } from "@plannotator/shared/annotate-history";
import type { CodeHighlighter } from "./code-highlighter";

/**
 * Subset of AnnotateHistoryResult the folder /api/doc path actually needs.
 * `diffCurrent` is omitted: it always equals the request's own `content` and
 * the client never reads it off this response (the single-file /api/plan
 * payload still returns the full AnnotateHistoryResult, `diffCurrent`
 * included, for legacy shape parity — see annotate.ts).
 */
export type FolderAnnotateHistory = Omit<AnnotateHistoryResult, "diffCurrent" | "isNew">;

// --- Route handlers ---

// History eligibility for folder /api/doc documents is `isAnnotatableTextPath`
// (ANNOTATABLE_TEXT_REGEX in @plannotator/core/annotatable) — the exact set the
// single-file pipeline snapshots (.md/.mdx/.txt plus the plain-text config
// formats; no HTML, no .env). Reusing the canonical predicate keeps cross-mode
// slug continuity: a .yaml with single-file history must diff when opened via
// its folder too.

export interface HandleDocOptions {
	rewriteHtml?: (html: string, filepath: string) => string;
	sourceSaveFilePath?: string;
	sourceSaveFolderPath?: string;
	/** A review of several files: the real paths of its own files that source save may write
	 *  (`resolveBundleSourceSavePaths`). Every other document stays read-only. */
	sourceSaveBundlePaths?: ReadonlySet<string>;
	onSourceDocumentServed?: (path: string) => void;
	onDocumentServed?: (path: string) => void;
	rootPaths?: string[];
	/** A reader on this machine (`isThisMachineReader`, this-machine-reader.ts): documents are served from anywhere, code files keep the roots (`isDocServeAllowed`). */
	anyPath?: boolean;
	/** Highlights a code file for the popout. When it cannot, the page highlights the file itself. */
	highlighter: CodeHighlighter;
	/** Plan review: the plan file on disk, whose directory serves the documents the plan links. */
	planFile?: PlanFile | null;
	/**
	 * When set, /api/doc runs annotate's per-file version-history pipeline for
	 * eligible markdown-branch documents (local file under an allowed root,
	 * any annotatable plain-text extension per `isAnnotatableTextPath`, not
	 * HTML, not a converted doc, under the annotatable size cap already
	 * enforced above) and merges `previousPlan`/`versionInfo` into the
	 * response — the same field names the single-file /api/plan payload uses
	 * (which additionally returns `diffCurrent`; the folder path omits it
	 * since it always equals the document's own content and the client never
	 * reads it). `compute` is expected to memoize per resolved path itself
	 * (the annotate server keys its cache by path in its own closure); this
	 * module only decides *whether* to call it.
	 */
	annotateHistory?: {
		compute: (resolvedFilePath: string, content: string) => FolderAnnotateHistory | null;
	};
	/**
	 * Single-file rendered-HTML sessions: when /api/doc serves the session's
	 * ROOT document (`path` equals the resolved root path) as raw HTML, merge
	 * the version-diff fields `compute` derives from the bytes just read
	 * (`previousPlan`/`versionInfo`/`diffHtml`, the same names /api/plan
	 * uses) into the response. This is what lets the in-app Refresh keep the
	 * version diff. Every other document is untouched.
	 */
	rootHtmlVersionDiff?: {
		path: string;
		compute: (currentHtml: string) => Record<string, unknown>;
	};
}

interface HandleDocExistsOptions {
	/** Told when a linked code file exists, so the first one opens without waiting for it to load. */
	highlighter: CodeHighlighter;
	rootPath?: string;
	rootPaths?: string[];
}

// Re-exported for the annotate version endpoints, which import it from here.
export { resolveAllowedDocPath, type ResolveAllowedDocPathResult };

function errorResponse(payload: DocErrorPayload): Response {
	return Response.json(payload.body, { status: payload.status });
}

type DocOptionsResult<T> = T & {
	sourceSave?: SourceSaveCapability;
	previousPlan?: string | null;
	versionInfo?: AnnotateHistoryResult["versionInfo"];
};

function applyDocOptions<T extends Record<string, unknown>>(
	data: T,
	options: HandleDocOptions,
	sourceSnapshot?: SourceFileSnapshot,
): DocOptionsResult<T> {
	const next: Record<string, unknown> = { ...data };
	// Root-document version diff (see HandleDocOptions.rootHtmlVersionDiff):
	// computed on the raw bytes, before the asset rewrite below, because the
	// diff renderer rewrites its own output the same way.
	if (
		options.rootHtmlVersionDiff &&
		data.renderAs === "html" &&
		typeof data.rawHtml === "string" &&
		data.filepath === options.rootHtmlVersionDiff.path
	) {
		Object.assign(next, options.rootHtmlVersionDiff.compute(data.rawHtml));
	}
	if (
		typeof next.rawHtml === "string" &&
		typeof next.filepath === "string" &&
		options.rewriteHtml
	) {
		next.rawHtml = options.rewriteHtml(next.rawHtml, next.filepath);
	}
	// Annotate version history (folder mode only — see HandleDocOptions.annotateHistory).
	// Independent of the sourceSave branching below: only markdown-branch
	// documents (not HTML, not converted) with an annotatable plain-text
	// extension are eligible — the same set the single-file pipeline
	// snapshots. The 2MB annotatable-file size cap is already enforced by the
	// caller before any of these responses are built, so no separate check is
	// needed here.
	if (
		options.annotateHistory &&
		typeof data.filepath === "string" &&
		// Diagram and AsciiDoc sources take the markdown branch's raw text, so
		// they keep per-file version history exactly like a .txt.
		(data.renderAs === "markdown" || isDocumentRenderKind(data.renderAs)) &&
		data.isConverted !== true &&
		typeof data.markdown === "string" &&
		isAnnotatableTextPath(data.filepath)
	) {
		const history = options.annotateHistory.compute(data.filepath, data.markdown);
		if (history) {
			next.previousPlan = history.previousPlan;
			next.versionInfo = history.versionInfo;
		}
	}
	if (typeof data.filepath !== "string") {
		return (options.sourceSaveFolderPath || options.sourceSaveFilePath || options.sourceSaveBundlePaths
			? { ...next, sourceSave: disabledSourceSave("not-local-file") }
			: next) as DocOptionsResult<T>;
	}
	if (data.renderAs === "html") {
		return { ...next, sourceSave: disabledSourceSave("html-render") } as DocOptionsResult<T>;
	}
	if (data.isConverted === true) {
		return { ...next, sourceSave: disabledSourceSave("converted-source") } as DocOptionsResult<T>;
	}
	if (options.sourceSaveFilePath) {
		const sourcePath = resolveExistingSourceSaveFile("single-file", options.sourceSaveFilePath);
		const doc = sourceSnapshot
			? createSourceSaveCapabilityFromSnapshot("single-file", data.filepath, sourceSnapshot)
			: createSourceSaveCapability("single-file", data.filepath);
		if (sourcePath && doc.enabled && sourcePath === doc.path) {
			options.onSourceDocumentServed?.(doc.path);
			return { ...next, sourceSave: doc } as DocOptionsResult<T>;
		}
	}
	if (options.sourceSaveBundlePaths) {
		const doc = createBundleSourceSaveCapability(data.filepath, options.sourceSaveBundlePaths, sourceSnapshot);
		if (doc?.enabled) {
			options.onSourceDocumentServed?.(doc.path);
			return { ...next, sourceSave: doc } as DocOptionsResult<T>;
		}
	}
	if (!options.sourceSaveFolderPath) return next as DocOptionsResult<T>;
	const sourceSave = sourceSnapshot
		? createSourceSaveCapabilityFromSnapshot("folder-file", data.filepath, sourceSnapshot, options.sourceSaveFolderPath)
		: createSourceSaveCapability("folder-file", data.filepath, options.sourceSaveFolderPath);
	if (sourceSave.enabled) options.onSourceDocumentServed?.(sourceSave.path);
	return {
		...next,
		sourceSave,
	} as DocOptionsResult<T>;
}

function docJson(data: Record<string, unknown>, options: HandleDocOptions, sourceSnapshot?: SourceFileSnapshot): Response {
	if (typeof data.filepath === "string") options.onDocumentServed?.(data.filepath);
	return Response.json(applyDocOptions(data, options, sourceSnapshot));
}

/** The render decision is a pure function of resolved path plus `?convert=1`. */
async function readDocument(path: string, convert: boolean, options: HandleDocOptions): Promise<Response> {
	if (Bun.file(path).size > MAX_ANNOTATABLE_FILE_BYTES) {
		return errorResponse(DOC_TOO_LARGE);
	}
	try {
		const snapshot = readSourceFileSnapshot(path);
		if (/\.html?$/i.test(path)) {
			return convert
				? docJson({ markdown: htmlToMarkdown(snapshot.text), filepath: path, isConverted: true, renderAs: "markdown" }, options)
				: docJson({ rawHtml: snapshot.text, renderAs: "html", filepath: path }, options);
		}
		// A diagram or AsciiDoc source is served as its raw text with the engine
		// named in `renderAs`; the editor renders a diagram through the same
		// DiagramBlock a ```mermaid fence uses, and AsciiDoc through its own
		// block parser, instead of the markdown pipeline.
		const renderKind = documentRenderKindForPath(path);
		return docJson(
			{ markdown: snapshot.text, filepath: path, renderAs: renderKind ?? "markdown" },
			options,
			snapshot,
		);
	} catch {
		return Response.json({ error: "Failed to read file" }, { status: 500 });
	}
}

async function readCodeFile(path: string, input: string, parsed: ParsedCodePath, highlighter: CodeHighlighter): Promise<Response> {
	try {
		const file = Bun.file(path);
		if (file.size > MAX_ANNOTATABLE_FILE_BYTES) {
			return errorResponse(DOC_TOO_LARGE);
		}
		const contents = await file.text();
		const displayName = path.split("/").pop() || path;
		const highlighted = await highlighter.highlight({ name: displayName, contents });
		if (!highlighted.ok) {
			const { kind, cause } = highlighted.error;
			console.error(`[plannotator] could not highlight ${path} (${kind}): ${cause}. The page highlights it instead.`);
		}
		const prerenderedHTML = highlighted.ok ? highlighted.html : undefined;
		return Response.json({ codeFile: true, contents, filepath: path, prerenderedHTML, line: parsed.line, lineEnd: parsed.lineEnd });
	} catch {
		return Response.json({ error: `File not found: ${input}` }, { status: 404 });
	}
}

/** Serve a linked markdown document. Resolves absolute, relative, or bare filename paths. */
export async function handleDoc(req: Request, options: HandleDocOptions): Promise<Response> {
	const url = new URL(req.url);
	const requestedPath = url.searchParams.get("path");
	if (!requestedPath) {
		return Response.json({ error: "Missing path parameter" }, { status: 400 });
	}

	const allowedRoots = getAllowedRootPaths(options);
	// Side-channel: kick off a code-file walk for the project root so that any
	// /api/doc/exists POST issued by the rendered linked-doc lands on warm cache.
	for (const root of allowedRoots) {
		void warmFileListCache(root, "code");
	}

	const base = url.searchParams.get("base");
	// A base is only honored when it is itself inside an allowed root. The plan
	// directory base is for the plan's own links (below): root resolution runs
	// without it, so a plan stored inside the project keeps the project-root
	// fallback, HTML links included.
	const anyPath = options.anyPath === true;
	const resolvedBase = isPlanDirBase(base, options.planFile) ? null : getTrustedBaseDir(base, allowedRoots, anyPath);
	// HTML renders raw by default; `?convert=1` (set by the frontend when the session's
	// --markdown preference is on) forces Turndown conversion instead.
	const convert = url.searchParams.get("convert") === "1";
	// `?doc=1` (set by the file browser) forces annotatable plain-text rendering
	// for extensions that overlap CODE_FILE_REGEX (.yaml, .json, .toml, .ini,
	// .xml). Without it, those paths keep the syntax-highlighted code-file
	// popout response, so code-file links inside documents are unaffected.
	const forceDoc = url.searchParams.get("doc") === "1";

	// The plan's own directory is usually outside every root, so a document it
	// links is served here rather than through root resolution. A linked file
	// beside the plan shadows a project document of the same relative name.
	const planDoc = resolvePlanLinkedDoc(requestedPath, base, options.planFile);
	if (planDoc) return readDocument(planDoc, convert, options);

	const resolution = await resolveDocTarget(requestedPath, {
		base: resolvedBase,
		forceDoc,
		roots: allowedRoots,
		anyPath,
	});
	// The one authorization site. A named path is gated whether or not it
	// exists, so an escaping name is denied rather than reported absent.
	const named = resolution.kind === "file" || resolution.kind === "not_found" ? resolution.path : undefined;
	if (named !== undefined && !isDocServeAllowed(named, resolution.kind === "file" ? resolution.render : null, allowedRoots, anyPath)) {
		return errorResponse(DOC_ACCESS_DENIED);
	}
	if (resolution.kind !== "file") {
		return errorResponse(docResolutionError(resolution, allowedRoots));
	}
	return resolution.render === "code"
		? readCodeFile(resolution.path, requestedPath, resolution.code, options.highlighter)
		: readDocument(resolution.path, convert, options);
}

/**
 * Batch existence check for code-file paths the renderer wants to linkify.
 * POST /api/doc/exists with { paths: string[] } returns { results: { [path]: ValidationEntry } }.
 * Reads from the warm file-list cache populated at plan/annotate load.
 */
export async function handleDocExists(req: Request, options: HandleDocExistsOptions): Promise<Response> {
	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "Invalid JSON" }, { status: 400 });
	}
	const paths = (body as { paths?: unknown })?.paths;
	if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) {
		return Response.json({ error: "Expected { paths: string[] }" }, { status: 400 });
	}
	if (paths.length > 500) {
		return Response.json({ error: "Too many paths (max 500)" }, { status: 400 });
	}
	const allowedRoots = getAllowedRootPaths(options);
	const baseRaw = (body as { base?: unknown })?.base;
	const baseDir = typeof baseRaw === "string" && baseRaw.length > 0
		? getTrustedBaseDir(baseRaw, allowedRoots)
		: null;
	const results: Record<
		string,
		| { status: "found"; resolved: string }
		| { status: "ambiguous"; matches: string[] }
		| { status: "missing" }
		| { status: "unavailable" }
	> = {};

	await Promise.all(
		(paths as string[]).map(async (p) => {
			const r = await resolveCodeFileInRoots(parseCodePath(p).filePath, allowedRoots, baseDir);
			if (r.kind === "found") {
				results[p] = isPathAllowed(r.path, allowedRoots)
					? { status: "found", resolved: r.path }
					: { status: "missing" };
			} else if (r.kind === "ambiguous") {
				results[p] = {
					status: "ambiguous",
					matches: r.matches.map((m) => relativizeToAllowedRoots(m, allowedRoots)),
				};
			} else if (r.kind === "unavailable") {
				results[p] = { status: "unavailable" };
			} else {
				results[p] = { status: "missing" };
			}
		}),
	);

	if (Object.values(results).some((r) => r.status === "found")) options.highlighter.prepare();
	return Response.json({ results });
}

/** Detect available Obsidian vaults. */
export function handleObsidianVaults(): Response {
	const vaults = detectObsidianVaults();
	return Response.json({ vaults });
}

/** List Obsidian vault files as a nested tree. */
export async function handleObsidianFiles(req: Request): Promise<Response> {
	const url = new URL(req.url);
	const vaultPath = url.searchParams.get("vaultPath");
	if (!vaultPath) {
		return Response.json(
			{ error: "Missing vaultPath parameter" },
			{ status: 400 },
		);
	}

	const resolvedVault = resolveUserPath(vaultPath);
	if (!existsSync(resolvedVault) || !statSync(resolvedVault).isDirectory()) {
		return Response.json({ error: "Invalid vault path" }, { status: 400 });
	}

	try {
		const glob = new Bun.Glob("**/*.{md,mdx}");
		const files: string[] = [];
		for await (const match of glob.scan({
			cwd: resolvedVault,
			onlyFiles: true,
		})) {
			if (match.includes(".obsidian/") || match.includes(".trash/")) continue;
			files.push(match);
		}
		files.sort();

		const tree = buildFileTree(files);
		return Response.json({ tree });
	} catch {
		return Response.json(
			{ error: "Failed to list vault files" },
			{ status: 500 },
		);
	}
}

/**
 * Read an Obsidian vault document. Supports direct path and bare filename search.
 * `thisMachine`: the reader is a page on this machine (`vaultDocRefusal`).
 */
export async function handleObsidianDoc(req: Request, thisMachine = false): Promise<Response> {
	const url = new URL(req.url);
	const vaultPath = url.searchParams.get("vaultPath");
	const filePath = url.searchParams.get("path");
	if (!vaultPath || !filePath) {
		return Response.json(
			{ error: "Missing vaultPath or path parameter" },
			{ status: 400 },
		);
	}
	if (!/\.mdx?$/i.test(filePath)) {
		return Response.json(
			{ error: "Only markdown files are supported" },
			{ status: 400 },
		);
	}

	const resolvedVault = resolveUserPath(vaultPath);
	let resolvedFile = resolve(resolvedVault, filePath);

	// If direct path doesn't exist and it's a bare filename, search the vault
	if (!existsSync(resolvedFile) && !filePath.includes("/")) {
		const glob = new Bun.Glob(`**/${filePath}`);
		const matches: string[] = [];
		for await (const match of glob.scan({
			cwd: resolvedVault,
			onlyFiles: true,
		})) {
			if (match.includes(".obsidian/") || match.includes(".trash/")) continue;
			matches.push(resolve(resolvedVault, match));
		}
		if (matches.length === 1) {
			resolvedFile = matches[0];
		} else if (matches.length > 1) {
			const relativePaths = matches.map((m) =>
				m.replace(resolvedVault + "/", ""),
			);
			return Response.json(
				{
					error: `Ambiguous filename '${filePath}': found ${matches.length} matches`,
					matches: relativePaths,
				},
				{ status: 400 },
			);
		}
	}

	// Inside the vault (after symlinks too, off this machine), a regular Markdown file, within 2MB.
	const refusal = vaultDocRefusal(resolvedFile, resolvedVault, thisMachine);
	if (refusal) return Response.json({ error: refusal.error }, { status: refusal.status });

	try {
		const file = Bun.file(resolvedFile);
		if (!(await file.exists())) {
			return Response.json(
				{ error: `File not found: ${filePath}` },
				{ status: 404 },
			);
		}
		const markdown = await file.text();
		return Response.json({ markdown, filepath: resolvedFile });
	} catch {
		return Response.json({ error: "Failed to read file" }, { status: 500 });
	}
}

// --- File Browser ---

// Resolved per call, not captured at module load: the accepted set includes
// the user's configured extra markdown extensions (#1307), which the shared
// resolver reads from config.json on first use.
function includeWorkspaceFile(relativePath: string, _change: WorkspaceFileChange): boolean {
	return getAnnotatableDocRegex().test(relativePath) && !isFileBrowserExcludedPath(relativePath);
}

/** List markdown files in a directory as a nested tree. */
export async function handleFileBrowserFiles(req: Request): Promise<Response> {
	const url = new URL(req.url);
	const dirPath = url.searchParams.get("dirPath");
	if (!dirPath) {
		return Response.json(
			{ error: "Missing dirPath parameter" },
			{ status: 400 },
		);
	}

	const resolvedDir = resolveUserPath(dirPath);
	if (!existsSync(resolvedDir) || !statSync(resolvedDir).isDirectory()) {
		return Response.json({ error: "Invalid directory path" }, { status: 400 });
	}

	try {
		// The user's own modified/untracked files are seeded before the walk, so
		// they are never the ones the cap leaves out.
		const workspaceStatus = filterWorkspaceStatusForDirectory(await getWorkspaceStatusForDirectory(resolvedDir), resolvedDir, includeWorkspaceFile);
		const listing = await listFileBrowserFiles(resolvedDir, {
			seed: getWorkspaceStatusRelativePaths(workspaceStatus, resolvedDir, includeWorkspaceFile),
		});
		const sortedFiles = listing.files;

		const tree = buildFileTree(sortedFiles);
		return Response.json({
			tree,
			workspaceStatus,
			truncated: listing.truncated,
			fileLimit: listing.limit,
		});
	} catch {
		return Response.json(
			{ error: "Failed to list directory files" },
			{ status: 500 },
		);
	}
}
