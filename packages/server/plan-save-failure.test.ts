import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startPlanReviewServer } from "../../apps/pi-extension/server/serverPlan";
import { createTestEnvironment } from "../../tests/helpers/environment";
import { startPlannotatorServer } from "./index";

const env = createTestEnvironment(
  ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_AI", "PLANNOTATOR_FEEDBACK_HISTORY", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE"],
  "plannotator-plan-save-failure-",
);

afterEach(() => env.restore());

for (const runtime of ["Bun", "Pi"]) {
  test.each(["approve", "deny"])(`${runtime} keeps a plan review open after %s cannot save`, async (action) => {
    env.reset();
    process.env.PLANNOTATOR_DATA_DIR = env.makeTempDir();
    process.env.PLANNOTATOR_AI = "disabled";
    process.env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
    process.env.PLANNOTATOR_REMOTE = "0";
    const customPath = join(env.makeTempDir(), "plans");
    writeFileSync(customPath, "a file where the directory should be");
    const options = { plan: "# Rollout", htmlContent: "<html></html>", planRevisions: true };
    const server = runtime === "Bun"
      ? await startPlannotatorServer({ ...options, origin: "claude-code" })
      : await startPlanReviewServer({ ...options, origin: "pi" });
    const submit = (planRevision: number, enabled: boolean) =>
      fetch(`${server.url}/api/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planRevision, planSave: { enabled, customPath } }),
      });
    try {
      expect((await submit(0, true)).status).toBe(500);
      expect(server.updatePlan("# Rollout\n\nRevised")).toMatchObject({ revision: 1 });
      expect((await submit(1, false)).status).toBe(200);
      expect(await server.waitForDecision()).toMatchObject({ approved: action === "approve" });
    } finally {
      await server.stop();
    }
  });
}
