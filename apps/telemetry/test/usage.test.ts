/**
 * The usage reports' Worker route (src/handler.ts POST /usage) against a fake
 * D1 that records every statement and runs the two upserts on in-memory
 * tables. Guards: only a report the shared contract
 * (packages/core/usage-metrics.ts) accepts counts, and anything else writes
 * nothing; one report is one batch of independent `n = n + 1` counters, one
 * per group and one per non-zero (fact, value), so no write holds two facts;
 * nothing from the request but the day, the fact and the value reaches D1;
 * and nothing reads the usage tables back over HTTP (no public totals yet:
 * forged reports into an open day could expose a real one; README).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  handleRequest,
  type PingDb,
  type PingStatement,
  type TotalsCache,
  USAGE_MAX_BODY_BYTES,
  USAGE_REPORTS_UPSERT_SQL,
  USAGE_UPSERT_SQL,
} from "../src/handler";
import {
  longestUsageReportBody,
  USAGE_FACTS,
  usageFact,
  usageZeroStored,
  type UsageFacts,
  type UsageGroup,
  usageFactGroup,
  usageReportBody,
} from "../../../packages/core/usage-metrics";

const NOW = Date.parse("2026-12-01T09:15:00Z");
const YESTERDAY = "2026-11-30";
const IP = "203.0.113.77";

type Call = { sql: string; values: unknown[] };

function fakeDb() {
  const calls: Call[] = [];
  const batches: Call[][] = [];
  const usage = new Map<string, { day: string; fact: string; value: string; n: number }>();
  const reports = new Map<string, { day: string; grp: string; n: number }>();
  const statement = (sql: string, values: unknown[]): PingStatement & { call: Call } => {
    const call = { sql, values };
    return {
      call,
      async run() {
        if (sql === USAGE_UPSERT_SQL) {
          const [day, fact, value] = values as [string, string, string];
          const key = `${day}|${fact}|${value}`;
          const row = usage.get(key);
          if (row) row.n += 1;
          else usage.set(key, { day, fact, value, n: 1 });
        } else if (sql === USAGE_REPORTS_UPSERT_SQL) {
          const [day, grp] = values as [string, string];
          const key = `${day}|${grp}`;
          const row = reports.get(key);
          if (row) row.n += 1;
          else reports.set(key, { day, grp, n: 1 });
        } else throw new Error(`unexpected write: ${sql}`);
        return {};
      },
      async all<T>(): Promise<{ results: T[] }> {
        calls.push(call);
        throw new Error(`unexpected read: ${sql}`);
      },
    };
  };
  const db: PingDb = {
    prepare: (sql: string) => ({ bind: (...values: unknown[]) => statement(sql, values) }),
    async batch(statements) {
      const list = statements as (PingStatement & { call: Call })[];
      batches.push(list.map((s) => s.call));
      for (const s of list) calls.push(s.call);
      for (const s of list) await s.run();
      return [];
    },
  };
  return { db, calls, batches, usage, reports };
}

function post(body: string, path = "/usage"): Request {
  const req = new Request(`https://ping.plannotator.ai${path}`, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "cf-connecting-ip": IP, "x-forwarded-for": IP, "user-agent": "plannotator" },
  });
  Object.defineProperty(req, "cf", { value: { country: "DE", city: "Berlin", asn: 3320 } });
  return req;
}

const report = (groups: UsageGroup[], facts: UsageFacts = {}, day = YESTERDAY) => JSON.stringify(usageReportBody(day, groups, facts));

/** A report with every fact of `groups` set to its first non-zero value. */
function busy(groups: UsageGroup[]): UsageFacts {
  const facts: UsageFacts = {};
  for (const def of USAGE_FACTS) if (groups.includes(usageFactGroup(def.path))) facts[def.path] = def.kind === "switch" ? 1 : def.kind === "choice" ? def.values![1]! : "2-5";
  return facts;
}

describe("POST /usage", () => {
  test("a report is one batch: +1 per group it carries and +1 per non-zero (day, fact, value); a zero writes nothing (but for a fact added after version 1); 204", async () => {
    const { db, batches, usage, reports } = fakeDb();
    const facts: UsageFacts = { "inbox.caps.board": 1, "inbox.sessions": "6-20", "inbox.agents.codex": 1, "plan.thumbs_up": "1" };
    expect((await handleRequest(post(report(["inbox", "plan"], facts)), { DB: db }, NOW)).status).toBe(204);
    expect(batches.length).toBe(1);
    expect([...reports.values()]).toEqual([
      { day: YESTERDAY, grp: "inbox", n: 1 },
      { day: YESTERDAY, grp: "plan", n: 1 },
    ]);
    // Version 3's facts (the look, the pictures) each write one row, zero or fallback included (their own test, below).
    expect([...usage.values()].filter((r) => usageFact(r.fact)!.since < 3)).toEqual([
      { day: YESTERDAY, fact: "inbox.caps.board", value: "1", n: 1 },
      // Added in version 2: older releases do not send them, so their zero is stored (below).
      { day: YESTERDAY, fact: "inbox.caps.swarm", value: "0", n: 1 },
      { day: YESTERDAY, fact: "inbox.caps.coordinator", value: "0", n: 1 },
      { day: YESTERDAY, fact: "inbox.caps.thread_pane", value: "0", n: 1 },
      { day: YESTERDAY, fact: "inbox.agents.codex", value: "1", n: 1 },
      { day: YESTERDAY, fact: "inbox.sessions", value: "6-20", n: 1 },
      { day: YESTERDAY, fact: "plan.thumbs_up", value: "1", n: 1 },
    ]);
    // A second report for the same day adds to the same counters; a new value gets its own row.
    await handleRequest(post(report(["inbox"], { "inbox.caps.board": 1, "inbox.sessions": "1" })), { DB: db }, NOW);
    expect(usage.get(`${YESTERDAY}|inbox.caps.board|1`)?.n).toBe(2);
    expect(usage.get(`${YESTERDAY}|inbox.sessions|1`)?.n).toBe(1);
    expect(usage.get(`${YESTERDAY}|inbox.sessions|6-20`)?.n).toBe(1);
    expect(reports.get(`${YESTERDAY}|inbox`)?.n).toBe(2);
    expect(reports.get(`${YESTERDAY}|plan`)?.n).toBe(1);
  });

  test("every write holds the day and at most one fact: never two facts, never anything from the request but the report", async () => {
    const { db, calls } = fakeDb();
    await handleRequest(post(report(["inbox", "ui", "plan", "annotate", "review"], busy(["inbox", "ui", "plan", "annotate", "review"]))), { DB: db }, NOW);
    expect(calls.length).toBeGreaterThan(100);
    for (const c of calls) {
      if (c.sql === USAGE_REPORTS_UPSERT_SQL) expect(c.values).toEqual([YESTERDAY, expect.stringMatching(/^(inbox|ui|plan|annotate|review)$/)]);
      else {
        expect(c.sql).toBe(USAGE_UPSERT_SQL);
        expect(c.values.length).toBe(3);
        expect(c.values[0]).toBe(YESTERDAY);
        expect(USAGE_FACTS.some((f) => f.path === c.values[1])).toBe(true);
      }
    }
    const written = JSON.stringify(calls);
    for (const leak of [IP, "Berlin", "DE", "3320", "plannotator\"", "T09:15", "2026-12-01"]) expect(written).not.toContain(leak);
  });

  test("a report for an earlier day (up to 7 days back) counts under that day", async () => {
    const { db, reports } = fakeDb();
    expect((await handleRequest(post(report(["review"], {}, "2026-11-24")), { DB: db }, NOW)).status).toBe(204);
    expect([...reports.values()]).toEqual([{ day: "2026-11-24", grp: "review", n: 1 }]);
  });

  test("anything the contract does not accept is refused and writes nothing", async () => {
    const { db, calls } = fakeDb();
    const good = usageReportBody(YESTERDAY, ["inbox", "plan"], {}) as Record<string, any>;
    const variant = (change: (r: Record<string, any>) => void) => {
      const r = structuredClone(good);
      change(r);
      return JSON.stringify(r);
    };
    const bad = [
      "",
      "not json",
      "[]",
      "null",
      "{}",
      JSON.stringify({ v: 1, day: YESTERDAY }),
      variant((r) => delete r.v),
      variant((r) => (r.v = 1)), // an Inbox group with version 3's facts said as version 1
      variant((r) => (r.v = 2)), // ... or as version 2
      variant((r) => (r.v = 4)),
      variant((r) => (r.v = "3")),
      variant((r) => delete r.inbox.caps.swarm), // without a version-2 fact
      variant((r) => delete r.inbox.rows.small_names), // without a version-3 fact
      variant((r) => delete r.inbox.look.theme),
      // A choice is exactly one of its values: never another word, a number, a colour or a size in px.
      variant((r) => (r.inbox.look.theme = "blue")),
      variant((r) => (r.inbox.look.theme = "Dark")),
      variant((r) => (r.inbox.look.theme = "")),
      variant((r) => (r.inbox.look.theme = 1)),
      variant((r) => (r.inbox.look.theme = "#1e1e2e")),
      variant((r) => (r.inbox.look.text_size = "15")),
      variant((r) => (r.inbox.look.text_size = 15)),
      variant((r) => (r.inbox.look.text_size = "2-5")),
      variant((r) => (r.inbox.rows.small_names = "1")),
      variant((r) => (r.inbox.rows.smallNames = 1)), // the stored name, not the fact's
      variant((r) => (r.inbox.rows.my_option = 1)),
      variant((r) => (r.inbox.view.board = 1)),
      variant((r) => (r.inbox.messages.agent = 7)),
      variant((r) => (r.inbox.look.font = "Charter")),
      variant((r) => delete r.day),
      variant((r) => (r.day = "2026-12-01")), // today: not a complete day
      variant((r) => (r.day = "2026-12-02")),
      variant((r) => (r.day = "2026-11-23")), // 8 days back
      variant((r) => (r.day = "2026-02-31")),
      variant((r) => (r.day = "2026-11-30T00:00:00Z")),
      variant((r) => (r.day = 20261130)),
      // Keys that would link reports or say who sent them.
      variant((r) => (r.id = "abc")),
      variant((r) => (r.version = "0.29.1")),
      variant((r) => (r.age_week = 2)),
      variant((r) => (r.inbox.id = "abc")),
      variant((r) => (r.inbox.caps.os = 1)),
      variant((r) => (r.inbox.tags.names = "release")),
      variant((r) => (r.plan.project = "harbor")),
      // An unknown group, an empty group, a group as an array or a value.
      variant((r) => (r.chat = { comment: "1" })),
      variant((r) => (r.review = {})),
      variant((r) => (r.inbox = [])),
      variant((r) => (r.plan = "1")),
      // A group missing a fact.
      variant((r) => delete r.inbox.caps.board),
      variant((r) => delete r.inbox.sessions),
      variant((r) => delete r.plan.thumbs_up),
      // A section flattened, or a fact made a section.
      variant((r) => (r.inbox.caps = 1)),
      variant((r) => (r.inbox.sessions = { n: "1" })),
      // Wrong types and values outside the enumerations.
      variant((r) => (r.inbox.caps.board = "1")),
      variant((r) => (r.inbox.caps.board = true)),
      variant((r) => (r.inbox.caps.board = 2)),
      variant((r) => (r.inbox.caps.board = null)),
      variant((r) => (r.inbox.sessions = 3)),
      variant((r) => (r.inbox.sessions = "3")),
      variant((r) => (r.inbox.sessions = "22")),
      variant((r) => (r.inbox.sessions = "harbor")),
      variant((r) => (r.inbox.sessions = ["1"])),
      variant((r) => (r.plan.comment = "2-5 ")),
      variant((r) => (r.inbox.agents["my-agent"] = 1)),
      // Prototype keys are only unknown keys.
      JSON.stringify(good).replace('"inbox":{', '"inbox":{"__proto__":{"x":1},'),
      '{"v":1,"day":"2026-11-30","__proto__":{"plan":{}}}',
    ];
    for (const b of bad) expect({ b, status: (await handleRequest(post(b), { DB: db }, NOW)).status }).toEqual({ b, status: 400 });
    expect(calls).toEqual([]);
  });

  test("old and new releases both count, in either order: a version-1 Inbox report (no swarm, coordinator, thread_pane) and a version-2 one", async () => {
    const { db, usage, reports } = fakeDb();
    // Exactly what released clients send today (every group, version 1).
    const v1 = readFileSync(join(import.meta.dir, "fixtures", "usage-report-v1.json"), "utf-8");
    const v2 = report(["inbox"], { "inbox.caps.swarm": 1, "inbox.caps.board": 1 });
    const v1Inbox = JSON.stringify({ v: 1, day: YESTERDAY, inbox: JSON.parse(v1).inbox });
    const v1Plan = JSON.stringify({ v: 1, day: YESTERDAY, plan: JSON.parse(v1).plan });
    for (const body of [v1Inbox, v2, v1Plan, v1Inbox]) expect((await handleRequest(post(body), { DB: db }, NOW)).status).toBe(204);
    expect(reports.get(`${YESTERDAY}|inbox`)?.n).toBe(3);
    expect(reports.get(`${YESTERDAY}|plan`)?.n).toBe(1);
    // A version-1 fact's zero is still derived from the group's reports (nothing stored for it) ...
    expect(usage.get(`${YESTERDAY}|inbox.caps.grid|0`)).toBeUndefined();
    // ... but a version-2 fact's rows add up to the reports that carried it (1 of the 3), so its share is right.
    const rows = (fact: string) => [...usage.values()].filter((r) => r.fact === fact).map((r) => [r.value, r.n]);
    expect(rows("inbox.caps.swarm")).toEqual([["1", 1]]);
    expect(rows("inbox.caps.coordinator")).toEqual([["0", 1]]);
    expect(rows("inbox.caps.thread_pane")).toEqual([["0", 1]]);
    // Only the facts added after their group store a zero: the ui group came with version 3, so none of its facts do.
    expect(USAGE_FACTS.filter((f) => usageZeroStored(f.path)).map((f) => f.path)).toEqual(USAGE_FACTS.filter((f) => f.since > 1 && usageFactGroup(f.path) !== "ui").map((f) => f.path));
    expect(USAGE_FACTS.filter((f) => f.since === 2).map((f) => f.path)).toEqual(["inbox.caps.swarm", "inbox.caps.coordinator", "inbox.caps.thread_pane"]);
  });

  test("a version-2 Inbox report, exactly as releases before version 3 send it, still counts; a version-3 one beside it stores each look fact whole", async () => {
    const { db, usage, reports } = fakeDb();
    const v2 = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "usage-report-v2.json"), "utf-8"));
    expect(v2.v).toBe(2);
    const v2Inbox = JSON.stringify({ v: 2, day: YESTERDAY, inbox: v2.inbox });
    const v3 = report(["inbox"], { "inbox.rows.compact": 1, "inbox.rows.custom": 1, "inbox.look.theme": "dark", "inbox.view.agents": 1, "inbox.messages.agent": "6-20", "inbox.messages.with_picture": "1", "inbox.artifacts.inline_images": "2-5" });
    expect(JSON.parse(v3).v).toBe(3);
    for (const body of [v2Inbox, v3, v2Inbox]) expect((await handleRequest(post(body), { DB: db }, NOW)).status).toBe(204);
    expect(reports.get(`${YESTERDAY}|inbox`)?.n).toBe(3);
    const rows = (fact: string) => [...usage.values()].filter((r) => r.fact === fact).map((r) => [r.value, r.n]);
    // The version-2 reports' facts count as before.
    expect(rows("inbox.caps.thread_pane")).toEqual([["1", 2], ["0", 1]]);
    // Each version-3 fact's rows add up to the one report that carried it: zeros and a choice's fallback included.
    expect(rows("inbox.rows.compact")).toEqual([["1", 1]]);
    expect(rows("inbox.rows.small_names")).toEqual([["0", 1]]);
    expect(rows("inbox.look.theme")).toEqual([["dark", 1]]);
    expect(rows("inbox.look.text_size")).toEqual([["default", 1]]);
    expect(rows("inbox.view.agents")).toEqual([["1", 1]]);
    expect(rows("inbox.view.list")).toEqual([["0", 1]]);
    expect([rows("inbox.messages.agent"), rows("inbox.messages.with_picture"), rows("inbox.artifacts.inline_images")]).toEqual([[["6-20", 1]], [["1", 1]], [["2-5", 1]]]);
    for (const f of USAGE_FACTS.filter((d) => d.since === 3 && usageFactGroup(d.path) === "inbox")) expect({ fact: f.path, n: rows(f.path).reduce((sum, [, n]) => sum + (n as number), 0) }).toEqual({ fact: f.path, n: 1 });
  });

  test("a ui report writes its group's count and only its 1s: a 0 is the ui reports minus the 1s; an unknown or hidden control is refused", async () => {
    const { db, batches, usage, reports } = fakeDb();
    const one = report(["ui"], { "ui.tmenu.copy_link": 1, "ui.nav.project": 1 });
    const other = report(["ui"], { "ui.tmenu.copy_link": 1 });
    for (const body of [one, other]) expect((await handleRequest(post(body), { DB: db }, NOW)).status).toBe(204);
    expect(reports.get(`${YESTERDAY}|ui`)?.n).toBe(2);
    expect(batches.map((b) => b.length)).toEqual([3, 2]);
    expect([...usage.values()]).toEqual([
      { day: YESTERDAY, fact: "ui.nav.project", value: "1", n: 1 },
      { day: YESTERDAY, fact: "ui.tmenu.copy_link", value: "1", n: 2 },
    ]);
    // Skip on a question was used by no report: 2 reports minus 0 ones.
    expect(usage.get(`${YESTERDAY}|ui.ask.skip|0`)).toBeUndefined();
    const before = batches.length;
    const body = JSON.parse(one);
    for (const bad of [
      { ...body, ui: { ...body.ui, nav: { ...body.ui.nav, grid: 1 } } },
      { ...body, ui: { ...body.ui, nav: { ...body.ui.nav, project: 2 } } },
      { ...body, v: 2 },
      { ...body, ui: { ...body.ui, head: { ...body.ui.head, thread: "msg_123" } } },
    ])
      expect((await handleRequest(post(JSON.stringify(bad)), { DB: db }, NOW)).status).toBe(400);
    expect(batches.length).toBe(before);
  });

  test("the longest report a client can build fits the cap; a body over it is refused unread", async () => {
    const { db, calls } = fakeDb();
    const longest = longestUsageReportBody();
    expect(new TextEncoder().encode(longest).byteLength).toBeLessThan(USAGE_MAX_BODY_BYTES / 2);
    const big = new Request("https://ping.plannotator.ai/usage", { method: "POST", body: "x".repeat(USAGE_MAX_BODY_BYTES + 1), headers: { "content-type": "application/json" } });
    expect((await handleRequest(big, { DB: db }, NOW)).status).toBe(413);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => void (pulled++, c.enqueue(new Uint8Array(64 * 1024))) }, { highWaterMark: 0 });
    const declared = new Request("https://ping.plannotator.ai/usage", { method: "POST", body: endless, headers: { "content-type": "application/json", "content-length": String(10 * 1024 * 1024) }, duplex: "half" } as RequestInit);
    expect((await handleRequest(declared, { DB: db }, NOW)).status).toBe(413);
    expect(pulled).toBe(0);
    expect((await handleRequest(new Request("https://ping.plannotator.ai/usage"), { DB: db }, NOW)).status).toBe(405);
    expect(calls).toEqual([]);
  });

  test("only application/json is read: a web page's no-preflight text/plain post, a form or no type gets 415 unread; OPTIONS gets no CORS allowance", async () => {
    const { db, calls } = fakeDb();
    const body = report(["plan"], { "plan.comment": "2-5" });
    for (const type of ["text/plain", "text/plain;charset=UTF-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "application/jsonx", null]) {
      let pulled = 0;
      const stream = new ReadableStream<Uint8Array>({ pull: (c) => void (pulled++, c.enqueue(new TextEncoder().encode(body)), c.close()) }, { highWaterMark: 0 });
      const headers: Record<string, string> = type ? { "content-type": type } : {};
      const req = new Request("https://ping.plannotator.ai/usage", { method: "POST", body: stream, headers, duplex: "half" } as RequestInit);
      if (!type) req.headers.delete("content-type");
      expect({ type, status: (await handleRequest(req, { DB: db }, NOW)).status, pulled }).toEqual({ type, status: 415, pulled: 0 });
    }
    expect(calls).toEqual([]);
    const preflight = await handleRequest(
      new Request("https://ping.plannotator.ai/usage", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" } }),
      { DB: db },
      NOW,
    );
    expect(preflight.status).toBe(405);
    expect([...preflight.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
    // With parameters, application/json is accepted.
    const ok = new Request("https://ping.plannotator.ai/usage", { method: "POST", body, headers: { "content-type": "application/json; charset=utf-8" } });
    expect((await handleRequest(ok, { DB: db }, NOW)).status).toBe(204);
  });

  test("a report is not a ping and a ping is not a report", async () => {
    const { db, calls } = fakeDb();
    expect([400, 413]).toContain((await handleRequest(post(report(["plan"]), "/ping"), { DB: db }, NOW)).status);
    expect((await handleRequest(post('{"version":"0.28.46","age_week":2,"tool":"plan","first":1}'), { DB: db }, NOW)).status).toBe(400);
    expect(calls).toEqual([]);
  });
});

function fakeCache() {
  const store = new Map<string, Response>();
  const cache: TotalsCache = {
    async match(key) {
      return store.get(key.url)?.clone();
    },
    async put(key, res) {
      store.set(key.url, res);
    },
  };
  return { cache, store };
}

describe("no public usage totals", () => {
  test("GET /usage-totals is an unknown path (404): it reads nothing, caches nothing and allows no other site", async () => {
    const { db, calls } = fakeDb();
    const { cache, store } = fakeCache();
    // Stored reports, even on a day no report can still arrive for, are never served.
    for (let i = 0; i < 6; i++) await handleRequest(post(report(["plan"], { "plan.comment": "2-5" })), { DB: db }, NOW);
    const writes = calls.length;
    const later = NOW + 30 * 86_400_000;
    for (const req of [
      new Request("https://ping.plannotator.ai/usage-totals"),
      new Request("https://ping.plannotator.ai/usage-totals?x=1"),
      new Request("https://ping.plannotator.ai/usage-totals", { method: "POST", body: "{}" }),
    ]) {
      const res = await handleRequest(req, { DB: db }, later, cache);
      expect({ url: req.url, method: req.method, status: res.status }).toEqual({ url: req.url, method: req.method, status: 404 });
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      expect(await res.text()).toBe("");
    }
    expect(calls.length).toBe(writes);
    expect([...store.keys()]).toEqual([]);
  });
});
