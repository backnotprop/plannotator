/**
 * #4237: the plan server tells the tab when Claude Code's own plan dialog
 * gives the final approval (`nativePlanApproval` on /api/plan), so the tab
 * hides the permission mode picker whose choice the hook would drop.
 *
 * What regresses if this fails: a reviewer with native plan approval picks a
 * permission mode that never applies, or every other host loses the picker.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPlannotatorServer } from "./index";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_AI", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_FEEDBACK_HISTORY"] as const;
const saved: Record<string, string | undefined> = {};
const tempDirs: string[] = [];

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  const dir = mkdtempSync(join(tmpdir(), "plannotator-plan-native-"));
  tempDirs.push(dir);
  process.env.PLANNOTATOR_DATA_DIR = dir;
  process.env.PLANNOTATOR_AI = "disabled";
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
  delete process.env.PLANNOTATOR_PORT;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key]!;
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function planView(options: { nativePlanApproval?: boolean }): Promise<Record<string, unknown>> {
  const plan = `# Native approval ${Math.random().toString(36).slice(2, 10)}\n\nStep one.\n`;
  const server = await startPlannotatorServer({ plan, htmlContent: MINIMAL_HTML, origin: "claude-code", ...options });
  try {
    return (await (await fetch(`${server.url}/api/plan`)).json()) as Record<string, unknown>;
  } finally {
    await server.stop();
  }
}

describe("plan /api/plan nativePlanApproval", () => {
  test("advertised only when the host sets it; absent otherwise", async () => {
    expect((await planView({ nativePlanApproval: true })).nativePlanApproval).toBe(true);
    expect("nativePlanApproval" in (await planView({}))).toBe(false);
    expect("nativePlanApproval" in (await planView({ nativePlanApproval: false }))).toBe(false);
  });
});
