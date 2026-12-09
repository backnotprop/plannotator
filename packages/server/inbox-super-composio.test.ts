import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { inboxPushSummary } from "./inbox-relay-push";
import { createComposioKeyStore, COMPOSIO_KEY_FILE } from "./inbox-composio-key";
import { startInboxServer } from "./inbox";
import {
  createComposioClient,
  filterComposioEvents,
  normalizeComposioEvent,
  parseComposioTriggerLogs,
  safeCallbackUrl,
  safeExternalUrl,
  type ComposioFetch,
  type ComposioRawTriggerLog,
} from "./inbox-super-composio";
import { createInboxSuperThreads } from "./inbox-super";
import { superThreadsRoute } from "./inbox-super-routes";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

function makeTempDir(prefix = "plannotator-super-composio-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()!();
    } catch {
      // ignore cleanup failures
    }
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("Composio API key storage and HTTPS guard", () => {
  test("stores key with 0600 permissions, masks state, supports env fallback, and enforces HTTPS off localhost", async () => {
    const dir = makeTempDir();
    const env: Record<string, string | undefined> = { COMPOSIO_API_KEY: "env_composio_secret_1234" };
    const ks = createComposioKeyStore({ dataDir: dir, env });

    expect(ks.state()).toEqual({ source: "env", last4: null });
    expect(ks.apiKey()).toBe("env_composio_secret_1234");

    // Rejects malformed keys.
    expect(() => ks.save("short")).toThrow(/Composio API key/);
    expect(() => ks.save("has spaces in key")).toThrow(/Composio API key/);

    // Saves cleanly with 0600 and takes precedence over env.
    const savedState = ks.save("ak_live_composio_9876");
    expect(savedState).toEqual({ source: "saved", last4: "9876" });
    expect(ks.apiKey()).toBe("ak_live_composio_9876");
    if (process.platform !== "win32") {
      expect(statSync(join(dir, COMPOSIO_KEY_FILE)).mode & 0o777).toBe(0o600);
    }

    // Clearing restores env fallback.
    expect(ks.save(null)).toEqual({ source: "env", last4: null });
    expect(existsSync(join(dir, COMPOSIO_KEY_FILE))).toBe(false);

    // Off-localhost HTTP without x-forwarded-proto: https is refused with 403 https_required.
    const store = InboxStore.open(dir);
    const sup = createInboxSuperThreads({
      dataDir: dir,
      store,
      on: () => true,
      resolveProject: async () => store.ensureProject({ name: "p", root: dir }),
      composioEnv: {},
      composioFetch: async () => jsonResponse({ items: [] }),
    });
    cleanups.push(() => sup.stop());

    const json = (body: unknown, status = 200) => jsonResponse(body, status);
    const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
    const nonHttpsReq = new Request("http://example.ts.net/api/inbox/super/sources/composio/key", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "example.ts.net",
        Origin: "http://example.ts.net",
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({ serverSession: "sess_1", key: "ak_live_composio_4321" }),
    });
    const blocked = await superThreadsRoute(nonHttpsReq, "/api/inbox/super/sources/composio/key", {
      superThreads: sup,
      on: () => true,
      serverSession: "sess_1",
      json,
      readBody,
      via: "tailnet",
    });
    expect(blocked?.status).toBe(403);
    expect(((await blocked!.json()) as { code?: string }).code).toBe("https_required");

    // Same request with x-forwarded-proto: https succeeds.
    const httpsReq = new Request("https://example.ts.net/api/inbox/super/sources/composio/key", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "example.ts.net",
        Origin: "https://example.ts.net",
        "Sec-Fetch-Site": "same-origin",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ serverSession: "sess_1", key: "ak_live_composio_4321" }),
    });
    const allowed = await superThreadsRoute(httpsReq, "/api/inbox/super/sources/composio/key", {
      superThreads: sup,
      on: () => true,
      serverSession: "sess_1",
      json,
      readBody,
      via: "tailnet",
    });
    expect(allowed?.status).toBe(200);
    const body = (await allowed!.json()) as { key: { source: string; last4: string } };
    expect(body.key).toEqual({ source: "saved", last4: "4321" });
    expect(JSON.stringify(body)).not.toContain("ak_live_composio_4321");
  });
});

describe("Composio HTTPS client safety, catalog, and Connect Link", () => {
  test("uses redirect: manual, maps 401/402/429/3xx cleanly, filters trigger-capable toolkits, and auto-creates managed auth config", async () => {
    const dir = makeTempDir();
    let mode: "ok" | "redirect" | "401" | "402" | "429" = "ok";
    const calls: Array<{ method: string; url: string; redirect?: RequestRedirect; key?: string | null; body?: unknown }> = [];

    const fakeFetch: ComposioFetch = async (url, init) => {
      const headers = new Headers(init.headers);
      calls.push({
        method: init.method ?? "GET",
        url,
        redirect: init.redirect,
        key: headers.get("x-api-key"),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (mode === "redirect") return new Response("", { status: 302, headers: { Location: "https://evil.example" } });
      if (mode === "401") return jsonResponse({ message: "Invalid API key" }, 401);
      if (mode === "402") return jsonResponse({ message: "Plan limit exceeded" }, 402);
      if (mode === "429") return jsonResponse({ message: "Too many requests" }, 429, { "Retry-After": "95" });

      if (url.includes("/api/v3/connected_accounts/link")) {
        return jsonResponse({
          redirect_url: "https://connect.composio.dev/link/lk_123",
          connected_account_id: "ca_stripe_1",
          expires_at: "2026-12-09T05:00:00Z",
        });
      }
      if (url.includes("/api/v3/connected_accounts")) {
        return jsonResponse({
          items: [{ id: "ca_slack_1", toolkit: { slug: "slack" }, status: "ACTIVE", created_at: "2026-12-08T10:00:00Z" }],
        });
      }
      if (url.includes("/api/v3/toolkits")) {
        return jsonResponse({
          items: [
            { slug: "stripe", name: "Stripe", meta: { triggers_count: 14, logo: "https://cdn.composio.dev/stripe.png", description: "Payments" } },
            { slug: "slack", name: "Slack", meta: { triggers_count: 8, logo: "javascript:alert(1)", description: "Team chat" } },
            { slug: "no_triggers_app", name: "Actions Only", meta: { triggers_count: 0 } },
          ],
        });
      }
      if (url.includes("/api/v3.1/triggers_types")) {
        return jsonResponse({
          items: [
            { slug: "STRIPE_PAYMENT_SUCCEEDED", name: "Payment Succeeded", description: "Fires on paid invoice", config: { type: "object" } },
          ],
        });
      }
      if (url.includes("/api/v3.1/auth_configs") && init.method === "GET") {
        return jsonResponse({ items: [] });
      }
      if (url.includes("/api/v3.1/auth_configs") && init.method === "POST") {
        return jsonResponse({ auth_config: { id: "ac_managed_stripe" } });
      }
      return jsonResponse({});
    };

    const client = createComposioClient({
      dataDir: dir,
      apiKey: () => "ak_test_composio_key",
      fetchImpl: fakeFetch,
      apiBase: "https://composio.test",
    });

    // Catalog: filters out 0-trigger apps, sorts polished apps first, marks connected, drops javascript: logos.
    const toolkitsRes = await client.listToolkits();
    expect(toolkitsRes.ok).toBe(true);
    expect(toolkitsRes.data?.map((t) => t.slug)).toEqual(["slack", "stripe"]);
    expect(toolkitsRes.data?.[0]?.polished).toBe(true);
    expect(toolkitsRes.data?.[0]?.connected).toBe(true);
    expect(toolkitsRes.data?.[0]?.logo).toBeUndefined();
    expect(toolkitsRes.data?.[1]?.polished).toBe(false);
    expect(toolkitsRes.data?.[1]?.connected).toBe(false);
    expect(toolkitsRes.data?.[1]?.logo).toBe("https://cdn.composio.dev/stripe.png");
    expect(calls.every((c) => c.redirect === "manual" && c.key === "ak_test_composio_key")).toBe(true);

    // Trigger types for arbitrary toolkit (Stripe).
    const triggersRes = await client.listTriggerTypes("stripe");
    expect(triggersRes.ok).toBe(true);
    expect(triggersRes.data?.[0]?.slug).toBe("STRIPE_PAYMENT_SUCCEEDED");

    // Connect Link auto-creates managed auth config when none exists.
    const linkRes = await client.createConnectLink("stripe", "http://localhost:59812/#super");
    expect(linkRes.ok).toBe(true);
    expect(linkRes.data?.url).toBe("https://connect.composio.dev/link/lk_123");
    expect(linkRes.data?.connected_account_id).toBe("ca_stripe_1");
    expect(calls.some((c) => c.method === "POST" && c.url.includes("/api/v3.1/auth_configs"))).toBe(true);
    const linkCall = calls.find((c) => c.url.includes("/api/v3/connected_accounts/link"));
    expect((linkCall?.body as { auth_config_id?: string; callback_url?: string }).auth_config_id).toBe("ac_managed_stripe");
    expect((linkCall?.body as { callback_url?: string }).callback_url).toBe("http://localhost:59812/#super");

    // Error mapping: redirect, 401, 402, 429.
    mode = "redirect";
    expect((await client.listConnectedAccounts()).errorCode).toBe("redirect");
    mode = "401";
    const res401 = await client.listConnectedAccounts();
    expect(res401.errorCode).toBe("key_rejected");
    expect(res401.unauthorized).toBe(true);
    mode = "402";
    const res402 = await client.fetchTriggerLogs({});
    expect(res402.errorCode).toBe("quota_exceeded");
    expect(res402.quotaExceeded).toBe(true);
    mode = "429";
    const res429 = await client.fetchTriggerLogs({});
    expect(res429.errorCode).toBe("rate_limited");
    expect(res429.retryAfterSeconds).toBe(95);

    // URL validators reject unsafe schemes.
    expect(safeExternalUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeExternalUrl("http://insecure.example.com")).toBeUndefined();
    expect(safeExternalUrl("https://dashboard.stripe.com/payments/pi_123")).toBe("https://dashboard.stripe.com/payments/pi_123");
    expect(safeCallbackUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeCallbackUrl("http://evil.example/cb")).toBeUndefined();
    expect(safeCallbackUrl("http://127.0.0.1:4200/cb")).toBe("http://127.0.0.1:4200/cb");
  });
});

describe("Composio event normalizers (Generic Any-App + Slack, Linear, Gmail, Jira)", () => {
  test("generic normalizer safely handles arbitrary apps, escapes hostile markdown, and drops unsafe URLs", () => {
    const raw: ComposioRawTriggerLog = {
      id: "log_stripe_1",
      trigger_slug: "STRIPE_PAYMENT_SUCCEEDED",
      toolkit_slug: "stripe",
      timestamp: "2026-12-08T18:00:00.000Z",
      payload: {
        id: "pi_999",
        title: "Invoice paid ![track](https://evil.test/px.png) [click](https://phish.test)",
        description: "Customer paid **$499** <script>alert(1)</script>",
        customer_email: "buyer@acme.co",
        url: "javascript:alert(1)",
      },
    };
    const ev = normalizeComposioEvent(raw, "Stripe");
    expect(ev.source).toBe("composio");
    expect(ev.toolkit).toBe("stripe");
    expect(ev.toolkit_name).toBe("Stripe");
    expect(ev.external_key).toBe("composio:stripe:pi_999");
    expect(ev.url).toBeUndefined();
    expect(ev.body).not.toContain("![track](");
    expect(ev.body).not.toContain("<script>");
    expect(ev.body).toContain("\\!\\[track\\]");
    expect(ev.body).toContain("**Stripe** · Payment succeeded");
  });

  test("polished normalizers and client-side filters work for Slack, Linear, Gmail, and Jira", () => {
    const logs = parseComposioTriggerLogs({
      data: [
        // Slack: unrelated channel chatter (filtered out by mentions_only), mention in #eng (passes), DM (passes)
        {
          id: "sl_1",
          trigger_slug: "SLACK_CHANNEL_MESSAGE_RECEIVED",
          toolkit_slug: "slack",
          timestamp: "2026-12-08T18:01:00Z",
          payload: { channel: "C_GEN", channel_name: "general", user_name: "Alice", text: "Good morning", ts: "1700.01" },
        },
        {
          id: "sl_2",
          trigger_slug: "SLACK_CHANNEL_MESSAGE_RECEIVED",
          toolkit_slug: "slack",
          timestamp: "2026-12-08T18:02:00Z",
          payload: {
            channel: "C_ENG",
            channel_name: "eng",
            user_name: "Bob",
            text: "Hey <@U_ME> can you check PR #4773?",
            ts: "1700.02",
            thread_ts: "1700.00",
            permalink: "https://acme.slack.com/archives/C_ENG/p170002",
          },
        },
        {
          id: "sl_3",
          trigger_slug: "SLACK_DIRECT_MESSAGE_RECEIVED",
          toolkit_slug: "slack",
          timestamp: "2026-12-08T18:03:00Z",
          payload: { channel: "D_1", channel_type: "im", user_name: "Cara", text: "Quick question", ts: "1700.03" },
        },
        // Linear: ENG assigned to Alice vs OPS assigned to Bob
        {
          id: "ln_1",
          trigger_slug: "LINEAR_ISSUE_UPDATED_TRIGGER",
          toolkit_slug: "linear",
          timestamp: "2026-12-08T18:04:00Z",
          payload: {
            identifier: "ENG-142",
            title: "Fix pacer flush",
            state: { name: "In Progress" },
            assignee: { displayName: "Alice", email: "alice@acme.co" },
            team: { key: "ENG" },
            url: "https://linear.app/acme/issue/ENG-142",
          },
        },
        {
          id: "ln_2",
          trigger_slug: "LINEAR_ISSUE_UPDATED_TRIGGER",
          toolkit_slug: "linear",
          timestamp: "2026-12-08T18:05:00Z",
          payload: {
            identifier: "OPS-9",
            title: "Rotate certs",
            assignee: { displayName: "Bob" },
            team: { key: "OPS" },
          },
        },
        // Gmail: automated no-reply promo vs real human message
        {
          id: "gm_1",
          trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE",
          toolkit_slug: "gmail",
          timestamp: "2026-12-08T18:06:00Z",
          payload: {
            sender: "no-reply@promo.shop",
            subject: "50% off!",
            snippet: "Click now",
            threadId: "thr_promo",
            labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
          },
        },
        {
          id: "gm_2",
          trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE",
          toolkit_slug: "gmail",
          timestamp: "2026-12-08T18:07:00Z",
          payload: {
            sender: "Dana <dana@partner.io>",
            subject: "Partnership next steps",
            snippet: "Ready to review the draft tomorrow?",
            threadId: "thr_partner",
            messageId: "msg_partner_1",
            labelIds: ["INBOX"],
          },
        },
        // Jira: PLAT assigned to Alice vs MKT assigned to Bob
        {
          id: "jr_1",
          trigger_slug: "JIRA_ISSUE_UPDATED",
          toolkit_slug: "jira",
          timestamp: "2026-12-08T18:08:00Z",
          payload: {
            issue: {
              key: "PLAT-88",
              fields: {
                summary: "Upgrade gateway TLS",
                status: { name: "In Review" },
                assignee: { displayName: "Alice" },
                project: { key: "PLAT" },
              },
            },
            browseUrl: "https://acme.atlassian.net/browse/PLAT-88",
          },
        },
      ],
    }).items;

    const slackEvents = filterComposioEvents(logs, {
      kind: "composio",
      toolkit: "slack",
      triggers: ["SLACK_CHANNEL_MESSAGE_RECEIVED", "SLACK_DIRECT_MESSAGE_RECEIVED"],
      filters: { mentions_only: true, user_id: "U_ME" },
    });
    expect(slackEvents).toHaveLength(2);
    expect(slackEvents[0]?.external_key).toBe("composio:slack:C_ENG:1700.00");
    expect(slackEvents[0]?.source).toBe("slack");
    expect(slackEvents[0]?.url).toBe("https://acme.slack.com/archives/C_ENG/p170002");
    expect(slackEvents[1]?.title).toContain("DM from Cara");

    const linearEvents = filterComposioEvents(logs, {
      kind: "composio",
      toolkit: "linear",
      triggers: ["LINEAR_ISSUE_UPDATED_TRIGGER"],
      filters: { assigned_to: "alice@acme.co", teams: ["ENG"] },
    });
    expect(linearEvents).toHaveLength(1);
    expect(linearEvents[0]?.external_key).toBe("composio:linear:ENG-142");
    expect(linearEvents[0]?.source).toBe("linear");

    const gmailEvents = filterComposioEvents(logs, {
      kind: "composio",
      toolkit: "gmail",
      triggers: ["GMAIL_NEW_GMAIL_MESSAGE"],
      filters: { from_people_only: true },
    });
    expect(gmailEvents).toHaveLength(1);
    expect(gmailEvents[0]?.external_key).toBe("composio:gmail:thr_partner");
    expect(gmailEvents[0]?.source).toBe("gmail");
    expect(gmailEvents[0]?.url).toBe("https://mail.google.com/mail/u/0/#inbox/thr_partner");

    const jiraEvents = filterComposioEvents(logs, {
      kind: "composio",
      toolkit: "jira",
      triggers: ["JIRA_ISSUE_UPDATED"],
      filters: { assigned_to: "alice", teams: ["PLAT"] },
    });
    expect(jiraEvents).toHaveLength(1);
    expect(jiraEvents[0]?.external_key).toBe("composio:jira:PLAT-88");
    expect(jiraEvents[0]?.source).toBe("jira");
  });
});

describe("Super Threads Composio server integration (Any App + Shared Poll + Dry Run + Cleanup)", () => {
  test("drives full key -> catalog -> connect -> create -> single shared poll fan-out -> dry_run -> delete cleanup over HTTP", async () => {
    const dir = makeTempDir();
    let nowMs = Date.parse("2026-12-08T20:00:00.000Z");
    let logFetchCount = 0;
    const upsertedTriggers: string[] = [];
    const deletedTriggerIds: string[] = [];
    let connectedToolkits = new Set<string>(["slack"]);
    let logsBatch: unknown[] = [
      {
        id: "ev_stripe_1",
        trigger_slug: "STRIPE_PAYMENT_SUCCEEDED",
        toolkit_slug: "stripe",
        timestamp: "2026-12-08T19:59:00.000Z",
        payload: {
          id: "pi_1001",
          title: "Payment $299 from Acme",
          url: "https://dashboard.stripe.com/payments/pi_1001",
        },
      },
      {
        id: "ev_slack_1",
        trigger_slug: "SLACK_CHANNEL_MESSAGE_RECEIVED",
        toolkit_slug: "slack",
        timestamp: "2026-12-08T19:59:30.000Z",
        payload: {
          channel: "C_OPS",
          channel_name: "ops",
          user_name: "Maya",
          text: "<@U_ME> deploy is live!",
          ts: "1701.10",
          permalink: "https://acme.slack.com/archives/C_OPS/p170110",
        },
      },
      {
        id: "ev_slack_noise",
        trigger_slug: "SLACK_CHANNEL_MESSAGE_RECEIVED",
        toolkit_slug: "slack",
        timestamp: "2026-12-08T19:59:45.000Z",
        payload: {
          channel: "C_OPS",
          channel_name: "ops",
          user_name: "Bot",
          text: "No mention here",
          ts: "1701.11",
        },
      },
    ];

    const fakeComposioFetch: ComposioFetch = async (url, init) => {
      if (url.includes("/api/v3/connected_accounts/link")) {
        connectedToolkits.add("stripe");
        return jsonResponse({
          redirect_url: "https://connect.composio.dev/link/stripe_session",
          connected_account_id: "ca_stripe_live",
          expires_at: "2026-12-08T21:00:00Z",
        });
      }
      if (url.includes("/api/v3/connected_accounts") && init.method === "DELETE") {
        return jsonResponse({ deleted: true });
      }
      if (url.includes("/api/v3/connected_accounts")) {
        return jsonResponse({
          items: [...connectedToolkits].map((tk) => ({
            id: `ca_${tk}_live`,
            toolkit: { slug: tk },
            status: "ACTIVE",
            created_at: "2026-12-08T18:00:00Z",
          })),
        });
      }
      if (url.includes("/api/v3/toolkits")) {
        return jsonResponse({
          items: [
            { slug: "slack", name: "Slack", meta: { triggers_count: 6 } },
            { slug: "stripe", name: "Stripe", meta: { triggers_count: 10 } },
          ],
        });
      }
      if (url.includes("/api/v3.1/triggers_types")) {
        return jsonResponse({
          items: [{ slug: "STRIPE_PAYMENT_SUCCEEDED", name: "Payment Succeeded" }],
        });
      }
      if (url.includes("/api/v3.1/auth_configs") && init.method === "GET") {
        return jsonResponse({ items: [{ id: "ac_stripe_existing", status: "ENABLED" }] });
      }
      if (url.includes("/api/v3.1/trigger_instances/") && url.endsWith("/upsert")) {
        const slug = decodeURIComponent(url.split("/trigger_instances/")[1]!.split("/upsert")[0]!);
        upsertedTriggers.push(slug);
        return jsonResponse({ trigger_id: `ti_${slug.toLowerCase()}` });
      }
      if (url.includes("/api/v3.1/trigger_instances/manage/") && init.method === "DELETE") {
        deletedTriggerIds.push(decodeURIComponent(url.split("/manage/")[1]!));
        return jsonResponse({ deleted: true });
      }
      if (url.includes("/api/v3/internal/trigger/logs")) {
        logFetchCount += 1;
        return jsonResponse({ data: logsBatch });
      }
      return jsonResponse({});
    };

    const prevExp = process.env.PLANNOTATOR_EXPERIMENTAL;
    process.env.PLANNOTATOR_EXPERIMENTAL = "super";
    cleanups.push(() => {
      if (prevExp === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
      else process.env.PLANNOTATOR_EXPERIMENTAL = prevExp;
    });

    const srv = await startInboxServer({
      dataDir: dir,
      port: 0,
      browser: NO_BROWSER,
      superGithubToken: async () => null,
      superComposioEnv: {},
      superComposioFetch: fakeComposioFetch,
      superComposioApiBase: "https://composio.test",
      superPaceMs: 1,
      superPerThreadGapMs: 1,
      superNow: () => nowMs,
    });
    cleanups.push(() => srv.stop());

    const settings = (await (await fetch(`${srv.url}/api/inbox/settings`)).json()) as { serverSession: string };
    const winHeaders = {
      "Content-Type": "application/json",
      Origin: srv.url,
      "Sec-Fetch-Site": "same-origin",
    };

    // 1. Before saving a key: status is key_missing.
    const initial = (await (await fetch(`${srv.url}/api/inbox/super`)).json()) as {
      sources: { composio: { connected: boolean; state: string; key: { source: string | null } } };
    };
    expect(initial.sources.composio.connected).toBe(false);
    expect(initial.sources.composio.state).toBe("key_missing");
    expect(initial.sources.composio.key.source).toBeNull();

    // 2. Save Composio API key via window POST.
    const keyRes = await fetch(`${srv.url}/api/inbox/super/sources/composio/key`, {
      method: "POST",
      headers: winHeaders,
      body: JSON.stringify({ serverSession: settings.serverSession, key: "ak_live_super_key_9999" }),
    });
    expect(keyRes.status).toBe(200);
    const keyBody = (await keyRes.json()) as {
      key: { source: string; last4: string };
      composio: { connected: boolean; state: string; accounts: Array<{ toolkit: string }> };
    };
    expect(keyBody.key).toEqual({ source: "saved", last4: "9999" });
    expect(keyBody.composio.connected).toBe(true);
    expect(keyBody.composio.state).toBe("ok");
    expect(keyBody.composio.accounts.map((a) => a.toolkit)).toEqual(["slack"]);

    // 3. Browse catalog + triggers for an arbitrary app (Stripe).
    const tkRes = (await (await fetch(`${srv.url}/api/inbox/super/sources/composio/toolkits?q=stripe`)).json()) as {
      toolkits: Array<{ slug: string; connected: boolean; polished: boolean }>;
    };
    expect(tkRes.toolkits).toHaveLength(1);
    expect(tkRes.toolkits[0]?.slug).toBe("stripe");
    expect(tkRes.toolkits[0]?.connected).toBe(false);

    const trigRes = (await (await fetch(`${srv.url}/api/inbox/super/sources/composio/toolkits/stripe/triggers`)).json()) as {
      triggers: Array<{ slug: string }>;
    };
    expect(trigRes.triggers.map((t) => t.slug)).toEqual(["STRIPE_PAYMENT_SUCCEEDED"]);

    // 4. Create Stripe + Slack Super Threads.
    const createStripe = await fetch(`${srv.url}/api/inbox/super`, {
      method: "POST",
      headers: winHeaders,
      body: JSON.stringify({
        serverSession: settings.serverSession,
        name: "Stripe Payments",
        triggers: [{ kind: "composio", toolkit: "stripe", toolkit_name: "Stripe", triggers: ["STRIPE_PAYMENT_SUCCEEDED"] }],
      }),
    });
    expect(createStripe.status).toBe(201);
    const stripeId = ((await createStripe.json()) as { super: { id: string } }).super.id;

    const createSlack = await fetch(`${srv.url}/api/inbox/super`, {
      method: "POST",
      headers: winHeaders,
      body: JSON.stringify({
        serverSession: settings.serverSession,
        name: "Slack Mentions",
        triggers: [
          {
            kind: "composio",
            toolkit: "slack",
            toolkit_name: "Slack",
            triggers: ["SLACK_CHANNEL_MESSAGE_RECEIVED"],
            filters: { mentions_only: true, user_id: "U_ME" },
          },
        ],
      }),
    });
    expect(createSlack.status).toBe(201);
    const slackId = ((await createSlack.json()) as { super: { id: string } }).super.id;

    // 5. Dry-run Stripe BEFORE connecting Stripe returns `not_connected` and writes 0 threads.
    const dryBefore = (await (
      await fetch(`${srv.url}/api/inbox/super/${stripeId}/test`, {
        method: "POST",
        headers: winHeaders,
        body: JSON.stringify({ serverSession: settings.serverSession, dry_run: true }),
      })
    ).json()) as { dry_run: true; error_code: string | null; matched: number };
    expect(dryBefore.dry_run).toBe(true);
    expect(dryBefore.error_code).toBe("not_connected");
    expect(dryBefore.matched).toBe(0);
    expect(srv.store.listRows().length).toBe(0);

    // 6. Connect Stripe via hosted Connect Link.
    const connectRes = await fetch(`${srv.url}/api/inbox/super/sources/composio/connect/stripe`, {
      method: "POST",
      headers: winHeaders,
      body: JSON.stringify({ serverSession: settings.serverSession }),
    });
    expect(connectRes.status).toBe(200);
    expect(((await connectRes.json()) as { url: string }).url).toBe("https://connect.composio.dev/link/stripe_session");

    // 7. Dry-run Stripe AFTER connecting returns the matched Stripe sample without writing anything.
    const dryAfter = (await (
      await fetch(`${srv.url}/api/inbox/super/${stripeId}/test`, {
        method: "POST",
        headers: winHeaders,
        body: JSON.stringify({ serverSession: settings.serverSession, dry_run: true }),
      })
    ).json()) as { dry_run: true; error: string | null; matched: number; sample: Array<{ toolkit?: string; title: string }> };
    expect(dryAfter.error).toBeNull();
    expect(dryAfter.matched).toBe(1);
    expect(dryAfter.sample[0]?.toolkit).toBe("stripe");
    expect(srv.store.listRows().length).toBe(0);

    // 8. One poll on Stripe fans out across BOTH Stripe and Slack in a SINGLE Composio logs call!
    const beforeLogCount = logFetchCount;
    const pollRes = (await (
      await fetch(`${srv.url}/api/inbox/super/${stripeId}/poll`, {
        method: "POST",
        headers: winHeaders,
        body: JSON.stringify({ serverSession: settings.serverSession }),
      })
    ).json()) as { polled: boolean; queued: number; error: string | null };
    expect(pollRes.polled).toBe(true);
    expect(pollRes.queued).toBe(1);
    expect(pollRes.error).toBeNull();
    expect(logFetchCount - beforeLogCount).toBe(1);
    expect(upsertedTriggers).toEqual(expect.arrayContaining(["STRIPE_PAYMENT_SUCCEEDED", "SLACK_CHANNEL_MESSAGE_RECEIVED"]));

    // Advance the virtual clock past the 1ms pacer gap and let the timer drain both surfaced threads.
    nowMs += 10;
    await new Promise((r) => setTimeout(r, 40));

    const rows = srv.store.listRows();
    expect(rows).toHaveLength(2);
    const stripeRow = rows.find((r) => r.super?.toolkit === "stripe");
    const slackRow = rows.find((r) => r.super?.toolkit === "slack");
    expect(stripeRow?.super?.source).toBe("composio");
    expect(stripeRow?.super?.toolkit_name).toBe("Stripe");
    expect(stripeRow?.project.name).toBe("Stripe");
    expect(slackRow?.super?.source).toBe("slack");
    expect(slackRow?.super?.toolkit_name).toBe("Slack");
    expect(slackRow?.project.name).toBe("Slack");
    // Unbound backing projects stay hidden from sidebar Projects.
    expect(srv.store.listProjects()).toHaveLength(0);
    // Phone push is suppressed for Composio Super Thread messages.
    const stripeMsg = srv.store.message(stripeRow!.thread_id)!;
    expect(stripeMsg.super_event?.toolkit).toBe("stripe");
    expect(inboxPushSummary(srv.store, stripeMsg)).toBeNull();

    // 9. Delete Stripe Super Thread removes its ledger dir AND deletes its remote trigger instance.
    const delRes = await fetch(`${srv.url}/api/inbox/super/${stripeId}/delete`, {
      method: "POST",
      headers: winHeaders,
      body: JSON.stringify({ serverSession: settings.serverSession }),
    });
    expect(delRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(join(dir, "inbox", "super", stripeId))).toBe(false);
    expect(deletedTriggerIds).toContain("ti_stripe_payment_succeeded");

    // 10. Switch off gates every Composio endpoint with 404 super_threads_off.
    process.env.PLANNOTATOR_EXPERIMENTAL = "-super";
    const offRes = await fetch(`${srv.url}/api/inbox/super/sources/composio/status`);
    expect(offRes.status).toBe(404);
    expect(((await offRes.json()) as { code?: string }).code).toBe("super_threads_off");
  });
});
