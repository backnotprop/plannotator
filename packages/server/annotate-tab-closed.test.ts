/**
 * Bun annotate server: a gated session whose tab closes before a decision
 * (#4455). The scenarios are shared with the Pi mirror, see
 * annotate-tab-closed.scenarios.ts.
 */
import { defineAnnotateTabClosedScenarios } from "./annotate-tab-closed.scenarios";
import { startAnnotateServer } from "./annotate";

defineAnnotateTabClosedScenarios("bun", async (options) => {
  const server = await startAnnotateServer({
    ...options,
    htmlContent: "<html><body>Plannotator</body></html>",
  });
  return { url: server.url, stop: server.stop, waitForDecision: server.waitForDecision };
});
