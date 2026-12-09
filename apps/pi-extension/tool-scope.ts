import { extname, isAbsolute, relative, resolve } from "node:path";

export type Phase = "idle" | "planning" | "executing";

export const PLAN_SUBMIT_TOOL = "plannotator_submit_plan";
export const PLAN_SUBMIT_DEVICE_URI = `xd://${PLAN_SUBMIT_TOOL}` as const;

export function isPlannotatorSubmitDevicePath(input: unknown): boolean {
	return typeof input === "string" && input === PLAN_SUBMIT_DEVICE_URI;
}
export const PLAN_MARK_DONE_TOOL = "plannotator_mark_done";

const HTML_PLAN_EXTENSIONS = [".html", ".htm"] as const;
/** Plan files the planning gate and submit tool take: markdown, or an HTML page (rendered as the page). */
const PLAN_EXTENSIONS: readonly string[] = [".md", ".mdx", ...HTML_PLAN_EXTENSIONS];

/** The allowed plan files, worded for the agent. */
export const PLAN_FILES_LABEL = `markdown or HTML files (${PLAN_EXTENSIONS.join(", ")})`;

/** A plan file the review renders as an HTML page rather than markdown. */
export function isHtmlPlanPath(path: string): boolean {
	return (HTML_PLAN_EXTENSIONS as readonly string[]).includes(extname(path).toLowerCase());
}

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
// in a permitted plan extension (markdown, or HTML rendered as the page).
export function isPlanWritePathAllowed(inputPath: string, cwd: string): boolean {
	if (!inputPath) return false;
	const targetAbs = resolve(cwd, inputPath);
	const rel = relative(resolve(cwd), targetAbs);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
	const ext = extname(targetAbs).toLowerCase();
	return PLAN_EXTENSIONS.includes(ext);
}
