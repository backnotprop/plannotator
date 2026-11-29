import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxAuthor, InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { INBOX_SESSION_OFF_UNSEEN_MS, writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxCodexWake, type InboxCodexWake } from "./inbox-codex-wake";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { startInboxServer, type InboxServer } from "./inbox";

const THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
const OTHER_THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5c";

const fakes: FakeAgents[] = [];
const wakes: InboxCodexWake[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const wake of wakes.splice(0)) wake.stop();
  for (const fake of fakes.splice(0)) fake.remove();
});

function world(env: Record<string, string> = {}) {
  const fake = createFakeAgents("plannotator-codex-wake-off-");
  fakes.push(fake);
  fake.install("codex");
  const dataDir = join(fake.root, "data");
  const project = join(fake.root, "ledger");
  mkdirSync(project, { recursive: true });
  const start = async (extra: Record<string, string> = env, queueTimeoutMs?: number) => {
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, ...extra } });
    const server = await startInboxServer({ dataDir, agentEnvironment: environment, codexWake: { extraClis: [], ...(queueTimeoutMs ? { queueTimeoutMs } : {}) } });
    servers.push(server);
    const client = new Client({ name: "codex-mcp-client", version: "0.160.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
    clients.push(client);
    return { server, client };
  };
  return { fake, dataDir, project, start };
}

const meta = (thread: string) => ({ threadId: thread, sessionId: thread, "x-codex-turn-metadata": { thread_id: thread, turn_started_at_unix_ms: Date.now(), turn_trigger: "user", codex_version: "0.160.0" } });

async function askAndReply(server: InboxServer, client: Client, project: string, thread: string, key: string) {
  const sent = (await client.callTool({ name: "send_message", arguments: { body: "Ship it?", project_path: project, agent_session: thread, agent_host: "codex", agent_name: "Codex" }, _meta: meta(thread) })).structuredContent as { message_id: string };
  const answer = await fetch(`http://127.0.0.1:${server.port}/api/inbox/messages/${sent.message_id}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: key, words: "Yes." }),
  });
  return ((await answer.json()) as { reply: { id: string } }).reply.id;
}

const queuesFor = (fake: FakeAgents, thread: string) => fake.calls().filter((call) => call.name === "codex" && call.args[0] === "queue" && call.args.includes(`--thread=${thread}`));

async function turn(server: InboxServer, dataDir: string, off: boolean) {
  writeInboxSessionOff(dataDir, "codex", THREAD, off);
  await fetch(`http://127.0.0.1:${server.port}/api/inbox/control/session-off`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify({ session: THREAD }),
  });
}

describe("a Codex thread with its Inbox turned off", () => {
  test("a reply codex queue already took keeps its claim through off and on: it goes in exactly once", async () => {
    const w = world();
    const { server, client } = await w.start({ FAKE_CODEX_QUEUE_DELAY_MS: "20000" }, 400);
    const replyId = await askAndReply(server, client, w.project, THREAD, "k1");
    await server.codexWake.sweep();
    for (let waited = 0; waited < 2000 && w.fake.live().length > 0; waited += 50) await Bun.sleep(50);
    expect(server.codexWake.uncertain(THREAD, replyId)).toBe(true);

    await turn(server, w.dataDir, true);
    await server.codexWake.sweep();
    await turn(server, w.dataDir, false);
    await server.codexWake.sweep();
    expect(queuesFor(w.fake, THREAD)).toHaveLength(1);
    expect(server.codexWake.uncertain(THREAD, replyId)).toBe(true);
  }, 30_000);

  test("a restart with that thread off and a reply waiting: the first pass still puts other threads' replies in", async () => {
    const w = world();
    const failFile = join(w.fake.root, "fail");
    writeFileSync(failFile, "1");
    let { server, client } = await w.start({ FAKE_CODEX_QUEUE_FAIL_FILE: failFile });
    await askAndReply(server, client, w.project, THREAD, "k1");
    await askAndReply(server, client, w.project, OTHER_THREAD, "k2");
    await server.codexWake.sweep();
    writeInboxSessionOff(w.dataDir, "codex", THREAD, true);
    server.stop();
    writeFileSync(failFile, "0");
    const before = { other: queuesFor(w.fake, OTHER_THREAD).length, off: queuesFor(w.fake, THREAD).length };
    ({ server, client } = await w.start({ FAKE_CODEX_QUEUE_FAIL_FILE: failFile }));
    for (let waited = 0; waited < 5000 && queuesFor(w.fake, OTHER_THREAD).length === before.other; waited += 50) await Bun.sleep(50);
    expect(queuesFor(w.fake, OTHER_THREAD)).toHaveLength(before.other + 1);
    expect(queuesFor(w.fake, THREAD)).toHaveLength(before.off);
  }, 30_000);

  test("a reply whose retry came due while the thread is off does not spin the wake, and goes in at once on on", async () => {
    const fake = createFakeAgents("plannotator-codex-wake-spin-");
    fakes.push(fake);
    fake.install("codex");
    const failFile = join(fake.root, "fail");
    writeFileSync(failFile, "1");
    const store = InboxStore.open(join(fake.root, "data", "inbox"));
    const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: THREAD, name: "Codex" };
    const asked = store.sendMessage({ project_id: project.id, author, body: "Ship it?", wakes: true }).message;
    let clock = Date.now();
    let off = false;
    let looks = 0;
    const commandOf = (item: InboxMessage): InboxReplyCommand => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" });
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, FAKE_CODEX_QUEUE_FAIL_FILE: failFile } });
    const wake = createInboxCodexWake({ store, environment, commandOf, extraClis: [], now: () => clock, hold: () => (looks++, off) });
    wakes.push(wake);
    expect(await wake.wakes("codex", THREAD, meta(THREAD))).toBe(true);
    store.sendReply(asked.id, { words: "Yes.", idempotency_key: "k1" });
    await wake.sweep();
    expect(queuesFor(fake, THREAD)).toHaveLength(1);

    off = true;
    clock += 10 * 60_000;
    await wake.sweep();
    const held = looks;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(looks - held).toBeLessThanOrEqual(1);

    off = false;
    writeFileSync(failFile, "0");
    await wake.sweep();
    expect(queuesFor(fake, THREAD)).toHaveLength(2);
  }, 30_000);

  test("off that lapses after 7 days with nothing seen leaves the window at once: the row no longer says Inbox off", async () => {
    const w = world();
    const failFile = join(w.fake.root, "fail");
    writeFileSync(failFile, "1");
    const { server, client } = await w.start({ FAKE_CODEX_QUEUE_FAIL_FILE: failFile });
    const sent = (await client.callTool({ name: "send_message", arguments: { body: "Ship it?", project_path: w.project, agent_session: THREAD, agent_host: "codex", agent_name: "Codex" }, _meta: meta(THREAD) })).structuredContent as { message_id: string; thread_id: string };
    writeInboxSessionOff(w.dataDir, "codex", THREAD, true, Date.now() - INBOX_SESSION_OFF_UNSEEN_MS + 1_500);
    await fetch(`http://127.0.0.1:${server.port}/api/inbox/control/session-off`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: THREAD }),
    });
    await fetch(`http://127.0.0.1:${server.port}/api/inbox/messages/${sent.message_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: "k1", words: "Yes." }),
    });
    const reason = async () => {
      const rows = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string; delivery: { reason?: string } | null }[] }[] };
      return rows.sections.flatMap((section) => section.threads).find((t) => t.thread_id === sent.thread_id)?.delivery?.reason ?? null;
    };
    expect(await reason()).toBe("inbox_off");
    let now = await reason();
    for (let waited = 0; waited < 5000 && now === "inbox_off"; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      now = await reason();
    }
    expect(now).not.toBe("inbox_off");
  }, 30_000);
});
