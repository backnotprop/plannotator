/**
 * The usage totals' sender (usage-report.ts). Guards: every off switch stops
 * counting and sending and clears what was counted; a non-release build has
 * nowhere to send and the test sandbox only a loopback one; a report is one
 * POST per past day and group that the Worker's validator accepts, sent once
 * even when the process dies after a 2xx or two processes race; a report the
 * Worker refuses does not hold up later ones; a busy day stays a small file
 * and loses nothing; a down or missing Worker, a throwing Inbox, an unwritable
 * or corrupt data folder never throw and keep the counts for the next day;
 * text that is not a listed fact never reaches a body; the send never runs at
 * the ping's moment; "See what's sent" shows the sender's own bytes.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsageReport } from "@plannotator/core/usage-metrics";
import {
  acquireUsageLock,
  checkUsageReport,
  countToolUsage,
  countUsage,
  flushUsage,
  noteUsageGroup,
  readUsageDay,
  releaseUsageLock,
  scheduleUsageReport,
  USAGE_DAY_CAP,
  USAGE_DAY_FILE_MAX_BYTES,
  USAGE_SEND_DELAY_MAX_MS,
  USAGE_SEND_DELAY_MIN_MS,
  usageMetricsOff,
  usageOff,
  usageReportEndpoint,
  usageReportsView,
  usageSendDelay,
} from "./usage-report";

const NOW = Date.parse("2026-11-30T15:00:00Z");
const DAY = 86_400_000;
const TOMORROW = NOW + DAY;
const SANDBOX = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;
const VERSION = "0.29.0";

function dir() {
  return mkdtempSync(join(tmpdir(), "usage-report-"));
}

/** A fetch that records bodies and answers `answer(body, i)` (a status, or throws / hangs until aborted). */
function recorder(answer: number | "throw" | "hang" | ((body: string, i: number) => number | Promise<number>) = 204) {
  const bodies: string[] = [];
  const urls: string[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    urls.push(String(url));
    const body = String(init.body);
    bodies.push(body);
    if (answer === "throw") throw new TypeError("getaddrinfo ENOTFOUND ping.plannotator.ai");
    if (answer === "hang") {
      await new Promise((resolve, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError"))));
    }
    const status = typeof answer === "function" ? await answer(body, bodies.length - 1) : (answer as number);
    return new Response(null, { status });
  }) as unknown as typeof fetch;
  return { fetch, bodies, urls };
}

const base = (dataDir: string, extra: Record<string, unknown> = {}) => ({ version: VERSION, env: SANDBOX, config: () => ({}), dataDir, now: NOW, ...extra });
const groupsOf = (body: string, today = "2026-12-01") => parseUsageReport(body, today)?.groups;
const state = (dataDir: string) => JSON.parse(readFileSync(join(dataDir, "usage", "state.json"), "utf-8"));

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
      expect((await readUsageDay(dataDir, "2026-11-30")).counts.get("plan.comment")).toBe(3);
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
  test("one POST per past day and group, accepted by the Worker's validator, then the day is done", async () => {
    const dataDir = dir();
    await countDay(dataDir);
    const { fetch, bodies, urls } = recorder();
    // Not today: today is not over.
    expect(await checkUsageReport(base(dataDir, { fetch }))).toBe("nothing");
    expect(bodies).toEqual([]);
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }))).toBe("sent");
    expect(urls).toEqual(["http://127.0.0.1:9/usage", "http://127.0.0.1:9/usage"]);
    expect(bodies.map((b) => groupsOf(b))).toEqual([["plan"], ["review"]]);
    const facts = Object.fromEntries([...parseUsageReport(bodies[0]!, "2026-12-01")!.facts, ...parseUsageReport(bodies[1]!, "2026-12-01")!.facts]);
    expect(parseUsageReport(bodies[0]!, "2026-12-01")?.day).toBe("2026-11-30");
    expect([facts["plan.comment"], facts["plan.thumbs_up"], facts["review.ask_ai"]]).toEqual(["2-5", "1", "6-20"]);
    expect(existsSync(join(dataDir, "usage", "2026-11-30.txt"))).toBe(false);
    // Once a day: a second check sends nothing.
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW + 3_600_000, fetch }))).toBe("tried-today");
    expect(bodies.length).toBe(2);
  });

  test("the Inbox adds its group; a tool process never sends it", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    countUsage("inbox.grid.opened", 2, base(dataDir));
    await countDay(dataDir);
    const tools = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: tools.fetch }));
    expect(tools.bodies.map((b) => groupsOf(b))).toEqual([["plan"], ["review"]]);
    const inbox = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: inbox.fetch, inboxFacts: () => ({ "inbox.caps.board": 1, "inbox.sessions": 4 }) }));
    expect(inbox.bodies.map((b) => groupsOf(b))).toEqual([["inbox"]]);
    const facts = Object.fromEntries(parseUsageReport(inbox.bodies[0]!, "2026-12-01")!.facts);
    expect([facts["inbox.caps.board"], facts["inbox.sessions"], facts["inbox.grid.opened"]]).toEqual(["1", "2-5", "2-5"]);
  });

  test("the controls a window used go in their own ui report (switches, version 3), not in the Inbox's; the window's own facts stay in the Inbox's", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    noteUsageGroup("ui", base(dataDir));
    countUsage("ui.tmenu.copy_link", 3, base(dataDir));
    countUsage("ui.ask.skip", 1, base(dataDir));
    countUsage("inbox.window.opened", 2, base(dataDir));
    countUsage("inbox.window.thread_opened", 1, base(dataDir));
    await flushUsage(dataDir);
    const sent = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: sent.fetch, inboxFacts: () => ({ "inbox.projects.count": 7 }) }));
    expect(sent.bodies.map((b) => groupsOf(b))).toEqual([["inbox"], ["ui"]]);
    const [inbox, ui] = sent.bodies.map((b) => Object.fromEntries(parseUsageReport(b, "2026-12-01")!.facts));
    expect(JSON.parse(sent.bodies[1]!).v).toBe(3);
    expect([ui!["ui.tmenu.copy_link"], ui!["ui.ask.skip"], ui!["ui.nav.project"]]).toEqual(["1", "1", "0"]);
    expect([inbox!["inbox.window.opened"], inbox!["inbox.window.thread_opened"], inbox!["inbox.window.phone"], inbox!["inbox.projects.count"]]).toEqual(["1", "1", "0", "6-20"]);
    expect(Object.keys(inbox!).some((k) => k.startsWith("ui."))).toBe(false);
    // A tool process sends the ui group too (it is built from the counts alone); once sent, never again.
    const tools = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: tools.fetch }));
    expect(tools.bodies).toEqual([]);
  });

  test("a day no window reported has no ui report", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    await flushUsage(dataDir);
    const sent = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: sent.fetch, inboxFacts: () => ({}) }));
    expect(sent.bodies.map((b) => groupsOf(b))).toEqual([["inbox"]]);
  });

  test("an Inbox report is version 3 with its look: a choice goes as given, a choice outside its values (or a count of one) goes as its fallback, and the window's view count is a switch", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    countUsage("inbox.view.agents", 3, base(dataDir));
    // A count of a choice (never the window's to send) does not become its value.
    countUsage("inbox.look.theme", 2, base(dataDir));
    await countDay(dataDir);
    const sent = recorder();
    const raw = { "inbox.look.theme": "dark", "inbox.look.text_size": "huge", "inbox.rows.compact": 1, "inbox.messages.agent": 7 };
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: sent.fetch, inboxFacts: () => raw }));
    const body = sent.bodies.find((b) => groupsOf(b).includes("inbox"))!;
    expect(JSON.parse(body).v).toBe(3);
    const facts = Object.fromEntries(parseUsageReport(body, "2026-12-01")!.facts);
    expect([facts["inbox.look.theme"], facts["inbox.look.text_size"], facts["inbox.rows.compact"], facts["inbox.messages.agent"], facts["inbox.view.agents"], facts["inbox.view.list"]]).toEqual(["dark", "default", "1", "6-20", "1", "0"]);
    expect(body).not.toContain("huge");
  });

  test("each report is marked sent the moment it is answered: a process that dies after a 2xx never sends it again", async () => {
    const dataDir = dir();
    await countDay(dataDir, NOW - DAY); // 2026-11-29
    await countDay(dataDir); // 2026-11-30
    let release!: () => void;
    const stuck = new Promise<void>((resolve) => (release = resolve));
    // The first report is answered 204; the second hangs (the process "dies" here).
    const first = recorder(async (_body, i) => {
      if (i === 0) return 204;
      await stuck;
      return 204;
    });
    const running = checkUsageReport(base(dataDir, { now: TOMORROW, fetch: first.fetch }));
    for (let i = 0; i < 100 && first.bodies.length < 2; i++) await Bun.sleep(5);
    expect(first.bodies.length).toBe(2);
    // While the second is in flight, the first is already on disk as sent.
    expect(state(dataDir).sent["2026-11-29"]).toEqual(["plan"]);
    // The process dies: its lock goes stale, and the next run (tomorrow) sends everything else, never the first again.
    utimesSync(join(dataDir, "usage", "send.lock"), new Date(NOW - DAY), new Date(NOW - DAY));
    const next = recorder();
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW + DAY, fetch: next.fetch }))).toBe("sent");
    expect(next.bodies).not.toContain(first.bodies[0]);
    expect(next.bodies.map((b) => [parseUsageReport(b, "2026-12-02")!.day, groupsOf(b, "2026-12-02")![0]])).toEqual([
      ["2026-11-29", "review"],
      ["2026-11-30", "plan"],
      ["2026-11-30", "review"],
    ]);
    // Had the first process only been paused, waking up it finds its lock gone and writes nothing over the new state.
    release();
    await running;
    expect(first.bodies.length).toBe(2);
    expect(state(dataDir).sent).toEqual({ "2026-11-29": ["plan", "review"], "2026-11-30": ["plan", "review"] });
  });

  test("a report the Worker refuses (4xx) is dropped and the later ones still go; a 404 or 429 waits for tomorrow", async () => {
    const dataDir = dir();
    await countDay(dataDir, NOW - 2 * DAY); // 2026-11-28
    await countDay(dataDir); // 2026-11-30
    const { fetch, bodies } = recorder((body) => (body.includes('"2026-11-28"') ? 400 : 204));
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }))).toBe("sent");
    expect(bodies.map((b) => parseUsageReport(b, "2026-12-01")!.day)).toEqual(["2026-11-28", "2026-11-28", "2026-11-30", "2026-11-30"]);
    // The refused day is not tried again.
    const next = recorder();
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW + DAY, fetch: next.fetch }))).toBe("nothing");
    expect(next.bodies).toEqual([]);
    for (const status of [404, 429]) {
      const d = dir();
      await countDay(d);
      const down = recorder(status);
      expect(await checkUsageReport(base(d, { now: TOMORROW, fetch: down.fetch }))).toBe("failed");
      expect(down.bodies.length).toBe(1);
      const up = recorder();
      expect(await checkUsageReport(base(d, { now: TOMORROW + DAY, fetch: up.fetch }))).toBe("sent");
      expect(up.bodies.length).toBe(2);
    }
  });

  test("two processes racing never both send a report", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    await countDay(dataDir);
    const all: string[] = [];
    const slow = recorder(async (body) => {
      all.push(body);
      await Bun.sleep(30);
      return 204;
    });
    // The Inbox and a tool process check at once; both want the plan and review reports.
    const results = await Promise.all([
      checkUsageReport(base(dataDir, { now: TOMORROW, fetch: slow.fetch })),
      checkUsageReport(base(dataDir, { now: TOMORROW, fetch: slow.fetch, inboxFacts: () => ({}) })),
    ]);
    expect(results.sort()).toEqual(["busy", "sent"]);
    // The one that was busy tries again later (the Inbox's next hour): it sends only what is left.
    await checkUsageReport(base(dataDir, { now: TOMORROW + 3_600_000, fetch: slow.fetch, inboxFacts: () => ({}) }));
    await checkUsageReport(base(dataDir, { now: TOMORROW + 3_600_000, fetch: slow.fetch }));
    const sent = all.map((b) => groupsOf(b)![0]).sort();
    expect(sent).toEqual(["inbox", "plan", "review"]);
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
      expect(await checkUsageReport(base(dataDir, { now: TOMORROW + DAY, fetch: up.fetch }))).toBe("sent");
      expect(parseUsageReport(up.bodies[0]!, "2026-12-02")?.day).toBe("2026-11-30");
    }
  }, 30_000);

  test("counts older than 7 days are dropped unsent", async () => {
    const dataDir = dir();
    await countDay(dataDir);
    const { fetch, bodies } = recorder();
    expect(await checkUsageReport(base(dataDir, { now: NOW + 9 * DAY, fetch }))).toBe("nothing");
    expect(bodies).toEqual([]);
    expect(readdirSync(join(dataDir, "usage")).filter((f) => f.endsWith(".txt"))).toEqual([]);
  });

  test("an Inbox whose facts throw still sends the other groups, and the Inbox group waits", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    await countDay(dataDir);
    const first = recorder();
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch: first.fetch, inboxFacts: () => { throw new Error("store exploded"); } }))).toBe("sent");
    expect(first.bodies.map((b) => groupsOf(b))).toEqual([["plan"], ["review"]]);
    const next = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW + DAY, fetch: next.fetch, inboxFacts: () => ({}) }));
    expect(next.bodies.map((b) => groupsOf(b, "2026-12-02"))).toEqual([["inbox"]]);
  });

  test("never at the ping's moment: the check waits a fresh random 5 to 55 minutes, on a timer that never holds the process", async () => {
    expect(usageSendDelay(() => 0)).toBe(USAGE_SEND_DELAY_MIN_MS);
    expect(usageSendDelay(() => 0.999999)).toBeLessThan(USAGE_SEND_DELAY_MAX_MS);
    expect(USAGE_SEND_DELAY_MIN_MS).toBe(5 * 60_000);
    expect(USAGE_SEND_DELAY_MAX_MS).toBe(55 * 60_000);
    const seen = new Set(Array.from({ length: 20 }, () => usageSendDelay()));
    expect(seen.size).toBeGreaterThan(1);
    // Scheduled with the default delay: nothing is sent now.
    const dataDir = dir();
    await countDay(dataDir, Date.now() - DAY);
    const { fetch, bodies } = recorder();
    scheduleUsageReport({ ...base(dataDir, { now: undefined }), fetch });
    await Bun.sleep(50);
    expect(bodies).toEqual([]);
  });
});

describe("the day files and the locks", () => {
  test("a heavy day stays one line per fact (a few KB) and loses no count", async () => {
    const dataDir = dir();
    noteUsageGroup("plan", base(dataDir));
    for (let i = 0; i < 3_000; i++) {
      countUsage("plan.comment", 1, base(dataDir));
      if (i % 3 === 0) countUsage("plan.copy", 1, base(dataDir));
      await flushUsage(dataDir);
    }
    const file = join(dataDir, "usage", "2026-11-30.txt");
    expect(statSync(file).size).toBeLessThan(200);
    expect(readFileSync(file, "utf-8").split("\n").filter(Boolean).length).toBe(3);
    const day = await readUsageDay(dataDir, "2026-11-30");
    // Counted up to the day's cap (any count over 20 is "21+" anyway).
    expect([day.counts.get("plan.comment"), day.counts.get("plan.copy")]).toEqual([USAGE_DAY_CAP, USAGE_DAY_CAP]);
    const { fetch, bodies } = recorder();
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }))).toBe("sent");
    expect(Object.fromEntries(parseUsageReport(bodies[0]!, "2026-12-01")!.facts)["plan.comment"]).toBe("21+");
  });

  test("a lock is released only by its holder; a stale one is taken over, and its old holder cannot remove the new one", async () => {
    const d = dir();
    const path = join(d, "send.lock");
    const a = await acquireUsageLock(path, 60_000);
    expect(a).not.toBeNull();
    expect(await acquireUsageLock(path, 60_000)).toBeNull();
    // A slow holder: its lock is not stale yet, so nobody removes it.
    expect(existsSync(path)).toBe(true);
    // Once stale (not refreshed for longer than the timeout), another takes it over.
    utimesSync(path, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
    const b = await acquireUsageLock(path, 60_000);
    expect(b).not.toBeNull();
    // The old holder wakes up and releases: the new holder's lock stays.
    await releaseUsageLock(a!);
    expect(readFileSync(path, "utf-8")).toBe(b!.token);
    await releaseUsageLock(b!);
    expect(existsSync(path)).toBe(false);
  });
});

describe("what stays on the computer goes promptly", () => {
  const files = (dataDir: string) => readdirSync(join(dataDir, "usage")).filter((f) => f !== "write.lock" && f !== "send.lock").sort();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  test("a temp file a crash left between writing and renaming is removed at the next check once it is a few minutes old; a fresh one is left", async () => {
    const dataDir = dir();
    await countDay(dataDir);
    const stale = join(dataDir, "usage", "2026-11-30.txt.4242.deadbeef.tmp");
    const fresh = join(dataDir, "usage", "2026-11-30.txt.4243.cafef00d.tmp");
    writeFileSync(stale, "plan.comment 1\n");
    writeFileSync(fresh, "plan.comment 1\n");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(stale, old, old);
    // Even a check that has already tried today cleans up.
    const { fetch } = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }));
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }));
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  test("days past the 7-day window are dropped when a tool starts, not only when a check runs", async () => {
    const dataDir = dir();
    await countDay(dataDir, NOW - 9 * DAY);
    await countDay(dataDir, NOW - 2 * DAY);
    expect(files(dataDir)).toEqual(["2026-11-21.txt", "2026-11-28.txt"]);
    noteUsageGroup("plan", base(dataDir));
    await settle();
    expect(files(dataDir).filter((f) => f.endsWith(".txt"))).toEqual(["2026-11-28.txt"]);
  });

  test("a tool that starts with usage totals off (an environment variable or the setting) writes nothing and removes the counts at once", async () => {
    for (const extra of [{ env: { ...SANDBOX, DO_NOT_TRACK: "1" } }, { config: () => ({ usageMetrics: false }) }]) {
      const dataDir = dir();
      await countDay(dataDir);
      writeFileSync(join(dataDir, "usage", "state.json"), JSON.stringify({ tried: {}, sent: {}, last: {} }));
      noteUsageGroup("review", base(dataDir, extra));
      countUsage("review.comment", 2, base(dataDir, extra));
      await settle();
      await flushUsage(dataDir);
      expect(files(dataDir)).toEqual([]);
    }
  });

  test("counts still in memory when usage totals are turned off are dropped, not written", async () => {
    const dataDir = dir();
    const config: { usageMetrics?: boolean } = {};
    countUsage("plan.comment", 2, base(dataDir, { config: () => config }));
    noteUsageGroup("plan", base(dataDir, { config: () => config }));
    config.usageMetrics = false;
    await flushUsage(dataDir);
    expect(existsSync(join(dataDir, "usage", "2026-11-30.txt"))).toBe(false);
  });
});

describe("a hostile or broken data folder", () => {
  test("an unwritable data folder: counting, flushing, checking and the view throw nothing", async () => {
    const parent = dir();
    const file = join(parent, "not-a-folder");
    writeFileSync(file, "x");
    countUsage("plan.comment", 1, base(file));
    noteUsageGroup("plan", base(file));
    await flushUsage(file);
    const { fetch, bodies } = recorder();
    expect(await checkUsageReport(base(file, { now: TOMORROW, fetch }))).toBe("failed");
    expect(bodies).toEqual([]);
    expect((await usageReportsView(base(file))).next).toEqual([]);
    // A read-only folder.
    const ro = dir();
    mkdirSync(join(ro, "usage"));
    chmodSync(join(ro, "usage"), 0o500);
    countUsage("plan.comment", 1, base(ro));
    await flushUsage(ro);
    expect(["failed", "busy", "nothing"]).toContain(await checkUsageReport(base(ro, { now: TOMORROW, fetch })));
    chmodSync(join(ro, "usage"), 0o700);
  });

  test("corrupt and oversized files are ignored without throwing; a corrupt state starts fresh", async () => {
    const dataDir = dir();
    mkdirSync(join(dataDir, "usage"));
    writeFileSync(join(dataDir, "usage", "state.json"), "{not json");
    writeFileSync(join(dataDir, "usage", "2026-11-30.txt"), "@plan\nplan.comment 2\nplan.comment x\nplan.comment -4\nplan.comment 9999999999\n\u0000\u0001garbage\nplan.comment 1 extra\n");
    writeFileSync(join(dataDir, "usage", "2026-11-29.txt"), `@plan\n${"plan.comment 1\n".repeat(USAGE_DAY_FILE_MAX_BYTES / 10)}`);
    const day = await readUsageDay(dataDir, "2026-11-30");
    expect([...day.counts]).toEqual([["plan.comment", 2]]);
    expect((await readUsageDay(dataDir, "2026-11-29")).counts.size).toBe(0);
    const { fetch, bodies } = recorder();
    expect(await checkUsageReport(base(dataDir, { now: TOMORROW, fetch }))).toBe("sent");
    expect(bodies.length).toBe(1);
  });

  test("text that is not a listed fact never reaches a body or the view", async () => {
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
    const view = await usageReportsView(base(dataDir, { now: TOMORROW, inboxFacts }));
    const { fetch, bodies } = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch, inboxFacts }));
    const sent = bodies.join("") + JSON.stringify(view) + readFileSync(join(dataDir, "usage", "state.json"), "utf-8");
    for (const s of secrets) expect(sent).not.toContain(s);
    for (const b of bodies) expect(parseUsageReport(b, "2026-12-01")).not.toBeNull();
  });
});

describe("the review tools' toolbar counts", () => {
  test("only the actions that tool's toolbar offers count; anything else in the batch is dropped; a huge n is capped", async () => {
    const dataDir = dir();
    countToolUsage("plan", { counts: { comment: 2, thumbs_up: 1, suggestion: 4, harbor: 3, delete: "1", ask_ai: -1, copy: 1e9 } }, base(dataDir));
    countToolUsage("review", { counts: { comment: 1, thumbs_up: 5, suggestion: 1, "review.comment": 9 } }, base(dataDir));
    countToolUsage("annotate", "not an object" as unknown, base(dataDir));
    countToolUsage("annotate", { counts: ["comment"] }, base(dataDir));
    await flushUsage(dataDir);
    const day = await readUsageDay(dataDir, "2026-11-30");
    expect(Object.fromEntries(day.counts)).toEqual({ "plan.comment": 2, "plan.thumbs_up": 1, "plan.copy": 100, "review.comment": 1, "review.suggestion": 1 });
  });
});

describe("See what's sent", () => {
  test("next: exactly the bytes the next check sends (every group, the Inbox's too); last: exactly what was sent, kept after the send", async () => {
    const dataDir = dir();
    noteUsageGroup("inbox", base(dataDir));
    await countDay(dataDir);
    const inboxFacts = () => ({ "inbox.caps.board": 1 });
    const before = await usageReportsView(base(dataDir, { now: TOMORROW, inboxFacts }));
    expect(before.off).toBeNull();
    expect(before.last).toEqual([]);
    expect(before.next.map((r) => [r.day, Object.keys(r.report).filter((k) => k !== "v" && k !== "day")[0]])).toEqual([
      ["2026-11-30", "inbox"],
      ["2026-11-30", "plan"],
      ["2026-11-30", "review"],
    ]);
    const { fetch, bodies } = recorder();
    await checkUsageReport(base(dataDir, { now: TOMORROW, fetch, inboxFacts }));
    expect(before.next.map((r) => JSON.stringify(r.report))).toEqual(bodies);
    // Once sent, nothing is waiting, and the last report of each group is shown as it was sent (tool groups too).
    const after = await usageReportsView(base(dataDir, { now: TOMORROW, inboxFacts }));
    expect(after.next).toEqual([]);
    expect(after.last.map((r) => JSON.stringify(r.report))).toEqual(bodies);
    const off = await usageReportsView(base(dir(), { now: TOMORROW, env: { ...SANDBOX, DO_NOT_TRACK: "1" } }));
    expect(off).toEqual({ off: "DO_NOT_TRACK", next: [], last: [] });
  });
});
