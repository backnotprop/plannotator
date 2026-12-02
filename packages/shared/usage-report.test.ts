/**
 * The usage totals' sender (usage-report.ts). Guards: every off switch stops
 * counting and sending and clears what was counted; a non-release build has
 * nowhere to send and the test sandbox only a loopback one; a report is one
 * POST per past day that the Worker's validator accepts, sent once; a down or
 * missing Worker, a throwing Inbox, an unwritable or corrupt data folder never
 * throw and keep the counts for the next day; text that is not a listed fact
 * never reaches a body.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsageReport } from "@plannotator/core/usage-metrics";
import {
  checkUsageReport,
  countToolUsage,
  countUsage,
  flushUsage,
  noteUsageGroup,
  previewUsageReport,
  readUsageDay,
  USAGE_DAY_FILE_MAX_BYTES,
  usageMetricsOff,
  usageOff,
  usageReportEndpoint,
} from "./usage-report";

const NOW = Date.parse("2026-11-30T15:00:00Z");
const TOMORROW = NOW + 86_400_000;
const SANDBOX = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;
const VERSION = "0.29.0";

function dir() {
  return mkdtempSync(join(tmpdir(), "usage-report-"));
}

/** A fetch that records bodies and answers `status` (or throws). */
function recorder(answer: number | "throw" | "hang" = 204) {
  const bodies: string[] = [];
  const urls: string[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    urls.push(String(url));
    bodies.push(String(init.body));
    if (answer === "throw") throw new TypeError("getaddrinfo ENOTFOUND ping.plannotator.ai");
    if (answer === "hang") {
      await new Promise((resolve, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError"))));
    }
    return new Response(null, { status: answer as number });
  }) as unknown as typeof fetch;
  return { fetch, bodies, urls };
}

const base = (dataDir: string, extra: Record<string, unknown> = {}) => ({ version: VERSION, env: SANDBOX, config: () => ({}), dataDir, now: NOW, ...extra });

async function countDay(dataDir: string, now = NOW) {
  noteUsageGroup("plan", base(dataDir, { now }));
  countUsage("plan.comment", 3, base(dataDir, { now }));
  countUsage("plan.thumbs_up", 1, base(dataDir, { now }));
  noteUsageGroup("review", base(dataDir, { now }));
  countUsage("review.ask_ai", 7, base(dataDir, { now }));
  await flushUsage(dataDir);
}

describe("the off switches", () => {
  test("DO_NOT_TRACK: any value but empty, 0, false, no or off", () => {
    for (const v of ["1", "true", "yes", "on", "anything", " 1 "]) expect({ v, off: usageMetricsOff({ DO_NOT_TRACK: v }, {}) }).toEqual({ v, off: "DO_NOT_TRACK" });
    for (const v of ["", "0", "false", "no", "off", "FALSE", " No "]) expect({ v, off: usageMetricsOff({ DO_NOT_TRACK: v }, {}) }).toEqual({ v, off: null });
  });

  test("DO_NOT_TRACK, NO_ANON_PING, CI and the setting each turn usage totals off; nothing turns them on", () => {
    expect(usageMetricsOff({}, {})).toBeNull();
    expect(usageMetricsOff({ DO_NOT_TRACK: "1" }, {})).toBe("DO_NOT_TRACK");
    expect(usageMetricsOff({ NO_ANON_PING: "1" }, {})).toBe("NO_ANON_PING");
    expect(usageMetricsOff({ NO_ANON_PING: "0" }, {})).toBeNull();
    expect(usageMetricsOff({ GITHUB_ACTIONS: "true" }, {})).toBe("CI");
    expect(usageMetricsOff({}, { usageMetrics: false })).toBe("setting");
    expect(usageMetricsOff({ DO_NOT_TRACK: "0" }, { usageMetrics: true })).toBeNull();
  });

  test("a non-release build has nowhere to send; the sandbox only a loopback URL", () => {
    expect(usageReportEndpoint(VERSION, {}, false)).toBeNull();
    expect(usageReportEndpoint(undefined, {}, true)).toBeNull();
    expect(usageReportEndpoint("0.29.0-dev", {}, true)).toBeNull();
    expect(usageReportEndpoint(VERSION, {}, true)).toBe("https://ping.plannotator.ai/usage");
    expect(usageReportEndpoint(VERSION, SANDBOX, true)).toBe("http://127.0.0.1:9/usage");
    expect(usageReportEndpoint(VERSION, { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "https://ping.plannotator.ai" }, true)).toBeNull();
    expect(usageReportEndpoint(VERSION, { NODE_ENV: "test" }, true)).toBeNull();
    // This test process itself (the preload turns the ping off) is off.
    expect(usageOff({ version: VERSION })).not.toBeNull();
  });

  test("off: nothing is counted, nothing is sent, and what was counted is removed", async () => {
    for (const env of [{ ...SANDBOX, DO_NOT_TRACK: "1" }, { ...SANDBOX, NO_ANON_PING: "1" }, { ...SANDBOX, CI: "1" }]) {
      const dataDir = dir();
      await countDay(dataDir);
      expect(existsSync(join(dataDir, "usage", "2026-11-30.txt"))).toBe(true);
      countUsage("plan.comment", 1, base(dataDir, { env }));
      await flushUsage(dataDir);
      const before = readFileSync(join(dataDir, "usage", "2026-11-30.txt"), "utf-8");
      expect(before).not.toContain("plan.comment 1\n");
      const { fetch, bodies } = recorder();
      expect(await checkUsageReport(base(dataDir, { env, now: TOMORROW, fetch }))).not.toBe("sent");
      expect(bodies).toEqual([]);
      expect(readdirSync(join(dataDir, "usage")).filter((f) => f.endsWith(".txt"))).toEqual([]);
    }
    const dataDir = dir();
    await countDay(dataDir);
    const { fetch, bodies } = recorder();
    expect(await checkUsageReport(base(dataDir, { config: () => ({ usageMetrics: false }), now: TOMORROW, fetch }))).toBe("setting");
    expect(bodies).toEqual([]);
    // A dev build: off, sends nothing (and leaves the files, which it never wrote).
    expect(await checkUsageReport({ version: VERSION, env: {}, release: false, dataDir: dir(), now: TOMORROW, fetch })).toBe("dev");
    expect(bodies).toEqual([]);
  });
});

describe("sending", () => {
  test("one POST per past day, accepted by the Worker's validator, then the day is done", async () => {
    const dataDir = dir();
    await countDay(dataDir);
    const { fetch, bodies, urls } = recorder();
    // Not today: today is not over.
    expect(await checkUsageReport(base(dataDir, { fetch }))).toBe("nothing");
    expect(bodies).toEqual([]);
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }))).toBe("sent");
    expect(urls).toEqual(["http://127.0.0.1:9/usage"]);
    const parsed = parseUsageReport(bodies[0]!, "2026-12-01");
    expect(parsed?.day).toBe("2026-11-30");
    expect(parsed?.groups).toEqual(["plan", "review"]);
    const facts = Object.fromEntries(parsed!.facts);
    expect(facts["plan.comment"]).toBe("2-5");
    expect(facts["plan.thumbs_up"]).toBe("1");
    expect(facts["review.ask_ai"]).toBe("6-20");
    expect(existsSync(join(dataDir, "usage", "2026-11-30.txt"))).toBe(false);
    // Once a day: a second check sends nothing.
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW + 3_600_000, fetch }))).toBe("tried-today");
    expect(bodies.length).toBe(1);
  });

  test("the Inbox adds its group; a tool process never sends it", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    countUsage("inbox.grid.opened", 2, base(dataDir));
    await countDay(dataDir);
    const tools = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: tools.fetch }));
    expect(parseUsageReport(tools.bodies[0]!, "2026-12-01")?.groups).toEqual(["plan", "review"]);
    const inbox = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: inbox.fetch, inboxFacts: () => ({ "inbox.caps.board": 1, "inbox.sessions": 4 }) }));
    const parsed = parseUsageReport(inbox.bodies[0]!, "2026-12-01")!;
    expect(parsed.groups).toEqual(["inbox"]);
    const facts = Object.fromEntries(parsed.facts);
    expect([facts["inbox.caps.board"], facts["inbox.sessions"], facts["inbox.grid.opened"]]).toEqual(["1", "2-5", "2-5"]);
  });

  test("a missing or down Worker (404, 500, no network, timeout) throws nothing and keeps the counts for the next day", async () => {
    for (const answer of [404, 500, 503, "throw", "hang"] as const) {
      const dataDir = dir();
      await countDay(dataDir);
      const down = recorder(answer);
      const started = Date.now();
      expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: down.fetch }))).toBe("failed");
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(down.bodies.length).toBe(1);
      // No retry the same day.
      expect(await checkUsageReport(base(dataDir, { now: TOMORROW + 60_000, fetch: down.fetch }))).toBe("tried-today");
      expect(down.bodies.length).toBe(1);
      // The next day, it is sent.
      const up = recorder();
      expect(await checkUsageReport(base(dataDir, { now: TOMORROW + 86_400_000, fetch: up.fetch }))).toBe("sent");
      expect(parseUsageReport(up.bodies[0]!, "2026-12-02")?.day).toBe("2026-11-30");
    }
  }, 30_000);

  test("counts older than 7 days are dropped unsent", async () => {
    const dataDir = dir();
    await countDay(dataDir);
    const { fetch, bodies } = recorder();
    expect(await checkUsageReport(base(dataDir, { now: NOW + 9 * 86_400_000, fetch }))).toBe("nothing");
    expect(bodies).toEqual([]);
    expect(readdirSync(join(dataDir, "usage")).filter((f) => f.endsWith(".txt"))).toEqual([]);
  });

  test("an Inbox whose facts throw (or run over budget) still sends the other groups, and the Inbox group waits", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    await countDay(dataDir);
    const first = recorder();
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: first.fetch, inboxFacts: () => { throw new Error("store exploded"); } }))).toBe("sent");
    expect(parseUsageReport(first.bodies[0]!, "2026-12-01")?.groups).toEqual(["plan", "review"]);
    const next = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW + 86_400_000, fetch: next.fetch, inboxFacts: () => ({}) }));
    expect(parseUsageReport(next.bodies[0]!, "2026-12-02")?.groups).toEqual(["inbox"]);
  });
});

describe("a hostile or broken data folder", () => {
  test("an unwritable data folder: counting, flushing, checking and previewing throw nothing", async () => {
    const parent = dir();
    const file = join(parent, "not-a-folder");
    writeFileSync(file, "x");
    countUsage("plan.comment", 1, base(file));
    noteUsageGroup("plan", base(file));
    await flushUsage(file);
    const { fetch, bodies } = recorder();
    expect(await checkUsageReport(base(file, { now: TOMORROW, fetch }))).toBe("failed");
    expect(bodies).toEqual([]);
    expect((await previewUsageReport(base(file))).report).toBeNull();
    // A read-only folder.
    const ro = dir();
    mkdirSync(join(ro, "usage"));
    chmodSync(join(ro, "usage"), 0o500);
    countUsage("plan.comment", 1, base(ro));
    await flushUsage(ro);
    expect(["failed", "busy", "nothing"]).toContain(await checkUsageReport(base(ro, { now: TOMORROW, fetch })));
    chmodSync(join(ro, "usage"), 0o700);
  });

  test("corrupt and oversized files are ignored (oversized removed); a corrupt state starts fresh", async () => {
    const dataDir = dir();
    mkdirSync(join(dataDir, "usage"));
    writeFileSync(join(dataDir, "usage", "state.json"), "{not json");
    writeFileSync(join(dataDir, "usage", "2026-11-30.txt"), "@plan\nplan.comment 2\nplan.comment x\nplan.comment -4\nplan.comment 9999999999\n\u0000\u0001garbage\nplan.comment 1 extra\n");
    writeFileSync(join(dataDir, "usage", "2026-11-29.txt"), `@plan\n${"plan.comment 1\n".repeat(USAGE_DAY_FILE_MAX_BYTES / 10)}`);
    const day = await readUsageDay(dataDir, "2026-11-30");
    expect([...day.counts]).toEqual([["plan.comment", 2]]);
    expect((await readUsageDay(dataDir, "2026-11-29")).counts.size).toBe(0);
    expect(existsSync(join(dataDir, "usage", "2026-11-29.txt"))).toBe(false);
    const { fetch, bodies } = recorder();
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }))).toBe("sent");
    expect(bodies.length).toBe(1);
  });

  test("text that is not a listed fact never reaches a body", async () => {
    const dataDir = dir();
    const secrets = ["harbor", "Charlie Dunn", "/Users/someone/secret-repo", "fix the login bug", "release-tag", "sk-live-123"];
    noteUsageGroup("plan", base(dataDir));
    noteUsageGroup("inbox", base(dataDir));
    for (const s of secrets) {
      countUsage(`plan.${s}`, 1, base(dataDir));
      countUsage(`inbox.tags.${s}`, 1, base(dataDir));
      countUsage(s, 1, base(dataDir));
      countUsage(`plan.comment ${s}`, 1, base(dataDir));
    }
    await flushUsage(dataDir);
    writeFileSync(join(dataDir, "usage", "2026-11-30.txt"), secrets.map((s) => `plan.comment 1 ${s}\n@${s}\n${s} 3\nplan.${s} 2\n`).join(""), { flag: "a" });
    const inboxFacts = () => Object.fromEntries([...secrets.map((s) => [`inbox.tags.${s}`, 9]), ["inbox.tags.defined", 3], ["__proto__", 1]]);
    const preview = await previewUsageReport(base(dataDir, { now: TOMORROW, inboxFacts }));
    const { fetch, bodies } = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch, inboxFacts }));
    const sent = bodies.join("") + JSON.stringify(preview.report);
    for (const s of secrets) expect(sent).not.toContain(s);
    expect(parseUsageReport(bodies[0]!, "2026-12-01")).not.toBeNull();
  });
});

describe("the review tools' toolbar counts", () => {
  test("only the actions that tool's toolbar offers count; anything else in the batch is dropped", async () => {
    const dataDir = dir();
    countToolUsage("plan", { counts: { comment: 2, thumbs_up: 1, suggestion: 4, harbor: 3, delete: "1", ask_ai: -1 } }, base(dataDir));
    countToolUsage("review", { counts: { comment: 1, thumbs_up: 5, suggestion: 1, "review.comment": 9 } }, base(dataDir));
    countToolUsage("annotate", "not an object" as unknown, base(dataDir));
    countToolUsage("annotate", { counts: ["comment"] }, base(dataDir));
    await flushUsage(dataDir);
    const day = await readUsageDay(dataDir, "2026-11-30");
    expect(Object.fromEntries(day.counts)).toEqual({ "plan.comment": 2, "plan.thumbs_up": 1, "review.comment": 1, "review.suggestion": 1 });
  });
});

describe("See what's sent", () => {
  test("yesterday's report as a check sends it, and the reason when off", async () => {
    const dataDir = dir();
    await countDay(dataDir);
    const on = await previewUsageReport(base(dataDir, { now: TOMORROW }));
    expect(on.off).toBeNull();
    expect(on.day).toBe("2026-11-30");
    const { fetch, bodies } = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }));
    expect(JSON.stringify(on.report)).toBe(bodies[0]!);
    const off = await previewUsageReport(base(dir(), { now: TOMORROW, env: { ...SANDBOX, DO_NOT_TRACK: "1" } }));
    expect(off).toEqual({ off: "DO_NOT_TRACK", day: "2026-11-30", report: null });
  });
});
