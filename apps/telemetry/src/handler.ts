/**
 * Plannotator's daily ping: a Worker in front of three D1 tables of daily totals.
 *
 *  - POST /ping     `{"version":"X.Y.Z","age_week":1-4,"tool":"plan","first":0|1,"favicon":"glass"}`
 *                   and nothing else: adds 1 to today's (UTC) total for that
 *                   version, age bucket and tool, and, when `first` is 1 (the
 *                   computer's first ping of the day), to the day's user
 *                   total and to the day's count for that `favicon` (glass,
 *                   yellow, face or none), a table of its own, never stored next
 *                   to the version, age bucket or tool. The four-key body
 *                   without `favicon` (every release before it) is accepted
 *                   for ever and counts no favicon. 204, no body. Anything
 *                   else: 400 / 413 / 405.
 *                   A body over MAX_BODY_BYTES is refused before it is read
 *                   (its Content-Length) and never read past that size.
 *  - GET  /totals   read-only JSON of the last TOTALS_DAYS days' sums, for a
 *                   public page. Served from the Cache API for 5 minutes, so
 *                   repeated GETs do not read D1.
 *  - POST /usage    one anonymous usage report about one past UTC day
 *                   (packages/core/usage-metrics.ts is the contract and the
 *                   validator). Strict: a known `v`, a `day` up to 7 days back,
 *                   complete groups, only listed facts, only allowed values;
 *                   content-type application/json (else 415, unread); at
 *                   most USAGE_MAX_BODY_BYTES. It adds 1 to that day's
 *                   counter per group carried (daily_usage_reports) and per
 *                   (fact, value) that is not "0" (daily_usage), in one
 *                   batch. No row holds two facts. 204.
 *  - GET  /usage-totals  the usage counters of the last TOTALS_DAYS days that
 *                   are closed (no report can still arrive for them), with a
 *                   report count under 5 shown as "<5" and any fact with a
 *                   count from 1 to 4 hidden whole (sumUsageDays).
 *
 * It stores no IP, no header, no `request.cf` field, no time finer than the
 * UTC day, and no row per request. The only headers it reads are
 * Content-Length (to refuse a large body unread) and, on /usage,
 * Content-Type (only application/json); it never logs. The
 * client is packages/shared/daily-ping.ts.
 *
 * No per-isolate rate limit: isolates are many and short-lived, so a counter
 * in one would not bound anything. If counts are ever inflated on purpose, add
 * a Cloudflare rate-limiting rule on /ping and /usage at the zone (it stores
 * nothing here). What bounds /usage meanwhile: README "Abuse".
 */
import { parseUsageReport, USAGE_FACTS, USAGE_GROUPS, USAGE_ZERO, type UsageGroup, usageFactGroup, usageFactValues, usageNewestClosedDay } from "../../../packages/core/usage-metrics";

/** A bound statement (D1PreparedStatement fits). */
export interface PingStatement {
  run(): Promise<unknown>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

/** The part of D1 this Worker uses (D1Database fits; tests pass a fake). */
export interface PingDb {
  prepare(query: string): {
    bind(...values: unknown[]): PingStatement;
  };
  /** Run the statements as one transaction (D1's batch): all of them or none. */
  batch(statements: PingStatement[]): Promise<unknown>;
}

export interface Env {
  DB: PingDb;
}

/** The part of the Cache API GET /totals uses (`caches.default` fits; tests pass a fake). */
export interface TotalsCache {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, res: Response): Promise<void>;
}

/** The one cache key every /usage-totals request shares. */
const USAGE_TOTALS_CACHE_KEY = "https://ping.plannotator.ai/usage-totals";

/** How long a /totals answer is served from the cache. */
export const TOTALS_CACHE_SECONDS = 300;
/** The one cache key every /totals request shares (no query string can split it). */
const TOTALS_CACHE_KEY = "https://ping.plannotator.ai/totals";

export const MAX_BODY_BYTES = 160;
/** The usage report's cap: the longest report a client can build is well under it (test/usage.test.ts). */
export const USAGE_MAX_BODY_BYTES = 8192;
/** GET /usage-totals shows a number under this as "<5". */
export const USAGE_MIN_SHOWN = 5;
export const AGE_WEEKS = [1, 2, 3, 4] as const;
export const TOOLS = ["inbox", "plan", "review", "annotate", "last"] as const;
/** The favicon set in Settings (packages/shared/daily-ping.ts), or none when never picked. */
export const FAVICONS = ["glass", "yellow", "face", "none"] as const;
/** How many days GET /totals answers, newest last. */
export const TOTALS_DAYS = 90;

const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const DAY_MS = 86_400_000;

export const TOOL_UPSERT_SQL =
  "INSERT INTO daily (day, version, age_week, tool, n) VALUES (?1, ?2, ?3, ?4, 1) ON CONFLICT (day, version, age_week, tool) DO UPDATE SET n = n + 1";
export const TOTAL_UPSERT_SQL =
  "INSERT INTO daily_total (day, version, age_week, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (day, version, age_week) DO UPDATE SET n = n + 1";
export const FAVICON_UPSERT_SQL =
  "INSERT INTO daily_favicon (day, favicon, n) VALUES (?1, ?2, 1) ON CONFLICT (day, favicon) DO UPDATE SET n = n + 1";
/** One (day, fact, value) counter of the usage reports: n = n + 1. */
export const USAGE_UPSERT_SQL =
  "INSERT INTO daily_usage (day, fact, value, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (day, fact, value) DO UPDATE SET n = n + 1";
/** How many reports carried a group that day: n = n + 1 per group a report carries. */
export const USAGE_REPORTS_UPSERT_SQL =
  "INSERT INTO daily_usage_reports (day, grp, n) VALUES (?1, ?2, 1) ON CONFLICT (day, grp) DO UPDATE SET n = n + 1";
/** Closed days only (?2 = usageNewestClosedDay): a day still taking reports is never published. */
export const USAGE_TOTALS_SQL = "SELECT day, fact, value, n FROM daily_usage WHERE day >= ?1 AND day <= ?2";
export const USAGE_REPORTS_TOTALS_SQL = "SELECT day, grp, n FROM daily_usage_reports WHERE day >= ?1 AND day <= ?2";
export const TOOL_TOTALS_SQL = "SELECT day, version, age_week, tool, n FROM daily WHERE day >= ?1";
export const USER_TOTALS_SQL = "SELECT day, version, age_week, n FROM daily_total WHERE day >= ?1";
export const FAVICON_TOTALS_SQL = "SELECT day, favicon, n FROM daily_favicon WHERE day >= ?1";

export interface Ping {
  version: string;
  age_week: (typeof AGE_WEEKS)[number];
  tool: (typeof TOOLS)[number];
  first: 0 | 1;
  /** Absent in the four-key body older releases send. */
  favicon?: (typeof FAVICONS)[number];
}

/**
 * The body, or null: exactly the keys `version` (X.Y.Z), `age_week` (1-4),
 * `tool` (one of TOOLS) and `first` (0 or 1), with or without `favicon` (one
 * of FAVICONS).
 */
export function parsePing(text: string): Ping | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort().join(",");
  if (keys !== "age_week,first,tool,version" && keys !== "age_week,favicon,first,tool,version") return null;
  const { version, age_week, tool, first, favicon } = value as Record<string, unknown>;
  if (typeof version !== "string" || !VERSION_RE.test(version)) return null;
  if (typeof age_week !== "number" || !(AGE_WEEKS as readonly number[]).includes(age_week)) return null;
  if (typeof tool !== "string" || !(TOOLS as readonly string[]).includes(tool)) return null;
  if (first !== 0 && first !== 1) return null;
  const out: Ping = { version, age_week: age_week as Ping["age_week"], tool: tool as Ping["tool"], first };
  if (favicon === undefined) return out;
  if (typeof favicon !== "string" || !(FAVICONS as readonly string[]).includes(favicon)) return null;
  return { ...out, favicon: favicon as Ping["favicon"] };
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function empty(status: number): Response {
  return new Response(null, { status, headers: { "cache-control": "no-store" } });
}

export interface DayTotals {
  day: string;
  /** Computers that sent any ping that day (the pings with `first: 1`). */
  users: number;
  /** Users per install-age bucket. */
  age_week: Record<string, number>;
  /** Users per version. */
  versions: Record<string, number>;
  /** Computers that used each tool that day. */
  tools: Record<string, number>;
  /** Computers per favicon that day (from releases that send it; older ones count in `users` only). */
  favicon: Record<string, number>;
}

type ToolRow = { day: string; version: string; age_week: number; tool: string; n: number };
type UserRow = { day: string; version: string; age_week: number; n: number };
type FaviconRow = { day: string; favicon: string; n: number };

/** The rows, summed per day. */
export function sumDays(users: UserRow[], tools: ToolRow[], favicons: FaviconRow[]): DayTotals[] {
  const days = new Map<string, DayTotals>();
  const day = (d: string) => {
    let t = days.get(d);
    if (!t) days.set(d, (t = { day: d, users: 0, age_week: {}, versions: {}, tools: {}, favicon: {} }));
    return t;
  };
  for (const row of users) {
    const t = day(row.day);
    t.users += row.n;
    t.age_week[String(row.age_week)] = (t.age_week[String(row.age_week)] ?? 0) + row.n;
    t.versions[row.version] = (t.versions[row.version] ?? 0) + row.n;
  }
  for (const row of tools) {
    const t = day(row.day);
    t.tools[row.tool] = (t.tools[row.tool] ?? 0) + row.n;
  }
  for (const row of favicons) {
    const t = day(row.day);
    t.favicon[row.favicon] = (t.favicon[row.favicon] ?? 0) + row.n;
  }
  return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

// ── Usage reports ──

/** A shown count: the number, or "<5" when it is small enough to point at a few computers. */
export type ShownCount = number | "<5";

/** A fact's counts per value, or "hidden" when any of them is from 1 to 4 (suppressFact). */
export type ShownFact = Record<string, number> | "hidden";

export interface UsageGroupTotals {
  /** Reports that carried this group that day (computers, like `users`). */
  reports: ShownCount;
  /** Per fact (its path without the group), per value: how many reports said it. Absent when `reports` is "<5". */
  facts?: Record<string, ShownFact>;
}

export interface UsageDayTotals {
  day: string;
  groups: Partial<Record<UsageGroup, UsageGroupTotals>>;
}

type UsageRow = { day: string; fact: string; value: string; n: number };
type UsageReportsRow = { day: string; grp: string; n: number };

/**
 * One fact's cells (its "0" cell included), as published: every count, when
 * none is from 1 to USAGE_MIN_SHOWN - 1; otherwise the whole fact is "hidden".
 *
 * Why whole: the cells of a fact add up to the group's published report count,
 * so hiding only the small cells lets subtraction give back their sum, and
 * hiding one more cell (the smallest other) can still pin a small one (a
 * hidden sum of 6 split into a small cell and a cell of at least 5 is 1 + 5).
 * A hidden fact shows nothing but the report count; a shown fact has only
 * counts of 0 or at least USAGE_MIN_SHOWN. Every published number is then 0,
 * the report count, or at least USAGE_MIN_SHOWN, and nothing published adds
 * up to a count from 1 to 4.
 */
export function suppressFact(cells: [string, number][]): ShownFact {
  if (cells.some(([, n]) => n > 0 && n < USAGE_MIN_SHOWN)) return "hidden";
  return Object.fromEntries(cells);
}

/**
 * The rows, as public per-day totals. A value's count is its row; the "0"
 * value has no row (the Worker never writes one) and is the group's reports
 * minus the fact's other values. A group with fewer than USAGE_MIN_SHOWN
 * reports that day shows only "<5".
 */
export function sumUsageDays(rows: UsageRow[], reports: UsageReportsRow[]): UsageDayTotals[] {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(`${r.day}|${r.fact}|${r.value}`, (counts.get(`${r.day}|${r.fact}|${r.value}`) ?? 0) + r.n);
  const days = new Map<string, Map<UsageGroup, number>>();
  for (const r of reports) {
    if (!(USAGE_GROUPS as readonly string[]).includes(r.grp)) continue;
    const groups = days.get(r.day) ?? new Map<UsageGroup, number>();
    days.set(r.day, groups);
    groups.set(r.grp as UsageGroup, (groups.get(r.grp as UsageGroup) ?? 0) + r.n);
  }
  const out: UsageDayTotals[] = [];
  for (const day of [...days.keys()].sort()) {
    const totals: UsageDayTotals = { day, groups: {} };
    for (const group of USAGE_GROUPS) {
      const n = days.get(day)!.get(group);
      if (n === undefined) continue;
      if (n < USAGE_MIN_SHOWN) {
        totals.groups[group] = { reports: "<5" };
        continue;
      }
      const facts: Record<string, ShownFact> = {};
      for (const def of USAGE_FACTS) {
        if (usageFactGroup(def.path) !== group) continue;
        const values = usageFactValues(def);
        const cells: [string, number][] = values.map((v) => [v, v === USAGE_ZERO ? 0 : (counts.get(`${day}|${def.path}|${v}`) ?? 0)]);
        const nonZero = cells.reduce((sum, [, c]) => sum + c, 0);
        cells[values.indexOf(USAGE_ZERO)]![1] = Math.max(0, n - nonZero);
        facts[def.path.slice(group.length + 1)] = suppressFact(cells);
      }
      totals.groups[group] = { reports: n, facts };
    }
    out.push(totals);
  }
  return out;
}

/** `application/json`, with or without parameters (`; charset=utf-8`). */
function isJson(contentType: string | null): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

/** Read a capped JSON body for a POST route; a Response when it is refused. */
async function readPost(req: Request, max: number): Promise<string | Response> {
  if (req.method !== "POST") return empty(405);
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (!(declared <= max)) return empty(413);
  const bytes = await readCapped(req, max);
  if (!bytes) return empty(413);
  return new TextDecoder().decode(bytes);
}

/** A public JSON answer, cached under `cacheKey` for TOTALS_CACHE_SECONDS. */
async function cachedJson(cacheKey: string, cache: TotalsCache | undefined, build: () => Promise<unknown>): Promise<Response> {
  const key = new Request(cacheKey);
  const hit = await cache?.match(key);
  if (hit) return hit;
  const res = new Response(JSON.stringify(await build()), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": `public, max-age=${TOTALS_CACHE_SECONDS}`,
      "access-control-allow-origin": "*",
    },
  });
  await cache?.put(key, res.clone());
  return res;
}

/** The body, read up to `max` bytes; null when it is larger (the rest is never read). */
async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

export async function handleRequest(req: Request, env: Env, now: number = Date.now(), cache?: TotalsCache): Promise<Response> {
  const path = new URL(req.url).pathname;
  if (path === "/ping") {
    const text = await readPost(req, MAX_BODY_BYTES);
    if (typeof text !== "string") return text;
    const ping = parsePing(text);
    if (!ping) return empty(400);
    const day = utcDay(now);
    await env.DB.prepare(TOOL_UPSERT_SQL).bind(day, ping.version, ping.age_week, ping.tool).run();
    if (ping.first === 1) {
      await env.DB.prepare(TOTAL_UPSERT_SQL).bind(day, ping.version, ping.age_week).run();
      if (ping.favicon) await env.DB.prepare(FAVICON_UPSERT_SQL).bind(day, ping.favicon).run();
    }
    return empty(204);
  }
  if (path === "/usage") {
    // POST only (OPTIONS too gets 405, with no CORS header: no page may send a preflighted report), and only
    // application/json, refused before the body is read: a web page can post text/plain from a visitor's
    // browser without a preflight, never application/json.
    if (req.method !== "POST") return empty(405);
    if (!isJson(req.headers.get("content-type"))) return empty(415);
    const text = await readPost(req, USAGE_MAX_BODY_BYTES);
    if (typeof text !== "string") return text;
    const report = parseUsageReport(text, utcDay(now));
    if (!report) return empty(400);
    // One transaction, and one counter per (day, fact, value): nothing written
    // ties two facts of this report together, and "0" writes nothing.
    const statements = [
      ...report.groups.map((g) => env.DB.prepare(USAGE_REPORTS_UPSERT_SQL).bind(report.day, g)),
      ...report.facts.filter(([, value]) => value !== USAGE_ZERO).map(([fact, value]) => env.DB.prepare(USAGE_UPSERT_SQL).bind(report.day, fact, value)),
    ];
    await env.DB.batch(statements);
    return empty(204);
  }
  if (path === "/totals") {
    if (req.method !== "GET") return empty(405);
    return cachedJson(TOTALS_CACHE_KEY, cache, async () => {
      const from = utcDay(now - (TOTALS_DAYS - 1) * DAY_MS);
      const users = await env.DB.prepare(USER_TOTALS_SQL).bind(from).all<UserRow>();
      const tools = await env.DB.prepare(TOOL_TOTALS_SQL).bind(from).all<ToolRow>();
      const favicons = await env.DB.prepare(FAVICON_TOTALS_SQL).bind(from).all<FaviconRow>();
      return { days: sumDays(users.results, tools.results, favicons.results) };
    });
  }
  if (path === "/usage-totals") {
    if (req.method !== "GET") return empty(405);
    return cachedJson(USAGE_TOTALS_CACHE_KEY, cache, async () => {
      const from = utcDay(now - (TOTALS_DAYS - 1) * DAY_MS);
      const through = usageNewestClosedDay(utcDay(now));
      const rows = await env.DB.prepare(USAGE_TOTALS_SQL).bind(from, through).all<UsageRow>();
      const reports = await env.DB.prepare(USAGE_REPORTS_TOTALS_SQL).bind(from, through).all<UsageReportsRow>();
      return { days: sumUsageDays(rows.results, reports.results) };
    });
  }
  return empty(404);
}
