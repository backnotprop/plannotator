/**
 * Pi annotate server: a gated session whose tab closes before a decision
 * (#4455). Same scenarios as the Bun server
 * (packages/server/annotate-tab-closed.scenarios.ts), so the mirror cannot
 * drift.
 */
import { defineAnnotateTabClosedScenarios } from "../../../packages/server/annotate-tab-closed.scenarios.ts";
import { startAnnotateServer } from "./serverAnnotate.ts";

defineAnnotateTabClosedScenarios("pi", async (options) => {
	const server = await startAnnotateServer({
		...options,
		origin: "pi",
		htmlContent: "<html><body>Plannotator</body></html>",
	});
	return { url: server.url, stop: server.stop, waitForDecision: server.waitForDecision };
});
