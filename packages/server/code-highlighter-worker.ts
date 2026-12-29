/**
 * The code highlighter on a thread of its own: highlighting is one long
 * synchronous call (0.9 s for a 23 KB TypeScript file), and on the server's
 * thread every other request waits for it. `build:hook` bundles this file with
 * Pierre and Shiki; apps/hook/server/code-highlighter.ts starts it.
 *
 * It says "ready" with the highlighter and its themes loaded, which every file
 * needs, and no grammar: warming one up takes up to 0.4 s and cannot be
 * interrupted, so a file opened meanwhile would wait for a language it may not
 * be in.
 */
import { DEFAULT_THEMES, preloadHighlighter } from "@pierre/diffs";
import type { CodeFile } from "./code-highlighter";
import { errorText, highlightCodeFile } from "./code-highlighter-in-process";

export type WorkerRequest = { id: number; file: CodeFile };
export type WorkerReply = { kind: "ready" } | { kind: "highlighted"; id: number; html: string } | { kind: "refused"; id: number; cause: string };

declare const self: Worker;
const reply = (message: WorkerReply) => self.postMessage(message);

self.onmessage = async ({ data: { id, file } }: MessageEvent<WorkerRequest>) => {
	try {
		reply({ kind: "highlighted", id, html: await highlightCodeFile(file) });
	} catch (error) {
		reply({ kind: "refused", id, cause: errorText(error) });
	}
};

await preloadHighlighter({ themes: [DEFAULT_THEMES.dark, DEFAULT_THEMES.light], langs: [] });
reply({ kind: "ready" });
