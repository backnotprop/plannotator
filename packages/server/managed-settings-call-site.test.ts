/**
 * Managed settings (#4804) at the Bun plan server's call site: a lock only holds if every server resolves the
 * values a host passed in through packages/shared/config.ts. A plan server started with sharing on and the host's own
 * share address, while the managed file turns sharing off and sets its own address, reports the managed values on
 * /api/plan. The resolvers themselves: packages/shared/managed-settings.test.ts. The other runtime's mirror is
 * apps/pi-extension/managed-settings-call-site.test.ts.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPlannotatorServer } from "./index";
import { __setManagedSettingsPathForTest } from "@plannotator/shared/config";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_AI", "PLANNOTATOR_SHARE", "PLANNOTATOR_SHARE_URL"] as const;
const ORG_SHARE = "https://share.corp.example";
const HOST_SHARE = "https://share.host.example";
const saved: Record<string, string | undefined> = {};
let dataDir: string;
let previousManagedPath: string | null;

beforeEach(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-managed-call-site-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_AI = "disabled";
  for (const key of ["PLANNOTATOR_PORT", "PLANNOTATOR_SHARE", "PLANNOTATOR_SHARE_URL"]) delete process.env[key];
  const managedFile = join(dataDir, "managed-settings.json");
  writeFileSync(managedFile, JSON.stringify({ share: "disabled", shareUrl: ORG_SHARE }));
  previousManagedPath = __setManagedSettingsPathForTest(managedFile);
});

afterEach(() => {
  __setManagedSettingsPathForTest(previousManagedPath);
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dataDir, { recursive: true, force: true });
});

test("the managed file wins over the sharing switch and address the host passed in", async () => {
  const server = await startPlannotatorServer({ plan: "# Plan", origin: "claude-code", htmlContent: MINIMAL_HTML, sharingEnabled: true, shareBaseUrl: HOST_SHARE });
  try {
    const plan = (await (await fetch(`${server.url}/api/plan`)).json()) as { sharingEnabled: boolean; shareBaseUrl?: string };
    expect(plan.sharingEnabled).toBe(false);
    expect(plan.shareBaseUrl).toBe(ORG_SHARE);
  } finally {
    server.stop();
  }
});
