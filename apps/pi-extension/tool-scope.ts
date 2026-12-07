import { extname, isAbsolute, relative, resolve } from "node:path";

export type Phase = "idle" | "planning" | "executing";

export const PLAN_SUBMIT_TOOL = "plannotator_submit_plan";
export const PLAN_SUBMIT_DEVICE_URI = `xd://${PLAN_SUBMIT_TOOL}` as const;

export function isPlannotatorSubmitDevicePath(input: unknown): boolean {
	return typeof input === "string" && input === PLAN_SUBMIT_DEVICE_URI;
}
export const PLAN_MARK_DONE_TOOL = "plannotator_mark_done";

const MARKDOWN_PLAN_EXTENSIONS = [".md", ".mdx"] as const;
const HTML_PLAN_EXTENSIONS = [".html", ".htm"] as const;

/** Plan file extensions the planning gate and submit tool take; HTML only when HTML plans are on. */
export function planExtensions(allowHtml: boolean): readonly string[] {
	return allowHtml ? [...MARKDOWN_PLAN_EXTENSIONS, ...HTML_PLAN_EXTENSIONS] : MARKDOWN_PLAN_EXTENSIONS;
}

/** The allowed plan files, worded for the agent: "markdown files (.md, .mdx)". */
export function planFilesLabel(allowHtml: boolean): string {
	return `${allowHtml ? "markdown or HTML" : "markdown"} files (${planExtensions(allowHtml).join(", ")})`;
}

/** A plan file the review renders as an HTML page rather than markdown. */
export function isHtmlPlanPath(path: string): boolean {
	return (HTML_PLAN_EXTENSIONS as readonly string[]).includes(extname(path).toLowerCase());
}

/** Added to the planning instructions when HTML plans are on (`displayOptions.planFormat: "html"`). */
export const HTML_PLAN_INSTRUCTIONS = `[PLANNOTATOR - HTML PLANS ON]
Write the plan as one self-contained HTML page instead of markdown: \`PLAN.html\` at the repo root, or \`plans/<short-name>.html\`. This replaces the markdown plan file named above, and planning may write .html/.htm plan files as well as .md/.mdx; every other planning rule stays.

- Keep it self-contained: CSS and any JavaScript inline, no external stylesheets, scripts, fonts or images.
- Set the page's own background and text colors: it is shown inside an app that may be in dark or light mode.
- Design it however best explains the plan (tables, diagrams, sections). The person reads and annotates the rendered page.
- Write each implementation step as a checkbox list item, \`<li><input type="checkbox"> Step description</li>\`, so progress can be tracked after approval.
- Submit it with ${PLAN_SUBMIT_TOOL} and the .html path. Markdown plans still work if you need one.`;

export function stripPlanningOnlyTools(tools: readonly string[]): string[] {
	return tools.filter(
		(tool) => tool !== PLAN_SUBMIT_TOOL && tool !== PLAN_MARK_DONE_TOOL,
	);
}

export function applyPhaseTools(
	activeTools: readonly string[],
	previouslyAddedTools: readonly string[],
	configuredTools: readonly string[],
): { activeTools: string[]; addedTools: string[] } {
	const previousAdditions = new Set(previouslyAddedTools);
	const baseTools = activeTools.filter((tool) => !previousAdditions.has(tool));
	const baseToolSet = new Set(baseTools);
	const addedTools = [...new Set(configuredTools)].filter(
		(tool) => !baseToolSet.has(tool),
	);

	return {
		activeTools: [...baseTools, ...addedTools],
		addedTools,
	};
}

export function releasePhaseTools(
	activeTools: readonly string[],
	addedTools: readonly string[],
): string[] {
	const additions = new Set(addedTools);
	return activeTools.filter((tool) => !additions.has(tool));
}

// Used by both the planning-phase write gate and plannotator_submit_plan.
// Path must resolve inside cwd (no traversal, no absolute escape) and end
// in a permitted plan extension (HTML only when HTML plans are on).
export function isPlanWritePathAllowed(inputPath: string, cwd: string, allowHtml = false): boolean {
	if (!inputPath) return false;
	const targetAbs = resolve(cwd, inputPath);
	const rel = relative(resolve(cwd), targetAbs);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
	const ext = extname(targetAbs).toLowerCase();
	return planExtensions(allowHtml).includes(ext);
}
