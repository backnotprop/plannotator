/**
 * The permission mode for after a plan is approved, remembered on the computer (#1052), through the Pi (node:http)
 * plan server:
 *  - POST /api/config `permissionMode` saves a known mode to config.json, and /api/plan's serverConfig sends it back;
 *  - a later choice replaces it;
 *  - a mode this version does not know is not saved, and never fails the settings sent beside it.
 * The Bun mirror is packages/server/permission-mode-config.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPlanReviewServer } from "./server.ts";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_AI"] as const;
const saved: Record<string, string | undefined> = {};
let dataDir: string;

beforeEach(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-pi-permission-mode-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_AI = "disabled";
  delete process.env.PLANNOTATOR_PORT;
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dataDir, { recursive: true, force: true });
});

const start = () => startPlanReviewServer({ plan: "# Plan", origin: "pi", htmlContent: MINIMAL_HTML });

const post = (url: string, body: unknown) =>
  fetch(`${url}/api/config`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const serverConfig = async (url: string) =>
  ((await (await fetch(`${url}/api/plan`)).json()) as { serverConfig: Record<string, unknown> }).serverConfig;

const configFile = (): Record<string, unknown> => {
  const path = join(dataDir, "config.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : {};
};

describe("permissionMode on the Pi plan server", () => {
  test("a chosen mode is saved to config.json, comes back in serverConfig, and a later choice replaces it", async () => {
    const server = await start();
    try {
      expect("permissionMode" in (await serverConfig(server.url))).toBe(false);
      expect((await post(server.url, { permissionMode: "bypassPermissions" })).status).toBe(200);
      expect(configFile().permissionMode).toBe("bypassPermissions");
      expect((await serverConfig(server.url)).permissionMode).toBe("bypassPermissions");
      expect((await post(server.url, { permissionMode: "default" })).status).toBe(200);
      expect((await serverConfig(server.url)).permissionMode).toBe("default");
    } finally {
      server.stop();
    }
  });

  test("a mode this version does not know is not saved, and the settings sent beside it still are", async () => {
    const server = await start();
    try {
      await post(server.url, { permissionMode: "acceptEdits" });
      const res = await post(server.url, { permissionMode: "everything", conventionalComments: true });
      expect(res.status).toBe(200);
      expect(configFile().conventionalComments).toBe(true);
      expect(configFile().permissionMode).toBe("acceptEdits");
    } finally {
      server.stop();
    }
  });
});
