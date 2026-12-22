import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startPlanReviewServer } from "../../apps/pi-extension/server/serverPlan";
import { createTestEnvironment } from "../../tests/helpers/environment";
import { startPlannotatorServer } from "./index";
import { generateSlug } from "./storage";

const env = createTestEnvironment(
  ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_AI", "PLANNOTATOR_FEEDBACK_HISTORY", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE"],
  "plannotator-failed-revision-",
);

afterEach(() => env.restore());

test.each(["Bun", "Pi"])("%s keeps the open plan's history and snapshot name when a revision fails", async (runtime) => {
  env.reset();
  const dataDir = env.makeTempDir();
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_AI = "disabled";
  process.env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
  process.env.PLANNOTATOR_REMOTE = "0";
  const options = { plan: "# Original plan", htmlContent: "<html></html>", planRevisions: true };
  const server = runtime === "Bun"
    ? await startPlannotatorServer({ ...options, origin: "claude-code" })
    : await startPlanReviewServer({ ...options, origin: "pi" });
  try {
    const versions = async () =>
      (await (await fetch(`${server.url}/api/plan/versions`)).json()) as { slug: string; project: string };
    const original = await versions();
    // A file where the new history directory should be makes the write fail.
    const revision = "# Renamed plan";
    writeFileSync(join(dataDir, "history", original.project, generateSlug(revision)), "blocked");
    expect(() => server.updatePlan(revision)).toThrow();
    expect(await versions()).toEqual(original);

    const response = await fetch(`${server.url}/api/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planRevision: 0 }),
    });
    expect(response.status).toBe(200);
    const snapshot = join(dataDir, "plans", `${original.slug}-approved.md`);
    expect(readFileSync(snapshot, "utf8")).toBe(options.plan);
  } finally {
    await server.stop();
  }
});
