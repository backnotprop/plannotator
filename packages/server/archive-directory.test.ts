import { afterEach, expect, test } from "bun:test";
import { startPlanReviewServer } from "../../apps/pi-extension/server/serverPlan";
import { createTestEnvironment } from "../../tests/helpers/environment";
import { startPlannotatorServer } from "./index";
import { saveFinalSnapshot } from "./storage";

const env = createTestEnvironment(
  ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE"],
  "plannotator-archive-directory-",
);

afterEach(() => env.restore());

test.each(["Bun", "Pi"])("%s lists the requested archive when clients use different directories", async (runtime) => {
  env.reset();
  process.env.PLANNOTATOR_DATA_DIR = env.makeTempDir();
  process.env.PLANNOTATOR_REMOTE = "0";
  const first = env.makeTempDir();
  const second = env.makeTempDir();
  saveFinalSnapshot("alpha-2026-03-01", "approved", "# Alpha", "", first);
  saveFinalSnapshot("beta-2026-03-02", "denied", "# Beta", "", second);

  const options = { mode: "archive" as const, plan: "", htmlContent: "<html></html>" };
  const server = runtime === "Bun"
    ? await startPlannotatorServer({ ...options, origin: "claude-code" })
    : await startPlanReviewServer({ ...options, origin: "pi" });
  const list = async (customPath?: string) => {
    const params = new URLSearchParams(customPath ? { customPath } : {});
    const res = await fetch(`${server.url}/api/archive/plans?${params}`);
    const { plans } = await res.json() as { plans: { filename: string }[] };
    return plans.map((p) => p.filename);
  };
  try {
    expect(await list(first)).toEqual(["alpha-2026-03-01-approved.md"]);
    expect(await list(second)).toEqual(["beta-2026-03-02-denied.md"]);
    expect(await list()).toEqual([]);
  } finally {
    await server.stop();
  }
});
