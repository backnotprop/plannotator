/**
 * The Inbox's usage routes (inbox-usage.ts), without an Inbox. Guards: a
 * window write carrying another server's `serverSession` (an old tab, another
 * Inbox) changes neither the switch nor any count; the window's counter route
 * takes only its closed list of facts, in small whole numbers, capped per
 * batch and per day, so a buggy page cannot push a count; the switch takes
 * only `{ on }`.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flushUsage, readUsageDay, USAGE_DAY_CAP } from "@plannotator/shared/usage-report";
import { createInboxUsage, USAGE_WINDOW_FACTS } from "./inbox-usage";

const SANDBOX = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;
const SESSION = "sess-this-server";

function make() {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-usage-routes-"));
  const config: Record<string, unknown> = {};
  const saved: unknown[] = [];
  const throwing = new Proxy({}, { get: () => () => { throw new Error("no store here"); } });
  const usage = createInboxUsage({
    dataDir,
    version: "0.29.0",
    env: SANDBOX,
    release: true,
    serverSession: SESSION,
    loadConfig: () => config as any,
    saveConfig: (change) => {
      saved.push(change);
      Object.assign(config, change);
    },
    facts: { store: throwing as any, config: () => config as any, links: () => [], devices: () => [] },
  });
  return { usage, saved, dataDir };
}

const post = (path: string, body: unknown) => new Request(`http://127.0.0.1:1${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const send = (usage: ReturnType<typeof make>["usage"], path: string, body: unknown) => usage.handle(post(path, body), new URL(`http://127.0.0.1:1${path}`));
const today = () => new Date().toISOString().slice(0, 10);

describe("the window's writes", () => {
  test("another server's serverSession: 409, and neither the switch nor a count changes", async () => {
    const { usage, saved, dataDir } = make();
    const switched = await send(usage, "/api/inbox/usage", { on: false, serverSession: "sess-another-server" });
    expect(switched!.status).toBe(409);
    expect(saved).toEqual([]);
    const counted = await send(usage, "/api/inbox/usage/count", { counts: { "inbox.grid.opened": 3 }, serverSession: "sess-another-server" });
    expect(counted!.status).toBe(409);
    await flushUsage(dataDir);
    expect((await readUsageDay(dataDir, today())).counts.size).toBe(0);
    // This server's own session (or none, as other tools send) works.
    expect((await send(usage, "/api/inbox/usage", { on: false, serverSession: SESSION }))!.status).toBe(200);
    expect(saved).toEqual([{ usageMetrics: false }]);
    expect((await send(usage, "/api/inbox/usage", { on: true, extra: 1 }))!.status).toBe(400);
  });

  test("the counter route takes only its closed list, whole numbers, at most 100 a batch and 1,000 a day", async () => {
    const { usage, dataDir } = make();
    const batch = { "inbox.grid.opened": 5000, "inbox.drafts.sent": 3, "inbox.caps.board": 1, "inbox.filters.tag": 1.5, "inbox.filters.agent": -2, "inbox.artifacts.opened": "4", harbor: 1, "plan.comment": 2 };
    expect((await send(usage, "/api/inbox/usage/count", { counts: batch, serverSession: SESSION }))!.status).toBe(204);
    await flushUsage(dataDir);
    expect(Object.fromEntries((await readUsageDay(dataDir, today())).counts)).toEqual({ "inbox.grid.opened": 100 });
    for (let i = 0; i < 30; i++) await send(usage, "/api/inbox/usage/count", { counts: { "inbox.grid.opened": 100 } });
    await flushUsage(dataDir);
    expect((await readUsageDay(dataDir, today())).counts.get("inbox.grid.opened")).toBe(USAGE_DAY_CAP);
    // Server-side facts (drafts sent, searches) are not the window's to count.
    expect(USAGE_WINDOW_FACTS.has("inbox.drafts.sent")).toBe(false);
    expect(USAGE_WINDOW_FACTS.has("inbox.search.uses")).toBe(false);
    // Junk never fails the route.
    const junk = await usage.handle(new Request("http://127.0.0.1:1/api/inbox/usage/count", { method: "POST", body: "{not json" }), new URL("http://127.0.0.1:1/api/inbox/usage/count"));
    expect(junk!.status).toBe(204);
  });

  test("GET answers { on, off, next, last } even when the store throws", async () => {
    const { usage } = make();
    const res = await usage.handle(new Request("http://127.0.0.1:1/api/inbox/usage"), new URL("http://127.0.0.1:1/api/inbox/usage"));
    const body = (await res!.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["last", "next", "off", "on"]);
    expect(body.on).toBe(true);
  });
});
