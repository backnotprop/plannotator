/**
 * A scheduled watch's app tools through the Inbox (inbox-super-watch-tools.ts, `plannotator inbox composio <run> …`):
 * only a live check's run, only its own app, only tools that look, on the person's own connection, and the Composio
 * key in no answer. A fake Composio (fake fetch), a fake launcher and a fake clock: no agent, no Inbox, no network.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createComposioKeyStore } from "./inbox-composio-key";
import { memoryVault } from "./inbox-secret-vault";
import { createInboxSuperThreads } from "./inbox-super";
import { renderDefaultCuratePrompt, superFocusNames } from "./inbox-super-curate-prompt";
import { createDayFileSuperLedger, type InboxSuperCurateTicket } from "./inbox-super-ledger";
import { superThreadsRoute } from "./inbox-super-routes";
import { createWatchTools, WATCH_TOOL_RESULT_MAX, watchToolLooks } from "./inbox-super-watch-tools";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const KEY = "ak_sandbox_not_a_real_key_7f3c";
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const TOOLS = [
  { slug: "PAGERDUTY_LIST_INCIDENTS", toolkit: { slug: "pagerduty" }, description: "List incidents.\nMore text.", tags: ["incidents"], input_parameters: { type: "object", properties: {}, required: [] } },
  { slug: "PAGERDUTY_GET_INCIDENT", toolkit: { slug: "pagerduty" }, description: "Get one incident.", tags: [], input_parameters: { required: ["incident_id"] } },
  { slug: "PAGERDUTY_CREATE_INCIDENT", toolkit: { slug: "pagerduty" }, description: "Create an incident.", tags: [], input_parameters: { required: ["title", "service_id"] } },
  { slug: "PAGERDUTY_UPDATE_INCIDENT", toolkit: { slug: "pagerduty" }, description: "Acknowledge or resolve an incident.", tags: [], input_parameters: {} },
  { slug: "PAGERDUTY_GET_ESCALATION_POLICY", toolkit: { slug: "pagerduty" }, description: "Odd one: tagged destructive.", tags: ["destructiveHint"], input_parameters: {} },
  // Another app's tool, as if Composio ignored the filter: never shown, never run.
  { slug: "SLACK_LIST_ALL_CHANNELS", toolkit: { slug: "slack" }, description: "List channels.", tags: [], input_parameters: {} },
];

type Call = { method: string; url: URL; body: Record<string, unknown> | null; key: string | null };

function world(options: { executeData?: unknown; executeStatus?: number; executeError?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "super-watch-tools-"));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const keys = createComposioKeyStore({ dataDir: dir, vault: memoryVault() });
  const calls: Call[] = [];
  const started: string[] = [];
  let on = true;
  const composioFetch = async (raw: string, init: RequestInit): Promise<Response> => {
    const url = new URL(raw);
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method: init.method ?? "GET", url, body, key: new Headers(init.headers).get("x-api-key") });
    if (url.pathname === "/api/v3/connected_accounts") {
      return Response.json({ items: [{ id: "ca_pd_1", toolkit: { slug: "pagerduty" }, status: "ACTIVE" }, { id: "ca_sl_1", toolkit: { slug: "slack" }, status: "ACTIVE" }] });
    }
    if (url.pathname === "/api/v3.1/tools") {
      const only = url.searchParams.get("tool_slugs")?.split(",");
      return Response.json({ items: only ? TOOLS.filter((t) => only.includes(t.slug)) : TOOLS, next_cursor: null });
    }
    if (url.pathname.startsWith("/api/v3.1/tools/execute/")) {
      if (options.executeStatus) return Response.json({ error: { message: options.executeError ?? "bad" }, message: options.executeError ?? "bad" }, { status: options.executeStatus });
      return Response.json({ data: options.executeData ?? { incidents: [{ id: "PINC1", title: "checkout-api 5xx", urgency: "high", status: "triggered" }] }, error: null, successful: true });
    }
    return Response.json({ error: "unexpected" }, { status: 404 });
  };
  const now = () => Date.parse("2026-12-10T09:00:00.000Z");
  const ledger = createDayFileSuperLedger(dir, { now });
  const sup = createInboxSuperThreads({
    dataDir: dir,
    store,
    ledger,
    on: () => on,
    resolveProject: async (p) => store.ensureProject({ name: "harbor", root: p }),
    composioKeyStore: keys,
    composioFetch,
    curateLauncher: {
      startEphemeral: async ({ promptText }) => {
        started.push(promptText);
        return { ok: true, launchId: `lch_${started.length}`, session: `ses_${started.length}`, host: "claude-code", deliveredFirstTurn: true };
      },
      stopEphemeral: () => {},
    },
    watchRunLimitMs: 60 * 60_000,
    now,
  });
  const runOf = (i: number) => /plannotator inbox bring (swr_\w+)/.exec(started[i]!)![1]!;
  const route = (path: string, body: unknown, opts: { on?: boolean; fromDeviceDoor?: boolean } = {}) =>
    superThreadsRoute(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) }), path, {
      superThreads: sup,
      on: () => opts.on ?? on,
      serverSession: "srv",
      json: (b, status = 200) => Response.json(b, { status }),
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      fromDeviceDoor: opts.fromDeviceDoor,
    });
  return { dir, sup, keys, calls, started, runOf, route, ledger, setOn: (v: boolean) => void (on = v) };
}

const pagerduty = {
  name: "checkout-api incidents",
  triggers: [{ kind: "watch", what: "checkout-api on harbor: any new incident.", every_minutes: 10, toolkit: "pagerduty", toolkit_name: "PagerDuty" }],
};

async function watching(options?: Parameters<typeof world>[0]) {
  const w = world(options);
  await w.keys.save(KEY);
  await w.sup.create(pagerduty);
  w.sup.tick();
  await settle();
  w.calls.length = 0;
  return { ...w, run: w.runOf(0) };
}

describe("list", () => {
  test("shows this watch's app's tools that look, with what each needs, then the other connected apps", async () => {
    const w = await watching();
    const { text } = await w.sup.watchComposio({ run: w.run, action: "list" });
    const lines = text.split("\n");
    expect(lines.slice(0, -1).map((line) => line.split(":")[0])).toEqual(["PAGERDUTY_LIST_INCIDENTS", "PAGERDUTY_GET_INCIDENT"]);
    expect(lines.at(-1)).toContain("slack");
    expect(text).toContain("incident_id");
    const tools = w.calls.filter((c) => c.url.pathname === "/api/v3.1/tools");
    expect(tools.map((c) => c.url.searchParams.get("toolkit_slug"))).toEqual(["pagerduty"]);
    // The key went to Composio, and nowhere else.
    expect(w.calls.every((c) => c.key === KEY)).toBe(true);
    expect(text).not.toContain(KEY);
  });

  test("--search narrows it with Composio's own search", async () => {
    const w = await watching();
    await w.sup.watchComposio({ run: w.run, action: "list", search: "incidents" });
    expect(w.calls.find((c) => c.url.pathname === "/api/v3.1/tools")!.url.searchParams.get("query")).toBe("incidents");
  });

  test("--app lists another connected app's tools", async () => {
    const w = await watching();
    const { text } = await w.sup.watchComposio({ run: w.run, action: "list", app: "slack" });
    expect(text.split("\n").map((line) => line.split(":")[0])).toEqual(["SLACK_LIST_ALL_CHANNELS"]);
  });
});

describe("run", () => {
  test("a tool that looks runs on the person's own connection and answers with its result", async () => {
    const w = await watching();
    const { text } = await w.sup.watchComposio({ run: w.run, action: "run", tool: "PAGERDUTY_LIST_INCIDENTS", arguments: { statuses: ["triggered"] } });
    expect(JSON.parse(text)).toEqual({ incidents: [{ id: "PINC1", title: "checkout-api 5xx", urgency: "high", status: "triggered" }] });
    const exec = w.calls.find((c) => c.url.pathname.startsWith("/api/v3.1/tools/execute/"))!;
    expect(exec.url.pathname).toBe("/api/v3.1/tools/execute/PAGERDUTY_LIST_INCIDENTS");
    expect(exec.body).toMatchObject({ connected_account_id: "ca_pd_1", arguments: { statuses: ["triggered"] } });
    // The same Composio user the trigger path uses on this computer.
    expect(exec.body!.user_id).toBe(JSON.parse(readFileSync(join(w.dir, "inbox", "super", "composio-state.json"), "utf8")).user_id);
  });

  test("a tool that changes things is refused, and nothing at all is sent to Composio", async () => {
    const w = await watching();
    for (const tool of ["PAGERDUTY_CREATE_INCIDENT", "PAGERDUTY_UPDATE_INCIDENT", "PAGERDUTY_SNOOZE_INCIDENT", "PAGERDUTY_LIST_AND_DELETE_NOTES"]) {
      await expect(w.sup.watchComposio({ run: w.run, action: "run", tool, arguments: {} })).rejects.toThrow(`A watch only looks. ${tool} changes things, so it was not run.`);
    }
    expect(w.calls).toEqual([]);
  });

  test("a read-looking tool Composio tags destructive, or one no app lists, is never run", async () => {
    const w = await watching();
    await expect(w.sup.watchComposio({ run: w.run, action: "run", tool: "PAGERDUTY_GET_ESCALATION_POLICY" })).rejects.toThrow(/only looks/);
    await expect(w.sup.watchComposio({ run: w.run, action: "run", tool: "PAGERDUTY_GET_SERVICE" })).rejects.toThrow(/not one of PagerDuty's tools/);
    await expect(w.sup.watchComposio({ run: w.run, action: "run", tool: "SLACK_SEND_MESSAGE" })).rejects.toThrow(/only looks/);
    expect(w.calls.some((c) => c.url.pathname.includes("/execute/"))).toBe(false);
  });

  test("another connected app's tool that looks runs on that app's own connection", async () => {
    const w = await watching();
    await w.sup.watchComposio({ run: w.run, action: "run", tool: "SLACK_LIST_ALL_CHANNELS" });
    const exec = w.calls.find((c) => c.url.pathname.startsWith("/api/v3.1/tools/execute/"))!;
    expect(exec.url.pathname).toBe("/api/v3.1/tools/execute/SLACK_LIST_ALL_CHANNELS");
    expect(exec.body).toMatchObject({ connected_account_id: "ca_sl_1" });
  });

  test("a long result is cut, and says so", async () => {
    const w = await watching({ executeData: { log: "x".repeat(WATCH_TOOL_RESULT_MAX + 500) } });
    const answer = await w.sup.watchComposio({ run: w.run, action: "run", tool: "PAGERDUTY_LIST_INCIDENTS" });
    expect(answer.text.length).toBeLessThan(WATCH_TOOL_RESULT_MAX + 200);
    expect(answer.text).toContain("[Cut: the result was");
  });
});

describe("only an agent working for a super thread now", () => {
  test("an ended run, a run that never was and an event no reader has are refused before Composio", async () => {
    const w = await watching();
    const ended = w.run;
    w.sup.applyVerdict({ action: "quiet", event_id: ended, why: "done" });
    await expect(w.sup.watchComposio({ run: ended, action: "list" })).rejects.toThrow(/has ended/);
    await expect(w.sup.watchComposio({ run: "swr_01JZZZZZZZZZZZZZZZZZZZZZZZ", action: "list" })).rejects.toThrow(/has ended/);
    await expect(w.sup.watchComposio({ run: "sev_01JZZZZZZZZZZZZZZZZZZZZZZZ", action: "run", tool: "PAGERDUTY_LIST_INCIDENTS" })).rejects.toThrow(/has ended/);
    expect(w.calls).toEqual([]);
  });

  test("a watch with no app lists the connected apps, and runs their tools", async () => {
    const w = await watching();
    await w.sup.create({ name: "Nightly job", triggers: [{ kind: "watch", what: "The nightly job's log on this computer.", every_minutes: 60 }] });
    w.sup.tick();
    await settle();
    const local = w.runOf(w.started.length - 1);
    const { text } = await w.sup.watchComposio({ run: local, action: "list" });
    expect(text).toContain("plannotator inbox composio <run> list --app pagerduty");
    expect(text).toContain("plannotator inbox composio <run> list --app slack");
    await w.sup.watchComposio({ run: local, action: "run", tool: "PAGERDUTY_LIST_INCIDENTS" });
    expect(w.calls.some((c) => c.url.pathname === "/api/v3.1/tools/execute/PAGERDUTY_LIST_INCIDENTS")).toBe(true);
    // An app that is not connected is refused as that, not as a tool that changes things.
    await expect(w.sup.watchComposio({ run: local, action: "run", tool: "GMAIL_LIST_MESSAGES" })).rejects.toThrow("GMAIL_LIST_MESSAGES's app is not connected in the Inbox.");
  });

  test("with no app, --search over many apps lists the ones that answer and names the ones that failed or were not reached in time", async () => {
    const apps = Array.from({ length: 30 }, (_, i) => `app${i}`);
    let busy = 0;
    let most = 0;
    const tools = createWatchTools({
      working: () => ({ id: "sch_x", name: "x", triggers: [{ kind: "watch", what: "x", every_minutes: 10 }] }) as never,
      connectedApps: async () => ({ ok: true, toolkits: apps }),
      listTools: async (toolkit) => {
        busy += 1;
        most = Math.max(most, busy);
        try {
          if (toolkit === "app3") return { ok: false, error: "boom" };
          // app29 never answers within the list's budget.
          await new Promise((r) => setTimeout(r, toolkit === "app29" ? 1_000 : 5));
          return { ok: true, data: [{ slug: `${toolkit.toUpperCase()}_LIST_THINGS`, description: "List.", tags: [], required: [] }] };
        } finally {
          busy -= 1;
        }
      },
      executeTool: async () => ({ ok: false }),
      accountFor: async () => ({ ok: true, id: null }),
      apiKey: async () => null,
      listBudgetMs: 200,
    });
    const { text } = await tools.list({ run: "swr_x", search: "things" });
    expect(text).toContain("APP0_LIST_THINGS");
    expect(text).toContain("APP28_LIST_THINGS");
    expect(text).not.toContain("APP3_LIST_THINGS");
    expect(text).toMatch(/Could not list the tools of App3/i);
    expect(text).toContain("Not reached in time: app29.");
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
  });

  test("the agent reading a curated event looks in the thread's apps and any other connected app, until its verdict", async () => {
    const w = world();
    await w.keys.save(KEY);
    const row = await w.sup.create({
      name: "harbor PRs",
      triggers: [{ kind: "github", repos: ["acme/harbor"] }],
      reach: "needs_me",
      reader: { kind: "new" },
      prompt: "Anything that breaks checkout.",
      apps: [{ toolkit: "slack", toolkit_name: "Slack" }],
    });
    const event = "sev_01JABCDEFGHJKMNPQRSTVWXYZ0";
    const at = Date.parse("2026-12-10T09:00:00.000Z");
    const ticket: InboxSuperCurateTicket = {
      id: event,
      super_thread_id: row.id,
      event: { source: "github", external_key: "acme/harbor#7", title: "Checkout fails", body: "500 on pay", occurred_at: "2026-12-10T08:59:00.000Z" } as InboxSuperCurateTicket["event"],
      count: 1,
      curator_kind: "launch",
      dispatched_at_ms: at,
      dispatched_at: new Date(at).toISOString(),
    };
    w.ledger.setInFlightCurate(row.id, [ticket]);
    // Its words name the thread's apps and the command.
    const words = renderDefaultCuratePrompt({ superName: row.name, bringMe: row.prompt, focus: superFocusNames(row), events: [{ id: event, event: ticket.event, count: 1 }] });
    expect(words).toContain("GitHub and Slack");
    expect(words).toContain("plannotator inbox composio <event> list");
    const { text } = await w.sup.watchComposio({ run: event, action: "list" });
    expect(text.split("\n")[0]!.split(":")[0]).toBe("SLACK_LIST_ALL_CHANNELS");
    expect(text).toContain("pagerduty");
    await w.sup.watchComposio({ run: event, action: "run", tool: "PAGERDUTY_LIST_INCIDENTS" });
    expect(w.calls.some((c) => c.url.pathname === "/api/v3.1/tools/execute/PAGERDUTY_LIST_INCIDENTS")).toBe(true);
    w.ledger.setInFlightCurate(row.id, []);
    await expect(w.sup.watchComposio({ run: event, action: "list" })).rejects.toThrow(/has ended/);
  });
});

describe("the apps a super thread is focused on", () => {
  test("saved with it, cleared with none, and an old record of one app still lists its own", async () => {
    const w = world();
    await w.keys.save(KEY);
    const row = await w.sup.create({ ...pagerduty, apps: [{ toolkit: "slack", toolkit_name: "Slack" }, { toolkit: "slack" }] });
    expect(row.apps).toEqual([{ toolkit: "slack", toolkit_name: "Slack" }]);
    w.sup.tick();
    await settle();
    // The watch's agent is told both, and lists both apps' tools first.
    expect(w.started[0]).toContain("PagerDuty and Slack");
    const { text } = await w.sup.watchComposio({ run: w.runOf(0), action: "list" });
    expect(text.split("\n").map((line) => line.split(":")[0])).toEqual(["PAGERDUTY_LIST_INCIDENTS", "PAGERDUTY_GET_INCIDENT", "SLACK_LIST_ALL_CHANNELS"]);
    expect((await w.sup.update(row.id, { apps: [] })).apps).toBeUndefined();
    await expect(w.sup.create({ ...pagerduty, apps: [{ toolkit: "Not An App!" }] })).rejects.toThrow(/apps/);
  });
});

describe("the key never shows", () => {
  test("not in a result that echoes it, nor in Composio's error", async () => {
    const echo = await watching({ executeData: { note: `token ${KEY} used` } });
    const answer = await echo.sup.watchComposio({ run: echo.run, action: "run", tool: "PAGERDUTY_LIST_INCIDENTS" });
    expect(answer.text).not.toContain(KEY);
    const failing = await watching({ executeStatus: 400, executeError: `bad key ${KEY}` });
    const error = await failing.sup.watchComposio({ run: failing.run, action: "run", tool: "PAGERDUTY_LIST_INCIDENTS" }).catch((e: Error) => e);
    expect(String((error as Error).message)).not.toContain(KEY);
  });
});

describe("the route", () => {
  test("answers a local agent; off, it is the feature's 404; never from the phone's door", async () => {
    const w = await watching();
    const path = "/api/inbox/super/watch/composio";
    const off = await w.route(path, { run: w.run, action: "list" }, { on: false });
    expect(off!.status).toBe(404);
    expect(((await off!.json()) as { code: string }).code).toBe("super_threads_off");
    expect((await w.route(path, { run: w.run, action: "list" }, { fromDeviceDoor: true }))!.status).toBe(404);
    expect(w.calls).toEqual([]);
    const ok = await w.route(path, { run: w.run, action: "list" });
    expect(ok!.status).toBe(200);
    expect(((await ok!.json()) as { text: string }).text).toContain("PAGERDUTY_LIST_INCIDENTS");
  });
});

describe("watchToolLooks", () => {
  test("reading words without changing ones; tags only narrow", () => {
    expect(watchToolLooks("PAGERDUTY_LIST_INCIDENTS", "pagerduty")).toBe(true);
    expect(watchToolLooks("PAGERDUTY_FIND_USER_BY_EMAIL", "pagerduty")).toBe(true);
    expect(watchToolLooks("PAGERDUTY_ACKNOWLEDGE_INCIDENT", "pagerduty")).toBe(false);
    expect(watchToolLooks("SLACK_CHAT_POST_MESSAGE", "slack")).toBe(false);
    expect(watchToolLooks("PAGERDUTY_INCIDENTS", "pagerduty")).toBe(false);
    expect(watchToolLooks("PAGERDUTY_GET_INCIDENT", "pagerduty", ["destructiveHint"])).toBe(false);
    expect(watchToolLooks("PAGERDUTY_CREATE_INCIDENT", "pagerduty", ["readOnlyHint"])).toBe(false);
  });

  // [slug, toolkit]: the app is the slug's first word unless named.
  const app = (slug: string, toolkit?: string) => toolkit ?? slug.split("_")[0]!.toLowerCase();
  const looks: Array<[string, string?]> = [
    ["GITHUB_GET_A_WORKFLOW_RUN"], ["GITHUB_LIST_JOBS_FOR_A_WORKFLOW_RUN"], ["GITHUB_GET_A_CHECK_RUN"], ["X_GET_RUN_LOGS"],
    ["GITLAB_GET_MERGE_REQUEST"], ["GITLAB_LIST_MERGE_REQUESTS"], ["PAGERDUTY_GET_SCHEDULE"], ["PAGERDUTY_LIST_SCHEDULE_OVERRIDES"],
    ["X_GET_CALL"], ["WORDPRESS_GET_POST"], ["REDDIT_RETRIEVE_POST_COMMENTS"], ["STRIPE_RETRIEVE_TRANSFER"], ["JIRA_GET_ISSUE_LINK"],
    ["X_GET_SYNC_STATUS"], ["X_GET_IMPORT_STATUS"], ["X_LIST_BULK_JOBS"], ["X_LIST_LEAVE_REQUESTS"], ["X_DOWNLOAD_REPORT"],
    ["X_COUNT_ISSUES"], ["PAGERDUTY_LIST_INCIDENTS"], ["LIST_ASSIGNED_ISSUES", "linear"], ["LIST_SENT_MESSAGES", "gmail"],
    ["X_LIST_ISSUES_AND_PULL_REQUESTS"],
    // An app slug with `_` or `-`: its own words are not the action.
    ["SEND_GRID_LIST_CONTACTS", "send_grid"], ["SEND_GRID_LIST_CONTACTS", "send-grid"], ["SENDGRID_LIST_CONTACTS", "send_grid"],
  ];
  const changes: Array<[string, string?]> = [
    ["PAGERDUTY_UPDATE_INCIDENT"], ["PAGERDUTY_CREATE_INCIDENT_NOTE"], ["PAGERDUTY_ACKNOWLEDGE_INCIDENT"], ["PAGERDUTY_RESOLVE_INCIDENT"],
    ["PAGERDUTY_SNOOZE_INCIDENT"], ["PAGERDUTY_MERGE_INCIDENTS"], ["PAGERDUTY_ESCALATE_INCIDENT"], ["PAGERDUTY_REASSIGN_INCIDENT"],
    ["PAGERDUTY_CREATE_SCHEDULE_OVERRIDE"], ["PAGERDUTY_DELETE_SCHEDULE_OVERRIDE"],
    // Compound actions.
    ["X_GET_OR_CREATE_USER"], ["X_FETCH_AND_MERGE"], ["X_SEARCH_AND_REPLACE"], ["X_FIND_AND_DESTROY"], ["X_FETCH_AND_LOCK"],
    ["X_GET_NEXT_AND_CLAIM"], ["X_LIST_AND_DISMISS_ALERTS"], ["X_GET_AND_RUN_QUERY"],
    // Raw runners: they run whatever they are given.
    ["GOOGLEBIGQUERY_QUERY"], ["LINEAR_RUN_QUERY_OR_MUTATION"], ["X_EXECUTE_SQL"], ["X_GRAPHQL_QUERY"], ["X_QUERY_LOGS"], ["X_GET_GRAPHQL_MUTATION"],
    ["X_SEND_MESSAGE"], ["X_DELETE_ISSUE"], ["X_RUN_WORKFLOW"], ["X_MERGE_PULL_REQUEST"], ["X_POST_COMMENT"], ["X_EXPORT_REPORT"],
    // The app's own words stripped, the action is what is left.
    ["SEND_GRID_DELETE_CONTACT", "send-grid"], ["SEND_GRID_LIST_CONTACTS", "slack"],
  ];
  const withApp = (rows: Array<[string, string?]>): Array<[string, string]> => rows.map(([slug, toolkit]) => [slug, app(slug, toolkit)]);
  test.each(withApp(looks))("looks: %s (%s)", (slug, toolkit) => {
    expect(watchToolLooks(slug, toolkit)).toBe(true);
    // Tags only make it stricter.
    expect(watchToolLooks(slug, toolkit, ["destructiveHint"])).toBe(false);
  });
  test.each(withApp(changes))("refused: %s (%s)", (slug, toolkit) => {
    expect(watchToolLooks(slug, toolkit)).toBe(false);
    expect(watchToolLooks(slug, toolkit, ["readOnlyHint"])).toBe(false);
  });
});

describe("the key across the cut", () => {
  test("a key that sits across the 30,000-character cut leaves no part of itself", async () => {
    // `{"log":"` is 8 characters: the key starts 10 characters before the cut.
    const log = `${"x".repeat(WATCH_TOOL_RESULT_MAX - 18)}${KEY}${"y".repeat(500)}`;
    const w = await watching({ executeData: { log } });
    const answer = await w.sup.watchComposio({ run: w.run, action: "run", tool: "PAGERDUTY_LIST_INCIDENTS" });
    expect(answer.text).toContain("[Cut: the result was");
    expect(answer.text).not.toContain(KEY.slice(0, 10));
  });
});
