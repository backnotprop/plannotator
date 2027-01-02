/**
 * The code highlighter itself: Pierre with every Shiki grammar. The CLI must
 * not import this module: it would add about 23 MB to the binary. The release
 * check scripts/smoke-pages.mjs fails when it does.
 */
import { preloadFile } from "@pierre/diffs/ssr";
import { PIERRE_LONG_LINE_OPTIONS } from "@plannotator/core/pierre-long-lines";
import type { CodeFile, CodeHighlighter } from "./code-highlighter";

export async function highlightCodeFile(file: CodeFile): Promise<string> {
	const { prerenderedHTML } = await preloadFile({
		file,
		// Long lines drawn whole, never cut, the same as the page's File (pierre-long-lines.ts).
		options: { disableFileHeader: true, ...PIERRE_LONG_LINE_OPTIONS },
	});
	return prerenderedHTML;
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const inProcessHighlighter: CodeHighlighter = {
	prepare() {}, // the host imported it: it is loaded
	async highlight(file) {
		try {
			return { ok: true, html: await highlightCodeFile(file) };
		} catch (error) {
			return { ok: false, error: { kind: "highlight-failed", cause: errorText(error) } };
		}
	},
};
