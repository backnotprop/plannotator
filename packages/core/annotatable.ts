/**
 * Annotatable file-type predicates — the single source of truth for which
 * files the annotate flow accepts (#1029).
 *
 * Annotate reads files as UTF-8 text, so any unambiguously plain-text format
 * is safe to accept. How each one renders is a separate question, answered by
 * `documentRenderKindForPath` below. The set is deliberately conservative:
 *
 * - Markdown/plain docs: .md .mdx .txt
 * - Config/data formats: .yaml .yml .json .jsonc .json5 .toml .ini .cfg
 *   .conf .properties .csv .tsv .log .xml .env.example
 * - LaTeX documents: .tex .ltx (typeset by the LaTeX reader, `renderAs: "latex"`)
 * - LaTeX support files: .sty .bib (shown as highlighted source, like config
 *   files; `.cls` is left out: Apex and VBA class files share it)
 * - Diagram sources: .mmd .mermaid (Mermaid) and .dot .gv (Graphviz)
 * - AsciiDoc: .adoc .asciidoc
 *
 * Diagram sources are a THIRD FAMILY, not markdown: they are plain UTF-8 text
 * (so they resolve, size-cap and version-history exactly like a `.txt`), but
 * the annotate surfaces render them through the diagram engine rather than the
 * markdown pipeline — the same DiagramBlock/DiagramViewer/DiagramPopout the
 * ```mermaid / ```dot fences in a plan use, with click-to-comment on nodes,
 * edges and clusters. `diagramRenderKindForPath` is the single predicate that
 * says which engine a path belongs to, and it is what the annotate servers
 * turn into the `renderAs` field on /api/plan and /api/doc. They are
 * deliberately NOT markdown: `shouldStripFrontmatter` returns false for them,
 * because a `.mmd` may legitimately open with Mermaid's own `--- ... ---`
 * config block, which is diagram content and must survive.
 *
 * AsciiDoc is a FOURTH FAMILY, wired the same way as diagrams: plain UTF-8
 * text everywhere on the server, `renderAs: "asciidoc"` on /api/plan and
 * /api/doc, and the editor parses it with the AsciiDoc block parser
 * (`packages/ui/utils/asciidocParser.ts`) instead of the markdown one.
 * `documentRenderKindForPath` covers both families. AsciiDoc has no
 * frontmatter, so `shouldStripFrontmatter` returns false for it.
 *
 * LaTeX documents (.tex/.ltx) are wired the same way: `renderAs: "latex"`, and
 * the editor typesets them with the LaTeX block parser
 * (`packages/ui/utils/latexParser.ts`), each block keeping its source lines.
 * A leading `---` in a `.tex` is content, never frontmatter. The support files
 * `.sty` and `.bib` stay in the code family below (LaTeX / BibTeX grammar).
 *
 * Config and data files are a FIFTH FAMILY, `renderAs: "code"`: the body is
 * the raw file, and the editor shows it as ONE code block, syntax-highlighted
 * in its own language (`codeDocumentLanguage`) and annotatable like any fence.
 * Through the markdown pipeline (#1099's first pass) a TOML or YAML comment
 * became a heading and a backticked name a code chip. `.txt` stays markdown:
 * it is prose as often as not.
 *
 * `.env` files (`.env`, `.env.local`, … — `isSecretEnvPath`) commonly hold
 * secrets, so they are annotatable only when the person names one: the CLI's
 * explicit path (an absolute path, or one relative to the project). They are
 * never found by name search, listed in the folder browser or opened as a
 * linked document, and an annotate session on one keeps nothing in the data
 * dir: no version history copy, no submit record, no feedback archive entry
 * (the servers turn annotate history off for it; `computeAnnotateHistory`
 * refuses it too). What the person then does with it is theirs: Ask AI, a
 * share link, the feedback the agent gets. Through 0.28.61 they were refused.
 * `.env.example` (the secret-free template convention) is an ordinary code
 * document. `.env` is still denylisted for the user-configurable extra
 * extensions below, so no config value makes it searchable or listed.
 *
 * Deliberate exclusions:
 * - Source-code extensions (.ts, .py, …) — those belong to the code-file
 *   link/popout system (`CODE_FILE_REGEX` in `code-file.ts`) and would also
 *   flood the annotate folder file browser.
 *
 * Note the overlap with `CODE_FILE_REGEX` (.yaml/.json/.toml/.ini/.xml appear
 * in both): a path's *rendering* depends on the surface. Code-file links
 * inside a document keep the syntax-highlighted popout; the annotate CLI and
 * the annotate file browser render the same file as an annotatable code
 * document (`renderAs: "code"`).
 *
 * User-configurable extras (#1307): a user may register additional extensions
 * (for example `.livemd`, Livebook notebooks) via `markdownExtensions` in
 * `~/.plannotator/config.json`. This module stays browser-safe and zero-dep,
 * so it never reads that config: the server resolves it once and threads the
 * normalized list in as the optional `extra` parameter every predicate here
 * accepts (default: none, i.e. exactly the built-in behavior). Extras are
 * always treated as MARKDOWN — rendered like `.md`, frontmatter stripped —
 * never as HTML.
 */

/** Built-in plain-text extension pattern (no leading anchor, no trailing `$`). */
const BUILTIN_TEXT_PATTERN =
	String.raw`(?:\.(?:mdx?|txt|adoc|asciidoc|mmd|mermaid|dot|gv|ya?ml|jsonc?|json5|toml|ini|cfg|conf|properties|csv|tsv|log|xml|tex|ltx|sty|bib)|\.env\.example)`;

/** Built-in plain-text + raw-HTML extension pattern. */
const BUILTIN_DOC_PATTERN =
	String.raw`(?:\.(?:mdx?|txt|adoc|asciidoc|mmd|mermaid|dot|gv|html?|ya?ml|jsonc?|json5|toml|ini|cfg|conf|properties|csv|tsv|log|xml|tex|ltx|sty|bib)|\.env\.example)`;

/** Which diagram engine a diagram-source extension belongs to. */
export type DiagramRenderKind = "mermaid" | "graphviz" | "plannotator-diagram";

const MERMAID_FILE_RE = /\.(?:mmd|mermaid)$/i;
const GRAPHVIZ_FILE_RE = /\.(?:dot|gv)$/i;

/**
 * The diagram engine `input` should render through, or null when it is not a
 * diagram source. Pure and path-only: the single source of truth behind the
 * `renderAs: "mermaid" | "graphviz"` field both annotate servers put on
 * /api/plan and /api/doc, and behind the editor's single-diagram document.
 */
export function diagramRenderKindForPath(input: string): DiagramRenderKind | null {
	const trimmed = input.trim();
	if (/\.diagram\.json$/i.test(trimmed)) return "plannotator-diagram";
	if (MERMAID_FILE_RE.test(trimmed)) return "mermaid";
	if (GRAPHVIZ_FILE_RE.test(trimmed)) return "graphviz";
	return null;
}

/** True when `value` is one of the diagram render kinds. */
export function isDiagramRenderKind(value: unknown): value is DiagramRenderKind {
	return value === "mermaid" || value === "graphviz" || value === "plannotator-diagram";
}

/**
 * The render kind an annotate SESSION should use for its root document, or
 * null when the session renders markdown/HTML as before. Both runtimes call
 * this with the same inputs so the Bun server and the Pi mirror cannot drift.
 *
 * Only a local file opened as itself qualifies: a raw-HTML session, a source
 * converted by Turndown/Jina, a URL target (whose path may end in `.dot` by
 * coincidence), and every non-`annotate` mode (folder pickers, agent
 * messages, live apps) keep their existing rendering.
 */
export function annotateDiagramRenderKind(options: {
	filePath: string;
	mode?: string;
	renderHtml?: boolean;
	sourceConverted?: boolean;
}): DiagramRenderKind | null {
	const kind = annotateDocumentRenderKind(options);
	return isDiagramRenderKind(kind) ? kind : null;
}

/** A text source that does not render through the markdown parser. */
export type DocumentRenderKind = DiagramRenderKind | "asciidoc" | "latex" | "code";

const ASCIIDOC_FILE_RE = /\.(?:adoc|asciidoc)$/i;
const LATEX_FILE_RE = /\.(?:tex|ltx)$/i;

/**
 * Config and data files, and LaTeX support files (.sty/.bib), shown as their
 * own text: one code block, never markdown. `.tex`/`.ltx` documents match
 * `LATEX_FILE_RE` first and go to the LaTeX reader instead.
 */
const CODE_DOCUMENT_RE = /(?:\.(?:ya?ml|jsonc?|json5|toml|ini|cfg|conf|properties|csv|tsv|log|xml|sty|bib)|\.env\.example)$/i;

/** A `.env` file that may hold secrets: `.env` or `.env.<anything>`, but not the `.env.example` template. */
const SECRET_ENV_RE = /(?:^|[\\/])\.env(?:\.[^\\/]+)?$/i;

/**
 * Whether `path` names a `.env` file (`.env`, `.env.local`, `.env.production`;
 * not `.env.example`). Annotatable only when named explicitly, and never
 * copied into the data dir (see the module comment).
 */
export function isSecretEnvPath(path: string | null | undefined): boolean {
	if (!path) return false;
	const trimmed = path.trim();
	return SECRET_ENV_RE.test(trimmed) && !/\.env\.example$/i.test(trimmed);
}

/**
 * Shiki grammar per code-document extension. `.cfg` and `.conf` have none:
 * the name says nothing about the syntax inside (an nginx `.conf` is not INI),
 * and a fence is never highlighted by guessing (#1212).
 */
const CODE_DOCUMENT_LANGUAGES: ReadonlyArray<readonly [RegExp, string]> = [
	[/\.ya?ml$/i, "yaml"],
	[/\.json$/i, "json"],
	[/\.jsonc$/i, "jsonc"],
	[/\.json5$/i, "json5"],
	[/\.toml$/i, "toml"],
	[/\.(?:ini|properties)$/i, "ini"],
	[/\.xml$/i, "xml"],
	[/\.csv$/i, "csv"],
	[/\.tsv$/i, "tsv"],
	[/\.log$/i, "log"],
	[/\.(?:tex|ltx|sty)$/i, "latex"],
	[/\.bib$/i, "bibtex"],
	[/\.env\.example$/i, "dotenv"],
	[SECRET_ENV_RE, "dotenv"],
];

/**
 * The grammar a `renderAs: "code"` document is highlighted with, or undefined
 * for a file shown as plain monospace text.
 */
export function codeDocumentLanguage(path: string | null | undefined): string | undefined {
	if (!path) return undefined;
	const trimmed = path.trim();
	return CODE_DOCUMENT_LANGUAGES.find(([re]) => re.test(trimmed))?.[1];
}

/**
 * The renderer `input` needs instead of the markdown parser, or null for
 * markdown. Diagram engines first, then AsciiDoc, then LaTeX, then config and
 * data files.
 * The `renderAs` value both annotate servers put on /api/plan and /api/doc for
 * a text source.
 */
export function documentRenderKindForPath(input: string): DocumentRenderKind | null {
	const diagram = diagramRenderKindForPath(input);
	if (diagram !== null) return diagram;
	const trimmed = input.trim();
	if (ASCIIDOC_FILE_RE.test(trimmed)) return "asciidoc";
	if (LATEX_FILE_RE.test(trimmed)) return "latex";
	return CODE_DOCUMENT_RE.test(trimmed) || isSecretEnvPath(trimmed) ? "code" : null;
}

/** True when `value` is a diagram kind, `"asciidoc"`, `"latex"` or `"code"`. */
export function isDocumentRenderKind(value: unknown): value is DocumentRenderKind {
	return isDiagramRenderKind(value) || value === "asciidoc" || value === "latex" || value === "code";
}

/**
 * `annotateDiagramRenderKind`'s session rule applied to every non-markdown
 * text kind: the render kind for an annotate session's root document, or null.
 */
export function annotateDocumentRenderKind(options: {
	filePath: string;
	mode?: string;
	renderHtml?: boolean;
	sourceConverted?: boolean;
}): DocumentRenderKind | null {
	if (options.renderHtml === true) return null;
	if (options.sourceConverted === true) return null;
	if ((options.mode ?? "annotate") !== "annotate") return null;
	if (/^https?:\/\//i.test(options.filePath.trim())) return null;
	return documentRenderKindForPath(options.filePath);
}

/** Plain-text file extensions annotate accepts as markdown-rendered text (no HTML). */
export const ANNOTATABLE_TEXT_REGEX = new RegExp(`${BUILTIN_TEXT_PATTERN}$`, "i");

/**
 * Everything the annotate surfaces can open: the plain-text set plus
 * .html/.htm (which render as raw HTML via their own branch). Used by folder
 * discovery and the file-browser listing.
 */
export const ANNOTATABLE_DOC_REGEX = new RegExp(`${BUILTIN_DOC_PATTERN}$`, "i");

/** Extensions a user may never register through config (see module comment). */
export const DENIED_MARKDOWN_EXTENSIONS = [".env"] as const;

/**
 * The dotenv family is denylisted as a family, not a single name: `.env`
 * itself, suffixed variants like `.prod.env`, and prefixed variants like
 * `.env.local` all commonly hold secrets, and annotate history copies file
 * contents into the data dir. (`.env.example` stays registerable only via
 * the built-in list, where it is a deliberate exception.)
 */
function isDeniedMarkdownExtension(ext: string): boolean {
	return ext.endsWith(".env") || ext.startsWith(".env.");
}

/** Shape a configured extension must have once trimmed and lowercased. */
const CONFIGURABLE_EXTENSION_RE = /^\.[a-z0-9][a-z0-9._-]*$/;

/** Longest configured extension accepted, including the leading dot. */
const MAX_CONFIGURABLE_EXTENSION_LENGTH = 24;

/** Most configured extensions kept, so a pathological config cannot bloat the regexes. */
const MAX_CONFIGURABLE_EXTENSIONS = 32;

function escapeRegExp(input: string): string {
	return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Normalize a user-supplied `markdownExtensions` value into the list the
 * predicates below accept. Invalid entries are dropped silently — a bad
 * config line must never break a session — and the result is deduplicated
 * against itself and against the built-in sets.
 *
 * An entry is kept only when it is a string that, trimmed and lowercased:
 *  - starts with a dot and otherwise contains only `[a-z0-9._-]`, which
 *    rejects path separators, globs, whitespace, and dotless names;
 *  - is at most `MAX_CONFIGURABLE_EXTENSION_LENGTH` characters;
 *  - is not in the denylisted dotenv family (`.env`, `.prod.env`,
 *    `.env.local`, ... — annotate must never copy secrets into the data dir;
 *    see `isDeniedMarkdownExtension`);
 *  - is not already covered by a built-in extension.
 */
export function normalizeMarkdownExtensions(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const result: string[] = [];
	for (const entry of value) {
		if (result.length >= MAX_CONFIGURABLE_EXTENSIONS) break;
		if (typeof entry !== "string") continue;
		const ext = entry.trim().toLowerCase();
		if (ext.length > MAX_CONFIGURABLE_EXTENSION_LENGTH) continue;
		if (!CONFIGURABLE_EXTENSION_RE.test(ext)) continue;
		if (isDeniedMarkdownExtension(ext)) continue;
		// Dedupe against the built-ins: `sample` is a stand-in filename so the
		// anchored built-in patterns match the extension the way they would on
		// a real path.
		if (ANNOTATABLE_DOC_REGEX.test(`sample${ext}`)) continue;
		if (result.includes(ext)) continue;
		result.push(ext);
	}
	return result;
}

const regexCache = new Map<string, RegExp>();

function buildRegex(basePattern: string, extra: readonly string[]): RegExp {
	if (extra.length === 0) {
		return basePattern === BUILTIN_TEXT_PATTERN
			? ANNOTATABLE_TEXT_REGEX
			: ANNOTATABLE_DOC_REGEX;
	}
	const key = `${basePattern}::${extra.join(",")}`;
	const cached = regexCache.get(key);
	if (cached) return cached;
	const alternation = [basePattern, ...extra.map(escapeRegExp)].join("|");
	const regex = new RegExp(`(?:${alternation})$`, "i");
	regexCache.set(key, regex);
	return regex;
}

/** Plain-text (markdown-rendered) extension matcher including configured extras. */
export function buildAnnotatableTextRegex(extra: readonly string[] = []): RegExp {
	return buildRegex(BUILTIN_TEXT_PATTERN, extra);
}

/** Plain-text + raw-HTML extension matcher including configured extras. */
export function buildAnnotatableDocRegex(extra: readonly string[] = []): RegExp {
	return buildRegex(BUILTIN_DOC_PATTERN, extra);
}

/** True when annotate can open `input` as a plain-text (markdown-rendered) document. */
export function isAnnotatableTextPath(input: string, extra: readonly string[] = []): boolean {
	return buildAnnotatableTextRegex(extra).test(input.trim());
}

/** True when annotate can open `input` at all (plain text or raw HTML). */
export function isAnnotatableDocPath(input: string, extra: readonly string[] = []): boolean {
	return buildAnnotatableDocRegex(extra).test(input.trim());
}

/**
 * The dotenv family as a file NAME (not a path): `.env` and any name ending in
 * `.env` (`prod.env`, `.prod.env`), `.envrc`, and `.env.*` outside the
 * annotatable docs (`.env.example` is a doc and stays). Shared by the Inbox's
 * attachment rule and the HTML asset route's hidden-path refusal.
 */
export function isDotenvFileName(name: string): boolean {
	if (/(^|\.)env$/i.test(name) || /^\.envrc$/i.test(name)) return true;
	return /^\.env\./i.test(name) && !isAnnotatableDocPath(name);
}

/** True when `input` is annotatable only because of a configured extra extension. */
export function isExtraMarkdownPath(input: string, extra: readonly string[] = []): boolean {
	if (extra.length === 0) return false;
	const trimmed = input.trim().toLowerCase();
	return extra.some((ext) => trimmed.endsWith(ext));
}

/**
 * Human-readable description of the accepted set for error messages —
 * keep in sync with the patterns above.
 */
export const ANNOTATABLE_EXTENSIONS_HINT =
	".md, .mdx, .txt, .adoc, .asciidoc, .html, .htm, .mmd, .mermaid, .dot, .gv, .yaml, .yml, .json, .jsonc, .json5, .toml, .ini, .cfg, .conf, .properties, .csv, .tsv, .log, .xml, .tex, .ltx, .sty, .bib, .env.example";

/** The accepted-set hint with any configured extra extensions appended. */
export function buildAnnotatableExtensionsHint(extra: readonly string[] = []): string {
	return extra.length === 0
		? ANNOTATABLE_EXTENSIONS_HINT
		: `${ANNOTATABLE_EXTENSIONS_HINT}, ${extra.join(", ")}`;
}

/**
 * Size cap for files served/read as annotatable documents — the same 2MB
 * limit the code-file popout has always enforced. Applies to the annotate
 * CLI single-file read and the /api/doc document branches in both runtimes:
 * a multi-GB `server.log` must produce a clear error, not OOM the server
 * (and get copied into annotate history). Configured extra extensions are
 * capped exactly like `.md`.
 */
export const MAX_ANNOTATABLE_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Whether the markdown parser should strip a leading `--- ... ---` pair as
 * frontmatter for a document from `path`.
 *
 * Frontmatter is a markdown convention. Non-markdown plain-text sources use
 * the same delimiters for real content — a multi-document YAML (k8s style)
 * starts with `---\napiVersion: …\n---` — so stripping there swallows the
 * first document. Strip only for markdown sources (.md/.mdx, plus any
 * configured extra extension, which is markdown by definition) and for
 * sources without a file path (plans and agent messages are always markdown);
 * converted sources (URLs, .html via --markdown) keep stripping too since
 * their markdown is generated.
 *
 * Diagram sources (.mmd/.mermaid/.dot/.gv) are in the plain-text set but are
 * never markdown, and Mermaid's own `--- ... ---` config block is diagram
 * content, so they are checked explicitly before the markdown branch.
 */
export function shouldStripFrontmatter(
	path: string | null | undefined,
	extra: readonly string[] = [],
): boolean {
	if (!path) return true;
	const trimmed = path.trim();
	if (diagramRenderKindForPath(trimmed) !== null) return false;
	if (/\.mdx?$/i.test(trimmed)) return true;
	if (isExtraMarkdownPath(trimmed, extra)) return true;
	return !isAnnotatableTextPath(trimmed, extra);
}
