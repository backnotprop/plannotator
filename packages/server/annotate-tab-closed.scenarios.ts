/**
 * A gated annotate session whose tab closes before the reviewer decides
 * (#4455), driven over HTTP against a real annotate server. Shared by the Bun
 * suite (annotate-tab-closed.test.ts) and the Pi mirror
 * (apps/pi-extension/server/serverAnnotate-tab-closed.test.ts).
 *
 * The agent is told `closedBy: "tab"` and asked to offer a reopen, on the
 * promise that the reviewer's comments are saved and the same command brings
 * them back. These scenarios hold the server to that promise, and keep a
 * deliberate Close and a reload exactly as they were.
 *
 * Every test runs under a temp PLANNOTATOR_DATA_DIR; nothing touches the
 * real ~/.plannotator.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TabClosedScenarioServer {
  url: string;
  stop: () => void;
  waitForDecision: () => Promise<unknown>;
}

export type StartTabClosedScenarioServer = (options: {
  markdown: string;
  filePath: string;
  gate: true;
  approvalNotesSupported: true;
  clientLeaseSupported: true;
  clientLeaseTestOverrides: { graceMs: number };
}) => Promise<TabClosedScenarioServer>;

const ENV_KEYS = [
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_ANNOTATE_HISTORY",
] as const;

const comment = (id: string) => ({
  id,
  blockId: "",
  startOffset: 0,
  endOffset: 4,
  type: "COMMENT",
  text: id,
  originalText: "Body",
  createdA: 1,
});

const draftBody = (generation: number, ids: string[]) => ({
  annotations: ids.map(comment),
  globalAttachments: [],
  draftGeneration: generation,
  ts: Date.now(),
});

const idsOf = (body: { annotations?: { id: string }[] }) => (body.annotations ?? []).map((a) => a.id);

const TEXT = "# Plan\n\nBody\n";

export function defineAnnotateTabClosedScenarios(runtime: string, start: StartTabClosedScenarioServer): void {
  describe(`${runtime} gated annotate: the tab closes before a decision`, () => {
    const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
    let root = "";
    let filePath = "";
    const servers: TabClosedScenarioServer[] = [];

    beforeEach(() => {
      for (const key of ENV_KEYS) saved[key] = process.env[key];
      root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-tab-closed-")));
      process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
      delete process.env.PLANNOTATOR_PORT;
      process.env.PLANNOTATOR_REMOTE = "0";
      process.env.PLANNOTATOR_AI = "disabled";
      process.env.PLANNOTATOR_ANNOTATE_HISTORY = "0";
      filePath = join(root, "plan.md");
      writeFileSync(filePath, TEXT);
    });

    afterEach(() => {
      for (const server of servers.splice(0)) server.stop();
      for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key]!;
      }
      rmSync(root, { recursive: true, force: true });
    });

    /** `plannotator annotate plan.md --gate --json`, as the CLI starts it. */
    async function openGate(graceMs: number): Promise<TabClosedScenarioServer> {
      const server = await start({
        markdown: TEXT,
        filePath,
        gate: true,
        approvalNotesSupported: true,
        clientLeaseSupported: true,
        clientLeaseTestOverrides: { graceMs },
      });
      servers.push(server);
      return server;
    }

    function stop(server: TabClosedScenarioServer): void {
      server.stop();
      servers.splice(servers.indexOf(server), 1);
    }

    const post = (server: TabClosedScenarioServer, path: string, body?: unknown) =>
      fetch(`${server.url}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    /** The tab's client-lease stream; `disconnect()` closes it as a closed tab does. */
    async function openTab(server: TabClosedScenarioServer): Promise<{ disconnect: () => Promise<void> }> {
      const controller = new AbortController();
      const response = await fetch(`${server.url}/api/annotate/client-lease`, { signal: controller.signal });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      return {
        disconnect: async () => {
          controller.abort();
          await reader.cancel().catch(() => {});
        },
      };
    }

    function trackSettled(promise: Promise<unknown>): () => boolean {
      let settled = false;
      promise.then(() => {
        settled = true;
      });
      return () => settled;
    }

    test("ends as closedBy tab, keeps the unsent comments, and the same command offers them back", async () => {
      const first = await openGate(250);
      const decision = first.waitForDecision();
      const tab = await openTab(first);
      expect((await post(first, "/api/draft", draftBody(1, ["c1"]))).ok).toBe(true);

      await tab.disconnect();
      // The closing tab's last save (its pagehide flush) lands after the
      // stream closed: it is kept too.
      expect((await post(first, "/api/draft", draftBody(2, ["c1", "c2"]))).ok).toBe(true);

      expect(await decision).toEqual({ feedback: "", annotations: [], exit: true, closedBy: "tab" });
      stop(first);

      const again = await openGate(250);
      const res = await fetch(`${again.url}/api/draft`);
      expect(res.status).toBe(200);
      expect(idsOf(await res.json())).toEqual(["c1", "c2"]);
    });

    test("a deliberate Close is dismissed with no closedBy, as before, and sends the draft away", async () => {
      const first = await openGate(50);
      const tab = await openTab(first);
      expect((await post(first, "/api/draft", draftBody(1, ["c1"]))).ok).toBe(true);

      expect((await post(first, "/api/exit")).ok).toBe(true);
      expect(await first.waitForDecision()).toEqual({ feedback: "", annotations: [], exit: true });

      // The tab closing after its Close changes nothing.
      await tab.disconnect();
      await Bun.sleep(120);
      expect(await first.waitForDecision()).toEqual({ feedback: "", annotations: [], exit: true });
      stop(first);

      const again = await openGate(50);
      expect((await fetch(`${again.url}/api/draft`)).status).toBe(204);
    });

    test("a reload within the grace period is not a close", async () => {
      const server = await openGate(150);
      const decision = server.waitForDecision();
      const isSettled = trackSettled(decision);

      const before = await openTab(server);
      await before.disconnect();
      await Bun.sleep(20);
      await openTab(server);

      // Well past the grace that the first disconnect started.
      await Bun.sleep(300);
      expect(isSettled()).toBe(false);

      expect((await post(server, "/api/approve", { feedback: "", annotations: [] })).ok).toBe(true);
      const result = (await decision) as { approved?: boolean; closedBy?: string };
      expect(result.approved).toBe(true);
      expect(result.closedBy).toBeUndefined();
    });
  });
}
