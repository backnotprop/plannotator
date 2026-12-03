/**
 * A source file whose bytes are not UTF-8 (Windows-1252 here), driven over
 * HTTP against a real annotate server. Shared by the Bun suite
 * (annotate-not-utf8.test.ts) and the Pi mirror
 * (apps/pi-extension/server/serverAnnotate-not-utf8.test.ts).
 *
 * The capability says `not-utf8` when the document opens, so the editor
 * offers no Save: a single file's edits go to the agent as Direct Edits, and
 * a folder file is read-only (a bundle file: annotate-bundle.scenarios.ts).
 * The save route still refuses such a file and leaves its bytes intact.
 *
 * Every test runs under a temp PLANNOTATOR_DATA_DIR; nothing touches the
 * real ~/.plannotator.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface NotUtf8ScenarioServer {
  url: string;
  stop: () => void;
}

export type StartNotUtf8ScenarioServer = (options: {
  markdown: string;
  filePath: string;
  mode?: "annotate" | "annotate-folder";
  folderPath?: string;
}) => Promise<NotUtf8ScenarioServer>;

const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_AI"] as const;

// "# Harbor notes\r\n\r\nCafé “quoted”\r\n" in Windows-1252.
const WINDOWS_1252 = Buffer.concat([
  Buffer.from("# Harbor notes\r\n\r\nCaf", "latin1"),
  Buffer.from([0xe9, 0x20, 0x93]),
  Buffer.from("quoted", "latin1"),
  Buffer.from([0x94, 0x0d, 0x0a]),
]);

const NOT_UTF8 = { enabled: false, reason: "not-utf8" };
const bytesHash = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

export function defineNotUtf8Scenarios(runtime: string, start: StartNotUtf8ScenarioServer): void {
  describe(`${runtime} annotate: a file that is not UTF-8`, () => {
    const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
    let root = "";
    let legacy = "";
    let plain = "";
    const servers: NotUtf8ScenarioServer[] = [];

    beforeEach(() => {
      for (const key of ENV_KEYS) saved[key] = process.env[key];
      root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-not-utf8-")));
      process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
      delete process.env.PLANNOTATOR_PORT;
      process.env.PLANNOTATOR_REMOTE = "0";
      process.env.PLANNOTATOR_AI = "disabled";
      legacy = join(root, "legacy.md");
      plain = join(root, "plain.md");
      writeFileSync(legacy, WINDOWS_1252);
      writeFileSync(plain, "# Plain\n\nBody.\n");
    });

    afterEach(() => {
      for (const server of servers.splice(0)) server.stop();
      for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key]!;
      }
      rmSync(root, { recursive: true, force: true });
    });

    async function open(options: Parameters<StartNotUtf8ScenarioServer>[0]): Promise<NotUtf8ScenarioServer> {
      const server = await start(options);
      servers.push(server);
      return server;
    }

    const save = (server: NotUtf8ScenarioServer, body: Record<string, unknown>) =>
      fetch(`${server.url}/api/source/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    const doc = async (server: NotUtf8ScenarioServer, path: string) =>
      (await fetch(`${server.url}/api/doc?path=${encodeURIComponent(path)}&doc=1`)).json();

    test("a single file opens with source save off for not-utf8, and a save is still refused", async () => {
      const server = await open({ markdown: WINDOWS_1252.toString("utf8"), filePath: legacy });
      const plan = await (await fetch(`${server.url}/api/plan`)).json();
      expect(plan.sourceSave).toEqual(NOT_UTF8);
      expect(plan.plan).toContain("Caf�");

      // A client that saves anyway (an older tab) meets the save route's refusal.
      const response = await save(server, { text: "Edited\n", baseHash: bytesHash(WINDOWS_1252) });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, code: "not-writable", message: expect.stringContaining("UTF-8") });
      expect(readFileSync(legacy)).toEqual(WINDOWS_1252);
    });

    test("a single UTF-8 file still opens with source save on", async () => {
      const server = await open({ markdown: "# Plain\n\nBody.\n", filePath: plain });
      const plan = await (await fetch(`${server.url}/api/plan`)).json();
      expect(plan.sourceSave).toMatchObject({ enabled: true, path: plain });
    });

    test("in a folder, the file that is not UTF-8 is read-only and its UTF-8 sibling keeps source save", async () => {
      const server = await open({ markdown: "", filePath: root, folderPath: root, mode: "annotate-folder" });
      expect((await doc(server, legacy)).sourceSave).toEqual(NOT_UTF8);
      const sibling = await doc(server, plain);
      expect(sibling.sourceSave).toMatchObject({ enabled: true, path: plain });

      const refused = await save(server, { path: legacy, text: "Edited\n", baseHash: bytesHash(WINDOWS_1252) });
      expect(refused.status).toBe(403);
      expect(readFileSync(legacy)).toEqual(WINDOWS_1252);
    });

    // A bundle file: annotate-bundle.scenarios.ts ("a non-UTF-8 bundle file is read-only…").
  });
}
