import {
	CODE_PATH_BARE_REGEX,
	isCodeFilePath,
	isCodeFilePathStrict,
} from "./code-file";

/**
 * The text without its fenced code blocks: from an opening line (an indent of
 * spaces and tabs, then ``` or ~~~) up to and including the same indent and
 * fence at the start of a later line; an unclosed fence is kept. Each block
 * starts with the line break before it, if any.
 *
 * One forward scan: time grows with the text's length. Each line start that
 * could close a fence is filed once under its indent and fence, and each
 * opener takes the next one filed under its own.
 */
function withoutFencedCode(text: string): string {
	const fenceAt = (lineStart: number): { key: string; end: number } | null => {
		let i = lineStart;
		while (text[i] === " " || text[i] === "\t") i++;
		const fence = text.slice(i, i + 3);
		if (fence !== "```" && fence !== "~~~") return null;
		return { key: text.slice(lineStart, i + 3), end: i + 3 };
	};
	const starts = [0];
	for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
	// Closers: the line starts (after a line break) under each indent and fence, in order.
	const closers = new Map<string, number[]>();
	for (const start of starts) {
		const fence = start > 0 ? fenceAt(start) : null;
		if (!fence) continue;
		const list = closers.get(fence.key);
		if (list) list.push(start);
		else closers.set(fence.key, [start]);
	}
	const next = new Map<string, number>();
	let out = "";
	let kept = 0;
	for (let s = 0; s < starts.length; s++) {
		const start = starts[s]!;
		const fence = fenceAt(start);
		if (!fence) continue;
		const list = closers.get(fence.key) ?? [];
		let k = next.get(fence.key) ?? 0;
		while (k < list.length && list[k]! - 1 < fence.end) k++;
		next.set(fence.key, k);
		if (k === list.length) continue;
		const closeEnd = list[k]! + fence.key.length;
		out += text.slice(kept, start > 0 ? start - 1 : 0);
		kept = closeEnd;
		while (s + 1 < starts.length && starts[s + 1]! - 1 < closeEnd) s++;
	}
	return out + text.slice(kept);
}

/** The text without its closed `<!-- … -->` comments, each ending at its first `-->`. One forward scan. */
function withoutHtmlComments(text: string): string {
	let out = "";
	let kept = 0;
	for (;;) {
		const open = text.indexOf("<!--", kept);
		if (open < 0) break;
		const close = text.indexOf("-->", open + 4);
		// No closer after this opener means none after any later one either.
		if (close < 0) break;
		out += text.slice(kept, open);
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
	const stripped = withoutCodeBlocksAndComments(markdown);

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
