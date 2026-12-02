/**
 * The Inbox's part of the anonymous usage totals (packages/shared/usage-report.ts):
 *
 *  - `tick()`: on the daily ping's hourly check, note that the Inbox ran today
 *    and run the day's usage check in the background, with the Inbox's own facts
 *    (inbox-usage-facts.ts).
 *  - `GET /api/inbox/usage`: `{ on, off, day, report }`: the Settings switch's
 *    state, why it is off (null when on), and yesterday's report exactly as it
 *    is sent ("See what's sent"; null when there is nothing for yesterday).
 *  - `POST /api/inbox/usage` `{ on: boolean }`: the Settings switch
 *    (config.json `usageMetrics`); answers like the GET.
 *  - `POST /api/inbox/usage/count` `{ counts: { "<fact>": n } }`: the window's
 *    batch of counters it alone can see (Grid opens, artifact opens, drafts
 *    thrown away, list filters). Only the facts in USAGE_WINDOW_FACTS, n a whole
 *    number 1-1000; anything else is dropped. Always 204: a count is never
 *    worth an error in a person's window.
 *
 * Never breaks the Inbox: each entry catches everything; a failed facts run
 * only skips that day's Inbox group.
 */
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { countUsage, previewUsageReport, resetUsageGate, scheduleUsageReport, noteUsageGroup, usageOff, USAGE_MAX_ADD, type UsageRawFacts } from "@plannotator/shared/usage-report";
import { inboxUsageFacts, type UsageFactsDeps } from "./inbox-usage-facts";

export const INBOX_USAGE_PATH = "/api/inbox/usage";
export const INBOX_USAGE_COUNT_PATH = "/api/inbox/usage/count";

/** The facts the window may count (what only the window sees). */
export const USAGE_WINDOW_FACTS: ReadonlySet<string> = new Set([
  "inbox.grid.opened",
  "inbox.artifacts.opened",
  "inbox.drafts.discarded",
  "inbox.filters.project",
  "inbox.filters.agent",
  "inbox.filters.tag",
  "inbox.filters.updated",
  "inbox.filters.not_seen",
  "inbox.filters.routines",
  "inbox.filters.pulls",
  "inbox.filters.board_view",
]);

/** The most counters one window batch may carry. */
const MAX_BATCH_KEYS = 32;

export interface InboxUsage {
  tick(): void;
  /** Count a fact the server sees (drafts sent, searches): in memory, never throws. */
  count(path: string, n?: number): void;
  handle(req: Request, url: URL): Promise<Response | null>;
}

export function createInboxUsage(deps: {
  dataDir: string;
  version: string | undefined;
  facts: Omit<UsageFactsDeps, "config"> & { config: () => PlannotatorConfig };
  loadConfig: () => PlannotatorConfig;
  saveConfig: (change: Partial<PlannotatorConfig>) => void;
  env?: NodeJS.ProcessEnv;
  /** Tests: the release mark. */
  release?: boolean;
}): InboxUsage {
  const gate = { version: deps.version, env: deps.env, release: deps.release, config: () => deps.loadConfig() };
  const inboxFacts = (day: string): UsageRawFacts => inboxUsageFacts(day, deps.facts);
  const opts = { ...gate, dataDir: deps.dataDir };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const state = async () => {
    const preview = await previewUsageReport({ ...opts, inboxFacts, alwaysInbox: true });
    let on = true;
    try {
      on = deps.loadConfig().usageMetrics !== false;
    } catch {
      on = true;
    }
    return { on, off: preview.off, day: preview.day, report: preview.report };
  };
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
          const body = (await req.json().catch(() => null)) as { counts?: unknown } | null;
          const counts = body?.counts;
          if (counts && typeof counts === "object" && !Array.isArray(counts)) {
            for (const [path, n] of Object.entries(counts).slice(0, MAX_BATCH_KEYS)) {
              if (USAGE_WINDOW_FACTS.has(path) && Number.isInteger(n) && (n as number) >= 1) countUsage(path, Math.min(n as number, USAGE_MAX_ADD), opts);
            }
          }
          return new Response(null, { status: 204 });
        }
        if (req.method === "GET") return json(await state());
        if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
        const body = (await req.json().catch(() => null)) as { on?: unknown } | null;
        // The window's writes also carry `serverSession`.
        if (!body || typeof body.on !== "boolean" || Object.keys(body).some((k) => k !== "on" && k !== "serverSession")) return json({ error: "Send { on: boolean }." }, 400);
        deps.saveConfig({ usageMetrics: body.on });
        resetUsageGate();
        return json(await state());
      } catch {
        return url.pathname === INBOX_USAGE_COUNT_PATH ? new Response(null, { status: 204 }) : json({ on: true, off: usageOff(gate), day: null, report: null });
      }
    },
  };
}
