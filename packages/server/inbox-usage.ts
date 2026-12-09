/**
 * The Inbox's part of the anonymous usage totals (packages/shared/usage-report.ts):
 *
 *  - `tick()`: on the daily ping's hourly check, note that the Inbox ran today
 *    and schedule the usage check (a random 5 to 55 minutes later, never at the
 *    ping's moment), with the Inbox's own facts (inbox-usage-facts.ts).
 *  - `GET /api/inbox/usage`: `{ on, off }`: the Settings switch's state and
 *    why it is off (null when on). Cheap: opening Settings computes nothing.
 *  - `GET /api/inbox/usage?show=1`: `{ on, off, next, last }`, adding the
 *    reports waiting to be sent (built by the sender's own builder; none when
 *    off) and the last report sent per group ("See what's sent", asked only
 *    when it is pressed). The Inbox's facts for all pending days share one
 *    USAGE_FACTS_BUDGET_MS budget.
 *  - `POST /api/inbox/usage` `{ on: boolean }`: the Settings switch
 *    (config.json `usageMetrics`); answers `{ on, off }`. Off removes the
 *    local counts at once (`clearUsageCounts`).
 *  - `POST /api/inbox/usage/count` `{ counts: { "<fact>": n } }`: the window's
 *    batch of counters it alone can see (Grid opens, artifact opens, drafts
 *    thrown away, list filters, the list view it showed, the window opened, which buttons and menu items it used).
 *    Only the facts in USAGE_WINDOW_FACTS, n a whole number (at most USAGE_MAX_ADD a batch, USAGE_DAY_CAP a day),
 *    the first USAGE_MAX_BATCH_KEYS keys (the window sends no more in one batch); anything else is dropped. A batch
 *    with a counted fact notes the day's `ui` group. With usage off it does nothing at all (the window also stops
 *    sending once it knows). 204: a count is never worth an error in a person's window.
 *  Both POSTs come only from this Inbox's window: the server's same-origin
 *  check for every POST runs before this, and a body whose `serverSession` is
 *  another server's gets the usual 409 and changes nothing.
 *
 * Never breaks the Inbox: each entry catches everything; a failed facts run
 * only skips that day's Inbox group.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { clearUsageCounts, countUsage, noteUsageGroup, resetUsageGate, scheduleUsageReport, USAGE_MAX_BATCH_KEYS, usageOff, usageReportsView, type UsageRawFacts } from "@plannotator/shared/usage-report";
import { USAGE_WINDOW_FACTS as USAGE_WINDOW_FACT_LIST } from "@plannotator/core/usage-metrics";
import { readCappedText } from "./capped-body";
import { inboxUsageFacts, USAGE_FACTS_BUDGET_MS, type UsageFactsDeps } from "./inbox-usage-facts";

export const INBOX_USAGE_PATH = "/api/inbox/usage";
export const INBOX_USAGE_COUNT_PATH = "/api/inbox/usage/count";
/** The largest body either route reads: a batch or a switch is a few hundred bytes; past this nothing is read or counted. */
export const INBOX_USAGE_MAX_BODY_BYTES = 4096;

/** The facts the window may count (what only the window sees): core's one list, which the window's type is too. */
export const USAGE_WINDOW_FACTS: ReadonlySet<string> = new Set(USAGE_WINDOW_FACT_LIST);

export interface InboxUsage {
  tick(): void;
  /** Count a fact the server sees (drafts sent, searches): in memory, never throws. */
  count(path: string, n?: number): void;
  handle(req: Request, url: URL): Promise<Response | null>;
}

export function createInboxUsage(deps: {
  dataDir: string;
  version: string | undefined;
  /** This server's nonce: a window write carrying another one is refused (409), as every settings write. */
  serverSession: string;
  facts: Omit<UsageFactsDeps, "config"> & { config: () => PlannotatorConfig };
  loadConfig: () => PlannotatorConfig;
  saveConfig: (change: Partial<PlannotatorConfig>) => void;
  env?: NodeJS.ProcessEnv;
  /** Tests: the release mark. */
  release?: boolean;
}): InboxUsage {
  const gate = { version: deps.version, env: deps.env, release: deps.release, config: () => deps.loadConfig() };
  const inboxFacts = (day: string, budgetMs?: number): UsageRawFacts => inboxUsageFacts(day, budgetMs === undefined ? deps.facts : { ...deps.facts, budgetMs });
  const opts = { ...gate, dataDir: deps.dataDir };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const switchOn = () => {
    try {
      return deps.loadConfig().usageMetrics !== false;
    } catch {
      return true;
    }
  };
  /** The switch and why it is off: no facts, no day files. */
  const state = () => ({ on: switchOn(), off: usageOff(gate) });
  /** "See what's sent": the state with the reports, the Inbox's facts for all pending days within one budget. */
  const shown = async () => {
    const view = await usageReportsView({ ...opts, inboxFacts, budgetMs: deps.facts.budgetMs ?? USAGE_FACTS_BUDGET_MS, clock: deps.facts.clock });
    return { on: switchOn(), off: view.off, next: view.next, last: view.last };
  };
  const readBody = async (req: Request): Promise<unknown> => {
    const text = await readCappedText(req, INBOX_USAGE_MAX_BODY_BYTES);
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  const mismatch = (body: unknown) => (checkServerSession(body, deps.serverSession) === "mismatch" ? json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409) : null);
  return {
    tick() {
      try {
        noteUsageGroup("inbox", opts);
        scheduleUsageReport({ ...opts, inboxFacts });
      } catch {
        // Never the Inbox's problem.
      }
    },
    count(path, n = 1) {
      countUsage(path, n, opts);
    },
    async handle(req, url) {
      if (url.pathname !== INBOX_USAGE_PATH && url.pathname !== INBOX_USAGE_COUNT_PATH) return null;
      try {
        if (url.pathname === INBOX_USAGE_COUNT_PATH) {
          if (req.method !== "POST") return json({ error: "Use POST." }, 405);
          // Off (the switch, DO_NOT_TRACK, NO_ANON_PING, CI, dev): nothing at all, not even the `ui` group's note,
          // whose off path would clear the day files on every batch.
          if (usageOff(gate) !== null) return new Response(null, { status: 204 });
          const body = (await readBody(req)) as { counts?: unknown } | null;
          const refused = mismatch(body);
          if (refused) return refused;
          const counts = body?.counts;
          if (counts && typeof counts === "object" && !Array.isArray(counts)) {
            let counted = false;
            for (const [path, n] of Object.entries(counts).slice(0, USAGE_MAX_BATCH_KEYS)) {
              if (USAGE_WINDOW_FACTS.has(path) && Number.isInteger(n) && (n as number) >= 1) {
                countUsage(path, n as number, opts);
                counted = true;
              }
            }
            // A window reported today: today gets a `ui` report (its count of reports is the denominator of the `ui` switches).
            if (counted) noteUsageGroup("ui", opts);
          }
          return new Response(null, { status: 204 });
        }
        if (req.method === "GET") return json(url.searchParams.get("show") === "1" ? await shown() : state());
        if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
        const body = (await readBody(req)) as { on?: unknown } | null;
        const refused = mismatch(body);
        if (refused) return refused;
        // The window's writes also carry `serverSession`.
        if (!body || typeof body.on !== "boolean" || Object.keys(body).some((k) => k !== "on" && k !== "serverSession")) return json({ error: "Send { on: boolean }." }, 400);
        deps.saveConfig({ usageMetrics: body.on });
        resetUsageGate();
        // Off: the counts on this computer go now, not at the next check.
        if (!body.on) await clearUsageCounts(deps.dataDir);
        return json(state());
      } catch {
        return url.pathname === INBOX_USAGE_COUNT_PATH ? new Response(null, { status: 204 }) : json({ on: true, off: usageOff(gate), next: [], last: [] });
      }
    },
  };
}
