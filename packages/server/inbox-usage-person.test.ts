/**
 * The person's own use in the anonymous usage totals, through a running Inbox's real routes (temp data dir, loopback;
 * usage turned on inside the test only: a release version, the test sandbox, a loopback telemetry URL that nothing
 * listens on, and no off switch, each restored after).
 *
 * What this catches: `inbox.person.sends` not counting a Send from the window, or counting an agent's message, an
 * agent's bare call to the Send route (no window Origin) or a replayed Send (the same idempotency key again); `inbox.person.threads_opened` not counting an open the person chose
 * (`POST /seen { opened: true }`), or counting a look they did not choose.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { TELEMETRY_CI_VARS } from "@plannotator/shared/config";
import { flushUsage, readUsageDay, resetUsageGate } from "@plannotator/shared/usage-report";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startInboxServer, type InboxServer } from "./inbox";

const ENV_KEYS = ["PLANNOTATOR_BROWSER", "PLANNOTATOR_TEST_SANDBOX", "PLANNOTATOR_TELEMETRY_URL", "NO_ANON_PING", "DO_NOT_TRACK", ...TELEMETRY_CI_VARS] as const;
const savedEnv = new Map<string, string | undefined>();
const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  // Usage on, sending only to a loopback port nothing listens on (packages/shared/daily-ping.ts `dailyPingEndpoint`).
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  process.env.PLANNOTATOR_TELEMETRY_URL = "http://127.0.0.1:9";
  for (const key of ["NO_ANON_PING", "DO_NOT_TRACK", ...TELEMETRY_CI_VARS]) delete process.env[key];
  resetUsageGate();
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  resetUsageGate();
});

async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-usage-person-")));
  roots.push(root);
  mkdirSync(join(root, "harbor"), { recursive: true });
  const dataDir = join(root, "data");
  const server = await startInboxServer({ dataDir, binaryPath: null, version: "0.29.0", setAsideDelayMs: 60_000, askTimes: { connectWaitMs: 0 } });
  servers.push(server);
  const client = new Client({ name: "inbox-usage-person-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const agentSends = async (body: string, session: string) =>
    (
      (await client.callTool({ name: "send_message", arguments: { project_path: join(root, "harbor"), agent_session: session, agent_host: "claude-code", agent_name: "Claude Code", body } })) as {
        structuredContent: { thread_id: string; message_id: string };
      }
    ).structuredContent;
  const base = `http://127.0.0.1:${server.port}`;
  // The window's own request: its Origin is this Inbox (`isWindowRequest`). `bare`: the same route called with no Origin, as an agent's script would.
  const post = (path: string, body: Record<string, unknown>, bare = false) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(bare ? {} : { Origin: base }) }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const counts = async () => {
    await flushUsage(dataDir);
    const day = await readUsageDay(dataDir, new Date().toISOString().slice(0, 10));
    return { sends: day.counts.get("inbox.person.sends") ?? 0, threads_opened: day.counts.get("inbox.person.threads_opened") ?? 0 };
  };
  return { agentSends, post, counts };
}

describe("the person's own use", () => {
  test("a window reply and a chosen open count once each; an agent's message, a replayed Send and a look not chosen add nothing", async () => {
    const { agentSends, post, counts } = await setup();
    const asked = await agentSends("Retry refunds after 24 hours?", "ses_refunds");
    const other = await agentSends("Landing copy is up.", "ses_landing");
    expect(await counts()).toEqual({ sends: 0, threads_opened: 0 });

    expect((await post(`/api/inbox/messages/${asked.message_id}/reply`, { idempotency_key: "send-1", words: "Yes, 24 hours." })).status).toBe(200);
    expect((await post(`/api/inbox/threads/${asked.thread_id}/seen`, { opened: true })).status).toBe(200);
    expect(await counts()).toEqual({ sends: 1, threads_opened: 1 });

    // The same Send again (a retry after a lost answer): a replay, not a second Send.
    const replay = await post(`/api/inbox/messages/${asked.message_id}/reply`, { idempotency_key: "send-1", words: "Yes, 24 hours." });
    expect(((await replay.json()) as { replayed?: boolean }).replayed).toBe(true);
    // An agent writing, an agent's bare call to the person's Send route, and a look the person did not choose.
    await agentSends("Done: retries now wait 24 hours.", "ses_refunds");
    const latest = await agentSends("Anything else on refunds?", "ses_refunds");
    expect((await post(`/api/inbox/messages/${latest.message_id}/reply`, { idempotency_key: "bare-1", words: "No." }, true)).status).toBe(200);
    expect((await post(`/api/inbox/threads/${other.thread_id}/seen`, {})).status).toBe(200);
    expect(await counts()).toEqual({ sends: 1, threads_opened: 1 });
  });
});
