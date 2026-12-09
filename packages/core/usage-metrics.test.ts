/**
 * The usage-report contract (usage-metrics.ts). Guards: counts land in the
 * right bucket at every edge; the builder refuses any fact or value outside
 * the list (so a programming slip can never send it); whatever the builder
 * can make, the Worker's validator accepts, and every value in it is one of
 * the fixed values; the published sample report is a valid report.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseUsageReport,
  USAGE_BUCKETS,
  USAGE_FACTS,
  USAGE_GROUPS,
  USAGE_SCHEMA_VERSION,
  USAGE_SCHEMA_VERSIONS,
  USAGE_USE_FACTS,
  USAGE_WINDOW_FACTS,
  type UsageFacts,
  type UsageGroup,
  usageBucket,
  usageFact,
  usageFactGroup,
  usageReportBody,
  usageZeroStored,
} from "./usage-metrics";

describe("usageBucket", () => {
  test("0, 1, 2-5, 6-20, 21+ at every edge; nonsense is 0", () => {
    const cases: [number, string][] = [
      [-3, "0"],
      [Number.NaN, "0"],
      [0, "0"],
      [1, "1"],
      [2, "2-5"],
      [5, "2-5"],
      [6, "6-20"],
      [20, "6-20"],
      [21, "21+"],
      [1e9, "21+"],
    ];
    expect(cases.map(([n]) => usageBucket(n))).toEqual(cases.map(([, b]) => b));
  });
});

describe("usageReportBody", () => {
  test("refuses an unknown fact, a value outside its kind, a fact outside the groups sent, and a bad day", () => {
    expect(() => usageReportBody("2026-11-30", ["plan"], { "plan.project": "1" } as UsageFacts)).toThrow();
    expect(() => usageReportBody("2026-11-30", ["plan"], { "plan.comment": "3" as never })).toThrow();
    expect(() => usageReportBody("2026-11-30", ["inbox"], { "inbox.caps.board": "1" })).toThrow();
    expect(() => usageReportBody("2026-11-30", ["plan"], { "inbox.caps.board": 1 })).toThrow();
    expect(() => usageReportBody("30 Nov", ["plan"], {})).toThrow();
  });

  test("a group it carries is complete (missing facts are zero) and a group it does not carry is absent", () => {
    const body = usageReportBody("2026-11-30", ["review"], { "review.ask_ai": "6-20" }) as Record<string, any>;
    expect(Object.keys(body)).toEqual(["v", "day", "review"]);
    expect(body.review.ask_ai).toBe("6-20");
    expect(Object.keys(body.review).length).toBe(USAGE_FACTS.filter((f) => f.path.startsWith("review.")).length);
    expect(Object.values(body.review).filter((v) => v !== "0")).toEqual(["6-20"]);
  });

  test("every report it can build, for every set of groups and any values, passes the Worker's validator and holds only fixed values", () => {
    const allowed = new Set<unknown>([0, 1, ...USAGE_BUCKETS, ...USAGE_FACTS.flatMap((f) => (f.kind === "choice" ? f.values! : []))]);
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let mask = 1; mask < 2 ** USAGE_GROUPS.length; mask++) {
      const groups = USAGE_GROUPS.filter((_, i) => mask & (1 << i)) as UsageGroup[];
      const facts: UsageFacts = {};
      for (const def of USAGE_FACTS) {
        if (!groups.includes(usageFactGroup(def.path))) continue;
        facts[def.path] = def.kind === "switch" ? ([0, 1] as const)[rand(2)] : def.kind === "choice" ? def.values![rand(def.values!.length)] : USAGE_BUCKETS[rand(USAGE_BUCKETS.length)];
      }
      const text = JSON.stringify(usageReportBody("2026-11-30", groups, facts));
      const parsed = parseUsageReport(text, "2026-12-01");
      expect(parsed?.groups).toEqual(groups);
      const leaves: unknown[] = [];
      const walk = (n: unknown) => (typeof n === "object" && n !== null ? Object.values(n).forEach(walk) : leaves.push(n));
      walk({ ...JSON.parse(text), v: 0, day: 0 });
      for (const leaf of leaves) expect(allowed.has(leaf)).toBe(true);
    }
  });

  test("fact paths are unique and every fact belongs to a known group", () => {
    const paths = USAGE_FACTS.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const p of paths) expect(USAGE_GROUPS).toContain(usageFactGroup(p));
  });
});

describe("report versions (a release from before a fact list change keeps counting)", () => {
  const V1 = join(import.meta.dir, "..", "..", "apps", "telemetry", "test", "fixtures", "usage-report-v1.json");
  const v1Text = () => readFileSync(V1, "utf-8");

  test("a version-1 report, exactly as released clients send it, is still accepted, and parses to version 1's facts only", () => {
    const parsed = parseUsageReport(v1Text(), "2026-12-01");
    expect(parsed?.v).toBe(1);
    expect(parsed?.groups).toEqual(USAGE_GROUPS.filter((g) => g !== "ui"));
    const paths = parsed!.facts.map(([p]) => p);
    expect(paths).not.toContain("inbox.caps.swarm");
    expect(paths.length).toBe(USAGE_FACTS.filter((f) => f.since === 1).length);
  });

  test("each version is complete against its own list: version 1 with a newer fact, or version 2 without one, is refused", () => {
    const v1 = JSON.parse(v1Text());
    expect(parseUsageReport(JSON.stringify({ ...v1, inbox: { ...v1.inbox, caps: { ...v1.inbox.caps, swarm: 0 } } }), "2026-12-01")).toBeNull();
    expect(parseUsageReport(JSON.stringify({ ...v1, v: 2 }), "2026-12-01")).toBeNull();
    const v2 = usageReportBody("2026-11-30", ["inbox"], { "inbox.caps.thread_pane": 1 }) as Record<string, any>;
    expect(parseUsageReport(JSON.stringify(v2), "2026-12-01")?.facts).toContainEqual(["inbox.caps.thread_pane", "1"]);
    delete v2.inbox.caps.coordinator;
    expect(parseUsageReport(JSON.stringify(v2), "2026-12-01")).toBeNull();
    expect(parseUsageReport(JSON.stringify({ ...v1, v: USAGE_SCHEMA_VERSION + 1 }), "2026-12-01")).toBeNull();
  });

  test("a report says the oldest version that holds its groups: a review-tool report stays version 1 (an older Worker takes it), an Inbox report is version 3", () => {
    for (const g of ["plan", "annotate", "review"] as const) expect(usageReportBody("2026-11-30", [g], {}).v).toBe(1);
    expect(usageReportBody("2026-11-30", ["inbox"], {}).v).toBe(3);
    expect(usageReportBody("2026-11-30", ["inbox", "plan"], {}).v).toBe(3);
  });

  test("a version-2 report, exactly as releases before version 3 send it, is still accepted with version 2's facts only; version 3 without a look fact is refused", () => {
    const V2 = join(import.meta.dir, "..", "..", "apps", "telemetry", "test", "fixtures", "usage-report-v2.json");
    const parsed = parseUsageReport(readFileSync(V2, "utf-8"), "2026-12-01");
    expect(parsed?.v).toBe(2);
    expect(parsed!.facts.length).toBe(USAGE_FACTS.filter((f) => f.since <= 2).length);
    expect(parsed!.facts.map(([p]) => p)).not.toContain("inbox.look.theme");
    const v3 = usageReportBody("2026-11-30", ["inbox"], { "inbox.look.theme": "light" }) as Record<string, any>;
    expect(parseUsageReport(JSON.stringify(v3), "2026-12-01")?.facts).toContainEqual(["inbox.look.theme", "light"]);
    delete v3.inbox.rows.hide_pulls;
    expect(parseUsageReport(JSON.stringify(v3), "2026-12-01")).toBeNull();
  });

  test("a choice holds only its own values, and a missing one is sent as its fallback, never as a count", () => {
    expect(() => usageReportBody("2026-11-30", ["inbox"], { "inbox.look.theme": "blue" })).toThrow();
    expect(() => usageReportBody("2026-11-30", ["inbox"], { "inbox.look.text_size": "2-5" })).toThrow();
    expect(() => usageReportBody("2026-11-30", ["inbox"], { "inbox.look.theme": 1 })).toThrow();
    const body = usageReportBody("2026-11-30", ["inbox"], {}) as Record<string, any>;
    expect([body.inbox.look.theme, body.inbox.look.text_size]).toEqual(["unset", "default"]);
  });

  test("the ui group came with version 3: a ui report is version 3, an older version carrying it is refused, and an unknown ui fact is refused", () => {
    const ui = usageReportBody("2026-11-30", ["ui"], { "ui.tmenu.copy_link": 1 }) as Record<string, any>;
    expect(ui.v).toBe(3);
    expect(parseUsageReport(JSON.stringify(ui), "2026-12-01")?.facts).toContainEqual(["ui.tmenu.copy_link", "1"]);
    expect(parseUsageReport(JSON.stringify({ ...ui, v: 2 }), "2026-12-01")).toBeNull();
    expect(parseUsageReport(JSON.stringify({ ...ui, ui: { ...ui.ui, nav: { ...ui.ui.nav, grid: 1 } } }), "2026-12-01")).toBeNull();
    expect(() => usageReportBody("2026-11-30", ["ui"], { "ui.nav.grid": 1 } as UsageFacts)).toThrow();
  });

  test("a ui fact's 0 is not stored (it is the ui reports minus its 1s); a fact added to an older group stores its 0; a version-1 fact does not", () => {
    for (const u of USAGE_USE_FACTS) expect(usageZeroStored(u.path)).toBe(false);
    expect(usageZeroStored("inbox.window.opened")).toBe(true);
    expect(usageZeroStored("inbox.projects.count")).toBe(true);
    expect(usageZeroStored("inbox.caps.swarm")).toBe(true);
    expect(usageZeroStored("inbox.caps.board")).toBe(false);
    expect(usageZeroStored("plan.comment")).toBe(false);
    expect(usageZeroStored("ui.nav.nope")).toBe(false);
  });

  test("the window's facts are one list: every one is a listed fact, and every ui fact is one the window may count", () => {
    for (const f of USAGE_WINDOW_FACTS) expect(usageFact(f)).toBeDefined();
    const uiFacts = USAGE_FACTS.filter((f) => usageFactGroup(f.path) === "ui").map((f) => f.path);
    expect(uiFacts).toEqual(USAGE_USE_FACTS.map((u) => u.path));
    for (const p of uiFacts) expect(USAGE_WINDOW_FACTS as readonly string[]).toContain(p);
    for (const p of uiFacts) expect(usageFact(p)?.kind).toBe("switch");
  });

  test("no ui fact names a hidden or experimental feature", () => {
    for (const u of USAGE_USE_FACTS) expect(u.path + u.label).not.toMatch(/grid|swarm|plans?\b|coordinator|pane|canvas|sketch/i);
  });

  test("every fact's version is one the Worker accepts, and the newest accepted version is the current one", () => {
    expect(USAGE_SCHEMA_VERSIONS.at(-1)).toBe(USAGE_SCHEMA_VERSION);
    for (const f of USAGE_FACTS) expect(USAGE_SCHEMA_VERSIONS as readonly number[]).toContain(f.since);
    expect(Math.max(...USAGE_FACTS.map((f) => f.since))).toBe(USAGE_SCHEMA_VERSION);
  });
});

describe("the published sample", () => {
  test("apps/telemetry/usage-report.sample.json is a valid report for its day", () => {
    const text = readFileSync(join(import.meta.dir, "..", "..", "apps", "telemetry", "usage-report.sample.json"), "utf-8");
    const { day } = JSON.parse(text) as { day: string };
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(parseUsageReport(text, next)?.groups).toEqual([...USAGE_GROUPS]);
  });
});
