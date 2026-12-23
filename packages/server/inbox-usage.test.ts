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
import { parseUsageReport, USAGE_KEEPING_UP_FACTS, usageFact, usageReportBody } from "@plannotator/core/usage-metrics";
import { __setManagedSettingsPathForTest } from "@plannotator/shared/config";
import { usageDayInputOf } from "@plannotator/shared/inbox/usage-days";
import { buildUsageReport, checkUsageReport, flushUsage, readUsageDay, USAGE_DAY_CAP } from "@plannotator/shared/usage-report";
import { createInboxUsage, INBOX_USAGE_MAX_BODY_BYTES, USAGE_WINDOW_FACTS } from "./inbox-usage";

const SANDBOX = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;
const SESSION = "sess-this-server";

function make(facts: { store?: unknown; clock?: () => number; env?: NodeJS.ProcessEnv; release?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-usage-routes-"));
  const config: Record<string, unknown> = {};
  const saved: unknown[] = [];
  const throwing = new Proxy({}, { get: () => () => { throw new Error("no store here"); } });
  const usage = createInboxUsage({
    dataDir,
    version: "0.29.0",
    env: facts.env ?? SANDBOX,
    release: facts.release ?? true,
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
    // Junk never fails the route.
    const junk = await usage.handle(new Request("http://127.0.0.1:1/api/inbox/usage/count", { method: "POST", body: "{not json" }), new URL("http://127.0.0.1:1/api/inbox/usage/count"));
    expect(junk!.status).toBe(204);
  });

  test("every fact the window may count is a listed fact; the list's view and order are taken and reported as that day's switches", async () => {
    for (const path of USAGE_WINDOW_FACTS) expect(usageFact(path)?.path).toBe(path);
    const { usage, dataDir } = make();
    const counts = { "inbox.list.view_simple": 2, "inbox.list.view_switched": 1, "inbox.list.sort_recent": 3, "inbox.list.sort_sent": 1, "inbox.person.used": 1 };
    expect((await send(usage, "/api/inbox/usage/count", { counts, serverSession: SESSION }))!.status).toBe(204);
    await flushUsage(dataDir);
    const day = await readUsageDay(dataDir, today());
    expect(Object.fromEntries(day.counts)).toEqual(counts);
    const body = buildUsageReport(daysBack(1), ["inbox"], day.counts, null) as { v: number; inbox: Record<string, unknown> };
    expect(body.v).toBe(3);
    expect(body.inbox.list).toEqual({ view_smart: 0, view_simple: 1, view_agents: 0, view_switched: 1, sort_recent: 1, sort_sent: 1 });
    expect(body.inbox.person).toEqual({ used: 1, sends: "0", threads_opened: "0" });
    // A day the window never counted a person reports 0: the server running alone is not a person using it.
    expect((buildUsageReport(daysBack(1), ["inbox"], new Map(), null) as { inbox: Record<string, unknown> }).inbox.person).toEqual({ used: 0, sends: "0", threads_opened: "0" });
  });

  test("the person's Sends and opened threads are the server's to count (its person-only bar), never the window's batch, and are reported in buckets", async () => {
    expect(USAGE_WINDOW_FACTS.has("inbox.person.sends")).toBe(false);
    expect(USAGE_WINDOW_FACTS.has("inbox.person.threads_opened")).toBe(false);
    const { usage, dataDir } = make();
    await send(usage, "/api/inbox/usage/count", { counts: { "inbox.person.sends": 50, "inbox.person.threads_opened": 50 } });
    for (let i = 0; i < 7; i++) usage.count("inbox.person.sends");
    usage.count("inbox.person.threads_opened");
    await flushUsage(dataDir);
    const day = await readUsageDay(dataDir, today());
    expect(Object.fromEntries(day.counts)).toEqual({ "inbox.person.sends": 7, "inbox.person.threads_opened": 1 });
    const body = buildUsageReport(daysBack(1), ["inbox"], day.counts, null) as { inbox: Record<string, unknown> };
    expect(body.inbox.person).toEqual({ used: 0, sends: "6-20", threads_opened: "1" });
  });

  test("a thread's earlier messages: the window's four counts reach the report, with the share of showings that looked back; every off switch counts and sends nothing", async () => {
    const counts = { "inbox.earlier.opens": 40, "inbox.earlier.row_opened": 3, "inbox.earlier.show_pressed": 1, "inbox.earlier.opens_looked_back": 2 };
    const worked = Object.fromEntries(USAGE_KEEPING_UP_FACTS.map((f) => [f.path, 0]));
    const earlierOf = (c: Map<string, number>) => (buildUsageReport(daysBack(1), ["inbox"], c, worked) as { inbox: Record<string, unknown> }).inbox.earlier as Record<string, string>;
    const yesterday = `@inbox\n${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join("\n")}\n`;
    /** Yesterday's counts on disk, then the Inbox's check: the bodies it sent. */
    const check = async (o: ReturnType<typeof make>, off: { env?: NodeJS.ProcessEnv; release?: boolean } = {}) => {
      withDays(o.dataDir, yesterday, [1]);
      const bodies: string[] = [];
      const fetch = (async (_url: string, init: RequestInit) => (bodies.push(String(init.body)), new Response(null, { status: 204 }))) as unknown as typeof globalThis.fetch;
      await checkUsageReport({ version: "0.29.0", env: off.env ?? SANDBOX, release: off.release ?? true, config: () => o.config, dataDir: o.dataDir, fetch, inboxFacts: () => worked });
      return bodies;
    };
    const on = make();
    expect((await send(on.usage, "/api/inbox/usage/count", { counts: { ...counts, "inbox.earlier.looked_back_share": 50 }, serverSession: SESSION }))!.status).toBe(204);
    await flushUsage(on.dataDir);
    const day = await readUsageDay(on.dataDir, today());
    expect(Object.fromEntries(day.counts)).toEqual(counts);
    expect(earlierOf(day.counts)).toEqual({ opens: "21+", row_opened: "2-5", show_pressed: "1", opens_looked_back: "2-5", looked_back_share: "5-15%" });
    expect(earlierOf(new Map([["inbox.earlier.opens", 10]])).looked_back_share).toBe("0%");
    expect(earlierOf(new Map([["inbox.earlier.opens", 9], ["inbox.earlier.opens_looked_back", 9]])).looked_back_share).toBe("few");
    const sent = await check(on);
    expect(sent.length).toBe(1);
    const parsed = parseUsageReport(sent[0]!, today());
    expect(parsed?.v).toBe(5);
    expect(parsed?.facts.filter(([p]) => p.startsWith("inbox.earlier."))).toEqual([["inbox.earlier.opens", "21+"], ["inbox.earlier.row_opened", "2-5"], ["inbox.earlier.show_pressed", "1"], ["inbox.earlier.opens_looked_back", "2-5"], ["inbox.earlier.looked_back_share", "5-15%"]]);
    for (const off of [{ env: { ...SANDBOX, NO_ANON_PING: "1" } }, { env: { ...SANDBOX, DO_NOT_TRACK: "1" } }, { env: { ...SANDBOX, CI: "1" } }, { env: { ...SANDBOX, PLANNOTATOR_TELEMETRY_URL: "https://ping.plannotator.ai" } }, { env: {}, release: false }, { setting: true }]) {
      const o = make(off);
      if ("setting" in off) o.config.usageMetrics = false;
      await send(o.usage, "/api/inbox/usage/count", { counts, serverSession: SESSION });
      await flushUsage(o.dataDir);
      expect((await readUsageDay(o.dataDir, today())).counts.size).toBe(0);
      expect(await check(o, off)).toEqual([]);
    }
    const managedPath = join(mkdtempSync(join(tmpdir(), "inbox-usage-managed-")), "managed-settings.json");
    writeFileSync(managedPath, JSON.stringify({ telemetry: false }));
    const previous = __setManagedSettingsPathForTest(managedPath);
    try {
      const o = make();
      await send(o.usage, "/api/inbox/usage/count", { counts, serverSession: SESSION });
      await flushUsage(o.dataDir);
      expect((await readUsageDay(o.dataDir, today())).counts.size).toBe(0);
      expect(await check(o)).toEqual([]);
    } finally {
      __setManagedSettingsPathForTest(previous);
    }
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
    usageDayInput: () => {
      reads.n++;
      clock.t += 100;
      return usageDayInputOf({ messages: [], byId: new Map(), questions: [], headOf: (id: string) => id, closedByArchive: () => false, reaskListedIds: () => new Set() } as any, []);
    },
    initiatives: () => [],
    threadTagMarkList: () => [],
    scheduledThreads: () => [],
    artifactPins: () => [],
    threadIds: () => [],
    replyDraft: () => null,
  };
  return { store, reads };
}

const daysBack = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function withDays(dataDir: string, lines: string, days: number[]) {
  mkdirSync(join(dataDir, "usage"), { recursive: true });
  for (const back of days) writeFileSync(join(dataDir, "usage", `${daysBack(back)}.txt`), lines);
}

describe("Settings → About → Privacy", () => {
  test("opening it computes nothing: GET answers the switch and why it is off", async () => {
    const clock = { t: 0 };
    const { store, reads } = countingStore(clock);
    const { usage, dataDir, config } = make({ store, clock: () => clock.t });
    withDays(dataDir, "@inbox\n", [1]);
    expect(await (await get(usage, "/api/inbox/usage"))!.json()).toEqual({ on: true, off: null });
    config.usageMetrics = false;
    expect(await (await get(usage, "/api/inbox/usage"))!.json()).toEqual({ on: false, off: "setting" });
    expect(reads.n).toBe(0);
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
});

describe("an organization's managed settings", () => {
  test("managed telemetry: false locks the switch: the window reads why, and turning it on is refused without saving", async () => {
    const managedDir = mkdtempSync(join(tmpdir(), "inbox-usage-managed-"));
    const managedPath = join(managedDir, "managed-settings.json");
    writeFileSync(managedPath, JSON.stringify({ telemetry: false }));
    const previous = __setManagedSettingsPathForTest(managedPath);
    try {
      const { usage, saved } = make();
      const state = (await (await get(usage, "/api/inbox/usage"))!.json()) as { off: string };
      expect(state.off).toBe("managed");
      const refused = await send(usage, "/api/inbox/usage", { on: true, serverSession: SESSION });
      expect(refused!.status).toBe(403);
      expect(((await refused!.json()) as { code: string }).code).toBe("managed");
      expect(saved).toEqual([]);
    } finally {
      __setManagedSettingsPathForTest(previous);
    }
  });
});
