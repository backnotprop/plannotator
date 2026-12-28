/**
 * The highlighted HTML `/api/doc` sends with a code file, so the page's popout
 * opens already coloured. This is the only server code that needs Pierre and
 * Shiki's grammars (11.8 MB of JavaScript), so the servers never import it:
 * the host passes it as `prerenderCodeFile`. The compiled CLI passes the copy
 * it embeds compressed (apps/hook/server/code-file-prerender.ts). Without one
 * the page highlights the file itself.
 */
import { preloadFile } from "@pierre/diffs/ssr";
import { PIERRE_LONG_LINE_OPTIONS } from "@plannotator/core/pierre-long-lines";

export type CodeFilePrerender = (file: { name: string; contents: string }) => Promise<string>;

export const prerenderCodeFile: CodeFilePrerender = async (file) => {
	const { prerenderedHTML } = await preloadFile({
		file,
		// Long lines drawn whole, never cut, the same as the page's File (pierre-long-lines.ts).
		options: { disableFileHeader: true, ...PIERRE_LONG_LINE_OPTIONS },
	});
	return prerenderedHTML;
};
