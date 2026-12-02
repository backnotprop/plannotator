/**
 * The usage reports' Worker routes (src/handler.ts POST /usage, GET
 * /usage-totals) against a fake D1 that records every statement and runs the
 * two upserts on in-memory tables. Guards: only a report the shared contract
 * (packages/core/usage-metrics.ts) accepts counts, and anything else writes
 * nothing; one report is one batch of independent `n = n + 1` counters, one
 * per group and one per non-zero (fact, value), so no write holds two facts;
 * nothing from the request but the day, the fact and the value reaches D1;
 * the public totals never show a count under 5 or one that subtraction gives
 * back.
 */
import { describe, expect, test } from "bun:test";
import {
  handleRequest,
  type PingDb,
  type PingStatement,
  sumUsageDays,
  suppressFact,
  TOTALS_DAYS,
  type TotalsCache,
  USAGE_MAX_BODY_BYTES,
  USAGE_REPORTS_TOTALS_SQL,
  USAGE_REPORTS_UPSERT_SQL,
  USAGE_TOTALS_SQL,
  USAGE_UPSERT_SQL,
} from "../src/handler";
import {
  longestUsageReportBody,
  USAGE_FACTS,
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
      async all<T>() {
        calls.push(call);
        const [from, through] = values as [string, string];
        const inRange = (r: { day: string }) => r.day >= from && (through === undefined || r.day <= through);
        if (sql === USAGE_TOTALS_SQL) return { results: [...usage.values()].filter(inRange) as T[] };
        if (sql === USAGE_REPORTS_TOTALS_SQL) return { results: [...reports.values()].filter(inRange) as T[] };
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
  for (const def of USAGE_FACTS) if (groups.includes(usageFactGroup(def.path))) facts[def.path] = def.kind === "switch" ? 1 : "2-5";
  return facts;
}

describe("POST /usage", () => {
  test("a report is one batch: +1 per group it carries and +1 per non-zero (day, fact, value); a zero writes nothing; 204", async () => {
    const { db, batches, usage, reports } = fakeDb();
    const facts: UsageFacts = { "inbox.caps.board": 1, "inbox.sessions": "6-20", "inbox.agents.codex": 1, "plan.thumbs_up": "1" };
    expect((await handleRequest(post(report(["inbox", "plan"], facts)), { DB: db }, NOW)).status).toBe(204);
    expect(batches.length).toBe(1);
    expect([...reports.values()]).toEqual([
      { day: YESTERDAY, grp: "inbox", n: 1 },
      { day: YESTERDAY, grp: "plan", n: 1 },
    ]);
    expect([...usage.values()]).toEqual([
      { day: YESTERDAY, fact: "inbox.caps.board", value: "1", n: 1 },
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
    await handleRequest(post(report(["inbox", "plan", "annotate", "review"], busy(["inbox", "plan", "annotate", "review"]))), { DB: db }, NOW);
    expect(calls.length).toBeGreaterThan(100);
    for (const c of calls) {
      if (c.sql === USAGE_REPORTS_UPSERT_SQL) expect(c.values).toEqual([YESTERDAY, expect.stringMatching(/^(inbox|plan|annotate|review)$/)]);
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
      variant((r) => (r.v = 2)),
      variant((r) => (r.v = "1")),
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

describe("GET /usage-totals", () => {
  const totals = async (db: PingDb, now: number) => ((await (await handleRequest(new Request("https://ping.plannotator.ai/usage-totals"), { DB: db }, now)).json()) as { days: any[] }).days;
  /** The first moment YESTERDAY is closed: 8 days after it (reports are taken for days 1 to 7 back). */
  const CLOSED = NOW + 7 * 86_400_000;

  test("a day still taking reports is never published: a report for an open day is stored but absent, and appears once the day is closed", async () => {
    const { db, usage, reports } = fakeDb();
    for (let i = 0; i < 6; i++) await handleRequest(post(report(["plan"], { "plan.comment": "2-5" })), { DB: db }, NOW);
    // Stored at once...
    expect(reports.get(`${YESTERDAY}|plan`)?.n).toBe(6);
    expect(usage.get(`${YESTERDAY}|plan.comment|2-5`)?.n).toBe(6);
    // ...but not published on any day it can still change: polling and differencing would show each report.
    for (let back = 1; back <= 7; back++) {
      const now = Date.parse(`${YESTERDAY}T12:00:00Z`) + back * 86_400_000;
      expect({ back, days: await totals(db, now) }).toEqual({ back, days: [] });
    }
    // The last moment it can still be reported for (7 days back, 23:59 UTC), one more report arrives: still unpublished.
    const lastOpen = Date.parse("2026-12-07T23:59:59Z");
    expect((await handleRequest(post(report(["plan"], { "plan.comment": "2-5" })), { DB: db }, lastOpen)).status).toBe(204);
    expect(await totals(db, lastOpen)).toEqual([]);
    // Closed: it can take no more reports, and it is published.
    expect((await handleRequest(post(report(["plan"], { "plan.comment": "2-5" })), { DB: db }, CLOSED)).status).toBe(400);
    const days = await totals(db, CLOSED);
    expect(days.map((d) => d.day)).toEqual([YESTERDAY]);
    expect(days[0].groups.plan.reports).toBe(7);
    expect(days[0].groups.plan.facts.comment).toEqual({ "0": 0, "1": 0, "2-5": 7, "6-20": 0, "21+": 0 });
  });

  test("a group with under 5 reports shows only that; a fact with any count from 1 to 4 is hidden whole", async () => {
    const { db } = fakeDb();
    // 7 Inbox reports: 6 with Board on and sessions "2-5", 1 with neither. 2 plan reports.
    for (let i = 0; i < 7; i++) await handleRequest(post(report(["inbox"], i < 6 ? { "inbox.caps.board": 1, "inbox.sessions": "2-5" } : {})), { DB: db }, NOW);
    for (let i = 0; i < 2; i++) await handleRequest(post(report(["plan"], { "plan.ask_ai": "1" })), { DB: db }, NOW);
    const res = await handleRequest(new Request("https://ping.plannotator.ai/usage-totals"), { DB: db }, CLOSED);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const { days } = (await res.json()) as { days: any[] };
    const inbox = days[0].groups.inbox;
    expect(inbox.reports).toBe(7);
    // Board: 6 on, 1 off. Hiding only the 1 would leave 7 - 6 = 1; hiding the 6 too ("<5") would still say both add up to 7.
    expect(inbox.facts["caps.board"]).toBe("hidden");
    // Sessions: the "0" cell is worked out (7 - 6 = 1): it is small too, so the fact is hidden.
    expect(inbox.facts.sessions).toBe("hidden");
    // Nobody had Grid on: all 7 in "0", shown.
    expect(inbox.facts["caps.grid"]).toEqual({ "0": 7, "1": 0 });
    expect(days[0].groups.plan).toEqual({ reports: "<5" });
  });

  test("nothing published can be subtracted back to a count from 1 to 4 (the review's cases, and random days)", () => {
    // The cases the earlier rule leaked: reports 32 with "0":30, "1":2 (30 shown, 2 = 32 - 30); "0":30, "1":3, "2-5":12
    // (hiding 3 and 12 left 45 - 30 = 15 = 3 + 12, and 12 the smallest other); a hidden sum of 6 = 1 + 5.
    expect(suppressFact([["0", 30], ["1", 2]])).toBe("hidden");
    expect(suppressFact([["0", 30], ["1", 3], ["2-5", 12]])).toBe("hidden");
    expect(suppressFact([["0", 30], ["1", 1], ["2-5", 5]])).toBe("hidden");
    expect(suppressFact([["0", 30], ["1", 12]])).toEqual({ "0": 30, "1": 12 });
    expect(suppressFact([["0", 0], ["1", 9], ["2-5", 0]])).toEqual({ "0": 0, "1": 9, "2-5": 0 });
    // Random days: whatever is published, every number is 0 or at least 5, the shown cells of a fact add up to the
    // reports, and a hidden fact shows nothing. So reports minus any set of shown numbers is never 1 to 4 unless it
    // is the sum of a whole hidden fact, which hides at least two cells.
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let round = 0; round < 300; round++) {
      const n = 5 + rand(40);
      const rows: { day: string; fact: string; value: string; n: number }[] = [];
      for (const def of USAGE_FACTS.filter((f) => f.path.startsWith("review."))) {
        let left = n;
        for (const value of ["1", "2-5", "6-20", "21+"]) {
          const c = rand(3) === 0 ? 0 : rand(left + 1);
          left -= c;
          if (c) rows.push({ day: YESTERDAY, fact: def.path, value, n: c });
        }
      }
      const [day] = sumUsageDays(rows, [{ day: YESTERDAY, grp: "review", n }]);
      for (const [fact, shown] of Object.entries(day!.groups.review!.facts!)) {
        if (shown === "hidden") continue;
        const cells = Object.values(shown);
        expect({ fact, sum: cells.reduce((a, b) => a + b, 0) }).toEqual({ fact, sum: n });
        for (const c of cells) expect({ fact, small: c > 0 && c < 5 }).toEqual({ fact, small: false });
      }
    }
  });

  test("the zero value is worked out from the group's reports; every value of every fact is listed", () => {
    const rows = [
      { day: YESTERDAY, fact: "plan.comment", value: "2-5", n: 20 },
      { day: YESTERDAY, fact: "plan.comment", value: "21+", n: 9 },
      { day: YESTERDAY, fact: "plan.delete", value: "1", n: 8 },
    ];
    const [day] = sumUsageDays(rows, [{ day: YESTERDAY, grp: "plan", n: 40 }]);
    const plan = day!.groups.plan!;
    expect(plan.reports).toBe(40);
    expect(plan.facts!.comment).toEqual({ "0": 11, "1": 0, "2-5": 20, "6-20": 0, "21+": 9 });
    expect(plan.facts!.delete).toEqual({ "0": 32, "1": 8, "2-5": 0, "6-20": 0, "21+": 0 });
    // Every plan fact is there, and nothing from another group.
    expect(Object.keys(plan.facts!).sort()).toEqual(USAGE_FACTS.filter((f) => f.path.startsWith("plan.")).map((f) => f.path.slice(5)).sort());
  });

  test("its own cache key, apart from /totals; reads only the last 90 days, through the newest closed day", async () => {
    const { db, calls } = fakeDb();
    const { cache, store } = fakeCache();
    await handleRequest(new Request("https://ping.plannotator.ai/usage-totals"), { DB: db }, NOW, cache);
    await handleRequest(new Request("https://ping.plannotator.ai/usage-totals?x=1"), { DB: db }, NOW, cache);
    expect([...store.keys()]).toEqual(["https://ping.plannotator.ai/usage-totals"]);
    expect(TOTALS_DAYS).toBe(90);
    // Today 2026-12-01: reports are taken for 2026-11-24 to 2026-11-30, so 2026-11-23 is the newest closed day.
    expect(calls.map((c) => c.values)).toEqual([["2026-09-03", "2026-11-23"], ["2026-09-03", "2026-11-23"]]);
    expect((await handleRequest(new Request("https://ping.plannotator.ai/usage-totals", { method: "POST", body: "{}" }), { DB: db }, NOW)).status).toBe(405);
  });
});
