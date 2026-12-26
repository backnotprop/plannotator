/**
 * `/plannotator-review` as Pi runs it, for world.ts: the extension's own entry
 * point, loaded from TypeScript by jiti under Node.
 *
 *   node scripts/review-perf/pi-review.mjs <checkout>
 *
 * Writes the ready line the CLI writes, and the feedback the agent would get.
 */
import { appendFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const checkout = process.argv[2];
const extension = join(checkout, "apps/pi-extension");
// Pi's own copy of jiti.
const pi = createRequire(realpathSync(join(extension, "node_modules/@earendil-works/pi-coding-agent/package.json")));
const jiti = pi("jiti").createJiti(join(extension, "index.ts"));
const { startCodeReviewBrowserSession } = await jiti.import("./plannotator-browser.ts");
const ui = new Proxy({}, { get: () => () => undefined });
const session = await startCodeReviewBrowserSession({ hasUI: true, cwd: process.cwd(), ui, isIdle: () => true, sessionManager: { getSessionId: () => "review-perf" } });
appendFileSync(process.env.PLANNOTATOR_READY_FILE, `${JSON.stringify({ url: session.url })}\n`);
const decision = await session.waitForDecision();
process.stdout.write(`${JSON.stringify(decision)}\n`);
process.exit(0);
