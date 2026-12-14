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
 *  - POST /usage    one anonymous usage report about one past UTC day
 *                   (packages/core/usage-metrics.ts is the contract and the
 *                   validator). Strict: a known `v` (every version a
 *                   release has sent: each is checked against its own fact
 *                   list), a `day` up to 7 days back, complete groups, only
 *                   listed facts, only allowed values;
 *                   content-type application/json (else 415, unread); at
 *                   most USAGE_MAX_BODY_BYTES. It adds 1 to that day's
 *                   counter per group carried (daily_usage_reports) and per
 *                   (fact, value) that is not "0" (daily_usage), in one
 *                   batch; a fact added after version 1 writes its "0" too
 *                   (older reports lack it, so its zero cannot be derived).
 *                   No row holds two facts. 204.
 *
 * Nothing reads any table back over HTTP; any other path is 404. The owner
 * reads the totals from D1 (README).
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
import { parseUsageReport, USAGE_ZERO, usageZeroStored } from "../../../packages/core/usage-metrics";

/** A bound statement (D1PreparedStatement fits). */
export interface PingStatement {
  run(): Promise<unknown>;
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

export const MAX_BODY_BYTES = 160;
/** The usage report's cap: the longest report a client can build is well under it (test/usage.test.ts). */
export const USAGE_MAX_BODY_BYTES = 8192;
export const AGE_WEEKS = [1, 2, 3, 4] as const;
export const TOOLS = ["inbox", "plan", "review", "annotate", "last"] as const;
/** The favicon set in Settings (packages/shared/daily-ping.ts), or none when never picked. */
export const FAVICONS = ["glass", "yellow", "face", "none"] as const;

const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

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

// ── Usage reports ──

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

export async function handleRequest(req: Request, env: Env, now: number = Date.now()): Promise<Response> {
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
    // ties two facts of this report together, and "0" writes nothing except for
    // a fact older releases do not send (its rows must add up to its reports).
    const statements = [
      ...report.groups.map((g) => env.DB.prepare(USAGE_REPORTS_UPSERT_SQL).bind(report.day, g)),
      ...report.facts.filter(([fact, value]) => value !== USAGE_ZERO || usageZeroStored(fact)).map(([fact, value]) => env.DB.prepare(USAGE_UPSERT_SQL).bind(report.day, fact, value)),
    ];
    await env.DB.batch(statements);
    return empty(204);
  }
  return empty(404);
}
