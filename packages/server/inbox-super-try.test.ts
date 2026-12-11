/**
 * The new-thread dialog's "Try it" (`POST /api/inbox/super/try`): filters not saved yet, against GitHub's last day,
 * through the real router and engine with GitHub injected (no Inbox starts, `gh` never runs, GitHub is never reached).
 * What this catches: a try that saves a super thread or writes anything; one that reads only the unread notifications
 * (not the last day) or ignores the repos and kinds picked; filters the server would refuse tried anyway; the saved
 * super thread's own check losing its unread-only read.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxSuperThreads } from "./inbox-super";
import { superThreadsRoute } from "./inbox-super-routes";
import { memoryVault } from "./inbox-secret-vault";

const SESSION = "srv_try_test";
const HOST = "127.0.0.1:4321";
const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

const note = (id: string, repo: string, reason: string, title: string) => ({
  id,
  unread: false,
  reason,
  updated_at: "2026-12-09T11:00:00Z",
  subject: { title, url: `https://api.github.com/repos/${repo}/pulls/${id}`, type: "PullRequest" },
  repository: { full_name: repo },
});

function world(o: { forbidden?: boolean } = {}) {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-super-try-")));
  restore.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  const asked: string[] = [];
  const engine = createInboxSuperThreads({
    dataDir,
    store,
    on: () => true,
    resolveProject: async (p) => store.ensureProject({ name: "app", root: p }),
    githubToken: async () => ({ token: "sandbox-not-a-token", via: "gh" }),
    githubFetch: async (url: string) => {
      asked.push(url);
      // GitHub's answer to a token without the notifications scope: 403, no rate-limit headers.
      if (o.forbidden) return new Response("missing scope", { status: 403 });
      return Response.json([note("1", "acme/harbor", "review_requested", "Fix the retry loop"), note("2", "acme/harbor", "mention", "Pin the base image"), note("3", "acme/fern-api", "review_requested", "Add retries")]);
    },
    githubApiBase: "http://127.0.0.1:9",
    now: () => NOW,
  });
  const send = async (path: string, body: Record<string, unknown>) =>
    (await superThreadsRoute(
      new Request(`http://${HOST}${path}`, { method: "POST", headers: { host: HOST, origin: `http://${HOST}`, "content-type": "application/json" }, body: JSON.stringify({ serverSession: SESSION, ...body }) }),
      path,
      { superThreads: engine, on: () => true, serverSession: SESSION, json: (b, status = 200) => Response.json(b, { status }), readBody: async (r) => (await r.json()) as Record<string, unknown> },
    ))!;
  return { store, engine, asked, send };
}

test("Try it reads every notification of the last day with the picked repos and kinds, and saves nothing", async () => {
  const { store, engine, asked, send } = world();
  const answer = await send("/api/inbox/super/try", { triggers: [{ kind: "github", repos: ["acme/harbor"], reasons: ["review_requested"] }] });
  expect(answer.status).toBe(200);
  const result = (await answer.json()) as { dry_run: boolean; total_fetched: number; matched: number; sample: { title: string }[] };
  expect(result.dry_run).toBe(true);
  expect(result.total_fetched).toBe(3);
  expect(result.matched).toBe(1);
  expect(result.sample.map((s) => s.title)).toEqual(["Fix the retry loop"]);
  const url = new URL(asked[0]!);
  expect(url.searchParams.get("all")).toBe("true");
  expect(url.searchParams.get("since")).toBe(new Date(NOW - 24 * 60 * 60 * 1000).toISOString());
  expect(engine.list()).toEqual([]);
  expect(store.scheduledThreads()).toEqual([]);
});

test("Try it refuses what Start watching would refuse", async () => {
  const { asked, send } = world();
  await expect(send("/api/inbox/super/try", { triggers: [{ kind: "github", repos: ["harbor"] }] })).rejects.toMatchObject({ code: "validation_error", details: { field: "triggers" } });
  expect(asked).toEqual([]);
});

test("a token without the notifications scope (403) reads as signed out, the state whose fix is Sign in, never 'try again'", async () => {
  const { engine, send } = world({ forbidden: true });
  const tried = (await (await send("/api/inbox/super/try", { triggers: [{ kind: "github" }] })).json()) as { github: { state: string; connected: boolean } };
  expect(tried.github).toMatchObject({ state: "signed_out", connected: false });
  const row = await engine.create({ name: "harbor PRs", triggers: [{ kind: "github" }], reach: "every", grouping: "per_item" });
  expect((await engine.pollNow(row.id)).error_code).toBe("forbidden");
  expect(await engine.githubStatus()).toMatchObject({ state: "signed_out", connected: false, via: "gh" });
  expect(await engine.githubStatus(true)).toMatchObject({ state: "signed_out" });
});

// "An agent curates"'s step 2 shows Try it for a Composio app too (NewSuperRows.tsx): unsaved triggers are tried
// against the app's recent trigger events, through the injected Composio fetch (never a real call or key).
test("Try it with a Composio app's triggers reads that app's recent events, matches only the picked ones, and saves nothing", async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-super-try-composio-")));
  restore.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  const vault = memoryVault("keychain");
  let userId = "";
  const engine = createInboxSuperThreads({
    dataDir,
    store,
    on: () => true,
    resolveProject: async (p) => store.ensureProject({ name: "app", root: p }),
    githubToken: async () => null,
    composioVault: vault,
    composioApiBase: "https://composio.test",
    composioFetch: async (url, init) => {
      if (url.includes("/api/v3/connected_accounts") && (init.method ?? "GET") === "GET") {
        userId = new URL(url).searchParams.get("user_ids") ?? userId;
        return Response.json({ items: [{ id: "ca_linear", toolkit: { slug: "linear" }, status: "ACTIVE", created_at: "2026-12-09T10:00:00Z" }] });
      }
      if (url.includes("/api/v3/internal/trigger/logs")) {
        const log = (id: string, slug: string, title: string) => ({ id, trigger_slug: slug, toolkit_slug: "linear", user_id: userId, connected_account_id: "ca_linear", timestamp: "2026-12-09T11:30:00.000Z", payload: { id, title } });
        return Response.json({ data: [log("ev_1", "LINEAR_ISSUE_CREATED_TRIGGER", "Uploads stall on big files"), log("ev_2", "LINEAR_COMMENT_EVENT_TRIGGER", "A comment")] });
      }
      return Response.json({});
    },
    now: () => NOW,
  });
  await engine.saveComposioKey("ak_sandbox_not_a_key_1234");
  const result = await engine.tryTriggers({ triggers: [{ kind: "composio", toolkit: "linear", toolkit_name: "Linear", triggers: ["LINEAR_ISSUE_CREATED_TRIGGER"] }] });
  expect(result.error).toBeNull();
  expect(result.total_fetched).toBe(2);
  expect(result.matched).toBe(1);
  expect(result.sample.map((s) => s.title)).toEqual(["Uploads stall on big files"]);
  expect(engine.list()).toEqual([]);
  expect(store.scheduledThreads()).toEqual([]);
});

test("a saved super thread's check still reads only the unread notifications", async () => {
  const { engine, asked } = world();
  const row = await engine.create({ name: "harbor PRs", triggers: [{ kind: "github" }], reach: "every", grouping: "per_item" });
  await engine.dryRun(row.id);
  const url = new URL(asked[0]!);
  expect(url.searchParams.get("all")).toBe("false");
  expect(url.searchParams.get("since")).toBeNull();
});
