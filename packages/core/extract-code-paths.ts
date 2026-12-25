import {
	CODE_PATH_BARE_REGEX,
	isCodeFilePath,
	isCodeFilePathStrict,
} from "./code-file";
import { codeFenceCloseIndex, htmlCommentEndAt } from "./markdown-structure";

/**
 * The text without its fenced code blocks, each taken out where the document
 * renderer (`parseMarkdownToBlocks`) takes it: a line that starts, after any
 * indent, with ``` opens a fence, and the fence runs to the line
 * `codeFenceCloseIndex` closes it at (a run of at least as many backticks),
 * that line included, or to the end of the text when nothing closes it.
 * `~~~` is ordinary text there, so it is here too, and so is a ``` line in a
 * comment over several lines. The lines left are joined with line breaks.
 *
 * One forward walk: each line is read once by the walk or once by the close
 * search, so time grows with the text's length.
 */
function withoutFencedCode(text: string): string {
	const lines = text.split("\n");
	const kept: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const commentEnd = htmlCommentEndAt(lines, i);
		if (commentEnd > i) {
			while (i < commentEnd) kept.push(lines[i++]!);
			kept.push(lines[i]!);
		} else if (lines[i]!.trim().startsWith("```")) i = codeFenceCloseIndex(lines, i);
		else kept.push(lines[i]!);
	}
	return kept.join("\n");
}

/** The text without its closed `<!-- … -->` comments, each ending at its first `-->`. One forward scan. */
function withoutHtmlComments(text: string, separator = ""): string {
	let out = "";
	let kept = 0;
	for (;;) {
		const open = text.indexOf("<!--", kept);
		if (open < 0) break;
		const close = text.indexOf("-->", open + 4);
		// No closer after this opener means none after any later one either.
		if (close < 0) break;
		out += text.slice(kept, open) + separator;
		kept = close + 3;
	}
	return out + text.slice(kept);
}

/** The text the path scan reads: fenced code blocks taken out, then HTML comments. */
export function withoutCodeBlocksAndComments(markdown: string): string {
	return withoutHtmlComments(withoutFencedCode(markdown));
}

// Match InlineMarkdown.tsx's bare-URL regex exactly so URL ranges excised
// here mirror the ranges the renderer would consume.
const URL_REGEX = new RegExp("https?://[^\\s<>\"']+", "g");
const BACKTICK_SPAN = /`([^`\n]+)`/g;

/**
 * Extract candidate code-file paths from markdown text. Mirrors the renderer's
 * detection precedence so the validator only sees paths the renderer would
 * actually linkify:
 *   1. fenced code blocks and HTML comments are stripped first;
 *   2. URL ranges are excised before the bare-prose scan (URLs win);
 *   3. backtick spans matching `isCodeFilePath` are collected;
 *   4. bare-prose paths matching `CODE_PATH_BARE_REGEX` and
 *      `isCodeFilePathStrict` are collected.
 *
 * Hash anchors (`#L42`) are stripped from results to match the renderer's
 * `cleanPath` transform. Returns deduped candidate strings.
 */
export function extractCandidateCodePaths(markdown: string): string[] {
	// InlineMarkdown scans each side separately, so a path must not span a comment.
	const stripped = withoutHtmlComments(withoutFencedCode(markdown), "\n");

	const candidates = new Set<string>();

	let m: RegExpExecArray | null;
	const backtickRe = new RegExp(BACKTICK_SPAN.source, "g");
	while ((m = backtickRe.exec(stripped)) !== null) {
		const inner = m[1].trim();
		if (isCodeFilePath(inner)) {
			candidates.add(inner.replace(/#.*$/, ""));
		}
	}

	for (const line of stripped.split("\n")) {
		const urlRanges: Array<[number, number]> = [];
		const urlRe = new RegExp(URL_REGEX.source, "g");
		while ((m = urlRe.exec(line)) !== null) {
			urlRanges.push([m.index, m.index + m[0].length]);
		}

		const pathRe = new RegExp(CODE_PATH_BARE_REGEX.source, "g");
		while ((m = pathRe.exec(line)) !== null) {
			const start = m.index;
			const end = start + m[0].length;
			const prev = start === 0 ? "" : line[start - 1];
			if (/\w/.test(prev)) continue;
			const overlapsUrl = urlRanges.some(
				([s, e]) => start < e && end > s,
			);
			if (overlapsUrl) continue;
			if (!isCodeFilePathStrict(m[0])) continue;
			candidates.add(m[0].replace(/#.*$/, ""));
		}
	}

	return Array.from(candidates);
}
