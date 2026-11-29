import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { startInboxServer, type InboxServer } from "./inbox";

const THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
const OTHER_THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5c";

const fakes: FakeAgents[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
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
});
