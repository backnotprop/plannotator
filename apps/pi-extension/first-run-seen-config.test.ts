/**
 * The one-time dialogs seen (#1052), through the Pi (node:http) plan and annotate servers:
 *  - POST /api/config `firstRunSeen` adds to the dialogs kept, never dropping another browser's;
 *  - it is machine state: state.json, never config.json;
 *  - malformed entries are not kept, and a malformed value is not a failed save;
 *  - the serverConfig of /api/plan sends it back;
 *  - a state.json that cannot be written never fails the request: settings sent beside it still save;
 *  - per dialog the higher version seen stays.
 * The Bun mirror is packages/server/first-run-seen-config.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAnnotateServer, startPlanReviewServer, startReviewServer } from "./server.ts";
import { loadConfig } from "./generated/config.ts";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const PATCH = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n";
const KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_AI"] as const;
const saved: Record<string, string | undefined> = {};
let dataDir: string;

beforeEach(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-pi-first-run-seen-"));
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
  plan: () => startPlanReviewServer({ plan: "# Plan", origin: "pi", htmlContent: MINIMAL_HTML }),
  annotate: () => startAnnotateServer({ markdown: "# Test", filePath: join(dataDir, "t.md"), htmlContent: MINIMAL_HTML, origin: "pi" }),
};

const post = (url: string, body: unknown) =>
  fetch(`${url}/api/config`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const serverConfig = async (url: string) =>
  ((await (await fetch(`${url}/api/plan`)).json()) as { serverConfig: Record<string, unknown> }).serverConfig;

const fileJson = (name: string): Record<string, unknown> => {
  const path = join(dataDir, name);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : {};
};

describe("firstRunSeen on the Pi servers", () => {
  for (const [name, start] of Object.entries(servers)) {
    test(`${name}: each browser's dialogs add up in state.json and come back in serverConfig`, async () => {
      const server = await start();
      try {
        expect("firstRunSeen" in (await serverConfig(server.url))).toBe(false);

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

  // Every route that takes `firstRunSeen`, code review's too.
  const routes = { ...servers, review: () => startReviewServer({ rawPatch: PATCH, gitRef: "HEAD", htmlContent: MINIMAL_HTML }) };
  for (const [name, start] of Object.entries(routes)) {
    test(`${name}: a state.json that cannot be written never loses the settings sent with the dialogs seen`, async () => {
      mkdirSync(join(dataDir, "state.json"));
      const server = await start();
      try {
        const res = await post(server.url, { conventionalComments: true, firstRunSeen: { "plannotator-announce-inbox-seen": "1" } });
        expect(res.status).toBe(200);
        expect(fileJson("config.json").conventionalComments).toBe(true);
      } finally {
        server.stop();
      }
    });

    test(`${name}: an older install's dialog version never replaces a newer one kept`, async () => {
      const server = await start();
      try {
        await post(server.url, { firstRunSeen: { "plannotator-announce-inbox-seen": "2" } });
        await post(server.url, { firstRunSeen: { "plannotator-announce-inbox-seen": "1" } });
        expect(fileJson("state.json").firstRunSeen).toEqual({ "plannotator-announce-inbox-seen": "2" });
      } finally {
        server.stop();
      }
    });
  }
});
