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
  USAGE_MAX_BODY_BYTES,
  USAGE_REPORTS_UPSERT_SQL,
  USAGE_UPSERT_SQL,
} from "../src/handler";
import {
  longestUsageReportBody,
  USAGE_FACTS,
  usageZeroStored,
  type UsageFacts,
  type UsageGroup,
  type UsageValue,
  USAGE_KEEPING_UP_FACTS,
  USAGE_EARLIER_FACTS,
  usageFactGroup,
  usageFactValues,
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
  // "2-5" for the usual buckets; a version-4 fact's own third value ("6-20", "4-8", "25-50%").
  for (const def of USAGE_FACTS) if (groups.includes(usageFactGroup(def.path))) facts[def.path] = def.kind === "switch" ? 1 : (usageFactValues(def)[2] as UsageValue);
  return facts;
}

describe("POST /usage", () => {
  test("a report is one batch: +1 per group it carries and +1 per non-zero (day, fact, value); a zero writes nothing (but for a fact added after version 1); 204", async () => {
    const { db, batches, usage, reports } = fakeDb();
    const facts: UsageFacts = { "inbox.caps.board": 1, "inbox.sessions": "6-20", "inbox.agents.codex": 1, "plan.thumbs_up": "1" };
    // Version 3 (as released today); version 4's zeros: the "version 4" test below.
    expect((await handleRequest(post(JSON.stringify(usageReportBody(YESTERDAY, ["inbox", "plan"], facts, 3))), { DB: db }, NOW)).status).toBe(204);
    expect(batches.length).toBe(1);
    expect([...reports.values()]).toEqual([
      { day: YESTERDAY, grp: "inbox", n: 1 },
      { day: YESTERDAY, grp: "plan", n: 1 },
    ]);
    expect([...usage.values()]).toEqual([
      { day: YESTERDAY, fact: "inbox.caps.board", value: "1", n: 1 },
      // Added in version 2: older releases do not send them, so their zero is stored (below).
      { day: YESTERDAY, fact: "inbox.caps.swarm", value: "0", n: 1 },
      { day: YESTERDAY, fact: "inbox.caps.coordinator", value: "0", n: 1 },
      { day: YESTERDAY, fact: "inbox.caps.thread_pane", value: "0", n: 1 },
      { day: YESTERDAY, fact: "inbox.agents.codex", value: "1", n: 1 },
      { day: YESTERDAY, fact: "inbox.sessions", value: "6-20", n: 1 },
      // Added in version 3 (the list's view and order, a person used the window): their zero is stored too.
      ...["view_smart", "view_simple", "view_agents", "view_switched", "sort_recent", "sort_sent"].map((f) => ({ day: YESTERDAY, fact: `inbox.list.${f}`, value: "0", n: 1 })),
      ...["used", "sends", "threads_opened"].map((f) => ({ day: YESTERDAY, fact: `inbox.person.${f}`, value: "0", n: 1 })),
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
    // A version-3 report (version 4's own refusals: the "version 4" tests below).
    const good = usageReportBody(YESTERDAY, ["inbox", "plan"], {}, 3) as Record<string, any>;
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
      variant((r) => delete r.inbox.list.sort_sent), // without a version-3 fact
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
    // Only the facts added after version 1 store a zero.
    expect(USAGE_FACTS.filter((f) => usageZeroStored(f.path)).map((f) => f.path)).toEqual([
      "inbox.caps.swarm",
      "inbox.caps.coordinator",
      "inbox.caps.thread_pane",
      "inbox.list.view_smart",
      "inbox.list.view_simple",
      "inbox.list.view_agents",
      "inbox.list.view_switched",
      "inbox.list.sort_recent",
      "inbox.list.sort_sent",
      "inbox.person.used",
      "inbox.person.sends",
      "inbox.person.threads_opened",
      ...USAGE_KEEPING_UP_FACTS.map((f) => f.path),
      ...USAGE_EARLIER_FACTS.map((f) => f.path),
    ]);
  });

  test("a version-2 Inbox report (no list facts), exactly as released clients send it, still counts beside a version-3 one; the list's rows add up to the reports that carried them", async () => {
    const { db, usage, reports } = fakeDb();
    const v2 = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "usage-report-v2.json"), "utf-8"));
    const v2Inbox = JSON.stringify({ v: 2, day: YESTERDAY, inbox: v2.inbox });
    const v3 = JSON.stringify(usageReportBody(YESTERDAY, ["inbox"], { "inbox.list.view_simple": 1, "inbox.list.sort_recent": 1, "inbox.person.used": 1, "inbox.person.sends": "2-5" }, 3));
    expect(JSON.parse(v3).v).toBe(3);
    for (const body of [v2Inbox, v3, v2Inbox]) expect((await handleRequest(post(body), { DB: db }, NOW)).status).toBe(204);
    expect(reports.get(`${YESTERDAY}|inbox`)?.n).toBe(3);
    const rows = (fact: string) => [...usage.values()].filter((r) => r.fact === fact).map((r) => [r.value, r.n]);
    expect(rows("inbox.list.view_simple")).toEqual([["1", 1]]);
    expect(rows("inbox.list.view_smart")).toEqual([["0", 1]]);
    expect(rows("inbox.list.sort_recent")).toEqual([["1", 1]]);
    // A day a person used the window, out of the reports that can say so (not the version-2 ones).
    expect(rows("inbox.person.used")).toEqual([["1", 1]]);
    expect(rows("inbox.person.sends")).toEqual([["2-5", 1]]);
    expect(rows("inbox.person.threads_opened")).toEqual([["0", 1]]);
    // A version-2 report that carries a version-3 fact is refused, and writes nothing.
    const mixed = JSON.stringify({ v: 2, day: YESTERDAY, inbox: { ...v2.inbox, list: { view_smart: 1 } } });
    expect((await handleRequest(post(mixed), { DB: db }, NOW)).status).toBe(400);
    expect(reports.get(`${YESTERDAY}|inbox`)?.n).toBe(3);
  });

  test("version 4: a version-3 report exactly as released clients send it (byte for byte) still counts and adds nothing to the keeping-up facts; the keeping-up facts count, each value its own counter with its zero stored", async () => {
    const { db, batches, usage, reports } = fakeDb();
    // The fixture as it is on disk: every group, version 3, the same bytes a released client posts.
    const v3 = readFileSync(join(import.meta.dir, "fixtures", "usage-report-v3.json"), "utf-8");
    expect(JSON.parse(v3).v).toBe(3);
    const v4 = JSON.stringify(usageReportBody(YESTERDAY, ["inbox"], { "inbox.threads.open": "101-500", "inbox.threads.waiting": "21-100", "inbox.answer_time.under_5m": "2-5", "inbox.messages.ask_nothing": "75-100%", "inbox.answer_hours": "9-12" }, 4));
    expect(JSON.parse(v4).v).toBe(4);
    for (const body of [v3, v4]) expect((await handleRequest(post(body), { DB: db }, NOW)).status).toBe(204);
    expect(reports.get(`${YESTERDAY}|inbox`)?.n).toBe(2);
    expect(reports.get(`${YESTERDAY}|plan`)?.n).toBe(1);
    const rows = (fact: string) => [...usage.values()].filter((r) => r.fact === fact).map((r) => [r.value, r.n]);
    expect(rows("inbox.threads.open")).toEqual([["101-500", 1]]);
    expect(rows("inbox.threads.waiting")).toEqual([["21-100", 1]]);
    expect(rows("inbox.threads.idle_7d")).toEqual([["0", 1]]);
    expect(rows("inbox.answer_time.under_5m")).toEqual([["2-5", 1]]);
    expect(rows("inbox.messages.ask_nothing")).toEqual([["75-100%", 1]]);
    expect(rows("inbox.answer_hours")).toEqual([["9-12", 1]]);
    // Version 3's facts count from both reports.
    expect(rows("inbox.person.used")).toEqual([["1", 1], ["0", 1]]);
    // Every keeping-up fact has exactly one row: the version-4 report's (the version-3 one carried none).
    for (const f of USAGE_KEEPING_UP_FACTS) expect({ f: f.path, n: rows(f.path).reduce((s, [, n]) => s + (n as number), 0) }).toEqual({ f: f.path, n: 1 });
    // Each write is one (day, fact, value): never two facts in one row.
    for (const call of batches.flat()) expect(call.values.length).toBeLessThanOrEqual(3);
  });

  test("version 4: an unknown key, a value outside a fact's own list, a raw number, a share as a number, or a keeping-up fact in a version-3 report is refused before any write", async () => {
    const { db, calls } = fakeDb();
    const good = usageReportBody(YESTERDAY, ["inbox"], {}, 4) as Record<string, any>;
    expect(good.v).toBe(4);
    const bad = [
      { ...good, inbox: { ...good.inbox, threads: { ...good.inbox.threads, stale: "1-5" } } },
      { ...good, inbox: { ...good.inbox, waiting: "1-5" } },
      { ...good, inbox: { ...good.inbox, threads: { ...good.inbox.threads, open: "21+" } } },
      { ...good, inbox: { ...good.inbox, threads: { ...good.inbox.threads, waiting: "2-5" } } },
      { ...good, inbox: { ...good.inbox, threads: { ...good.inbox.threads, waiting: 3 } } },
      { ...good, inbox: { ...good.inbox, threads: { ...good.inbox.threads, open: 37 } } },
      { ...good, inbox: { ...good.inbox, answer_hours: 5 } },
      { ...good, inbox: { ...good.inbox, answer_hours: "2-5" } },
      { ...good, inbox: { ...good.inbox, messages: { ask_nothing: 0.4 } } },
      { ...good, inbox: { ...good.inbox, messages: { ask_nothing: "40%" } } },
      { ...good, inbox: { ...good.inbox, answered_how: { ...good.inbox.answered_how, skipped: "1" } } },
      { ...good, inbox: { ...good.inbox, answer_time: { ...good.inbox.answer_time, under_5m: "Charlie Dunn" } } },
      { ...good, v: 3 },
      { ...good, v: 5 },
    ];
    for (const b of bad) expect({ b, status: (await handleRequest(post(JSON.stringify(b)), { DB: db }, NOW)).status }).toEqual({ b, status: 400 });
    expect(calls).toEqual([]);
  });

  test("version 5: a version-4 report as released clients send it still counts; a thread's earlier messages count, each value its own row; a share as a number, a value from another list, or an earlier fact in a version-4 report is refused", async () => {
    const { db, calls, usage } = fakeDb();
    const v4 = readFileSync(join(import.meta.dir, "fixtures", "usage-report-v4.json"), "utf-8");
    expect(JSON.parse(v4).v).toBe(4);
    const v5 = report(["inbox"], { "inbox.earlier.opens": "21+", "inbox.earlier.row_opened": "1", "inbox.earlier.opens_looked_back": "1", "inbox.earlier.looked_back_share": "0-5%" });
    expect(JSON.parse(v5).v).toBe(5);
    for (const body of [v4, v5]) expect((await handleRequest(post(body), { DB: db }, NOW)).status).toBe(204);
    const rows = (fact: string) => [...usage.values()].filter((r) => r.fact === fact).map((r) => [r.value, r.n]);
    expect(rows("inbox.earlier.opens")).toEqual([["21+", 1]]);
    expect(rows("inbox.earlier.show_pressed")).toEqual([["0", 1]]);
    expect(rows("inbox.earlier.looked_back_share")).toEqual([["0-5%", 1]]);
    const written = calls.length;
    const good = JSON.parse(v5);
    const bad = [
      { ...good, inbox: { ...good.inbox, earlier: { ...good.inbox.earlier, looked_back_share: 3 } } },
      { ...good, inbox: { ...good.inbox, earlier: { ...good.inbox.earlier, looked_back_share: "0-25%" } } },
      { ...good, inbox: { ...good.inbox, earlier: { ...good.inbox.earlier, opens: "21-100" } } },
      { ...good, inbox: { ...good.inbox, earlier: { ...good.inbox.earlier, thread: "1" } } },
      { ...JSON.parse(v4), inbox: { ...JSON.parse(v4).inbox, earlier: good.inbox.earlier } },
    ];
    for (const b of bad) expect({ b, status: (await handleRequest(post(JSON.stringify(b)), { DB: db }, NOW)).status }).toEqual({ b, status: 400 });
    expect(calls.length).toBe(written);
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

describe("no public usage totals", () => {
  test("GET /usage-totals is an unknown path (404): it reads nothing and allows no other site", async () => {
    const { db, calls } = fakeDb();
    // Stored reports, even on a day no report can still arrive for, are never served.
    for (let i = 0; i < 6; i++) await handleRequest(post(report(["plan"], { "plan.comment": "2-5" })), { DB: db }, NOW);
    const writes = calls.length;
    const later = NOW + 30 * 86_400_000;
    for (const req of [
      new Request("https://ping.plannotator.ai/usage-totals"),
      new Request("https://ping.plannotator.ai/usage-totals?x=1"),
      new Request("https://ping.plannotator.ai/usage-totals", { method: "POST", body: "{}" }),
    ]) {
      const res = await handleRequest(req, { DB: db }, later);
      expect({ url: req.url, method: req.method, status: res.status }).toEqual({ url: req.url, method: req.method, status: 404 });
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      expect(await res.text()).toBe("");
    }
    expect(calls.length).toBe(writes);
  });
});
