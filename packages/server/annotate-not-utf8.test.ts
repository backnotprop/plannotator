/**
 * Bun annotate server: a source file that is not UTF-8. The scenarios are
 * shared with the Pi mirror, see annotate-not-utf8.scenarios.ts.
 */
import { defineNotUtf8Scenarios } from "./annotate-not-utf8.scenarios";
import { startAnnotateServer } from "./annotate";

defineNotUtf8Scenarios("bun", async (options) => {
  const server = await startAnnotateServer({
    ...options,
    htmlContent: "<html><body>Plannotator</body></html>",
  });
  return { url: server.url, stop: server.stop };
});
