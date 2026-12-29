/**
 * What `/api/doc` needs to send a code file already highlighted, so the page's
 * popout opens coloured. Pierre and Shiki's grammars are 11.8 MB of JavaScript,
 * so the servers know only this interface and the host passes one:
 * - the CLI: a worker, embedded compressed (apps/hook/server/code-highlighter.ts);
 * - the OpenCode plugin: `inProcessHighlighter` (code-highlighter-in-process.ts).
 */
export interface CodeHighlighter {
	/** The document links code files, so one may be opened soon. Returns at once. */
	prepare(): void;
	highlight(file: CodeFile): Promise<HighlightResult>;
}

export interface CodeFile {
	name: string;
	contents: string;
}

export type HighlightResult = { ok: true; html: string } | { ok: false; error: HighlightError };

export type HighlightError = {
	/** The highlighter never started, it stopped with the file unanswered, or it refused this file. */
	kind: "load-failed" | "worker-died" | "highlight-failed";
	cause: string;
};
