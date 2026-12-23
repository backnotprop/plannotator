/**
 * Pi annotate server: a source file that is not UTF-8. Same scenarios as the
 * Bun server (packages/server/annotate-not-utf8.scenarios.ts), so the mirror
 * cannot drift.
 */
import { defineNotUtf8Scenarios } from "../../../packages/server/annotate-not-utf8.scenarios.ts";
import { startAnnotateServer } from "./serverAnnotate.ts";

defineNotUtf8Scenarios("pi", async (options) => {
	const server = await startAnnotateServer({
		...options,
		htmlContent: "<html><body>Plannotator</body></html>",
	});
	return { url: server.url, stop: server.stop };
});
