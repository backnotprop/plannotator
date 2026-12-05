/**
 * The one-time dialogs seen (#1052: they came back in every browser that keeps no cookies, such as Glimpse's
 * temporary profile), through the Bun plan, annotate and goal-setup servers:
 *  - POST /api/config `firstRunSeen` adds to the dialogs kept, never dropping another browser's;
 *  - it is machine state: state.json, never config.json;
 *  - malformed entries are not kept, and a malformed value is not a failed save;
 *  - the serverConfig of /api/plan sends it back, so the page knows before any dialog opens.
 * The Pi mirror is apps/pi-extension/first-run-seen-config.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeGoalSetupBundle } from "@plannotator/shared/goal-setup";
import { startAnnotateServer } from "./annotate";
import { loadConfig } from "./config";
import { startGoalSetupServer } from "./goal-setup";
import { startPlannotatorServer } from "./index";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_AI"] as const;
const saved: Record<string, string | undefined> = {};
let dataDir: string;

beforeEach(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-first-run-seen-"));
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

const servers = {
  plan: () => startPlannotatorServer({ plan: "# Plan", origin: "claude-code", htmlContent: MINIMAL_HTML }),
  annotate: () => startAnnotateServer({ markdown: "# Test", filePath: join(dataDir, "t.md"), htmlContent: MINIMAL_HTML, origin: "claude-code" }),
  "goal-setup": () => startGoalSetupServer({
    bundle: normalizeGoalSetupBundle({ stage: "interview", title: "Goal", questions: [{ id: "q", prompt: "Q?" }] }),
    htmlContent: MINIMAL_HTML,
    origin: "claude-code",
  }),
};

const post = (url: string, body: unknown) =>
  fetch(`${url}/api/config`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const serverConfig = async (url: string) =>
  ((await (await fetch(`${url}/api/plan`)).json()) as { serverConfig: Record<string, unknown> }).serverConfig;

const fileJson = (name: string): Record<string, unknown> => {
  const path = join(dataDir, name);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : {};
};

describe("firstRunSeen on the Bun servers", () => {
  for (const [name, start] of Object.entries(servers)) {
    test(`${name}: each browser's dialogs add up in state.json and come back in serverConfig`, async () => {
      const server = await start();
      try {
        expect("firstRunSeen" in (await serverConfig(server.url))).toBe(false);

        // One browser dismissed the Inbox announcement, another the terminal-tools one.
        expect((await post(server.url, { firstRunSeen: { "plannotator-announce-inbox-seen": "1" } })).status).toBe(200);
        expect((await post(server.url, { firstRunSeen: { "plannotator-announce-tui-herdr-seen": "1" } })).status).toBe(200);
        const both = { "plannotator-announce-inbox-seen": "1", "plannotator-announce-tui-herdr-seen": "1" };
        expect(loadConfig().firstRunSeen).toEqual(both);
        expect((await serverConfig(server.url)).firstRunSeen).toEqual(both);
        expect(fileJson("state.json").firstRunSeen).toEqual(both);
        expect("firstRunSeen" in fileJson("config.json")).toBe(false);
      } finally {
        server.stop();
      }
    });

    test(`${name}: malformed entries are never kept, and are not a failed save`, async () => {
      const server = await start();
      try {
        expect((await post(server.url, { firstRunSeen: "yes" })).status).toBe(200);
        expect((await post(server.url, { firstRunSeen: { "../../etc": "1", "plannotator-x": 1, "plannotator-announce-inbox-seen": "1" } })).status).toBe(200);
        expect(loadConfig().firstRunSeen).toEqual({ "plannotator-announce-inbox-seen": "1" });
      } finally {
        server.stop();
      }
    });
  }
});
