/**
 * The Inbox's usage routes (inbox-usage.ts), without an Inbox. Guards: a
 * window write carrying another server's `serverSession` (an old tab, another
 * Inbox) changes neither the switch nor any count; the window's counter route
 * takes only its closed list of facts, in small whole numbers, capped per
 * batch and per day, so a buggy page cannot push a count; the switch takes
 * only `{ on }`.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usageReportBody } from "@plannotator/core/usage-metrics";
import { USAGE_MAX_BATCH_KEYS, USAGE_USE_FACTS, USAGE_WINDOW_FACTS as USAGE_WINDOW_FACT_LIST } from "@plannotator/core/usage-metrics";
import { flushUsage, readUsageDay, USAGE_DAY_CAP } from "@plannotator/shared/usage-report";
import { createInboxUsage, INBOX_USAGE_MAX_BODY_BYTES, USAGE_WINDOW_FACTS } from "./inbox-usage";

const SANDBOX = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;
const SESSION = "sess-this-server";

function make(facts: { store?: unknown; clock?: () => number } = {}) {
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
    facts: { store: (facts.store ?? throwing) as any, config: () => config as any, links: () => [], devices: () => [], env: {}, platform: "darwin", clock: facts.clock },
  });
  return { usage, saved, dataDir, config };
}

const get = (usage: ReturnType<typeof make>["usage"], path: string) => usage.handle(new Request(`http://127.0.0.1:1${path}`), new URL(`http://127.0.0.1:1${path}`));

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
    // The list view a window showed is the window's (a browser cookie); how the Inbox looks is the server's, read from config.
    await send(usage, "/api/inbox/usage/count", { counts: { "inbox.view.agents": 1, "inbox.view.list": 2, "inbox.look.theme": 1, "inbox.rows.compact": 1, "inbox.messages.agent": 1 } });
    await flushUsage(dataDir);
    const counted = Object.fromEntries((await readUsageDay(dataDir, today())).counts);
    expect([counted["inbox.view.agents"], counted["inbox.view.list"], counted["inbox.look.theme"], counted["inbox.rows.compact"], counted["inbox.messages.agent"]]).toEqual([1, 2, undefined, undefined, undefined]);
    // Junk never fails the route.
    const junk = await usage.handle(new Request("http://127.0.0.1:1/api/inbox/usage/count", { method: "POST", body: "{not json" }), new URL("http://127.0.0.1:1/api/inbox/usage/count"));
    expect(junk!.status).toBe(204);
  });

  test("the buttons and menu items a window used: listed ones count and note the day's ui report; an unknown or hidden one does not, and a batch with nothing counted notes nothing", async () => {
    const { usage, dataDir } = make();
    await send(usage, "/api/inbox/usage/count", { counts: { "ui.nav.grid": 1, "ui.nav.harbor": 1, "inbox.look.theme": 1 }, serverSession: SESSION });
    await flushUsage(dataDir);
    expect((await readUsageDay(dataDir, today())).groups.has("ui")).toBe(false);
    await send(usage, "/api/inbox/usage/count", { counts: { "ui.tmenu.copy_link": 1, "ui.nav.project": 1, "inbox.window.opened": 1, "ui.nav.grid": 1 }, serverSession: SESSION });
    await flushUsage(dataDir);
    const day = await readUsageDay(dataDir, today());
    expect(day.groups.has("ui")).toBe(true);
    expect(Object.fromEntries(day.counts)).toEqual({ "ui.tmenu.copy_link": 1, "ui.nav.project": 1, "inbox.window.opened": 1 });
    // Every fact the window may send is one this route accepts (core's one list).
    for (const f of USAGE_WINDOW_FACT_LIST) expect(USAGE_WINDOW_FACTS.has(f)).toBe(true);
  });

  test("the route reads the first 32 keys of a batch (the window splits a bigger one)", async () => {
    const { usage, dataDir } = make();
    const uiFacts = USAGE_USE_FACTS.map((u) => u.path).slice(0, 40);
    await send(usage, "/api/inbox/usage/count", { counts: Object.fromEntries(uiFacts.map((f) => [f, 1])), serverSession: SESSION });
    await flushUsage(dataDir);
    expect((await readUsageDay(dataDir, today())).counts.size).toBe(USAGE_MAX_BATCH_KEYS);
  });

  test("off: a window's batch does nothing at all (no count, no `ui` note, and no clearing of the day files on each batch)", async () => {
    const { usage, dataDir, config } = make();
    config.usageMetrics = false;
    // Files the off path would remove (what an earlier run left; the switch's own removal is its own test).
    withDays(dataDir, "@plan\nplan.comment 3\n", [1]);
    const before = readdirSync(join(dataDir, "usage")).sort();
    expect((await send(usage, "/api/inbox/usage/count", { counts: { "ui.nav.inbox": 1, "inbox.window.opened": 1 }, serverSession: SESSION }))!.status).toBe(204);
    await flushUsage(dataDir);
    await new Promise((done) => setTimeout(done, 30));
    expect(readdirSync(join(dataDir, "usage")).sort()).toEqual(before);
    expect((await readUsageDay(dataDir, today())).counts.size).toBe(0);
  });

  test("GET ?show=1 answers { on, off, next, last } even when the store throws", async () => {
    const { usage } = make();
    const res = await get(usage, "/api/inbox/usage?show=1");
    const body = (await res!.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["last", "next", "off", "on"]);
    expect(body.on).toBe(true);
  });

  test("a body over the cap is never read whole, with no Content-Length too: nothing counts and nothing switches", async () => {
    const { usage, saved, dataDir } = make();
    for (const path of ["/api/inbox/usage/count", "/api/inbox/usage"]) {
      let pulled = 0;
      const endless = new ReadableStream<Uint8Array>({ pull: (c) => void (pulled++, c.enqueue(new Uint8Array(1024).fill(32))) }, { highWaterMark: 0 });
      const req = new Request(`http://127.0.0.1:1${path}`, { method: "POST", body: endless, headers: { "content-type": "application/json" }, duplex: "half" } as RequestInit);
      req.headers.delete("content-length");
      const res = await usage.handle(req, new URL(`http://127.0.0.1:1${path}`));
      expect([204, 400]).toContain(res!.status);
      expect(pulled).toBeLessThanOrEqual(Math.ceil(INBOX_USAGE_MAX_BODY_BYTES / 1024) + 2);
    }
    expect(saved).toEqual([]);
    await flushUsage(dataDir);
    expect((await readUsageDay(dataDir, today())).counts.size).toBe(0);
  });
});

/** A fact store that counts how often it is read, each read moving the fake clock 100 ms on. */
function countingStore(clock: { t: number }) {
  const reads = { n: 0 };
  const store = {
    decisionDataInput: () => {
      reads.n++;
      clock.t += 100;
      return { messages: [], byId: new Map(), questions: [], headOf: (id: string) => id, closedByArchive: () => false };
    },
    launchedRoots: () => [],
    initiatives: () => [],
    threadTagMarkList: () => [],
    scheduledThreads: () => [],
    artifactPins: () => [],
    threadIds: () => [],
    replyDraft: () => null,
    listProjects: () => [],
  };
  return { store, reads };
}

const daysBack = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function withDays(dataDir: string, lines: string, days: number[]) {
  mkdirSync(join(dataDir, "usage"), { recursive: true });
  for (const back of days) writeFileSync(join(dataDir, "usage", `${daysBack(back)}.txt`), lines);
}

describe("Settings → About → Privacy", () => {
  test("opening it computes nothing; only \"See what's sent\" (?show=1) works out the Inbox's facts", async () => {
    const clock = { t: 0 };
    const { store, reads } = countingStore(clock);
    const { usage, dataDir } = make({ store, clock: () => clock.t });
    withDays(dataDir, "@inbox\n", [1]);
    const plain = (await (await get(usage, "/api/inbox/usage"))!.json()) as Record<string, unknown>;
    expect(plain).toEqual({ on: true, off: null });
    expect(reads.n).toBe(0);
    const shown = (await (await get(usage, "/api/inbox/usage?show=1"))!.json()) as { next: unknown[] };
    expect(reads.n).toBe(1);
    expect(shown.next.length).toBe(1);
  });

  test("one 250 ms budget for the whole view, not per day: once spent, what was built is shown and nothing more is worked out", async () => {
    const clock = { t: 0 };
    const { store, reads } = countingStore(clock);
    const { usage, dataDir } = make({ store, clock: () => clock.t });
    // Seven pending days with an Inbox group; each day's facts take 100 ms on the fake clock.
    withDays(dataDir, "@inbox\n", [1, 2, 3, 4, 5, 6, 7]);
    const shown = (await (await get(usage, "/api/inbox/usage?show=1"))!.json()) as { next: { day: string }[] };
    // 100 + 100 fit; the third runs past what is left (50 ms) and the rest are never started.
    expect(reads.n).toBe(3);
    expect(shown.next.map((r) => r.day)).toEqual([daysBack(7), daysBack(6)]);
  });

  test("turning the switch off removes the counts on this computer at once, and counts still in memory are never written", async () => {
    const { usage, dataDir } = make();
    withDays(dataDir, "@plan\nplan.comment 3\n", [1, 2]);
    writeFileSync(join(dataDir, "usage", "state.json"), JSON.stringify({ tried: {}, sent: {}, last: { plan: { day: daysBack(3), body: JSON.stringify(usageReportBody(daysBack(3), ["plan"], {})) } } }));
    // A window batch still in memory (written a few seconds later).
    await send(usage, "/api/inbox/usage/count", { counts: { "inbox.grid.opened": 2 } });
    expect((await send(usage, "/api/inbox/usage", { on: false }))!.status).toBe(200);
    expect(readdirSync(join(dataDir, "usage")).filter((f) => f.endsWith(".txt") || f === "state.json")).toEqual([]);
    await flushUsage(dataDir);
    expect(readdirSync(join(dataDir, "usage")).filter((f) => f.endsWith(".txt"))).toEqual([]);
  });

  test("off: \"See what's sent\" lists nothing waiting, only the last sent (if any)", async () => {
    const clock = { t: 0 };
    const { store, reads } = countingStore(clock);
    const { usage, dataDir, config } = make({ store, clock: () => clock.t });
    config.usageMetrics = false;
    withDays(dataDir, "@inbox\n@plan\nplan.comment 3\n", [1]);
    writeFileSync(join(dataDir, "usage", "state.json"), JSON.stringify({ tried: {}, sent: {}, last: { plan: { day: daysBack(3), body: JSON.stringify(usageReportBody(daysBack(3), ["plan"], {})) } } }));
    const shown = (await (await get(usage, "/api/inbox/usage?show=1"))!.json()) as { off: string; next: unknown[]; last: { day: string }[] };
    expect(shown.off).toBe("setting");
    expect(shown.next).toEqual([]);
    expect(shown.last.map((r) => r.day)).toEqual([daysBack(3)]);
    expect(reads.n).toBe(0);
  });
});
